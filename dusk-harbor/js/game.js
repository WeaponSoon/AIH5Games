/* Dusk Harbor — GTA-like open-world sandbox: third-person on foot + arcade driving, traffic, peds, drones, missions.
 * Rendering features reuse the full engine (deferred PBR, CSM, SSR, volumetric height fog, SSAO, SDF-probe GI, Bloom/ACES/FXAA). */
(function () {
  'use strict';
  const { vec3, m4, clamp, lerp, smoothstep, damp, TAU } = window.M;
  const PI = Math.PI;

  const NEAR = 0.15, FAR = 230;
  const FOG_DENSITY = 0.0125, FOG_FALLOFF = 0.036;
  const VEHICLE_BOUND = 44.2;
  const SPEED_TO_KMH = 3.6;

  const QUALITY_PRESETS = {
    low:      { label: '流畅', pixelRatio: 0.72, fogSteps: 22, ssrSteps: 26, maxDpr: 1.0,  giProbes: 1, giGdfInterval: 3 },
    balanced: { label: '均衡', pixelRatio: 1.0,  fogSteps: 34, ssrSteps: 40, maxDpr: 1.35, giProbes: 2, giGdfInterval: 2 },
    high:     { label: '极致', pixelRatio: 1.0,  fogSteps: 48, ssrSteps: 56, maxDpr: 1.75, giProbes: 3, giGdfInterval: 1 }
  };

  const GI_CAR_COLORS = {
    carRed: [0.38, 0.04, 0.03], carBlue: [0.03, 0.07, 0.25], carWhite: [0.42, 0.43, 0.45],
    carYellow: [0.44, 0.31, 0.04], carTeal: [0.04, 0.23, 0.24], carBlack: [0.03, 0.03, 0.035],
    carSilver: [0.3, 0.31, 0.33], carOrange: [0.44, 0.15, 0.03]
  };

  const VEHMAP = {
    paint: null, glass: 'carGlass', trim: 'polymer', chrome: 'chrome', rimBronze: 'rimBronze',
    rimAlloy: 'rimAlloy', tire: 'tire', brakeDisc: 'brakeDisc',
    lightsFront: 'lightsFront', lightsRear: 'emissiveRed', taxiSign: 'taxiSign'
  };
  const VEHICLE_NAMES = { sedan: '轿车', taxi: '出租车', sports: '跑车', van: '厢式货车' };

  function angleDiff(a, b) {
    let d = (b - a) % TAU;
    if (d > PI) d -= TAU;
    if (d < -PI) d += TAU;
    return d;
  }
  function dampAngle(cur, target, rate, dt) {
    return cur + angleDiff(cur, target) * (1 - Math.exp(-rate * dt));
  }
  function mulberry(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /* Character rig helpers: build a local bone matrix whose local -Y points along dir. */
  function charBoneMatrix(origin, dir) {
    const yA = [-dir[0], -dir[1], -dir[2]];
    const zrefs = [[0, 0, 1], [0, 1, 0], [1, 0, 0]];
    let zA = [0, 0, 1];
    for (const ref of zrefs) {
      const d = yA[0] * ref[0] + yA[1] * ref[1] + yA[2] * ref[2];
      const p = [ref[0] - yA[0] * d, ref[1] - yA[1] * d, ref[2] - yA[2] * d];
      const l = Math.hypot(p[0], p[1], p[2]);
      if (l > 1e-4) { zA = [p[0] / l, p[1] / l, p[2] / l]; break; }
    }
    const xA = vec3.cross(yA, zA);
    const out = new Float32Array(16);
    out[0] = xA[0]; out[1] = xA[1]; out[2] = xA[2]; out[3] = 0;
    out[4] = yA[0]; out[5] = yA[1]; out[6] = yA[2]; out[7] = 0;
    out[8] = zA[0]; out[9] = zA[1]; out[10] = zA[2]; out[11] = 0;
    out[12] = origin[0]; out[13] = origin[1]; out[14] = origin[2]; out[15] = 1;
    return out;
  }

  /* Two-bone IK in the plane defined by the pole hint. */
  function solveTwoBone(shoulder, target, pole, l1, l2) {
    const dx = target[0] - shoulder[0], dy = target[1] - shoulder[1], dz = target[2] - shoulder[2];
    let d = Math.hypot(dx, dy, dz);
    const dir = d > 1e-5 ? [dx / d, dy / d, dz / d] : [0, -1, 0];
    d = clamp(d, Math.abs(l1 - l2) + 0.02, (l1 + l2) * 0.995);
    const tgt = [shoulder[0] + dir[0] * d, shoulder[1] + dir[1] * d, shoulder[2] + dir[2] * d];
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const pd = pole[0] * dir[0] + pole[1] * dir[1] + pole[2] * dir[2];
    let perp = [pole[0] - dir[0] * pd, pole[1] - dir[1] * pd, pole[2] - dir[2] * pd];
    let pl = Math.hypot(perp[0], perp[1], perp[2]);
    if (pl < 1e-4) {
      const fall = [0, 0, -1];
      const fd = fall[0] * dir[0] + fall[1] * dir[1] + fall[2] * dir[2];
      perp = [fall[0] - dir[0] * fd, fall[1] - dir[1] * fd, fall[2] - dir[2] * fd];
      pl = Math.hypot(perp[0], perp[1], perp[2]) || 1;
    }
    const elbow = [shoulder[0] + dir[0] * a + perp[0] / pl * h,
                   shoulder[1] + dir[1] * a + perp[1] / pl * h,
                   shoulder[2] + dir[2] * a + perp[2] / pl * h];
    const uDir = vec3.normalize([elbow[0] - shoulder[0], elbow[1] - shoulder[1], elbow[2] - shoulder[2]]);
    const lDir = vec3.normalize([tgt[0] - elbow[0], tgt[1] - elbow[1], tgt[2] - elbow[2]]);
    return { elbow, upperDir: uDir, lowerDir: lDir };
  }

  class Game {
    constructor(renderer) {
      this.renderer = renderer;
      this.gl = renderer.gl;
      this.canvas = renderer.canvas;
      this.scene = renderer.scene;
      this.city = renderer.scene.city;
      this.materials = renderer.materials;
      this.geo = window.GEOMETRY_CACHE || window.Geometry;

      this.time = 0;
      this.lastTime = 0;
      this.state = 'menu'; // menu | playing | paused | dead | won
      this.locked = false;

      // quality preset (touch defaults to smooth)
      const params = new URLSearchParams(location.search);
      const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
      const smallTouch = (navigator.maxTouchPoints || 0) > 0 &&
        Math.min(screen.width || 9999, screen.height || 9999) <= 900;
      this.isTouch = params.get('touch') === '1' || coarse || smallTouch || ('ontouchstart' in window && smallTouch);
      document.documentElement.classList.toggle('touch-mode', this.isTouch);
      let savedQuality = null;
      try { savedQuality = localStorage.getItem('dusk-harbor-quality'); } catch (e) {}
      this.qualityPreset = savedQuality && QUALITY_PRESETS[savedQuality] ? savedQuality : (this.isTouch ? 'low' : 'balanced');
      this.quality = Object.assign({}, QUALITY_PRESETS[this.qualityPreset]);

      this.fog = { density: FOG_DENSITY, falloff: FOG_FALLOFF, mistDensity: 0.024, mistHeight: 0.5, mistThickness: 2.2, sunStrength: 2.6, ambientStrength: 0.34 };
      this.ao = { radius: 1.0, bias: 0.028, strength: 2.0 };
      this.giStrength = 1.0;

      this.keys = {};
      this.input = { fire: false, aim: false };
      this.touchMove = { active: false, x: 0, y: 0 };
      this.touchAim = false;
      this.touchHandbrake = false;
      this.lookPointer = null;
      this.joyPointer = null;
      this.rotateBlocked = false;

      this._dom();
      this._buildVehicleProtos();
      this._buildCharacterProto();
      this._buildDroneProto();
      this.audio = new window.AudioEngine();

      this.mode = 'onFoot';
      this.activeVehicle = null;
      this.player = null;
      this.vehicles = [];
      this.drones = [];
      this.bolts = [];
      this.particles = [];
      this.tracers = [];
      this.timedLights = [];
      this.peds = [];
      this.feedItems = [];
      this.pointData = new Float32Array(2400 * 7);
      this.lineData = new Float32Array(700 * 6);
      this._tracerId = 0;
      this.vehProtos = this.vehProtos || {};
      this.charProto = this.charProto || {};
      this._lastVehicleFound = null;

      this._initStateObjects();
      this._bindEvents();
      this._bindTouchControls();
      this.resize();
      this._showOverlay('menu');
      window.__game = this;
      this.lastTime = performance.now();
      requestAnimationFrame((t) => this._frame(t));
    }

    /* ============================================================
     * DOM / overlays
     * ============================================================ */
    _dom() {
      const $ = (id) => document.getElementById(id);
      this.el = {
        canvas: this.canvas,
        hud: $('hud'),
        overlay: $('overlay'),
        overlayContent: $('overlayContent'),
        rotateOverlay: $('rotateOverlay'),
        missionTitle: $('missionTitle'),
        missionDesc: $('missionDesc'),
        missionDist: $('missionDist'),
        moneyVal: $('moneyVal'),
        minimap: $('minimap'),
        crosshair: $('crosshair'),
        hitmarker: $('hitmarker'),
        healthFill: $('healthFill'),
        healthNum: $('healthNum'),
        shieldFill: $('shieldFill'),
        shieldNum: $('shieldNum'),
        ammoNum: $('ammoNum'),
        reloadHint: $('reloadHint'),
        ammoBlock: $('ammoBlock'),
        speedVal: $('speedVal'),
        vehName: $('vehName'),
        speedoBlock: $('speedoBlock'),
        interactPrompt: $('interactPrompt'),
        promptText: $('promptText'),
        killFeed: $('killFeed'),
        waveBanner: $('waveBanner'),
        waveLabel: $('waveLabel'),
        waveTitle: $('waveTitle'),
        damageVignette: $('damageVignette'),
        hudHint: $('hudHint'),
        touchUI: $('touchUI'),
        joyZone: $('joyZone'),
        joyBase: $('joyBase'),
        joyKnob: $('joyKnob'),
        btnPause: $('btnPause'),
        btnFire: $('btnFire'),
        btnReload: $('btnReload'),
        btnJump: $('btnJump'),
        btnAim: $('btnAim'),
        btnInteract: $('btnInteract'),
        actionCluster: $('actionCluster')
      };
      this.mapCtx = this.el.minimap ? this.el.minimap.getContext('2d') : null;
    }

    _qualityButtons() {
      return Object.keys(QUALITY_PRESETS).map((key) =>
        `<button type="button" class="seg-btn${key === this.qualityPreset ? ' active' : ''}" data-action="quality" data-q="${key}">${QUALITY_PRESETS[key].label}</button>`
      ).join('');
    }

    _overlayMenu() {
      const q = this._qualityButtons();
      const controls = this.isTouch ? `
          <div class="controls-grid">
            <div><kbd>左摇杆</kbd><span>移动 / 驾驶</span></div>
            <div><kbd>滑动屏幕</kbd><span>旋转视角</span></div>
            <div><kbd>开火</kbd><span>射击</span></div>
            <div><kbd>瞄准</kbd><span>机瞄 / 手刹</span></div>
            <div><kbd>换弹</kbd><span>换弹匣</span></div>
            <div><kbd>跳跃</kbd><span>跳跃</span></div>
            <div><kbd>上下车</kbd><span>进入 / 离开车辆</span></div>
            <div><kbd>❚❚</kbd><span>暂停</span></div>
          </div>` : `
          <div class="controls-grid">
            <div><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>移动 / 驾驶</span></div>
            <div><kbd>鼠标</kbd><span>视角</span></div>
            <div><kbd>左键</kbd><span>射击</span></div>
            <div><kbd>右键</kbd><span>瞄准</span></div>
            <div><kbd>F</kbd><span>上车 / 下车</span></div>
            <div><kbd>Shift</kbd><span>冲刺</span></div>
            <div><kbd>Space</kbd><span>跳跃 / 手刹</span></div>
            <div><kbd>R</kbd><kbd>Esc</kbd><span>换弹 / 暂停</span></div>
          </div>`;
      return `
        <div class="ov-panel panel-menu">
          <div class="ov-kicker">OPEN WORLD · WEBGL2 · ${this.isTouch ? 'TOUCH' : 'DESKTOP'}</div>
          <h1 class="ov-title">暮色港湾</h1>
          <div class="ov-sub">D U S K &nbsp; H A R B O R</div>
          <p class="ov-desc">黄昏的港湾岛，霓虹初上。接下一连串黑市委托：取车、清场、押运——<br>在落日的余晖里横穿城市，把货送到码头。</p>
          <div class="feature-chips">
            <span>延迟渲染 PBR</span><span>CSM 阴影</span><span>SSR 反射</span><span>阴影体积光雾</span><span>SSAO</span><span>探针 GI</span>
          </div>
          <div class="quality-row"><span class="qr-label">画质</span><div class="seg">${q}</div></div>
          <button class="btn-primary" data-action="start"><span>进入港湾</span><i>→</i></button>
          ${controls}
          <p class="ov-foot">${this.isTouch ? '进入后将自动请求全屏并锁定横屏（视浏览器支持）· 需横屏握持游玩' : '进入后鼠标将被锁定 · 按 Esc 暂停 · 支持键鼠与触屏'}</p>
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
          <div class="ov-panel panel-small">
            <div class="ov-kicker">PAUSED</div>
            <h2 class="ov-title2">暂停</h2>
            <p class="ov-desc">${this.isTouch ? '城市暂时安静了。' : '鼠标已释放，城市暂时安静了。'}</p>
            <div class="quality-row"><span class="qr-label">画质</span><div class="seg">${this._qualityButtons()}</div></div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="resume"><span>继续游戏</span><i>→</i></button>
              <button class="btn-ghost" data-action="restart">重新开始</button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
            <p class="ov-foot">${this.isTouch ? '点击「继续游戏」返回港湾（保持横屏）' : '点击「继续游戏」重新锁定鼠标'}</p>
          </div>`;
      } else if (kind === 'dead') {
        const s = stats || {};
        html = `
          <div class="ov-panel panel-small panel-dead">
            <div class="ov-kicker">WASTED</div>
            <h2 class="ov-title2">你倒在了暮色里</h2>
            <p class="ov-desc">港湾的夜晚不会等人，重新来过吧。</p>
            <div class="stats-grid">
              <div><span>佣金</span><b>$${s.money || 0}</b></div>
              <div><span>击毁无人机</span><b>${s.kills || 0}</b></div>
              <div><span>完成委托</span><b>${s.missions || 0} / 3</b></div>
              <div><span>存活时间</span><b>${this._formatTime(s.time || 0)}</b></div>
            </div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="restart"><span>重新开始</span><i>→</i></button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
          </div>`;
      } else if (kind === 'won') {
        const s = stats || {};
        html = `
          <div class="ov-panel panel-small panel-win">
            <div class="ov-kicker">MISSIONS COMPLETE</div>
            <h2 class="ov-title2">港湾已在你手中</h2>
            <p class="ov-desc">三份委托全部完成，港区的霓虹为你亮起。</p>
            <div class="stats-grid">
              <div><span>总佣金</span><b>$${s.money || 0}</b></div>
              <div><span>击毁无人机</span><b>${s.kills || 0}</b></div>
              <div><span>命中率</span><b>${s.accuracy || 0}%</b></div>
              <div><span>用时</span><b>${this._formatTime(s.time || 0)}</b></div>
            </div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="roam"><span>继续自由漫游</span><i>→</i></button>
              <button class="btn-ghost" data-action="restart">再玩一次</button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
          </div>`;
      }
      el.overlayContent.innerHTML = html;
      el.overlay.dataset.kind = kind;
      if (kind === 'menu') el.hud.classList.add('hidden');
      else if (kind === 'pause') el.hud.classList.remove('hidden');
      else el.hud.classList.add('hidden');
    }

    _hideOverlay() {
      this.el.overlay.style.display = 'none';
      this.el.hud.classList.remove('hidden');
    }

    _formatTime(sec) {
      sec = Math.max(0, Math.floor(sec || 0));
      return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    }

    _banner(label, title, duration = 2.4) {
      const b = this.el.waveBanner;
      this.el.waveLabel.textContent = label;
      this.el.waveTitle.textContent = title;
      b.classList.remove('show');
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
      this.feedItems.push({ el: div, timer: 3.2 });
    }

    _hitmarker(kind) {
      const hm = this.el.hitmarker;
      hm.className = 'show' + (kind === 'crit' ? ' crit' : '') + (kind === 'kill' ? ' kill' : '');
      this.hitmarkerTimer = kind === 'kill' ? 0.32 : 0.15;
    }

    _setText(el, text) {
      if (el && el._v !== text) { el._v = text; el.textContent = text; }
    }

    /* ============================================================
     * Asset building: Blender vehicles, characters, drones
     * ============================================================ */
    _buildVehicleProtos() {
      const gl = this.gl;
      const B = window.BLENDER_MODELS || {};
      this.vehProtos = {};
      for (const type of ['sedan', 'taxi', 'sports', 'van']) {
        if (!B[type]) continue;
        const parts = [];
        for (const partName of Object.keys(B[type])) {
          const data = Geometry.fromBlenderPart(B[type][partName]);
          const mesh = Geometry.uploadMeshArrays(gl, data);
          parts.push({ part: partName, mesh });
        }
        this.vehProtos[type] = parts;
      }
    }

    _vehicleMaterial(partName, paintMat) {
      if (partName === 'paint') return paintMat;
      return VEHMAP[partName] || 'polymer';
    }

    _buildCharacterProto() {
      const gl = this.gl;
      const C = (window.BLENDER_MODELS || {}).character || {};
      this.charProto = {};
      for (const bone of Object.keys(C)) {
        const parts = [];
        for (const mat of Object.keys(C[bone])) {
          const data = C[bone][mat];
          if (!data || !data.i || !data.i.length) continue;
          parts.push({ mat, mesh: Geometry.uploadMeshArrays(gl, Geometry.fromBlenderPart(data)) });
        }
        if (parts.length) this.charProto[bone] = parts;
      }
    }

    _buildDroneProto() {
      const gl = this.gl;
      const bM = new Geometry.Builder(), bE = new Geometry.Builder();
      const { box, cylinder, sphere } = Geometry;
      // metal body (front +Z)
      bM.add(sphere(0.5, 16, 10), m4.compose(0, 0, 0, 0, 0, 0, 1.0, 0.78, 1.05));
      bM.add(box(0.5, 0.26, 0.2), m4.compose(0, 0.02, 0.4, -0.12, 0, 0));
      bM.add(box(0.15, 0.2, 0.62), m4.compose(-0.6, 0.03, 0.0, 0, 0.12, 0));
      bM.add(box(0.15, 0.2, 0.62), m4.compose(0.6, 0.03, 0.0, 0, -0.12, 0));
      bM.add(box(0.06, 0.2, 0.34), m4.compose(0, 0.4, -0.08, 0, 0, 0));
      bM.add(cylinder(0.045, 0.045, 0.42, 8), m4.compose(-0.26, -0.18, 0.46, PI / 2, 0, 0));
      bM.add(cylinder(0.045, 0.045, 0.42, 8), m4.compose(0.26, -0.18, 0.46, PI / 2, 0, 0));
      bM.add(cylinder(0.34, 0.28, 0.1, 16), m4.compose(0, -0.32, 0, 0, 0, 0));
      // emissive eye / thrusters
      bE.add(sphere(0.13, 12, 8), m4.compose(0, 0.06, 0.52, 0, 0, 0, 1.0, 0.75, 0.5));
      bE.add(sphere(0.095, 8, 6), m4.compose(-0.3, -0.36, -0.22, 0, 0, 0));
      bE.add(sphere(0.095, 8, 6), m4.compose(0.3, -0.36, -0.22, 0, 0, 0));
      bE.add(box(0.022, 0.055, 0.2), m4.compose(-0.74, 0.05, 0.02, 0, 0, 0));
      bE.add(box(0.022, 0.055, 0.2), m4.compose(0.74, 0.05, 0.02, 0, 0, 0));
      this.droneProto = { metal: bM.build(gl), emissive: bE.build(gl) };
    }

    /* ============================================================
     * State initialisation / resets
     * ============================================================ */
    _initStateObjects() {
      this.player = {
        pos: [this.city.start.x, 0, this.city.start.z], vel: [0, 0, 0], vy: 0, onGround: true,
        health: 100, maxHealth: 100, shield: 50, maxShield: 50, lastDamage: -999,
        ammo: 30, magSize: 30, reloading: false, reloadTimer: 0, reloadEndSound: false,
        facingYaw: this.city.start.yaw, walkPhase: 0, stepTimer: 0, onFoot: true
      };
      this.camYaw = this.city.start.yaw;
      this.camEl = 0.3;
      this.camElDrive = 0.33;
      this.lookYaw = 0;
      this.lookTimer = 0;
      this.recoil = 0;
      this.shake = 0;
      this.damageFlash = 0;
      this.fireCooldown = 0;
      this.hitmarkerTimer = 0;
      this.bannerTimer = 0;
      this.missionCooldown = 0;
      this.pendingWin = false;
      this.gameTime = 0;
      this.money = 0;
      this.kills = 0;
      this.missionsDone = 0;
      this.shotsFired = 0;
      this.shotsHit = 0;
      this.missionIndex = -1;
      this.mission = null;
      this.deathT = 0;
      this.winT = 0;
    }

    _disposeDynamicGI() {
      for (const d of this.drones) if (d.giModel) { this.renderer.giRemoveDynamic(d.giModel); d.giModel = null; }
      for (const v of this.vehicles) if (v.gi) { this.renderer.giRemoveDynamic(v.gi); v.gi = null; }
    }

    _resetGame() {
      this._disposeDynamicGI();
      this._initStateObjects();
      this.mode = 'onFoot';
      this.activeVehicle = null;
      this.drones = [];
      this.bolts = [];
      this.particles = [];
      this.tracers = [];
      this.timedLights = [];
      this.feedItems = [];
      this.el.killFeed.innerHTML = '';
      this.el.waveBanner.classList.remove('show');
      this._initVehicles();
      this._initPeds();
      this._startMission(0);
    }

    _initVehicles() {
      this.vehicles = [];
      const defs = this.city.vehicleDefs;
      for (const def of defs) {
        const veh = this._createVehicle({
          id: def.id, type: def.type, paint: def.paint, x: def.x, z: def.z, yaw: def.yaw,
          mode: 'parked', tag: def.tag, halfL: def.type === 'van' ? 2.55 : def.type === 'sports' ? 2.22 : 2.25
        });
        this.vehicles.push(veh);
      }
      let ti = 0;
      for (const loop of this.city.trafficLoops) {
        for (let i = 0; i < loop.count; i++) {
          const car = loop.cars[i % loop.cars.length];
          const phase = (i / loop.count) * TAU + ti * 0.63 + (loop.dir > 0 ? 0.2 : -0.35);
          const v = this._createVehicle({
            id: 'traffic' + ti, type: car.type, paint: car.paint,
            x: 0, z: 0, yaw: 0, mode: 'traffic', tag: null, halfL: car.type === 'van' ? 2.55 : 2.25
          });
          v.loop = loop;
          v.phase = phase;
          v.loopAngle = phase;
          v.loopRadius = loop.radius;
          v.x = Math.cos(v.loopAngle) * v.loopRadius;
          v.z = Math.sin(v.loopAngle) * v.loopRadius;
          v.yaw = loop.dir > 0 ? -v.loopAngle : PI - v.loopAngle;
          v.vx = 0; v.vz = 0;
          this.vehicles.push(v);
          ti++;
        }
      }
    }

    _createVehicle(def) {
      const veh = {
        id: def.id, type: def.type, paint: def.paint,
        x: def.x, z: def.z, yaw: def.yaw, vx: 0, vz: 0, speedF: 0, steer: 0,
        mode: def.mode, tag: def.tag || null,
        halfL: def.halfL || 2.25, loop: null, phase: 0, loopAngle: 0, loopRadius: 0,
        gi: null, vtype: def.type
      };
      if (def.mode !== 'traffic') {
        veh.gi = this.renderer.giRegisterDynamic({
          shape: 'box', center: [veh.x, 0.88, veh.z], half: [1.0, 0.86, 2.28],
          color: GI_CAR_COLORS[veh.paint] || [0.3, 0.3, 0.32], style: 1
        });
      }
      return veh;
    }

    _initPeds() {
      this.peds = [];
      const rnd = mulberry(7731);
      const jackets = ['jacket', 'jacketRed', 'jacketGreen', 'jacketTan', 'jacketPink'];
      const pants = ['pants', 'pants', 'pantsLight'];
      const hairs = ['hair', 'hair', 'hairBrown', 'hairGrey'];
      const skins = ['skin', 'skin', 'skinLight', 'skinDark'];
      for (const loop of this.city.pedLoops) {
        for (let i = 0; i < loop.count; i++) {
          const body = rnd() > 0.5;
          this.peds.push({
            angle: (i / loop.count) * TAU + loop.radius * 0.37 + rnd() * 0.4,
            radius: loop.radius + (rnd() - 0.5) * 0.28,
            dir: loop.dir, walkingSpeed: 1.15 + rnd() * 0.6,
            baseY: loop.baseY, phase: rnd() * TAU,
            jacketMat: jackets[Math.floor(rnd() * jackets.length)],
            pantsMat: pants[Math.floor(rnd() * pants.length)],
            hairMat: hairs[Math.floor(rnd() * hairs.length)],
            skinMat: skins[Math.floor(rnd() * skins.length)],
            scale: 0.92 + rnd() * 0.12, body
          });
        }
      }
    }

    /* ============================================================
     * Events / input / fullscreen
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
      document.addEventListener('pointerlockerror', () => {});
      window.addEventListener('keydown', (e) => {
        if (e.code === 'Escape') return;
        if (this.state !== 'playing') return;
        if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
        this.keys[e.code] = true;
        if (e.code === 'KeyR' && !e.repeat && this.mode === 'onFoot') this._startReload();
        if (e.code === 'KeyF' && !e.repeat) this._toggleVehicle();
      });
      window.addEventListener('keyup', (e) => { this.keys[e.code] = false; });
      window.addEventListener('blur', () => {
        this.keys = {};
        this.input.fire = false; this.input.aim = false;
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
      const onFs = () => {
        if ((document.fullscreenElement || document.webkitFullscreenElement) && this.isTouch) this._lockLandscape();
        this.resize();
        this._updateOrientation();
      };
      document.addEventListener('fullscreenchange', onFs);
      document.addEventListener('webkitfullscreenchange', onFs);

      if (!this.isTouch) {
        canvas.addEventListener('mousedown', (e) => {
          if (this.state !== 'playing' || this.rotateBlocked) return;
          if (e.button === 0) this.input.fire = true;
          if (e.button === 2) this.input.aim = true;
          e.preventDefault();
        });
        window.addEventListener('mouseup', (e) => {
          if (e.button === 0) this.input.fire = false;
          if (e.button === 2) this.input.aim = false;
        });
        canvas.addEventListener('contextmenu', (e) => e.preventDefault());
        document.addEventListener('mousemove', (e) => {
          if (this.state !== 'playing' || !this.locked || this.rotateBlocked) return;
          const sens = 0.00215;
          const dx = e.movementX || 0, dy = e.movementY || 0;
          if (this.mode === 'driving') {
            // camera looks along +forward = (sin, cos); turning right decreases yaw
            this.lookYaw = clamp(this.lookYaw - dx * sens, -2.5, 2.5);
            this.camElDrive = clamp(this.camElDrive + dy * sens * 0.75, 0.08, 0.82);
            this.lookTimer = 1.4;
          } else {
            this.camYaw -= dx * sens;
            this.camEl = clamp(this.camEl + dy * sens * 0.75, -0.2, 0.95);
          }
        });
      }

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
        } else if (action === 'roam') {
          this.audio.resume();
          if (this.isTouch) this.enterImmersive();
          this._resumeFreeRoam();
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
      try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
    }

    enterImmersive() {
      if (!this.isTouch) return;
      try {
        const el = document.documentElement;
        const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        if (!fsEl && req) {
          let p;
          try { p = req.call(el, { navigationUI: 'hide' }); } catch (err) { p = req.call(el); }
          if (p && p.then) p.then(() => { this._lockLandscape(); this.resize(); }).catch(() => { this._lockLandscape(); });
          else this._lockLandscape();
        } else this._lockLandscape();
      } catch (e) { this._lockLandscape(); }
    }

    _lockLandscape() {
      try {
        const so = screen.orientation;
        if (so && so.lock) {
          const p = so.lock('landscape');
          if (p && p.catch) p.catch(() => {});
        } else if (screen.lockOrientation) screen.lockOrientation('landscape');
        else if (screen.mozLockOrientation) screen.mozLockOrientation('landscape');
      } catch (e) {}
    }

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
      this.touchMove.active = false; this.touchMove.x = 0; this.touchMove.y = 0;
      this.joyPointer = null; this.lookPointer = null;
      this.touchAim = false; this.touchHandbrake = false;
      this.input.fire = false; this.input.aim = false;
      if (this.el) {
        if (this.el.joyKnob) this.el.joyKnob.style.transform = 'translate(0px, 0px)';
        ['btnFire', 'btnReload', 'btnJump', 'btnAim', 'btnInteract'].forEach((k) => {
          if (this.el[k]) this.el[k].classList.remove('active');
        });
      }
      if (this.keys) this.keys.Space = false;
    }

    _bindTouchControls() {
      const el = this.el;
      const canvas = this.canvas;
      const joy = el.joyZone, base = el.joyBase, knob = el.joyKnob;
      const prevent = (e) => { e.preventDefault(); e.stopPropagation(); };
      const joyCenter = () => {
        const r = base.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, R: Math.max(34, r.width * 0.34) };
      };
      const updateJoy = (e) => {
        const c = this._joyGeom || joyCenter();
        let dx = e.clientX - c.cx, dy = e.clientY - c.cy;
        const len = Math.hypot(dx, dy);
        if (len > c.R) { const k = c.R / len; dx *= k; dy *= k; }
        const nx = dx / c.R, ny = dy / c.R;
        this.touchMove.active = true; this.touchMove.x = nx; this.touchMove.y = ny;
        knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      };
      joy.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked || this.joyPointer !== null) return;
        this.joyPointer = e.pointerId;
        this._joyGeom = joyCenter();
        try { joy.setPointerCapture(e.pointerId); } catch (err) {}
        updateJoy(e); prevent(e);
      });
      joy.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.joyPointer) return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        updateJoy(e); prevent(e);
      });
      const joyEnd = (e) => {
        if (e.pointerId !== this.joyPointer) return;
        this.joyPointer = null; this.touchMove.active = false; this.touchMove.x = 0; this.touchMove.y = 0;
        knob.style.transform = 'translate(0px, 0px)';
        e.preventDefault();
      };
      joy.addEventListener('pointerup', joyEnd);
      joy.addEventListener('pointercancel', joyEnd);
      joy.addEventListener('lostpointercapture', joyEnd);

      const applyTouchLook = (dx, dy) => {
        const sens = 0.0046;
        if (this.mode === 'driving') {
          // camera looks along +forward = (sin, cos); turning right decreases yaw
          this.lookYaw = clamp(this.lookYaw - dx * sens, -2.5, 2.5);
          this.camElDrive = clamp(this.camElDrive + dy * sens * 0.75, 0.08, 0.82);
          this.lookTimer = 1.4;
        } else {
          this.camYaw -= dx * sens;
          this.camEl = clamp(this.camEl + dy * sens * 0.75, -0.2, 0.95);
        }
      };
      canvas.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        if (this.lookPointer !== null) { e.preventDefault(); return; }
        this.lookPointer = e.pointerId;
        this.lookLastX = e.clientX; this.lookLastY = e.clientY;
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
      });
      canvas.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.lookPointer) return;
        if (this.state !== 'playing' || this.rotateBlocked) return;
        const dx = e.clientX - this.lookLastX, dy = e.clientY - this.lookLastY;
        this.lookLastX = e.clientX; this.lookLastY = e.clientY;
        applyTouchLook(dx, dy);
        e.preventDefault();
      });
      const lookEnd = (e) => {
        if (e.pointerId !== this.lookPointer) return;
        this.lookPointer = null; e.preventDefault();
      };
      canvas.addEventListener('pointerup', lookEnd);
      canvas.addEventListener('pointercancel', lookEnd);
      canvas.addEventListener('lostpointercapture', lookEnd);

      // fire (hold, on foot only) + drag-to-look with the same finger
      const fireBtn = el.btnFire;
      let firePid = null;
      let fireLastX = 0, fireLastY = 0;
      fireBtn.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked || this.mode !== 'onFoot') return;
        firePid = e.pointerId;
        fireLastX = e.clientX; fireLastY = e.clientY;
        try { fireBtn.setPointerCapture(e.pointerId); } catch (err) {}
        this.input.fire = true; fireBtn.classList.add('active'); prevent(e);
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
        firePid = null; this.input.fire = false; fireBtn.classList.remove('active');
      };
      fireBtn.addEventListener('pointerup', fireEnd);
      fireBtn.addEventListener('pointercancel', fireEnd);
      fireBtn.addEventListener('lostpointercapture', fireEnd);

      el.btnReload.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.mode !== 'onFoot') return;
        this._startReload(); prevent(e);
      });
      // jump (on foot)
      el.btnJump.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked || this.mode !== 'onFoot') return;
        this.keys.Space = true; el.btnJump.classList.add('active'); prevent(e);
      });
      const jumpEnd = () => { this.keys.Space = false; el.btnJump.classList.remove('active'); };
      el.btnJump.addEventListener('pointerup', jumpEnd);
      el.btnJump.addEventListener('pointercancel', jumpEnd);

      // aim toggle (on foot) / handbrake (driving)
      el.btnAim.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        if (this.mode === 'driving') {
          this.touchHandbrake = true; el.btnAim.classList.add('active');
        } else {
          this.touchAim = !this.touchAim; this.input.aim = this.touchAim;
          el.btnAim.classList.toggle('active', this.touchAim);
        }
        prevent(e);
      });
      const aimEnd = (e) => {
        if (this.mode === 'driving') { this.touchHandbrake = false; el.btnAim.classList.remove('active'); }
      };
      el.btnAim.addEventListener('pointerup', aimEnd);
      el.btnAim.addEventListener('pointercancel', aimEnd);

      el.btnInteract.addEventListener('pointerdown', (e) => {
        if (this.state !== 'playing' || this.rotateBlocked) return;
        el.btnInteract.classList.add('active');
        this._toggleVehicle();
        prevent(e);
      });
      const interEnd = () => el.btnInteract.classList.remove('active');
      el.btnInteract.addEventListener('pointerup', interEnd);
      el.btnInteract.addEventListener('pointercancel', interEnd);

      el.btnPause.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (this.state === 'playing') this._pauseGame();
      });
    }

    _beginGame() {
      this._resetGame();
      this.state = 'playing';
      this._hideOverlay();
      this.keys = {};
      this.input.fire = false; this.input.aim = false;
      this._resetTouchState();
      this._updateHUD(true);
      this.audio.resume();
      this.locked = false;
      this.lastTime = performance.now();
      this._updateOrientation();
      this._updateTouchUI();
    }

    _pauseGame() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      this._frozenCamera = this._camera || null;
      this.keys = {};
      this.input.fire = false; this.input.aim = false;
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

    _resumeFreeRoam() {
      if (this.state !== 'won') return;
      this.state = 'playing';
      this.missionIndex = -1;
      this.mission = null;
      this.pendingWin = false;
      this.missionCooldown = 0;
      this._hideOverlay();
      this._resetTouchState();
      this.lastTime = performance.now();
      this._updateOrientation();
      this._banner('自由漫游', '港湾的夜还很长', 2.2);
    }

    _goMenu() {
      this._disposeDynamicGI();
      this.state = 'menu';
      this._unlock();
      this.input.fire = false; this.input.aim = false;
      this._resetTouchState();
      this.audio.setEngine(0, false, false);
      this.drones = []; this.bolts = []; this.particles = []; this.tracers = []; this.timedLights = [];
      this.vehicles = []; this.peds = []; this.drones = [];
      this.mode = 'onFoot'; this.activeVehicle = null; this.mission = null; this.missionIndex = -1;
      this.el.killFeed.innerHTML = '';
      this.el.waveBanner.classList.remove('show');
      this._showOverlay('menu');
      this._updateOrientation();
    }

    _setQuality(key) {
      if (!QUALITY_PRESETS[key]) return;
      this.qualityPreset = key;
      this.quality = Object.assign({}, QUALITY_PRESETS[key]);
      try { localStorage.setItem('dusk-harbor-quality', key); } catch (e) {}
      this.el.overlayContent.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.q === key));
      this.resize();
    }

    resize() {
      const cssW = Math.max(1, window.innerWidth), cssH = Math.max(1, window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, this.quality.maxDpr);
      let w = Math.round(cssW * dpr * this.quality.pixelRatio);
      let h = Math.round(cssH * dpr * this.quality.pixelRatio);
      const maxPixels = 2.9e6;
      if (w * h > maxPixels) {
        const k = Math.sqrt(maxPixels / (w * h));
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
        requestAnimationFrame((t) => this._frame(t));
        return;
      }
      try {
        if (this.state === 'playing') this.update(dt);
        else if (this.state === 'menu') this._updateMenu(dt);
        else if (this.state === 'dead' || this.state === 'won') this._updateAfterGame(dt);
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
      this._updateTimedLights(dt);
      if (this.audio && this.audio.ctx) this.audio.setEngine(0, false, false);
    }

    _updateAfterGame(dt) {
      this.deathT += dt; this.winT += dt;
      this._updateParticles(dt);
      this._updateTracers(dt);
      this._updateTimedLights(dt);
      this._updateBolts(dt, true);
      for (const d of this.drones) {
        if (d.dead) d.deathT += dt;
        else d.hitFlash = Math.max(0, d.hitFlash - dt);
      }
      this.drones = this.drones.filter((d) => !d.dead || d.deathT < 0.75);
      this.shake = damp(this.shake, 0, 6, dt);
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
      this.recoil = damp(this.recoil, 0, 9, dt);
      this.el.waveBanner.classList.remove('show');
      if (this.audio && this.audio.ctx) this.audio.setEngine(0, false, false);
    }

    /* ============================================================
     * Update
     * ============================================================ */
    update(dt) {
      const p = this.player;
      this.gameTime += dt;
      this.shake = damp(this.shake, 0, 6, dt);
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
      this.recoil = damp(this.recoil, 0, 9, dt);
      if (this.bannerTimer > 0) {
        this.bannerTimer -= dt;
        if (this.bannerTimer <= 0) this.el.waveBanner.classList.remove('show');
      }
      if (this.hitmarkerTimer > 0) {
        this.hitmarkerTimer -= dt;
        if (this.hitmarkerTimer <= 0) this.el.hitmarker.className = '';
      }
      if (this.lookTimer > 0) {
        this.lookTimer -= dt;
        if (this.lookTimer <= 0 && this.mode === 'driving') {
          this.lookYaw = damp(this.lookYaw, 0, 2.4, dt);
        }
      }

      // shield regen
      if (p.shield < p.maxShield && this.time - p.lastDamage > 4.2) {
        p.shield = Math.min(p.maxShield, p.shield + 13 * dt);
      }

      if (this.mode === 'driving' && this.activeVehicle) {
        this._updateDriving(dt);
      } else {
        this._updateOnFoot(dt);
        // keep player at feet position, vehicles stay put
      }
      this._updateTrafficAndPeds(dt);
      this._updateCamera(dt);

      if (this.mode === 'onFoot') this._updateWeapon(dt);
      else { this.fireCooldown = Math.max(0, this.fireCooldown - dt); }

      this._updateDrones(dt);
      this._updateBolts(dt, false);
      this._updateParticles(dt);
      this._updateTracers(dt);
      this._updateTimedLights(dt);
      this._updateMissions(dt);
      this._updateFeed(dt);
      this._updateHUD(false);
      this._updateTouchUI();

      if (this.audio && this.audio.ctx) {
        if (this.mode === 'driving' && this.activeVehicle) {
          const v = this.activeVehicle;
          this.audio.setEngine(clamp(Math.abs(v.speedF) / 25, 0, 1), this.keys.KeyW || (this.touchMove.active && this.touchMove.y < -0.25), true);
        } else {
          this.audio.setEngine(0, false, false);
        }
      }
    }

    _updateOnFoot(dt) {
      const p = this.player;
      let ix = 0, iz = 0;
      if (this.keys.KeyD) ix += 1;
      if (this.keys.KeyA) ix -= 1;
      if (this.keys.KeyW) iz += 1;
      if (this.keys.KeyS) iz -= 1;
      const joy = this.touchMove;
      if (joy.active) { ix += joy.x; iz += -joy.y; }
      const il = Math.hypot(ix, iz);
      if (il > 1) { ix /= il; iz /= il; }
      const joyMag = Math.hypot(joy.x, joy.y);
      const sprint = (!!(this.keys.ShiftLeft || this.keys.ShiftRight) || (joy.active && -joy.y > 0.55 && joyMag > 0.82)) && iz > 0.1;
      const aiming = this.input.aim && !p.reloading;
      const maxSpeed = aiming ? 2.9 : (sprint ? 6.8 : 4.5);
      // camera forward is (sin, cos); screen-right is (-cos, sin)
      const fy = Math.sin(this.camYaw), fz = Math.cos(this.camYaw);
      const rx = -Math.cos(this.camYaw), rz = Math.sin(this.camYaw);
      const wx = (fy * iz + rx * ix) * maxSpeed, wz = (fz * iz + rz * ix) * maxSpeed;
      const accel = p.onGround ? 13 : 3.2;
      p.vel[0] = damp(p.vel[0], wx, accel, dt);
      p.vel[2] = damp(p.vel[2], wz, accel, dt);
      p.sprinting = sprint && p.onGround && il > 0.1;
      const npos = [p.pos[0] + p.vel[0] * dt, p.pos[1], p.pos[2] + p.vel[2] * dt];
      this._resolvePlayerHorizontal(npos, p.pos[1]);
      const rr = Math.hypot(npos[0], npos[2]);
      if (rr > this.city.boundRadius) {
        const k = this.city.boundRadius / rr;
        npos[0] *= k; npos[2] *= k;
      }
      if (this.keys.Space && p.onGround) {
        p.vy = 6.4; p.onGround = false;
        this.audio.play('jump');
      }
      const groundY = this.scene.terrainHeight(npos[0], npos[2]);
      p.vy -= 20 * dt;
      let ny = p.pos[1] + p.vy * dt;
      if (ny <= groundY) {
        if (!p.onGround && p.vy < -5) {
          this.audio.play('land');
          if (p.vy < -9) this.shake = Math.min(1, this.shake + 0.15);
        }
        ny = groundY; p.vy = 0; p.onGround = true;
      } else if (p.onGround && p.vy <= 0 && groundY - ny <= 0.2) {
        ny = groundY; p.vy = 0;
      } else p.onGround = false;
      p.pos[0] = npos[0]; p.pos[1] = ny; p.pos[2] = npos[2];
      const speed = Math.hypot(p.vel[0], p.vel[2]);
      // facing
      this.fireHoldTimer = Math.max(0, (this.fireHoldTimer || 0) - dt);
      const faceCam = aiming || this.fireHoldTimer > 0;
      if (faceCam) {
        p.facingYaw = dampAngle(p.facingYaw, this.camYaw, 16, dt);
      } else if (speed > 0.6) {
        const target = Math.atan2(p.vel[0], p.vel[2]);
        p.facingYaw = dampAngle(p.facingYaw, target, 10, dt);
      }
      // walk animation
      if (p.onGround && speed > 0.4) {
        p.walkPhase += speed * dt * 1.85;
        p.stepTimer -= dt * (speed / 4.5);
        if (p.stepTimer <= 0) { this.audio.play('step'); p.stepTimer = 0.42; }
      } else {
        p.stepTimer = Math.min(p.stepTimer, 0.12);
      }
    }

    _updateDriving(dt) {
      const v = this.activeVehicle;
      const p = this.player;
      if (!v) { this.mode = 'onFoot'; return; }
      const ks = this.keys;
      const joy = this.touchMove;
      let throttle = ks.KeyW ? 1 : 0;
      let brake = ks.KeyS ? 1 : 0;
      let steerIn = (ks.KeyA ? 1 : 0) - (ks.KeyD ? 1 : 0);
      if (joy.active) {
        if (joy.y < -0.22) throttle = 1;
        if (joy.y > 0.22) brake = 1;
        steerIn += -joy.x;
      }
      steerIn = clamp(steerIn, -1, 1);
      const hand = !!ks.Space || this.touchHandbrake;
      let fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      let rxx = Math.cos(v.yaw), rzz = -Math.sin(v.yaw);
      let vF = v.vx * fx + v.vz * fz;
      let vR = v.vx * rxx + v.vz * rzz;
      const maxF = 25.5, maxR = 8.0;
      // acceleration / braking
      if (throttle) vF += (vF < maxF ? 10.5 : 0) * dt;
      if (brake) {
        if (vF > 0.7) vF -= 20 * dt;
        else vF -= 7.2 * dt;
      }
      if (!throttle && !brake) {
        vF -= vF * 0.6 * dt;
        const roll = 1.35 * dt;
        vF -= Math.sign(vF) * Math.min(Math.abs(vF), roll);
      }
      vF -= vF * 0.2 * dt; // drag
      if (hand) vF -= Math.sign(vF) * Math.min(Math.abs(vF), 15 * dt);
      vF = clamp(vF, -maxR, maxF);
      // steering: positive steer = left (A / joystick left); yaw increases turns left
      v.steer = damp(v.steer, steerIn, 8, dt);
      const speedFactor = clamp(Math.abs(vF) / 5.5, 0, 1);
      const turnRate = 2.35 * (hand ? 1.35 : 1) * speedFactor * (vF < 0 ? -1 : 1);
      v.yaw += v.steer * turnRate * dt;
      // lateral grip (drift with handbrake)
      const grip = hand ? 1.7 : 8.5;
      vR *= Math.exp(-grip * dt);
      fx = Math.sin(v.yaw); fz = Math.cos(v.yaw);
      rxx = Math.cos(v.yaw); rzz = -Math.sin(v.yaw);
      v.vx = fx * vF + rxx * vR;
      v.vz = fz * vF + rzz * vR;
      const prevSpeed = Math.hypot(v.vx, v.vz);
      v.x += v.vx * dt; v.z += v.vz * dt;
      const hit = this._collideVehicleWorld(v);
      this._collideVehicleVehicles(v);
      v.speedF = v.vx * fx + v.vz * fz;
      if (v.gi) this.renderer.giMoveDynamic(v.gi, [v.x, 0.88, v.z], v.yaw);
      if (hit && prevSpeed > 2.6) {
        this.shake = Math.min(1, this.shake + Math.min(0.6, prevSpeed * 0.035));
        this._spawnSparks(hit.point, hit.normal, 8, [3.0, 1.9, 0.9], 3.0, 0.05, 0.3);
        if ((this._impactSoundCd || 0) <= 0) { this.audio.play('impact'); this._impactSoundCd = 0.25; }
      }
      if (this._impactSoundCd > 0) this._impactSoundCd -= dt;
      // player follows car
      p.pos[0] = v.x; p.pos[2] = v.z; p.pos[1] = 0;
      p.vel[0] = v.vx; p.vel[2] = v.vz;
      p.facingYaw = v.yaw;
      p.onGround = true;
      if (Math.abs(v.speedF) > 1) p.walkPhase += Math.abs(v.speedF) * dt * 0.2;
    }

    _collideVehicleWorld(v) {
      const col = this.scene.colliders;
      const probes = [1.15, -1.15];
      let impact = null;
      for (let iter = 0; iter < 2; iter++) {
        const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
        for (const off of probes) {
          const cx = v.x + fx * off, cz = v.z + fz * off;
          const R = 0.94;
          // buildings (OBB)
          for (const o of col.obbs) {
            const top = o.cy + o.hy;
            if (top < 0.25) continue;
            const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
            const dx = cx - o.cx, dz = cz - o.cz;
            const lx = c * dx - s * dz, lz = s * dx + c * dz;
            const qx = clamp(lx, -o.hx, o.hx), qz = clamp(lz, -o.hz, o.hz);
            let ox = lx - qx, oz = lz - qz;
            let d2 = ox * ox + oz * oz;
            if (d2 >= R * R) continue;
            let px, pz;
            if (d2 > 1e-8) {
              const d = Math.sqrt(d2), k = (R - d) / d;
              px = ox * k; pz = oz * k;
            } else {
              const penX = o.hx - Math.abs(lx) + R, penZ = o.hz - Math.abs(lz) + R;
              if (penX < penZ) { px = (lx >= 0 ? 1 : -1) * penX; pz = 0; }
              else { px = 0; pz = (lz >= 0 ? 1 : -1) * penZ; }
            }
            const wxp = c * px + s * pz, wzp = -s * px + c * pz;
            v.x += wxp; v.z += wzp;
            const nl = Math.hypot(wxp, wzp) || 1;
            const nx = wxp / nl, nz = wzp / nl;
            const vn = v.vx * nx + v.vz * nz;
            if (vn < 0) {
              if (!impact && -vn > 2.0) impact = { point: [cx - nx * R, 0.8, cz - nz * R], normal: [nx, 0.2, nz] };
              v.vx -= nx * vn * 1.15; v.vz -= nz * vn * 1.15;
            }
          }
          // cylinders
          for (const o of col.cylinders) {
            const top = o.cy + o.hy;
            if (top < 0.3) continue;
            const dx = cx - o.cx, dz = cz - o.cz;
            const rr = o.r + R * 0.85;
            const d2 = dx * dx + dz * dz;
            if (d2 < rr * rr && d2 > 1e-8) {
              const d = Math.sqrt(d2), k = (rr - d) / d;
              const nx = dx / d, nz = dz / d;
              v.x += nx * k; v.z += nz * k;
              const vn = v.vx * nx + v.vz * nz;
              if (vn < 0) {
                if (!impact && -vn > 2.0) impact = { point: [cx - nx * (o.r + 0.8), 0.8, cz - nz * (o.r + 0.8)], normal: [nx, 0.25, nz] };
                v.vx -= nx * vn * 1.15; v.vz -= nz * vn * 1.15;
              }
            }
          }
        }
        // island boundary
        const rad = Math.hypot(v.x, v.z);
        if (rad > VEHICLE_BOUND) {
          const k = VEHICLE_BOUND / rad;
          const nx = -v.x / rad, nz = -v.z / rad;
          const vn = v.vx * nx + v.vz * nz;
          v.x *= k; v.z *= k;
          if (vn < 0) { v.vx -= nx * vn * 1.05; v.vz -= nz * vn * 1.05; }
        }
      }
      return impact;
    }

    _collideVehicleVehicles(v) {
      for (const o of this.vehicles) {
        if (o === v) continue;
        const dx = v.x - o.x, dz = v.z - o.z;
        const d2 = dx * dx + dz * dz;
        const minD = 2.35;
        if (d2 >= minD * minD || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), nx = dx / d, nz = dz / d;
        v.x += nx * (minD - d); v.z += nz * (minD - d);
        const vn = v.vx * nx + v.vz * nz;
        if (vn < 0) { v.vx -= nx * vn * 1.05; v.vz -= nz * vn * 1.05; }
      }
    }

    _toggleVehicle() {
      if (this.state !== 'playing' || this.rotateBlocked) return;
      if (this.mode === 'driving') this._exitVehicle();
      else {
        const v = this._findNearVehicle(3.5);
        if (v) this._enterVehicle(v);
      }
    }

    _findNearVehicle(range) {
      let best = null, bd = range;
      const p = this.player;
      for (const v of this.vehicles) {
        const d = Math.hypot(v.x - p.pos[0], v.z - p.pos[2]);
        if (d < bd) { bd = d; best = v; }
      }
      return best;
    }

    _enterVehicle(v) {
      const p = this.player;
      this.activeVehicle = v;
      this.mode = 'driving';
      if (v.mode === 'traffic' && v.loop) {
        const loop = v.loop;
        const tangentSign = loop.dir > 0 ? 1 : -1;
        const speed = loop.speed * loop.radius * tangentSign;
        v.vx = -Math.sin(v.loopAngle) * speed * (loop.dir > 0 ? 1 : -1) * (loop.dir > 0 ? 1 : -1);
        // simpler exact tangent: dir>0 CCW tangent (-sin, cos), dir<0 CW tangent (sin, -cos)
        if (loop.dir > 0) { v.vx = -Math.sin(v.loopAngle) * speed; v.vz = Math.cos(v.loopAngle) * speed; }
        else { v.vx = Math.sin(v.loopAngle) * (loop.speed * loop.radius); v.vz = -Math.cos(v.loopAngle) * (loop.speed * loop.radius); }
        v.mode = 'parked';
        v.loop = null;
      } else {
        v.mode = 'parked';
      }
      if (!v.gi) {
        v.gi = this.renderer.giRegisterDynamic({
          shape: 'box', center: [v.x, 0.88, v.z], half: [1.0, 0.86, 2.28],
          color: GI_CAR_COLORS[v.paint] || [0.3, 0.3, 0.32], style: 1
        });
      }
      this.touchAim = false; this.input.aim = false; this.input.fire = false; this.touchHandbrake = false;
      p.reloading = false;
      this.lookYaw = 0; this.lookTimer = 0; this.camElDrive = 0.33;
      this.keys.Space = false;
      this.audio.play('empty');
      this._updateTouchUI();
    }

    _exitVehicle() {
      const v = this.activeVehicle;
      if (!v) return;
      const p = this.player;
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      const rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
      let placed = false;
      for (const side of [1, -1]) {
        const pos = [v.x + rx * side * 1.85 - fx * 0.35, 0, v.z + rz * side * 1.85 - fz * 0.35];
        this._resolvePlayerHorizontal(pos, 0, v);
        if (Math.hypot(pos[0] - v.x, pos[2] - v.z) > 1.45 && Math.hypot(pos[0], pos[2]) < this.city.boundRadius) {
          p.pos[0] = pos[0]; p.pos[2] = pos[2]; placed = true; break;
        }
      }
      if (!placed) { p.pos[0] = v.x; p.pos[2] = v.z; }
      p.pos[1] = 0; p.vel[0] = 0; p.vel[2] = 0; p.vy = 0; p.onGround = true;
      v.mode = 'parked'; v.vx = 0; v.vz = 0; v.speedF = 0; v.steer = 0;
      this.activeVehicle = null;
      this.mode = 'onFoot';
      this.camYaw = v.yaw; this.camEl = 0.3;
      this.input.fire = false; this.input.aim = false; this.touchAim = false; this.touchHandbrake = false;
      this.keys.Space = false;
      this.audio.setEngine(0, false, false);
      this._updateTouchUI();
    }

    _resolvePlayerHorizontal(pos, feetY, skipVehicle) {
      const obbs = this.scene.colliders.obbs, cyls = this.scene.colliders.cylinders;
      const R = 0.42;
      for (let iter = 0; iter < 2; iter++) {
        for (const o of obbs) {
          const top = o.cy + o.hy, bottom = o.cy - o.hy;
          if (feetY >= top - 0.48) continue;
          if (feetY + 1.75 < bottom) continue;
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
          if (feetY >= top - 0.48) continue;
          const dx = pos[0] - o.cx, dz = pos[2] - o.cz;
          const rr = o.r + R;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr && d2 > 1e-8) {
            const d = Math.sqrt(d2), k = (rr - d) / d;
            pos[0] += dx * k; pos[2] += dz * k;
          }
        }
        // vehicle bodies (three circles along each car axis)
        for (const v of this.vehicles) {
          if (v === skipVehicle) continue;
          const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
          for (const off of [-1.35, 0, 1.35]) {
            const cx = v.x + fx * off, cz = v.z + fz * off;
            const dx = pos[0] - cx, dz = pos[2] - cz;
            const rr = R + 0.98;
            const d2 = dx * dx + dz * dz;
            if (d2 < rr * rr && d2 > 1e-8) {
              const d = Math.sqrt(d2), k = (rr - d) / d;
              pos[0] += dx * k; pos[2] += dz * k;
            }
          }
        }
      }
    }

    _updateTrafficAndPeds(dt) {
      // traffic loops
      for (const v of this.vehicles) {
        if (v.mode !== 'traffic' || !v.loop) continue;
        const loop = v.loop;
        v.loopAngle += loop.dir * loop.speed * dt;
        v.x = Math.cos(v.loopAngle) * v.loopRadius;
        v.z = Math.sin(v.loopAngle) * v.loopRadius;
        v.yaw = loop.dir > 0 ? -v.loopAngle : Math.PI - v.loopAngle;
        const tangSpeed = loop.speed * loop.radius;
        v.vx = Math.sin(v.yaw) * tangSpeed; // velocity used only if hijacked mid-frame, approx
        v.vz = Math.cos(v.yaw) * tangSpeed;
      }
      // pedestrians
      for (const ped of this.peds) {
        const angSpeed = ped.dir * ped.walkingSpeed / ped.radius;
        ped.angle += angSpeed * dt;
        ped.phase += ped.walkingSpeed * dt * 3.4;
        ped.x = Math.cos(ped.angle) * ped.radius;
        ped.z = Math.sin(ped.angle) * ped.radius;
        ped.yaw = ped.dir > 0 ? -ped.angle : Math.PI - ped.angle;
      }
    }

    /* ============================================================
     * Camera
     * ============================================================ */
    _raycastCity(origin, dir, maxDist, opts = {}) {
      let bestT = maxDist;
      const o = origin, d = dir;
      const obbs = this.scene.colliders.obbs, cyls = this.scene.colliders.cylinders;
      for (const ob of obbs) {
        const c = Math.cos(ob.yaw), s = Math.sin(ob.yaw);
        const rx0 = o[0] - ob.cx, ry0 = o[1] - ob.cy, rz0 = o[2] - ob.cz;
        const lo = [c * rx0 - s * rz0, ry0, s * rx0 + c * rz0];
        const ld = [c * d[0] - s * d[2], d[1], s * d[0] + c * d[2]];
        const h = [ob.hx, ob.hy, ob.hz];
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
        if (ok && tmin > 0.02 && tmin < bestT) bestT = tmin;
      }
      const a2 = d[0] * d[0] + d[2] * d[2];
      if (a2 > 1e-8) {
        for (const ob of cyls) {
          const mx = o[0] - ob.cx, mz = o[2] - ob.cz;
          const b = mx * d[0] + mz * d[2];
          const cc = mx * mx + mz * mz - ob.r * ob.r;
          const disc = b * b - a2 * cc;
          if (disc < 0) continue;
          const sq = Math.sqrt(disc);
          const t1 = (-b - sq) / a2;
          if (t1 > 0.02 && t1 < bestT) {
            const y = o[1] + d[1] * t1;
            if (y >= ob.cy - ob.hy && y <= ob.cy + ob.hy) bestT = t1;
          }
        }
      }
      if (opts.ground !== false && d[1] < -1e-4 && o[1] > 0.05) {
        const tg = (0.04 - o[1]) / d[1];
        if (tg > 0.02 && tg < bestT) bestT = tg;
      }
      return { t: bestT, hit: bestT < maxDist - 1e-4 };
    }

    _cameraCollide(target, desired) {
      const dx = desired[0] - target[0], dy = desired[1] - target[1], dz = desired[2] - target[2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 0.2) return desired;
      const dir = [dx / dist, dy / dist, dz / dist];
      const hit = this._raycastCity(target, dir, dist, { ground: false });
      let t = dist;
      if (hit.hit) t = Math.max(0.9, hit.t - 0.35);
      // also keep camera above the pavement
      const out = [target[0] + dir[0] * t, Math.max(0.35, target[1] + dir[1] * t), target[2] + dir[2] * t];
      return out;
    }

    _makeCamera(pos, lookTarget, fovY, near = NEAR, far = FAR) {
      const view = m4.lookAt(pos, lookTarget, [0, 1, 0]);
      const aspect = this.renderer.width / this.renderer.height;
      const proj = m4.perspective(fovY, aspect, near, far);
      return {
        pos: [pos[0], pos[1], pos[2]], view, proj, invProj: m4.invert(proj), fovY, aspect, near, far,
        forward: [-view[2], -view[6], -view[10]],
        right: [view[0], view[4], view[8]],
        up: [view[1], view[5], view[9]]
      };
    }

    _updateCamera(dt) {
      const t = this.time;
      if (this.state === 'menu') {
        const c = this.city.start;
        const sway = Math.sin(t * 0.09) * 0.5;
        const pos = [c.x + 2.4 + sway, 3.9 + Math.sin(t * 0.13) * 0.12, c.z + 0.9];
        const look = [1.6 + sway * 0.4, 5.8, 1.2];
        this._camera = this._makeCamera(pos, look, 57 * PI / 180);
        return;
      }
      if (this.mode === 'driving' && this.activeVehicle) {
        const v = this.activeVehicle;
        const camYaw = v.yaw + this.lookYaw;
        const el = this.camElDrive;
        const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
        const dist = 8.3 + clamp(Math.abs(v.speedF) / 24, 0, 1) * 1.6;
        const target = [v.x, 1.25, v.z];
        const desired = [target[0] - fx * dist * Math.cos(el), target[1] + 0.65 + dist * Math.sin(el), target[2] - fz * dist * Math.cos(el)];
        const pos = this._cameraCollide([v.x, 1.7, v.z], desired);
        const look = [v.x + Math.sin(v.yaw) * 2.4, 1.35, v.z + Math.cos(v.yaw) * 2.4];
        const fov = (69 + clamp(Math.abs(v.speedF) / 24, 0, 1) * 8) * PI / 180;
        const shake = this.shake;
        if (shake > 0.01) { pos[0] += Math.sin(t * 71) * 0.025 * shake; pos[1] += Math.cos(t * 83) * 0.025 * shake; }
        this._camera = this._makeCamera(pos, look, fov);
        return;
      }
      const p = this.player;
      const aiming = this.input.aim && !p.reloading;
      const dist = aiming ? 3.5 : 4.9;
      const shoulder = aiming ? 0.55 : 0;
      const fy = Math.sin(this.camYaw), fz = Math.cos(this.camYaw);
      // aiming camera shifts to the right shoulder (character right is local -X = screen-right)
      const rx = -Math.cos(this.camYaw), rz = Math.sin(this.camYaw);
      const target = [p.pos[0], p.pos[1] + 1.5, p.pos[2]];
      const el = this.camEl;
      const desired = [
        target[0] + rx * shoulder - fy * dist * Math.cos(el),
        target[1] + 0.3 + dist * Math.sin(el),
        target[2] + rz * shoulder - fz * dist * Math.cos(el)
      ];
      const pos = this._cameraCollide(target, desired);
      const look = [target[0] + fy * 0.9 + rx * shoulder, target[1] + 0.3 + this.recoil * 0.4, target[2] + fz * 0.9 + rz * shoulder];
      const fov = (68 + (p.sprinting && Math.hypot(p.vel[0], p.vel[2]) > 2 ? 2.5 : 0) - (aiming ? 5 : 0)) * PI / 180;
      const shake = this.shake;
      if (shake > 0.01) { pos[0] += Math.sin(t * 79) * 0.02 * shake; pos[1] += Math.cos(t * 91) * 0.02 * shake; }
      this._camera = this._makeCamera(pos, look, fov);
    }

    /* ============================================================
     * Weapon (on foot)
     * ============================================================ */
    _startReload() {
      const p = this.player;
      if (p.reloading || p.ammo === p.magSize || this.mode !== 'onFoot') return;
      p.reloading = true; p.reloadTimer = 1.55; p.reloadEndSound = false;
      this.audio.play('reloadStart');
    }

    _updateWeapon(dt) {
      const p = this.player;
      this.fireCooldown = Math.max(0, this.fireCooldown - dt);
      if (p.reloading) {
        p.reloadTimer -= dt;
        if (!p.reloadEndSound && p.reloadTimer < 0.42) { p.reloadEndSound = true; this.audio.play('reloadEnd'); }
        if (p.reloadTimer <= 0) { p.reloading = false; p.ammo = p.magSize; }
      } else if (this.input.fire && this.fireCooldown <= 0 && this.state === 'playing') {
        if (p.ammo > 0) this._shoot();
        else { this.audio.play('empty'); this.fireCooldown = 0.25; this._startReload(); }
      }
    }

    _muzzleWorld() {
      const p = this.player;
      const yaw = this.camYaw;
      const fy = Math.sin(yaw), fz = Math.cos(yaw), rx = -Math.cos(yaw), rz = Math.sin(yaw);
      return [p.pos[0] + fy * 0.78 + rx * 0.14, p.pos[1] + 1.27, p.pos[2] + fz * 0.78 + rz * 0.14];
    }

    _shoot() {
      const p = this.player, cam = this._camera;
      p.ammo--;
      this.shotsFired++;
      this.fireCooldown = 0.108;
      this.fireHoldTimer = 0.65;
      const aiming = this.input.aim;
      const moving = Math.hypot(p.vel[0], p.vel[2]);
      const spread = (aiming ? 0.0024 : 0.0058) + moving * 0.0003;
      const ang = Math.random() * TAU, rad = Math.sqrt(Math.random()) * spread;
      const f = cam.forward, r = cam.right, u = cam.up;
      const dir = vec3.normalize([
        f[0] + r[0] * Math.cos(ang) * rad + u[0] * Math.sin(ang) * rad,
        f[1] + r[1] * Math.cos(ang) * rad + u[1] * Math.sin(ang) * rad,
        f[2] + r[2] * Math.cos(ang) * rad + u[2] * Math.sin(ang) * rad
      ]);
      const origin = cam.pos;
      const worldHit = this._raycastCity(origin, dir, 95, { ground: true });
      let endT = worldHit.t, hitDrone = null, hitPoint = null;
      for (const d of this.drones) {
        if (d.dead) continue;
        const ox = d.pos[0] - origin[0], oy = d.pos[1] - origin[1], oz = d.pos[2] - origin[2];
        const tca = ox * dir[0] + oy * dir[1] + oz * dir[2];
        if (tca < 0.3) continue;
        const d2 = ox * ox + oy * oy + oz * oz - tca * tca;
        const rr = 0.82;
        if (d2 > rr * rr) continue;
        const thc = Math.sqrt(rr * rr - d2);
        let t = tca - thc;
        if (t < 0.3) t = tca + thc;
        if (t > 0.3 && t < endT) {
          endT = t; hitDrone = d;
          hitPoint = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
        }
      }
      const end = [origin[0] + dir[0] * endT, origin[1] + dir[1] * endT, origin[2] + dir[2] * endT];
      const muzzle = this._muzzleWorld();
      if (hitDrone && hitPoint) {
        this.shotsHit++;
        const isCrit = hitPoint[1] > hitDrone.pos[1] + 0.12;
        this._damageDrone(hitDrone, isCrit ? 52 : 34, hitPoint, isCrit, dir);
      } else {
        const groundHit = Math.abs(end[1]) < 0.25;
        this._spawnSparks(end, [-dir[0], 0.35, -dir[2]], 6, groundHit ? [1.6, 1.3, 0.9] : [3.0, 2.1, 1.2], 3.0, 0.045, 0.28);
        this._spawnSparks(end, [-dir[0], 0.5, -dir[2]], 3, [0.75, 0.65, 0.52], 1.2, 0.12, 0.45, true);
        this.audio.play('impact');
      }
      this.tracers.push({ a: muzzle, b: end, life: 0.07, maxLife: 0.07, color: [3.2, 1.8, 0.65] });
      this.particles.push({
        pos: [muzzle[0], muzzle[1], muzzle[2]], vel: [dir[0] * 1.3, dir[1] * 1.3, dir[2] * 1.3],
        life: 0.055, maxLife: 0.06, size: 0.62, color: [4.4, 2.3, 0.85], gravity: 0, drag: 4
      });
      this.timedLights.push({ pos: muzzle, color: [1.0, 0.62, 0.28], intensity: 26, radius: 13, life: 0.07, maxLife: 0.07 });
      this.recoil = Math.min(0.5, this.recoil + (aiming ? 0.07 : 0.11));
      this.camEl = clamp(this.camEl - 0.004, -0.2, 0.95);
      this.shake = Math.min(1, this.shake + 0.06);
      this.audio.play('shoot');
      if (p.ammo === 0) this._startReload();
    }

    /* ============================================================
     * Drones / bolts
     * ============================================================ */
    _spawnDrone(x, z, opts = {}) {
      const hp = opts.hp || 100;
      const d = {
        pos: [x, 2.6, z], hp, maxHp: hp,
        speed: opts.speed || 3.1,
        fireInterval: opts.fireInterval || (1.3 + Math.random() * 0.6),
        attackTimer: 1.0 + Math.random() * 1.4,
        strafeDir: Math.random() < 0.5 ? 1 : -1, strafeTimer: 1.5 + Math.random() * 2.2,
        orbitR: 8.5 + Math.random() * 2.5,
        bobPhase: Math.random() * TAU, yaw: Math.random() * TAU,
        hitFlash: 0, dead: false, deathT: 0, spawnT: 0, radius: 0.82,
        giModel: null
      };
      d.giModel = this.renderer.giRegisterDynamic({
        shape: 'ellipsoid', center: d.pos, half: [1.02, 0.82, 1.02],
        color: [0.24, 0.28, 0.36], style: 1
      });
      this.drones.push(d);
      this._spawnSparks(d.pos, [0, 1, 0], 10, [0.4, 1.2, 1.7], 2.5, 0.05, 0.5);
      this.audio.play('spawn');
      return d;
    }

    _spawnDroneRing(center, count, radiusMin, radiusMax, opts = {}) {
      const list = [];
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU + Math.random() * 0.3;
        const r = lerp(radiusMin, radiusMax, Math.random());
        const x = center[0] + Math.cos(a) * r, z = center[1] + Math.sin(a) * r;
        list.push(this._spawnDrone(x, z, opts));
      }
      return list;
    }

    _enemyBlocked(x, z) {
      if (Math.hypot(x, z) > this.city.boundRadius - 1.5) return true;
      const r = 1.15;
      for (const o of this.scene.colliders.obbs) {
        const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
        const dx = x - o.cx, dz = z - o.cz;
        const lx = c * dx - s * dz, lz = s * dx + c * dz;
        const qx = clamp(lx, -o.hx, o.hx), qz = clamp(lz, -o.hz, o.hz);
        const ox = lx - qx, oz = lz - qz;
        if (ox * ox + oz * oz < r * r) return true;
      }
      for (const o of this.scene.colliders.cylinders) {
        if (o.cy + o.hy < 2.4) continue;
        const dx = x - o.cx, dz = z - o.cz;
        const rr = o.r + 1.0;
        if (dx * dx + dz * dz < rr * rr) return true;
      }
      return false;
    }

    _playerTargetPoint() {
      if (this.mode === 'driving' && this.activeVehicle) {
        const v = this.activeVehicle;
        return [v.x, 1.25, v.z];
      }
      const p = this.player;
      return [p.pos[0], p.pos[1] + 1.15, p.pos[2]];
    }

    _updateDrones(dt) {
      const tp = this._playerTargetPoint();
      for (const d of this.drones) {
        if (d.dead) { d.deathT += dt; continue; }
        d.spawnT += dt;
        d.hitFlash = Math.max(0, d.hitFlash - dt);
        const dx = tp[0] - d.pos[0], dz = tp[2] - d.pos[2];
        const dist = Math.hypot(dx, dz) || 0.001;
        const dirX = dx / dist, dirZ = dz / dist;
        d.yaw = dampAngle(d.yaw, Math.atan2(dirX, dirZ), 5, dt);
        d.strafeTimer -= dt;
        if (d.strafeTimer <= 0) { d.strafeDir = Math.random() < 0.5 ? -1 : 1; d.strafeTimer = 1.6 + Math.random() * 2.4; }
        // orbit at preferred radius
        const radial = clamp((dist - d.orbitR) * 0.35, -1, 1);
        const tangX = -dirZ * d.strafeDir, tangZ = dirX * d.strafeDir;
        let mvx = dirX * radial + tangX * 0.8, mvz = dirZ * radial + tangZ * 0.8;
        for (const other of this.drones) {
          if (other === d || other.dead) continue;
          const sx = d.pos[0] - other.pos[0], sz = d.pos[2] - other.pos[2];
          const sd = Math.hypot(sx, sz);
          if (sd < 2.7 && sd > 0.001) { mvx += (sx / sd) * (2.7 - sd) * 0.8; mvz += (sz / sd) * (2.7 - sd) * 0.8; }
        }
        const ml = Math.hypot(mvx, mvz) || 1; mvx /= ml; mvz /= ml;
        const step = d.speed * dt * (d.spawnT < 0.4 ? 0.25 : 1);
        const nx = d.pos[0] + mvx * step, nz = d.pos[2] + mvz * step;
        if (!this._enemyBlocked(nx, nz)) { d.pos[0] = nx; d.pos[2] = nz; }
        else if (!this._enemyBlocked(nx, d.pos[2])) d.pos[0] = nx;
        else if (!this._enemyBlocked(d.pos[0], nz)) d.pos[2] = nz;
        else { d.strafeDir *= -1; d.strafeTimer = 1.4 + Math.random() * 2; }
        // hover height
        const targetY = 2.55 + Math.sin(this.time * 1.9 + d.bobPhase) * 0.24;
        d.pos[1] = damp(d.pos[1], targetY, 4, dt);
        if (d.giModel) this.renderer.giMoveDynamic(d.giModel, d.pos);
        // attack
        d.attackTimer -= dt;
        const eye = [d.pos[0] + dirX * 0.5, d.pos[1] + 0.02, d.pos[2] + dirZ * 0.5];
        if (d.attackTimer <= 0 && d.spawnT > 0.7) {
          const dvec = vec3.sub(tp, eye);
          const dd = vec3.len(dvec);
          const los = dd > 0.5 && !this._raycastCity(eye, vec3.scale(dvec, 1 / dd), dd - 0.4, { ground: false }).hit;
          if (los && dist < 30) {
            this._droneFire(d, eye, tp);
            d.attackTimer = d.fireInterval * (0.82 + Math.random() * 0.4);
          } else d.attackTimer = 0.45;
        }
      }
      this.drones = this.drones.filter((d) => !d.dead || d.deathT < 0.75);
    }

    _droneFire(d, eye, target) {
      const p = this.player;
      const lead = this.mode === 'driving' ? 0.25 : 0.14;
      const tx = target[0] + p.vel[0] * lead + (Math.random() - 0.5) * 1.25;
      const ty = target[1] + (Math.random() - 0.5) * 0.7;
      const tz = target[2] + p.vel[2] * lead + (Math.random() - 0.5) * 1.25;
      const dir = vec3.normalize([tx - eye[0], ty - eye[1], tz - eye[2]]);
      const speed = 22;
      this.bolts.push({
        pos: [eye[0] + dir[0] * 0.5, eye[1] + dir[1] * 0.5, eye[2] + dir[2] * 0.5],
        vel: [dir[0] * speed, dir[1] * speed, dir[2] * speed],
        life: 3.6, damage: 8, radius: 0.22
      });
      this._spawnSparks(eye, dir, 3, [4.0, 1.5, 0.5], 3.0, 0.06, 0.12);
      this.audio.play('enemyShoot');
    }

    _updateBolts(dt, passive) {
      for (let i = this.bolts.length - 1; i >= 0; i--) {
        const b = this.bolts[i];
        const prev = b.pos;
        const speed = vec3.len(b.vel);
        const dir = vec3.scale(b.vel, 1 / speed);
        const dist = speed * dt;
        const next = vec3.addScaled(prev, b.vel, dt);
        let remove = false;
        // building / ground collision (segment ends)
        const hit = this._raycastCity(prev, dir, dist, { ground: true });
        if (hit.hit) {
          const hp = vec3.addScaled(prev, dir, hit.t);
          this._spawnSparks(hp, vec3.scale(dir, -1), 6, [3.4, 1.3, 0.45], 3.0, 0.05, 0.35);
          remove = true;
        }
        if (!remove && !passive) {
          // player hit test
          const pc = this.mode === 'driving' && this.activeVehicle
            ? [this.activeVehicle.x, 1.2, this.activeVehicle.z]
            : [this.player.pos[0], this.player.pos[1] + 1.05, this.player.pos[2]];
          const rel = vec3.sub(pc, prev);
          const proj = clamp(vec3.dot(rel, dir), 0, dist);
          const closest = vec3.addScaled(prev, dir, proj);
          const pd = vec3.dist(closest, pc);
          const hitR = this.mode === 'driving' ? 1.35 : 0.58;
          if (pd < hitR + b.radius && proj <= dist + 0.15) {
            this._damagePlayer(b.damage * (this.mode === 'driving' ? 0.65 : 1), closest);
            this._spawnSparks(closest, vec3.scale(dir, -1), 7, [4.0, 1.6, 0.6], 3.0, 0.055, 0.3);
            remove = true;
          }
        }
        if (remove) { this.bolts.splice(i, 1); continue; }
        b.pos = next;
        b.life -= dt;
        if (b.life <= 0) this.bolts.splice(i, 1);
      }
    }

    _damageDrone(d, dmg, hitPoint, isCrit, dir) {
      if (d.dead) return;
      d.hp -= dmg;
      d.hitFlash = 0.09;
      this._spawnSparks(hitPoint, vec3.scale(dir, -1), 8, isCrit ? [4.5, 3.4, 1.4] : [0.8, 2.6, 3.6], 3.6, 0.05, 0.32);
      if (d.hp <= 0) this._killDrone(d, isCrit);
      else {
        this.audio.play(isCrit ? 'crit' : 'hit');
        this._hitmarker(isCrit ? 'crit' : 'hit');
      }
    }

    _killDrone(d, isCrit) {
      if (d.dead) return;
      d.dead = true; d.deathT = 0; d.hp = 0;
      if (d.giModel) { this.renderer.giRemoveDynamic(d.giModel); d.giModel = null; }
      this.kills++;
      const bonus = 100 + (isCrit ? 40 : 0);
      this.money += bonus;
      this._addKillFeed(`无人机击毁 +$${bonus}${isCrit ? ' 暴击' : ''}`);
      this._explode(d.pos);
      this.timedLights.push({ pos: [d.pos[0], d.pos[1], d.pos[2]], color: [1.0, 0.52, 0.2], intensity: 65, radius: 16, life: 0.45, maxLife: 0.45 });
      this.audio.play('explosion');
      this.audio.play('kill');
      this._hitmarker('kill');
      this.shake = Math.min(1, this.shake + 0.22);
    }

    _explode(pos) {
      for (let i = 0; i < 5; i++) {
        this.particles.push({
          pos: [pos[0] + (Math.random() - 0.5) * 0.7, pos[1] + (Math.random() - 0.5) * 0.6, pos[2] + (Math.random() - 0.5) * 0.7],
          vel: [(Math.random() - 0.5) * 1.5, 0.6 + Math.random() * 1.5, (Math.random() - 0.5) * 1.5],
          life: 0.25 + Math.random() * 0.2, maxLife: 0.45, size: 1.5 + Math.random() * 1.3,
          color: [4.5, 1.8, 0.55], gravity: -1.5, drag: 2.5
        });
      }
      for (let i = 0; i < 26; i++) {
        const d = vec3.normalize([Math.random() * 2 - 1, Math.random() * 1.5 - 0.3, Math.random() * 2 - 1]);
        const sp = 3 + Math.random() * 7;
        this.particles.push({
          pos: [pos[0], pos[1], pos[2]], vel: [d[0] * sp, d[1] * sp + 1.5, d[2] * sp],
          life: 0.35 + Math.random() * 0.55, maxLife: 0.9, size: 0.055 + Math.random() * 0.05,
          color: Math.random() < 0.5 ? [4.5, 1.7, 0.5] : [4.2, 3.0, 1.2], gravity: 9, drag: 1.2
        });
      }
      for (let i = 0; i < 6; i++) {
        this.particles.push({
          pos: [pos[0] + (Math.random() - 0.5) * 0.6, pos[1] + (Math.random() - 0.5) * 0.4, pos[2] + (Math.random() - 0.5) * 0.6],
          vel: [(Math.random() - 0.5) * 1.6, 0.6 + Math.random() * 1.2, (Math.random() - 0.5) * 1.6],
          life: 0.7 + Math.random() * 0.5, maxLife: 1.2, size: 0.45 + Math.random() * 0.4,
          color: [0.28, 0.2, 0.14], gravity: -0.5, drag: 1.6
        });
      }
    }

    _damagePlayer(amount, from) {
      if (this.state !== 'playing') return;
      const p = this.player;
      p.lastDamage = this.time;
      let remaining = amount;
      if (p.shield > 0) {
        const absorbed = Math.min(p.shield, remaining);
        p.shield -= absorbed; remaining -= absorbed;
      }
      if (remaining > 0) p.health -= remaining;
      this.damageFlash = Math.min(1.2, this.damageFlash + 0.45 + amount * 0.025);
      this.shake = Math.min(1, this.shake + (this.mode === 'driving' ? 0.18 : 0.32));
      this.audio.play('hurt');
      if (p.health <= 0) { p.health = 0; this._die(); }
    }

    /* ============================================================
     * Missions
     * ============================================================ */
    _startMission(index) {
      const defs = this.city.missionDefs;
      if (index < 0 || index >= defs.length) return;
      const def = defs[index];
      this.missionIndex = index;
      this.mission = {
        def, index,
        stage: def.type === 'deliver' ? 'findCar' : 'goto',
        targetVehicle: null,
        missionDrones: [],
        spawned: false
      };
      if (def.carTag) this.mission.targetVehicle = this.vehicles.find((v) => v.tag === def.carTag) || null;
      this._banner(`委托 ${index + 1} / ${defs.length} · ${def.title}`, def.type === 'deliver' ? '前往标记点取得车辆' : '前往中央广场清场', 2.6);
      this.audio.play('wave');
    }

    _updateMissions(dt) {
      if (this.missionCooldown > 0) {
        this.missionCooldown -= dt;
        if (this.missionCooldown <= 0) {
          if (this.pendingWin) this._win();
          else if (this.missionIndex + 1 < this.city.missionDefs.length) this._startMission(this.missionIndex + 1);
        }
        return;
      }
      const m = this.mission;
      if (!m) return;
      const def = m.def;
      const p = this.player;
      if (def.type === 'deliver') {
        const target = m.targetVehicle;
        if (!target) return;
        if (m.stage === 'findCar') {
          if (this.activeVehicle === target) {
            m.stage = 'deliver';
            this._banner('委托进行中', '把车辆送到标记交货点', 2.4);
            this.audio.play('hit');
            if (def.drones > 0 && !m.spawned) {
              m.spawned = true;
              const ang = Math.random() * TAU;
              m.missionDrones = this._spawnDroneRing([target.x + Math.cos(ang) * 12, target.z + Math.sin(ang) * 12], def.drones, 1, 4, { speed: 4.2, fireInterval: 1.7, hp: 120 });
            }
          }
        } else if (m.stage === 'deliver') {
          if (this.activeVehicle === target) {
            const d = Math.hypot(target.x - def.dropoff[0], target.z - def.dropoff[1]);
            if (d < def.radius && Math.abs(target.speedF) < 4.0) this._completeMission();
          }
        }
      } else if (def.type === 'eliminate') {
        const c = def.center;
        const d = Math.hypot(p.pos[0] - c[0], p.pos[2] - c[1]);
        if (!m.spawned && d < def.radius) {
          m.spawned = true; m.stage = 'eliminate';
          m.missionDrones = this._spawnDroneRing([c[0], c[1]], def.count, 8.6, 10.6, { speed: 3.0, fireInterval: 1.5, hp: 100 });
          this._banner('敌方出现', `击毁全部 ${def.count} 架敌对无人机`, 2.2);
        }
        if (m.spawned && m.missionDrones.length > 0 && m.missionDrones.every((d0) => d0.dead)) {
          this._completeMission();
        }
      }
    }

    _completeMission() {
      const m = this.mission;
      if (!m) return;
      const def = m.def;
      this.money += def.reward;
      this.missionsDone = Math.min(3, (this.missionsDone || 0) + 1);
      this._banner('委托完成', `+$${def.reward}  ${def.title}`, 2.4);
      this._addKillFeed(`委托完成 +$${def.reward}`);
      this.audio.play('clear');
      const isLast = this.missionIndex >= this.city.missionDefs.length - 1;
      this.pendingWin = isLast;
      this.mission = null;
      this.missionCooldown = 2.8;
      // remove any surviving mission drones after a short grace (only relevant for non-eliminate)
      for (const d of m.missionDrones) if (d && !d.dead) { d.hp = 1; this._killDrone(d, false); }
    }

    _markerInfo() {
      const m = this.mission;
      if (!m) return null;
      const def = m.def;
      if (def.type === 'deliver') {
        const target = m.targetVehicle;
        if (!target) return null;
        if (m.stage === 'findCar') return { pos: [target.x, 0, target.z], radius: 3.4, color: [1.0, 0.78, 0.22], target };
        return { pos: [def.dropoff[0], 0, def.dropoff[1]], radius: def.radius, color: [1.0, 0.78, 0.22], target };
      }
      return { pos: [def.center[0], 0, def.center[1]], radius: 5.0, color: [1.0, 0.78, 0.22], target: null };
    }

    _stats() {
      return {
        money: this.money, kills: this.kills, time: this.gameTime,
        accuracy: this.shotsFired > 0 ? Math.round((this.shotsHit / this.shotsFired) * 100) : 0,
        missions: this.missionsDone || 0
      };
    }

    _die() {
      if (this.state !== 'playing') return;
      this.state = 'dead';
      this.deathT = 0;
      this.input.fire = false; this.input.aim = false;
      this.keys = {};
      this._resetTouchState();
      this.audio.play('lose');
      this.audio.setEngine(0, false, false);
      this._unlock();
      this.el.waveBanner.classList.remove('show');
      this._showOverlay('dead', this._stats());
      this._updateOrientation();
    }

    _win() {
      if (this.state !== 'playing' && this.state !== 'paused') return;
      this.state = 'won';
      this.winT = 0;
      this.input.fire = false; this.input.aim = false;
      this.keys = {};
      this._resetTouchState();
      this.audio.play('win');
      this.audio.setEngine(0, false, false);
      this._unlock();
      this.el.waveBanner.classList.remove('show');
      const s = this._stats();
      s.missions = 3;
      this._showOverlay('won', s);
      this._updateOrientation();
    }

    /* ============================================================
     * Particles / tracers / lights
     * ============================================================ */
    _spawnSparks(pos, normal, count, color, speed, size, life, soft = false) {
      const n = vec3.normalize(normal || [0, 1, 0]);
      for (let i = 0; i < count; i++) {
        const rnd = vec3.normalize([Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1]);
        const d = vec3.normalize([n[0] + rnd[0] * 0.95, n[1] + rnd[1] * 0.95 + 0.28, n[2] + rnd[2] * 0.95]);
        const sp = speed * (0.35 + Math.random() * 0.9);
        this.particles.push({
          pos: [pos[0] + d[0] * 0.05, pos[1] + d[1] * 0.05, pos[2] + d[2] * 0.05],
          vel: [d[0] * sp, d[1] * sp + (soft ? 0.6 : 0.1), d[2] * sp],
          life: life * (0.55 + Math.random() * 0.75), maxLife: life * 1.35,
          size: size * (0.6 + Math.random() * 0.8), color,
          gravity: soft ? -0.4 : 9.5, drag: soft ? 2.3 : 1.0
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
        pt.pos[0] += pt.vel[0] * dt; pt.pos[1] += pt.vel[1] * dt; pt.pos[2] += pt.vel[2] * dt;
        if (pt.pos[1] < 0.03) { pt.pos[1] = 0.03; pt.vel[1] *= -0.35; pt.vel[0] *= 0.6; pt.vel[2] *= 0.6; }
      }
      if (arr.length > 900) arr.splice(0, arr.length - 900);
    }

    _updateTracers(dt) {
      for (let i = this.tracers.length - 1; i >= 0; i--) {
        const tr = this.tracers[i];
        tr.life -= dt;
        if (tr.life <= 0) this.tracers.splice(i, 1);
      }
    }

    _updateTimedLights(dt) {
      for (let i = this.timedLights.length - 1; i >= 0; i--) {
        const l = this.timedLights[i];
        l.life -= dt;
        if (l.life <= 0) this.timedLights.splice(i, 1);
      }
      if (this.timedLights.length > 6) this.timedLights = this.timedLights.slice(0, 6);
    }

    _updateFeed(dt) {
      for (let i = this.feedItems.length - 1; i >= 0; i--) {
        const f = this.feedItems[i];
        f.timer -= dt;
        if (f.timer < 0.6) f.el.style.opacity = Math.max(0, f.timer / 0.6).toFixed(2);
        if (f.timer <= 0) {
          if (f.el.parentNode) f.el.parentNode.removeChild(f.el);
          this.feedItems.splice(i, 1);
        }
      }
    }

    /* ============================================================
     * Character / parts building for rendering
     * ============================================================ */
    _charParts(out, proto, root, opts) {
      // root: Matrix4 at feet; character faces +Z, +Y up, -X = character's right
      const phase = opts.phase || 0;
      const move = opts.move || 0;
      const matJacket = opts.jacketMat || 'jacket';
      const matPants = opts.pantsMat || 'pants';
      const matHair = opts.hairMat || 'hair';
      const matSkin = opts.skinMat || 'skin';
      const noShadow = !!opts.noShadow;
      const scale = opts.scale || 1;
      const base = m4.mul(root, m4.translation(0, Math.abs(Math.sin(phase)) * 0.030 * move, 0));
      const R = m4.mul(base, m4.scaling(scale, scale, scale));
      const resolve = (m) => {
        if (m === 'jacket') return matJacket;
        if (m === 'pants') return matPants;
        if (m === 'hair') return matHair;
        if (m === 'skin') return matSkin;
        if (m === 'trim') return 'polymer';
        if (m === 'glass') return 'carGlass';
        return m;
      };
      const emit = (bone, local, noSh = noShadow) => {
        const list = proto[bone];
        if (!list) return;
        for (const pt of list) {
          out.push({ material: resolve(pt.mat), mesh: pt.mesh, matrix: m4.mul(R, local), noShadow: noSh });
        }
      };
      const mm = (...ms) => ms.reduce((a, b) => m4.mul(a, b));
      const rx = (a) => m4.compose(0, 0, 0, a, 0, 0);
      const tr = (x, y, z) => m4.translation(x, y, z);

      // static torso & head (jacket, pelvis, collar, zipper, head, hair); head slightly reduced for proportions
      emit('torso', m4.create());
      const headM = m4.mul(m4.translation(0, 1.53, 0),
                           m4.mul(m4.scaling(0.93, 0.93, 0.93), m4.translation(0, -1.53, 0)));
      emit('head', headM);

      // two-segment legs: hip swing + knee bend
      const swing = Math.sin(phase);
      const thighL = -swing * 0.58 * move;
      const thighR = swing * 0.58 * move;
      const bendL = (0.06 + 0.80 * Math.max(0, Math.cos(phase - 0.45))) * move;
      const bendR = (0.06 + 0.80 * Math.max(0, Math.cos(phase + PI - 0.45))) * move;
      const hipL = mm(tr(0.10, 0.94, 0), rx(thighL));
      const hipR = mm(tr(-0.10, 0.94, 0), rx(thighR));
      const kneeL = mm(hipL, tr(0, -0.44, 0), rx(bendL));
      const kneeR = mm(hipR, tr(0, -0.44, 0), rx(bendR));
      emit('thighL', hipL); emit('thighR', hipR);
      emit('shinL', kneeL); emit('shinR', kneeR);

      const SX = 0.225, SY = 1.435, L1 = 0.285, L2 = 0.306;
      if (opts.armed) {
        // two-hand rifle hold: right hand on the grip, left hand under the handguard
        const G = opts.aim ? [-0.085, 1.285, 0.105] : [-0.09, 1.20, 0.16];
        const pitch = opts.aim ? -0.02 : 0.07;
        const gunM = mm(tr(G[0], G[1], G[2]), rx(pitch));
        const sy = 0.015 * Math.cos(pitch) - 0.26 * Math.sin(pitch);
        const sz = 0.015 * Math.sin(pitch) + 0.26 * Math.cos(pitch);
        const leftTarget = [G[0], G[1] + sy, G[2] + sz];
        const shR = [-SX, SY, 0], shL = [SX, SY, 0];
        const ikR = solveTwoBone(shR, G, [-0.8, -0.6, -0.2], L1, L2);
        const ikL = solveTwoBone(shL, leftTarget, [0.7, -0.7, 0.1], L1, L2);
        emit('upperArmR', charBoneMatrix(shR, ikR.upperDir));
        emit('foreArmR', charBoneMatrix(ikR.elbow, ikR.lowerDir));
        emit('upperArmL', charBoneMatrix(shL, ikL.upperDir));
        emit('foreArmL', charBoneMatrix(ikL.elbow, ikL.lowerDir));
        emit('gun', gunM, false);
      } else {
        // relaxed arm swing for pedestrians
        const upperL = swing * 0.48 * move;
        const upperR = -swing * 0.48 * move;
        const elbowL = -(0.14 + 0.30 * Math.max(0, -swing) * move + 0.05 * move);
        const elbowR = -(0.14 + 0.30 * Math.max(0, swing) * move + 0.05 * move);
        const armL = mm(tr(SX, SY, 0), rx(upperL));
        const armR = mm(tr(-SX, SY, 0), rx(upperR));
        const foreL = mm(armL, tr(0, -L1, 0), rx(elbowL));
        const foreR = mm(armR, tr(0, -L1, 0), rx(elbowR));
        emit('upperArmL', armL); emit('foreArmL', foreL);
        emit('upperArmR', armR); emit('foreArmR', foreR);
      }
    }

    _buildDynamicObjects(camera) {
      const list = [];
      const p = this.player, t = this.time;
      // --- vehicles ---
      for (const v of this.vehicles) {
        const proto = this.vehProtos[v.type];
        if (!proto) continue;
        // simple suspension tilt from steering/speed
        const roll = clamp(-v.steer * Math.abs(v.speedF || 0) * 0.0016, -0.05, 0.05);
        const mat = m4.compose(v.x, 0.035, v.z, 0, v.yaw, roll);
        const parts = [];
        for (const pt of proto) {
          parts.push({ material: this._vehicleMaterial(pt.part, v.paint), mesh: pt.mesh, matrix: mat, noShadow: false });
        }
        list.push({ parts });
      }
      // --- player on foot ---
      if (this.mode === 'onFoot' && this.state !== 'menu') {
        const speed = Math.hypot(p.vel[0], p.vel[2]);
        const root = m4.compose(p.pos[0], p.pos[1], p.pos[2], 0, p.facingYaw, 0);
        const parts = [];
        this._charParts(parts, this.charProto, root, {
          phase: p.walkPhase, move: p.onGround ? clamp(speed / 4.3, 0, 1.3) : 0.15,
          jacketMat: 'jacket', pantsMat: 'pants', hairMat: 'hair', skinMat: 'skin',
          armed: true, aim: this.input.aim, noShadow: false, scale: 1.0
        });
        list.push({ parts });
      }
      // --- pedestrians ---
      for (const ped of this.peds) {
        const proto = this.charProto;
        const root = m4.compose(ped.x, ped.baseY, ped.z, 0, ped.yaw, 0);
        const parts = [];
        this._charParts(parts, proto, root, {
          phase: ped.phase, move: 1, jacketMat: ped.jacketMat, pantsMat: ped.pantsMat,
          hairMat: ped.hairMat, skinMat: ped.skinMat,
          armed: false, noShadow: true, scale: ped.scale
        });
        list.push({ parts });
      }
      // --- drones ---
      for (const d of this.drones) {
        if (d.dead && d.deathT > 0.75) continue;
        const spawnS = d.spawnT < 0.45 ? smoothstep(0, 0.45, d.spawnT) : 1;
        let drop = 0, spin = 0, sc = spawnS;
        if (d.dead) {
          const k = clamp(d.deathT / 0.75, 0, 1);
          drop = -k * 1.6; spin = k * 2.6; sc = spawnS * (1 - k * 0.35);
        }
        const tiltX = Math.sin(t * 1.6 + d.bobPhase) * 0.06 + spin;
        const tiltZ = Math.cos(t * 1.2 + d.bobPhase) * 0.07;
        const mat = m4.compose(d.pos[0], d.pos[1] + drop, d.pos[2], tiltX, d.yaw, tiltZ, sc, sc, sc);
        const parts = [
          { material: 'robotMetal', mesh: this.droneProto.metal, matrix: mat },
          { material: 'robotEmissive', mesh: this.droneProto.emissive, matrix: mat, emissive: d.hitFlash > 0 ? [11, 7.5, 3.5] : null }
        ];
        list.push({ parts });
      }
      return list;
    }

    /* ============================================================
     * Render buffers (points / lines)
     * ============================================================ */
    _collectLights(camera) {
      const dyn = [];
      const camPos = camera.pos;
      // timed lights (muzzle / explosions)
      for (const l of this.timedLights) {
        const k = clamp(l.life / l.maxLife, 0, 1);
        dyn.push({ pos: l.pos, color: l.color, intensity: l.intensity * k, radius: l.radius });
      }
      // headlights of driven vehicle
      if (this.mode === 'driving' && this.activeVehicle) {
        const v = this.activeVehicle;
        const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
        dyn.push({ pos: [v.x + fx * 3.4, 0.7, v.z + fz * 3.4], color: [1.0, 0.86, 0.62], intensity: 16, radius: 15 });
      }
      // nearest lamps
      const lamps = this.scene.lampLights;
      const sorted = [];
      for (const l of lamps) {
        const dx = l.pos[0] - camPos[0], dy = l.pos[1] - camPos[1], dz = l.pos[2] - camPos[2];
        sorted.push([dx * dx + dy * dy + dz * dz, l]);
      }
      sorted.sort((a, b) => a[0] - b[0]);
      const maxExtra = Math.max(0, 8 - dyn.length);
      for (let i = 0; i < Math.min(maxExtra, sorted.length); i++) dyn.push(sorted[i][1]);
      return dyn;
    }

    _buildRenderBuffers(camera) {
      let pc = 0, lc = 0;
      const pd = this.pointData, ld = this.lineData;
      const pushPoint = (x, y, z, r, g, b, size) => {
        if (pc >= 2400) return;
        const o = pc * 7;
        pd[o] = x; pd[o + 1] = y; pd[o + 2] = z;
        pd[o + 3] = r; pd[o + 4] = g; pd[o + 5] = b; pd[o + 6] = size;
        pc++;
      };
      const pushLine = (ax, ay, az, bx, by, bz, r, g, b) => {
        if (lc >= 700) return;
        let o = lc * 6;
        ld[o] = ax; ld[o + 1] = ay; ld[o + 2] = az; ld[o + 3] = r; ld[o + 4] = g; ld[o + 5] = b; lc++;
        if (lc >= 700) return;
        o = lc * 6;
        ld[o] = bx; ld[o + 1] = by; ld[o + 2] = bz; ld[o + 3] = r; ld[o + 4] = g; ld[o + 5] = b; lc++;
      };
      const cx = camera.pos[0], cy = camera.pos[1], cz = camera.pos[2];
      // ambient harbour dust / fireflies around camera
      const t = this.time;
      for (let i = 0; i < 36; i++) {
        const seed = i * 12.9898;
        const ax = cx + Math.sin(t * 0.21 + seed) * (6 + (i % 5)) + Math.sin(seed * 3.1) * 10;
        const az = cz + Math.cos(t * 0.17 + seed * 1.7) * (6 + (i % 4)) + Math.cos(seed * 2.3) * 10;
        const ay = 0.4 + ((i * 37) % 60) * 0.09 + Math.sin(t * 0.6 + seed) * 0.5;
        const tw = 0.25 + 0.3 * Math.sin(t * 1.5 + seed * 2.0);
        if (tw > 0.05) pushPoint(ax, ay, az, 1.0 * tw, 0.66 * tw, 0.32 * tw, 0.05 + (i % 3) * 0.02);
      }
      // particles
      for (const pt of this.particles) {
        const k = clamp(pt.life / pt.maxLife, 0, 1);
        const a = Math.pow(k, 0.7);
        pushPoint(pt.pos[0], pt.pos[1], pt.pos[2], pt.color[0] * a, pt.color[1] * a, pt.color[2] * a, pt.size * (0.45 + 0.55 * k));
      }
      // tracers
      for (const tr of this.tracers) {
        const k = clamp(tr.life / tr.maxLife, 0, 1);
        pushLine(tr.a[0], tr.a[1], tr.a[2], tr.b[0], tr.b[1], tr.b[2], tr.color[0] * k, tr.color[1] * k, tr.color[2] * k);
        pushPoint(tr.b[0], tr.b[1], tr.b[2], 2.4 * k, 1.2 * k, 0.4 * k, 0.16);
      }
      // plasma bolts
      for (const b of this.bolts) {
        const sp = vec3.len(b.vel) || 1;
        const dir = vec3.scale(b.vel, 1 / sp);
        const tail = vec3.addScaled(b.pos, dir, -0.7);
        pushLine(tail[0], tail[1], tail[2], b.pos[0], b.pos[1], b.pos[2], 2.6, 0.85, 0.22);
        const pulse = 0.85 + 0.25 * Math.sin(t * 26 + b.life * 9);
        pushPoint(b.pos[0], b.pos[1], b.pos[2], 4.8 * pulse, 1.6 * pulse, 0.45 * pulse, 0.6);
        pushPoint(b.pos[0], b.pos[1], b.pos[2], 1.8 * pulse, 0.8 * pulse, 0.3 * pulse, 1.1);
      }
      // mission marker: light pillar + ground ring blips + objective vehicle highlight
      const marker = this.state === 'playing' ? this._markerInfo() : null;
      if (marker) {
        const mx = marker.pos[0], mz = marker.pos[2];
        const pulse = 0.7 + 0.3 * Math.sin(t * 4);
        const col = marker.color;
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * TAU + t * 0.5;
          const rr = marker.radius * 0.82;
          pushPoint(mx + Math.cos(a) * rr, 0.35 + 0.12 * Math.sin(t * 3 + i), mz + Math.sin(a) * rr, col[0] * 1.6 * pulse, col[1] * 1.5 * pulse, col[2] * 1.2 * pulse, 0.34);
        }
        for (let i = 0; i < 10; i++) {
          pushPoint(mx, 0.45 + i * 0.55, mz, col[0] * 1.35 * pulse * (1 - i * 0.07), col[1] * 1.25 * pulse * (1 - i * 0.07), col[2] * 0.9 * pulse, 0.42);
        }
        if (marker.target) {
          pushPoint(marker.target.x, 2.3 + Math.sin(t * 3) * 0.15, marker.target.z, 2.6, 1.8, 0.4, 0.36);
        }
      }
      return { pointCount: pc, lineCount: lc };
    }

    /* ============================================================
     * Render frame
     * ============================================================ */
    _renderFrame(dt) {
      const state = this.state;
      if (state === 'menu') this._updateCamera(dt);
      else if (state === 'paused' && this._frozenCamera) {
        // reuse camera as-is (frozen)
      } else if (state === 'dead') {
        // keep last camera but drift down/tilt slightly
        if (!this._camera) this._updateCamera(dt);
      }
      const camera = this._camera || this._fallbackCamera();
      if (state === 'playing' || state === 'paused') this._currentCamForProbes = camera;
      const dynObjs = this._buildDynamicObjects(camera);
      const buffers = this._buildRenderBuffers(camera);
      const dynLights = this._collectLights(camera);
      // nearest bolts glow lights
      const sortedBolts = this.bolts.slice().sort((a, b) => vec3.dist(a.pos, camera.pos) - vec3.dist(b.pos, camera.pos)).slice(0, 2);
      for (const b of sortedBolts) dynLights.push({ pos: b.pos, color: [1.0, 0.45, 0.16], intensity: 7, radius: 8 });

      const frame = {
        camera,
        time: this.time,
        dynamicLights: dynLights,
        enemies: dynObjs,
        weapon: null, // third-person: weapon is part of the character mesh
        weaponFov: 0.9,
        pointData: this.pointData,
        pointCount: buffers.pointCount,
        lineData: this.lineData,
        lineCount: buffers.lineCount,
        quality: { fogSteps: this.quality.fogSteps, ssrSteps: this.quality.ssrSteps },
        exposure: 1.0,
        bloomStrength: 0.55,
        aoRadius: this.ao.radius, aoBias: this.ao.bias, aoStrength: this.ao.strength,
        fogDensity: this.fog.density,
        fogFalloff: this.fog.falloff,
        fogMistDensity: this.fog.mistDensity,
        fogMistHeight: this.fog.mistHeight,
        fogMistThickness: this.fog.mistThickness,
        fogSunStrength: this.fog.sunStrength,
        fogAmbientStrength: this.fog.ambientStrength,
        giStrength: this.giStrength,
        giProbeBudget: this.quality.giProbes !== undefined ? this.quality.giProbes : 2,
        giGdfInterval: this.quality.giGdfInterval || 2
      };
      this.renderer.render(frame);
    }

    _fallbackCamera() {
      const c = this.city.start;
      return this._makeCamera([c.x + 2.4, 3.9, c.z + 0.9], [1.6, 5.8, 1.2], 57 * PI / 180);
    }

    /* ============================================================
     * HUD / minimap
     * ============================================================ */
    _updateTouchUI() {
      if (!this.isTouch) return;
      const el = this.el;
      const driving = this.mode === 'driving';
      const near = !driving && this._findNearVehicle(3.5);
      el.touchUI.classList.toggle('driving', driving);
      if (this._touchModeShown !== driving) {
        this._touchModeShown = driving;
        el.btnFire.style.display = driving ? 'none' : '';
        el.btnReload.style.display = driving ? 'none' : '';
        el.btnJump.style.display = driving ? 'none' : '';
        el.btnAim.textContent = driving ? '手刹' : '瞄准';
        el.btnAim.classList.toggle('active', driving ? this.touchHandbrake : this.touchAim);
        el.btnInteract.textContent = driving ? '下车' : '上车';
      }
      el.btnAim.classList.toggle('active', driving ? this.touchHandbrake : this.touchAim);
      el.btnInteract.classList.toggle('ready', driving || !!near);
    }

    _updateHUD(force) {
      const p = this.player, el = this.el, hud = el.hud;
      const driving = this.mode === 'driving' && this.activeVehicle;
      if (this._hudMode !== this.mode) {
        this._hudMode = this.mode;
        hud.classList.toggle('mode-driving', this.mode === 'driving');
        hud.classList.toggle('mode-foot', this.mode !== 'driving');
      }
      const hp = Math.max(0, Math.ceil(p.health));
      const sh = Math.max(0, Math.ceil(p.shield));
      if (force || this._hudHp !== hp) { this._hudHp = hp; el.healthFill.style.width = clamp(hp, 0, 100) + '%'; this._setText(el.healthNum, String(hp)); }
      if (force || this._hudSh !== sh) { this._hudSh = sh; el.shieldFill.style.width = clamp((sh / p.maxShield) * 100, 0, 100) + '%'; this._setText(el.shieldNum, String(sh)); }
      if (force || this._hudMoney !== this.money) {
        this._hudMoney = this.money;
        this._setText(el.moneyVal, '$' + this.money.toLocaleString('en-US'));
      }
      // mission panel
      const m = this.mission;
      if (m) {
        this._setText(el.missionTitle, `委托 ${m.index + 1}/3 · ${m.def.title}`);
        let desc = m.def.desc;
        let stage = '';
        if (m.def.type === 'deliver') stage = m.stage === 'findCar' ? '目标：找到并上车' : '目标：驾车送达标记点';
        else if (m.spawned) stage = '目标：击毁全部敌对无人机';
        else stage = '目标：前往中央广场';
        this._setText(el.missionDesc, desc + ' · ' + stage);
      } else if (this.missionIndex === -1) {
        this._setText(el.missionTitle, '自由漫游');
        this._setText(el.missionDesc, '三份委托已完成，随意探索暮色港湾');
      }
      const marker = this.state === 'playing' ? this._markerInfo() : null;
      let mdText = '';
      if (marker) {
        const px = driving ? this.activeVehicle.x : p.pos[0];
        const pz = driving ? this.activeVehicle.z : p.pos[2];
        const d = Math.hypot(marker.pos[0] - px, marker.pos[2] - pz);
        mdText = `距离 ${Math.round(d)} m`;
      }
      this._setText(el.missionDist, mdText);

      // weapon / speedo
      if (driving) {
        const v = this.activeVehicle;
        const kmh = Math.round(Math.abs(v.speedF) * SPEED_TO_KMH);
        this._setText(el.speedVal, String(kmh));
        this._setText(el.vehName, VEHICLE_NAMES[v.type] || '车辆');
      } else {
        if (force || this._hudAmmo !== p.ammo) {
          this._hudAmmo = p.ammo;
          this._setText(el.ammoNum, String(p.ammo));
          el.ammoNum.classList.toggle('low', p.ammo <= 7);
        }
        const hint = p.reloading ? '换弹中…' : (p.ammo <= 7 ? '按 R 换弹' : '');
        if (this._hudReload !== hint) {
          this._hudReload = hint;
          el.reloadHint.textContent = hint;
          el.reloadHint.classList.toggle('show', !!hint);
        }
      }

      // interaction prompt
      let prompt = '';
      if (this.state === 'playing' && !this.rotateBlocked) {
        if (this.mode === 'driving') prompt = '按 F 下车';
        else {
          const nv = this._findNearVehicle(3.5);
          if (nv) prompt = `按 F 上车 · ${VEHICLE_NAMES[nv.type] || '车辆'}`;
        }
      }
      if (this._hudPrompt !== prompt) {
        this._hudPrompt = prompt;
        this._setText(el.promptText, prompt);
        el.interactPrompt.classList.toggle('show', !!prompt);
      }

      // damage vignette + low health pulse
      const low = p.health < 35 ? (0.16 + 0.1 * Math.sin(this.time * 5.2)) * (1 - p.health / 35) : 0;
      el.damageVignette.style.opacity = clamp(this.damageFlash * 0.72 + low, 0, 1).toFixed(2);
      el.damageVignette.classList.toggle('shield-hit', p.shield > 0 && this.damageFlash > 0.05);
      hud.classList.toggle('low-health', p.health < 35);
      el.crosshair.style.display = (this.mode === 'onFoot' && this.state === 'playing') ? '' : 'none';
      el.hudHint.style.display = this.mode === 'driving' ? '' : '';
      this._setText(el.hudHint, this.mode === 'driving' ? 'W/S 油门·刹车/倒车 · A/D 转向 · Space 手刹 · F 下车 · Esc 暂停' : 'WASD 移动 · Shift 冲刺 · Space 跳跃 · 左键射击 · 右键瞄准 · R 换弹 · F 上车 · Esc 暂停');

      this._drawMinimap(marker);
    }

    _drawMinimap(marker) {
      const canvas = this.el.minimap, ctx = this.mapCtx;
      if (!ctx) return;
      const W = canvas.width, cx = W / 2, cy = W / 2, R = W / 2 - 6;
      const p = this.player;
      const driving = this.mode === 'driving' && this.activeVehicle;
      const px = driving ? this.activeVehicle.x : p.pos[0];
      const pz = driving ? this.activeVehicle.z : p.pos[2];
      const camYaw = driving ? this.activeVehicle.yaw + this.lookYaw : this.camYaw;
      const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
      // screen-right on the forward-up minimap is (-cos, sin)
      const rx = -Math.cos(camYaw), rz = Math.sin(camYaw);
      const s = R / 36; // show 36m radius around player
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
      // water backdrop
      ctx.fillStyle = '#0b1a28';
      ctx.fillRect(0, 0, W, W);
      ctx.save();
      const a = rx * s, b = -fx * s, c = rz * s, d = -fz * s;
      const e = cx - (px * rx + pz * rz) * s, f = cy + (px * fx + pz * fz) * s;
      ctx.setTransform(a, b, c, d, e, f);
      const city = this.city;
      // island
      ctx.beginPath(); ctx.arc(0, 0, city.radius, 0, TAU);
      ctx.fillStyle = '#313b47'; ctx.fill();
      // roads
      ctx.strokeStyle = '#121821'; ctx.lineCap = 'round';
      ctx.lineWidth = city.ringW; ctx.beginPath(); ctx.arc(0, 0, city.ringR, 0, TAU); ctx.stroke();
      ctx.lineWidth = city.outerW; ctx.beginPath(); ctx.arc(0, 0, city.outerR, 0, TAU); ctx.stroke();
      ctx.lineWidth = city.spokeW;
      for (const ang of city.spokeAngles) {
        ctx.beginPath(); ctx.moveTo(Math.cos(ang) * 11, Math.sin(ang) * 11);
        ctx.lineTo(Math.cos(ang) * 43.7, Math.sin(ang) * 43.7); ctx.stroke();
      }
      // plaza park
      ctx.fillStyle = '#27442f'; ctx.beginPath(); ctx.arc(0, 0, city.plazaR, 0, TAU); ctx.fill();
      ctx.fillStyle = '#4a6a78'; ctx.beginPath(); ctx.arc(0, 0, 2.6, 0, TAU); ctx.fill();
      // buildings
      for (const bd of city.buildings) {
        ctx.save();
        ctx.translate(bd.x, bd.z); ctx.rotate(-bd.yaw);
        ctx.fillStyle = bd.style === 'landmark' ? '#9ab4c8' : (bd.style === 'glass' ? '#6d8499' : (bd.style === 'brick' ? '#7a5b50' : '#7b8290'));
        ctx.fillRect(-bd.w / 2, -bd.d / 2, bd.w, bd.d);
        ctx.restore();
      }
      ctx.restore();
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      // mission marker blip (clamped inside map circle)
      if (marker) {
        const dx = marker.pos[0] - px, dz = marker.pos[2] - pz;
        let mx = (dx * rx + dz * rz) * s, my = -(dx * fx + dz * fz) * s;
        const ml = Math.hypot(mx, my);
        if (ml > R - 12) { const k = (R - 12) / ml; mx *= k; my *= k; }
        const pulse = 1 + 0.18 * Math.sin(this.time * 5);
        ctx.save();
        ctx.translate(cx + mx, cy + my);
        ctx.rotate(PI / 4);
        ctx.fillStyle = '#ffcf4a';
        ctx.shadowColor = 'rgba(255,190,60,.9)'; ctx.shadowBlur = 10;
        const sz = 6 * pulse;
        ctx.fillRect(-sz, -sz, sz * 2, sz * 2);
        ctx.restore();
      }
      // other mission target / nearby car dot (when finding car, marker covers it)
      // player arrow at center
      const facing = driving ? this.activeVehicle.yaw : p.facingYaw;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(camYaw - facing);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -10); ctx.lineTo(7, 8); ctx.lineTo(0, 4.5); ctx.lineTo(-7, 8); ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
      ctx.restore();
      // rim
      ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
    }

    /* ============================================================
     * Debug helpers (automation / testing)
     * ============================================================ */
    debugStart() {
      this.audio.init();
      this._beginGame();
    }
    debugSetView(yaw, el) {
      if (this.mode === 'driving' && this.activeVehicle) {
        this.lookYaw = yaw - this.activeVehicle.yaw;
        this.camElDrive = clamp(el === undefined ? 0.33 : el, 0.08, 0.82);
      } else {
        this.camYaw = yaw;
        if (el !== undefined) this.camEl = clamp(el, -0.2, 0.95);
      }
    }
    debugTeleport(x, z, yaw) {
      const p = this.player;
      if (this.mode === 'driving' && this.activeVehicle) {
        this.activeVehicle.x = x; this.activeVehicle.z = z;
        if (yaw !== undefined) this.activeVehicle.yaw = yaw;
      } else {
        p.pos[0] = x; p.pos[2] = z; p.pos[1] = 0;
        if (yaw !== undefined) { this.camYaw = yaw; p.facingYaw = yaw; }
      }
    }
    debugAdvance(seconds, dt = 0.05) {
      const steps = Math.min(3000, Math.round(seconds / dt));
      this._timeOffset = (this._timeOffset || 0) + steps * dt;
      for (let i = 0; i < steps; i++) {
        this.time += dt;
        if (this.state === 'playing') this.update(dt);
        else if (this.state === 'dead' || this.state === 'won') this._updateAfterGame(dt);
      }
      this._updateHUD(true);
    }
  }

  window.Game = Game;
})();
