// Promise-обёртка над воркером (RPC по id) + колбэк прогресса.
import type { AnalyzeResult } from './types';
import type { Build3DParams, MappingEntry, UnzipResult } from './pcb.worker';
import type { BoardGeom } from './boardGeom';

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: (msg: string) => void;
};

export class PcbWorker {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private disposed = false;

  constructor() {
    this.worker = new Worker(new URL('./pcb.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      if ('progress' in m) {
        p.onProgress?.(m.progress);
        return;
      }
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(m.error));
    };
    // краш воркера (не загрузился модуль и т.п.): иначе pending-promise висят вечно
    // и UI остаётся с бесконечным спиннером
    this.worker.onerror = (e: ErrorEvent) => this.fail(new Error(e.message || 'Worker error'));
    this.worker.onmessageerror = () => this.fail(new Error('Worker message error'));
  }

  private fail(err: Error) {
    this.disposed = true;
    this.worker.terminate();
    this.rejectAll(err);
  }

  private rejectAll(err: Error) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private call<T>(msg: Record<string, unknown>, transfer: Transferable[], onProgress?: (m: string) => void): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('Worker disposed'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      try { this.worker.postMessage({ id, ...msg }, transfer); }
      catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  /** Распаковать архив. buffer передаётся (transfer) — это КОПИЯ, оригинальный File цел. */
  unzip(buffer: ArrayBuffer, onProgress?: (m: string) => void): Promise<UnzipResult> {
    return this.call<UnzipResult>({ cmd: 'unzip', buffer }, [buffer], onProgress);
  }

  analyze(mapping: MappingEntry[], onProgress?: (m: string) => void): Promise<AnalyzeResult> {
    return this.call<AnalyzeResult>({ cmd: 'analyze', mapping }, [], onProgress);
  }

  /** плоттинг + вычисление 3D-геометрии в воркере (transferable Float32Array) */
  build3d(params: Build3DParams, onProgress?: (m: string) => void): Promise<BoardGeom> {
    return this.call<BoardGeom>({ cmd: 'build3d', ...params }, [], onProgress);
  }

  /** ленивое чтение бинарного 3D-файла из архива (transferable ArrayBuffer, лимит 25 МБ) */
  getExtraBytes(path: string): Promise<ArrayBuffer> {
    return this.call<ArrayBuffer>({ cmd: 'getExtraBytes', path }, []);
  }

  /** ленивое чтение текстового CPL / Pick-and-Place файла из архива (лимит 10 МБ) */
  getExtraText(path: string): Promise<string> {
    return this.call<string>({ cmd: 'getExtraText', path }, []);
  }

  dispose() {
    if (this.disposed) return;
    this.fail(new Error('Worker disposed'));
  }
}
