'use strict';
/**
 * 共享数据层：人员库 / 奖品库 / 题库
 * 数据落在 DATA_DIR（容器里挂 /app/data，本地 ./data），重启不丢。
 *
 * CSV 格式（逗号、中文逗号、Tab、空格都行，第一行有表头会自动跳过，空行与 # 开头忽略）：
 *   人员库：工号,姓名,部门（部门可省）
 *   奖品库：奖项,奖品名,数量（数量可省，默认 1）
 *   题库  ：关卡,题目,A,B,C,D,正确答案（关卡 1-3 或 研发/销售/战略；答案 A-D 或 1-4）
 */

const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'bank.json');

const EMPTY = () => ({ roster: [], prizesBySlug: {}, questions: {}, winners: {}, updatedAt: 0 });
let cache = null;

function load() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = {
      roster: Array.isArray(raw.roster) ? raw.roster : [],
      // 奖品库按游戏分开（三个游戏的奖项名完全不同）；老格式里共用的 prizes 不再使用
      prizesBySlug: raw.prizesBySlug && typeof raw.prizesBySlug === 'object' ? raw.prizesBySlug : {},
      questions: raw.questions && typeof raw.questions === 'object' ? raw.questions : {},
      // 已获奖名单（只作记录 / 导出用）：{ <slug>: [{ key, name, tier, prize, at }] }
      draws: raw.draws || {},
      archive: Array.isArray(raw.archive) ? raw.archive : [],
      display: raw.display || 'name',
      winners: raw.winners && typeof raw.winners === 'object' ? raw.winners : {},
      updatedAt: raw.updatedAt || 0,
    };
  } catch {
    cache = EMPTY();
  }
  return cache;
}

function save() {
  const b = load();
  b.updatedAt = Math.max(Date.now(), b.updatedAt + 1);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(b, null, 2));
    fs.renameSync(FILE + '.tmp', FILE);
    return true;
  } catch (e) {
    console.error('[bank] 写盘失败:', e.message);
    return false;
  }
}

function reload() { cache = null; return load(); }

// ---------- 解析 ----------
function rows(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    let cells;
    if (s.includes('\t')) cells = s.split('\t');
    else if (s.includes(',')) cells = s.split(',');
    else if (s.includes('，')) cells = s.split('，');
    else cells = s.split(/\s+/);
    out.push(cells.map((c) => String(c).trim()));
  }
  return out;
}

const HEADER_RE = /^(工号|员工工号|奖项|关卡)$/;

function parseRoster(text) {
  const list = [];
  const errors = [];
  const seen = new Map();
  let duplicates = 0;
  let r = rows(text);
  if (r.length && HEADER_RE.test(r[0][0])) r = r.slice(1);
  r.forEach((cells, i) => {
    const code = (cells[0] || '').toUpperCase();
    const name = cells[1] || '';
    const dept = cells[2] || '';
    if (!code) { errors.push(`第 ${i + 1} 行缺少工号`); return; }
    const item = { code, name: name || code, dept };
    if (seen.has(code)) { duplicates++; list[seen.get(code)] = item; }      // 工号重复 → 后面的覆盖前面的
    else { seen.set(code, list.length); list.push(item); }
  });
  return { list, errors, duplicates };
}

function parsePrizes(text, strict = false) {
  const list = [];
  const errors = [];
  let r = rows(text);
  if (r.length && HEADER_RE.test(r[0][0])) r = r.slice(1);
  r.forEach((cells, i) => {
    const tier = cells[0] || '';
    const name = cells[1] || '';
    if (strict && cells[2] && !/^[1-9]\d{0,2}$/.test(cells[2])) {
      errors.push(`第 ${i + 1} 行数量应为 1 至 999 的整数`);
      return;
    }
    let count = cells[2] === undefined || cells[2] === '' ? 1 : Number(String(cells[2]).replace(/[^\d]/g, ''));
    if (!tier || !name) { errors.push(`第 ${i + 1} 行缺少奖项或奖品名`); return; }
    if (!Number.isFinite(count) || count < 1) count = 1;
    list.push({ tier, name, count: Math.min(999, Math.floor(count)) });
  });
  return { list, errors };
}

const PART_WORDS = { 研发: 0, 销售: 1, 战略: 2, 研发关: 0, 销售关: 1, 战略关: 2 };

