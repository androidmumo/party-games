// 只在主持台和大屏加载。带彩排参数的页面必须始终走彩排接口。
(() => {
  const params = new URLSearchParams(location.search);
  const demo = params.has('demo');
  const id = params.get('demo');
  const prefix = demo ? '/api/demo/' + (/^[a-f0-9-]{36}$/.test(id) ? id : 'expired') : '/api';
  const suffix = demo ? '?demo=' + encodeURIComponent(id) : '';
  function request(path, options) {
    if (!path.startsWith('/api/')) throw new Error('invalid venue path');
    return fetch(prefix + path.slice(4), options);
  }
  window.Venue = { demo, id, suffix, request };
  if (demo) {
    document.body.classList.add('rehearsing');
    document.title = '彩排中 · ' + document.title;
    if (document.body.dataset.game) {
      const tag = document.createElement('strong');
      tag.id = 'demoTag';
      tag.textContent = '彩排中 · 模拟数据';
      document.body.append(tag);
    }
  }
})();
