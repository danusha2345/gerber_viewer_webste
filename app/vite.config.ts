import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

// SPA встраивается в WordPress как статика в /wp-content/uploads/... внутри <iframe>.
// base:'./' — относительные пути (работает из произвольного каталога).
// node-polyfills — для tracespace (@sctg/*), которые используют readable-stream/Buffer.
const polyfills = () =>
  nodePolyfills({
    // 'process' НЕ включаем: пусть require('process') из readable-stream@4 (CJS)
    // разрешается в настоящий CJS-пакет node_modules/process (module.exports=объект
    // с nextTick), а не в ESM-шим плагина (он отдаётся как namespace без nextTick сверху).
    include: ['stream', 'buffer', 'events', 'util', 'string_decoder'],
    globals: { Buffer: true, process: true, global: true },
  });

export default defineConfig({
  base: './',
  plugins: [preact(), polyfills()],
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 4000,
  },
  worker: {
    format: 'es',
    // плагины верхнего уровня НЕ применяются к продакшен-сборке воркера — повторяем тут
    plugins: () => [polyfills()],
  },
});
