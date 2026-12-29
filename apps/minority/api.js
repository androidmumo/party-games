'use strict';
/**
 * 少数派生存 —— 服务器端（零依赖，纯内存）
 *
 * 规则：
 *   每轮 8 秒，全场活着的人选 A 或 B；票少的那一边（少数派）的人存活，其余淘汰。
 *   平票 → 全存活。
 *   淘汰者可以押注下一轮的少数派，押中 +1 复活币，攒够 2 个自动复活（每人只能复活一次）。
 *   每 4 轮有一个「独裁者」，能实时看到当前分布。
 *   最后 3 轮会掺入服务器模拟的机器人，改变博弈结构。
 *
 * 接口（/api/minority/...）：
 *   POST /join    { code }             → { pid, state }
 *   POST /vote      { pid, choice, round, ack: true } → 立即确认；省略 ack 兼容长轮询
 *   POST /bet       { pid, choice }            → 淘汰者押注下一轮
 *   GET  /me?pid=                              → 玩家当前状态（刷新页面用）
 *   GET  /peek?pid=                            → 独裁者专用：实时分布
 *   GET  /screen                               → 大屏状态（不含实时分布，防泄露）
 *   POST /control   { action, key }            → start / next / reset（主持人）
 */

const crypto = require('node:crypto');
const bank = require('../../lib/bank');
const bankRoute = require('../../lib/bankroute');
const roundControl = require('../../lib/round-control');
const awards = require('../../lib/awards');
const prizes = require('../../lib/prizes');

const TOTAL_ROUNDS = Number(process.env.MINORITY_ROUNDS || 12);
const ROUND_MS = Number(process.env.MINORITY_ROUND_MS || 8000);
const REVEAL_MS = Number(process.env.MINORITY_REVEAL_MS || 3500);
const HOST_KEY = require('../../lib/stage').gameKey('minority');
const BOT_COUNT = Number(process.env.MINORITY_BOTS || 0);
const LIVES = Number(process.env.MINORITY_LIVES || 5);   // 每人几条命
const BOT_FROM = TOTAL_ROUNDS - 2;      // 仅最后两轮可启用机器人

const PROMPTS = [
  ['走左门', '走右门'],
  ['要钱', '要命'],
  ['喝奶茶', '喝咖啡'],
  ['早睡', '熬夜'],
  ['要加薪', '要假期'],
  ['先发制人', '后发制人'],
  ['甜粽子', '咸粽子'],
  ['现在出手', '再等等看'],
  ['火锅', '烧烤'],
  ['继续加班', '立刻下班'],
  ['信 AI', '信自己'],
  ['冲', '苟'],
];

// ---------- 状态 ----------
const S = {
  phase: 'idle',          // idle | voting | reveal | ended
  round: 0,
  roundStart: 0,
  roundEnd: 0,
  revealEnd: 0,
  prompt: PROMPTS[0],
  byCode: new Map(),
  players: new Map(),     // pid -> player
  votes: new Map(),       // round -> Map(pid -> 'A'|'B')
  bets: new Map(),        // pid -> 'A'|'B'（对下一轮的押注）
  waiters: [],            // 长轮询等待者 { pid, res, timer }
  phaseWaiters: [],       // 等“开赛”的连接（未开始时长时间挂着，避免轮询）
  history: [],            // 每轮结果
  result: null,           // 本轮揭示结果
  dictator: null,
  bots: 0,
  prevMajority: null,
  drawn: null,            // 开奖结果
  drawing: null,          // 抽奖滚动中：{ at, poolNames }
  timer: null,
};

function aliveList() { return [...S.players.values()].filter((p) => p.alive); }
function curVotes() { return S.votes.get(S.round) || new Map(); }


