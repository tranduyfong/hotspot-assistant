import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { MappingService, formatUnitPrice } from '../lib/mapping.mjs';
import { defaults, sphere } from '../public/mapping-core.mjs';
import { pixelToWorld } from '../lib/domain.mjs';
const fixture=`<!doctype html><meta charset="utf-8"><style>body{margin:0}#krpanoSWFObject{width:1000px;height:700px;background:#ccd9d1}</style><div id="krpanoSWFObject"></div><script>
const v={'xml.scene':'scene_test','image.type':'cube','scene[scene_test].content':'fixture-pano-v1','stagewidth':1000,'stageheight':700,'view.hlookat':0,'view.vlookat':0,'view.fov':90,'view.camroll':0,'view.fovtype':'HFOV'};
const k=document.getElementById('krpanoSWFObject');k.get=x=>v[x];k.set=(x,y)=>v[x]=y;k.screentosphere=(x,y)=>{const h=v['view.hlookat']*Math.PI/180,t=v['view.vlookat']*Math.PI/180,a=(x-500)/500,b=(y-350)/500,c=b*Math.sin(t),yy=b*Math.cos(t)+Math.sin(t),zz=Math.cos(t)-c,xx=a*Math.cos(h)+zz*Math.sin(h),z=-a*Math.sin(h)+zz*Math.cos(h);return{x:Math.atan2(xx,z)*180/Math.PI,y:Math.atan2(yy,Math.hypot(xx,z))*180/Math.PI};};k.spheretoscreen=(ath,atv)=>{const h=ath*Math.PI/180,t=atv*Math.PI/180,ch=v['view.hlookat']*Math.PI/180,cv=v['view.vlookat']*Math.PI/180,x=Math.sin(h)*Math.cos(t),y=Math.sin(t),z=Math.cos(h)*Math.cos(t),a=x*Math.cos(ch)-z*Math.sin(ch),b=x*Math.sin(ch)+z*Math.cos(ch),yy=y*Math.cos(cv)-b*Math.sin(cv),zz=y*Math.sin(cv)+b*Math.cos(cv);return zz>0?{x:500+a/zz*500,y:350+yy/zz*500}:{x:NaN,y:NaN};};k.call=s=>{const add=s.match(/addhotspot\(([^)]+)\)/),del=s.match(/removehotspot\(([^)]+)\)/);if(add)v['hotspot['+add[1]+']']={};if(del){for(const name of Object.keys(v))if(name.startsWith('hotspot['+del[1]+']'))delete v[name];}};window.vars=v;
</script>`;
const truth=({x,y})=>sphere([.3*(x-7000)/1000,.7+.25*(y-7000)/1000,.8-.05*(x-7000)/1000]);
async function setup(args=[]){
  const root=await mkdtemp(join(tmpdir(),'vhub-mapping-')),browser=await chromium.launch({channel:'msedge',headless:true,args});
  const context=await browser.newContext({viewport:{width:1200,height:800}});
  await context.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({contentType:'text/html',body:fixture}):r.abort());
  const page=await context.newPage();await page.goto('https://vhub.com.vn/du-an/vinhomes-golden-city/quy-can-360');
  const service=new MappingService(root);await service.init();service.page=page;service.projectId='vinhomes-golden-city';service.map={id:'map-fixture',width:17664,height:9936,hfov:1};
  let rows=[],posts=0;
  service.driver={auth:{},hotspots:[{code:'TH8A-170',...pixelToWorld({x:7000,y:7000},service.map)}],products:[{code:'TH8A-170'}],readPages:async()=>rows,context:{request:{post:async(url,{data})=>{assert.equal(url,'https://api.vhub.com.vn/tours/vinhomes-golden-city/hotspots');rows.push({...structuredClone(data),id:randomUUID()});posts++;return{ok:()=>true};}}}};
  const target=await service.target();
  const controls=[[6000,6000],[8000,6000],[8000,8000],[6000,8000],[7000,6200],[7800,7000],[6900,7700],[6200,6900]].map(([x,y])=>({id:randomUUID(),x,y,...truth({x,y}),role:'fit',enabled:true}));
  controls.push(...[[6600,6800],[7300,6700],[7100,7400]].map(([x,y])=>({id:randomUUID(),x,y,...truth({x,y}),role:'check',enabled:true})));
  const profile={id:randomUUID(),name:'Vùng kiểm thử',projectId:service.projectId,mapId:service.map.id,scene:target.scene,sceneFingerprint:target.fingerprint,controls,
    polygons:[{id:randomUUID(),code:'TH8A-170',points:[{x:6800,y:6800},{x:7000,y:6800},{x:7000,y:7000},{x:6800,y:7000}]}],fine:defaults(),threshold:.3,opacity:.24};
  return{service,profile,page,context,browser,root,getPosts:()=>posts,rows:()=>rows,close:async()=>{await browser.close();await rm(root,{recursive:true,force:true});}};
}
test('captured clicks reject changed view and changed scene; preview never writes remote data',{timeout:30000},async()=>{
  const s=await setup();try{
    const c=await s.service.capture();const pick=await s.service.pick({token:c.token,x:500,y:400});assert.equal(pick.ath,0);assert.ok(Math.abs(pick.atv-Math.atan(.1)*180/Math.PI)<1e-8);
    await s.page.evaluate(()=>document.getElementById('krpanoSWFObject').set('view.hlookat',10));
    await assert.rejects(s.service.pick({token:c.token,x:500,y:400}),/Góc nhìn/);
    const preview=await s.service.preview(s.profile);assert.equal(preview.polygons.length,1);assert.ok(preview.screenErrors.every(e=>e<.0001));assert.equal(s.getPosts(),0);
    assert.equal(await s.page.evaluate(()=>window.__vhubMappingPreviewNames.length),1);
    await s.service.clear();assert.equal(await s.page.evaluate(()=>window.__vhubMappingPreviewNames.length),0);
    await s.page.evaluate(()=>document.getElementById('krpanoSWFObject').set('xml.scene','scene_other'));
    await assert.rejects(s.service.preview(s.profile),/phiên bản|cảnh khác/);
  }finally{await s.close();}
});
test('publish requires reviewed current geometry, independent checks and verifies idempotent readback',{timeout:30000},async()=>{
  const s=await setup();try{
    await assert.rejects(s.service.publish(s.profile),/Xem trước/);
    const noChecks={...s.profile,controls:s.profile.controls.filter(c=>c.role==='fit')};await s.service.preview(noChecks);await assert.rejects(s.service.publish(noChecks),/3 mốc/);
    const invalidCheck={...s.profile,controls:[...s.profile.controls,{id:randomUUID(),x:17000,y:0,...truth({x:17000,y:0}),role:'check'}]};
    await s.service.preview(invalidCheck);await assert.rejects(s.service.publish(invalidCheck),/chiếu được/);assert.equal(s.getPosts(),0);
    await s.service.preview(s.profile);await assert.rejects(s.service.publish({...s.profile,fine:{...defaults(),offsetX:1}}),/Xem trước/);
    const saved=await s.service.publish(s.profile);assert.deepEqual(saved.saved,['TH8A-170']);assert.equal(s.getPosts(),1);
    await s.service.publish(s.profile);assert.equal(s.getPosts(),1);
    s.rows()[0].data.polygonPoints[0].ath+=.1;
    await assert.rejects(s.service.publish(s.profile),/Không ghi đè/);assert.equal(s.getPosts(),1);
  }finally{await s.close();}
});
test('profile validates map identity, polygon topology, bounds and persists on reload',{timeout:30000},async()=>{
  const s=await setup();try{
    await assert.rejects(s.service.validate({...s.profile,mapId:'wrong'}),/bản đồ/);
    await assert.rejects(s.service.validate({...s.profile,polygons:[{...s.profile.polygons[0],points:[{x:0,y:0},{x:2,y:2},{x:0,y:2},{x:2,y:0}]}]}),/tự cắt/);
    await assert.rejects(s.service.validate({...s.profile,controls:s.profile.controls.map((c,i)=>i?c:{...c,x:-1})}),/ngoài/);
    await s.service.handle('save-profile',{profile:s.profile});const other=new MappingService(s.root);await other.init();const {profile}=await other.load(s.profile.id);assert.equal(profile.polygons[0].code,'TH8A-170');assert.equal((await other.profiles()).length,1);
  }finally{await s.close();}
});
test('unit group previews product positions and publishes points without polygon writes',{timeout:30000},async()=>{
  const s=await setup();try{
    s.service.driver.products[0].price=7740000000;
    const profile={...s.profile,workflow:'units',polygons:[],selection:[{x:6000,y:6000},{x:8000,y:6000},{x:8000,y:8000},{x:6000,y:8000}],units:[{code:'TH8A-170',x:7000,y:7000,enabled:true,source:'VHUB 2D'}]};
    const preview=await s.service.preview(profile);assert.equal(preview.units.length,1);assert.equal(preview.polygons.length,0);assert.equal(s.getPosts(),0);
    const row=await s.page.evaluate(()=>{const v=window.vars,base='hotspot[vhub_mapping_preview_unit_0',tip=base+'_tip]';const hidden=v[tip+'.visible'];v[base+'].onover']();const hovered=v[tip+'.visible'];v[base+'].onout']();return{text:v[base+'].html'],code:v[tip+'.html'],hidden,hovered,after:v[tip+'.visible'],ath:v[base+'].ath']};});assert.match(row.text,/vhub-demo-price/);assert.ok(row.text.includes(formatUnitPrice(7740000000)));assert.equal(row.code,'TH8A-170');assert.equal(row.hidden,false);assert.equal(row.hovered,true);assert.equal(row.after,false);assert.ok(Number.isFinite(row.ath));
    assert.equal(formatUnitPrice(null),'—');assert.equal(formatUnitPrice(0),'—');assert.equal(formatUnitPrice(Infinity),'—');assert.equal(formatUnitPrice(850000000),'850 triệu');
    await s.page.evaluate(()=>{const node=document.createElement('div');node.id='price-style-check';node.innerHTML=window.vars['hotspot[vhub_mapping_preview_unit_0].html'];document.body.append(node);});
    const badge=s.page.locator('#price-style-check .vhub-demo-price'),motion=s.page.locator('#price-style-check .vhub-demo-price-float');
    assert.equal(await badge.evaluate(el=>getComputedStyle(el).fontSize),'10px');assert.equal(await badge.evaluate(el=>getComputedStyle(el).borderRadius),'999px');assert.equal(await motion.evaluate(el=>getComputedStyle(el).animationName),'vhub-demo-price-bob');
    await s.page.locator('#price-style-check .vhub-demo-price-hit').hover();assert.equal(await motion.evaluate(el=>getComputedStyle(el).animationPlayState),'paused');
    await s.page.mouse.move(10,10);assert.equal(await motion.evaluate(el=>getComputedStyle(el).animationPlayState),'running');
    await s.page.evaluate(()=>{window.vars['hotspot[vhub_mapping_preview_unit_0].sprite']=document.getElementById('price-style-check');window.vars['hotspot[vhub_mapping_preview_unit_0].onover']();});assert.equal(await motion.evaluate(el=>getComputedStyle(el).animationPlayState),'paused');
    await s.page.evaluate(()=>window.vars['hotspot[vhub_mapping_preview_unit_0].onout']());assert.equal(await motion.evaluate(el=>getComputedStyle(el).animationPlayState),'running');
    await s.service.publish(profile);assert.equal(s.getPosts(),1);assert.equal(s.rows()[0].productCode,'TH8A-170');assert.equal(s.rows()[0].data.isPolygon,undefined);
    await s.service.publish(profile);assert.equal(s.getPosts(),1);
    s.rows()[0].ath+=1;const result=await s.service.publish(profile);assert.equal(result.skipped[0].code,'TH8A-170');assert.equal(s.getPosts(),1);
  }finally{await s.close();}
});

