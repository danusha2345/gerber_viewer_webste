// Гарантируем process.nextTick: полифил process у vite-plugin-node-polyfills
// в некоторых версиях идёт без nextTick, а readable-stream@4 (внутри @sctg/gerber-*)
// его вызывает. Патчим тот же объект, на который ссылается глобальный process.
// Импортировать ПЕРВЫМ (до jszip/gerber-parser/pcb-stackup).
const g = globalThis as unknown as { process?: { nextTick?: unknown } };
if (!g.process) g.process = {};
if (typeof g.process.nextTick !== 'function') {
  g.process.nextTick = (cb: (...args: unknown[]) => void, ...args: unknown[]): void => {
    queueMicrotask(() => cb(...args));
  };
}

export {};
