'use strict';
/**
 * 共享路由：每个游戏在 /api/<slug>/ 下挂这两个端点
 *   GET  /config  → { rosterEnabled, rosterCount }   人员库状态
 *   GET  /bank?key=  → 当前库内容（CSV 文本，主持台编辑用）
 *   POST /bank    → { key, roster?, prizes?, questions? }  导入（整库覆盖）
 */

const bank = require('./bank');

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
    req.setEncoding('utf8');
    req.on('data', (c) => { buf += c; if (buf.length > 512 * 1024) { fin({}); req.destroy(); } });
    req.on('end', () => { try { fin(JSON.parse(buf || '{}')); } catch { fin({}); } });
    req.on('error', () => fin({}));
  });
}

/** 返回 true 表示已经处理并响应；false 表示不是这两个端点 */
async function handle(req, res, ctx, opts) {
  const path = ctx.path || '/';
  const m = ctx.method;
  const { slug, key } = opts;
  const hasQuestions = !!opts.hasQuestions;

  if (path === '/config' && m === 'GET') {
    const s = bank.stats(slug);
    json(res, 200, {
      ok: true,
      rosterEnabled: s.rosterEnabled,
      rosterCount: s.rosterCount,
      prizesCount: s.prizesCount,
      questionsCount: s.questionsCount,
    });
    return true;
  }

  // 控制台：结构化读取
  if (path === '/bank/data' && m === 'GET') {
    if (String(ctx.query.get('key') || '') !== key) { json(res, 403, { ok: false, error: 'bad_key' }); return true; }
    const b = bank.load();
    json(res, 200, {
      ok: true,
      roster: b.roster,
      prizes: bank.prizes(slug),
      questions: hasQuestions ? (b.questions[slug] || []) : [],
      stats: bank.stats(slug),
    });
    return true;
  }

  // 控制台：单条增删
  if (m === 'POST' && path.startsWith('/bank/')) {
    const body = await readJson(req);
    if (String(body.key || '') !== key) { json(res, 403, { ok: false, error: 'bad_key' }); return true; }
    const op = path.slice('/bank/'.length);
    if (!hasQuestions && (op.startsWith('questions/') || (op === 'import' && body.kind === 'questions'))) {
      json(res, 400, { ok: false, error: 'questions_not_supported' });
      return true;
    }
    let out;
    if (op === 'winners') {
      json(res, 200, { ok: true, csv: bank.winnersText(slug) });
      return true;
    }
    if (op === 'roster/add') out = bank.addRoster(body);
    else if (op === 'roster/del') out = bank.delRoster(body.code);
    else if (op === 'prizes/add') out = bank.addPrize(slug, body);
    else if (op === 'prizes/del') out = bank.delPrize(slug, body.index);
    else if (op === 'questions/add') out = bank.addQuestion(slug, body);
    else if (op === 'questions/del') out = bank.delQuestion(slug, body.index);
    else if (op === 'import') out = bank.importText(slug, body.kind, body.text || '', body.mode || 'replace', body);
    else { json(res, 404, { ok: false, error: 'bad_op' }); return true; }
    out.stats = bank.stats(slug);
    json(res, 200, out);
    return true;
  }

  if (path === '/bank' && m === 'GET') {
    if (String(ctx.query.get('key') || '') !== key) { json(res, 403, { ok: false, error: 'bad_key' }); return true; }
    json(res, 200, {
      ok: true,
      roster: bank.rosterText(),
      prizes: bank.prizesText(slug),
      questions: hasQuestions ? bank.questionsText(slug) : '',
      stats: bank.stats(slug),
    });
    return true;
  }

  if (path === '/bank' && m === 'POST') {
    const body = await readJson(req);
    if (String(body.key || '') !== key) { json(res, 403, { ok: false, error: 'bad_key' }); return true; }
    if (!hasQuestions && typeof body.questions === 'string' && body.questions.trim()) {
      json(res, 400, { ok: false, error: 'questions_not_supported' });
      return true;
    }
    const out = { ok: true, errors: [] };
    if (typeof body.roster === 'string') {
      const r = bank.setRoster(body.roster);
      out.rosterCount = r.count;
      r.errors.forEach((e) => out.errors.push('人员库：' + e));
    }
    if (typeof body.prizes === 'string') {
      const r = bank.setPrizes(slug, body.prizes);
      out.prizesCount = r.count;
      r.errors.forEach((e) => out.errors.push('奖品库：' + e));
    }
    if (hasQuestions && typeof body.questions === 'string') {
      const r = bank.setQuestions(slug, body.questions);
      out.questionsCount = r.count;
      r.errors.forEach((e) => out.errors.push('题库：' + e));
    }
    out.stats = bank.stats(slug);
    json(res, 200, out);
    return true;
  }

  return false;
}

module.exports = { handle };