function parseQuestions(text, strict = false) {
  const list = [];
  const errors = [];
  let r = rows(text);
  if (r.length && HEADER_RE.test(r[0][0])) r = r.slice(1);
  r.forEach((cells, i) => {
    if (cells.length < 7) { errors.push(`第 ${i + 1} 行字段不足（需要 关卡,题目,A,B,C,D,答案）`); return; }
    if (strict && (cells.length !== 7 || cells.some(c => !c) || !/^(?:[123]|(?:研发|销售|战略)关?)$/.test(cells[0]))) {
      errors.push(`第 ${i + 1} 行请检查关卡、题干、四个选项和答案，需完整填写七列`);
      return;
    }
    let part = String(cells[0]).replace(/[^\d研发销售战略关]/g, '');
    let pIdx;
    if (/^\d+$/.test(part)) pIdx = Math.max(0, Math.min(2, Number(part) - 1));
    else if (PART_WORDS[part] !== undefined) pIdx = PART_WORDS[part];
    else if (/研发/.test(part)) pIdx = 0;
    else if (/销售/.test(part)) pIdx = 1;
    else if (/战略/.test(part)) pIdx = 2;
    else { errors.push(`第 ${i + 1} 行关卡不认识：${cells[0]}`); return; }

    const ansRaw = String(cells[6] || '').trim().toUpperCase();
    let ans;
    if (/^[ABCD]$/.test(ansRaw)) ans = 'ABCD'.indexOf(ansRaw);
    else if (/^[1-4]$/.test(ansRaw)) ans = Number(ansRaw) - 1;
    else if (/^[0-3]$/.test(ansRaw)) ans = Number(ansRaw);
    else { errors.push(`第 ${i + 1} 行答案不认识：${cells[6]}`); return; }

    list.push({
      part: pIdx,
      text: cells[1],
      options: [cells[2], cells[3], cells[4], cells[5]],
      answer: ans,
    });
  });
  return { list, errors };
}

// ---------- 读写 ----------
function setRoster(text) {
  const { list, errors } = parseRoster(text);
  const b = load();
  b.roster = list;
  save();
  return { count: list.length, errors };
}
function setPrizes(slug, text) {
  const { list, errors } = parsePrizes(text);
  const b = load();
  if (list.length) b.prizesBySlug[slug] = list; else delete b.prizesBySlug[slug];
  save();
  return { count: list.length, errors };
}
function setQuestions(slug, text) {
  const { list, errors } = parseQuestions(text);
  const b = load();
  if (list.length) b.questions[slug] = list;
  else delete b.questions[slug];
  save();
  return { count: list.length, errors };
}

// ---------- 查询 ----------
function roster() { return load().roster; }
function rosterEnabled() { return load().roster.length > 0; }
// 四场共用工号入场。空库允许彩排，展示工号，忽略客户端提交的个人信息。
function playerIdentity(value) {
  const code = typeof value === 'string' ? normCode(value) : '';
  if (!code || code.length > 16 || /[\u0000-\u001f<>]/.test(code)) return { error: 'need_code' };
  const person = findByCode(code);
  if (!person && rosterEnabled()) return { error: 'not_in_roster' };
  return { code, name: person?.name || code, dept: person?.dept || '' };
}

function findByCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return null;
  return load().roster.find((p) => p.code.toUpperCase() === c) || null;
}
function prizes(slug) { return load().prizesBySlug[slug] || []; }
/** 某个奖项下的奖品名（按数量展开）；没有配就返回 null 让调用方用默认值 */
function prizesFor(slug, tier) {
  const hit = prizes(slug).filter((p) => p.tier === tier);
  if (!hit.length) return null;
  const out = [];
  for (const p of hit) for (let i = 0; i < p.count; i += 1) out.push(p.name);
  return out;
}
function questionsFor(slug) {
  const q = load().questions[slug];
  return Array.isArray(q) && q.length ? q : null;
}

