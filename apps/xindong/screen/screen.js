/* 芯动三关 · 经营闪电战 —— 大屏（轮询 /api/xindong/board） */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const API = '/api/xindong';
  const K = ['A', 'B', 'C', 'D'];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let S = null;
  let skew = 0;
  let shownQ = -2;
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
      burst(W * (0.06 + Math.random() * 0.88), H * (0.04 + Math.random() * 0.16), 120);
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
  async function poll() {
    try {
      const r = await Venue.request(API + '/board?venue', { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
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
    $('answered').textContent = st.questionIndex >= 0 ? st.answeredNow : 0;
    $('qno').textContent = st.questionIndex >= 0 && st.phase !== 'idle' ? `${st.questionIndex + 1}/${st.questionCount}` : '—';

    const idle = st.phase === 'idle';
    document.querySelector('.stage').classList.toggle('live', !idle);   // 开赛后把玩家数据面板加高
    $('endedBox').classList.toggle('hide', st.phase !== 'ended');
    $('qwrap').classList.toggle('hide', !st.question);

    if (idle) {
      $('roundNo').textContent = '等待开始';
      $('count').textContent = '—';
      $('count').className = 'count';
    }

    if (st.question) {
      const q = st.question;
      $('roundNo').textContent = `第 ${q.i + 1} / ${st.questionCount} 题 · ${st.sub === 'answer' ? '作答中' : '揭晓'}`;
      $('partName').textContent = q.partName || '';
      if (shownQ !== q.i) {
        shownQ = q.i;
        $('qtext').textContent = q.text;
        $('opts').innerHTML = '';
        q.options.forEach((text, i) => {
          const d = document.createElement('div');
          d.className = 'opt';
          d.dataset.i = String(i);
          d.innerHTML = `<span class="k">${K[i]}</span><span class="t">${esc(text)}</span><span class="pct"></span>`;
          $('opts').appendChild(d);
        });
      }
      const reveal = st.sub === 'reveal' && q.reveal;
      const counts = reveal ? q.reveal.counts : null;
      const sum = counts ? Math.max(1, counts.reduce((a, b) => a + b, 0)) : 1;
      [...$('opts').children].forEach((el, i) => {
        const pct = el.querySelector('.pct');
        el.classList.toggle('correct', !!reveal && i === q.reveal.correctIndex);
        el.classList.toggle('dim', !!reveal && i !== q.reveal.correctIndex);
        pct.textContent = reveal ? `${Math.round((counts[i] / sum) * 100)}%` : '';
      });
    } else if (st.phase === 'ended') {
      $('roundNo').textContent = `全部 ${st.questionCount} 题结束`;
      const last = st.stats[st.stats.length - 1];
      $('endedSub').textContent = st.joined ? `共 ${st.joined} 人参与${last ? ` · 最后一题正确率 ${Math.round(last.correctRate * 100)}%` : ''}` : '';
    }

    // 排行榜
    $('topList').innerHTML = st.top.length
      ? st.top.map((p) => (
        `<li><span class="nm">${esc(p.name)}</span>`
        + `<b class="sc">${p.score} 分</b>`
        + `<span class="rate">答题 ${p.answered}/${st.questionCount} · 对 ${p.correct || 0}</span></li>`
      )).join('')
      : '<li class="empty">还没有人答题</li>';

    // 每题正确率
    const bars = [];
    for (let q = 0; q < st.questionCount; q += 1) {
      const s = st.stats.find((x) => x.q === q);
      const pct = s ? Math.max(0.06, s.correctRate) : 0;
      bars.push(`<div class="sbar"><b>${s ? Math.round(s.correctRate * 100) + '%' : '—'}</b><i style="height:${s ? pct * 100 : 0}%"></i><span>第${q + 1}题</span></div>`);
    }
    $('statBars').innerHTML = bars.join('');

    // 开奖弹层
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
    } else if (S.question) {
      const q = S.question;
      if (S.sub === 'answer') {
        const left = Math.max(0, (q.answerEndsAt - now()) / 1000);
        leftSec = left;
        el.textContent = left.toFixed(1) + 's';
        el.className = 'count' + (left < 4 ? ' urgent' : '');
      } else {
        const left = Math.max(0, (q.slotEndsAt - now()) / 1000);
        el.textContent = '揭晓 ' + left.toFixed(1) + 's';
        el.className = 'count urgent';
      }
    } else if (S.phase === 'ending') {
      el.textContent = '—';
    }
    ScreenStandby.countdown(leftSec);
    audioSync(leftSec);
  }

  // 把状态喂给音频模块（它自己判断该放什么）
  function audioSync(leftSec) {
    if (!window.ScreenAudio) return;
    window.ScreenAudio.observe({
      phase: S.phase,
      sub: S.sub,
      roundKey: S.question ? `q${S.question.i}` : null,
      leftSec: S.sub === 'answer' ? leftSec : null,
      joined: S.joined,
      activity: S.answeredNow,
      drawnAt: S.drawn ? S.drawn.at : 0,
      drawingAt: S.drawing ? S.drawing.at : 0,
    });
  }



  window.__xdScreen = { get S() { return S; }, poll };
})();
