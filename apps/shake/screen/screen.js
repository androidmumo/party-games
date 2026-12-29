/* 摇一摇 · 大屏：只负责展示；开始 / 停 / 抽奖都由控制台触发 */
(() => {
  'use strict';
  const API = '/api/shake';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let S = null;
  let skew = 0;                       // 服务端时间 - 本地时间
  const now = () => Date.now() + skew;


  async function poll() {
    try {
      const r = await Venue.request(API + '/board?venue', { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      if (j && typeof j.now === 'number') skew = j.now - Date.now();
      S = j;
      render();
    } catch { /* 下次再试 */ }
  }

  function render() {
    if (!S) return;
    ScreenStandby.update(S);
    document.querySelectorAll('.duration').forEach(el => { el.textContent = S.durationMs / 1000 + ' 秒'; });
    $('joined').textContent = S.joined;
    $('shaking').textContent = S.shaking;
    $('total').textContent = S.total;

    const idle = S.phase === 'idle';
    document.querySelector('.stage').classList.toggle('live', !idle);   // 开赛后把玩家数据面板加高
    const playing = S.phase === 'playing';
    const ended = S.phase === 'ended';
    $('playBox').classList.toggle('hide', !playing);
    $('endedBox').classList.toggle('hide', !ended);
    if (playing) $('totalBig').textContent = S.total;
    if (ended) $('endedSub').textContent = `${S.shaking} 人参与 · 全场共摇 ${S.total} 次`;

    $('topList').innerHTML = S.top.length
      ? S.top.map((p) => `<li><span class="nm">${esc(p.name)}</span><b class="sc">${p.count} 次</b></li>`).join('')
      : '<li class="empty">还没人摇</li>';

    if (window.ScreenDraw) window.ScreenDraw.update(S);
  }

  function tickClock() {
    if (!S) return;
    const el = $('count');
    let leftSec = null;
    if (S.phase === 'playing') {
      if (now() < S.startAt) {
        $('roundNo').textContent = '准备';
        el.textContent = Math.ceil((S.startAt - now()) / 1000);
        return;
      }
      const left = Math.max(0, (S.endsAt - now()) / 1000);
      leftSec = left;
      el.textContent = left.toFixed(1) + 's';
      el.className = 'count' + (left < 8 ? ' urgent' : '');
      $('roundNo').textContent = '摇！！';
      const span = Math.max(1, S.endsAt - S.startAt);
      $('bar').style.width = (Math.max(0, Math.min(1, (S.endsAt - now()) / span)) * 100).toFixed(1) + '%';
    } else {
      el.textContent = S.phase === 'ended' ? '结束' : '—';
      el.className = 'count';
      $('roundNo').textContent = S.phase === 'ended' ? '本局结束' : '等待开始';
    }
    ScreenStandby.countdown(leftSec);
    if (window.ScreenAudio) {
      window.ScreenAudio.observe({
        phase: S.phase,
        sub: S.sub,
        roundKey: null,
        leftSec,
        joined: S.joined,
        drawingAt: S.drawing ? S.drawing.at : 0,
        drawnAt: S.drawn ? S.drawn.at : 0,
      });
    }
  }

  poll();
  setInterval(poll, 300);
  setInterval(tickClock, 100);

  window.__shakeScreen = { get S() { return S; }, poll };
})();
