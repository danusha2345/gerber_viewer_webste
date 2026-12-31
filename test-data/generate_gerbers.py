#!/usr/bin/env python3
"""
Генератор синтетических Gerber (RS-274X / X2) + Excellon наборов с ЗАРАНЕЕ
ИЗВЕСТНЫМИ метриками — для детерминированной проверки модуля извлечения
габаритов / числа слоёв / минимального сверла во вьювере.

Запуск:  python3 generate_gerbers.py
Результат: test-data/generated/<board>/ + test-data/generated/<board>.zip

Метрики каждой платы перечислены в EXPECTED ниже и дублируются в expected.json.
"""
import os, json, zipfile, math

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "generated")

# --- помощники Gerber (единицы: мм, формат FSLAX46Y46 => 6 знаков после точки) ---
SCALE = 10 ** 6

def c(v):
    """мм -> целочисленная координата Gerber (6 десятичных)"""
    return str(int(round(v * SCALE)))

def gerber_header(file_function):
    return [
        "G04 Synthetic test gerber (generated)*",
        f"%TF.FileFunction,{file_function}*%",
        "%TF.GenerationSoftware,gerber-viewer,gerber-viewer-tests,1.0*%",
        "%FSLAX46Y46*%",
        "%MOMM*%",
        "G01*",
    ]

