/* 统一大屏跟随当前游戏。候场和比赛由游戏内层大屏渲染。 */
(() => {
  'use strict';
  const frame = document.getElementById('stage');
  let current;
  let polling = false;

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const state = await (await Venue.request('/api/stage?compact=1', {
        cache: 'no-store',
        signal: AbortSignal.timeout?.(5000),
      })).json();
      if (Venue.demo && state.error === 'expired') {
        frame.remove();
        document.body.style.cssText = 'display:grid;place-items:center;font-size:6vh;color:#ffdc99';
        document.body.textContent = '彩排已结束';
        clearInterval(timer);
        return;
      }
      if (!state?.ok || !state.current || state.current === current) return;
      current = state.current;
      frame.src = `/party/game/${current}/screen/` + Venue.suffix;
    } catch { /* 下次再试 */ }
    finally { polling = false; }
  }
  poll();
  const timer = setInterval(poll, 1000);
})();
