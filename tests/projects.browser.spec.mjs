import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { VhubDriver } from '../lib/driver.mjs';

test('scene resolution recovers from stale metadata and retains the actual loaded flat scene', {timeout:15000}, async t => {
  const browser = await chromium.launch({channel:'msedge',headless:true}); t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route=>route.fulfill({contentType:'text/html',body:`<div id="krpanoSWFObject"></div><script>
    window.vars={'scene.count':3,'image.loadstate':3,'image.type':'cube','xml.scene':'scene_happyhome1','scene[scene_mb_quy_can].name':'scene_mb_quy_can','scene[scene_mb_quy_can_2].name':'scene_mb_quy_can_2'};
    window.calls=[];const k=document.getElementById('krpanoSWFObject');k.get=name=>vars[name];
    k.call=command=>{calls.push(command);vars['xml.scene']=command.match(/loadscene\\(([^,]+)/)[1];vars['image.type']='flat';};
  </script>`}));
  await page.goto('http://127.0.0.1:4318/scene-fixture');
  const driver = new VhubDriver('unused'); driver.setProject('happy-home-trang-cat'); driver.page=page;
  driver.scene='scene_quy_can';
  await driver.ensureFlatScene();
  assert.equal(driver.scene,'scene_mb_quy_can');
  assert.deepEqual(await page.evaluate(()=>calls),['loadscene(scene_mb_quy_can,null,MERGE);']);
  // A valid native flat scene takes precedence over stale bootstrap metadata.
  driver.scene='stale_scene';await driver.ensureFlatScene();
  assert.equal(driver.scene,'scene_mb_quy_can');
  assert.equal(await page.evaluate(()=>calls.length),1);
  driver.setProject('vinhomes-global-gate');
  await page.evaluate(()=>{vars['image.type']='cube';});
  await driver.ensureFlatScene();
  assert.equal(driver.scene,'scene_mb_quy_can_2');
});
