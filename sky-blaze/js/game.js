/* 飞机大战 · SKY BLAZE — game logic, renderer pipeline, HUD, input */
(function () {
  'use strict';
  const { clamp, lerp, smoothstep, damp, rand, randInt, pick, TAU, vec3, m4 } = window.M;

  const HALF_H = 10;
  const WORLD_H = 20;
  const MAX_FX = 5000;
  const FX_STRIDE = 17;

  const QUALITY_PRESETS = {
    low:      { label: '流畅', scale: 0.68, maxDpr: 1.0,  explMul: 0.6, bloom: 0.72 },
    balanced: { label: '均衡', scale: 1.0,  maxDpr: 1.35, explMul: 1.0, bloom: 0.80 },
    high:     { label: '极致', scale: 1.0,  maxDpr: 1.75, explMul: 1.3, bloom: 0.86 }
  };

  const ENEMY_TYPES = {
    scout:    { hp: 30,  r: 0.52, score: 100, mesh: 'scout',    scale: 0.88, drop: 0.035 },
    weaver:   { hp: 58,  r: 0.56, score: 160, mesh: 'weaver',   scale: 0.92, drop: 0.07 },
    heavy:    { hp: 195, r: 0.95, score: 420, mesh: 'heavy',    scale: 1.05, drop: 0.55 },
    kamikaze: { hp: 26,  r: 0.48, score: 130, mesh: 'kamikaze', scale: 0.9,  drop: 0.03 },
    elite:    { hp: 370, r: 1.05, score: 900, mesh: 'elite',    scale: 0.95, drop: 1.0 }
  };

  // enemy bullet palettes: halo rgb, halo intensity, core rgb, core intensity
  const BULLET_PALS = [
    { c: [2.8, 0.85, 0.14], ca: 1.1, k: [4.6, 3.4, 1.8], ka: 1.4 },   // 0 aimed orange
    { c: [2.8, 0.28, 1.7],  ca: 1.1, k: [4.6, 2.4, 3.9], ka: 1.35 },  // 1 ring magenta
    { c: [1.4, 0.5, 3.2],   ca: 1.1, k: [3.0, 2.6, 4.8], ka: 1.45 },  // 2 spiral violet
    { c: [3.2, 0.45, 0.25], ca: 1.2, k: [5.0, 3.2, 2.0], ka: 1.6 },   // 3 big red
    { c: [3.2, 0.5, 2.4],   ca: 1.2, k: [5.0, 3.4, 4.2], ka: 1.5 }    // 4 rage pink-gold
  ];

  class SkyBlaze {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', {
        antialias: false, alpha: false, depth: false, stencil: false,
        powerPreference: 'high-performance', preserveDrawingBuffer: false
      });
      if (!gl) throw new Error('当前浏览器不支持 WebGL2');
      this.gl = gl;
      if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('当前设备不支持浮点渲染目标（EXT_color_buffer_float）');
      gl.getExtension('OES_texture_float_linear');

      // quality
      let savedQuality = null;
      try { savedQuality = localStorage.getItem('sky-blaze-quality'); } catch (e) {}
      // touch detection
      const params = new URLSearchParams(location.search);
      const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
      const smallTouch = (navigator.maxTouchPoints || 0) > 0 &&
        Math.min(screen.width || 9999, screen.height || 9999) <= 900;
      this.isTouch = params.get('touch') === '1' || coarse || smallTouch || ('ontouchstart' in window && smallTouch);
      document.documentElement.classList.toggle('touch-mode', this.isTouch);

      this.qualityPreset = (savedQuality && QUALITY_PRESETS[savedQuality]) ? savedQuality : (this.isTouch ? 'low' : 'balanced');
      this.quality = Object.assign({}, QUALITY_PRESETS[this.qualityPreset]);

      this.state = 'menu';
      this.time = 0; this.scroll = 0;
      this.lastTime = 0; this.dt = 0;
      this.aspect = 1; this.halfW = 10; this.cssW = 1; this.cssH = 1;
      this.renderW = 1; this.renderH = 1;

      this.keys = {};
      this.mouseTarget = null; this.mouseActive = false;
      this.touchTarget = null; this.touchDrag = null;
      this.isTouchControlling = false;

      // fx staging
      this.fxList = [];
      this.fxData = new Float32Array(MAX_FX * FX_STRIDE);
      this.fxCount = 0;
      this.popups = [];

      this.lastExplosion = { x: 0, y: 0, age: 99, power: 0 };

      this.audio = new window.AudioEngine();
      this._dom();
      this._initGL();
      this.meshes = window.Mesh.buildShips(gl);
      this._resetPlay();
      this._bindEvents();
      this.resize();
      window.addEventListener('resize', () => this.resize());
      window.addEventListener('orientationchange', () => { this.resize(); setTimeout(() => this.resize(), 250); });
      this._showOverlay('menu');
      this.lastTime = performance.now();
      requestAnimationFrame((t) => this._frame(t));
    }

    /* ============================================================
     * DOM / overlays
     * ============================================================ */
    _dom() {
      const $ = (id) => document.getElementById(id);
      this.el = {
        canvas: this.canvas, hud: $('hud'), overlay: $('overlay'), overlayContent: $('overlayContent'),
        scoreVal: $('scoreVal'), comboWrap: $('comboWrap'), comboVal: $('comboVal'), comboCount: $('comboCount'),
        waveTag: $('waveTag'), bossBar: $('bossBar'), bossFill: $('bossFill'), bossPhase: $('bossPhase'),
        btnPause: $('btnPause'), banner: $('banner'), bannerKicker: $('bannerKicker'), bannerTitle: $('bannerTitle'),
        hpFill: $('hpFill'), hpNum: $('hpNum'), weaponPips: $('weaponPips'), weaponLv: $('weaponLv'),
        bombNum: $('bombNum'), bombNumTouch: $('bombNumTouch'), popups: $('popups'),
        damageVignette: $('damageVignette'), warnVignette: $('warnVignette'),
        touchUI: $('touchUI'), btnBomb: $('btnBomb'), hudHint: $('hudHint')
      };
      this._hudCache = {};
    }

    _qualityButtons() {
      return Object.keys(QUALITY_PRESETS).map((k) =>
        `<button type="button" class="seg-btn${k === this.qualityPreset ? ' active' : ''}" data-action="quality" data-q="${k}">${QUALITY_PRESETS[k].label}</button>`
      ).join('');
    }

    _overlayMenu() {
      const q = this._qualityButtons();
      const touchControls = `
        <div class="controls-grid">
          <div><kbd>拖动屏幕</kbd><span>移动战机</span></div>
          <div><kbd>自动</kbd><span>持续开火</span></div>
          <div><kbd>BOMB</kbd><span>清屏炸弹</span></div>
          <div><kbd>❚❚</kbd><span>暂停</span></div>
        </div>`;
      const desktopControls = `
        <div class="controls-grid">
          <div><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>移动</span></div>
          <div><kbd>鼠标</kbd><span>跟随移动</span></div>
          <div><kbd>自动</kbd><span>持续开火</span></div>
          <div><kbd>X</kbd><span>炸弹</span></div>
          <div><kbd>方向键</kbd><span>移动</span></div>
          <div><kbd>右键</kbd><span>炸弹</span></div>
          <div><kbd>P</kbd><span>暂停</span></div>
          <div><kbd>M</kbd><span>静音</span></div>
        </div>`;
      const foot = this.isTouch
        ? '进入战斗后将自动请求沉浸式全屏（视浏览器支持）· 推荐竖屏或横屏握持游玩'
        : '自动开火，专注于走位与躲避弹幕 · 吃取绿色/蓝色/橙色补给强化战机';
      return `
        <div class="ov-panel panel-menu">
          <div class="ov-kicker">VERTICAL SHMUP · WEBGL2 HDR</div>
          <h1 class="ov-title">飞机大战</h1>
          <div class="ov-sub">S K Y &nbsp; B L A Z E</div>
          <p class="ov-desc">霓虹星海之上，敌方无人机群与巨型母舰「虚空利维坦」正在逼近。<br>驾驶苍蓝战机穿越弹幕，清剿三波精英编队并击沉母舰。</p>
          <div class="feature-chips">
            <span>程序化 3D 战机</span><span>HDR 多级辉光</span><span>环形行星星海</span><span>巨型 BOSS 战</span><span>合成器 BGM</span>
          </div>
          <div class="quality-row"><span>画质</span><div class="seg">${q}</div></div>
          <button class="btn-primary" data-action="start"><span>开始战斗</span><i>→</i></button>
          ${this.isTouch ? touchControls : desktopControls}
          <p class="ov-foot">${foot}</p>
        </div>`;
    }

    _showOverlay(kind, stats) {
      const el = this.el;
      el.overlay.style.display = 'flex';
      let html = '';
      if (kind === 'menu') {
        html = this._overlayMenu();
      } else if (kind === 'pause') {
        html = `
          <div class="ov-panel panel-small panel-pause">
            <div class="ov-kicker">SYSTEM PAUSED</div>
            <h2 class="ov-title2">战斗暂停</h2>
            <p class="ov-desc">${this.isTouch ? '战斗已暂停，调整后继续出击。' : '战斗已暂停，调整画质或稍作休息。'}</p>
            <div class="quality-row"><span>画质</span><div class="seg">${this._qualityButtons()}</div></div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="resume"><span>继续战斗</span><i>→</i></button>
              <button class="btn-ghost" data-action="restart">重新出击</button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
            <p class="ov-foot">${this.isTouch ? '点击「继续战斗」返回游戏' : '按 P 或 Esc 也可继续'}</p>
          </div>`;
      } else if (kind === 'dead' || kind === 'won') {
        const won = kind === 'won';
        const s = stats || { score: 0, kills: 0, maxCombo: 0, time: 0 };
        html = `
          <div class="ov-panel panel-small ${won ? 'panel-win' : 'panel-dead'}">
            <div class="ov-kicker">${won ? 'MISSION COMPLETE' : 'SIGNAL LOST'}</div>
            <h2 class="ov-title2">${won ? '星域肃清' : '战机坠毁'}</h2>
            <p class="ov-desc">${won ? '虚空利维坦已被击沉，星域恢复平静。' : '战机被弹幕击落，但战斗还未结束。'}</p>
            <div class="stats-grid">
              <div><span>得分</span><b>${s.score}</b></div>
              <div><span>击坠</span><b>${s.kills}</b></div>
              <div><span>最高连击</span><b>×${s.maxCombo}</b></div>
              <div><span>用时</span><b>${this._formatTime(s.time)}</b></div>
            </div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="restart"><span>${won ? '再战一次' : '重新出击'}</span><i>→</i></button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
          </div>`;
      }
      el.overlayContent.innerHTML = html;
      el.overlay.dataset.kind = kind;
      el.hud.classList.toggle('hidden', kind !== 'pause');
    }

    _hideOverlay() {
      this.el.overlay.style.display = 'none';
      this.el.hud.classList.remove('hidden');
    }

    _setQuality(key) {
      if (!QUALITY_PRESETS[key]) return;
      this.qualityPreset = key;
      this.quality = Object.assign({}, QUALITY_PRESETS[key]);
      try { localStorage.setItem('sky-blaze-quality', key); } catch (e) {}
      this.el.overlayContent.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.q === key));
      this.resize();
    }

    _formatTime(sec) {
      sec = Math.max(0, Math.floor(sec || 0));
      const m = Math.floor(sec / 60), s = sec % 60;
      return `${m}:${s < 10 ? '0' : ''}${s}`;
    }

    _banner(kicker, title, duration = 2.2, warn = false) {
      const b = this.el.banner;
      this.el.bannerKicker.textContent = kicker;
      this.el.bannerTitle.textContent = title;
      b.classList.toggle('warn', !!warn);
      b.classList.remove('show');
      void b.offsetWidth;
      b.classList.add('show');
      this.bannerTimer = duration;
    }

    _popup(text, x, y, cls = '') {
      const el = document.createElement('div');
      el.className = 'popup ' + cls;
      el.textContent = text;
      const px = clamp(((x / this.halfW) * 0.5 + 0.5) * 100, 4, 96);
      const py = clamp((0.5 - y / WORLD_H) * 100, 8, 94);
      el.style.left = px + '%';
      el.style.top = py + '%';
      this.el.popups.appendChild(el);
      this.popups.push({ el, life: 1.05, maxLife: 1.05 });
    }

    _setText(el, val) {
      if (el._v !== val) { el._v = val; el.textContent = val; }
    }

    /* ============================================================
     * WebGL resources
     * ============================================================ */
    _initGL() {
      const gl = this.gl;
      const S = window.SHADERS;
      this.prog = {
        background: new GL.Program(gl, S.background.vs, S.background.fs, 'background'),
        ship: new GL.Program(gl, S.ship.vs, S.ship.fs, 'ship'),
        fx: new GL.Program(gl, S.fx.vs, S.fx.fs, 'fx'),
        bright: new GL.Program(gl, S.bright.vs, S.bright.fs, 'bright'),
        blur: new GL.Program(gl, S.blur.vs, S.blur.fs, 'blur'),
        downsample: new GL.Program(gl, S.downsample.vs, S.downsample.fs, 'downsample'),
        composite: new GL.Program(gl, S.composite.vs, S.composite.fs, 'composite'),
        fxaa: new GL.Program(gl, S.fxaa.vs, S.fxaa.fs, 'fxaa')
      };
      this.emptyVAO = gl.createVertexArray();

      // instanced quad for additive FX
      this.fxQuad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxQuad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
      this.fxIndex = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.fxIndex);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
      this.fxInstBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxInstBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.fxData.byteLength, gl.DYNAMIC_DRAW);
      this.fxVAO = gl.createVertexArray();
      gl.bindVertexArray(this.fxVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxQuad);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.fxIndex);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxInstBuf);
      const stride = FX_STRIDE * 4;
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 0); gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 12); gl.vertexAttribDivisor(2, 1);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 20); gl.vertexAttribDivisor(3, 1);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, stride, 36); gl.vertexAttribDivisor(4, 1);
      gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, 52); gl.vertexAttribDivisor(5, 1);
      gl.bindVertexArray(null);
      this.targets = null;
      this._resList = [];
    }

    _track(obj, kind) { this._resList.push({ obj, kind }); return obj; }
    _destroyTargets() {
      const gl = this.gl;
      for (const { obj, kind } of this._resList) {
        if (kind === 'tex') gl.deleteTexture(obj);
        else if (kind === 'fbo') gl.deleteFramebuffer(obj);
        else if (kind === 'rb') gl.deleteRenderbuffer(obj);
      }
      this._resList = [];
    }

    _makeTarget(w, h, depthSize) {
      const gl = this.gl;
      const tex = this._track(GL.createTexture(gl, w, h, { hdr: true }), 'tex');
      const { fbo, rb } = GL.createFBO(gl, [tex], depthSize ? w : 0, depthSize ? h : 0);
      this._track(fbo, 'fbo');
      if (rb) this._track(rb, 'rb');
      return { tex, fbo, w, h };
    }

    setSize(w, h) {
      w = Math.max(64, Math.floor(w)); h = Math.max(64, Math.floor(h));
      if (w === this.renderW && h === this.renderH && this.targets) return;
      this.renderW = w; this.renderH = h;
      this.canvas.width = w; this.canvas.height = h;
      this._destroyTargets();
      const gl = this.gl;
      const scene = this._makeTarget(w, h, true);
      const hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
      const qw = Math.max(1, Math.ceil(w / 4)), qh = Math.max(1, Math.ceil(h / 4));
      const ew = Math.max(1, Math.ceil(w / 8)), eh = Math.max(1, Math.ceil(h / 8));
      const T = {
        scene, hw, hh, qw, qh, ew, eh,
        bright: this._makeTarget(hw, hh),
        half: this._makeTarget(hw, hh), halfB: this._makeTarget(hw, hh),
        quarter: this._makeTarget(qw, qh), quarterB: this._makeTarget(qw, qh),
        eighth: this._makeTarget(ew, eh), eighthB: this._makeTarget(ew, eh),
        streak: this._makeTarget(hw, hh), streakB: this._makeTarget(hw, hh)
      };
      const ldrTex = this._track(GL.createTexture(gl, w, h, { hdr: false }), 'tex');
      const ldr = GL.createFBO(gl, [ldrTex]);
      this._track(ldr.fbo, 'fbo');
      T.ldr = { tex: ldrTex, fbo: ldr.fbo, w, h };
      this.targets = T;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    resize() {
      this.cssW = Math.max(1, window.innerWidth);
      this.cssH = Math.max(1, window.innerHeight);
      this.aspect = this.cssW / this.cssH;
      this.halfW = HALF_H * this.aspect;
      const dpr = Math.min(window.devicePixelRatio || 1, this.quality.maxDpr);
      let w = Math.round(this.cssW * dpr * this.quality.scale);
      let h = Math.round(this.cssH * dpr * this.quality.scale);
      const maxPixels = 2.3e6;
      if (w * h > maxPixels) {
        const k = Math.sqrt(maxPixels / (w * h));
        w = Math.round(w * k); h = Math.round(h * k);
      }
      this.setSize(w, h);
    }

    /* ============================================================
     * Events / input
     * ============================================================ */
    _bindEvents() {
      const el = this.el;
      document.addEventListener('fullscreenchange', () => this.resize());
      document.addEventListener('webkitfullscreenchange', () => this.resize());
      document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'playing') this._pauseGame(); });

      window.addEventListener('keydown', (e) => {
        if (e.code === 'KeyM') { this.audio.toggleMute(); return; }
        if (this.state === 'menu' && (e.code === 'Enter' || e.code === 'Space')) { e.preventDefault(); this.audio.init(); this._startGame(); return; }
        if (this.state === 'paused' && (e.code === 'KeyP' || e.code === 'Escape')) { e.preventDefault(); this._resumeGame(); return; }
        if (this.state !== 'playing') return;
        if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
        this.keys[e.code] = true;
        if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) { this.mouseActive = false; this.touchTarget = null; }
        if (e.code === 'KeyP' || e.code === 'Escape') { this._pauseGame(); return; }
        if (e.code === 'KeyX' || e.code === 'KeyB') this._useBomb();
      });
      window.addEventListener('keyup', (e) => { this.keys[e.code] = false; });
      window.addEventListener('blur', () => { this.keys = {}; this.touchDrag = null; this.touchTarget = null; });

      // mouse follow + right-click bomb (desktop)
      window.addEventListener('mousemove', (e) => {
        if (this.isTouch || this.state !== 'playing') return;
        const x = (e.clientX / this.cssW - 0.5) * 2 * this.halfW;
        const y = (0.5 - e.clientY / this.cssH) * WORLD_H;
        this.mouseTarget = [x, y];
        this.mouseActive = true;
      });
      this.canvas.addEventListener('mousedown', (e) => {
        if (this.isTouch || this.state !== 'playing') return;
        if (e.button === 2) { this._useBomb(); e.preventDefault(); }
      });
      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

      // touch drag-to-move (pointer events)
      const cv = this.canvas;
      cv.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;
        if (this.state !== 'playing' || this.touchDrag) return;
        this.touchDrag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, px: this.player.x, py: this.player.y };
        this.touchTarget = [this.player.x, this.player.y];
        this.mouseActive = false;
        try { cv.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
      });
      cv.addEventListener('pointermove', (e) => {
        const d = this.touchDrag;
        if (!d || e.pointerId !== d.id) return;
        if (this.state !== 'playing') return;
        const sens = 1.18;
        const tx = d.px + ((e.clientX - d.sx) / this.cssW) * 2 * this.halfW * sens;
        const ty = d.py - ((e.clientY - d.sy) / this.cssH) * WORLD_H * sens;
        this.touchTarget = [tx, ty];
        e.preventDefault();
      });
      const dragEnd = (e) => {
        if (!this.touchDrag || (e && e.pointerId !== this.touchDrag.id)) return;
        this.touchDrag = null;
        // keep current touchTarget so the ship stays where the finger released it
      };
      cv.addEventListener('pointerup', dragEnd);
      cv.addEventListener('pointercancel', dragEnd);
      cv.addEventListener('lostpointercapture', dragEnd);

      el.btnPause.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (this.state === 'playing') this._pauseGame();
      });
      const bombDown = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (this.state === 'playing') this._useBomb();
      };
      el.btnBomb.addEventListener('pointerdown', bombDown);
      el.btnBomb.addEventListener('click', (e) => e.preventDefault());

      el.overlay.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'start' || action === 'restart') {
          this.audio.init();
          if (this.isTouch) this._enterImmersive();
          this._startGame();
        } else if (action === 'resume') {
          this.audio.resume();
          if (this.isTouch) this._enterImmersive();
          this._resumeGame();
        } else if (action === 'menu') {
          this._goMenu();
        } else if (action === 'quality') {
          this._setQuality(btn.dataset.q);
        }
      });
    }

    _enterImmersive() {
      if (!this.isTouch) return;
      try {
        const el = document.documentElement;
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
          const req = el.requestFullscreen || el.webkitRequestFullscreen;
          if (req) {
            let p;
            try { p = req.call(el); } catch (err) { p = null; }
            if (p && p.catch) p.catch(() => {});
          }
        }
      } catch (e) {}
    }

    /* ============================================================
     * Game state
     * ============================================================ */
    _resetPlay() {
      this.player = {
        x: 0, y: -6.6, vx: 0, vy: 0, hp: 100, maxHp: 100, weapon: 1, bombs: 3,
        invuln: 1.4, roll: 0, tilt: 0, hitFlash: 0, alive: true
      };
      this.pBullets = [];
      this.missiles = [];
      this.enemies = [];
      this.eBullets = [];
      this.pickups = [];
      this.fxList.length = 0;
      for (const p of this.popups) if (p.el.parentNode) p.el.parentNode.removeChild(p.el);
      this.popups = [];
      this.score = 0; this.kills = 0; this.combo = 0; this.comboTimer = 0; this.maxCombo = 0;
      this.gameTime = 0;
      this.waves = this._buildWaves();
      this.waveIndex = 0; this.waveState = 'intro'; this.waveTimer = 0.7; this.waveTime = 0;
      this.pending = [];
      this.boss = null;
      this.shake = 0; this.flash = 0; this.caBoost = 0; this.warp = 0; this.warpBlur = 0;
      this.damageFlash = 0;
      this.fireTimer = 0; this.missileTimer = 0; this.missileSide = 1;
      this.bannerTimer = 0;
      this.lastExplosion = { x: 0, y: 0, age: 99, power: 0 };
      this.mouseActive = false; this.mouseTarget = null; this.touchDrag = null; this.touchTarget = null;
      this.warnFlash = false;
      this._hudCache = {};
      this.el.bossBar.classList.remove('show');
      this.el.banner.classList.remove('show', 'warn');
    }

    _buildWaves() {
      const waves = [];
      let w;
      // W0
      w = { title: '侦察编队', spawns: [] };
      [[-0.58, 0.8], [-0.29, 0.95], [0, 1.1], [0.29, 1.25], [0.58, 1.4]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'scout', frac: f, opts: { behavior: 'straight', vy: -5.2 } }));
      [[-1, 1.9], [-1, 2.4], [1, 2.1], [1, 2.6]].forEach(([side, t]) =>
        w.spawns.push({ t, type: 'scout', opts: { behavior: 'sweep', side, vy: -2.2, speedX: 5.2 } }));
      waves.push(w);
      // W1
      w = { title: '蛇形机动', spawns: [] };
      [[-0.55, 0.6], [-0.18, 0.95], [0.18, 1.3], [0.55, 1.65]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'weaver', frac: f, opts: { behavior: 'sine', vy: -2.6, amp: 1.8, freq: 1.5 } }));
      [[-0.45, 2.4], [0, 2.6], [0.45, 2.8]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'scout', frac: f, opts: { behavior: 'sine', vy: -4.4, amp: 1.0, freq: 2.2 } }));
      waves.push(w);
      // W2
      w = { title: '突击蜂群', spawns: [] };
      [[-0.6, 0.5], [-0.25, 0.85], [0.1, 1.15], [0.45, 1.5], [0.75, 1.85], [0, 2.2]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'kamikaze', frac: f, opts: { behavior: 'dive' } }));
      [[-0.5, 2.8], [0.5, 2.9], [-0.2, 3.0], [0.2, 3.1]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'scout', frac: f, opts: { behavior: 'straight', vy: -5.0 } }));
      waves.push(w);
      // W3
      w = { title: '重装护卫', spawns: [] };
      w.spawns.push({ t: 0.6, type: 'heavy', frac: 0, opts: { behavior: 'hover', hoverY: 3.3, duration: 14 } });
      [[-0.6, 0.8], [0.6, 0.9]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'weaver', frac: f, opts: { behavior: 'sine', vy: -2.4, amp: 1.5, freq: 1.4 } }));
      [[-0.75, 2.0], [-0.35, 2.2], [0.35, 2.4], [0.75, 2.6]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'scout', frac: f, opts: { behavior: 'straight', vy: -5.0 } }));
      waves.push(w);
      // W4
      w = { title: '交叉火力', spawns: [] };
      [[-0.55, 0.5], [0, 0.9], [0.55, 1.3]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'weaver', frac: f, opts: { behavior: 'sine', vy: -2.5, amp: 1.7, freq: 1.8 } }));
      [[-1, 1.8], [-1, 2.3], [1, 2.0], [1, 2.5]].forEach(([side, t]) =>
        w.spawns.push({ t, type: 'scout', opts: { behavior: 'sweep', side, vy: -2.0, speedX: 5.4 } }));
      [[-0.4, 3.0], [0.2, 3.3], [0.6, 3.6]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'kamikaze', frac: f, opts: { behavior: 'dive' } }));
      waves.push(w);
      // W5
      w = { title: '双子炮台', spawns: [] };
      w.spawns.push({ t: 0.5, type: 'heavy', frac: -0.52, opts: { behavior: 'hover', hoverY: 3.4, duration: 15 } });
      w.spawns.push({ t: 0.7, type: 'heavy', frac: 0.52, opts: { behavior: 'hover', hoverY: 3.4, duration: 15 } });
      [[-0.2, 2.0], [0.25, 2.25], [-0.05, 2.5], [0.5, 2.75]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'kamikaze', frac: f, opts: { behavior: 'dive' } }));
      [[-0.8, 3.2], [-0.4, 3.4], [0.4, 3.6], [0.8, 3.8]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'scout', frac: f, opts: { behavior: 'straight', vy: -5.2 } }));
      waves.push(w);
      // W6
      w = { title: '精英战机', spawns: [] };
      w.spawns.push({ t: 0.6, type: 'elite', frac: 0, opts: { behavior: 'hover', hoverY: 2.3, duration: 17 } });
      w.spawns.push({ t: 1.4, type: 'weaver', frac: -0.65, opts: { behavior: 'sine', vy: -2.4, amp: 1.4, freq: 1.5 } });
      w.spawns.push({ t: 1.6, type: 'weaver', frac: 0.65, opts: { behavior: 'sine', vy: -2.4, amp: 1.4, freq: 1.5 } });
      [[-1, 3.2], [1, 3.5], [-1, 3.8], [1, 4.1]].forEach(([side, t]) =>
        w.spawns.push({ t, type: 'scout', opts: { behavior: 'sweep', side, vy: -2.0, speedX: 5.5 } }));
      waves.push(w);
      // W7
      w = { title: '风暴前夕', spawns: [] };
      w.spawns.push({ t: 0.5, type: 'heavy', frac: 0, opts: { behavior: 'hover', hoverY: 3.0, duration: 15 } });
      [[-0.6, 1.2], [0.6, 1.5], [-0.3, 1.8], [0.3, 2.1]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'kamikaze', frac: f, opts: { behavior: 'dive' } }));
      [[-0.5, 2.6], [0.5, 2.8]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'weaver', frac: f, opts: { behavior: 'sine', vy: -2.4, amp: 1.6, freq: 1.6 } }));
      [[-1, 3.4], [1, 3.8]].forEach(([side, t]) =>
        w.spawns.push({ t, type: 'scout', opts: { behavior: 'sweep', side, vy: -2.0, speedX: 5.5 } }));
      waves.push(w);
      // W8
      w = { title: '最终护卫', spawns: [] };
      w.spawns.push({ t: 0.5, type: 'elite', frac: -0.35, opts: { behavior: 'hover', hoverY: 2.4, duration: 18 } });
      w.spawns.push({ t: 0.9, type: 'elite', frac: 0.42, opts: { behavior: 'hover', hoverY: 2.7, duration: 18 } });
      [[-0.7, 2.4], [0.7, 2.5], [-0.25, 2.8], [0.25, 3.1]].forEach(([f, t]) =>
        w.spawns.push({ t, type: 'kamikaze', frac: f, opts: { behavior: 'dive' } }));
      waves.push(w);
      return waves;
    }

    _startGame() {
      this._resetPlay();
      this.state = 'playing';
      this._hideOverlay();
      this.audio.resume();
      this.el.banner.classList.remove('show');
      this._banner('MISSION START', '出击 · 清剿敌方编队', 2.0);
      this.lastTime = performance.now();
      this._updateHud(true);
    }

    _pauseGame() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      this.keys = {};
      this.touchDrag = null; this.touchTarget = null; this.mouseActive = false;
      this.audio.suspend();
      this._showOverlay('pause');
    }

    _resumeGame() {
      if (this.state !== 'paused') return;
      this.state = 'playing';
      this._hideOverlay();
      this.audio.resume();
      this.lastTime = performance.now();
    }

    _goMenu() {
      this.state = 'menu';
      this.keys = {};
      this.touchDrag = null; this.touchTarget = null; this.mouseActive = false;
      this.audio.resume();
      this._resetPlay();
      this.el.banner.classList.remove('show', 'warn');
      this._showOverlay('menu');
    }

    _stats() {
      return { score: this.score, kills: this.kills, maxCombo: this.maxCombo, time: this.gameTime };
    }

    /* ============================================================
     * Main loop
     * ============================================================ */
    _frame(now) {
      const rawDt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      const dt = clamp(rawDt, 0, 0.05);
      this.dt = dt;
      if (this.state === 'paused') {
        this._render();
        requestAnimationFrame((t) => this._frame(t));
        return;
      }
      this.time += dt;
      this.scroll += dt;
      try {
        if (this.state === 'playing') this._update(dt);
        else if (this.state === 'menu') this._updateMenu(dt);
        else this._updateAfter(dt);
      } catch (err) { console.error('update error', err); }
      try { this._render(); } catch (err) { console.error('render error', err); }
      requestAnimationFrame((t) => this._frame(t));
    }

    _updateMenu(dt) {
      this._updateFx(dt);
      this._updatePopups(dt);
      this.shake = damp(this.shake, 0, 6, dt); this.flash = Math.max(0, this.flash - dt * 2.5);
      this.caBoost = Math.max(0, this.caBoost - dt * 2.0);
      this.warp = damp(this.warp, 0.14, 3, dt);
      this.warpBlur = damp(this.warpBlur, 0, 5, dt);
      this.damageFlash = 0;
      if (this.warnFlash) { /* menu no warn */ }
    }

    _updateAfter(dt) {
      this._updateFx(dt);
      this._updatePopups(dt);
      for (let i = this.eBullets.length - 1; i >= 0; i--) {
        const b = this.eBullets[i];
        b.x += b.vx * dt * 0.25; b.y += b.vy * dt * 0.25;
      }
      this.shake = damp(this.shake, 0, 5, dt);
      this.flash = Math.max(0, this.flash - dt * 2.2);
      this.caBoost = Math.max(0, this.caBoost - dt * 2);
      this.warp = damp(this.warp, 0.2, 3, dt);
      this.warpBlur = damp(this.warpBlur, 0, 4, dt);
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
      // keep timers rolling for banner fade
      if (this.bannerTimer > 0) { this.bannerTimer -= dt; if (this.bannerTimer <= 0) this.el.banner.classList.remove('show'); }
    }

    /* ============================================================
     * Update (playing)
     * ============================================================ */
    _update(dt) {
      this.gameTime += dt;
      this.shake = damp(this.shake, 0, 6.5, dt);
      this.flash = Math.max(0, this.flash - dt * 2.8);
      this.caBoost = Math.max(0, this.caBoost - dt * 2.1);
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.1);
      this.warp = damp(this.warp, this.boss && this.boss.phase >= 3 ? 0.34 : 0.12, 3, dt);
      this.warpBlur = damp(this.warpBlur, 0, 4.5, dt);
      if (this.bannerTimer > 0) { this.bannerTimer -= dt; if (this.bannerTimer <= 0) this.el.banner.classList.remove('show'); }
      if (this.comboTimer > 0) {
        this.comboTimer -= dt;
        if (this.comboTimer <= 0) this.combo = 0;
      }
      if (this.lastExplosion.age < 2) this.lastExplosion.age += dt;

      if (this.player.alive) {
        this._updatePlayer(dt);
        this._updatePlayerFire(dt);
      }
      this._updateSpawner(dt);
      this._updateEnemies(dt);
      this._updateBoss(dt);
      this._updatePlayerBullets(dt);
      this._updateMissiles(dt);
      this._updateEnemyBullets(dt);
      this._updatePickups(dt);
      this._updateFx(dt);
      this._updatePopups(dt);
      this._updateHud(false);
    }

    _playerBounds() {
      const bx = Math.max(0.8, this.halfW - 1.7);
      return { minX: -bx, maxX: bx, minY: -9.0, maxY: -1.1 };
    }

    _updatePlayer(dt) {
      const p = this.player, b = this._playerBounds();
      const oldX = p.x, oldY = p.y;
      let ix = 0, iy = 0;
      if (this.keys.KeyW || this.keys.ArrowUp) iy += 1;
      if (this.keys.KeyS || this.keys.ArrowDown) iy -= 1;
      if (this.keys.KeyD || this.keys.ArrowRight) ix += 1;
      if (this.keys.KeyA || this.keys.ArrowLeft) ix -= 1;
      if (ix !== 0 || iy !== 0) {
        const l = Math.hypot(ix, iy);
        p.x += (ix / l) * 12.5 * dt;
        p.y += (iy / l) * 10.5 * dt;
      } else if (this.touchTarget) {
        p.x = damp(p.x, this.touchTarget[0], 26, dt);
        p.y = damp(p.y, this.touchTarget[1], 26, dt);
      } else if (this.mouseActive && this.mouseTarget) {
        p.x = damp(p.x, this.mouseTarget[0], 19, dt);
        p.y = damp(p.y, this.mouseTarget[1], 19, dt);
      }
      p.x = clamp(p.x, b.minX, b.maxX);
      p.y = clamp(p.y, b.minY, b.maxY);
      const vx = (p.x - oldX) / Math.max(dt, 1e-4);
      const vy = (p.y - oldY) / Math.max(dt, 1e-4);
      p.vx = damp(p.vx, vx, 12, dt); p.vy = damp(p.vy, vy, 12, dt);
      p.roll = damp(p.roll, clamp(-p.vx * 0.042, -0.55, 0.55), 11, dt);
      p.tilt = damp(p.tilt, clamp(-p.vy * 0.026, -0.28, 0.28), 10, dt);
      p.invuln = Math.max(0, p.invuln - dt);
      p.hitFlash = Math.max(0, p.hitFlash - dt * 3.5);
    }

    _updatePlayerFire(dt) {
      const p = this.player;
      this.fireTimer -= dt;
      if (this.fireTimer > 0) return;
      this.fireTimer = 0.1;
      const lv = p.weapon;
      const shots = [];
      const add = (ox, ang, dmg, kind = 0) => shots.push({ ox, ang, dmg, kind });
      if (lv === 1) { add(-0.28, 0, 11); add(0.28, 0, 11); }
      else if (lv === 2) { add(-0.36, 0, 11); add(0, 0, 12); add(0.36, 0, 11); }
      else if (lv === 3) { add(-0.44, -0.045, 11); add(-0.2, 0, 12); add(0.2, 0, 12); add(0.44, 0.045, 11); }
      else if (lv === 4) { add(-0.44, -0.04, 11); add(-0.2, 0, 12); add(0.2, 0, 12); add(0.44, 0.04, 11); add(-1.02, -0.2, 10, 1); add(1.02, 0.2, 10, 1); }
      else { add(-0.46, -0.04, 12); add(-0.26, 0, 13); add(0, 0, 14); add(0.26, 0, 13); add(0.46, 0.04, 12); add(-1.02, -0.3, 11, 1); add(1.02, 0.3, 11, 1); }
      const speed = 38;
      for (const s of shots) {
        const vx = Math.sin(s.ang) * speed, vy = Math.cos(s.ang) * speed;
        this.pBullets.push({
          x: p.x + s.ox, y: p.y + 0.95, vx, vy, dmg: s.dmg, r: s.kind ? 0.22 : 0.16, kind: s.kind, life: 1.6
        });
      }
      // small muzzle glow
      this._addFx({ shape: 0, x: p.x, y: p.y + 1.05, sx: 0.42, sy: 0.42, cr: 0.3, cg: 1.2, cb: 2.4, ca: 0.9, kr: 1.4, kg: 2.4, kb: 3.4, ka: 0.6, life: 0.06, fade: 1 });
      this.audio.play('shoot');

      // homing micro missiles at weapon lv4+
      if (lv >= 4) {
        this.missileTimer -= dt;
        if (this.missileTimer <= 0) {
          this.missileTimer = lv >= 5 ? 0.82 : 1.05;
          const sides = lv >= 5 ? [-1, 1] : [this.missileSide];
          this.missileSide *= -1;
          for (const sd of sides) {
            this.missiles.push({
              x: p.x + sd * 1.02, y: p.y + 0.3, vx: sd * 3.5, vy: 15, angle: sd * 0.25, speed: 15,
              dmg: 34, life: 2.4, target: null, retarget: 0, trailT: 0, side: sd
            });
          }
        }
      }
    }

    _mult() {
      return 1 + Math.min(Math.max(this.combo - 1, 0), 20) * 0.1;
    }

    /* ---------------- spawner ---------------- */
    _startWave(i) {
      const w = this.waves[i];
      this.waveIndex = i; this.waveTime = 0;
      this.pending = w.spawns.slice().sort((a, b) => a.t - b.t);
      this.waveState = 'active';
      this._banner(`WAVE ${i + 1} / ${this.waves.length}`, w.title, 2.0);
      this.audio.play('waveClear');
    }

    _updateSpawner(dt) {
      if (this.waveState === 'intro') {
        this.waveTimer -= dt;
        if (this.waveTimer <= 0) this._startWave(0);
      } else if (this.waveState === 'active') {
        this.waveTime += dt;
        while (this.pending.length && this.pending[0].t <= this.waveTime) {
          this._spawnEnemy(this.pending.shift());
        }
        if (this.pending.length === 0 && this.enemies.length === 0) {
          this.waveState = 'cleared';
          this.waveTimer = 1.5;
          this.score += 500;
          this._popup('WAVE CLEAR  +500', 0, -1.5, 'gold big');
          this._banner('WAVE CLEAR', `+500 分 · 舰体修复 +5`, 1.7);
          this.audio.play('waveClear');
          this.player.hp = Math.min(this.player.maxHp, this.player.hp + 5);
        }
      } else if (this.waveState === 'cleared') {
        this.waveTimer -= dt;
        if (this.waveTimer <= 0) {
          if (this.waveIndex + 1 < this.waves.length) this._startWave(this.waveIndex + 1);
          else this._startBossWarning();
        }
      } else if (this.waveState === 'bossWarning') {
        this.waveTimer -= dt;
        if (this.waveTimer <= 0) this._spawnBoss();
      }
    }

    _startBossWarning() {
      this.waveState = 'bossWarning';
      this.waveTimer = 2.7;
      this._banner('⚠ WARNING ⚠', '巨型母舰接近 · 虚空利维坦', 2.7, true);
      this.audio.play('warning');
      this.warnFlash = true;
      this.caBoost = Math.max(this.caBoost, 0.5);
      this.shake = Math.max(this.shake, 0.25);
    }

    _spawnEnemy(sp) {
      const opts = sp.opts || {};
      const cfg = ENEMY_TYPES[sp.type];
      const diff = 1 + Math.min(this.waveIndex, 8) * 0.03;
      let x, y = 11.6, vx = 0, vy = opts.vy !== undefined ? opts.vy : -4.5;
      const behavior = opts.behavior || 'straight';
      if (behavior === 'sweep') {
        const side = opts.side || 1;
        x = side * (this.halfW + 1.8);
        y = 8.0 + Math.random() * 1.6;
        vx = -side * (opts.speedX || 5.2);
        vy = opts.vy !== undefined ? opts.vy : -2.0;
      } else {
        x = (sp.frac || 0) * (this.halfW - 1.6);
      }
      const ampMax = Math.max(0.8, this.halfW * 0.6);
      const e = {
        type: sp.type, cfg, behavior,
        x, y, baseX: x, vx, vy, age: 0, hp: cfg.hp * diff, maxHp: cfg.hp * diff,
        r: cfg.r, scale: cfg.scale, flash: 0, seed: rand(TAU),
        amp: Math.min(opts.amp !== undefined ? opts.amp : 1.5, ampMax),
        freq: opts.freq || 1.6,
        hoverY: opts.hoverY !== undefined ? opts.hoverY : 3.2,
        duration: opts.duration || 14,
        retreat: false, dead: false,
        fireTimer: 0.8 + Math.random() * 1.5,
        aimTimer: 1.0 + Math.random() * 1.2,
        ringTimer: 1.6 + Math.random() * 1.2,
        spiral: rand(TAU), spiralFireT: 0, spiralOn: true, spiralCycleT: 0,
        drift: (Math.random() < 0.5 ? -1 : 1)
      };
      this.enemies.push(e);
    }

    /* ---------------- enemies ---------------- */
    _updateEnemies(dt) {
      const p = this.player;
      const diff = 1 + Math.min(this.waveIndex, 8) * 0.035;
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (e.dead) { this.enemies.splice(i, 1); continue; }
        e.age += dt;
        e.flash = Math.max(0, e.flash - dt * 6);
        const bx = this.halfW - 1.6;

        if (e.behavior === 'sweep') {
          e.x += e.vx * dt; e.y += e.vy * dt;
        } else if (e.behavior === 'sine') {
          e.y += e.vy * dt;
          e.x = e.baseX + Math.sin(e.age * e.freq + e.seed) * e.amp;
        } else if (e.behavior === 'dive') {
          if (e.age < 0.55) {
            const dx = p.x - e.x, dy = p.y - e.y;
            const d = Math.hypot(dx, dy) || 1;
            const k = 1 - Math.exp(-3.2 * dt);
            e.vx = lerp(e.vx, (dx / d) * 14.5, k);
            e.vy = lerp(e.vy, (dy / d) * 14.5, k);
          }
          e.x += e.vx * dt; e.y += e.vy * dt;
        } else if (e.behavior === 'hover') {
          if (!e.retreat) {
            if (e.y > e.hoverY + 0.15) {
              e.y = damp(e.y, e.hoverY, 2.2, dt);
            } else {
              e.y = e.hoverY + Math.sin(e.age * 1.5 + e.seed) * 0.28;
            }
            if (e.age > e.duration) { e.retreat = true; }
          } else {
            e.y += 4.5 * dt;
          }
          if (e.type === 'heavy') {
            e.x = e.baseX + Math.sin(e.age * 0.55 + e.seed) * Math.min(2.2, this.halfW * 0.22);
          } else {
            const amp = Math.min(4.6, Math.max(1.4, (this.halfW - 2.4) * 0.7));
            e.x = e.baseX + Math.sin(e.age * 0.85 + e.seed) * amp;
          }
          e.x = clamp(e.x, -bx, bx);
        } else {
          e.y += e.vy * dt;
          e.x += Math.sin(e.age * 2.2 + e.seed) * 0.5 * dt;
        }

        // firing
        const canFire = !e.retreat && e.y < 9.2 && e.y > -1.5 && p.alive;
        if (canFire) {
          if (e.type === 'scout') {
            e.fireTimer -= dt;
            if (e.fireTimer <= 0) {
              e.fireTimer = rand(1.7, 2.5) / diff;
              this._enemyAimed(e.x, e.y - 0.5, 6.2 * diff, 0, 0.22);
              this.audio.play('enemyShoot');
            }
          } else if (e.type === 'weaver') {
            e.fireTimer -= dt;
            if (e.fireTimer <= 0) {
              e.fireTimer = rand(1.8, 2.4) / diff;
              this._enemyFan(e.x, e.y - 0.4, 5.6 * diff, 3, 0.3, 1, 0.23);
              this.audio.play('enemyShoot');
            }
          } else if (e.type === 'heavy') {
            if (e.y <= e.hoverY + 0.7) {
              e.ringTimer -= dt; e.aimTimer -= dt;
              if (e.ringTimer <= 0) {
                e.ringTimer = 2.7 / diff;
                this._enemyRing(e.x, e.y + 0.1, 4.2 * diff, 12, rand(TAU), 1, 0.26);
                this.audio.play('enemyShoot');
              }
              if (e.aimTimer <= 0) {
                e.aimTimer = 1.35 / diff;
                this._enemyFan(e.x, e.y - 0.8, 6.2 * diff, 3, 0.26, 0, 0.22);
              }
            }
          } else if (e.type === 'elite') {
            if (e.y <= e.hoverY + 0.8 && e.age > 1.0) {
              e.spiralFireT -= dt;
              if (e.spiralFireT <= 0) {
                e.spiralFireT = 0.11;
                e.spiral += 0.23;
                for (const off of [0, Math.PI]) {
                  const a = e.spiral + off;
                  this._addEnemyBullet(e.x, e.y, Math.cos(a) * 4.8 * diff, Math.sin(a) * 4.8 * diff, 0.24, 14, 2);
                }
              }
              e.aimTimer -= dt;
              if (e.aimTimer <= 0) {
                e.aimTimer = 2.4 / diff;
                this._enemyFan(e.x, e.y - 0.6, 6.3 * diff, 5, 0.42, 1, 0.24);
              }
            }
          }
        }

        // body collision with player
        if (p.alive && p.invuln <= 0) {
          const dx = e.x - p.x, dy = e.y - p.y;
          if (dx * dx + dy * dy < (e.r + 0.42) * (e.r + 0.42)) {
            this._damagePlayer(e.type === 'kamikaze' ? 26 : 24);
            this._killEnemy(e, true);
            continue;
          }
        }

        // out of bounds
        if (e.y < -13 || e.y > 14 || e.x < -(this.halfW + 6) || e.x > this.halfW + 6) {
          e.dead = true; this.enemies.splice(i, 1);
        }
      }
    }

    /* ---------------- boss ---------------- */
    _spawnBoss() {
      const s = Math.min(1.05, Math.max(0.55, (this.halfW - 0.6) / 6.0));
      this.boss = {
        x: 0, y: 15.5, targetY: 5.0, scale: s, hp: 9000, maxHp: 9000, phase: 1,
        state: 'entering', age: 0, flash: 0, phaseFlash: 0,
        aimTimer: 1.6, ringTimer: 2.2, spiralAngle: rand(TAU), spiralFireT: 0,
        spiralOn: true, spiralCycleT: 2.2, bigTimer: 4.2, spawnTimer: 6.5, cannonSide: 1,
        deathTimer: 0, boomTimer: 0
      };
      this.waveState = 'boss';
      this.warnFlash = false;
      this._banner('BOSS', '虚空利维坦 · VOID LEVIATHAN', 2.6, true);
      this.audio.play('phase');
      this.shake = Math.max(this.shake, 0.5);
      this.el.bossBar.classList.add('show');
      this.el.bossFill.style.width = '100%';
    }

    _updateBoss(dt) {
      const b = this.boss;
      if (!b) return;
      const p = this.player;
      b.flash = Math.max(0, b.flash - dt * 10);
      b.phaseFlash = Math.max(0, b.phaseFlash - dt * 2.6);
      b.age += dt;

      if (b.state === 'entering') {
        b.y = damp(b.y, b.targetY, 3.2, dt);
        if (Math.abs(b.y - b.targetY) < 0.08) { b.y = b.targetY; b.state = 'active'; b.age = 0; }
        return;
      }
      if (b.state === 'dying') {
        b.x = damp(b.x, 0, 2, dt);
        b.y = damp(b.y, b.targetY - 0.3, 1.5, dt);
        b.deathTimer -= dt;
        b.boomTimer -= dt;
        if (b.boomTimer <= 0) {
          b.boomTimer = rand(0.1, 0.2);
          const ox = rand(-4.5, 4.5) * b.scale, oy = rand(-1.8, 1.8) * b.scale;
          this._explode(b.x + ox, b.y + oy, rand(1.1, 1.8), 1.2, true);
          this.shake = Math.max(this.shake, 0.55);
          this.flash = Math.max(this.flash, 0.16);
          if (Math.random() < 0.5) this.audio.play('explode');
        }
        if (b.deathTimer <= 0) {
          this._explode(b.x, b.y, 3.2, 2.4, true);
          this.flash = 1.0; this.shake = 1.0; this.warpBlur = 1.0;
          this.audio.play('bigExplode');
          this.boss = null;
          this._winGame();
        }
        return;
      }

      // active movement
      const s = b.scale;
      const moveAmp = Math.max(0.8, Math.min(5.2, this.halfW - 5.6 * s - 0.6));
      const spd = 0.55 + (b.phase - 1) * 0.16;
      b.x = Math.sin(b.age * spd + 0.4) * moveAmp;
      b.y = b.targetY + Math.sin(b.age * 0.9) * 0.35;

      // ----- attacks -----
      const ph = b.phase;
      // aimed fan from alternating cannons
      b.aimTimer -= dt;
      if (b.aimTimer <= 0) {
        b.aimTimer = ph === 1 ? 1.6 : ph === 2 ? 1.3 : 1.05;
        b.cannonSide *= -1;
        const ox = b.cannonSide * 3.15 * s, oy = -1.8 * s;
        this._enemyFan(b.x + ox, b.y + oy, 7.2 + ph * 0.35, ph === 1 ? 5 : ph === 2 ? 7 : 9, ph === 1 ? 0.38 : ph === 2 ? 0.5 : 0.62, 0, 0.24);
        this.audio.play('enemyShoot');
      }
      // radial ring burst
      b.ringTimer -= dt;
      if (b.ringTimer <= 0) {
        b.ringTimer = ph === 1 ? 2.7 : ph === 2 ? 2.2 : 1.65;
        this._enemyRing(b.x, b.y - 0.2 * s, 4.3 + ph * 0.3, 10 + ph * 4, rand(TAU), ph >= 3 ? 4 : 1, 0.26);
        this.audio.play('enemyShoot');
      }
      // rotating spiral arms (gated bursts)
      const spiralOnDur = ph === 1 ? 2.1 : ph === 2 ? 2.7 : 3.3;
      const spiralOffDur = ph === 1 ? 1.5 : ph === 2 ? 0.75 : 0.3;
      b.spiralCycleT -= dt;
      if (b.spiralCycleT <= 0) {
        b.spiralOn = !b.spiralOn;
        b.spiralCycleT = b.spiralOn ? spiralOnDur : spiralOffDur;
      }
      if (b.spiralOn) {
        b.spiralFireT -= dt;
        if (b.spiralFireT <= 0) {
          b.spiralFireT = ph >= 3 ? 0.075 : 0.09;
          const arms = ph === 1 ? 2 : ph === 2 ? 3 : 4;
          b.spiralAngle += 0.19 + ph * 0.025;
          const speed = 4.6 + ph * 0.4;
          const pal = ph >= 3 ? 4 : 2;
          for (let k = 0; k < arms; k++) {
            const a = b.spiralAngle + (k * TAU) / arms;
            this._addEnemyBullet(b.x, b.y + 0.1 * s, Math.cos(a) * speed, Math.sin(a) * speed, 0.24, 14, pal);
          }
        }
      }
      // phase 3 big slow orbs
      if (ph >= 3) {
        b.bigTimer -= dt;
        if (b.bigTimer <= 0) {
          b.bigTimer = 2.6;
          this._enemyFan(b.x, b.y - 0.5 * s, 3.4, 5, 0.7, 3, 0.42);
          this.audio.play('enemyShoot');
        }
      }
      // phase 2+ spawns escorts
      if (ph >= 2) {
        b.spawnTimer -= dt;
        if (b.spawnTimer <= 0) {
          b.spawnTimer = ph === 3 ? 5.2 : 6.8;
          const side = Math.random() < 0.5 ? -1 : 1;
          this._spawnEnemy({ type: 'scout', frac: 0, opts: { behavior: 'sweep', side, vy: -2.2, speedX: 5.2 } });
          this._spawnEnemy({ type: 'scout', frac: 0, opts: { behavior: 'sweep', side: -side, vy: -2.2, speedX: 5.2 } });
        }
      }
    }

    _damageBoss(dmg, hx, hy) {
      const b = this.boss;
      if (!b || b.state !== 'active') return;
      b.hp -= dmg;
      b.flash = 0.055;
      if (b.hp <= 0) {
        b.hp = 0;
        this._defeatBoss();
        return;
      }
      const ratio = b.hp / b.maxHp;
      const np = ratio > 0.66 ? 1 : ratio > 0.33 ? 2 : 3;
      if (np > b.phase) {
        b.phase = np;
        b.phaseFlash = 1; b.flash = 1;
        this.flash = Math.max(this.flash, 0.35); this.shake = Math.max(this.shake, 0.8);
        this.caBoost = Math.max(this.caBoost, 0.9); this.warp = 1.0; this.warpBlur = 0.8;
        this._clearEnemyBullets(true);
        this._addFx({ shape: 1, x: b.x, y: b.y, sx: 1.5 * b.scale, sy: 1.5 * b.scale, p1: 0.8, p2: 0.1, cr: 2.6, cg: 0.5, cb: 2.2, ca: 1.4, kr: 3.2, kg: 2.4, kb: 3.0, ka: 0.8, growX: 26, growY: 26, life: 0.7, fade: 1.4 });
        this.audio.play('phase');
        this.warp = 1.0;
        if (np === 2) this._banner('PHASE 2', '火力升级 · 高速螺旋弹幕', 1.9, true);
        else this._banner('PHASE 3', '狂暴形态 · 终极弹幕', 2.0, true);
        this.el.bossPhase.textContent = 'PHASE ' + np;
      }
    }

    _defeatBoss() {
      const b = this.boss;
      if (!b) return;
      b.state = 'dying';
      b.deathTimer = 2.7;
      b.boomTimer = 0.05;
      this._clearEnemyBullets(true);
      this.audio.play('bigExplode');
      this.shake = Math.max(this.shake, 0.9);
      this.flash = Math.max(this.flash, 0.55);
      this.warp = 1.0; this.warpBlur = 0.9;
      for (const e of this.enemies.slice()) { if (!e.dead) this._killEnemy(e, true); }
      this.enemies = [];
      this._banner('CORE BREACH', '母舰核心过载 · 即将解体', 2.4, true);
    }

    _winGame() {
      if (this.state !== 'playing') return;
      const mult = this._mult();
      this.score += 10000;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.state = 'won';
      this.keys = {}; this.touchDrag = null; this.touchTarget = null; this.mouseActive = false;
      this.el.bossBar.classList.remove('show');
      this.el.banner.classList.remove('show', 'warn');
      this.audio.play('victory');
      this._showOverlay('won', this._stats());
    }

    _killEnemy(e, crashed = false) {
      if (!e || e.dead) return;
      e.dead = true;
      const idx = this.enemies.indexOf(e);
      if (idx >= 0) this.enemies.splice(idx, 1);
      this.kills++;
      this.combo = this.comboTimer > 0 ? this.combo + 1 : 1;
      this.comboTimer = 2.7;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      const mult = this._mult();
      const gain = Math.round(e.cfg.score * mult + (crashed ? 30 : 0));
      this.score += gain;
      if (gain >= 50) this._popup('+' + gain, e.x, e.y + 0.4, mult >= 2 ? 'gold' : '');
      const cw = this.el.comboWrap;
      if (this.combo >= 2) {
        cw.classList.remove('pop'); void cw.offsetWidth; cw.classList.add('pop');
        setTimeout(() => cw.classList.remove('pop'), 140);
      }
      const big = e.type === 'heavy' || e.type === 'elite';
      this._explode(e.x, e.y, big ? 1.45 : 1.0, e.r);
      this.audio.play(big ? 'bigExplode' : 'explode');
      this.shake = Math.max(this.shake, big ? 0.55 : 0.18);
      if (big) { this.flash = Math.max(this.flash, 0.18); this.caBoost = Math.max(this.caBoost, 0.3); }
      // drops
      const dropChance = e.cfg.drop + (this.player.weapon < 3 ? 0.04 : 0);
      if (e.cfg.drop >= 1 || Math.random() < dropChance) this._spawnPickup(e.x, e.y);
    }

    _spawnPickup(x, y) {
      let kind;
      const r = Math.random();
      if (this.player.weapon < 4) kind = r < 0.68 ? 'power' : r < 0.9 ? 'shield' : 'bomb';
      else if (this.player.weapon === 4) kind = r < 0.45 ? 'power' : r < 0.8 ? 'shield' : 'bomb';
      else kind = r < 0.35 ? 'shield' : r < 0.72 ? 'bomb' : 'power';
      this.pickups.push({ x, y, kind, age: 0, vy: -1.7, seed: rand(TAU) });
    }

    _updatePickups(dt) {
      const p = this.player;
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const u = this.pickups[i];
        u.age += dt;
        const dx = p.x - u.x, dy = p.y - u.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d < 3.8) {
          const pull = 15 * dt;
          u.x += (dx / d) * pull; u.y += (dy / d) * pull;
        } else {
          u.y += u.vy * dt;
          u.x += Math.sin(u.age * 2.6 + u.seed) * 0.5 * dt;
        }
        if (d < 1.15) {
          this._collectPickup(u);
          this.pickups.splice(i, 1);
          continue;
        }
        if (u.y < -11.5) this.pickups.splice(i, 1);
      }
    }

    _collectPickup(u) {
      const p = this.player;
      const cols = { power: '#9dffcf', shield: '#9fe3ff', bomb: '#ffbd7a' };
      if (u.kind === 'power') {
        if (p.weapon < 5) {
          p.weapon++;
          this._popup('WEAPON LV.' + p.weapon, p.x, p.y + 1.5, 'green big');
          this.audio.play('powerup');
          this.flash = Math.max(this.flash, 0.12);
        } else {
          this.score += 800;
          this._popup('+800', p.x, p.y + 1.5, 'gold big');
          this.audio.play('pickup');
        }
      } else if (u.kind === 'shield') {
        p.hp = Math.min(p.maxHp, p.hp + 30);
        this._popup('HULL +30', p.x, p.y + 1.5, 'big');
        this.audio.play('powerup');
      } else {
        p.bombs = Math.min(5, p.bombs + 1);
        this._popup('BOMB +1', p.x, p.y + 1.5, 'pink big');
        this.audio.play('powerup');
      }
      this._addFx({ shape: 1, x: p.x, y: p.y, sx: 0.6, sy: 0.6, p1: 0.8, p2: 0.1, cr: 0.8, cg: 1.6, cb: 2.4, ca: 1.0, kr: 1.8, kg: 2.4, kb: 3.2, ka: 0.7, growX: 7, growY: 7, life: 0.4, fade: 1.3 });
    }

    /* ---------------- bullets & missiles ---------------- */
    _addEnemyBullet(x, y, vx, vy, r, dmg, pal) {
      this.eBullets.push({ x, y, vx, vy, r, dmg, pal, age: 0, phase: Math.random() * TAU });
    }

    _aimAngle(x, y) {
      const p = this.player;
      return Math.atan2(p.y - y, p.x - x);
    }

    _enemyAimed(x, y, speed, pal, r) {
      const a = this._aimAngle(x, y);
      this._addEnemyBullet(x, y, Math.cos(a) * speed, Math.sin(a) * speed, r, 16, pal);
    }

    _enemyFan(x, y, speed, count, spread, pal, r) {
      const base = this._aimAngle(x, y);
      for (let i = 0; i < count; i++) {
        const a = base + (count === 1 ? 0 : (i / (count - 1) - 0.5) * spread * 2);
        this._addEnemyBullet(x, y, Math.cos(a) * speed, Math.sin(a) * speed, r, 16, pal);
      }
    }

    _enemyRing(x, y, speed, count, offset, pal, r) {
      for (let i = 0; i < count; i++) {
        const a = offset + (i / count) * TAU;
        this._addEnemyBullet(x, y, Math.cos(a) * speed, Math.sin(a) * speed, r, 16, pal);
      }
    }

    _clearEnemyBullets(toSpark) {
      const arr = this.eBullets;
      if (this.qualityPreset === 'low' && arr.length > 90) {
        // keep fx budget bounded on low preset
      }
      for (let i = 0; i < arr.length; i++) {
        const b = arr[i];
        if (i % 2 === 0 && arr.length < 120) {
          this._addFx({ shape: 0, x: b.x, y: b.y, sx: 0.45, sy: 0.45, cr: 1.6, cg: 1.6, cb: 2.4, ca: 0.8, kr: 3, kg: 3, kb: 4, ka: 0.8, life: rand(0.25, 0.5), fade: 1.4, vx: rand(-3, 3), vy: rand(1, 5) });
        }
      }
      arr.length = 0;
    }

    _updatePlayerBullets(dt) {
      const arr = this.pBullets;
      const b = this.boss;
      const s = b ? b.scale : 1;
      for (let i = arr.length - 1; i >= 0; i--) {
        const pb = arr[i];
        pb.x += pb.vx * dt; pb.y += pb.vy * dt; pb.life -= dt;
        if (pb.life <= 0 || pb.y > 12.5 || pb.x < -(this.halfW + 2) || pb.x > this.halfW + 2) { arr.splice(i, 1); continue; }
        let hit = false;
        // boss
        if (b && (b.state === 'active' || b.state === 'entering')) {
          const dx = pb.x - b.x, dy = pb.y - b.y;
          const coreR = 2.65 * s;
          if (dx * dx + dy * dy < coreR * coreR) hit = true;
          if (!hit) {
            for (const sd of [-1, 1]) {
              const px = pb.x - (b.x + sd * 3.15 * s), py = pb.y - (b.y + 0.1 * s);
              const pr = 1.25 * s;
              if (px * px + py * py < pr * pr) { hit = true; break; }
            }
          }
          if (hit) {
            if (b.state === 'active') {
              this._damageBoss(pb.dmg, pb.x, pb.y);
              this._sparkHit(pb.x, pb.y, pb.kind ? [1.2, 2.2, 2.8] : [0.6, 1.8, 3.2]);
              this.audio.play('hit');
            }
            arr.splice(i, 1);
            continue;
          }
        }
        // enemies
        for (let j = 0; j < this.enemies.length; j++) {
          const e = this.enemies[j];
          if (e.dead) continue;
          const dx = pb.x - e.x, dy = pb.y - e.y;
          const rr = e.r + pb.r;
          if (dx * dx + dy * dy < rr * rr) {
            this._damageEnemy(e, pb.dmg, pb.x, pb.y);
            hit = true;
            break;
          }
        }
        if (hit) arr.splice(i, 1);
      }
    }

    _damageEnemy(e, dmg, hx, hy) {
      if (e.dead) return;
      e.hp -= dmg;
      e.flash = 0.12;
      this._sparkHit(hx, hy, [0.4, 1.8, 3.0]);
      this.audio.play('hit');
      if (e.hp <= 0) this._killEnemy(e);
    }

    _sparkHit(x, y, col) {
      const n = this.qualityPreset === 'low' ? 2 : 3;
      for (let k = 0; k < n; k++) {
        const a = rand(TAU), sp = rand(2, 6);
        this._addFx({ shape: 2, x, y, sx: 0.08, sy: rand(0.25, 0.5), rot: rand(TAU), cr: col[0], cg: col[1], cb: col[2], ca: 1.0, kr: 2.6, kg: 3.2, kb: 4.0, ka: 0.9, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp + 2, life: rand(0.14, 0.24), fade: 1.4, drag: 3 });
      }
    }

    _updateMissiles(dt) {
      const arr = this.missiles;
      for (let i = arr.length - 1; i >= 0; i--) {
        const m = arr[i];
        m.life -= dt; m.retarget -= dt; m.trailT -= dt;
        if (m.life <= 0 || m.y > 12.5) { arr.splice(i, 1); continue; }
        // acquire target
        if (!m.target || m.target.dead || m.retarget <= 0) {
          m.retarget = 0.25;
          let best = null, bestD = 1e9;
          for (const e of this.enemies) {
            if (e.dead || e.y < m.y - 1.5) continue;
            const d = Math.hypot(e.x - m.x, e.y - m.y);
            if (d < bestD) { bestD = d; best = e; }
          }
          if (this.boss && (this.boss.state === 'active' || this.boss.state === 'entering')) {
            const d = Math.hypot(this.boss.x - m.x, this.boss.y - m.y);
            if (d < bestD + 2) { best = this.boss; bestD = d; }
          }
          m.target = best;
        }
        const wantSpeed = 21;
        if (m.target) {
          const tx = m.target.x, ty = m.target.y;
          const desired = Math.atan2(-(tx - m.x), ty - m.y); // angle in same convention as rot
          let diff = desired - m.angle;
          while (diff > Math.PI) diff -= TAU;
          while (diff < -Math.PI) diff += TAU;
          const turn = 7.5 * dt;
          m.angle += clamp(diff, -turn, turn);
        } else {
          m.angle = damp(m.angle, 0, 2, dt);
        }
        m.speed = damp(m.speed, wantSpeed, 3, dt);
        m.vx = -Math.sin(m.angle) * m.speed;
        m.vy = Math.cos(m.angle) * m.speed;
        m.x += m.vx * dt; m.y += m.vy * dt;
        if (m.trailT <= 0) {
          m.trailT = 0.035;
          this._addFx({ shape: 0, x: m.x, y: m.y, sx: 0.2, sy: 0.2, cr: 2.2, cg: 1.0, cb: 0.4, ca: 0.7, kr: 3.0, kg: 2.4, kb: 2.0, ka: 0.4, vy: -1.5, life: 0.32, fade: 1.5 });
        }
        // collision
        let hit = null;
        if (this.boss && (this.boss.state === 'active' || this.boss.state === 'entering')) {
          const bs = this.boss.scale;
          if (Math.hypot(m.x - this.boss.x, m.y - this.boss.y) < 3.0 * bs + 0.3) hit = this.boss;
        }
        if (!hit) {
          for (const e of this.enemies) {
            if (e.dead) continue;
            if (Math.hypot(m.x - e.x, m.y - e.y) < e.r + 0.35) { hit = e; break; }
          }
        }
        if (hit) {
          this._missileBoom(m.x, m.y);
          arr.splice(i, 1);
        }
      }
    }

    _missileBoom(x, y) {
      const radius = 2.2;
      // compact burst: full-size explosions every 0.4s would stack into a white bloom blob on the boss
      this._explode(x, y, 0.58, 0.5);
      this.audio.play('explode');
      this.shake = Math.max(this.shake, 0.2);
      if (this.boss && this.boss.state === 'active' && Math.hypot(x - this.boss.x, y - this.boss.y) < radius + 2.8 * this.boss.scale) {
        this._damageBoss(36, x, y);
      }
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (e.dead) continue;
        if (Math.hypot(e.x - x, e.y - y) < radius + e.r) this._damageEnemy(e, 30, e.x, e.y);
      }
    }

    _updateEnemyBullets(dt) {
      const p = this.player;
      const arr = this.eBullets;
      for (let i = arr.length - 1; i >= 0; i--) {
        const b = arr[i];
        b.x += b.vx * dt; b.y += b.vy * dt; b.age += dt;
        if (b.y < -11.5 || b.y > 12.5 || b.x < -(this.halfW + 2.5) || b.x > this.halfW + 2.5) { arr.splice(i, 1); continue; }
        if (p.alive && p.invuln <= 0) {
          const dx = b.x - p.x, dy = b.y - p.y;
          const rr = b.r + 0.3;
          if (dx * dx + dy * dy < rr * rr) {
            arr.splice(i, 1);
            this._damagePlayer(b.dmg);
            continue;
          }
        }
      }
      // boss body ramming hazard
      const bs = this.boss;
      if (bs && bs.state === 'active' && p.alive && p.invuln <= 0) {
        if (Math.hypot(p.x - bs.x, p.y - bs.y) < 2.2 * bs.scale) this._damagePlayer(22);
      }
    }

    _damagePlayer(dmg) {
      const p = this.player;
      if (!p.alive || p.invuln > 0 || this.state !== 'playing') return;
      p.hp = Math.max(0, p.hp - dmg);
      p.invuln = 1.7; p.hitFlash = 1;
      this.damageFlash = 1;
      this.shake = Math.max(this.shake, 0.8);
      this.flash = Math.max(this.flash, 0.22);
      this.caBoost = Math.max(this.caBoost, 0.55);
      this.combo = 0; this.comboTimer = 0;
      this.audio.play('hitPlayer');
      this._popup('-' + dmg, p.x, p.y + 1.3, 'pink');
      this._addFx({ shape: 1, x: p.x, y: p.y, sx: 0.5, sy: 0.5, p1: 0.8, p2: 0.1, cr: 2.2, cg: 0.5, cb: 0.8, ca: 1.2, kr: 3.4, kg: 1.8, kb: 2.0, ka: 0.8, growX: 11, growY: 11, life: 0.4, fade: 1.4 });
      if (p.hp <= 0) this._playerDie();
    }

    _playerDie() {
      const p = this.player;
      p.alive = false;
      this.state = 'dead';
      this._explode(p.x, p.y, 2.2, 1.4);
      this.flash = 1.0; this.shake = 1.0; this.warpBlur = 1.0; this.caBoost = 0.9;
      this.audio.play('bigExplode');
      this.audio.play('gameover');
      this.el.bossBar.classList.remove('show');
      this.el.banner.classList.remove('show', 'warn');
      this.keys = {}; this.touchDrag = null; this.touchTarget = null; this.mouseActive = false;
      this._showOverlay('dead', this._stats());
    }

    _useBomb() {
      const p = this.player;
      if (this.state !== 'playing' || !p.alive || p.bombs <= 0) return;
      p.bombs--;
      p.invuln = Math.max(p.invuln, 1.5);
      this.flash = 0.95; this.warp = 1.0; this.warpBlur = 1.0; this.shake = 1.0; this.caBoost = 0.8;
      this.audio.play('bomb');
      this._popup('BOMB!', p.x, p.y + 1.6, 'pink big');
      // big shockwave rings
      for (let k = 0; k < 3; k++) {
        this._addFx({ shape: 1, x: p.x, y: p.y, sx: 1.0 + k * 0.4, sy: 1.0 + k * 0.4, p1: 0.8, p2: 0.09, cr: k === 1 ? 2.8 : 0.6, cg: 1.2, cb: k === 1 ? 1.8 : 2.8, ca: 1.4, kr: 3.2, kg: 2.6, kb: 4.0, ka: 0.8, growX: 30 + k * 6, growY: 30 + k * 6, life: 0.7, fade: 1.2 });
      }
      // convert bullets to sparkles
      let cleared = this.eBullets.length;
      this._clearEnemyBullets(true);
      if (cleared) this.score += cleared * 5;
      // damage everything
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (!e.dead) { e.flash = 0.2; this._damageEnemy(e, 160, e.x, e.y); }
      }
      if (this.boss && this.boss.state === 'active') {
        this._damageBoss(430, this.boss.x, this.boss.y);
        this.boss.flash = 0.4;
      }
      this.lastExplosion = { x: p.x, y: p.y, age: 0, power: 2.5 };
    }

    /* ---------------- FX helpers ---------------- */
    _addFx(o) {
      if (this.fxList.length > 900) return;
      const life = o.life || 0.4;
      const cr = o.cr !== undefined ? o.cr : 1, cg = o.cg !== undefined ? o.cg : 1, cb = o.cb !== undefined ? o.cb : 1;
      this.fxList.push({
        shape: o.shape || 0, x: o.x, y: o.y, z: o.z || 0,
        sx: o.sx !== undefined ? o.sx : 0.4, sy: o.sy !== undefined ? o.sy : (o.sx !== undefined ? o.sx : 0.4),
        rot: o.rot || 0, p1: o.p1 !== undefined ? o.p1 : 0, p2: o.p2 !== undefined ? o.p2 : 0,
        cr, cg, cb, ca: o.ca !== undefined ? o.ca : 1,
        kr: o.kr !== undefined ? o.kr : cr, kg: o.kg !== undefined ? o.kg : cg, kb: o.kb !== undefined ? o.kb : cb,
        ka: o.ka !== undefined ? o.ka : 0,
        vx: o.vx || 0, vy: o.vy || 0, vr: o.vr || 0,
        growX: o.growX || 0, growY: o.growY || 0,
        life, maxLife: life, fade: o.fade !== undefined ? o.fade : 1.3, drag: o.drag || 0
      });
    }

    _updateFx(dt) {
      const arr = this.fxList;
      for (let i = arr.length - 1; i >= 0; i--) {
        const f = arr[i];
        f.life -= dt;
        if (f.life <= 0) { arr.splice(i, 1); continue; }
        f.x += f.vx * dt; f.y += f.vy * dt; f.rot += f.vr * dt;
        f.sx += f.growX * dt; f.sy += f.growY * dt;
        if (f.drag) { const k = Math.exp(-f.drag * dt); f.vx *= k; f.vy *= k; }
      }
      for (let i = this.popups.length - 1; i >= 0; i--) {
        const p = this.popups[i];
        p.life -= dt;
        const k = 1 - p.life / p.maxLife;
        p.el.style.transform = `translate(-50%, calc(-50% - ${(k * 46).toFixed(1)}px)) scale(${(1 + Math.max(0, 0.25 - k) * 2).toFixed(2)})`;
        p.el.style.opacity = String(clamp(1 - Math.max(0, (k - 0.55) / 0.45), 0, 1));
      }
    }

    _updatePopups(dt) {
      for (let i = this.popups.length - 1; i >= 0; i--) {
        const p = this.popups[i];
        if (p.life <= 0) { if (p.el.parentNode) p.el.parentNode.removeChild(p.el); this.popups.splice(i, 1); }
      }
    }

    _explode(x, y, power = 1, r = 0.5, bossStyle = false) {
      const qm = this.quality.explMul;
      this.lastExplosion = { x, y, age: 0, power };
      const fireCol = bossStyle ? [3.0, 0.55, 2.2] : [3.0, 1.05, 0.28];
      const coreCol = bossStyle ? [4.8, 3.0, 4.2] : [4.8, 3.9, 2.0];
      // fireball puffs
      const nFire = Math.max(2, Math.round((3 + power * 2) * qm));
      for (let i = 0; i < nFire; i++) {
        const a = rand(TAU), d = rand(0, 0.6 * power) * r;
        const sz = rand(0.5, 0.95) * power * (1 + r * 0.35);
        this._addFx({
          shape: 0, x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, sx: sz, sy: sz,
          cr: fireCol[0], cg: fireCol[1], cb: fireCol[2], ca: 0.92,
          kr: coreCol[0], kg: coreCol[1], kb: coreCol[2], ka: 0.95,
          vx: Math.cos(a) * rand(0.6, 2.6), vy: Math.sin(a) * rand(0.6, 2.6) + 0.6,
          growX: sz * rand(0.4, 1.0), growY: sz * rand(0.4, 1.0),
          life: rand(0.32, 0.58), fade: 1.25, drag: 1.8
        });
      }
      // sparks
      const nSpark = Math.max(4, Math.round((8 + power * 8) * qm));
      for (let i = 0; i < nSpark; i++) {
        const a = rand(TAU), sp = rand(4, 13) * (0.7 + power * 0.3);
        this._addFx({
          shape: 2, x, y, sx: rand(0.06, 0.11), sy: rand(0.3, 0.75) * (0.8 + power * 0.25), rot: rand(TAU),
          cr: bossStyle ? 2.4 : 3.0, cg: bossStyle ? 1.2 : 1.9, cb: bossStyle ? 2.4 : 0.8, ca: 1.2,
          kr: 4.4, kg: 3.8, kb: 3.0, ka: 1.0,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp + 1.2, life: rand(0.35, 0.85), fade: 1.3, drag: 2.2
        });
      }
      // shockwave ring
      this._addFx({
        shape: 1, x, y, sx: r * 1.2 + 0.4, sy: r * 1.2 + 0.4, p1: 0.8, p2: 0.1,
        cr: bossStyle ? 2.6 : 2.4, cg: bossStyle ? 0.8 : 1.5, cb: bossStyle ? 2.6 : 1.0, ca: 1.3,
        kr: 3.4, kg: 3.0, kb: 3.2, ka: 0.8,
        growX: 10 * power, growY: 10 * power, life: 0.38 + power * 0.1, fade: 1.5
      });
      // central flash star
      this._addFx({ shape: 4, x, y, sx: 0.9 * power + 0.3, sy: 0.9 * power + 0.3, rot: rand(TAU), cr: coreCol[0], cg: coreCol[1], cb: coreCol[2], ca: 0.9, kr: 5.0, kg: 4.5, kb: 4.0, ka: 0.9, life: 0.15, fade: 1.6, growX: 3.5, growY: 3.5 });
    }

    /* ============================================================
     * Render pipeline
     * ============================================================ */
    _fullscreen() {
      const gl = this.gl;
      gl.bindVertexArray(this.emptyVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    _render() {
      const gl = this.gl;
      const T = this.targets;
      if (!T) return;
      const w = this.renderW, h = this.renderH;
      const time = this.time;

      // view-projection (orthographic world mapping with screen shake)
      const sh = this.shake;
      const shX = (Math.random() * 2 - 1) * sh * 0.28;
      const shY = (Math.random() * 2 - 1) * sh * 0.28;
      const viewProj = m4.ortho(-this.halfW + shX, this.halfW + shX, -HALF_H + shY, HALF_H + shY, -100, 100);

      /* ---------- 1. Scene (HDR) ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fbo);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.clearColor(0, 0, 0, 1);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      // background
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      const bgP = this.prog.background.use();
      bgP.f('uTime', time);
      bgP.f('uAspect', this.aspect);
      bgP.f('uWarp', this.state === 'playing' ? this.warp : (0.15 + 0.08 * Math.sin(time * 0.5)));
      bgP.f('uScroll', this.scroll);
      this._fullscreen();

      /* ---------- 2. 3D ships (depth tested) ---------- */
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
      const shipP = this.prog.ship.use();
      shipP.m4('uViewProj', viewProj);
      // explosion light
      const le = this.lastExplosion;
      const lf = le.age < 0.65 ? Math.pow(Math.max(0, 1 - le.age / 0.65), 2) * (le.power || 1) : 0;
      shipP.v3('uFlashPos', lf > 0.01 ? le.x : 0, lf > 0.01 ? le.y : 0, 2.0);
      shipP.v3('uFlashColor', 1.8 * lf, 1.1 * lf, 0.55 * lf);
      const drawShip = (mesh, matrix, tint, emissiveBoost, flash) => {
        shipP.m4('uModel', matrix);
        const nm = m4.normalMat3(matrix);
        // normalize columns for safety (uniform scale ok)
        shipP.m4('uNormalMat', nm.length === 16 ? nm : nm);
        shipP.v3('uTint', tint[0], tint[1], tint[2]);
        shipP.f('uEmissiveBoost', emissiveBoost);
        shipP.f('uFlash', flash);
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
      };
      // ship shader expects mat3 uniform: load via loc
      const setNormal3 = (shipP, mat) => {
        const nm = m4.normalMat3(mat);
        const l = shipP.loc('uNormalMat');
        if (l) gl.uniformMatrix3fv(l, false, nm);
      };
      const drawShip2 = (mesh, matrix, tint, emissiveBoost, flash) => {
        shipP.m4('uModel', matrix);
        setNormal3(shipP, matrix);
        shipP.v3('uTint', tint[0], tint[1], tint[2]);
        shipP.f('uEmissiveBoost', emissiveBoost);
        shipP.f('uFlash', flash);
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
      };

      const st = this.state;
      const p = this.player;
      const WHITE = [1, 1, 1];
      // pickups
      for (const u of this.pickups) {
        const m = m4.compose(u.x, u.y, 0, 0, time * 3 + u.seed, 0, 0.9, 0.9, 0.9);
        drawShip2(this.meshes[u.kind], m, WHITE, 1.9 + 0.5 * Math.sin(time * 6 + u.seed), 0);
      }
      // enemies
      for (const e of this.enemies) {
        if (e.dead) continue;
        const rotZ = e.type === 'weaver' ? Math.cos(e.age * 2.2 + e.seed) * 0.22 :
          e.type === 'elite' ? Math.sin(e.age * 1.2 + e.seed) * 0.14 :
          e.type === 'scout' ? Math.sin(e.age * 3 + e.seed) * 0.12 :
          e.type === 'kamikaze' ? Math.sin(e.age * 6 + e.seed) * 0.1 : Math.sin(e.age * 1.4 + e.seed) * 0.05;
        const rotY = Math.sin(e.age * 1.6 + e.seed) * 0.16;
        const m = m4.compose(e.x, e.y, 0, 0, rotY, rotZ, e.scale, e.scale, e.scale);
        const tint = e.type === 'elite' ? [1.0, 0.94, 0.85] : e.type === 'kamikaze' ? [0.92, 0.86, 0.9] : WHITE;
        const eb = 1.35 + 0.35 * Math.sin(time * 3.4 + e.seed);
        drawShip2(this.meshes[e.cfg.mesh], m, tint, eb, Math.min(1, e.flash * 6));
      }
      // boss
      const b = this.boss;
      if (b) {
        const s = b.scale;
        const bob = Math.sin(time * 1.2) * 0.18;
        const rotY = Math.sin(time * 0.7) * 0.12 + (b.state === 'dying' ? Math.sin(time * 33) * 0.05 : 0);
        const rotZ = Math.sin(time * 0.9) * 0.045 + (b.state === 'dying' ? Math.sin(time * 27) * 0.03 : 0);
        const rotX = Math.sin(time * 1.1) * 0.06;
        const m = m4.compose(b.x, b.y + bob, 0, rotX, rotY, rotZ, s, s, s);
        const ph = b.phase;
        const tint = [1, 1, 1];
        const eb = 1.02 + (ph - 1) * 0.18 + 0.16 * Math.sin(time * 5) + (b.state === 'dying' ? 0.8 + Math.sin(time * 30) * 0.5 : 0);
        drawShip2(this.meshes.boss, m, tint, eb, Math.min(0.55, b.phaseFlash * 0.6 + b.flash * 1.8));
      }
      // player (not drawn while dead)
      let playerView = null;
      if (st === 'menu') {
        const bob = Math.sin(time * 0.9) * 0.32;
        const roll = Math.sin(time * 0.62) * 0.14;
        const tilt = Math.sin(time * 0.5 + 1.0) * 0.05;
        playerView = { x: 0, y: -5.4 + bob, roll, tilt, scale: 1.16 };
      } else if (p.alive) {
        playerView = { x: p.x, y: p.y, roll: p.roll, tilt: p.tilt, scale: 1.0 };
      }
      if (playerView) {
        const pv = playerView;
        const m = m4.compose(pv.x, pv.y, 0, pv.tilt, 0, pv.roll, pv.scale, pv.scale, pv.scale);
        let flash = p.hitFlash * 0.55;
        if (st === 'playing' && p.invuln > 0 && Math.sin(time * 40) > 0) flash += 0.2;
        drawShip2(this.meshes.player, m, WHITE, 1.5 + 0.25 * Math.sin(time * 6), Math.min(1, flash));
      }

      /* ---------- 3. Additive FX ---------- */
      this._buildFxInstances(playerView);
      if (this.fxCount > 0) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        const fxP = this.prog.fx.use();
        fxP.m4('uViewProj', viewProj);
        gl.bindVertexArray(this.fxVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.fxInstBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.fxData.subarray(0, this.fxCount * FX_STRIDE));
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, this.fxCount);
        gl.disable(gl.BLEND);
      }
      gl.depthMask(true);

      /* ---------- 4. Bloom / glow chain ---------- */
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.disable(gl.BLEND);

      const full = () => this._fullscreen();
      // bright pass → half-res
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.bright.fbo);
      gl.viewport(0, 0, T.hw, T.hh);
      let pr = this.prog.bright.use();
      pr.bindTexAt(0, 'uTex', T.scene.tex);
      pr.v2('uTexel', 1 / w, 1 / h);
      pr.f('uThreshold', 1.05); pr.f('uKnee', 0.6);
      full();

      const blurPass = (src, dst, dx, dy, sw, shh) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.viewport(0, 0, dst.w, dst.h);
        const bp = this.prog.blur.use();
        bp.bindTexAt(0, 'uTex', src.tex);
        bp.v2('uDirection', dx / sw, dy / shh);
        full();
      };
      const downPass = (src, dst, sw, shh) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.viewport(0, 0, dst.w, dst.h);
        const dp = this.prog.downsample.use();
        dp.bindTexAt(0, 'uTex', src.tex);
        dp.v2('uTexel', 1 / sw, 1 / shh);
        full();
      };
      // half bloom: H then V
      blurPass(T.bright, T.half, 1, 0, T.hw, T.hh);
      blurPass(T.half, T.halfB, 0, 1, T.hw, T.hh);
      // quarter bloom
      downPass(T.halfB, T.quarter, T.hw, T.hh);
      blurPass(T.quarter, T.quarterB, 1, 0, T.qw, T.qh);
      blurPass(T.quarterB, T.quarter, 0, 1, T.qw, T.qh);
      // eighth bloom
      downPass(T.quarter, T.eighth, T.qw, T.qh);
      blurPass(T.eighth, T.eighthB, 1, 0, T.ew, T.eh);
      blurPass(T.eighthB, T.eighth, 0, 1, T.ew, T.eh);
      // anamorphic horizontal streak from bright
      blurPass(T.bright, T.streak, 4.5, 0, T.hw, T.hh);
      blurPass(T.streak, T.streakB, 9.0, 0, T.hw, T.hh);

      /* ---------- 5. Composite + tonemap → LDR ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.ldr.fbo);
      gl.viewport(0, 0, w, h);
      const cP = this.prog.composite.use();
      cP.bindTexAt(0, 'uScene', T.scene.tex);
      cP.bindTexAt(1, 'uBloomA', T.halfB.tex);
      cP.bindTexAt(2, 'uBloomB', T.quarter.tex);
      cP.bindTexAt(3, 'uBloomC', T.eighth.tex);
      cP.bindTexAt(4, 'uStreak', T.streakB.tex);
      cP.f('uTime', time);
      cP.f('uExposure', 1.0);
      cP.f('uCA', 0.0022 + this.caBoost * 0.010 + (this.boss ? (this.boss.phase - 1) * 0.0025 : 0));
      cP.f('uFlash', clamp(this.flash, 0, 1.2));
      cP.f('uBloomStrength', this.quality.bloom);
      cP.f('uWarpBlur', this.warpBlur);
      full();

      /* ---------- 6. FXAA → canvas ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      const fP = this.prog.fxaa.use();
      fP.bindTexAt(0, 'uTex', T.ldr.tex);
      fP.v2('uTexel', 1 / w, 1 / h);
      full();
      gl.bindVertexArray(null);
    }

    /* build all additive instances: persistent fxList + dynamic entities */
    _buildFxInstances(playerView) {
      const data = this.fxData;
      const max = MAX_FX;
      let n = 0;
      const push = (shape, x, y, z, sx, sy, rot, p1, p2, cr, cg, cb, ca, kr, kg, kb, ka) => {
        if (n >= max) return;
        const o = n * FX_STRIDE;
        data[o] = x; data[o + 1] = y; data[o + 2] = z;
        data[o + 3] = sx; data[o + 4] = sy;
        data[o + 5] = rot; data[o + 6] = shape; data[o + 7] = p1; data[o + 8] = p2;
        data[o + 9] = cr; data[o + 10] = cg; data[o + 11] = cb; data[o + 12] = ca;
        data[o + 13] = kr; data[o + 14] = kg; data[o + 15] = kb; data[o + 16] = ka;
        n++;
      };
      const time = this.time, st = this.state;

      // 1) transient fx list
      for (const f of this.fxList) {
        const k = clamp(f.life / f.maxLife, 0, 1);
        const a = Math.pow(k, f.fade);
        push(f.shape, f.x, f.y, f.z, f.sx, f.sy, f.rot, f.p1, f.p2, f.cr, f.cg, f.cb, f.ca * a, f.kr, f.kg, f.kb, f.ka * a);
      }

      // 2) player engines / shield / wing lights
      if (playerView) {
        const pv = playerView;
        const sc = pv.scale;
        const cs = Math.cos(pv.roll), sn = Math.sin(pv.roll);
        const flick = 0.9 + 0.18 * Math.sin(time * 27) + 0.08 * Math.sin(time * 43 + 1.3);
        for (const sd of [-1, 1]) {
          const lx = sd * 0.38 * sc, ly = -1.42 * sc;
          const nx = pv.x + lx * cs - ly * sn;
          const ny = pv.y + lx * sn + ly * cs;
          const flen = 1.02 * flick * sc;
          push(3, nx, ny - flen, 0, 0.22 * sc, flen, pv.roll, 0, 0, 0.08, 0.5, 1.5, 0.85, 1.1, 2.5, 4.2, 1.35);
          push(0, nx, ny, 0, 0.3 * sc, 0.3 * sc, 0, 0, 0, 0.25, 0.9, 2.2, 0.8, 1.6, 2.8, 4.0, 0.8);
        }
        // wingtip sparkles
        for (const sd of [-1, 1]) {
          const lx = sd * 1.92 * sc, ly = -0.16 * sc;
          const wx = pv.x + lx * cs - ly * sn;
          const wy = pv.y + lx * sn + ly * cs;
          push(4, wx, wy, 0, 0.2 * sc, 0.2 * sc, time * 1.3 * sd, 0, 0, 1.2, 0.5, 0.2, 0.55, 2.4, 1.8, 1.2, 0.55);
        }
        // cyan shield when invulnerable
        const p = this.player;
        if (st === 'playing' && p.invuln > 0) {
          const pulse = 0.6 + 0.4 * Math.sin(time * 16);
          push(1, pv.x, pv.y, 0, 1.72 * (0.95 + 0.05 * pulse), 1.72 * (0.95 + 0.05 * pulse), 0, 0.8, 0.06, 0.2, 1.0, 2.4, 0.42 * pulse, 0.7, 1.9, 3.4, 0.32 * pulse);
        }
      }

      // 3) pickups aura
      for (const u of this.pickups) {
        const pal = u.kind === 'power' ? [0.25, 2.2, 1.0, 0.7, 2.6, 2.0] :
          u.kind === 'shield' ? [0.25, 1.1, 2.6, 0.7, 1.8, 3.0] : [2.6, 1.1, 0.25, 3.0, 2.0, 0.7];
        const pul = 0.85 + 0.15 * Math.sin(time * 6 + u.seed);
        push(0, u.x, u.y, 0, 1.05 * pul, 1.05 * pul, 0, 0, 0, pal[0], pal[1], pal[2], 0.75, pal[3], pal[4], pal[5], 0.6);
        push(1, u.x, u.y, 0, 0.86 * pul, 0.86 * pul, 0, 0.8, 0.09, pal[0], pal[1], pal[2], 0.8, pal[3], pal[4], pal[5], 0.5);
        push(4, u.x, u.y, 0, 0.62 * pul, 0.62 * pul, time * 2.2 + u.seed, 0, 0, pal[3], pal[4], pal[5], 0.5, 3.0, 3.0, 3.4, 0.7);
      }

      // 4) enemy engine glows
      for (const e of this.enemies) {
        if (e.dead) continue;
        const pal = e.type === 'weaver' ? [2.0, 0.45, 1.6, 2.8, 1.6, 2.8] :
          e.type === 'heavy' ? [2.4, 1.0, 0.25, 3.2, 2.4, 1.2] :
          e.type === 'elite' ? [1.6, 0.7, 2.8, 2.4, 2.0, 3.4] :
          e.type === 'kamikaze' ? [2.8, 0.35, 0.25, 3.4, 1.6, 1.2] : [2.2, 0.65, 0.2, 3.4, 2.4, 1.4];
        const pulse = 0.85 + 0.2 * Math.sin(time * 14 + e.seed);
        const oy = (e.type === 'heavy' || e.type === 'elite') ? 0.95 : 0.85;
        push(0, e.x, e.y + oy * e.scale, 0, 0.34 * e.scale, 0.34 * e.scale, 0, 0, 0, pal[0], pal[1], pal[2], 0.7 * pulse, pal[3], pal[4], pal[5], 0.55 * pulse);
        if (e.type === 'kamikaze') {
          const fl = 0.9 + 0.3 * Math.sin(time * 30 + e.seed);
          push(3, e.x, e.y + 0.75 * e.scale + fl, 0, 0.2, fl, 0, 0, 0, 2.4, 0.35, 0.25, 0.85, 3.4, 2.0, 1.6, 0.95);
        }
      }

      // 5) boss fx
      const b = this.boss;
      if (b) {
        const s = b.scale, ph = b.phase;
        const pulse = 0.8 + 0.25 * Math.sin(time * 7);
        const coreCol = ph === 1 ? [2.8, 0.35, 1.9] : ph === 2 ? [3.0, 0.5, 1.2] : [3.4, 0.6, 0.5];
        const coreCol2 = ph === 1 ? [4.8, 2.2, 4.0] : ph === 2 ? [5.0, 3.0, 2.4] : [5.2, 3.4, 1.6];
        const dyingFlick = b.state === 'dying' ? (0.6 + 0.6 * Math.abs(Math.sin(time * 26))) : 1;
        push(0, b.x, b.y + 0.05 * s, 0, 1.5 * s, 1.5 * s, 0, 0, 0, coreCol[0], coreCol[1], coreCol[2], 0.52 * pulse * dyingFlick, coreCol2[0], coreCol2[1], coreCol2[2], 0.55 * pulse * dyingFlick);
        // rotating orbital rings (gyroscope style)
        const r1 = 0.8 + 0.04 * Math.sin(time * 3);
        push(1, b.x, b.y + 0.05 * s, 0, 2.35 * s * r1, 0.95 * s * r1, time * 0.7, 0.8, 0.05, 2.6, 0.4, 2.0, 0.40 * dyingFlick, 4.4, 2.6, 4.0, 0.24 * dyingFlick);
        push(1, b.x, b.y + 0.05 * s, 0, 1.95 * s, 1.15 * s, -time * 0.95 + 0.7, 0.8, 0.045, 0.4, 1.5, 2.8, 0.36 * dyingFlick, 1.8, 2.8, 4.0, 0.22 * dyingFlick);
        for (const sd of [-1, 1]) {
          const ex = b.x + sd * 3.15 * s, ey = b.y + 0.1 * s;
          push(0, ex, ey, 0, 0.52 * s, 0.52 * s, 0, 0, 0, 2.2, 0.7, 0.3, 0.42, 3.4, 2.2, 1.6, 0.34);
          const enX = b.x + sd * 2.0 * s, enY = b.y + 1.62 * s;
          const fl = (1.1 + 0.3 * Math.sin(time * 24 + sd)) * s;
          push(3, enX, enY + fl, 0, 0.42 * s, fl, 0, 0, 0, 2.6, 0.6, 0.35, 0.8, 4.2, 2.4, 1.8, 0.95);
          push(3, b.x + sd * 0.85 * s, b.y + 1.55 * s + fl * 0.8, 0, 0.32 * s, fl * 0.8, 0, 0, 0, 2.6, 0.4, 2.0, 0.75, 4.2, 2.2, 3.8, 0.9);
        }
      }

      // 6) player bullets
      for (const pb of this.pBullets) {
        const rot = Math.atan2(-pb.vx, pb.vy);
        if (pb.kind) {
          push(2, pb.x, pb.y, 0, 0.105, 0.78, rot, 0, 0, 0.10, 1.1, 1.8, 0.9, 1.5, 2.8, 3.4, 1.6);
        } else {
          push(2, pb.x, pb.y, 0, 0.058, 0.62, rot, 0, 0, 0.06, 0.65, 2.4, 0.85, 1.4, 2.6, 4.2, 1.6);
        }
      }

      // 7) homing missiles
      for (const m of this.missiles) {
        const rot = Math.atan2(-m.vx, m.vy);
        push(2, m.x, m.y, 0, 0.19, 0.5, rot, 0, 0, 2.4, 0.9, 0.3, 0.95, 4.2, 3.2, 2.2, 1.5);
        push(0, m.x, m.y, 0, 0.42, 0.42, 0, 0, 0, 2.6, 0.9, 0.3, 0.8, 4.2, 3.4, 2.4, 0.8);
      }

      // 8) enemy bullets
      for (const eb of this.eBullets) {
        const pal = BULLET_PALS[eb.pal] || BULLET_PALS[0];
        const big = eb.r > 0.36;
        const sz = eb.r * (big ? 2.55 : 2.2) * (0.96 + 0.06 * Math.sin(time * 18 + eb.phase));
        push(0, eb.x, eb.y, 0, sz, sz, 0, 0, 0, pal.c[0], pal.c[1], pal.c[2], pal.ca * 0.86, pal.k[0], pal.k[1], pal.k[2], pal.ka * 0.82);
      }

      this.fxCount = n;
    }

    /* ============================================================
     * HUD
     * ============================================================ */
    _updateHud(force) {
      const el = this.el, p = this.player, c = this._hudCache;
      const st = this.state;

      const scoreStr = String(this.score);
      if (force || c.score !== scoreStr) { c.score = scoreStr; el.scoreVal.textContent = scoreStr; }

      const mult = this._mult();
      const comboStr = '×' + mult.toFixed(1);
      const comboCnt = this.combo + ' COMBO';
      if (force || c.combo !== comboStr) { c.combo = comboStr; el.comboVal.textContent = comboStr; }
      if (force || c.comboCnt !== comboCnt) { c.comboCnt = comboCnt; el.comboCount.textContent = comboCnt; }
      const comboActive = this.combo >= 2;
      if (c.comboActive !== comboActive) { c.comboActive = comboActive; el.comboWrap.classList.toggle('active', comboActive); }

      // wave tag
      let waveStr;
      if (this.boss || this.waveState === 'boss' || this.waveState === 'bossWarning') waveStr = 'BOSS STAGE · 最终决战';
      else if (this.waveState === 'intro') waveStr = 'STANDBY';
      else waveStr = `WAVE ${Math.min(this.waveIndex + 1, this.waves.length)} / ${this.waves.length}`;
      if (force || c.waveStr !== waveStr) { c.waveStr = waveStr; el.waveTag.textContent = waveStr; }

      // boss bar
      const b = this.boss;
      const bossShow = !!b;
      if (c.bossShow !== bossShow) { c.bossShow = bossShow; el.bossBar.classList.toggle('show', bossShow); }
      if (b) {
        const wPct = (Math.max(0, b.hp) / b.maxHp * 100).toFixed(1) + '%';
        if (c.bossPct !== wPct) { c.bossPct = wPct; el.bossFill.style.width = wPct; }
        const phStr = 'PHASE ' + b.phase;
        if (c.bossPhase !== phStr) { c.bossPhase = phStr; el.bossPhase.textContent = phStr; }
      }

      // hull
      const hp = Math.max(0, Math.ceil(p.hp));
      if (force || c.hp !== hp) {
        c.hp = hp;
        el.hpFill.style.width = clamp(hp, 0, 100) + '%';
        el.hpNum.textContent = String(hp);
      }
      const low = p.hp < 30;
      if (c.low !== low) { c.low = low; el.hud.classList.toggle('hud-low', low); }

      // weapon pips
      if (force || c.weapon !== p.weapon) {
        c.weapon = p.weapon;
        const pips = el.weaponPips.children;
        for (let i = 0; i < pips.length; i++) pips[i].classList.toggle('on', i < p.weapon);
        el.weaponLv.textContent = 'LV.' + p.weapon;
      }

      // bombs
      if (force || c.bombs !== p.bombs) {
        c.bombs = p.bombs;
        el.bombNum.textContent = String(p.bombs);
        if (el.bombNumTouch) el.bombNumTouch.textContent = String(p.bombs);
        el.btnBomb.classList.toggle('off', p.bombs <= 0);
      }

      // vignettes
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 6);
      const lowVig = st === 'playing' && p.hp < 32 ? (1 - p.hp / 32) * 0.35 * (0.6 + 0.4 * pulse) : 0;
      const vig = clamp(this.damageFlash * 0.8 + lowVig, 0, 1);
      if (force || Math.abs((c.vig || 0) - vig) > 0.01) {
        c.vig = vig;
        el.damageVignette.style.opacity = vig.toFixed(2);
      }
      const warn = st === 'playing' && (this.waveState === 'bossWarning' || (b && b.phase >= 3 && b.state === 'active'));
      if (c.warn !== warn) { c.warn = warn; el.warnVignette.classList.toggle('show', !!warn); if (!warn) el.warnVignette.style.opacity = '0'; }
    }

    /* ============================================================
     * Debug / automation helpers
     * ============================================================ */
    debugStart() { this.audio.init(); this._startGame(); }
    debugAdvance(seconds, dt = 0.05) {
      const steps = Math.min(4000, Math.round(seconds / dt));
      for (let i = 0; i < steps; i++) {
        this.time += dt; this.scroll += dt;
        if (this.state === 'playing') this._update(dt);
        else if (this.state !== 'paused') this._updateAfter(dt);
      }
    }
    debugBoss() {
      this.waves = [];
      this.waveState = 'boss';
      this.enemies = [];
      this._spawnBoss();
      this.boss.y = this.boss.targetY;
      this.boss.state = 'active';
      this.boss.age = 0;
      this.el.bossBar.classList.add('show');
      this.el.bossFill.style.width = '100%';
      this.lastExplosion = { x: 0, y: 0, age: 99, power: 0 };
    }
    debugSetWeapon(lv) { this.player.weapon = Math.max(1, Math.min(5, lv)); }
  }

  window.SkyBlaze = SkyBlaze;
})();
