import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { VhubDriver } from '../lib/driver.mjs';
import { fingerprint } from '../lib/domain.mjs';

// Every network request is intercepted in this isolated browser. No live VHUB writes.
const fixture = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font-family:Arial}#lockcan-pano{position:absolute;left:0;top:0;width:950px;height:750px;background:#ffe}#krpanoSWFObject{position:absolute;left:20px;top:40px;width:900px;height:700px;pointer-events:none}
canvas{width:950px;height:750px}aside{position:absolute;left:1000px;top:20px;width:400px;padding:20px;background:white}
.row{display:flex;justify-content:space-between;padding:15px}button{padding:8px}.pin{position:absolute;left:20px;top:20px}
</style></head><body><div id="lockcan-pano"><canvas></canvas><div id="pins"></div></div><div id="krpanoSWFObject"></div><aside id="manager"></aside><script>
window.fixture={products:[{id:'p9',productCode:'AS76-09',stateLine:'available'},{id:'p11',productCode:'AS76-11',stateLine:'available'}],hotspots:[],drafts:[],search:'',tab:'pending',armed:null,posts:0};
const vars={'xml.scene':'scene_mb_quy_can','image.type':'flat','image.voffset':0,'image.prealign':'0|0|0','image.loadstate':3,'image.level.count':1,'image.hfov':1,'image.baseindex':1,'image.level[0].tiledimagewidth':3200,'image.level[0].tiledimageheight':2200,'image.level[0].tilesize':512,'image.level[0].flat.url':'/tours/demo/%00v/%00h.jpg','view.hlookat':0,'view.vlookat':0,'view.fov':.3};
const k=document.getElementById('krpanoSWFObject');k.get=x=>vars[x];k.set=(x,v)=>vars[x]=v;k.spheretoscreen=(h,v)=>({x:450+(h-vars['view.hlookat'])*50000,y:350+(v-vars['view.vlookat'])*50000});k.screentosphere=(x,y)=>({x:vars['view.hlookat']+(x-450)/50000+(window.fixture.offset||0),y:vars['view.vlookat']+(y-350)/50000});
function render(){const s=window.fixture;const all=[...s.hotspots,...s.drafts];const assigned=new Set(all.map(h=>h.productCode));const rows=(s.tab==='pending'?s.products.filter(p=>!assigned.has(p.productCode)):all).filter(p=>p.productCode.includes(s.search));
document.getElementById('manager').innerHTML='<div>Quản lý hotspot</div><button aria-label="Chờ gắn" data-tab="pending">Chờ gắn</button><button aria-label="Đã gắn" data-tab="assigned">Đã gắn</button><input placeholder="Tìm tên..." value="'+s.search+'">'+(s.drafts.length?'<div>Bộ nhớ phiên: '+s.drafts.length+' thay đổi chưa lưu</div><button id="discard">Hủy nháp</button><button id="save">Lưu toàn bộ ('+s.drafts.length+')</button>':'')+(s.armed?'<p>Đang gắn «'+s.armed+'» — click để đặt. <button id="cancel">Hủy</button></p>':'')+rows.map(p=>'<div class="row"><div><div>'+p.productCode+'</div><small>Còn hàng</small>'+(s.drafts.includes(p)?'<p>Mới gắn · Chưa lưu</p>':'')+'</div>'+(s.tab==='pending'?'<button data-add="'+p.productCode+'">Gắn</button>':'<button>Di chuyển</button>')+'</div>').join('');
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{s.tab=b.dataset.tab;render()});document.querySelector('input').oninput=e=>{s.search=e.target.value;render()};document.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>{s.armed=b.dataset.add;render()});
if(document.getElementById('cancel'))document.getElementById('cancel').onclick=()=>{s.armed=null;render()};
if(document.getElementById('discard'))document.getElementById('discard').onclick=()=>{s.drafts=[];render()};
if(document.getElementById('save'))document.getElementById('save').onclick=async()=>{s.posts++;await fetch('https://api.vhub.com.vn/tours/vinhomes-sai-gon-park/hotspots/batch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({codes:s.drafts.map(p=>p.productCode)})});s.hotspots.push(...s.drafts);s.drafts=[];render()};
document.getElementById('pins').innerHTML=s.drafts.concat(s.hotspots).map(p=>'<button class="pin" aria-label="'+p.productCode+'">6,1</button>').join('');for(const pin of document.querySelectorAll('.pin')){const p=s.drafts.concat(s.hotspots).find(x=>x.productCode===pin.getAttribute('aria-label')),r=pin.getBoundingClientRect(),x=20+450+(p.ath-vars['view.hlookat'])*50000,y=40+350+(p.atv-vars['view.vlookat'])*50000;pin.style.left=(x-r.width/2)+'px';pin.style.top=(y-r.height)+'px';}}
document.querySelector('canvas').onclick=e=>{const s=window.fixture;if(!s.armed)return;const r=k.getBoundingClientRect(),p=k.screentosphere(e.clientX-r.left,e.clientY-r.top);s.drafts.push({id:s.armed,productCode:s.armed,sceneName:'scene_mb_quy_can',ath:p.x,atv:p.y});s.armed=null;render()};render();
</script></body></html>`;

test('kéo cụm 2D giữ khoảng cách, hoàn tác và lưu một lần đúng các mã đã chọn', async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1600,height:950}});
    const driver = new VhubDriver('unused');
    await page.route('**/*', route=>route.request().isNavigationRequest()
      ? route.fulfill({contentType:'text/html; charset=utf-8',body:fixture}) : route.abort());
    await page.goto(driver.url);
    driver.browser = browser;
    driver.page = page;
    driver.map = {width:3200,height:2200,hfov:1};
    driver.assertMapCurrent = async () => {};
    driver.ensureFlatScene = async () => {};
    driver.hotspots = [0,1,2,3].map(id=>({id,code:'AS76-0'+id,ath:id*.002,atv:0}));
    const rows = driver.hotspots.map(pin=>({...pin,sceneName:driver.scene,productCode:pin.code}));
    driver.readPages = async () => rows;
    let writes = 0;
    driver.context = {request:{post:async (url,{data})=>{
      writes++;
      assert.equal(url,'https://api.vhub.com.vn/tours/'+driver.tour+'/hotspots/batch');
      assert.deepEqual(data.deleteIds,[]);
      assert.deepEqual(data.upserts.map(p=>p.productCode),['AS76-00','AS76-02']);
      for (const update of data.upserts) Object.assign(rows.find(r=>r.productCode===update.productCode),update);
      return {status:()=>200};
    }}};
    const button = name=>page.getByRole('button',{name,exact:true});
    const job = driver.moveFlatGroup();
    job.catch(()=>{});
    await button('Vẽ vùng').click();
    for (const [x,y] of [[420,310],[710,310],[710,490],[420,490]]) await page.mouse.click(x,y);
    await button('Khép vùng').click();
    await page.getByRole('checkbox',{name:'AS76-01'}).uncheck();
    await button('Kéo cụm 2 căn').click();
    const tag = page.locator('[data-flat-preview]').first();
    await tag.waitFor();
    const drag = async () => {
      await tag.hover();
      await page.mouse.down();
      await page.mouse.move(550,432,{steps:5});
      await page.mouse.up();
    };
    await drag();
    await button('Hoàn tác').click();
    assert.ok(await button('Lưu thay đổi').isDisabled());
    await page.waitForFunction(()=>document.querySelector('[data-flat-preview]').style.left==='470px');
    await drag();
    assert.equal(writes,0);
    await button('Lưu thay đổi').click();
    assert.match((await job).message,/xác minh vị trí mới của 2 căn/);
    assert.equal(writes,1);
    assert.ok(Math.abs(rows[0].ath-.0016)<.00003);
    assert.ok(Math.abs(rows[2].ath-rows[0].ath-.004)<1e-8);
    assert.ok(Math.abs(rows[2].atv-rows[0].atv)<1e-8);
    assert.equal(rows[1].ath,.002);
    assert.equal(rows[3].ath,.006);
  } finally { await browser.close(); }
});

test('khoanh vùng 2D, bỏ chọn, hủy và tạo nháp chỉ cho các tag đã duyệt', async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1600,height:950}});
    const driver = new VhubDriver('unused');
    await page.route('**/*',route=>route.request().isNavigationRequest()
      ? route.fulfill({contentType:'text/html; charset=utf-8',body:fixture}) : route.abort());
    await page.goto(driver.url);
    driver.browser = browser;
    driver.page = page;
    driver.context = page.context();
    driver.map = {width:3200,height:2200,hfov:1};
    driver.assertMapCurrent = async () => {};
    driver.hotspots = [0,1,2,3].map(id=>({id,code:'AS76-0'+id,ath:id*.002,atv:0}));
    let reads = 0;
    driver.readPages = async path => {
      assert.match(path,/hotspots\?sceneName=/);
      if (++reads === 1) throw Object.assign(new Error('VHUB chậm.'),{code:'VHUB_READ_TIMEOUT'});
      return driver.hotspots.map(pin=>({...pin,sceneName:driver.scene,productCode:pin.code}));
    };
    await page.evaluate(pins=>{
      const s = window.fixture;
      s.hotspots = pins.map(p=>({...p,productCode:p.code}));
      s.removed = [];
      const original = window.render;
      window.render = () => {
        original();
        const manager = document.getElementById('manager');
        for (const row of manager.querySelectorAll('.row')) {
          const button = document.createElement('button');
          button.textContent = 'Xóa';
          button.onclick = () => {
            s.removed.push(row.firstElementChild.firstElementChild.textContent);
            render();
          };
          row.append(button);
        }
        if (s.removed.length) manager.insertAdjacentHTML('beforeend','<p>Bộ nhớ phiên: '+s.removed.length+' thay đổi chưa lưu (0 gắn/di chuyển · '+s.removed.length+' xóa)</p>');
      };
      render();
    },driver.hotspots);
    const button = name=>page.getByRole('button',{name,exact:true});
    for (const confirm of [false,true]) {
      const result = driver.removeFlatPins();
      result.catch(()=>{});
      await button('Vẽ vùng').click();
      for (const [x,y] of [[420,310],[710,310],[710,490],[420,490]]) await page.mouse.click(x,y);
      await button('Khép vùng').click();
      assert.equal(await page.getByRole('checkbox').count(),3);
      await page.getByLabel('AS76-01',{exact:true}).and(page.getByRole('checkbox')).uncheck();
      assert.deepEqual(await page.evaluate(()=>window.fixture.removed),[]);
      if (confirm) {
        await button('Tạo nháp gỡ 2 tag').click();
        await page.getByText(/Đã giữ vùng chọn/).waitFor();
        assert.equal(await page.locator('input:checked').count(),2);
        assert.deepEqual(await page.evaluate(()=>window.fixture.removed),[]);
        await button('Tạo nháp gỡ 2 tag').click();
      }
      else await page.keyboard.press('Escape');
      assert.match((await result).message,confirm ? /2 nháp/ : /hủy/);
    }
    assert.deepEqual(await page.evaluate(()=>window.fixture.removed),['AS76-00','AS76-02']);
    assert.equal(await page.evaluate(()=>window.fixture.posts),0);
    await assert.rejects(driver.removeFlatPins(),/nháp hiện tại/);
  } finally { await browser.close(); }
});

test('đặt hai nháp, lưu một lần và xác minh đọc lại; chặn vị trí cũ và nháp lạ', { timeout: 45000 }, async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await context.route('**/*', async route => {
      const request = route.request(), u = new URL(request.url());
      if (request.isNavigationRequest() && u.origin === 'https://vhub.com.vn') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture });
      if (u.pathname.endsWith('/hotspots/batch')) return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ success: true, data: {} }) });
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST' } });
      return route.abort();
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto('https://vhub.com.vn/du-an/vinhomes-sai-gon-park/mat-bang-quy-can');
    await page.evaluate(() => {
      const originalRender = window.render;
      window.render = () => { originalRender(); document.getElementById('manager').insertAdjacentHTML('beforeend', '<p>Dữ liệu lưu lên server khi thao tác</p>'); };
      render();
    });
    const driver = new VhubDriver('unused'); driver.browser = browser; driver.page = page;
    assert.deepEqual(errors, []);
    assert.equal(await driver.panel().isVisible(), true, await page.locator('body').innerText());
    driver.context = { request: { get: async () => ({ ok: () => true, body: async () => Buffer.from('overview') }) } };
    driver.readApi = async path => {
      const f = await page.evaluate(() => window.fixture);
      const data = path.includes('/products/published') ? f.products : f.hotspots;
      return { data, meta: { total: data.length, hasNextPage: false } };
    };
    const descriptor = await driver.descriptor();
    driver.map = { ...descriptor, id: fingerprint({ tour: driver.tour, scene: driver.scene, ...descriptor }, Buffer.from('overview')) };
    const position = code => ({ code, x: code === 'AS76-11' ? 1700 : 1600, y: 1100, mapId: driver.map.id, source: 'user-reviewed' });
    await page.evaluate(() => { const k = document.getElementById('krpanoSWFObject'), set = k.set; k.set = (name, value) => { set(name, value); render(); }; });
    await assert.rejects(driver.stage([{ ...position('AS76-09'), mapId: 'old-map' }]), /chưa được duyệt/);
    await page.evaluate(() => { window.fixture.drafts.push({ productCode: 'AS76-01' }); render(); });
    await assert.rejects(driver.stage([position('AS76-09')]), /Bản nháp/);
    await page.evaluate(() => { window.fixture.drafts = []; render(); });
    // A neighbouring price tag covers the destination until VHUB arms Gắn.
    await page.evaluate(() => {
      const pin = document.createElement('button');
      pin.className = 'lc-fund-pin';
      pin.style.cssText = 'position:absolute;left:460px;top:380px;width:40px;height:22px';
      pin.onclick = () => { window.fixture.clickedNeighbour = true; };
      document.body.append(pin);
      const layer = document.createElement('div');
      layer.className = 'cursor-crosshair bg-transparent';
      layer.style.cssText = 'position:absolute;inset:0;width:950px;height:750px';
      layer.onclick = event => {
        layer.remove();
        document.querySelector('canvas').onclick(event);
      };
      document.addEventListener('click',event => {
        if (event.target.hasAttribute('data-add')) document.body.append(layer);
      });
    });
    const staged = await driver.stage([position('AS76-09'), position('AS76-11')]);
    assert.equal(await page.evaluate(() => !!window.fixture.clickedNeighbour),false);
    await page.locator('.lc-fund-pin').evaluate(pin=>pin.remove());
    assert.deepEqual(staged.draftCodes, ['AS76-09', 'AS76-11']);
    assert.equal(await page.evaluate(() => window.fixture.posts), 0);
    await page.evaluate(() => { window.fixture.offset = .01; });
    await assert.rejects(driver.commit(), /bị di chuyển/);
    assert.equal(await page.evaluate(() => window.fixture.posts), 0);
    await page.evaluate(() => { window.fixture.offset = 0; window.fixture.drafts[0].productCode = 'AS76-99'; render(); });
    await assert.rejects(driver.commit(), /Không còn đúng bản nháp/);
    assert.equal(await page.evaluate(() => window.fixture.posts), 0);
    await page.evaluate(() => { window.fixture.drafts[0].productCode = 'AS76-09'; render(); });
    const saved = await driver.commit();
    assert.deepEqual(saved.saved, ['AS76-09', 'AS76-11']);
    assert.equal(await page.evaluate(() => window.fixture.posts), 1);
    assert.equal(driver.ownDrafts.size, 0);
    assert.equal(driver.pending.length, 0);
    assert.equal(driver.hotspots.length, 2);
    await assert.rejects(driver.stage([position('AS76-09')]), /đã gắn/);
    await driver.zoom(driver.hotspots.find(h => h.code === 'AS76-09'));
    await page.evaluate(() => {
      const manager = document.getElementById('manager');
      const renderPins = window.render;
      window.render = () => {
        renderPins();
        if (window.fixture.moveDrafts) manager.insertAdjacentHTML('beforeend',
          '<div>Bộ nhớ phiên: '+window.fixture.moveDrafts+' thay đổi chưa lưu</div>');
      };
      const overlay = document.createElement('div');
      overlay.className = 'cursor-crosshair bg-transparent';
      overlay.style.cssText = 'position:absolute;inset:0;width:950px;height:750px';
      manager.addEventListener('click', e => {
        if (e.target.textContent !== 'Di chuyển') return;
        window.fixture.moving = e.target.closest('.row').firstElementChild.firstElementChild.textContent;
        manager.insertAdjacentHTML('beforeend','<p>Đang gắn «'+window.fixture.moving+'» — click để đặt.</p>');
        document.body.append(overlay);
      });
      overlay.addEventListener('click', e => {
        const s = window.fixture;
        if (!s.moving) return;
        const k = document.getElementById('krpanoSWFObject'), rect = k.getBoundingClientRect();
        const p = k.screentosphere(e.clientX-rect.left,e.clientY-rect.top);
        Object.assign(s.hotspots.find(h => h.productCode === s.moving), {ath:p.x, atv:p.y});
        if (s.moveDrafts !== undefined) s.moveDrafts++;
        overlay.remove(); s.moving = null; render();
      });
    });
    const before = await page.evaluate(() => {
      window.fixture.hotspots[1].ath = window.fixture.hotspots[0].ath + 0.005;
      render();
      return window.fixture.hotspots;
    });
    for (const mode of ['cancel','save','draft']) {
      const confirm = mode !== 'cancel';
      if (mode === 'draft') {
        await page.evaluate(hotspots => {
          window.fixture.hotspots = hotspots;
          window.fixture.moveDrafts = 0;
          render();
        },before);
        await driver.zoom(before[0]);
      }
      const result = driver.moveFlatPin();
      result.catch(() => {});
      const apply = page.getByRole('button',{name:'Áp dụng trên VHUB'});
      await apply.waitFor();
      await page.locator('.pin').first().evaluate(pin => pin.classList.add('lc-fund-pin'));
      const box = await page.getByRole('button',{name:'AS76-09',exact:true}).boundingBox();
      const x = box.x+box.width/2, y = box.y+box.height/2;
      await page.mouse.move(x,y);
      assert.equal(await page.getByRole('tooltip').innerText(),'AS76-09');
      await page.mouse.down();
      assert.equal(await page.locator('#vhub-flat-code').isVisible(),false);
      await page.mouse.move(x+120,y+60,{steps:6}); await page.mouse.up();
      assert.equal(await page.locator('.pin').first().isVisible(),false);
      const second = await page.locator('.pin').nth(1).boundingBox();
      await page.mouse.move(second.x+5,second.y+5);
      await page.mouse.down();
      await page.mouse.move(second.x+55,second.y+85,{steps:5});
      await page.mouse.up();
      await page.locator('[data-flat-preview]').nth(1).waitFor();
      assert.equal(await page.locator('.pin:visible').count(),0);
      assert.equal(await page.locator('[data-flat-preview]:visible').count(),2);
      if (!confirm) {
        await page.getByRole('button',{name:'Hoàn tác'}).click();
        assert.equal(await page.locator('.pin:visible').count(),1);
      }
      assert.equal(await apply.isEnabled(),true);
      assert.deepEqual(await page.evaluate(() => window.fixture.hotspots),before);
      if (confirm) await apply.click(); else await page.keyboard.press('Escape');
      const message = (await result).message;
      assert.match(message,confirm ? /xác minh vị trí mới của 2 căn/ : /hủy/);
      if (mode === 'draft') assert.match(message,/Duyệt 2 nháp/);
      if (mode === 'save') assert.match(message,/Đã lưu 2 căn/);
      assert.equal(await page.locator('[data-flat-preview]').count(),0);
      if (!confirm) assert.equal(await page.locator('.pin:visible').count(),2);
    }
    const after = await page.evaluate(() => window.fixture.hotspots);
    assert.ok(Math.abs(after[1].ath-before[1].ath-50/50000)<0.00003);
    assert.ok(Math.abs(after[0].ath-before[0].ath-120/50000)<0.00003);
  } finally { await browser.close(); }
});

test('native immediate saves use the exact product row and verify each server record', { timeout: 45000 }, async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await context.route('**/*', route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture })
      : route.request().method() === 'POST'
        ? route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"success":true}' })
        : route.request().method() === 'OPTIONS'
          ? route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST' } })
          : route.abort());
    const page = await context.newPage();
    await page.goto('https://vhub.com.vn/du-an/vinhomes-sai-gon-park/mat-bang-quy-can');
    await page.evaluate(() => {
      window.fixture.products.unshift({ id: 'prefix-collision', productCode: 'AS76-090', stateLine: 'available' });
      const originalRender = window.render;
      window.render = () => { originalRender(); document.getElementById('manager').insertAdjacentHTML('beforeend', '<p>Dữ liệu lưu lên server khi thao tác</p>'); };
      const k = document.getElementById('krpanoSWFObject'), set = k.set;
      k.set = (name, value) => { set(name, value); render(); };
      document.querySelector('canvas').onclick = async event => {
        const f = window.fixture; if (!f.armed) return;
        const r = k.getBoundingClientRect(), point = k.screentosphere(event.clientX - r.left, event.clientY - r.top);
        f.posts++;
        await fetch('https://api.vhub.com.vn/tours/vinhomes-sai-gon-park/hotspots', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        f.hotspots.push({ id: f.armed, productCode: f.armed, sceneName: 'scene_mb_quy_can', ath: point.x, atv: point.y });
        f.armed = null; render();
      };
      render();
    });
    const driver = new VhubDriver('unused'); driver.browser = browser; driver.page = page;
    driver.context = { request: { get: async () => ({ ok: () => true, body: async () => Buffer.from('overview') }) } };
    driver.readApi = async path => {
      const f = await page.evaluate(() => window.fixture);
      const data = path.includes('/products/published') ? f.products : f.hotspots;
      return { data, meta: { total: data.length, hasNextPage: false } };
    };
    const descriptor = await driver.descriptor();
    driver.map = { ...descriptor, id: fingerprint({ tour: driver.tour, scene: driver.scene, ...descriptor }, Buffer.from('overview')) };
    const result = await driver.stage(['AS76-09', 'AS76-11'].map((code, i) => ({ code, x: 1600 + i * 100, y: 1100, mapId: driver.map.id, source: 'user-reviewed' })));
    assert.deepEqual(result.saved, ['AS76-09', 'AS76-11']);
    assert.deepEqual(result.draftCodes, []);
    assert.equal(await page.evaluate(() => window.fixture.posts), 2);
    assert.deepEqual(driver.hotspots.map(h => h.code), ['AS76-09', 'AS76-11']);
    assert.ok(driver.pending.some(p => p.code === 'AS76-090'));
  } finally { await browser.close(); }
});

test('đưa điểm cần gắn ra khỏi bảng quản lý trên cửa sổ hẹp', { timeout: 15000 }, async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    await context.route('**/*', route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }) : route.abort());
    const page = await context.newPage();
    await page.goto('https://vhub.com.vn/du-an/vinhomes-sai-gon-park/mat-bang-quy-can');
    await page.addStyleTag({ content: 'aside{left:250px;width:600px;height:650px}' });
    await page.evaluate(() => {
      const k = document.getElementById('krpanoSWFObject');
      k.spheretoscreen = (h, v) => ({ x: 450 + (h - k.get('view.hlookat')) * 50000, y: 350 + (v - k.get('view.vlookat')) * 50000 });
      k.screentosphere = (x, y) => ({ x: k.get('view.hlookat') + (x - 450) / 50000, y: k.get('view.vlookat') + (y - 350) / 50000 });
    });
    const driver = new VhubDriver('unused'); driver.browser = browser; driver.page = page; driver.context = context;
    driver.map = { ...await driver.descriptor(), id: 'fixture' };
    const world = await driver.zoom({ x: 1600, y: 1100 });
    const actual = await page.evaluate(w => {
      const p = document.getElementById('krpanoSWFObject').spheretoscreen(w.ath, w.atv);
      const el = document.elementFromPoint(p.x, p.y);
      return { x: p.x, visible: !!el.closest('#lockcan-pano') && !el.closest('aside') };
    }, world);
    assert.equal(actual.visible, true); assert.ok(actual.x < 250);
  } finally { await browser.close(); }
});
