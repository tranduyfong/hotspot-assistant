import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScanCache } from '../lib/scan-cache.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'vhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const scan = {
    id: 'a123', imageId: 'a123', sessionId: 'previous-session', mapId: 'map-a', ocrVersion: 3,
    left: 193, top: 391, width: 2400, height: 2400, radius: 1200, anchorCode: 'AS-07',
    candidates: [
      { code: 'AS-09', x: 302.25, y: 174.875, confidence: .92, polygon: null },
      { code: 'AS-11', x: 450, y: 170, confidence: .85, polygon: null },
      { code: 'AS-09', x: 1302.5, y: 1690, confidence: .82, polygon: null },
    ], createdAt: '2026-11-12T00:00:00Z',
  };
  await writeFile(join(directory, 'a123.png'), 'image-presence-fixture');
  const cache = new ScanCache(directory, 3);
  cache.add(scan);
  return { cache, scan, directory };
}
test('reuse a neighbouring exact code across sessions; preserve coordinates, image and ambiguity', async t => {
  const { cache, scan } = await fixture(t);
  assert.strictEqual(cache.find('map-a', 'AS-11'), scan);
  const result = cache.find('map-a', 'AS-09', { radius: 1200, anchorCode: 'AS-07' });
  assert.strictEqual(result, scan);
  assert.equal(result.candidates.filter(c => c.code === 'AS-09').length, 2);
  assert.deepEqual(cache.codes('map-a'), ['AS-09', 'AS-11']);
  assert.equal(cache.find('map-a', 'AS-090'), undefined);
  assert.equal(cache.forReview('map-a','AS-09',scan.imageId),scan);
  assert.equal(cache.forReview('map-a','AS-09','other-image'),undefined);
  assert.equal(cache.forReview('other-map','AS-09'),undefined);
  cache.add({...scan,id:'b123',radius:500,createdAt:'2026-12-01T00:00:00Z'});
  assert.equal(cache.forReview('map-a','AS-11').radius,500);
});
test('map/version, missing image, invalid coordinates and explicit scan options invalidate reuse', async t => {
  const { cache, scan, directory } = await fixture(t);
  assert.equal(cache.find('different-map', 'AS-09'), undefined);
  for (const options of [{ force: true }, { currentView: true }, { ocr: false }, { radius: 800 }, { anchorCode: 'AS-05' }])
    assert.equal(cache.find('map-a', 'AS-09', options), undefined);
  for (const change of [
    { ocrVersion: 2 }, { warning: 'incomplete' }, { candidates: [] }, { imageId: '../../outside' },
    { candidates: [{ code: 'BAD-01', x: -1, y: 1 }] },
    { candidates: [{ code: 'BAD-01', x: 1, y: 2400 }] },
  ]) {
    const isolated = new ScanCache(directory, 3);
    isolated.add({ ...scan, ...change });
    assert.equal(isolated.find('map-a', 'AS-09'), undefined);
    assert.deepEqual(isolated.codes('map-a'), []);
  }
  await rm(join(directory, 'a123.png'));
  assert.equal(cache.find('map-a', 'AS-09'), undefined);
});
test('original records from version 3 remain reusable; clones do not bloat the index', async t => {
  const { cache, scan } = await fixture(t);
  const legacy = { ...scan, radius: undefined };
  cache.add(legacy);
  assert.strictEqual(cache.find('map-a', 'AS-11'), legacy);
  cache.add({ ...scan, id: 'b123', reused: true });
  assert.equal(cache.byCode.get(JSON.stringify(['map-a', 'AS-11'])).length, 1);
});
test('an empty result is reusable only after full OCR on the same map, catalog and pixel bounds', async t=>{
  const {cache,scan,directory}=await fixture(t);
  const bounds={left:scan.left,top:scan.top,right:scan.left+scan.width,bottom:scan.top+scan.height};
  const completed={...scan,candidates:[],catalogHash:'catalog',exhaustive:true};
  cache.add({...completed,exhaustive:false});
  assert.equal(cache.findRegion(scan.mapId,'catalog',bounds),undefined);
  cache.add(completed);
  assert.equal(cache.findRegion(scan.mapId,'catalog',bounds),completed);
  assert.equal(cache.findRegion(scan.mapId,'changed',bounds),undefined);
  assert.equal(cache.findRegion('other','catalog',bounds),undefined);
  assert.equal(cache.findRegion(scan.mapId,'catalog',{...bounds,left:bounds.left+1}),undefined);
  await rm(join(directory,scan.imageId+'.png'));
  assert.equal(cache.findRegion(scan.mapId,'catalog',bounds),undefined);
});
