// Парсер Pick-and-Place (CPL / .pos / CSV) из KiCad, JLCPCB и Altium + быстрая
// процедурная сборка компонентов через THREE.InstancedMesh (~6-7 draw calls на 2000+ деталей).

export interface CplComponent {
  ref: string;
  val: string;
  pkg: string;
  xMm: number;
  yMm: number;
  rotDeg: number;
  side: 'top' | 'bottom';
}

export interface CplBoardInfo {
  cxMm: number;
  cyMm: number;
  mmW: number;
  mmH: number;
  thickness: number;
}

export interface CplBuildOpts {
  flipY?: boolean;
  originMode?: 'gerber' | 'center';
}

export interface BuiltCpl {
  group: import('three').Group;
  dispose: () => void;
  pickInfo: (mesh: import('three').Object3D, instanceId: number) => CplComponent | null;
  count: number;
}

type Delim = ',' | ';' | '\t' | 'ws';

function splitCsvLine(line: string, delim: ',' | ';' | '\t'): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function splitWsLine(line: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"]|"")*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push(m[1] != null ? m[1].replace(/""/g, '"') : m[2]);
  }
  return out;
}

function splitRow(line: string, delim: Delim): string[] {
  return delim === 'ws' ? splitWsLine(line) : splitCsvLine(line, delim);
}

function extractHeaderUnit(h: string): number | null {
  const m = h.match(/[[(]\s*(mm|mil|mils|in|inch|inches|cm|um|µm)\s*[\])]\s*$/i);
  if (!m) return null;
  const u = m[1].toLowerCase();
  if (u === 'mil' || u === 'mils') return 0.0254;
  if (u === 'in' || u === 'inch' || u === 'inches') return 25.4;
  if (u === 'cm') return 10;
  if (u === 'um' || u === 'µm') return 0.001;
  return 1;
}

