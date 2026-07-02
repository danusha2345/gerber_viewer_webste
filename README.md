# Gerber Viewer — онлайн-просмотрщик плат для воронки продаж

Клиентский (браузерный) просмотрщик Gerber/Excellon для встраивания в WordPress через iframe.
Пользователь кидает `.zip` → плата рендерится **локально** (ничего не уходит на сервер) → метрики
(габариты / число слоёв меди / мин. сверло / число отверстий) уходят в калькулятор стоимости,
а исходный архив прикладывается к заявке Contact Form 7.

ТЗ — `f_0316a2dcf80b4047.docx`.

## Важно: про «GRX» из ТЗ

ТЗ называет ядром **GRX** («GPU-Accelerated Web Based EDA Viewer»). Это слоган приватного приложения
`github.com/hpcreery/GRX` — оно **не библиотека** (нет на npm, нет API метрик/слоёв, ODB++/IPC не тянет).
Устанавливаемой библиотеки «WebGL + Gerber/Excellon + слои + метрики» не существует.

**Решение:** строим на **tracespace** — поддерживаемый форк `@sctg/*` (gerber-parser, gerber-plotter,
pcb-stackup, whats-that-gerber, gerber-to-svg). 2D — векторный SVG из pcb-stackup; 3D — своя векторная
геометрия из плоттера на Three.js. Поддержка: десктоп Chrome/Edge/Firefox + Safari. Форматы: Gerber + Excellon.

## Запуск

```bash
cd app
npm install
npm run dev          # дев-сервер (Vite), напр. http://localhost:5173
npm run build        # прод-сборка в app/dist (статика, base='./' — кладётся куда угодно)
npx tsc --noEmit     # проверка типов
npm run test:metrics # регресс-тест анализа на архивах из test-data (метрики, отверстия)
node test/bench-geom.mjs [архив…]  # бенчмарк построения 3D-геометрии на тяжёлых платах
```

`app/public/test-data/` — тестовые архивы (KiCad/Altium/OrCAD/… + синтетические с `expected.json`).
В дев-режиме на дропзоне есть кнопки быстрой загрузки примеров.

## Онлайн-демо и деплой

Демо для заказчика: **https://gbview.danik2files.ru** (статика на homesrv, Apache + Let's Encrypt).
- `/` — вьювер (есть кнопка «Открыть пример платы», чтобы попробовать без своих файлов).
- `/demo.html` — демо полной воронки (вьювер в iframe + калькулятор + Contact Form 7), `gerber-bridge.js`.

**Обновление демо** (build локально, на сервер только `dist/`):
```bash
cd app && npm run build
rsync -az --delete dist/ homesrv:~/gbview-dist/
ssh homesrv 'sudo rsync -a --delete ~/gbview-dist/ /var/www/gbview/ && sudo chown -R www-data:www-data /var/www/gbview'
```
Vhost: `/etc/apache2/sites-available/gbview{,-le-ssl}.conf`. Сертификат — `certbot --apache -d gbview.danik2files.ru`
(авто-продление). DNS A `gbview.danik2files.ru`→188.243.241.74 (reg.ru). НЕ на сервере 5.8.18.133 — там `:443` занят VPN.

## Архитектура (`app/src/`)

- **Vite + Preact + TS.** Вся тяжёлая работа — в Web Worker (`core/pcb.worker.ts`): распаковка zip,
  детект слоёв, рендер pcb-stackup, метрики, плоттинг для 3D. UI не блокируется.
- **Детект слоёв** (`core/detect.ts`) — по **содержимому** (content-sniffing), а не только по имени:
  расширение легко врёт (ekf2/orcad/README). Плюс X2 `TF.FileFunction`. Fallback — ручной маппинг.
