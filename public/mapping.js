import {defaults,fitMapping,mapPolygons,mapPoint,mapUnit,inHull,adjustedSource,diagnostics,validatePolygon,imageProjection,projectToImage} from './mapping-core.mjs';
import {PROJECTS} from './projects.mjs';
const $=id=>document.getElementById(id),key=document.querySelector('meta[name="tool-key"]').content;
const ns='http://www.w3.org/2000/svg',uid=()=>crypto.randomUUID();
let connection,profile,model,result,snapshot,patchURL,viewBox,overviewURL,pending,drawing=[],selected=null,busy=false,revision=0,previewRevision=-1;
let undo=[],redo=[],fineTimer,sourceDrag,screenErrors=[],imageURLs=new Map(),panoMarkers=[],cameraProjection=null,liveFrame=null;
let nativePull=null;
const message=(text,error=false)=>{$('message').textContent=text;$('message').className=error?'error':busy?'busy':'';};
function publishMessage({saved=[],skipped=[]}) {
  message(`Đã xác minh ${saved.length} căn. Bỏ qua ${skipped.length} căn.`);
  const root=$('message'),groups=new Map();
  for(const item of skipped)groups.set(item.reason,(groups.get(item.reason)||0)+1);
  if(groups.size){
    const reasons=document.createElement('div');reasons.className='publish-reasons';
    for(const [reason,count]of groups){const item=document.createElement('span');item.textContent=`${count} căn: ${reason}`;reasons.append(item);}
    root.append(reasons);
  }
  if(!saved.length&&!skipped.length)return;
  const details=document.createElement('details'),summary=document.createElement('summary');
  details.className='publish-details';details.setAttribute('aria-live','off');
  summary.textContent=`Xem chi tiết ${saved.length+skipped.length} căn`;
  details.append(summary);root.append(details);
  // Large batches only build the table when the operator opens the details.
  details.addEventListener('toggle',()=>{
    if(!details.open||details.childElementCount>1)return;
    const viewport=document.createElement('div'),table=document.createElement('table');
    viewport.className='publish-rows';viewport.tabIndex=0;viewport.setAttribute('aria-label','Chi tiết kết quả đồng bộ');
    const head=table.createTHead().insertRow();
    for(const title of ['Mã căn','Kết quả']){const th=document.createElement('th');th.scope='col';th.textContent=title;head.append(th);}
    const body=table.createTBody();
    for(const item of [...saved.map(code=>({code,reason:'Đã xác minh'})),...skipped]){
      const row=body.insertRow();row.insertCell().textContent=item.code;row.insertCell().textContent=item.reason;
    }
    viewport.append(table);details.append(viewport);
  });
}
async function api(action,body={}){const r=await fetch('/api/mapping/'+action,{method:'POST',headers:{'X-Tool-Key':key,'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await r.json();if(!r.ok)throw new Error(value.error);return value;}
async function task(fn){if(busy)return;busy=true;renderButtons();try{await syncNativeMoves();await fn();}catch(e){message(e.message,true);}finally{busy=false;renderButtons();$('message').classList.remove('busy');}}
async function imageURL(id){if(imageURLs.has(id))return imageURLs.get(id);const r=await fetch('/api/mapping-image/'+id,{headers:{'X-Tool-Key':key}});if(!r.ok)throw new Error('Không tải được ảnh; kết nối lại.');const url=URL.createObjectURL(await r.blob());imageURLs.set(id,url);if(imageURLs.size>12){const keep=new Set([profile?.patch?.imageId,connection?.overview?.imageId,snapshot?.imageId,id]);const old=[...imageURLs.keys()].find(v=>!keep.has(v));if(old){URL.revokeObjectURL(imageURLs.get(old));imageURLs.delete(old);}}return url;}
function checkpoint(){if(!profile)return;const value=JSON.stringify(profile);if(undo.at(-1)!==value)undo.push(value);if(undo.length>50)undo.shift();redo=[];}
function changed(refit=false,keepNative=false){if(!keepNative&&profile?.nativeEdits)void api('disable-native',{token:profile.nativeEdits.token}).catch(()=>{});revision++;previewRevision=-1;result=null;screenErrors=[];if(refit){model=null;if(profile?.workflow==='units'&&profile.placement!=='manual'&&profile.controls.filter(c=>c.enabled!==false&&c.role==='fit').length>=4){try{model=fitMapping(profile.controls,profile.threshold);}catch(e){message(e.message,true);}}}render();if(profile?.workflow==='units'&&model&&$('live').checked)updateLocalPreview();}
async function syncNativeMoves(){
  if(!profile?.nativeEdits)return;
  if(nativePull)return nativePull;
  nativePull=(async()=>{
    const id=profile.id;
    let response;
    for(let attempt=0;attempt<40;attempt++){
      response=await api('native-moves',{profileId:id,...profile.nativeEdits});
      if(!response.busy)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(response.busy)throw Error('Đang lưu vị trí kéo trên VHUB. Chờ một chút rồi thử lại.');
    if(profile?.id!==id||!response.active||response.revision<=profile.nativeEdits.revision)return;
    checkpoint();
    const positions=new Map(response.units.map(u=>[u.code,u.manual360]));
    for(const unit of profile.units){if(!positions.has(unit.code))continue;const position=positions.get(unit.code);if(position)unit.manual360=position;else delete unit.manual360;}
    profile.nativeEdits={token:response.token,revision:response.revision};
    changed(false,true);updateLocalPreview();
    message(`Đã cập nhật ${response.lastCode} vừa kéo trên VHUB. Vị trí đã lưu trên máy.`);
  })().finally(()=>{nativePull=null;});
  return nativePull;
}

function fresh(){const t=connection.target;return{version:1,id:uid(),name:$('name').value||'Vùng mới',projectId:connection.projectId,mapId:connection.map.id,scene:t.scene,sceneFingerprint:t.fingerprint,controls:[],polygons:[],workflow:'units',selection:[],units:[],fine:defaults(),opacity:.24,threshold:.3,patch:null};}
function svg(tag,attrs={},text){const e=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([k,v])=>e.setAttribute(k,v));if(text!==undefined)e.textContent=text;return e;}
function renderButtons(){
  document.querySelectorAll('button').forEach(b=>b.disabled=busy||(!connection&&!['connect'].includes(b.id)));
  document.querySelectorAll('input,select').forEach(e=>e.disabled=busy);
  $('undo').disabled=busy||!undo.length;$('redo').disabled=busy||!redo.length;$('connect').disabled=busy||!PROJECTS[$('project').value]?.flatScene;
  $('project-note').hidden=Boolean(PROJECTS[$('project').value]?.flatScene);
  $('project-360').href=PROJECTS[$('project').value]?.panoramaUrl||'https://vhub.com.vn/';
  $('reset-unit-positions').disabled=busy||!profile?.units?.some(u=>u.manual360);
  let reason='';
  if(busy)reason='Đang xử lý thao tác hiện tại.';
  else if(!connection)reason='Kết nối dự án trước khi đồng bộ.';
  else if(profile?.workflow==='units'){
    if(!profile.units?.some(u=>u.enabled))reason='Lấy cụm tag và chọn các căn cần đồng bộ.';
    else if(previewRevision!==revision||!result?.units?.length)reason='Bấm Ốp thử hoặc Demo để xem vị trí cụm tag hiện tại.';
    else if(result.units.some(u=>u.conflict))reason='Có tag nguồn mâu thuẫn vị trí; kiểm tra hoặc bỏ chọn tag đó.';
  }else if(previewRevision!==revision||!result?.polygons.length||result.polygons.some(p=>p.extrapolated)||result.diagnostics.check.count<3||result.diagnostics.check.invalid||result.diagnostics.check.max>profile.threshold)reason='Profile polygon cũ cần xem trước, các đỉnh trong vùng mốc và 3 mốc kiểm tra đạt ngưỡng.';
  $('publish').disabled=!!reason;$('publish').title=reason;
  const outside=result?.units?.filter(u=>u.extrapolated).length||0;
  $('sync-status').textContent=reason||`${result?.units?.length||result?.polygons.length||0} tag sẵn sàng đồng bộ theo vị trí đã xem trước.${outside?` Có ${outside} tag ngoài vùng mốc; đối chiếu lại trên Demo trước khi bấm.`:''}`;
}

function render(){
  if(!result)$('pano-unit-marks').replaceChildren();
  renderButtons();if(!profile)return;$('import').closest('label').hidden=profile.workflow==='units';$('export-source').hidden=profile.workflow==='units';$('code').closest('label').hidden=profile.workflow==='units';
  $('fit').hidden=false;$('new-role').closest('.row').hidden=false;$('controls').closest('section').hidden=profile.workflow==='units'&&profile.placement==='manual';$('name').value=profile.name;$('threshold').value=profile.threshold;$('opacity').value=profile.opacity??.24;
  for(const k of Object.keys(defaults())){$('fine-'+k).value=profile.fine[k];$('range-'+k).value=profile.fine[k];}
  $('context').textContent=`${profile.scene} · ${profile.placement==='manual'?'cụm tag':profile.controls.length+' mốc'} · ${profile.workflow==='units'?(profile.units||[]).length:profile.polygons.length} ${profile.workflow==='units'?'căn':'polygon'}`;
  renderSource();renderControls();if(profile.workflow==='units')renderUnits();else renderPolygons();renderPanoMarkers();renderUnitDots();
  if(profile.workflow==='units'&&profile.placement==='manual')$('quality').textContent='Đặt cụm tag bằng cách bấm trên ảnh 360. Dịch, xoay và chỉnh tỷ lệ để căn cả cụm.';
  else if(model){const d=diagnostics(profile.controls,model,profile.fine);$('quality').textContent=`Mốc tính: ${d.fit.count}, RMS ${fmt(d.fit.rms)}°. Mốc kiểm tra: ${d.check.count}, RMS ${fmt(d.check.rms)}°, lớn nhất ${fmt(d.check.max)}°. ${d.check.invalid?`${d.check.invalid} mốc kiểm tra không chiếu được; sửa hoặc tắt mốc đó.`:''} ${d.check.count<3?(profile.workflow==='units'?'Mốc kiểm tra là tùy chọn để đánh giá thêm; có thể đồng bộ sau khi xem trước.':`Thêm ${3-d.check.count} mốc kiểm tra trước khi lưu polygon.`):''} ${previewRevision!==revision?'Bấm “Xem trước trên VHUB” để cập nhật lớp phủ.':''}`;}
  else if(profile.workflow==='units')$('quality').textContent='Lấy cụm tag từ 2D rồi bấm trên ảnh 360 để đặt.';
  else $('quality').textContent='Chưa hiệu chuẩn. Nên có 8–12 mốc tính và ít nhất 3 mốc kiểm tra.';
  renderButtons();
  $('source-hint').textContent=pending?`Đã chọn mốc trên 2D. Bấm cùng vị trí trên ảnh 360 để ghép cặp số ${pending.id?profile.controls.findIndex(c=>c.id===pending.id)+1:profile.controls.length+1}.`:profile.workflow==='units'&&$('mode').value==='control'?'Chấm một điểm trên 2D rồi điểm tương ứng trên 360. Từ 4 cặp mốc không thẳng hàng, cụm tag tự khớp theo các mốc.':profile.workflow==='units'?'Khoanh các tag muốn lấy rồi khép vùng chọn. Có thể chấm các cặp mốc để tự khớp cụm lên 360.':drawing.length?`Đang vẽ ${drawing.length} đỉnh. Bấm “Khép polygon” để hoàn tất.`:'Chấm mốc trên 2D rồi chọn điểm tương ứng trên 360.';
}
const fmt=v=>Number.isFinite(v)?v.toFixed(3):'—';
function renderUnitSource(root,scale){
  if(profile.workflow!=='units')return;
  if(profile.selection?.length)root.append(svg('polygon',{points:profile.selection.map(p=>`${p.x},${p.y}`).join(' '),fill:'#2172d3','fill-opacity':.08,stroke:'#2172d3','stroke-width':2*scale,'stroke-dasharray':`${6*scale} ${4*scale}`}));
  const selected=new Set((profile.units||[]).filter(u=>u.enabled).map(u=>u.code));
  for(const u of connection.tags||[]){if(u.x<viewBox.x||u.y<viewBox.y||u.x>viewBox.x+viewBox.w||u.y>viewBox.y+viewBox.h)continue;const dot=svg('circle',{cx:u.x,cy:u.y,r:4*scale,fill:selected.has(u.code)?'#047857':'#b7791f',stroke:'white','stroke-width':scale,'aria-label':u.code,class:'unit-dot'});dot.append(svg('title',{},u.code));root.append(dot);}

}
function renderUnits(){
  const root=$('polygons');root.replaceChildren();const units=profile.units||[];
  const manual=units.filter(u=>u.manual360).length;
  $('polygon-count').textContent=`${units.filter(u=>u.enabled).length}/${units.length} căn được chọn · ${manual?manual+' căn đã chỉnh tay':'dịch/xoay chung cả nhóm'}`;
  for(const u of units){const row=document.createElement('label');row.className='polygon-row';const check=document.createElement('input');check.type='checkbox';check.checked=u.enabled;check.onchange=()=>{checkpoint();u.enabled=check.checked;changed();};const label=document.createElement('span');label.textContent=`${u.code} · ${u.source}${u.manual360?' · đã chỉnh tay':''}${u.conflict?' · cần kiểm tra vị trí':''}`;row.append(check,label);if(u.manual360){const reset=document.createElement('button');reset.textContent='Về nhóm';reset.title='Bỏ vị trí chỉnh tay của '+u.code;reset.onclick=e=>{e.preventDefault();void task(async()=>{checkpoint();delete u.manual360;changed();updateLocalPreview();await api('save-profile',{profile});message('Đã trả '+u.code+' về vị trí theo nhóm.');});};row.append(reset);}root.append(row);}
}
$('extract-units').onclick=()=>task(async()=>{
  if(!profile?.selection?.length)throw Error('Khoanh vùng các tag trên 2D rồi khép vùng chọn.');
  const r=await api('select-units',{profile});checkpoint();profile.units=r.units;if(profile.placement==='manual'||!profile.controls.length){profile.controls=[];profile.placement='manual';}pending=null;changed(true);
  message(`Đã lấy ${r.units.length} tag. Bấm vào ảnh 360 để đặt nguyên cụm tag.`);
});
async function placeGroupAt(e){
  if(!profile.units?.some(u=>u.enabled))throw Error('Lấy cụm tag từ vùng chọn 2D trước.');
  const rect=$('pano').getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*snapshot.width,y=(e.clientY-rect.top)/rect.height*snapshot.height;
  const response=await api('place-group',{profile,token:snapshot.token,x,y});checkpoint();profile=response.profile;changed(true);
  model=fitMapping(profile.controls,profile.threshold);await refreshMarkers();updateLocalPreview();const mapped=result;
  message(`Đã đặt ${mapped.units.length} tag lên 360. Dịch, xoay, chỉnh tỷ lệ để căn cả cụm. Bấm chỗ khác trên 360 để đặt lại cụm.`);
}

function renderSource(){
  const root=$('source');root.replaceChildren();if(!profile.patch||!patchURL)return;
  const p=profile.patch;viewBox??={x:0,y:0,w:connection.map.width,h:connection.map.height};profile.sourceView={...viewBox};root.setAttribute('viewBox',`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`);
  if(overviewURL)root.append(svg('image',{href:overviewURL,x:0,y:0,width:connection.map.width,height:connection.map.height}));
  root.append(svg('image',{href:patchURL,x:p.left,y:p.top,width:p.width,height:p.height}));
  const scale=viewBox.w/(root.clientWidth||800),r=5*scale;
  for(const poly of profile.workflow==='units'?[]:profile.polygons){const outside=result?.polygons.find(p=>p.id===poly.id)?.extrapolated;root.append(svg('polygon',{points:poly.points.map(v=>`${v.x},${v.y}`).join(' '),fill:outside?'#f59e0b':'#10b981','fill-opacity':.18,stroke:poly.id===selected?'#1372d3':outside?'#c07b0e':'#237653','stroke-width':2*scale,'data-polygon':poly.id,class:'parcel'}));const c=poly.points[0];root.append(svg('text',{x:c.x,y:c.y-8*scale,'font-size':12*scale,fill:'#102b1e',stroke:'#fff','stroke-width':2*scale,'paint-order':'stroke'},poly.code));if(selected===poly.id)poly.points.forEach((v,i)=>root.append(svg('circle',{cx:v.x,cy:v.y,r,fill:'#fff',stroke:'#1372d3','stroke-width':2*scale,class:'vertex','data-vertex':i,'data-polygon':poly.id})));}
  (profile.placement==='manual'?[]:profile.controls).forEach((c,i)=>{root.append(svg('circle',{cx:c.x,cy:c.y,r:r*1.2,fill:c.enabled===false?'#999':c.role==='check'?'#be6a12':'#2161b3',stroke:'#fff','stroke-width':scale,class:'control','data-control':c.id}));root.append(svg('text',{x:c.x+8*scale,y:c.y-8*scale,'font-size':13*scale,fill:'#17488b',stroke:'#fff','stroke-width':2*scale,'paint-order':'stroke'},String(i+1)));});
  renderUnitSource(root,scale);
  if(drawing.length)root.append(svg('polyline',{points:drawing.map(v=>`${v.x},${v.y}`).join(' '),fill:'none',stroke:'#1372d3','stroke-width':2*scale}));
  if(pending)root.append(svg('circle',{cx:pending.x,cy:pending.y,r:r*1.8,fill:'none',stroke:'#ef751b','stroke-width':2*scale}));
}
function renderControls(){const tbody=$('controls');tbody.replaceChildren();const d=model?diagnostics(profile.controls,model,profile.fine):null;profile.controls.forEach((c,i)=>{const tr=document.createElement('tr');if(c.enabled===false)tr.className='disabled-row';const td=(text)=>{const e=document.createElement('td');e.textContent=text;tr.append(e);return e;};td(String(i+1));const sel=document.createElement('select');sel.setAttribute('aria-label',`Vai trò mốc ${i+1}`);for(const [v,t]of[['fit','Tính'],['check','Kiểm tra']]){const o=new Option(t,v);sel.add(o);}sel.value=c.role;sel.onchange=()=>{checkpoint();c.role=sel.value;changed(true);};td('').append(sel);const row=d?.rows[i];const cell=td(fmt(row?.error)+(row&&c.role==='fit'&&!row.inlier?' (loại)':''));if(row&&!row.inlier&&c.role==='fit')cell.className='outlier';td(fmt(screenErrors[i]));const actions=td('');for(const [text,fn]of[['Ghép lại',()=>{pending={x:c.x,y:c.y,id:c.id};render();}], [c.enabled===false?'Bật':'Tắt',()=>{checkpoint();c.enabled=c.enabled===false;changed(true);}],['×',()=>{checkpoint();profile.controls=profile.controls.filter(p=>p.id!==c.id);changed(true);}]]){const b=document.createElement('button');b.textContent=text;b.disabled=busy;b.onclick=fn;actions.append(b);}tbody.append(tr);});}
function renderPolygons(){const root=$('polygons');root.replaceChildren();$('polygon-count').textContent=`${profile.polygons.length} căn · áp dụng căn chỉnh cho cả vùng`;for(const p of profile.polygons){const row=document.createElement('div');row.className='polygon-row'+(p.id===selected?' selected':'');const label=document.createElement('span');label.textContent=p.code+` · ${p.points.length} đỉnh`+(result?.polygons.find(v=>v.id===p.id)?.extrapolated?' · ngoài vùng mốc':'');const edit=document.createElement('button');edit.textContent='Sửa';edit.onclick=()=>{selected=p.id;$('mode').value='edit';render();};const remove=document.createElement('button');remove.textContent='×';remove.onclick=()=>{checkpoint();profile.polygons=profile.polygons.filter(v=>v.id!==p.id);changed();};row.append(label,edit,remove);root.append(row);}}
function sourcePoint(e){const p=$('source').createSVGPoint();p.x=e.clientX;p.y=e.clientY;const v=p.matrixTransform($('source').getScreenCTM().inverse());return{x:v.x,y:v.y};}
function validSource(p){return p.x>=0&&p.y>=0&&p.x<connection.map.width&&p.y<connection.map.height;}

$('source').addEventListener('pointerdown',e=>{if(!profile?.patch||busy)return;const pos=sourcePoint(e);if(e.altKey||e.button===1){sourceDrag={pan:true,start:pos,view:{...viewBox}};e.preventDefault();$('source').setPointerCapture(e.pointerId);return;}
  if(e.button!==0)return;
  const {control,vertex,polygon}=e.target.dataset;
  if($('mode').value==='edit'&&(control||vertex!==undefined)){checkpoint();sourceDrag={control,vertex,polygon};$('source').setPointerCapture(e.pointerId);return;}
  if($('mode').value==='edit'){selected=polygon||null;render();return;}
  if(!validSource(pos))return;
  if($('mode').value==='control'){if(profile.workflow==='units'&&profile.placement==='manual'){checkpoint();profile.controls=[];profile.placement='calibrated';profile.fine=defaults();changed(true);}pending={...pos,role:$('new-role').value};}else drawing.push(pos);renderSource();render();
});
$('source').addEventListener('pointermove',e=>{if(!sourceDrag)return;const pos=sourcePoint(e);if(sourceDrag.pan){viewBox.x+=sourceDrag.start.x-pos.x;viewBox.y+=sourceDrag.start.y-pos.y;renderSource();return;}if(!validSource(pos))return;if(sourceDrag.control)Object.assign(profile.controls.find(c=>c.id===sourceDrag.control),pos);else Object.assign(profile.polygons.find(p=>p.id===sourceDrag.polygon).points[Number(sourceDrag.vertex)],pos);renderSource();});
$('source').addEventListener('pointerup',()=>{if(!sourceDrag)return;const refit=!!sourceDrag.control,pan=sourceDrag.pan;sourceDrag=null;if(!pan)changed(refit);});
function zoom(f,at){if(!viewBox)return;const p=at||{x:viewBox.x+viewBox.w/2,y:viewBox.y+viewBox.h/2};if(viewBox.w*f<80||viewBox.w*f>connection.map.width*2)return;viewBox={x:p.x+(viewBox.x-p.x)*f,y:p.y+(viewBox.y-p.y)*f,w:viewBox.w*f,h:viewBox.h*f};renderSource();}
$('source').addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY>0?1.12:1/1.12,sourcePoint(e));},{passive:false});
$('source-in').onclick=()=>zoom(.8);$('source-out').onclick=()=>zoom(1.25);$('source-fit').onclick=()=>{viewBox=null;renderSource();};
$('source-expand').onclick=()=>{const expanded=$('source-pane').classList.toggle('source-expanded');$('source-expand').textContent=expanded?'Thu gọn':'Phóng rộng';renderSource();};
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('source-pane').classList.contains('source-expanded'))$('source-expand').click();});
$('source-detail').onclick=()=>task(async()=>{
  if(!viewBox)return;
  const rect=$('source').getBoundingClientRect(),a=sourcePoint({clientX:rect.left+1,clientY:rect.top+1}),b=sourcePoint({clientX:rect.right-1,clientY:rect.bottom-1});
  const left=Math.max(0,a.x),top=Math.max(0,a.y),right=Math.min(connection.map.width,b.x),bottom=Math.min(connection.map.height,b.y);
  if(right<=left||bottom<=top)throw Error('Di chuyển khung nhìn vào bản đồ rồi tải nét.');
  message('Đang tải ảnh nét đúng vùng bạn đang xem…');
  const patch=await api('viewport-patch',{bounds:{left,top,width:right-left,height:bottom-top}});
  const url=await imageURL(patch.imageId);profile.patch=patch;patchURL=url;
  renderSource();message('Đã tải nét vùng đang xem, giữ nguyên vị trí và mức zoom. Zoom thêm tại vị trí cần chọn rồi tải nét để đọc chi tiết hơn.');
});
$('finish').onclick=()=>{if(!profile)return;if($('mode').value==='region'){try{validatePolygon(drawing);checkpoint();profile.workflow='units';profile.selection=drawing;profile.units=[];drawing=[];changed();message('');}catch(e){message(e.message,true);}return;}try{validatePolygon(drawing);const code=$('code').value.trim().toUpperCase();if(!/^[A-ZĐ][A-ZĐ0-9.]*-\d+[A-ZĐ]?$/.test(code))throw new Error('Nhập mã căn hợp lệ trước khi khép polygon.');if(profile.polygons.some(p=>p.code===code))throw new Error('Mã căn đã có polygon trong vùng.');checkpoint();const p={id:uid(),code,points:drawing};profile.polygons.push(p);selected=p.id;drawing=[];changed();message(`Đã tạo polygon ${code}.`);}catch(e){message(e.message,true);}};
$('cancel-draw').onclick=()=>{drawing=[];pending=null;render();};
function renderPanoMarkers(){const root=$('pano-marks');root.replaceChildren();if(!snapshot||!profile||profile.placement==='manual')return;root.setAttribute('viewBox',`0 0 ${snapshot.width} ${snapshot.height}`);const size=snapshot.width/Math.max(1,$('pano-wrap').clientWidth);panoMarkers.forEach((p,i)=>{const c=profile.controls.find(c=>c.id===p?.id);if(!p||!c)return;root.append(svg('circle',{cx:p.x,cy:p.y,r:7*size,fill:c.enabled===false?'#999':c.role==='check'?'#be6a12':'#2161b3',stroke:'white','stroke-width':1.5*size}));root.append(svg('text',{x:p.x+10*size,y:p.y-10*size,fill:'white',stroke:'#163932','stroke-width':3*size,'paint-order':'stroke','font-size':14*size},String(profile.controls.indexOf(c)+1)));});}
async function refreshMarkers(){panoMarkers=[];if(profile?.controls.length&&cameraProjection&&snapshot.target.scene===profile.scene&&snapshot.target.fingerprint===profile.sceneFingerprint)panoMarkers=profile.controls.map(c=>{const p=projectToImage(c,cameraProjection);return p?{...p,id:c.id}:null;});renderPanoMarkers();}

