'use strict';
/**
 * 三分之二平均数（Keynesian beauty contest）—— 服务器，零依赖，纯内存
 *
 * 规则：每人每轮选一个 0–100 的整数 → 全场平均数 × 2/3 = 目标值 → 最接近的人赢这一轮。
 *       共 4 轮，每轮「30 秒提交 + 20 秒揭晓」。
 * 计分：每轮按距离排名：第 1 名 10 分；2–5 名 6 分；6–20 名 3 分；其余提交了的人 1 分；未提交 0 分。
 *       距离相同 → 提交更早的排前。4 轮总分定最终名次。
 * 奖品：主奖 = 总分第 1；次奖 = 总分第 2–5；完成奖 = 4 轮都提交的人里抽 20 人（不含主奖/次奖得主）。
 *
 * 接口（/api/avg23/...）
 *   POST /join    { code }  → { pid, state }
 *   GET  /me?pid=                       → 玩家状态
 *   POST /pick    { pid, round, value, ack: true } → 立即确认；省略 ack 兼容长轮询
 *   GET  /board                         → 大屏状态（提交阶段绝不返回任何人的数字）
 *   POST /control { action, key }       → start / draw / reset
 */

const crypto = require('node:crypto');
const bank = require('../../lib/bank');
const bankRoute = require('../../lib/bankroute');
const roundControl = require('../../lib/round-control');
const awards = require('../../lib/awards');
const prizes = require('../../lib/prizes');

const SUBMIT_MS = Number(process.env.AVG23_SUBMIT_MS || 30000);
const REVEAL_MS = Number(process.env.AVG23_REVEAL_MS || 20000);
const ROUND_MS = SUBMIT_MS + REVEAL_MS;
const ROUNDS = Number(process.env.AVG23_ROUNDS || 4);
const HOST_KEY = require('../../lib/stage').gameKey('avg23');
const DONE_PRIZE_N = 20;

const G = {
  phase: 'idle',        // idle | playing | ended
  startAt: 0,
  players: new Map(),   // pid -> { pid, name, table, picks: [{round, value, at, dist, rank, points}], score, distSum }
  byCode: new Map(),    // 工号 -> pid（误退出后重新扫码能接回进度）
  picks: new Map(),     // round -> Map(pid -> { value, at })
  results: [],          // 每轮结算结果
  closed: new Set(),
  waiters: new Map(),   // round -> [{ pid, res, timer }]
  phaseWaiters: [],
  drawn: null,
  drawing: null,          // 抽奖滚动中：{ at, poolNames }
  timer: null,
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
    req.on('data', (c) => { buf += c; if (buf.length > 4096) { fin({}); req.destroy(); } });
    req.on('end', () => { try { fin(JSON.parse(buf || '{}')); } catch { fin({}); } });
    req.on('error', () => fin({}));
  });
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- 时间线 ----------
function elapsed() { return Date.now() - G.startAt; }
function roundIndexNow() {
  if (G.phase !== 'playing') return -1;
  const el = elapsed();
  if (el < 0) return -1;
  return Math.floor(el / ROUND_MS);
}
function roundWindow(r) {
  const start = G.startAt + r * ROUND_MS;
  return { start, submitEnd: start + SUBMIT_MS, end: start + ROUND_MS };
}
function pickCount(r) {
  const m = G.picks.get(r);
  return m ? m.size : 0;
}

// ---------- 结算一轮 ----------
function pointsFor(pos) {           // pos 从 1 开始
  if (pos === 1) return 10;
  if (pos <= 5) return 6;
  if (pos <= 20) return 3;
  return 1;
}

