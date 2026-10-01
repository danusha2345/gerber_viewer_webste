// Плоские слои содержат треугольный суп: одна и та же точка повторяется в соседних
// треугольниках. Индексируем точные Float32-координаты, без округления и сглаживания.
// Нормаль входит в ключ: совпадающие точки CW/CCW и вырожденных граней не склеиваются.
// Typed hash-table ограничена 8 MiB; мало повторяющиеся/слишком большие части остаются
// soup. Никаких Map со строковым ключом на миллионы вершин и дополнительных draw calls.
export interface IndexedGeometry {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array | Uint32Array;
}

/** Готовые атрибуты для Worker/cache/transfer; null сохраняет исходный soup. */
export function indexGeometry(positions: Float32Array): IndexedGeometry | null {
  const vertices = positions.length / 3;
  if (vertices < 6 || positions.length % 9 !== 0) return null;
  const z = positions[2];
  for (let i = 0; i < positions.length; i += 3) {
    if (!Number.isFinite(positions[i]) || !Number.isFinite(positions[i + 1]) || positions[i + 2] !== z) return null;
  }
  if (!Number.isFinite(z)) return null;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  // Представитель каждой точки — индекс в исходном soup. Его выходной индекс уже
  // хранится в indices, поэтому отдельный массив уникальных координат не нужен.
  let slots = 32;
  while (slots < vertices * 0.35 && slots < 2 ** 21) slots *= 2;
  const table = new Uint32Array(slots);
  const indices = new Uint32Array(vertices);
  const limit = Math.min(Math.floor(slots * 0.7), Math.floor(vertices * 0.7));
  const normal = (vertex: number): number => {
    const i = Math.floor(vertex / 3) * 9;
    // Тот же порядок cross(C-B, A-B), что у THREE.computeVertexNormals().
    return Math.sign((positions[i + 6] - positions[i + 3]) * (positions[i + 1] - positions[i + 4])
      - (positions[i + 7] - positions[i + 4]) * (positions[i] - positions[i + 3]));
  };
  let unique = 0;
  for (let v = 0; v < vertices; v += 3) {
    const nz = normal(v);
    for (let j = 0; j < 3; j++) {
      const vertex = v + j, i = vertex * 3;
      let hash = Math.imul(bits[i], 0x9e3779b1) ^ Math.imul(bits[i + 1], 0x85ebca6b)
        ^ Math.imul(bits[i + 2], 0xc2b2ae35) ^ (nz + 1);
      hash ^= hash >>> 16;
      let slot = hash & (slots - 1);
      while (table[slot]) {
        const previous = table[slot] - 1, p = previous * 3;
        if (bits[p] === bits[i] && bits[p + 1] === bits[i + 1] && bits[p + 2] === bits[i + 2]
          && normal(previous) === nz) break;
        slot = (slot + 1) & (slots - 1);
      }
      if (table[slot]) indices[vertex] = indices[table[slot] - 1];
      else {
        if (unique >= limit) return null;
        table[slot] = vertex + 1;
        indices[vertex] = unique++;
      }
    }
  }
  const compact = new Float32Array(unique * 3);
  const normals = new Float32Array(unique * 3);
  for (const entry of table) {
    if (!entry) continue;
    const vertex = entry - 1, i = indices[vertex] * 3;
    compact[i] = positions[vertex * 3];
    compact[i + 1] = positions[vertex * 3 + 1];
    compact[i + 2] = positions[vertex * 3 + 2];
    normals[i + 2] = normal(vertex);
  }
  // 0xffff зарезервирован для primitive restart в WebGL2 (как THREE.setIndex).
  return { positions: compact, normals,
    indices: unique < 65536 ? new Uint16Array(indices) : indices };
}
