// Индексация готовой геометрии не меняет треугольники, отверстия, плоские нормали
// или переключение слоёв; точность задаётся исходным Float32, без merge tolerance.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = mkdtempSync(path.join(tmpdir(), 'gv-build-board-'));
const outfile = path.join(tmpDir, 'core.cjs');
try {
await build({ stdin: { contents: `export { assembleBoard } from './buildBoard';
export { indexGeometry } from './indexGeometry';`, resolveDir: path.join(here, '../src/core'), loader: 'ts' }, bundle: true,
  platform: 'node', format: 'cjs', outfile, logLevel: 'silent' });
const { assembleBoard, indexGeometry } = createRequire(import.meta.url)(outfile);

function verifyTriangles(mesh, soup) {
  const reference = new THREE.BufferGeometry();
  reference.setAttribute('position', new THREE.BufferAttribute(soup, 3));
  reference.computeVertexNormals();
  const actual = mesh.geometry, index = actual.index?.array;
  const position = actual.getAttribute('position').array, normal = actual.getAttribute('normal').array;
  assert.equal(index?.length ?? position.length / 3, soup.length / 3);
  for (let vertex = 0; vertex < soup.length / 3; vertex++) {
    const target = index ? index[vertex] : vertex;
    for (let axis = 0; axis < 3; axis++) {
      assert.equal(position[target * 3 + axis], soup[vertex * 3 + axis], 'точные координаты и порядок треугольников');
      // +0/-0 дают одинаковую геометрию и освещение.
      assert.ok(normal[target * 3 + axis] === reference.getAttribute('normal').array[vertex * 3 + axis], 'flat normal не сглажена');
    }
  }
  reference.computeBoundingBox(); actual.computeBoundingBox();
  assert.ok(actual.boundingBox.equals(reference.boundingBox), 'границы сохранены');
  reference.dispose();
}
const bytes = (g) => Object.values(g.attributes).reduce((sum, a) => sum + a.array.byteLength, g.index?.array.byteLength ?? 0);
const square = (z, reverse = false, x = 0, width = 2) => {
  const vertices = [-1 + x, -1, z, -1 + x + width, -1, z, -1 + x + width, 1, z,
    -1 + x, -1, z, -1 + x + width, 1, z, -1 + x, 1, z];
  if (reverse) for (let i = 0; i < vertices.length; i += 9) {
    const b = vertices.slice(i + 3, i + 6);
    vertices.splice(i + 3, 3, ...vertices.slice(i + 6, i + 9));
    vertices.splice(i + 6, 3, ...b);
  }
  return vertices;
};
const board = (parts, barrels = []) => ({ parts, barrels, thickness: 1.6, mmW: 10, mmH: 20 });
const shape = new THREE.Shape();
shape.moveTo(-5, -10); shape.lineTo(5, -10); shape.lineTo(5, 10); shape.lineTo(-5, 10); shape.closePath();
const hole = new THREE.Path();
hole.moveTo(-1, -1); hole.lineTo(-1, 1); hole.lineTo(1, 1); hole.lineTo(1, -1); hole.closePath();
shape.holes.push(hole);
const ring = new THREE.ShapeGeometry(shape).toNonIndexed(); ring.translate(0, 0, 0.82);
const ringPositions = ring.getAttribute('position').array.slice(); ring.dispose();
const box = new THREE.BoxGeometry(10, 20, 1.6).toNonIndexed();
const basePositions = box.getAttribute('position').array.slice(); box.dispose();
const precisePositions = new Float32Array([...square(0.812), ...square(0.812, false, 0.00002, 0.00002)]);
const parts = [
  { role: 'base', mat: 'fr4', positions: basePositions },
  { role: 'baseSolid', mat: 'fr4', positions: basePositions.slice() },
  { role: 'copperTop', holed: true, mat: 'cu', positions: ringPositions },
  { role: 'copperTop', holed: false, mat: 'cu', positions: precisePositions },
  { role: 'copperBottom', holed: true, mat: 'cu', positions: new Float32Array([...square(-0.812), ...square(-0.812, true)]) },
  { role: 'silkTop', mat: 'silk', positions: new Float32Array([...square(0.85), ...Array(18).fill(0.85)]) },
];
const copies = parts.map((p) => p.positions.slice());
const preparedParts = parts.map((part) => ({ ...part, ...(indexGeometry(part.positions) ?? {}) }));
const built = assembleBoard(THREE, board(preparedParts, [{ x: 0, y: 0, r: 0.475 }]));
assert.equal(built.mmW, 10); assert.equal(built.mmH, 20);
const meshes = built.group.children.filter((o) => !o.isInstancedMesh);
meshes.forEach((mesh, i) => {
  verifyTriangles(mesh, copies[i]);
  assert.deepEqual(parts[i].positions, copies[i], 'вход и кэш не изменены');
  assert.equal(mesh.material.side, THREE.DoubleSide);
});
assert.equal(meshes[0].geometry.index, null, 'текстолит сохраняет отдельные плоские грани');
assert.equal(meshes[1].visible, false, 'сплошная подложка выключена изначально');
for (const mesh of meshes.slice(2)) {
  assert.ok(mesh.geometry.index?.array instanceof Uint16Array);
  const source = parts[meshes.indexOf(mesh)].positions;
  assert.ok(bytes(mesh.geometry) < source.byteLength * 2, 'position+normal+index занимают меньше soup');
}
let area = 0;
for (let i = 0; i < ringPositions.length; i += 9) {
  const [ax, ay, , bx, by, , cx, cy] = ringPositions.subarray(i, i + 9);
  area += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  const crosses = [(bx - ax) * -ay - (by - ay) * -ax,
    (cx - bx) * -by - (cy - by) * -bx, (ax - cx) * -cy - (ay - cy) * -cx];
  assert.ok(!(crosses.every((v) => v >= 0) || crosses.every((v) => v <= 0)), 'центр отверстия не залит');
}
assert.equal(area, 196, 'плата 10×20 мм, отверстие 2×2 мм');
for (const enabled of [{}, { copperTop: true }, { copperTop: true, drill: true }, { copperBottom: true, silkTop: true, drill: true }]) {
  built.setVisible(enabled);
  for (const mesh of built.group.children) {
    const { role, holed } = mesh.userData, drill = enabled.drill === true;
    const any = Object.values(enabled).some((v) => v === true);
    const expected = role === 'base' || role === 'drill' ? any && drill
      : role === 'baseSolid' ? any && !drill
      : enabled[role] === true && (holed == null || holed === drill);
    assert.equal(mesh.visible, expected, `visibility ${role}, holed=${holed}`);
  }
}
const disposable = new Set();
for (const mesh of built.group.children) {
  disposable.add(mesh.geometry); disposable.add(mesh.material);
  if (mesh.isInstancedMesh) disposable.add(mesh);
}
const counts = new Map([...disposable].map((o) => [o, 0]));
for (const o of disposable) o.addEventListener('dispose', () => counts.set(o, counts.get(o) + 1));
built.dispose();
assert.ok([...counts.values()].every((count) => count === 1), 'geometry, material и instance buffer освобождены один раз');
console.log('✓ точная индексация: topology/holes/20 мкм/bounds/flat normals/visibility/dimensions/dispose');

// Production путь: Worker готовит компактные атрибуты, cache/transfer сохраняет их;
// главный поток использует те же буферы, повторного хеширования и копирования нет.
const transferred = structuredClone(board(preparedParts));
const prepared = assembleBoard(THREE, transferred);
prepared.group.children.forEach((mesh, i) => {
  verifyTriangles(mesh, copies[i]);
  const part = transferred.parts[i];
  assert.equal(mesh.geometry.getAttribute('position').array, part.positions, 'positions используются без копирования');
  if (part.indices) {
    assert.equal(mesh.geometry.index.array, part.indices, 'indices используются без копирования');
    assert.equal(mesh.geometry.getAttribute('normal').array, part.normals, 'normals используются без копирования');
  }
});
prepared.dispose();
console.log('✓ Worker/cache prepared buffers: topology сохранена, сборка без копирования и повторной индексации');

const legacy = assembleBoard(THREE, board(parts));
legacy.group.children.forEach((mesh, i) => {
  assert.equal(mesh.geometry.index, null, 'legacy soup без повторной индексации в главном потоке');
  assert.equal(mesh.geometry.getAttribute('position').array, parts[i].positions);
  verifyTriangles(mesh, copies[i]);
});
legacy.dispose();
console.log('✓ legacy soup: прежняя геометрия и flat normals, хэш не создаётся в главном потоке');

// Недостаточно повторений — ограниченная таблица возвращает исходный soup.
const sparse = [];
for (let i = 0; i < 100; i++) sparse.push(i * 4, 0, 0, i * 4 + 1, 0, 0, i * 4, 1, 0);
assert.equal(indexGeometry(new Float32Array(sparse)), null, 'sparse part возвращает bounded fallback');
const unchanged = assembleBoard(THREE, board([{ role: 'pasteTop', mat: 'paste', positions: new Float32Array(sparse) }]));
assert.equal(unchanged.group.children[0].geometry.index, null);
verifyTriangles(unchanged.group.children[0], new Float32Array(sparse));
unchanged.dispose();
console.log('✓ bounded fallback для разреженной геометрии');

// 65536 и больше точек: 0xffff — primitive restart WebGL2, нужен Uint32.
for (const cells of [255, 256]) {
  const grid = [];
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
    grid.push(x, y, 0, x + 1, y, 0, x + 1, y + 1, 0,
      x, y, 0, x + 1, y + 1, 0, x, y + 1, 0);
  }
  const largePositions = new Float32Array(grid);
  const large = assembleBoard(THREE, board([{ role: 'copperTop', mat: 'cu', ...indexGeometry(largePositions) }]));
  const largeMesh = large.group.children[0];
  assert.ok(largeMesh.geometry.index.array instanceof Uint32Array);
  assert.equal(largeMesh.geometry.getAttribute('position').count, (cells + 1) ** 2);
  verifyTriangles(largeMesh, largePositions);
  large.dispose();
}
console.log('✓ Uint32 индексы при 65536 и более точках, primitive restart не поглощает последний индекс');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
