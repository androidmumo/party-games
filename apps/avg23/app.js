/* 三分之二平均数 —— 手机端（零依赖） */
(() => {
  'use strict';
  // iOS 摇手机 / 误触会触发系统「撤销键入」：拦掉撤销 / 重做输入
  document.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) e.preventDefault();
  });


  // 禁止双指缩放（微信 / iOS 有时会无视 user-scalable=no）
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('gesturechange', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());

  const $ = (id) => document.getElementById(id);
  const requests = PlayerRequests('/api/avg23');
  // 候场练习：只在已入场、等待开局时显示；纯本地，不发请求，不碰正式状态和成绩
  window.Practice?.mount('avg23', $('play'));
  const practice = (on) => window.Practice?.setVisible(on);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const C = {
    pid: localStorage.getItem('a23.pid') || '',
    name: '', table: '',
    phase: 'join',
    startAt: 0, submitMs: 30000, revealMs: 20000, roundCount: 4,
    score: 0, rank: null,
    picked: new Map(),      // round -> value（本轮已提交的数字）
    results: new Map(),     // round -> 揭晓结果
    action: null,
    revealReads: new Map(),
    shownRound: -2,
    drawn: null,
    skew: 0,

  };
  const roundMs = () => C.submitMs + C.revealMs;
  const now = () => Date.now() + C.skew;

  // ---------- 状态 ----------
  window.addEventListener('party-result', e => applyState(e.detail));
  function applyState(s) {
    Party.observe(s);
    if (s?.name) Party.remember(s.code || '', s.name);
    if (s?.phase === 'ended') Party.ended();
    if (!s) return;
    if (s.now) C.skew = s.now - Date.now();
    C.name = s.name || C.name;
    C.table = s.dept ?? s.table ?? '';
    C.phase = s.phase === 'join' ? 'join' : s.phase;
    C.startAt = s.startAt || C.startAt;
    C.submitMs = s.submitMs || C.submitMs;
    C.revealMs = s.revealMs || C.revealMs;
    C.roundCount = s.roundCount || C.roundCount;
    C.score = s.score != null ? s.score : C.score;
    C.rank = s.rank;
    if (Array.isArray(s.picks)) for (const p of s.picks) if (!C.picked.has(p.round)) C.picked.set(p.round, p.value);
    if (s.myPick && s.round >= 0) C.picked.set(s.round, s.myPick.value);
    C.drawn = s.drawn || null;
    render();
    if (C.phase === 'idle') waitForStart();
  }

  function forget() {
    C.pid = ''; C.phase = 'join';
    localStorage.removeItem('a23.pid');
    C.picked.clear(); C.results.clear(); C.revealReads.clear(); C.action = null; C.shownRound = -2; C.drawn = null;
    Party.entryReset($('joinMsg'), $('joinBtn'));
    render();
  }


  // 误退出后重新进来：告诉玩家进度还在
  function toast(text) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 4200);
  }

  function sync(round) {
    const pid = C.pid;
    if (!pid) return;
    const pending = requests.status('/me?pid=' + encodeURIComponent(pid) + (round == null ? '' : '&result=' + round));
    if (!pending) return;
    return pending.then(r => {
      if (C.pid !== pid) return;
      if (r.ok) {
        applyState(r.state);
        if (r.result) C.results.set(r.result.round, r.result);
        if (C.action?.status === 'checking' && r.state.round === C.action.round && r.state.sub === 'submit') {
          C.action.status = 'retry';
        }
      } else if (r.error === 'no_player') forget();
    }).catch(() => {});
  }

  function waitForStart() {
    const pid = C.pid;
    requests.wait(pid, () => C.pid === pid && C.phase === 'idle', r => {
      if (r.state) applyState(r.state);
      else if (r.error === 'no_player') forget();
    });
  }

  // ---------- 渲染 ----------
  function render() {
    practice(C.phase === 'idle' && !!C.pid);
    $('join').classList.toggle('hide', C.phase !== 'join');
    $('play').classList.toggle('hide', C.phase === 'join');
    if (C.phase === 'join') return;

    $('pName').textContent = C.name || '—';
    $('pTable').textContent = C.table ? '· ' + C.table : '';
    $('pScore').textContent = String(C.score);
    $('pRank').textContent = C.rank ? `第 ${C.rank} 名` : '—';

    if (C.phase === 'idle') {
      $('roundNo').textContent = '等待开赛';
      $('phaseTag').textContent = `共 ${C.roundCount} 轮`;
      $('timerBar').style.width = '100%';
      $('pickBox').classList.add('hide');
      $('waitBox').classList.add('hide');
      $('resultBox').classList.add('hide');
      return;
    }

    if (C.phase === 'ended') {
      $('roundNo').textContent = `全部 ${C.roundCount} 轮结束`;
      $('phaseTag').textContent = '';
      $('timerBar').style.width = '0%';
      $('pickBox').classList.add('hide');
      $('waitBox').classList.add('hide');
      $('resultBox').classList.add('hide');
      $('waitTxt').textContent = '';
      renderAward();
    }
  }

  function showPicker(r) {
    $('pickBox').classList.remove('hide');
    $('waitBox').classList.add('hide');
    $('resultBox').classList.add('hide');
    $('submitBtn').disabled = false;
    $('submitBtn').textContent = '提交';
    $('pickHint').textContent = '提交后锁定';
  }

  function showWaiting(value, message) {
    $('pickBox').classList.add('hide');
    $('waitBox').classList.remove('hide');
    $('myPickBig').textContent = String(value);
    $('waitTxt').textContent = message;
  }

  function renderResult(r, res) {
    const box = $('resultBox');
    box.classList.remove('hide');
    let cls = 'bad';
    let head = '';
    if (res.pos === 1) { cls = 'ok'; head = '本轮最接近 · 第 1 名'; }
    else if (res.pos && res.pos <= 5) { cls = 'ok'; head = `本轮第 ${res.pos} 名`; }
    else if (res.pos && res.pos <= 20) { cls = 'mid'; head = `本轮第 ${res.pos} 名`; }
    else if (res.pos) { head = `本轮第 ${res.pos} 名`; }
    else { head = '本轮没提交'; }
    const rows = [];
    if (res.value != null) rows.push(['你的数字', res.value]);
    rows.push(['全场平均数', res.average.toFixed(1)]);
    rows.push(['目标值（×2/3）', res.target.toFixed(1)]);
    if (res.dist != null) rows.push(['与目标距离', res.dist.toFixed(1)]);
    rows.push(['本轮得分', `+${res.points}`]);
    rows.push(['总分', `${res.totalScore} 分${res.totalRank ? `（第 ${res.totalRank} 名）` : ''}`]);
    box.innerHTML = `<h3 class="${cls}">${esc(head)}</h3>
      <div class="rows">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="foot">本轮 ${res.submitted} 人提交</div>`;
  }

  function renderAward() {
    const box = $('award');
    if (!C.drawn) { box.classList.add('hide'); return; }
    box.classList.remove('hide');
    box.innerHTML = `<h3>${esc(C.drawn.kind)}</h3><p>${esc(C.drawn.prize)} —— 找工作人员领奖</p>`;
  }

  // ---------- 提交 ----------
  async function submit() {
    const round = currentRound();
    if (round < 0 || now() >= C.startAt + round * roundMs() + C.submitMs || C.picked.has(round)) return;
    const previous = C.action?.round === round ? C.action : null;
    if (previous && (previous.status !== 'retry' || previous.attempts >= 2)) return;
    const pid = C.pid;
    const value = previous?.value ?? Number($('slider').value);
    const action = { round, value, status: 'sending', attempts: (previous?.attempts || 0) + 1 };
    C.action = action;
    showWaiting(value, '提交中…');
    try {
      const reply = await requests.post('/pick', { pid, round, value, ack: true });
      if (C.action !== action || C.pid !== pid) return;
      if (reply.ok && reply.round === round) {
        C.picked.set(round, reply.value);
        C.action = null;
      } else if (reply.error === 'no_player') {
        forget();
      } else {
        if (reply.state) applyState(reply.state);
        if (C.picked.has(round)) C.action = null;
        else action.status = 'closed';
      }
    } catch {
      if (C.action !== action || C.pid !== pid) return;
      action.status = 'checking';
      action.checkAt = Date.now() + 300 + Math.random() * 350;
    }
  }

  function currentRound() {
    if (C.phase !== 'playing') return -1;
    const el = now() - C.startAt;
    if (el < 0) return -1;
    const r = Math.floor(el / roundMs());
    return r >= 0 && r < C.roundCount ? r : -1;
  }

  // ---------- 时钟 ----------
  function tick() {
    if (C.phase !== 'playing') return;
    const el = now() - C.startAt;
    if (el < 0) {
      $('roundNo').textContent = '马上开始…';
      $('timerBar').style.width = '100%';
      $('pickBox').classList.add('hide');
      $('waitBox').classList.remove('hide');
      $('myPickBig').textContent = '?';
      $('waitTxt').textContent = '第 1 轮马上开始';
      return;
    }
    const r = Math.floor(el / roundMs());
    if (r >= C.roundCount) {
      sync();
      return;
    }
    const inSubmit = (el - r * roundMs()) < C.submitMs;
    if (C.shownRound !== r) {
      C.shownRound = r;
      if (inSubmit) showPicker(r);
      else $('resultBox').classList.add('hide');
    }
    const bar = $('timerBar');
    const lowTimer = document.querySelector('.timer');

    if (inSubmit) {
      const left = C.submitMs - (el - r * roundMs());
      Party.countdown(left);
      bar.style.width = `${Math.max(0, (left / C.submitMs) * 100).toFixed(1)}%`;
      lowTimer.classList.toggle('low', left < 8000);
      $('roundNo').textContent = `第 ${r + 1} / ${C.roundCount} 轮`;
      $('phaseTag').textContent = left <= 10000 ? '提交中' : `提交中 · 还剩 ${Math.ceil(left / 1000)} 秒`;
      const action = C.action?.round === r ? C.action : null;
      if (C.picked.has(r)) {
        showWaiting(C.picked.get(r), '已提交，等揭晓…');
      } else if (action && action.status !== 'retry') {
        const message = { sending: '提交中…', checking: '连接不稳，正在核对提交…', closed: '本轮提交已截止' };
        showWaiting(action.value, message[action.status]);
        if (action.status === 'checking' && Date.now() >= action.checkAt) {
          const pending = sync();
          if (pending) pending.then(() => {
            if (C.action === action && action.status === 'checking') action.status = 'retry';
          });
        }
      } else if (action) {
        $('pickBox').classList.remove('hide');
        $('waitBox').classList.add('hide');
        $('submitBtn').disabled = action.attempts >= 2;
        $('submitBtn').textContent = '重试提交 ' + action.value;
        $('pickHint').textContent = action.attempts >= 2 ? '暂无法确认，等本轮揭晓' : '尚未确认，可重试提交原数字';
      }
    } else {
      Party.countdown(null);
      const left = roundMs() - (el - r * roundMs());
      bar.style.width = `${Math.max(0, (left / C.revealMs) * 100).toFixed(1)}%`;
      lowTimer.classList.add('low');
      $('roundNo').textContent = `第 ${r + 1} / ${C.roundCount} 轮`;
      $('phaseTag').textContent = `揭晓中 · ${Math.ceil(left / 1000)} 秒`;
      const elapsedSinceReveal = el - r * roundMs() - C.submitMs;
      const mayHavePick = C.picked.has(r) || (C.action?.round === r && C.action.status !== 'closed');
      if (!C.results.has(r) && mayHavePick && elapsedSinceReveal >= requests.revealDelay && (C.revealReads.get(r) || 0) < 2) {
        if (sync(r)) C.revealReads.set(r, (C.revealReads.get(r) || 0) + 1);
      }
      if (C.results.has(r)) {
        showWaiting(C.picked.get(r) ?? '—', '');
        if ($('resultBox').classList.contains('hide')) renderResult(r, C.results.get(r));
      } else if (C.picked.has(r)) {
        showWaiting(C.picked.get(r), '结算中…');
      } else if (C.action?.round === r && C.action.status !== 'closed') {
        showWaiting(C.action.value, '等待服务器确认本轮结果…');
      } else {
        showWaiting('—', '本轮提交已截止');
      }
    }
  }

  // ---------- 绑定 ----------
  $('slider').addEventListener('input', () => { $('bigNum').textContent = $('slider').value; });
  document.querySelectorAll('.qbtn').forEach((b) => b.addEventListener('click', () => {
    $('slider').value = b.dataset.set;
    $('bigNum').textContent = b.dataset.set;
  }));
  $('submitBtn').addEventListener('click', submit);

  $('joinBtn').addEventListener('click', async () => {
    const code = Party.entryCode();
    if (!code) return;
    $('joinBtn').disabled = true;
    $('joinMsg').textContent = Party.entryText.sending;
    try {
      const r = await requests.post('/join', { code });
      if (!r.ok) {
        Party.entryFail($('joinMsg'), $('joinBtn'), r.error, code);
        return;
      }
      $('joinMsg').textContent = '';
      C.pid = r.pid;
      localStorage.setItem('a23.pid', r.pid);
      if (r.restored) toast('已恢复你之前的进度，不用重新开始');
      C.picked.clear(); C.results.clear(); C.revealReads.clear(); C.action = null; C.shownRound = -2;
      applyState(r.state);
    } catch {
      // 弱网失败：给可见提示并保持可重试，已有进度不动。
      Party.entryFail($('joinMsg'), $('joinBtn'), 'network', code);
    } finally {
      $('joinBtn').disabled = false;
    }
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden && C.pid) sync(); });
  setInterval(tick, 100);

  // ---------- 启动 ----------
  (async () => {
    let recover = false;
    if (C.pid) {
      try {
        const r = await requests.get('/me?pid=' + encodeURIComponent(C.pid));
        if (r.ok) { applyState(r.state); return; }
        if (r.error === 'no_player') { localStorage.removeItem('a23.pid'); C.pid = ''; }
        else recover = true;
      } catch { recover = true; }   // 弱网：保留本场 pid，给可见提示 + 可重试
    }
    C.phase = 'join';
    render();
    if (recover) Party.entryRecover($('joinMsg'), $('joinBtn'));
  })();

  window.__a23 = { C, submit, sync };
})();
