'use strict';
const bank = require('./bank');
const stage = require('./stage');

const screens = new Map();
const recent = [];
const skipped = new Map();
const modes = ['name', 'dept', 'suffix', 'masked'];

function record(slug, action) {
  recent.unshift({ slug, action, at: Date.now() });
  recent.length = Math.min(recent.length, 30);
}

// 为投屏构造独立视图，不改动存档、排名和领取数据。
function project(slug, data) {
  const mode = bank.load().display || 'name';
  const mask = name => mode === 'masked' && name ? Array.from(name)[0] + '**' : name;
  function winner(w) {
    const suffix = mode === 'suffix' && w.code ? '尾号 ' + w.code.slice(-4) : '';
    return { name: mask(w.name), dept: mode === 'dept' ? w.dept || w.table : suffix,
      extra: w.extra, score: w.score, rank: w.rank, byLot: w.byLot, tier: w.tier, prize: w.prize };
  }
  if (data.drawn) {
    const { podium, party, stats, at } = data.drawn;
    data.drawn = { podium: podium.map(winner), party: party.map(winner), stats, at };
  }
  if (data.drawing) data.drawing = { at: data.drawing.at, poolNames: data.drawing.poolNames.map(mask) };
  if (data.result?.top) data.result = { ...data.result, top: [...data.result.top] };
  for (const list of [data.top, data.topOut, data.standings, data.result?.top]) {
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      list[i] = { ...p, name: mask(p.name), code: undefined, table: mode === 'dept' ? p.table : undefined,
        dept: mode === 'dept' ? p.dept : undefined };
    }
  }
  if (data.dictatorName) data.dictatorName = mask(data.dictatorName);
  if (data.result?.dictator) data.result = { ...data.result, dictator: mask(data.result.dictator) };
  data.venue = screen(slug);
}

function screen(slug) {
  screens.set(slug, Date.now());
  return { rosterCount: bank.roster().length, display: bank.load().display || 'name', skipAt: skipped.get(slug) };
}

// 旧版记录没有 id，归档前后按原开奖时间和工号定位。
function entries() {
  const b = bank.load();
  const rows = [];
  function add(slug, w, archived) {
    const id = w.id || [slug, w.at, w.key, w.tier].join('/');
    rows.push({ slug, w, archived, id });
  }
  for (const slug of stage.GAMES) for (const w of bank.winnersOf(slug)) add(slug, w, false);
  for (const w of b.archive || []) add(w.slug, w, true);
  return rows;
}

function listing() {
  return entries().map(({ slug, w, id, archived }) => ({
    slug, id, archived, code: w.key.startsWith('N:') ? '' : w.key, name: w.name, dept: w.dept || '',
    at: w.at, prize: w.prize, tier: w.tier, claimedAt: w.claimedAt || 0,
  })).sort((a, b) => b.at - a.at);
}

function participation(slug, g, p) {
  if (!p) return '未入场';
  if (slug === 'shake') return '已确认 ' + (g.counts.get(p.pid) || 0) + ' 次';
  const map = slug === 'minority' ? g.votes : slug === 'avg23' ? g.picks : g.answers;
  const rounds = [...map].filter(([, values]) => values.has(p.pid)).map(([n]) => slug === 'minority' ? n : n + 1);
  return rounds.length ? '已提交第 ' + rounds.join('、') + (slug === 'xindong' ? ' 题' : ' 轮') : '尚未提交';
}

function manage(body, apps, prizeSummary) {
  if (!stage.keyOk(body.key)) return { ok: false, error: 'bad_key' };
  const { action, slug } = body;
  const current = stage.get().current;
  const game = id => apps.get(id).api.state;
  const b = bank.load();
  if (action === 'check') {
    return {
      ok: true, roster: b.roster.length, display: b.display || 'name', now: Date.now(),
      screenAt: screens.get(current) || 0, recent,
      games: stage.GAMES.map(id => ({
        slug: id, phase: game(id).phase, joined: game(id).players.size, saveError: game(id).saveError,
        planned: prizeSummary(id).reduce((n, p) => n + p.count, 0), ...bank.stats(id),
      })),
    };
  }
  if (action === 'display') {
    if (!modes.includes(body.mode)) return { ok: false, error: 'invalid' };
    const previous = b.display;
    b.display = body.mode;
    if (!bank.save()) { b.display = previous; return { ok: false, error: 'save_failed' }; }
    record(current, action);
    return { ok: true };
  }
  if (action === 'skipReveal') {
    if (slug !== current || !body.at || game(slug).drawn?.at !== body.at) return { ok: false, error: 'stale' };
    skipped.set(slug, body.at);
    record(slug, action);
    return { ok: true };
  }
  // 跨场查询需同时持有配置过的各场独立口令。
  if (!stage.GAMES.every(id => (body.keys?.[id] || body.key) === stage.gameKey(id))) {
    return { ok: false, error: 'game_keys' };
  }
  if (action === 'lookup') {
    const code = String(body.code || '').trim().toUpperCase();
    if (!code) return { ok: false, error: 'invalid' };
    const history = listing().filter(w => w.archived && w.code === code);
    return { ok: true, employee: bank.findByCode(code), history, games: stage.GAMES.map(id => {
      const g = game(id);
      const p = g.players.get(g.byCode.get(code));
      return { slug: id, name: p?.name, participation: participation(id, g, p),
        prize: bank.winnersOf(id).find(w => w.key === code)?.prize };
    }) };
  }
  if (action === 'claim') {
    const row = entries().find(x => x.id === body.id);
    if (!row || typeof body.claim !== 'boolean' || (row.w.claimedAt || 0) !== body.previous) return { ok: false, error: 'stale' };
    const g = game(row.slug);
    if (!row.archived && g.drawing && Date.now() - g.drawing.at < 180000) return { ok: false, error: 'drawing' };
    const previous = row.w.claimedAt;
    row.w.claimedAt = body.claim ? Date.now() : 0;
    if (!bank.save()) { row.w.claimedAt = previous; return { ok: false, error: 'save_failed' }; }
    record(row.slug, body.claim ? 'claim' : 'unclaim');
  }
  if (action === 'winners' || action === 'claim') return { ok: true, rows: listing() };
  return { ok: false, error: 'invalid' };
}

module.exports = { manage, record, project };
