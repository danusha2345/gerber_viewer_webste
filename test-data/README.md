# Тестовые наборы Gerber / Excellon

Набор для разработки и проверки вьювера. Два источника: **реальные платы** из открытых
репозиториев (разные CAD → проверка автоопределения слоёв) и **синтетические** платы с
заранее известными метриками (детерминированная проверка модуля извлечения параметров).

> Эталонный набор архивов от заказчика сюда нужно положить отдельно (в ТЗ он «приложен к
> заданию», но в исходной папке его не было). Структуру архивов см. ниже как образец.

## `real/` — реальные платы (из открытых источников)

| Архив | Источник | CAD / нейминг | Что проверяет |
|---|---|---|---|
| `Ruthie_V1R0_altium_2layer.zip` | gerbv examples | Altium, расширения GTL/GBL/GTS/GM1 + Excellon `.TXT` (INCH 2:5) | 2-слойка, X2-атрибуты, INCH-сверловка, паз (RectHoles) |
| `ekf2_multilayer_6copper.zip` | gerbv examples | EAGLE-подобный, `l0..l5/gnd/pow`, `.exc` | подсчёт ≥6 медных слоёв, несколько drill-файлов |
| `orcad_rs232.zip` | gerbv examples | OrCAD, `.top/.bot/.smt/.drd/.tap` | нестандартные расширения, авто-маппинг |
| `hellboard_geda.zip` | gerbv examples | gEDA/pcb, `.gbr` + `.plated-drill.cnc` | gEDA-нейминг, drill как `.cnc`, мусорные файлы (`.pcb`) |
| `tracespace_parser_stress.zip` | tracespace fixtures | синтетические edge-case'ы | дуги (все квадранты), макро-примитивы, регионы, step-repeat, slot-сверловка — стресс рендера/парсера |

### Тяжёлые платы (для оценки производительности)

| Архив | Источник | Сложность | Чем интересен |
|---|---|---|---|
| `heavy_imx8mp_som_6layer.zip` | [Olimex iMX8MP-SOM](https://github.com/OLIMEX/iMX8MP-SOM) (GPLv3) | 6 слоёв HDI, плотные внутренние планы (In3 1.07МБ) | самая плотная многослойка; KiCad |
| `heavy_imx8mp_evb_4layer.zip` | [Olimex iMX8MP-SOM-EVB](https://github.com/OLIMEX/iMX8MP-SOM-EVB) (GPLv3) | 4 слоя, самые крупные файлы (F_Cu 2.1МБ) | пропускная способность парсера; SVG ~2.5МБ/9k эл. |
| `heavy_beagleboard_xm_6layer_allegro.zip` | [BeagleBoard-xM](https://github.com/beagleboard/beagleboard-xm) (CC-BY-SA) | 6 слоёв, **Cadence Allegro** `.art`+`.tap` | НЕ-KiCad формат: тест content-sniff и устойчивости парсера к чужому диалекту |
| `butterstick_r1.0a_8layer.zip` | [ButterStick r1.0a](https://github.com/butterstick-fpga/butterstick-hardware) (CERN OHL v1.2, OSHWA) | 8 слоёв, ECP5 FPGA (BGA381) + 2×DDR3 + GigE + SYZYGY, 1 225 отв., 80×49 мм | 8-слойная KiCad/X2-плата (все 17 файлов high-confidence), `analyzeBoard` ~260 мс, 3D ~2.0 с (2.58M вершин) |
| `orangecrab_r0.2_6layer_3d.zip` | [OrangeCrab r0.2](https://github.com/orangecrab-fpga/orangecrab-hardware) (CERN OHL v1.2, OSHWA) | 6 слоёв, Lattice ECP5 FPGA + DDR3L + USB-C, 3.25 МиБ | включает KiCad top/bottom CPL (75 + 73 деталей, `InstancedMesh`) и реальный 3D STEP 13.3 МБ (151 меш, 121k треугольников) |

**Замеры (Node, полный конвейер unzip→detect→метрики→pcb-stackup):** самая плотная 6-слойка — ~890 мс, плата с F_Cu 2.1МБ — ~895 мс. В браузере этот конвейер идёт в Web Worker → UI не блокируется. SVG ≤9k элементов — браузер тянет статикой; для патологических случаев — растр-в-canvas.

**Урок Allegro:** content-sniff верно относит `.art`→gerber, `.tap`→drill, и парсер их читает; но `whats-that-gerber` не знает Allegro-имена (`lyr1`/`smc`/`tslk`) → тип слоя доназначается вручную в таблице маппинга. Парсер/рендер формат-устойчивы; слабое место — ТОЛЬКО определение типа по нестандартному имени.

Источники: [gerbv](https://github.com/gerbv/gerbv) (`example/`), [tracespace](https://github.com/tracespace/tracespace) (`packages/fixtures/gerbers`). Лицензии — в соответствующих репозиториях; используются только для тестирования.

## `generated/` — синтетические платы с известными метриками

Сгенерированы `generate_gerbers.py` (RS-274X / Gerber X2, MM, FSLAX46; Excellon с
десятичными координатами — без неоднозначности формата). Ожидаемые метрики — в
`generated/expected.json`.

| Архив | Габариты (контур) | Медь | Min drill | Отв. |
|---|---|---|---|---|
| `synthetic_2layer_50x30.zip` | 50 × 30 мм | 2 | 0.30 мм | 15 |
| `synthetic_4layer_80x60.zip` | 80 × 60 мм | 4 | 0.20 мм | 20 |
| `synthetic_1layer_1inch.zip` | 25.4 × 25.4 мм | 1 | 0.15 мм | 5 |

**Нюанс габаритов:** контур нарисован линией апертурой 0.1 мм, поэтому bounding box
рендера = габарит + 0.1 мм (напр. 50.10 × 30.10). Габариты платы считаются по
центральной линии контура → ожидать 50 × 30 с допуском ±0.1 мм (вычитать ширину линии
контура или сравнивать с допуском).

Перегенерировать: `python3 test-data/generate_gerbers.py`
