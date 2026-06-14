# Миграция на движок GRX (ветка grx-engine)

Изолированный worktree для переноса вьювера на оригинальный движок **GRX**
(https://github.com/hpcreery/GRX, MIT), который называл клиент. master с рабочим
решением на tracespace не трогается.

## Статус: ФУНДАМЕНТ ПРОВЕРЕН (спайк)
- GRX — модульный монорепо: `@grx/engine` (WebGL/regl в Web Worker через comlink+offscreen),
  `@grx/importer-gerber`, `@grx/importer-nc` (Excellon), `@grx/artwork-format` (модель данных
  с `BoundingBox`/`Units`/диаметрами символов → метрики извлекаемы).
- `@grx/engine` собирается (`turbo build --filter=@grx/engine` → `packages/engine/dist`, ~2.7МБ).
- Спайк-app (`app/`, workspace `apps/funnel`) импортит собранный `@grx/engine`, грузит .zip и
  скармливает файлы движку. Компилируется, резолвится в Vite, импортирует все 13 слоёв (gerber RS-274X + сверловка NC) и РЕНДЕРИТ плату в WebGL (подтверждено). Деталь: zoom-fit/view-box рисует мелко в углу — настройка камеры/вида при полной интеграции.

## API движка (главное)
```ts
import { Renderer, data } from "@grx/engine"
const r = new Renderer({ container })                 // WebGL в воркере, offscreen canvas
r.addManagedView(viewEl, { project: "main", step: "main" })
await r.interface._import_file(arrayBuffer, format, { project:"main", step:"main", layer:name }) // парс+слой
await r.engine.interface.update_view_zoom_fit_artwork("main")
await r.interface.read_layers_list("main")
await r.engine.interface.update_view_layer_visibility("main", layer, bool)  // toggle слоя
r.downloadImage()                                     // PNG
// формат: data.importPlugins.importFormats[p].matchFile(ext)
```

## Осталось (полная миграция)
1. ~~Подтвердить рендер~~ ✅ (GRX рисует плату). Осталось: настроить view-box/zoom-fit/камеру (рендер мелкий в углу).
2. Метрики из `@grx/artwork-format` (bbox→габариты, символы→сверло) или из engine.interface.
3. Funnel-обвязка: маппинг, панель слоёв, «Рассчитать стоимость», postMessage→CF7 (переиспользовать bridge.ts).
4. Сборка app → деплой (как gbview).

## Воспроизвести
```bash
./setup.sh && cd ../grx-src/apps/funnel && pnpm dev
```
