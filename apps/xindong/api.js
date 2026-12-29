'use strict';
/**
 * 芯动三关 · 经营闪电战 —— 服务器（零依赖，纯内存）
 *
 * 玩法：全员扫码入场 → 主持人开始 → 6 道情境题（研发 2 / 销售 2 / 战略 2），
 *       每题 15 秒作答 + 5 秒揭晓，答对 10 分，按答题速度再加 0–5 分。
 *       手机端提交后立即确认，揭晓时查询对错、得分和选项分布。
 *
 * 接口（/api/xindong/...）：
 *   POST /join    { code }   → { pid, state }   工号唯一，同一工号再来是「恢复」
 *   GET  /me?pid=                       → 玩家状态
 *   POST /answer  { pid, q, choice, ack: true } → 立即确认；省略 ack 兼容长轮询
 *   GET  /board                         → 大屏状态（不含答案，揭晓阶段才给正确选项与分布）
 *   POST /control { action, key }       → start / draw / reset
 *
 * 题目直接写在 QUESTIONS 里，业务部门要改，改这个数组就行。
 */

const crypto = require('node:crypto');
const bank = require('../../lib/bank');
const bankRoute = require('../../lib/bankroute');
const roundControl = require('../../lib/round-control');
const awards = require('../../lib/awards');
const prizes = require('../../lib/prizes');

const SLOT_MS = Number(process.env.XINDONG_SLOT_MS || 20000);   // 每题总时长 = 15s 作答 + 5s 揭晓
const ANSWER_MS = Number(process.env.XINDONG_ANSWER_MS || 15000); // 作答窗口
const HOST_KEY = require('../../lib/stage').gameKey('xindong');

const PART_NAMES = ['研发关 · 电芯急诊室', '销售关 · 客户抢单战', '战略关 · 产能棋局'];

// 答案只存在服务器，客户端拿到的题目里没有 answer 字段
const QUESTIONS = [
  {
    part: 0, text: '客户反馈 −20℃ 放电容量掉到 60%，要求「低温提升 + 成本可控」。最优方案是？',
    options: ['直接换更高镍的正极材料', '加低温型电解液添加剂 + 优化负极压实与孔隙率', '把电芯做得更厚以多装料', '提高充电截止电压 0.1V'],
    answer: 1,
  },
  {
    part: 0, text: '客户要求「6000 次循环」和「能量密度再提 10%」同时达成，第一步该做什么？',
    options: ['先上高能量密度，循环次数以后再补', '加厚隔膜 + 更保守的 N/P 比，先保住循环', '加快化成速度，缩短生产周期', '换更便宜的电解液降本'],
    answer: 1,
  },
  {
    part: 1, text: '储能客户要 6000 次循环、30 天交期、60 天账期。作为销售，最优组合是？',
    options: ['全部答应，先把合同签下来', '价值工程 + 分批交付 + 账期走审批', '拒绝账期，只谈现金', '直接降价 10% 换订单'],
    answer: 1,
  },
  {
    part: 1, text: '客户临时要求提前 2 周交货，第一时间应该？',
    options: ['先答应客户，再让内部加班赶', '评估产能与物料齐套，给出可承诺的新交期或分批方案', '把其他客户的单往后排', '涨价让客户自己放弃'],
    answer: 1,
  },
  {
    part: 2, text: '原材料涨价、产能利用率只有 70%。最优决策是？',
    options: ['扩产摊薄固定成本', '内部降本 + 优化排产 + 调整客户结构', '全线降价抢单', '停产等价格回落'],
    answer: 1,
  },
  {
    part: 2, text: '产能利用率 70% 时，新客户要 20% 增量但要求低于标准价。该怎么做？',
    options: ['直接拒绝，保护现有价格体系', '按边际成本评估：增量可接受就接，同时守住主流客户报价', '先接了再说，反正闲着也是闲着', '让给竞争对手'],
    answer: 1,
  },
];

