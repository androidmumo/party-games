/* 候场动画随游戏大屏自身切换，使用已有状态轮询。 */
(() => {
  'use strict';

  const tile = (value, label = '', tone = '') => `<div class="rule-tile ${tone}"><b>${value}</b>${label ? `<small>${label}</small>` : ''}</div>`;
  const flow = (...parts) => parts.join('<span class="rule-arrow" aria-hidden="true">→</span>');
  const dots = n => '<i></i>'.repeat(n);
  const votes = (side, n, label, win = false) => `<div class="rule-votes ${win ? 'gold' : ''}"><b>${side} <small>${n} 票</small></b><div class="rule-dots" aria-hidden="true">${dots(n)}</div><small>${label}</small></div>`;
  const numberLine = `<div class="rule-axis">
    <div class="rule-track" aria-hidden="true"></div>
    <span class="rule-zero">0</span><span class="rule-max">100</span>
    <span class="rule-mark pick"><b>30</b><i></i><small>最近</small></span>
    <span class="rule-mark goal"><b>40</b><i></i><small>目标</small></span>
    <span class="rule-mark other" style="--position:60%"><b>60</b><i></i></span>
    <span class="rule-mark other" style="--position:90%"><b>90</b><i></i></span>
  </div>`;

  const games = {
    shake: [
      ['轻摇或连点', '<div class="rule-handset" aria-hidden="true"><div>↔</div></div>' + tile('轻摇') + tile('连点', '', 'gold')],
      ['倒计时后计次', flow(tile('3 · 2 · 1'), tile('开始', '', 'gold'))],
      ['次数多者领先', tile('18', '第 1 名', 'gold') + tile('12', '第 2 名')],
    ],
    minority: [
      ['选 A 或 B', tile('A') + tile('B', '', 'gold')],
      ['人少的一边得分', votes('A', 6, '−1 命') + votes('B', 4, '+10 分', true)],
      ['出局可复活', flow(tile('押中', '+1 复活币'), tile('2 枚', '复活', 'gold'))],
    ],
    xindong: [
      ['答题闯三关', flow(tile('研发'), tile('销售'), tile('战略'))],
      ['限时选答案', tile('A') + tile('B ✓', '', 'gold') + tile('C') + tile('D')],
      ['答对加分', tile('+10', '答对', 'gold') + tile('+0–5', '速度')],
    ],
    avg23: [
      ['选 0–100 的整数', tile('30') + tile('60') + tile('90')],
      ['平均数 × 2/3', flow(tile('60', '平均数'), tile('40', '目标', 'gold'))],
      ['越接近，得分越高', numberLine],
    ],
  };

  const slug = document.body.dataset.game;
  const steps = games[slug];
  const title = document.querySelector('.brand h1').textContent;
  const path = '/party/game/' + slug + '/';
  const root = document.createElement('section');
  root.id = 'rulesDemo';
  root.setAttribute('aria-label', title + '候场');
  root.innerHTML = `
    <div class="standby-frame">
      <div class="standby-main">
        <img class="standby-emblem" src="/shared/ram.svg" alt="" width="64" height="64">
        <h1 class="standby-title"></h1>
        <div class="standby-example">
          <h2></h2>
          <div class="rule-figure"></div>
        </div>
        <div class="standby-progress" aria-hidden="true"><i></i><i></i><i></i></div>
      </div>
      <div class="standby-entry">
        <h2>扫码入场</h2>
        <div class="standby-qr">
          <img class="qr" alt="扫码入场二维码" width="888" height="888">
          <a class="qr-fallback" hidden></a>
        </div>
        <p><b>0</b><span id="rosterTotal"></span> 人已入场</p>
        <div id="arrival" hidden><progress aria-label="入场进度"></progress><strong></strong></div>
      </div>
    </div>`;
  root.querySelector('.standby-title').textContent = title;
  const image = root.querySelector('.qr');
  const fallback = root.querySelector('.qr-fallback');
  fallback.href = path;
  fallback.textContent = location.host + path;
  image.addEventListener('error', () => {
    image.hidden = true;
    fallback.hidden = false;
  });
  if (Venue.demo) {
    root.querySelector('.standby-entry h2').textContent = '模拟入场';
    root.querySelector('.standby-qr').replaceChildren(Object.assign(document.createElement('img'), { src: '/shared/ram.svg', alt: '彩排' }));
  } else {
    // 用浏览器看到的外部地址，兼容 HTTPS 反向代理和局域网。
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(fallback.href);
      qr.make();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr.createSvgTag(8, 32));
    } catch {
      image.hidden = true;
      fallback.hidden = false;
    }
  }

  const heading = root.querySelector('.standby-example h2');
  const figure = root.querySelector('.rule-figure');
  const progress = root.querySelectorAll('.standby-progress i');
  const joined = root.querySelector('.standby-entry b');
  const stepMs = 4000;
  let step = 0;
  let timer;

  function paintStep() {
    heading.textContent = steps[step][0];
    figure.innerHTML = steps[step][1];
    progress.forEach((mark, index) => mark.classList.toggle('current', index === step));
  }

  function setIdle(idle) {
    const wasIdle = !root.hidden;
    root.hidden = !idle;
    document.body.classList.toggle('standby', idle);
    if (wasIdle === idle) return;
    clearInterval(timer);
    if (!idle) return;
    step = 0;
    paintStep();
    timer = setInterval(() => {
      step = (step + 1) % steps.length;
      paintStep();
    }, stepMs);
  }

  root.hidden = true;
  document.body.append(root);
  setIdle(true);
  const arrival = root.querySelector('#arrival');
  const count = document.getElementById('count');
  const timeUp = document.createElement('div');
  timeUp.id = 'timeUp';
  timeUp.hidden = true;
  timeUp.textContent = '时间到';
  document.body.append(timeUp);
  let previous;
  window.ScreenStandby = {
    countdown(left) {
      const n = left == null ? null : Math.ceil(left);
      if (n === previous) return;
      count.dataset.urgency = n > 0 && n <= 5 ? 'final' : n > 0 && n <= 10 ? 'soon' : '';
      if (previous > 0 && previous <= 2 && !n) {
        timeUp.hidden = false;
        setTimeout(() => { timeUp.hidden = true; }, 750);
      }
      previous = n;
    },
    update(state) {
      if (!Number.isInteger(state.joined) || typeof state.phase !== 'string') return;
      setIdle(state.phase === 'idle');
      if (String(state.joined) !== joined.textContent) {
        joined.textContent = state.joined;
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          joined.animate?.([{ transform: 'scale(1.12)' }, { transform: 'scale(1)' }], 240);
        }
      }
      const total = state.venue?.rosterCount;
      arrival.hidden = !total || total < state.joined;
      root.querySelector('#rosterTotal').textContent = arrival.hidden ? '' : ' / ' + total;
      if (!arrival.hidden) {
        const bar = arrival.querySelector('progress');
        bar.max = total;
        bar.value = state.joined;
        arrival.querySelector('strong').textContent = Math.round(state.joined * 100 / total) + '%';
      }
    },
  };
})();
