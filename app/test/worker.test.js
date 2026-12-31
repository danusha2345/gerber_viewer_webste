// Освобождение Worker не должно оставлять обещания RPC навсегда pending.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = await mkdtemp(path.join(tmpdir(), 'gv-worker-'));
class FakeWorker {
  static last;
  constructor() { FakeWorker.last = this; }
  postMessage() { if (this.throwOnPost) throw new Error('post failed'); }
  terminate() { this.terminated = true; }
}
const savedWorker = globalThis.Worker;
globalThis.Worker = FakeWorker;
try {
  const outfile = path.join(dir, 'worker.cjs');
  await build({ entryPoints: [fileURLToPath(new URL('../src/core/workerClient.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
    define: { 'import.meta.url': JSON.stringify(import.meta.url) },
  });
  const { PcbWorker } = createRequire(import.meta.url)(outfile);
  const worker = new PcbWorker();
  const p = worker.analyze([]);
  const disposed = assert.rejects(p, /Worker disposed/);
  worker.dispose();
  await disposed;
  assert.equal(FakeWorker.last.terminated, true);
  await assert.rejects(worker.analyze([]), /Worker disposed/);
  worker.dispose();

  const failed = new PcbWorker();
  const pending = assert.rejects(failed.analyze([]), /module failed/);
  FakeWorker.last.onerror({ message: 'module failed' });
  await pending;
  await assert.rejects(failed.analyze([]), /Worker disposed/);

  const badMessage = new PcbWorker();
  FakeWorker.last.throwOnPost = true;
  await assert.rejects(badMessage.analyze([]), /post failed/);
  badMessage.dispose();
  console.log('OK: pending RPC, dispose, fatal error и postMessage failure');
} finally {
  globalThis.Worker = savedWorker;
  await rm(dir, { recursive: true, force: true });
}
