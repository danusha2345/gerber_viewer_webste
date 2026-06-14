// Надёжная триангуляция полигонов через libtess (порт GLU-тесселятора).
// Корректно режет самопересекающиеся и многоконтурные контуры (с дырами) по правилу
// обмотки NONZERO — в отличие от earcut (ShapeGeometry), который на сложных арт-заливках
// даёт «веера». Возвращает плоский массив координат треугольников [x,y, x,y, x,y, ...].
import libtessNs from 'libtess';

// libtess без TS-типов — берём как any.
const libtess = libtessNs as unknown as {
  GluTesselator: new () => Record<string, (...a: unknown[]) => void>;
  gluEnum: Record<string, number>;
  windingRule: Record<string, number>;
  primitiveType: Record<string, number>;
};

let tess: ReturnType<typeof makeTess> | null = null;

function makeTess() {
  const t = new libtess.GluTesselator();
  t.gluTessCallback(libtess.gluEnum.GLU_TESS_VERTEX_DATA, (data: number[], out: number[]) => {
    out.push(data[0], data[1]);
  });
  // принудительно GL_TRIANGLES (без вееров/полос)
  t.gluTessCallback(libtess.gluEnum.GLU_TESS_EDGE_FLAG, () => {});
  t.gluTessCallback(libtess.gluEnum.GLU_TESS_COMBINE, (coords: number[]) => [coords[0], coords[1], coords[2]]);
  t.gluTessCallback(libtess.gluEnum.GLU_TESS_ERROR, () => {});
  return t;
}

/**
 * Триангулировать набор контуров (внешний + дыры). Каждый контур — плоский [x,y,x,y,...].
 * @returns плоский массив треугольных вершин [x,y, x,y, ...] (кратно 6).
 */
export function tessellate(contours: number[][]): number[] {
  if (!tess) tess = makeTess();
  const t = tess;
  const out: number[] = [];
  t.gluTessProperty(libtess.gluEnum.GLU_TESS_WINDING_RULE, libtess.windingRule.GLU_TESS_WINDING_NONZERO);
  t.gluTessNormal(0, 0, 1);
  t.gluTessBeginPolygon(out);
  for (const c of contours) {
    if (c.length < 6) continue; // < 3 точек
    t.gluTessBeginContour();
    for (let i = 0; i + 1 < c.length; i += 2) {
      const v = [c[i], c[i + 1], 0];
      t.gluTessVertex(v, [c[i], c[i + 1]]);
    }
    t.gluTessEndContour();
  }
  t.gluTessEndPolygon();
  return out;
}
