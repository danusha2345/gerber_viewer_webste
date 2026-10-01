// Браузерные регрессии через Playwright CLI run-code, preview: http://127.0.0.1:5178.
// Из корня проекта: playwright-cli open http://127.0.0.1:5178/demo.html
// затем snapshot и run-code с содержимым этого файла. Это не @playwright/test spec.
// Fixtures читаются по HTTP; PNG сохраняются в project-local .scratch/.
async (page) => {
  const base = 'http://127.0.0.1:5178';
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const failures = [];
  const onPageError = (error) => failures.push(error.message);
  page.on('pageerror', onPageError);
  const results = [];
  const check = (name, details) => { results.push({ name, ...details }); console.log('PASS', name, details); };

  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.__gvHeldReplies = [];
    window.__gvHeldMeta = null;
    window.__gvPngExports = [];
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); this.heldIds = new Set(); }
      postMessage(message, ...args) {
        if (message.cmd === 'analyze' && window.__gvHoldNextAnalyze) {
          window.__gvHoldNextAnalyze = false;
          this.heldIds.add(message.id);
        }
        return super.postMessage(message, ...args);
      }
      set onmessage(handler) {
        super.onmessage = (event) => {
          if (this.heldIds.has(event.data.id) && !('progress' in event.data)) {
            window.__gvHeldMeta = { id: event.data.id, metrics: event.data.result?.metrics };
            // Сохраняем handler даже после terminate(), чтобы доставить уже полученный старый ответ.
            window.__gvHeldReplies.push(() => handler(event));
          } else handler(event);
        };
      }
    };
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      if (blob instanceof Blob && blob.type === 'image/png') {
        blob.arrayBuffer().then(async (buffer) => {
          const bytes = new Uint8Array(buffer);
          const view = new DataView(buffer);
          let physical = null;
          for (let offset = 8; offset + 12 <= bytes.length;) {
            const length = view.getUint32(offset);
            const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
            if (type === 'pHYs') physical = { x: view.getUint32(offset + 8), y: view.getUint32(offset + 12), unit: bytes[offset + 16] };
            offset += length + 12;
          }
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
          window.__gvPngExports.push({
            width: view.getUint32(16), height: view.getUint32(20), physical,
            sha256: Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join(''),
          });
        });
      }
      return createObjectURL(blob);
    };
  });

  try {
    const [responseA, responseB] = await Promise.all([
      page.request.get(`${base}/test-data/synthetic_4layer_80x60.zip`),
      page.request.get(`${base}/test-data/synthetic_2layer_50x30.zip`),
    ]);
    assert(responseA.ok() && responseB.ok(), 'HTTP fixtures недоступны');
    const [bytesA, bytesB] = await Promise.all([responseA.body(), responseB.body()]);
    await page.goto(`${base}/demo.html`);
    await page.getByText('Вьювер готов ✓', { exact: true }).waitFor();
    await page.locator('body').ariaSnapshot();
    const iframe = await page.locator('iframe[title="Gerber Viewer"]').elementHandle();
    const frame = await iframe.contentFrame();
    assert(frame, 'iframe вьювера отсутствует');
    const snapshot = async () => { await frame.locator('body').ariaSnapshot(); };
    const state = () => page.evaluate(async () => {
      const file = document.querySelector('form input[type=file]').files[0];
      const hash = file ? new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())) : null;
      return {
        fields: Array.from(document.querySelectorAll('input[readonly]'), (input) => input.value),
        file: file ? { name: file.name, size: file.size, sha256: Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('') } : null,
      };
    });
    const sha256 = (bytes) => page.evaluate(async (input) => {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(input)));
      return Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('');
    }, Array.from(bytes));
    const waitForEmpty = () => page.waitForFunction(() =>
      Array.from(document.querySelectorAll('input[readonly]')).every((input) => input.value === '') &&
      document.querySelector('form input[type=file]').files.length === 0);
    const quote = async () => {
      await snapshot();
      await frame.getByRole('button', { name: 'Рассчитать стоимость →', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('form input[type=file]').files.length === 1);
      return state();
    };
    const apply = async (dimensions) => {
      await frame.getByRole('button', { name: 'Применить маппинг →', exact: true }).waitFor();
      await snapshot();
      await frame.getByRole('button', { name: 'Применить маппинг →', exact: true }).click();
      await frame.getByText(dimensions, { exact: true }).waitFor();
      await snapshot();
    };
    const reset = async () => {
      await snapshot();
      await frame.getByRole('button', { name: 'Новый файл', exact: true }).click();
      await waitForEmpty();
      await frame.locator('input[type=file]').waitFor({ state: 'attached' });
      await snapshot();
      const current = await state();
      assert(current.fields.every((value) => value === '') && current.file === null, 'Reset оставил предыдущую заявку');
    };
    const exportPng = async (name) => {
      const count = await frame.evaluate(() => window.__gvPngExports.length);
      await snapshot();
      const downloading = page.waitForEvent('download');
      await frame.getByRole('button', { name: 'PNG', exact: true }).click();
      const download = await downloading;
      await download.saveAs(`.scratch/${name}`);
      await frame.waitForFunction((previous) => window.__gvPngExports.length > previous, count);
      return { ...(await frame.evaluate(() => window.__gvPngExports.at(-1))), filename: download.suggestedFilename() };
    };

    const maliciousName = 'board<img src=data:, onerror=window.__gerberXss=1>.zip';
    await snapshot();
    await frame.locator('input[type=file]').setInputFiles({ name: maliciousName, mimeType: 'application/zip', buffer: bytesA });
    await apply('80 × 60');
    const quotedA = await quote();
    assert(quotedA.file.name === maliciousName && quotedA.file.sha256 === await sha256(bytesA), 'Заявка A прикрепила другой ZIP');
    assert(await page.evaluate(() => window.__gerberXss !== 1 && document.querySelectorAll('#file-status img').length === 0), 'Имя ZIP выполнило JavaScript или создало img');
    assert((await page.locator('#file-status').textContent()).includes(maliciousName), 'Имя ZIP должно отображаться буквально');
    check('XSS filename: текст без выполнения и HTML-элементов', { file: quotedA.file });

    await frame.locator('canvas').waitFor({ timeout: 60000 });
    await snapshot();
    await frame.evaluate(() => { window.__gvHoldNextAnalyze = true; });
    await frame.getByRole('checkbox', { name: 'synthetic_4layer_80x60-F_Cu.gbr Медь верх', exact: true }).uncheck();
    await frame.waitForFunction(() => window.__gvHeldReplies.length === 1);
    const held = await frame.evaluate(() => window.__gvHeldMeta);
    assert(held.metrics.length === 80 && held.metrics.width === 60, 'Не задержан анализ старой платы A');
    await reset();
    check('Reset немедленно очищает поля и файловое вложение', await state());
    await frame.locator('input[type=file]').setInputFiles({ name: 'board-B.zip', mimeType: 'application/zip', buffer: bytesB });
    await frame.getByRole('button', { name: 'Применить маппинг →', exact: true }).waitFor();
    await snapshot();
    await waitForEmpty();
    check('Новая загрузка до анализа сохраняет пустую заявку', await state());
    await apply('50 × 30');
    await page.waitForFunction(() => document.querySelector('#calc-length').value === '50.0');
    const previewB = await state();
    assert(previewB.file === null && previewB.fields[0] === '50.0' && previewB.fields[1] === '30.0', 'Превью B сохранило ZIP или параметры A');
    check('Превью B после заявки A: новые метрики, пустое файловое поле', previewB);

    const before = await exportPng('ui-regression-before.png');
    await frame.evaluate(() => window.__gvHeldReplies.shift()());
    // Два кадра позволяют отработать continuation старого Promise и обновлению Preact.
    await frame.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await frame.getByText('50 × 30', { exact: true }).isVisible(), 'Старый ответ заменил параметры B');
    const after = await exportPng('ui-regression-after.png');
    assert(before.sha256 === after.sha256 && before.width === after.width && before.height === after.height, 'Старый Worker ответ подменил PNG');
    assert(after.filename === 'board-B-top.png', 'PNG получил имя другого архива');
    assert(after.physical?.unit === 1 && Math.abs(after.physical.x * 0.0254 - 1200) < 1, 'PNG потерял 1200 DPI');
    assert(Math.abs(after.width * 25.4 / 1200 - 50) < 0.5 && Math.abs(after.height * 25.4 / 1200 - 30) < 0.5, 'PNG содержит размеры старой платы');
    check('Задержанный ответ A после загрузки B не меняет PNG', { held, before, after });

    const quotedB = await quote();
    assert(quotedB.file.name === 'board-B.zip' && quotedB.file.size === bytesB.length && quotedB.file.sha256 === await sha256(bytesB), 'Заявка B прикрепила ZIP другой платы');
    check('Заявка B: побайтово исходный ZIP', quotedB);
    await frame.locator('canvas').waitFor({ timeout: 60000 });
    for (let i = 0; i < 3; i++) {
      await snapshot();
      await frame.getByRole('button', { name: '3D', exact: true }).click();
      await frame.getByRole('button', { name: 'Перспектива', exact: true }).waitFor();
      await snapshot();
      await frame.getByRole('button', { name: '← 2D', exact: true }).click();
      await frame.getByRole('button', { name: 'Низ', exact: true }).waitFor();
    }
    await snapshot();
    await frame.getByRole('button', { name: 'Низ', exact: true }).click();
    await frame.getByRole('button', { name: 'Верх', exact: true }).click();
    await frame.getByRole('button', { name: '3D', exact: true }).click();
    await frame.getByRole('button', { name: 'Перспектива', exact: true }).waitFor();
    await reset();
    await frame.locator('input[type=file]').setInputFiles({ name: 'board-C.zip', mimeType: 'application/zip', buffer: bytesA });
    await apply('80 × 60');
    await frame.locator('canvas').waitFor({ timeout: 60000 });
    assert(await frame.locator('.err-banner').count() === 0, 'UI показал ошибку после смены режимов/платы');
    assert(!(await frame.locator('body').textContent()).includes('Ошибка 3D:'), 'GL не восстановился после смены платы');
    assert(failures.length === 0, `Ошибки browser pageerror: ${failures.join('; ')}`);
    check('Быстрые 2D/3D и новая плата после обновления Preact', { canvasCount: await frame.locator('canvas').count(), pageErrors: failures });
    return { passed: results.length, results };
  } finally {
    page.removeListener('pageerror', onPageError);
  }
}