// ---------- 已获奖名单（记录 + 导出；不做跨场去重，别的游戏得过奖照样能中） ----------
/** 用工号认人；没工号就退回姓名（前面加 N: 避免和工号撞） */
function winnerKey(p) {
  const code = String((p && p.code) || '').trim().toUpperCase();
  if (code) return code;
  const name = String((p && p.name) || '').trim();
  return name ? `N:${name}` : '';
}
function winnersOf(slug) { return load().winners[slug] || []; }
function winnersAll() { return load().winners; }
function hasWon(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  return Object.values(load().winners).some((list) => Array.isArray(list) && list.some((w) => w && w.key === k));
}
function addWinners(slug, list) {
  const b = load();
  if (!Array.isArray(b.winners[slug])) b.winners[slug] = [];
  for (const w of list || []) {
    if (!w || !w.key) continue;
    if (b.winners[slug].some((x) => x.key === w.key)) continue;
    b.winners[slug].push({ key: w.key, name: w.name || '', tier: w.tier || '', prize: w.prize || '', at: Date.now() });
  }
  save();
  return b.winners[slug].length;
}
function replaceWinners(slug, list, drawn) {
  const b = load();
  const previous = b.winners;
  const oldDraws = b.draws;
  const oldArchive = b.archive;
  // 只在清场时归档。成功重抽替换当场名单，取消或写盘失败不改变原记录。
  if (!drawn && previous[slug]?.length) {
    b.archive = [...(oldArchive || []), ...previous[slug].map(w => ({ ...w, slug }))];
  }
  b.draws = { ...oldDraws };
  if (drawn) b.draws[slug] = drawn;
  else delete b.draws[slug];
  b.winners = { ...previous };
  if (list.length) b.winners[slug] = list.map(w => ({ ...w, id: require('node:crypto').randomUUID(), at: drawn?.at || Date.now() }));
  else delete b.winners[slug];
  if (save()) return true;
  b.winners = previous;
  b.draws = oldDraws;
  b.archive = oldArchive;
  return false;
}
function clearWinners(slug) {
  const b = load();
  if (slug) delete b.winners[slug]; else b.winners = {};
  save();
}
function winnersText(only) {
  const cell = v => {
    const str = String(v ?? '');
    return '"' + (/^\s*[=+@-]/.test(str) ? "'" : '') + str.replace(/"/g, '""') + '"';
  };
  const head = '游戏,奖项,奖品,工号,姓名';
  const gameName = { shake: '摇一摇', minority: '少数派生存', xindong: '芯动三关', avg23: '三分之二平均数' };
  const lines = [head];
  for (const [slug, list] of Object.entries(load().winners)) {
    if (only && only !== slug) continue;
    for (const w of list || []) lines.push([gameName[slug] || slug, w.tier, w.prize, w.key.startsWith('N:') ? '' : w.key, w.name].map(cell).join(','));
  }
  return lines.join('\n');
}

// ---------- 导出成 CSV 文本（给主持台编辑用） ----------
function rosterText() {
  const head = '工号,姓名,部门';
  return [head, ...roster().map((p) => `${p.code},${p.name},${p.dept || ''}`)].join('\n');
}
function prizesText(slug) {
  const head = '奖项,奖品名,数量';
  return [head, ...prizes(slug).map((p) => `${p.tier},${p.name},${p.count}`)].join('\n');
}
function questionsText(slug) {
  const head = '关卡,题目,A,B,C,D,正确答案';
  const partName = ['研发', '销售', '战略'];
  const qs = load().questions[slug] || [];
  return [head, ...qs.map((q) => [partName[q.part] || '研发', q.text, ...q.options, 'ABCD'[q.answer] || 'A'].join(','))].join('\n');
}


// ---------- 单条增删（控制台用） ----------
function normCode(v) { return String(v == null ? '' : v).trim().toUpperCase(); }

function addRoster({ code, name, dept }) {
  const c = normCode(code);
  if (!c) return { ok: false, error: 'need_code' };
  const bank = load();
  const item = { code: c, name: String(name || '').trim().slice(0, 20) || c, dept: String(dept || '').trim().slice(0, 20) };
  const i = bank.roster.findIndex((p) => p.code.toUpperCase() === c);
  if (i >= 0) bank.roster[i] = item; else bank.roster.push(item);
  save();
  return { ok: true, count: bank.roster.length, item };
}

function delRoster(code) {
  const c = normCode(code);
  const bank = load();
  const before = bank.roster.length;
  bank.roster = bank.roster.filter((p) => p.code.toUpperCase() !== c);
  save();
  return { ok: true, count: bank.roster.length, removed: before - bank.roster.length };
}

function addPrize(slug, { tier, name, count }) {
  const t = String(tier || '').trim();
  const n = String(name || '').trim().slice(0, 40);
  if (!t || !n) return { ok: false, error: 'need_tier_and_name' };
  let c = Number(count);
  if (!Number.isFinite(c) || c < 1) c = 1;
  const bank = load();
  if (!Array.isArray(bank.prizesBySlug[slug])) bank.prizesBySlug[slug] = [];
  bank.prizesBySlug[slug].push({ tier: t, name: n, count: Math.min(999, Math.floor(c)) });
  save();
  return { ok: true, total: bank.prizesBySlug[slug].reduce((s, x) => s + x.count, 0) };
}

function delPrize(slug, index) {
  const bank = load();
  const list = bank.prizesBySlug[slug] || [];
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= list.length) return { ok: false, error: 'bad_index' };
  const [gone] = list.splice(i, 1);
  if (list.length) bank.prizesBySlug[slug] = list; else delete bank.prizesBySlug[slug];
  save();
  return { ok: true, removed: gone, total: (bank.prizesBySlug[slug] || []).reduce((s, x) => s + x.count, 0) };
}

