import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { createRequire } from 'node:module';

// SPA встраивается в WordPress как статика в /wp-content/uploads/... внутри <iframe>.
// base:'./' — относительные пути (работает из произвольного каталога).
// Только используемые tracespace браузерные модули. Полный node-stdlib-browser
// приносил ненужную crypto-цепочку с advisories. Alias/define наследуются воркерами.
const require = createRequire(import.meta.url);
const shims = [
  ['stream', 'stream-browserify'], ['buffer', 'buffer/'], ['events', 'events/'],
  ['util', 'util/'], ['string_decoder', 'string_decoder/'], ['process', 'process/browser'],
] as const;

export default defineConfig({
  base: './',
  plugins: [preact()],
  resolve: {
    alias: shims.map(([name, module]) => ({
      find: new RegExp(`^(?:node:)?${name}/?$`), replacement: require.resolve(module),
    })),
  },
  define: { global: 'globalThis' },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 4000,
  },
  worker: {
    format: 'es',
  },
});