test('401 refreshes the session once, rechecks existing units and keeps the local profile',{timeout:30000},async()=>{
  const s=await setup();try{
    const profile={...s.profile,workflow:'units',polygons:[],units:[{code:'TH8A-170',x:7000,y:7000,enabled:true}]};
    await s.service.preview(profile);
    const driver=s.service.driver,req=driver.context.request,post=req.post;
    let attempts=0,refreshes=0,status=401;
    req.post=async()=>{attempts++;return {ok:()=>false,status:()=>status};};
    driver.refreshMappingSession=async()=>{refreshes++;};
    await assert.rejects(s.service.publish(profile),/401.*Profile đã lưu.*Đăng nhập/s);
    assert.equal(attempts,2);assert.equal(refreshes,1);
    assert.equal((await s.service.load(profile.id)).profile.units.length,1);
    status=403;
    await assert.rejects(s.service.publish(profile),/403.*Quản lý Hotspot/s);
    assert.equal(refreshes,1);
    status=401;
    driver.refreshMappingSession=async()=>{req.post=post;};
    assert.deepEqual((await s.service.publish(profile)).saved,['TH8A-170']);
    assert.equal(s.getPosts(),1);
    await s.service.publish(profile);
    assert.equal(s.getPosts(),1);
  }finally{await s.close();}
});

