'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const STARTED_AT = Date.now();
const APPS_DIR = path.join(__dirname, 'apps');
const SHARED_DIR = path.join(__dirname, 'shared');   // 各功能共用的大文件（如控制台脚本）
const STAGE_DIR = path.join(__dirname, 'stage');     // 统一大屏 / 统一控制台（四个游戏合一）
const NH = '/party';                                 // 年会小游戏的统一前缀：/party/{console,screen,game/<slug>}
const stage = require('./lib/stage');
const bank = require('./lib/bank');
const prizes = require('./lib/prizes');
const venue = require('./lib/venue');
const rehearsal = require('./lib/rehearsal');

// 与 buildDraw 保持一致，前三名各取一件，参与奖按数量合并，不展开库存。
function prizeSummary(slug) {
  const counts = new Map();
  for (const tier of prizes.TIER_ORDER) {
    const configured = bank.prizes(slug).filter(p => p.tier === tier && p.count > 0);
    const items = configured.length ? configured : (prizes.DEFAULTS[slug][tier] || []).map(name => ({ name, count: 1 }));
    for (const { name, count } of items) {
      counts.set(name, (counts.get(name) || 0) + (tier === '参与奖' ? count : 1));
      if (tier !== '参与奖') break;
    }
  }
  return [...counts].map(([name, count]) => ({ name, count }));
}

// 换歌不用重新发版：把音频丢进 AUDIO_DIR（默认 <DATA_DIR>/audio，容器里就是挂载卷里的 audio/）
// 同名（不论扩展名）一旦出现在这里，就完全覆盖镜像自带的 shared/audio/ 那一份
const AUDIO_DIR = process.env.AUDIO_DIR
  || path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'audio');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};

function version() {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return `v${JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version}`;
  } catch {
    return 'dev';
  }
}
const VERSION = version();

// ---------- 小工具 ----------
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}

function html(res, code, body) {
  res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-cache' });
  res.end(body);
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** 把相对路径解析进 base 目录内部；逃出 base 就返回 null */
function safeJoin(base, rel) {
  const target = path.resolve(base, `.${path.sep}${rel || ''}`);
  const inside = target === base || target.startsWith(base + path.sep);
  return inside ? target : null;
}

// ---------- apps 注册表 ----------
function loadApps() {
  const apps = new Map();
  let entries = [];
  try { entries = fs.readdirSync(APPS_DIR, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const slug = entry.name;
    const dir = path.join(APPS_DIR, slug);
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) || {}; } catch { meta = {}; }
    let api = null;
    const apiPath = path.join(dir, 'api.js');
    if (isFile(apiPath)) {
      try {
        delete require.cache[require.resolve(apiPath)];
        const mod = require(apiPath);
        api = typeof mod === 'function' ? mod : (mod && (mod.handle || mod.default)) || null;
        if (typeof api !== 'function') api = null;
      } catch (err) {
        console.error(`[apps] ${slug}/api.js 加载失败:`, err.message);
      }
    }
    apps.set(slug, {
      slug,
      dir,
      api,
      meta: {
        slug,
        title: meta.title || slug,
        desc: meta.desc || '',
        icon: meta.icon || '',
        tags: Array.isArray(meta.tags) ? meta.tags : [],
        spa: meta.spa === true,
        hidden: meta.hidden === true,
        order: Number.isFinite(meta.order) ? meta.order : 100,
        ...meta,
      },
    });
  }
  return apps;
}
const APPS = loadApps();
const listableApps = () => [...APPS.values()].filter((a) => !a.meta.hidden).sort((a, b) => a.meta.order - b.meta.order || a.slug.localeCompare(b.slug));

