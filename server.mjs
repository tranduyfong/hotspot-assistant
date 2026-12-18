import http from 'node:http';
import { instance } from './lib/instance.mjs';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { readFile, mkdir, writeFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VhubDriver, PROJECTS } from './lib/driver.mjs';
import { Store } from './lib/store.mjs';
import { MappingService } from './lib/mapping.mjs';
import { buildPatch, patchBounds } from './lib/tiles.mjs';
import { ocrConfig, readLabels, ocrWasExhaustive, OCR_VERSION } from './lib/ocr.mjs';
import { ScanCache, scanRadius } from './lib/scan-cache.mjs';
import { codeOf, nearestAnchors, worldToPixel, pixelToWorld,
  approvalKey, approvePosition } from './lib/domain.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const dataRoot = join(root, '.data', instance === 1 ? '' : `instance-${instance}`);
const MAX_BATCH = 50;
await mkdir(join(dataRoot, 'scans'), { recursive: true });
const store = new Store(dataRoot); await store.init();
const mapping = new MappingService(dataRoot); await mapping.init();
const scans = new Map();
const scanCache = new ScanCache(join(dataRoot, 'scans'), OCR_VERSION);
for (const name of await readdir(join(dataRoot, 'scans'))) {
  if (!/^[a-f0-9-]+\.json$/.test(name)) continue;
  const scan = JSON.parse(await readFile(join(dataRoot, 'scans', name), 'utf8'));
  scans.set(scan.id, scan);
  scanCache.add(scan);
}
const scanSessionId = randomUUID();
let job = null, abort = null;
let reviewBusy = false;
let anchorVersion = null, anchorOptions = {};
const notify = message => { if (job?.status === 'running') { job.message = message; job.updatedAt = new Date().toISOString(); } };
const driver = new VhubDriver(dataRoot, notify);
const key = randomBytes(24).toString('hex');
const port = Number(process.env.PORT || 4318 + instance - 1), origin = `http://127.0.0.1:${port}`;
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT không hợp lệ.');

