// Read-only with respect to VHUB; report only to the ignored local run folder.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ocrConfig, readLabels, closeOcr } from '../lib/ocr.mjs';

const image = process.argv[2], project = process.argv[3] || 'vinhomes-golden-city';
if (!image) throw new Error('Usage: node scripts/benchmark-ocr.mjs IMAGE [PROJECT]');
const config = ocrConfig(), body = { image: resolve(image), project, models: config.models };
const start = performance.now();
const standalone = await new Promise((resolve, reject) => {
  const child = spawn(config.python, ['scripts/ocr_worker.py'], {
    windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  let output = '', stderr = '';
  child.stdout.on('data', b => { output += b; });
  child.stderr.on('data', b => { stderr += b; });
  child.on('error', reject);
  child.on('close', code => {
    if (code) return reject(new Error(stderr || output));
    resolve(output.trim().split('\n').map(s => { try { return JSON.parse(s); } catch { return {}; } })
      .find(item => item.type === 'result')?.candidates);
  });
  child.stdin.end(JSON.stringify(body));
});
const standaloneMs = performance.now() - start;
const timedRead = async () => {
  const at = performance.now();
  const candidates = await readLabels(body.image, () => {}, undefined, undefined, { project });
  return { ms: performance.now() - at, candidates };
};
try {
  const cold = await timedRead(), warm = await timedRead();
  assert.deepEqual(cold.candidates, standalone, 'Cold worker changes OCR output');
  assert.deepEqual(warm.candidates, standalone, 'Warm worker changes OCR output');
  const report = { image: body.image, project, standaloneMs, coldMs: cold.ms, warmMs: warm.ms,
    warmSpeedup: standaloneMs / warm.ms, candidates: standalone.length, exactOutputMatch: true };
  await mkdir('.data/run/ocr-speed', { recursive: true });
  await writeFile('.data/run/ocr-speed/benchmark.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { closeOcr(); }
