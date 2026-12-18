import { chromium } from 'playwright';
import { debugPort } from './instance.mjs';
import { flatMoveScreen, installFlatHover, pickFlatMove } from './flat-drag.mjs';
import { pickFlatRegion } from './flat-remove.mjs';
import { containsPoint } from './unit-selection.mjs';
import { validatePolygon } from '../public/mapping-core.mjs';
import { validatePoint, worldToPixel } from './domain.mjs';
import { join } from 'node:path';
import { PROJECTS } from '../public/projects.mjs';
export { PROJECTS } from '../public/projects.mjs';
import { fingerprint, tileUrl, normalizeProducts, normalizeHotspots, pendingProducts,
  codeOf, pixelToWorld, sameWorldPoint, assertDraftOwnership } from './domain.mjs';

export class VhubDriver {
  constructor(root, notify = () => {}) {
    this.root = root; this.notify = notify;
    this.setProject('vinhomes-sai-gon-park');
  }
  setProject(projectId) {
    const project = PROJECTS[projectId];
    if (!project) throw new Error('Dự án VHUB chưa được hỗ trợ.');
    if (this.tour === project.id) return false;
    this.projectId = project.id;
    this.projectName = project.name;
    this.tour = project.id;
    this.url = `https://vhub.com.vn/du-an/${this.tour}/mat-bang-quy-can`;
    this.scene = project.flatScene; this.auth = {}; this.ownDrafts = new Set(); this.ownPositions = new Map();
    this.products = []; this.hotspots = []; this.pending = []; this.connected = false;
    this.syncedAt = null; this.map = null;
    this.writeMode = null; this.lastSaved = [];
    return true;
  }
  async connect() {
    if (!this.browser?.isConnected()) {
      try { this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: 4000 }); }
      catch {
        this.context = await chromium.launchPersistentContext(join(this.root, 'browser-profile'), {
          channel: 'msedge', headless: false, viewport: null,
          args: ['--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${debugPort}`],
        });
        this.browser = this.context.browser();
      }
      this.context ||= this.browser.contexts()[0];
    }
    // The user can navigate this tab to Quỹ căn 360. Point operations must
    // reconnect to a flat-map tab, never reuse spherical scene coordinates.
    if (this.page && !this.page.isClosed() && !this.page.url().startsWith(this.url)) this.page = null;
    if (!this.page || this.page.isClosed()) {
      this.page = this.context.pages().find(p => p.url().startsWith(this.url)) || await this.context.newPage();
      this.page.on('request', async req => {
        try {
          const u = new URL(req.url());
          if (u.origin === 'https://api.vhub.com.vn' && u.pathname.startsWith(`/tours/${this.tour}/hotspots`)) {
            const h = await req.allHeaders();
            if (h.authorization) this.auth = { authorization: h.authorization };
          }
        } catch { /* A closed page is reported by the next operation. */ }
      });
      if (!this.page.url().startsWith(this.url)) await this.page.goto(this.url, { waitUntil: 'domcontentloaded' });
    }
    this.page.setDefaultTimeout(10000);
    this.connected = true;
    return this.page;
  }
  panel() { return this.page.locator('aside').filter({ has: this.page.getByText('Quản lý hotspot', { exact: true }) }); }
  async ensureManager() {
    await this.connect();
    // Bring VHUB forward so an unauthenticated user can sign in in Edge.
    await this.page.bringToFront();
    // Activating a tab does not restore its window if Windows minimized it.
    try {
      const session = await this.context.newCDPSession(this.page);
      try {
        const { windowId } = await session.send('Browser.getWindowForTarget');
        const { bounds } = await session.send('Browser.getWindowBounds', { windowId });
        if (bounds.windowState === 'minimized')
          await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      } finally {
        await session.detach();
      }
    } catch { /* Some attached browser contexts do not expose window controls. */ }
    const offline = this.page.getByText('Không thể kết nối đến hệ thống!', { exact: true });
    if (await offline.isVisible().catch(() => false))
      throw new Error('VHUB đang báo không thể kết nối đến hệ thống. Kiểm tra Internet trong Edge rồi bấm Kết nối & Đồng bộ lại.');
    const filter = this.page.locator('aside').filter({ has: this.page.getByRole('heading', { name: 'Bộ lọc sản phẩm', exact: true }) });
    if (await filter.isVisible()) await filter.getByRole('button', { name: 'Đóng', exact: true }).click();
    const detail = this.page.getByRole('button', { name: 'Đóng', exact: true }).and(this.page.locator('.border-red-600'));
    if (await detail.isVisible()) await detail.click();
    const clear = this.page.getByRole('button', { name: /^Bỏ chọn căn / });
    if (await clear.isVisible()) await clear.click();
    if (!(await this.panel().isVisible())) {
      const open = this.page.getByRole('button', { name: 'Quản lý Hotspot', exact: true });
      const panel = this.panel();
      try {
        await Promise.any([panel,open].map(item=>item.waitFor({state:'visible',timeout:30000})));
      } catch { throw new Error('VHUB chưa hiển thị Quản lý Hotspot. Kiểm tra bản đồ đã tải xong và tài khoản Edge có quyền trên dự án này, rồi kết nối lại.'); }
      if (!(await panel.isVisible())) await open.click();
    }
    await this.panel().waitFor({ state: 'visible' });
  }
  async nativeDraftCount() {
    const text = await this.panel().innerText();
    return Number(text.match(/Bộ nhớ phiên:\s*(\d+)\s*thay đổi/)?.[1] || 0);
  }
  async nativeWriteMode() {
    // The live manager's footer says "save immediately" even in draft mode.
    // Use an actual draft or a write response to determine persistence.
    return await this.nativeDraftCount() ? 'batch' : (this.writeMode || 'auto');
  }
  async readVhub(url, label, headers) {
    const timeouts = [12000, 25000, 45000];
    for (const [index, timeout] of timeouts.entries()) {
      try {
        const response = await this.context.request.get(url, { headers, timeout });
        if (response.ok() || ![408,502,503,504].includes(response.status())) return response;
        await response.dispose();
      } catch (error) {
        if (!/timeout|ETIMEDOUT|ECONNRESET|socket hang up/i.test(error.message)) throw error;
      }
      if (index + 1 < timeouts.length) {
        this.notify(`VHUB phản hồi chậm khi đọc ${label}. Đang thử lần ${index+2}/3…`);
        await new Promise(resolve => setTimeout(resolve, 500 * (index + 1)));
      }
    }
    throw Object.assign(new Error(`VHUB chưa trả về ${label} sau 3 lần đọc.`), {code:'VHUB_READ_TIMEOUT'});
  }
  async readApi(path) {
    const u = new URL(path, 'https://api.vhub.com.vn');
    if (u.origin !== 'https://api.vhub.com.vn' || ![ `/tours/${this.tour}/hotspots`, '/products/published' ].includes(u.pathname))
      throw new Error('Đường dẫn đọc dữ liệu không được hỗ trợ.');
    const list = u.pathname === '/products/published' ? 'sản phẩm' : 'hotspot';
    const r = await this.readVhub(u.href, `${list} trang ${u.searchParams.get('page') || 1}`, this.auth);
    if (!r.ok()) throw Object.assign(new Error(`VHUB trả mã ${r.status()} khi đọc dữ liệu. Hãy kiểm tra đăng nhập và đồng bộ lại.`), {status:r.status()});
    const body = await r.json();
    if (body.success === false || !Array.isArray(body.data)) throw new Error('Cấu trúc dữ liệu VHUB đã thay đổi.');
    return body;
  }
  async refreshMappingSession() {
    // Let VHUB initialize its normal login session in the same browser
    // context without reloading the working panorama or the user's flat map.
    const probe = await this.context.newPage();
    try {
      const authRequest = probe.waitForRequest(async request => {
        const url = new URL(request.url());
        return url.origin === 'https://api.vhub.com.vn' &&
          url.pathname.startsWith(`/tours/${this.tour}/hotspots`) &&
          !!(await request.allHeaders()).authorization;
      }, { timeout: 7000 }).catch(() => null);
      await probe.goto(this.url, { waitUntil: 'domcontentloaded' });
      const request = await authRequest;
      this.auth = request ? { authorization: (await request.allHeaders()).authorization } : {};
    } finally { await probe.close(); }
  }
  async readPages(path) {
    const u = new URL(path, 'https://api.vhub.com.vn');
    const result = []; let total;
    for (let page = 1; page <= 100; page++) {
      u.searchParams.set('page', page); u.searchParams.set('limit', 200);
      const body = await this.readApi(u.href);
      total ??= body.meta?.total;
      if (body.meta?.total !== total) throw new Error('Danh sách đang thay đổi trong lúc đọc. Bấm Đồng bộ lại để lấy đủ dữ liệu.');
      result.push(...body.data);
      if (!body.meta?.hasNextPage) {
        if (Number.isFinite(total) && result.length !== total) throw new Error('Chưa đọc đủ các trang dữ liệu VHUB.');
        return result;
      }
    }
    throw new Error('Danh sách vượt giới hạn số trang.');
  }
  async refreshData() {
    const hs = await this.readPages(`/tours/${this.tour}/hotspots?sceneName=${encodeURIComponent(this.scene)}`);
    const ps = await this.readPages(`/products/published?projectId=${this.tour}`);
    this.hotspots = normalizeHotspots(hs, this.scene);
    this.products = normalizeProducts(ps);
    this.pending = pendingProducts(this.products, this.hotspots);
    this.syncedAt = new Date().toISOString();
  }
  async descriptor() {
    await this.page.waitForFunction(scene => {
      const k = document.getElementById('krpanoSWFObject');
      return k && typeof k.get === 'function' && String(k.get('xml.scene')).toLowerCase() === scene && k.get('image.loadstate') === 3;
    }, this.scene, { timeout: 45000 });
    return this.page.evaluate(() => {
      const k = document.getElementById('krpanoSWFObject');
      if (k.get('image.type') !== 'flat' || k.get('image.voffset') !== 0 || k.get('image.prealign') !== '0|0|0')
        throw new Error('Tool hiện hỗ trợ mặt bằng phẳng, không xoay ảnh gốc.');
      const levels = Array.from({ length: Number(k.get('image.level.count')) }, (_, i) => ({
        width: Number(k.get(`image.level[${i}].tiledimagewidth`)), height: Number(k.get(`image.level[${i}].tiledimageheight`)),
        tileSize: Number(k.get(`image.level[${i}].tilesize`)), url: k.get(`image.level[${i}].flat.url`),
      }));
      const full = levels.at(-1);
      const vfov = Number(k.get('image.vfov'));
      return { width: full.width, height: full.height, hfov: Number(k.get('image.hfov')),
        ...(vfov > 0 ? {vfov} : {}), baseIndex: Number(k.get('image.baseindex')), levels };
    });
  }
  async sync({ requireManager = true } = {}) {
    if (!PROJECTS[this.projectId].flatScene) throw new Error('Dự án này chưa có mặt bằng quỹ căn 2D trên VHUB. Dùng Mở 360 để xem dự án.');
    if (requireManager) await this.ensureManager();
    else await this.connect();
    if (requireManager && await this.nativeDraftCount()) throw new Error('Đang có bản nháp trên VHUB. Lưu hoặc hủy bản nháp trước khi đồng bộ.');
    // A previous save can succeed even if its response/verification was interrupted.
    // Read the server again instead of submitting the same changes twice.
    if (requireManager) { this.ownDrafts.clear(); this.ownPositions.clear(); }
    this.notify('Đọc phiên đăng nhập và scene mặt bằng');
    this.auth = {};
    await this.page.reload({ waitUntil: 'domcontentloaded' });
    // The viewer can initialize without issuing a fresh bootstrap request.
    // Resolve the scene from the loaded image before reading its inventory.
    await this.ensureFlatScene();
    this.notify('Đọc đủ các trang sản phẩm và hotspot');
    await this.refreshData();
    const descriptor = await this.descriptor();
    const overview = await this.readVhub(tileUrl(descriptor.levels[0].url, descriptor.baseIndex, descriptor.baseIndex), 'ảnh tổng quan');
    if (!overview.ok()) throw new Error('Không đọc được ảnh mặt bằng gốc.');
    this.map = { ...descriptor, id: this.imageId(descriptor,await overview.body()) };
    if (requireManager) {
      await this.ensureManager();
      this.writeMode = await this.nativeWriteMode();
      await this.page.evaluate(installFlatHover);
    }
    return this.summary();
  }
  async ensureFlatScene() {
    await this.page.waitForFunction(() => {
      const k = document.getElementById('krpanoSWFObject');
      return k?.get?.('scene.count') && k.get('image.loadstate') === 3;
    }, null, { timeout: 45000 });
    const expected = PROJECTS[this.projectId].flatScene;
    await this.page.evaluate(expected => {
      const k = document.getElementById('krpanoSWFObject');
      if (k.get('image.type') === 'flat') return;
      if (!/^[a-z0-9_]+$/i.test(expected) || !k.get(`scene[${expected}].name`))
        throw new Error('Không tìm thấy cảnh mặt bằng 2D của dự án.');
      k.call(`loadscene(${expected},null,MERGE);`);
    }, expected);
    await this.page.waitForFunction(() => {
      const k = document.getElementById('krpanoSWFObject');
      return k.get('image.type') === 'flat' && k.get('image.loadstate') === 3;
    }, null, { timeout: 45000 });
    this.scene = await this.page.evaluate(() => String(document.getElementById('krpanoSWFObject').get('xml.scene')).toLowerCase());
  }
  summary() {
    return { connected: this.connected, tour: this.tour, projectId: this.projectId, projectName: this.projectName,
      scene: this.scene, syncedAt: this.syncedAt,
      map: this.map, pending: this.pending, assignedCount: this.hotspots.length,
      duplicateCodes: [...new Set(this.hotspots.filter(h => h.duplicate).map(h => h.code))],
      draftCodes: [...this.ownDrafts], writeMode: this.writeMode };
  }
  async zoom(point) {
    if (!this.map) throw new Error('Cần đồng bộ dữ liệu trước.');
    await this.ensureManager();
    await this.page.bringToFront();
    // Edge can defer viewport/layout updates while this tab is in the background.
    await this.page.waitForTimeout(200);
    const currentScene = await this.page.evaluate(() => document.getElementById('krpanoSWFObject')?.get('xml.scene'));
    if (String(currentScene).toLowerCase() !== this.scene) throw new Error('Scene đang mở khác với mặt bằng đã đồng bộ. Mở lại Mặt bằng quỹ căn rồi đồng bộ.');
    const world = point.source !== 'user-reviewed' && Number.isFinite(point.ath) && Number.isFinite(point.atv)
      ? { ath: point.ath, atv: point.atv } : pixelToWorld(point, this.map);
    await this.page.evaluate(({ ath, atv, fov }) => {
      const k = document.getElementById('krpanoSWFObject');
      k.set('view.hlookat', ath); k.set('view.vlookat', atv); k.set('view.fov', fov);
    }, { ...world, fov: 0.025 });
    await this.page.waitForFunction(w => {
      const k = document.getElementById('krpanoSWFObject');
      if (!k || typeof k.get !== 'function') return true;
      return Math.abs(k.get('view.hlookat') - w.ath) < 0.001 && Math.abs(k.get('view.vlookat') - w.atv) < 0.001;
    }, world, { timeout: 3000 }).catch(() => {});
    await this.page.waitForTimeout(200);
    await this.positionInView(world);
    return world;
  }
  async positionInView(world) {
    await this.page.evaluate(async world => {
      const k = document.getElementById('krpanoSWFObject');
      const kRect = (k && typeof k.getBoundingClientRect === 'function') ? k.getBoundingClientRect() : null;
      const viewer = (kRect && kRect.width > 0 && kRect.height > 0) ? kRect : document.getElementById('lockcan-pano').getBoundingClientRect();
      const isMap = (x, y) => {
        if (x < 15 || y < 100 || x > innerWidth - 15 || y > innerHeight - 120) return false;
        const el = document.elementFromPoint(x, y);
        return !!el && (!!el.closest('#lockcan-pano') || !!el.closest('.lc-fund-pin') ||
          el.matches('.cursor-crosshair.bg-transparent')) && !el.closest('aside,a,input,button:not(.lc-fund-pin)');
      };
      const projected = k.spheretoscreen(world.ath, world.atv);
      if (isMap(projected.x + viewer.left, projected.y + viewer.top)) return;
      const candidates = [.15, .25, .75, .85].flatMap(x => [.5, .35, .65].map(y => ({
        x: viewer.left + viewer.width * x, y: viewer.top + viewer.height * y,
      })));
      const target = candidates.find(p => isMap(p.x, p.y));
      if (!target) throw new Error('Không có vùng bản đồ trống để hiển thị điểm. Mở rộng cửa sổ Edge rồi thử lại.');
      for (let i = 0; i < 5; i++) {
        const under = k.screentosphere(target.x - viewer.left, target.y - viewer.top);
        k.set('view.hlookat', k.get('view.hlookat') + world.ath - under.x);
        k.set('view.vlookat', k.get('view.vlookat') + world.atv - under.y);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const p = k.spheretoscreen(world.ath, world.atv);
        if (Math.hypot(p.x + viewer.left - target.x, p.y + viewer.top - target.y) < 2) return;
      }
      throw new Error('Không đưa được điểm ra khỏi bảng che. Mở rộng cửa sổ Edge rồi thử lại.');
    }, world);
  }
  async placementScreen(code, world) {
    const ready = this.panel().getByText('Đang gắn «' + code + '»', {exact:false}).first();
    try { await ready.waitFor({timeout:4000}); }
    catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      throw new Error(`VHUB chưa bật chế độ gắn ${code}. Chưa bấm lên bản đồ.`);
    }
    const target = {ath:world.ath,atv:world.atv,code,scene:this.scene};
    let screen = await this.page.evaluate(flatMoveScreen,target);
    if (screen.blocked) {
      // Panel layout can change when placement starts. Reproject the same
      // approved point after zooming in, before issuing the only map click.
      await this.page.evaluate(() => {
        const k = document.getElementById('krpanoSWFObject');
        k.set('view.fov', k.get('view.fov') / 2);
      });
      await this.page.waitForTimeout(200);
      await this.positionInView(world);
      screen = await this.page.evaluate(flatMoveScreen,target);
    }
    if (screen.error) throw new Error(`${code} — ${screen.error}`);
    return screen;
  }
  async removeFlatPins() {
    await this.ensureManager();
    if (!this.map) throw new Error('Đồng bộ mặt bằng trước khi khoanh vùng.');
    await this.descriptor();
    if (this.ownDrafts.size || await this.nativeDraftCount())
      throw new Error('Lưu hoặc hủy nháp hiện tại trước khi khoanh vùng.');
    const pins = this.hotspots.filter(h => !h.duplicate && h.id != null);
    if (!pins.length) throw new Error('Chưa có tag 2D có mã duy nhất để gỡ.');
    this.notify('Khoanh vùng trên VHUB rồi duyệt các mã cần gỡ. Mã trùng được bỏ qua.');
    let choice, polygon, current, warning;
    while (!current) {
      choice = await this.page.evaluate(pickFlatRegion, {
        scene:this.scene, pins, project:this.projectName, previous:choice, warning
      });
      if (!choice) return {message:'Đã hủy khoanh vùng.'};
      polygon = choice.points.map(p => worldToPixel(p,this.map));
      validatePolygon(polygon);
      try {
        this.notify('Kiểm tra ảnh mặt bằng và vị trí tag trước khi tạo nháp…');
        await this.assertMapCurrent();
        const rows = await this.readPages(`/tours/${this.tour}/hotspots?sceneName=${encodeURIComponent(this.scene)}`);
        current = new Map(normalizeHotspots(rows,this.scene).map(h => [h.code,h]));
      } catch (error) {
        if (error.code !== 'VHUB_READ_TIMEOUT') throw error;
        warning = error.message + ' Đã giữ vùng chọn. Bấm tạo nháp để thử lại.';
        this.notify(warning);
      }
    }
    const original = new Map(pins.map(h => [h.code,h]));
    const codes = [...new Set(choice.codes)];
    if (!codes.length) throw new Error('Chưa chọn mã để gỡ.');
    for (const code of codes) {
      const pin = current.get(code), before = original.get(code);
      if (!before || !pin || pin.duplicate || pin.id !== before.id ||
          !sameWorldPoint(pin,before,this.map,0.01) || !containsPoint(worldToPixel(pin,this.map),polygon))
        throw new Error(`Vị trí ${code} đã đổi hoặc nằm ngoài vùng. Hãy khoanh lại.`);
    }
    const page = this.page, panel = this.panel();
    const pattern = `https://api.vhub.com.vn/tours/${this.tour}/hotspots**`;
    const draftOnly = route => ['GET','HEAD','OPTIONS'].includes(route.request().method()) ? route.continue() : route.abort();
    await page.route(pattern,draftOnly);
    let count = 0;
    try {
      await panel.getByRole('button',{name:/^Đã gắn(?:\s*\(\d+\))?$/}).click();
      const search = panel.getByPlaceholder('Tìm tên...', {exact:true});
      for (const code of codes) {
        this.notify(`Tạo nháp gỡ ${code} · ${count+1}/${codes.length}`);
        await search.fill(code);
        const row = panel.getByText(code,{exact:true}).locator('xpath=ancestor::*[.//button[normalize-space(.)="Xóa"]][1]');
        const remove = row.getByRole('button',{name:'Xóa',exact:true});
        await remove.waitFor();
        const scene = await page.evaluate(() => document.getElementById('krpanoSWFObject')?.get('xml.scene'));
        if (!page.url().startsWith(this.url) || String(scene).toLowerCase() !== this.scene || await this.nativeDraftCount() !== count)
          throw new Error('Mặt bằng hoặc nháp đã thay đổi.');
        await remove.click();
        await panel.getByText(new RegExp(`Bộ nhớ phiên:\\s*${count+1}\\s*thay đổi`)).first().waitFor({timeout:4000});
        const deletes = (await panel.innerText()).match(/(\d+)\s*xóa\s*\)/i);
        if (Number(deletes?.[1]) !== count+1) throw new Error('Số nháp xóa chưa khớp.');
        count++;
      }
      await search.fill('');
    } catch (error) {
      throw new Error(`Đã kiểm tra ${count}/${codes.length} nháp gỡ. Kiểm tra trên VHUB trước khi lưu. ${error.message.split('\n')[0]}`);
    } finally {
      await page.unroute(pattern,draftOnly);
    }
    return {message:`Đã tạo ${count} nháp gỡ tag 2D. Duyệt và bấm Lưu toàn bộ trên VHUB, sau đó Kết nối & đồng bộ lại.`};
  }
  async moveFlatGroup() {
    await this.ensureManager();
    if (!this.map || this.ownDrafts.size || await this.nativeDraftCount())
      throw new Error('Duyệt nháp hiện tại và đồng bộ mặt bằng trước khi di chuyển cụm.');
    await this.descriptor();
    const pins = this.hotspots.filter(h => !h.duplicate && h.id != null);
    this.notify('Khoanh vùng trên VHUB và chọn các mã cần di chuyển.');
    const choice = await this.page.evaluate(pickFlatRegion, {
      scene:this.scene, pins, project:this.projectName, moving:true
    });
    const cancelled = {message:'Đã hủy di chuyển cụm.'};
    if (!choice) return cancelled;
    const polygon = choice.points.map(point => worldToPixel(point,this.map));
    validatePolygon(polygon);
    const selected = new Set(choice.codes);
    const group = pins.filter(pin => selected.has(pin.code) && containsPoint(worldToPixel(pin,this.map),polygon));
    if (!group.length || group.length !== selected.size) throw new Error('Có mã nằm ngoài vùng. Hãy khoanh lại.');
    this.notify(`Kéo một tag xanh để dời cả ${group.length} căn rồi bấm Lưu thay đổi.`);
    const targets = await this.page.evaluate(pickFlatMove,{scene:this.scene, codes:choice.codes, group});
    if (!targets) return cancelled;
    const points = new Map(targets.map(point=>[point.code,point]));
    let delta;
    for (const pin of group) {
      const from = worldToPixel(pin,this.map), to = worldToPixel(points.get(pin.code),this.map);
      validatePoint(to,this.map.width,this.map.height);
      delta ??= {x:to.x-from.x,y:to.y-from.y};
      if (Math.hypot(to.x-from.x-delta.x,to.y-from.y-delta.y)>0.01)
        throw new Error('Khoảng cách giữa các căn đã thay đổi. Hãy chọn lại cụm.');
    }
    if (Math.hypot(delta.x,delta.y)<0.01) return {message:'Vị trí cụm chưa thay đổi.'};
    this.notify(`Đang kiểm tra ${group.length} vị trí trước khi lưu…`);
    await this.assertMapCurrent();
    const path = `/tours/${this.tour}/hotspots`;
    const rows = await this.readPages(path+'?sceneName='+encodeURIComponent(this.scene));
    const byId = new Map(rows.map(row=>[row.id,row]));
    const current = new Map(normalizeHotspots(rows,this.scene).map(pin=>[pin.code,pin]));
    const upserts = group.map(pin => {
      const live = current.get(pin.code), row = byId.get(pin.id);
      if (!live || live.duplicate || live.id !== pin.id || !sameWorldPoint(live,pin,this.map,0.01) ||
          !row?.productCode || codeOf(row.productCode) !== pin.code)
        throw new Error(`${pin.code} đã thay đổi. Đồng bộ lại trước khi dời cụm.`);
      const {ath,atv} = points.get(pin.code);
      const {sceneName,productCode,hotspotCode,title,visibilityScope,data} = row;
      return {sceneName,productCode,hotspotCode,title,visibilityScope,data,hotspotType:'product',ath,atv};
    });
    if (!this.page.url().startsWith(this.url) || await this.nativeDraftCount() ||
        await this.page.evaluate(()=>String(document.getElementById('krpanoSWFObject')?.get('xml.scene')).toLowerCase()) !== this.scene)
      throw new Error('Cảnh hoặc nháp đã thay đổi. Hãy kiểm tra lại mặt bằng.');
    this.notify(`Đang lưu ${group.length} căn trên VHUB…`);
    // Use VHUB's product batch format. Never retry a write after an ambiguous response.
    const response = await this.context.request.post('https://api.vhub.com.vn'+path+'/batch',{
      headers:this.auth, data:{sceneName:this.scene,upserts,deleteIds:[]},timeout:60000
    }).catch(()=>null);
    if (response && [401,403].includes(response.status()))
      throw new Error('Phiên VHUB thiếu quyền lưu. Đăng nhập và kết nối lại.');
    this.notify('Đọc lại vị trí các căn đã di chuyển…');
    const updated = await this.readPages(path+'?sceneName='+encodeURIComponent(this.scene));
    this.hotspots = normalizeHotspots(updated,this.scene);
    this.pending = pendingProducts(this.products,this.hotspots);
    this.syncedAt = new Date().toISOString();
    const saved = new Map(this.hotspots.map(pin=>[pin.code,pin]));
    const missing = group.filter(pin => {
      const actual = saved.get(pin.code);
      return !actual || actual.duplicate || !sameWorldPoint(actual,points.get(pin.code),this.map,0.01);
    });
    if (missing.length) throw new Error(`Đã xác minh ${group.length-missing.length}/${group.length} căn. Kiểm tra ${missing.slice(0,5).map(h=>h.code).join(', ')} trên VHUB trước khi thử lại.`);
    const message = `Đã lưu và xác minh vị trí mới của ${group.length} căn.`;
    if (await this.nativeDraftCount()) return {message:message+' Duyệt nháp đang mở trước khi tải lại.'};
    try {
      const view = await this.page.evaluate(()=>['view.hlookat','view.vlookat','view.fov'].map(key=>[key,document.getElementById('krpanoSWFObject').get(key)]));
      await this.page.reload({waitUntil:'domcontentloaded'});
      await this.ensureFlatScene();
      await this.ensureManager();
      await this.page.evaluate(view=>view.forEach(([key,value])=>document.getElementById('krpanoSWFObject').set(key,value)),view);
      await this.page.evaluate(installFlatHover);
    } catch { return {message:message+' Bấm Đồng bộ lại để cập nhật hình ảnh.'}; }
    return {message};
  }
  async moveFlatPin() {
    await this.ensureManager();
    await this.assertMapCurrent();
    if (this.ownDrafts.size || await this.nativeDraftCount()) throw new Error('Hãy duyệt và lưu hoặc hủy các nháp hiện tại trước khi kéo căn.');
    await this.refreshData();
    const original = new Map(this.hotspots.filter(h => !h.duplicate).map(h => [h.code,h]));
    if (!original.size) throw new Error('Mặt bằng chưa có mã căn đã gắn để di chuyển.');
    this.notify('Kéo tag trên mặt bằng VHUB rồi bấm Áp dụng hoặc Hủy.');
    await this.page.evaluate(installFlatHover);
    const targets = await this.page.evaluate(pickFlatMove, { scene:this.scene, codes:[...original.keys()] });
    if (!targets) return { message:'Đã hủy kéo thả.' };
    for (const target of targets) validatePoint(worldToPixel(target,this.map), this.map.width,this.map.height);
    const moves = targets.filter(target => !sameWorldPoint(original.get(target.code),target,this.map,0.01));
    if (!moves.length) return {message:'Vị trí căn chưa thay đổi.'};
    await this.assertMapCurrent();
    await this.refreshData();
    let drafts = 0, saved = 0;
    for (const target of moves) {
      this.notify(`Đang di chuyển ${target.code} · ${saved+drafts+1}/${moves.length}`);
      try {
        const result = await this.applyFlatMove(target, original.get(target.code), drafts);
        if (result === 'draft') drafts++;
        else saved++;
      } catch (error) {
        throw new Error(`Đã xác minh ${saved} căn đã lưu, ${drafts} nháp. Dừng tại ${target.code}. ${error.message}`);
      }
    }
    return {message:`Đã xác minh vị trí mới của ${saved+drafts} căn. Đã lưu ${saved} căn.` +
      (drafts ? ` Duyệt ${drafts} nháp rồi bấm Lưu toàn bộ trong VHUB.` : '')};
  }
  async applyFlatMove(target, previous, drafts) {
    const current = this.hotspots.find(h => h.code === target.code);
    if (!current || current.duplicate || current.id !== previous?.id || !sameWorldPoint(current,previous,this.map) || await this.nativeDraftCount() !== drafts)
      throw new Error('Hotspot hoặc nháp trên VHUB đã thay đổi. Đồng bộ lại trước khi di chuyển.');
    const panel = this.panel();
    await this.zoom(target);
    await panel.getByRole('button', { name:/^Đã gắn(?:\s*\(\d+\))?$/ }).click();
    await panel.getByPlaceholder('Tìm tên...', { exact:true }).fill(target.code);
    const row = panel.getByText(target.code,{exact:true}).locator('xpath=ancestor::*[.//button[normalize-space(.)="Di chuyển" or @title="Di chuyển" or @aria-label="Di chuyển"]][1]');
    const move = row.getByRole('button',{name:'Di chuyển',exact:true});
    await move.click();
    try {
      const screen = await this.placementScreen(target.code,target);
      await this.page.mouse.click(screen.x,screen.y);
      for (let attempt=0;attempt<8;attempt++) {
        const count = await this.nativeDraftCount();
        if (count === drafts + 1) {
          const pin = this.page.getByRole('button',{name:target.code,exact:true});
          const point = await pin.evaluate(el => {
            const k=document.getElementById('krpanoSWFObject'), r=k.getBoundingClientRect().width?k.getBoundingClientRect():document.getElementById('lockcan-pano').getBoundingClientRect();
            const p=el.getBoundingClientRect(), w=k.screentosphere(p.left+p.width/2-r.left,p.bottom-r.top);
            return {ath:w.x,atv:w.y};
          });
          if (sameWorldPoint(point,target,this.map)) return 'draft';
        } else if (count === drafts) {
          await this.refreshData();
          const saved = this.hotspots.find(h=>h.id===current.id && h.code===target.code && !h.duplicate);
          if (saved && !sameWorldPoint(saved,current,this.map,0.01) && sameWorldPoint(saved,target,this.map)) return 'saved';
        } else throw new Error('Số nháp trên VHUB đã thay đổi.');
        await this.page.waitForTimeout(350);
      }
      throw new Error('Chưa xác minh được vị trí mới. Kiểm tra hotspot trên VHUB trước khi thử lại.');
    } finally {
      const cancel = panel.getByRole('button',{name:'Hủy',exact:true});
      if (await cancel.isVisible()) await cancel.click();
    }
  }
  async prepare(code) {
    code = codeOf(code);
    await this.ensureManager();
    const panel = this.panel();
    const tab = panel.getByRole('button', { name: /Chờ gắn/ });
    if (await tab.isVisible()) await tab.click();
    const searchInput = panel.locator('input[placeholder*="Tìm"], input[type="text"]').first();
    if (await searchInput.isVisible()) await searchInput.fill(code);
    const name = panel.getByText(code, { exact: true });
    const add = name.locator('xpath=ancestor::*[.//button][1]').getByRole('button', { name: 'Gắn', exact: true });
    try { await add.waitFor({ state:'visible',timeout:30000 }); }
    catch { throw new Error(`VHUB chưa hiển thị nút Gắn của ${code} trong danh sách Chờ gắn. Kiểm tra bộ lọc và trạng thái căn rồi đồng bộ lại.`); }
    return add;
  }
  async stage(positions) {
    this.lastSaved = [];
    if (!positions.length || positions.length > 50) throw new Error('Mỗi lượt chọn từ 1 tới 50 căn đã duyệt.');
    await this.ensureManager();
    this.writeMode = await this.nativeWriteMode();
    assertDraftOwnership(await this.nativeDraftCount(), [...this.ownDrafts]);
    await this.assertMapCurrent();
    await this.refreshData();
    for (const p of positions) {
      if (p.mapId !== this.map.id || p.source !== 'user-reviewed') throw new Error('Vị trí chưa được duyệt cho mặt bằng hiện tại.');
      if (!this.pending.some(x => x.code === p.code)) throw new Error(`${p.code} đã gắn hoặc không còn hàng. Đồng bộ lại.`);
      if (this.ownDrafts.has(p.code)) throw new Error(`${p.code} đã có bản nháp.`);
    }
    for (const p of positions) {
      assertDraftOwnership(await this.nativeDraftCount(), [...this.ownDrafts]);
      this.notify(`${this.writeMode === 'immediate' ? 'Gắn và lưu' : 'Đặt nháp'} ${p.code}`);
      const world = await this.zoom(p);
      const add = await this.prepare(p.code);
      await add.click();
      try {
        const screen = await this.placementScreen(p.code,world);
        let savedResponse;
        const onResponse = r => {
          const u = new URL(r.url());
          if (u.origin === 'https://api.vhub.com.vn' &&
              u.pathname.startsWith(`/tours/${this.tour}/hotspots`) && r.request().method() === 'POST') savedResponse = r;
        };
        this.page.on('response', onResponse);
        try {
          await this.page.mouse.click(screen.x, screen.y);
          const deadline = Date.now() + 30000;
          while (!savedResponse && await this.nativeDraftCount() !== this.ownDrafts.size + 1) {
            if (Date.now() >= deadline) throw new Error('VHUB chưa xác nhận tạo nháp hoặc lưu điểm. Đồng bộ lại trước khi thử tiếp.');
            await this.page.waitForTimeout(150);
          }
        } finally { this.page.off('response', onResponse); }
        if (savedResponse) {
          this.writeMode = 'immediate';
          const response = savedResponse;
          const result = await response.json();
          if (!response.ok() || result.success === false)
            throw new Error('VHUB chưa xác nhận lưu. Đồng bộ lại trước khi thử tiếp.');
          await this.refreshData();
          const matches = this.hotspots.filter(h => h.code === p.code);
          if (matches.length !== 1 || !sameWorldPoint(matches[0], world, this.map))
            throw new Error('Đã gửi lưu nhưng chưa xác minh được đúng mã và tọa độ. Đồng bộ lại; không gắn lặp lại.');
          this.lastSaved.push(p.code);
          this.notify(`Đã lưu và kiểm tra ${p.code}`);
          continue;
        }
        this.writeMode = 'batch';
        try {
          await this.page.getByRole('button', { name: p.code, exact: true }).waitFor({ state: 'visible', timeout: 3000 });
        } catch {
          // Fallback check via nativeDraftCount below
        }
        if (await this.nativeDraftCount() !== this.ownDrafts.size + 1) throw new Error('Số lượng nháp không khớp sau khi đặt.');
        this.ownDrafts.add(p.code);
        this.ownPositions.set(p.code, world);
      } catch (e) {
        const cancel = this.panel().getByRole('button', { name: 'Hủy', exact: true });
        if (await cancel.isVisible()) await cancel.click();
        throw new Error(`${e.message} ${this.writeMode === 'immediate'
          ? 'Kiểm tra dữ liệu trên VHUB rồi đồng bộ lại trước khi gắn tiếp.'
          : 'Kiểm tra bản nháp trực tiếp trên VHUB trước khi tiếp tục.'}`);
      }
    }
    await this.page.bringToFront();
    return { draftCodes: [...this.ownDrafts], ...(this.writeMode === 'immediate' ? { saved: [...this.lastSaved] } : {}) };
  }
  async commit() {
    await this.ensureManager();
    const codes = [...this.ownDrafts];
    if (!codes.length) throw new Error('Chưa có bản nháp do tool tạo.');
    await this.verifyOwnedDrafts();
    const saved = this.page.waitForResponse(r => new URL(r.url()).pathname === `/tours/${this.tour}/hotspots/batch` && r.request().method() === 'POST', { timeout: 30000 });
    saved.catch(() => {});
    await this.panel().getByRole('button', { name: `Lưu toàn bộ (${codes.length})`, exact: true }).click();
    const response = await saved; const result = await response.json();
    if (!response.ok() || result.success === false) throw new Error('VHUB chưa xác nhận lưu thành công. Kiểm tra trước khi thử lại.');
    await this.panel().getByText(/Bộ nhớ phiên:/).waitFor({ state: 'hidden', timeout: 20000 });
    await this.refreshData();
    if (!codes.every(code => this.hotspots.some(h => h.code === code && sameWorldPoint(h, this.ownPositions.get(code), this.map))))
      throw new Error('Đã gửi lưu nhưng chưa xác minh được đúng tọa độ. Kiểm tra trên VHUB, sau đó Đồng bộ lại; không bấm lưu lặp lại.');
    this.ownDrafts.clear(); this.ownPositions.clear();
    return { saved: codes, ...this.summary() };
  }
  async discard() {
    await this.ensureManager();
    await this.verifyOwnedDrafts();
    if (!this.ownDrafts.size) return;
    await this.panel().getByRole('button', { name: 'Hủy nháp', exact: true }).click();
    await this.panel().getByText(/Bộ nhớ phiên:/).waitFor({ state: 'hidden' });
    this.ownDrafts.clear(); this.ownPositions.clear();
  }
  async verifyOwnedDrafts() {
    const codes = [...this.ownDrafts];
    assertDraftOwnership(await this.nativeDraftCount(), codes);
    if (codes.length) await this.assertMapCurrent();
    for (const [i, code] of codes.entries()) {
      this.notify(`Kiểm tra bản nháp ${i + 1}/${codes.length}: ${code}`);
      const expected = this.ownPositions.get(code);
      if (!expected) throw new Error('Không còn đủ dữ liệu kiểm tra bản nháp. Hãy xử lý trực tiếp trên VHUB.');
      await this.zoom(expected);
      const panel = this.panel();
      await panel.getByRole('button', { name: /^Đã gắn(?:\s*\(\d+\))?$/ }).click();
      await panel.getByPlaceholder('Tìm tên...', { exact: true }).fill(code);
      await this.page.waitForTimeout(800);
      await panel.getByText('Đang cập nhật danh sách…', { exact: true }).waitFor({ state: 'hidden', timeout: 15000 });
      const name = panel.getByText(code, { exact: true });
      try { await name.waitFor({ state: 'visible' }); }
      catch { throw new Error(`Không còn đúng bản nháp ${code} trong danh sách. Kiểm tra trên VHUB.`); }
      const newDraft = await name.evaluate(n => {
        let p = n;
        for (let i = 0; p && i < 4; i++, p = p.parentElement) {
          if (p.innerText.includes('Mới gắn · Chưa lưu')) return true;
        }
        return false;
      });
      if (!newDraft) throw new Error(`Bản nháp ${code} đã thay đổi ngoài tool. Kiểm tra trực tiếp trên VHUB.`);
      const marker = this.page.getByRole('button', { name: code, exact: true });
      const actual = await marker.evaluate(n => {
        const r = n.getBoundingClientRect();
        const k = document.getElementById('krpanoSWFObject');
        const kRect = (k && typeof k.getBoundingClientRect === 'function') ? k.getBoundingClientRect() : null;
        const viewer = (kRect && kRect.width > 0 && kRect.height > 0) ? kRect : document.getElementById('lockcan-pano').getBoundingClientRect();
        return k.screentosphere(r.x + r.width / 2 - viewer.left, r.y + r.height - viewer.top);
      });
      if (!sameWorldPoint({ ath: actual.x, atv: actual.y }, expected, this.map))
        throw new Error(`Vị trí nháp ${code} đã bị di chuyển. Kiểm tra trên VHUB trước khi lưu.`);
    }
  }
  imageId({vfov,...descriptor},overview) {
    // Approvals refer to pixels on this image. Preserve their existing IDs;
    // the current projection is checked independently before a write.
    return fingerprint({tour:this.tour,scene:this.scene,...descriptor},overview);
  }
  async assertMapCurrent() {
    if (!this.map) throw new Error('Cần đồng bộ mặt bằng trước.');
    const descriptor = await this.descriptor();
    const overview = await this.readVhub(tileUrl(descriptor.levels[0].url, descriptor.baseIndex, descriptor.baseIndex), 'ảnh tổng quan');
    if (!overview.ok() || descriptor.vfov!==this.map.vfov || this.imageId(descriptor,await overview.body()) !== this.map.id)
      throw new Error('Ảnh mặt bằng đã đổi. Đồng bộ và xác nhận lại vị trí trước khi gắn.');
  }
}
