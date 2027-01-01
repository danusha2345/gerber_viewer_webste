// Регрессии координат и метрик Excellon через тот же парсер, что работает в Worker.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tempDir = mkdtempSync(path.join(tmpdir(), 'gv-drill-'));
try {
  const outfile = path.join(tempDir, 'drill.cjs');
  await build({
    entryPoints: [path.join(here, '../src/core/parse.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  const { parseDrillFile, aggregateDrill } = createRequire(import.meta.url)(outfile);
  const drill = (commands, header = 'METRIC,TZ', tools = 'T01C0.8') =>
    `M48\n${header}\n${tools}\n%\nT01\n${commands}\nM30\n`;
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  const expectPositions = (info, positions) => {
    assert.equal(info.holes, positions.length);
    assert.equal(info.positions.length, positions.length);
    info.positions.forEach((hole, i) => {
      near(hole.x, positions[i][0]);
      near(hole.y, positions[i][1]);
      near(hole.d, positions[i][2] ?? 0.8);
    });
  };
  const cases = [
    ['G90: пропущенная ось сохраняет координату', async () => {
      expectPositions(await parseDrillFile(drill('G90\nX1.0Y2.0\nX3.0\nY4.0')), [[1, 2], [3, 2], [3, 4]]);
    }],
    ['G91: приращения суммируются, пропущенная ось имеет нулевое приращение', async () => {
      expectPositions(await parseDrillFile(drill('G91\nX1.0Y1.0\nX1.0Y1.0\nX-0.5\nY2.0')), [[1, 1], [2, 2], [1.5, 2], [1.5, 4]]);
    }],
    ['G90/G91: смена режима сохраняет текущую позицию', async () => {
      expectPositions(await parseDrillFile(drill('G90\nX10.0Y20.0\nG91\nX1.0\nY-2.0\nG90\nY5.0\nX4.0')), [[10, 20], [11, 20], [11, 18], [11, 5], [4, 5]]);
    }],
    ['backupNota: KiCad incremental без G91', async () => {
      expectPositions(await parseDrillFile(drill('X1.0Y1.0\nX1.0', ';FORMAT={3:3/ incremental / metric / decimal}')), [[1, 1], [2, 1]]);
    }],
    ['G90 имеет приоритет над backupNota', async () => {
      expectPositions(await parseDrillFile(drill('G90\nX1.0Y1.0\nX2.0', ';FORMAT={3:3/ incremental / metric / decimal}')), [[1, 1], [2, 1]]);
    }],
    ['move/int обновляют позицию, но не создают отверстия', async () => {
      expectPositions(await parseDrillFile(drill('G90\nX1.0Y2.0\nG00X4.0Y5.0\nG01X6.0\nG05Y7.0')), [[1, 2], [6, 7]]);
    }],
    ['относительное сверление после move/int', async () => {
      expectPositions(await parseDrillFile(drill('G90\nX1.0Y2.0\nG00X4.0Y5.0\nG91\nG01X2.0\nG05Y2.0')), [[1, 2], [6, 7]]);
    }],
    ['minDrill: неиспользованный инструмент исключён', async () => {
      const info = await parseDrillFile(drill('X1.0Y2.0', 'METRIC,TZ', 'T01C0.8\nT02C0.1'));
      near(info.minDrillMm, 0.8);
      expectPositions(info, [[1, 2]]);
    }],
    ['minDrill: выбирается минимальный использованный инструмент', async () => {
      const info = await parseDrillFile(drill('X1.0Y2.0\nT02\nX3.0Y4.0', 'METRIC,TZ', 'T01C0.8\nT02C0.3\nT03C0.1'));
      near(info.minDrillMm, 0.3);
      expectPositions(info, [[1, 2, 0.8], [3, 4, 0.3]]);
    }],
    ['без flash-операций: minDrill отсутствует', async () => {
      const info = await parseDrillFile(drill('G00X1.0Y2.0\nG01X3.0'));
      assert.equal(info.minDrillMm, null);
      expectPositions(info, []);
    }],
    ['неизвестный инструмент не даёт ложного minDrill', async () => {
      const info = await parseDrillFile(drill('T02\nX1.0Y2.0'));
      assert.equal(info.minDrillMm, null);
      expectPositions(info, [[1, 2, 0]]);
    }],
    ['обычные метрические координаты без десятичной точки', async () => {
      expectPositions(await parseDrillFile(drill('X001000Y002000\nX003000')), [[1, 2], [3, 2]]);
    }],
    ['INCH: координаты и диаметры конвертируются в мм', async () => {
      const info = await parseDrillFile(drill('G91\nX1.0Y2.0\nX0.5', 'INCH,TZ', 'T01C0.03125'));
      near(info.minDrillMm, 0.79375);
      expectPositions(info, [[25.4, 50.8, 0.79375], [38.1, 50.8, 0.79375]]);
    }],
    ['backupUnits: inch в KiCad FORMAT без INCH', async () => {
      const info = await parseDrillFile(drill('X1.0Y2.0', ';FORMAT={2:4/ absolute / inch / decimal}', 'T01C0.2'));
      near(info.minDrillMm, 5.08);
      expectPositions(info, [[25.4, 50.8, 5.08]]);
    }],
    ['backupUnits inch действует до позднего M71 в body', async () => {
      const info = await parseDrillFile(drill('X1.0Y1.0\nM71\nG91\nX1.0', ';FORMAT={2:4/ absolute / inch / decimal}', 'T01C0.01'));
      near(info.minDrillMm, 0.254);
      expectPositions(info, [[25.4, 25.4, 0.254], [26.4, 25.4, 0.254]]);
    }],
    ['явные единицы заголовка имеют приоритет над backupUnits перед сверлением', async () => {
      const info = await parseDrillFile(drill('X1.0Y2.0', ';FORMAT={3:3/ absolute / inch / decimal}\nMETRIC', 'T01C0.8'));
      near(info.minDrillMm, 0.8);
      expectPositions(info, [[1, 2]]);
    }],
    ['смена единиц сохраняет модальную позицию и диаметр выбранного инструмента', async () => {
      const info = await parseDrillFile(drill('X25.4Y50.8\nM72\nG91\nX1.0\nG90\nY1.0'));
      near(info.minDrillMm, 0.8);
      expectPositions(info, [[25.4, 50.8], [50.8, 50.8], [50.8, 25.4]]);
    }],
    ['aggregateDrill игнорирует файл с unused tools без отверстий', async () => {
      const info = await aggregateDrill([drill('', 'METRIC,TZ', 'T01C0.1'), drill('X1.0Y2.0')]);
      near(info.minDrillMm, 0.8);
      expectPositions(info, [[1, 2]]);
    }],
    ['KiCad FORMAT={3:3/.../tz}: TZ = trailing zeros kept (без ×100 смещения)', async () => {
      const info = await parseDrillFile(drill('X1000Y2000', ';FORMAT={3:3/ absolute / metric / tz}\nMETRIC', 'T01C0.3'));
      near(info.minDrillMm, 0.3);
      expectPositions(info, [[1, 2, 0.3]]);
    }],
    ['G85 пазы учитываются в minDrillMm', async () => {
      const info = await parseDrillFile(drill('X1000Y1000G85X5000Y1000', 'METRIC,TZ', 'T01C0.8'));
      near(info.minDrillMm, 0.8);
    }],
  ];
  let failures = 0;
  for (const [name, run] of cases) {
    try {
      await run();
      console.log(`✓ ${name}`);
    } catch (e) {
      failures++;
      console.error(`✗ ${name}: ${e.message}`);
    }
  }
  assert.equal(failures, 0, `${failures} ошибок Excellon`);
  console.log(`OK: ${cases.length} регрессий Excellon`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
