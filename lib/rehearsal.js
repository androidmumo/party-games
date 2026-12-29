'use strict';
// 每次彩排用独立模块实例和临时目录。只转发主持台和大屏接口，失效的链接绝不回退到正式场。
const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const stage = require('./stage');
let session;

function dispose(s) {
  if (s === session) session = null;
  clearTimeout(s.expiry);
  for (const finish of s.pending.values()) finish({ ok: false, error: 'expired' });
  s.pending.clear();
  fs.rm(s.dir, { recursive: true, force: true }, err => {
    if (err) console.error('[rehearsal] 清理失败', err.message);
  });
}

function send(s, url, body) {
  clearTimeout(s.expiry);
  s.expiry = setTimeout(() => s.worker.terminate(), 2 * 3600000).unref();
  return new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      s.pending.delete(id);
      resolve({ ok: false, error: 'timeout' });
    }, 9000);
    s.pending.set(id, result => { clearTimeout(timer); resolve(result); });
    s.worker.postMessage({ id, url, body });
  });
}

async function open(body) {
  if (!stage.keyOk(body.key)) return { ok: false, error: 'bad_key' };
  if (body.action === 'exit') {
    if (session && session.id === body.id) await session.worker.terminate();
    return { ok: true };
  }
  if (body.action !== 'enter' || ![50,100,300].includes(body.size)) return { ok: false, error: 'invalid' };
  if (session) return { ok: true, id: session.id, size: session.size };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-demo-'));
  const worker = new Worker(path.join(__dirname, 'simulator.js'), {
    workerData: { size: body.size },
    env: { ...process.env, DATA_DIR: dir, SHAKE_MS: '10000', MINORITY_ROUNDS: '3', MINORITY_ROUND_MS: '6500',
      MINORITY_REVEAL_MS: '2200', AVG23_ROUNDS: '2', AVG23_SUBMIT_MS: '6500', AVG23_REVEAL_MS: '2200',
      XINDONG_SLOT_MS: '7500', XINDONG_ANSWER_MS: '5500' },
  });
  const s = session = { id: randomUUID(), dir, worker, pending: new Map(), size: body.size };
  worker.on('message', ({ id, result }) => {
    s.pending.get(id)?.(result);
    s.pending.delete(id);
  });
  worker.on('error', err => console.error('[rehearsal]', err.message));
  worker.on('exit', () => dispose(s));
  const ready = await send(s, '/api/stage');
  if (!ready.ok) { await worker.terminate(); return ready; }
  return { ok: true, id: s.id, size: s.size };
}

function route(pathname, query, body) {
  const match = pathname.match(/^\/api\/demo\/([a-f0-9-]+)\/(stage(?:\/control)?|venue|(?:shake|minority|avg23|xindong)\/(?:board|screen|control|bank\/(?:data|winners)))$/);
  if (!session || !match || session.id !== match[1]) return { ok: false, error: 'expired' };
  return send(session, '/api/' + match[2] + '?' + query.toString(), body);
}
module.exports = { open, route };