- **Единый GL-вьювер** (`components/ViewerGL.tsx`, режимы 2D/3D) — одна Three.js-сцена из векторной
  геометрии платы. **2D = ортокамера строго сверху/снизу** (как у JLCPCB): пан/зум меняют только матрицу
  камеры → 60 fps, идеальная резкость на любом масштабе, ноль перерисовок. Пока геометрия считается
  (первые секунды после «Применить»), 2D работает через SVG-фолбэк (`components/Viewer2D.tsx`,
  pcb-stackup) — он же источник PNG-экспорта. Рендер по требованию (кадр только при изменениях).
- **Геометрия платы** (`core/boardGeom.ts` + `core/clip.ts`) — из image-trees плоттера, целиком в воркере.
  Булевы операции и триангуляция — **Clipper2-WASM** (`clipper2-wasm`; martinez/polygon-clipping был в
  10-20 раз медленнее и падал в SweepLine): union dark / difference clear **последовательно** по
  image-tree, отверстия вычитаются, триангуляция union→simplify→ear-clip (фолбэк — `libtess`).
  Два wasm-инстанса: триангулятор может кинуть C++-исключение (abort) — изоляция не даёт ему отравить
  булевы операции, мёртвый инстанс пересоздаётся. Дуги сэмплируются по **хордовой ошибке 2 мкм** —
  круги гладкие на любом зуме. Верх/низ считаются **параллельно в под-воркерах** (`geomSide.worker.ts`).
  Модель: текстолит → медь → золото ENIG (открытая медь = пересечение окна маски и меди) → зелёная
  полупрозрачная маска → шелк → паста; сквозные металлизированные отверстия. Свет «headlight».
- **Метрики** (`core/metrics.ts`, `core/parse.ts`) — габариты из контура (viewBox pcb-stackup),
  слои меди, мин. сверло и число отверстий из Excellon (координаты МОДАЛЬНЫЕ — опущенную ось переносим).

### Сборка под браузер — грабли
`@sctg/gerber-*` тянут `readable-stream@4` (нужен `process.nextTick`). `vite-plugin-node-polyfills`
ставится, но `process` **нельзя** включать в его `include` (иначе шим ломает `nextTick`). См. `vite.config.ts`.

## Статус

**Готово:** распаковка/детект/маппинг, метрики (проверены на синтетике и реальных платах),
2D-просмотр (зум/панорама/Top-Bottom/фон/PNG), 3D-просмотр (вращение/зум/слои, реалистичная модель),
панель слоёв с вкл/выкл.

**Воронка (ядро ТЗ) — реализовано:**
- [x] PNG-экспорт высокого DPI (1200 dpi + pHYs-чанк) — `app/src/core/exportPng.ts`
- [x] `postMessage`-мост iframe→родитель (метрики + исходный `.zip`) — `app/src/core/bridge.ts`
- [x] WordPress-сниппет: метрики→калькулятор, `.zip`→Contact Form 7 (`DataTransfer`) — `wordpress/gerber-bridge.js`
- [x] Инструкция по интеграции + демо — `wordpress/ИНТЕГРАЦИЯ.md`, `wordpress/demo.html`
- [ ] e2e-проверка моста в браузере (демо готово к прогону)

Скорость построения 3D-геометрии (однопоточно в Node, `test/bench-geom.mjs`; в браузере стороны
считаются параллельно): beagleboard 6 слоёв ~2.6 с, imx8mp-som 6 слоёв ~16 с, imx8mp-evb 4 слоя ~34 с
(на martinez было 20/25/53 с). Формат Excellon без объявления определяется по ширине координат
(`core/detect.ts::detectDrillFormat`) — лечит «отверстия в 10 раз меньше» у Allegro 3.5.

**Мелочи на потом:** per-drill отверстия в 3D (каждый слой сверловки режет только свои);
blind/buried vias рисуются как сквозные; контур платы в 3D — прямоугольник (outline не используется).

Эталонного набора архивов от заказчика пока нет (в ТЗ «приложен», но не передан).
`топ/боттом-2д/3д.png` — референс рендера из JLCPCB для сверки.