// 题库：主持台导入的题库优先，没导入就用内置的这 6 题
let QS = QUESTIONS;
let TOTAL_Q = QS.length;
function refreshQuestions() {
  const imported = bank.questionsFor('xindong');
  QS = imported && imported.length ? imported : QUESTIONS;
  TOTAL_Q = QS.length;
  return TOTAL_Q;
}
refreshQuestions();

const G = {
  phase: 'idle',         // idle | playing | ended
  startAt: 0,
  curQ: -1,
  players: new Map(),    // pid -> player
  byCode: new Map(),     // code -> pid
  answers: new Map(),    // q -> Map(pid -> {choice, ms, correct, points})
  waiters: new Map(),    // q -> [{pid, res, timer}]
  stats: [],             // 每题结算：{q, counts, correctIndex, answered, correctRate}
  drawn: null,
  drawing: null,          // 抽奖滚动中：{ at, poolNames }
  timer: null,
  closedQ: new Set(),    // 已结算的题号
  phaseWaiters: [],      // 等开赛挂起的连接（避免 500 人轮询）
};

// ---------- 工具 ----------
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


// ---------- 时间线 ----------
function questionIndexNow() {
  if (G.phase !== 'playing') return -1;
  const el = Date.now() - G.startAt;
  return Math.floor(el / SLOT_MS);
}

function questionWindow(q) {
  const start = G.startAt + q * SLOT_MS;
  return { start, answerEnd: start + ANSWER_MS, end: start + SLOT_MS };
}

function answeredCount(q) {
  const m = G.answers.get(q);
  return m ? m.size : 0;
}

// 每题结算：算分布、对错，并唤醒挂在这一题上的所有请求
function closeQuestion(q) {
  if (q < 0 || q >= TOTAL_Q || G.closedQ.has(q)) return;
  G.closedQ.add(q);
  const m = G.answers.get(q) || new Map();
  const counts = [0, 0, 0, 0];
  let correctN = 0;
  for (const a of m.values()) {
    if (a.choice >= 0 && a.choice < 4) counts[a.choice] += 1;
    if (a.correct) correctN += 1;
  }
  const stat = {
    q, counts, correctIndex: QS[q].answer,
    answered: m.size,
    correctRate: m.size ? correctN / m.size : 0,
  };
  G.stats[q] = stat;
  G.checkpoint();

  const positions = new Map(rankedPlayers().map((p, i) => [p.pid, i + 1]));
  const list = G.waiters.get(q) || [];
  G.waiters.set(q, []);
  for (const w of list) {
    clearTimeout(w.timer);
    const p = G.players.get(w.pid);
    try {
      if (p && !w.res.writableEnded) json(w.res, 200, { ok: true, ...playerResult(p, q, positions.get(p.pid)) });
    } catch { /* */ }
  }
}

function playerResult(p, q, rank) {
  const stat = G.stats[q];
  if (!stat || !G.closedQ.has(q)) return null;
  const a = G.answers.get(q)?.get(p.pid);
  return {
    q, answered: !!a, choice: a?.choice ?? null, correct: a?.correct ?? false, ms: a?.ms ?? 0,
    points: a?.points ?? 0, correctIndex: stat.correctIndex, counts: stat.counts,
    correctRate: stat.correctRate, score: p.score, rank, isLast: q === TOTAL_Q - 1,
  };
}

// 开始等候已确认的题目，结算时发回个人结果。
function holdUntilReveal(p, q, res) {
  const waiter = { pid: p.pid, res, timer: null };
  waiter.timer = setTimeout(() => {
    const arr = G.waiters.get(q) || [];
    G.waiters.set(q, arr.filter((w) => w !== waiter));
    if (!res.writableEnded) json(res, 200, { ok: true, pending: true, state: playerState(p) });
  }, Math.max(25000, SLOT_MS + 8000));
  const arr = G.waiters.get(q) || [];
  arr.push(waiter);
  G.waiters.set(q, arr);
  res.on('close', () => {
    clearTimeout(waiter.timer);
    const list = G.waiters.get(q) || [];
    G.waiters.set(q, list.filter((w) => w !== waiter));
  });
}

