import { existsSync } from 'node:fs';
import { OcrClient } from './ocr-client.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const projectRoot = fileURLToPath(new URL('..', import.meta.url));
export function ocrConfig() {
  const suffix = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
  const candidates = [process.env.OCR_PYTHON, join(projectRoot, '.venv', suffix), join(projectRoot, '../parcel-studio/.venv', suffix)].filter(Boolean);
  const python = candidates.find(existsSync);
  const modelDirs = [process.env.OCR_MODELS, join(projectRoot, '.data/models'), join(projectRoot, '../parcel-studio/.data/output/models/easyocr')].filter(Boolean);
  const models = modelDirs.find(p => existsSync(join(p, 'craft_mlt_25k.pth')) && existsSync(join(p, 'latin_g2.pth')));
  return { python, models, ready: Boolean(python && models) };
}
export const OCR_VERSION = 3;
// Version 3 stops early only for this exact target/parcel condition. A full
// scan may also be reused for targets it did not find, within the same batch.
export function ocrWasExhaustive(candidates, target) {
  return !candidates.some(p => p.code === target && p.confidence >= .9 && p.polygon?.length);
}
let client, clientKey;
export function closeOcr() { client?.close(); client = null; }
process.once('exit', closeOcr);
export function readLabels(imagePath, notify, signal, target, options = {}) {
  const config = ocrConfig();
  if (!config.ready) throw new Error('Chưa có OCR cục bộ. Chạy CAI_OCR.bat; hiện vẫn có thể chọn vị trí trực tiếp trên ảnh.');
  const nextKey = JSON.stringify(config);
  if (!client || clientKey !== nextKey) {
    closeOcr();
    clientKey = nextKey;
    client = new OcrClient(config.python, [join(projectRoot, 'scripts/ocr_worker.py'), '--serve'], {
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
  }
  return client.read({ ...options, image: imagePath, models: config.models, target }, notify, signal);
}
