/* 少数派生存 —— 大屏（轮询 /api/minority/screen，1 屏 1 连接） */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const API = '/api/minority';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let S = null;
  let skew = 0;

  // ---------- 金色烟花（喜庆背景，纯 canvas，无素材） ----------
  const fx = document.getElementById('fx');
  const fxc = fx.getContext('2d');
  let parts = [];
  let lastBurst = 0;
  let lastRevealRound = 0;

  function resizeFx() {
    fx.width = Math.max(320, Math.floor(fx.clientWidth / 2));
    fx.height = Math.max(180, Math.floor(fx.clientHeight / 2));
  }
  window.addEventListener('resize', resizeFx);
  resizeFx();

  function burst(x, y, n = 60) {
    const colors = ['255,212,94', '255,140,90', '255,240,200', '255,90,95'];
    for (let i = 0; i < n && parts.length < 420; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const sp = 0.5 + Math.random() * 3.4;
      parts.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 1, r: 1.6 + Math.random() * 2.6,
        c: colors[Math.floor(Math.random() * colors.length)],
      });
    }
  }

  function fxLoop() {
    const W = fx.width;
    const H = fx.height;
    fxc.clearRect(0, 0, W, H);
    fxc.globalCompositeOperation = 'source-over';
    if (Date.now() - lastBurst > 1700 && parts.length < 300) {
      lastBurst = Date.now();
      burst(W * (0.06 + Math.random() * 0.88), H * (0.04 + Math.random() * 0.16), 130);
    }
    fxc.globalCompositeOperation = 'lighter';
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const p = parts[i];
      p.x += p.vx; p.y += p.vy;
      p.vy += 0.022; p.vx *= 0.985; p.vy *= 0.985;
      p.life -= 0.012;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      fxc.fillStyle = `rgba(${p.c}, ${Math.max(0, p.life).toFixed(3)})`;
      fxc.beginPath();
      fxc.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
      fxc.fill();
    }
    requestAnimationFrame(fxLoop);
  }
  fxLoop();
  const now = () => Date.now() + skew;

  async function poll() {
    try {
      const r = await Venue.request(API + '/screen?venue', { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      if (j && typeof j.now === 'number') skew = j.now - Date.now();
      S = j;
      render();
    } catch { /* 断线重连自动就好 */ }
  }
  setInterval(poll, 300);
  poll();
  setInterval(tick, 100);

  function render() {
    if (!S) return;
    const st = S;
    ScreenStandby.update(st);
    $('joined').textContent = st.joined;
    $('alive').textContent = st.aliveCount;
    $('voted').textContent = st.votedCount;

    const idle = st.phase === 'idle';
    document.querySelector('.stage').classList.toggle('live', !idle);   // 开赛后把玩家数据面板加高

    // 轮次
    if (st.phase === 'idle') $('roundNo').textContent = '等待开始';
    else if (st.phase === 'ended') $('roundNo').textContent = `全部 ${st.totalRounds} 轮结束`;
    else $('roundNo').textContent = `第 ${st.round} / ${st.totalRounds} 轮`;

    const p = st.prompt || ['—', '—'];
    $('labelA').textContent = p[0];
    $('labelB').textContent = p[1];

    const sideA = $('sideA');
    const sideB = $('sideB');
    const r = st.result;
    const reveal = (st.phase === 'reveal' || st.phase === 'ended') && r;

    if (reveal) {
      if (r.round !== lastRevealRound) {
        lastRevealRound = r.round;
        const W = fx.width; const H = fx.height;
        for (let i = 0; i < 4; i += 1) {
          setTimeout(() => burst(W * (0.12 + Math.random() * 0.76), H * (0.08 + Math.random() * 0.18), 130), i * 180);
        }
      }
      const total = r.total || { A: 0, B: 0 };
      const sum = Math.max(1, total.A + total.B);
      $('votesA').textContent = total.A;
      $('votesB').textContent = total.B;
      $('barA').style.width = `${(total.A / sum) * 100}%`;
      $('barB').style.width = `${(total.B / sum) * 100}%`;
      $('badgeA').textContent = r.tie ? '平票' : (r.minority === 'A' ? '少数派 ✓' : '多数派 ✗');
      $('badgeB').textContent = r.tie ? '平票' : (r.minority === 'B' ? '少数派 ✓' : '多数派 ✗');
      sideA.classList.toggle('win', !r.tie && r.minority === 'A');
      sideB.classList.toggle('win', !r.tie && r.minority === 'B');
      sideA.classList.toggle('lose', !r.tie && r.minority === 'B');
      sideB.classList.toggle('lose', !r.tie && r.minority === 'A');

      const v = $('verdict');
      if (r.tie) { v.textContent = '平票 · 无人扣命'; v.className = 'verdict tie'; }
      else { v.textContent = `押中 ${r.survivors} · 站错 ${r.penalized != null ? r.penalized : '-'}`; v.className = 'verdict survive'; }

      const bits = [];
      if (r.eliminated) bits.push(`<b>出局 ${r.eliminated} 人</b>`);
      if (r.bots) bits.push(`机器人 ${r.bots} 票（A ${r.botVotes.A} / B ${r.botVotes.B}）`);
      if (r.betsWon) bits.push(`押中复活币 ×${r.betsWon}`);
      if (r.dictator) bits.push(`本轮独裁者：${esc(r.dictator)}`);
      $('subinfo').innerHTML = bits.join(' · ') || ' ';
      $('centerHint').textContent = `第 ${r.round} 轮结算`;
    } else if (st.phase === 'voting') {
      $('votesA').textContent = '保密';
      $('votesB').textContent = '保密';
      $('barA').style.width = '0%';
      $('barB').style.width = '0%';
      $('badgeA').textContent = '';
      $('badgeB').textContent = '';
      sideA.className = 'side a';
      sideB.className = 'side b';
      const v = $('verdict');
      v.textContent = '投票中';
      v.className = 'verdict';
      const bits = [`已投 <b>${st.votedCount}</b> 人`];
      if (st.dictatorName) bits.push(`独裁者：<b>${esc(st.dictatorName)}</b>（能看实时票数）`);
      if (st.bots) bits.push(`本轮掺入 <b>${st.bots}</b> 个机器人`);
      $('subinfo').innerHTML = bits.join(' · ');
      $('centerHint').textContent = '票数保密';
    } else if (!idle) {
      const v = $('verdict');
      v.textContent = '全部结束';
      v.className = 'verdict tie';
      $('subinfo').textContent = '总分优先 · 同分存活者优先 · 完全并列抽签';
    }

    if (st.phase === 'ended') {
      $('centerHint').textContent = '最终积分榜';
      $('subinfo').textContent = '同分存活者优先 · 完全并列抽签';
    }
    // 幸存榜
    const rp = Math.max(1, st.roundsPlayed || 0);
    $('topList').innerHTML = st.top.map((p2) => (
      `<li><span class="nm">${esc(p2.name)}${p2.dept ? `<i>${esc(p2.dept)}</i>` : ''}</span>`
      + `<b class="sc">${p2.score} 分</b>`
      + `<span class="rate">${p2.lives ? '♥' + p2.lives : '出局'} · 投票 ${p2.votes || 0}/${rp}</span></li>`
    )).join('') || '<li class="empty">还没有人</li>';

    // 命分布
    const hist = st.livesHist || [];
    const maxL = st.maxLives || 5;
    const livesEl = $('lives');
    if (livesEl) {
      const peak = Math.max(1, ...hist);
      livesEl.innerHTML = hist.map((n, i) => (
        `<div class="lrow"><span class="lk">${i} 命</span><i style="width:${(n / peak) * 100}%"></i><span class="ln">${n}</span></div>`
      )).slice(1).reverse().join('');
      livesEl.title = `最高 ${maxL} 命`;
    }

    // 历史
    $('hist').innerHTML = st.history.map((h) => {
      const sum = Math.max(1, h.total.A + h.total.B);
      const pa = (h.total.A / sum) * 100;
      const pb = 100 - pa;
      return `<div class="hcol"><div class="col ${h.bots ? 'tinyl' : ''}" title="第 ${h.round} 轮 A ${h.total.A} : B ${h.total.B}">
        <i class="b" style="height:${pb}%"></i><i class="a" style="height:${pa}%"></i></div>
        <span class="hlab">${h.round}</span></div>`;
    }).join('') || '<span style="color:var(--dim);font-size:1.5vh">还没有数据</span>';

    ScreenDraw.update(S);
  }

  function tick() {
    if (!S) return;
    const el = $('count');
    let leftSec = null;
    if (S.phase === 'voting') {
      const left = Math.max(0, (S.roundEndsAt - now()) / 1000);
      leftSec = left;
      el.textContent = left.toFixed(1) + 's';
      el.className = 'count' + (left < 2 ? ' urgent' : '');
    } else if (S.phase === 'reveal') {
      const left = Math.max(0, (S.revealEndsAt - now()) / 1000);
      el.textContent = '结算 ' + left.toFixed(1) + 's';
      el.className = 'count urgent';
    } else {
      el.textContent = '—';
      el.className = 'count';
    }
    ScreenStandby.countdown(leftSec);
    if (window.ScreenAudio) {
      window.ScreenAudio.observe({
        phase: S.phase,
        sub: S.phase === 'voting' ? 'answer' : (S.phase === 'reveal' ? 'reveal' : null),
        roundKey: S.round >= 0 ? `r${S.round}` : null,
        leftSec: S.phase === 'voting' ? leftSec : null,
        joined: S.joined,
        activity: S.votedCount,
        drawnAt: S.drawn ? S.drawn.at : 0,
        drawingAt: S.drawing ? S.drawing.at : 0,
      });
    }
  }



  window.__screen = { get S() { return S; }, poll };
})();