function tick() {
  if (G.phase !== 'playing') return;
  const el = Date.now() - G.startAt;
  if (el < 0) return;
  const idx = Math.floor(el / SLOT_MS);
  if (idx >= TOTAL_Q) {
    for (let q = 0; q < TOTAL_Q; q += 1) closeQuestion(q);
    G.phase = 'ended'; G.checkpoint();
    G.curQ = TOTAL_Q;
    return;
  }
  // 作答窗口一到就结算：揭晓阶段大屏立刻有分布，玩家也在这一刻拿到对错
  if (idx > 0 && !G.closedQ.has(idx - 1)) closeQuestion(idx - 1);
  if (el - idx * SLOT_MS >= ANSWER_MS + 250) closeQuestion(idx);
  G.curQ = idx;
}

function ensureTimer() {
  if (G.timer) return;
  G.timer = setInterval(tick, 250);
  G.timer.unref && G.timer.unref();
}

function stopTimer() {
  if (G.timer) { clearInterval(G.timer); G.timer = null; }
}

// ---------- 计分与排名 ----------
function speedBonus(ms) {
  const k = 1 - Math.min(1, Math.max(0, ms) / ANSWER_MS);
  return Math.max(0, Math.round(5 * k));
}

function partScore(p, part) {
  let s = 0;
  for (const a of p.list) if (Math.floor(a.q / 2) === part) s += a.points;
  return s;
}

function rankCmp(a, b) {
  return (b.score - a.score)
    || (a.totalMs - b.totalMs)
    || (a.joinedAt - b.joinedAt);
}

