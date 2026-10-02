// Сфокусированная браузерная регрессия через Playwright CLI run-code.
// Из корня repo: playwright-cli open http://127.0.0.1:5178/?gvDrillLabel=local
// snapshot; run-code --filename app/test/drill-visibility-ui.js
// gvDrillObserve=1 сохраняет baseline без остановки по ожидаемым failures.
// gvDrillCases=camera,rapid позволяет повторить только уточнённые проверки.
// ZIP создаётся в памяти, input file остаётся локальным: данные на сервер не отправляются.
async (page) => {
  const config = new URL(page.url()), base = `${config.origin}${config.pathname}`;
  const label = config.searchParams.get('gvDrillLabel') || config.hostname.replaceAll('.', '-');
  const output = config.searchParams.get('gvDrillOutput') || '.scratch';
  const observe = config.searchParams.get('gvDrillObserve') === '1';
  const cases = (config.searchParams.get('gvDrillCases') || '2d,3d,svg,mapping,rapid').split(',');
  const results = [], failures = [], browserErrors = [];
  const check = (condition, message) => { if (!condition) failures.push(message); };
  const onPageError = (error) => browserErrors.push(error.message);
  page.on('pageerror', onPageError);
  page.setDefaultTimeout(90000);
  const gerber = (attribute, tools, body) => `%FSLAX24Y24*%\n%MOMM*%\n%TF.FileFunction,${attribute}*%\n${tools}\n${body}\nM02*`;
  const copper = gerber('Copper,L1,Top', '%ADD10C,6*%\n%ADD11C,4X2*%', 'D10*\nX050000Y060000D03*\nX150000Y060000D03*\nD11*\nX100000Y030000D03*');
  const entries = {
    'visibility-F_Cu.gbr': copper,
    'visibility-B_Cu.gbr': copper.replace('Copper,L1,Top', 'Copper,L2,Bot'),
    'visibility-F_Mask.gbr': gerber('Soldermask,Top', '%ADD10C,6*%\n%ADD11C,4*%', 'D10*\nX050000Y060000D03*\nX150000Y060000D03*\nD11*\nX100000Y030000D03*'),
    'visibility-B_Mask.gbr': gerber('Soldermask,Bot', '%ADD10C,6*%\n%ADD11C,4*%', 'D10*\nX050000Y060000D03*\nX150000Y060000D03*\nD11*\nX100000Y030000D03*'),
    'visibility-Edge_Cuts.gbr': gerber('Profile,NP', '%ADD10C,0.1*%', 'D10*\nX0Y0D02*\nX200000Y0D01*\nX200000Y120000D01*\nX0Y120000D01*\nX0Y0D01*\nX090000Y090000D02*\nX110000Y090000D01*\nX110000Y110000D01*\nX090000Y110000D01*\nX090000Y090000D01*'),
    'visibility-PTH.drl': 'M48\nMETRIC,TZ\nT01C2.4\n%\nG90\nT01\nX5.0Y6.0\nM30',
    'visibility-NPTH.drl': 'M48\nMETRIC,TZ\nT01C2.4\n%\nG90\nT01\nX15.0Y6.0\nM30',
    'visibility-Slots.drl': 'M48\nMETRIC,TZ\nT01C1.2\n%\nG90\nT01\nG00X9.0Y6.0\nM15\nG01X11.0Y6.0\nM16\nM30',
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
  const fixture = { name: 'drill-visibility.zip', mimeType: 'application/zip', buffer: Buffer.concat([...chunks, central, end]) };
  await page.addInitScript(() => {
    if (window.__gvDrill) return; // повторный CLI run-code не добавляет второй слой перехватчиков
    const state = window.__gvDrill = { held: [], holdGeom: false, calls: [], replies: [], lastAnalyze: null, matrices: {}, progress: [] };
    const nativeContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      const gl = nativeContext.call(this, kind, ...args);
      if (gl && /^webgl/.test(kind) && !gl.__gvDrillObserved) {
        gl.__gvDrillObserved = true; const names = new WeakMap();
        const getLocation = gl.getUniformLocation.bind(gl), matrix = gl.uniformMatrix4fv.bind(gl);
        gl.getUniformLocation = (program, name) => { const location = getLocation(program, name); if (location) names.set(location, name); return location; };
        gl.uniformMatrix4fv = (location, transpose, values, ...rest) => {
          const name = names.get(location); if (name === 'projectionMatrix' || name === 'modelViewMatrix') state.matrices[name] = Array.from(values);
          return matrix(location, transpose, values, ...rest);
        };
      }
      return gl;
    };
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); this.calls = new Map(); }
      postMessage(message, ...args) { this.calls.set(message.id, message.cmd); state.calls.push({ id: message.id, cmd: message.cmd, mapping: message.mapping?.map(({ name, type, enabled }) => ({ name, type, enabled })) }); return super.postMessage(message, ...args); }
      set onmessage(handler) {
        super.onmessage = (event) => {
          const message = event.data;
          if ('progress' in message) state.progress.push({ id: message.id, cmd: this.calls.get(message.id), text: message.progress });
          if (!('progress' in message)) {
            state.replies.push({ id: message.id, cmd: this.calls.get(message.id), ok: message.ok });
            if (message.result?.metrics) state.lastAnalyze = { metrics: message.result.metrics, viewBox: message.result.viewBox };
          }
          if (state.holdGeom && message.result?.parts) state.held.push(() => handler(event));
          else handler(event);
        };
      }
    };
  });
  const snapshot = () => page.locator('body').ariaSnapshot();
  const settle = () => page.evaluate(() => new Promise((resolve) => {
    let count = 30; const frame = () => --count ? requestAnimationFrame(frame) : resolve(); requestAnimationFrame(frame);
  }));
  const controls = () => ({
    a: page.locator('.layer-item').filter({ hasText: 'visibility-PTH.drl' }).locator('input'),
    b: page.locator('.layer-item').filter({ hasText: 'visibility-NPTH.drl' }).locator('input'),
    c: page.locator('.layer-item').filter({ hasText: 'visibility-Slots.drl' }).locator('input'),
  });
  const capture = async (name, locator, projection, mirrored = false) => {
    await settle();
    const path = `${output}/drill-${label}-${name}.png`;
    const png = await locator.screenshot({ path });
    const pixels = await page.evaluate(async ({ base64, projection, mirrored }) => {
      const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f2f4f8'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const dims = [20.1, 12.1], aspect = canvas.width / canvas.height, tan = Math.tan(Math.PI / 8), angle = Math.PI / 18;
      const distance = Math.max(dims[1], dims[0] / aspect) * 0.6 / tan + 0.8;
      const project = (x, y) => {
        if (projection === '3d') {
          // Стандартная камера приложения: ~10° от нормали, перспектива 45°.
          const px = x, worldY = 0.4, worldZ = -y;
          const screenY = worldY * Math.sin(angle) - worldZ * Math.cos(angle);
          const depth = distance - worldY * Math.cos(angle) - worldZ * Math.sin(angle);
          const scale = canvas.height / (2 * tan * depth);
          return [canvas.width / 2 + px * scale, canvas.height / 2 - screenY * scale];
        }
        const scale = Math.min(canvas.width / dims[0], canvas.height / dims[1]) / (projection === 'png' ? 1 : 1.05);
        return [canvas.width / 2 + (mirrored ? -x : x) * scale, canvas.height / 2 - y * scale];
      };
      const sample = (x, y) => {
        const [px, py] = project(x, y), colors = [];
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
          const i = (Math.round(py + dy) * canvas.width + Math.round(px + dx)) * 4; colors.push(Array.from(data.slice(i, i + 3)));
        }
        return { point: [px, py], rgb: [0, 1, 2].map((i) => colors.map((rgb) => rgb[i]).sort((a, b) => a - b)[12]) };
      };
      const white = (rgb) => rgb.every((v, i) => Math.abs(v - [242, 244, 248][i]) < 8);
      let occupied = 0, count = 0;
      // В desktop screenshot canvas попадает плавающий toolbar; исключаем его из проверки пустого вида.
      for (let y = 90; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
        const i = (y * canvas.width + x) * 4; count++; if (!white(Array.from(data.slice(i, i + 3)))) occupied++;
      }
      return { width: canvas.width, height: canvas.height, a: sample(-5, 0), b: sample(5, 0), cutout: sample(0, 4),
        aperture: sample(0, -3), ring: sample(1.5, -3), slot: sample(0, 0), substrate: sample(0, 1.5), occupiedRatio: occupied / count };
    }, { base64: png.toString('base64'), projection, mirrored });
    return { ...pixels, screenshot: path };
  };
  const white = ({ rgb }) => rgb.every((v, i) => Math.abs(v - [242, 244, 248][i]) < 8);
  const sameRgb = (a, b) => a.rgb.every((v, i) => Math.abs(v - b.rgb[i]) < 8);
  const verify = (tag, pixel, a, b, slot = true) => {
    check(white(pixel.a) === a, `${tag}: PTH должен быть ${a ? 'сквозным' : 'закрытым'}, ${JSON.stringify(pixel.a)}`);
    check(white(pixel.b) === b, `${tag}: NPTH должен быть ${b ? 'сквозным' : 'закрытым'}, ${JSON.stringify(pixel.b)}`);
    check(white(pixel.slot) === slot, `${tag}: паз должен быть ${slot ? 'сквозным' : 'закрытым'}, ${JSON.stringify(pixel.slot)}`);
    check(white(pixel.cutout), `${tag}: контурный внутренний вырез должен сохраниться`);
    check(!sameRgb(pixel.aperture, pixel.ring), `${tag}: hole апертуры меди должен сохраниться`);
  };
  const metrics = async () => page.locator('.metrics').textContent();
  const change = async (checkbox, enabled) => {
    await snapshot(); await checkbox.setChecked(enabled); await settle();
    // SVG worker-ответ асинхронен, GL может перестроить геометрию выбранной сверловки.
    await page.waitForFunction(() => !document.querySelector('.viewer-loading'));
    await settle();
  };
  const runMode = async (mode) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base); await page.evaluate((hold) => { window.__gvDrill.holdGeom = hold; }, mode === 'svg');
    await snapshot(); await page.locator('input[type=file]').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).waitFor(); await snapshot();
    if (mode === 'mapping') {
      await page.locator('.maprow').filter({ hasText: 'visibility-PTH.drl' }).locator('input').uncheck();
      await page.locator('.maprow').filter({ hasText: 'visibility-Slots.drl' }).locator('input').uncheck();
    }
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).click();
    const locator = mode === 'svg' ? page.locator('.viewer-stage') : page.locator('canvas');
    await locator.waitFor();
    if (mode !== 'svg') await page.waitForFunction(() => !document.querySelector('.viewer-loading'));
    await snapshot();
    if (mode === '3d' || mode === 'camera') { await page.getByRole('button', { name: '3D', exact: true }).click(); await page.getByRole('button', { name: 'Перспектива', exact: true }).waitFor(); }
    await page.getByRole('button', { name: 'Белый', exact: true }).click();
    const initialGeometry = await page.evaluate(() => {
      const state = window.__gvDrill, call = state.calls.find(({ cmd }) => cmd === 'build3d');
      return { id: call?.id, progress: state.progress.filter(({ id }) => id === call?.id).map(({ text }) => text) };
    });
    if (mode === '3d' && cases.includes('2d')) {
      check(initialGeometry.progress.length > 0 && !initialGeometry.progress.some((text) => /^3D: (текстолит|медь|маска)/.test(text)), '3d/warm-cache: после первого полного прогона geometry должна загружаться из кеша');
    }
    const frozen = await metrics(), record = { mode, initialGeometry, states: [] };
    const test = async (tag, a, b, slot = true) => {
      const pixels = await capture(`${mode}-${tag}`, locator, mode);
      verify(`${mode}/${tag}`, pixels, a, b, slot); record.states.push({ tag, a, b, slot, pixels });
      check(await metrics() === frozen, `${mode}/${tag}: переключение видимости изменило метрики`);
    };
    const { a, b, c } = controls();
    if (mode !== 'camera') {
      if (mode === 'mapping') {
        await test('mapped-PTH-slot-off', false, true, false); await change(a, true);
        await test('mapped-slot-off-PTH-restored', true, true, false); await change(c, true);
      }
      await test('both-on', true, true);
      await change(a, false); await test('PTH-off', false, true);
      await change(b, false); await test('both-off', false, false);
      await change(a, true); await test('PTH-plus-slot', true, false);
      await change(c, false); await test('slots-off', true, false, false);
      await change(b, true); await test('only-slots-off', true, true, false);
      await change(c, true); await test('slots-restored', true, true, true);
      await snapshot(); await page.getByRole('button', { name: 'Ничего', exact: true }).click(); await settle();
      await page.waitForFunction(() => !document.querySelector('.viewer-loading')); await settle();
      const empty = await capture(`${mode}-none`, locator, mode); record.states.push({ tag: 'none', pixels: empty });
      if (mode !== 'svg') check(empty.occupiedRatio < 0.005, `${mode}/none: «Ничего» должно скрыть плату, занято ${empty.occupiedRatio}`);
      else {
        // SVG сохраняет подложку контура как ориентир размера при выключенных слоях материалов.
        check(!white(empty.a) && !white(empty.b) && !white(empty.slot) && sameRgb(empty.aperture, empty.ring), 'svg/none: сверловка и все материалы должны исчезнуть');
      }
      check(await metrics() === frozen, `${mode}/none: изменились метрики`);
      await snapshot(); await page.getByRole('button', { name: 'Все', exact: true }).click(); await settle();
      await page.waitForFunction(() => !document.querySelector('.viewer-loading')); await settle();
      await test('all-restored', true, true);
      if (mode === '2d') {
        await snapshot(); await page.getByRole('button', { name: 'Низ', exact: true }).click();
        const pixels = await capture('2d-bottom-both-on', locator, mode, true); verify('2d/bottom', pixels, true, true);
        await change(a, false); const hidden = await capture('2d-bottom-PTH-off', locator, mode, true); verify('2d/bottom/PTH-off', hidden, false, true);
        record.bottom = { pixels, hidden };
      }
    }
    if (mode === '3d' || mode === 'camera') {
      // После орто-зумирования и поворота пересборка сверловки сохраняет canvas и реальные матрицы камеры на GPU.
      await change(a, true); await change(b, true); await change(c, true);
      await snapshot(); await page.getByRole('button', { name: 'Орто', exact: true }).click(); await settle();
      const canvas = await locator.elementHandle();
      await page.evaluate(() => { window.__gvDrill.originalCanvas = document.querySelector('canvas'); });
      const rect = await locator.boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      await page.mouse.move(x, y); await page.mouse.wheel(0, -200); await settle();
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 35, y + 10, { steps: 5 }); await page.mouse.up(); await settle();
      let before = await page.evaluate(() => window.__gvDrill.matrices), stationary = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        await settle(); const current = await page.evaluate(() => window.__gvDrill.matrices);
        stationary = ['projectionMatrix', 'modelViewMatrix'].every((name) => before[name]?.length === 16 && current[name]?.length === 16 && before[name].every((value, i) => Math.abs(value - current[name][i]) < 0.00001));
        before = current; if (stationary) break;
      }
      check(stationary, `${mode}/camera: orbit damping не остановился до проверки`);
      await change(a, false);
      const after = await page.evaluate(() => window.__gvDrill.matrices);
      check(await canvas.evaluate((element) => element === document.querySelector('canvas')) && await page.evaluate(() => window.__gvDrill.originalCanvas === document.querySelector('canvas')), `${mode}/camera: drill toggle replaced canvas`);
      check(await page.getByRole('button', { name: 'Орто', exact: true }).getAttribute('class') === 'on', `${mode}/camera: drill toggle reset projection`);
      for (const name of ['projectionMatrix', 'modelViewMatrix']) {
        check(before[name]?.length === 16 && after[name]?.length === 16 && before[name].every((value, i) => Math.abs(value - after[name][i]) < 0.0001), `${mode}/camera: changed ${name}`);
      }
      record.camera = { before, after, screenshot: `${output}/drill-${label}-3d-ortho-preserved.png` };
      await locator.screenshot({ path: record.camera.screenshot });
      // PNG использует обновлённый SVG, даже если видимость менялась в 3D.
      await snapshot(); await page.getByRole('button', { name: '← 2D', exact: true }).click(); await settle();
      const exporting = page.waitForEvent('download'); await page.getByRole('button', { name: 'PNG', exact: true }).click();
      const download = await exporting, stream = await download.createReadStream(), bytes = [];
      for await (const chunk of stream) bytes.push(chunk);
      const pixels = await capture('3d-PTH-off-export', { screenshot: async ({ path }) => { await download.saveAs(path); return Buffer.concat(bytes); } }, 'png');
      verify(`${mode}/PNG after toggle`, pixels, false, true); record.png = pixels;
    }
    record.status = failures.some((failure) => failure.startsWith(`${mode}/`)) ? 'failed' : 'passed'; results.push(record);
  };
  const rapidInitialBuild = async () => {
    await page.goto(base); await page.evaluate(() => { window.__gvDrill.holdGeom = true; });
    await snapshot(); await page.locator('input[type=file]').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).waitFor(); await snapshot();
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).click();
    await page.locator('.viewer-stage svg').waitFor(); await page.waitForFunction(() => window.__gvDrill.held.length > 0);
    const { a, b, c } = controls(); await snapshot();
    await b.uncheck(); await c.uncheck(); await a.uncheck(); await a.check();
    await settle();
    check(await page.evaluate(() => window.__gvDrill.calls.filter(({ cmd }) => cmd === 'build3d').length) === 1, 'rapid/queue: тяжёлые сборки должны выполняться по одной');
    // После старой RPC завершится только последняя очередь выбранных файлов. Старую геометрию показывать нельзя.
    await page.evaluate(() => { window.__gvDrill.oldReply = window.__gvDrill.held.shift(); window.__gvDrill.oldReply(); });
    await page.waitForFunction(() => {
      const state = window.__gvDrill, builds = state.calls.filter(({ cmd }) => cmd === 'build3d');
      return builds.length >= 2 && state.held.length > 0 && state.replies.some((reply) => reply.id === builds.at(-1).id && reply.cmd === 'build3d');
    }, null, { timeout: observe ? 5000 : 90000 });
    const calls = await page.evaluate(() => window.__gvDrill.calls.filter(({ cmd }) => cmd === 'build3d'));
    check(await page.locator('canvas').count() === 0, 'rapid/queue: старая геометрия показана до актуального результата');
    const selected = calls.at(-1).mapping.filter(({ type, enabled }) => type === 'drill' && enabled).map(({ name }) => name);
    check(selected.length === 1 && selected[0] === 'visibility-PTH.drl', `rapid/queue: сборка получила старый mapping ${JSON.stringify(selected)}`);
    await page.evaluate(() => { const state = window.__gvDrill; state.holdGeom = false; state.held.splice(0).forEach((reply) => reply()); });
    await page.locator('canvas').waitFor(); await page.waitForFunction(() => !document.querySelector('.viewer-loading'));
    await snapshot(); await page.getByRole('button', { name: 'Белый', exact: true }).click();
    const pixels = await capture('rapid-initial-build-final', page.locator('canvas'), '2d');
    verify('rapid/initial build', pixels, true, false, false);
    await page.evaluate(() => window.__gvDrill.oldReply()); await settle();
    const late = await capture('rapid-late-old-reply', page.locator('canvas'), '2d'); verify('rapid/late old reply', late, true, false, false);
    results.push({ mode: 'rapid', status: failures.some((failure) => failure.startsWith('rapid/')) ? 'failed' : 'passed', calls, pixels });
  };
  try {
    for (const mode of cases.filter((name) => name !== 'rapid')) {
      try { await runMode(mode); }
      catch (error) { failures.push(`${mode}/runtime: ${error.message}`); results.push({ mode, status: 'failed', error: error.message }); await page.screenshot({ path: `${output}/drill-${label}-${mode}-failure.png` }); }
    }
    try { if (cases.includes('rapid')) await rapidInitialBuild(); }
    catch (error) { failures.push(`rapid/runtime: ${error.message}`); results.push({ mode: 'rapid', status: 'failed', error: error.message }); }
    const assets = await page.locator('script[src],link[rel=stylesheet][href]').evaluateAll((elements) => elements.map((element) => element.src || element.href));
    const report = { base, label, observe, cases, assets, passed: results.filter((result) => result.status === 'passed').length, failures, browserErrors, results };
    const downloading = page.waitForEvent('download');
    await page.evaluate((report) => { const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })); const link = document.createElement('a'); link.href = url; link.download = 'drill-ui-report.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }, report);
    await (await downloading).saveAs(`${output}/drill-${label}-report.json`);
    if (!observe && (failures.length || browserErrors.length)) throw new Error(`Drill UI regression gate: ${JSON.stringify({ failures, browserErrors })}`);
    return { base, label, passed: report.passed, failures, browserErrors, report: `${output}/drill-${label}-report.json` };
  } finally { page.removeListener('pageerror', onPageError); }
}
