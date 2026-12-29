// Keep the entered identity in this tab only. Each game still validates its own join.
(() => {
  const keys = { shake: 'shake.pid', minority: 'min.pid', avg23: 'a23.pid', xindong: 'xd.pid' };
  const slug = location.pathname.split('/')[3];
  const $ = id => document.getElementById(id);
  const profile = () => JSON.parse(sessionStorage.getItem('party.player') || '{}');
  const remember = (code, name) => sessionStorage.setItem('party.player', JSON.stringify({ code, name }));
  const lobby = !slug;
  let active = false, paused = false, lastSeen = 0, checkingRecovery = false;
  async function checkRecovery() {
    if (!active || document.hidden || watching || checkingRecovery) return;
    checkingRecovery = true;
    try {
      const s = await load('/api/stage?watch=' + slug);
      if (s.phase === 'paused') {
        paused = true;
        if (!$('pauseNotice')) {
          const n = document.createElement('div');
          n.id = 'pauseNotice';
          n.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#530917;color:#ffdb83';
          n.textContent = '比赛暂停，等待主持人恢复';
          document.body.append(n);
        }
      } else if (paused || s.resumedAt > lastSeen || s.phase === 'idle') location.reload();
    } catch { /* Retry on next heartbeat. */ }
    finally { checkingRecovery = false; }
  }
  const link = $('partyNext');
  async function load(path, options = {}, timeout = 5000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(path, { cache: 'no-store', ...options, signal: controller.signal });
      // 网关或服务异常按弱网失败处理，别让调用方把 5xx 当成业务错误给出误导提示。
      if (response.status >= 500 || response.status === 429 || response.status === 408) throw new Error('暂时无法连接游戏服务');
      return await response.json();
    } finally { clearTimeout(timer); }
  }

  // 入场文案：大厅和四个入口共用一套。弱网失败必须看得见，并且按钮能再点一次。
  const entryText = {
    sending: '入场中…',
    retry: '重试入场',
    network: '网络不稳，暂未确认入场，请再试一次',
    recover: '网络不稳，暂时无法确认进度，请重试或刷新本页',
  };
  function entryMessage(error, code) {
    if (error === 'not_in_roster') return `工号「${code}」不在名单里，请找工作人员核对`;
    if (error === 'need_code') return '请填写工号';
    if (error === 'stage_changed') return '场次已变化，请重新入场';
    if (error === 'network') return entryText.network;
    return '入场失败，请再试一次';
  }
  // 写入可见提示，并把按钮恢复成可重试状态。
  function entryFail(message, button, error, code) {
    if (message) message.textContent = entryMessage(error, code);
    if (button) { button.disabled = false; button.textContent = entryText.retry; }
  }
  // 已有进度但暂时核对不上：同样给可见提示，按钮可重试，不清掉本场进度。
  function entryRecover(message, button) {
    if (message) message.textContent = entryText.recover;
    if (button) { button.disabled = false; button.textContent = entryText.retry; }
  }
  // 回到入场页：清掉上一次的失败提示，按钮恢复成首次入场的样子。
  function entryReset(message, button) {
    if (message) message.textContent = '';
    if (button) { button.disabled = false; button.textContent = '确认入场'; }
  }
  const motionKey = 'party.shake.motion';
  const shakeMotionState = () => sessionStorage.getItem(motionKey);
  let motionRequest;
  function requestShakeMotion() {
    if (typeof window.DeviceMotionEvent?.requestPermission !== 'function') return;
    if (motionRequest) return motionRequest;
    let timer;
    try {
      motionRequest = Promise.race([
        window.DeviceMotionEvent.requestPermission(),
        new Promise(resolve => { timer = setTimeout(resolve, 5000); }),
      ]).then(state => {
        if (state === 'granted' || state === 'denied') sessionStorage.setItem(motionKey, state);
        return state;
      }).catch(() => undefined).finally(() => {
        clearTimeout(timer);
        motionRequest = undefined;
      });
    } catch { /* Some in-app browsers do not expose usable motion permission. */ }
    return motionRequest;
  }

  let stage, watching = lobby, busy = false, lastResult = -1, joining = false;
  const labels = { paused: '等待恢复', idle: '入场中', ended: '已结束' };
  const title = g => g.title.split(' · ')[0];

  const rules = {
    shake: '轻摇或连点，次数越多越靠前',
    minority: '选 A 或 B，少数派得分',
    xindong: '答对 +10 分，越快加分越多',
    avg23: '选 0–100，猜平均数的 2/3',
  };
  let lastPrizes = '';
  function paintPrizes(items, gameSlug) {
    const signature = JSON.stringify([gameSlug, items]);
    if (!items || signature === lastPrizes) return;
    lastPrizes = signature;
    $('gifts').hidden = !items.length;
    $('quantity').textContent = items.reduce((sum, item) => sum + item.count, 0) + ' 件';
    $('awardRule').textContent = awardRule(gameSlug);
    $('prizes').replaceChildren(...items.map(item => {
      const li = document.createElement('li');
      const qty = document.createElement('span');
      qty.textContent = '× ' + item.count;
      li.append(item.name, qty);
      return li;
    }));
  }

  function paintLobby(game) {
    const ended = game.phase === 'ended';
    $('phase').textContent = game.resultAt ? '已开奖' : labels[game.phase] || '进行中';
    $('title').textContent = title(game);
    $('rule').textContent = ended ? '' : rules[game.slug];
    if (!$('code').value.trim()) $('identity').open = true;
    if (!joining) {
      link.textContent = ended ? '查看结果' : '入场';
      link.disabled = false;
    }
    $('status').textContent = ended ? '' : stage.roster ? '工号匹配姓名' : '入场显示工号';
    paintPrizes(stage.prizes, game.slug);
  }

  async function refresh() {
    if (busy || !watching || document.hidden) return;
    busy = true;
    try {
      if (lobby) {
        stage = await load('/api/stage?lobby');
        paintLobby(stage.games.find(g => g.slug === stage.current));
      } else {
        link.textContent = '返回大厅';
        const self = await load('/api/stage?watch=' + slug);
        if (lastResult !== self.resultAt) {
          const pid = localStorage.getItem(keys[slug]);
          if (!pid) return;
          const me = await load('/api/' + slug + '/me?pid=' + encodeURIComponent(pid));
          if (me.error === 'no_player') {
            localStorage.removeItem(keys[slug]);
            location.replace('/party/');
          } else if (me.ok && me.state.phase === 'ended') {
            lastResult = self.resultAt;
            const msg = $('partyOutcome');
            $('interlude').hidden = !lastResult || !!me.state.drawn;
            msg.textContent = !lastResult ? '等待开奖' : me.state.drawn ? '恭喜中奖，请按大屏提示领奖' : '本场未中奖，感谢参与';

            window.dispatchEvent(new CustomEvent('party-result', { detail: me.state }));
          }
        }
      }
    } catch {
      if (lobby) {
        $('phase').textContent = '连接中';
        $('status').textContent = '网络不稳，正在重新连接…';
        link.disabled = true;
      }
    } finally { busy = false; }
  }

  // 使用服务器确认的个人成绩。未参与者不生成百分比或虚构名次。
  function personal(s) {
    if (!$('myResult')) {
      const card = document.createElement('section');
      card.id = 'myResult';
      $('award').before(card);
    }
    let items;
    if (slug === 'shake' && s.count) {
      items = [['确认次数', s.count], ['有效参与', s.participants + ' 人'],
        ['超过对手', s.participants > 1 ? Math.round(s.aheadOf * 100 / (s.participants - 1)) + '%' : '—']];
    } else if (slug === 'xindong' && s.answered) {
      items = [['答对 / 作答', s.correctCount + ' / ' + s.answered], ['正确率', Math.round(100 * s.correctCount / s.answered) + '%'],
        ['最快作答', (s.fastestMs / 1000).toFixed(2) + ' 秒']];
    } else if (slug === 'minority' && s.personal?.votes) {
      items = [['正式投票', s.personal.votes + ' 轮'], ['存活', s.personal.survived + ' 轮'], ['押中少数派', s.personal.minority + ' 次']];
    } else if (slug === 'avg23' && s.picks?.length) {
      const best = s.picks.reduce((a, b) => a.dist <= b.dist ? a : b);
      items = [['最佳轮次', '第 ' + (best.round + 1) + ' 轮'], ['你的数字', best.value], ['距目标', best.dist.toFixed(2)]];
    }
    const card = $('myResult');
    card.textContent = items ? '' : '本场未记录到有效参与';
    for (const [label, value] of items || []) {
      const item = document.createElement('div');
      const score = document.createElement('b');
      score.textContent = value;
      item.append(label, score);
      card.append(item);
    }
  }

  let lastSecond;
  function countdown(ms) {
    const n = ms === null ? null : Math.max(0, Math.ceil(ms / 1000));
    if (lastSecond === n) return;
    const line = document.querySelector('#play .roundline');
    if (!line) return;
    if (!$('countCue')) {
      const cue = document.createElement('b');
      cue.id = 'countCue';
      line.append(cue);
    }
    const cue = $('countCue');
    const over = lastSecond > 0 && lastSecond <= 2 && !n;
    if (over) {
      cue.hidden = false;
      cue.textContent = '时间到';
      setTimeout(() => { if (!lastSecond) cue.hidden = true; }, 800);
    } else if (n || lastSecond !== 0) {
      cue.hidden = !n || n > 10;
      cue.textContent = n ? n + ' 秒' : '';
      cue.classList.toggle('final', n > 0 && n <= 5);
    }
    lastSecond = n;
  }

  window.Party = {
    countdown,
    remember,
    load,
    shakeMotionState,
    requestShakeMotion,
    entryText,
    entryFail,
    entryRecover,
    entryReset,
    entryCode() {
      const code = $('code').value.trim().toUpperCase();
      if (!code) {
        $('joinMsg').textContent = entryMessage('need_code');
        $('code').focus();
      }
      return code;
    },
    observe(state) {
      if (!state) return;
      if (state.phase === 'ended') personal(state);
      if (!['playing','voting'].includes(state.phase)) countdown(null);
      if (watching) return;
      active = ['playing', 'voting', 'reveal', 'paused'].includes(state.phase);
      if (!lastSeen) lastSeen = state.now;
      if (state.phase === 'paused') checkRecovery();
    },
    ended() {
      if (!$('partyOutcome')) {
        const msg = document.createElement('p');
        msg.id = 'partyOutcome';
        msg.className = 'hint';
        msg.setAttribute('role', 'status');
        const note = document.createElement('p');
        note.id = 'interlude';
        note.hidden = true;
        note.textContent = '可以先看节目，其他环节请留意现场通知。';
        const eligibility = document.createElement('p');
        eligibility.className = 'hint';
        eligibility.textContent = awardRule(slug);
        link.before(msg, note, eligibility);
        document.body.classList.add('finished');
      }
      link.hidden = false;
      if (!watching) { watching = true; refresh(); }
    },
  };
  if (lobby) {
    for (const event of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(event, e => e.preventDefault());
    const player = profile();
    $('code').value = player.code || '';
    if (player.code) $('identity').open = false;
    $('who').textContent = player.code ? player.name || player.code : '填写入场信息';
    $('entry').onsubmit = async e => {
      e.preventDefault();
      if (!stage || joining || link.disabled) return;
      const game = stage.games.find(g => g.slug === stage.current);
      const code = $('code').value.trim().toUpperCase();
      const message = $('message');
      if (!code) {
        $('identity').open = true;
        message.textContent = '请填写工号';
        $('code').focus();
        return;
      }
      message.textContent = entryText.sending;
      link.disabled = true;
      joining = true;
      const shake = game.slug === 'shake' && ['idle', 'playing'].includes(game.phase);
      let motion;
      if (shake) {
        $('code').blur();
        if (shakeMotionState() !== 'denied') motion = requestShakeMotion();
      }
      try {
        const r = await load('/api/' + game.slug + '/join', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code, fromLobby: true }),
        });
        if (!r.ok) {
          $('identity').open = true;
          if (r.error === 'stage_changed') refresh();
          entryFail(message, link, r.error, code);
          return;
        }
        const prev = profile();
        if ((prev.code || '').toUpperCase() !== code) {
          Object.values(keys).forEach(k => localStorage.removeItem(k));
        }
        remember(code, r.state.name);
        localStorage.setItem(keys[game.slug], r.pid);
        if (motion) await motion;
        location.assign(game.path);
      } catch { entryFail(message, link, 'network', code); }
      finally { joining = false; link.disabled = false; }
    };
    refresh();
  }
  if (!lobby) {
    $('code').value = profile().code || '';
    $('code').addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) $('joinBtn').click();
    });
    if (!localStorage.getItem(keys[slug])) {
      load('/api/stage?lobby=' + slug).then(s => paintPrizes(s.prizes, slug)).catch(() => {});
    }
    setInterval(checkRecovery, 7000 + Math.random() * 1750);
  }
  setInterval(refresh, 4500 + Math.random() * 1500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refresh();
      checkRecovery();
    }
  });
})();
