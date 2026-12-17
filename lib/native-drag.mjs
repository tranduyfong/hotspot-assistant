// Serialized into the native VHUB page. No fetch or VHUB write calls: drops
// are acknowledged by the active demo and persist only the local mapping profile.
export function installNativeDrag({signal,token,scene,units}) {
  window.__vhubMappingDragEditor?.dispose();
  const k=document.getElementById('krpanoSWFObject'),abort=new AbortController(),options={capture:true,signal:abort.signal};
  const byCode=new Map(units.map((u,i)=>[u.code,{...u,name:`vhub_mapping_preview_unit_${i}`} ]));
  let drag=null,saving=false,enabled=true,pending=null,sequence=0;
  const sprites=new Set();
  const toolbar=document.createElement('div');toolbar.id='vhub-mapping-drag-toolbar';
  const label=document.createElement('label'),toggle=document.createElement('input');toggle.type='checkbox';toggle.checked=true;
  label.append(toggle,document.createTextNode(' Kéo từng tag'));
  const undo=document.createElement('button'),redo=document.createElement('button'),status=document.createElement('span');
  undo.textContent='Hoàn tác kéo';redo.textContent='Làm lại';undo.disabled=redo.disabled=true;
  status.textContent='Kéo tag để chỉnh riêng. Lưu trên máy; Đồng bộ trong tool để ghi VHUB.';
  toolbar.append(label,undo,redo,status);document.body.append(toolbar);
  function decorate(unit){
    const sprite=k.get(`hotspot[${unit.name}].sprite`);
    if(!sprite?.dataset)return null;
    sprite.dataset.vhubPreviewCode=unit.code;sprite.classList.add('vhub-demo-drag-sprite');sprite.classList.toggle('is-editable',enabled&&toggle.checked);sprites.add(sprite);return sprite;
  }
  for(const unit of byCode.values())decorate(unit);
  const setPosition=(u,p)=>{for(const name of [u.name,u.name+'_tip']){k.set(`hotspot[${name}].ath`,p.ath);k.set(`hotspot[${name}].atv`,p.atv);}u.ath=p.ath;u.atv=p.atv;};
  const rect=()=>{const r=k.getBoundingClientRect();return r.width&&r.height?r:document.getElementById('lockcan-pano').getBoundingClientRect();};
  const coordinates=e=>{const r=rect();return{x:(e.clientX-r.left)*(k.get('stagewidth')||r.width)/r.width,y:(e.clientY-r.top)*(k.get('stageheight')||r.height)/r.height,inside:e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom};};
  const validScene=()=>String(k.get('xml.scene'))===scene&&k.get('image.type')!=='flat';
  function restore(){
    if(!drag)return;
    k.set('control.usercontrol',drag.control);k.set('autorotate.enabled',drag.autorotate);
    drag.hit.classList.remove('is-dragging');
    try{drag.hit.releasePointerCapture(drag.pointerId);}catch{}
  }
  function cancel(){if(!drag)return;setPosition(drag.unit,drag.before);restore();drag=null;}
  async function commit(body,rollback){
    saving=true;status.textContent='Đang lưu vị trí trên máy…';
    try{
      const r=await new Promise((resolve,reject)=>{
        const id=++sequence;
        const timer=setTimeout(()=>{
          if(pending?.id!==id||pending.claimed)return;
          pending=null;reject(new Error('Tool chưa nhận được thao tác. Kiểm tra kết nối rồi kéo lại.'));
        },10000);
        pending={id,body,resolve,reject,claimed:false,timer};
        console.debug(signal);
      });
      if(abort.signal.aborted)return;
      const unit=byCode.get(r.code);if(unit)setPosition(unit,r.position);
      undo.disabled=!r.canUndo;redo.disabled=!r.canRedo;
      status.textContent=`Đã lưu ${r.code} trên máy · ${r.count} căn chỉnh tay. Bấm Đồng bộ trong tool để ghi VHUB.`;
    }catch(error){if(!abort.signal.aborted){rollback?.();status.textContent=error.message||'Chưa lưu được; vị trí cũ đã được giữ lại.';}}
    finally{saving=false;}
  }
  document.addEventListener('pointerdown',e=>{
    let hit=e.target.closest?.('[data-vhub-preview-code]'),unit=hit&&byCode.get(hit.dataset.vhubPreviewCode);
    // krpano textfield children can have pointer-events:none. In that case
    // the native sprite, rather than the HTML price span, receives the event.
    if(!unit){unit=[...byCode.values()].find(u=>k.get(`hotspot[${u.name}].sprite`)?.contains?.(e.target));if(unit)hit=decorate(unit);}
    if(!unit||!enabled||!toggle.checked||saving||drag||e.button!==0||!validScene())return;
    const mouse=coordinates(e),anchor=k.spheretoscreen(unit.ath,unit.atv);
    if(!mouse.inside||![anchor?.x,anchor?.y].every(Number.isFinite))return;
    e.preventDefault();e.stopImmediatePropagation();
    drag={hit,unit,pointerId:e.pointerId,before:{ath:unit.ath,atv:unit.atv},dx:mouse.x-anchor.x,dy:mouse.y-anchor.y,startX:e.clientX,startY:e.clientY,moved:false,control:k.get('control.usercontrol')??'all',autorotate:k.get('autorotate.enabled')??false};
    k.set('control.usercontrol','off');k.set('autorotate.enabled',false);
    hit.classList.add('is-dragging');try{hit.setPointerCapture(e.pointerId);}catch{}
  },options);
  window.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.pointerId)return;
    if(!validScene()){cancel();return;}
    e.preventDefault();e.stopImmediatePropagation();
    const mouse=coordinates(e);if(!mouse.inside)return;
    if(Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<3&&!drag.moved)return;
    const p=k.screentosphere(mouse.x-drag.dx,mouse.y-drag.dy);
    if(![p?.x,p?.y].every(Number.isFinite)||Math.abs(p.y)>90)return;
    drag.moved=true;setPosition(drag.unit,{ath:((p.x+180)%360+360)%360-180,atv:p.y});
  },options);
  window.addEventListener('pointerup',e=>{
    if(!drag||e.pointerId!==drag.pointerId)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(!validScene()||!coordinates(e).inside){cancel();return;}
    const saved=drag;restore();drag=null;
    if(saved.moved)void commit({kind:'move',code:saved.unit.code,position:{ath:saved.unit.ath,atv:saved.unit.atv}},()=>setPosition(saved.unit,saved.before));
  },options);
  window.addEventListener('pointercancel',cancel,options);
  document.addEventListener('click',e=>{const hit=e.target.closest?.('[data-vhub-preview-code]');if(hit&&byCode.has(hit.dataset.vhubPreviewCode)){e.preventDefault();e.stopImmediatePropagation();}},options);
  window.addEventListener('blur',cancel,{signal:abort.signal});
  window.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.preventDefault();cancel();}},{capture:true,signal:abort.signal});
  toggle.onchange=()=>{if(!toggle.checked)cancel();for(const sprite of sprites)sprite.classList.toggle('is-editable',toggle.checked&&enabled);};
  undo.onclick=()=>{if(!saving&&enabled)void commit({kind:'undo'});};
  redo.onclick=()=>{if(!saving&&enabled)void commit({kind:'redo'});};
  window.__vhubMappingDragEditor={
    take(session){
      if(session!==token||!pending||pending.claimed)return null;
      clearTimeout(pending.timer);
      pending.claimed=true;
      return {id:pending.id,body:pending.body};
    },
    settle(reply){
      if(reply.token!==token||!pending||reply.id!==pending.id)return;
      const operation=pending;pending=null;
      if(reply.error)operation.reject(new Error(reply.error));else operation.resolve(reply.result);
    },
    disable(){cancel();enabled=false;for(const sprite of sprites)sprite.classList.remove('is-editable');toggle.disabled=true;undo.disabled=redo.disabled=true;status.textContent='Căn chỉnh trong tool đã đổi. Demo lại để tiếp tục kéo tag.';},
    dispose(){cancel();abort.abort();if(pending){clearTimeout(pending.timer);pending.reject(new Error('Phiên demo đã đóng.'));pending=null;}for(const sprite of sprites){delete sprite.dataset.vhubPreviewCode;sprite.classList.remove('vhub-demo-drag-sprite','is-editable');}toolbar.remove();delete window.__vhubMappingDragEditor;},
  };
}