async function setCapture(c){snapshot=c;cameraProjection=c.cameraControls?imageProjection(c.cameraControls):null;connection.target=c.target;$('pano').src=await imageURL(c.imageId);$('pano').hidden=false;$('pano-empty').hidden=true;$('scenes').value=c.target.scene;await refreshMarkers();await renderUnitDots();}
function renderUnitDots(){
  const root=$('pano-unit-marks');root.replaceChildren();if(!snapshot||!cameraProjection||!result?.units?.length)return;
  root.setAttribute('viewBox',`0 0 ${snapshot.width} ${snapshot.height}`);
  const size=snapshot.width/Math.max(1,$('pano-wrap').clientWidth);
  for(const u of result.units){const p=projectToImage(u,cameraProjection);if(!p||p.x<0||p.y<0||p.x>snapshot.width||p.y>snapshot.height)continue;const dot=svg('circle',{cx:p.x,cy:p.y,r:5*size,fill:u.manual360?'#2563eb':u.extrapolated?'#b45309':'#047857',stroke:'white','stroke-width':1.3*size,'aria-label':u.code,class:'unit-dot'});dot.append(svg('title',{},u.code));dot.addEventListener('pointerdown',e=>startLocalUnitDrag(e,u,dot));dot.addEventListener('click',e=>{e.stopPropagation();if(pending)$('pano').onclick(e);});root.append(dot);}
}
function startLocalUnitDrag(event,unit,dot){
  if(busy||pending||!$('drag-units').checked||event.button!==0)return;
  event.preventDefault();event.stopPropagation();
  const capture=snapshot,controller=new AbortController(),opts={capture:true,signal:controller.signal},startRect=$('pano').getBoundingClientRect();let next=null;
  const dx=(event.clientX-startRect.left)/startRect.width*capture.width-Number(dot.getAttribute('cx')),dy=(event.clientY-startRect.top)/startRect.height*capture.height-Number(dot.getAttribute('cy'));
  const finish=cancel=>{controller.abort();try{dot.releasePointerCapture(event.pointerId);}catch{}if(cancel||!next){renderUnitDots();return;}void task(async()=>{if(snapshot!==capture)throw Error('Ảnh 360 đã đổi; hãy kéo lại.');checkpoint();const u=profile.units.find(u=>u.code===unit.code);u.manual360=next;changed();updateLocalPreview();await api('save-profile',{profile});message('Đã lưu vị trí chỉnh tay '+u.code+' trên máy.');});};
  try{dot.setPointerCapture(event.pointerId);}catch{}
  window.addEventListener('pointermove',e=>{if(e.pointerId!==event.pointerId)return;e.preventDefault();if(!next&&Math.hypot(e.clientX-event.clientX,e.clientY-event.clientY)<3)return;const r=$('pano').getBoundingClientRect(),x=(e.clientX-r.left)/r.width*capture.width-dx,y=(e.clientY-r.top)/r.height*capture.height-dy;if(x<0||y<0||x>=capture.width||y>=capture.height){next=null;return;}next=mapPoint({x,y},cameraProjection);dot.setAttribute('cx',x);dot.setAttribute('cy',y);},opts);
  window.addEventListener('pointerup',e=>{if(e.pointerId===event.pointerId){const r=$('pano').getBoundingClientRect();finish(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom);}},opts);
  window.addEventListener('pointercancel',()=>finish(true),opts);
  window.addEventListener('blur',()=>finish(true),{signal:controller.signal});
  window.addEventListener('keydown',e=>{if(e.key==='Escape')finish(true);},opts);
}
function updateLocalPreview(){
  if(!model||!profile||!cameraProjection||profile.workflow!=='units')return;
  try{
    result={model,polygons:[],units:(profile.units||[]).filter(u=>u.enabled).map(u=>({...u,...mapUnit(u,model,profile.fine),extrapolated:!u.manual360&&profile.placement!=='manual'&&!inHull(adjustedSource(u,model,profile.fine),model.hull)})),diagnostics:diagnostics(profile.controls,model,profile.fine)};
    screenErrors=profile.controls.map(c=>{try{const a=projectToImage(c,cameraProjection),b=projectToImage(mapPoint(c,model,profile.fine),cameraProjection);return a&&b?Math.hypot(a.x-b.x,a.y-b.y):null;}catch{return null;}});
    previewRevision=revision;render();renderUnitDots();
  }catch(e){message(e.message,true);}
}

