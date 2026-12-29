/* 手机端请求超时、状态查询限频和开局长轮询。 */
(() => {
  'use strict';

  window.PlayerRequests = function (api) {
    let statusRequest;
    let nextStatusAt = 0;
    let nextWait;
    const revealDelay = 400 + Math.random() * 900;

    async function request(path, options = {}, timeout = 5000) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(api + path, { cache: 'no-store', ...options, signal: controller.signal });
        if (response.status >= 500 || response.status === 429 || response.status === 408) throw new Error('暂时无法连接游戏服务');
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    }

    return {
      revealDelay,
      post(path, body) {
        return request(path, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }, body.ack ? 2300 : 5000);
      },
      status(path) {
        if (statusRequest || Date.now() < nextStatusAt || document.hidden) return;
        nextStatusAt = Date.now() + 1300 + Math.random() * 500;
        statusRequest = request(path).finally(() => { statusRequest = null; });
        return statusRequest;
      },
      wait(pid, isWaiting, onState) {
        if (nextWait || !isWaiting()) return;
        nextWait = setTimeout(async () => {
          try {
            if (isWaiting() && !document.hidden) {
              const reply = await request('/wait?pid=' + encodeURIComponent(pid), {}, 58000);
              if (isWaiting()) onState(reply);
            }
          } catch { /* 弱网重连时保留随机间隔。 */ }
          finally {
            nextWait = null;
            if (isWaiting()) this.wait(pid, isWaiting, onState);
          }
        }, 1400 + Math.random() * 600);
      },
      get: request,
    };
  };
})();