function resetAll() {
  if (S.timer) clearTimeout(S.timer);
  S.timer = null;
  for (const w of S.waiters) { try { if (!w.res.writableEnded) json(w.res, 200, { ok: false, error: 'reset' }); } catch { /* */ } }
  S.waiters = [];
  for (const w of S.phaseWaiters) {
    clearTimeout(w.timer);
    try { if (!w.res.writableEnded) json(w.res, 200, { ok: false, error: 'reset' }); } catch { /* */ }
  }
  S.phaseWaiters = [];
  S.phase = 'idle';
  S.round = 0;
  S.roundStart = 0;
  S.roundEnd = 0;
  S.revealEnd = 0;
  S.prompt = PROMPTS[0];
  S.drawn = null; S.drawing = null;
  S.players = new Map();
  S.byCode = new Map();
  S.votes = new Map();
  S.bets = new Map();
  S.history = [];
  S.result = null;
  S.dictator = null;
  S.bots = 0;
  S.prevMajority = null;
}

function startRound() {
  if (S.timer) clearTimeout(S.timer);
  S.round += 1;
  S.phase = 'voting';
  S.roundStart = Date.now();
  S.roundEnd = S.roundStart + ROUND_MS;
  S.prompt = PROMPTS[(S.round - 1) % PROMPTS.length];
  S.votes.set(S.round, new Map());
  S.result = null;
  S.bots = S.round > BOT_FROM ? BOT_COUNT : 0;

  // 复活（攒够 2 个币，且没复活过）
  for (const p of S.players.values()) {
    if (!p.alive && !p.revived && p.coins >= 2) {
      p.alive = true; p.lives = 1; p.revived = true; p.coins = 0; p.revivedAt = S.round;
    }
  }

  // 独裁者：每 4 轮一位
  S.dictator = null;
  if (S.round % 4 === 0) {
    const alive = aliveList();
    if (alive.length) S.dictator = alive[crypto.randomInt(alive.length)].pid;
  }

  // 唤醒等开赛的人
  const pw = S.phaseWaiters;
  S.phaseWaiters = [];
  for (const w of pw) {
    clearTimeout(w.timer);
    const p = S.players.get(w.pid);
    try { if (p && !w.res.writableEnded) json(w.res, 200, { ok: true, state: playerState(p) }); } catch { /* */ }
  }

  S.checkpoint();
  S.timer = setTimeout(endRound, ROUND_MS);
}

function endRound() {
  S.timer = null;
  const votes = curVotes();
  const counts = { A: 0, B: 0 };
  for (const v of votes.values()) counts[v] += 1;

  // 机器人投票：偏向上一轮的多数派（人越多越容易被带）
  const botVotes = { A: 0, B: 0 };
  for (let i = 0; i < S.bots; i += 1) {
    let pick;
    if (S.prevMajority && Math.random() < 0.62) pick = S.prevMajority;
    else pick = Math.random() < 0.5 ? 'A' : 'B';
    botVotes[pick] += 1;
  }

  const total = { A: counts.A + botVotes.A, B: counts.B + botVotes.B };
  // 平票、或者全场都挤在同一边（少的那边 0 票）→ 没有少数派，全员存活
  const tie = total.A === total.B || total.A === 0 || total.B === 0;
  const minority = tie ? null : (total.A < total.B ? 'A' : 'B');
  const majority = tie ? null : (minority === 'A' ? 'B' : 'A');

  // 结算存活
  const survivors = [];
  const eliminated = [];
  let penalized = 0;
  for (const p of S.players.values()) {
    if (!p.alive) continue;
    const v = votes.get(p.pid) || null;
    // 本轮中途才进来、还没赶上投票的：免死
    if (!v && p.joinedAt > S.roundStart) { survivors.push(p.pid); continue; }
    if (tie || v === minority || p.lives > 1) p.survivedRounds = (p.survivedRounds || 0) + 1;
    if (tie) { p.score += 5; survivors.push(p.pid); continue; }
    if (v === minority) {
      p.score += 10; survivors.push(p.pid);
      if (counts[minority] === 1) p.score += 30;      // 一个人押中少数派：险胜奖励
    } else {
      p.lives -= 1; penalized += 1;
      if (p.lives <= 0) { p.alive = false; eliminated.push(p.pid); }
    }
  }

  // 押注结算（淘汰者）
  let revivedBets = 0;
  if (!tie) {
    for (const [pid, b] of S.bets) {
      const p = S.players.get(pid);
      if (!p || !b || b.round !== S.round) continue;
      if (b.side === minority) { p.coins += 1; p.score += 3; revivedBets += 1; }
    }
  }
  S.bets = new Map();

  S.prevMajority = majority;
  S.result = {
    round: S.round,
    livesHist: (() => {
      const h = new Array(LIVES + 1).fill(0);
      for (const p of S.players.values()) if (p.alive) h[Math.max(0, Math.min(LIVES, p.lives))] += 1;
      return h;
    })(),
    maxLives: LIVES,
    counts, botVotes, total, tie, minority, majority,
    bots: S.bots,
    survivors: survivors.length,
    eliminated: eliminated.length,
    penalized,
    betsWon: revivedBets,
    dictator: S.dictator ? (S.players.get(S.dictator) || {}).name || '???' : null,
  };
  S.history.push({ round: S.round, total, minority, tie, survivors: survivors.length, eliminated: eliminated.length, bots: S.bots });
  S.phase = 'reveal';
  S.revealEnd = Date.now() + REVEAL_MS;

  // 唤醒长轮询
  const waiting = S.waiters;
  S.waiters = [];
  for (const w of waiting) {
    clearTimeout(w.timer);
    const p = S.players.get(w.pid);
    try {
      if (!w.res.writableEnded) json(w.res, 200, { ok: true, result: playerReveal(p), next: nextInfo() });
    } catch { /* */ }
  }

  S.dictator = null;
  S.checkpoint();
  S.timer = setTimeout(advanceRound, REVEAL_MS);
}
function advanceRound() {
  if (S.round >= TOTAL_ROUNDS) { S.phase = 'ended'; S.checkpoint(); return; }
  startRound();
}