function rankedPlayers() {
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

// ---------- 状态快照 ----------
function publicQuestions() {
  return QS.map((q, i) => ({ i, part: q.part, partName: PART_NAMES[q.part], text: q.text, options: q.options }));
}

function playerState(p) {
  const idx = G.phase === 'playing' ? Math.min(questionIndexNow(), TOTAL_Q - 1) : (G.phase === 'ended' ? TOTAL_Q - 1 : -1);
  const q = idx >= 0 ? idx : -1;
  const win = q >= 0 ? questionWindow(q) : null;
  const now = Date.now();
  const inAnswer = win ? now < win.answerEnd : false;
  const answer = G.answers.get(q)?.get(p.pid);
  return {
    pid: p.pid, code: p.code, name: p.name, dept: p.dept || '',
    score: p.score, answered: p.list.length,
    correctCount: G.phase === 'ended' ? p.list.filter(a => a.correct).length : undefined,
    fastestMs: G.phase === 'ended' && p.list.length ? Math.min(...p.list.map(a => a.ms)) : undefined,
    phase: G.phase, now,
    startAt: G.startAt, slotMs: SLOT_MS, answerMs: ANSWER_MS,
    questionCount: TOTAL_Q,
    q, partName: q >= 0 ? PART_NAMES[QS[q].part] : null,
    answerEndsAt: win ? win.answerEnd : 0,
    slotEndsAt: win ? win.end : 0,
    inAnswer,
    myAnswered: !!answer, myChoice: answer?.choice ?? null,
    rank: rankOf(p.pid),
    totalPlayers: G.players.size,
    drawn: G.drawn ? (drawnFor(p.pid)) : null,
  };
}

function drawnFor(pid) { return awards.wonIn(G.drawn, pid); }

function boardState() {
  const idx = questionIndexNow();
  const showQ = G.phase === 'playing' && idx >= 0 && idx < TOTAL_Q ? idx : (G.phase === 'ended' ? TOTAL_Q - 1 : -1);
  const now = Date.now();
  let question = null;
  let phase = G.phase;
  let sub = null;   // 'answer' | 'reveal'
  if (showQ >= 0) {
    const Q = QS[showQ];
    const win = questionWindow(showQ);
    sub = now < win.answerEnd + 250 && !G.closedQ.has(showQ) ? 'answer' : 'reveal';
    question = {
      i: showQ,
      part: Q.part,
      partName: PART_NAMES[Q.part],
      text: Q.text,
      options: Q.options,
      answerEndsAt: win.answerEnd,
      slotEndsAt: win.end,
    };
    if (sub === 'reveal') {
      const st = G.stats[showQ];
      question.reveal = st
        ? { correctIndex: st.correctIndex, counts: st.counts, answered: st.answered, correctRate: st.correctRate }
        : { correctIndex: Q.answer, counts: [0, 0, 0, 0], answered: answeredCount(showQ), correctRate: 0 };
    }
  }
  const top = rankedPlayers().filter((p) => p.list.length > 0).slice(0, 12)
    .map((p) => ({ name: p.name, code: p.code, score: p.score, answered: p.list.length, correct: p.list.filter((x) => x.correct).length }));
  return {
    phase, sub, now,
    question,
    questionIndex: showQ,
    questionCount: TOTAL_Q,
    startAt: G.startAt, slotMs: SLOT_MS, answerMs: ANSWER_MS,
    eligible: G.phase === 'ended' ? [...G.players.values()].filter(p => p.list.length > 0).length : undefined,
    joined: G.players.size,
    answeredNow: showQ >= 0 ? answeredCount(showQ) : 0,
    top,
    stats: G.stats.filter(Boolean).map((s) => ({ q: s.q, counts: s.counts, correctIndex: s.correctIndex, answered: s.answered, correctRate: s.correctRate })),
    drawn: drawingNow() ? null : G.drawn,
    pausedAt: G.pausedAt, saveError: G.saveError,
    drawing: drawingNow(),
    partNames: PART_NAMES,
  };
}

// ---------- 开奖 ----------
const AWARD_TOTAL = [
  { prize: 'VITURE Pro2XR/AR 智能眼镜', count: 1 },
  { prize: 'LOEWE 罗意威香氛蜡烛礼盒', count: 1 },
  { prize: '小罐茶 锦绣山河茶叶礼盒', count: 3 },
];
const LUCKY_TOTAL = [
  { prize: 'Jellycat 趣味毛绒玩偶', count: 6 },
  { prize: '小熊虫联名谷雨护肤套装', count: 6 },
  { prize: 'mofii 双模垂直鼠标', count: 18 },
  { prize: '年会小礼（冰箱贴等）', count: 15 },
];

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function prizePick(tier, idx, fallback) {
  const arr = bank.prizesFor('xindong', tier);
  if (!arr || !arr.length) return fallback;
  return arr[Math.min(idx, arr.length - 1)] || fallback;
}

function luckyItems() {
  const arr = bank.prizesFor('xindong', '幸运奖');
  if (arr && arr.length) return arr;
  const items = [];
  for (const it of LUCKY_TOTAL) for (let i = 0; i < it.count; i += 1) items.push(it.prize);
  return items;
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
  const names = [...G.players.values()].filter((p) => p.list.length > 0).map((p) => p.name).filter(Boolean);
  for (let i = names.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = names[i]; names[i] = names[j]; names[j] = t;
  }
  return names.slice(0, 80);
}

function computeDraw() {
  // 至少答过 1 题才算参与；按总分 → 用时排名
  const ranked = [...G.players.values()]
    .filter((p) => p.list.length > 0)
    .sort(rankCmp)
    .map((p) => ({ pid: p.pid, name: p.name, code: p.code || '', dept: p.dept || '', score: p.score, extra: `${p.score} 分`,
      rankKey: `${p.score}|${p.totalMs}` }));   // 分数 + 用时都相同 = 完全并列 → 抽签
  return awards.buildDraw({ slug: 'xindong', ranked, totalPlayers: G.players.size, defaults: prizes.DEFAULTS.xindong });
}

// ---------- HTTP ----------
async function handle(req, res, ctx) {
  const path = ctx.path || '/';
  const m = ctx.method;

  if (await bankRoute.handle(req, res, ctx, { slug: 'xindong', key: HOST_KEY, hasQuestions: true })) return;

  if (path === '/config' && m === 'GET') {
    const s = bank.stats('xindong');
    return json(res, 200, { ok: true, rosterEnabled: s.rosterEnabled, rosterCount: s.rosterCount, questionsCount: s.questionsCount });
  }

  if (G.phase === 'idle') refreshQuestions();

  if (path === '/questions' && m === 'GET') {
    return json(res, 200, { ok: true, questions: publicQuestions(), slotMs: SLOT_MS, answerMs: ANSWER_MS });
  }

  if (path === '/join' && m === 'POST') {
    const body = await readJson(req);
    if (body.fromLobby && require('../../lib/stage').get().current !== 'xindong') return json(res, 409, { ok: false, error: 'stage_changed' });
    const { code, name, dept, error } = bank.playerIdentity(body.code);
    if (error) return json(res, error === 'not_in_roster' ? 403 : 400, { ok: false, error });
    let p = G.players.get(G.byCode.get(code));
    const restored = !!p;
    if (!p) {
      p = {
        pid: crypto.randomBytes(9).toString('base64url'),
        code, name, dept,
        list: [], score: 0, totalMs: 0, joinedAt: Date.now(),
      };
      G.players.set(p.pid, p);
      G.byCode.set(code, p.pid);
    } else {
      p.name = name;
      p.dept = dept;
    }
    return json(res, 200, {
      ok: true, pid: p.pid, restored,
      state: playerState(p),
      questions: publicQuestions(),
      slotMs: SLOT_MS, answerMs: ANSWER_MS,
    });
  }

  if (path === '/me' && m === 'GET') {
    tick();
    const p = G.players.get(ctx.query.get('pid') || '');
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    const q = ctx.query.get('result');
    const index = Number(q);
    if (q !== null && ctx.query.get('wait') === '1' && G.phase === 'playing' && questionIndexNow() === index &&
        !G.closedQ.has(index) && G.answers.get(index)?.has(p.pid)) {
      holdUntilReveal(p, index, res);
      return undefined;
    }
    const state = playerState(p);
    if (q === null) return json(res, 200, { ok: true, state, questions: publicQuestions() });
    const result = playerResult(p, index, state.rank);
    return json(res, 200, { ok: true, state, ...(result && { result }) });
  }

  if (path === '/answer' && m === 'POST') {
    const body = await readJson(req);
    const p = G.players.get(body.pid);
    const q = Number(body.q);
    const choice = Number(body.choice);
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (!Number.isInteger(q) || q < 0 || q >= TOTAL_Q) return json(res, 400, { ok: false, error: 'bad_q' });
    if (!Number.isInteger(choice) || choice < 0 || choice > 3) return json(res, 400, { ok: false, error: 'bad_choice' });

    // 只能答当前这一题；已经开始结算的题不接受
    tick();
    const cur = questionIndexNow();
    if (G.phase !== 'playing' || cur !== q) return json(res, 409, { ok: false, error: 'closed', state: playerState(p) });
    const winQ = questionWindow(q);
    if (G.closedQ.has(q) || Date.now() >= winQ.answerEnd + 250) return json(res, 409, { ok: false, error: 'too_late', state: playerState(p) });

    let map = G.answers.get(q);
    if (!map) { map = new Map(); G.answers.set(q, map); }
    if (map.has(p.pid)) return json(res, 409, { ok: false, error: 'already', state: playerState(p) });

    const win = questionWindow(q);
    const ms = Math.max(0, Date.now() - win.start);
    const correct = choice === QS[q].answer;
    const points = correct ? 10 + speedBonus(ms) : 0;
    map.set(p.pid, { choice, ms, correct, points });
    p.list.push({ q, choice, ms, correct, points });
    p.score += points;
    p.totalMs += ms;
    if (body.ack === true) return json(res, 200, { ok: true, q, choice });

    holdUntilReveal(p, q, res);
    return undefined;
  }

  if (path === '/wait' && m === 'GET') {
    const p = G.players.get(ctx.query.get('pid') || '');
    if (!p) return json(res, 404, { ok: false, error: 'no_player' });
    if (G.phase !== 'idle') return json(res, 200, { ok: true, state: playerState(p), questions: publicQuestions() });
    const waiter = { pid: p.pid, res, timer: null };
    waiter.timer = setTimeout(() => {
      G.phaseWaiters = G.phaseWaiters.filter((w) => w !== waiter);
      if (!res.writableEnded) json(res, 200, { ok: true, pending: true, state: playerState(p) });
    }, 55000);
    G.phaseWaiters.push(waiter);
    res.on('close', () => {
      clearTimeout(waiter.timer);
      G.phaseWaiters = G.phaseWaiters.filter((w) => w !== waiter);
    });
    return undefined;
  }

  if (path === '/board' && m === 'GET') {
    tick();
    const data = boardState();
    if (ctx.query.has('venue')) require('../../lib/venue').project('xindong', data);
    return json(res, 200, data);
  }

  if (path === '/control' && m === 'POST') {
    const body = await readJson(req);
    if (String(body.key || '') !== HOST_KEY) return json(res, 403, { ok: false, error: 'bad_key' });
    const action = body.action;
    res.once('finish', () => {
      if (res.statusCode === 200) require('../../lib/venue').record('xindong', action);
    });
    const result = roundControl('xindong', G, body, drawingNow, rollPool, computeDraw);
    if (result) return json(res, result.status, result.data);
    if (action === 'start') {
      refreshQuestions();
      // 保留玩家、清空作答，重新开一轮
      for (const p of G.players.values()) { p.list = []; p.score = 0; p.totalMs = 0; }
      G.answers = new Map();
      G.waiters = new Map();
      G.stats = [];
      G.closedQ = new Set();
      G.drawn = null; G.drawing = null;
      G.startAt = Date.now() + 1000;      // 给 1 秒缓冲
      G.curQ = -1;
      G.phase = 'playing';
      G.checkpoint();
      ensureTimer();
      tick();
      const pw = G.phaseWaiters;
      G.phaseWaiters = [];
      for (const w of pw) {
        clearTimeout(w.timer);
        const pl = G.players.get(w.pid);
        try { if (pl && !w.res.writableEnded) json(w.res, 200, { ok: true, state: playerState(pl), questions: publicQuestions() }); } catch { /* */ }
      }
      return json(res, 200, { ok: true, state: boardState() });
    }
    if (action === 'reset') {
      stopTimer();
      for (const list of G.waiters.values()) for (const w of list) {
        clearTimeout(w.timer);
        json(w.res, 200, { ok: false, error: 'reset' });
      }
      G.phase = 'idle'; G.startAt = 0; G.curQ = -1;
      G.players = new Map(); G.byCode = new Map();
      G.answers = new Map(); G.waiters = new Map();
      G.stats = []; G.closedQ = new Set(); G.drawn = null; G.drawing = null;
      for (const w of G.phaseWaiters) {
        clearTimeout(w.timer);
        try { if (!w.res.writableEnded) json(w.res, 200, { ok: false, error: 'reset' }); } catch { /* */ }
      }
      G.phaseWaiters = [];
      delete G.pausedAt; G.checkpoint();
      return json(res, 200, { ok: true, state: boardState() });
    }
    if (action === 'skip') {      // 主持人抢时间：立刻结算当前题
      tick();
      if (G.curQ >= 0) { closeQuestion(G.curQ); }
      return json(res, 200, { ok: true });
    }
    return json(res, 400, { ok: false, error: 'bad_action' });
  }

  return json(res, 404, { ok: false, error: 'not_found' });
}

require('../../lib/checkpoint')('xindong', G, () => [SLOT_MS, ANSWER_MS, QS], ensureTimer);
module.exports = handle;
module.exports.state = G;
module.exports.questions = QS;
