import test from 'node:test';
import assert from 'node:assert/strict';
import {mapUnit,mapPoint,fitMapping,defaults,sphere,validateManual360} from '../public/mapping-core.mjs';

test('individual 360 positions remain pinned across group adjustments without changing the 2D source',()=>{
  const controls=[[0,0],[100,0],[100,100],[0,100]].map(([x,y])=>({x,y,...sphere([x/100,y/100,2]),role:'fit',enabled:true}));
  const model=fitMapping(controls),unit={code:'AS-09',x:45,y:55};
  assert.deepEqual(mapUnit(unit,model),mapPoint(unit,model));
  unit.manual360={ath:179.75,atv:-89.5};
  assert.deepEqual(mapUnit(unit,model,{...defaults(),offsetX:20,rotation:30,yaw:20}),unit.manual360);
  assert.equal(unit.x,45);assert.equal(unit.y,55);
  delete unit.manual360;
  assert.deepEqual(mapUnit(unit,model),mapPoint(unit,model));
});
test('manual spherical points reject malformed values and preserve longitude at the seam',()=>{
  assert.equal(validateManual360(undefined),null);
  assert.deepEqual(validateManual360({ath:-180,atv:90}),{ath:-180,atv:90});
  for(const point of [{ath:181,atv:0},{ath:0,atv:91},{ath:NaN,atv:0},{ath:0,atv:Infinity},{ath:'2',atv:0},{}])
    assert.throws(()=>validateManual360(point),/không hợp lệ/);
});
