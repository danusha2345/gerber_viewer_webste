// Проверка i18n-словаря (ru/en/zh): совпадение ключей, непустые строки, совпадение {placeholders},
// перевод предупреждений/прогресса и безопасный fallback detectLocale() в Node.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = mkdtempSync(path.join(tmpdir(), 'gv-i18n-'));
const outfile = path.join(tmpDir, 'i18n.cjs');

const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

try {
  await build({
    stdin: {
      contents: `export * from './i18n';\nexport { getTypeLabel, getSideLabel } from './layerMeta';`,
      resolveDir: path.join(here, '../src/core'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  const mod = createRequire(import.meta.url)(outfile);
  const {
    LOCALES,
    LOCALE_LABEL,
    DONATE_URL,
    MESSAGES,
    detectLocale,
    getLocale,
    setLocale,
    translate,
    translateWarning,
    translateProgress,
    getTypeLabel,
    getSideLabel,
  } = mod;

  assert.deepEqual(LOCALES, ['ru', 'en', 'zh']);
  assert.equal(DONATE_URL, 'https://boosty.to/danusha/donate');
  assert.equal(LOCALE_LABEL.zh, '中文');

  // 1. Одинаковые наборы ключей, непустые значения, одинаковые {placeholders}
  const ruKeys = Object.keys(MESSAGES.ru).sort();
  assert.ok(ruKeys.length >= 60, `ожидалось >=60 ключей, получено ${ruKeys.length}`);
  for (const loc of LOCALES) {
    const keys = Object.keys(MESSAGES[loc]).sort();
    assert.deepEqual(keys, ruKeys, `${loc}: несовпадающие ключи словаря`);
    for (const k of ruKeys) {
      const val = MESSAGES[loc][k];
      assert.equal(typeof val, 'string', `${loc}.${k} не строка`);
      assert.ok(val.trim().length > 0, `${loc}.${k} пусто`);
      assert.deepEqual(
        placeholders(val),
        placeholders(MESSAGES.ru[k]),
        `${loc}.${k}: плейсхолдеры не совпадают с ru`,
      );
    }
  }

  // 2. Интерполяция
  assert.equal(translate('ru', 'app.skipped', { count: 3 }), 'Пропущено: 3');
  assert.equal(translate('en', 'app.skipped', { count: 3 }), 'Skipped: 3');
  assert.equal(translate('zh', 'app.skipped', { count: 3 }), '已跳过：3');

  // 3. getTypeLabel / getSideLabel
  assert.equal(getTypeLabel('copper', 'ru'), 'Медь');
  assert.equal(getTypeLabel('copper', 'en'), 'Copper');
  assert.equal(getTypeLabel('copper', 'zh'), '铜箔');
  assert.equal(getSideLabel(null, 'en'), '—');
  assert.equal(getSideLabel('bottom', 'zh'), '底层');

  // 4. translateWarning (все известные из metrics.ts + unknown fallback)
  const warnings = [
    'Слой контура (outline) не найден — габариты вычислены по габаритному прямоугольнику слоёв.',
    'Файлы сверловки (Excellon) не найдены — минимальный диаметр и число отверстий недоступны.',
    'Медные слои не определены — задайте тип «copper» нужным файлам в таблице.',
    'Не распознаны слои (2): foo.gbr, bar.gbr. Задайте им тип в таблице маппинга.',
    'Не удалось вычислить габариты платы.',
  ];
  for (const w of warnings) {
    assert.equal(translateWarning(w, 'ru'), w);
    const en = translateWarning(w, 'en');
    const zh = translateWarning(w, 'zh');
    assert.notEqual(en, w, `en warning не переведён: ${w}`);
    assert.notEqual(zh, w, `zh warning не переведён: ${w}`);
    if (w.includes('foo.gbr')) {
      assert.ok(en.includes('foo.gbr, bar.gbr') && en.includes('(2)'));
      assert.ok(zh.includes('foo.gbr, bar.gbr') && zh.includes('(2)'));
    }
  }
  assert.equal(translateWarning('Custom warning', 'en'), 'Custom warning');

  // 5. translateProgress (все известные из analysis/pcb.worker/geomTask/boardGeom)
  const progresses = [
    'Чтение архива…',
    'Анализ платы…',
    'Рендер платы…',
    'Парсинг сверловки…',
    'Плоттинг слоёв…',
    'Обновление отверстий…',
    'Построение 3D…',
    'Построение 3D-геометрии…',
    'Распаковка 12 файлов…',
    '3D: сверловка выбранных файлов…',
    '3D: текстолит…',
    '3D: медь (верх)…',
    '3D: медь (низ)…',
    '3D: маска (верх)…',
    '3D: маска (низ)…',
    '3D: плоттинг меди (верх)…',
    '3D: плоттинг меди (низ)…',
    '3D: плоттинг маски/шелка (верх)…',
    '3D: плоттинг маски/шелка (низ)…',
  ];
  for (const p of progresses) {
    assert.equal(translateProgress(p, 'ru'), p);
    const en = translateProgress(p, 'en');
    const zh = translateProgress(p, 'zh');
    assert.notEqual(en, p, `en progress не переведён: ${p}`);
    assert.notEqual(zh, p, `zh progress не переведён: ${p}`);
    if (p.includes('12')) {
      assert.ok(en.includes('12'));
      assert.ok(zh.includes('12'));
    }
  }
  assert.equal(translateProgress('Custom progress', 'zh'), 'Custom progress');

  // 6. Безопасность detectLocale/getLocale/setLocale в Node (включая Node 22 global navigator)
  const detected = detectLocale();
  assert.ok(LOCALES.includes(detected));
  setLocale('en');
  assert.equal(getLocale(), 'en');
  setLocale('zh');
  assert.equal(getLocale(), 'zh');
  setLocale('ru');
  assert.equal(getLocale(), 'ru');

  console.log(`OK: i18n (${ruKeys.length} ключей × 3 локали, warnings, progress, Node safety)`);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
