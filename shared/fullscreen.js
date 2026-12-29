/* 大屏全屏支持（三个游戏的大屏共用；手机端和控制台不加载）
 * - 右下角一个小按钮，点一下进入全屏（再点退出）
 * - 键盘 F 也能切换；Esc 是浏览器自带的退出
 * - 全屏后按钮自动淡出，鼠标一动又出现（不挡投屏画面）
 * - 顺手申请屏幕常亮（Wake Lock），投屏时电脑不会自己息屏
 */
(() => {
  'use strict';
  const doc = document;

  const style = doc.createElement('style');
  style.textContent = `
    #fsBtn {
      position: fixed; right: 1.2vw; bottom: 1.2vh; z-index: 60;
      display: flex; align-items: center; gap: 0.5em;
      font: 500 1.5vh/1 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      padding: 0.9vh 1.1vw; border-radius: 999px; cursor: pointer;
      color: #ffd45e; background: rgba(30, 8, 8, 0.82);
      border: 1px solid rgba(255, 212, 94, 0.55);
      box-shadow: 0 0 2vh rgba(255, 190, 60, 0.28);
      opacity: 0.92; transition: opacity 0.35s, background 0.2s;
      user-select: none;
    }
    #fsBtn:hover { background: rgba(255, 212, 94, 0.25); opacity: 1; }
    #fsBtn.idle { opacity: 0; }
    #fsBtn svg { width: 1.6vh; height: 1.6vh; display: block; }
    #fsTip {
      position: fixed; left: 50%; bottom: 28vh; transform: translateX(-50%); z-index: 61;
      font: 500 2.2vh/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      color: #fff2d8; background: rgba(20, 4, 4, 0.88); border: 1px solid rgba(255, 212, 94, 0.5);
      padding: 1.6vh 2vw; border-radius: 1.4vh; opacity: 0; transition: opacity 0.4s; pointer-events: none;
    }
    #fsTip.on { opacity: 1; }
  `;
  doc.head.appendChild(style);

  const ICON_IN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  const ICON_OUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

  const btn = doc.createElement('button');
  btn.id = 'fsBtn';
  btn.type = 'button';
  btn.title = '全屏（快捷键 F）';
  doc.body.appendChild(btn);

  const tip = doc.createElement('div');
  tip.id = 'fsTip';
  doc.body.appendChild(tip);

  const supported = !!(doc.documentElement.requestFullscreen || doc.documentElement.webkitRequestFullscreen);
  const isFull = () => !!(doc.fullscreenElement || doc.webkitFullscreenElement);

  function paint() {
    btn.innerHTML = (isFull() ? ICON_OUT : ICON_IN) + `<span>${isFull() ? '退出全屏' : '全屏'}</span>`;
    btn.title = isFull() ? '退出全屏（Esc）' : '全屏（快捷键 F）';
  }

  let idleTimer = null;
  function wake() {
    btn.classList.remove('idle');
    clearTimeout(idleTimer);
    // 不动鼠标 2.2 秒就淡出（投屏时不挡画面），鼠标一动立刻出现
    idleTimer = setTimeout(() => btn.classList.add('idle'), 2200);
  }
  doc.addEventListener('mousemove', wake);
  doc.addEventListener('touchstart', wake, { passive: true });

  let lock = null;
  async function keepAwake(on) {
    try {
      if (on && navigator.wakeLock && !lock) {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; });
      } else if (!on && lock) {
        await lock.release();
        lock = null;
      }
    } catch { /* 不支持就算了 */ }
  }

  function toast(text) {
    tip.textContent = text;
    tip.classList.add('on');
    setTimeout(() => tip.classList.remove('on'), 1600);
  }

  async function toggle() {
    if (!supported) { toast('这个浏览器不支持全屏，请按 F11'); return; }
    try {
      if (isFull()) {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
      } else {
        const el = doc.documentElement;
        if (el.requestFullscreen) await el.requestFullscreen();
        else el.webkitRequestFullscreen();
      }
    } catch (e) {
      toast('全屏没成功：' + (e && e.message ? e.message : '被浏览器拒绝'));
    }
  }

  btn.addEventListener('click', toggle);
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'f' && e.key !== 'F') return;
    const t = e.target;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;   // 输入框里按 f 不当快捷键
    e.preventDefault();
    toggle();
  });
  doc.addEventListener('fullscreenchange', () => {
    paint();
    keepAwake(isFull());
    wake();
  });
  doc.addEventListener('webkitfullscreenchange', () => { paint(); wake(); });
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden && isFull()) keepAwake(true); });

  paint();
  wake();
})();
