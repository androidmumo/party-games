'use strict';
/**
 * 舞台：四个游戏共用一个大屏 + 一个控制台。
 * 这里只管一件事——「当前在放哪个游戏」，控制台切了之后大屏自己跟着切。
 * 落盘在 DATA_DIR/stage.json，容器重启不丢。
 *
 * 手机端用 /party/game/<slug>/ 独立路径，
 * 每个页面只加载自己那一套极小的资源；大屏上的二维码指向当前游戏的手机端。
 */
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./bank');

const FILE = path.join(DATA_DIR, 'stage.json');
const GAMES = ['shake', 'minority', 'xindong', 'avg23'];   // 参与合一的游戏（摇一摇是热场第一棒）
const KEY = process.env.STAGE_KEY;
if (!KEY || !KEY.trim() || KEY !== KEY.trim()) throw new Error('请设置非空且首尾不含空格的 STAGE_KEY');
function gameKey(slug) {
  return process.env[slug.toUpperCase() + '_KEY'] || KEY;
}

let state = { current: GAMES[0], at: 0 };
try {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (raw && GAMES.includes(raw.current)) state = { current: raw.current, at: Number(raw.at) || 0 };
} catch { /* 第一次跑，用默认 */ }

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch { /* 写不进去也不影响本次运行 */ }
}

function get() { return { current: state.current, at: state.at }; }

function select(slug) {
  if (!GAMES.includes(slug)) return { ok: false, error: 'bad_game' };
  state = { current: slug, at: Date.now() };
  save();
  return { ok: true, current: state.current, at: state.at };
}

function keyOk(k) { return String(k == null ? '' : k) === KEY; }

module.exports = { GAMES, KEY, gameKey, get, select, keyOk, FILE };