function nextInfo() {
  const hasNext = S.round < TOTAL_ROUNDS;
  return {
    hasNext,
    startsAt: S.revealEnd,
    revealMs: REVEAL_MS,
    nextRound: hasNext ? S.round + 1 : null,
    totalRounds: TOTAL_ROUNDS,
    roundMs: ROUND_MS,
    nextPrompt: hasNext ? PROMPTS[S.round % PROMPTS.length] : null,   // 第 S.round+1 轮的题
  };
}

function playerReveal(p) {
  if (!p || !S.result) return null;
  const r = S.result;
  const my = S.votes.get(S.round) && S.votes.get(S.round).get(p.pid);
  return {
    round: r.round,
    counts: r.counts,
    total: r.total,
    botVotes: r.botVotes,
    bots: r.bots,
    tie: r.tie,
    minority: r.minority,
    majority: r.majority,
    myChoice: my || null,
    survived: r.tie ? true : my === r.minority,
    lives: p.lives,
    out: !p.alive,
    survivedCount: r.survivors,
    eliminatedCount: r.eliminated,
    penalizedCount: r.penalized || 0,
    betsWon: r.betsWon,
    dictator: r.dictator,
    alive: p.alive,
    lives: p.lives,
    maxLives: LIVES,
    score: p.score,
    coins: p.coins,
    revived: p.revived,
  };
}

function playerState(p) {
  const v = curVotes();
  return {
    pid: p.pid, code: p.code,
    name: p.name,
    dept: p.dept,
    alive: p.alive,
    lives: p.lives,
    maxLives: LIVES,
    score: p.score,
    coins: p.coins,
    revived: p.revived,
    phase: S.phase,
    round: S.round,
    totalRounds: TOTAL_ROUNDS,
    roundMs: ROUND_MS,
    now: Date.now(),
    roundEndsAt: S.roundEnd,
    revealEndsAt: S.revealEnd,
    prompt: S.prompt,
    personal: S.phase === 'ended' ? {
      survived: p.survivedRounds || 0, votes: p.voteCount || 0,
      minority: S.history.filter(h => h.minority && S.votes.get(h.round)?.get(p.pid) === h.minority).length,
    } : undefined,
    voted: v.has(p.pid),
    myChoice: v.get(p.pid) || null,
    bet: (S.bets.get(p.pid) || {}).side || null,
    aliveCount: aliveList().length,
    votedCount: v.size,
    bots: S.bots,
    dictator: S.dictator === p.pid ? 'me' : (S.dictator ? 'other' : null),
    result: (S.phase === 'reveal' || S.phase === 'ended') ? playerReveal(p) : null,
    next: nextInfo(),
    drawn: awards.wonIn(S.drawn, p.pid),
  };
}

