'use strict';
/**
 * 50 件游戏奖的默认分配（奖品库没导入时用这套；控制台导入后以奖品库为准）
 *
 *   摇一摇（热场）      8 件：冰箱贴 5 + 鼠标 3
 *   芯动三关（主打）   14 件：冠军 AR 眼镜 / 亚军 LOEWE / 季军 小罐茶 + 参与奖 11
 *   少数派生存        14 件：冠军 Jellycat / 亚军 护肤 / 季军 小罐茶 + 参与奖 11
 *   三分之二平均数    14 件：冠军 Jellycat / 亚军 护肤 / 季军 小罐茶 + 参与奖 11
 *
 * 合计正好 50 件：AR 1、LOEWE 1、小罐茶 3、Jellycat 6、护肤 6、鼠标 18、冰箱贴 15。
 */
const NAMES = {
  ar: 'VITURE Pro2XR/AR 智能眼镜',
  loewe: 'LOEWE 罗意威香氛蜡烛礼盒',
  tea: '小罐茶 锦绣山河茶叶礼盒',
  jelly: 'Jellycat 趣味毛绒玩偶',
  skin: '小熊虫联名谷雨控油护肤套装',
  mouse: 'mofii 摩天双模垂直鼠标',
  magnet: 'POPMART「庆祝这一刻」系列冰箱贴',
};

const rep = (name, n) => Array(n).fill(name);

const DEFAULTS = {
  shake: {
    参与奖: [...rep(NAMES.magnet, 5), ...rep(NAMES.mouse, 3)],
  },
  xindong: {
    冠军: [NAMES.ar],
    亚军: [NAMES.loewe],
    季军: [NAMES.tea],
    参与奖: [...rep(NAMES.mouse, 5), ...rep(NAMES.magnet, 3), ...rep(NAMES.jelly, 2), ...rep(NAMES.skin, 1)],
  },
  minority: {
    冠军: [NAMES.jelly],
    亚军: [NAMES.skin],
    季军: [NAMES.tea],
    参与奖: [...rep(NAMES.mouse, 5), ...rep(NAMES.magnet, 3), ...rep(NAMES.jelly, 1), ...rep(NAMES.skin, 2)],
  },
  avg23: {
    冠军: [NAMES.jelly],
    亚军: [NAMES.skin],
    季军: [NAMES.tea],
    参与奖: [...rep(NAMES.mouse, 5), ...rep(NAMES.magnet, 4), ...rep(NAMES.jelly, 1), ...rep(NAMES.skin, 1)],
  },
};

const TIER_ORDER = ['冠军', '亚军', '季军', '参与奖'];
const TIERS = Object.fromEntries(Object.entries(DEFAULTS).map(([slug, t]) => [slug, TIER_ORDER.filter((x) => t[x])]));

/** 某个游戏默认奖品的 CSV（控制台模板用）：奖项,奖品名,数量 */
function csv(slug) {
  const t = DEFAULTS[slug] || {};
  const lines = ['奖项,奖品名,数量'];
  for (const tier of TIER_ORDER) {
    const items = t[tier] || [];
    const counted = new Map();
    for (const name of items) counted.set(name, (counted.get(name) || 0) + 1);
    for (const [name, n] of counted) lines.push(`${tier},${name},${n}`);
  }
  return lines.join('\n');
}

function total() {
  return Object.values(DEFAULTS).reduce((n, t) => n + Object.values(t).reduce((m, arr) => m + arr.length, 0), 0);
}

module.exports = { NAMES, DEFAULTS, TIERS, TIER_ORDER, csv, total };
