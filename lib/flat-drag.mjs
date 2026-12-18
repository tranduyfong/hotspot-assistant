export function installFlatHover() {
  if (document.getElementById('vhub-flat-code')) return;
  const tip = document.createElement('div');
  tip.id = 'vhub-flat-code';
  tip.setAttribute('role', 'tooltip');
  tip.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#142f32;color:white;border-radius:6px;padding:5px 9px;font:600 13px system-ui;white-space:nowrap;box-shadow:0 2px 6px #0003';
  tip.hidden = true;
  document.body.append(tip);
  const hide = () => { tip.hidden = true; };
  document.addEventListener('pointerover', e => {
    const pin = e.target.closest('.lc-fund-pin, #lockcan-pano button[data-lc-product-code]');
    const code = pin?.dataset.lcProductCode || pin?.getAttribute('aria-label');
    if (!code || e.buttons || !location.pathname.endsWith('/mat-bang-quy-can')) return hide();
    tip.textContent = code;
    tip.hidden = false;
    const r = pin.getBoundingClientRect();
    const left = r.left + (r.width - tip.offsetWidth) / 2;
    tip.style.left = Math.max(4, Math.min(left, innerWidth - tip.offsetWidth - 4)) + 'px';
    tip.style.top = (r.top > tip.offsetHeight + 8 ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + 'px';
  }, true);
  for (const event of ['pointerout', 'pointerdown', 'wheel', 'blur']) window.addEventListener(event, hide, true);
}

export function flatMoveScreen({ath, atv, scene, code}) {
  const k = document.getElementById('krpanoSWFObject');
  const pano = document.getElementById('lockcan-pano');
  if (String(k.get('xml.scene')).toLowerCase() !== scene) return {error:'Cảnh mặt bằng đã thay đổi.'};
  const r = k.getBoundingClientRect().width ? k.getBoundingClientRect() : pano.getBoundingClientRect();
  const p = k.spheretoscreen(ath, atv);
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return {error:'Điểm thả nằm ngoài khung nhìn.'};
  const x = p.x + r.left, y = p.y + r.top;
  const stack = document.elementsFromPoint(x,y);
  const el = stack[0];
  // VHUB mounts its click surface above neighbouring tags only after Gắn.
  const armed = Array.from(document.querySelectorAll('aside')).some(panel => panel.innerText.includes('Đang gắn «' + code + '»'));
  if (!armed) return {error:'VHUB chưa sẵn sàng đặt đúng mã căn.'};
  const overlay = el?.matches('.cursor-crosshair.bg-transparent') && stack.includes(pano);
  if (!el || (!pano.contains(el) && !overlay) || el.closest('button,a,aside,input,.lc-fund-pin'))
    return {blocked:true, error:'Điểm đặt vẫn bị che. Hãy đóng bảng che bản đồ rồi thử lại.'};
  const check = k.screentosphere(p.x,p.y);
  if (!(Math.abs(check?.x-ath)<=1e-6 && Math.abs(check?.y-atv)<=1e-6)) return {error:'Tọa độ hiển thị đã thay đổi.'};
  return {x,y};
}

// Runs in the VHUB flat viewer. Keep the preview in scene coordinates so it
// follows the parcel even when the user pans or zooms before confirming.
export function pickFlatMove({ scene, codes, group }) {
  const viewer = document.getElementById('krpanoSWFObject');
  const pano = document.getElementById('lockcan-pano');
  const allowed = new Set(codes);
  const bounds = () => viewer.getBoundingClientRect().width ? viewer.getBoundingClientRect() : pano.getBoundingClientRect();
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:white;color:#13352e;padding:10px;border-radius:8px;box-shadow:0 2px 12px #0004;display:flex;gap:10px;align-items:center';
    const hint = document.createElement('span');
    hint.textContent = 'Kéo mã căn đã gắn tới ô mới';
    const apply = document.createElement('button'), cancel = document.createElement('button');
    apply.textContent = group ? 'Lưu thay đổi' : 'Áp dụng trên VHUB'; apply.disabled = true;
    cancel.textContent = 'Hủy';
    const undo = document.createElement('button');
    undo.textContent = 'Hoàn tác';
    undo.disabled = true;
    bar.append(hint, undo, apply, cancel);
    const previews = new Map();
    const history = [];
    const style = document.createElement('style');
    document.head.append(style);
    document.body.append(bar);
    let drag, frame;
    function makeTag(code) {
      const tag = document.createElement('button');
      tag.dataset.flatPreview = code;
      tag.textContent = code;
      tag.style.cssText = 'position:fixed;transform:translate(-50%,-100%);background:#067655;color:white;font:600 10px/12px system-ui;white-space:nowrap;padding:1px 4px;border:1px solid white;border-radius:10px;z-index:2147483646;cursor:grab;touch-action:none';
      tag.hidden = true;
      document.body.append(tag);
      return tag;
    }
    // Translate on the flat image plane, independent of camera zoom and pan.
    const rad = Math.PI / 180;
    function plane({ath,atv}) {
      return {x:Math.tan(ath*rad), y:Math.tan(atv*rad)/Math.cos(ath*rad)};
    }
    let offset = {x:0,y:0};
    function translate(delta) {
      offset = delta;
      for (const [code, entry] of previews) {
        const x = entry.origin.x + delta.x, y = entry.origin.y + delta.y;
        entry.point = {code, ath:Math.atan(x)/rad, atv:Math.atan(y/Math.hypot(1,x))/rad};
      }
    }
    if (group) {
      for (const point of group) previews.set(point.code,{tag:makeTag(point.code),point,origin:plane(point)});
    }
    function refresh() {
      const rules = ['.lc-fund-pin, #lockcan-pano button[aria-label] {cursor:grab;touch-action:none}'];
      for (const code of previews.keys()) {
        const key = CSS.escape(code);
        rules.push(`.lc-fund-pin[data-lc-product-code="${key}"], .lc-fund-pin[aria-label="${key}"], #lockcan-pano button[aria-label="${key}"] {visibility:hidden!important;pointer-events:none!important}`);
      }
      style.textContent = rules.join('\n');
      apply.disabled = !!drag || !previews.size || (group && !offset.x && !offset.y);
      undo.disabled = !!drag || !history.length;
      hint.textContent = previews.size ? `${previews.size} căn · VHUB có thể lưu ngay khi áp dụng` : 'Kéo lần lượt các mã căn tới ô mới';
      if (group) hint.textContent = `Kéo một tag xanh để di chuyển cả ${group.length} căn`;
    }
    function restore({code, before}) {
      if (group) return translate(before);
      const entry = previews.get(code);
      if (before) entry.point = before;
      else if (entry) {
        entry.tag.remove();
        previews.delete(code);
      }
    }
    undo.onclick = () => { restore(history.pop()); refresh(); };
    refresh();
    const finish = (value, error) => {
      listeners.abort(); cancelAnimationFrame(frame); bar.remove(); style.remove();
      for (const {tag} of previews.values()) tag.remove();
      if (error) reject(error); else resolve(value);
    };
    cancel.onclick = () => finish(null);
    apply.onclick = () => finish(Array.from(previews.values(), entry => entry.point));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') finish(null); }, options);
    const render = () => {
      if (!viewer.isConnected || String(viewer.get('xml.scene')).toLowerCase() !== scene) {
        finish(null, new Error('Cảnh mặt bằng đã thay đổi.')); return;
      }
      const rect = bounds();
      for (const {point, tag} of previews.values()) {
        const p = viewer.spheretoscreen(point.ath, point.atv);
        tag.hidden = !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > rect.width || p.y > rect.height;
        if (!tag.hidden) { tag.style.left = (rect.left + p.x) + 'px'; tag.style.top = (rect.top + p.y) + 'px'; }
      }
      frame = requestAnimationFrame(render);
    };
    render();
    document.addEventListener('pointerdown', e => {
      if (drag || e.button !== 0) return;
      const pin = e.target.closest('[data-flat-preview], .lc-fund-pin, #lockcan-pano button');
      const code = [pin?.dataset.flatPreview, pin?.dataset.lcProductCode, pin?.getAttribute('aria-label'), pin?.closest('button')?.getAttribute('aria-label'), pin?.title, pin?.textContent].map(s => s?.trim().toUpperCase()).find(s => allowed.has(s));
      if (!code) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const rect = pin.getBoundingClientRect();
      drag = { id:e.pointerId, code, dx:rect.left + rect.width/2 - e.clientX, dy:rect.bottom - e.clientY,
        startX:e.clientX, startY:e.clientY, before:group ? offset : previews.get(code)?.point };
      apply.disabled = undo.disabled = true;
      document.body.setPointerCapture(e.pointerId);
    }, options);
    function update(e) {
      if (Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY) < 3) return false;
      const rect = bounds(), x = e.clientX + drag.dx - rect.left, y = e.clientY + drag.dy - rect.top;
      if (x < 0 || y < 0 || x >= rect.width || y >= rect.height || document.elementFromPoint(e.clientX,e.clientY)?.closest('aside')) return false;
      const p = viewer.screentosphere(x,y);
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) return false;
      const code = drag.code;
      if (group) {
        const anchor = previews.get(code).origin;
        const destination = plane({ath:p.x,atv:p.y});
        translate({x:destination.x-anchor.x,y:destination.y-anchor.y});
        return true;
      }
      if (!previews.has(code)) {
        previews.set(code,{tag:makeTag(code)});
        refresh();
      }
      previews.get(code).point = {code,ath:p.x,atv:p.y};
      return true;
    }
    document.addEventListener('pointermove', e => {
      if (drag?.id === e.pointerId) { e.stopImmediatePropagation(); update(e); }
    }, options);
    const end = e => {
      if (drag?.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      if (e.type !== 'pointerup' || !update(e)) restore(drag);
      else history.push({code:drag.code,before:drag.before});
      drag = null;
      refresh();
    };
    document.addEventListener('pointerup', end, options);
    document.addEventListener('pointercancel', end, options);
  });
}
