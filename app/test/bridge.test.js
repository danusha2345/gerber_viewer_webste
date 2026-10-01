// Контракт моста: новая плата аннулирует старую заявку, имя ZIP остаётся текстом.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const bridge = await readFile(new URL('../../wordpress/gerber-bridge.js', import.meta.url), 'utf8');
assert.equal(bridge, await readFile(new URL('../public/gerber-bridge.js', import.meta.url), 'utf8'));

function environment() {
  const elements = new Map();
  const listeners = [];
  const warnings = [];
  const fieldNames = ['length', 'width', 'layersCount', 'minDrill', 'holeCount'];
  for (const name of [...fieldNames, 'file', 'status', 'file-status', 'gerber-viewer']) {
    elements.set(name, {
      _value: '', files: [], textContent: '', innerHTML: '', events: [],
      get value() { return this._value; },
      set value(v) { this._value = v; if (name === 'file' && v === '') this.files = []; },
      dispatchEvent(event) { this.events.push(event.type); },
    });
  }
  for (const [id, name] of Object.entries({ 'calc-length': 'length', 'calc-width': 'width', 'calc-layers': 'layersCount', 'calc-drill': 'minDrill', 'calc-holes': 'holeCount' })) {
    elements.set(id, elements.get(name));
  }
  class DataTransfer {
    files = [];
    items = { add: (f) => this.files.push(f) };
  }
  const window = { addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } };
  const context = vm.createContext({ window, File, DataTransfer, Event, console: { ...console, warn: (...args) => warnings.push(args) },
    location: { origin: 'https://viewer.test' },
    document: { querySelector: (s) => s.includes('type="file"') ? elements.get('file') : elements.get(s.replace(/^#/, '')),
      getElementById: (id) => elements.get(id) },
  });
  vm.runInContext(bridge, context);
  let viewerOrigin = 'https://viewer.test';
  const init = window.GerberBridge.init;
  window.GerberBridge.init = (cfg) => { viewerOrigin = cfg.viewerOrigin; init(cfg); };
  return { elements, context, window, warnings, send: (data, origin = viewerOrigin) => listeners.forEach((fn) => fn({ data, origin })) };
}

const metrics = { length: 80, width: 60, layersCount: 4, minDrill: 0.2, holeCount: 20 };
const e = environment();
let resets = 0;
e.window.GerberBridge.init({ viewerOrigin: 'https://viewer.test',
  fields: Object.fromEntries(Object.keys(metrics).map((key) => [key, '#' + key])),
  fileInput: '#file', round: { length: 1, width: 1, minDrill: 2 }, onReset: () => resets++,
});
const fileA = new File(['board A'], 'A.zip', { type: 'application/zip' });
e.send({ type: 'gerber-viewer:quote', metrics, file: fileA, fileName: fileA.name });
assert.equal(e.elements.get('file').files[0], fileA);
assert.equal(e.elements.get('length').value, '80.0');
e.send({ type: 'gerber-viewer:reset' }, 'https://untrusted.test');
assert.equal(e.elements.get('file').files[0], fileA, 'Чужой origin не изменяет заявку');
e.send({ type: 'gerber-viewer:reset' });
assert.equal(e.elements.get('file').files.length, 0, 'Reset убирает вложение');
for (const key of Object.keys(metrics)) assert.equal(e.elements.get(key).value, '');
assert.equal(resets, 1);
e.send({ type: 'gerber-viewer:quote', metrics, file: fileA });
e.send({ type: 'gerber-viewer:metrics', metrics: { ...metrics, length: 50, width: 30 } });
assert.equal(e.elements.get('length').value, '50.0');
assert.equal(e.elements.get('file').files.length, 0, 'Новое preview не оставляет ZIP старого заказа');
assert.ok(e.elements.get('file').events.includes('change'));
const fileB = new File(['board B'], 'B.zip');
e.send({ type: 'gerber-viewer:quote', metrics, file: fileB });
assert.equal(e.elements.get('file').files[0], fileB);
const failure = environment();
let attached;
failure.context.DataTransfer = class { constructor() { throw new Error('DataTransfer unavailable'); } };
failure.window.GerberBridge.init({ viewerOrigin: 'https://viewer.test', fields: {}, fileInput: '#file',
  onQuote: (_metrics, _file, _name, ok) => { attached = ok; },
});
failure.elements.get('file').files = [fileA];
failure.send({ type: 'gerber-viewer:quote', metrics, file: fileB });
assert.equal(failure.elements.get('file').files.length, 0, 'Failed injection не оставляет старый ZIP');
assert.equal(attached, false, 'Callback получает фактический результат прикрепления');
assert.equal(failure.warnings.length, 1);

for (const demo of ['../public/demo.html', '../../wordpress/demo.html']) {
  const env = environment();
  const html = await readFile(new URL(demo, import.meta.url), 'utf8');
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('GerberBridge.init'));
  assert.ok(inline);
  env.context.GerberBridge = env.window.GerberBridge;
  vm.runInContext(inline, env.context);
  const name = 'board<img src=data:, onerror=window.bad=1>.zip';
  const file = new File(['zip'], name);
  env.send({ type: 'gerber-viewer:quote', metrics, file });
  assert.ok(env.elements.get('file-status').textContent.includes(name));
  assert.equal(env.elements.get('file-status').innerHTML, '', 'Имя файла не передаётся HTML-парсеру');
  env.send({ type: 'gerber-viewer:reset' });
  assert.equal(env.elements.get('file-status').textContent, 'Файл не прикреплён');
}
console.log('OK: reset, preview/ZIP pairing, quote, origin и безопасный текст в двух demo');