function settleRound(r) {
  if (r < 0 || r >= ROUNDS || G.closed.has(r)) return;
  G.closed.add(r);
  const m = G.picks.get(r) || new Map();
  const hist = new Array(21).fill(0);          // 每 5 一个桶：0-4, 5-9, ... 95-100
  let sum = 0;
  let n = 0;
  for (const p of m.values()) {
    sum += p.value;
    n += 1;
    hist[Math.min(20, Math.floor(p.value / 5))] += 1;
  }
  const average = n ? sum / n : 0;
  const target = average * 2 / 3;

  const list = [...m.entries()].map(([pid, p]) => {
    const pl = G.players.get(pid);
    return { pid, value: p.value, at: p.at, name: pl ? pl.name : '—', table: pl ? pl.table : '', dist: Math.abs(p.value - target) };
  }).sort((a, b) => (a.dist - b.dist) || (a.at - b.at));

  list.forEach((x, i) => {
    x.pos = i + 1;
    x.points = pointsFor(i + 1);
    const pl = G.players.get(x.pid);
    if (pl) {
      pl.score += x.points;
      pl.distSum += x.dist;
      pl.picks.push({ round: r, value: x.value, at: x.at, dist: x.dist, pos: x.pos, points: x.points });
    }
  });

  const result = {
    round: r,
    submitted: n,
    average,
    target,
    hist,
    top: list.slice(0, 5).map((x) => ({ name: x.name, table: x.table, value: x.value, dist: x.dist, pos: x.pos, points: x.points })),
    scored: list.length,
  };
  G.results[r] = result;
  G.checkpoint();

  // 唤醒等在这一轮上的请求
  const positions = new Map(standings().map((p, i) => [p.pid, i + 1]));
  const waiting = G.waiters.get(r) || [];
  G.waiters.set(r, []);
  for (const w of waiting) {
    clearTimeout(w.timer);
    const pl = G.players.get(w.pid);
    try {
      if (pl && !w.res.writableEnded) json(w.res, 200, { ok: true, ...playerResult(pl, r, positions.get(pl.pid)) });
    } catch { /* */ }
  }
}

function playerResult(p, round, rank) {
  const result = G.results[round];
  if (!result || !G.closed.has(round)) return null;
  const mine = p.picks.find((pick) => pick.round === round);
  return {
    round, value: mine?.value ?? null, average: result.average, target: result.target,
    dist: mine?.dist ?? null, pos: mine?.pos ?? null, points: mine?.points ?? 0,
    submitted: result.submitted, top: result.top, hist: result.hist,
    totalScore: p.score, totalRank: rank, isLast: round === ROUNDS - 1,
  };
}

function tick() {
  if (G.phase !== 'playing') return;
  const el = elapsed();
  if (el < 0) return;
  const r = Math.floor(el / ROUND_MS);
  if (r >= ROUNDS) {
    for (let i = 0; i < ROUNDS; i += 1) settleRound(i);
    G.phase = 'ended'; G.checkpoint();
    return;
  }
  if (r > 0 && !G.closed.has(r - 1)) settleRound(r - 1);
  if (el - r * ROUND_MS >= SUBMIT_MS + 200) settleRound(r);   // 提交时间一到就结算
}

function ensureTimer() {
  if (G.timer) return;
  G.timer = setInterval(tick, 250);
  if (G.timer.unref) G.timer.unref();
}
function stopTimer() {
  if (G.timer) { clearInterval(G.timer); G.timer = null; }
}

// ---------- 排名 ----------
function rankCmp(a, b) {
  return (b.score - a.score) || (a.distSum - b.distSum) || (a.joinedAt - b.joinedAt);
}

function standings() {
  return [...G.players.values()].sort(rankCmp);
}
function rankOf(pid) {
  const player = G.players.get(pid);
  if (!player) return null;
  let rank = 1;
  let earlier = true;
  for (const p of G.players.values()) {
    if (p === player) { earlier = false; continue; }
    const order = rankCmp(p, player);
    if (order < 0 || (order === 0 && earlier)) rank += 1;
  }
  return rank;
}

