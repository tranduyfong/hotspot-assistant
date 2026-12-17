import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tileUrl } from './domain.mjs';

export async function buildPatch({ context, map, center, radius = 1200, root, output, notify, signal }) {
  const bounds = patchBounds(map, center, radius);
  const level = map.levels.at(-1);
  return stitch({context,map,level,...bounds,root,output,notify,signal});
}

export function patchBounds(map, center, radius = 1200) {
  radius = Math.min(1800, Math.max(500, Number(radius) || 1200));
  const left = Math.max(0, Math.floor(center.x - radius)), top = Math.max(0, Math.floor(center.y - radius));
  const right = Math.min(map.width, Math.ceil(center.x + radius)), bottom = Math.min(map.height, Math.ceil(center.y + radius));
  return { left, top, right, bottom };
}

// Cover the visible rectangle at a suitable pyramid level instead of cropping
// a fixed 3,600-pixel square out of very large maps such as Hai Van Bay.
export async function buildViewportPatch({context,map,bounds,root,output,notify,signal}) {
  const {left,top,width,height}=bounds||{};
  if(![left,top,width,height].every(Number.isFinite)||left<0||top<0||width<=0||height<=0||left+width>map.width+1e-6||top+height>map.height+1e-6)throw new Error('Vùng ảnh đang xem không hợp lệ.');
  const fits=level=>{const w=Math.ceil(width*level.width/map.width)+2,h=Math.ceil(height*level.height/map.height)+2;return w<=4096&&h<=4096&&w*h<=16000000;};
  const level=[...map.levels].reverse().find(fits)||map.levels[0],sx=level.width/map.width,sy=level.height/map.height;
  const x0=Math.max(0,Math.floor(left*sx)),y0=Math.max(0,Math.floor(top*sy)),x1=Math.min(level.width,Math.ceil((left+width)*sx)),y1=Math.min(level.height,Math.ceil((top+height)*sy));
  await stitch({context,map,level,left:x0,top:y0,right:x1,bottom:y1,root,output,notify,signal});
  return{left:x0/sx,top:y0/sy,width:(x1-x0)/sx,height:(y1-y0)/sy,pixelWidth:x1-x0,pixelHeight:y1-y0};
}

async function stitch({context,map,level,left,top,right,bottom,root,output,notify=()=>{},signal}) {
  const size=level.tileSize;
  const col0 = Math.floor(left / size), row0 = Math.floor(top / size);
  const col1 = Math.floor((right - 1) / size), row1 = Math.floor((bottom - 1) / size);
  const cache = join(root, 'tiles', map.id);
  await mkdir(cache, { recursive: true });
  const tasks = [];
  for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) tasks.push({ row, col });
  let completed = 0; const composites = [];
  for (let start = 0; start < tasks.length; start += 4) {
    signal?.throwIfAborted();
    const batch = await Promise.all(tasks.slice(start, start + 4).map(async ({ row, col }) => {
      const url = tileUrl(level.url, row + map.baseIndex, col + map.baseIndex);
      const file = join(cache, createHash('sha256').update(url).digest('hex') + '.jpg');
      let buffer;
      try { buffer = await readFile(file); }
      catch (e) {
        if (e.code !== 'ENOENT') throw e;
        const response = await context.request.get(url, { timeout: 30000 });
        if (!response.ok()) throw new Error(`Không tải được ô ảnh (${row}, ${col}): ${response.status()}.`);
        buffer = await response.body();
        await writeFile(file, buffer);
      }
      signal?.throwIfAborted();
      notify(`Tải vùng mặt bằng ${++completed}/${tasks.length} ô ảnh`);
      return { input: buffer, left: (col - col0) * size, top: (row - row0) * size };
    }));
    composites.push(...batch);
  }
  const width = right - left, height = bottom - top;
  // Sharp applies extract before composite in one pipeline. Materialize first so
  // the crop origin really matches the returned left/top, including partial tiles.
  const assembled = await sharp({ create: { width: (col1 - col0 + 1) * size, height: (row1 - row0 + 1) * size,
    channels: 3, background: '#ffffff' } }).composite(composites)
    .removeAlpha().raw().toBuffer({resolveWithObject:true});
  await sharp(assembled.data,{raw:assembled.info}).extract({ left: left - col0 * size, top: top - row0 * size, width, height }).png().toFile(output);
  return { left, top, width, height };
}
