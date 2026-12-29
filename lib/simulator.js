'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { Readable, Writable } = require('node:stream');
const bank = require('./bank');
const stage = require('./stage');
const server = require('../server');

// 用真实路由模拟报名、摇动、投票、答题和选数，无额外监听端口。
function call(url, body) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
      method: body ? 'POST' : 'GET', url, headers: {},
    });
    const chunks = [];
    const res = new Writable({ write(chunk, enc, done) { chunks.push(chunk); done(); } });
    res.writeHead = status => { res.statusCode = status; };
    res.on('error', reject);
    res.on('finish', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch (err) { reject(err); }
    });
    server.emit('request', req, res);
  });
}

const codes = Array.from({ length: workerData.size }, (_, i) => 'DEMO' + String(i + 1).padStart(3, '0'));
bank.setRoster(codes.map((code, i) => [code, '彩排' + (i + 1) + '号', (i % 10 + 1) + '桌'].join(',')).join('\n'));
const players = new Map();
async function seed(slug) {
  const roster = await Promise.all(codes.map(code => call('/api/' + slug + '/join', { code })));
  if (!roster.every(r => r.ok)) throw new Error('seed failed');
  players.set(slug, roster.map(p => p.pid));
}
const ready = Promise.all(stage.GAMES.map(seed));
parentPort.on('message', async ({ id, url, body }) => {
  try {
    await ready;
    const result = await call(url, body);
    if (result.ok && body?.action === 'reset' && url.includes('/control?')) await seed(url.split('/')[2]);
    parentPort.postMessage({ id, result });
  } catch { parentPort.postMessage({ id, result: { ok: false, error: 'rehearsal_failed' } }); }
});

let running = false;
setInterval(async () => {
  if (running) return;
  const slug = stage.get().current;
  const g = require('../apps/' + slug + '/api').state;
  if (!['playing', 'voting'].includes(g.phase)) return;
  running = true;
  try {
    const api = '/api/' + slug + '/';
    const s = await call(api + (slug === 'minority' ? 'screen' : 'board'));
    const roll = n => Math.floor(Math.random() * n);
    await Promise.all(players.get(slug).map((pid, i) => {
      if (slug === 'shake') {
        const elapsed = s.now - s.startAt;
        if (elapsed > 0) return call(api + 'shake', { pid, count: Math.floor(elapsed / (110 + i % 180)), startAt: s.startAt });
      } else if (slug === 'minority' && s.phase === 'voting' && g.players.get(pid)?.alive && !g.votes.get(s.round)?.has(pid)) {
        if (roll(4) === 0) return call(api + 'vote', { pid, round: s.round, choice: roll(2) ? 'A' : 'B', ack: true });
      } else if (slug === 'avg23' && s.sub === 'submit' && !g.picks.get(s.round)?.has(pid)) {
        if (roll(4) === 0) return call(api + 'pick', { pid, round: s.round, value: roll(101), ack: true });
      } else if (slug === 'xindong' && s.sub === 'answer' && !g.answers.get(s.questionIndex)?.has(pid)) {
        if (roll(4) === 0) return call(api + 'answer', { pid, q: s.questionIndex, choice: roll(4), ack: true });
      }
    }));
  } finally { running = false; }
}, 350);
