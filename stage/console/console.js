// 主持台只挂载当前场次。切换成功后重载，清理旧场次的轮询和待执行操作。
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const dialog = $('confirmGame');
  const phases = { idle: '等待入场', paused: '待恢复', ended: '待开奖', voting: '投票中', reveal: '结算中', playing: '比赛中' };
  let current, target, panel, switching = false, connected = false, busy = false;
  const key = localStorage.getItem('console.key.stage') || '';
  const customKey = () => localStorage.getItem('console.override.' + current) || '';

  $('access').onclick = () => {
    $('key').value = key;
    $('override').value = customKey();
    $('showKey').checked = false;
    $('showKey').onchange();
    $('keys').returnValue = '';
    $('keys').showModal();
  };
  $('showKey').onchange = () => {
    $('key').type = $('override').type = $('showKey').checked ? 'text' : 'password';
  };
  $('keys').onclose = () => {
    if ($('keys').returnValue !== 'save') return;
    localStorage.setItem('console.key.stage', $('key').value.trim());
    localStorage.setItem('console.override.' + current, $('override').value.trim());
    location.reload();
  };

  function lock() {
    $('access').disabled = !current || switching;
    for (const b of $('switch').children) {
      b.disabled = !connected || switching || busy || b.dataset.slug === current;
    }
    panel?.setAvailable(connected && !switching);
    if (dialog.open && (!connected || busy)) dialog.close('cancel');
  }

  dialog.onclose = async () => {
    if (dialog.returnValue !== 'switch' || switching || !connected || busy) return;
    switching = true;
    lock();
    try {
      const r = await Venue.request('/api/stage/control', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, action: 'select', slug: target }), signal: AbortSignal.timeout(7000),
      });
      const result = await r.json();
      if (result.ok) return location.reload();
      alert(result.error === 'bad_key' ? '主持台口令不正确' : '暂时不能切场，请核对比赛和抽奖状态');
    } catch { alert('未确认切换结果，请核对当前场次'); }
    switching = false;
    lock();
  };

  function mount(game, games) {
    current = game.slug;
    $('phone').href = game.path;
    $('overrideLabel').textContent = game.title + ' · 独立口令';
    for (const g of games) {
      const b = document.createElement('button');
      b.dataset.slug = g.slug;
      b.textContent = g.title.split(' · ')[0];
      b.append(document.createElement('small'));
      b.setAttribute('aria-pressed', String(g.slug === current));
      b.onclick = () => {
        target = g.slug;
        $('switchTitle').textContent = '切换到「' + g.title + '」？';
        dialog.returnValue = '';
        dialog.showModal();
      };
      $('switch').append(b);
    }
    panel = window.mountConsole(game, customKey() || key);
    window.mountOperations(game, games, key);
    if (Venue.demo) {
      for (const tab of document.querySelectorAll('[data-tab=roster],[data-tab=prize],[data-tab=q]')) tab.hidden = true;
      $('switchTitle').nextElementSibling.textContent = '只切换彩排大屏，不影响正式场。';
    }
    $('panel').hidden = false;
  }

  async function poll() {
    try {
      const s = await (await Venue.request('/api/stage?lobby', { cache: 'no-store', signal: AbortSignal.timeout(4500) })).json();
      if (Venue.demo && s.error === 'expired') {
        $('panel').hidden = true;
        $('switch').hidden = true;
        $('modeNotice').textContent = '彩排已结束，请退出彩排返回正式场。';
        return;
      }
      if (!s.ok) throw new Error('stage unavailable');
      if (current && s.current && current !== s.current) return location.reload();
      const game = s.games.find(g => g.slug === s.current);
      if (!current) mount(game, s.games);
      connected = true;
      busy = game.drawing || ['playing', 'voting', 'reveal'].includes(game.phase);
      $('stageMsg').textContent = busy ? '比赛或抽奖进行中，暂时不能切场' : '';
      for (const b of $('switch').children) {
        const g = s.games.find(g => g.slug === b.dataset.slug);
        const status = g.drawing ? '抽奖中' : g.resultAt ? '已开奖' : phases[g.phase];
        b.querySelector('small').textContent = (g.slug === current ? '大屏当前 · ' : '') + status;
      }
      panel.setPrizes(s.prizes.reduce((n, p) => n + p.count, 0));
    } catch {
      connected = false;
      $('stageMsg').textContent = '场次同步失败，正在重连…';
    }
    lock();
    setTimeout(poll, 1500);
  }
  $('rehearse').onclick = async () => {
    if (!Venue.demo) {
      const dialog = $('demoDialog');
      dialog.returnValue = '';
      dialog.showModal();
      await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      if (dialog.returnValue !== 'enter') return;
    } else if (!confirm('结束所有连接此彩排的模拟场次并清除彩排记录？')) return;
    $('rehearse').disabled = true;
    try {
      const result = await (await fetch('/api/rehearsal', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ key, action: Venue.demo ? 'exit' : 'enter', size: Number($('demoSize').value), id: Venue.id }),
      })).json();
      if (!result.ok) return alert(result.error === 'bad_key' ? '请检查主持台口令' : '无法启动彩排，请重试');
      location.replace('/party/console/' + (Venue.demo ? '' : '?demo=' + result.id));
    } catch { alert('请求未确认，请检查网络后重试'); }
    finally { $('rehearse').disabled = false; }
  };
  if (Venue.demo) {
    $('modeNotice').hidden = $('rehearse').disabled = false;
    $('phone').hidden = $('hall').hidden = true;
    $('rehearse').textContent = '退出彩排';
    $('bigScreen').href += Venue.suffix;
    $('bigScreen').textContent = '彩排大屏 ↗';
  }
  history.scrollRestoration = 'manual';
  poll();
})();