function screenState() {
  const alive = aliveList().sort((a, b) => b.score - a.score);
  const out = [...S.players.values()].filter((p) => !p.alive).sort((a, b) => b.score - a.score);
  return {
    phase: S.phase,
    round: S.round,
    totalRounds: TOTAL_ROUNDS,
    roundMs: ROUND_MS,
    now: Date.now(),
    roundEndsAt: S.roundEnd,
    revealEndsAt: S.revealEnd,
    prompt: S.prompt,
    eligible: S.phase === 'ended' ? [...S.players.values()].filter(p => p.voteCount > 0).length : undefined,
    joined: S.players.size,
    aliveCount: alive.length,
    votedCount: curVotes().size,
    bots: S.bots,
    dictatorName: S.dictator ? (S.players.get(S.dictator) || {}).name || '???' : null,
    result: (S.phase === 'reveal' || S.phase === 'ended') ? S.result : null,
    livesHist: (() => {
      const h = new Array(LIVES + 1).fill(0);
      for (const p of S.players.values()) if (p.alive) h[Math.max(0, Math.min(LIVES, p.lives))] += 1;
      return h;
    })(),
    maxLives: LIVES,
    top: (S.phase === 'ended' ? standings() : alive).slice(0, 12).map((p) => ({ name: p.name, dept: p.dept, score: p.score, coins: p.coins, lives: p.lives, votes: p.voteCount || 0 })),
    // 已经进行到第几轮（算「投票率」用）
    roundsPlayed: S.phase === 'idle' ? 0 : (S.phase === 'ended' ? S.history.length : S.round),
    topOut: out.slice(0, 3).map((p) => ({ name: p.name, dept: p.dept, score: p.score })),
    history: S.history.map((h) => ({ round: h.round, total: h.total, minority: h.minority, tie: h.tie, survivors: h.survivors, eliminated: h.eliminated, bots: h.bots })),
    drawn: drawingNow() ? null : S.drawn || null,
    pausedAt: S.pausedAt, saveError: S.saveError,
    drawing: drawingNow(),
  };
}

// ---------- 开奖（按最终名次发奖） ----------
const DEFAULT_TIERS = [
  { tier: '第1名', prize: 'VITURE Pro2XR/AR 智能眼镜', count: 1 },
  { tier: '第2名', prize: 'LOEWE 罗意威香氛蜡烛礼盒', count: 1 },
  { tier: '第3-5名', prize: '小罐茶 锦绣山河茶叶礼盒', count: 3 },
  { tier: '第6-11名', prize: 'Jellycat 趣味毛绒玩偶', count: 6 },
  { tier: '第12-17名', prize: '小熊虫联名谷雨护肤套装', count: 6 },
  { tier: '第18-35名', prize: 'mofii 双模垂直鼠标', count: 18 },
  { tier: '第36-50名', prize: '年会小礼（冰箱贴等）', count: 15 },
];

