# Gerber Viewer

Лёгкий браузерный просмотрщик Gerber/Excellon (2D/3D) с анализом метрик и встраиванием на любой сайт через `<iframe>`.
Работает **100% локально** — архивы плат не покидают компьютер пользователя.

- **Онлайн-демо:** [danusha2345.github.io/gerber_viewer_webste](https://danusha2345.github.io/gerber_viewer_webste/)
- **Скачать для Windows (portable `.exe`):** [GerberViewer-v1.0.0-win64.exe](https://github.com/danusha2345/gerber_viewer_webste/releases/download/v1.0.0/GerberViewer-v1.0.0-win64.exe)
- **Поддержать проект:** [boosty.to/danusha/donate](https://boosty.to/danusha/donate)

![Gerber Viewer — демо 8-слойной платы ButterStick r1.0a](docs/demo.png)

## Возможности

- **2D / 3D WebGL** — Clipper2-WASM + Web Workers + Three.js, кэширование геометрии в IndexedDB, поддержка плат 8–16+ слоёв, SVG-фолбэк.
- **Инструменты осмотра** — режим **X-Ray** в 2D и 3D, **6 цветов паяльной маски** (клик по квадратику слоя маски) с авто-контрастом шелкографии, **линейка** (`L / ΔX / ΔY`), **XY-координаты** курсора и горячие клавиши (`F`, `T`, `B`, `2`, `3`, `M`, `X`, `Esc`).
- **3D-модели и CPL** — загрузка `.glb/.gltf`, `.wrl`, `.stl`, `.obj` и `.step/.stp` (ленивый `occt-import-js` WASM), а также Pick-and-Place (`.pos`/`.csv`/`.mnt`/`.mnb`) из KiCad, Altium, EasyEDA и Eagle (`InstancedMesh`, верх + низ одновременно, переключатель `[ 3D Детали | ▾ ]`).
- **Автоопределение и метрики** — content-sniffing + Gerber X2, габариты по контуру, слои меди, мин. сверло, число отверстий, раздельное включение сверловки и фрезерованных пазов.
- **Экспорт и локализация** — **PNG 1200 DPI** (с `pHYs`-чанком), интерфейс **RU / EN / 中文**, адаптация под мобильные экраны.
- **Встраивание на любой сайт** — `<iframe>` и готовый `postMessage`-мост `gerber-bridge.js` для передачи метрик в калькулятор и `.zip` в форму заказа (демо: `/demo.html`).

## Встроенные демо

На стартовом экране доступны 3 примера в один клик:

1. **Ruthie** — 2-слойная плата Altium с пазами и ENIG-контактами.
2. **ButterStick r1.0a** — 8-слойная плата FPGA Lattice ECP5 + DDR3 (`1 225` отверстий, CERN OHL v1.2).
3. **OrangeCrab r0.2** — 6-слойная плата FPGA + DDR3L с объединённым CPL (верх + низ) и `.step`-сборкой (CERN OHL v1.2).

## Запуск и тесты

Требуется Node.js `^20.19.0` или `>=22.12.0`.

```bash
cd app
npm ci              # установка зависимостей
npm run dev         # dev-сервер (Vite)
npm run typecheck   # проверка типов TypeScript
npm test            # тесты парсеров, геометрии, CPL, i18n, PNG, моста и воркера
npm run build       # прод-сборка в app/dist (base: './')
```

## Деплой

- **GitHub Pages:** настроен workflow [`.github/workflows/pages.yml`](.github/workflows/pages.yml) — при push в `master` прогоняет `typecheck`, `test`, `build` и публикует `app/dist`.
- **Свой сервер (SSH):** `DEPLOY_SSH_HOST=user@your-server python3 tools/deploy-demo.py --revision <git-sha>` (поддерживает переменные `DEPLOY_LIVE_DIR`, `DEPLOY_BACKUP_DIR`, `DEPLOY_REMOTE_STAGE_PREFIX`, `DEPLOY_OWNER`).

## Архитектура

- `app/src/core/` — Web Worker (`pcb.worker.ts`), парсинг и автодетект (`detect.ts`, `parse.ts`, `analysis.ts`, `metrics.ts`), 3D-геометрия (`boardGeom.ts`, `clip.ts`, `buildBoard.ts`, `geomCache.ts`), 3D-модели и CPL (`models3d.ts`, `cpl.ts`, `step.worker.ts`), PNG-экспорт (`exportPng.ts`), i18n (`i18n.ts`), iframe-мост (`bridge.ts`).
- `app/src/components/` — `DropZone`, `MappingTable`, `LayerPanel`, `MetricsPanel`, `ViewerGL`, `Viewer2D`.
- `wordpress/` — `gerber-bridge.js`, демо-страница и пример встраивания (подходит для любого сайта).
- `test-data/` — реальные и синтетические тестовые архивы (см. [`test-data/README.md`](test-data/README.md)).
