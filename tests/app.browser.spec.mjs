import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PROJECTS, EXCLUDED_PROJECT_IDS } from '../public/projects.mjs';

test('position filters, random 10/20, batch review and forced rescan work together', { timeout: 45000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const pending = Array.from({ length: 36 }, (_, i) => ({ code: `AS-${String(i + 1).padStart(2, '0')}`, subdivision: 'Ánh Sao' }));
  const state = {
    pending, approvals: pending.slice(0, 5).map(p => ({ code: p.code, verifiedAt: new Date().toISOString() })),
    recognizedCodes: pending.slice(0, 15).map(p => p.code), draftCodes: [], anchorOptions: {},
    connected: true, map:{id:'map-test'}, syncedAt: new Date().toISOString(), assignedCount: 10, ocrReady: true,
    projectId: 'vinhomes-golden-city', projects: Object.values(PROJECTS), history: [],
  };
  const posts = [], results = new Map(), errors = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
  await context.route('**/*', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/api/state') return json(state);
    if (path.startsWith('/api/preview/')) return route.fulfill({ contentType: 'image/png', body: png });
    if (path.startsWith('/api/scan-result/')) return json(results.get(path.split('/').at(-1)));
    if (request.method() === 'POST') {
      const body = request.postDataJSON(); posts.push({ path, body });
      if (path === '/api/scan-area') {
        state.job = {id:'area-1',status:'completed',action:'scan-area',result:{
          message:'Đọc được 2 mã',codes:['AS-08','AS-09'],
          preview:{id:'area',imageId:'area',code:'AS-08',width:100,height:100,
            candidates:[{code:'AS-08',confidence:.94,x:11,y:23},{code:'AS-09',confidence:.98,x:37,y:42}]}
        }};
      }
      if (path === '/api/scan-batch') {
        body.codes.forEach((code, i) => results.set(`scan-${i}`, {
          id: `scan-${i}`, imageId:`img-${i}`, code, width: 100, height: 100, reused: true,
          candidates: [{ code, confidence: .92, x: 25.25, y: 30.75 },{code:'AS-06',confidence:.9,x:10,y:12}],
        }));
        state.recognizedCodes = [...new Set([...state.recognizedCodes, ...body.codes])];
        state.job = { id: 'batch-1', status: 'completed', action: 'scan-batch', message: 'Hoàn tất',
          result: { codes: body.codes, scanIds: body.codes.map((_, i) => `scan-${i}`), reusedCount: 19 } };
      }
      if(path==='/api/approve')return json({position:body.point});
      if(path==='/api/review-code')return json({...results.get('scan-1'),code:body.code,id:'neighbor'});
      return json({ ok: true });
    }
    const files = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'],
      '/lot-filters.mjs': ['lot-filters.mjs', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
    if (!files[path]) return route.abort();
    const [name, contentType] = files[path];
    const body = await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');
    return route.fulfill({ contentType: `${contentType}; charset=utf-8`, body: body.replace('__TOOL_KEY__', 'fixture') });
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:4318/');
  await page.waitForFunction(() => document.getElementById('list-count').textContent === '36');
  assert.equal(await page.locator('#project-select option').count(),11);
  for(const id of EXCLUDED_PROJECT_IDS) assert.equal(await page.locator(`#project-select option[value="${id}"]`).count(),0);
  await page.selectOption('#project-select','the-parkland-imperia-ocean-city');
  assert.equal(await page.locator('#connect').isDisabled(),true);
  assert.equal(await page.locator('#project-360').getAttribute('href'),PROJECTS['the-parkland-imperia-ocean-city'].panoramaUrl);
  await page.selectOption('#project-select','vinhomes-golden-city');
  assert.equal(await page.locator('#connect').isEnabled(),true);
  await page.click('#scan-area');
  await page.waitForFunction(()=>document.getElementById('target-title').textContent==='AS-08' && !document.getElementById('approve').disabled);
  assert.deepEqual(posts.find(p=>p.path==='/api/scan-area').body,{radius:1200});
  assert.equal(await page.locator('[data-neighbor="AS-09"]').count(),1);
  await page.selectOption('#position-filter', 'confirmed');
  assert.equal(await page.locator('.lot-row').count(), 5);
  await page.selectOption('#position-filter', 'unresolved');
  assert.equal(await page.locator('.lot-row').count(), 10);
  await page.selectOption('#position-filter', 'missing');
  assert.equal(await page.locator('.lot-row').count(), 21);
  await page.click('#random-10');
  assert.equal(await page.locator('[data-check]:checked').count(), 10);
  await page.click('#random-20');
  assert.equal(await page.locator('[data-check]:checked').count(), 20);
  await page.click('#scan-batch');
  await page.waitForFunction(() => !document.getElementById('map-canvas').hidden &&
    document.getElementById('preview-note').textContent.includes('dùng kết quả đã dò'));
  const batch = posts.find(p => p.path === '/api/scan-batch').body.codes;
  assert.equal(batch.length, 20);
  assert.equal(new Set(batch).size, 20);
  assert.ok(batch.every(code => pending.slice(15).some(p => p.code === code)));
  assert.equal(posts.some(p => p.path === '/api/approve' || p.path === '/api/stage'), false);
  assert.match(await page.locator('#preview-note').innerText(), /dùng kết quả đã dò/);
  // The filter now has only one missing lot. Previously selected lots stay
  // visible in the selection count, and a new random choice replaces them.
  assert.match(await page.locator('#selected-count').innerText(), /20 ngoài bộ lọc/);
  await page.click('#random-20');
  assert.equal(await page.locator('[data-check]:checked').count(), 1);
  await page.selectOption('#position-filter', 'all');
  await page.click(`[data-code="${batch[1]}"]`);
  await page.waitForFunction(code => document.getElementById('target-title').textContent === code &&
    !document.getElementById('map-canvas').hidden, batch[1]);
  assert.equal(posts.filter(p => p.path === '/api/scan-batch').length, 1);
  await page.click('#rescan');
  await page.waitForFunction(() => !document.getElementById('rescan').disabled);
  assert.equal(posts.find(p => p.path === '/api/scan').body.force, true);
  await page.click('#approve-next');
  await page.waitForFunction(()=>document.getElementById('target-title').textContent==='AS-06'&&!document.getElementById('approve').disabled);
  assert.equal(posts.find(p=>p.path==='/api/review-code').body.imageId,'img-1');
  await page.click('#approve');
  await page.waitForFunction(()=>!document.getElementById('approve').disabled);
  assert.deepEqual(posts.filter(p=>p.path==='/api/approve').at(-1).body,{code:'AS-06',scanId:'neighbor',point:{x:10,y:12}});
  assert.equal(posts.filter(p=>p.path==='/api/scan').length,1);
  await page.click('#select-approved');
  assert.equal(await page.locator('[data-check]:checked').count(), 5);
  state.draftCodes = ['AS-01', 'AS-02'];
  state.job = {id:'partial', action:'stage', status:'failed', message:'Dừng tại AS-03'};
  await page.waitForSelector('[data-check="AS-01"]:disabled');
  assert.equal(await page.locator('[data-check]:checked').count(), 3);
  assert.equal(await page.locator('#stage-batch').isEnabled(), true);
  await page.click('#select-approved');
  await page.click('#stage-batch');
  assert.deepEqual(posts.find(p=>p.path==='/api/stage').body.codes,['AS-03','AS-04','AS-05']);
  await page.fill('#filter', 'no-such-code');
  assert.equal(await page.locator('.lot-row').count(), 0);
  assert.equal(await page.locator('#random-10').isDisabled(), true);
  assert.equal(await page.locator('#random-20').isDisabled(), true);
  assert.deepEqual(errors, []);
});