function normHeader(h: string): string {
  // Снимаем суффиксы единиц измерения: "Mid X(mm)" -> "Mid X", "Center-X [mil]" -> "Center-X"
  const stripped = h.replace(/[[(]\s*(?:mm|mil|mils|in|inch|inches|cm|um|µm|deg|°)\s*[\])]\s*$/i, '');
  return stripped.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

function detectDelim(line: string): Delim {
  const counts: [',' | ';' | '\t', number][] = [
    ['\t', (line.match(/\t/g) ?? []).length],
    [';', (line.match(/;/g) ?? []).length],
    [',', (line.match(/,/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] >= 3 ? counts[0][0] : 'ws';
}

function parseLengthMm(raw: string | undefined, defaultScale = 1): number {
  if (!raw) return NaN;
  const s = raw.trim().replace(/^["']|["']$/g, '').trim();
  const m = s.match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(mm|mils?|in|"|inch|inches|cm|um|µm)?$/i);
  if (!m) return NaN;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return NaN;
  const unit = (m[2] ?? '').toLowerCase();
  if (unit === 'mil' || unit === 'mils') return v * 0.0254;
  if (unit === 'in' || unit === '"' || unit === 'inch' || unit === 'inches') return v * 25.4;
  if (unit === 'cm') return v * 10;
  if (unit === 'um' || unit === 'µm') return v * 0.001;
  if (unit === 'mm') return v;
  return v * defaultScale;
}

function parseSide(raw: string | undefined): 'top' | 'bottom' {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'bottom' || s === 'bot' || s === 'b' || s === 'back' || s === 'solder' || s === 'bottomlayer' || s === '底层' || s === '背面') {
    return 'bottom';
  }
  return 'top';
}

interface ColMap {
  ref: number;
  val: number;
  pkg: number;
  x: number;
  y: number;
  rot: number;
  side: number;
  xScale: number | null;
  yScale: number | null;
}

function matchColumns(headers: string[]): ColMap | null {
  const norm = headers.map(normHeader);
  const find = (names: string[]) => norm.findIndex((h) => names.includes(h));
  const ref = find(['ref', 'refdes', 'designator', 'part', 'component', '位号', '元件位号', '编号']);
  const x = find(['posx', 'midx', 'centerx', 'x', 'coordx', 'locationx', 'refx', '中心x', 'x坐标']);
  const y = find(['posy', 'midy', 'centery', 'y', 'coordy', 'locationy', 'refy', '中心y', 'y坐标']);
  if (ref < 0 || x < 0 || y < 0) return null;
  const val = find(['val', 'value', 'comment', 'description', '参数', '值', '元件值', '评论']);
  const pkg = find(['package', 'footprint', 'pattern', 'pkg', 'shape', '封装', '封装名称']);
  const rot = find(['rot', 'rotation', 'angle', 'orient', 'orientation', '旋转', '角度', '旋转角度']);
  const side = find(['side', 'layer', 'tb', 'face', 'boardside', '层', '面', '贴片面', '图层']);
  return {
    ref, val, pkg, x, y, rot, side,
    xScale: extractHeaderUnit(headers[x] ?? ''),
    yScale: extractHeaderUnit(headers[y] ?? ''),
  };
}

function parseEagleMount(lines: string[], side: 'top' | 'bottom', unitHint: number): CplComponent[] {
  // Eagle / Fusion .mnt (top) / .mnb (bottom): Ref X Y Rot Val Pkg
  const items: CplComponent[] = [];
  for (const line of lines) {
    const raw = line.trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;
    const row = splitWsLine(raw);
    if (row.length < 4) continue;
    const xMm = parseLengthMm(row[1], unitHint);
    const yMm = parseLengthMm(row[2], unitHint);
    const rotNum = Number(row[3].replace(/[^\d.eE+-]/g, ''));
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm) || !Number.isFinite(rotNum)) continue;
    items.push({
      ref: row[0],
      val: row[4] ?? '',
      pkg: row[5] ?? '',
      xMm,
      yMm,
      rotDeg: rotNum,
      side,
    });
  }
  return items;
}

/** Удалить дубликаты при объединении нескольких CPL-файлов (ключ: ref + side). */
export function dedupeCpl(items: CplComponent[]): CplComponent[] {
  const seen = new Map<string, number>();
  const out: CplComponent[] = [];
  for (const it of items) {
    const key = `${it.ref.trim().toUpperCase()}\0${it.side}`;
    const prevIdx = seen.get(key);
    if (prevIdx == null) {
      seen.set(key, out.length);
      out.push(it);
    } else if (!out[prevIdx].pkg && it.pkg) {
      out[prevIdx] = it;
    }
  }
  return out;
}

/** Разбор Pick-and-Place / CPL файлов (KiCad .pos/.csv, JLCPCB CPL, Altium CSV, EasyEDA, Eagle .mnt/.mnb). */
export function parseCpl(text: string, opts?: { filename?: string }): CplComponent[] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  const fname = (opts?.filename ?? '').toLowerCase();
  const defaultSide: 'top' | 'bottom' = /(?:(?:^|[^a-z0-9])(?:bottom|bot)(?:$|[^a-z0-9])|\.mnb$)/i.test(fname) ? 'bottom' : 'top';
  let unitHint = 1;
  let headerIdx = -1;
  let delim: Delim = ',';
  let cols: ColMap | null = null;

  const scanLimit = Math.min(lines.length, 40);
  for (let i = 0; i < scanLimit; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    if (/\bunit\s*[:=]\s*inches\b/i.test(raw) || /\bunits?\s*=\s*in\b/i.test(raw)) unitHint = 25.4;
    else if (/\bunit\s*[:=]\s*mils?\b/i.test(raw)) unitHint = 0.0254;
    else if (/\bunit\s*[:=]\s*mm\b/i.test(raw)) unitHint = 1;

    // KiCad .pos хранит заголовок в строке комментария: "# Ref Val Package PosX PosY Rot Side"
    const candidate = raw.startsWith('#') ? raw.replace(/^#+\s*/, '') : raw;
    if (!candidate) continue;
    const d = detectDelim(candidate);
    const parsedCols = matchColumns(splitRow(candidate, d));
    if (parsedCols) {
      headerIdx = i;
      delim = d;
      cols = parsedCols;
      break;
    }
  }

  // Fallback для Eagle / Fusion .mnt (top) и .mnb (bottom) без заголовка
  if (!cols) {
    if (/\.(mnt|mnb)$/.test(fname)) {
      return parseEagleMount(lines, fname.endsWith('.mnb') ? 'bottom' : 'top', unitHint);
    }
    return [];
  }

  const items: CplComponent[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;
    const row = splitRow(raw, delim);
    if (row.length <= Math.max(cols.ref, cols.x, cols.y)) continue;
    const ref = row[cols.ref] ?? '';
    if (!ref) continue;
    const xMm = parseLengthMm(row[cols.x], cols.xScale ?? unitHint);
    const yMm = parseLengthMm(row[cols.y], cols.yScale ?? unitHint);
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) continue;
    const rotRaw = cols.rot >= 0 ? row[cols.rot] : undefined;
    const rotNum = rotRaw ? Number(rotRaw.replace(/[^\d.eE+-]/g, '')) : 0;
    items.push({
      ref,
      val: cols.val >= 0 ? (row[cols.val] ?? '') : '',
      pkg: cols.pkg >= 0 ? (row[cols.pkg] ?? '') : '',
      xMm,
      yMm,
      rotDeg: Number.isFinite(rotNum) ? rotNum : 0,
      side: cols.side >= 0 ? parseSide(row[cols.side]) : defaultSide,
    });
  }
  return items;
}

// --- Процедурная сборка компонентов через InstancedMesh ---
type StyleKey = 'res' | 'cap' | 'ic' | 'conn' | 'diode' | 'led' | 'generic';

const STYLE_COLOR: Record<StyleKey, number> = {
  res: 0x242830,
  cap: 0x8d6742,
  ic: 0x1e2228,
  conn: 0xd9dce2,
  diode: 0x2b2d34,
  led: 0xf4f0c2,
  generic: 0x5c6676,
};

const STYLE_MAT_PARAMS: Record<StyleKey, { roughness: number; metalness: number }> = {
  res: { roughness: 0.65, metalness: 0.2 },
  cap: { roughness: 0.55, metalness: 0.1 },
  ic: { roughness: 0.72, metalness: 0.15 },
  conn: { roughness: 0.45, metalness: 0.35 },
  diode: { roughness: 0.65, metalness: 0.15 },
  led: { roughness: 0.28, metalness: 0.05 },
  generic: { roughness: 0.6, metalness: 0.2 },
};

const CHIP_SIZES: Record<string, [number, number, number]> = {
  '01005': [0.4, 0.2, 0.15],
  '0201': [0.6, 0.3, 0.25],
  '0402': [1.0, 0.5, 0.35],
  '0603': [1.6, 0.8, 0.45],
  '0805': [2.0, 1.25, 0.6],
  '1206': [3.2, 1.6, 0.7],
  '1210': [3.2, 2.5, 0.8],
  '2010': [5.0, 2.5, 0.8],
  '2512': [6.3, 3.2, 0.9],
};

function isNonPhysicalPart(ref: string, pkg: string): boolean {
  if (/^(?:FID\d*|MH\d+|TP\d+)$/i.test(ref)) return true;
  if (/(?:FIDUCIAL|MOUNTING[_\s-]?HOLE|TEST[_\s-]?POINT)/i.test(pkg)) return true;
  return false;
}

function clampDim(v: number): number {
  return Math.max(0.3, Math.min(40, v));
}

function heightForPackage(p: string, style: StyleKey): number {
  if (/(?:BGA|LGA)/.test(p)) return 1.2;
  if (/(?:WLCSP|X2SON)/.test(p)) return 0.55;
  if (/(?:WSON|DFN|QFN)/.test(p)) return 0.8;
  if (style === 'conn') return 3.0;
  if (style === 'ic') return 1.0;
  return 0.8;
}

function extractExplicitBodyMm(p: string): [number, number] | null {
  // 1. Явный размер корпуса с суффиксом mm: 1.934x2.434mm, 9.0x13.0mm, 3x3mm (пропускаем EP*!)
  const mmRe = /(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)MM/g;
  let m: RegExpExecArray | null;
  while ((m = mmRe.exec(p)) !== null) {
    const prefix = p.slice(Math.max(0, m.index - 6), m.index);
    if (/(?:EP|PITCH|P)$/.test(prefix) || /LAYOUT/.test(prefix)) continue;
    const a = Number(m[1]), b = Number(m[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      return [clampDim(a), clampDim(b)];
    }
  }
  // 2. Десятичный размер корпуса без mm: Oscilator_2.5x2.0
  const decRe = /(?:^|[_-])(\d+\.\d+)X(\d+\.\d+)(?:$|[_-])/g;
  while ((m = decRe.exec(p)) !== null) {
    const prefix = p.slice(Math.max(0, m.index - 6), m.index + 1);
    if (/(?:EP|P|LAYOUT)[_-]?$/.test(prefix)) continue;
    const a = Number(m[1]), b = Number(m[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      return [clampDim(a), clampDim(b)];
    }
  }
  return null;
}

function classifyStyle(ref: string, pkg: string): StyleKey {
  const p = pkg.toUpperCase();
  const r = ref.toUpperCase();
  if (/^(USB|CONN|HDR|HEADER|PIN|J\d|P\d|CON\d)/.test(r) || /(USB|HEADER|PINHEADER|CONN|SOCKET|RJ45|HDMI|JST|FPC|FFC)/.test(p)) {
    return 'conn';
  }
  if (/^(LED|LD\d)/.test(r) || /LED/.test(p)) return 'led';
  if (/^D\d/.test(r) || /(SOD|DO-|SMA|SMB|SMC)/.test(p)) return 'diode';
  if (/^(U\d|IC\d|Q\d|Y\d|X\d)/.test(r) || /(SOIC|SSOP|TSSOP|MSOP|QFN|DFN|WSON|X2SON|WLCSP|TQFP|LQFP|QFP|BGA|LGA|SOT|DIP|SOP)/.test(p)) {
    return 'ic';
  }
  if (/^C\d/.test(r) || /CAP/.test(p)) return 'cap';
  if (/^(R\d|RN\d|FB\d|L\d)/.test(r) || /(RES|IND)/.test(p)) return 'res';
  return 'generic';
}

function estimateSize(pkg: string, style: StyleKey): [number, number, number] {
  const p = pkg.toUpperCase();
  // Сначала проверяем явные размеры корпуса в имени футпринта (напр. 1.934x2.434mm, 9.0x13.0mm, 2.5x2.0)
  const explicit = extractExplicitBodyMm(p);
  if (explicit) return [explicit[0], explicit[1], heightForPackage(p, style)];

  const chip = p.match(/(?:^|[^0-9])(01005|0201|0402|0603|0805|1206|1210|2010|2512)(?:$|[^0-9])/);
  if (chip) {
    const [l, w, h] = CHIP_SIZES[chip[1]];
    return [l, w, style === 'cap' ? h * 1.25 : style === 'led' ? h * 1.3 : h];
  }
  if (/0404/.test(p) && style === 'led') return [1.0, 1.0, 0.5];
  const bga = p.match(/(?:BGA|LGA)[-_]?(\d{2,3})/);
  if (bga) {
    const pins = Number(bga[1]);
    const side = Math.max(3.5, Math.min(24, Math.sqrt(pins) * 0.7));
    return [side, side, 1.2];
  }
  const qfn = p.match(/(?:QFN|DFN|WSON|X2SON)[-_]?(\d{1,3})/);
  if (qfn) {
    const pins = Number(qfn[1]);
    const side = Math.max(1.0, Math.min(12, pins * 0.14 + 0.8));
    return [side, side, heightForPackage(p, style)];
  }
  const qfp = p.match(/(?:T?QFP|LQFP)[-_]?(\d{2,3})/);
  if (qfp) {
    const pins = Number(qfp[1]);
    const side = Math.max(5.0, Math.min(24, pins * 0.15 + 2.0));
    return [side, side, 1.4];
  }
  const soic = p.match(/(?:SOIC|SOP|SSOP|TSSOP|MSOP)[-_]?(\d{1,2})/);
  if (soic) {
    const pins = Number(soic[1]);
    const len = Math.max(3.0, Math.min(16, (pins / 2) * 1.1));
    return [len, /SSOP|TSSOP|MSOP/.test(p) ? 4.4 : 4.9, 1.4];
  }
  if (/SOT[-_]?223/.test(p)) return [6.5, 3.5, 1.6];
  if (/SOT[-_]?89/.test(p)) return [4.5, 2.5, 1.5];
  if (/SOT[-_]?23/.test(p)) return [2.9, 1.6, 1.1];
  if (/USB.*MICRO[-_]?B|MICRO[-_]?USB/.test(p)) return [7.5, 5.4, 2.6];
  if (/USB/.test(p)) return [9.0, 7.3, 3.2];
  const hdr = p.match(/(\d{1,2})X(\d{1,2})/);
  if (style === 'conn' && hdr) {
    const a = Number(hdr[1]), b = Number(hdr[2]);
    return [Math.max(2.5, a * 2.54), Math.max(2.5, b * 2.54), 6.0];
  }
  if (style === 'conn') return [5.0, 3.0, 3.5];
  if (style === 'ic') return [3.0, 3.0, 0.9];
  return [1.6, 0.8, 0.6];
}

export function buildCplGroup(
  THREE: typeof import('three'),
  items: CplComponent[],
  board: CplBoardInfo,
  opts?: CplBuildOpts,
): BuiltCpl {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];
  const physicalItems = items.filter((it) => !isNonPhysicalPart(it.ref, it.pkg));
  const buckets = new Map<StyleKey, CplComponent[]>();
  for (const it of physicalItems) {
    const k = classifyStyle(it.ref, it.pkg);
    let list = buckets.get(k);
    if (!list) { list = []; buckets.set(k, list); }
    list.push(it);
  }

  // Единая геометрия куба со смещением вверх: z ∈ [0, 1] → основание ровно на поверхности платы
  const unitGeo = new THREE.BoxGeometry(1, 1, 1);
  unitGeo.translate(0, 0, 0.5);
  disposables.push(unitGeo);

  const meshItems = new Map<object, CplComponent[]>();
  const dummy = new THREE.Object3D();
  const zTop = board.thickness / 2 + 0.062;
  const flipY = opts?.flipY === true;
  const centerMode = opts?.originMode === 'center';

  for (const [style, list] of buckets) {
    const mp = STYLE_MAT_PARAMS[style];
    const mat = new THREE.MeshStandardMaterial({
      color: STYLE_COLOR[style],
      roughness: mp.roughness,
      metalness: mp.metalness,
    });
    disposables.push(mat);
    const mesh = new THREE.InstancedMesh(unitGeo, mat, list.length);
    mesh.userData.cplStyle = style;
    list.forEach((it, idx) => {
      const [sx, sy, sz] = estimateSize(it.pkg, style);
      const x = centerMode ? it.xMm : it.xMm - board.cxMm;
      const y = centerMode
        ? (flipY ? -it.yMm : it.yMm)
        : (flipY ? board.cyMm - it.yMm : it.yMm - board.cyMm);
      const rad = (it.rotDeg * Math.PI) / 180;
      dummy.position.set(x, y, it.side === 'top' ? zTop : -zTop);
      if (it.side === 'top') dummy.rotation.set(0, 0, rad);
      else dummy.rotation.set(Math.PI, 0, -rad);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    meshItems.set(mesh, list);
    disposables.push(mesh);
  }

  return {
    group,
    count: physicalItems.length,
    pickInfo: (mesh, instanceId) => {
      const list = meshItems.get(mesh);
      if (!list || instanceId < 0 || instanceId >= list.length) return null;
      return list[instanceId];
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