function shuffleArr(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 滚动超过 3 分钟自动作废（主持人忘了点「停」时，大屏不会一直滚下去）
const DRAW_MAX_MS = 180000;
function drawingNow() {
  if (!S.drawing) return null;
  if (Date.now() - S.drawing.at > DRAW_MAX_MS) { S.drawing = null; return null; }
  return S.drawing;
}

// 抽奖滚动时大屏上滚的名字池（纯视觉效果；中奖名单在 drawStop 那一刻才由服务端算出）
function rollPool() {
  const names = [...S.players.values()].filter((p) => p.voteCount > 0).map((p) => p.name).filter(Boolean);
  for (let i = names.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = names[i]; names[i] = names[j]; names[j] = t;
  }
  return names.slice(0, 80);
}

function standings() {
  // 只有真正投过票的人才算参与；按得分 → 是否存活 → 入场时间排名
  return [...S.players.values()]
    .filter((p) => (p.voteCount || 0) > 0)
    .sort((a, b) => (b.score - a.score) || ((b.alive ? 1 : 0) - (a.alive ? 1 : 0)) || (a.joinedAt - b.joinedAt));
}
function computeDraw() {
  const ranked = standings().map((p) => ({ pid: p.pid, name: p.name, code: p.code || '', dept: p.dept || '', score: p.score, extra: `${p.score} 分`,
      rankKey: `${p.score}|${p.alive ? 1 : 0}` }));   // 分数 + 是否存活都相同 = 完全并列 → 抽签
  return awards.buildDraw({ slug: 'minority', ranked, totalPlayers: S.players.size, defaults: prizes.DEFAULTS.minority });
}

// ---------- HTTP 小工具 ----------
/** 把响应挂到本轮结算上（长轮询：一次请求既提交又拿结果） */
function holdUntilReveal(p, res) {
  const waiter = { pid: p.pid, res, timer: null };
  waiter.timer = setTimeout(() => {
    S.waiters = S.waiters.filter((w) => w !== waiter);
    if (!res.writableEnded) json(res, 200, { ok: true, pending: true, state: playerState(p), next: nextInfo() });
  }, Math.max(15000, ROUND_MS + REVEAL_MS + 6000));
  S.waiters.push(waiter);
  res.on('close', () => {
    clearTimeout(waiter.timer);
    S.waiters = S.waiters.filter((w) => w !== waiter);
  });
}

function json(res, code, body) {
  if (res.writableEnded) return;
  const txt = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(txt);
}

function readJson(req) {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c) => {
      buf += c;
      if (buf.length > 4096) { finish({}); req.destroy(); }
    });
    req.on('end', () => {
      try { finish(JSON.parse(buf || '{}')); } catch { finish({}); }
    });
    req.on('error', () => finish({}));
  });
}


