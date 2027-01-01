// Lazy loader and typed bridge for freestanding Blood WASM (`gerber_blood.wasm`).
// Works both in browser/Web Worker (fetch) and in Node.js test runners (fs.readFileSync).
import type { HolePos } from './parse';
import type { LayerSide, LayerType } from './types';

interface BloodExports {
  memory: WebAssembly.Memory;
  blood_alloc(len: number, align: number): number;
  blood_free(ptr: number, len: number): void;
  gb_parse_drill_into(ptr: number, len: number, outPtr: number, outLen: number): number;
  gb_analyze_mapped_into(ptr: number, len: number, outPtr: number, outLen: number): number;
}

export interface BloodDrillOut {
  min_drill_mm: number | null;
  holes: number;
  slots: number;
  positions: HolePos[];
}

export interface BloodMappedLayer {
  name: string;
  text: string;
  layer_type: LayerType;
  side: LayerSide | 'none';
  enabled: boolean;
  cls: string;
}

export interface BloodMappedOut {
  top_svg: string;
  bottom_svg: string;
  has_view_box: boolean;
  vb_x: number;
  vb_y: number;
  vb_w: number;
  vb_h: number;
  units: 'mm' | 'in';
  holes: HolePos[];
  metrics: {
    length_mm: number | null;
    width_mm: number | null;
    layers_count: number;
    min_drill_mm: number | null;
    hole_count: number;
    slot_count: number;
    from_outline: boolean;
  };
}

let cachedExports: Promise<BloodExports> | null = null;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasmBytes(): Promise<ArrayBuffer | Uint8Array> {
  const isNode = typeof process !== 'undefined' && !!process.versions?.node;
  if (isNode) {
    // Dynamic import via Function so browser bundlers do not pull node:fs/node:path
    const dynImport = new Function('m', 'return import(m)') as (m: string) => Promise<Record<string, unknown>>;
    const fs = (await dynImport('node:fs')) as { readFileSync(p: string): Uint8Array; existsSync(p: string): boolean };
    const path = (await dynImport('node:path')) as { resolve(...p: string[]): string };
    const candidates = [
      path.resolve(process.cwd(), 'public/gerber_blood.wasm'),
      path.resolve(process.cwd(), 'app/public/gerber_blood.wasm'),
      path.resolve(process.cwd(), '../app/public/gerber_blood.wasm'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return fs.readFileSync(p);
    }
    throw new Error('gerber_blood.wasm not found in Node environment');
  }
  const baseHref = typeof location !== 'undefined' ? location.href : 'http://localhost/';
  const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost';
  const urls = [
    new URL('../gerber_blood.wasm', baseHref).toString(),
    new URL('/gerber_blood.wasm', origin).toString(),
    new URL('./gerber_blood.wasm', baseHref).toString(),
  ];
  let lastStatus = 0;
  for (const url of urls) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        // Guard against SPA HTML fallback returning 200 text/html instead of WASM magic (\0asm)
        const magic = new Uint8Array(buf, 0, 4);
        if (magic[0] === 0x00 && magic[1] === 0x61 && magic[2] === 0x73 && magic[3] === 0x6d) {
          return buf;
        }
      } else {
        lastStatus = resp.status;
      }
    } catch {
      // try next candidate URL
    }
  }
  throw new Error(`Failed to fetch gerber_blood.wasm (last HTTP ${lastStatus})`);
}

export function getBloodWasm(): Promise<BloodExports> {
  if (!cachedExports) {
    cachedExports = (async () => {
      const bytes = await loadWasmBytes();
      const mod = await WebAssembly.compile(bytes as BufferSource);
      const inst = await WebAssembly.instantiate(mod, {});
      return inst.exports as unknown as BloodExports;
    })();
  }
  return cachedExports;
}

function callJsonExport<T>(
  wasm: BloodExports,
  fn: (inPtr: number, inLen: number, outPtr: number, outLen: number) => number,
  inputBytes: Uint8Array,
  initialOutCap: number
): T {
  const inLen = Math.max(1, inputBytes.length);
  const inPtr = wasm.blood_alloc(inLen, 1);
  if (inputBytes.length > 0) {
    new Uint8Array(wasm.memory.buffer, inPtr, inputBytes.length).set(inputBytes);
  }
  let outCap = initialOutCap;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const outPtr = wasm.blood_alloc(outCap, 1);
      try {
        const written = fn(inPtr, inputBytes.length, outPtr, outCap);
        if (written > 0) {
          const slice = new Uint8Array(wasm.memory.buffer, outPtr, written);
          return JSON.parse(decoder.decode(slice)) as T;
        }
      } finally {
        wasm.blood_free(outPtr, outCap);
      }
      outCap *= 2;
    }
    throw new Error('Blood WASM call returned 0 bytes');
  } finally {
    wasm.blood_free(inPtr, inLen);
  }
}

export async function bloodParseDrill(content: string): Promise<BloodDrillOut> {
  const wasm = await getBloodWasm();
  const bytes = encoder.encode(content);
  const cap = Math.max(256 * 1024, bytes.length * 4);
  return callJsonExport<BloodDrillOut>(wasm, wasm.gb_parse_drill_into, bytes, cap);
}

export async function bloodAnalyzeMapped(layers: BloodMappedLayer[]): Promise<BloodMappedOut> {
  const wasm = await getBloodWasm();
  const payload = encoder.encode(JSON.stringify({ layers }));
  return callJsonExport<BloodMappedOut>(wasm, wasm.gb_analyze_mapped_into, payload, 16 * 1024 * 1024);
}
