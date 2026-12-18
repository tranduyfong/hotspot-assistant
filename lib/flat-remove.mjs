// Runs in the VHUB tab. Store vertices in scene coordinates so a zoom or pan
// between clicks doesn't change the selected area.
export function pickFlatRegion({scene, pins, project, previous, warning, moving = false}) {
  const viewer = document.getElementById('krpanoSWFObject');
  const pano = document.getElementById('lockcan-pano');
  const bounds = () => viewer.getBoundingClientRect().width ? viewer.getBoundingClientRect() : pano.getBoundingClientRect();
  const points = [];
  const selected = new Set();
  let review = false, drawing = false, frame;
  const box = document.createElement('section');
  box.style.cssText = 'position:fixed;left:12px;top:12px;z-index:2147483647;width:min(350px,95vw);max-height:85vh;overflow:auto;padding:14px;background:white;color:#183937;border-radius:10px;box-shadow:0 4px 24px #0004;font:14px/1.5 system-ui';
  box.innerHTML = `<strong></strong><p></p><div style="display:flex;gap:12px;flex-wrap:wrap">
    <button>Vẽ vùng</button><button>Lùi một điểm</button><button>Khép vùng</button><button>Hủy</button></div>
    <div style="max-height:38vh;overflow:auto;margin:8px 0"></div>
    <button style="background:#ac3326;color:white;border-radius:6px;padding:6px 12px" hidden></button>`;
  box.querySelector('strong').textContent = project + (moving ? ' · Di chuyển cụm căn' : ' · Gỡ tag 2D');
  const hint = box.querySelector('p'), list = box.querySelectorAll('div')[1];
  const [start,undo,close,cancel,apply] = box.querySelectorAll('button');
  if (moving) apply.style.background = '#067655';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483645;cursor:crosshair;touch-action:none';
  const ctx = canvas.getContext('2d');
  document.body.append(canvas,box);
  function controls() {
    start.textContent = drawing ? 'Vẽ lại' : 'Vẽ vùng';
    undo.hidden = close.hidden = !drawing || review;
    undo.disabled = !points.length;
    close.disabled = points.length < 3;
    apply.hidden = !review;
    apply.disabled = !selected.size;
    apply.textContent = moving ? 'Kéo cụm ' + selected.size + ' căn' : 'Tạo nháp gỡ ' + selected.size + ' tag';
    hint.textContent = !drawing ? 'Phóng tới cụm căn rồi bấm Vẽ vùng.' :
      !review ? 'Bấm các góc quanh chân tag rồi khép vùng. Đã chấm ' + points.length + ' điểm.' :
      !list.childElementCount ? 'Vùng này chưa có tag hợp lệ. Hãy vẽ lại.' :
      moving ? 'Bỏ tích các căn muốn giữ nguyên rồi bấm Kéo cụm.' : 'Bỏ tích để giữ lại căn. Chỉ gỡ vị trí 2D. Duyệt nháp trên VHUB trước khi lưu.';
  }
  function projectPoint(point, rect) {
    const p = viewer.spheretoscreen(point.ath,point.atv);
    return {x:p.x+rect.left,y:p.y+rect.top};
  }
  function paint() {
    if (canvas.width !== innerWidth || canvas.height !== innerHeight) {
      canvas.width = innerWidth;
      canvas.height = innerHeight;
    }
    ctx.clearRect(0,0,canvas.width,canvas.height);
    const rect = bounds();
    ctx.beginPath();
    for (const point of points) {
      const {x,y} = projectPoint(point,rect);
      ctx.lineTo(x,y);
      ctx.fillStyle = '#bc392b';
      ctx.fillRect(x-3,y-3,6,6);
    }
    ctx.strokeStyle = '#bc392b';
    ctx.lineWidth = 2;
    if (points.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(220,60,30,.12)';
      ctx.fill('evenodd');
    }
    ctx.stroke();
    if (!review) return;
    for (const pin of pins) {
      if (!selected.has(pin.code)) continue;
      const {x,y} = projectPoint(pin,rect);
      ctx.beginPath();
      ctx.arc(x,y,6,0,Math.PI*2);
      ctx.fillStyle = '#c52d20';
      ctx.fill();
      ctx.strokeStyle = 'white';
      ctx.stroke();
    }
  }
  start.onclick = () => {
    points.length = 0;
    selected.clear();
    list.replaceChildren();
    drawing = true;
    review = false;
    canvas.style.pointerEvents = 'auto';
    controls();
  };
  undo.onclick = () => { points.pop(); controls(); };
  canvas.onclick = e => {
    if (review || points.length >= 300) return;
    const rect = bounds();
    const x = e.clientX-rect.left, y = e.clientY-rect.top;
    if (x<0 || y<0 || x>=rect.width || y>=rect.height ||
        document.elementsFromPoint(e.clientX,e.clientY).some(el=>el.closest('aside'))) return;
    const p = viewer.screentosphere(x,y);
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) points.push({ath:p.x,atv:p.y});
    controls();
  };
  function reviewRegion(checked) {
    paint();
    const rect = bounds();
    review = true;
    for (const pin of pins) {
      const {x,y} = projectPoint(pin,rect);
      if (!ctx.isPointInPath(x,y,'evenodd')) continue;
      const row = document.createElement('label'), check = document.createElement('input');
      row.style.cssText = 'display:block;padding:4px;cursor:pointer';
      check.type = 'checkbox';
      check.checked = !checked || checked.has(pin.code);
      if (check.checked) selected.add(pin.code);
      check.onchange = () => {
        if (check.checked) selected.add(pin.code);
        else selected.delete(pin.code);
        controls();
      };
      row.append(check,' '+pin.code);
      list.append(row);
    }
    controls();
  }
  close.onclick = () => reviewRegion();
  if (previous) {
    start.click();
    points.push(...previous.points);
    reviewRegion(new Set(previous.codes));
    hint.textContent = warning;
  } else controls();
  return new Promise(resolve => {
    function finish(result) {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown',escape,true);
      canvas.remove();
      box.remove();
      resolve(result);
    }
    function escape(e) { if (e.key === 'Escape') finish(null); }
    window.addEventListener('keydown',escape,true);
    cancel.onclick = () => finish(null);
    apply.onclick = () => finish({points,codes:[...selected]});
    function render() {
      if (!viewer.isConnected || String(viewer.get('xml.scene')).toLowerCase() !== scene) return finish(null);
      if (drawing) paint();
      frame = requestAnimationFrame(render);
    }
    render();
  });
}
