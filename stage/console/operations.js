// 跨场运营工具仅在对应标签页读取数据，不随现场时钟反复下载名单。
window.mountOperations = (game, games, key) => {
  'use strict';
  const $ = id => document.getElementById(id);
  const names = Object.fromEntries(games.map(g => [g.slug, g.title.split(' · ')[0]]));
  const labels = { start: '开赛', reset: '重置', resume: '恢复', select: '切场', next: '立即结算', skip: '立即揭晓',
    drawStart: '开始抽奖', drawStop: '揭晓名单', drawCancel: '取消抽奖', display: '调整名单展示',
    claim: '确认领取', unclaim: '撤销领取', skipReveal: '跳过动画' };
  const errors = { bad_key: '请检查主持台口令', game_keys: '跨场查询需要四场口令，请在各场口令设置中核对',
    stale: '数据已变化，请刷新后重试', drawing: '抽奖中，请稍后核对名单', save_failed: '保存失败，请检查数据目录' };
  const date = time => new Date(time).toLocaleString('zh-CN', { hour12: false });
  function node(tag, text, cls = '') {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  }
  async function request(action, data = {}) {
    const keys = Object.fromEntries(games.map(g => [g.slug, localStorage.getItem('console.override.' + g.slug) || key]));
    const r = await Venue.request('/api/venue', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5500),
      body: JSON.stringify({ action, key, keys, ...data }),
    });
    const result = await r.json();
    if (!result.ok) throw new Error(errors[result.error] || '请求未确认，请刷新核对');
    return result;
  }
  async function run(button, message, task) {
    button.disabled = true;
    $(message).textContent = '';
    try { await task(); }
    catch (error) {
      if (message === 'checksMsg') $('checks').replaceChildren();
      if (message === 'centerMsg') {
        rows = [];
        for (const id of ['summaryCounts','prizeStats','winners']) $(id).replaceChildren();
      }
      $(message).className = 'msg bad';
      $(message).textContent = Object.values(errors).includes(error.message) ? error.message : '连接异常，请刷新核对';
    } finally { button.disabled = false; }
  }
  $('skipReveal').onclick = () => run($('skipReveal'), 'ctlMsg', async () => {
    await request('skipReveal', { slug: game.slug, at: Number($('skipReveal').dataset.at) });
    $('ctlMsg').className = 'msg ok';
    $('ctlMsg').textContent = '已通知大屏显示完整名单';
  });

  function check() {
    if ($('refreshChecks').disabled) return;
    run($('refreshChecks'), 'checksMsg', async () => {
      const r = await request('check');
      const screenOk = r.screenAt && r.now - r.screenAt < 6000;
      const sum = r.games.reduce((n, g) => n + g.planned, 0);
      const list = $('checks');
      list.replaceChildren();
      function item(label, value, ok) {
        const row = node('div', '', 'row spread');
        row.append(node('strong', label), node('span', value, ok ? 'ok' : 'warn'));
        list.append(row);
      }
      item('服务器', '已连接 · ' + date(r.now), true);
      item('当前游戏大屏', r.screenAt ? (screenOk ? '在线' : '心跳中断') + ' · ' + date(r.screenAt) : '未收到心跳，请打开大屏', screenOk);
      item('人员库', r.roster ? r.roster + ' 人' : '空名单，入场将显示工号', r.roster);
      const questions = r.games.find(g => g.slug === 'xindong').questionsCount;
      item('芯动三关题库', questions ? '已录入 ' + questions + ' 题' : '使用内置题目，请确认', questions);
      item('计划发奖', '四场共 ' + sum + ' 件', true);
      for (const g of r.games) {
        const status = g.saveError ? '保存失败' : g.phase === 'paused' ? '上次中断，待恢复' : g.phase === 'idle'
          ? '待开赛' : g.phase === 'ended' ? '上局未重置' : '比赛中';
        const count = g.prizeTiers.length;
        const source = !count ? '默认奖品' : count < (g.slug === 'shake' ? 1 : 4) ? '含默认奖品' : '已配置';
        item(names[g.slug], status + ' · ' + g.joined + ' 人入场 · ' + source + ' ' + g.planned + ' 件',
          !g.saveError && g.phase === 'idle' && source === '已配置');
      }
      if (!$('displayMode').dataset.edited) $('displayMode').value = r.display;
      $('recent').replaceChildren(...r.recent.map(x => node('li', date(x.at) + ' · ' + names[x.slug] + ' · ' + (labels[x.action] || '场次操作'))));
      if (!r.recent.length) $('recent').textContent = '暂无操作记录';
    });
  }
  $('refreshChecks').onclick = check;
  $('displayMode').onchange = () => { $('displayMode').dataset.edited = '1'; };
  $('saveDisplay').onclick = () => run($('saveDisplay'), 'checksMsg', async () => {
    await request('display', { mode: $('displayMode').value });
    delete $('displayMode').dataset.edited;
    check();
  });
  $('lookupForm').onsubmit = e => {
    e.preventDefault();
    const code = $('lookupCode').value.trim();
    if (!code) return;
    run(e.currentTarget.querySelector('button'), 'lookupResult', async () => {
      const r = await request('lookup', { code });
      const box = $('lookupResult');
      box.className = '';
      box.append(node('h3', r.employee ? [r.employee.code, r.employee.name, r.employee.dept].join(' · ') : code + ' · 共享名单未匹配'));
      for (const g of r.games) box.append(node('p', [names[g.slug], g.name, g.participation, g.prize || '暂无本局奖品'].filter(Boolean).join(' · ')));
      for (const w of r.history) box.append(node('p', ['已归档', date(w.at), names[w.slug], w.prize, w.claimedAt ? '已领取' : '待领取'].join(' · ')));
    });
  };

  let rows = [], page = 1;
  for (const g of games) $('gameFilter').add(new Option(names[g.slug], g.slug));
  function renderWinners() {
    const term = $('winnerFilter').value.trim().toLowerCase();
    const filtered = rows.filter(w => (!$('gameFilter').value || $('gameFilter').value === w.slug)
      && (!$('claimFilter').value || $('claimFilter').value === (w.claimedAt ? 'yes' : 'no'))
      && [w.code,w.name,w.dept,w.prize,w.tier].join(' ').toLowerCase().includes(term));
    const pages = Math.ceil(filtered.length / 20) || 1;
    page = Math.min(pages, Math.max(page, 1));
    $('winnerPage').textContent = filtered.length + ' 条 · ' + page + ' / ' + pages + ' 页';
    $('winnerPrev').disabled = page === 1;
    $('winnerNext').disabled = page === pages;
    const box = $('winners');
    box.replaceChildren();
    if (!filtered.length) box.textContent = rows.length ? '没有匹配记录' : '暂无获奖记录';
    for (const w of filtered.slice((page - 1) * 20, page * 20)) {
      const line = node('div', '', 'winnerLine');
      const person = node('div', '');
      person.append(node('strong', w.name), node('small', [w.code, w.dept].filter(Boolean).join(' · ')));
      const prize = node('div', w.prize);
      prize.append(node('small', names[w.slug] + ' · ' + w.tier + (w.archived ? ' · 已归档' : '') + ' · ' + date(w.at)));
      const status = node('span', w.claimedAt ? '已领取' : '待领取', w.claimedAt ? 'ok' : 'warn');
      if (w.claimedAt) status.title = date(w.claimedAt);
      const btn = node('button', w.claimedAt ? '撤销领取' : '确认领取', 'btn small');
      btn.onclick = () => {
        if (!confirm([w.name, w.code, w.prize].join(' · ') + '，' + btn.textContent + '？')) return;
        loadWinners(btn, { id: w.id, previous: w.claimedAt, claim: !w.claimedAt });
      };
      line.append(person, prize, status, btn);
      box.append(line);
    }
  }
  let loading = false;
  function loadWinners(btn, claim) {
    if (loading) return;
    loading = true;
    $('allCsv').disabled = true;
    run(btn, 'centerMsg', async () => {
      const r = await request(claim ? 'claim' : 'winners', claim);
      rows = r.rows;
      const stats = new Map();
      let claimed = 0;
      for (const w of rows) {
        const s = stats.get(w.prize) || { total: 0, given: 0 };
        s.total++;
        if (w.claimedAt) { claimed++; s.given++; }
        stats.set(w.prize, s);
      }
      $('summaryCounts').textContent = '共 ' + rows.length + ' 件　已领取 ' + claimed + ' 件　待领取 ' + (rows.length - claimed) + ' 件';
      $('prizeStats').replaceChildren(...[...stats].map(([name, s]) => node('p', name + ' · 已领取 ' + s.given + ' / ' + s.total)));
      $('allCsv').disabled = !rows.length;
      renderWinners();
    }).finally(() => { loading = false; });
  }
  for (const id of ['winnerFilter','gameFilter','claimFilter']) $(id).oninput = () => { page = 1; renderWinners(); };
  $('winnerPrev').onclick = () => { page--; renderWinners(); };
  $('winnerNext').onclick = () => { page++; renderWinners(); };
  $('refreshWinners').onclick = () => loadWinners($('refreshWinners'));
  $('allCsv').onclick = () => {
    const cell = v => '"' + String(v).replace(/^(?=\s*[=+@-])/, "'").replace(/"/g, '""') + '"';
    const lines = ['游戏,开奖时间,工号,姓名,部门,奖项,奖品,领取状态,领取时间,场次'];
    for (const w of rows) lines.push([names[w.slug], date(w.at), w.code, w.name, w.dept, w.tier, w.prize,
      w.claimedAt ? '已领取' : '待领取', w.claimedAt ? date(w.claimedAt) : '', w.archived ? '已归档' : '当前'].map(cell).join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = (Venue.demo ? '彩排-' : '') + '年会获奖总表.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };
  document.querySelector('[data-tab=center]').addEventListener('click', $('refreshWinners').onclick);
  document.querySelector('[data-tab=check]').addEventListener('click', check);
  setInterval(() => { if (!document.hidden && $('tab-check').classList.contains('on')) check(); }, 5000);
};