def write_lines(path, lines):
    with open(path, "w", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


def gen_board(name, W, H, copper_layers, drills, with_mask=True, with_silk=True):
    """
    W,H — габариты по контуру (мм). copper_layers — число медных слоёв (>=2).
    drills — список (diameter_mm, [(x,y),...]).
    Возвращает dict ожидаемых метрик.
    """
    d = os.path.join(OUT, name)
    os.makedirs(d, exist_ok=True)
    files = {}

    # --- Контур платы (Edge.Cuts) прямоугольник 0,0 .. W,H ---
    out = gerber_header("Profile,NP")
    out += ["%ADD10C,0.100000*%", "D10*",
            f"X{c(0)}Y{c(0)}D02*",
            f"X{c(W)}Y{c(0)}D01*",
            f"X{c(W)}Y{c(H)}D01*",
            f"X{c(0)}Y{c(H)}D01*",
            f"X{c(0)}Y{c(0)}D01*",
            "M02*"]
    files[f"{name}-Edge_Cuts.gbr"] = out

    # --- Медные слои: top, bottom, + внутренние ---
    # раскидаем пады по сетке внутри платы
    pads = []
    nx, ny = 5, 3
    for ix in range(nx):
        for iy in range(ny):
            x = (W) * (ix + 1) / (nx + 1)
            y = (H) * (iy + 1) / (ny + 1)
            pads.append((x, y))

    def copper_file(fn_func, fname):
        g = gerber_header(fn_func)
        g += ["%ADD10C,1.200000*%", "%ADD11C,0.300000*%", "D10*"]
        for (x, y) in pads:
            g.append(f"X{c(x)}Y{c(y)}D03*")
        # пара трасс
        g += ["D11*",
              f"X{c(pads[0][0])}Y{c(pads[0][1])}D02*",
              f"X{c(pads[-1][0])}Y{c(pads[-1][1])}D01*"]
        g.append("M02*")
        files[fname] = g

    copper_file("Copper,L1,Top", f"{name}-F_Cu.gbr")
    if copper_layers >= 2:
        copper_file(f"Copper,L{copper_layers},Bot", f"{name}-B_Cu.gbr")
    # внутренние слои L2..L(n-1)
    for li in range(2, copper_layers):
        copper_file(f"Copper,L{li},Inr", f"{name}-In{li-1}_Cu.gbr")

    # --- Маска (top/bottom) ---
    if with_mask:
        for side, func in (("F", "Soldermask,Top"), ("B", "Soldermask,Bot")):
            g = gerber_header(func)
            g += ["%ADD10C,1.400000*%", "D10*"]
            for (x, y) in pads:
                g.append(f"X{c(x)}Y{c(y)}D03*")
            g.append("M02*")
            files[f"{name}-{side}_Mask.gbr"] = g

    # --- Шелкография top ---
    if with_silk:
        g = gerber_header("Legend,Top")
        g += ["%ADD10C,0.150000*%", "D10*",
              f"X{c(W*0.1)}Y{c(H*0.85)}D02*",
              f"X{c(W*0.4)}Y{c(H*0.85)}D01*",
              "M02*"]
        files[f"{name}-F_Silkscreen.gbr"] = g

    # --- Excellon сверловка (десятичные координаты => без неоднозначности формата) ---
    exc = ["M48", "; Synthetic drill (generated)", "FMAT,2", "METRIC,000.000"]
    tool_ids = {}
    for i, (dia, _) in enumerate(drills, start=1):
        tool_ids[i] = dia
        exc.append(f"T{i}C{dia:.3f}")
    exc += ["%", "G90", "G05"]
    total_holes = 0
    for i, (dia, holes) in enumerate(drills, start=1):
        exc.append(f"T{i}")
        for (x, y) in holes:
            exc.append(f"X{x:.3f}Y{y:.3f}")
            total_holes += 1
    exc.append("M30")
    files[f"{name}.drl"] = exc

    # --- запись файлов ---
    for fname, lines in files.items():
        write_lines(os.path.join(d, fname), lines)

    # --- zip ---
    zip_path = os.path.join(OUT, f"{name}.zip")
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for fname in files:
            z.write(os.path.join(d, fname), fname)

    min_drill = min(dia for dia, _ in drills)
    expected = {
        "name": name,
        "width_mm": W,
        "height_mm": H,
        "copper_layers": copper_layers,
        "min_drill_mm": min_drill,
        "hole_count": total_holes,
        "files": sorted(files.keys()),
        "zip": os.path.basename(zip_path),
    }
    print(f"  {name}: {W}x{H}mm, {copper_layers} cu, minDrill={min_drill}mm, holes={total_holes}, files={len(files)}")
    return expected


def grid_holes(W, H, n, inset=3.0):
    """n отверстий, разложенных по периметру/сетке внутри платы"""
    pts = []
    for k in range(n):
        ang = 2 * math.pi * k / n
        x = W / 2 + (W / 2 - inset) * 0.6 * math.cos(ang)
        y = H / 2 + (H / 2 - inset) * 0.6 * math.sin(ang)
        pts.append((round(x, 3), round(y, 3)))
    return pts


def main():
    os.makedirs(OUT, exist_ok=True)
    all_expected = []

    # Плата 1: 2 слоя, 50x30мм, min drill 0.3мм, всего 15 отверстий
    all_expected.append(gen_board(
        "synthetic_2layer_50x30",
        W=50.0, H=30.0, copper_layers=2,
        drills=[
            (0.300, grid_holes(50, 30, 4)),
            (0.500, grid_holes(50, 30, 6, inset=6)),
            (0.800, grid_holes(50, 30, 3, inset=9)),
            (1.000, grid_holes(50, 30, 2, inset=12)),
        ],
    ))

    # Плата 2: 4 слоя, 80x60мм, min drill 0.2мм, всего 20 отверстий
    all_expected.append(gen_board(
        "synthetic_4layer_80x60",
        W=80.0, H=60.0, copper_layers=4,
        drills=[
            (0.200, grid_holes(80, 60, 5)),
            (0.400, grid_holes(80, 60, 7, inset=8)),
            (0.600, grid_holes(80, 60, 5, inset=14)),
            (1.200, grid_holes(80, 60, 3, inset=20)),
        ],
    ))

    # Плата 3: 1 слой (только top copper), 25.4x25.4мм, min drill 0.15мм
    all_expected.append(gen_board(
        "synthetic_1layer_1inch",
        W=25.4, H=25.4, copper_layers=1,
        drills=[
            (0.150, grid_holes(25.4, 25.4, 3, inset=2)),
            (0.900, grid_holes(25.4, 25.4, 2, inset=5)),
        ],
        with_mask=True, with_silk=False,
    ))

    with open(os.path.join(OUT, "expected.json"), "w") as f:
        json.dump(all_expected, f, indent=2, ensure_ascii=False)
    print(f"\nГотово: {len(all_expected)} плат -> {OUT}")
    print("Ожидаемые метрики записаны в generated/expected.json")


if __name__ == "__main__":
    main()
