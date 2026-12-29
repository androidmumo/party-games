/* 三分之二平均数 —— 大屏（轮询 /api/avg23/board） */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const API = '/api/avg23';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let S = null;
  let skew = 0;
  let shownRound = -2;
  let shownPhase = '';
  const now = () => Date.now() + skew;


  // ---------- 金色烟花 ----------
  const fx = document.getElementById('fx');
  const fxc = fx.getContext('2d');
  let parts = [];
  let lastBurst = 0;
  function resizeFx() {
    fx.width = Math.max(320, Math.floor(fx.clientWidth / 2));
    fx.height = Math.max(180, Math.floor(fx.clientHeight / 2));
  }
  window.addEventListener('resize', resizeFx);
  resizeFx();
  function burst(x, y, n = 120) {
    const colors = ['255,212,94', '255,140,90', '255,240,200', '255,90,95'];
    for (let i = 0; i < n && parts.length < 400; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const sp = 0.5 + Math.random() * 3.4;
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, r: 1.6 + Math.random() * 2.6, c: colors[Math.floor(Math.random() * colors.length)] });
    }
  }
  function fxLoop() {
    const W = fx.width; const H = fx.height;
    fxc.clearRect(0, 0, W, H);
    fxc.globalCompositeOperation = 'source-over';
    if (Date.now() - lastBurst > 2000 && parts.length < 260) {
      lastBurst = Date.now();
      burst(W * (0.06 + Math.random() * 0.88), H * (0.18 + Math.random() * 0.3), 110);
    }
    fxc.globalCompositeOperation = 'lighter';
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const p = parts[i];
      p.x += p.vx; p.y += p.vy; p.vy += 0.022; p.vx *= 0.985; p.vy *= 0.985; p.life -= 0.012;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      fxc.fillStyle = `rgba(${p.c}, ${Math.max(0, p.life).toFixed(3)})`;
      fxc.beginPath(); fxc.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2); fxc.fill();
    }
    requestAnimationFrame(fxLoop);
  }
  fxLoop();

  // ---------- 轮询 ----------
  let pollSeq = 0;        // 防止乱序响应把新状态覆盖成旧状态
  let pollApplied = 0;
  async function poll() {
    const mySeq = ++pollSeq;
    try {
      const r = await Venue.request(API + '/board?venue', { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      if (mySeq < pollApplied) return;      // 比已应用的状态更旧 → 丢弃
      pollApplied = mySeq;
      if (j && typeof j.now === 'number') skew = j.now - Date.now();
      S = j;
      render();
    } catch { /* 自动重连 */ }
  }
  setInterval(poll, 300);
  poll();
  setInterval(tickClock, 100);

  // ---------- 渲染 ----------
  function render() {
    if (!S) return;
    const st = S;
    ScreenStandby.update(st);
    $('joined').textContent = st.joined;
    $('submitted').textContent = st.round >= 0 ? st.submittedNow : 0;
    $('rno').textContent = st.round >= 0 && st.phase !== 'idle' ? `${st.round + 1}/${st.roundCount}` : '—';

    const idle = st.phase === 'idle';
    document.querySelector('.stage').classList.toggle('live', !idle);   // 开赛后把玩家数据面板加高
    const submit = st.sub === 'submit';
    const reveal = st.sub === 'reveal' && st.result;
    $('submitBox').classList.toggle('hide', !submit);
    $('revealBox').classList.toggle('hide', !reveal);
    $('endedBox').classList.toggle('hide', st.phase !== 'ended');

    if (idle) {
      $('roundNo').textContent = '等待开始';
      $('count').textContent = '—';
      $('count').className = 'count';
    }
    if (submit) {
      $('roundNo').textContent = `第 ${st.round + 1} / ${st.roundCount} 轮 · 提交`;
      $('subBig').textContent = st.submittedNow;
    }
    if (reveal) {
      const res = st.result;
      $('roundNo').textContent = `第 ${st.round + 1} / ${st.roundCount} 轮 · 揭晓`;
      $('avgBig').textContent = res.average.toFixed(1);
      $('targetBig').textContent = res.target.toFixed(1);
      $('subCount').textContent = res.submitted;

      if (shownRound !== res.round) {
        shownRound = res.round;
        // 柱状图（21 个桶，每 5 一个）
        const max = Math.max(1, ...res.hist);
        const targetBucket = Math.min(20, Math.floor(res.target / 5));
        $('chart').innerHTML = res.hist.map((n, i) => {
          const h = n ? Math.max(3, (n / max) * 100) : 0;
          return `<div class="bar${i === targetBucket ? ' near' : ''}" title="${i * 5}-${i * 5 + 4}"><i style="height:${h}%"></i></div>`;
        }).join('');
        $('axis').innerHTML = [0, 20, 40, 60, 80, 100].map((v) => `<span>${v}</span>`).join('');
        const tl = $('targetLine');
        tl.classList.remove('hide');
        const chartEl = $('chart');
        tl.style.left = `${chartEl.offsetLeft + chartEl.offsetWidth * (res.target / 100)}px`;
        $('targetLab').textContent = `目标 ${res.target.toFixed(1)}`;
        $('roundTop').innerHTML = res.top.map((t, i) =>
          `<li>${esc(t.name)}${t.table ? `<span class="t">${esc(t.table)}</span>` : ''} <b>${t.value}</b> <span class="t">距 ${t.dist.toFixed(1)} · +${t.points} 分</span></li>`).join('');
        // 揭晓瞬间放礼花
        const W = fx.width; const H = fx.height;
        for (let i = 0; i < 3; i += 1) setTimeout(() => burst(W * (0.2 + Math.random() * 0.6), H * (0.12 + Math.random() * 0.25), 120), i * 200);
      }
    }
    if (st.phase === 'ended') {
      $('roundNo').textContent = `全部 ${st.roundCount} 轮结束`;
      const last = st.history[st.history.length - 1];
      $('endedSub').textContent = st.joined ? `共 ${st.joined} 人参与${last ? ` · 最后一轮 ${last.submitted} 人提交，目标值 ${last.target.toFixed(1)}` : ''}` : '';
    }

    // 总分排行
    $('standings').innerHTML = st.standings.length
      ? st.standings.map((p) => (
        `<li><span class="nm">${esc(p.name)}${p.table ? `<i>${esc(p.table)}</i>` : ''}</span>`
        + `<b class="sc">${p.score} 分</b>`
        + `<span class="rate">提交 ${p.rounds}/${st.roundCount}</span></li>`
      )).join('')
      : '<li>还没有人提交</li>';

    // 每轮结果
    $('roundHist').innerHTML = st.history.length
      ? st.history.map((h) => `<div class="rrow"><span class="rn">第 ${h.round + 1} 轮</span><span>${h.submitted} 人</span><b>平均 ${h.average.toFixed(1)}</b><i>目标 ${h.target.toFixed(1)}</i></div>`).join('')
      : '<div class="rrow">还没有揭晓过</div>';

    ScreenDraw.update(S);
  }


  // ---------- 时钟 ----------
  function tickClock() {
    if (!S) return;
    const el = $('count');
    let leftSec = null;
    if (S.phase === 'ended') {
      el.textContent = '结束';
      el.className = 'count';
    } else if (S.sub === 'submit') {
      const left = Math.max(0, (S.submitEndsAt - now()) / 1000);
      leftSec = left;
      el.textContent = left.toFixed(1) + 's';
      el.className = 'count' + (left < 8 ? ' urgent' : '');
    } else if (S.sub === 'reveal') {
      const left = Math.max(0, (S.roundEndsAt - now()) / 1000);
      el.textContent = '揭晓 ' + left.toFixed(1) + 's';
      el.className = 'count urgent';
    }
    ScreenStandby.countdown(leftSec);
    if (window.ScreenAudio) {
      window.ScreenAudio.observe({
        phase: S.phase,
        sub: S.sub,
        roundKey: S.round >= 0 ? `r${S.round}` : null,
        leftSec: S.sub === 'submit' ? leftSec : null,
        joined: S.joined,
        activity: S.submittedNow,
        drawnAt: S.drawn ? S.drawn.at : 0,
        drawingAt: S.drawing ? S.drawing.at : 0,
      });
    }
  }



  window.__a23Screen = { get S() { return S; }, poll };
})();
