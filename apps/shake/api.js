'use strict';
/**
 * 摇一摇（热场小游戏）—— 服务器，零依赖，纯内存
 *
 * 规则：主持人点「开始」后全场摇手机，30 秒内摇动次数多的排前面。
 *       摇不到传感器的人可以狂点屏幕上的按钮，次数同样算数。
 * 奖品：只有「参与奖」一档 —— 冠亚季军之外的人里，排名靠前的一半（前 50%）随机抽。
 *       （统一奖项模型见 lib/awards.js；各场次互相独立，别的游戏得过奖的人这一局照样能中）
 *
 * 接口（/api/shake/...）
 *   POST /join    { code }   → { pid, state }   人员库启用时只认名单里的人
 *   POST /shake  { pid, count, startAt }   → 上报「累计次数」（幂等：只取更大值，防丢包/重放）
 *   GET  /me?pid=                 → 自己的次数和名次
 *   GET  /board                   → 大屏 / 控制台状态
 *   POST /control { action, key } → start / reset / drawStart / drawStop / drawCancel / resume
 *
 * 环境变量：SHAKE_MS（默认 60000）、SHAKE_KEY（默认沿用 STAGE_KEY）
 */

const crypto = require('node:crypto');
const bank = require('../../lib/bank');
const bankRoute = require('../../lib/bankroute');
const roundControl = require('../../lib/round-control');
const awards = require('../../lib/awards');
const prizes = require('../../lib/prizes');

const SLUG = 'shake';
const HOST_KEY = require('../../lib/stage').gameKey('shake');
const SHAKE_MS = Number(process.env.SHAKE_MS || 30000);
const DRAW_MAX_MS = 180000;      // 滚动超过 3 分钟没人点停，自动作废

const G = {
  phase: 'idle',                 // idle | playing | ended
  startAt: 0,
  endsAt: 0,
  players: new Map(),            // pid -> { pid, code, name, joinedAt }
  byCode: new Map(),             // 工号 -> pid
  lastReport: new Map(),
  counts: new Map(),             // pid -> 累计摇动次数
  timer: null,
  drawing: null,                 // 抽奖滚动中：{ at, poolNames }
  drawn: null,                   // 开奖结果
};

// ---------- 小工具 ----------
function json(res, code, body) {
  if (res.writableEnded) return;
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readJson(req) {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c) => { buf += c; if (buf.length > 64 * 1024) { fin({}); req.destroy(); } });
    req.on('end', () => { try { fin(JSON.parse(buf || '{}')); } catch { fin({}); } });
    req.on('error', () => fin({}));
  });
}
const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

function stopTimer() { if (G.timer) { clearInterval(G.timer); G.timer = null; } }
function tick() {
  if (G.phase !== 'playing') return;
  if (Date.now() >= G.endsAt) { G.phase = 'ended'; G.checkpoint(); stopTimer(); }
}
function ensureTimer() {
  if (G.timer) return;
  G.timer = setInterval(tick, 250);
  G.timer.unref && G.timer.unref();
}


// ---------- 排名 ----------
function countOf(pid) { return G.counts.get(pid) || 0; }
function ranked() {
  return [...G.players.values()]
    .filter((p) => countOf(p.pid) > 0)                       // 摇过才算参与
    .sort((a, b) => (countOf(b.pid) - countOf(a.pid)) || (a.joinedAt - b.joinedAt));
}
let snapshot;
function leaderboard() {
  const now = Date.now();
  if (!snapshot || snapshot.counts !== G.counts || snapshot.phase !== G.phase ||
      (!snapshot.size && G.counts.size) || now - snapshot.at >= 300) {
    const list = ranked();
    const ranks = new Map(list.map((p, i) => [p.pid, i + 1]));
    const total = [...G.counts.values()].reduce((sum, n) => sum + n, 0);
    snapshot = { at: now, phase: G.phase, counts: G.counts, size: G.counts.size, ranks, list, total };
  }
  return snapshot;
}
function rankOf(pid) { return leaderboard().ranks.get(pid) || null; }

// ---------- 抽奖 ----------
function drawingNow() {
  if (!G.drawing) return null;
  if (Date.now() - G.drawing.at > DRAW_MAX_MS) { G.drawing = null; return null; }
  return G.drawing;
}
function rollPool() {
  const names = [...G.players.values()].filter((p) => countOf(p.pid) > 0).map((p) => p.name).filter(Boolean);
  for (let i = names.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    const t = names[i]; names[i] = names[j]; names[j] = t;
  }
  return names.slice(0, 80);
}
function computeDraw() {
  const list = ranked().map((p) => ({
    pid: p.pid, name: p.name, code: p.code || '', dept: p.dept || '',
    score: countOf(p.pid), extra: `${countOf(p.pid)} 次`,
    rankKey: `${countOf(p.pid)}`,          // 次数相同 = 完全并列 → 抽签
  }));
  return awards.buildDraw({ slug: SLUG, ranked: list, totalPlayers: G.players.size, defaults: prizes.DEFAULTS.shake });
}

