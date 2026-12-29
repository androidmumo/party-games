/* 候场轻量练习（手机端，零依赖）
 *
 * 只在「已入场、等待开局」时显示；离开等待由各游戏 app.js 调 setVisible(false) 自动隐藏。
 * 纯本地 DOM：不发任何请求，不读写正式状态、成绩和本地存储，练习结果不计入任何排名。
 *
 * 用法（各游戏 app.js 顶部挂载，render 里跟随阶段显隐）：
 *   window.Practice?.mount('avg23' | 'xindong' | 'minority', $('play'));
 *   window.Practice?.setVisible(C.phase === 'idle' && !!C.pid);
 */
(() => {
  'use strict';

  const h = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (cls, label) => {
    const b = h('button', cls, label);
    b.type = 'button';
    return b;
  };
  const tile = (value, label, tone) => {
    const box = h('div', tone ? 'prc-tile ' + tone : 'prc-tile');
    box.append(h('b', '', String(value)));
    if (label) box.append(h('small', '', label));
    return box;
  };
  const arrow = () => h('span', 'prc-arrow', '→');

  // 每次显示都从初始状态重建，离开等待后不留练习痕迹。
  function shell(panel, title, tip) {
    const head = h('div', 'prc-head');
    head.append(h('b', '', title), h('span', 'prc-badge', '练习 · 不计分'));
    panel.append(head, h('p', 'prc-tip', tip));
  }
  const foot = (panel, text) => panel.append(h('p', 'prc-foot', text));

  // ---------- 三分之二平均数：拖动练习，示例 30 / 60 / 90 → 平均 60 → 目标 40 ----------
  const AVG_PICKS = [30, 60, 90];
  const AVG_AVERAGE = 60;                       // (30 + 60 + 90) / 3
  const AVG_TARGET = 40;                        // 60 × 2/3

  function buildAvg(panel) {
    shell(panel, '练一练 · 三分之二平均数', '拖动滑块试试：越接近目标，得分越高。');

    panel.append(h('p', 'prc-label', '示例：三个人分别选'));
    const picks = h('div', 'prc-tiles');
    AVG_PICKS.forEach((value) => picks.append(tile(value)));
    panel.append(picks);

    panel.append(h('p', 'prc-label', '平均数 × 2/3 = 目标值'));
    const flow = h('div', 'prc-flow');
    flow.append(tile(AVG_AVERAGE, '平均数'), arrow(), tile(AVG_TARGET, '目标', 'prc-gold'));
    panel.append(flow);

    const big = h('div', 'prc-big');
    const range = h('input', 'prc-range');
    range.type = 'range';
    range.min = '0';
    range.max = '100';
    range.step = '1';
    range.value = '50';
    range.setAttribute('aria-label', '练习：拖动选择你的数字');
    const verdict = h('p', 'prc-fb');
    const paint = () => {
      const value = Number(range.value);
      const dist = Math.abs(value - AVG_TARGET);
      big.textContent = String(value);
      verdict.textContent = dist ? `你选了 ${value}，离示例目标还差 ${dist}。` : '正中目标！试试其他数字。';
    };
    range.addEventListener('input', paint);
    panel.append(h('p', 'prc-label', '你的数字'), big, range, verdict);
    paint();

    foot(panel, '这里用固定目标练习。正式比赛会把你的数字一起算进平均数，距离相同时先提交的领先。');
  }

  // ---------- 芯动三关：三道独立示例题（不取服务端题库），每关一道 ----------
  const K = ['A', 'B', 'C', 'D'];
  const XD_SAMPLES = [
    {
      part: '研发关',
      text: '某批次电芯自放电偏高，最该先做的是？',
      options: ['复测并定位问题出在来料、工艺还是存储', '整批报废，先保交付', '先发货，等客户反馈再说', '把测试标准放宽'],
      answer: 0,
      why: '先定位再决策，避免误判和浪费。',
    },
    {
      part: '销售关',
      text: '客户问「你们和别家比有什么不一样」，怎么答最稳？',
      options: ['直接说别家不行', '先问清客户最在意什么，再讲对应优势', '只报最低价', '说我们什么都第一'],
      answer: 1,
      why: '先弄清需求，优势才讲得准。',
    },
    {
      part: '战略关',
      text: '旺季产线排满，临时来了一单加急小批量订单，该怎么办？',
      options: ['全部插队，先接再说', '一律拒绝所有新单', '算清产能和换线成本，给出可承诺的交期或分批方案', '让老客户延后交货'],
      answer: 2,
      why: '先算清产能与成本，再给可承诺的方案。',
    },
  ];

  function buildXindong(panel) {
    shell(panel, '练一练 · 芯动三关', '三道练习题独立于正式题库，答完不影响成绩。');

    const step = h('p', 'prc-label');
    const qtext = h('p', 'prc-q');
    const opts = h('div', 'prc-opts');
    const fb = h('p', 'prc-fb');
    const next = button('prc-btn', '下一题');
    let index = 0;
    let picked = null;

    const paint = () => {
      const q = XD_SAMPLES[index];
      const answered = picked != null;
      step.textContent = `练习题 ${index + 1} / ${XD_SAMPLES.length} · ${q.part}`;
      qtext.textContent = q.text;
      opts.replaceChildren(...q.options.map((text, i) => {
        const b = button('prc-opt', null);
        b.disabled = answered;
        b.append(h('i', '', K[i]), h('span', '', text));
        if (answered && i === q.answer) b.classList.add('prc-ok');
        else if (answered && i === picked) b.classList.add('prc-bad');
        b.addEventListener('click', () => { picked = i; paint(); });
        return b;
      }));
      if (!answered) {
        fb.className = 'prc-fb';
        fb.textContent = '选一个试试 —— 练习题不计分';
      } else if (picked === q.answer) {
        fb.className = 'prc-fb prc-ok';
        fb.textContent = `✓ 答对了。${q.why}`;
      } else {
        fb.className = 'prc-fb prc-bad';
        fb.textContent = `✗ 正确答案是 ${K[q.answer]}。${q.why}`;
      }
      next.textContent = index === XD_SAMPLES.length - 1 ? '再练一遍' : '下一题';
      next.hidden = !answered;
    };
    next.addEventListener('click', () => {
      index = (index + 1) % XD_SAMPLES.length;
      picked = null;
      paint();
    });

    panel.append(step, qtext, opts, fb, next);
    paint();
    foot(panel, '正式比赛：答对 +10 分，答得越快加分越多（+0–5 分）。');
  }

  // ---------- 少数派生存：模拟一轮 A / B 投票，解释得分 ----------
  const MIN_VOTERS = 10;   // 练习用：假设这一轮共 10 人投票（含你）

  function buildMinority(panel) {
    shell(panel, '练一练 · 少数派生存', '模拟一轮投票，看看得分怎么算。');

    panel.append(h('p', 'prc-label', `假设这一轮共 ${MIN_VOTERS} 人投票，你选哪边？`));
    const ab = h('div', 'prc-ab');
    const btnA = button('prc-abtn prc-a', 'A');
    const btnB = button('prc-abtn prc-b', 'B');
    ab.append(btnA, btnB);

    const bars = h('div', 'prc-bars');
    const barA = h('div', 'prc-bar prc-a');
    const barB = h('div', 'prc-bar prc-b');
    const fillA = h('i');
    const fillB = h('i');
    const txtA = h('span');
    const txtB = h('span');
    barA.append(fillA, txtA);
    barB.append(fillB, txtB);
    bars.append(barA, barB);

    const fb = h('p', 'prc-fb');
    const again = button('prc-btn', '再来一轮');

    const reset = () => {
      btnA.disabled = false;
      btnB.disabled = false;
      btnA.classList.remove('prc-picked');
      btnB.classList.remove('prc-picked');
      bars.hidden = true;
      again.hidden = true;
      fb.className = 'prc-fb';
      fb.textContent = '选 A 或 B，看看这一轮怎么算。';
    };

    const simulate = (side) => {
      const counts = { A: side === 'A' ? 1 : 0, B: side === 'B' ? 1 : 0 };
      for (let i = 1; i < MIN_VOTERS; i += 1) counts[Math.random() < 0.5 ? 'A' : 'B'] += 1;
      // 与正式规则一致：平票、或全场挤在同一边（另一边 0 票）→ 没有少数派
      const tie = counts.A === counts.B || counts.A === 0 || counts.B === 0;
      const minority = tie ? null : (counts.A < counts.B ? 'A' : 'B');
      const sum = counts.A + counts.B;

      btnA.disabled = true;
      btnB.disabled = true;
      btnA.classList.toggle('prc-picked', side === 'A');
      btnB.classList.toggle('prc-picked', side === 'B');
      fillA.style.width = `${(counts.A / sum) * 100}%`;
      fillB.style.width = `${(counts.B / sum) * 100}%`;
      txtA.textContent = `A · ${counts.A} 票`;
      txtB.textContent = `B · ${counts.B} 票`;
      barA.classList.toggle('prc-minority', minority === 'A');
      barB.classList.toggle('prc-minority', minority === 'B');
      bars.hidden = false;
      again.hidden = false;

      if (tie) {
        fb.className = 'prc-fb';
        fb.textContent = counts.A === counts.B
          ? '平票：无人扣命，每人 +5 分。'
          : '全场都挤在同一边：没有少数派，无人扣命，每人 +5 分。';
      } else if (side === minority) {
        fb.className = 'prc-fb prc-ok';
        fb.textContent = counts[minority] === 1
          ? '押中少数派 +10 分；全场只有你押中，再 +30 险胜奖励。'
          : '押中少数派：+10 分。';
      } else {
        fb.className = 'prc-fb prc-bad';
        fb.textContent = '站错队：−1 命（命用完就出局）。';
      }
    };

    btnA.addEventListener('click', () => simulate('A'));
    btnB.addEventListener('click', () => simulate('B'));
    again.addEventListener('click', reset);

    panel.append(ab, bars, fb, again);
    reset();
    foot(panel, '规则：少数派 +10 分，多数派 −1 命，平票无人扣命 +5 分；出局后押中少数派 +1 复活币，攒 2 枚复活。练习不影响成绩。');
  }

  // ---------- 挂载与显隐 ----------
  const BUILDERS = { avg23: buildAvg, xindong: buildXindong, minority: buildMinority };
  let panel = null;
  let build = null;
  let wanted = false;
  let shown = false;

  function apply() {
    if (!panel || wanted === shown) return;
    shown = wanted;
    panel.hidden = !shown;
    document.body.classList.toggle('practicing', shown);
    if (!shown) {
      panel.replaceChildren();
      window.scrollTo(0, 0);
    }
    if (shown) {
      panel.replaceChildren();
      build(panel);   // 每次进入等待都从初始状态开始
    }
  }

  window.Practice = {
    mount(kind, host) {
      if (panel) return panel;
      if (!BUILDERS[kind]) return null;
      build = BUILDERS[kind];
      panel = h('section', 'prc prc-' + kind);
      panel.hidden = true;
      panel.setAttribute('aria-label', '候场练习');
      (host || document.body).append(panel);
      apply();
      return panel;
    },
    setVisible(on) {
      wanted = !!on;
      apply();
    },
  };
})();
