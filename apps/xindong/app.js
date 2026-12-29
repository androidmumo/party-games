/* 芯动三关 · 经营闪电战 —— 手机端（零依赖） */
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
  const requests = PlayerRequests('/api/xindong');
  // 候场练习：只在已入场、等待开局时显示；纯本地，不发请求，不碰正式状态和成绩
  window.Practice?.mount('xindong', $('play'));
  const practice = (on) => window.Practice?.setVisible(on);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const K = ['A', 'B', 'C', 'D'];

  const C = {
    pid: localStorage.getItem('xd.pid') || '',
    name: '', dept: '',
    questions: [],
    phase: 'join',
    startAt: 0, slotMs: 20000, answerMs: 15000, questionCount: 6,
    score: 0, rank: null,
    submitted: new Map(), results: new Map(),
    revealReads: new Map(), action: null, resultWait: null,
    shownQ: -2,          // 当前渲染的题号
    drawn: null,
    skew: 0,

  };
  const now = () => Date.now() + C.skew;

  // ---------- 状态 ----------
  window.addEventListener('party-result', e => applyState(e.detail));
  function applyState(s, qs) {
    Party.observe(s);
    if (s?.name) Party.remember(s.code || '', s.name);
    if (s?.phase === 'ended') Party.ended();
    if (qs) C.questions = qs;
    if (!s) return;
    if (s.now) C.skew = s.now - Date.now();
    C.name = s.name || C.name;
    C.dept = s.dept || '';
    C.phase = s.phase;
    C.startAt = s.startAt || C.startAt;
    C.slotMs = s.slotMs || C.slotMs;
    C.answerMs = s.answerMs || C.answerMs;
    C.questionCount = s.questionCount || C.questionCount;
    C.score = s.score != null ? s.score : C.score;
    C.rank = s.rank;
    C.drawn = s.drawn || null;
    if (s.myAnswered && s.q >= 0) C.submitted.set(s.q, s.myChoice);
    render();
    if (C.phase === 'idle') waitForStart();
    if (C.phase === 'ended') {
      C.shownQ = -1;
      render();
    }
  }

  // 主持人重置全场后，旧 pid 会失效 → 回到入场页，而不是卡住
  function forget() {
    C.pid = '';
    C.phase = 'join';
    localStorage.removeItem('xd.pid');
    C.submitted.clear();
    C.results.clear();
    C.revealReads.clear();
    C.action = null;
    C.resultWait = null;
    C.shownQ = -2;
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

  function sync(q) {
    const pid = C.pid;
    if (!pid) return;
    const pending = requests.status('/me?pid=' + encodeURIComponent(pid) + (q == null ? '' : '&result=' + q));
    if (!pending) return;
    return pending.then(r => {
      if (C.pid !== pid) return;
      if (r.ok) {
        applyState(r.state, r.questions);
        if (r.result) C.results.set(r.result.q, r.result);
        if (C.action?.status === 'checking' && r.state.q === C.action.q && r.state.inAnswer) {
          C.action.status = 'retry';
        }
      } else if (r.error === 'no_player') forget();
    }).catch(() => {});
  }

  function waitForStart() {
    const pid = C.pid;
    requests.wait(pid, () => C.pid === pid && C.phase === 'idle', r => {
      if (r.state) applyState(r.state, r.questions);
      else if (r.error === 'no_player') forget();
    });
  }

  async function waitForResult(pid, q) {
    if (C.resultWait === q) return;
    C.resultWait = q;
    try {
      const reply = await requests.get('/me?pid=' + encodeURIComponent(pid) + '&result=' + q + '&wait=1', {}, C.slotMs + 6000);
      if (C.pid !== pid || C.phase !== 'playing') return;
      if (reply.state) applyState(reply.state);
      const result = reply.result || (reply.correctIndex != null && reply);
      if (result) {
        C.results.set(q, result);
        if (C.shownQ === q) {
          C.score = result.score;
          C.rank = result.rank;
          render();
        }
      }
    } catch { /* 如果连接中断，进入揭晓后通过普通状态查询补取。 */ }
    finally { if (C.resultWait === q) C.resultWait = null; }
  }

  // ---------- 渲染 ----------
  function render() {
    practice(C.phase === 'idle' && !!C.pid);
    $('join').classList.toggle('hide', C.phase !== 'join');
    $('play').classList.toggle('hide', C.phase === 'join');
    if (C.phase === 'join') return;

    $('pName').textContent = C.name || '—';
    $('pDept').textContent = C.dept ? '· ' + C.dept : '';
    $('pScore').textContent = String(C.score);
    $('pRank').textContent = C.rank ? `第 ${C.rank} 名` : '—';

    if (C.phase === 'ended') {
      $('roundNo').textContent = `全部 ${C.questionCount} 题结束`;
      $('partName').textContent = '';
      $('qtext').textContent = '闯关完成';
      $('opts').innerHTML = '';
      $('timerBar').style.width = '0%';
      $('result').classList.add('hide');
      setMsg('', '');
      renderAward();
      return;
    }

    if (C.phase === 'idle') {
      $('roundNo').textContent = '等待开赛';
      $('partName').textContent = `共 ${C.questionCount} 题`;
      $('qtext').textContent = '';
      $('opts').innerHTML = '';
      $('timerBar').style.width = '100%';
      $('result').classList.add('hide');
      setMsg('', '');
      return;
    }
  }

  function setMsg(text, cls) {
    const el = $('msg');
    el.textContent = text || '';
    el.className = 'msg' + (cls ? ' ' + cls : '');
  }

  function renderQuestion(q) {
    const Q = C.questions[q];
    if (!Q) return;
    C.shownQ = q;
    $('roundNo').textContent = `第 ${q + 1} / ${C.questionCount} 题`;
    $('partName').textContent = Q.partName || '';
    $('qtext').textContent = Q.text;
    $('result').classList.add('hide');

    const box = $('opts');
    box.innerHTML = '';
    Q.options.forEach((text, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt';
      b.dataset.k = K[i];
      b.textContent = text;
      b.addEventListener('click', () => submit(q, i));
      box.appendChild(b);
    });
    setMsg('选一个 —— 答对 10 分，越快分越高', '');
  }

  function renderResult(q, res) {
    const box = $('result');
    box.classList.remove('hide');
    const counts = res.counts || [0, 0, 0, 0];
    const sum = Math.max(1, counts.reduce((a, b) => a + b, 0));
    const cells = counts.map((n, i) => `<div><b>${Math.round((n / sum) * 100)}%</b>${K[i]}${i === res.correctIndex ? ' ✓' : ''}</div>`).join('');
    let head;
    if (!res.answered) head = '<h3 class="bad">这题没答上</h3>';
    else if (res.correct) head = `<h3 class="ok">✓ 答对 +${res.points} 分${res.points > 10 ? `（速度 +${res.points - 10}）` : ''}</h3>`;
    else head = `<h3 class="bad">✗ 答错了，正确答案是 ${K[res.correctIndex]}</h3>`;
    box.innerHTML = `${head}
      <div class="dist">${cells}</div>
      <div style="margin-top:8px;color:var(--dim);font-size:12.5px">用时 ${(res.ms / 1000).toFixed(1)} 秒 · 全场正确率 ${Math.round((res.correctRate || 0) * 100)}% · 你目前 ${res.score} 分${res.rank ? ` · 第 ${res.rank} 名` : ''}</div>`;
  }

  function renderAward() {
    const box = $('award');
    if (!C.drawn) { box.classList.add('hide'); return; }
    box.classList.remove('hide');
    box.innerHTML = `<h3>${esc(C.drawn.kind)}：${esc(C.drawn.prize)}</h3><p>请按大屏提示领奖</p>`;
  }

  // ---------- 答题 ----------
  async function submit(q, choice) {
    const elapsed = now() - C.startAt;
    if (C.phase !== 'playing' || Math.floor(elapsed / C.slotMs) !== q || elapsed - q * C.slotMs >= C.answerMs || C.submitted.has(q)) return;
    const previous = C.action?.q === q ? C.action : null;
    if (previous && (previous.status !== 'retry' || previous.attempts >= 2 || choice !== previous.choice)) return;
    const pid = C.pid;
    const action = { q, choice, status: 'sending', attempts: (previous?.attempts || 0) + 1 };
    C.action = action;
    try {
      const reply = await requests.post('/answer', { pid, q, choice, ack: true });
      if (C.action !== action || C.pid !== pid) return;
      if (reply.ok && reply.q === q) {
        C.submitted.set(q, reply.choice);
        C.action = null;
        waitForResult(pid, q);
      } else if (reply.error === 'no_player') {
        forget();
      } else {
        if (reply.state) applyState(reply.state);
        if (C.submitted.has(q)) {
          C.action = null;
          waitForResult(pid, q);
        } else action.status = 'closed';
      }
    } catch {
      if (C.action !== action || C.pid !== pid) return;
      action.status = 'checking';
      action.checkAt = Date.now() + 300 + Math.random() * 350;
    }
  }

  function paintChoices(choice, enabled, result) {
    $('opts').querySelectorAll('button').forEach((button, index) => {
      button.disabled = !enabled(index);
      button.classList.toggle('picked', choice === index);
      button.classList.toggle('correct', result?.correctIndex === index);
      button.classList.toggle('wrong', result?.answered && choice === index && !result.correct);
    });
  }

  // ---------- 时钟 ----------
  function tick() {
    if (C.phase !== 'playing') return;
    const el = now() - C.startAt;
    if (el < 0) { setMsg('马上开始…', 'warn'); return; }
    const q = Math.floor(el / C.slotMs);
    if (q >= C.questionCount) {
      sync();
      return;
    }
    const result = C.results.get(q);
    const inAnswer = !result && (el - q * C.slotMs) < C.answerMs;
    const bar = $('timerBar');

    if (C.shownQ !== q) renderQuestion(q);
    const action = C.action?.q === q ? C.action : null;
    const choice = C.submitted.get(q) ?? action?.choice;
    if (inAnswer) {
      const left = C.answerMs - (el - q * C.slotMs);
      Party.countdown(left);
      $('timerBar').style.width = `${Math.max(0, (left / C.answerMs) * 100).toFixed(1)}%`;
      document.querySelector('.timer').classList.toggle('low', left < 4000);
      paintChoices(choice, index => !C.submitted.has(q) && (!action || (action.status === 'retry' && action.attempts < 2 && action.choice === index)));
      if (C.submitted.has(q)) setMsg('已提交，等揭晓…', 'warn');
      else if (action) {
        const messages = { sending: '提交中…', checking: '连接不稳，正在核对提交…', retry: '尚未确认，请再点一次原选项', closed: '本题提交已截止' };
        setMsg(action.status === 'retry' && action.attempts >= 2 ? '暂无法确认，等本题揭晓' : messages[action.status], 'warn');
        if (action.status === 'checking' && Date.now() >= action.checkAt) {
          const pending = sync();
          if (pending) pending.then(() => {
            if (C.action === action && action.status === 'checking') action.status = 'retry';
            if (C.submitted.has(q)) waitForResult(C.pid, q);
          });
        }
      } else setMsg(left <= 10000 ? '请选择答案' : `还剩 ${(left / 1000).toFixed(1)} 秒`, left < 4000 ? 'bad' : '');
    } else {
      Party.countdown(null);
      const left = C.slotMs - (el - q * C.slotMs);
      $('timerBar').style.width = `${Math.min(100, Math.max(0, (left / (C.slotMs - C.answerMs)) * 100)).toFixed(1)}%`;
      document.querySelector('.timer').classList.add('low');
      paintChoices(choice, () => false, result);
      const mayHaveAnswer = C.submitted.has(q) || (action && action.status !== 'closed');
      if (!result && C.resultWait !== q && mayHaveAnswer && C.slotMs - C.answerMs - left >= requests.revealDelay && (C.revealReads.get(q) || 0) < 2) {
        if (sync(q)) C.revealReads.set(q, (C.revealReads.get(q) || 0) + 1);
      }
      if (result) {
        if ($('result').classList.contains('hide')) renderResult(q, result);
        setMsg('', '');
      } else if (mayHaveAnswer) setMsg('等待服务器确认本题结果…', 'warn');
      else setMsg('这题没答上，等下一题', 'bad');
    }
  }

  // ---------- 绑定 ----------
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
      localStorage.setItem('xd.pid', r.pid);
      if (r.restored) toast('已恢复你之前的进度，不用重新开始');
      C.submitted.clear();
      C.results.clear();
      C.revealReads.clear();
      C.action = null;
      C.shownQ = -2;
      applyState(r.state, r.questions);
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
        if (r.ok) { applyState(r.state, r.questions); return; }
        if (r.error === 'no_player') { localStorage.removeItem('xd.pid'); C.pid = ''; }
        else recover = true;
      } catch { recover = true; }   // 弱网：保留本场 pid，给可见提示 + 可重试
    }
    C.phase = 'join';
    render();
    if (recover) Party.entryRecover($('joinMsg'), $('joinBtn'));
  })();

  window.__xd = { C, submit, sync };
})();