function state() {
  const summary = driver.summary();
  if (anchorVersion !== driver.syncedAt) {
    anchorOptions = Object.fromEntries(driver.pending.map(p => [p.code, nearestAnchors(p.code, driver.hotspots)]));
    anchorVersion = driver.syncedAt;
  }
  const approvals = Object.values(store.data.approvals).filter(p => p.mapId === driver.map?.id && p.ocrVersion === OCR_VERSION);
  const recognizedCodes = scanCache.codes(driver.map?.id);
  return { ...summary, reviewBusy, projects: Object.values(PROJECTS), approvals, recognizedCodes, anchorOptions, ocrReady: ocrConfig().ready, job,
    history: store.data.history.slice(0, 25) };
}
function worldToMapPixel(world) {
  return worldToPixel(world, driver.map);
}
function startJob(action, callback, cancellable = false) {
  if (job?.status === 'running') throw new Error('Tool đang xử lý một việc khác.');
  job = { id: randomUUID(), action, status: 'running', message: 'Đang bắt đầu…', startedAt: new Date().toISOString(), cancellable };
  abort = new AbortController();
  const active = job;
  Promise.resolve().then(() => callback(abort.signal)).then(async result => {
    active.status = 'completed'; active.message = 'Hoàn tất'; active.result = result;
  }).catch(error => {
    active.status = abort.signal.aborted ? 'cancelled' : 'failed';
    active.message = String(error.message || error).split('Call log:')[0].slice(0, 1800);
  }).finally(() => { active.finishedAt = new Date().toISOString(); });
  return { jobId: active.id };
}
async function persistScan(scan) {
  scans.set(scan.id, scan);
  await writeFile(join(dataRoot, 'scans', `${scan.id}.json`), JSON.stringify(scan));
  scanCache.add(scan);
  return scan;
}
async function reuseScan(source, code, signal) {
  signal?.throwIfAborted();
  notify(`Dùng ảnh đã dò cho ${code}; giữ nguyên các vị trí để duyệt`);
  return persistScan({ ...source, id: randomUUID(), code, reused: true,
    sourceScanId: source.id, sessionId: scanSessionId, reusedAt: new Date().toISOString() });
}
function scanLocation(code, body) {
  if (!code || body.currentView) return {};
  const saved = store.data.approvals[approvalKey(driver.map.id,code)];
  if (saved?.ocrVersion === OCR_VERSION) return {center:saved};
  const anchors = nearestAnchors(code,driver.hotspots);
  const anchor = body.anchorCode ? anchors.find(a=>a.code===body.anchorCode) : anchors[0];
  if (anchor) return {anchor,center:worldToMapPixel(anchor)};
  // A confirmed neighbour still locates the street after its VHUB tag is removed.
  const local = Object.values(store.data.approvals).filter(p =>
    p.mapId === driver.map.id && p.ocrVersion === OCR_VERSION && p.source === 'user-reviewed');
  const neighbour = nearestAnchors(code,local,1)[0];
  return {anchor:neighbour,center:neighbour};
}
async function viewCenter() {
  if (!driver.page?.url().startsWith(driver.url)) throw new Error('Mở lại mặt bằng 2D của dự án đang chọn trên VHUB.');
  const world = await driver.page.evaluate(scene => {
    const k = document.getElementById('krpanoSWFObject');
    if (!k || k.get('image.type') !== 'flat' || String(k.get('xml.scene')).toLowerCase() !== scene) return null;
    return {ath:k.get('view.hlookat'), atv:k.get('view.vlookat')};
  },driver.scene);
  if (!world) throw new Error('Cảnh VHUB đã đổi. Kết nối lại mặt bằng 2D để quét.');
  const center = worldToMapPixel(world);
  if (center.x < 0 || center.x >= driver.map.width || center.y < 0 || center.y >= driver.map.height)
    throw new Error('Đưa dãy căn cần quét vào giữa màn hình VHUB.');
  return center;
}
async function scanCode(body, signal, {areaOnly = false, progress = ''} = {}) {
  if (!driver.map) throw new Error('Bấm Kết nối & đồng bộ trước.');
  const code = areaOnly ? null : codeOf(body.code);
  if (code && !driver.pending.some(p => p.code === code)) throw new Error('Căn này không còn nằm trong danh sách chờ gắn.');
  const reusable = code && scanCache.find(driver.map.id, code, body);
  if (reusable) return reuseScan(reusable, code, signal);
  const location = scanLocation(code,body);
  const center = location.center || await viewCenter();
  const quick = driver.projectId === 'vinhomes-hai-van-bay' && !body.force;
  const knownCodes=[...new Set([...driver.products,...driver.hotspots].map(p=>p.code))].sort();
  const catalog=createHash('sha256').update(JSON.stringify(knownCodes));
  if(driver.projectId==='vinhomes-global-gate-ha-long')catalog.update('blue-label-v2');
  if(driver.projectId==='vinhomes-hai-van-bay')catalog.update(quick ? 'hai-van-line-v2' : 'hai-van-full-v2');
  const catalogHash=catalog.digest('hex');
  if (!body.force && body.ocr!==false) {
    const region=scanCache.findRegion(driver.map.id,catalogHash,patchBounds(driver.map,center,body.radius));
    if(region)return reuseScan(region,code,signal);
  }
  const id = randomUUID(), output = join(dataRoot, 'scans', `${id}.png`);
  const bounds = await buildPatch({ context: driver.context, map: driver.map, center, radius: body.radius,
    root: dataRoot, output, notify, signal });
  const scan = { id, imageId: id, code, mapId: driver.map.id, ...bounds, anchorCode: location.anchor?.code || null, quick,
    candidates: [], radius: scanRadius(body.radius), ocrVersion: OCR_VERSION, createdAt: new Date().toISOString(), sessionId: scanSessionId };
  // Keep the readable patch even if OCR is cancelled or its dependencies are absent.
  await persistScan(scan);
  if (body.ocr !== false && ocrConfig().ready) {
    scan.candidates = (await readLabels(output, message=>notify(progress+message), signal, code, {
      project: driver.projectId, knownCodes, quick,
    })).map(c => ({ ...c, id: randomUUID() }));
    scan.exhaustive=ocrWasExhaustive(scan.candidates,code);
    scan.catalogHash=catalogHash;
  } else scan.warning = 'Vùng ảnh đã sẵn sàng. Có thể chọn vị trí trực tiếp; chạy CAI_OCR.bat để bật dò mã tự động.';
  return persistScan(scan);
}
async function scanArea(body, signal) {
  if (!ocrConfig().ready) throw new Error('Chạy CAI_OCR.bat để bật nhận diện mã.');
  const scan = await scanCode({radius:body.radius,currentView:true},signal,{areaOnly:true});
  const found = new Set(scan.candidates.map(c=>c.code));
  const codes = driver.pending.map(p=>p.code).filter(code=>found.has(code));
  const first = codes.find(code=>store.data.approvals[approvalKey(scan.mapId,code)]?.ocrVersion !== OCR_VERSION) || codes[0];
  const message = `Đọc được ${found.size} mã, trong đó có ${codes.length} căn chờ gắn.` +
    (first ? ' Duyệt từng vị trí trên ảnh.' : ' Đưa dãy khác vào giữa VHUB hoặc tăng vùng ảnh rồi quét lại.');
  return {message,codes,preview:first ? await reuseScan(scan,first,signal) : null};
}
async function scanBatch(body,signal) {
  const codes = [...new Set((body.codes || []).map(codeOf))];
  if (!driver.map) throw new Error('Bấm Kết nối & đồng bộ trước.');
  if (!codes.length || codes.length > MAX_BATCH) throw new Error(`Chọn từ 1 tới ${MAX_BATCH} căn mỗi lượt dò.`);
  const started = performance.now(), results = new Map(), withoutAnchor = [], located = [];
  const newImages = new Set();
  const mapId = driver.map.id;
  for (const code of codes) {
    signal.throwIfAborted();
    if (!driver.pending.some(p=>p.code===code)) throw new Error(`${code} không còn chờ gắn. Đồng bộ lại.`);
    const cached = scanCache.forReview(mapId,code);
    if (cached) {
      results.set(code,await reuseScan(cached,code,signal));
      continue;
    }
    const {center} = scanLocation(code,{});
    if (center) located.push({code,center});
    else withoutAnchor.push(code);
  }
  // Scan the densest neighbourhood first. An estimate only changes ordering:
  // skip a later read only for a real match or an identical completed patch.
  const radius = scanRadius(body.radius);
  for (const item of located) {
    item.neighbours = located.filter(({center}) =>
      Math.abs(center.x-item.center.x)<radius && Math.abs(center.y-item.center.y)<radius).length;
  }
  located.sort((a,b)=>b.neighbours-a.neighbours);
  for (const {code} of located) {
    const progress = `${results.size+1}/${codes.length} · ${code} · `;
    const scan = await scanCode({code,radius},signal,{progress});
    if (!scan.reused) newImages.add(scan.imageId);
    results.set(code,scan);
  }
  // All missing streets share one fallback patch, even if none of their codes occur in it.
  let area;
  for (const code of withoutAnchor) {
    signal.throwIfAborted();
    const cached = scanCache.forReview(mapId,code);
    if (cached) results.set(code,await reuseScan(cached,code,signal));
    else if (!area) {
      area = await scanCode({radius,currentView:true},signal,{areaOnly:true,progress:'Vùng VHUB · '});
      results.set(code,await reuseScan(area,code,signal));
    } else results.set(code,await reuseScan(area,code,signal));
  }
  // Later patches may have found a code that was missing in its own patch.
  for (const [code,scan] of results) {
    if (scan.candidates.some(c=>c.code===code)) continue;
    const better = scanCache.forReview(mapId,code);
    if (better) results.set(code,await reuseScan(better,code,signal));
  }
  const found = codes.filter(code=>results.get(code).candidates.some(c=>c.code===code));
  if (area && !area.reused) newImages.add(area.imageId);
  const reusedCount = codes.length-newImages.size;
  return {codes,scanIds:codes.map(code=>results.get(code).id),found,reusedCount,
    fallbackCount:withoutAnchor.length,scannedCount:codes.length-reusedCount,elapsedMs:Math.round(performance.now()-started)};
}
async function bodyOf(req) {
  let data = ''; for await (const chunk of req) { data += chunk; if (data.length > 256000) throw new Error('Yêu cầu quá lớn.'); }
  return data ? JSON.parse(data) : {};
}
function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
async function post(path, body) {
  if (reviewBusy) throw new Error('Đang ghi nhớ vị trí. Hãy chờ hoàn tất.');
  if (path.startsWith('/api/mapping/')) {
    if (job?.status === 'running' || driver.ownDrafts.size) throw new Error('Hoàn tất công việc và nháp gắn điểm trước khi dùng mapping 360.');
    return mapping.handle(path.slice('/api/mapping/'.length), body);
  }
  if (mapping.busy) throw new Error('Đang xử lý mapping 360. Hãy chờ hoàn tất.');
  if (path === '/api/cancel') {
    if (job?.status !== 'running' || !job.cancellable) throw new Error('Chỉ dừng được công việc dò ảnh đang chạy.');
    notify('Đang dừng dò mã…'); abort.abort(); return { ok: true };
  }
  if (path === '/api/connect' || path === '/api/sync') return startJob('sync', async () => {
    if (body.projectId && body.projectId !== driver.projectId) {
      if (driver.ownDrafts.size) throw new Error('Hãy lưu hoặc hủy nháp do tool tạo trước khi đổi dự án.');
      if (driver.page && driver.connected && driver.map) {
        try {
          await driver.ensureManager();
          if (await driver.nativeDraftCount())
            throw new Error('VHUB còn bản nháp ở dự án hiện tại. Hãy xử lý nháp rồi mới đổi dự án.');
        } catch (error) {
          if (error.message.includes('còn bản nháp')) throw error;
          throw new Error(`Không kiểm tra được bản nháp ở dự án hiện tại: ${error.message}`);
        }
      }
      driver.setProject(body.projectId);
      if (driver.page && !driver.page.isClosed()) await driver.page.goto(driver.url, { waitUntil: 'domcontentloaded' });
    }
    const result = await driver.sync(); await store.log('sync', { pending: result.pending.length, assigned: result.assignedCount });
    return { pending: result.pending.length, assigned: result.assignedCount };
  });
  if (path === '/api/scan') return startJob('scan', signal => scanCode(body, signal), true);
  if (path === '/api/scan-area') return startJob('scan-area',signal=>scanArea(body,signal),true);
  if (path === '/api/scan-batch') return startJob('scan-batch',signal=>scanBatch(body,signal),true);
  if (job?.status === 'running') throw new Error('Tool đang xử lý. Hãy chờ công việc hiện tại hoàn tất.');
  if (path === '/api/review-code') {
    const code=codeOf(body.code);
    if (!driver.map || body.mapId!==driver.map.id || !driver.pending.some(p=>p.code===code))
      throw new Error('Căn hoặc mặt bằng đã thay đổi. Đồng bộ lại để duyệt.');
    const source=scanCache.forReview(driver.map.id,code,body.imageId);
    if (!source) throw new Error('Ảnh đã dò của mã này không còn trên máy. Bấm Dò mã để lấy lại.');
    if (source.code===code && source.sessionId===scanSessionId) return source;
    return reuseScan(source,code);
  }
  if (path === '/api/approve') {
    reviewBusy = true;
    try {
      const scan = scans.get(body.scanId);
      if (scan && scan.sessionId !== scanSessionId) throw new Error('Ảnh dò thuộc phiên chạy trước. Hãy dò lại trước khi ghi nhớ.');
      if (!scan) throw new Error('Không tìm thấy ảnh xem trước. Hãy dò lại.');
      if (!driver.pending.some(p => p.code === body.code)) throw new Error('Căn này không còn chờ gắn.');
      const position = approvePosition({ ...body, scan, currentMapId: driver.map?.id });
      position.ocrVersion = OCR_VERSION;
      if (scan.ocrVersion !== OCR_VERSION) throw new Error('Ảnh dò dùng phiên bản OCR cũ. Hãy dò lại trước khi ghi nhớ.');
      // Pins often sit at parcel edges; fitting them to text centers introduces drift.
      position.coordinateCalibration = { method: 'flat-projection', mapId: driver.map.id, ocrVersion: OCR_VERSION };
      const world = pixelToWorld({ x: position.x, y: position.y }, driver.map);
      position.ath = world.ath; position.atv = world.atv;
      position.scanId = scan.id;
      store.data.approvals[approvalKey(position.mapId, position.code)] = position;
      await store.log('approve', { codes: [position.code] }); return { position };
    } finally { reviewBusy = false; }
  }
  if (path === '/api/unapprove') {
    const code = codeOf(body.code);
    const key = approvalKey(driver.map?.id, code);
    if (!store.data.approvals[key]) throw new Error('Căn này chưa có vị trí đã xác nhận.');
    if (driver.ownDrafts.has(code)) throw new Error('Căn này đang có bản nháp. Hủy nháp trước khi xóa vị trí.');
    delete store.data.approvals[key];
    await store.log('unapprove', { codes: [code] }); return { code };
  }
  if (path === '/api/flat-drag') return startJob('flat-drag', () => driver.moveFlatPin());
  if (path === '/api/flat-remove') return startJob('flat-remove', () => driver.removeFlatPins());
  if (path === '/api/flat-group') return startJob('flat-group', () => driver.moveFlatGroup());
  if (path === '/api/zoom') return startJob('zoom', async () => {
    const code = codeOf(body.code);
    const position = store.data.approvals[approvalKey(driver.map?.id, code)];
    const anchor = driver.hotspots.find(h => h.code === body.anchorCode) || nearestAnchors(code, driver.hotspots)[0];
    const point = (position?.ocrVersion === OCR_VERSION && position) || anchor;
    if (!point) throw new Error('Chưa có vị trí hoặc mốc cùng dãy cho căn này.');
    await driver.zoom(point); await driver.page.bringToFront();
    return { code, anchorCode: point === position ? null : anchor.code };
  });
  if (path === '/api/stage') return startJob('stage', async () => {
    const codes = [...new Set((body.codes || []).map(codeOf))];
    const positions = codes.map(c => store.data.approvals[approvalKey(driver.map?.id, c)]);
    if (positions.some(p => !p)) throw new Error('Chỉ đặt các căn đã xác nhận vị trí.');
    for (const position of positions) {
      const scan = position.scanId && scans.get(position.scanId);
      if (!scan || scan.mapId !== driver.map.id || scan.code !== position.code ||
          scan.ocrVersion !== OCR_VERSION || position.ocrVersion !== OCR_VERSION ||
          position.coordinateCalibration?.mapId !== driver.map.id ||
          !(position.x >= scan.left && position.x < scan.left + scan.width &&
            position.y >= scan.top && position.y < scan.top + scan.height))
        throw new Error(`Vị trí ${position.code} cần được dò và xác nhận lại với ảnh đã sửa tọa độ.`);
    }
    // A draft review must not silently turn into an immediate VHUB save.
    const draftPage=body.draftOnly===true ? driver.page : null;
    const hotspotUrl=`https://api.vhub.com.vn/tours/${driver.tour}/hotspots**`;
    const readOnly=route=>['GET','HEAD','OPTIONS'].includes(route.request().method())?route.continue():route.abort();
    if(draftPage)await draftPage.route(hotspotUrl,readOnly);
    try {
      const result = await driver.stage(positions);
      if(draftPage)await driver.verifyOwnedDrafts();
      if (!result.saved?.length) await store.log('stage', { codes });
      return result;
    } finally {
      if(draftPage)await draftPage.unroute(hotspotUrl,readOnly);
      if (driver.lastSaved?.length) await store.log('save', { codes: driver.lastSaved });
    }
  });
  if (path === '/api/save') return startJob('save', async () => {
    const result = await driver.commit(); await store.log('save', { codes: result.saved }); return { saved: result.saved };
  });
  if (path === '/api/discard') return startJob('discard', async () => {
    const codes = [...driver.ownDrafts]; await driver.discard(); await store.log('discard', { codes }); return { discarded: codes };
  });
  throw new Error('Thao tác chưa được hỗ trợ.');
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) return json(res, 403, { error: 'Chỉ truy cập từ giao diện cục bộ.' });
    const url = new URL(req.url, origin), path = url.pathname;
    if (path === '/health') return json(res, 200, { ok: true, name: 'vhub-hotspot-assistant' });
    if (path.startsWith('/api/')) {
      if (req.headers['x-tool-key'] !== key) return json(res, 403, { error: 'Hãy tải lại giao diện tool.' });
      if (req.method === 'GET' && path === '/api/state') return json(res, 200, state());
      if (req.method === 'GET' && path.startsWith('/api/scan-result/')) {
        const scan = scans.get(path.slice('/api/scan-result/'.length));
        if (!scan || scan.sessionId !== scanSessionId || scan.mapId !== driver.map?.id)
          return json(res, 404, { error: 'Không tìm thấy kết quả dò trong phiên hiện tại.' });
        return json(res, 200, scan);
      }
      if (req.method === 'GET' && path.startsWith('/api/mapping-image/')) {
        const buffer = await mapping.readImage(path.slice('/api/mapping-image/'.length));
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(buffer);
      }
      if (req.method === 'GET' && path === '/api/export') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="vhub-positions.json"' });
        return res.end(JSON.stringify({ version: 1, approvals: Object.values(store.data.approvals), history: store.data.history }, null, 2));
      }
      if (req.method === 'GET' && path.startsWith('/api/preview/')) {
        const id = path.slice('/api/preview/'.length), scan = scans.get(id);
        if (!scan) return json(res, 404, { error: 'Không tìm thấy vùng ảnh.' });
        const buffer = await readFile(join(dataRoot, 'scans', `${scan.imageId}.png`));
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(buffer);
      }
      if (req.method === 'POST' && req.headers['content-type']?.startsWith('application/json')) return json(res, 200, await post(path, await bodyOf(req)));
      return json(res, 404, { error: 'Không tìm thấy thao tác.' });
    }
    const staticFiles = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
      '/lot-filters.mjs': ['lot-filters.mjs', 'text/javascript'],
      '/projects.mjs': ['projects.mjs', 'text/javascript'],
      '/mapping': ['mapping.html', 'text/html'], '/mapping.js': ['mapping.js', 'text/javascript'],
      '/mapping-core.mjs': ['mapping-core.mjs', 'text/javascript'], '/mapping.css': ['mapping.css', 'text/css'] };
    if (!staticFiles[path] || req.method !== 'GET') return json(res, 404, { error: 'Không tìm thấy.' });
    const [file, type] = staticFiles[path];
    let content = await readFile(join(root, 'public', file), 'utf8');
    if (file.endsWith('.html')) {
      content = content.replace('__TOOL_KEY__', key);
      if (instance > 1) content = content.replace('<title>', `<title>Phiên ${instance} · `).replace('<h1>', `<h1>Phiên ${instance} · `);
    }
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'" });
    res.end(content);
  } catch (error) { json(res, 400, { error: String(error.message).split('Call log:')[0].slice(0, 1800) }); }
});
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Cổng ${port} đang được dùng. Mở ${origin} hoặc đặt PORT khác.` : error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', async () => {
  console.log(`VHUB Hotspot Assistant: ${origin}`);
  if (process.argv.includes('--open')) {
    try { await driver.connect(); const tab = driver.context.pages().find(p => p.url().startsWith(origin)) || await driver.context.newPage(); await tab.goto(origin); await tab.bringToFront(); }
    catch { console.log('Mở địa chỉ local ở trên bằng trình duyệt để dùng tool.'); }
  }
});
process.on('SIGINT', () => { abort?.abort(); server.close(() => process.exit(0)); });
