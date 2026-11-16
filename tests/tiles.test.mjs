import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { buildPatch, buildViewportPatch } from '../lib/tiles.mjs';

test('large off-center viewport is covered at an adaptive level with exact source alignment',async()=>{
  const root=await mkdtemp(join(tmpdir(),'vhub-viewport-'));
  try{
    const map={id:'viewport-test',width:12000,height:9000,baseIndex:1,levels:[{width:3000,height:2250,tileSize:512,url:'/tours/test/l1/%v/%h.png'},{width:12000,height:9000,tileSize:512,url:'/tours/test/l2/%v/%h.png'}]},calls=[];
    const context={request:{get:async url=>{calls.push(url);const [,l,row,col]=new URL(url).pathname.match(/\/l(\d+)\/(\d+)\/(\d+)\.png/);const data=Buffer.alloc(512*512*3);for(let y=0;y<512;y++)for(let x=0;x<512;x++){const i=(y*512+x)*3;data[i]=((Number(col)-1)*512+x)%251;data[i+1]=((Number(row)-1)*512+y)%251;data[i+2]=Number(l);}const buffer=await sharp(data,{raw:{width:512,height:512,channels:3}}).png().toBuffer();return{ok:()=>true,body:async()=>buffer};}}};
    const bounds={left:5001.2,top:1001.6,width:5500,height:4000},output=join(root,'viewport.png');
    const patch=await buildViewportPatch({context,map,bounds,root,output});
    assert.ok(patch.left<=bounds.left&&patch.top<=bounds.top);assert.ok(patch.left+patch.width>=bounds.left+bounds.width);assert.ok(patch.top+patch.height>=bounds.top+bounds.height);
    assert.ok(calls.every(url=>url.includes('/l1/')));assert.ok(calls.length<20);
    const {data,info}=await sharp(output).raw().toBuffer({resolveWithObject:true});assert.equal(info.width,patch.pixelWidth);assert.equal(info.height,patch.pixelHeight);
    for(const [x,y]of[[0,0],[511,511],[info.width-1,info.height-1]]){const i=(y*info.width+x)*info.channels;assert.equal(data[i],(1250+x)%251);assert.equal(data[i+1],(250+y)%251);assert.equal(data[i+2],1);}
    calls.length=0;await buildViewportPatch({context,map,bounds:{left:11950,top:8950,width:50,height:50},root,output});assert.ok(calls.every(url=>url.includes('/l2/')));assert.equal((await sharp(output).metadata()).width,50);
    await assert.rejects(buildViewportPatch({context,map,bounds:{left:-1,top:0,width:100,height:100},root,output}),/không hợp lệ/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('partial tile crop pixels agree with reported map origin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vhub-crop-'));
  try {
    const map = { id: 'fixture', width: 1600, height: 1600, baseIndex: 1,
      levels: [{ tileSize: 512, url: '/tours/test/%v/%h.jpg' }] };
    const context = { request: { get: async url => {
      const [, row, col] = new URL(url).pathname.match(/\/(\d+)\/(\d+)\.jpg$/);
      const buffer = await sharp({ create: { width: 512, height: 512, channels: 3,
        background: { r: Number(col) * 50, g: Number(row) * 50, b: 0 } } }).png().toBuffer();
      return { ok: () => true, body: async () => buffer };
    } } };
    const output = join(root, 'patch.png');
    const bounds = await buildPatch({ context, map, center: { x: 700, y: 800 }, radius: 500, root, output, notify: () => {} });
    assert.deepEqual(bounds, { left: 200, top: 300, width: 1000, height: 1000 });
    const { data, info } = await sharp(output).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (const [x, y] of [[0, 0], [311, 211], [312, 212], [900, 900]]) {
      const i = (y * info.width + x) * info.channels;
      assert.equal(data[i], (Math.floor((x + bounds.left) / 512) + 1) * 50);
      assert.equal(data[i + 1], (Math.floor((y + bounds.top) / 512) + 1) * 50);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cropped tile mosaics preserve source pixels at non-aligned origins and tile seams', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vhub-tiles-'));
  const pixel = (x, y) => [x % 251, y % 251, Math.floor(x / 512) + 4 * Math.floor(y / 512)];
  const context = { request: { get: async url => {
    const [, row, col] = url.match(/\/(\d+)_(\d+)\.jpg$/).map(Number);
    const bytes = Buffer.alloc(512 * 512 * 3);
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++)
      bytes.set(pixel((col - 1) * 512 + x, (row - 1) * 512 + y), (y * 512 + x) * 3);
    const buffer = await sharp(bytes, { raw: { width: 512, height: 512, channels: 3 } }).png().toBuffer();
    return { ok: () => true, body: async () => buffer };
  } } };
  const map = { id: 'test-map', width: 1536, height: 1536, baseIndex: 1,
    levels: [{ tileSize: 512, url: '/tours/test/%v_%h.jpg' }] };
  try {
    for (const center of [{ x: 700, y: 750 }, { x: 100, y: 150 }]) {
      const output = join(root, 'patch.png');
      const bounds = await buildPatch({ context, map, center, radius: 500, root, output, notify: () => {} });
      const { data, info } = await sharp(output).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.width, bounds.width); assert.equal(info.height, bounds.height);
      for (const [x, y] of [[0, 0], [400, 400], [512 - bounds.left, 512 - bounds.top], [info.width - 1, info.height - 1]]) {
        const i = (y * info.width + x) * 3;
        assert.deepEqual([...data.subarray(i, i + 3)], pixel(bounds.left + x, bounds.top + y));
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
