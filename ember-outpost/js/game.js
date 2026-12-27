/* Game logic: first-person controller, weapon, enemies, waves, HUD, particles */
(function () {
  'use strict';
  const { vec3, m4, clamp, lerp, smoothstep, damp } = window.M;
  const PI = Math.PI;
  const TAU = PI * 2;

  const EYE = 1.72;
  const PLAYER_R = 0.42;
  const STEP_H = 0.48;
  const NEAR = 0.12, FAR = 150;
  const BASE_FOV = 68 * PI / 180;
  const ADS_FOV = 50 * PI / 180;

  const QUALITY_PRESETS = {
    low:      { label: '流畅', pixelRatio: 0.72, fogSteps: 22, ssrSteps: 26, maxDpr: 1.0,  giProbes: 1, giGdfInterval: 2 },
    balanced: { label: '均衡', pixelRatio: 1.0,  fogSteps: 36, ssrSteps: 44, maxDpr: 1.35, giProbes: 2, giGdfInterval: 1 },
    high:     { label: '极致', pixelRatio: 1.0,  fogSteps: 52, ssrSteps: 64, maxDpr: 1.75, giProbes: 3, giGdfInterval: 1 }
  };

  function angleDiff(a, b) {
    let d = (b - a) % TAU;
    if (d > PI) d -= TAU;
    if (d < -PI) d += TAU;
    return d;
  }

  class Game {
    constructor(renderer) {
      this.renderer = renderer;
      this.gl = renderer.gl;
      this.canvas = renderer.canvas;
      this.scene = renderer.scene;
      this.time = 0;
      this.lastTime = 0;
      this.state = 'menu';
      this.locked = false;
      this.qualityPreset = 'balanced';
      let savedQuality = null;
      try {
        savedQuality = localStorage.getItem('ember-outpost-quality');
        if (savedQuality && QUALITY_PRESETS[savedQuality]) this.qualityPreset = savedQuality;
      } catch (e) {}
      this.materials = renderer.materials;
      // volumetric height fog parameters (exponential haze + low mist + shadowed sun scattering)
      this.fog = {
        density: 0.014, falloff: 0.045,
        mistDensity: 0.03, mistHeight: 0.4, mistThickness: 1.6,
        sunStrength: 3.0, ambientStrength: 0.32
      };
      // SSAO parameters (half-res hemisphere sampling + bilateral blur)
      this.ao = { radius: 1.0, bias: 0.028, strength: 2.0 };
      // diffuse GI intensity (0 disables probe contribution -> sky fallback)
      this.giStrength = 1.0;

      // --- mobile / touch detection ---
      const params = new URLSearchParams(location.search);
      const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
      const smallTouch = (navigator.maxTouchPoints || 0) > 0 &&
        Math.min(screen.width || 9999, screen.height || 9999) <= 900;
      this.isTouch = params.get('touch') === '1' || coarse || smallTouch || ('ontouchstart' in window && smallTouch);
      document.documentElement.classList.toggle('touch-mode', this.isTouch);
      // mobile devices default to the lighter preset unless the player already picked one
      if (!savedQuality) this.qualityPreset = this.isTouch ? 'low' : 'balanced';
      this.quality = Object.assign({}, QUALITY_PRESETS[this.qualityPreset]);

      this.keys = {};
      this.input = { fire: false, ads: false };
      this.touchMove = { active: false, x: 0, y: 0 };
      this.touchAds = false;
      this.lookPointer = null;
      this.joyPointer = null;
      this.rotateBlocked = false;

      this._dom();
      this._buildWeaponMeshes();
      this._buildRobotMeshes();
      this.audio = new window.AudioEngine();
      this._initPlayer();
      this._initArrays();
      this._initEmbers();
      this._bindEvents();
      this._bindTouchControls();
      this.resize();
      this._showOverlay('menu');
      window.__game = this;
      this.lastTime = performance.now();
      requestAnimationFrame((t) => this._frame(t));
    }

    /* ============================================================
     * DOM / overlays / HUD
     * ============================================================ */
    _dom() {
      const $ = (id) => document.getElementById(id);
      this.el = {
        canvas: this.canvas,
        hud: $('hud'),
        overlay: $('overlay'),
        overlayContent: $('overlayContent'),
        crosshair: $('crosshair'),
        hitmarker: $('hitmarker'),
        healthFill: $('healthFill'),
        healthNum: $('healthNum'),
        shieldFill: $('shieldFill'),
        shieldNum: $('shieldNum'),
        ammoNum: $('ammoNum'),
        reloadHint: $('reloadHint'),
        scoreVal: $('scoreVal'),
        waveVal: $('waveVal'),
        enemiesVal: $('enemiesVal'),
        timeVal: $('timeVal'),
        waveBanner: $('waveBanner'),
        waveLabel: $('waveLabel'),
        waveTitle: $('waveTitle'),
        killFeed: $('killFeed'),
        damageVignette: $('damageVignette'),
        hudHint: $('hudHint'),
        rotateOverlay: $('rotateOverlay'),
        touchUI: $('touchUI'),
        joyZone: $('joyZone'),
        joyBase: $('joyBase'),
        joyKnob: $('joyKnob'),
        btnFire: $('btnFire'),
        btnAds: $('btnAds'),
        btnReload: $('btnReload'),
        btnJump: $('btnJump'),
        btnPause: $('btnPause')
      };
    }

    _overlayMenu() {
      const q = this._qualityButtons();
      const touchControls = `
          <div class="controls-grid touch-grid">
            <div><kbd>左摇杆</kbd><span>移动</span></div>
            <div><kbd>右侧滑动</kbd><span>瞄准</span></div>
            <div><kbd>开火</kbd><span>射击·拖动瞄准</span></div>
            <div><kbd>瞄准</kbd><span>切换机瞄</span></div>
            <div><kbd>换弹</kbd><span>装填弹匣</span></div>
            <div><kbd>跳跃</kbd><span>起跳</span></div>
            <div><kbd>推满摇杆</kbd><span>冲刺</span></div>
            <div><kbd>❚❚</kbd><span>暂停</span></div>
          </div>`;
      const desktopControls = `
          <div class="controls-grid">
            <div><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>移动</span></div>
            <div><kbd>鼠标</kbd><span>瞄准</span></div>
            <div><kbd>左键</kbd><span>射击</span></div>
            <div><kbd>右键</kbd><span>机瞄</span></div>
            <div><kbd>R</kbd><span>换弹</span></div>
            <div><kbd>Shift</kbd><span>冲刺</span></div>
            <div><kbd>Space</kbd><span>跳跃</span></div>
            <div><kbd>Esc</kbd><span>暂停</span></div>
          </div>`;
      const foot = this.isTouch
        ? '进入战场后将自动请求全屏并锁定横屏（视浏览器支持）· 需横屏握持游玩'
        : '进入战场后鼠标将被锁定 · 按 Esc 暂停 · 建议使用桌面端浏览器游玩';
      return `
        <div class="ov-panel panel-menu">
          <div class="ov-kicker">TACTICAL FPS · WEBGL2</div>
          <h1 class="ov-title">余烬前哨</h1>
          <div class="ov-sub">E M B E R &nbsp; O U T P O S T</div>
          <p class="ov-desc">黄昏时分，敌方无人机群正逼近废弃前哨。<br>你是最后的防线——肃清三波来袭，守住阵地。</p>
          <div class="feature-chips">
            <span>延迟渲染</span><span>PBR</span><span>SSR 反射</span><span>CSM 级联阴影</span><span>体积光雾</span>
          </div>
          <div class="quality-row"><span class="qr-label">画质</span><div class="seg">${q}</div></div>
          <button class="btn-primary" data-action="start"><span>进入战场</span><i>→</i></button>
          ${this.isTouch ? touchControls : desktopControls}
          <p class="ov-foot">${foot}</p>
        </div>`;
    }

    _qualityButtons() {
      return Object.keys(QUALITY_PRESETS).map((key) =>
        `<button type="button" class="seg-btn${key === this.qualityPreset ? ' active' : ''}" data-action="quality" data-q="${key}">${QUALITY_PRESETS[key].label}</button>`
      ).join('');
    }

    _showOverlay(kind, stats) {
      const el = this.el;
      el.overlay.style.display = 'flex';
      let html = '';
      if (kind === 'menu') {
        html = this._overlayMenu();
      } else if (kind === 'pause') {
        html = `
          <div class="ov-panel panel-small">
            <div class="ov-kicker">SYSTEM PAUSED</div>
            <h2 class="ov-title2">行动暂停</h2>
            <p class="ov-desc">${this.isTouch ? '战斗已暂停。调整状态后继续战斗。' : '鼠标已释放。调整状态后继续战斗。'}</p>
            <div class="quality-row"><span class="qr-label">画质</span><div class="seg">${this._qualityButtons()}</div></div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="resume"><span>继续战斗</span><i>→</i></button>
              <button class="btn-ghost" data-action="restart">重新部署</button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
            <p class="ov-foot">${this.isTouch ? '点击「继续战斗」返回游戏（请保持横屏）' : '点击「继续战斗」重新锁定鼠标'}</p>
          </div>`;
      } else if (kind === 'dead' || kind === 'won') {
        const won = kind === 'won';
        const s = stats || { score: 0, kills: 0, accuracy: 0, time: 0, wave: 0 };
        html = `
          <div class="ov-panel panel-small ${won ? 'panel-win' : 'panel-dead'}">
            <div class="ov-kicker">${won ? 'MISSION COMPLETE' : 'SIGNAL LOST'}</div>
            <h2 class="ov-title2">${won ? '前哨已肃清' : '你已阵亡'}</h2>
            <p class="ov-desc">${won ? '三波无人机全部击毁，阵地守住了。' : '防线失守，敌方无人机突破了阵地。'}</p>
            <div class="stats-grid">
              <div><span>得分</span><b>${s.score}</b></div>
              <div><span>击毁</span><b>${s.kills}</b></div>
              <div><span>命中率</span><b>${s.accuracy}%</b></div>
              <div><span>${won ? '用时' : '到达波次'}</span><b>${won ? this._formatTime(s.time) : s.wave + ' / ' + this.waves.length}</b></div>
            </div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="restart"><span>${won ? '再战一次' : '重新部署'}</span><i>→</i></button>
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

    _formatTime(sec) {
      sec = Math.max(0, Math.floor(sec));
      const m = Math.floor(sec / 60), s = sec % 60;
      return `${m}:${s < 10 ? '0' : ''}${s}`;
    }

    _banner(label, title, duration = 2.4) {
      const b = this.el.waveBanner;
      this.el.waveLabel.textContent = label;
      this.el.waveTitle.textContent = title;
      b.classList.remove('show');
      // restart CSS animation
      void b.offsetWidth;
      b.classList.add('show');
      this.bannerTimer = duration;
    }

    _addKillFeed(text) {
      const div = document.createElement('div');
      div.className = 'kf-item';
      div.textContent = text;
      this.el.killFeed.appendChild(div);
      const maxFeed = this.isTouch ? 2 : 4;
      while (this.el.killFeed.children.length > maxFeed) this.el.killFeed.removeChild(this.el.killFeed.firstChild);
      this.feedItems = this.feedItems || [];
      this.feedItems.push({ el: div, timer: 3.0 });
    }

    _hitmarker(kind) {
      const hm = this.el.hitmarker;
      hm.className = 'show' + (kind === 'crit' ? ' crit' : '') + (kind === 'kill' ? ' kill' : '');
      this.hitmarkerTimer = kind === 'kill' ? 0.3 : 0.14;
    }

    _setText(el, text) {
      if (el._v !== text) { el._v = text; el.textContent = text; }
    }

    /* ============================================================
     * Dynamic geometry assets
     * ============================================================ */
    _buildWeaponMeshes() {
      const B = {
        gunmetal: new Geometry.Builder(),
        polymer: new Geometry.Builder(),
        emissiveCyan: new Geometry.Builder()
      };
      const box = Geometry.box, cyl = Geometry.cylinder, sph = Geometry.sphere;
      const add = (mat, prim, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
        B[mat].add(prim, m4.compose(x, y, z, rx, ry, rz, sx, sy, sz));
      };
      const H = PI / 2;
      // --- gunmetal assembly ---
      add('gunmetal', box(0.078, 0.098, 0.34), 0, 0.0, 0.02);
      add('gunmetal', box(0.064, 0.052, 0.30), 0, 0.066, -0.03);
      add('gunmetal', box(0.034, 0.016, 0.36), 0, 0.103, -0.08);
      // barrel shroud + barrel + muzzle brake
      add('gunmetal', cyl(0.032, 0.032, 0.22, 14), 0, 0.035, -0.51, H, 0, 0);
      add('gunmetal', cyl(0.018, 0.018, 0.22, 12), 0, 0.035, -0.67, H, 0, 0);
      add('gunmetal', cyl(0.031, 0.031, 0.075, 12), 0, 0.035, -0.79, H, 0, 0);
      add('gunmetal', cyl(0.034, 0.034, 0.018, 12), 0, 0.035, -0.833, H, 0, 0);
      // cooling holes look: small side blocks on shroud
      for (const sx of [-0.034, 0.034]) add('gunmetal', box(0.008, 0.014, 0.12), sx, 0.035, -0.51);
      // stock
      add('gunmetal', box(0.038, 0.042, 0.24), 0, 0.002, 0.30);
      add('gunmetal', box(0.05, 0.03, 0.15), 0, 0.036, 0.285);
      add('gunmetal', box(0.058, 0.128, 0.032), 0, -0.03, 0.432);
      // trigger + guard
      add('gunmetal', box(0.012, 0.01, 0.085), 0, -0.075, 0.115);
      add('gunmetal', box(0.012, 0.036, 0.012), 0, -0.06, 0.125, 0.25, 0, 0);
      // sights
      add('gunmetal', box(0.05, 0.03, 0.045), 0, 0.12, 0.11);
      add('gunmetal', box(0.008, 0.058, 0.028), -0.031, 0.155, 0.055);
      add('gunmetal', box(0.008, 0.058, 0.028), 0.031, 0.155, 0.055);
      add('gunmetal', box(0.07, 0.008, 0.028), 0, 0.186, 0.055);
      add('gunmetal', box(0.02, 0.05, 0.028), 0, 0.133, -0.59);
      // charging handle
      add('gunmetal', box(0.03, 0.018, 0.045), 0.05, 0.045, 0.06);
      // --- polymer furniture ---
      add('polymer', box(0.068, 0.078, 0.24), 0, 0.028, -0.30);
      // handguard ribs
      for (const zz of [-0.38, -0.32, -0.26, -0.2]) add('polymer', box(0.074, 0.022, 0.02), 0, 0.028, zz);
      add('polymer', box(0.048, 0.13, 0.066), 0, -0.105, 0.135, 0.35, 0, 0);
      add('polymer', box(0.048, 0.17, 0.086), 0, -0.125, -0.055, -0.22, 0, 0);
      add('polymer', box(0.054, 0.022, 0.096), 0, -0.207, -0.033, -0.22, 0, 0);
      add('polymer', box(0.042, 0.10, 0.048), 0, -0.055, -0.30, -0.12, 0, 0);
      add('polymer', box(0.06, 0.12, 0.02), 0, -0.032, 0.452);
      add('polymer', box(0.09, 0.02, 0.11), 0, -0.06, -0.025);
      // --- emissive accents ---
      add('emissiveCyan', box(0.006, 0.02, 0.15), 0.0415, 0.022, 0.01);
      add('emissiveCyan', box(0.006, 0.02, 0.15), -0.0415, 0.022, 0.01);
      add('emissiveCyan', box(0.01, 0.012, 0.004), 0, 0.155, 0.075);
      add('emissiveCyan', box(0.016, 0.008, 0.05), 0, 0.094, 0.17);
      for (const sx of [-0.012, 0.0, 0.012]) add('emissiveCyan', box(0.005, 0.006, 0.03), sx, 0.088, 0.335);
      add('emissiveCyan', cyl(0.0345, 0.0345, 0.012, 12), 0, 0.035, -0.45, H, 0, 0);
      this.weaponBase = {};
      for (const name of Object.keys(B)) {
        if (B[name].count > 0) this.weaponBase[name] = B[name].build(this.gl);
      }
      this.weaponMuzzleLocal = [0, 0.035, -0.845];
    }

    _buildRobotMeshes() {
      const B = {
        robotMetal: new Geometry.Builder(),
        robotAccent: new Geometry.Builder(),
        robotEmissive: new Geometry.Builder()
      };
      const box = Geometry.box, cyl = Geometry.cylinder, sph = Geometry.sphere;
      const add = (mat, prim, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
        B[mat].add(prim, m4.compose(x, y, z, rx, ry, rz, sx, sy, sz));
      };
      const H = PI / 2;
      // metal body (front is +Z)
      add('robotMetal', sph(0.5, 18, 12), 0, 0, 0, 0, 0, 0, 1.0, 0.8, 1.02);
      add('robotMetal', box(0.5, 0.3, 0.2), 0, 0.02, 0.4, -0.12, 0, 0);
      add('robotMetal', box(0.14, 0.2, 0.58), -0.58, 0.02, 0.0, 0, 0.12, 0);
      add('robotMetal', box(0.14, 0.2, 0.58), 0.58, 0.02, 0.0, 0, -0.12, 0);
      add('robotMetal', box(0.08, 0.12, 0.22), -0.78, 0.05, -0.06, 0, 0.3, 0);
      add('robotMetal', box(0.08, 0.12, 0.22), 0.78, 0.05, -0.06, 0, -0.3, 0);
      add('robotMetal', box(0.05, 0.2, 0.32), 0, 0.4, -0.08);
      add('robotMetal', cyl(0.045, 0.045, 0.42, 10), -0.26, -0.18, 0.46, H, 0, 0);
      add('robotMetal', cyl(0.045, 0.045, 0.42, 10), 0.26, -0.18, 0.46, H, 0, 0);
      add('robotMetal', cyl(0.052, 0.052, 0.08, 10), -0.26, -0.18, 0.64, H, 0, 0);
      add('robotMetal', cyl(0.052, 0.052, 0.08, 10), 0.26, -0.18, 0.64, H, 0, 0);
      add('robotMetal', cyl(0.34, 0.28, 0.1, 18), 0, -0.32, 0);
      add('robotMetal', cyl(0.014, 0.014, 0.36, 6), 0.24, 0.52, -0.1, 0, 0, -0.2);
      // teal accent armor
      add('robotAccent', box(0.055, 0.15, 0.42), -0.675, 0.03, 0.02, 0, 0.12, 0);
      add('robotAccent', box(0.055, 0.15, 0.42), 0.675, 0.03, 0.02, 0, -0.12, 0);
      add('robotAccent', box(0.16, 0.035, 0.38), 0, 0.335, 0.09);
      add('robotAccent', box(0.36, 0.05, 0.12), 0, -0.1, 0.48, -0.12, 0, 0);
      // emissive eye / thrusters / vents
      add('robotEmissive', sph(0.13, 14, 9), 0, 0.06, 0.52, 0, 0, 0, 1.0, 0.75, 0.45);
      add('robotEmissive', sph(0.095, 10, 7), -0.29, -0.38, -0.24);
      add('robotEmissive', sph(0.095, 10, 7), 0.29, -0.38, -0.24);
      add('robotEmissive', box(0.022, 0.055, 0.17), -0.748, 0.05, 0.03);
      add('robotEmissive', box(0.022, 0.055, 0.17), 0.748, 0.05, 0.03);
      this.robotBase = {};
      for (const name of Object.keys(B)) {
        if (B[name].count > 0) this.robotBase[name] = B[name].build(this.gl);
      }
    }

    /* ============================================================
     * State / setup
     * ============================================================ */
    _initPlayer() {
      const startX = 0, startZ = 12;
      const gy = this.scene.terrainHeight(startX, startZ);
      this.player = {
        pos: [startX, gy, startZ], vel: [0, 0, 0], velY: 0, onGround: true,
        yaw: 0.1, pitch: 0.02, health: 100, maxHealth: 100, shield: 50, maxShield: 50,
        ammo: 30, magSize: 30, reloading: false, reloadTimer: 0, reloadEndSound: false,
        lastDamage: -999, walkPhase: 0, stepTimer: 0, sprinting: false, jumpLatch: false
      };
      this.recoilPitch = 0; this.recoilYaw = 0; this.shake = 0;
      this.adsT = 0; this.bloom = 0; this.kick = 0; this.flashTimer = 0; this.flashSeed = 0;
      this.shotCooldown = 0; this.swayX = 0; this.swayY = 0; this.roll = 0; this.landDip = 0;
      this.moveAmt = 0; this.bobY = 0; this.bobX = 0;
      this.hitmarkerTimer = 0; this.damageFlash = 0; this.bannerTimer = 0;
      this.deathT = 0; this.winT = 0;
    }

    _initArrays() {
      this.enemies = [];
      this.bolts = [];
      this.particles = [];
      this.tracers = [];
      this.timedLights = [];
      this.feedItems = [];
      this.el.killFeed.innerHTML = '';
      this.pointData = new Float32Array(1800 * 7);
      this.lineData = new Float32Array(600 * 6);
      this._lastCamera = null;
      this._eyePos = [0, 0, 0];
      this._aim = null;
      this._weaponInfo = null;
    }

    _initEmbers() {
      this.embers = [];
      for (let i = 0; i < 190; i++) {
        this.embers.push(this._makeEmber(true));
      }
    }

    _makeEmber(initial) {
      const p = this.player ? this.player.pos : [0, 0, 12];
      const a = Math.random() * TAU;
      const r = initial ? Math.random() * 24 + 1 : 14 + Math.random() * 10;
      const x = p[0] + Math.cos(a) * r;
      const z = p[2] + Math.sin(a) * r;
      const y = this.scene.terrainHeight(x, z) + 0.25 + Math.random() * 6.5;
      return {
        pos: [x, y, z],
        vel: [(Math.random() - 0.5) * 0.35 + 0.25, 0.08 + Math.random() * 0.28, (Math.random() - 0.5) * 0.35 - 0.1],
        phase: Math.random() * TAU,
        size: 0.028 + Math.random() * 0.055,
        warm: Math.random() < 0.65
      };
    }

    _initEmbersAroundPlayer() {
      this.embers = [];
      for (let i = 0; i < 190; i++) this.embers.push(this._makeEmber(true));
    }

    _resetGame() {
      // release dynamic GI models of any previous run
      if (this.enemies) {
        for (const en of this.enemies) {
          if (en && en.giModel) { this.renderer.giRemoveDynamic(en.giModel); en.giModel = null; }
        }
      }
      this._initPlayer();
      this._initArrays();
      this.gameTime = 0;
      this.score = 0; this.kills = 0; this.shotsFired = 0; this.shotsHit = 0;
      this.wave = -1; this.waveActive = false; this.waveDelay = 0; this.waveCfg = null;
      this.spawnQueue = []; this.spawnTimer = 0; this.introTimer = 1.1; this.winTimer = 0;
      this.betweenWaves = false;
      this.waves = [
        { count: 4, hp: 100, speed: 2.5, fireInterval: 1.9, damage: 7, boltSpeed: 19 },
        { count: 6, hp: 120, speed: 2.8, fireInterval: 1.6, damage: 8, boltSpeed: 21 },
        { count: 8, hp: 140, speed: 3.1, fireInterval: 1.4, damage: 9, boltSpeed: 23 }
      ];
      this.el.waveBanner.classList.remove('show');
      this.el.killFeed.innerHTML = '';
      this.feedItems = [];
    }

    /* ============================================================
     * Events
     * ============================================================ */
    _bindEvents() {
      const canvas = this.canvas;
      document.addEventListener('pointerlockchange', () => {
        const locked = document.pointerLockElement === canvas;
        if (locked) {
          this.locked = true;
          if (this.state === 'paused') this._resumeGame();
        } else {
          const was = this.locked;
          this.locked = false;
          if (was && this.state === 'playing') this._pauseGame();
        }
      });
      document.addEventListener('pointerlockerror', () => { /* keep playing, mouse-less fallback */ });

      window.addEventListener('keydown', (e) => {
        if (e.code === 'Escape') return;
        if (this.state !== 'playing') return;
        if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
        this.keys[e.code] = true;
        if (e.code === 'KeyR' && !e.repeat) this._startReload();
      });
      window.addEventListener('keyup', (e) => { this.keys[e.code] = false; });
      window.addEventListener('blur', () => {
        this.keys = {};
        this.input.fire = false;
        this.input.ads = false;
        this._resetTouchState();
      });
      window.addEventListener('resize', () => this.resize());
      window.addEventListener('orientationchange', () => {
        this.resize();
        setTimeout(() => this.resize(), 250);
      });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden && this.state === 'playing') this._pauseGame();
      });
      const onFullscreenChange = () => {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          if (this.isTouch) this._lockLandscape();
        }
        this.resize();
        this._updateOrientation();
      };
      document.addEventListener('fullscreenchange', onFullscreenChange);
      document.addEventListener('webkitfullscreenchange', onFullscreenChange);

      canvas.addEventListener('mousedown', (e) => {
        if (this.isTouch || this.state !== 'playing') return;
        if (e.button === 0) this.input.fire = true;
        if (e.button === 2) this.input.ads = true;
        e.preventDefault();
      });
      window.addEventListener('mouseup', (e) => {
        if (e.button === 0) this.input.fire = false;
        if (e.button === 2) this.input.ads = false;
      });
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      document.addEventListener('mousemove', (e) => {
        if (this.state !== 'playing' || !this.locked) return;
        const sens = 0.00215 * (1 - this.adsT * 0.35);
        const dx = e.movementX || 0, dy = e.movementY || 0;
        const p = this.player;
        p.yaw -= dx * sens;
        p.pitch = clamp(p.pitch - dy * sens, -1.42, 1.42);
        this.swayX = clamp(this.swayX - dx * 0.00016, -0.022, 0.022);
        this.swayY = clamp(this.swayY - dy * 0.00016, -0.018, 0.018);
        this._mouseMoved = true;
      });

      // overlay button delegation
      this.el.overlay.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'start') {
          this.audio.init();
          if (this.isTouch) this.enterImmersive();
          this._beginGame();
          if (!this.isTouch) this._requestLock();
        } else if (action === 'resume') {
          this.audio.resume();
          if (this.isTouch) this.enterImmersive();
          this._resumeGame();
          if (!this.isTouch) this._requestLock();
        } else if (action === 'restart') {
          this.audio.init();
          if (this.isTouch) this.enterImmersive();
          this._beginGame();
          if (!this.isTouch) this._requestLock();
        } else if (action === 'menu') {
          this._goMenu();
        } else if (action === 'quality') {
          this._setQuality(btn.dataset.q);
        }
      });
    }

    _requestLock() {
      try {
        const p = this.canvas.requestPointerLock && this.canvas.requestPointerLock();
        if (p && p.catch) p.catch(() => {});
      } catch (e) {}
    }

    _unlock() {
      try {
        if (document.pointerLockElement) document.exitPointerLock();
      } catch (e) {}
    }

    /* ---- mobile immersive fullscreen + landscape ---- */
    enterImmersive() {
      if (!this.isTouch) return;
      // must be called from a user gesture (tap). Fullscreen is required before orientation lock on most browsers.
      try {
        const el = document.documentElement;
        const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        if (!fsEl && req) {
          let p;
          try { p = req.call(el, { navigationUI: 'hide' }); } catch (err) { p = req.call(el); }
          if (p && p.then) {
            p.then(() => { this._lockLandscape(); this.resize(); }).catch(() => { this._lockLandscape(); });
          } else {
            this._lockLandscape();
          }
        } else {
          this._lockLandscape();
        }
      } catch (e) {
        this._lockLandscape();
      }
    }

    _lockLandscape() {
      try {
        const so = screen.orientation;
        if (so && so.lock) {
          const p = so.lock('landscape');
          if (p && p.catch) p.catch(() => {});
        } else if (screen.lockOrientation) {
          screen.lockOrientation('landscape');
        } else if (screen.mozLockOrientation) {
          screen.mozLockOrientation('landscape');
        }
      } catch (e) {}
    }

    /* prompt to rotate when a touch device is held in portrait */
    _updateOrientation() {
      if (!this.isTouch) {
        this.rotateBlocked = false;
        if (this.el && this.el.rotateOverlay) this.el.rotateOverlay.classList.remove('show');
        return;
      }
      const portrait = window.innerHeight > window.innerWidth;
      const active = this.state === 'playing' || this.state === 'paused';
      const show = portrait && active;
      if (this.el && this.el.rotateOverlay) this.el.rotateOverlay.classList.toggle('show', show);
      if (show !== this.rotateBlocked) {
        this.rotateBlocked = show;
        if (show) this._resetTouchState();
        this.lastTime = performance.now();
      }
    }

    _resetTouchState() {
      this.touchMove.active = false;
      this.touchMove.x = 0; this.touchMove.y = 0;
      this.joyPointer = null;
      this.lookPointer = null;
      if (this.el) {
        if (this.el.joyKnob) this.el.joyKnob.style.transform = 'translate(0px, 0px)';
        if (this.el.btnFire) this.el.btnFire.classList.remove('active');
        if (this.el.btnAds) this.el.btnAds.classList.remove('active');
        if (this.el.btnJump) this.el.btnJump.classList.remove('active');
        if (this.el.btnReload) this.el.btnReload.classList.remove('active');
      }
      this.touchAds = false;
      this.input.fire = false;
      this.input.ads = false;
      if (this.keys) this.keys.Space = false;
    }

    _bindTouchControls() {
      const el = this.el;
      const canvas = this.canvas;
      const joy = el.joyZone, base = el.joyBase, knob = el.joyKnob;
      const prevent = (e) => { e.preventDefault(); e.stopPropagation(); };

      // --- virtual joystick (left bottom) ---
      const joyCenter = () => {
        const r = base.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, R: Math.max(34, r.width * 0.34) };
      };
      const updateJoy = (e) => {
        const c = this._joyGeom || joyCenter();
        let dx = e.clientX - c.cx, dy = e.clientY - c.cy;
        const len = Math.hypot(dx, dy);
        let nx = dx / c.R, ny = dy / c.R;
        if (len > c.R) { const k = c.R / len; dx *= k; dy *= k; nx = dx / c.R; ny = dy / c.R; }
        const mag = Math.min(1, Math.hypot(nx, ny));
        this.touchMove.active = true;
        this.touchMove.x = nx;
        this.touchMove.y = ny;
        knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${(0.9 + mag * 0.14).toFixed(2)})`;
      };
      const joyDown = (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        if (this.joyPointer !== null) return;
        this.joyPointer = e.pointerId;
        this._joyGeom = joyCenter();
        try { joy.setPointerCapture(e.pointerId); } catch (err) {}
        updateJoy(e);
        prevent(e);
      };
      const joyMove = (e) => {
        if (e.pointerId !== this.joyPointer) return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        updateJoy(e);
        prevent(e);
      };
      const joyEnd = (e) => {
        if (e.pointerId !== this.joyPointer) return;
        this.joyPointer = null;
        this.touchMove.active = false; this.touchMove.x = 0; this.touchMove.y = 0;
        knob.style.transform = 'translate(0px, 0px)';
        e.preventDefault();
      };
      joy.addEventListener('pointerdown', joyDown);
      joy.addEventListener('pointermove', joyMove);
      joy.addEventListener('pointerup', joyEnd);
      joy.addEventListener('pointercancel', joyEnd);
      joy.addEventListener('lostpointercapture', joyEnd);

      // --- touch look on canvas (drag anywhere not covered by a control) ---
      const lookStart = (e) => {
        if (e.pointerType === 'mouse') return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        if (this.lookPointer !== null) { e.preventDefault(); return; }
        this.lookPointer = e.pointerId;
        this.lookLastX = e.clientX; this.lookLastY = e.clientY;
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
      };
      // shared touch-look update (used by canvas drag and by dragging while holding fire)
      const applyTouchLook = (dx, dy) => {
        const sens = 0.0046 * (1 - this.adsT * 0.35);
        const p = this.player;
        p.yaw -= dx * sens;
        p.pitch = clamp(p.pitch - dy * sens, -1.42, 1.42);
        this.swayX = clamp(this.swayX - dx * 0.00045, -0.022, 0.022);
        this.swayY = clamp(this.swayY - dy * 0.00045, -0.018, 0.018);
      };
      const lookMove = (e) => {
        if (e.pointerId !== this.lookPointer) return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        const dx = e.clientX - this.lookLastX, dy = e.clientY - this.lookLastY;
        this.lookLastX = e.clientX; this.lookLastY = e.clientY;
        applyTouchLook(dx, dy);
        e.preventDefault();
      };
      const lookEnd = (e) => {
        if (e.pointerId !== this.lookPointer) return;
        this.lookPointer = null;
        e.preventDefault();
      };
      canvas.addEventListener('pointerdown', lookStart);
      canvas.addEventListener('pointermove', lookMove);
      canvas.addEventListener('pointerup', lookEnd);
      canvas.addEventListener('pointercancel', lookEnd);
      canvas.addEventListener('lostpointercapture', lookEnd);

      // --- fire (hold) + drag-to-look with the same finger ---
      const fireBtn = el.btnFire;
      let firePid = null;
      let fireLastX = 0, fireLastY = 0;
      fireBtn.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        firePid = e.pointerId;
        fireLastX = e.clientX; fireLastY = e.clientY;
        try { fireBtn.setPointerCapture(e.pointerId); } catch (err) {}
        this.input.fire = true;
        fireBtn.classList.add('active');
        prevent(e);
      });
      fireBtn.addEventListener('pointermove', (e) => {
        if (e.pointerId !== firePid) return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        const dx = e.clientX - fireLastX, dy = e.clientY - fireLastY;
        fireLastX = e.clientX; fireLastY = e.clientY;
        if (dx !== 0 || dy !== 0) applyTouchLook(dx, dy);
        e.preventDefault();
      });
      const fireEnd = (e) => {
        if (firePid !== null && e.pointerId !== firePid) return;
        firePid = null;
        this.input.fire = false;
        fireBtn.classList.remove('active');
      };
      fireBtn.addEventListener('pointerup', fireEnd);
      fireBtn.addEventListener('pointercancel', fireEnd);
      fireBtn.addEventListener('lostpointercapture', fireEnd);

      // --- ADS toggle ---
      el.btnAds.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        this.touchAds = !this.touchAds;
        this.input.ads = this.touchAds;
        el.btnAds.classList.toggle('active', this.touchAds);
        prevent(e);
      });

      // --- reload ---
      el.btnReload.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        el.btnReload.classList.add('active');
        this._startReload();
        prevent(e);
      });
      const reloadEnd = (e) => { el.btnReload.classList.remove('active'); };
      el.btnReload.addEventListener('pointerup', reloadEnd);
      el.btnReload.addEventListener('pointercancel', reloadEnd);
      el.btnReload.addEventListener('pointerleave', reloadEnd);

      // --- jump (hold) ---
      el.btnJump.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        this.keys.Space = true;
        el.btnJump.classList.add('active');
        try { el.btnJump.setPointerCapture(e.pointerId); } catch (err) {}
        prevent(e);
      });
      const jumpEnd = (e) => {
        this.keys.Space = false;
        el.btnJump.classList.remove('active');
      };
      el.btnJump.addEventListener('pointerup', jumpEnd);
      el.btnJump.addEventListener('pointercancel', jumpEnd);
      el.btnJump.addEventListener('lostpointercapture', jumpEnd);

      // --- pause ---
      el.btnPause.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (this.state === 'playing') this._pauseGame();
      });
    }

    _beginGame() {
      this._resetGame();
      this._initEmbersAroundPlayer();
      this.state = 'playing';
      this._hideOverlay();
      this.keys = {};
      this.input.fire = false; this.input.ads = false;
      this._resetTouchState();
      this._updateHUD(true);
      this._banner('行动开始', '守住前哨 · 准备迎敌', 2.2);
      this.audio.resume();
      this._updateOrientation();
    }

    _pauseGame() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      this._frozenCamera = this._currentCamera || null;
      this.keys = {}; this.input.fire = false; this.input.ads = false;
      this._resetTouchState();
      this.audio.suspend();
      this._showOverlay('pause');
      this._updateOrientation();
    }

    _resumeGame() {
      if (this.state !== 'paused') return;
      this.state = 'playing';
      this._hideOverlay();
      this._resetTouchState();
      this.lastTime = performance.now();
      this._updateOrientation();
    }

    _goMenu() {
      this.state = 'menu';
      this._unlock();
      this.input.fire = false; this.input.ads = false;
      this._resetTouchState();
      for (const en of this.enemies) {
        if (en && en.giModel) { this.renderer.giRemoveDynamic(en.giModel); en.giModel = null; }
      }
      this.enemies = []; this.bolts = []; this.particles = []; this.tracers = []; this.timedLights = [];
      this.el.killFeed.innerHTML = '';
      this._showOverlay('menu');
      this._updateOrientation();
    }

    _setQuality(key) {
      if (!QUALITY_PRESETS[key]) return;
      this.qualityPreset = key;
      this.quality = Object.assign({}, QUALITY_PRESETS[key]);
      try { localStorage.setItem('ember-outpost-quality', key); } catch (e) {}
      this.el.overlayContent.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.q === key);
      });
      this.resize();
    }

    resize() {
      const cssW = Math.max(1, window.innerWidth);
      const cssH = Math.max(1, window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, this.quality.maxDpr);
      let w = Math.round(cssW * dpr * this.quality.pixelRatio);
      let h = Math.round(cssH * dpr * this.quality.pixelRatio);
      // cap internal resolution to keep the deferred pipeline smooth
      const maxPixels = 2.9e6;
      const px = w * h;
      if (px > maxPixels) {
        const k = Math.sqrt(maxPixels / px);
        w = Math.round(w * k); h = Math.round(h * k);
      }
      this.canvas.style.width = cssW + 'px';
      this.canvas.style.height = cssH + 'px';
      this.renderer.setSize(w, h);
      this._updateOrientation();
    }

    /* ============================================================
     * Frame loop
     * ============================================================ */
    _frame(now) {
      const rawDt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      const dt = clamp(rawDt, 0, 0.05);
      this.time = now / 1000 + (this._timeOffset || 0);
      this.dt = dt;
      if (this.rotateBlocked) {
        // portrait on a touch device: wait for landscape before simulating / rendering
        requestAnimationFrame((t) => this._frame(t));
        return;
      }
      try {
        if (this.state === 'playing') {
          this.update(dt);
        } else if (this.state === 'menu') {
          this._updateMenu(dt);
        } else if (this.state === 'dead' || this.state === 'won') {
          this._updateAfterGame(dt);
        }
      } catch (err) {
        console.error('update error', err);
      }
      try {
        this._renderFrame(dt);
      } catch (err) {
        console.error('render error', err);
      }
      requestAnimationFrame((t) => this._frame(t));
    }

    _updateMenu(dt) {
      this._updateParticles(dt);
      this._updateTracers(dt);
      this._updateAmbientEmbers(dt);
      this._updateTimedLights(dt);
      // tick killfeed fade even in menu? hidden
    }

    _updateAfterGame(dt) {
      this.deathT += dt;
      // let remaining simulation bits settle
      for (const en of this.enemies) {
        if (en.dead) { en.deathT += dt; }
      }
      this._updateParticles(dt);
      this._updateTracers(dt);
      this._updateTimedLights(dt);
      this._updateAmbientEmbers(dt);
      this.recoilPitch = damp(this.recoilPitch, 0, 8, dt);
      this.recoilYaw = damp(this.recoilYaw, 0, 8, dt);
      this.shake = damp(this.shake, 0, 6, dt);
      this.damageFlash = Math.max(0, this.damageFlash - dt * 1.8);
      this.kick = damp(this.kick, 0, 12, dt);
      if (this.flashTimer > 0) this.flashTimer -= dt;
      this.el.waveBanner.classList.remove('show');
    }

    /* ============================================================
     * Update (playing)
     * ============================================================ */
    update(dt) {
      const p = this.player;
      this.gameTime += dt;
      this.recoilPitch = damp(this.recoilPitch, 0, 9, dt);
      this.recoilYaw = damp(this.recoilYaw, 0, 9, dt);
      this.shake = damp(this.shake, 0, 7, dt);
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
      this.landDip = damp(this.landDip, 0, 10, dt);

      /* ---- movement ---- */
      let ix = 0, iz = 0;
      if (this.keys.KeyW) iz += 1;
      if (this.keys.KeyS) iz -= 1;
      if (this.keys.KeyD) ix += 1;
      if (this.keys.KeyA) ix -= 1;
      // virtual joystick adds analog movement (up = forward)
      const touchJoy = this.touchMove;
      if (touchJoy.active) { ix += touchJoy.x; iz += -touchJoy.y; }
      const il = Math.hypot(ix, iz);
      if (il > 1) { ix /= il; iz /= il; }
      const joyMag = Math.hypot(touchJoy.x, touchJoy.y);
      const touchSprint = touchJoy.active && -touchJoy.y > 0.55 && joyMag > 0.82;
      const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw);
      const fx = -sy, fz = -cy;
      const rx = cy, rz = -sy;
      const wx = fx * iz + rx * ix;
      const wz = fz * iz + rz * ix;
      const wantSprint = (!!(this.keys.ShiftLeft || this.keys.ShiftRight) || touchSprint) && iz > 0.1 && this.adsT < 0.3 && !this.input.ads;
      p.sprinting = wantSprint && p.onGround;
      let maxSpeed = p.sprinting ? 7.0 : (this.adsT > 0.5 ? 3.2 : 5.3);
      const accel = p.onGround ? 13 : 3.2;
      p.vel[0] = damp(p.vel[0], wx * maxSpeed, accel, dt);
      p.vel[2] = damp(p.vel[2], wz * maxSpeed, accel, dt);
      const npos = [p.pos[0] + p.vel[0] * dt, 0, p.pos[2] + p.vel[2] * dt];
      this._resolvePlayerHorizontal(npos, p.pos[1]);
      const rr = Math.hypot(npos[0], npos[2]);
      if (rr > this.scene.arenaRadius) {
        const k = this.scene.arenaRadius / rr;
        npos[0] *= k; npos[2] *= k;
      }
      if (this.keys.Space && p.onGround && !p.jumpLatch) {
        p.velY = 6.5; p.onGround = false; p.jumpLatch = true;
        this.audio.play('jump');
      }
      if (!this.keys.Space) p.jumpLatch = false;
      const groundY = this._groundYAt(npos[0], npos[2], p.pos[1]);
      p.velY -= 20.0 * dt;
      let newY = p.pos[1] + p.velY * dt;
      if (newY <= groundY) {
        if (!p.onGround && p.velY < -5) {
          this.landDip = Math.min(0.13, -p.velY * 0.012);
          this.audio.play('land');
          if (p.velY < -9) this.shake = Math.min(1, this.shake + 0.18);
        }
        newY = groundY; p.velY = 0; p.onGround = true;
      } else if (p.onGround && p.velY <= 0 && groundY - newY <= 0.5) {
        newY = groundY; p.velY = 0;
      } else {
        p.onGround = false;
      }
      p.pos[0] = npos[0]; p.pos[1] = newY; p.pos[2] = npos[2];

      const speed = Math.hypot(p.vel[0], p.vel[2]);
      this.moveAmt = damp(this.moveAmt, (p.onGround && speed > 0.4) ? clamp(speed / 5.3, 0, 1.35) : 0, 9, dt);
      if (p.onGround && speed > 0.4) {
        p.walkPhase += speed * dt * 1.8;
        p.stepTimer -= dt * (speed / 5.3);
        if (p.stepTimer <= 0 && speed > 1.4) {
          this.audio.play('step');
          p.stepTimer = 0.42;
        }
      } else {
        p.stepTimer = Math.min(p.stepTimer, 0.12);
      }
      const bobScale = this.moveAmt * (1 - this.adsT * 0.55);
      this.bobY = Math.sin(p.walkPhase * 2) * 0.03 * bobScale;
      this.bobX = Math.cos(p.walkPhase) * 0.02 * bobScale;
      this.roll = damp(this.roll, -ix * 0.014 * (1 - this.adsT * 0.5), 8, dt);

      // shield regen
      if (p.shield < p.maxShield && this.time - p.lastDamage > 4.2) {
        p.shield = Math.min(p.maxShield, p.shield + 14 * dt);
      }

      // camera / aim basis
      const adsTarget = (this.input.ads && !p.reloading) ? 1 : 0;
      this.adsT = damp(this.adsT, adsTarget, 12, dt);
      const yawEff = p.yaw + this.recoilYaw;
      const pitchEff = clamp(p.pitch + this.recoilPitch, -1.45, 1.45);
      const eyeY = p.pos[1] + EYE + this.bobY - this.landDip;
      this._eyePos = [p.pos[0] + this.bobX * rx, eyeY, p.pos[2] + this.bobX * rz];
      const cp = Math.cos(pitchEff), sp = Math.sin(pitchEff);
      const cyw = Math.cos(yawEff), syw = Math.sin(yawEff);
      const forward = [-syw * cp, sp, -cyw * cp];
      const right = [cyw, 0, -syw];
      const up = vec3.normalize(vec3.cross(right, forward));
      this._aim = { forward, right, up, yaw: yawEff, pitch: pitchEff };

      this._updateWeapon(dt);
      this._updateWaves(dt);
      this._updateEnemies(dt);
      this._updateBolts(dt);
      this._updateParticles(dt);
      this._updateTracers(dt);
      this._updateTimedLights(dt);
      this._updateAmbientEmbers(dt);
      this._updateFeed(dt);
      if (this.bannerTimer > 0) {
        this.bannerTimer -= dt;
        if (this.bannerTimer <= 0) this.el.waveBanner.classList.remove('show');
      }
      if (this.hitmarkerTimer > 0) {
        this.hitmarkerTimer -= dt;
        if (this.hitmarkerTimer <= 0) this.el.hitmarker.className = '';
      }
      this._updateHUD(false);
    }

    /* ---------------- player collision ---------------- */
    _resolvePlayerHorizontal(pos, feetY) {
      const obbs = this.scene.colliders.obbs;
      const cyls = this.scene.colliders.cylinders;
      const R = PLAYER_R;
      for (let iter = 0; iter < 2; iter++) {
        for (const o of obbs) {
          const top = o.cy + o.hy, bottom = o.cy - o.hy;
          if (feetY >= top - STEP_H) continue;
          if (feetY + EYE < bottom) continue;
          const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
          const dx = pos[0] - o.cx, dz = pos[2] - o.cz;
          const lx = c * dx - s * dz, lz = s * dx + c * dz;
          const qx = clamp(lx, -o.hx, o.hx), qz = clamp(lz, -o.hz, o.hz);
          const ox = lx - qx, oz = lz - qz;
          const d2 = ox * ox + oz * oz;
          if (d2 >= R * R) continue;
          let pushX, pushZ;
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2), k = (R - d) / d;
            pushX = ox * k; pushZ = oz * k;
          } else {
            const px = o.hx - Math.abs(lx) + R, pz = o.hz - Math.abs(lz) + R;
            if (px < pz) { pushX = (lx >= 0 ? 1 : -1) * px; pushZ = 0; }
            else { pushX = 0; pushZ = (lz >= 0 ? 1 : -1) * pz; }
          }
          pos[0] += c * pushX + s * pushZ;
          pos[2] += -s * pushX + c * pushZ;
        }
        for (const o of cyls) {
          const top = o.cy + o.hy;
          if (feetY >= top - STEP_H) continue;
          const dx = pos[0] - o.cx, dz = pos[2] - o.cz;
          const rr = o.r + R;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr && d2 > 1e-8) {
            const d = Math.sqrt(d2), k = (rr - d) / d;
            pos[0] += dx * k; pos[2] += dz * k;
          }
        }
      }
    }

    _groundYAt(x, z, feetY) {
      let g = this.scene.terrainHeight(x, z);
      const obbs = this.scene.colliders.obbs;
      for (const o of obbs) {
        const top = o.cy + o.hy;
        if (top > feetY + 0.55) continue;
        const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
        const dx = x - o.cx, dz = z - o.cz;
        const lx = c * dx - s * dz, lz = s * dx + c * dz;
        if (Math.abs(lx) <= o.hx + 0.22 && Math.abs(lz) <= o.hz + 0.22 && top > g) g = top;
      }
      for (const o of this.scene.colliders.cylinders) {
        const top = o.cy + o.hy;
        if (top > feetY + 0.55) continue;
        const dx = x - o.cx, dz = z - o.cz;
        if (dx * dx + dz * dz < (o.r * 0.85) * (o.r * 0.85) && top > g) g = top;
      }
      return g;
    }

    /* ============================================================
     * Weapon
     * ============================================================ */
    _startReload() {
      const p = this.player;
      if (p.reloading || p.ammo === p.magSize) return;
      p.reloading = true;
      p.reloadTimer = 1.55;
      p.reloadEndSound = false;
      this.audio.play('reloadStart');
    }

    _updateWeapon(dt) {
      const p = this.player;
      this.shotCooldown = Math.max(0, this.shotCooldown - dt);
      if (this.flashTimer > 0) this.flashTimer -= dt;
      this.kick = damp(this.kick, 0, 14, dt);
      this.swayX = damp(this.swayX, 0, 8, dt);
      this.swayY = damp(this.swayY, 0, 8, dt);
      this.bloom = Math.max(0, this.bloom - dt * 0.022);

      if (p.reloading) {
        p.reloadTimer -= dt;
        if (!p.reloadEndSound && p.reloadTimer < 0.42) {
          p.reloadEndSound = true;
          this.audio.play('reloadEnd');
        }
        if (p.reloadTimer <= 0) {
          p.reloading = false;
          p.ammo = p.magSize;
        }
      } else if (this.input.fire && this.shotCooldown <= 0 && this.state === 'playing') {
        if (p.ammo > 0) {
          this._shoot();
        } else {
          this.audio.play('empty');
          this.shotCooldown = 0.25;
          this._startReload();
        }
      }
    }

    _shoot() {
      const p = this.player;
      p.ammo--;
      this.shotsFired++;
      this.shotCooldown = 0.105;
      this.flashTimer = 0.055;
      this.flashSeed = Math.random() * 10;
      this.kick = Math.min(1.35, this.kick + 0.62);

      const aim = this._aim;
      const moving = Math.hypot(p.vel[0], p.vel[2]);
      const spread = lerp(0.0052, 0.0011, this.adsT) + this.bloom + moving * 0.00022 + (p.onGround ? 0 : 0.0045);
      this.bloom = Math.min(0.011, this.bloom + lerp(0.0022, 0.0012, this.adsT));
      const ang = Math.random() * TAU;
      const rad = Math.sqrt(Math.random()) * spread;
      const dir = vec3.normalize([
        aim.forward[0] + aim.right[0] * Math.cos(ang) * rad + aim.up[0] * Math.sin(ang) * rad,
        aim.forward[1] + aim.right[1] * Math.cos(ang) * rad + aim.up[1] * Math.sin(ang) * rad,
        aim.forward[2] + aim.right[2] * Math.cos(ang) * rad + aim.up[2] * Math.sin(ang) * rad
      ]);
      const origin = this._eyePos;
      const worldHit = this._raycastWorld(origin, dir, 140, 0.45);
      const enemyHit = this._raycastEnemies(origin, dir, Math.min(worldHit.t, 130));
      const start = this._weaponInfo && this._weaponInfo.muzzle ? this._weaponInfo.muzzle : [
        origin[0] + dir[0] * 0.9 + aim.right[0] * 0.16 - aim.up[0] * 0.12,
        origin[1] + dir[1] * 0.9 + aim.right[1] * 0.16 - aim.up[1] * 0.12,
        origin[2] + dir[2] * 0.9 + aim.right[2] * 0.16 - aim.up[2] * 0.12
      ];
      let endPoint;
      if (enemyHit) {
        this.shotsHit++;
        const isCrit = enemyHit.point[1] > enemyHit.enemy.pos[1] + 0.16;
        endPoint = enemyHit.point;
        this._damageEnemy(enemyHit.enemy, isCrit ? 51 : 34, enemyHit.point, isCrit, dir);
      } else {
        endPoint = [origin[0] + dir[0] * worldHit.t, origin[1] + dir[1] * worldHit.t, origin[2] + dir[2] * worldHit.t];
        // impact sparks & dust
        const n = vec3.scale(dir, -1);
        this._spawnSparks(endPoint, n, 7, [2.6, 1.9, 1.2], 3.2, 0.045, 0.28);
        this._spawnSparks(endPoint, n, 3, [0.7, 0.62, 0.5], 1.4, 0.11, 0.45, true);
        this.audio.play('impact');
      }
      this.tracers.push({ a: start, b: endPoint, life: 0.065, maxLife: 0.065, color: [3.4, 1.8, 0.62] });
      this.recoilPitch += (0.0076 + Math.random() * 0.0036) * lerp(1, 0.7, this.adsT);
      this.recoilYaw += (Math.random() - 0.5) * 0.007 * lerp(1, 0.6, this.adsT);
      this.shake = Math.min(1, this.shake + 0.05);
      this.audio.play('shoot');
      if (p.ammo === 0) this._startReload();
    }

    _computeWeaponTransform() {
      const p = this.player;
      const ads = this.adsT;
      const reload = p.reloading ? clamp(1 - p.reloadTimer / 1.55, 0, 1) : 0;
      const rs = reload > 0 ? Math.sin(Math.min(1, reload * 1.08) * PI) : 0;
      const bobScale = this.moveAmt * (1 - ads * 0.72);
      const t = this.time;
      // base hip / ads positions (view space, camera looks -Z)
      let px = lerp(0.27, 0.0, ads) + this.swayX * (1 - ads * 0.6);
      let py = lerp(-0.26, -0.154, ads) + this.swayY * (1 - ads * 0.6) + Math.sin(t * 1.7) * 0.003 * (1 - ads * 0.6);
      let pz = lerp(-0.46, -0.37, ads);
      let rx = lerp(0.0, 0.0, ads), ry = lerp(0.035, 0.0, ads), rz = 0;
      // walk bob
      px += Math.cos(p.walkPhase) * 0.011 * bobScale;
      py += Math.abs(Math.sin(p.walkPhase)) * -0.013 * bobScale + Math.sin(t * 2.1) * 0.003 * bobScale;
      rz += Math.cos(p.walkPhase) * 0.015 * bobScale;
      // look sway
      ry += -this.swayX * 5.5;
      rx += -this.swayY * 4.0;
      // sprint carry
      const sprintT = (p.sprinting && this.moveAmt > 0.4) ? 1 : 0;
      px = lerp(px, px - 0.025, sprintT * (1 - ads));
      py = lerp(py, py - 0.03, sprintT * (1 - ads));
      ry = lerp(ry, ry + 0.34, sprintT * (1 - ads));
      rz = lerp(rz, rz - 0.14, sprintT * (1 - ads));
      // recoil kick
      pz += this.kick * 0.052 * (1 - ads * 0.35);
      rx += this.kick * 0.085 * (1 - ads * 0.3);
      ry += this.kick * 0.018;
      rz += this.kick * 0.02;
      // reload dip
      py -= 0.14 * rs;
      rx -= 0.5 * rs;
      rz += 0.62 * rs;
      // landing dip
      py -= this.landDip * 0.5;

      const local = m4.compose(px, py, pz, rx, ry, rz);
      const camera = this._currentCamera;
      if (!camera) return null;
      const camWorld = m4.invert(camera.view);
      const model = m4.mul(camWorld, local);
      const muzzle = m4.transformPoint(model, this.weaponMuzzleLocal);
      return { local, model, muzzle, ads, rz, px, py, pz };
    }

    /* ============================================================
     * Raycasting
     * ============================================================ */
    _raycastWorld(origin, dir, maxDist, terrainStep = 0.5) {
      let bestT = maxDist;
      const colliders = this.scene.colliders;
      const ox = origin[0], oy = origin[1], oz = origin[2];
      const dx = dir[0], dy = dir[1], dz = dir[2];
      // OBB slabs
      for (const o of colliders.obbs) {
        const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
        const rx0 = ox - o.cx, rz0 = oz - o.cz;
        const lo = [c * rx0 - s * rz0, oy - o.cy, s * rx0 + c * rz0];
        const ld = [c * dx - s * dz, dy, s * dx + c * dz];
        const h = [o.hx, o.hy, o.hz];
        let tmin = 0.0, tmax = bestT, ok = true;
        for (let a = 0; a < 3; a++) {
          if (Math.abs(ld[a]) < 1e-7) {
            if (Math.abs(lo[a]) > h[a]) { ok = false; break; }
          } else {
            let t1 = (-h[a] - lo[a]) / ld[a], t2 = (h[a] - lo[a]) / ld[a];
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tmin) tmin = t1;
            if (t2 < tmax) tmax = t2;
            if (tmin > tmax) { ok = false; break; }
          }
        }
        if (ok && tmax > 0.01 && tmin > 0.01 && tmin < bestT) bestT = tmin;
      }
      // vertical cylinders
      const a2 = dx * dx + dz * dz;
      if (a2 > 1e-8) {
        for (const o of colliders.cylinders) {
          const mx = ox - o.cx, mz = oz - o.cz;
          const b = mx * dx + mz * dz;
          const cc = mx * mx + mz * mz - o.r * o.r;
          const disc = b * b - a2 * cc;
          if (disc < 0) continue;
          const sq = Math.sqrt(disc);
          const t1 = (-b - sq) / a2;
          if (t1 > 0.01 && t1 < bestT) {
            const y = oy + dy * t1;
            if (y >= o.cy - o.hy && y <= o.cy + o.hy) bestT = t1;
          }
        }
      }
      // terrain raymarch
      if (Math.abs(dy) > 1e-5 || oy < 80) {
        let prevT = 0.2;
        let prevDiff = oy + dy * prevT - this.scene.terrainHeight(ox + dx * prevT, oz + dz * prevT);
        let t = prevT + terrainStep;
        let hitT = -1;
        while (t < bestT) {
          const px = ox + dx * t, pz = oz + dz * t;
          const diff = oy + dy * t - this.scene.terrainHeight(px, pz);
          if (diff <= 0 && prevDiff > 0) {
            let lo = prevT, hi = t;
            for (let k = 0; k < 6; k++) {
              const mid = (lo + hi) * 0.5;
              const md = oy + dy * mid - this.scene.terrainHeight(ox + dx * mid, oz + dz * mid);
              if (md <= 0) hi = mid; else lo = mid;
            }
            hitT = (lo + hi) * 0.5;
            break;
          }
          prevT = t; prevDiff = diff;
          t += terrainStep;
        }
        if (hitT > 0 && hitT < bestT) bestT = hitT;
      }
      return { t: bestT };
    }

    _raycastEnemies(origin, dir, maxDist) {
      let best = null, bestT = maxDist;
      for (const en of this.enemies) {
        if (en.dead || en.spawnT < 0.15) continue;
        const ox = en.pos[0] - origin[0], oy = en.pos[1] - origin[1], oz = en.pos[2] - origin[2];
        const tca = ox * dir[0] + oy * dir[1] + oz * dir[2];
        if (tca < 0) continue;
        const d2 = ox * ox + oy * oy + oz * oz - tca * tca;
        const r = 0.78;
        if (d2 > r * r) continue;
        const thc = Math.sqrt(r * r - d2);
        let t = tca - thc;
        if (t < 0.1) t = tca + thc;
        if (t > 0 && t < bestT) {
          bestT = t;
          best = {
            enemy: en, t,
            point: [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t]
          };
        }
      }
      return best;
    }

    _hasLOS(from, to) {
      const d = vec3.sub(to, from);
      const dist = vec3.len(d);
      if (dist < 0.1) return true;
      const dir = vec3.scale(d, 1 / dist);
      const hit = this._raycastWorld(from, dir, dist - 0.35, 1.2);
      return hit.t >= dist - 0.35;
    }

    /* ============================================================
     * Enemies & waves
     * ============================================================ */
    _updateWaves(dt) {
      if (this.state !== 'playing') return;
      if (this.introTimer > 0) {
        this.introTimer -= dt;
        if (this.introTimer <= 0) this._startWave(0);
      }
      if (this.waveActive) {
        if (this.spawnQueue.length > 0) {
          this.spawnTimer -= dt;
          const alive = this.enemies.filter((e) => !e.dead).length;
          if (this.spawnTimer <= 0 && alive < 5) {
            this._spawnEnemy(this.spawnQueue.pop());
            this.spawnTimer = 0.85;
          }
        }
        const alive = this.enemies.filter((e) => !e.dead).length;
        if (this.spawnQueue.length === 0 && alive === 0 && this.waveActive) {
          this.waveActive = false;
          if (this.wave < this.waves.length - 1) {
            this.betweenWaves = true;
            this.waveDelay = 3.2;
            this._banner('波次肃清', `下一波即将到来`, 2.2);
            this.audio.play('clear');
          } else {
            this.winTimer = 1.6;
          }
        }
      }
      if (this.betweenWaves) {
        this.waveDelay -= dt;
        if (this.waveDelay <= 0) {
          this.betweenWaves = false;
          this._startWave(this.wave + 1);
        }
      }
      if (this.winTimer > 0) {
        this.winTimer -= dt;
        if (this.winTimer <= 0) this._win();
      }
    }

    _startWave(index) {
      this.wave = index;
      const cfg = this.waves[index];
      this.waveCfg = cfg;
      this.waveActive = true;
      this.spawnQueue = [];
      for (let i = 0; i < cfg.count; i++) this.spawnQueue.push(cfg);
      this.spawnTimer = 0.4;
      const titles = ['清除来袭的侦察无人机', '敌方火力增强 · 注意走位', '最终波次 · 坚守阵地'];
      this._banner(`第 ${index + 1} / ${this.waves.length} 波`, titles[index], 2.4);
      this.audio.play('wave');
    }

    _spawnEnemy(cfg) {
      const pts = this.scene.spawnPoints;
      const p = this.player;
      let best = null, bestScore = -1;
      for (let tries = 0; tries < 8; tries++) {
        const pt = pts[Math.floor(Math.random() * pts.length)];
        const d = Math.hypot(pt[0] - p.pos[0], pt[2] - p.pos[2]);
        if (d > 11 && d > bestScore) {
          // prefer off-screen-ish spawns but keep variety
          bestScore = d; best = pt;
        }
      }
      if (!best) best = pts[Math.floor(Math.random() * pts.length)];
      const hoverH = 1.42 + Math.random() * 0.45;
      const en = {
        pos: [best[0], best[1] + hoverH, best[2]],
        hp: cfg.hp, maxHp: cfg.hp,
        speed: cfg.speed * (0.88 + Math.random() * 0.24),
        fireInterval: cfg.fireInterval * (0.86 + Math.random() * 0.28),
        damage: cfg.damage, boltSpeed: cfg.boltSpeed,
        hoverH, attackTimer: 1.0 + Math.random() * 1.4,
        strafeDir: Math.random() < 0.5 ? -1 : 1, strafeTimer: 1.5 + Math.random() * 2.5,
        bobPhase: Math.random() * TAU, yaw: Math.random() * TAU,
        hitFlash: 0, spawnT: 0, dead: false, deathT: 0, radius: 0.78,
        lostLosTimer: 0
      };
      this.enemies.push(en);
      // dynamic GI model: ellipsoid SDF + surface cache tile, updated while the drone moves
      en.giModel = this.renderer.giRegisterDynamic({
        shape: 'ellipsoid', center: en.pos, half: [1.05, 0.82, 1.05],
        color: [0.24, 0.28, 0.36], style: 1
      });
      this.audio.play('spawn');
      // spawn burst
      this._spawnSparks(en.pos, [0, 1, 0], 10, [0.4, 1.2, 1.6], 2.4, 0.05, 0.5);
    }

    _updateEnemies(dt) {
      const p = this.player;
      const playerChest = [p.pos[0], p.pos[1] + 1.05, p.pos[2]];
      const alive = [];
      for (const en of this.enemies) {
        if (en.dead) {
          en.deathT += dt;
          if (en.deathT > 0.65) en.hidden = true;
          continue;
        }
        alive.push(en);
        en.spawnT += dt;
        if (en.hitFlash > 0) en.hitFlash -= dt;
        const dx = playerChest[0] - en.pos[0], dz = playerChest[2] - en.pos[2];
        const dist = Math.hypot(dx, dz) || 0.001;
        const dirX = dx / dist, dirZ = dz / dist;
        en.yaw += angleDiff(en.yaw, Math.atan2(dirX, dirZ)) * Math.min(1, dt * 6);

        // strafe / range keeping
        en.strafeTimer -= dt;
        if (en.strafeTimer <= 0) {
          en.strafeDir = Math.random() < 0.5 ? -1 : 1;
          en.strafeTimer = 1.8 + Math.random() * 3.0;
        }
        const radial = clamp((dist - 9.5) * 0.35, -1, 1);
        const tangX = -dirZ * en.strafeDir, tangZ = dirX * en.strafeDir;
        let mvx = dirX * radial + tangX * 0.78;
        let mvz = dirZ * radial + tangZ * 0.78;
        const ml = Math.hypot(mvx, mvz) || 1;
        mvx /= ml; mvz /= ml;
        // separation from other enemies
        for (const other of this.enemies) {
          if (other === en || other.dead) continue;
          const sx = en.pos[0] - other.pos[0], sz = en.pos[2] - other.pos[2];
          const sd = Math.hypot(sx, sz);
          if (sd < 2.6 && sd > 0.001) {
            mvx += (sx / sd) * (2.6 - sd) * 0.7;
            mvz += (sz / sd) * (2.6 - sd) * 0.7;
          }
        }
        const mvl = Math.hypot(mvx, mvz) || 1;
        mvx /= mvl; mvz /= mvl;
        const step = en.speed * dt * (en.spawnT < 0.45 ? 0.2 : 1);
        const cx = en.pos[0], cz = en.pos[2];
        const targetY = this.scene.terrainHeight(en.pos[0], en.pos[2]) + en.hoverH;
        let nx = cx + mvx * step, nz = cz + mvz * step;
        if (this._enemyBlocked(nx, nz, en)) {
          // try sliding or reversing orbit direction
          if (!this._enemyBlocked(cx + tangX * en.strafeDir * step, cz + tangZ * en.strafeDir * step, en)) {
            nx = cx + tangX * en.strafeDir * step;
            nz = cz + tangZ * en.strafeDir * step;
          } else if (!this._enemyBlocked(cx - tangX * en.strafeDir * step, cz - tangZ * en.strafeDir * step, en)) {
            nx = cx - tangX * en.strafeDir * step;
            nz = cz - tangZ * en.strafeDir * step;
          } else {
            nx = cx; nz = cz;
            en.strafeDir *= -1;
            en.strafeTimer = 1.5 + Math.random() * 2;
          }
        }
        const gy = this.scene.terrainHeight(nx, nz);
        en.pos[0] = nx; en.pos[2] = nz;
        const bob = Math.sin(this.time * 2.1 + en.bobPhase) * 0.13;
        en.pos[1] = damp(en.pos[1], gy + en.hoverH + bob, 5, dt);
        if (en.giModel) this.renderer.giMoveDynamic(en.giModel, en.pos);

        // attack
        en.attackTimer -= dt;
        const eye = [en.pos[0] + dirX * 0.55, en.pos[1] + 0.02, en.pos[2] + dirZ * 0.55];
        if (en.attackTimer <= 0 && en.spawnT > 0.7) {
          const canSee = this._hasLOS(eye, playerChest) && dist < 30;
          if (canSee) {
            this._enemyFire(en, eye, playerChest);
            en.attackTimer = en.fireInterval * (0.82 + Math.random() * 0.35);
          } else {
            en.attackTimer = 0.35;
          }
        }
      }
    }

    _enemyBlocked(x, z, en) {
      if (Math.hypot(x, z) > this.scene.arenaRadius + 1.0) return true;
      const r = 0.85;
      const y = en.pos[1];
      for (const o of this.scene.colliders.obbs) {
        const top = o.cy + o.hy, bottom = o.cy - o.hy;
        if (y + 0.55 < bottom || y - 0.55 > top) continue;
        const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
        const dx = x - o.cx, dz = z - o.cz;
        const lx = c * dx - s * dz, lz = s * dx + c * dz;
        const qx = clamp(lx, -o.hx, o.hx), qz = clamp(lz, -o.hz, o.hz);
        const ox = lx - qx, oz = lz - qz;
        if (ox * ox + oz * oz < r * r) return true;
      }
      for (const o of this.scene.colliders.cylinders) {
        const top = o.cy + o.hy, bottom = o.cy - o.hy;
        if (y + 0.55 < bottom || y - 0.55 > top) continue;
        const dx = x - o.cx, dz = z - o.cz;
        const rr = o.r + r;
        if (dx * dx + dz * dz < rr * rr) return true;
      }
      return false;
    }

    _enemyFire(en, eye, target) {
      // slight inaccuracy & lead
      const p = this.player;
      const lead = 0.18;
      const tx = target[0] + p.vel[0] * lead + (Math.random() - 0.5) * 1.15;
      const ty = target[1] + (Math.random() - 0.5) * 0.62;
      const tz = target[2] + p.vel[2] * lead + (Math.random() - 0.5) * 1.15;
      const dir = vec3.normalize([tx - eye[0], ty - eye[1], tz - eye[2]]);
      const speed = en.boltSpeed;
      this.bolts.push({
        pos: [eye[0] + dir[0] * 0.55, eye[1] + dir[1] * 0.55, eye[2] + dir[2] * 0.55],
        vel: [dir[0] * speed, dir[1] * speed, dir[2] * speed],
        life: 4.0, damage: en.damage, radius: 0.16
      });
      // muzzle glow
      this._spawnSparks(eye, dir, 3, [4.0, 1.5, 0.5], 3.0, 0.06, 0.12);
      this.audio.play('enemyShoot');
    }

    _updateBolts(dt) {
      const p = this.player;
      const pc = [p.pos[0], p.pos[1] + 1.02, p.pos[2]];
      for (let i = this.bolts.length - 1; i >= 0; i--) {
        const b = this.bolts[i];
        const prev = b.pos;
        const speed = vec3.len(b.vel);
        const dir = vec3.scale(b.vel, 1 / speed);
        const dist = speed * dt;
        const next = vec3.addScaled(prev, b.vel, dt);
        // player hit: distance from segment to player center
        const rel = vec3.sub(pc, prev);
        const proj = clamp(vec3.dot(rel, dir), 0, dist);
        const closest = vec3.addScaled(prev, dir, proj);
        const pd = vec3.dist(closest, pc);
        const worldHit = this._raycastWorld(prev, dir, dist, 0.35);
        let remove = false;
        if (worldHit.t < dist) {
          const hp = vec3.addScaled(prev, dir, worldHit.t);
          this._spawnSparks(hp, vec3.scale(dir, -1), 7, [3.6, 1.3, 0.45], 3.2, 0.05, 0.35);
          remove = true;
        }
        if (pd < 0.62 + b.radius && proj <= dist + 0.2) {
          this._damagePlayer(b.damage, closest);
          this._spawnSparks(closest, vec3.scale(dir, -1), 8, [4.0, 1.6, 0.6], 3.0, 0.055, 0.3);
          remove = true;
        }
        if (remove) {
          this.bolts.splice(i, 1);
          continue;
        }
        b.pos = next;
        b.life -= dt;
        if (b.life <= 0) this.bolts.splice(i, 1);
      }
    }

    _damageEnemy(enemy, dmg, hitPoint, isCrit, dir) {
      if (enemy.dead) return;
      enemy.hp -= dmg;
      enemy.hitFlash = 0.09;
      const n = vec3.scale(dir, -1);
      this._spawnSparks(hitPoint, n, 8, isCrit ? [4.5, 3.4, 1.4] : [0.8, 2.6, 3.6], 3.6, 0.05, 0.32);
      if (enemy.hp <= 0) {
        this._killEnemy(enemy, isCrit);
      } else {
        this.audio.play(isCrit ? 'crit' : 'hit');
        this._hitmarker(isCrit ? 'crit' : 'hit');
      }
    }

    _killEnemy(enemy, isCrit) {
      if (enemy.dead) return;
      enemy.dead = true;
      enemy.deathT = 0;
      enemy.hp = 0;
      // destroyed drone: remove its SDF from the global distance field + free surface cache tile
      if (enemy.giModel) { this.renderer.giRemoveDynamic(enemy.giModel); enemy.giModel = null; }
      this.kills++;
      const gain = 100 + Math.max(0, this.wave) * 20 + (isCrit ? 40 : 0);
      this.score += gain;
      this._addKillFeed(`无人机击毁  +${gain}${isCrit ? '  暴击' : ''}`);
      this._explode(enemy.pos);
      this.timedLights.push({
        pos: [enemy.pos[0], enemy.pos[1], enemy.pos[2]], color: [1.0, 0.52, 0.2],
        intensity: 65, radius: 15, life: 0.45, maxLife: 0.45
      });
      this.audio.play('explosion');
      this.audio.play('kill');
      this._hitmarker('kill');
      this.shake = Math.min(1, this.shake + 0.28);
    }

    _explode(pos) {
      // fireball glow points
      for (let i = 0; i < 5; i++) {
        this.particles.push({
          pos: [pos[0] + (Math.random() - 0.5) * 0.7, pos[1] + (Math.random() - 0.5) * 0.6, pos[2] + (Math.random() - 0.5) * 0.7],
          vel: [(Math.random() - 0.5) * 1.5, 0.6 + Math.random() * 1.5, (Math.random() - 0.5) * 1.5],
          life: 0.25 + Math.random() * 0.2, maxLife: 0.45,
          size: 1.5 + Math.random() * 1.3, color: [4.5, 1.8, 0.55], gravity: -1.5, drag: 2.5
        });
      }
      // sparks
      for (let i = 0; i < 26; i++) {
        const d = vec3.normalize([Math.random() * 2 - 1, Math.random() * 1.5 - 0.3, Math.random() * 2 - 1]);
        const sp = 3 + Math.random() * 7;
        this.particles.push({
          pos: [pos[0], pos[1], pos[2]],
          vel: [d[0] * sp, d[1] * sp + 1.5, d[2] * sp],
          life: 0.35 + Math.random() * 0.55, maxLife: 0.9,
          size: 0.055 + Math.random() * 0.05,
          color: Math.random() < 0.5 ? [4.5, 1.7, 0.5] : [4.2, 3.0, 1.2],
          gravity: 9, drag: 1.2
        });
      }
      // smoke-like dim puffs
      for (let i = 0; i < 6; i++) {
        this.particles.push({
          pos: [pos[0] + (Math.random() - 0.5) * 0.6, pos[1] + (Math.random() - 0.5) * 0.4, pos[2] + (Math.random() - 0.5) * 0.6],
          vel: [(Math.random() - 0.5) * 1.6, 0.6 + Math.random() * 1.2, (Math.random() - 0.5) * 1.6],
          life: 0.7 + Math.random() * 0.5, maxLife: 1.2,
          size: 0.45 + Math.random() * 0.4, color: [0.28, 0.2, 0.14], gravity: -0.5, drag: 1.6
        });
      }
    }

    _damagePlayer(amount, from) {
      const p = this.player;
      if (this.state !== 'playing') return;
      p.lastDamage = this.time;
      let remaining = amount;
      if (p.shield > 0) {
        const absorbed = Math.min(p.shield, remaining);
        p.shield -= absorbed;
        remaining -= absorbed;
      }
      if (remaining > 0) p.health -= remaining;
      this.damageFlash = Math.min(1.2, this.damageFlash + 0.55 + amount * 0.02);
      this.shake = Math.min(1, this.shake + 0.35);
      // hit direction slight camera nudge
      this.audio.play('hurt');
      if (p.health <= 0) {
        p.health = 0;
        this._die();
      }
    }

    _die() {
      if (this.state !== 'playing') return;
      this.state = 'dead';
      this.deathT = 0;
      this.input.fire = false; this.input.ads = false;
      this.audio.play('lose');
      this._unlock();
      this.el.waveBanner.classList.remove('show');
      const stats = this._stats();
      this._showOverlay('dead', stats);
    }

    _win() {
      if (this.state !== 'playing') return;
      this.state = 'won';
      this.winT = 0;
      this.input.fire = false; this.input.ads = false;
      this.audio.play('win');
      this._unlock();
      this.el.waveBanner.classList.remove('show');
      this._showOverlay('won', this._stats());
    }

    _stats() {
      const acc = this.shotsFired > 0 ? Math.round((this.shotsHit / this.shotsFired) * 100) : 0;
      return {
        score: this.score, kills: this.kills, accuracy: acc,
        time: this.gameTime, wave: Math.max(0, this.wave)
      };
    }

    /* ============================================================
     * Particles / tracers / lights
     * ============================================================ */
    _spawnSparks(pos, normal, count, color, speed, size, life, soft = false) {
      const n = vec3.normalize(normal || [0, 1, 0]);
      for (let i = 0; i < count; i++) {
        const rnd = vec3.normalize([Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1]);
        const d = vec3.normalize([n[0] + rnd[0] * 0.9, n[1] + rnd[1] * 0.9 + 0.25, n[2] + rnd[2] * 0.9]);
        const sp = speed * (0.35 + Math.random() * 0.9);
        this.particles.push({
          pos: [pos[0] + d[0] * 0.05, pos[1] + d[1] * 0.05, pos[2] + d[2] * 0.05],
          vel: [d[0] * sp, d[1] * sp + (soft ? 0.5 : 0), d[2] * sp],
          life: life * (0.55 + Math.random() * 0.75), maxLife: life * 1.3,
          size: size * (0.6 + Math.random() * 0.8), color,
          gravity: soft ? -0.3 : 9.5, drag: soft ? 2.2 : 1.0
        });
      }
    }

    _updateParticles(dt) {
      const arr = this.particles;
      for (let i = arr.length - 1; i >= 0; i--) {
        const pt = arr[i];
        pt.life -= dt;
        if (pt.life <= 0) { arr.splice(i, 1); continue; }
        pt.vel[1] -= (pt.gravity || 0) * dt;
        const drag = Math.exp(-(pt.drag || 0) * dt);
        pt.vel[0] *= drag; pt.vel[1] *= drag; pt.vel[2] *= drag;
        pt.pos[0] += pt.vel[0] * dt;
        pt.pos[1] += pt.vel[1] * dt;
        pt.pos[2] += pt.vel[2] * dt;
        const gy = this.scene.terrainHeight(pt.pos[0], pt.pos[2]);
        if (pt.pos[1] < gy + 0.02) { pt.pos[1] = gy + 0.02; pt.vel[1] *= -0.35; pt.vel[0] *= 0.6; pt.vel[2] *= 0.6; }
      }
      if (arr.length > 700) arr.splice(0, arr.length - 700);
    }

    _updateTracers(dt) {
      for (let i = this.tracers.length - 1; i >= 0; i--) {
        const t = this.tracers[i];
        t.life -= dt;
        if (t.life <= 0) this.tracers.splice(i, 1);
      }
    }

    _updateTimedLights(dt) {
      for (let i = this.timedLights.length - 1; i >= 0; i--) {
        const l = this.timedLights[i];
        l.life -= dt;
        if (l.life <= 0) this.timedLights.splice(i, 1);
      }
      this.timedLights = this.timedLights.slice(0, 6);
    }

    _updateAmbientEmbers(dt) {
      const p = this.player;
      const t = this.time;
      for (const e of this.embers) {
        e.pos[0] += (e.vel[0] + Math.sin(t * 0.6 + e.phase) * 0.18) * dt;
        e.pos[1] += (e.vel[1] + Math.sin(t * 0.9 + e.phase * 1.7) * 0.12) * dt;
        e.pos[2] += (e.vel[2] + Math.cos(t * 0.5 + e.phase * 1.3) * 0.18) * dt;
        const gy = this.scene.terrainHeight(e.pos[0], e.pos[2]);
        if (e.pos[1] < gy + 0.15) e.pos[1] = gy + 0.15;
        const dx = e.pos[0] - p.pos[0], dz = e.pos[2] - p.pos[2];
        const dist = Math.hypot(dx, dz);
        if (dist > 26 || e.pos[1] > gy + 12) {
          this.embers[this.embers.indexOf(e)] = Object.assign(e, this._makeEmber(false));
        }
      }
    }

    _updateFeed(dt) {
      if (!this.feedItems) return;
      for (let i = this.feedItems.length - 1; i >= 0; i--) {
        const f = this.feedItems[i];
        f.timer -= dt;
        if (f.timer < 0.5) f.el.style.opacity = Math.max(0, f.timer / 0.5).toFixed(2);
        if (f.timer <= 0) {
          if (f.el.parentNode) f.el.parentNode.removeChild(f.el);
          this.feedItems.splice(i, 1);
        }
      }
    }

    _buildRenderBuffers(camera) {
      let pc = 0, lc = 0;
      const pd = this.pointData, ld = this.lineData;
      const pushPoint = (x, y, z, r, g, b, size) => {
        if (pc >= 1800) return;
        const o = pc * 7;
        pd[o] = x; pd[o + 1] = y; pd[o + 2] = z;
        pd[o + 3] = r; pd[o + 4] = g; pd[o + 5] = b; pd[o + 6] = size;
        pc++;
      };
      const pushLine = (ax, ay, az, bx, by, bz, r, g, b) => {
        if (lc >= 600) return;
        const o = lc * 6;
        ld[o] = ax; ld[o + 1] = ay; ld[o + 2] = az; ld[o + 3] = r; ld[o + 4] = g; ld[o + 5] = b;
        lc++;
        if (lc >= 600) return;
        const o2 = lc * 6;
        ld[o2] = bx; ld[o2 + 1] = by; ld[o2 + 2] = bz; ld[o2 + 3] = r; ld[o2 + 4] = g; ld[o2 + 5] = b;
        lc++;
      };
      const cx = camera.pos[0], cy = camera.pos[1], cz = camera.pos[2];
      // ambient embers / dust motes
      if (this.state !== 'paused') {
        const t = this.time;
        for (const e of this.embers) {
          const dx = e.pos[0] - cx, dy = e.pos[1] - cy, dz = e.pos[2] - cz;
          const dist = Math.hypot(dx, dy, dz);
          if (dist > 30) continue;
          const twinkle = 0.45 + 0.45 * Math.sin(t * 1.8 + e.phase * 3.0);
          const fade = smoothstep(0.4, 1.8, dist) * (1 - smoothstep(24, 30, dist)) * twinkle;
          if (e.warm) pushPoint(e.pos[0], e.pos[1], e.pos[2], 1.25 * fade, 0.7 * fade, 0.32 * fade, e.size);
          else pushPoint(e.pos[0], e.pos[1], e.pos[2], 0.8 * fade, 0.72 * fade, 0.6 * fade, e.size * 0.8);
        }
      }
      // particles
      for (const pt of this.particles) {
        const k = clamp(pt.life / pt.maxLife, 0, 1);
        const a = Math.pow(k, 0.7);
        const s = pt.size * (0.45 + 0.55 * k);
        pushPoint(pt.pos[0], pt.pos[1], pt.pos[2], pt.color[0] * a, pt.color[1] * a, pt.color[2] * a, s);
      }
      // tracers
      for (const tr of this.tracers) {
        const k = clamp(tr.life / tr.maxLife, 0, 1);
        pushLine(tr.a[0], tr.a[1], tr.a[2], tr.b[0], tr.b[1], tr.b[2], tr.color[0] * k, tr.color[1] * k, tr.color[2] * k);
        // also bright dots along tracer
        pushPoint(tr.b[0], tr.b[1], tr.b[2], 2.6 * k, 1.2 * k, 0.4 * k, 0.16);
      }
      // plasma bolts
      const boltLights = [];
      for (const b of this.bolts) {
        const sp = vec3.len(b.vel);
        const dir = vec3.scale(b.vel, 1 / sp);
        const tail = vec3.addScaled(b.pos, dir, -0.65);
        pushLine(tail[0], tail[1], tail[2], b.pos[0], b.pos[1], b.pos[2], 2.6, 0.85, 0.22);
        const pulse = 0.85 + 0.25 * Math.sin(this.time * 26 + b.life * 9);
        pushPoint(b.pos[0], b.pos[1], b.pos[2], 4.8 * pulse, 1.6 * pulse, 0.45 * pulse, 0.62);
        pushPoint(b.pos[0], b.pos[1], b.pos[2], 1.8 * pulse, 0.8 * pulse, 0.3 * pulse, 1.15);
      }
      // nearest bolts cast dynamic light
      const sorted = this.bolts.slice().sort((a, b) => vec3.dist(a.pos, camera.pos) - vec3.dist(b.pos, camera.pos)).slice(0, 2);
      for (const b of sorted) {
        boltLights.push({ pos: b.pos, color: [1.0, 0.45, 0.16], intensity: 7, radius: 7 });
      }
      return { pointCount: pc, lineCount: lc, boltLights };
    }

    /* ============================================================
     * Render frame
     * ============================================================ */
    _buildCamera(pos, yaw, pitch, fovY, roll = 0, extraYaw = 0, extraPitch = 0) {
      const y = yaw + extraYaw, pt = clamp(pitch + extraPitch, -1.5, 1.5);
      const cp = Math.cos(pt), sp = Math.sin(pt);
      const cy = Math.cos(y), sy = Math.sin(y);
      const forward = [-sy * cp, sp, -cy * cp];
      let view = m4.lookAt(pos, [pos[0] + forward[0], pos[1] + forward[1], pos[2] + forward[2]], [0, 1, 0]);
      if (roll) view = m4.mul(m4.rotationZ(roll), view);
      const aspect = this.renderer.width / this.renderer.height;
      const proj = m4.perspective(fovY, aspect, NEAR, FAR);
      const right = [view[0], view[4], view[8]];
      const up = [view[1], view[5], view[9]];
      const fwd = [-view[2], -view[6], -view[10]];
      return {
        pos: [pos[0], pos[1], pos[2]], view, proj, invProj: m4.invert(proj),
        fovY, aspect, near: NEAR, far: FAR, forward: fwd, right, up
      };
    }

    _renderFrame(dt) {
      const state = this.state;
      const p = this.player;
      let camera;
      if (state === 'menu') {
        const a = 0.72 + Math.sin(this.time * 0.045) * 0.85;
        const rad = 13.2;
        const px = Math.sin(a) * rad, pz = Math.cos(a) * rad - 2.2;
        const gy = this.scene.terrainHeight(px, pz);
        const py = Math.max(gy + 1.2, 4.6 + Math.sin(this.time * 0.11) * 0.5);
        const look = [Math.sin(a * 0.5) * 3.0, 2.5, -8.5];
        const fovY = 58 * PI / 180;
        const view = m4.lookAt([px, py, pz], look, [0, 1, 0]);
        const aspect = this.renderer.width / this.renderer.height;
        const proj = m4.perspective(fovY, aspect, NEAR, FAR);
        camera = {
          pos: [px, py, pz], view, proj, invProj: m4.invert(proj), fovY, aspect, near: NEAR, far: FAR,
          right: [view[0], view[4], view[8]], up: [view[1], view[5], view[9]], forward: [-view[2], -view[6], -view[10]]
        };
      } else if (state === 'paused' && this._frozenCamera) {
        camera = this._frozenCamera;
      } else {
        const shake = this.shake;
        const sy = Math.sin(this.time * 83) * shake * 0.009;
        const sp = Math.cos(this.time * 97) * shake * 0.009;
        const yawEff = p.yaw + this.recoilYaw;
        const pitchEff = clamp(p.pitch + this.recoilPitch, -1.45, 1.45);
        let eye = this._eyePos && state !== 'paused' ? this._eyePos : [p.pos[0], p.pos[1] + EYE, p.pos[2]];
        let roll = this.roll;
        let deathPitch = 0, deathRoll = 0;
        if (state === 'dead') {
          const t = smoothstep(0, 0.9, this.deathT);
          eye = [p.pos[0], p.pos[1] + lerp(EYE, 0.35, t), p.pos[2]];
          deathPitch = -0.35 * t;
          deathRoll = 0.75 * t;
        }
        const fovY = lerp(BASE_FOV, ADS_FOV, this.adsT) + (p.sprinting ? 0.045 : 0) + (state === 'dead' ? 0.08 : 0);
        camera = this._buildCamera(eye, yawEff, pitchEff + deathPitch, fovY, roll + deathRoll, sy, sp);
      }
      this._currentCamera = camera;

      // weapon transform
      let weaponInfo = null;
      let weaponFrame = null;
      const showWeapon = state === 'playing' || state === 'paused';
      if (showWeapon) {
        weaponInfo = this._computeWeaponTransform();
        if (weaponInfo) {
          this._weaponInfo = weaponInfo;
          const batches = [];
          const pulse = 1 + 0.16 * Math.sin(this.time * 4.2) + this.kick * 0.25;
          for (const matName of Object.keys(this.weaponBase)) {
            batches.push({
              material: matName, mesh: this.weaponBase[matName], matrix: weaponInfo.model,
              emissive: matName === 'emissiveCyan'
                ? [0.22 * pulse, 1.5 * pulse, 2.2 * pulse]
                : null
            });
          }
          const flashing = this.flashTimer > 0;
          const flashAlpha = flashing ? clamp(this.flashTimer / 0.055, 0, 1) : 0;
          weaponFrame = {
            batches,
            flash: flashing ? {
              active: true, pos: weaponInfo.muzzle, size: 0.085 + 0.035 * flashAlpha,
              alpha: flashAlpha, seed: this.flashSeed, color: [4.4, 1.7, 0.6]
            } : { active: false }
          };
        }
        this._weaponInfo = weaponInfo;
      }

      // dynamic lights
      const dynLights = [];
      if (state === 'playing' || state === 'paused' || state === 'dead' || state === 'won') {
        if (weaponInfo && this.flashTimer > 0 && (state === 'playing')) {
          const fa = clamp(this.flashTimer / 0.055, 0, 1);
          dynLights.push({ pos: weaponInfo.muzzle, color: [1.0, 0.6, 0.25], intensity: 20 * fa, radius: 11 });
        }
        for (const l of this.timedLights) {
          const k = clamp(l.life / l.maxLife, 0, 1);
          dynLights.push({ pos: l.pos, color: l.color, intensity: l.intensity * k, radius: l.radius });
        }
      }

      // enemies render list
      const enemyList = [];
      if (this.state !== 'menu') {
        for (const en of this.enemies) {
          if (en.hidden) continue;
          const s = en.spawnT < 0.5 ? smoothstep(0, 0.5, en.spawnT) : 1;
          let deathDrop = 0, dRot = 0;
          if (en.dead) {
            const k = clamp(en.deathT / 0.65, 0, 1);
            deathDrop = -k * 1.2;
            dRot = k * 1.6;
            if (s <= 0.01) continue;
          }
          const sc = s * (en.dead ? Math.max(0.05, 1 - clamp(en.deathT / 0.65, 0, 1) * 0.35) : 1);
          const tiltX = Math.sin(this.time * 1.7 + en.bobPhase) * 0.05 + dRot;
          const tiltZ = Math.cos(this.time * 1.3 + en.bobPhase) * 0.06;
          const mat = m4.compose(en.pos[0], en.pos[1] + deathDrop, en.pos[2], tiltX, en.yaw, tiltZ, sc, sc, sc);
          const flash = en.hitFlash > 0;
          const parts = [];
          parts.push({ material: 'robotMetal', mesh: this.robotBase.robotMetal, matrix: mat });
          parts.push({ material: 'robotAccent', mesh: this.robotBase.robotAccent, matrix: mat });
          parts.push({
            material: 'robotEmissive', mesh: this.robotBase.robotEmissive, matrix: mat,
            emissive: flash ? [11, 7.5, 3.5] : null
          });
          enemyList.push({ parts });
        }
      }
      if (this.state !== 'menu') {
        const pulse = 1 + 0.18 * Math.sin(this.time * 5.2);
        this.materials.robotEmissive.emissive = [6.5 * pulse, 0.95 * pulse, 0.25 * pulse];
      }

      const buffers = this._buildRenderBuffers(camera);
      for (const bl of buffers.boltLights) dynLights.push(bl);

      // weapon uses current frame camera; note weaponInfo computed before camera was cached? ensure _currentCamera set
      // (weaponModel depends on cameraWorld; weaponInfo was computed using this._currentCamera = camera above)

      const weaponFov = lerp(52 * PI / 180, 44 * PI / 180, this.adsT);
      const frame = {
        camera,
        time: this.time,
        dynamicLights: dynLights,
        enemies: enemyList,
        weapon: weaponFrame,
        weaponFov,
        pointData: this.pointData,
        pointCount: buffers.pointCount,
        lineData: this.lineData,
        lineCount: buffers.lineCount,
        quality: { fogSteps: this.quality.fogSteps, ssrSteps: this.quality.ssrSteps },
        exposure: 1.0,
        bloomStrength: 0.55,
        fogDensity: this.fog.density,
        fogFalloff: this.fog.falloff,
        fogMistDensity: this.fog.mistDensity,
        fogMistHeight: this.fog.mistHeight,
        fogMistThickness: this.fog.mistThickness,
        fogSunStrength: this.fog.sunStrength,
        fogAmbientStrength: this.fog.ambientStrength,
        aoRadius: this.ao.radius,
        aoBias: this.ao.bias,
        aoStrength: this.ao.strength,
        giStrength: this.giStrength,
        giProbeBudget: this.quality.giProbes !== undefined ? this.quality.giProbes : 2,
        giGdfInterval: this.quality.giGdfInterval || 1
      };
      if (this.renderer) this.renderer.render(frame);
      this._lastCamera = camera;
    }

    /* ============================================================
     * HUD
     * ============================================================ */
    _updateHUD(force) {
      const p = this.player, el = this.el;
      const hp = Math.max(0, Math.ceil(p.health));
      const sh = Math.max(0, Math.ceil(p.shield));
      if (force || this._hudHp !== hp) {
        this._hudHp = hp;
        el.healthFill.style.width = clamp(hp, 0, 100) + '%';
        this._setText(el.healthNum, String(hp));
      }
      if (force || this._hudSh !== sh) {
        this._hudSh = sh;
        el.shieldFill.style.width = clamp((sh / p.maxShield) * 100, 0, 100) + '%';
        this._setText(el.shieldNum, String(sh));
      }
      if (force || this._hudAmmo !== p.ammo) {
        this._hudAmmo = p.ammo;
        this._setText(el.ammoNum, String(p.ammo));
        el.ammoNum.classList.toggle('low', p.ammo <= 7);
      }
      const hint = p.reloading ? '换弹中…' : (p.ammo <= 7 ? '按 R 换弹' : '');
      if (this._hudHint !== hint) { this._hudHint = hint; el.reloadHint.textContent = hint; el.reloadHint.classList.toggle('show', !!hint); }
      this._setText(el.scoreVal, String(this.score));
      const waveStr = this.wave < 0 ? '准备' : `${this.wave + 1} / ${this.waves.length}`;
      this._setText(el.waveVal, waveStr);
      const alive = this.enemies.filter((e) => !e.dead).length;
      const remain = this.waveActive ? alive + this.spawnQueue.length : (this.betweenWaves ? 0 : 0);
      this._setText(el.enemiesVal, this.waveActive ? String(remain) : (this.wave < 0 ? '—' : '0'));
      this._setText(el.timeVal, this._formatTime(this.gameTime));

      // crosshair
      const ch = el.crosshair;
      ch.classList.toggle('ads', this.adsT > 0.55);
      const gap = 7 + this.bloom * 950 + this.moveAmt * 2.2 + (p.onGround ? 0 : 5);
      ch.style.setProperty('--gap', gap.toFixed(1) + 'px');

      // damage vignette + low health pulse
      const low = p.health < 35 ? (0.18 + 0.12 * Math.sin(this.time * 5.2)) * (1 - p.health / 35) : 0;
      const vig = clamp(this.damageFlash * 0.75 + low, 0, 1);
      el.damageVignette.style.opacity = vig.toFixed(2);
      el.damageVignette.classList.toggle('shield-hit', p.shield > 0 && this.damageFlash > 0.05);
      el.hud.classList.toggle('low-health', p.health < 35);
    }

    /* ============================================================
     * Debug / automation helpers
     * ============================================================ */
    debugStart() {
      this.audio.init();
      this._beginGame();
    }
    debugAdvance(seconds, dt = 0.05) {
      const steps = Math.min(2000, Math.round(seconds / dt));
      this._timeOffset = (this._timeOffset || 0) + steps * dt;
      for (let i = 0; i < steps; i++) {
        this.time += dt;
        if (this.state === 'playing') this.update(dt);
        else if (this.state === 'dead' || this.state === 'won') this._updateAfterGame(dt);
      }
      this._updateHUD(true);
    }
    debugSetView(yaw, pitch) {
      this.player.yaw = yaw; this.player.pitch = pitch;
    }
    debugKillAll() {
      for (const en of this.enemies) if (!en.dead) this._killEnemy(en, false);
    }
    debugSpawnEnemyAt(x, z) {
      const cfg = this.waveCfg || this.waves[0];
      const gy = this.scene.terrainHeight(x, z);
      const en = {
        pos: [x, gy + 1.5, z], hp: cfg.hp, maxHp: cfg.hp, speed: cfg.speed,
        fireInterval: cfg.fireInterval, damage: cfg.damage, boltSpeed: cfg.boltSpeed,
        hoverH: 1.5, attackTimer: 2.0, strafeDir: 1, strafeTimer: 2.5,
        bobPhase: 0, yaw: 0, hitFlash: 0, spawnT: 1, dead: false, deathT: 0, radius: 0.78
      };
      en.giModel = this.renderer.giRegisterDynamic({
        shape: 'ellipsoid', center: en.pos, half: [1.05, 0.82, 1.05],
        color: [0.24, 0.28, 0.36], style: 1
      });
      this.enemies.push(en);
    }
  }

  window.Game = Game;
})();