// ---------- 状态 ----------
function playerState(p) {
  const r = roundIndexNow();
  const inRange = r >= 0 && r < ROUNDS;
  const win = inRange ? roundWindow(r) : null;
  const now = Date.now();
  const myPick = inRange && G.picks.get(r) ? (G.picks.get(r).get(p.pid) || null) : null;
  return {
    pid: p.pid, code: p.code, name: p.name, dept: p.dept || '', table: p.table,
    phase: G.phase, now,
    startAt: G.startAt,
    round: inRange ? r : (G.phase === 'ended' ? ROUNDS - 1 : -1),
    roundCount: ROUNDS,
    sub: win ? (now < win.submitEnd + 200 ? 'submit' : 'reveal') : null,
    submitEndsAt: win ? win.submitEnd : 0,
    roundEndsAt: win ? win.end : 0,
    submitMs: SUBMIT_MS, revealMs: REVEAL_MS,
    myPick: myPick ? { value: myPick.value } : null,
    score: p.score,
    rank: rankOf(p.pid),
    joined: G.players.size,
    picks: p.picks,
    drawn: G.drawn ? drawnFor(p.pid) : null,
  };
}

function drawnFor(pid) { return awards.wonIn(G.drawn, pid); }

function boardState() {
  const r = roundIndexNow();
  const inRange = r >= 0 && r < ROUNDS;
  const now = Date.now();
  const win = inRange ? roundWindow(r) : null;
  const sub = win ? (now < win.submitEnd + 200 ? 'submit' : 'reveal') : null;
  const res = inRange ? G.results[r] : null;
  const showResult = sub === 'reveal' && res ? res : null;
  return {
    phase: G.phase, startAt: G.startAt,
    now,
    round: inRange ? r : (G.phase === 'ended' ? ROUNDS - 1 : -1),
    roundCount: ROUNDS,
    sub,
    submitEndsAt: win ? win.submitEnd : 0,
    roundEndsAt: win ? win.end : 0,
    submitMs: SUBMIT_MS, revealMs: REVEAL_MS,
    eligible: G.phase === 'ended' ? [...G.players.values()].filter(p => participated(p)).length : undefined,
    joined: G.players.size,
    submittedNow: inRange ? pickCount(r) : 0,
    result: showResult,
    history: G.results.filter(Boolean).map((x) => ({ round: x.round, submitted: x.submitted, average: x.average, target: x.target })),
    // 进行中的这一轮已经提交、但还没结算的人也进排行（否则提交阶段榜单是空的）
    standings: standings().filter((p) => p.picks.length > 0 || (inRange && G.picks.get(r) && G.picks.get(r).has(p.pid))).slice(0, 12)
      .map((p) => {
        const pending = inRange && !G.closed.has(r) && G.picks.get(r) && G.picks.get(r).has(p.pid) ? 1 : 0;
        return { name: p.name, table: p.table, score: p.score, rounds: p.picks.length + pending };
      }),
    drawn: drawingNow() ? null : G.drawn,
    pausedAt: G.pausedAt, saveError: G.saveError,
    drawing: drawingNow(),
  };
}

// ---------- 开奖 ----------
function prizePick(tier, idx, fallback) {
  const arr = bank.prizesFor('avg23', tier);
  if (!arr || !arr.length) return fallback;
  return arr[Math.min(idx, arr.length - 1)] || fallback;
}

// 滚动超过 3 分钟自动作废（主持人忘了点「停」时，大屏不会一直滚下去）
const DRAW_MAX_MS = 180000;
function drawingNow() {
  if (!G.drawing) return null;
  if (Date.now() - G.drawing.at > DRAW_MAX_MS) { G.drawing = null; return null; }
  return G.drawing;
}

// 抽奖滚动时大屏上滚的名字池（纯视觉效果；中奖名单在 drawStop 那一刻才由服务端算出）
function rollPool() {
  const names = [...G.players.values()].filter((p) => participated(p)).map((p) => p.name).filter(Boolean);
  for (let i = names.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = names[i]; names[i] = names[j]; names[j] = t;
  }
  return names.slice(0, 80);
}