// ---------- 页面 ----------
const BASE_CSS = `
  :root { color-scheme: light dark; --bg:#0f1115; --fg:#e8ecf1; --dim:#8b95a5; --card:#171b22; --line:#232935; --accent:#4dd4ac; }
  @media (prefers-color-scheme: light) { :root { --bg:#f6f7f9; --fg:#1a1d23; --dim:#6b7480; --card:#fff; --line:#e5e8ee; --accent:#12a37a; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; padding:36px 20px; background:var(--bg); color:var(--fg);
         font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
         display:flex; flex-direction:column; align-items:center; }
  main { width:min(720px,100%); }
  header h1 { margin:0 0 4px; font-size:21px; letter-spacing:.2px; }
  header p { margin:0 0 24px; color:var(--dim); font-size:14px; }
  .tag { display:inline-block; margin-left:8px; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:600;
         color:var(--accent); border:1px solid color-mix(in srgb, var(--accent) 45%, transparent); vertical-align:2px; }
  .grid { display:grid; gap:12px; }
  a.app { display:flex; align-items:center; gap:14px; padding:16px 18px; border-radius:16px; text-decoration:none;
          background:var(--card); border:1px solid var(--line); color:inherit; transition:border-color .15s, transform .15s; }
  a.app:hover { border-color:var(--accent); transform:translateY(-1px); }
  .app .ico { width:42px; height:42px; flex:none; border-radius:12px; display:grid; place-items:center; font-size:20px;
              background:color-mix(in srgb, var(--accent) 14%, transparent); color:var(--accent); }
  .app .t { font-weight:650; font-size:15.5px; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .app .d { color:var(--dim); font-size:13.5px; margin-top:2px; }
  .app .path { margin-left:auto; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; color:var(--dim); flex:none; }
  .badge { font-size:11px; padding:1px 6px; border-radius:999px; border:1px solid var(--line); color:var(--dim); font-weight:500; }
  .empty { padding:26px; border:1px dashed var(--line); border-radius:16px; color:var(--dim); text-align:center; font-size:13.5px; }
  footer { margin-top:26px; padding-top:14px; border-top:1px solid var(--line); color:var(--dim); font-size:12px;
           display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; }
  footer a { color:var(--accent); text-decoration:none; }
  .links { display:flex; gap:8px; flex-wrap:wrap; margin-top:18px; }
  a.btn { display:inline-flex; align-items:center; gap:6px; padding:8px 12px; border-radius:10px; text-decoration:none;
          font-size:13.5px; color:var(--fg); border:1px solid var(--line); background:var(--card); }
  a.btn:hover { border-color:var(--accent); color:var(--accent); }
`;

