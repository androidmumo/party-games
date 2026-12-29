'use strict';
/**
 * 统一抽奖模型（所有游戏共用）
 *
 *   冠军 / 亚军 / 季军  —— 按该游戏自己的排名取前 3，**每个名次只有一个人**
 *   参与奖              —— 冠亚季军之外的人里，排名靠前的一半（前 50%）随机抽，
 *                          件数 = 奖品库里「参与奖」的件数
 *   并列怎么处理         —— 排名完全一样的人（分数、用时都相同）算并列；并列的人之间**抽签**
 *                          决定先后，不会因为入场早晚吃亏。抽签定出来的名次，大屏名单上标「同分抽签」
 *   各场次互相独立       —— 别的游戏得过奖的人，这一局照样可以中奖（不做跨场去重）
 *   奖品库没配某个奖项时，用 defaults 里的默认奖品名
 *
 * 各游戏只需要把「按自己规则排好序的玩家」传进来，并给每个人一个 rankKey
 * （决定名次的全部依据；rankKey 相同 = 完全并列）。
 */
const crypto = require('node:crypto');
const bank = require('./bank');

const PODIUM = ['冠军', '亚军', '季军'];
const TIERS = [...PODIUM, '参与奖'];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function brief(p) {
  return {
    pid: p.pid || '',
    name: p.name || '',
    code: p.code || '',
    dept: p.dept || '',
    table: p.table || '',
    score: p.score === undefined ? null : p.score,
    extra: p.extra || '',
  };
}

// 决定名次的全部依据；没给 rankKey 就只看分数
function rankKeyOf(p) {
  return p.rankKey === undefined || p.rankKey === null ? String(p.score) : String(p.rankKey);
}

/**
 * 把完全并列的人各自打乱（抽签），其余保持原来的顺序。
 * 这样冠亚季军一定各只有一个人，而且并列的人机会均等。
 */
function resolveTies(list) {
  const out = [];
  let i = 0;
  while (i < list.length) {
    const key = rankKeyOf(list[i]);
    let j = i + 1;
    while (j < list.length && rankKeyOf(list[j]) === key) j += 1;
    const group = list.slice(i, j);
    if (group.length > 1) out.push(...shuffle(group).map((p) => ({ ...p, byLot: true })));
    else out.push(group[0]);
    i = j;
  }
  return out;
}

/**
 * @param {object} o
 * @param {string} o.slug        哪个游戏
 * @param {Array}  o.ranked      已按该游戏规则排好序的玩家（pid / name / code / dept / table / score / extra / rankKey）
 * @param {number} [o.totalPlayers] 入场总人数（只用于统计显示）
 * @param {object} [o.defaults]  { 冠军: [名…], 亚军: […], 季军: […], 参与奖: […] } 奖品库没配时的默认
 */
function buildDraw({ slug, ranked, totalPlayers, defaults = {} }) {
  const itemsOf = (tier) => bank.prizesFor(slug, tier) || (defaults[tier] || []);
  const all = Array.isArray(ranked) ? ranked : [];

  // 并列抽签 → 严格的名次顺序
  const pool = resolveTies(all);

  // 冠亚季军：按名次取前 3，每个名次只有一个人
  const podium = [];
  const used = new Set();
  PODIUM.forEach((tier, idx) => {
    const items = itemsOf(tier);
    const p = pool[idx];
    if (!p || !items.length) return;
    podium.push({ rank: idx + 1, tier, prize: items[0], byLot: !!p.byLot, key: bank.winnerKey(p), ...brief(p) });
    used.add(p.pid);
  });

  // 参与奖：冠亚季军之外的人里，排名靠前的一半（前 50%）随机抽
  const partyItems = itemsOf('参与奖');
  const rest = pool.filter((p) => !used.has(p.pid));
  const half = rest.length ? Math.ceil(rest.length / 2) : 0;
  const cands = rest.slice(0, half);
  const party = shuffle(cands).slice(0, partyItems.length)
    .map((p, k) => ({ tier: '参与奖', prize: partyItems[k], key: bank.winnerKey(p), ...brief(p) }));

  const podiumWant = PODIUM.reduce((n, t) => n + (itemsOf(t).length ? 1 : 0), 0);
  return {
    at: Date.now(),
    podium,
    party,
    // 大屏滚动时滚的名字池（纯视觉效果）
    poolNames: shuffle(pool.map((p) => p.name).filter(Boolean)).slice(0, 60),
    stats: {
      players: totalPlayers === undefined ? all.length : totalPlayers,
      eligible: pool.length,
      topHalf: half,
      partyCandidates: cands.length,
      partyTotal: partyItems.length,
      partyGiven: party.length,
      partyShortfall: Math.max(0, partyItems.length - party.length),
      podiumGiven: podium.length,
      podiumShortfall: Math.max(0, podiumWant - podium.length),
      // 有几个名次是靠并列抽签定出来的 / 一共有多少人处于并列
      byLot: podium.filter((w) => w.byLot).length,
      tiedPlayers: pool.filter((p) => p.byLot).length,
    },
  };
}

/** 开奖后登记获奖者（只作记录 / 导出名单用；不做跨场去重） */
function recordWinners(slug, drawn) {
  const list = [...(drawn.podium || []), ...(drawn.party || [])]
    .map((w) => ({ key: w.key || bank.winnerKey(w), name: w.name, dept: w.dept || w.table || '', tier: w.tier, prize: w.prize }));
  return bank.replaceWinners(slug, list, drawn);
}

/** 某个玩家在这次开奖里中了什么（手机端用） */
function wonIn(drawn, pid) {
  if (!drawn) return null;
  const hit = [...(drawn.podium || []), ...(drawn.party || [])].find((w) => w.pid === pid);
  return hit ? { kind: hit.tier, tier: hit.tier, prize: hit.prize, rank: hit.rank || null } : null;
}

module.exports = { PODIUM, TIERS, buildDraw, recordWinners, wonIn, shuffle, resolveTies };