// ---------- 路由 ----------
async function handle(req, res, ctx) {
  const path = ctx.path || '/';
  const m = ctx.method;

  if (await bankRoute.handle(req, res, ctx, { slug: 'minority', key: HOST_KEY, hasQuestions: false })) return;

  if (path === '/config' && m === 'GET') {
    const s = bank.stats('minority');
    return json(res, 200, { ok: true, rosterEnabled: s.rosterEnabled, rosterCount: s.rosterCount });
  }

  if (path === '/join' && m === 'POST') {
    const body = await readJson(req);
    if (body.fromLobby && require('../../lib/stage').get().current !== 'minority') return json(res, 409, { ok: false, error: 'stage_changed' });
    const { code, name, dept, error } = bank.playerIdentity(body.code);
    if (error) return json(res, error === 'not_in_roster' ? 403 : 400, { ok: false, error });
    let p = S.players.get(S.byCode.get(code));
    const restored = !!p;
    if (!p) {
      p = {
        pid: crypto.randomBytes(9).toString('base64url'),
        code, voteCount: 0,
        name, dept, alive: true, lives: LIVES, score: 0, coins: 0, revived: false,
        revivedAt: 0, joinedAt: Date.now(),
      };
      S.players.set(p.pid, p);
      S.byCode.set(code, p.pid);
    } else {
      p.name = name;
      p.dept = dept;
    }
    return json(res, 200, { ok: true, pid: p.pid, restored, state: playerState(p) });
  }

  if (path === '/me' && m === 'GET') {
    const pid = ctx.query.get('pid') || '';
    const p = S.players.get(pid);
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (S.phase === 'voting' && Number(ctx.query.get('waitRound')) === S.round && curVotes().has(p.pid)) {
      holdUntilReveal(p, res);
      return undefined;
    }
    return json(res, 200, { ok: true, state: playerState(p) });
  }

  if (path === '/vote' && m === 'POST') {
    const body = await readJson(req);
    const p = S.players.get(body.pid);
    const choice = body.choice === 'A' ? 'A' : body.choice === 'B' ? 'B' : null;
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (!choice) return json(res, 400, { ok: false, error: 'bad_choice' });
    if (S.phase !== 'voting' || Date.now() >= S.roundEnd || (body.round != null && body.round !== S.round)) return json(res, 409, { ok: false, error: 'not_voting', state: playerState(p) });
    if (!p.alive) return json(res, 409, { ok: false, error: 'not_alive', state: playerState(p) });
    const v = curVotes();
    if (v.has(p.pid)) return json(res, 409, { ok: false, error: 'already_voted', state: playerState(p) });
    v.set(p.pid, choice);
    p.voteCount = (p.voteCount || 0) + 1;      // 至少投过一票才算参与过抽奖
    if (body.ack === true) return json(res, 200, { ok: true, round: S.round, choice });
    holdUntilReveal(p, res);
    return undefined;
  }

  if (path === '/bet' && m === 'POST') {
    const body = await readJson(req);
    const p = S.players.get(body.pid);
    const choice = body.choice === 'A' ? 'A' : body.choice === 'B' ? 'B' : null;
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (!choice) return json(res, 400, { ok: false, error: 'bad_choice' });
    if (p.alive) return json(res, 409, { ok: false, error: 'still_alive' });
    if (S.phase === 'idle' || S.phase === 'ended') return json(res, 409, { ok: false, error: 'not_running' });
    const betRound = S.phase === 'voting' ? S.round : S.round + 1;
    S.bets.set(p.pid, { side: choice, round: betRound });
    json(res, 200, { ok: true, bet: choice, betRound, state: playerState(p) });
    return undefined;
  }

  if (path === '/peek' && m === 'GET') {
    const pid = ctx.query.get('pid') || '';
    const p = S.players.get(pid);
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (S.dictator !== p.pid) return json(res, 403, { ok: false, error: 'not_dictator' });
    const v = curVotes();
    const counts = { A: 0, B: 0 };
    for (const c of v.values()) counts[c] += 1;
    return json(res, 200, { ok: true, counts, votes: v.size, round: S.round, phase: S.phase });
  }

  if (path === '/wait' && m === 'GET') {
    const pid = ctx.query.get('pid') || '';
    const p = S.players.get(pid);
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (S.phase !== 'idle') return json(res, 200, { ok: true, state: playerState(p) });
    const waiter = { pid: p.pid, res, timer: null };
    waiter.timer = setTimeout(() => {
      S.phaseWaiters = S.phaseWaiters.filter((w) => w !== waiter);
      if (!res.writableEnded) json(res, 200, { ok: true, pending: true, state: playerState(p) });
    }, 55000);
    S.phaseWaiters.push(waiter);
    res.on('close', () => {
      clearTimeout(waiter.timer);
      S.phaseWaiters = S.phaseWaiters.filter((w) => w !== waiter);
    });
    return undefined;
  }

  if (path === '/screen' && m === 'GET') {
    const data = screenState();
    if (ctx.query.has('venue')) require('../../lib/venue').project('minority', data);
    return json(res, 200, data);
  }

  if (path === '/control' && m === 'POST') {
    const body = await readJson(req);
    if (String(body.key || '') !== HOST_KEY) return json(res, 403, { ok: false, error: 'bad_key' });
    const action = body.action;
    res.once('finish', () => {
      if (res.statusCode === 200) require('../../lib/venue').record('minority', action);
    });
    const result = roundControl('minority', S, body, drawingNow, rollPool, computeDraw);
    if (result) return json(res, result.status, result.data);
    if (action === 'start') {
      startRound();
      return json(res, 200, { ok: true, state: screenState() });
    }
    if (action === 'next') {
      if (S.phase === 'voting') { if (S.timer) clearTimeout(S.timer); endRound(); }
      return json(res, 200, { ok: true, state: screenState() });
    }
    if (action === 'reset') {
      resetAll(); delete S.pausedAt; S.checkpoint(); return json(res, 200, { ok: true, state: screenState() });
    }
    return json(res, 400, { ok: false, error: 'bad_action' });
  }

  return json(res, 404, { ok: false, error: 'not_found' });
}

require('../../lib/checkpoint')('minority', S, [TOTAL_ROUNDS, ROUND_MS, REVEAL_MS, LIVES, BOT_COUNT], () => {
  const voting = S.phase === 'voting';
  S.timer = setTimeout(voting ? endRound : advanceRound, Math.max(0, (voting ? S.roundEnd : S.revealEnd) - Date.now()));
});
module.exports = handle;
module.exports.state = S;      // 测试用