$('pano').onclick=e=>task(async()=>{if(!pending&&profile.workflow==='units'&&$('mode').value!=='control'){await placeGroupAt(e);return;}if(!pending)throw new Error('Chấm một điểm trên ảnh 2D trước.');if(snapshot.target.scene!==profile.scene||snapshot.target.fingerprint!==profile.sceneFingerprint)throw new Error('Cảnh hiện tại khác profile. Mở đúng cảnh hoặc tạo vùng mới.');const rect=$('pano').getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*snapshot.width,y=(e.clientY-rect.top)/rect.height*snapshot.height;const point=await api('pick',{token:snapshot.token,x,y});checkpoint();if(pending.id)Object.assign(profile.controls.find(c=>c.id===pending.id),point);else profile.controls.push({id:uid(),x:pending.x,y:pending.y,...point,role:pending.role||'fit',enabled:true});pending=null;changed(true);await refreshMarkers();message('Đã ghép mốc. Tiếp tục chọn góc tương ứng khác.');});
async function loadPatch(center){const patch=await api('patch',{...center,radius:Number($('radius').value)});checkpoint();profile.patch=patch;patchURL=await imageURL(patch.imageId);viewBox={x:patch.left,y:patch.top,w:patch.width,h:patch.height};drawing=[];pending=null;changed();}
$('overview').onclick=e=>task(async()=>{
  const image=$('overview'),r=image.getBoundingClientRect();if(!image.naturalWidth||!image.naturalHeight)return;
  const scale=Math.min(r.width/image.naturalWidth,r.height/image.naturalHeight),width=image.naturalWidth*scale,height=image.naturalHeight*scale;
  const x=(e.clientX-r.left-(r.width-width)/2)/width,y=(e.clientY-r.top-(r.height-height)/2)/height;
  if(x<0||y<0||x>=1||y>=1)return;
  await loadPatch({x:x*connection.map.width,y:y*connection.map.height});message('Đã tải vùng ảnh gốc.');
});
$('connect').onclick=()=>task(async()=>{if(profile){await api('save-profile',{profile});message('Đã lưu vùng hiện tại. Đang kết nối…');}else message('Đang kết nối bản đồ nguồn và cảnh 360…');connection=await api('connect',{projectId:$('project').value});$('scenes').replaceChildren(...connection.scenes.map(s=>new Option(s.title,s.id)));$('scenes').value=connection.target.scene;$('codes').replaceChildren(...connection.codes.map(c=>new Option(c,c)));overviewURL=await imageURL(connection.overview.imageId);$('overview').src=overviewURL;$('overview').hidden=false;updateProfiles(connection.profiles);profile=fresh();model=null;result=null;undo=[];redo=[];await loadPatch(connection.projectId==='vinhomes-golden-city'?{x:6930,y:7190}:{x:connection.map.width/2,y:connection.map.height/2});viewBox=null;await setCapture(await api('capture'));render();message('Khoanh cụm tag trên 2D, khép vùng rồi bấm Lấy cụm tag.');});
$('capture').onclick=()=>task(async()=>{await setCapture(await api('capture'));message('Đã lấy ảnh 360 hiện tại.');});
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>task(async()=>{await setCapture(await api('view',{direction:b.dataset.view}));message('Đã cập nhật góc nhìn.');}));
$('change-scene').onclick=()=>task(async()=>{if(profile)await api('save-profile',{profile});await setCapture(await api('scene',{scene:$('scenes').value}));const patch=profile.patch;profile=fresh();profile.patch=patch;undo=[];redo=[];pending=null;drawing=[];model=null;changed();message('Đã lưu vùng trước và chuyển cảnh. Vùng mới cần bộ mốc riêng.');});
$('new').onclick=()=>task(async()=>{await api('save-profile',{profile});await api('clear');const patch=profile.patch;profile=fresh();profile.patch=patch;model=null;undo=[];redo=[];pending=null;drawing=[];changed();message('Đã lưu vùng trước và tạo vùng mới.');});
function updateProfiles(list){$('profiles').replaceChildren(new Option('Chọn profile…',''),...list.filter(p=>p.projectId===$('project').value).map(p=>new Option(`${p.name} · ${p.scene}`,p.id)));}
$('save').onclick=()=>task(async()=>{await api('save-profile',{profile});updateProfiles(await api('profiles'));message('Đã lưu profile trên máy.');});
$('load').onclick=()=>task(async()=>{const {profile:p}=await api('load',{id:$('profiles').value});if(p.projectId!==connection.projectId||p.mapId!==connection.map.id)throw new Error('Profile không thuộc bản đồ đang kết nối.');if(profile)await api('save-profile',{profile});await api('clear');await setCapture(await api('scene',{scene:p.scene}));if(p.sceneFingerprint!==snapshot.target.fingerprint)throw new Error('Ảnh cảnh đã thay đổi; cần hiệu chuẩn lại bằng vùng mới.');profile=p;profile.opacity??=.24;patchURL=p.patch?await imageURL(p.patch.imageId):null;viewBox=p.sourceView?{...p.sourceView}:null;pending=null;drawing=[];undo=[];redo=[];model=null;changed();try{model=fitMapping(profile.controls,profile.threshold);}catch{}await refreshMarkers();if(profile.workflow==='units')updateLocalPreview();render();message('Đã mở profile.');});
$('name').onchange=()=>{if(profile){checkpoint();profile.name=$('name').value;changed();}};
$('threshold').onchange=()=>{if(profile){checkpoint();profile.threshold=Number($('threshold').value);changed(true);}};
$('mode').onchange=()=>{pending=null;render();};
$('live').onchange=()=>{if($('live').checked)schedulePreview();};
$('fit').onclick=()=>{if(!profile)return;if(profile.workflow==='units'){try{model=fitMapping(profile.controls,profile.threshold);updateLocalPreview();}catch(e){message(e.message,true);}return;}try{model=fitMapping(profile.controls,profile.threshold);result={polygons:profile.workflow==='units'?[]:mapPolygons(profile.polygons,model,profile.fine),units:(profile.units||[]).filter(u=>u.enabled).map(u=>({...u,...mapPoint(u,model,profile.fine),extrapolated:profile.placement!=='manual'&&!inHull(adjustedSource(u,model,profile.fine),model.hull)})),diagnostics:diagnostics(profile.controls,model,profile.fine)};render();message('Đã tính phép chuyển. Xem trước để đối chiếu đường bao trên VHUB.');}catch(e){model=null;render();message(e.message,true);}};
async function preview(){if(busy)return;if(profile?.workflow==='units'){try{model=fitMapping(profile.controls,profile.threshold);updateLocalPreview();}catch(e){message(e.message,true);}return;}await task(async()=>{const rev=revision;message('Đang ốp nhóm căn lên 360…');const response=await api('preview',{profile});if(rev===revision){model=response.model;result=response;screenErrors=response.screenErrors;await setCapture(response.capture);previewRevision=revision;render();message(profile.workflow==='units'?`Đã ốp thử ${result.units.length} căn lên 360. Dịch X/Y hoặc xoay để căn chỉnh cả nhóm.`:`Đã xem trước ${result.polygons.length} polygon của profile cũ.`);}else schedulePreview();});}
function schedulePreview(){clearTimeout(fineTimer);if(!$('live').checked||!model)return;if(profile.workflow==='units'){if(liveFrame!==null)cancelAnimationFrame(liveFrame);liveFrame=requestAnimationFrame(()=>{liveFrame=null;updateLocalPreview();});}else fineTimer=setTimeout(()=>{if(busy)schedulePreview();else preview();},600);}

