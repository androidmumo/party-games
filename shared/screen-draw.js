/* 四个大屏共用。滚动、取消和开奖以游戏状态为准。 */
(() => {
  'use strict';

  const game = location.pathname.split('/')[3];
  const rule = window.awardRule(game);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const esc = value => String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const modal = document.createElement('div');
  modal.id = 'awardModal';
  modal.className = 'awardModal hide';
  modal.innerHTML = `
    <section class="awardInner" role="dialog" aria-modal="true" aria-labelledby="awardTitle">
      <button class="awardClose" id="awardClose" type="button" aria-label="关闭获奖名单">关闭</button>
      <header class="awardHead">
        <img class="awardEmblem" src="/shared/ram.svg" alt="" width="64" height="64">
        <h2 id="awardTitle">开奖</h2>
        <p id="awardSummary" hidden></p>
      </header>
      <div id="awardRoll" hidden>
        <div class="awardReel" aria-hidden="true">
          <span id="awardPrev"></span>
          <strong id="awardRollName"></strong>
          <span id="awardNext"></span>
        </div>
        <p id="awardRollRule"></p>
      </div>
      <div id="awardList" hidden></div>
    </section>
    <div class="awardConfetti" aria-hidden="true"></div>`;
  const openButton = document.createElement('button');
  openButton.id = 'reopen';
  openButton.className = 'awardReopen hide';
  openButton.type = 'button';
  openButton.textContent = '获奖名单';
  document.body.append(modal, openButton);

  const panel = modal.querySelector('.awardInner');
  const title = modal.querySelector('#awardTitle');
  const summary = modal.querySelector('#awardSummary');
  const closeButton = modal.querySelector('#awardClose');
  const roll = modal.querySelector('#awardRoll');
  const reelName = modal.querySelector('#awardRollName');
  const previous = modal.querySelector('#awardPrev');
  const next = modal.querySelector('#awardNext');
  const list = modal.querySelector('#awardList');
  const confetti = modal.querySelector('.awardConfetti');
  modal.querySelector('#awardRollRule').textContent = rule;

  function winnerCard(winner, index, podium = false) {
    const meta = [winner.dept || winner.table, winner.code,
      winner.extra || (winner.score != null ? `${winner.score} 分` : ''),
      winner.byLot ? '同分抽签' : ''].filter(Boolean).map(esc).join(' · ');
    const ranks = ['first', 'second', 'third'];
    const rank = ranks[winner.rank - 1] || '';
    return `<li class="awardCard ${rank}" style="--entry:${Math.min(index, 14)}">
      ${podium ? `<span class="awardTier">${esc(winner.tier)}</span>` : ''}
      <strong>${esc(winner.name)}</strong>
      ${meta ? `<small class="awardMeta">${meta}</small>` : ''}
      ${winner.prize ? `<p class="awardPrize">${esc(winner.prize)}</p>` : ''}
    </li>`;
  }

  let draw = null;
  let rollingAt = 0;
  let dismissedAt = 0;
  let shownAt = 0;
  let revealTimer;
  let display;
  let presenting = false;
  let rollTimer;
  let nameAnimation;

  function stopRoll() {
    clearTimeout(revealTimer);
    presenting = false;
    clearInterval(rollTimer);
    nameAnimation?.cancel();
  }

  function showRolling(drawing) {
    stopRoll();
    confetti.replaceChildren();
    title.textContent = '幸运抽奖';
    summary.hidden = true;
    list.hidden = true;
    roll.hidden = false;
    closeButton.hidden = true;
    modal.dataset.mode = 'rolling';
    modal.classList.remove('hide');
    openButton.classList.add('hide');

    const names = drawing.poolNames?.length ? drawing.poolNames : ['—'];
    const showNeighbors = names.length > 2 && !reducedMotion.matches;
    let index = 0;
    function paintName() {
      const name = names[index];
      reelName.textContent = name;
      reelName.classList.toggle('long', Array.from(name).length > 8);
      previous.textContent = showNeighbors ? names[(index + names.length - 1) % names.length] : '';
      next.textContent = showNeighbors ? names[(index + 1) % names.length] : '';
    }
    paintName();
    if (names.length < 2) return;
    rollTimer = setInterval(() => {
      index = (index + 1) % names.length;
      paintName();
      if (!reducedMotion.matches && reelName.animate) {
        nameAnimation?.cancel();
        nameAnimation = reelName.animate([{ opacity: .72, translate: '0 .45em' }, { opacity: 1, translate: '0 0' }],
          { duration: 110, easing: 'ease-out' });
      }
    }, reducedMotion.matches ? 600 : 135);
  }

  function showReveal(drawn, animate) {
    stopRoll();
    title.textContent = '获奖名单';
    const { podium, party, stats } = drawn;
    summary.textContent = `${podium.length + party.length} 人获奖`;
    summary.hidden = false;
    const missed = (stats?.partyShortfall || 0) + (stats?.podiumShortfall || 0);
    list.innerHTML = [
      podium.length ? `<ul class="awardPodium" aria-label="冠亚季军">${podium.map((w, i) => winnerCard(w, i, true)).join('')}</ul>` : '',
      party.length ? `<section class="awardParty">
        <h3>参与奖 <span>${party.length} 人</span></h3>
        <ul>${party.map((w, i) => winnerCard(w, podium.length + i)).join('')}</ul>
      </section>` : '',
      missed ? `<p class="awardShortfall">未发出 ${esc(missed)} 件</p>` : '',
    ].join('');
    confetti.innerHTML = animate && !reducedMotion.matches
      ? Array.from({ length: 24 }, (_, i) => `<i style="--x:${4 + i * 4}%;--fall:${i % 6};--turn:${i % 2 ? 260 : -300}deg"></i>`).join('')
      : '';
    modal.dataset.mode = 'revealed';
    list.classList.toggle('awardAnimate', animate);
    list.hidden = false;
    roll.hidden = true;
    closeButton.hidden = false;
    modal.classList.remove('hide');
    openButton.classList.add('hide');
    panel.scrollTop = 0;
  }

  // 喊停时服务器已经保存完整结果。只分段展示，不在浏览器里抽签。
  function present(result) {
    const groups = [...result.podium].reverse().map(w => ({ title: w.tier, podium: [w], party: [] }));
    if (!result.podium.length && result.party.length > 4) {
      const middle = Math.ceil(result.party.length / 2);
      for (const batch of [result.party.slice(0, middle), result.party.slice(middle)]) {
        groups.push({ title: '参与奖', podium: [], party: batch });
      }
    } else if (result.party.length) groups.push({ title: '参与奖', podium: [], party: result.party });
    function nextGroup() {
      const group = groups.shift();
      if (!group) return showReveal(result, false);
      showReveal(group, true);
      presenting = true;
      modal.dataset.mode = 'presenting';
      title.textContent = group.title;
      summary.hidden = true;
      closeButton.hidden = true;
      revealTimer = setTimeout(nextGroup, group.title === '冠军' ? 2800 : 2000);
    }
    nextGroup();
  }

  function hideModal() {
    stopRoll();
    modal.classList.add('hide');
    confetti.replaceChildren();
    openButton.classList.toggle('hide', !draw || draw.at !== dismissedAt);
  }

  function update(state) {
    const changed = display !== state?.venue?.display;
    display = state?.venue?.display;
    draw = state?.drawn || null;
    const drawing = state?.drawing;
    if (drawing && (!draw || drawing.at > draw.at)) {
      if (rollingAt !== drawing.at || changed) {
        rollingAt = drawing.at;
        showRolling(drawing);
      }
      return;
    }

    const stopped = rollingAt !== 0;
    const justDrawn = stopped && draw && draw.at >= rollingAt;
    const skipped = draw && state.venue?.skipAt === draw.at;
    rollingAt = 0;
    if (!draw || dismissedAt === draw.at) {
      if (!modal.classList.contains('hide') || stopped || (!draw && !openButton.classList.contains('hide'))) hideModal();
    } else if (shownAt !== draw.at || stopped || changed || (presenting && skipped)) {
      if (justDrawn && !skipped && !reducedMotion.matches) present(draw);
      else showReveal(draw, false);
      shownAt = draw.at;
    }
  }

  function close() {
    if (rollingAt || !draw || modal.classList.contains('hide')) return;
    if (presenting) return showReveal(draw, false);
    dismissedAt = draw.at;
    hideModal();
    openButton.focus({ preventScroll: true });
  }

  function reopen() {
    if (rollingAt || !draw) return;
    dismissedAt = 0;
    showReveal(draw, false);
    closeButton.focus({ preventScroll: true });
  }

  closeButton.addEventListener('click', close);
  openButton.addEventListener('click', reopen);
  modal.addEventListener('click', event => { if (event.target === modal) close(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });

  window.ScreenDraw = { update, close, reopen, get rolling() { return rollingAt !== 0; } };
})();