function render404(pathname) {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>404 · party-games</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='3' fill='%2305070d'/%3E%3Ccircle cx='8' cy='8' r='3' fill='%234dd4ac'/%3E%3C/svg%3E" /><style>${BASE_CSS}</style></head>
<body>
  <main>
    <header>
      <h1>404</h1>
      <p>这里还没有东西：<code>${esc(pathname)}</code></p>
    </header>
    <div class="links"><a class="btn" href="/">← 回试验场索引</a></div>
  </main>
</body>
</html>`;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) { reject(new Error('too_big')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function sendFile(res, filePath, cacheControl) {
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  let stat;
  try { stat = fs.statSync(filePath); } catch { return json(res, 404, { error: 'not_found' }); }
  res.writeHead(200, {
    'content-type': type,
    'content-length': stat.size,
    // 小功能单独发版频率高，HTML 不缓存，静态资源短缓存
    'cache-control': cacheControl || (type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300'),
  });
  fs.createReadStream(filePath).pipe(res);
}

// ---------- 音频槽位 ----------
const AUDIO_EXT = new Set(['.webm', '.mp3', '.ogg', '.flac', '.wav', '.m4a']);
const SLOT_RE = (slot) => new RegExp(`^bgm-${slot}(?:-[^/]*)?\\.(?:webm|mp3|ogg|flac|wav|m4a)$`, 'i');
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function scanAudioDir(dir, slot) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const re = SLOT_RE(slot);
  return names.filter((f) => re.test(f) && AUDIO_EXT.has(path.extname(f).toLowerCase())).sort(natural);
}

// 同一首（base 相同）只挑一个扩展名，避免 webm + mp3 两份被当成两首歌连着播
const EXT_PRIORITY = ['.webm', '.mp3', '.ogg', '.m4a', '.flac', '.wav'];
function pickTracks(dir, slot) {
  const byBase = new Map();          // Map 保持插入顺序 = 自然序
  for (const f of scanAudioDir(dir, slot)) {
    const base = f.replace(/\.[^.]+$/, '');
    const ext = path.extname(f).toLowerCase();
    const cur = byBase.get(base);
    if (!cur || EXT_PRIORITY.indexOf(ext) < EXT_PRIORITY.indexOf(cur.ext)) byBase.set(base, { file: f, ext });
  }
  return [...byBase.values()].map((x) => x.file);
}

// 外部目录里有这个槽位的文件就完全用它；否则用镜像自带的 shared/audio
function listSlotTracks(slot) {
  const ext = pickTracks(AUDIO_DIR, slot);
  if (ext.length) return { source: 'external', tracks: ext.map((f) => `/shared/audio/${f}`) };
  const bundled = pickTracks(path.join(SHARED_DIR, 'audio'), slot);
  return { source: 'bundled', tracks: bundled.map((f) => `/shared/audio/${f}`) };
}

// 某个 app 目录里的静态文件；四个游戏的大屏 / 控制台只是内层，直接打开跳统一入口
function serveAppStatic(req, res, app, pathname, rel, trailing) {
  if (stage.GAMES.includes(app.slug) && req.headers['sec-fetch-dest'] === 'document') {
    const head = rel.split('/')[0];
    if (head === 'screen' || head === 'console') {
      res.writeHead(302, { location: `${NH}/${head}/` });
      return res.end();
    }
  }
  // 旧控制台地址与统一入口共用页面，模板下载仍走游戏目录。
  if (stage.GAMES.includes(app.slug) && (rel === 'console' || rel === 'console/index.html')) {
    return sendFile(res, path.join(STAGE_DIR, 'console/index.html'));
  }
  const wantDir = trailing;
  let file = safeJoin(app.dir, wantDir ? `${rel}/index.html` : rel);
  if (!file || !isFile(file)) {
    const idx = safeJoin(app.dir, `${rel}/index.html`);
    // 是目录但没带尾斜杠 → 302 过去，否则页面里的相对路径会全 404（样式/脚本丢失）
    if (!trailing && idx && isFile(idx)) { res.writeHead(302, { location: `${pathname}/` }); return res.end(); }
    if (idx && isFile(idx)) file = idx;
    else if (app.meta.spa) file = path.join(app.dir, 'index.html');
    else return html(res, 404, render404(pathname));
  }
  if (path.basename(file) === 'api.js') return json(res, 404, { error: 'not_found' });
  return sendFile(res, file);
}

// ---------- 服务器 ----------
const server = http.createServer((req, res) => {
  let pathname;
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(url.pathname);
    req.query = url.searchParams;
  } catch {
    return json(res, 400, { error: 'bad_request' });
  }

  if (pathname.startsWith('/api/demo/') || pathname === '/api/rehearsal' || pathname === '/api/venue') {
    const demo = pathname.startsWith('/api/demo/');
    if (req.method !== 'POST' && !(demo && req.method === 'GET')) return json(res, 405, { ok: false });
    const input = req.method === 'POST' ? readJson(req) : Promise.resolve();
    return input.then(body => {
      if (demo) return rehearsal.route(pathname, req.query, body);
      if (pathname === '/api/rehearsal') return rehearsal.open(body);
      return venue.manage(body, APPS, prizeSummary);
    }).then(result => json(res, result.ok !== false ? 200 : result.error === 'bad_key' ? 403 : 409, result))
      .catch(() => json(res, 400, { ok: false, error: 'bad_request' }));
  }

  if (pathname === '/api/health') {
    return json(res, 200, {
      status: 'ok',
      app: 'party-games',
      version: VERSION,
      uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
      node: process.version,
      apps: listableApps().map((a) => a.slug),
      time: Date.now(),
    });
  }

  // 大屏音乐歌单：?slot=idle|game|draw → 这一槽位有哪些音频文件（外部目录优先，其次镜像自带）
  if (pathname === '/api/audio/playlist') {
    const slot = String(req.query.get('slot') || '').trim();
    if (!['idle', 'game', 'draw'].includes(slot)) return json(res, 400, { ok: false, error: 'bad_slot' });
    const found = listSlotTracks(slot);
    return json(res, 200, { ok: true, slot, source: found.source, tracks: found.tracks });
  }

  // 舞台：当前在放哪个游戏（统一大屏 / 统一控制台用）
  const stageView = () => {
    const st = stage.get();
    const lobby = req.query.get('lobby');
    return {
      ok: true,
      current: st.current,
      roster: lobby !== null ? bank.rosterEnabled() : undefined,
      prizes: lobby !== null ? prizeSummary(stage.GAMES.includes(lobby) ? lobby : st.current) : undefined,
      at: st.at,
      games: stage.GAMES.filter((slug) => APPS.has(slug)).map((slug) => ({
        slug,
        title: APPS.get(slug).meta.title,
        phase: APPS.get(slug).api.state.phase,
        drawing: !!APPS.get(slug).api.state.drawing && Date.now() - APPS.get(slug).api.state.drawing.at < 180000,
        resultAt: APPS.get(slug).api.state.drawn?.at || 0,
        path: `${NH}/game/${slug}/`,
        screen: `${NH}/game/${slug}/screen/`,
        console: `${NH}/game/${slug}/console/`,
      })),
    };
  };
  if (pathname === '/api/stage') {
    const slug = req.query.get('watch');
    if (slug && stage.GAMES.includes(slug)) {
      const game = APPS.get(slug).api.state;
      return json(res, 200, { phase: game.phase, resumedAt: game.resumedAt || 0, resultAt: game.drawn?.at || 0 });
    }
    const view = stageView();
    if (req.query.has('compact')) {
      view.games = view.games.map(({ slug, title, phase, resultAt }) => ({ slug, title, phase, resultAt }));
    }
    return json(res, 200, view);
  }
  if (pathname === '/api/stage/control') {
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method_not_allowed' });
    return readJson(req).then((body) => {
      if (!stage.keyOk(body.key)) return json(res, 403, { ok: false, error: 'bad_key' });
      const current = stage.get().current;
      const game = APPS.get(current).api.state;
      if (body.action !== 'select') return json(res, 400, { ok: false, error: 'bad_action' });
      if (body.slug !== current && (['playing', 'voting', 'reveal'].includes(game.phase) ||
          (game.drawing && Date.now() - game.drawing.at < 180000))) {
        return json(res, 409, { ok: false, error: 'stage_busy' });
      }
      const r = stage.select(body.slug);
      if (!r.ok) return json(res, 400, r);
      venue.record(body.slug, 'select');
      return json(res, 200, stageView());
    }).catch(() => json(res, 400, { ok: false, error: 'bad_json' }));
  }

  if (pathname.startsWith('/api/')) {
    const rest = pathname.slice('/api/'.length).split('/').filter(Boolean);
    const slug = rest.shift() || '';
    const app = APPS.get(slug);
    if (!app || !app.api) return json(res, 404, { error: 'no_such_api' });
    try {
      const out = app.api(req, res, { slug, path: `/${rest.join('/')}`, query: req.query, method: req.method });
      if (out && typeof out.catch === 'function') {
        out.catch((err) => {
          console.error(`[api:${slug}]`, err && err.stack || err);
          if (!res.headersSent) json(res, 500, { error: 'internal_error' });
          else res.end();
        });
      }
      return undefined;
    } catch (err) {
      console.error(`[api:${slug}]`, err && err.stack || err);
      if (!res.headersSent) return json(res, 500, { error: 'internal_error' });
      return undefined;
    }
  }

  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(302, { location: '/party/' });
    return res.end();
  }
  if (pathname === '/vendor/qrcode.js') return sendFile(res, require.resolve('qrcode-generator'));
  if (pathname === '/robots.txt') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('User-agent: *\nDisallow: /\n');
  }

  // 共用静态资源：/shared/xxx → shared/xxx（控制台这类大脚本放这里，手机端不会加载它）
  if (pathname.startsWith('/shared/')) {
    const rel = pathname.slice('/shared/'.length);
    if (rel.startsWith('audio/')) {
      const name = rel.slice('audio/'.length);
      const ext = safeJoin(AUDIO_DIR, name);
      if (ext && isFile(ext)) return sendFile(res, ext, 'no-cache');   // 外部覆盖的：不缓存，换完刷新即生效
      // 外部目录里只要有这个槽位（bgm-idle / bgm-game / bgm-draw）的任何文件，
      // 就完全以外部为准，镜像自带的那一份不再回落（避免自带 webm 抢先命中）
      const m = /^bgm-(idle|game|draw)(?:-[^/]*)?\.(?:webm|mp3|ogg|flac|wav|m4a)$/i.exec(name);
      if (m) {
        let overridden = false;
        try { overridden = fs.readdirSync(AUDIO_DIR).some((f) => SLOT_RE(m[1].toLowerCase()).test(f)); } catch { /* 目录不存在 */ }
        if (overridden) return json(res, 404, { error: 'not_found' });
      }
    }
    const f = safeJoin(SHARED_DIR, rel);
    if (f && isFile(f)) return sendFile(res, f);
    return json(res, 404, { error: 'not_found' });
  }

  // ---------- 年会小游戏：统一前缀 /party ----------
  // /party/console/  统一控制台     /party/screen/  统一大屏
  // /party/game/<slug>/  手机端（四个游戏各自的路径，资源各自极小）
  // /party/game/<slug>/{screen,console}/  只是内层（被嵌），直接打开会跳到统一入口
  if (pathname === NH || pathname === NH + '/') return sendFile(res, path.join(STAGE_DIR, 'index.html'));
  if (pathname === `${NH}/console` || pathname === `${NH}/screen`) {
    res.writeHead(302, { location: `${pathname}/` });
    return res.end();
  }
  if (pathname.startsWith(`${NH}/console/`) || pathname.startsWith(`${NH}/screen/`) || pathname.startsWith(`${NH}/stage/`)) {
    const rel = pathname.startsWith(`${NH}/stage/`) ? pathname.slice(`${NH}/stage/`.length) : pathname.slice(`${NH}/`.length);
    const file = safeJoin(STAGE_DIR, rel.endsWith('/') ? `${rel}index.html` : rel);
    if (file && isFile(file)) return sendFile(res, file);
    return json(res, 404, { error: 'not_found' });
  }
  if (pathname === `${NH}/game` || pathname.startsWith(`${NH}/game/`)) {
    const seg = pathname.slice(`${NH}/game/`.length).split('/').filter(Boolean);
    const slug = seg[0] || '';
    const app = APPS.get(slug);
    if (!app) return html(res, 404, render404(pathname));
    const trailing = pathname.endsWith('/');
    const rel = seg.slice(1).join('/');
    if (!rel && !trailing) { res.writeHead(302, { location: `${NH}/game/${slug}/` }); return res.end(); }
    return serveAppStatic(req, res, app, pathname, rel, trailing);
  }

  return html(res, 404, render404(pathname));
});

module.exports = server;
if (require.main === module) server.listen(PORT, HOST, () => {
  console.log(`party-games listening on ${HOST}:${PORT} (${VERSION}) apps=[${[...APPS.keys()].join(', ')}]`);
});

function shutdown(signal) {
  console.log(`${signal} received, closing`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
if (require.main === module) process.on('SIGTERM', () => shutdown('SIGTERM'));
if (require.main === module) process.on('SIGINT', () => shutdown('SIGINT'));