$('preview').onclick=preview;
$('preview-native').onclick=()=>task(async()=>{message('Đang đưa các tag giá lên trình xem VHUB…');const response=await api('preview',{profile});if(response.nativeEdits)profile.nativeEdits=response.nativeEdits;model=response.model;result=response;screenErrors=response.screenErrors;await setCapture(response.capture);previewRevision=revision;render();message(`Đã demo ${response.units.length} tag trên VHUB. Kéo từng tag để chỉnh riêng; thả chuột để lưu vị trí trên máy.`);await api('show-native');});
$('clear').onclick=()=>task(async()=>{await api('clear');previewRevision=-1;result=null;await setCapture(await api('capture'));render();message('Đã ẩn lớp xem trước.');});
const fineFields=[['offsetX','Dịch X (px)',-300,300,1],['offsetY','Dịch Y (px)',-300,300,1],['rotation','Xoay 2D (°)',-15,15,.1],['scale','Tỷ lệ',.7,1.3,.001],['yaw','Yaw (°)',-10,10,.05],['pitch','Pitch (°)',-10,10,.05],['roll','Roll (°)',-10,10,.05]];
for(const [k,label,min,max,step]of fineFields){const row=document.createElement('div');row.className='fine-row';const l=document.createElement('label');l.htmlFor='fine-'+k;l.textContent=label;const range=document.createElement('input');range.type='range';range.id='range-'+k;range.min=min;range.max=max;range.step=step;range.setAttribute('aria-label',label);const n=document.createElement('input');n.type='number';n.id='fine-'+k;n.step=step;n.value=defaults()[k];range.value=n.value;for(const input of[range,n]){input.addEventListener('pointerdown',()=>{if(profile)checkpoint();});input.addEventListener('focus',()=>{if(profile&&input===n)checkpoint();});input.oninput=()=>{if(!profile)return;const value=Number(input.value);if(!Number.isFinite(value))return;profile.fine[k]=value;range.value=n.value=value;changed();schedulePreview();};}row.append(l,range,n);$('fine').append(row);}
$('opacity').onpointerdown=()=>checkpoint();$('opacity').oninput=()=>{if(profile){profile.opacity=Number($('opacity').value);changed();schedulePreview();}};
$('reset-fine').onclick=()=>{checkpoint();profile.fine=defaults();changed();schedulePreview();};
async function restore(from,to){if(!from.length)return;to.push(JSON.stringify(profile));const nativeEdits=profile.nativeEdits;profile=JSON.parse(from.pop());if(nativeEdits)profile.nativeEdits=nativeEdits;patchURL=profile.patch?await imageURL(profile.patch.imageId):null;viewBox=profile.sourceView?{...profile.sourceView}:null;model=null;pending=null;drawing=[];try{model=fitMapping(profile.controls,profile.threshold);}catch{}changed();await refreshMarkers();}
$('undo').onclick=()=>task(()=>restore(undo,redo));$('redo').onclick=()=>task(()=>restore(redo,undo));
function download(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$('export-source').onclick=()=>download('polygon-2d.json',{coordinateSpace:'image-pixels',mapId:profile.mapId,polygons:profile.polygons});
$('export').onclick=()=>task(async()=>{const data=await api('export',{profile});download('polygon-360.json',data);message('Đã xuất polygon cầu và profile hiệu chuẩn.');});
$('import').onchange=()=>task(async()=>{const f=$('import').files[0];if(!f)return;if(f.size>250000)throw new Error('JSON vượt 250 KB. Chia thành các vùng nhỏ hơn.');const data=JSON.parse(await f.text());if(data.coordinateSpace!=='image-pixels'||data.mapId!==profile.mapId||!Array.isArray(data.polygons))throw new Error('Cần JSON image-pixels với mapId trùng bản đồ hiện tại.');const codes=new Set(profile.polygons.map(p=>p.code));const additions=data.polygons.map(p=>{validatePolygon(p.points);const code=String(p.code||'').trim().toUpperCase();if(!/^[A-ZĐ][A-ZĐ0-9.]*-\d+[A-ZĐ]?$/.test(code)||codes.has(code))throw new Error('Mã căn không hợp lệ hoặc trùng: '+code);codes.add(code);if(p.points.some(v=>v.x<0||v.y<0||v.x>=connection.map.width||v.y>=connection.map.height))throw new Error('Đỉnh nằm ngoài bản đồ gốc.');return{id:uid(),code,points:p.points.map(v=>({x:v.x,y:v.y}))};});if(profile.polygons.length+additions.length>100)throw new Error('Tối đa 100 polygon mỗi vùng.');checkpoint();profile.polygons.push(...additions);changed();$('import').value='';message(`Đã nhập ${additions.length} polygon.`);});
$('publish').onclick=()=>task(async()=>{if(profile.workflow==='units')await api('review',{profile});message('Đang đồng bộ và đọc lại vị trí các căn trên VHUB…');publishMessage(await api('publish',{profile}));});
$('reset-unit-positions').onclick=()=>task(async()=>{checkpoint();for(const unit of profile.units)delete unit.manual360;changed();updateLocalPreview();await api('save-profile',{profile});message('Đã bỏ các vị trí chỉnh tay và trả về vị trí theo nhóm.');});
setInterval(()=>{if(!busy&&profile?.nativeEdits)void syncNativeMoves().catch(()=>{});},1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy)void syncNativeMoves().catch(e=>message(e.message,true));});
window.addEventListener('beforeunload',()=>{for(const url of imageURLs.values())URL.revokeObjectURL(url);});
$('project').replaceChildren(...Object.values(PROJECTS).map(p=>new Option(p.name+(p.flatScene?'':' · chỉ 360'),p.id)));
$('project').value='vinhomes-golden-city';
$('project').onchange=renderButtons;
renderButtons();