// ---------- 状态 ----------
function playerState(p) {
  return {
    pid: p.pid, code: p.code || '', name: p.name, dept: p.dept || '',
    phase: G.phase, now: Date.now(), startAt: G.startAt, endsAt: G.endsAt, durationMs: SHAKE_MS,
    aheadOf: G.phase === 'ended' ? leaderboard().list.filter(other => countOf(other.pid) < countOf(p.pid)).length : undefined,
    participants: G.phase === 'ended' ? leaderboard().list.length : undefined,
    count: countOf(p.pid),
    rank: rankOf(p.pid),
    joined: G.players.size,
    drawn: awards.wonIn(G.drawn, p.pid),
  };
}
function boardState() {
  return {
    phase: G.phase,
    sub: G.phase === 'playing' ? 'shake' : null,
    now: Date.now(), startAt: G.startAt, endsAt: G.endsAt, durationMs: SHAKE_MS,
    eligible: G.phase === 'ended' ? [...G.players.values()].filter(p => countOf(p.pid) > 0).length : undefined,
    joined: G.players.size,
    shaking: leaderboard().list.length,
    total: leaderboard().total,
    top: leaderboard().list.slice(0, 12).map((p) => ({ name: p.name, count: countOf(p.pid) })),
    pausedAt: G.pausedAt, saveError: G.saveError,
    drawing: drawingNow(),
    drawn: drawingNow() ? null : G.drawn || null,
  };
}

// ---------- 路由 ----------
async function handle(req, res, ctx) {
  const path = ctx.path || '/';
  const m = ctx.method;
  const q = ctx.query;

  if (await bankRoute.handle(req, res, ctx, { slug: SLUG, key: HOST_KEY, hasQuestions: false })) return;

  if (path === '/join' && m === 'POST') {
    const body = await readJson(req);
    if (body.fromLobby && require('../../lib/stage').get().current !== 'shake') return json(res, 409, { ok: false, error: 'stage_changed' });
    const { code, name, dept, error } = bank.playerIdentity(body.code);
    if (error) return json(res, error === 'not_in_roster' ? 403 : 400, { ok: false, error });
    let p = G.players.get(G.byCode.get(code));
    const restored = !!p;
    if (!p) {
      p = {
        pid: crypto.randomBytes(9).toString('base64url'),
        code, name, dept,
        joinedAt: Date.now(),
      };
      G.players.set(p.pid, p);
      G.byCode.set(code, p.pid);
    } else {
      p.name = name;
      p.dept = dept;
    }
    return json(res, 200, { ok: true, pid: p.pid, restored, state: playerState(p) });
  }

  if (path === '/shake' && m === 'POST') {
    const body = await readJson(req);
    const p = G.players.get(body.pid);
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    tick();
    if (G.phase !== 'playing') return json(res, 409, { ok: false, error: 'not_playing', state: playerState(p) });
    const now = Date.now();
    if (body.startAt !== G.startAt || now < G.startAt || now >= G.endsAt) {
      return json(res, 409, { ok: false, error: 'outside_round', state: playerState(p) });
    }
    const n = body.count;
    if (!Number.isSafeInteger(n) || n < 0) return json(res, 400, { ok: false, error: 'bad_count' });
    const prev = countOf(p.pid);
    // 90ms per count, with a small delivery jitter allowance. Lost reports can catch up.
    const last = G.lastReport.get(p.pid) || G.startAt;
    const limit = Math.min(1 + Math.floor((now - G.startAt) / 90), prev + 4 + Math.floor((now - last) / 90));
    if (n > limit) return json(res, 409, { ok: false, error: 'rate_limit', state: playerState(p) });
    if (n > prev) {
      G.counts.set(p.pid, n);
      G.lastReport.set(p.pid, now);
    }
    return json(res, 200, { ok: true, count: countOf(p.pid), rank: rankOf(p.pid), total: leaderboard().total, state: playerState(p) });
  }

  if (path === '/me' && m === 'GET') {
    const p = G.players.get(q.get('pid') || '');
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    tick();
    return json(res, 200, { ok: true, state: playerState(p) });
  }

  if (path === '/board' && m === 'GET') {
    tick();
    const data = boardState();
    if (ctx.query.has('venue')) require('../../lib/venue').project('shake', data);
    return json(res, 200, data);
  }

  if (path === '/control' && m === 'POST') {
    const body = await readJson(req);
    if (String(body.key || '') !== HOST_KEY) return json(res, 403, { ok: false, error: 'bad_key' });
    const action = body.action;
    res.once('finish', () => {
      if (res.statusCode === 200) require('../../lib/venue').record('shake', action);
    });

    const result = roundControl('shake', G, body, drawingNow, rollPool, computeDraw);
    if (result) return json(res, result.status, result.data);
    if (action === 'start') {
      G.counts = new Map(); G.lastReport.clear();
      G.drawn = null;
      G.drawing = null;
      G.startAt = Date.now() + 3000;
      G.endsAt = G.startAt + SHAKE_MS;
      G.phase = 'playing';
      G.checkpoint();
      ensureTimer();
      return json(res, 200, { ok: true, state: boardState() });
    }
    if (action === 'reset') {
      stopTimer();
      G.phase = 'idle'; G.startAt = 0; G.endsAt = 0;
      G.players = new Map(); G.byCode = new Map(); G.counts = new Map(); G.lastReport.clear();
      G.drawing = null; G.drawn = null;
      delete G.pausedAt; G.checkpoint();
      return json(res, 200, { ok: true, state: boardState() });
    }
    return json(res, 400, { ok: false, error: 'bad_action' });
  }

  return json(res, 404, { ok: false, error: 'not_found' });
}

require('../../lib/checkpoint')('shake', G, [SHAKE_MS], ensureTimer);
module.exports = handle;
module.exports.state = G;
