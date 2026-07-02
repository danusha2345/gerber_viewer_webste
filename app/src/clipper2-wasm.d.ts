// clipper2-wasm: поле types в package.json указывает на несуществующий dist/es/*.d.ts —
// объявляем модуль сами (узкие интерфейсы описаны по месту использования в core/clip.ts)
declare module 'clipper2-wasm/dist/es/clipper2z.js' {
  const factory: (opts?: Record<string, unknown>) => Promise<unknown>;
  export default factory;
}