// 提交过就算参与：已结算的记在 p.picks 里，正在进行的那一轮记在 G.picks 里
function participated(p) {
  if (p.picks.length > 0) return true;
  for (const m of G.picks.values()) if (m.has(p.pid)) return true;
  return false;
}

function computeDraw() {
  // 至少提交过 1 轮才算参与；按总分 → 距离和 → 入场时间排名
  const ranked = [...G.players.values()]
    .filter(participated)
    .sort(rankCmp)
    .map((p) => ({ pid: p.pid, name: p.name, code: p.code || '', dept: p.dept || '', table: p.table || '', score: p.score, extra: `${p.score} 分`,
      rankKey: `${p.score}|${p.distSum}` }));   // 分数 + 距离和都相同 = 完全并列 → 抽签
  return awards.buildDraw({ slug: 'avg23', ranked, totalPlayers: G.players.size, defaults: prizes.DEFAULTS.avg23 });
}

// ---------- HTTP ----------
async function handle(req, res, ctx) {
  const path = ctx.path || '/';
  const m = ctx.method;

  if (await bankRoute.handle(req, res, ctx, { slug: 'avg23', key: HOST_KEY, hasQuestions: false })) return;

  if (path === '/config' && m === 'GET') {
    const s = bank.stats('avg23');
    return json(res, 200, { ok: true, rosterEnabled: s.rosterEnabled, rosterCount: s.rosterCount });
  }

  if (path === '/join' && m === 'POST') {
    const body = await readJson(req);
    if (body.fromLobby && require('../../lib/stage').get().current !== 'avg23') return json(res, 409, { ok: false, error: 'stage_changed' });
    const { code, name, dept, error } = bank.playerIdentity(body.code);
    if (error) return json(res, error === 'not_in_roster' ? 403 : 400, { ok: false, error });
    let p = G.players.get(G.byCode.get(code));
    const restored = !!p;
    if (!p) {
      p = {
        pid: crypto.randomBytes(9).toString('base64url'),
        code, name, dept, table: dept,
        picks: [], score: 0, distSum: 0, joinedAt: Date.now(),
      };
      G.players.set(p.pid, p);
      G.byCode.set(code, p.pid);
    } else {
      p.name = name;
      p.dept = dept;
      p.table = dept;
    }
    return json(res, 200, { ok: true, pid: p.pid, restored, state: playerState(p) });
  }

  if (path === '/me' && m === 'GET') {
    tick();
    const p = G.players.get(ctx.query.get('pid') || '');
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    const state = playerState(p);
    const round = ctx.query.get('result');
    const result = round === null ? null : playerResult(p, Number(round), state.rank);
    return json(res, 200, { ok: true, state, ...(result && { result }) });
  }

  if (path === '/wait' && m === 'GET') {
    const p = G.players.get(ctx.query.get('pid') || '');
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (G.phase !== 'idle') return json(res, 200, { ok: true, state: playerState(p) });
    const w = { pid: p.pid, res, timer: null };
    w.timer = setTimeout(() => {
      G.phaseWaiters = G.phaseWaiters.filter((x) => x !== w);
      if (!res.writableEnded) json(res, 200, { ok: true, pending: true, state: playerState(p) });
    }, 55000);
    G.phaseWaiters.push(w);
    res.on('close', () => {
      clearTimeout(w.timer);
      G.phaseWaiters = G.phaseWaiters.filter((x) => x !== w);
    });
    return undefined;
  }

  if (path === '/pick' && m === 'POST') {
    const body = await readJson(req);
    const p = G.players.get(body.pid);
    const r = Number(body.round);
    const value = Number(body.value);
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (!Number.isInteger(value) || value < 0 || value > 100) return json(res, 400, { ok: false, error: 'bad_value' });
    tick();
    const cur = roundIndexNow();
    if (G.phase !== 'playing' || cur !== r || r < 0 || !Number.isInteger(r)) {
      return json(res, 409, { ok: false, error: 'closed', state: playerState(p) });
    }
    const win = roundWindow(r);
    if (G.closed.has(r) || Date.now() >= win.submitEnd + 200) return json(res, 409, { ok: false, error: 'too_late', state: playerState(p) });

    let map = G.picks.get(r);
    if (!map) { map = new Map(); G.picks.set(r, map); }
    if (map.has(p.pid)) return json(res, 409, { ok: false, error: 'already', state: playerState(p) });
    map.set(p.pid, { value, at: Date.now() });
    if (body.ack === true) return json(res, 200, { ok: true, round: r, value });

    // 长轮询：挂到本轮揭晓
    const w = { pid: p.pid, res, timer: null };
    w.timer = setTimeout(() => {
      const arr = (G.waiters.get(r) || []).filter((x) => x !== w);
      G.waiters.set(r, arr);
      if (!res.writableEnded) json(res, 200, { ok: true, pending: true, state: playerState(p) });
    }, ROUND_MS + 15000);
    const arr = G.waiters.get(r) || [];
    arr.push(w);
    G.waiters.set(r, arr);
    res.on('close', () => {
      clearTimeout(w.timer);
      G.waiters.set(r, (G.waiters.get(r) || []).filter((x) => x !== w));
    });
    return undefined;
  }

  if (path === '/board' && m === 'GET') {
    tick();
    const data = boardState();
    if (ctx.query.has('venue')) require('../../lib/venue').project('avg23', data);
    return json(res, 200, data);
  }

  if (path === '/control' && m === 'POST') {
    const body = await readJson(req);
    if (String(body.key || '') !== HOST_KEY) return json(res, 403, { ok: false, error: 'bad_key' });
    const action = body.action;
    res.once('finish', () => {
      if (res.statusCode === 200) require('../../lib/venue').record('avg23', action);
    });
    const result = roundControl('avg23', G, body, drawingNow, rollPool, computeDraw);
    if (result) return json(res, result.status, result.data);
    if (action === 'start') {
      for (const p of G.players.values()) { p.picks = []; p.score = 0; p.distSum = 0; }
      G.picks = new Map();
      G.waiters = new Map();
      G.results = [];
      G.closed = new Set();
      G.drawn = null; G.drawing = null;
      G.startAt = Date.now() + 1500;
      G.phase = 'playing';
      G.checkpoint();
      ensureTimer();
      const pw = G.phaseWaiters;
      G.phaseWaiters = [];
      for (const w of pw) {
        clearTimeout(w.timer);
        const pl = G.players.get(w.pid);
        try { if (pl && !w.res.writableEnded) json(w.res, 200, { ok: true, state: playerState(pl) }); } catch { /* */ }
      }
      return json(res, 200, { ok: true, state: boardState() });
    }
    if (action === 'reset') {
      stopTimer();
      for (const list of G.waiters.values()) for (const w of list) {
        clearTimeout(w.timer);
        json(w.res, 200, { ok: false, error: 'reset' });
      }
      G.phase = 'idle'; G.startAt = 0;
      G.players = new Map(); G.byCode = new Map();
      G.picks = new Map(); G.waiters = new Map();
      G.results = []; G.closed = new Set(); G.drawn = null; G.drawing = null;
      for (const w of G.phaseWaiters) {
        clearTimeout(w.timer);
        try { if (!w.res.writableEnded) json(w.res, 200, { ok: false, error: 'reset' }); } catch { /* */ }
      }
      G.phaseWaiters = [];
      delete G.pausedAt; G.checkpoint();
      return json(res, 200, { ok: true, state: boardState() });
    }
    return json(res, 400, { ok: false, error: 'bad_action' });
  }

  return json(res, 404, { ok: false, error: 'not_found' });
}

require('../../lib/checkpoint')('avg23', G, [SUBMIT_MS, REVEAL_MS, ROUNDS], ensureTimer);
module.exports = handle;
module.exports.state = G;
