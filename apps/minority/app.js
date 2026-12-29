/* 少数派生存 —— 手机端客户端（零依赖） */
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
  const requests = PlayerRequests('/api/minority');
  // 候场练习：只在已入场、等待开局时显示；纯本地，不发请求，不碰正式状态和成绩
  window.Practice?.mount('minority', $('play'));
  const practice = (on) => window.Practice?.setVisible(on);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const C = {
    pid: localStorage.getItem('min.pid') || '',
    name: '', dept: '',
    drawn: null,
    phase: 'join',          // join | idle | voting | reveal | ended
    round: 0, totalRounds: 12, roundMs: 8000, revealMs: 3500,
    prompt: ['—', '—'],
    deadline: 0, nextStartsAt: 0, nextInfo: null,
    alive: true, lives: 5, maxLives: 5, score: 0, coins: 0,
    voted: false, myChoice: null,
    aliveCount: 0, votedCount: 0, bots: 0, dictator: null,
    result: null,
    skew: 0,
    busy: false,
    betPending: null,
    peekTimer: null,
    action: null,
    resultWait: null,
    roundSyncAt: 0,
    stateAt: 0,
  };
  const now = () => Date.now() + C.skew;

  // ---------- 状态落地 ----------
  window.addEventListener('party-result', e => applyState(e.detail));
  function applyState(s) {
    Party.observe(s);
    if (s?.name) Party.remember(s.code || '', s.name);
    if (s?.phase === 'ended') Party.ended();
    if (!s || s.now < C.stateAt) return;
    C.waiting = s.phase === 'idle';
    C.stateAt = s.now;
    if (s.now) C.skew = s.now - Date.now();
    C.name = s.name; C.dept = s.dept;
    C.drawn = s.drawn || null;
    C.alive = s.alive; C.lives = s.lives; C.maxLives = s.maxLives || 5; C.score = s.score; C.coins = s.coins;
    C.round = s.round; C.totalRounds = s.totalRounds; C.roundMs = s.roundMs;
    C.prompt = s.prompt || ['—', '—'];
    C.aliveCount = s.aliveCount; C.votedCount = s.votedCount; C.bots = s.bots || 0;
    C.dictator = s.dictator || null;
    if (s.round !== C.action?.round || s.voted || s.phase !== 'voting') C.action = null;
    C.voted = !!s.voted || C.action?.status === 'confirmed';
    C.myChoice = s.myChoice || (C.voted ? C.action?.side : null);
    C.betPending = s.bet || null;
    if (s.phase === 'voting') {
      C.phase = 'voting'; C.deadline = s.roundEndsAt; C.result = null;
    } else if (s.phase === 'reveal') {
      C.phase = 'reveal'; C.result = s.result; C.nextInfo = s.next; C.nextStartsAt = s.revealEndsAt;
    } else if (s.phase === 'ended') {
      C.phase = 'ended'; C.result = s.result || C.result;
    } else {
      C.phase = 'idle';
    }
    render();
    managePeek();
    if (C.phase === 'idle') waitForStart();
  }

  function applyResult(res) {
    const r = res.result;
    if (!r) return;
    C.result = r;
    C.alive = r.alive; C.lives = r.lives != null ? r.lives : C.lives; C.score = r.score; C.coins = r.coins;
    C.phase = 'reveal';
    C.nextInfo = res.next;
    C.nextStartsAt = res.next ? res.next.startsAt : now() + 3500;
    C.action = null;
    render();
    managePeek();
  }


  // 误退出后重新进来：告诉玩家进度还在
  function toast(text) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 4200);
  }

  function forget() {
    localStorage.removeItem('min.pid');
    C.pid = '';
    C.phase = 'join';
    C.stateAt = 0;
    C.action = null;
    C.resultWait = null;
    Party.entryReset($('joinMsg'), $('joinBtn'));
    render();
  }

  function sync() {
    const pid = C.pid;
    if (!pid) return;
    const pending = requests.status('/me?pid=' + encodeURIComponent(pid));
    if (!pending) return;
    return pending.then(r => {
      if (C.pid !== pid) return;
      if (r.ok) applyState(r.state);
      else if (r.error === 'no_player') forget();
    }).catch(() => {});
  }

  function waitForStart() {
    const pid = C.pid;
    requests.wait(pid, () => C.pid === pid && C.phase === 'idle', r => {
      if (r.state) applyState(r.state);
      else if (r.error === 'no_player' || r.error === 'reset') forget();
    });
  }

  async function waitForResult(pid, round) {
    if (C.resultWait === round) return;
    C.resultWait = round;
    try {
      const reply = await requests.get('/me?pid=' + encodeURIComponent(pid) + '&waitRound=' + round, {}, C.roundMs + 6000);
      if (C.pid !== pid || C.round !== round || C.phase !== 'voting') return;
      if (reply.result?.round === round) applyResult(reply);
      else if (reply.state) applyState(reply.state);
    } catch { /* 如果连接中断，截止后通过普通状态查询补取。 */ }
    finally { if (C.resultWait === round) C.resultWait = null; }
  }

  // ---------- 渲染 ----------
  function setMsg(text, cls) {
    const el = $('msg');
    el.textContent = text || '';
    el.className = 'msg' + (cls ? ' ' + cls : '');
  }

  function render() {
    practice(C.phase === 'idle' && C.waiting && !!C.pid);
    $('join').classList.toggle('hide', C.phase !== 'join');
    $('play').classList.toggle('hide', C.phase === 'join');
    if (C.phase === 'join') return;

    $('pName').textContent = C.name || '—';
    $('pDept').textContent = C.dept ? '· ' + C.dept : '';
    $('pScore').textContent = String(C.score);
    const tag = $('pTag');
    tag.textContent = C.alive ? `♥ ${C.lives}` : '出局';
    tag.className = 'tag ' + (C.alive ? 'alive' : 'out');

    if (C.phase === 'voting') {
      $('roundNo').textContent = `第 ${C.round} / ${C.totalRounds} 轮`;
      $('roundMeta').textContent = `已投 ${C.votedCount} · 存活 ${C.aliveCount}` + (C.bots ? ` · 机器 ${C.bots}` : '');
    } else if (C.phase === 'reveal') {
      $('roundNo').textContent = `第 ${C.round} / ${C.totalRounds} 轮 · 结算`;
      $('roundMeta').textContent = `存活 ${C.aliveCount}`;
    } else if (C.phase === 'ended') {
      renderAward();
      $('roundNo').textContent = '本轮结束';
      $('roundMeta').textContent = '';
    } else {
      $('roundNo').textContent = '等待开赛';
      $('roundMeta').textContent = `存活 ${C.aliveCount}`;
    }

    const p = C.prompt || ['—', '—'];
    $('prompt').innerHTML = C.phase === 'voting'
      ? `你要 <span style="color:var(--a)">${esc(p[0])}</span> 还是 <span style="color:var(--b)">${esc(p[1])}</span>？`
      : (C.phase === 'reveal' ? `<small>本轮题目</small>${esc(p[0])} / ${esc(p[1])}` : '准备好了吗');

    $('labelA').textContent = p[0];
    $('labelB').textContent = p[1];

    const action = C.action;
    const canVote = C.phase === 'voting' && now() < C.deadline && C.alive && !C.voted;
    const canChoose = side => canVote && (!action || (action.status === 'retry' && action.attempts < 2 && action.side === side));
    $('btnA').disabled = !canChoose('A');
    $('btnB').disabled = !canChoose('B');
    $('btnA').classList.toggle('picked', (C.myChoice || action?.side) === 'A');
    $('btnB').classList.toggle('picked', (C.myChoice || action?.side) === 'B');

    // 底部提示
    if (C.phase === 'voting') {
      if (!C.alive) setMsg('你已被淘汰 —— 可以押下一轮的少数派', 'warn');
      else if (C.voted) setMsg(`已提交 ${C.myChoice}，等本轮结算…`, 'warn');
      else if (action) {
        const messages = { sending: '提交中…', checking: '连接不稳，正在核对提交…', retry: '尚未确认，请再点一次原选项', closed: '本轮投票已截止' };
        setMsg(action.status === 'retry' && action.attempts >= 2 ? '暂无法确认，等本轮揭晓' : messages[action.status], 'warn');
      }
      else setMsg('选少数派 · 未投可能扣命', '');
    } else if (C.phase === 'reveal') {
      setMsg(C.alive ? '晋级！等下一轮' : '淘汰了，等下一轮押注', C.alive ? 'ok' : 'bad');
    } else if (C.phase === 'idle') {
      setMsg('', '');
    } else {
      setMsg('', '');
    }

    renderResult();
    renderBet();

    // 独裁者提示
    const peek = $('peek');
    if (C.dictator === 'me' && C.phase === 'voting') {
      peek.classList.remove('hide');
      peek.innerHTML = '<b>你是本轮独裁者</b>：能看到实时票数（别人看不到）。<span id="peekTxt"></span>';
    } else if (C.dictator === 'other' && C.phase === 'voting') {
      peek.classList.remove('hide');
      peek.innerHTML = '<b>本轮独裁者</b>正在偷看票数 · 你只能凭感觉';
    } else {
      peek.classList.add('hide');
    }
  }

  function renderResult() {
    const box = $('resultBox');
    const r = C.result;
    if (!r || (C.phase !== 'reveal' && C.phase !== 'ended')) { box.classList.add('hide'); box.innerHTML = ''; return; }
    box.classList.remove('hide');
    const mine = r.myChoice || '—';
    const survived = r.survived;
    const total = r.total || { A: 0, B: 0 };
    const sum = Math.max(1, total.A + total.B);
    const pctA = Math.round((total.A / sum) * 100);
    const pctB = 100 - pctA;

    const livesNow = r.lives != null ? r.lives : C.lives;
    const head = r.tie ? '平票 —— 无人扣命 +5'
      : survived ? '押中少数派 +10'
        : (livesNow <= 0 ? `出局（命用完了）` : `站错队 −1 命 · 还剩 ${livesNow} 命`);
    box.innerHTML = `
      <h3 class="${survived ? 'ok' : 'bad'}">${head}</h3>
      <div class="bars">
        <div class="bar a ${r.minority === 'A' ? 'minority' : ''}"><i style="width:${pctA}%"></i><span>A · ${total.A} 票</span></div>
        <div class="bar b ${r.minority === 'B' ? 'minority' : ''}"><i style="width:${pctB}%"></i><span>B · ${total.B} 票</span></div>
      </div>
      <div class="note">你选了 <b>${esc(mine)}</b>${r.tie ? '' : (r.minority === mine ? ' → 少数派 ✓' : ' → 多数派 ✗')} · 本轮存活 ${r.survivedCount} / 淘汰 ${r.eliminatedCount}${r.bots ? ` · 含机器人 ${r.bots}（${r.botVotes.A}A:${r.botVotes.B}B）` : ''}</div>
      ${r.dictator ? `<div class="note">本轮独裁者：${esc(r.dictator)}</div>` : ''}
    `;
  }

  function renderBet() {
    const box = $('betBox');
    const canBet = !C.alive && (C.phase === 'voting' || C.phase === 'reveal') && !C.betPending;
    box.classList.toggle('hide', !canBet);
    if (canBet) {
      $('coinsHint').textContent = C.coins > 0
        ? `已有 ${C.coins} 个复活币，攒到 2 个自动复活。`
        : '还没有复活币。押中一轮 +1。';
    } else if (!C.alive && C.betPending) {
      box.classList.remove('hide');
      $('coinsHint').textContent = `已押 ${C.betPending}，等这轮结算…`;
    }
  }

  function renderAward() {
    const box = $('award');
    if (!box) return;
    if (!C.drawn) { box.classList.add('hide'); return; }
    box.classList.remove('hide');
    box.innerHTML = `<h3>${esc(C.drawn.kind)}</h3><p>${esc(C.drawn.prize)} —— 找工作人员领奖${C.drawn.rank ? `（第 ${C.drawn.rank} 名）` : ''}</p>`;
  }

  // ---------- 操作 ----------
  async function join() {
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
      localStorage.setItem('min.pid', r.pid);
      if (r.restored) toast('已恢复你之前的进度，不用重新开始');
      applyState(r.state);
    } catch {
      // 弱网失败：给可见提示并保持可重试，已有进度不动（不用弹窗挡住页面）。
      Party.entryFail($('joinMsg'), $('joinBtn'), 'network', code);
    } finally {
      $('joinBtn').disabled = false;
    }
  }

  async function vote(side) {
    if (!C.alive || C.voted || C.phase !== 'voting' || now() >= C.deadline) return;
    const previous = C.action;
    if (previous && (previous.status !== 'retry' || previous.attempts >= 2 || previous.side !== side)) return;
    const { pid, round } = C;
    const action = { round, side, status: 'sending', attempts: (previous?.attempts || 0) + 1 };
    C.action = action;
    render();
    try {
      const reply = await requests.post('/vote', { pid, round, choice: side, ack: true });
      if (C.pid !== pid || C.round !== round || C.action !== action) return;
      if (reply.ok && reply.round === round) {
        action.status = 'confirmed';
        C.voted = true;
        C.myChoice = reply.choice;
        waitForResult(pid, round);
      } else if (reply.error === 'no_player') {
        forget();
      } else {
        action.status = 'closed';
        if (reply.state) applyState(reply.state);
        if (C.voted && C.phase === 'voting') waitForResult(pid, round);
      }
      render();
    } catch {
      if (C.pid !== pid || C.round !== round || C.action !== action) return;
      action.status = 'checking';
      action.checkAt = Date.now() + 300 + Math.random() * 350;
      render();
    }
  }

  async function bet(side) {
    if (C.busy || C.alive || C.betPending || !['voting', 'reveal'].includes(C.phase)) return;
    const { pid, round } = C;
    C.busy = true;
    $('betA').disabled = true;
    $('betB').disabled = true;
    $('coinsHint').textContent = '提交中…';
    try {
      const reply = await requests.post('/bet', { pid, choice: side });
      if (C.pid !== pid || C.round !== round) return;
      if (reply.state) applyState(reply.state);
      else $('coinsHint').textContent = '未能确认押注，请再试一次';
    } catch {
      if (C.pid === pid && C.round === round) {
        $('coinsHint').textContent = '连接不稳，正在核对押注…';
        await sync();
        if (!C.betPending) $('coinsHint').textContent = '尚未确认押注，可重试';
      }
    } finally {
      C.busy = false;
      $('betA').disabled = !!C.betPending;
      $('betB').disabled = !!C.betPending;
    }
  }

  // 独裁者实时票数
  function managePeek() {
    const need = C.dictator === 'me' && C.phase === 'voting' && C.pid;
    if (need && !C.peekTimer) {
      C.peekTimer = setInterval(async () => {
        if (C.phase !== 'voting' || C.dictator !== 'me') { clearInterval(C.peekTimer); C.peekTimer = null; return; }
        if (C.peeking || document.hidden) return;
        C.peeking = true;
        try {
          const r = await requests.get('/peek?pid=' + encodeURIComponent(C.pid));
          const el = $('peekTxt');
          if (el && r.ok) el.textContent = ` 现在 A ${r.counts.A} · B ${r.counts.B}（${r.votes} 人已投）`;
        } catch { /* */ }
        finally { C.peeking = false; }
      }, 1300);
    } else if (!need && C.peekTimer) {
      clearInterval(C.peekTimer); C.peekTimer = null;
    }
  }

  // ---------- 时钟 ----------
  function tick() {
    const t = now();
    const bar = $('timerBar');
    const wrap = bar.parentElement;

    Party.countdown(C.phase === 'voting' ? C.deadline - t : null);
    if (C.phase === 'voting') {
      const left = Math.max(0, C.deadline - t);
      bar.style.width = `${Math.min(100, (left / C.roundMs) * 100).toFixed(1)}%`;
      wrap.classList.toggle('low', left < 2000);
      if (left <= 0) {
        $('btnA').disabled = true;
        $('btnB').disabled = true;
        setMsg(C.voted ? '结算中…' : '本轮投票已截止，等结算…', 'warn');
        if (C.resultWait !== C.round && t >= C.deadline + requests.revealDelay) sync();
      } else if (C.action?.status === 'checking' && Date.now() >= C.action.checkAt) {
        const action = C.action;
        const pending = sync();
        if (pending) pending.then(() => {
          if (C.action === action && action.status === 'checking') action.status = 'retry';
          if (C.voted && C.phase === 'voting') waitForResult(C.pid, C.round);
          render();
        });
      } else if (C.roundSyncAt && t >= C.roundSyncAt && sync()) {
        C.roundSyncAt = 0;
      }
    } else if (C.phase === 'reveal') {
      const left = Math.max(0, C.nextStartsAt - t);
      bar.style.width = `${Math.min(100, (left / 3500) * 100).toFixed(1)}%`;
      wrap.classList.add('low');
      if (left <= 0 && C.nextInfo) {
        if (C.nextInfo.hasNext) beginRoundLocal(C.nextInfo);
        else if (t >= C.nextStartsAt + requests.revealDelay) sync();
      }
    } else {
      bar.style.width = '100%';
      wrap.classList.remove('low');
    }
  }

  function beginRoundLocal(next) {
    C.phase = 'voting';
    C.round = next.nextRound;
    C.prompt = next.nextPrompt || C.prompt;
    C.deadline = next.startsAt + next.roundMs;
    C.roundMs = next.roundMs;
    C.voted = false; C.myChoice = null; C.result = null; C.betPending = null; C.action = null;
    C.roundSyncAt = next.startsAt + requests.revealDelay;
    render();
    managePeek();
  }

  // ---------- 绑定 ----------
  $('joinBtn').addEventListener('click', join);
  $('btnA').addEventListener('click', () => vote('A'));
  $('btnB').addEventListener('click', () => vote('B'));
  $('betA').addEventListener('click', () => bet('A'));
  $('betB').addEventListener('click', () => bet('B'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && C.pid) sync(); });

  setInterval(tick, 100);

  // ---------- 启动 ----------
  (async () => {
    let recover = false;
    if (C.pid) {
      try {
        const r = await requests.get('/me?pid=' + encodeURIComponent(C.pid));
        if (r.ok) { applyState(r.state); return; }
        if (r.error === 'no_player') forget();
        else recover = true;
      } catch { recover = true; }   // 弱网：保留本场 pid，给可见提示 + 可重试
    }
    C.phase = 'join';
    render();
    if (recover) Party.entryRecover($('joinMsg'), $('joinBtn'));
  })();

  window.__min = { C, vote, bet, sync, applyState };
})();