function addQuestion(slug, { part, text, options, answer }) {
  const t = String(text || '').trim();
  const opts = Array.isArray(options) ? options.map((o) => String(o || '').trim()) : [];
  if (!t || opts.length < 4 || opts.slice(0, 4).some((o) => !o)) return { ok: false, error: 'need_text_and_4_options' };
  let pIdx = Number(part);
  if (!Number.isFinite(pIdx) || pIdx < 0 || pIdx > 2) pIdx = 0;
  let ans = Number(answer);
  if (!Number.isInteger(ans) || ans < 0 || ans > 3) ans = 0;
  const bank = load();
  if (!Array.isArray(bank.questions[slug])) bank.questions[slug] = [];
  bank.questions[slug].push({ part: pIdx, text: t, options: opts.slice(0, 4), answer: ans });
  save();
  return { ok: true, count: bank.questions[slug].length };
}

function delQuestion(slug, index) {
  const bank = load();
  const list = bank.questions[slug] || [];
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= list.length) return { ok: false, error: 'bad_index' };
  list.splice(i, 1);
  if (list.length) bank.questions[slug] = list; else delete bank.questions[slug];
  save();
  return { ok: true, count: list.length };
}

/** 批量导入：mode = replace（覆盖）| append（追加） */
function importText(slug, kind, text, mode, { preview, version } = {}) {
  const bank = load();
  const append = mode === 'append';
  const roster = kind === 'roster';
  const prize = kind === 'prizes';
  if (!roster && !prize && kind !== 'questions') return { ok: false, error: 'bad_kind' };
  const parse = roster ? parseRoster : prize ? parsePrizes : parseQuestions;
  const { list, errors, duplicates = 0 } = parse(text, preview || version != null);
  const current = roster ? bank.roster : (prize ? bank.prizesBySlug : bank.questions)[slug] || [];
  const nextMap = new Map();
  let updated = 0;
  if (roster) {
    const existing = new Set(current.map(p => normCode(p.code)));
    updated = list.filter(p => existing.has(p.code)).length;
    if (append) current.forEach(p => nextMap.set(normCode(p.code), p));
    list.forEach(p => nextMap.set(p.code, p));
  }
  const next = roster ? [...nextMap.values()] : append ? [...current, ...list] : list;
  const result = { ok: true, parsed: list.length, errors, count: next.length };
  if (prize) result.total = next.reduce((sum, x) => sum + x.count, 0);

  // 主持台预览、确认共用解析和合并规则，旧客户端仍支持直接导入。
  if (preview || version != null) {
    if (prize) {
      const tiers = require('./prizes').TIERS[slug];
      list.forEach((p, i) => {
        if (!tiers.includes(p.tier)) errors.push('第 ' + (i + 1) + ' 条奖项不适用：' + p.tier);
      });
    }
    if (!list.length) errors.push('没有可导入的数据');
    if (preview) return { ...result, version: bank.updatedAt, sample: list.slice(0, 5),
      added: list.length - updated, updated, duplicates, removed: append ? 0 : current.length - updated };
    if (version !== bank.updatedAt) return { ok: false, error: 'stale_preview' };
    if (errors.length) return { ok: false, error: 'invalid_import', errors };
  }

  if (roster) bank.roster = next;
  else {
    const target = prize ? bank.prizesBySlug : bank.questions;
    if (next.length) target[slug] = next;
    else delete target[slug];
  }
  if (!save()) {
    reload();
    return { ok: false, error: 'save_failed' };
  }
  return result;
}

function stats(slug) {
  const b = load();
  return {
    rosterCount: b.roster.length,
    rosterEnabled: b.roster.length > 0,
    prizesCount: (b.prizesBySlug[slug] || []).reduce((n, p) => n + p.count, 0),
    prizeTiers: [...new Set((b.prizesBySlug[slug] || []).map((p) => p.tier))],
    questionsCount: (b.questions[slug] || []).length,
    winnersCount: (b.winners[slug] || []).length,
    winnersTotal: Object.values(b.winners).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0),
    updatedAt: b.updatedAt,
  };
}

module.exports = {
  DATA_DIR, FILE,
  addRoster, delRoster, addPrize, delPrize, addQuestion, delQuestion, importText,
  load, save, reload,
  parseRoster, parsePrizes, parseQuestions,
  setRoster, setPrizes, setQuestions,
  roster, rosterEnabled, playerIdentity, findByCode, prizes, prizesFor, questionsFor,
  rosterText, prizesText, questionsText, stats,
  winnerKey, winnersOf, winnersAll, hasWon, addWinners, replaceWinners, clearWinners, winnersText,
};
