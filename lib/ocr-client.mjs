import { spawn } from 'node:child_process';

// One reader in one process: jobs are serialized to avoid competing CPU models.
export class OcrClient {
  constructor(command, args, { idleMs = 300000, env = process.env } = {}) {
    Object.assign(this, { command, args, idleMs, env });
    this.tail = Promise.resolve();
  }
  read(body, notify = () => {}, signal) {
    const next = this.tail.then(() => {
      signal?.throwIfAborted();
      return this.request(body, notify, signal);
    });
    this.tail = next.catch(() => {});
    return next;
  }
  request(body, notify, signal) {
    clearTimeout(this.idle);
    return new Promise((resolve, reject) => {
      const finish = (error, result) => {
        signal?.removeEventListener('abort', cancel);
        this.active = null;
        if (error) this.close();
        else {
          this.idle = setTimeout(() => this.close(), this.idleMs);
          this.idle.unref();
          this.reference(false);
        }
        error ? reject(error) : resolve(result);
      };
      const cancel = () => finish(new Error('Đã dừng dò mã.'));
      this.active = { finish, notify };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        this.ensureProcess();
        this.reference(true);
        this.child.stdin.write(JSON.stringify(body) + '\n', error => {
          if (error && this.active?.finish === finish) finish(error);
        });
      } catch (error) { finish(error); }
    });
  }
  ensureProcess() {
    if (this.child) return;
    const child = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: this.env,
    });
    this.child = child;
    let buffer = '', diagnostics = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { diagnostics = (diagnostics + text).slice(-2000); });
    child.stdin.on('error', error => fail(error));
    const fail = error => {
      if (this.child !== child) return;
      this.active?.finish(error);
      this.close();
    };
    child.on('error', fail);
    child.on('close', () => fail(new Error(diagnostics || 'Bộ nhận diện đã dừng trước khi trả kết quả. Hãy dò lại.')));
    child.stdout.on('data', chunk => {
      if (this.child !== child) return;
      buffer += chunk;
      let pos;
      while ((pos = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, pos); buffer = buffer.slice(pos + 1);
        let item;
        try { item = JSON.parse(line); } catch { continue; }
        if (!this.active) continue;
        if (item.type === 'progress') this.active.notify(item.message);
        if (item.type === 'error') this.active.finish(new Error(item.message));
        if (item.type === 'result') {
          if (Array.isArray(item.candidates)) this.active.finish(null, item.candidates);
          else this.active.finish(new Error('Kết quả OCR không hợp lệ.'));
        }
      }
    });
  }
  reference(keepAlive) {
    const method = keepAlive ? 'ref' : 'unref';
    for (const handle of [this.child, this.child?.stdin, this.child?.stdout, this.child?.stderr]) handle?.[method]?.();
  }
  close() {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = null;
    // Windows virtualenv launchers may have a second Python process. Stop
    // that process too when an OCR request is cancelled.
    if (child?.pid && child.exitCode === null && process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => child.kill());
      killer.on('exit', code => { if (code) child.kill(); });
      killer.unref();
    } else child?.kill();
    if (this.active) this.active.finish(new Error('Bộ nhận diện đã đóng.'));
  }
}