test('native tag dragging updates one unit, persists, supports undo/redo, cancels safely and publishes the corrected position',{timeout:30000},async()=>{
  const s=await setup(['--enable-automation','--remote-debugging-port=0']);let second;try{
    s.service.driver.products.push({code:'TH8A-172',price:8200000000});
    await s.page.evaluate(()=>{window.vars['view.vlookat']=40;window.vars['control.usercontrol']='all';});
    const profile={...s.profile,workflow:'units',polygons:[],units:[{code:'TH8A-170',x:7000,y:7000,enabled:true},{code:'TH8A-172',x:7200,y:7000,enabled:true}]};
    // Reconnect to the SAME physical tab while the original client remains
    // attached, as happens when connecting to the project a second time.
    const initial=await s.service.preview(profile);
    const cdp=await s.browser.newBrowserCDPSession();
    const command=await cdp.send('Browser.getBrowserCommandLine');
    const dir=command.arguments.find(a=>a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    const [port]=(await readFile(join(dir,'DevToolsActivePort'),'utf8')).split(/\r?\n/);
    await cdp.detach();
    await s.service.clear();
    second=await chromium.connectOverCDP('http://127.0.0.1:'+port);
    s.service.page=second.contexts().flatMap(c=>c.pages()).find(p=>p.url()===s.page.url());
    const preview=await s.service.preview(profile),token=preview.nativeEdits.token;
    assert.notEqual(token,initial.nativeEdits.token);
    // Render krpano's synthetic text sprites so the test exercises real mouse
    // events, capture, pointer offsets and the bridge, not a fake drag callback.
    await s.page.evaluate(()=>{
      const k=document.getElementById('krpanoSWFObject'),set=k.set;
      const render=()=>{for(let i=0;i<2;i++){const name='hotspot[vhub_mapping_preview_unit_'+i+']',el=window.vars[name+'.sprite'];if(el){const p=k.spheretoscreen(window.vars[name+'.ath'],window.vars[name+'.atv']);el.style.left=p.x+'px';el.style.top=p.y+'px';}}};
      k.set=(name,value)=>{set(name,value);if(/\.(ath|atv)$/.test(name))render();};
      for(let i=0;i<2;i++){const name='hotspot[vhub_mapping_preview_unit_'+i+']',el=document.createElement('div');el.innerHTML=window.vars[name+'.html'];el.style.cssText='position:absolute;transform:translate(-50%,-50%);pointer-events:auto';el.firstChild.style.pointerEvents='none';document.body.append(el);window.vars[name+'.sprite']=el;}
      render();
    });
    const hit=s.page.locator('[data-vhub-preview-code="TH8A-170"]');
    const box=await hit.boundingBox(),start={x:box.x+box.width/2,y:box.y+box.height/2};
    await s.page.mouse.move(start.x,start.y);await s.page.mouse.down();await s.page.mouse.move(start.x+85,start.y+35,{steps:6});
    assert.equal(await s.page.evaluate(()=>window.vars['control.usercontrol']),'off');
    const live=await s.page.evaluate(()=>({ath:window.vars['hotspot[vhub_mapping_preview_unit_0].ath'],atv:window.vars['hotspot[vhub_mapping_preview_unit_0].atv']}));
    assert.ok(Math.abs(live.ath-preview.units[0].ath)>1);
    assert.equal(s.getPosts(),0);await s.page.mouse.up();
    await s.page.waitForFunction(()=>document.querySelector('#vhub-mapping-drag-toolbar span').textContent.includes('Đã lưu TH8A-170'));
    const dropped=await s.page.locator('.vhub-demo-drag-sprite[data-vhub-preview-code="TH8A-170"]').boundingBox();
    assert.ok(Math.abs(dropped.x+dropped.width/2-(start.x+85))<1);
    assert.ok(Math.abs(dropped.y+dropped.height/2-(start.y+35))<1);
    assert.equal(await s.page.evaluate(()=>window.vars['control.usercontrol']),'all');
    let saved=(await s.service.load(profile.id)).profile;
    assert.deepEqual(saved.units[0].manual360,live);assert.equal(saved.units[0].x,7000);assert.equal(saved.units[1].manual360,undefined);
    assert.equal(await s.page.evaluate(()=>window.vars['hotspot[vhub_mapping_preview_unit_1].ath']),preview.units[1].ath);
    await assert.rejects(s.service.publish(profile),/vừa kéo/);assert.equal(s.getPosts(),0);
    const moves=s.service.nativeMoves({token,profileId:profile.id,revision:0});assert.equal(moves.revision,1);assert.deepEqual(moves.units[0].manual360,live);
    await s.page.getByRole('button',{name:'Hoàn tác kéo',exact:true}).click();
    await s.page.waitForFunction(()=>document.querySelector('#vhub-mapping-drag-toolbar span').textContent.includes('0 căn chỉnh tay'));
    assert.equal((await s.service.load(profile.id)).profile.units[0].manual360,undefined);
    await s.page.getByRole('button',{name:'Làm lại',exact:true}).click();
    await s.page.waitForFunction(()=>document.querySelector('#vhub-mapping-drag-toolbar span').textContent.includes('1 căn chỉnh tay'));
    saved=(await s.service.load(profile.id)).profile;assert.deepEqual(saved.units[0].manual360,live);
    const other=s.page.locator('[data-vhub-preview-code="TH8A-172"]'),otherBox=await other.boundingBox();
    await s.page.mouse.move(otherBox.x+otherBox.width/2,otherBox.y+otherBox.height/2);await s.page.mouse.down();await s.page.mouse.move(otherBox.x+80,otherBox.y+50,{steps:3});await s.page.keyboard.press('Escape');await s.page.mouse.up();
    assert.equal(s.service.nativeSession.revision,3);assert.equal((await s.service.load(profile.id)).profile.units[1].manual360,undefined);
    assert.equal(await s.page.evaluate(()=>window.vars['control.usercontrol']),'all');
    // Invalid geometry or stale scene cannot change the file or revision.
    const source={page:s.service.page,frame:s.service.page.mainFrame()};
    await assert.rejects(s.service.commitNativeMove(source,{token,kind:'move',code:'TH8A-170',position:{ath:0,atv:91}}),/không hợp lệ/);
    await s.page.evaluate(()=>window.vars['scene[scene_test].content']='changed-pano');
    await assert.rejects(s.service.commitNativeMove(source,{token,kind:'move',code:'TH8A-170',position:{ath:0,atv:1}}),/Cảnh đã đổi/);
    await s.page.evaluate(()=>window.vars['scene[scene_test].content']='fixture-pano-v1');
    assert.equal(s.service.nativeSession.revision,3);
    const reloaded=new MappingService(s.root);await reloaded.init();assert.deepEqual((await reloaded.load(profile.id)).profile.units[0].manual360,live);
    await s.service.publish(saved);assert.equal(s.getPosts(),2);
    const row=s.rows().find(p=>p.productCode==='TH8A-170');assert.equal(row.ath,live.ath);assert.equal(row.atv,live.atv);
    await s.service.disableNative(token);await assert.rejects(s.service.commitNativeMove(source,{token,kind:'undo'}),/Demo lại/);
    await s.service.clear();assert.equal(await s.page.locator('#vhub-mapping-drag-toolbar').count(),0);
    assert.equal(await s.page.evaluate(()=>!!window.__vhubMappingDragEditor),false);
  }finally{await second?.close();await s.close();}
});
test('existing 2D tags can be selected and placed as one group without calibration checkpoints',{timeout:30000},async()=>{
  const s=await setup();try{
    for(const [code,x,y]of[['TH8A-172',7100,7000],['TH8A-174',7100,7100]]){s.service.driver.hotspots.push({code,...pixelToWorld({x,y},s.service.map)});s.service.driver.products.push({code});}
    let p={...s.profile,workflow:'units',selection:[{x:6500,y:6500},{x:7500,y:6500},{x:7500,y:7500},{x:6500,y:7500}],units:[],controls:[],polygons:[]};
    const selected=await s.service.select(p);assert.deepEqual(selected.units.map(u=>u.code),['TH8A-170','TH8A-172','TH8A-174']);assert.equal(selected.units[0].source,'Tag 2D');
    p.units=selected.units;const cap=await s.service.capture();p=(await s.service.placeGroup({profile:p,token:cap.token,x:500,y:350})).profile;
    assert.equal(p.placement,'manual');assert.equal(p.controls.filter(c=>c.role==='check').length,0);
    const mapped=await s.service.preview(p);assert.equal(mapped.units.length,3);assert.equal(mapped.units[0].extrapolated,false);
    assert.ok(mapped.units[1].ath>mapped.units[0].ath);assert.ok(mapped.units[2].atv>mapped.units[1].atv);
    await s.service.publish(p);assert.equal(s.getPosts(),3);assert.ok(s.rows().every(h=>!h.data.isPolygon));
  }finally{await s.close();}
});
test('reviewed calibrated tag groups can sync without checkpoints, including extrapolated tags',{timeout:30000},async()=>{
  const s=await setup();try{
    const profile={...s.profile,workflow:'units',placement:'calibrated',polygons:[],controls:s.profile.controls.filter(c=>c.role==='fit'),units:[{code:'TH8A-170',x:8100,y:7000,enabled:true,source:'Tag 2D'}]};
    await assert.rejects(s.service.publish(profile),/Ốp thử/);
    const review=await s.service.handle('review',{profile});assert.equal(review.diagnostics.check.count,0);assert.equal(review.units[0].extrapolated,true);
    const saved=await s.service.publish(profile);assert.deepEqual(saved.saved,['TH8A-170']);assert.equal(s.getPosts(),1);
    await assert.rejects(s.service.publish({...profile,fine:{...defaults(),offsetX:1}}),/Ốp thử/);
    const conflict={...profile,units:profile.units.map(u=>({...u,conflict:true}))};await s.service.handle('review',{profile:conflict});await assert.rejects(s.service.publish(conflict),/mâu thuẫn/);assert.equal(s.getPosts(),1);
  }finally{await s.close();}
});
test('mapping UI loads profile, renders controls, adjusts geometry, previews and undoes edits',{timeout:60000},async()=>{
  const s=await setup();try{
    const png=await sharp({create:{width:1000,height:700,channels:3,background:'#d4e5dd'}}).png().toBuffer(),imageId=await s.service.image(png,true);
    const patch={imageId,mapId:s.service.map.id,left:6000,top:6000,width:2000,height:2000};
    await writeFile(join(s.service.root,'images',imageId+'.json'),JSON.stringify(patch));s.profile.patch=patch;await s.service.save(await s.service.validate(s.profile));
    const conn={projectId:s.service.projectId,map:s.service.map,target:await s.service.target(),scenes:[{id:'scene_test',title:'Cảnh kiểm thử'}],overview:{imageId},profiles:await s.service.profiles(),codes:['TH8A-170'],tags:s.service.tags()};
    const actions=[],patchRequests=[];
    const publishResult={saved:Array.from({length:200},(_,i)=>`AS-${i}`),skipped:Array.from({length:1000},(_,i)=>({code:`SX-${i}`,reason:i<600?'Không có trong danh mục sản phẩm':'Đã có vị trí khác trên 360'}))};
    // Handle only our synthetic local URLs. The native fixture remains network-isolated.
    await s.context.route('http://127.0.0.1:4318/**',async route=>{
      const u=new URL(route.request().url());
      try{
        if(u.pathname.startsWith('/api/mapping/')){const action=u.pathname.split('/').at(-1),body=route.request().postDataJSON();actions.push(action);if(action==='patch')patchRequests.push(body);const v=action==='connect'?conn:action==='publish'?publishResult:(action==='patch'||action==='viewport-patch')?patch:action==='scene'?await s.service.capture():action==='select-units'?{units:[{code:'TH8A-170',x:7300,y:7300,enabled:true,source:'VHUB 2D'}]}:await s.service.handle(action,body);return route.fulfill({json:v});}
        if(u.pathname.startsWith('/api/mapping-image/'))return route.fulfill({contentType:'image/png',body:await s.service.readImage(u.pathname.split('/').at(-1))});
        const file=u.pathname==='/mapping'?'mapping.html':u.pathname.slice(1);if(!['mapping.html','mapping.js','mapping-core.mjs','projects.mjs','mapping.css'].includes(file))return route.abort();
        return route.fulfill({contentType:file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':'text/javascript; charset=utf-8',body:(await readFile(new URL('../public/'+file,import.meta.url),'utf8')).replace('__TOOL_KEY__','test')});
      }catch(e){return route.fulfill({status:400,json:{error:e.message}});}
    });
    const ui=await s.context.newPage(),errors=[];ui.on('pageerror',e=>errors.push(e.message));await ui.goto('http://127.0.0.1:4318/mapping');
    assert.equal(await ui.locator('#project option').count(),11);
    await ui.selectOption('#project','the-parkland-imperia-ocean-city');
    assert.equal(await ui.locator('#connect').isDisabled(),true);assert.equal(await ui.locator('#project-note').isVisible(),true);
    assert.match(await ui.locator('#project-360').getAttribute('href'),/the-parkland-imperia-ocean-city\/quy-can-360$/);
    await ui.selectOption('#project','vinhomes-golden-city');
    await ui.locator('#connect').click();await ui.locator('#save').waitFor({state:'visible'});await ui.waitForFunction(()=>!document.getElementById('save').disabled);
    await ui.selectOption('#profiles',s.profile.id);await ui.click('#load');await ui.waitForFunction(()=>!document.getElementById('connect').disabled);assert.equal(await ui.locator('#controls tr').count(),11,await ui.locator('#message').textContent()+' '+errors.join('; '));
    await ui.click('#source-fit');assert.equal(await ui.locator('#source').getAttribute('viewBox'),'0 0 17664 9936');
    assert.equal(await ui.locator('#source image').count(),2);
    const overview=await ui.locator('#overview').evaluate(el=>{const r=el.getBoundingClientRect(),s=Math.min(r.width/el.naturalWidth,r.height/el.naturalHeight);return{w:r.width,h:r.height,imageW:el.naturalWidth*s,imageH:el.naturalHeight*s};});
    const patchesBefore=patchRequests.length;await ui.locator('#overview').click({position:{x:1,y:overview.h/2}});await ui.waitForFunction(()=>!document.getElementById('connect').disabled);assert.equal(patchRequests.length,patchesBefore);
    await ui.locator('#overview').click({position:{x:(overview.w-overview.imageW)/2+overview.imageW*.25,y:overview.h/2}});await ui.waitForFunction(()=>!document.getElementById('connect').disabled);assert.ok(Math.abs(patchRequests.at(-1).x-17664*.25)<17664*.01);
    await ui.click('#source-fit');
    await ui.locator('#source').scrollIntoViewIfNeeded();const sourceRect=await ui.locator('#source').boundingBox();await ui.mouse.move(sourceRect.x+sourceRect.width*.3,sourceRect.y+sourceRect.height*.4);await ui.mouse.wheel(0,-100);await ui.waitForTimeout(50);
    const originalView=await ui.locator('#source').getAttribute('viewBox');assert.ok(Number(originalView.split(' ')[2])>3600);
    await ui.click('#source-detail');await ui.waitForFunction(()=>!document.getElementById('connect').disabled);assert.equal(await ui.locator('#source').getAttribute('viewBox'),originalView);assert.equal(await ui.locator('#controls tr').count(),11);assert.ok(actions.includes('viewport-patch'));
    await ui.click('#source-fit');
    await ui.click('#source-expand');assert.equal(await ui.locator('#source-pane').evaluate(el=>el.classList.contains('source-expanded')),true);await ui.keyboard.press('Escape');assert.equal(await ui.locator('#source-pane').evaluate(el=>el.classList.contains('source-expanded')),false);
    await ui.click('#fit');await ui.click('#preview');await ui.waitForFunction(()=>!document.getElementById('connect').disabled);assert.equal(await ui.locator('#publish').isDisabled(),false,await ui.locator('#message').textContent()+' '+errors.join('; '));
    await ui.click('#publish');await ui.waitForFunction(()=>!document.getElementById('connect').disabled);
    assert.match(await ui.locator('#message').textContent(),/Đã xác minh 200 căn\. Bỏ qua 1000 căn\./);
    assert.match(await ui.locator('.publish-reasons').textContent(),/600 căn: Không có trong danh mục sản phẩm/);
    assert.match(await ui.locator('.publish-reasons').textContent(),/400 căn: Đã có vị trí khác trên 360/);
    assert.equal(await ui.locator('.publish-details').getAttribute('open'),null);
    assert.equal(await ui.locator('.publish-rows tbody tr').count(),0);
    assert.ok((await ui.locator('#message').boundingBox()).height<160);
    await ui.locator('.publish-details summary').click();
    await ui.waitForFunction(()=>document.querySelectorAll('.publish-rows tbody tr').length===1200);
    assert.equal(await ui.locator('.publish-rows tbody tr').first().textContent(),'AS-0Đã xác minh');
    assert.equal(await ui.locator('.publish-rows tbody tr').last().textContent(),'SX-999Đã có vị trí khác trên 360');
    assert.ok((await ui.locator('#message').boundingBox()).height<=400);
    assert.ok(await ui.locator('.publish-rows').evaluate(el=>el.scrollHeight>el.clientHeight));
    await ui.locator('.publish-details summary').click();
    assert.equal(await ui.locator('#source polygon').count(),1);assert.match(await ui.locator('#quality').textContent(),/Kiểm tra|kiểm tra/);
    await ui.uncheck('#live');await ui.locator('#fine-offsetX').fill('5');await ui.locator('#fine-offsetX').dispatchEvent('input');assert.equal(await ui.locator('#publish').isDisabled(),true);
    await ui.click('#undo');assert.equal(await ui.locator('#fine-offsetX').inputValue(),'0');
    await ui.waitForFunction(()=>!document.getElementById('save').disabled);
    assert.equal(await ui.locator('#pano-marks circle').count(),11);
    await ui.selectOption('#mode','polygon');await ui.fill('#code','TH8A-172');
    const clickSource=async(x,y)=>{await ui.locator('#source').scrollIntoViewIfNeeded();const p=await ui.locator('#source').evaluate((el,{x,y})=>{const p=el.createSVGPoint();p.x=x;p.y=y;const q=p.matrixTransform(el.getScreenCTM());return{x:q.x,y:q.y};},{x,y});await ui.mouse.click(p.x,p.y);};
    for(const [x,y]of[[7200,7200],[7400,7200],[7400,7400],[7200,7400]])await clickSource(x,y);
    await ui.click('#finish');assert.equal(await ui.locator('#source polygon').count(),2);
    await ui.selectOption('#mode','control');await ui.selectOption('#new-role','check');await clickSource(6500,6500);await ui.locator('#pano').click({position:{x:250,y:180}});
    await ui.waitForFunction(()=>document.querySelectorAll('#controls tr').length===12);await ui.waitForFunction(()=>!document.getElementById('save').disabled);
    assert.equal(await ui.locator('#pano-marks circle').count(),12);
    assert.equal(await ui.locator('#controls tr').last().locator('select').inputValue(),'check');
    await ui.selectOption('#mode','region');
    for(const [x,y]of[[7200,7200],[7400,7200],[7400,7400],[7200,7400]])await clickSource(x,y);
    await ui.click('#finish');await ui.click('#extract-units');await ui.waitForFunction(()=>document.querySelector('#polygon-count').textContent.includes('1/1'));
    assert.match(await ui.locator('#polygons').textContent(),/TH8A-170/);
    await ui.locator('#pano').click({position:{x:250,y:180}});await ui.waitForFunction(()=>!document.getElementById('connect').disabled);
    assert.match(await ui.locator('#message').textContent(),/1 tag/);
    assert.equal(await ui.locator('.publish-details').count(),0);
    assert.equal(await ui.locator('#source .unit-dot title').first().textContent(),'TH8A-170');
    assert.equal(await ui.locator('#pano-unit-marks .unit-dot title').first().textContent(),'TH8A-170');
    assert.equal(await ui.locator('#pano-unit-marks text').count(),0);
    await ui.check('#live');
    const imageBefore=await ui.locator('#pano').getAttribute('src'),callsBefore=actions.length;
    const dotBefore=Number(await ui.locator('#pano-unit-marks circle').first().getAttribute('cx'));
    await ui.fill('#fine-offsetX','30');await ui.locator('#fine-offsetX').dispatchEvent('input');
    await ui.waitForFunction(x=>Math.abs(Number(document.querySelector('#pano-unit-marks circle').getAttribute('cx'))-x)>1,dotBefore);
    assert.equal(await ui.locator('#pano').getAttribute('src'),imageBefore);assert.deepEqual(actions.slice(callsBefore),[]);
    assert.equal(await ui.locator('#fine-offsetX').isEnabled(),true);
    // Four real pairs replace the generated manual rectangle and auto-fit the tags.
    await ui.selectOption('#mode','control');await ui.selectOption('#new-role','fit');
    for(const [x,y,sx,sy]of[[7200,7200,180,130],[7400,7200,380,130],[7400,7400,380,280],[7200,7400,180,280]]){
      await clickSource(x,y);await ui.locator('#pano').click({position:{x:sx,y:sy}});await ui.waitForFunction(()=>!document.getElementById('connect').disabled);
    }
    assert.equal(await ui.locator('#controls tr').count(),4);assert.equal(await ui.locator('#source .control').count(),4);assert.equal(await ui.locator('#pano-marks circle').count(),4);
    assert.equal(await ui.locator('#pano-unit-marks circle').count(),1);assert.equal(await ui.locator('#pano').getAttribute('src'),imageBefore);
    assert.equal(await ui.locator('#publish').isEnabled(),true);assert.match(await ui.locator('#sync-status').textContent(),/sẵn sàng/);
    const demoStart=actions.length;await ui.click('#preview-native');await ui.waitForFunction(()=>!document.getElementById('connect').disabled);
    assert.ok(actions.slice(demoStart).includes('preview'));assert.ok(actions.slice(demoStart).includes('show-native'));assert.equal(await s.page.evaluate(()=>window.__vhubMappingPreviewNames.includes('vhub_mapping_preview_unit_0')),true);
    const nativeSession=s.service.nativeSession,original=nativeSession.profile.units[0];
    const adjusted={ath:s.service.output(nativeSession.profile).units[0].ath+.1,atv:s.service.output(nativeSession.profile).units[0].atv+.1};
    await s.service.commitNativeMove({page:s.page,frame:s.page.mainFrame()},{token:nativeSession.token,kind:'move',code:original.code,position:adjusted});
    await ui.waitForFunction(()=>document.getElementById('polygon-count').textContent.includes('1 căn đã chỉnh tay'));
    assert.equal(await ui.locator('#pano-unit-marks circle').getAttribute('fill'),'#2563eb');
    const pinned=await ui.locator('#pano-unit-marks circle').getAttribute('cx');
    await ui.fill('#fine-yaw','1');await ui.locator('#fine-yaw').dispatchEvent('input');
    assert.equal(await ui.locator('#pano-unit-marks circle').getAttribute('cx'),pinned);
    await ui.getByRole('button',{name:'Về nhóm',exact:true}).click();
    await ui.waitForFunction(()=>!document.getElementById('connect').disabled);
    assert.equal((await s.service.load(nativeSession.profile.id)).profile.units[0].manual360,undefined);
    // A second adjustment can be dragged directly on the local 360 image.
    await ui.check('#drag-units');
    const dot=ui.locator('#pano-unit-marks circle');await dot.scrollIntoViewIfNeeded();const bounds=await dot.boundingBox();
    await ui.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await ui.mouse.down();await ui.mouse.move(bounds.x+28,bounds.y+18,{steps:4});await ui.mouse.up();
    await ui.waitForFunction(()=>document.getElementById('polygon-count').textContent.includes('1 căn đã chỉnh tay')&&!document.getElementById('connect').disabled);
    assert.ok((await s.service.load(nativeSession.profile.id)).profile.units[0].manual360);
    await ui.click('#reset-unit-positions');await ui.waitForFunction(()=>!document.getElementById('connect').disabled);
    assert.equal((await s.service.load(nativeSession.profile.id)).profile.units[0].manual360,undefined);
    assert.equal(s.getPosts(),0);assert.deepEqual(errors,[]);
  }finally{await s.close();}
});
