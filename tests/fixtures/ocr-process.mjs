import readline from 'node:readline';
let requests = 0;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const body = JSON.parse(line);
  if (body.crash) process.exit(2);
  if (body.error) { console.log(JSON.stringify({ type: 'error', message: 'OCR fixture error' })); continue; }
  await new Promise(resolve => setTimeout(resolve, body.delay || 0));
  console.log(JSON.stringify({ type: 'progress', message: 'Đọc mã trên ảnh' }));
  const result = JSON.stringify({ type: 'result', candidates: [{ code: body.code, x: body.x, pid: process.pid, request: ++requests }] });
  process.stdout.write(result.slice(0, 12));
  process.stdout.write(result.slice(12) + '\n');
}
