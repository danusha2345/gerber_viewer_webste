// Мобильная раскладка через Playwright CLI run-code, не @playwright/test.
// Из корня repo: playwright-cli open http://127.0.0.1:5178/?gvMobileLabel=local
// playwright-cli snapshot; playwright-cli run-code --filename app/test/mobile-ui-regressions.js
// Для deploy открыть https://danusha2345.github.io/gerber_viewer_webste/?gvMobileLabel=public.
// Использует видимую кнопку примера платы. Заявки/сообщения не отправляет.
// gvMobileObserve=1 сохраняет воспроизведение старой версии без строгого gate.
// gvMobileSizes=360x740,384x700,768x1024,740x360,1440x900; gvMobileOutput=.scratch.
async (page) => {
  const config = new URL(page.url());
  const base = `${config.origin}${config.pathname}`;
  const label = config.searchParams.get('gvMobileLabel') || config.hostname.replaceAll('.', '-');
  const output = config.searchParams.get('gvMobileOutput') || '.scratch';
  const observe = config.searchParams.get('gvMobileObserve') === '1';
  const sizes = (config.searchParams.get('gvMobileSizes') || '360x740,384x700,768x1024,740x360,1440x900')
    .split(',').map((value) => { const [width, height] = value.split('x').map(Number); return { width, height }; });
  const results = [], failures = [], browserErrors = [];
  const onPageError = (error) => browserErrors.push(error.message);
  page.on('pageerror', onPageError);
  page.setDefaultTimeout(120000);
  // Задержка геометрии позволяет отдельно проверить SVG fallback, пока готовится GL.
  await page.addInitScript(() => {
    window.__gvMobile = { holdGeom: false, pending: [] };
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      set onmessage(handler) {
        super.onmessage = (event) => {
          if (window.__gvMobile.holdGeom && event.data.result?.parts) window.__gvMobile.pending.push(() => handler(event));
          else handler(event);
        };
      }
    };
  });
  const check = (condition, message) => { if (!condition) failures.push(message); };
  const snapshot = () => page.locator('body').ariaSnapshot();
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const rest = () => page.evaluate(() => new Promise((resolve) => {
    let count = 30;
    const frame = () => --count ? requestAnimationFrame(frame) : resolve();
    requestAnimationFrame(frame);
  }));
  const box = async (locator) => locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
    // DOM bounds alone miss clipping by the former 34vh sidebar.
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent), r = parent.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, r.left); right = Math.min(right, r.right); }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    }
    const x = Math.max(left, rect.left) + Math.max(0, Math.min(right, rect.right) - Math.max(left, rect.left)) / 2;
    const y = Math.max(top, rect.top) + Math.max(0, Math.min(bottom, rect.bottom) - Math.max(top, rect.top)) / 2;
    const hit = document.elementFromPoint(x, y);
    return {
      ...rect.toJSON(), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
      fullyVisible: rect.width > 0 && rect.height > 0 && rect.left >= left - 1 && rect.right <= right + 1 && rect.top >= top - 1 && rect.bottom <= bottom + 1,
      hit: !!hit && (hit === element || element.contains(hit)),
    };
  });
  const layout = async () => page.evaluate(() => {
    const selectors = ['html', 'body', '.app', '.appbar', '.workspace', '.sidebar', '.viewport', '.maplist', '.viewer-toolbar'];
    const bounds = Object.fromEntries(selectors.map((selector) => {
      const element = document.querySelector(selector); if (!element) return [selector, null];
      return [selector, { ...element.getBoundingClientRect().toJSON(), scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, display: getComputedStyle(element).display }];
    }));
    return { width: innerWidth, height: innerHeight, scrollX, bounds };
  });
  const capture = async (name) => {
    const current = await layout();
    const path = `${output}/mobile-${label}-${name}.png`;
    await page.screenshot({ path });
    check(current.bounds.html.scrollWidth <= current.width + 1, `${name}: document horizontal overflow ${current.bounds.html.scrollWidth}/${current.width}`);
    check(current.scrollX === 0, `${name}: page scrolled horizontally`);
    return { ...current, screenshot: path };
  };
  const assertControl = async (locator, name, scroll = false) => {
    if (scroll) await locator.scrollIntoViewIfNeeded();
    const current = await box(locator);
    check(current.fullyVisible && current.hit, `${name}: clipped or covered ${JSON.stringify(current)}`);
    check((await layout()).scrollX === 0, `${name}: required horizontal page scroll`);
    return current;
  };
  const toolbar = async (tag) => {
    const controls = page.locator('.viewer-toolbar button');
    const detail = [];
    for (let i = 0; i < await controls.count(); i++) {
      const control = controls.nth(i), name = await control.textContent();
      // A vertically wrapped toolbar must keep all controls on screen without its own x-scroll.
      detail.push({ name, ...(await assertControl(control, `${tag}: ${name}`)) });
    }
    return detail;
  };
  const touchSession = async () => {
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    return session;
  };
  const activeTouches = new WeakMap();
  const touch = async (session, type, touchPoints) => {
    await session.send('Input.dispatchTouchEvent', { type, touchPoints });
    activeTouches.set(session, type === 'touchStart' || type === 'touchMove');
  };
  const finishTouch = async (session) => {
    if (activeTouches.get(session)) await touch(session, 'touchCancel', []);
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await session.detach();
  };
  const imageHash = async (locator) => {
    const png = await locator.screenshot();
    return page.evaluate(async (base64) => {
      const binary = atob(base64), bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      return Array.from(hash, (value) => value.toString(16).padStart(2, '0')).join('');
    }, png.toString('base64'));
  };
  const glTouch = async (tag) => {
    const canvas = page.locator('canvas');
    await canvas.waitFor(); await page.locator('.overlay-msg').waitFor({ state: 'hidden' }); await rest();
    const r = await canvas.boundingBox(), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
    const session = await touchSession();
    try {
      const stationary = async () => {
        let previous = await imageHash(canvas);
        for (let attempt = 0; attempt < 8; attempt++) {
          await rest();
          const current = await imageHash(canvas);
          if (current === previous) return { hash: current, stable: true };
          previous = current;
        }
        return { hash: previous, stable: false };
      };
      const initial = await stationary(), before = initial.hash, stable = initial.stable;
      check(stable, `${tag}: GL touch oracle was not stationary`);
      await touch(session, 'touchStart', [{ x, y, id: 0 }]);
      for (let step = 1; step <= 4; step++) {
        await touch(session, 'touchMove', [{ x: x + step * 8, y: y + step * 4, id: 0 }]); await settle();
      }
      await touch(session, 'touchEnd', []); await rest();
      const pan = await imageHash(canvas);
      check(pan !== before, `${tag}: GL 2D does not pan with one finger`);
      await page.getByTitle('Вписать', { exact: true }).click(); await rest();
      const fitted = await stationary(), beforePinch = fitted.hash;
      check(fitted.stable, `${tag}: GL pinch oracle was not stationary`);
      await touch(session, 'touchStart', [{ x: x - 30, y, id: 0 }, { x: x + 30, y, id: 1 }]);
      for (let step = 1; step <= 4; step++) {
        await touch(session, 'touchMove', [{ x: x - 30 - step * 7, y, id: 0 }, { x: x + 30 + step * 7, y, id: 1 }]); await settle();
      }
      await touch(session, 'touchEnd', []); await rest();
      const pinch = await imageHash(canvas);
      check(pinch !== beforePinch, `${tag}: GL 2D does not zoom with two fingers`);
      await page.getByTitle('Вписать', { exact: true }).click(); await rest();
      return { stable, panChanged: pan !== before, pinchChanged: pinch !== beforePinch };
    } finally {
      await finishTouch(session);
    }
  };
  const svgTouch = async (tag) => {
    await page.evaluate(() => { window.__gvMobile.holdGeom = true; });
    await page.getByRole('button', { name: '📋 Открыть пример платы', exact: true }).click();
    await page.getByRole('button', { name: 'Применить маппинг →', exact: true }).click();
    const stage = page.locator('.viewer-stage'), svg = stage.locator('svg');
    await svg.waitFor(); await rest();
    const r = await stage.boundingBox(), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
    const viewBox = () => svg.getAttribute('viewBox');
    const session = await touchSession();
    try {
      const initial = await viewBox();
      await touch(session, 'touchStart', [{ x, y, id: 0 }]);
      await touch(session, 'touchMove', [{ x: x + 20, y: y + 10, id: 0 }]); await rest();
      const pan = await viewBox();
      check(pan !== initial, `${tag}: SVG one-finger pan is unavailable`);
      await touch(session, 'touchStart', [{ x: x + 20, y: y + 10, id: 0 }, { x: x + 70, y, id: 1 }]);
      await touch(session, 'touchMove', [{ x: x + 20, y: y + 10, id: 0 }, { x: x + 90, y: y + 30, id: 1 }]); await rest();
      const secondFinger = await viewBox();
      check(secondFinger === pan, `${tag}: SVG second finger jumps the board`);
      await touch(session, 'touchCancel', []); await settle();
      const cancelled = await viewBox();
      await touch(session, 'touchStart', [{ x: x - 40, y: y - 20, id: 2 }]);
      await touch(session, 'touchMove', [{ x: x - 20, y: y - 10, id: 2 }]);
      await touch(session, 'touchEnd', []); await rest();
      const nextDrag = await viewBox();
      check(nextDrag !== cancelled, `${tag}: SVG pointercancel leaves the drag locked`);
      await page.getByTitle('Увеличить', { exact: true }).click();
      await rest();
      check(await viewBox() !== nextDrag, `${tag}: SVG fallback zoom button is unavailable`);
      return { oneFingerPan: pan !== initial, secondFingerStable: secondFinger === pan, dragAfterCancel: nextDrag !== cancelled,
        screenshot: (await capture(`${tag}-svg-touch`)).screenshot };
    } finally {
      await finishTouch(session);
      await page.getByRole('button', { name: 'Новый файл', exact: true }).click();
    }
  };
  try {
    for (const size of sizes) {
      const tag = `${size.width}x${size.height}`;
      const result = { ...size, tag, errors: [] };
      const previousFailures = failures.length;
      try {
        await page.setViewportSize(size);
        await page.goto(base);
        await snapshot();
        const sample = page.getByRole('button', { name: '📋 Открыть пример платы', exact: true });
        result.idle = await capture(`${tag}-idle`);
        await assertControl(sample, `${tag}: open sample`);
        await sample.click();
        const apply = page.getByRole('button', { name: 'Применить маппинг →', exact: true });
        await apply.waitFor(); await snapshot();
        result.mapping = await capture(`${tag}-mapping`);
        result.applyInitial = await assertControl(apply, `${tag}: apply visible before scrolling`);
        const reset = page.getByRole('button', { name: 'Новый файл', exact: true });
        result.resetMapping = await assertControl(reset, `${tag}: new file in mapping`);
        const rows = page.locator('.maplist .maprow');
        check(await rows.count() === 13, `${tag}: sample mapping must have all 13 rows`);
        result.mappingRows = [];
        for (let i = 0; i < await rows.count(); i++) {
          const row = rows.nth(i);
          await row.scrollIntoViewIfNeeded();
          result.mappingRows.push(await assertControl(row, `${tag}: mapping row ${i + 1}`));
          for (let j = 0; j < await row.locator('select').count(); j++) {
            await assertControl(row.locator('select').nth(j), `${tag}: row ${i + 1} select ${j + 1}`);
          }
        }
        result.apply = await assertControl(apply, `${tag}: apply mapping`, true);
        if (size.width <= 820 || size.height <= 500) {
          const viewport = result.mapping.bounds['.viewport'];
          check(!viewport || viewport.display === 'none' || viewport.height <= 120, `${tag}: unused mapping viewport consumes ${viewport?.height}px`);
        }
        // Short timeouts keep the baseline useful even when the old mobile header is clipped.
        await apply.click({ timeout: 10000 });
        await page.getByRole('button', { name: '3D', exact: true }).waitFor();
        await settle(); await snapshot();
        result.viewingInitial = await capture(`${tag}-viewing-initial`);
        const panel = page.locator('.appbar button').filter({ hasText: 'Панель' });
        await assertControl(panel, `${tag}: panel toggle`);
        const sidebar = page.locator('.sidebar');
        const sidebarBox = await box(sidebar);
        if (sidebarBox.width > 0 && sidebarBox.height > 0) await panel.click({ timeout: 10000 });
        await page.locator('canvas').waitFor();
        await page.locator('.overlay-msg').waitFor({ state: 'hidden' }); await settle();
        result.view2d = await capture(`${tag}-2d`);
        result.toolbar2d = await toolbar(`${tag}: 2D toolbar`);
        const viewport2d = await box(page.locator('.viewport'));
        check(viewport2d.width >= Math.min(250, size.width - 24) && viewport2d.height >= (size.height < 450 ? 100 : 180), `${tag}: unusable 2D viewport ${JSON.stringify(viewport2d)}`);
        await page.getByRole('button', { name: 'Низ', exact: true }).click({ timeout: 10000 });
        await page.getByRole('button', { name: 'Верх', exact: true }).click({ timeout: 10000 });
        await page.getByTitle('Увеличить', { exact: true }).click({ timeout: 10000 });
        await page.getByTitle('Вписать', { exact: true }).click({ timeout: 10000 });
        if (size.width === sizes[0].width && size.height === sizes[0].height) {
          result.glTouch = await glTouch(tag);
          const downloading = page.waitForEvent('download');
          await page.getByRole('button', { name: 'PNG', exact: true }).click({ timeout: 10000 });
          const download = await downloading;
          result.png = { filename: download.suggestedFilename(), failure: await download.failure() };
          await download.saveAs(`${output}/mobile-${label}-${tag}-export.png`);
          check(!result.png.failure && /-top\.png$/.test(result.png.filename), `${tag}: PNG export failed`);
        }
        await page.getByRole('button', { name: '3D', exact: true }).click({ timeout: 10000 });
        await page.getByRole('button', { name: 'Перспектива', exact: true }).waitFor();
        await page.locator('canvas').waitFor();
        await page.locator('.overlay-msg').waitFor({ state: 'hidden' });
        await settle(); await snapshot();
        result.view3d = await capture(`${tag}-3d`);
        result.toolbar3d = await toolbar(`${tag}: 3D toolbar`);
        const canvas = await box(page.locator('canvas'));
        check(canvas.width >= Math.min(250, size.width - 24) && canvas.height >= (size.height < 450 ? 100 : 180), `${tag}: unusable 3D canvas ${JSON.stringify(canvas)}`);
        await page.getByRole('button', { name: 'Орто', exact: true }).click({ timeout: 10000 });
        await page.getByRole('button', { name: 'Перспектива', exact: true }).click({ timeout: 10000 });
        await page.getByRole('button', { name: '← 2D', exact: true }).click({ timeout: 10000 });
        // Panel can be reopened for metrics/layers and collapsed again without losing the board.
        await panel.click({ timeout: 10000 }); await settle();
        result.sidebarReopened = await box(sidebar);
        check(result.sidebarReopened.width > 0 && result.sidebarReopened.height > 0, `${tag}: panel did not reopen`);
        const quote = page.getByRole('button', { name: 'Рассчитать стоимость →', exact: true });
        await assertControl(quote, `${tag}: calculate control`, true);
        await panel.click({ timeout: 10000 }); await settle();
        result.sidebarCollapsed = await box(sidebar);
        check(result.sidebarCollapsed.width === 0 || result.sidebarCollapsed.height === 0, `${tag}: panel did not collapse`);
        await assertControl(reset, `${tag}: new file in viewing`);
        await reset.click({ timeout: 10000 });
        await sample.waitFor(); await snapshot();
        result.reset = await capture(`${tag}-reset`);
        check(await page.locator('canvas').count() === 0, `${tag}: reset retained canvas`);
        if (size.width === sizes[0].width && size.height === sizes[0].height) result.svgTouch = await svgTouch(tag);
      } catch (error) {
        result.errors.push(error.message); failures.push(`${tag}: ${error.message}`);
        await page.screenshot({ path: `${output}/mobile-${label}-${tag}-failure.png` });
      }
      result.failures = failures.slice(previousFailures);
      result.status = result.failures.length ? 'failed' : 'passed';
      results.push(result);
      console.log(result.status.toUpperCase(), tag, result.failures);
    }
    const assets = await page.locator('script[src],link[rel=stylesheet][href]').evaluateAll((elements) => elements.map((element) => element.src || element.href));
    const report = { base, label, observe, assets, scope: 'Chrome viewport emulation; not a test on a physical phone or Safari.',
      passed: results.filter((result) => result.status === 'passed').length, failures, browserErrors, results };
    const downloading = page.waitForEvent('download');
    await page.evaluate((report) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'mobile-ui-report.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, report);
    await (await downloading).saveAs(`${output}/mobile-${label}-report.json`);
    if (!observe && (failures.length || browserErrors.length)) throw new Error(`Mobile UI regression gate: ${JSON.stringify({ failures, browserErrors })}`);
    return { base, label, passed: report.passed, failures, browserErrors,
      cases: results.map(({ tag, status }) => ({ tag, status })), report: `${output}/mobile-${label}-report.json` };
  } finally {
    page.removeListener('pageerror', onPageError);
  }
}
