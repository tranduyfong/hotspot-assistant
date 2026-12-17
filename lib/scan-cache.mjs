import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const scanRadius = radius => Math.min(1800, Math.max(500, Number(radius) || 1200));

// mapId fingerprints both the source image and its projection descriptor.
// Keep the original image, bounds and ALL candidates, including ambiguities.
export class ScanCache {
  constructor(directory, version) {
    this.directory = directory;
    this.version = version;
    this.byCode = new Map();
    this.byRegion = new Map();
  }
  add(scan) {
    if (scan.reused || scan.warning || scan.ocrVersion !== this.version || !scan.mapId ||
        !/^[a-f0-9-]+$/.test(scan.imageId) ||
        ![scan.left, scan.top, scan.width, scan.height].every(Number.isFinite) || scan.width <= 0 || scan.height <= 0 ||
        !Array.isArray(scan.candidates) || !scan.candidates.every(c => typeof c.code === 'string' &&
          Number.isFinite(c.x) && Number.isFinite(c.y) && c.x >= 0 && c.x < scan.width && c.y >= 0 && c.y < scan.height) ||
        !existsSync(join(this.directory, `${scan.imageId}.png`))) return;
    if (scan.exhaustive === true && scan.catalogHash) {
      const bounds = [scan.left,scan.top,scan.left+scan.width,scan.top+scan.height];
      this.byRegion.set(JSON.stringify([scan.mapId,scan.catalogHash,...bounds]),scan);
    }
    for (const code of new Set(scan.candidates.map(c => c.code))) {
      const key = JSON.stringify([scan.mapId, code]);
      const entries = (this.byCode.get(key) || []).filter(s => s.id !== scan.id);
      entries.push(scan);
      entries.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      this.byCode.set(key, entries);
    }
  }
  findRegion(mapId,catalogHash,{left,top,right,bottom}) {
    const scan=this.byRegion.get(JSON.stringify([mapId,catalogHash,left,top,right,bottom]));
    if(scan && existsSync(join(this.directory,scan.imageId+'.png')))return scan;
  }
  forReview(mapId,code,sourceImageId) {
    return this.byCode.get(JSON.stringify([mapId,code]))?.find(s =>
      (!sourceImageId || s.imageId===sourceImageId) && existsSync(join(this.directory,s.imageId+'.png')));
  }
  find(mapId, code, body = {}) {
    if (body.force || body.currentView || body.ocr === false) return;
    const radius = scanRadius(body.radius);
    return this.byCode.get(JSON.stringify([mapId, code]))?.find(s =>
      (!body.anchorCode || s.anchorCode === body.anchorCode) &&
      (s.radius === radius || (s.radius == null && Math.abs(Math.max(s.width, s.height) - radius * 2) <= 2)) &&
      existsSync(join(this.directory, `${s.imageId}.png`)));
  }
  codes(mapId) {
    const codes = [];
    for (const [key] of this.byCode) {
      const [map, code] = JSON.parse(key);
      if (map === mapId) codes.push(code);
    }
    return codes.sort();
  }
}
