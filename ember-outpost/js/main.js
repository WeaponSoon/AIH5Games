/* Bootstrap: show loading state, build renderer & game, surface fatal errors */
(function () {
  'use strict';
  function boot() {
    const bootEl = document.getElementById('boot');
    const fail = (err) => {
      console.error(err);
      window.__fatal = String(err && err.stack || err);
      if (bootEl) {
        bootEl.classList.add('error');
        bootEl.innerHTML = '<div class="boot-inner"><div class="boot-logo">启动失败</div>' +
          '<div class="boot-text">' + String(err && err.message || err) + '</div>' +
          '<div class="boot-text small">请使用支持 WebGL2 与浮点渲染目标的桌面浏览器（Chrome / Edge / Safari / Firefox）。</div></div>';
      }
    };
    try {
      const canvas = document.getElementById('game');
      const renderer = new Renderer(canvas);
      const game = new Game(renderer);
      window.__ready = true;
      if (bootEl) bootEl.remove();
    } catch (err) {
      fail(err);
    }
  }
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => requestAnimationFrame(() => setTimeout(boot, 20)));
  } else {
    requestAnimationFrame(() => setTimeout(boot, 20));
  }
})();
