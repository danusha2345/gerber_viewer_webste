// Production-браузерный прогон через Playwright CLI run-code, НЕ @playwright/test.
// Из корня repo: playwright-cli open http://127.0.0.1:5178/?gvTestLabel=local
// playwright-cli snapshot; playwright-cli run-code --filename app/test/heavy-ui-regressions.js
// Для deploy открыть https://gbview.danik2files.ru/?gvTestLabel=public.
// ZIP читаются локальным Playwright controller через setInputFiles; на сервер не уходят.
// Опции query: gvTestFixtureRoot, gvTestOutput, gvTestBoards (имена через запятую),
// gvTestWarm=0, gvTestSynthetic=0, gvTestBoards=0, gvTestOutline=1, gvTestFailure=1,
// gvTestViews=2d (только обе стороны и mapping, без interaction/3D/warm).
// Outline: предварительно сгенерированные .scratch/outline-quality-{l-shape,cutout}.zip.
// Cold очищает только gv-geom-cache текущего origin.
async (page) => {
  const config = new URL(page.url());
  const base = config.searchParams.get('gvTestBase') || `${config.origin}${config.pathname}`;
  const fixtureRoot = config.searchParams.get('gvTestFixtureRoot') || '/home/danik/Projects_and_coding/gerber_viewer_webste/test-data/real';
  const output = config.searchParams.get('gvTestOutput') || '.scratch';
  const label = config.searchParams.get('gvTestLabel') || config.hostname.replaceAll('.', '-');
  const boards = config.searchParams.get('gvTestBoards') === '0' ? [] : (config.searchParams.get('gvTestBoards') || 'heavy_beagleboard_xm_6layer_allegro.zip,heavy_imx8mp_som_6layer.zip,heavy_imx8mp_evb_4layer.zip,ekf2_multilayer_6copper.zip').split(',');
  const expectedCopper = { heavy_beagleboard_xm_6layer_allegro: 6, heavy_imx8mp_som_6layer: 6, heavy_imx8mp_evb_4layer: 4, ekf2_multilayer_6copper: 6 };
  const expectedHoles = { heavy_beagleboard_xm_6layer_allegro: 1613, heavy_imx8mp_som_6layer: 1009, heavy_imx8mp_evb_4layer: 1274, ekf2_multilayer_6copper: 2995 };
  const results = [], errors = [], observedErrors = [], failures = [];
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const onPageError = (error) => { errors.push(error.message); observedErrors.push(error.message); };
  const onConsole = (message) => {
    const favicon404 = message.text().includes('404 (Not Found)') && /\/favicon\.ico(?:\?|$)/.test(message.location().url);
    if (message.type() === 'error' && !favicon404) { errors.push(message.text()); observedErrors.push(message.text()); }
  };
  page.on('pageerror', onPageError); page.on('console', onConsole);
  page.setDefaultTimeout(180000);

  // Наблюдаем реальные ответы Worker и загрузки GPU-буферов, не меняя исходники приложения.
  await page.addInitScript(() => {
    const state = window.__gvHeavy = { rpc: [], progress: [], errors: [], gl: null, held: [], holdGeom: false, synthetic: false, failGl: false };
    const contains = (part, x, y) => {
      const ps = part.positions, ix = part.indices;
      const count = ix ? ix.length : ps.length / 3;
      for (let i = 0; i < count; i += 3) {
        const a = (ix ? ix[i] : i) * 3, b = (ix ? ix[i + 1] : i + 1) * 3, c = (ix ? ix[i + 2] : i + 2) * 3;
        const cross = (u, v) => (ps[v] - ps[u]) * (y - ps[u + 1]) - (ps[v + 1] - ps[u + 1]) * (x - ps[u]);
        const s = [cross(a, b), cross(b, c), cross(c, a)];
        const area = (ps[b] - ps[a]) * (ps[c + 1] - ps[a + 1]) - (ps[b + 1] - ps[a + 1]) * (ps[c] - ps[a]);
        if (Math.abs(area) > 1e-8 && (s.every((n) => n >= -1e-7) || s.every((n) => n <= 1e-7))) return true;
      }
      return false;
    };
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args); this.calls = new Map();
        this.addEventListener('error', (e) => state.errors.push(e.message || 'Worker error'));
      }
      postMessage(message, ...args) {
        this.calls.set(message.id, { cmd: message.cmd, start: performance.now() });
        return super.postMessage(message, ...args);
      }
      set onmessage(handler) {
        super.onmessage = (event) => {
          const m = event.data, call = this.calls.get(m.id);
          if ('progress' in m) state.progress.push({ t: performance.now(), text: m.progress });
          else if (call) {
            const record = { cmd: call.cmd, ms: performance.now() - call.start, end: performance.now(), ok: m.ok };
            if (!m.ok) state.errors.push(m.error || `${call.cmd} error`);
            const r = m.result;
            if (r?.metrics) {
              Object.assign(record, { metrics: r.metrics, holes: r.holes.length, svgBytes: [r.topSvg.length, r.bottomSvg.length], viewBox: r.viewBox });
              if (r.viewBox && r.holes.length) {
                const k = (r.units === 'in' ? 25.4 : 1) / 1000;
                const [x, y, w, h] = r.viewBox.map((v) => v * k), pad = Math.max(w, h) * 0.05;
                record.insideHoleFraction = r.holes.filter((p) => p.x >= x - pad && p.x <= x + w + pad && p.y >= y - pad && p.y <= y + h + pad).length / r.holes.length;
              }
            }
            if (r?.parts) {
              Object.assign(record, { mmW: r.mmW, mmH: r.mmH, barrels: r.barrels.length,
                parts: r.parts.map((p) => ({ role: p.role, holed: p.holed, mat: p.mat, vertices: p.positions.length / 3,
                  triangles: (p.indices?.length ?? p.positions.length / 3) / 3, bytes: p.positions.byteLength + (p.indices?.byteLength || 0) + (p.normals?.byteLength || 0) })) });
              if (state.synthetic) {
                const copper = r.parts.filter((p) => p.role === 'copperTop');
                const base = r.parts.filter((p) => p.role === 'base');
                record.coverage = { ringCenter: copper.some((p) => contains(p, 0, 0)), ringBand: copper.some((p) => contains(p, 1.5, 0)),
                  drillCenter: base.some((p) => contains(p, -2.5, 0)), substrate: base.some((p) => contains(p, -3.5, 0)) };
              }
            }
            state.rpc.push(record); this.calls.delete(m.id);
          }
          if (state.holdGeom && m.result?.parts) state.held.push(() => handler(event));
          else handler(event);
        };
      }
    };
    const nativeContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      if (state.failGl && /^webgl/.test(kind)) return null;
      const gl = nativeContext.call(this, kind, ...args);
      if (gl && /^webgl/.test(kind) && !gl.__gvObserved) {
        gl.__gvObserved = true;
        const info = state.gl = { draws: 0, uploadBytes: 0, firstDraw: null, lost: false, renderer: gl.getParameter(gl.RENDERER) };
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        if (debug) info.renderer = gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
        this.addEventListener('webglcontextlost', () => { info.lost = true; state.errors.push('WebGL context lost'); });
        for (const key of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
          if (!gl[key]) continue;
          const native = gl[key].bind(gl);
          gl[key] = (...a) => { info.draws++; info.firstDraw ??= performance.now(); return native(...a); };
        }
        for (const key of ['bufferData', 'bufferSubData']) {
          const native = gl[key].bind(gl);
          gl[key] = (...a) => { const data = a[key === 'bufferData' ? 1 : 2]; info.uploadBytes += typeof data === 'number' ? data : (data?.byteLength || 0); return native(...a); };
        }
      }
      return gl;
    };
  });

  const snapshot = () => page.locator('body').ariaSnapshot();
  const state = () => page.evaluate(() => ({ ...window.__gvHeavy, held: window.__gvHeavy.held.length }));
  const waitFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const capture = async (name, locator, boardSize = 10, mustFit = false) => {
    const png = await locator.screenshot({ path: `${output}/heavy-${label}-${name}.png` });
    const pixels = await page.evaluate(async ({ base64, boardSize }) => {
      const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let board = 0; const colors = new Set();
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 14) + Math.abs(data[i + 1] - 23) + Math.abs(data[i + 2] - 38) > 50) board++;
        colors.add(`${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`);
      }
      const sample = (x, y) => { const i = (Math.round(y) * canvas.width + Math.round(x)) * 4; return Array.from(data.slice(i, i + 3)); };
      const occupied = (rgb) => Math.abs(rgb[0] - 14) + Math.abs(rgb[1] - 23) + Math.abs(rgb[2] - 38) > 50;
      let left = 0, right = 0, bottom = 0, sideCount = 0, bottomCount = 0;
      // Верхний toolbar перекрывает первые ~70px; проверяем боковые/нижнюю границы ниже него.
      for (let y = 100; y < canvas.height - 2; y += 4) { left += occupied(sample(1, y)); right += occupied(sample(canvas.width - 2, y)); sideCount++; }
      for (let x = 1; x < canvas.width - 2; x += 4) { bottom += occupied(sample(x, canvas.height - 2)); bottomCount++; }
      const occupiedEdges = { left: left / sideCount, right: right / sideCount, bottom: bottom / bottomCount };
      const scale = Math.min(canvas.width, canvas.height) / (boardSize * 1.05);
      return { width: canvas.width, height: canvas.height, boardRatio: board / (data.length / 4), colors: colors.size, occupiedEdges,
        center: sample(canvas.width / 2, canvas.height / 2), ring: sample(canvas.width / 2 + 1.5 * scale, canvas.height / 2),
        drill: sample(canvas.width / 2 - 2.5 * scale, canvas.height / 2), substrate: sample(canvas.width / 2 - 3.5 * scale, canvas.height / 2),
        plusTwo: sample(canvas.width / 2 + 2 * scale, canvas.height / 2 - 2 * scale), minusTwo: sample(canvas.width / 2 - 2 * scale, canvas.height / 2 - 2 * scale),
        minusThree: sample(canvas.width / 2 - 3 * scale, canvas.height / 2 - 3 * scale) };
    }, { base64: png.toString('base64'), boardSize });
    assert(pixels.boardRatio > 0.02 && pixels.colors > 15, `${name}: изображение пустое/однородное ${JSON.stringify(pixels)}`);
    if (mustFit) assert(Object.values(pixels.occupiedEdges).every((fraction) => fraction < 0.01), `${name}: начальный вид обрезал плату по краям ${JSON.stringify(pixels.occupiedEdges)}`);
    return pixels;
  };
  const load = async (input, expectedLayers, options = {}) => {
    errors.length = 0;
    await page.goto(base);
    if (options.clearCache) await page.evaluate(async () => {
      const databases = (await indexedDB.databases()).filter(({ name }) => name === 'gv-geom-cache');
      await Promise.all(databases.map(({ name }) => new Promise((resolve, reject) => {
        const r = indexedDB.deleteDatabase(name); r.onsuccess = resolve; r.onerror = () => reject(r.error); r.onblocked = () => reject(new Error('IndexedDB delete blocked'));
      })));
    });
    await page.evaluate((opts) => { window.__gvHeavy.synthetic = opts.synthetic; window.__gvHeavy.holdGeom = opts.holdGeom; window.__gvHeavy.failGl = opts.failGl; }, options);
    await snapshot();
    const started = Date.now();
    await page.locator('input[type=file]').setInputFiles(input);
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).waitFor();
    await snapshot();
    const mapping = await page.locator('.maprow:not(.maphead)').evaluateAll((rows) => rows.map((row) => ({
      name: row.querySelector('.fn').textContent, type: row.querySelectorAll('select')[0].value, side: row.querySelectorAll('select')[1].value,
    })));
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).click();
    await page.locator('.metrics').waitFor();
    const metricsMs = Date.now() - started;
    const copper = await page.locator('.metric').filter({ hasText: 'Слоёв меди' }).locator('.v').textContent();
    assert(Number(copper) >= expectedLayers, `Автоопределение меди: ${copper}, ожидалось >=${expectedLayers}; ${JSON.stringify(mapping)}`);
    await page.waitForFunction(() => window.__gvHeavy.rpc.some((r) => r.cmd === 'build3d'));
    const geometryReply = await page.evaluate(() => window.__gvHeavy.rpc.find((r) => r.cmd === 'build3d'));
    assert(geometryReply.ok && geometryReply.parts?.length > 0, `Worker не построил геометрию: ${JSON.stringify(geometryReply)}`);
    if (!options.holdGeom && !options.failGl) {
      await page.locator('canvas').waitFor();
      await page.waitForFunction(() => window.__gvHeavy.gl?.draws > 0);
      await waitFrames();
    }
    const report = await state();
    const analysis = report.rpc.find((r) => r.cmd === 'analyze');
    assert(!analysis.holes || analysis.insideHoleFraction >= 0.9, `Сверловка вне платы: ${JSON.stringify(analysis)}`);
    assert(!report.errors.length && (options.failGl || !errors.length), `Browser/Worker errors: ${JSON.stringify([...report.errors, ...errors])}`);
    if (!options.failGl) assert(await page.locator('.err-banner').count() === 0 && !(await page.locator('body').textContent()).includes('Ошибка 3D:'), 'UI сообщает ошибку геометрии');
    const geom = report.rpc.find((r) => r.cmd === 'build3d');
    assert(geom.parts.some((p) => p.role === 'copperTop' && p.triangles > 0), 'Нет верхней меди в GL');
    if (!options.oneSided) assert(geom.parts.some((p) => p.role === 'copperBottom' && p.triangles > 0), 'Нет нижней меди в GL');
    return { metricsMs, readyMs: Date.now() - started, mapping, ...report };
  };
  const interact = async () => {
    await snapshot();
    const canvas = page.locator('canvas');
    const rect = await canvas.boundingBox(); assert(rect?.width > 100 && rect?.height > 100, 'Canvas не видим');
    await page.evaluate(() => {
      window.__gvFrameDeltas = []; window.__gvFrameSampling = true;
      let previous = performance.now();
      const sample = (now) => { if (!window.__gvFrameSampling) return; window.__gvFrameDeltas.push(now - previous); previous = now; requestAnimationFrame(sample); };
      requestAnimationFrame(sample);
    });
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, i < 6 ? -30 : 30); await waitFrames(); }
    await page.mouse.down(); await page.mouse.move(rect.x + rect.width / 2 + 60, rect.y + rect.height / 2 + 30, { steps: 12 }); await page.mouse.up();
    if (await page.getByTitle('Вписать', { exact: true }).count()) await page.getByTitle('Вписать', { exact: true }).click();
    await waitFrames();
    return page.evaluate(() => {
      window.__gvFrameSampling = false;
      const values = window.__gvFrameDeltas.slice(1).sort((a, b) => a - b);
      return { samples: values.length, p50Ms: values[Math.floor(values.length * 0.5)], p95Ms: values[Math.floor(values.length * 0.95)], maxMs: values.at(-1) };
    });
  };

  try {
    for (const archive of boards) {
      const name = archive.replace(/\.zip$/, '');
      try {
        const cold = await load(`${fixtureRoot}/${archive}`, expectedCopper[name] || 2, { clearCache: true });
        if (expectedHoles[name] != null) assert(cold.rpc.find((r) => r.cmd === 'analyze').holes === expectedHoles[name], `Число отверстий ${archive} не совпало с корпусом`);
        // Независимый side oracle: надписи непосредственно в Gerber-геометрии EKF.
        // l0: Solder Side (L0), l1: Component Side (L1), l2..l5: Inner 1..4.
        // Это oracle данного корпуса, не правило для X2/Allegro.
        if (name === 'ekf2_multilayer_6copper') {
          const sides = ['bottom', 'top', 'inner', 'inner', 'inner', 'inner'];
          assert(sides.every((side, i) => cold.mapping.find((m) => m.name === `l${i}.grb`)?.side === side),
            'EKF физические стороны перепутаны: Gerber надписи требуют l0=Solder/bottom, l1=Component/top, l2..l5=inner');
        }
        const top = await capture(`${name}-top`, page.locator('canvas'), 10, true);
        await snapshot(); await page.getByRole('button', { name: 'Низ', exact: true }).click(); await waitFrames();
        const bottom = await capture(`${name}-bottom`, page.locator('canvas'), 10, true);
        if (config.searchParams.get('gvTestViews') === '2d') { results.push({ archive, status: 'passed', cold, top, bottom }); continue; }
        await snapshot(); await page.getByRole('button', { name: 'Верх', exact: true }).click();
        const interaction2d = await interact();
        await snapshot(); await page.getByRole('button', { name: '3D', exact: true }).click();
        await page.getByRole('button', { name: 'Перспектива', exact: true }).waitFor(); await waitFrames();
        const perspective = await capture(`${name}-3d`, page.locator('canvas'), 10, true);
        const interaction3d = await interact();
        await snapshot(); await page.getByRole('button', { name: 'Орто', exact: true }).click(); await waitFrames();
        await capture(`${name}-3d-ortho`, page.locator('canvas'));
        await snapshot(); await page.getByRole('button', { name: '← 2D', exact: true }).click(); await waitFrames();
        const warm = config.searchParams.get('gvTestWarm') === '0' ? null : await load(`${fixtureRoot}/${archive}`, expectedCopper[name] || 2);
        if (warm) await capture(`${name}-warm`, page.locator('canvas'), 10, true);
        results.push({ archive, status: 'passed', cold, warm, top, bottom, perspective, interaction2d, interaction3d });
      } catch (e) { failures.push(`${archive}: ${e.message}`); results.push({ archive, status: 'failed', error: e.message, state: await state() }); }
    }
    if (config.searchParams.get('gvTestSynthetic') !== '0') {
      // ZIP без внешней библиотеки: четыре небольших stored entry с CRC32.
      const gerber = (attribute, tools, body) => `%FSLAX24Y24*%\n%MOMM*%\n%TF.FileFunction,${attribute}*%\n${tools}\n${body}\nM02*`;
      const entries = {
        'quality-F_Cu.gbr': gerber('Copper,L1,Top', '%ADD10C,4X2*%', 'D10*\nX050000Y050000D03*'),
        'quality-B_Cu.gbr': gerber('Copper,L2,Bot', '%ADD10C,4X2*%', 'D10*\nX050000Y050000D03*'),
        'quality-Edge_Cuts.gbr': gerber('Profile,NP', '%ADD10C,0.1*%', 'D10*\nX0Y0D02*\nX100000Y0D01*\nX100000Y100000D01*\nX0Y100000D01*\nX0Y0D01*'),
        'quality.drl': 'M48\nMETRIC,TZ\nT01C1.0\n%\nG90\nT01\nX2.5Y5.0\nM30',
      };
      const chunks = [], directory = []; let offset = 0;
      for (const [name, text] of Object.entries(entries)) {
        const filename = Buffer.from(name), bytes = Buffer.from(text); let crc = 0xffffffff;
        for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
        crc = (crc ^ 0xffffffff) >>> 0;
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(filename.length, 26);
        chunks.push(local, filename, bytes);
        const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
        central.writeUInt32LE(crc, 16); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
        directory.push(central, filename); offset += local.length + filename.length + bytes.length;
      }
      const central = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
      const input = { name: 'quality-aperture-drill.zip', mimeType: 'application/zip', buffer: Buffer.concat([...chunks, central, end]) };
      try {
        const report = await load(input, 2, { synthetic: true, holdGeom: true, clearCache: true });
        const svg = await capture('quality-svg', page.locator('.viewer-stage'));
        await page.evaluate(() => { const s = window.__gvHeavy; s.holdGeom = false; s.held.splice(0).forEach((reply) => reply()); });
        await page.locator('canvas').waitFor(); await page.waitForFunction(() => window.__gvHeavy.gl?.draws > 0); await waitFrames();
        const gl = await capture('quality-gl', page.locator('canvas'));
        const coverage = report.rpc.find((r) => r.cmd === 'build3d').coverage;
        assert(!coverage.ringCenter && coverage.ringBand && !coverage.drillCenter && coverage.substrate, `Aperture/drill geometry: ${JSON.stringify(coverage)}`);
        const luminance = (rgb) => rgb.reduce((a, b) => a + b, 0);
        assert(luminance(svg.ring) > luminance(svg.center) + 40, `SVG: отверстие апертуры залито: ${JSON.stringify(svg)}`);
        assert(luminance(svg.drill) < luminance(svg.substrate) - 20, `SVG: сверловка не пробита: ${JSON.stringify(svg)}`);
        assert(luminance(gl.ring) > luminance(gl.center) + 40, `GL: отверстие апертуры залито: ${JSON.stringify(gl)}`);
        assert(luminance(gl.drill) < luminance(gl.substrate) - 20, `GL: сверловка не пробита: ${JSON.stringify(gl)}`);
        results.push({ archive: input.name, status: 'passed', report, coverage, svg, gl });
      } catch (e) { failures.push(`quality fixture: ${e.message}`); results.push({ archive: input.name, status: 'failed', error: e.message, state: await state() }); }
    }
    if (config.searchParams.get('gvTestOutline') === '1') {
      const scratch = `${fixtureRoot}/../../.scratch`;
      const background = (rgb) => rgb.every((v, i) => Math.abs(v - [14, 23, 38][i]) <= 4);
      for (const shape of ['l-shape', 'cutout']) {
        try {
          const report = await load(`${scratch}/outline-quality-${shape}.zip`, 1, { clearCache: true, oneSided: true });
          await snapshot();
          await page.locator('.layer-item').filter({ hasText: 'board.drl' }).locator('input').uncheck(); await waitFrames();
          const pixels = await capture(`outline-${shape}-drill-off`, page.locator('canvas'), 8.1);
          assert(!background(shape === 'cutout' ? pixels.minusThree : pixels.minusTwo), `${shape}: исчезла подложка внутри контура`);
          assert(background(shape === 'l-shape' ? pixels.plusTwo : pixels.center), `${shape}: контур/внутренний вырез залит при drillOFF: ${JSON.stringify(pixels)}`);
          results.push({ archive: `outline-${shape}`, status: 'passed', report, pixels });
        } catch (e) { failures.push(`outline-${shape}: ${e.message}`); results.push({ archive: `outline-${shape}`, status: 'failed', error: e.message, state: await state() }); }
      }
    }
    if (config.searchParams.get('gvTestFailure') === '1') {
      const previousObserved = observedErrors.length;
      try {
        const report = await load(`${fixtureRoot}/../generated/synthetic_2layer_50x30.zip`, 2, { failGl: true });
        await page.locator('.viewer-stage svg').waitFor(); await snapshot();
        assert(await page.getByRole('button', { name: '3D', exact: true }).isDisabled(), 'GL failure не отключил 3D');
        const pixels = await capture('forced-gl-failure-svg', page.locator('.viewer-stage'), 50);
        assert((await page.locator('.err-banner').textContent()).includes('Можно продолжить в 2D'), 'Нет понятного сообщения SVG fallback');
        const controlledConsoleErrors = [...errors];
        assert(controlledConsoleErrors.every((error) => /Error creating WebGL context/.test(error)), `Посторонние ошибки при forcedGLfail: ${JSON.stringify(controlledConsoleErrors)}`);
        errors.length = 0;
        observedErrors.splice(previousObserved);
        results.push({ archive: 'forced-gl-failure', status: 'passed', report, pixels, controlledConsoleErrors });
      } catch (e) { failures.push(`forced-gl-failure: ${e.message}`); results.push({ archive: 'forced-gl-failure', status: 'failed', error: e.message, state: await state() }); }
    }
    const assets = await page.locator('script[src],link[rel=stylesheet][href]').evaluateAll((nodes) => nodes.map((node) => node.src || node.href));
    const report = { base, assets, fixtureRoot, label, scope: 'Chrome automation; screenshots and CPU/GPU submission observed. Headless/SwiftShader is not acceptance on a physical GPU.', passed: results.filter((r) => r.status === 'passed').length, failures, browserErrors: observedErrors, results };
    // JSON artifact without filesystem access in run-code sandbox.
    const downloading = page.waitForEvent('download');
    await page.evaluate((report) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'heavy-ui-report.json'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, report);
    await (await downloading).saveAs(`${output}/heavy-${label}-report.json`);
    assert(failures.length === 0 && observedErrors.length === 0, `Heavy UI regression gate: ${JSON.stringify({ failures, browserErrors: observedErrors })}`);
    return report;
  } finally {
    page.removeListener('pageerror', onPageError); page.removeListener('console', onConsole);
  }
}
