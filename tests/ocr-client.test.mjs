import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { OcrClient } from '../lib/ocr-client.mjs';
import { ocrWasExhaustive } from '../lib/ocr.mjs';

test('only exhaustive OCR passes can share a not-found result with another batch target', () => {
  const text = { code: 'AS-09', confidence: .99, polygon: null };
  assert.equal(ocrWasExhaustive([], 'AS-09'), true);
  assert.equal(ocrWasExhaustive([text], 'AS-09'), true);
  const parcel = { ...text, polygon: [[0, 0], [1, 0], [1, 1]] };
  assert.equal(ocrWasExhaustive([parcel], 'AS-09'), false);
  assert.equal(ocrWasExhaustive([parcel], 'AS-090'), true);
});

function client(t) {
  const worker = new OcrClient(process.execPath, [fileURLToPath(new URL('./fixtures/ocr-process.mjs', import.meta.url))]);
  t.after(() => worker.close());
  return worker;
}
test('OCR requests retain a process and serialize responses without mixing target/coordinates', { timeout: 10000 }, async t => {
  const worker = client(t), progress = [];
  const [a, b] = await Promise.all([
    worker.read({ code: 'AS-09', x: 102.875, delay: 20 }, m => progress.push(m)),
    worker.read({ code: 'AS-090', x: 202.125 }, m => progress.push(m)),
  ]);
  assert.equal(a[0].pid, b[0].pid);
  assert.deepEqual([a[0].request, b[0].request], [1, 2]);
  assert.deepEqual([a[0].code, b[0].code, a[0].x, b[0].x], ['AS-09', 'AS-090', 102.875, 202.125]);
  assert.deepEqual(progress, ['Đọc mã trên ảnh', 'Đọc mã trên ảnh']);
});
test('abort an active job and a queued job; next OCR starts cleanly', { timeout: 10000 }, async t => {
  const worker = client(t), active = new AbortController(), queued = new AbortController();
  const a = worker.read({ delay: 5000 }, () => {}, active.signal);
  const b = worker.read({ code: 'must-not-run' }, () => {}, queued.signal);
  const rejectedA = assert.rejects(a, /dừng/), rejectedB = assert.rejects(b);
  queued.abort();
  setTimeout(() => active.abort(), 100);
  await Promise.all([rejectedA, rejectedB]);
  const fresh = await worker.read({ code: 'TH-01' });
  assert.equal(fresh[0].code, 'TH-01');
  assert.equal(fresh[0].request, 1);
});
test('worker crash or protocol error rejects and permits a new process', { timeout: 10000 }, async t => {
  const worker = client(t);
  await assert.rejects(worker.read({ crash: true }), /dừng/);
  await assert.rejects(worker.read({ error: true }), /fixture error/);
  assert.equal((await worker.read({ code: 'TH-02' }))[0].code, 'TH-02');
});
