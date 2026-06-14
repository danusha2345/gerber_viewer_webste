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
- **2D** (`components/Viewer2D.tsx`) — SVG из `@sctg/pcb-stackup`, зум/панорама через `viewBox`
  (вектор → резко на любом зуме, без пикселизации). Контур всегда в рендере (стабильный размер платы).
- **3D** (`components/Viewer3D.tsx` + `core/buildBoard.ts`) — векторная геометрия из image-trees плоттера.
  Булева логика слоёв — `polygon-clipping` (union dark / difference clear **последовательно** по image-tree;
  отверстия вычитаются); триангуляция — `libtess`. Модель: текстолит → медь → золото ENIG (открытая медь =
  пересечение окна маски и меди) → зелёная полупрозрачная маска → шелк → паста; сквозные металлизированные
  отверстия. Свет «headlight» (следует за камерой). Цвет текстолита единый в 2D и 3D (`#3e4248`).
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

**Мелочи на потом:** per-drill отверстия в 3D (каждый слой сверловки режет только свои);
дефолтный ракурс 3D — сверху (почти как 2D).

Эталонного набора архивов от заказчика пока нет (в ТЗ «приложен», но не передан).
`топ/боттом-2д/3д.png` — референс рендера из JLCPCB для сверки.
