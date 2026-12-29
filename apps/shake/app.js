/* 摇一摇 · 手机端：入场 → 摇（传感器 + 狂点兜底）→ 每秒上报累计次数 → 看名次 / 中奖 */
(() => {
  'use strict';
  const API = '/api/shake';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const MotionEvent = window.DeviceMotionEvent;
  const needsPermission = typeof MotionEvent?.requestPermission === 'function';
  const savedPermission = Party.shakeMotionState();
  const codeField = $('codeField');

  const C = {
    pid: localStorage.getItem('shake.pid') || '',
    practiceCount: 0,
    count: 0,          // 本地累计次数
    sent: 0,           // 服务器已确认的累计次数
    phase: 'idle',
    deliveryUncertain: false,
    startAt: 0,
    endsAt: 0,
    skew: 0,           // 服务端时间 - 本地时间
    drawn: null,
    pollTimer: null,
    finalTimer: null,
    rank: null,
    tickTimer: null,
    lastShakeAt: -Infinity,
    lastAcc: null,
    motion: !MotionEvent ? 'unsupported' : !needsPermission ? 'listening'
      : savedPermission === 'granted' ? 'listening' : savedPermission === 'denied' ? 'denied' : 'permission',
    motionTimer: null,
  };

  const now = () => Date.now() + C.skew;

  const post = async (path, body) => {
    try {
      return await Party.load(API + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch { return { ok: false, error: 'network' }; }
  };
  const get = async (path) => {
    try { return await Party.load(API + path); } catch { return { ok: false }; }
  };


  // 误退出后重新进来：告诉玩家进度还在
  function toast(text) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 4200);
  }

  // 报名后用新文档进入游戏，并移除输入控件，避免把这次输入的撤销记录带进试摇。
  // ---------- 入场 ----------
  async function init() {
    if (!C.pid) return;
    codeField.classList.add('hide');
    $('joinBtn').disabled = true;
    $('joinMsg').textContent = '恢复本场…';
    const me = await get('/me?pid=' + encodeURIComponent(C.pid));
    $('joinBtn').disabled = false;
    if (me.ok) {
      $('joinMsg').textContent = '';
      enter(me.state);
      if (me.state.count > 0) toast('已恢复你之前的次数，不用重新开始');
    } else if (me.error === 'no_player') {
      forget();
    } else {
      Party.entryRecover($('joinMsg'), $('joinBtn'));
    }
  }

  // 主持人重置了这一局：旧 pid 失效，回到入场页重新入
  function forget() {
    C.pid = ''; C.phase = 'idle'; C.count = 0; C.sent = 0; C.rank = null; C.drawn = null;
    C.practiceCount = 0; C.lastShakeAt = -Infinity; C.lastAcc = null;
    localStorage.removeItem('shake.pid');
    clearTimeout(C.pollTimer);
    clearInterval(C.tickTimer);
    clearTimeout(C.finalTimer);
    clearTimeout(C.motionTimer);
    codeField.classList.remove('hide');
    $('joinBtn').before(codeField);
    $('joinBtn').textContent = '确认入场';
    $('play').classList.add('hide');
    $('join').classList.remove('hide');
    $('joinMsg').textContent = '主持人重置了这一局，请重新入场';
  }

  async function join() {
    if ($('joinBtn').disabled) return;
    if (C.pid) return init();
    const code = Party.entryCode();
    if (!code) return;
    $('code').blur();
    $('joinBtn').disabled = true;
    $('joinMsg').textContent = Party.entryText.sending;
    // 摇动权限要在点击里同步申请（iOS 要求用户手势），不能等入场请求回来再问。
    const motion = C.motion === 'permission' ? Party.requestShakeMotion() : undefined;
    const r = await post('/join', { code });
    if (!r.ok) {
      Party.entryFail($('joinMsg'), $('joinBtn'), r.error, code);
      return;
    }
    localStorage.setItem('shake.pid', r.pid);
    Party.remember(code, r.state.name);
    if (motion) await motion;
    location.replace(location.pathname);
  }

  function enter(st) {
    codeField.remove();
    $('join').classList.add('hide');
    $('play').classList.remove('hide');
    $('pName').textContent = st.name;
    $('pDept').textContent = st.dept ? '· ' + st.dept : '';
    applyState(st);
    startPolling();
    if (MotionEvent) window.addEventListener('devicemotion', onMotion);
    if (needsPermission && C.motion === 'listening' && st.phase !== 'ended') allowMotionRetry();
  }

  // ---------- 状态 ----------
  window.addEventListener('party-result', e => applyState(e.detail));
  function applyState(st) {
    if (!st || st.pid !== C.pid || st.now < (C.updated || 0)) return;
    Party.observe(st);
    if (st?.name) Party.remember(st.code || '', st.name);
    if (st.phase === 'ended') {
      clearTimeout(C.finalTimer);
      clearInterval(C.tickTimer);
      Party.ended();
    }
    C.updated = st.now;
    if (C.phase !== st.phase) {
      C.practiceCount = 0;
      C.lastAcc = null;
    }
    if (C.startAt !== st.startAt || st.phase === 'ended') {
      C.count = C.sent = st.count || 0;
      C.lastShakeAt = -Infinity;
    }
    if (typeof st.now === 'number') C.skew = st.now - Date.now();
    if (st.phase === 'playing' && C.endsAt !== st.endsAt) {
      clearTimeout(C.finalTimer);
      C.finalTimer = setTimeout(() => poll(true), Math.max(0, st.endsAt - now() - 180 - Math.random() * 260));
    }
    C.phase = st.phase;
    C.startAt = st.startAt || 0;
    C.endsAt = st.endsAt || 0;
    C.drawn = st.drawn || null;
    C.rank = st.rank == null ? null : st.rank;
    const serverCount = st.count || 0;
    C.sent = serverCount;
    if (serverCount > C.count) C.count = serverCount;      // 换了手机 / 刷新后接着原来的次数
    render();
  }

  function render() {
    const practice = C.phase === 'idle';
    $('scoreLabel').textContent = practice ? '练习次数' : C.phase === 'ended' ? '最终成绩' : '本场次数';
    $('myCount').textContent = practice ? C.practiceCount : C.count;
    $('pRank').textContent = C.rank == null ? '—' : C.rank;
    $('pRank').parentElement.hidden = practice;
    renderMotion();
    renderCountStatus();
    renderAward();
    tickTime();
  }

  function renderMotion() {
    const button = $('motion');
    const active = C.phase === 'idle' || C.phase === 'playing';
    button.hidden = !active || !['permission', 'requesting'].includes(C.motion);
    button.disabled = C.motion === 'requesting';
    button.textContent = button.disabled ? '等待授权…' : '开启摇动感应';
    const hints = {
      permission: '也可直接点小羊',
      requesting: '也可直接点小羊',
      listening: '轻摇手机，或点小羊',
      ready: '感应已连接',
      denied: '感应未开启，可点小羊',
      unsupported: '点小羊也能计次',
    };
    const hint = active ? hints[C.motion] : '';
    if ($('playHint').textContent !== hint) $('playHint').textContent = hint;
  }

  // 本地倒计时。准备期不接受练习或正式计次。
  function tickTime() {
    const t = now();
    const prepare = C.phase === 'playing' && t < C.startAt;
    const live = C.phase === 'playing' && !prepare && t < C.endsAt;
    const practice = C.phase === 'idle';
    $('shakeBtn').disabled = !(practice || live);
    $('play').dataset.shakePhase = prepare ? 'ready' : C.phase;
    Party.countdown(live ? C.endsAt - t : null);
    $('gameTimer').hidden = C.phase !== 'playing';
    if (C.phase === 'playing') {
      const remaining = Math.max(0, C.endsAt - t);
      $('phaseTag').textContent = prepare ? '准备' : live ? '开始！' : '结算中';
      $('timeLeft').hidden = !prepare && remaining <= 10000;
      $('timeLeft').textContent = prepare ? String(Math.ceil((C.startAt - t) / 1000)) : (remaining / 1000).toFixed(1) + ' 秒';
      $('timerBar').style.width = (prepare ? 100 : 100 * remaining / Math.max(1, C.endsAt - C.startAt)) + '%';
    } else {
      const statuses = { idle: '试摇', paused: '等待恢复', ended: '本局结束' };
      $('phaseTag').textContent = statuses[C.phase] || '等待开赛';
      $('timeLeft').hidden = false;
      $('timeLeft').textContent = practice ? '练习不计分' : '';
    }
  }

  function renderCountStatus() {
    $('countStatus').textContent = C.phase === 'playing' && now() >= C.startAt
      ? `服务器已确认 ${C.sent} 次${C.sent < C.count ? (C.deliveryUncertain ? ' · 正在核对未确认次数' : ' · 同步中') : ''}`
      : '';
  }

  function renderAward() {
    const box = $('award');
    if (!C.drawn) { box.classList.add('hide'); return; }
    box.classList.remove('hide');
    box.innerHTML = `<h3>${esc(C.drawn.kind)}</h3><p>${esc(C.drawn.prize)} —— 找工作人员领奖</p>`;
  }

  // ---------- 摇 ----------
  const feedback = $('shakeBtn').querySelector('.sheep-badge');
  let lastPulse;
  function bump() {
    if (!C.pid || document.hidden) return;
    const t = now();
    const practice = C.phase === 'idle';
    if (!practice && (C.phase !== 'playing' || t < C.startAt || t >= C.endsAt)) return;
    if (performance.now() - C.lastShakeAt < 90) return;
    C.lastShakeAt = performance.now();
    if (practice) C.practiceCount += 1;
    else C.count += 1;
    $('myCount').textContent = practice ? C.practiceCount : C.count;
    if (!practice) renderCountStatus();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && feedback.animate) {
      lastPulse?.cancel();
      lastPulse = feedback.animate([{ transform: 'scale(.93) rotate(-5deg)' }, { transform: 'scale(1.04) rotate(4deg)' },
        { transform: 'scale(1)' }], { duration: 190, easing: 'ease-out' });
    }
  }

  function onMotion(e) {
    if (!C.pid || document.hidden || C.phase === 'paused' || C.phase === 'ended') return;
    const a = e.accelerationIncludingGravity;
    if (![a?.x, a?.y, a?.z].every(Number.isFinite)) return;
    if (C.lastAcc) {
      const d = Math.abs(a.x - C.lastAcc.x) + Math.abs(a.y - C.lastAcc.y) + Math.abs(a.z - C.lastAcc.z);
      if (d > 20) bump();
    }
    C.lastAcc = { x: a.x, y: a.y, z: a.z };
    if (C.motion !== 'ready') {
      clearTimeout(C.motionTimer);
      C.motion = 'ready';
      renderMotion();
    }
  }

  function allowMotionRetry() {
    clearTimeout(C.motionTimer);
    C.motionTimer = setTimeout(() => {
      if (C.motion === 'listening') C.motion = 'permission';
      renderMotion();
    }, 1600);
  }

  async function requestMotion() {
    if (C.motion !== 'permission') return;
    C.motion = 'requesting';
    renderMotion();
    const permission = await Party.requestShakeMotion();
    if (C.motion === 'requesting') {
      C.motion = permission === 'granted' ? 'listening' : permission === 'denied' ? 'denied' : 'permission';
      if (C.motion === 'listening') allowMotionRetry();
    }
    renderMotion();
  }

  // ---------- 上报 / 轮询 ----------
  let pending = false;
  let lastPollAt = 0;
  let queuedFinal = false;
  function schedulePoll() {
    clearTimeout(C.pollTimer);
    if (!C.pid || C.phase === 'ended' || document.hidden) return;
    const delay = C.phase === 'playing' ? 950 + Math.random() * 240 : 1500 + Math.random() * 550;
    C.pollTimer = setTimeout(poll, delay);
  }

  async function poll(final = false) {
    if (!C.pid || C.phase === 'ended' || document.hidden) return;
    if (pending) {
      queuedFinal ||= final;
      return;
    }
    const serverNow = now();
    const send = C.phase === 'playing' && serverNow >= C.startAt && serverNow < C.endsAt && C.count > C.sent;
    if ((final && !send) || (!final && (Date.now() - lastPollAt < 850 ||
        (C.phase === 'playing' && serverNow >= C.endsAt - 650 && serverNow < C.endsAt)))) {
      schedulePoll();
      return;
    }
    clearTimeout(C.pollTimer);
    pending = true;
    lastPollAt = Date.now();
    try {
      const r = send ? await post('/shake', { pid: C.pid, count: C.count, startAt: C.startAt })
        : await get('/me?pid=' + encodeURIComponent(C.pid));
      C.deliveryUncertain = !r.state;
      if (r.state && r.state.pid === C.pid) {
        if (r.error === 'rate_limit') C.count = r.state.count;
        applyState(r.state);
      } else if (r.error === 'no_player') forget();
      else renderCountStatus();
    } finally {
      pending = false;
      if (queuedFinal) {
        queuedFinal = false;
        poll(true);
      } else schedulePoll();
    }
  }

  function startPolling() {
    schedulePoll();
    clearInterval(C.tickTimer);
    if (C.phase !== 'ended') C.tickTimer = setInterval(tickTime, 100);
  }
  document.addEventListener('visibilitychange', schedulePoll);
  window.addEventListener('pagehide', () => {
    if (C.phase === 'playing' && C.count > C.sent && now() < C.endsAt &&
        !pending && Date.now() - lastPollAt >= 850) {
      navigator.sendBeacon(API + '/shake', JSON.stringify({ pid: C.pid, count: C.count, startAt: C.startAt }));
    }
  });

  // ---------- 事件 ----------
  $('motion').addEventListener('click', requestMotion);
  $('joinBtn').addEventListener('click', join);
  $('shakeBtn').addEventListener('click', bump);

  // 禁止缩放 / 双击放大（和另外三个游戏一致）
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('gesturechange', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());

  init();
})();
