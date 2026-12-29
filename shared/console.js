// 单页主持台，各游戏只提供状态接口和支持的动作。
window.mountConsole = function (game, key) {
  'use strict';
  const SLUG = game.slug;
  const API = '/api/' + SLUG;
  const hasQuestions = SLUG === 'xindong';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let DATA = { roster: [], prizes: [], questions: [], stats: {} };
  let feedbackTimer;
  let state, available = false, pending = false, revision = 0, prizes = 0, exportedAt;
  const phase = { paused: '待恢复', idle: '等待入场', playing: '比赛中', voting: '投票中', reveal: '揭晓中', ended: '待开奖' };
  const actions = ['start','resume','drawStart','drawStop','drawCancel','reset','skip','next'];

  async function request(path, body) {
    const options = { cache: 'no-store', signal: AbortSignal.timeout(body ? 10000 : 4500) };
    if (body) Object.assign(options, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, ...body }),
    });
    return (await Venue.request(API + path, options)).json();
  }
  function say(id, text, cls) {
    $(id).textContent = text;
    $(id).className = 'msg ' + cls;
    if (id === 'ctlMsg') {
      clearTimeout(feedbackTimer);
      if (cls === 'ok') feedbackTimer = setTimeout(() => { $(id).textContent = ''; }, 2500);
    }
  }
  async function post(path, body) {
    try { return await request(path, body); }
    catch { return { ok: false, error: '网络异常，请刷新核对结果' }; }
  }

  $('podiumTip').hidden = SLUG === 'shake';
  $('title').textContent = game.title;
  $('rule').textContent = awardRule(SLUG);
  $('tab-q').hidden = document.querySelector('[data-tab=q]').hidden = !hasQuestions;
  for (const a of document.querySelectorAll('.tmpl a')) {
    a.href = game.console + a.getAttribute('href');
  }
  for (const tier of SLUG === 'shake' ? ['参与奖'] : ['冠军','亚军','季军','参与奖']) {
    $('pTier').add(new Option(tier, tier));
  }
  document.querySelectorAll('.tabs button').forEach(b => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
      document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === 'tab-' + b.dataset.tab));
    };
  });

  function render() {
    const s = state || {};
    const online = available && !!state;
    if (!online && $('beforeReset').open) $('beforeReset').close('cancel');
    say('connection', online ? '已连接' : '正在连接', online ? 'ok' : 'bad');
    const idle = s.phase === 'idle', ended = s.phase === 'ended', drawing = !!s.drawing;
    const allowed = {
      resume: s.phase === 'paused', start: idle, next: s.phase === 'voting', skip: s.phase === 'playing' && s.sub === 'answer',
      drawStart: ended && !drawing && s.eligible !== 0, drawStop: drawing, drawCancel: drawing, reset: !drawing,
    };
    for (const action of actions) {
      const btn = $('act-' + action);
      btn.disabled = pending || !online || !allowed[action];
      btn.hidden = !allowed[action];
    }
    $('download').hidden = !s.drawn;
    $('skipReveal').hidden = !s.drawn || s.now > s.drawn.at + 10000;
    $('skipReveal').disabled = !online || pending;
    $('skipReveal').dataset.at = s.drawn?.at || '';
    $('download').disabled = !online || pending;
    $('more').hidden = drawing || !online;
    const draw = $('act-drawStart');
    draw.textContent = s.drawn ? '重新抽奖' : '开始抽奖';
    draw.classList.toggle('primary', !s.drawn);
    const parent = s.drawn ? $('more') : $('buttons');
    if (draw.parentElement !== parent) parent.append(draw);

    const total = DATA.stats.rosterCount;
    const rate = total && s.joined <= total ? Math.round(s.joined * 100 / total) + '%' : '—';
    const stats = s.drawn?.stats;
    const missing = stats ? stats.partyShortfall + stats.podiumShortfall : 0;
    const preparing = s.phase === 'playing' && s.startAt > s.now;
    const reveal = s.sub === 'reveal' || s.phase === 'reveal';
    $('phase').textContent = !online ? '同步中' : drawing ? '抽奖中' : s.drawn ? '已开奖'
      : preparing ? '准备中' : !ended && reveal ? '揭晓中' : phase[s.phase];
    const deadline = preparing ? s.startAt : reveal ? s.question?.slotEndsAt || s.revealEndsAt || s.roundEndsAt
      : s.question?.answerEndsAt || s.submitEndsAt || s.roundEndsAt || s.endsAt;
    $('clock').textContent = online && !idle && !ended && !s.pausedAt && deadline > s.now
      ? '剩余 ' + Math.ceil((deadline - s.now) / 1000) + ' 秒' : '';
    let metrics = [['已入场', s.joined], ['人员库', total || '—'], ['入场率', rate], ['计划发奖', prizes + ' 件']];
    if (ended) metrics = [['已入场', s.joined], ['有效参与', s.eligible], ['计划发奖', prizes + ' 件'],
      stats ? ['已发出', (stats.podiumGiven + stats.partyGiven) + ' 件'] : ['抽奖状态', drawing ? '滚动中' : '待抽取']];
    else if (!idle && state && SLUG !== 'shake') {
      const round = hasQuestions ? (s.questionIndex + 1) + ' / ' + s.questionCount
        : SLUG === 'minority' ? s.round + ' / ' + s.totalRounds : (s.round + 1) + ' / ' + s.roundCount;
      metrics = [['已入场', s.joined], [hasQuestions ? '题目' : '轮次', round],
        [hasQuestions ? '本题已答' : SLUG === 'minority' ? '已投票' : '已提交', s.answeredNow ?? s.votedCount ?? s.submittedNow],
        s.aliveCount != null ? ['存活', s.aliveCount] : ['计划发奖', prizes + ' 件']];
    }
    $('state').innerHTML = metrics.map(([label, value]) => '<div>' + label + '<b>' + esc(online ? value ?? '—' : '—') + '</b></div>').join('');
    $('progress').hidden = !online || !idle || rate === '—';
    if (!$('progress').hidden) { $('progress').max = total; $('progress').value = s.joined; }
    $('cue').textContent = !online ? '正在同步现场状态，操作暂时停用'
      : s.saveError ? '场次保存失败，请检查数据目录'
      : drawing ? '请主持人喊停，按空格揭晓中奖名单'
      : s.pausedAt ? '确认后恢复至 ' + new Date(s.pausedAt).toLocaleString()
      : idle ? !s.joined ? '请提醒大家扫码入场，核对人数后开赛'
        : total > s.joined ? '还有 ' + (total - s.joined) + ' 人未入场，可提醒大家扫码' : '核对场次和人数后即可开始'
      : preparing ? '请大家做好准备，倒计时结束后开始计分'
      : !ended ? reveal ? '正在揭晓本轮结果，请关注大屏' : '比赛进行中，请提醒大家在倒计时结束前完成本轮'
      : stats ? (missing ? '未发出 ' + missing + ' 件。' : '') + (exportedAt === s.drawn.at ? '已请求下载，请核对文件后再重置' : '重置前请先导出获奖名单')
      : !s.eligible ? '本场没有有效参与者，无法抽奖' : '按空格开始抽奖，喊停后揭晓名单';
  }

  async function pollState() {
    const version = ++revision;
    try {
      const s = await request(SLUG === 'minority' ? '/screen' : '/board');
      if (version === revision) state = phase[s.phase] ? s : null;
    } catch { if (version === revision) state = null; }
    render();
  }

  $('download').onclick = async () => {
    const at = state.drawn.at;
    const result = await post('/bank/winners', {});
    if (!result.ok) return say('ctlMsg', '导出失败，请检查口令和网络', 'bad');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', result.csv], { type: 'text/csv;charset=utf-8' }));
    a.download = (Venue.demo ? '彩排-' : '') + SLUG + '-winners.csv';
    a.click();
    exportedAt = at;
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    render();
  };

  function confirmation(action) {
    const s = state;
    if (action === 'start') {
      const total = DATA.stats.rosterCount;
      if (!s.joined) return '目前无人入场，确定开始游戏？';
      if (total && s.joined < total / 2) return '入场不足一半（' + s.joined + ' / ' + total + '），确认开始？';
    }
    if (action === 'resume') return '确认从上次保存的进度恢复？';
    if (action === 'drawStart' && s.drawn) return '重新抽奖将在喊停后替换原名单，取消则保留。确认重抽？';
    if (action === 'reset') {
      const n = (s.drawn?.podium.length || 0) + (s.drawn?.party.length || 0);
      return '将清空「' + game.title + '」的 ' + s.joined + ' 人报名及成绩，无法撤销。' + n + ' 条获奖记录将保留在获奖中心。确认重置？';
    }
    if (['skip','next'].includes(action)) return '提前结束本轮？未提交的玩家将失去本轮机会。';
  }
  for (const action of actions) {
    const btn = $('act-' + action);
    btn.onclick = async () => {
      if (btn.disabled || pending || !state) return;
      if (action === 'reset' && state.drawn && exportedAt !== state.drawn.at) {
        const at = state.drawn.at;
        const dialog = $('beforeReset');
        dialog.returnValue = '';
        dialog.showModal();
        await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
        if (btn.disabled || state?.drawn?.at !== at) return;
        if (dialog.returnValue === 'export') return $('download').click();
        if (dialog.returnValue !== 'continue') return;
      }
      const ask = confirmation(action);
      if (ask && !confirm(ask)) return;
      pending = true;
      revision++;
      render();
      const r = await post('/control', { action, replaceAt: state.drawn?.at, drawingAt: state.drawing?.at });
      const errors = { no_participants: '没有有效参与者', save_failed: '写入失败，原名单已保留',
        claimed: '已有奖品领取，请先在获奖中心核对', bad_key: '口令不正确', confirm_redraw: '名单已更新，请重新确认' };
      say('ctlMsg', r.ok ? '已执行：' + btn.textContent : errors[r.error] || '请核对网络和当前状态后重试', r.ok ? 'ok' : 'bad');
      if (r.ok) $('more').open = false;
      await pollState();
      pending = false;
      render();
    };
  }
  document.addEventListener('keydown', e => {
    if (e.code !== 'Space' || e.repeat || document.querySelector('dialog[open]') ||
        e.target.closest('input,textarea,select,button,summary,a') || !$('tab-ctl').classList.contains('on')) return;
    const btn = $(state?.drawing ? 'act-drawStop' : 'act-drawStart');
    if (!btn.disabled && !btn.closest('details')) { e.preventDefault(); btn.click(); }
  });
  // ---------- 数据读取 ----------
  async function loadData() {
    try {
      const r = await request(`/bank/data?key=${encodeURIComponent(key)}`);
      if (!r.ok) { say('dataMsg', r.error === 'bad_key' ? '口令不对' : '读取失败', 'bad'); return; }
      DATA = r;
      renderRoster(); renderPrizes(); renderQuestions();
      say('dataMsg', r.stats.prizesCount ? '已录入奖品 ' + r.stats.prizesCount + ' 件' : '使用默认奖品', 'ok');
      render();
    } catch { say('dataMsg', '读取失败', 'bad'); }
  }

  // ---------- 人员库 ----------
  let page = 1;
  $('search').oninput = $('size').onchange = () => { page = 1; renderRoster(); };
  $('prev').onclick = () => { page--; renderRoster(); };
  $('next').onclick = () => { page++; renderRoster(); };
  function renderRoster() {
    const term = $('search').value.trim().toLowerCase();
    const filtered = DATA.roster.filter(p => [p.code, p.name, p.dept].some(x => (x || '').toLowerCase().includes(term)));
    const size = Number($('size').value);
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    page = Math.max(1, Math.min(pages, page));
    $('prev').disabled = page === 1;
    $('next').disabled = page === pages;
    $('pageInfo').textContent = filtered.length + ' 人 · ' + page + ' / ' + pages + ' 页';
    const rows = filtered.slice((page - 1) * size, page * size).map((p) => `<tr>
      <td><b>${esc(p.code)}</b></td><td>${esc(p.name)}</td><td>${esc(p.dept || '')}</td>
      <td><button class="btn small" data-edit="${esc(p.code)}">编辑</button> <button class="btn small danger" data-del-roster="${esc(p.code)}">删除</button></td></tr>`).join('');
    $('rosterList').innerHTML = rows || '<tr><td colspan="4" class="msg">没有匹配的人员</td></tr>';
    $('rosterCount').textContent = DATA.roster.length;
    if ($('rosterCount2')) $('rosterCount2').textContent = DATA.roster.length;
    document.querySelectorAll('[data-edit]').forEach(b => {
      b.onclick = () => {
        const p = DATA.roster.find(item => item.code === b.dataset.edit);
        $('rCode').closest('details').open = true;
        $('rCode').value = p.code;
        $('rName').value = p.name;
        $('rDept').value = p.dept;
        $('rName').focus();
        $('rCode').scrollIntoView({ block: 'center' });
      };
    });
    document.querySelectorAll('[data-del-roster]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('从四场共享名单删除工号 ' + b.dataset.delRoster + '？')) return;
      b.disabled = true;
      const r = await post('/bank/roster/del', { code: b.dataset.delRoster });
      if (!r.ok) { b.disabled = false; alert('删除失败，请刷新核对数据'); return; }
      await loadData();
      say('rosterMsg', `已删除 ${b.dataset.delRoster}`, 'ok');
    }));
  }

  $('rosterAdd').addEventListener('click', async () => {
    const code = $('rCode').value.trim();
    const name = $('rName').value.trim();
    const dept = $('rDept').value.trim();
    if (!code) { say('rosterMsg', '工号必填', 'bad'); $('rCode').focus(); return; }
    if (DATA.roster.some(p => p.code === code.toUpperCase()) && !confirm('工号已存在，确认更新四场共享的姓名和部门？')) return;
    const r = await post('/bank/roster/add', { code, name, dept });
    if (!r.ok) { say('rosterMsg', '添加失败：' + (r.error || ''), 'bad'); return; }
    $('rCode').value = ''; $('rName').value = ''; $('rDept').value = '';
    await loadData();
    say('rosterMsg', `已保存 ${r.item.code} ${r.item.name}（共 ${r.count} 人）`, 'ok');
  });

  // ---------- 奖品库 ----------
  function renderPrizes() {
    const rows = DATA.prizes.map((p, i) => `<tr>
      <td><b>${esc(p.tier)}</b></td><td>${esc(p.name)}</td><td>${esc(p.count)}</td>
      <td><button class="btn small danger" data-del-prize="${i}">删除</button></td></tr>`).join('');
    $('prizeList').innerHTML = rows || '<tr><td colspan="4" class="msg">当前使用默认奖品。录入后会替换对应奖项，未配置的奖项保留默认值。</td></tr>';
    const prizeTotal = DATA.prizes.reduce((s2, p) => s2 + p.count, 0);
    $('prizeCount').textContent = prizeTotal || '默认';
    if ($('prizeCount2')) $('prizeCount2').textContent = prizeTotal;
    document.querySelectorAll('[data-del-prize]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('删除奖品「' + DATA.prizes[b.dataset.delPrize].name + '」？')) return;
      b.disabled = true;
      const r = await post('/bank/prizes/del', { index: Number(b.dataset.delPrize) });
      if (!r.ok) { b.disabled = false; alert('删除失败，请刷新核对数据'); return; }
      await loadData();
      say('prizeMsg', '已删除', 'ok');
    }));
  }

  $('prizeAdd').addEventListener('click', async () => {
    const tier = $('pTier').value.trim();
    const name = $('pName').value.trim();
    const count = Number($('pCount').value || 1);
    if (!tier || !name) { say('prizeMsg', '奖项和奖品名都要填', 'bad'); return; }
    if (!$('pCount').checkValidity()) return $('pCount').reportValidity();
    const r = await post('/bank/prizes/add', { tier, name, count });
    if (!r.ok) { say('prizeMsg', '添加失败：' + (r.error || ''), 'bad'); return; }
    $('pName').value = ''; $('pCount').value = '1';
    await loadData();
    say('prizeMsg', `已添加（共 ${r.total} 件）`, 'ok');
  });

  // ---------- 题库 ----------
  function renderQuestions() {
    if (!hasQuestions) return;
    const partName = ['研发', '销售', '战略'];
    const K = ['A', 'B', 'C', 'D'];
    const rows = DATA.questions.map((q, i) => `<tr>
      <td>${esc(partName[q.part] || '-')}</td>
      <td class="q">${esc(q.text)}<div class="msg">${q.options.map((o, j) => `${K[j]}. ${esc(o)}`).join('　')}</div></td>
      <td><b>${K[q.answer]}</b></td>
      <td><button class="btn small danger" data-del-q="${i}">删除</button></td></tr>`).join('');
    $('qList').innerHTML = rows || '<tr><td colspan="4" class="msg">还没有题目 —— 没导入时游戏用内置的 6 道题</td></tr>';
    $('questionsCount').textContent = $('qCount').textContent = DATA.questions.length;
    document.querySelectorAll('[data-del-q]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('删除题目「' + DATA.questions[b.dataset.delQ].text + '」？')) return;
      b.disabled = true;
      const r = await post('/bank/questions/del', { index: Number(b.dataset.delQ) });
      if (!r.ok) { b.disabled = false; alert('删除失败，请刷新核对数据'); return; }
      await loadData();
      say('qMsg', '已删除', 'ok');
    }));
  }

  if (hasQuestions) {
    $('qAdd').addEventListener('click', async () => {
      const body = {
        part: Number($('qPart').value),
        text: $('qText').value.trim(),
        options: [$('qA').value.trim(), $('qB').value.trim(), $('qC').value.trim(), $('qD').value.trim()],
        answer: Number($('qAns').value),
      };
      if (!body.text || body.options.some((o) => !o)) { say('qMsg', '题目和四个选项都要填', 'bad'); return; }
      const r = await post('/bank/questions/add', body);
      if (!r.ok) { say('qMsg', '添加失败：' + (r.error || ''), 'bad'); return; }
      ['qText', 'qA', 'qB', 'qC', 'qD'].forEach((id) => { $(id).value = ''; });
      await loadData();
      say('qMsg', `已添加（共 ${r.count} 题）`, 'ok');
    });

  }
  // 三个数据页共用导入流程，预览后修改原文或模式会使旧预览失效。
  function setupImport(id, kind, label) {
    const button = $(id + 'Import');
    const input = $(id === 'q' ? 'qText2' : id + 'Text');
    const mode = $(id + 'Mode');
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.csv,.txt';
    file.setAttribute('aria-label', '选择' + label + ' CSV 文件');
    const card = button.closest('.card');
    card.querySelector('.tmpl').append(file);
    const box = document.createElement('div');
    box.className = 'preview';
    box.hidden = true;
    box.setAttribute('role', 'status');
    card.append(box);
    let revision = 0;
    input.oninput = mode.onchange = () => { revision++; box.hidden = true; };
    file.onchange = async () => {
      const selected = file.files[0];
      if (!selected) return;
      input.oninput();
      file.value = '';
      try {
        if (selected.size > 500000) throw new Error();
        input.value = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
        input.oninput();
      } catch { input.value = ''; alert('请选择 500 KB 以内的 UTF-8 CSV 文件'); }
    };

    button.onclick = async () => {
      const text = input.value;
      if (!text.trim()) { input.focus(); box.hidden = false; box.textContent = '请选择文件或粘贴 CSV 内容'; return; }
      const rev = ++revision;
      const body = { kind, text, mode: mode.value };
      box.hidden = false;
      box.textContent = '正在解析…';
      const r = await post('/bank/import', { ...body, preview: true });
      if (revision !== rev) return;
      if (!r.ok || !r.sample) { box.textContent = '预览失败，请检查口令、数据大小和网络'; return; }
      const lines = [mode.selectedOptions[0].text + ' · 导入后共 ' + r.count + ' 条' + (kind === 'prizes' ? '，库存 ' + r.total + ' 件' : ''),
        '新增 ' + r.added + ' · 覆盖 ' + r.updated + ' · 移除 ' + r.removed + (kind === 'roster' ? ' · 文件内重复工号 ' + r.duplicates + '（保留最后一条）' : '')];
      if (r.sample.length) lines.push('预览前 ' + r.sample.length + ' 条');
      for (const p of r.sample) {
        lines.push(kind === 'roster' ? [p.code,p.name,p.dept].join(' · ') : kind === 'prizes'
          ? [p.tier,p.name,p.count].join(' · ') : [['研发','销售','战略'][p.part],p.text,...p.options,'ABCD'[p.answer]].join(' · '));
      }
      if (r.errors.length) lines.push('存在 ' + r.errors.length + ' 处错误，请修正后重新预览', ...r.errors.slice(0, 10));
      box.textContent = lines.join('\n');
      if (r.errors.length) return;
      const row = document.createElement('div');
      row.className = 'row';
      const apply = document.createElement('button');
      apply.className = 'btn primary';
      apply.textContent = mode.value === 'replace' ? '确认覆盖导入' : '确认追加导入';
      const cancel = document.createElement('button');
      cancel.className = 'btn';
      cancel.textContent = '取消';
      cancel.onclick = input.oninput;
      row.append(apply, cancel);
      box.append(row);
      apply.onclick = async () => {
        if (rev !== revision) return;
        if (!available) return alert('场次正在重连，请稍后再试');
        if ((body.mode === 'replace' || r.updated) && !confirm('确认修改' + label + '？将覆盖 ' + r.updated + ' 条、移除 ' + r.removed + ' 条，无法撤销。')) return;
        for (const el of [apply, cancel, button, input, mode, file]) el.disabled = true;
        const result = await post('/bank/import', { ...body, version: r.version });
        for (const el of [apply, cancel, button, input, mode, file]) el.disabled = false;
        box.textContent = result.ok ? '已导入 ' + result.parsed + ' 条，现有 ' + result.count + ' 条'
          : result.error === 'stale_preview' ? '数据已变化，请重新预览' : '导入未确认，请刷新核对后重试';
        if (result.ok) {
          input.value = '';
          if (kind === 'roster') { $('search').value = ''; page = 1; }
        }
        await loadData();
      };
    };
  }

  setupImport('roster', 'roster', '四场共享名单');
  setupImport('prize', 'prizes', game.title + '奖品库');
  if (hasQuestions) setupImport('q', 'questions', '芯动三关题库');
  loadData();
  async function tick() {
    if (!pending) await pollState();
    setTimeout(tick, 1000);
  }
  tick();
  return {
    setAvailable(value) { available = value; render(); },
    setPrizes(count) { prizes = count; },
  };
};
