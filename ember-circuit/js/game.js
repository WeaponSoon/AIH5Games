/* Ember Circuit — arcade-simcade racing game logic, car physics, AI, HUD, touch controls */
(function () {
  'use strict';
  const { vec3, m4, clamp, lerp, smoothstep, damp } = window.M;
  const PI = Math.PI;
  const TAU = PI * 2;

  const QUALITY_PRESETS = {
    low:      { label: '流畅', pixelRatio: 0.72, fogSteps: 22, ssrSteps: 26, maxDpr: 1.0,  giProbes: 2, giGdfInterval: 2 },
    balanced: { label: '均衡', pixelRatio: 1.0,  fogSteps: 36, ssrSteps: 44, maxDpr: 1.35, giProbes: 3, giGdfInterval: 1 },
    high:     { label: '极致', pixelRatio: 1.0,  fogSteps: 52, ssrSteps: 64, maxDpr: 1.75, giProbes: 4, giGdfInterval: 1 }
  };

  const TOTAL_LAPS = 3;
  const MAX_SPEED = 38.5;        // m/s (~139 km/h)
  const NITRO_SPEED = 53.0;      // m/s (~191 km/h)
  const REVERSE_SPEED = 11.0;
  const WHEELBASE = 2.7;
  const CAR_RADIUS = 1.18;       // collision circle radius against world
  const CAR_MIN_DIST = 2.15;     // car-car collision distance

  // exhaust tip positions in car space [lateral offset, height] for nitro flame particles
  const EXHAUST_POINTS = {
    gt:     [[0.0, 0.42]],
    super:  [[0.235, 0.455], [-0.235, 0.455]],
    muscle: [[0.30, 0.455], [-0.30, 0.455], [0.415, 0.455], [-0.415, 0.455]]
  };

  function angleDiff(a, b) {
    let d = (b - a) % TAU;
    if (d > PI) d -= TAU;
    if (d < -PI) d += TAU;
    return d;
  }
  function fmtTime(t) {
    if (t === null || t === undefined || !isFinite(t) || t <= 0) return '--';
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
  }

  class Game {
    constructor(renderer) {
      this.renderer = renderer;
      this.gl = renderer.gl;
      this.canvas = renderer.canvas;
      this.scene = renderer.scene;
      this.track = renderer.scene.track;
      this.terrainHeight = renderer.scene.terrainHeight;
      this.time = 0;
      this.lastTime = 0;
      this.state = 'menu';
      this.keys = {};

      // quality
      this.qualityPreset = 'balanced';
      let savedQuality = null;
      try {
        savedQuality = localStorage.getItem('ember-circuit-quality');
        if (savedQuality && QUALITY_PRESETS[savedQuality]) this.qualityPreset = savedQuality;
      } catch (e) {}

      // rendering params shared with renderer (mirrors the FPS: fog/ao/gi)
      this.fog = {
        density: 0.013, falloff: 0.045,
        mistDensity: 0.024, mistHeight: 0.5, mistThickness: 1.7,
        sunStrength: 2.8, ambientStrength: 0.34
      };
      this.ao = { radius: 1.0, bias: 0.028, strength: 2.0 };
      this.giStrength = 1.0;

      // mobile / touch detection
      const params = new URLSearchParams(location.search);
      const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
      const smallTouch = (navigator.maxTouchPoints || 0) > 0 &&
        Math.min(screen.width || 9999, screen.height || 9999) <= 900;
      this.isTouch = params.get('touch') === '1' || coarse || smallTouch || ('ontouchstart' in window && smallTouch);
      document.documentElement.classList.toggle('touch-mode', this.isTouch);
      if (!savedQuality) this.qualityPreset = this.isTouch ? 'low' : 'balanced';
      this.quality = Object.assign({}, QUALITY_PRESETS[this.qualityPreset]);

      this.touchInput = { left: false, right: false, accel: false, brake: false, nitro: false, drift: false };
      this.rotateBlocked = false;
      this.paused = false;
      this.debugAutoPlayer = false;

      this._dom();
      this._buildCarMeshes();
      this.audio = new window.AudioEngine();
      this.camPos = [0, 5, 0];
      this._createCars();
      this._initArrays();
      this._bindEvents();
      this._bindTouchControls();
      this._initMinimapArc();
      this.resize();
      this._resetRaceState();
      this.state = 'menu';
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
        canvas: this.canvas, hud: $('hud'), overlay: $('overlay'), overlayContent: $('overlayContent'),
        lapVal: $('lapVal'), posVal: $('posVal'), timeVal: $('timeVal'), curLapVal: $('curLapVal'), bestLapVal: $('bestLapVal'),
        speedVal: $('speedVal'), gearVal: $('gearVal'), rpmArc: $('rpmArc'), nitroFill: $('nitroFill'),
        minimap: $('minimap'), countdown: $('countdown'), banner: $('banner'), bannerLabel: $('bannerLabel'), bannerTitle: $('bannerTitle'),
        wrongWay: $('wrongWay'), hudHint: $('hudHint'), boostVignette: $('boostVignette'),
        rotateOverlay: $('rotateOverlay'), touchUI: $('touchUI'),
        btnLeft: $('btnLeft'), btnRight: $('btnRight'), btnAccel: $('btnAccel'), btnBrake: $('btnBrake'),
        btnNitro: $('btnNitro'), btnDrift: $('btnDrift'), btnPause: $('btnPause'), btnReset: $('btnReset')
      };
    }

    _qualityButtons() {
      return Object.keys(QUALITY_PRESETS).map((key) =>
        `<button type="button" class="seg-btn${key === this.qualityPreset ? ' active' : ''}" data-action="quality" data-q="${key}">${QUALITY_PRESETS[key].label}</button>`
      ).join('');
    }

    _overlayMenu() {
      const controls = this.isTouch ? `
        <div class="controls-grid touch-grid">
          <div><kbd>◀ ▶</kbd><span>转向</span></div>
          <div><kbd>油门</kbd><span>加速</span></div>
          <div><kbd>刹车</kbd><span>减速/倒车</span></div>
          <div><kbd>氮气</kbd><span>按住喷射</span></div>
          <div><kbd>漂移</kbd><span>手刹甩尾</span></div>
          <div><kbd>复位</kbd><span>回到赛道</span></div>
          <div><kbd>❚❚</kbd><span>暂停</span></div>
          <div><kbd>全屏</kbd><span>自动横屏</span></div>
        </div>` : `
        <div class="controls-grid">
          <div><kbd>W</kbd><kbd>↑</kbd><span>加速</span></div>
          <div><kbd>S</kbd><kbd>↓</kbd><span>刹车/倒车</span></div>
          <div><kbd>A</kbd><kbd>D</kbd><span>转向</span></div>
          <div><kbd>Space</kbd><span>手刹漂移</span></div>
          <div><kbd>Shift</kbd><span>氮气加速</span></div>
          <div><kbd>R</kbd><span>复位到赛道</span></div>
          <div><kbd>Esc</kbd><span>暂停</span></div>
          <div><kbd>3 圈</kbd><span>率先冲线</span></div>
        </div>`;
      const foot = this.isTouch
        ? '进入比赛后将自动请求全屏并锁定横屏（视浏览器支持）· 建议横屏握持游玩'
        : '3 圈竞速 · 5 车同场 · 建议使用桌面端浏览器游玩';
      return `
        <div class="ov-panel panel-menu">
          <div class="ov-kicker">ARCADE RACING · WEBGL2</div>
          <h1 class="ov-title">余烬环道</h1>
          <div class="ov-sub">E M B E R &nbsp; C I R C U I T</div>
          <p class="ov-desc">黄昏的峡谷赛道，五辆赛车同场竞速。<br>3 圈决胜——利用氮气与漂移，抢下冠军。</p>
          <div class="feature-chips">
            <span>延迟渲染</span><span>PBR</span><span>SSR 反射</span><span>CSM 阴影</span><span>SSAO</span><span>体积光雾</span><span>动态 GI</span>
          </div>
          <div class="quality-row"><span class="qr-label">画质</span><div class="seg">${this._qualityButtons()}</div></div>
          <button class="btn-primary" data-action="start"><span>开始比赛</span><i>→</i></button>
          ${controls}
          <p class="ov-foot">${foot}</p>
        </div>`;
    }

    _showOverlay(kind, data) {
      const el = this.el;
      el.overlay.style.display = 'flex';
      let html = '';
      if (kind === 'menu') {
        html = this._overlayMenu();
      } else if (kind === 'pause') {
        html = `
          <div class="ov-panel panel-small">
            <div class="ov-kicker">RACE PAUSED</div>
            <h2 class="ov-title2">比赛暂停</h2>
            <p class="ov-desc">${this.isTouch ? '比赛已暂停，调整状态后继续。' : '按「继续比赛」或点击下方按钮返回赛道。'}</p>
            <div class="quality-row"><span class="qr-label">画质</span><div class="seg">${this._qualityButtons()}</div></div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="resume"><span>继续比赛</span><i>→</i></button>
              <button class="btn-ghost" data-action="restart">重新发车</button>
              <button class="btn-ghost" data-action="menu">返回大厅</button>
            </div>
            <p class="ov-foot">${this.isTouch ? '请保持横屏游玩' : 'W 加速 · S 刹车 · A/D 转向 · Space 漂移 · Shift 氮气'}</p>
          </div>`;
      } else if (kind === 'result') {
        const r = data.rank;
        const won = r === 1;
        html = `
          <div class="ov-panel panel-small ${won ? 'panel-win' : 'panel-dead'}">
            <div class="ov-kicker">RACE COMPLETE</div>
            <h2 class="ov-title2">${won ? '冠军冲线！' : `第 ${r} 名完赛`}</h2>
            <p class="ov-desc">${won ? '余烬环道的新王者——三圈全程压制对手！' : '冲线完成！再战一场，冲击领奖台最高处。'}</p>
            <div class="stats-grid">
              <div><span>名次</span><b>P${r} / 5</b></div>
              <div><span>总用时</span><b>${fmtTime(data.time)}</b></div>
              <div><span>最快圈</span><b>${fmtTime(data.bestLap)}</b></div>
              <div><span>极速</span><b>${data.topSpeed} km/h</b></div>
            </div>
            <div class="ov-actions">
              <button class="btn-primary" data-action="restart"><span>再赛一场</span><i>→</i></button>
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

    _banner(label, title, duration = 2.2) {
      const b = this.el.banner;
      this.el.bannerLabel.textContent = label;
      this.el.bannerTitle.textContent = title;
      b.classList.remove('show');
      void b.offsetWidth;
      b.classList.add('show');
      this.bannerTimer = duration;
    }

    /* ============================================================
     * Car geometry
     * ============================================================ */
    _buildCarMeshes() {
      // Blender-authored vehicle models (car-models.js) decoded into GPU meshes
      this.carAssets = (window.CarAssets && window.CarAssets.init) ? window.CarAssets.init(this.gl) : null;
      if (this.carAssets) return;
      this._buildFallbackCarMeshes();
    }

    _buildFallbackCarMeshes() {
      const B = {};
      const mats = ['paint', 'carbon', 'glass', 'chrome', 'tire', 'rim', 'headlight', 'taillight', 'nitro'];
      for (const m of mats) B[m] = new Geometry.Builder();
      const box = Geometry.box, cyl = Geometry.cylinder, sph = Geometry.sphere;
      const add = (mat, prim, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
        B[mat].add(prim, m4.compose(x, y, z, rx, ry, rz, sx, sy, sz));
      const H = PI / 2;
      // --- paint: low wedge body ---
      add('paint', box(1.92, 0.34, 3.55), 0, 0.56, -0.02);
      add('paint', box(1.84, 0.2, 1.05), 0, 0.72, 1.52, 0.11, 0, 0);
      add('paint', box(1.8, 0.16, 0.95), 0, 0.72, -1.6, -0.06, 0, 0);
      add('paint', box(1.6, 0.42, 1.9), 0, 0.86, -0.18);
      add('paint', box(1.3, 0.1, 1.18), 0, 1.24, -0.26);
      for (const sx of [-1, 1]) {
        add('paint', box(0.22, 0.36, 3.0), sx * 0.9, 0.64, -0.05);
        add('paint', box(0.26, 0.2, 1.25), sx * 0.84, 0.84, 1.38);
        add('paint', box(0.3, 0.24, 1.2), sx * 0.82, 0.86, -1.4, -0.05, 0, 0);
        add('paint', box(0.16, 0.09, 0.2), sx * 1.04, 0.99, 0.52);
        add('paint', box(0.15, 0.03, 0.05), sx * 0.94, 0.97, 0.55);
        // roof rails / A-pillars
        add('paint', box(0.075, 0.08, 1.32), sx * 0.72, 1.155, -0.25);
      }
      add('paint', box(1.8, 0.2, 0.6), 0, 0.5, 2.0);
      add('paint', box(1.8, 0.24, 0.42), 0, 0.55, -2.0);
      // --- carbon trim ---
      add('carbon', box(2.06, 0.055, 0.56), 0, 0.335, 2.14);
      add('carbon', box(1.88, 0.16, 0.5), 0, 0.4, -2.14, -0.22, 0, 0);
      for (const sx of [-1, 1]) {
        add('carbon', box(0.09, 0.13, 2.7), sx * 1.0, 0.37, -0.05);
        add('carbon', box(0.055, 0.25, 0.5), sx * 0.95, 1.06, -2.02);
        add('carbon', box(0.06, 0.3, 0.14), sx * 0.6, 0.96, -1.9);
        add('carbon', box(0.38, 0.03, 0.28), sx * 0.88, 0.45, 2.12);
        add('carbon', box(0.52, 0.03, 0.42), sx * 0.42, 0.845, 1.48, 0.11, 0, 0);
      }
      add('carbon', box(1.86, 0.055, 0.44), 0, 1.13, -2.02, -0.12, 0, 0);
      add('carbon', box(1.0, 0.14, 0.06), 0, 0.55, 2.24);
      add('carbon', box(0.26, 0.14, 0.5), 0, 1.315, -0.32);
      // --- glass greenhouse ---
      add('glass', box(1.42, 0.05, 0.88), 0, 1.075, 0.72, 0.62, 0, 0);
      add('glass', box(1.34, 0.05, 0.76), 0, 1.08, -1.08, -0.58, 0, 0);
      for (const sx of [-1, 1]) {
        add('glass', box(0.05, 0.3, 1.02), sx * 0.728, 1.03, -0.25, 0, 0, sx * -0.28);
      }
      // --- chrome details ---
      for (const sx of [-1, 1]) {
        add('chrome', cyl(0.06, 0.06, 0.3, 10), sx * 0.36, 0.42, -2.18, H, 0, 0);
        add('chrome', cyl(0.076, 0.076, 0.06, 10), sx * 0.36, 0.42, -2.33, H, 0, 0);
      }
      for (const x of [-0.5, 0, 0.5]) add('chrome', box(0.04, 0.14, 0.42), x, 0.4, -2.12, -0.22, 0, 0);
      // --- lights ---
      for (const sx of [-1, 1]) {
        add('headlight', box(0.46, 0.065, 0.06), sx * 0.58, 0.7, 2.235);
        add('headlight', box(0.5, 0.022, 0.05), sx * 0.58, 0.63, 2.24);
        add('taillight', box(0.56, 0.065, 0.05), sx * 0.62, 0.82, -2.215);
        add('nitro', sph(0.062, 8, 6), sx * 0.36, 0.42, -2.41, 0, 0, 0, 1, 1, 1.7);
      }
      add('taillight', box(0.52, 0.028, 0.04), 0, 0.87, -2.22);
      // --- wheels (centered at origin, axle along X) ---
      add('tire', cyl(0.35, 0.35, 0.3, 18), 0, 0, 0, 0, 0, H);
      add('rim', cyl(0.235, 0.235, 0.312, 14), 0, 0, 0, 0, 0, H);
      add('rim', cyl(0.075, 0.075, 0.34, 8), 0, 0, 0, 0, 0, H);
      for (const sx of [-0.162, 0.162]) {
        for (let i = 0; i < 5; i++) {
          add('rim', box(0.03, 0.45, 0.085), sx, 0, 0, i * PI / 5, 0, 0);
        }
      }
      this.carBase = {};
      for (const m of mats) this.carBase[m] = B[m].build(this.gl);
      this.wheelDefs = [
        [-0.88, 0.35, 1.38, true], [0.88, 0.35, 1.38, true],
        [-0.9, 0.35, -1.42, false], [0.9, 0.35, -1.42, false]
      ];
    }

    /* ============================================================
     * Game state
     * ============================================================ */
    _initArrays() {
      this.particles = [];
      this.embers = [];
      for (let i = 0; i < 120; i++) this.embers.push(this._makeEmber(true));
      this.pointData = new Float32Array(1700 * 7);
      this.bannerTimer = 0;
      this.shake = 0;
      this.camPos = [0, 5, 0];
      this.camYaw = 0;
      this.camLookYaw = 0;
      this.camFov = 60 * PI / 180;
      this._currentCamera = null;
      this.wrongWayTimer = 0;
      this.playerFinished = false;
      this.finishRank = 0;
    }

    _createCars() {
      const T = this.track;
      const L = T.length;
      // model: Blender body kit ('gt' prototype, 'super' mid-engine, 'muscle' front-engine coupe); livery index = colorIdx
      const defs = [
        { name: '赤焰', model: 'muscle', material: 'carPaint2', accent: 'carAccent2', colorIdx: 2, skill: 0.985, linePhase: 0.4, grid: 0, giColor: [0.45, 0.07, 0.05] },
        { name: '青锋', model: 'super',  material: 'carPaint1', accent: 'carAccent1', colorIdx: 1, skill: 0.965, linePhase: 2.1, grid: 1, giColor: [0.05, 0.3, 0.34] },
        { name: '玩家', model: 'gt',     material: 'carPaint0', accent: 'carAccent0', colorIdx: 0, skill: 1.0, linePhase: 0, grid: 2, giColor: [0.5, 0.18, 0.05], isPlayer: true },
        { name: '流金', model: 'muscle', material: 'carPaint3', accent: 'carAccent3', colorIdx: 3, skill: 0.945, linePhase: 3.8, grid: 3, giColor: [0.46, 0.32, 0.06] },
        { name: '暮紫', model: 'super',  material: 'carPaint4', accent: 'carAccent4', colorIdx: 4, skill: 0.925, linePhase: 5.2, grid: 4, giColor: [0.24, 0.1, 0.44] }
      ];
      this.cars = [];
      for (const d of defs) {
        const modelKey = this.carAssets && this.carAssets.cars[d.model] ? d.model : null;
        const model = modelKey ? this.carAssets.cars[modelKey] : null;
        const car = {
          name: d.name, isPlayer: !!d.isPlayer, material: d.material, accentMaterial: d.accent, colorIdx: d.colorIdx, giColor: d.giColor,
          modelKey, model, wheelR: model ? model.axles[0].r : 0.35,
          exhausts: EXHAUST_POINTS[d.model] || [[0.36, 0.42], [-0.36, 0.42]],
          skill: d.skill, linePhase: d.linePhase, grid: d.grid,
          pos: [0, 0, 0], groundY: 0, yaw: 0, vx: 0, vz: 0, steer: 0, throttle: 0, brake: 0,
          handbrake: false, nitro: 100, nitroActive: false, speed: 0, slip: 0, drift: 0,
          onRoad: true, lateral: 0, s: 0, hint: -1, progress: 0, position: 1,
          lapCount: 0, lapStart: 0, lapTimes: [], bestLap: null, lastLap: null,
          finished: false, finishTime: null, finishRank: 0,
          wheelSpin: 0, pitchSlope: 0, rollSlope: 0, rollDyn: 0, pitchDyn: 0, bounce: 0,
          braking: false, smokeTimer: 0, stuckTimer: 0, accelVis: 0,
          giModel: null
        };
        // dynamic GI model (ellipsoid SDF sized to the body kit) for every car
        const gi = model ? model.gi : { center: [0, 0.62, 0], half: [1.05, 0.6, 2.2] };
        car.giModel = this.renderer.giRegisterDynamic({
          shape: 'ellipsoid', center: gi.center, half: gi.half,
          color: d.giColor, style: 1
        });
        this.cars.push(car);
      }
      this.player = this.cars.find((c) => c.isPlayer);
    }

    _placeCarOnGrid(car) {
      const T = this.track, L = T.length;
      const s = L - 10 - car.grid * 4.2;
      const lat = car.grid % 2 === 0 ? -1.75 : 1.75;
      const f = T.sampleAt(s);
      car.pos[0] = f.x + f.rx * lat;
      car.pos[2] = f.z + f.rz * lat;
      car.pos[1] = this.terrainHeight(car.pos[0], car.pos[2]) + this.scene.trackLift;
      car.groundY = car.pos[1];
      car.yaw = f.yaw;
      const near = T.nearest(car.pos[0], car.pos[2], -1);
      car.hint = near.index; car.s = near.s; car.lateral = near.lateral;
      car.vx = 0; car.vz = 0; car.steer = 0; car.throttle = 0; car.brake = 0;
      car.handbrake = false; car.nitro = 100; car.nitroActive = false; car.speed = 0; car.slip = 0;
      car.onRoad = true; car.wheelSpin = 0; car.pitchSlope = 0; car.rollSlope = 0; car.rollDyn = 0; car.pitchDyn = 0;
      car.bounce = 0; car.braking = false; car.smokeTimer = 0; car.stuckTimer = 0; car.lapTimes = [];
      car.lapCount = 0; car.lapStart = 0; car.bestLap = null; car.lastLap = null;
      car.finished = false; car.finishTime = null; car.finishRank = 0;
    }

    _resetRaceState() {
      for (const car of this.cars) this._placeCarOnGrid(car);
      this.raceTime = 0;
      this.raceStarted = false;
      this.countdown = 3.4;
      this.countdownShown = 4;
      this.goTimer = 0;
      this.playerFinished = false;
      this.finishRank = 0;
      this.wrongWayTimer = 0;
      this.particles.length = 0;
      this.shake = 0;
      this.playerTopSpeed = 0;
      this.playerBestLap = null;
      this.lastCountdownBeep = 4;
      this.camYaw = this.player.yaw;
      this.camPos = [this.player.pos[0] - Math.sin(this.player.yaw) * 8, this.player.pos[1] + 3.2, this.player.pos[2] - Math.cos(this.player.yaw) * 8];
      this.el.countdown.textContent = '';
      this.el.countdown.className = '';
      this.el.banner.classList.remove('show');
      this.el.wrongWay.classList.remove('show');
      this.el.boostVignette.classList.remove('active');
      for (const car of this.cars) {
        if (car.giModel) this.renderer.giMoveDynamic(car.giModel, [car.pos[0], car.pos[1] + 0.7, car.pos[2]]);
      }
      this._updateRanking();
    }

    _beginRace() {
      this.audio.init();
      this.audio.resume();
      this._resetRaceState();
      this.state = 'playing';
      this._hideOverlay();
      this.keys = {};
      this._resetTouchState();
      this.lastTime = performance.now();
      this._updateOrientation();
      this._updateHUD(true);
    }

    _pauseGame() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      this.keys = {};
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
      this.audio.resume();
      this._updateOrientation();
    }

    _goMenu() {
      this.state = 'menu';
      this._resetTouchState();
      this.keys = {};
      this.audio.resume();
      this.paused = false;
      this._resetRaceState();
      this._showOverlay('menu');
      this._updateOrientation();
    }

    _finishRace() {
      if (this.state !== 'playing') return;
      const p = this.player;
      this.state = 'finished';
      this._resetTouchState();
      this.keys = {};
      this._updateRanking();
      const rank = p.position;
      this.finishRank = rank;
      const stats = {
        rank,
        time: p.finishTime,
        bestLap: this.playerBestLap,
        topSpeed: Math.round(this.playerTopSpeed * 3.6)
      };
      this.audio.setEngine(0, 0, 0, 0, false);
      this.audio.play(rank === 1 ? 'finish' : 'lose');
      this._showOverlay('result', stats);
      this._updateOrientation();
      this._lastResult = stats;
    }

    _setQuality(key) {
      if (!QUALITY_PRESETS[key]) return;
      this.qualityPreset = key;
      this.quality = Object.assign({}, QUALITY_PRESETS[key]);
      try { localStorage.setItem('ember-circuit-quality', key); } catch (e) {}
      this.el.overlayContent.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.q === key));
      this.resize();
    }

    /* ============================================================
     * Events / mobile
     * ============================================================ */
    _bindEvents() {
      window.addEventListener('keydown', (e) => {
        if (e.code === 'Escape') {
          if (this.state === 'playing') { e.preventDefault(); this._pauseGame(); }
          return;
        }
        if (this.state !== 'playing') return;
        if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
        this.keys[e.code] = true;
        if (e.code === 'KeyR' && !e.repeat) this._resetPlayerToTrack();
      });
      window.addEventListener('keyup', (e) => { this.keys[e.code] = false; });
      window.addEventListener('blur', () => { this.keys = {}; this._resetTouchState(); });
      window.addEventListener('resize', () => this.resize());
      window.addEventListener('orientationchange', () => { this.resize(); setTimeout(() => this.resize(), 250); });
      document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'playing') this._pauseGame(); });
      const onFs = () => {
        if ((document.fullscreenElement || document.webkitFullscreenElement) && this.isTouch) this._lockLandscape();
        this.resize();
        this._updateOrientation();
      };
      document.addEventListener('fullscreenchange', onFs);
      document.addEventListener('webkitfullscreenchange', onFs);

      this.el.overlay.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'start' || action === 'restart') {
          this.audio.init();
          if (this.isTouch) this.enterImmersive();
          this._beginRace();
        } else if (action === 'resume') {
          this.audio.resume();
          if (this.isTouch) this.enterImmersive();
          this._resumeGame();
        } else if (action === 'menu') {
          this._goMenu();
        } else if (action === 'quality') {
          this._setQuality(btn.dataset.q);
        }
      });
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
          if (p && p.then) p.then(() => { this._lockLandscape(); this.resize(); }).catch(() => this._lockLandscape());
          else this._lockLandscape();
        } else this._lockLandscape();
      } catch (e) { this._lockLandscape(); }
    }
    _lockLandscape() {
      try {
        const so = screen.orientation;
        if (so && so.lock) { const p = so.lock('landscape'); if (p && p.catch) p.catch(() => {}); }
        else if (screen.lockOrientation) screen.lockOrientation('landscape');
        else if (screen.mozLockOrientation) screen.mozLockOrientation('landscape');
      } catch (e) {}
    }
    _updateOrientation() {
      if (!this.isTouch) {
        this.rotateBlocked = false;
        if (this.el.rotateOverlay) this.el.rotateOverlay.classList.remove('show');
        return;
      }
      const portrait = window.innerHeight > window.innerWidth;
      const active = this.state === 'playing' || this.state === 'paused';
      const show = portrait && active;
      if (this.el.rotateOverlay) this.el.rotateOverlay.classList.toggle('show', show);
      if (show !== this.rotateBlocked) {
        this.rotateBlocked = show;
        if (show) this._resetTouchState();
        this.lastTime = performance.now();
      }
    }
    resize() {
      const cssW = Math.max(1, window.innerWidth), cssH = Math.max(1, window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, this.quality.maxDpr);
      let w = Math.round(cssW * dpr * this.quality.pixelRatio), h = Math.round(cssH * dpr * this.quality.pixelRatio);
      const maxPixels = 2.9e6, px = w * h;
      if (px > maxPixels) { const k = Math.sqrt(maxPixels / px); w = Math.round(w * k); h = Math.round(h * k); }
      this.canvas.style.width = cssW + 'px';
      this.canvas.style.height = cssH + 'px';
      this.renderer.setSize(w, h);
      this._updateOrientation();
    }

    _resetTouchState() {
      const t = this.touchInput;
      t.left = t.right = t.accel = t.brake = t.nitro = t.drift = false;
      if (this.el && this.el.touchUI) {
        this.el.touchUI.querySelectorAll('.tbtn.active').forEach((b) => b.classList.remove('active'));
      }
    }

    _bindTouchControls() {
      const bindHold = (btn, onDown, onUp) => {
        if (!btn) return;
        let pid = null;
        const down = (e) => {
          if (this.state !== 'playing' || this.rotateBlocked) return;
          pid = e.pointerId;
          try { btn.setPointerCapture(e.pointerId); } catch (err) {}
          btn.classList.add('active');
          onDown && onDown();
          e.preventDefault(); e.stopPropagation();
        };
        const up = (e) => {
          if (pid !== null && e.pointerId !== pid) return;
          pid = null;
          btn.classList.remove('active');
          onUp && onUp();
          if (e) e.preventDefault();
        };
        btn.addEventListener('pointerdown', down);
        btn.addEventListener('pointerup', up);
        btn.addEventListener('pointercancel', up);
        btn.addEventListener('lostpointercapture', up);
      };
      const t = this.touchInput;
      bindHold(this.el.btnLeft, () => { t.left = true; }, () => { t.left = false; });
      bindHold(this.el.btnRight, () => { t.right = true; }, () => { t.right = false; });
      bindHold(this.el.btnAccel, () => { t.accel = true; }, () => { t.accel = false; });
      bindHold(this.el.btnBrake, () => { t.brake = true; }, () => { t.brake = false; });
      bindHold(this.el.btnNitro, () => { t.nitro = true; }, () => { t.nitro = false; });
      bindHold(this.el.btnDrift, () => { t.drift = true; }, () => { t.drift = false; });
      if (this.el.btnPause) {
        this.el.btnPause.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (this.state === 'playing') this._pauseGame(); });
      }
      if (this.el.btnReset) {
        this.el.btnReset.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (this.state === 'playing') this._resetPlayerToTrack(); });
      }
    }

    _resetPlayerToTrack() {
      const p = this.player;
      if (this.state !== 'playing') return;
      const near = this.track.nearest(p.pos[0], p.pos[2], p.hint);
      const f = this.track.sampleAt(near.s);
      p.pos[0] = f.x; p.pos[2] = f.z;
      p.pos[1] = this.terrainHeight(f.x, f.z) + this.scene.trackLift;
      p.groundY = p.pos[1];
      p.yaw = Math.atan2(f.tx, f.tz);
      p.vx = 0; p.vz = 0; p.speed = 0; p.steer = 0; p.slip = 0; p.lateral = 0;
      p.hint = near.index; p.s = near.s;
      p.bounce = 0;
      this.camYaw = p.yaw;
      this.camPos = [p.pos[0] - f.tx * 7.5, p.pos[1] + 3.0, p.pos[2] - f.tz * 7.5];
      this.audio.play('checkpoint');
    }

    /* ============================================================
     * Frame loop
     * ============================================================ */
    _frame(now) {
      const rawDt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      const dt = clamp(rawDt, 0, 0.05);
      this.time = now / 1000 + (this._timeOffset || 0);
      if (this.rotateBlocked) { requestAnimationFrame((t) => this._frame(t)); return; }
      try {
        if (this.state === 'playing') this.update(dt);
        else if (this.state === 'paused') { /* frozen */ }
        else this._updateIdle(dt);
      } catch (err) { console.error('update error', err); }
      try {
        this._renderFrame(dt);
      } catch (err) { console.error('render error', err); }
      requestAnimationFrame((t) => this._frame(t));
    }

    _updateIdle(dt) {
      this._updateParticles(dt);
      this._updateEmbers(dt);
      if (this.state === 'menu') {
        // parked cars: gentle idle wheel settle + keep GI models synced
        for (const car of this.cars) if (car.giModel) this.renderer.giMoveDynamic(car.giModel, [car.pos[0], car.pos[1] + 0.7, car.pos[2]]);
      }
      this.audio.setEngine(0, 0, 0, 0, false);
    }

    /* ============================================================
     * Inputs
     * ============================================================ */
    _playerInputs() {
      const k = this.keys, t = this.touchInput;
      // yaw increases counter-clockwise (turns left), so positive steer = left / negative = right
      let steer = 0;
      if (k.KeyA || k.ArrowLeft || t.left) steer += 1;
      if (k.KeyD || k.ArrowRight || t.right) steer -= 1;
      const throttle = (k.KeyW || k.ArrowUp || t.accel) ? 1 : 0;
      const brake = (k.KeyS || k.ArrowDown || t.brake) ? 1 : 0;
      const handbrake = !!(k.Space || t.drift);
      const nitro = !!(k.ShiftLeft || k.ShiftRight || t.nitro);
      return { throttle, brake, steer: clamp(steer, -1, 1), handbrake, nitro };
    }

    /* ============================================================
     * Core update
     * ============================================================ */
    update(dt) {
      // --- countdown ---
      if (!this.raceStarted) {
        this.countdown -= dt;
        const n = Math.ceil(this.countdown);
        if (this.countdown > 0) {
          if (n !== this.lastCountdownBeep) {
            this.lastCountdownBeep = n;
            this.audio.play('beep');
          }
          if (n >= 1 && n <= 3) {
            this.el.countdown.textContent = String(n);
            this.el.countdown.className = 'show n' + n;
          }
        } else if (this.goTimer === 0) {
          this.el.countdown.textContent = 'GO!';
          this.el.countdown.className = 'show go';
          this.audio.play('go');
          this.goTimer = 0.95;
        }
        if (this.countdown <= 0) {
          this.raceStarted = true;
          this.raceTime = 0;
          this._banner('LAP 1 / ' + TOTAL_LAPS, '冲线开跑 · 争夺领跑位置', 2.2);
        }
      } else {
        this.raceTime += dt;
        if (this.goTimer > 0) {
          this.goTimer -= dt;
          if (this.goTimer <= 0) this.el.countdown.className = '';
        }
      }
      const active = this.raceStarted;

      // --- inputs ---
      const pIn = this.debugAutoPlayer ? this._aiInputs(this.player, dt, active) : this._playerInputs();
      if (!active) { pIn.throttle = 0; pIn.brake = 0; pIn.nitro = false; pIn.handbrake = false; }
      this.player.inputs = pIn;

      // --- step every car ---
      for (const car of this.cars) {
        if (car.isPlayer) this._stepCar(car, pIn, dt, active);
        else this._stepCar(car, this._aiInputs(car, dt, active), dt, active);
      }
      this._resolveCarCollisions(dt);

      // --- player telemetry & camera ---
      const p = this.player;
      p.accelVis = damp(p.accelVis, pIn.throttle, 6, dt);
      this.playerTopSpeed = Math.max(this.playerTopSpeed, Math.hypot(p.vx, p.vz));
      this._updateCamera(dt);
      this.shake = damp(this.shake, 0, 4.5, dt);

      // wrong-way check
      if (active && !p.finished && p.speed > 3) {
        const near = this.track.nearest(p.pos[0], p.pos[2], p.hint);
        const dot = Math.sin(p.yaw) * near.tx + Math.cos(p.yaw) * near.tz;
        if (dot < -0.35 && p.onRoad) this.wrongWayTimer += dt; else this.wrongWayTimer = Math.max(0, this.wrongWayTimer - dt * 2);
      } else if (!active) {
        this.wrongWayTimer = 0;
      }
      this.el.wrongWay.classList.toggle('show', this.wrongWayTimer > 0.6);

      // --- particles / embers ---
      this._updateParticles(dt);
      this._updateEmbers(dt);
      this._spawnCarEffects(dt);

      // --- audio ---
      const speedN = clamp(p.speed / NITRO_SPEED, 0, 1);
      const gearInfo = this._gearOf(p.speed);
      this.audio.setEngine(gearInfo.rpm, active ? clamp(pIn.throttle, 0, 1) : 0, speedN,
        clamp((p.drift - 2.4) / 6, 0, 1) + (Math.abs(p.lateral) > this.track.kerbOut + 0.3 && p.speed > 4 ? 0.25 : 0),
        p.nitroActive);

      // --- banners / HUD ---
      if (this.bannerTimer > 0) {
        this.bannerTimer -= dt;
        if (this.bannerTimer <= 0) this.el.banner.classList.remove('show');
      }
      this.el.boostVignette.classList.toggle('active', !!p.nitroActive);
      this._updateHUD(false);

      // --- finish ---
      if (p.finished && this.state === 'playing') this._finishRace();
    }

    _gearOf(speed) {
      // 5-speed arcade gearbox purely for HUD / engine tone
      const tops = [0, 11, 21, 31, 41, 56];
      let g = 1;
      for (let i = 1; i < tops.length - 1; i++) if (speed >= tops[i]) g = i + 1;
      const lo = tops[g - 1], hi = tops[g];
      const rpm = clamp((speed - lo) / Math.max(hi - lo, 0.1), 0.12, 1);
      return { gear: g, rpm: clamp(0.18 + rpm * 0.82, 0, 1) };
    }

    /* ============================================================
     * Car physics
     * ============================================================ */
    _stepCar(car, inp, dt, active) {
      const T = this.track, L = T.length;
      const prevS = car.s;
      const near0 = T.nearest(car.pos[0], car.pos[2], car.hint);
      car.hint = near0.index;
      car.lateral = near0.lateral;
      const onRoad = Math.abs(near0.lateral) <= T.kerbOut + 0.25;
      const onAsphalt = Math.abs(near0.lateral) <= T.halfWidth + 0.15;
      car.onRoad = onRoad;

      let fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
      let rx = fx === 0 ? 1 : Math.cos(car.yaw), rz = -Math.sin(car.yaw);
      let speed = Math.hypot(car.vx, car.vz);
      const fwdSpeed = car.vx * fx + car.vz * fz;

      // throttle / brake
      const throttle = active ? clamp(inp.throttle || 0, 0, 1) : 0;
      const brake = active ? clamp(inp.brake || 0, 0, 1) : 0;
      const steerIn = active ? clamp(inp.steer || 0, -1, 1) : 0;
      const handbrake = active && !!inp.handbrake;
      car.throttle = throttle; car.braking = brake > 0.1 && fwdSpeed > 0.5;

      // nitro tank
      const wantNitro = active && !!inp.nitro && throttle > 0.1;
      if (wantNitro && car.nitro > 0.5) {
        if (!car.nitroActive && car.isPlayer) { if (car.nitro > 12) this.audio.play('boost'); }
        car.nitroActive = true;
        car.nitro = Math.max(0, car.nitro - 24 * dt);
      } else {
        if (wantNitro && car.nitro <= 0.5 && car.isPlayer && !car._nitroEmptyMsg) { this.audio.play('nitroEmpty'); car._nitroEmptyMsg = true; }
        if (car.nitro > 2) car._nitroEmptyMsg = false;
        car.nitroActive = false;
        car.nitro = Math.min(100, car.nitro + (car.isPlayer ? 3.4 : 5.0) * dt + (handbrake && speed > 6 ? 4 * dt : 0));
      }

      // steering angle (less lock at speed)
      const maxSteer = lerp(0.58, 0.145, clamp(Math.abs(fwdSpeed) / 48, 0, 1));
      car.steer = damp(car.steer, steerIn * maxSteer, 9.5, dt);

      // yaw rate (bicycle model) capped by lateral grip so high-speed steering stays controllable
      let yawRate = (fwdSpeed / WHEELBASE) * Math.tan(car.steer);
      const latCap = onRoad ? (handbrake ? 22.0 : 17.0) : 8.5;
      const maxYaw = latCap / Math.max(Math.abs(fwdSpeed), 5.0);
      yawRate = clamp(yawRate, -maxYaw, maxYaw);
      if (handbrake) yawRate *= 1.22;
      if (!onRoad) yawRate *= 0.85;
      yawRate *= clamp(Math.abs(fwdSpeed) / 3.0, 0, 1);
      car.yaw += yawRate * dt;

      // decompose world velocity onto the new heading
      fx = Math.sin(car.yaw); fz = Math.cos(car.yaw);
      rx = Math.cos(car.yaw); rz = -Math.sin(car.yaw);
      let vF = car.vx * fx + car.vz * fz;
      let vL = car.vx * rx + car.vz * rz;

      // engine / brakes
      let maxSpeed = (car.nitroActive ? NITRO_SPEED : MAX_SPEED) * (car.isPlayer ? 1 : car.skill);
      car.maxSpeedCur = maxSpeed;
      if (throttle > 0) {
        if (vF < maxSpeed) {
          const ratio = clamp(vF / maxSpeed, 0, 1);
          const power = (car.nitroActive ? 25.5 : 14.6) * (1 - 0.72 * ratio * ratio) * (onRoad ? 1 : 0.6) * throttle;
          vF += power * dt;
          if (vF < 0) vF += 16 * dt * throttle;
        }
      }
      if (brake > 0) {
        if (vF > 0.6) vF -= 30 * brake * dt;
        else if (vF > -REVERSE_SPEED) vF -= 8.5 * brake * dt;
      }
      // drag
      if (throttle <= 0 && brake <= 0) vF -= Math.sign(vF) * Math.min(Math.abs(vF), 2.2 * dt);
      vF *= Math.exp(-(onRoad ? 0.06 : 0.34) * dt);
      if (!onRoad) vF -= Math.sign(vF) * Math.min(Math.abs(vF), 3.4 * dt);

      // lateral grip (drift when handbrake pressed or sliding fast)
      let grip = onRoad ? (handbrake ? 1.6 : 6.6) : 3.0;
      grip *= 1 - 0.22 * clamp(Math.abs(vF) / 50, 0, 1);
      vL *= Math.exp(-grip * dt);
      vF = clamp(vF, -REVERSE_SPEED, maxSpeed + 0.6);

      car.vx = fx * vF + rx * vL;
      car.vz = fz * vF + rz * vL;
      car.slip = vL;
      car.drift = Math.abs(vL);

      // move + world collision
      let nx = car.pos[0] + car.vx * dt, nz = car.pos[2] + car.vz * dt;
      const hit = this._resolveCarWorld(car, nx, nz, onRoad);
      nx = hit.x; nz = hit.z;
      if (hit.impact > 2.0) {
        // crash feedback (stronger for the player)
        if (car.isPlayer) {
          if (hit.impact > 5.5) { this.audio.play('crash'); this.shake = Math.min(1, this.shake + hit.impact * 0.05); }
          else this.audio.play('scrape');
        }
        if (hit.impact > 4.0) this._spawnSparks([nx - fx * 1.0, car.pos[1] + 0.6, nz - fz * 1.0], 10, [3.4, 1.9, 0.7], 4.2);
      }
      // drivable boundary
      const rr = Math.hypot(nx, nz);
      if (rr > this.scene.drivableRadius) {
        const k = this.scene.drivableRadius / rr;
        nx *= k; nz *= k;
        car.vx *= 0.7; car.vz *= 0.7;
      }
      car.pos[0] = nx; car.pos[2] = nz;

      // nearest track sample after motion
      const near1 = T.nearest(nx, nz, car.hint);
      car.hint = near1.index;
      car.s = near1.s;
      car.lateral = near1.lateral;
      const onTrackSurface = Math.abs(near1.lateral) <= T.kerbOut + 0.35;
      const gy = this.terrainHeight(nx, nz) + (onTrackSurface ? this.scene.trackLift : 0);
      car.groundY = gy;
      car.pos[1] = gy;
      car.speed = Math.hypot(car.vx, car.vz);

      // visual slopes & dynamics
      const ahead = 1.5, side = 0.95;
      const hF = this.terrainHeight(nx + fx * ahead, nz + fz * ahead);
      const hB = this.terrainHeight(nx - fx * ahead, nz - fz * ahead);
      const hR = this.terrainHeight(nx + rx * side, nz + rz * side);
      const hL = this.terrainHeight(nx - rx * side, nz - rz * side);
      const pitchT = -Math.atan2(hF - hB, ahead * 2);
      const rollT = Math.atan2(hR - hL, side * 2);
      car.pitchSlope = damp(car.pitchSlope, pitchT, 10, dt);
      car.rollSlope = damp(car.rollSlope, rollT, 10, dt);
      car.rollDyn = damp(car.rollDyn, clamp(-vL * 0.012 + car.steer * fwdSpeed * 0.004, -0.09, 0.09), 8, dt);
      car.pitchDyn = damp(car.pitchDyn, clamp(-(throttle > 0 ? 0.022 : 0) + (car.braking ? 0.03 : 0) - (car.nitroActive ? 0.018 : 0), -0.04, 0.05), 7, dt);
      car.bounce = damp(car.bounce, 0, 10, dt);
      car.wheelSpin += (vF / (car.wheelR || 0.35)) * dt;

      // lap / finish tracking (forward crossing of the start line)
      if (active && this.raceStarted && !car.finished) {
        if (prevS > L * 0.7 && car.s < L * 0.3 && (car.vx * near1.tx + car.vz * near1.tz) > 0.2) {
          if (car.lapCount === 0) {
            car.lapCount = 1;
            car.lapStart = this.raceTime;
          } else {
            const lapTime = this.raceTime - car.lapStart;
            car.lastLap = lapTime;
            car.lapTimes.push(lapTime);
            if (car.bestLap === null || lapTime < car.bestLap) car.bestLap = lapTime;
            if (car.isPlayer) {
              this.playerBestLap = car.bestLap;
              if (lapTime <= car.bestLap + 1e-6 && car.lapCount > 1) this.audio.play('best');
            }
            if (car.lapCount >= TOTAL_LAPS) {
              car.finished = true;
              car.finishTime = this.raceTime;
              if (car.isPlayer) {
                // player finish handled after ranking update
              }
            } else {
              car.lapCount++;
              car.lapStart = this.raceTime;
              if (car.isPlayer) {
                if (car.lapCount === TOTAL_LAPS) {
                  this._banner('FINAL LAP', '最后一圈 · 全力冲刺!', 2.6);
                  this.audio.play('finalLap');
                } else {
                  this._banner('LAP ' + car.lapCount + ' / ' + TOTAL_LAPS, this.raceTime.toFixed(2) + 's · 圈速 ' + fmtTime(lapTime), 2.0);
                  this.audio.play('lap');
                }
              }
            }
          }
        }
      }

      // move dynamic GI model
      if (car.giModel) this.renderer.giMoveDynamic(car.giModel, [car.pos[0], car.pos[1] + 0.7, car.pos[2]]);
    }

    /* circle vs OBB / cylinder world collision; returns adjusted position and impact speed */
    _resolveCarWorld(car, nx, nz, onRoad) {
      const R = CAR_RADIUS;
      let impact = 0;
      let px = nx, pz = nz;
      const cols = this.scene.colliders;
      const py = car.pos[1];
      for (let iter = 0; iter < 2; iter++) {
        for (const o of cols.obbs) {
          const top = o.cy + o.hy, bottom = o.cy - o.hy;
          if (py + 0.9 < bottom || py + 0.2 > top) continue;
          const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
          const dx = px - o.cx, dz = pz - o.cz;
          const lx = c * dx - s * dz, lz = s * dx + c * dz;
          const qx = clamp(lx, -o.hx, o.hx), qz = clamp(lz, -o.hz, o.hz);
          const ox = lx - qx, oz = lz - qz;
          const d2 = ox * ox + oz * oz;
          if (d2 >= R * R) continue;
          let pushX, pushZ;
          if (d2 > 1e-7) {
            const d = Math.sqrt(d2), k = (R - d) / d;
            pushX = ox * k; pushZ = oz * k;
          } else {
            const ax = o.hx - Math.abs(lx) + R, az = o.hz - Math.abs(lz) + R;
            if (ax < az) { pushX = (lx >= 0 ? 1 : -1) * ax; pushZ = 0; } else { pushX = 0; pushZ = (lz >= 0 ? 1 : -1) * az; }
          }
          const wx = c * pushX + s * pushZ, wz = -s * pushX + c * pushZ;
          px += wx; pz += wz;
          const pl = Math.hypot(wx, wz) || 1;
          const nX = wx / pl, nZ = wz / pl;
          const vn = car.vx * nX + car.vz * nZ;
          if (vn < 0) {
            impact = Math.max(impact, -vn);
            car.vx -= nX * vn * 1.25; car.vz -= nZ * vn * 1.25;
            car.vx *= 0.82; car.vz *= 0.82;
          }
        }
        for (const o of cols.cylinders) {
          const top = o.cy + o.hy, bottom = o.cy - o.hy;
          if (py + 0.9 < bottom || py + 0.2 > top) continue;
          const dx = px - o.cx, dz = pz - o.cz;
          const rr = o.r + R;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr && d2 > 1e-7) {
            const d = Math.sqrt(d2), k = (rr - d) / d;
            const wx = dx * k, wz = dz * k;
            px += wx; pz += wz;
            const nX = dx / d, nZ = dz / d;
            const vn = car.vx * nX + car.vz * nZ;
            if (vn < 0) {
              impact = Math.max(impact, -vn);
              car.vx -= nX * vn * 1.25; car.vz -= nZ * vn * 1.25;
              car.vx *= 0.82; car.vz *= 0.82;
            }
          }
        }
      }
      return { x: px, z: pz, impact };
    }

    _resolveCarCollisions(dt) {
      // each car is approximated by two circles (front / rear) so cars can race side by side without overlapping
      const cars = this.cars;
      const cr = 0.98, cd = 1.28, minD = cr * 2;
      for (let i = 0; i < cars.length; i++) {
        for (let j = i + 1; j < cars.length; j++) {
          const a = cars[i], b = cars[j];
          if (Math.abs(a.pos[0] - b.pos[0]) > 6 || Math.abs(a.pos[2] - b.pos[2]) > 6) continue;
          const afx = Math.sin(a.yaw), afz = Math.cos(a.yaw);
          const bfx = Math.sin(b.yaw), bfz = Math.cos(b.yaw);
          for (let ia = 0; ia < 2; ia++) {
            const as = ia === 0 ? cd : -cd;
            const ax = a.pos[0] + afx * as, az = a.pos[2] + afz * as;
            for (let ib = 0; ib < 2; ib++) {
              const bs = ib === 0 ? cd : -cd;
              const bx = b.pos[0] + bfx * bs, bz = b.pos[2] + bfz * bs;
              let dx = bx - ax, dz = bz - az;
              const d = Math.hypot(dx, dz);
              if (d >= minD || d < 1e-5) continue;
              const nx = dx / d, nz = dz / d;
              const overlap = (minD - d) * 0.5;
              a.pos[0] -= nx * overlap; a.pos[2] -= nz * overlap;
              b.pos[0] += nx * overlap; b.pos[2] += nz * overlap;
              const rvx = b.vx - a.vx, rvz = b.vz - a.vz;
              const vn = rvx * nx + rvz * nz;
              if (vn < 0) {
                const imp = -vn * 0.55;
                a.vx -= nx * imp; a.vz -= nz * imp;
                b.vx += nx * imp; b.vz += nz * imp;
                if (-vn > 3.5) {
                  const mid = [(ax + bx) * 0.5, a.pos[1] + 0.6, (az + bz) * 0.5];
                  this._spawnSparks(mid, 6, [3.2, 2.0, 0.8], 3.2);
                  if (a.isPlayer || b.isPlayer) { this.audio.play('scrape'); this.shake = Math.min(1, this.shake + 0.16); }
                }
              }
            }
          }
          // keep cars from driving straight through the pack: small yaw alignment when touching side-by-side
        }
      }
    }

    /* ============================================================
     * AI drivers
     * ============================================================ */
    _aiInputs(car, dt, active) {
      if (!active) return { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
      const T = this.track;
      const speed = Math.hypot(car.vx, car.vz);
      const s = car.s;
      const look = 6.2 + speed * 0.5;
      const fa = T.sampleAt(s + look);
      const fc = T.sampleAt(s + look * 0.72);
      const curvAhead = fc.curv;
      const apex = -Math.sign(curvAhead) * (T.halfWidth - 2.2) * clamp(Math.abs(curvAhead) * 24, 0, 1);
      const lat = clamp(apex + Math.sin((s + car.linePhase * 20) * 0.035) * 0.7, -(T.halfWidth - 1.35), T.halfWidth - 1.35);
      const tx = fa.x + fa.rx * lat, tz = fa.z + fa.rz * lat;
      const desiredYaw = Math.atan2(tx - car.pos[0], tz - car.pos[2]);
      const diff = angleDiff(car.yaw, desiredYaw);
      let steer = clamp(diff * 2.35, -1, 1);

      // corner speed planning using curvature ahead
      let maxCurv = Math.abs(curvAhead);
      for (let k = 1; k <= 3; k++) {
        maxCurv = Math.max(maxCurv, Math.abs(T.sampleAt(s + speed * 0.38 * k + 3).curv) * (1 - k * 0.12));
      }
      const safeCurv = Math.max(0.012, maxCurv);
      const cornerSpeed = Math.sqrt(14.5 * car.skill / safeCurv);
      let targetSpeed = Math.min(MAX_SPEED * 0.97 * car.skill, Math.max(12, cornerSpeed));

      // gentle rubber-banding keeps the pack close for fun
      if (this.player && !this.player.finished) {
        const gap = this.player.progress - car.progress;
        if (gap > 16) targetSpeed *= 1.06;
        else if (gap < -26) targetSpeed *= 0.94;
      }
      if (Math.abs(car.lateral) > T.halfWidth + 0.4) targetSpeed *= 0.74;
      let throttle = speed < targetSpeed ? 1 : 0.15;
      let brake = speed > targetSpeed * 1.08 ? 0.6 : 0;
      if (Math.abs(diff) > 1.55) { throttle = 0.7; brake = 0; steer = Math.sign(diff); }
      else if (Math.abs(diff) > 1.0) { throttle = 0.45; brake = 0; }

      // stuck recovery: put the AI back on the centreline if blocked or thrown far off track
      const offRoadFar = Math.abs(car.lateral) > 12.5;
      if (speed < 2.0 || (offRoadFar && speed < 10)) car.stuckTimer += dt;
      else car.stuckTimer = Math.max(0, car.stuckTimer - dt * 3);
      if (car.stuckTimer > 1.7) {
        car.stuckTimer = 0;
        const f = T.sampleAt(s + 1.5);
        car.pos[0] = f.x; car.pos[2] = f.z;
        car.pos[1] = this.terrainHeight(f.x, f.z) + this.scene.trackLift;
        car.yaw = Math.atan2(f.tx, f.tz);
        car.vx = 0; car.vz = 0; car.steer = 0; car.slip = 0;
        car.lateral = 0;
      }
      return { throttle, brake, steer, handbrake: false, nitro: false };
    }

    _updateRanking() {
      const T = this.track, L = T.length;
      for (const car of this.cars) {
        // progress is continuous across lap wraps
        if (car.finished) car.progress = TOTAL_LAPS * L + 100000 - (car.finishOrder || 0);
        else car.progress = (car.lapCount - 1) * L + car.s;
      }
      const order = this.cars.slice().sort((a, b) => {
        if (a.finished && b.finished) return (a.finishTime || 0) - (b.finishTime || 0);
        if (a.finished) return -1;
        if (b.finished) return 1;
        return b.progress - a.progress;
      });
      order.forEach((c, i) => { c.position = i + 1; });
      // assign finish order when multiple cars finish
      const fin = this.cars.filter((c) => c.finished && !c.finishOrder).sort((a, b) => a.finishTime - b.finishTime);
      let nextOrder = this.cars.filter((c) => c.finishOrder).length + 1;
      for (const c of fin) c.finishOrder = nextOrder++;
    }

    _stepAiFinish(car) {
      // assign finishOrder when an AI crosses the line
      if (car.finished && !car.finishOrder) {
        const finishedCount = this.cars.filter((c) => c.finished && c.finishOrder).length;
        // earlier finishTime => lower order; recompute below in _updateRanking
        car.finishOrder = 0;
        void finishedCount;
      }
    }

    /* ============================================================
     * Camera
     * ============================================================ */
    _makeCamera(pos, target, fovY, roll = 0) {
      const viewBase = m4.lookAt(pos, target, [0, 1, 0]);
      const view = roll ? m4.mul(m4.rotationZ(roll), viewBase) : viewBase;
      const aspect = this.renderer.width / this.renderer.height;
      const proj = m4.perspective(fovY, aspect, 0.18, 320);
      return {
        pos: [pos[0], pos[1], pos[2]], view, proj, invProj: m4.invert(proj),
        fovY, aspect, near: 0.18, far: 320,
        forward: [-view[2], -view[6], -view[10]],
        right: [view[0], view[4], view[8]],
        up: [view[1], view[5], view[9]]
      };
    }

    _updateCamera(dt) {
      const p = this.player;
      const speed = Math.hypot(p.vx, p.vz);
      const sn = clamp(speed / NITRO_SPEED, 0, 1);
      let targetYaw = p.yaw;
      if (speed > 5) {
        const velYaw = Math.atan2(p.vx, p.vz);
        targetYaw = p.yaw + angleDiff(p.yaw, velYaw) * 0.32;
      }
      const kYaw = 1 - Math.exp(-5.5 * dt);
      this.camYaw += angleDiff(this.camYaw, targetYaw) * kYaw;
      const cx = Math.sin(this.camYaw), cz = Math.cos(this.camYaw);
      const dist = lerp(6.5, 8.6, sn) + (p.nitroActive ? 0.8 : 0);
      const height = lerp(2.8, 3.2, sn) + (p.nitroActive ? -0.1 : 0);
      const desX = p.pos[0] - cx * dist;
      const desZ = p.pos[2] - cz * dist;
      let desY = p.groundY + height;
      // if a rival is tucked right behind the player (between camera and car), raise the camera to keep the player visible
      for (const other of this.cars) {
        if (other === p) continue;
        const ddx = other.pos[0] - desX, ddz = other.pos[2] - desZ;
        if (ddx * ddx + ddz * ddz < 4.6 * 4.6) { desY = Math.max(desY, other.pos[1] + 3.6); }
      }
      const minY = this.terrainHeight(desX, desZ) + 1.05;
      if (desY < minY) desY = minY;
      const kPos = 1 - Math.exp(-9 * dt);
      this.camPos[0] = lerp(this.camPos[0], desX, kPos);
      this.camPos[1] = lerp(this.camPos[1], desY, 1 - Math.exp(-6.5 * dt));
      this.camPos[2] = lerp(this.camPos[2], desZ, kPos);
      const jx = Math.sin(this.time * 67) * this.shake * 0.07;
      const jy = Math.cos(this.time * 73) * this.shake * 0.05;
      const target = [p.pos[0] + cx * 2.6, p.groundY + 1.2, p.pos[2] + cz * 2.6];
      const fov = (60 + sn * 9 + (p.nitroActive ? 6 : 0)) * PI / 180;
      const roll = clamp(-p.slip * 0.0045 - p.steer * Math.min(speed, 30) * 0.0009, -0.055, 0.055) +
        Math.sin(this.time * 53) * this.shake * 0.02;
      this._currentCamera = this._makeCamera([this.camPos[0] + jx, this.camPos[1] + jy, this.camPos[2]], target, fov, roll);
    }

    _menuCamera() {
      const T = this.track, L = T.length;
      const sCam = L - 42 + Math.sin(this.time * 0.07) * 2.2;
      const f = T.sampleAt(sCam);
      const lat = Math.sin(this.time * 0.11 + 0.6) * 3.4;
      const x = f.x + f.rx * lat, z = f.z + f.rz * lat;
      const gy = this.terrainHeight(x, z);
      const pos = [x, gy + 5.4 + Math.sin(this.time * 0.13) * 0.45, z];
      const lt = T.sampleAt(L - 4);
      const target = [lt.x + lt.rx * 1.2, this.terrainHeight(lt.x, lt.z) + 3.4, lt.z + lt.rz * 1.2];
      return this._makeCamera(pos, target, 52 * PI / 180, 0);
    }

    /* ============================================================
     * Particles / embers
     * ============================================================ */
    _makeEmber(initial) {
      const c = (this._currentCamera && this._currentCamera.pos) || (this.player && this.player.pos) || [0, 4, 0];
      const a = Math.random() * TAU, r = initial ? Math.random() * 22 : 12 + Math.random() * 12;
      const x = c[0] + Math.cos(a) * r, z = c[2] + Math.sin(a) * r;
      const y = this.terrainHeight(x, z) + 0.3 + Math.random() * 6.0;
      return {
        pos: [x, y, z],
        vel: [(Math.random() - 0.5) * 0.4 + 0.3, 0.08 + Math.random() * 0.3, (Math.random() - 0.5) * 0.4 - 0.1],
        phase: Math.random() * TAU, size: 0.03 + Math.random() * 0.05, warm: Math.random() < 0.65
      };
    }
    _updateEmbers(dt) {
      const cam = this._currentCamera ? this._currentCamera.pos : this.player.pos;
      for (let i = 0; i < this.embers.length; i++) {
        const e = this.embers[i];
        e.pos[0] += (e.vel[0] + Math.sin(this.time * 0.6 + e.phase) * 0.2) * dt;
        e.pos[1] += (e.vel[1] + Math.sin(this.time * 0.9 + e.phase * 1.7) * 0.12) * dt;
        e.pos[2] += (e.vel[2] + Math.cos(this.time * 0.5 + e.phase * 1.3) * 0.2) * dt;
        const gy = this.terrainHeight(e.pos[0], e.pos[2]);
        if (e.pos[1] < gy + 0.2) e.pos[1] = gy + 0.2;
        const dx = e.pos[0] - cam[0], dz = e.pos[2] - cam[2];
        if (dx * dx + dz * dz > 26 * 26 || e.pos[1] > gy + 12) this.embers[i] = this._makeEmber(false);
      }
    }

    _spawnSparks(pos, count, color, speed, baseVel) {
      for (let i = 0; i < count; i++) {
        const d = vec3.normalize([Math.random() * 2 - 1, Math.random() * 1.6 + 0.1, Math.random() * 2 - 1]);
        const sp = speed * (0.35 + Math.random() * 0.9);
        this.particles.push({
          pos: [pos[0], pos[1], pos[2]],
          vel: [d[0] * sp + (baseVel ? baseVel[0] : 0), d[1] * sp + 1.2, d[2] * sp + (baseVel ? baseVel[2] : 0)],
          life: 0.25 + Math.random() * 0.35, maxLife: 0.6,
          size: 0.05 + Math.random() * 0.04, color, gravity: 9.0, drag: 1.2
        });
      }
    }

    _spawnCarEffects(dt) {
      const T = this.track;
      for (const car of this.cars) {
        if (!this.raceStarted) continue;
        const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
        const rx = Math.cos(car.yaw), rz = -Math.sin(car.yaw);
        const speed = car.speed;
        car.smokeTimer -= dt;
        const offRoad = Math.abs(car.lateral) > T.kerbOut + 0.35;
        const drifting = car.drift > 3.0 && car.onRoad && speed > 6;
        if ((drifting || offRoad) && speed > 4 && car.smokeTimer <= 0) {
          car.smokeTimer = drifting ? 0.018 : 0.045;
          for (const side of [-1, 1]) {
            const wx = car.pos[0] - fx * 1.5 + rx * side * 0.85;
            const wz = car.pos[2] - fz * 1.5 + rz * side * 0.85;
            const wy = car.groundY + 0.18;
            const col = offRoad ? [0.46, 0.3, 0.17] : [0.34, 0.33, 0.33];
            this.particles.push({
              pos: [wx + (Math.random() - 0.5) * 0.3, wy, wz + (Math.random() - 0.5) * 0.3],
              vel: [-car.vx * 0.16 + (Math.random() - 0.5) * 1.2, 0.5 + Math.random() * 0.8, -car.vz * 0.16 + (Math.random() - 0.5) * 1.2],
              life: 0.45 + Math.random() * 0.45, maxLife: 0.9,
              size: (offRoad ? 0.34 : 0.26) + Math.random() * 0.22,
              color: col, gravity: -0.35, drag: 1.8
            });
          }
        }
        // nitro exhaust flames (one jet per exhaust tip of the car's body kit)
        if (car.nitroActive) {
          const tips = car.exhausts;
          const small = tips.length > 2 ? 0.72 : 1.0;
          for (const [ox, oy] of tips) {
            const ex = car.pos[0] - fx * 2.42 + rx * ox;
            const ez = car.pos[2] - fz * 2.42 + rz * ox;
            this.particles.push({
              pos: [ex, car.pos[1] + oy + (Math.random() - 0.5) * 0.04, ez],
              vel: [-fx * (4 + Math.random() * 4) - car.vx * 0.1, 0.2 + Math.random() * 0.4, -fz * (4 + Math.random() * 4) - car.vz * 0.1],
              life: 0.1 + Math.random() * 0.1, maxLife: 0.2,
              size: (0.12 + Math.random() * 0.12) * small, color: [1.0, 2.6, 6.0], gravity: 0, drag: 2.0
            });
          }
        }
      }
      // clamp
      if (this.particles.length > 900) this.particles.splice(0, this.particles.length - 900);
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
        const gy = this.terrainHeight(pt.pos[0], pt.pos[2]) + 0.03;
        if (pt.pos[1] < gy) { pt.pos[1] = gy; pt.vel[1] *= -0.3; pt.vel[0] *= 0.6; pt.vel[2] *= 0.6; }
      }
    }

    _buildRenderBuffers(camera) {
      let pc = 0;
      const pd = this.pointData;
      const push = (x, y, z, r, g, b, size) => {
        if (pc >= 1700) return;
        const o = pc * 7;
        pd[o] = x; pd[o + 1] = y; pd[o + 2] = z;
        pd[o + 3] = r; pd[o + 4] = g; pd[o + 5] = b; pd[o + 6] = size;
        pc++;
      };
      const cx = camera.pos[0], cy = camera.pos[1], cz = camera.pos[2];
      for (const e of this.embers) {
        const dx = e.pos[0] - cx, dy = e.pos[1] - cy, dz = e.pos[2] - cz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 28) continue;
        const tw = 0.45 + 0.45 * Math.sin(this.time * 1.8 + e.phase * 3.0);
        const fade = smoothstep(0.5, 2.0, dist) * (1 - smoothstep(22, 28, dist)) * tw;
        if (e.warm) push(e.pos[0], e.pos[1], e.pos[2], 1.25 * fade, 0.7 * fade, 0.32 * fade, e.size);
        else push(e.pos[0], e.pos[1], e.pos[2], 0.8 * fade, 0.72 * fade, 0.6 * fade, e.size * 0.8);
      }
      for (const pt of this.particles) {
        const k = clamp(pt.life / pt.maxLife, 0, 1);
        const a = Math.pow(k, 0.75);
        push(pt.pos[0], pt.pos[1], pt.pos[2], pt.color[0] * a, pt.color[1] * a, pt.color[2] * a, pt.size * (0.5 + 0.5 * k));
      }
      return pc;
    }

    /* ============================================================
     * Render frame
     * ============================================================ */
    _renderFrame(dt) {
      const state = this.state;
      let camera;
      if (state === 'menu') camera = this._menuCamera();
      else if (state === 'paused' && this._currentCamera) camera = this._currentCamera;
      else if (state === 'finished' && this._currentCamera) {
        // slow orbit around the parked player car on the results screen
        camera = this._currentCamera;
      } else camera = this._currentCamera || this._makeCamera([0, 6, 0], [0, 2, 10], 60 * PI / 180);
      if (state === 'menu') this._currentCamera = camera;

      // cars -> render parts
      const vehicles = [];
      const p = this.player;
      const showCars = true;
      if (showCars) {
        for (const car of this.cars) {
          const model = m4.compose(car.pos[0], car.pos[1] + car.bounce, car.pos[2],
            car.pitchSlope + car.pitchDyn, car.yaw, car.rollSlope + car.rollDyn);
          const parts = [];
          const brakeOn = car.braking || (state === 'playing' && car.isPlayer && car.throttle < 0.1 && car.speed > 1);
          const nitroEmissive = car.nitroActive ? [1.4, 4.4, 9.5] : [0.03, 0.06, 0.1];
          if (car.model) {
            // Blender-authored body kit: map semantic slots to the car's livery materials
            const kit = car.model;
            const slotMap = {
              paint: car.material, accent: car.accentMaterial || 'carAccent0', carbon: 'carCarbon', glass: 'carGlass',
              chrome: 'carChrome', dark: 'carDark', headlight: 'headlight', taillight: 'taillight', nitro: 'nitroGlow'
            };
            for (const slot in kit.parts) {
              const part = { material: slotMap[slot] || 'carCarbon', mesh: kit.parts[slot], matrix: model };
              if (slot === 'taillight') part.emissive = brakeOn ? [10.5, 0.55, 0.24] : null;
              else if (slot === 'nitro') part.emissive = nitroEmissive;
              parts.push(part);
            }
            for (const ax of kit.axles) {
              const wheel = this.carAssets.wheels[ax.wheel];
              if (!wheel) continue;
              const steerV = ax.front ? car.steer * 0.95 : 0;
              for (const sx of [-1, 1]) {
                const wm = m4.mul(model, m4.compose(sx * ax.x, ax.y, ax.z, car.wheelSpin, steerV, 0));
                parts.push({ material: 'carTire', mesh: wheel.tire, matrix: wm });
                parts.push({ material: 'carRim', mesh: wheel.rim, matrix: wm });
                if (wheel.barrel) parts.push({ material: 'carBarrel', mesh: wheel.barrel, matrix: wm });
                if (wheel.disc) parts.push({ material: 'carDisc', mesh: wheel.disc, matrix: wm });
                if (wheel.caliper) parts.push({ material: 'carCaliper', mesh: wheel.caliper, matrix: wm });
                if (wheel.chrome) parts.push({ material: 'carChrome', mesh: wheel.chrome, matrix: wm });
              }
            }
          } else {
            // procedural fallback (used only if car-models.js failed to load)
            parts.push({ material: car.material, mesh: this.carBase.paint, matrix: model });
            parts.push({ material: 'carCarbon', mesh: this.carBase.carbon, matrix: model });
            parts.push({ material: 'carGlass', mesh: this.carBase.glass, matrix: model });
            parts.push({ material: 'carChrome', mesh: this.carBase.chrome, matrix: model });
            parts.push({ material: 'headlight', mesh: this.carBase.headlight, matrix: model });
            parts.push({
              material: 'taillight', mesh: this.carBase.taillight, matrix: model,
              emissive: brakeOn ? [10.5, 0.55, 0.24] : null
            });
            parts.push({ material: 'nitroGlow', mesh: this.carBase.nitro, matrix: model, emissive: nitroEmissive });
            for (const [wx, wy, wz, front] of this.wheelDefs) {
              const steerV = front ? car.steer * 0.95 : 0;
              const wm = m4.mul(model, m4.compose(wx, wy, wz, car.wheelSpin, steerV, 0));
              parts.push({ material: 'carTire', mesh: this.carBase.tire, matrix: wm });
              parts.push({ material: 'carRim', mesh: this.carBase.rim, matrix: wm });
            }
          }
          vehicles.push({ parts });
        }
      }

      // dynamic lights: player headlights + nitro glow + crash sparks light
      const dyn = [];
      if (state === 'playing') {
        const pf = [Math.sin(p.yaw), 0, Math.cos(p.yaw)];
        dyn.push({
          pos: [p.pos[0] + pf[0] * 3.0, p.groundY + 0.72, p.pos[2] + pf[2] * 3.0],
          color: [0.72, 0.82, 1.0], intensity: 9.0, radius: 15
        });
        if (p.nitroActive) {
          dyn.push({
            pos: [p.pos[0] - pf[0] * 2.5, p.groundY + 0.5, p.pos[2] - pf[2] * 2.5],
            color: [0.45, 0.85, 1.7], intensity: 7.0, radius: 7
          });
        }
      }

      const pointCount = this._buildRenderBuffers(camera);
      const frame = {
        camera,
        time: this.time,
        dynamicLights: dyn,
        vehicles,
        pointData: this.pointData,
        pointCount,
        lineData: null,
        lineCount: 0,
        quality: { fogSteps: this.quality.fogSteps, ssrSteps: this.quality.ssrSteps,
          giProbeBudget: this.quality.giProbes !== undefined ? this.quality.giProbes : 3,
          giGdfInterval: this.quality.giGdfInterval || 1 },
        exposure: 1.0,
        bloomStrength: 0.52,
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
        giStrength: this.giStrength
      };
      this.renderer.render(frame);
    }

    /* ============================================================
     * Debug helpers (used by automated tests)
     * ============================================================ */
    debugStart() {
      this.audio.init();
      this._beginRace();
    }
    debugAdvance(seconds, dt = 0.05) {
      const steps = Math.min(6000, Math.round(seconds / dt));
      this._timeOffset = (this._timeOffset || 0) + steps * dt;
      for (let i = 0; i < steps; i++) {
        this.time += dt;
        if (this.state === 'playing') this.update(dt);
        else if (this.state === 'menu' || this.state === 'finished') this._updateIdle(dt);
      }
      if (this.state === 'playing') this._updateHUD(true);
    }

    /* ============================================================
     * HUD & minimap
     * ============================================================ */
    _initMinimapArc() {
      const arc = this.el.rpmArc;
      if (!arc) return;
      try {
        const len = arc.getTotalLength();
        this._arcLen = len;
        arc.style.strokeDasharray = `${len}`;
        arc.style.strokeDashoffset = `${len}`;
      } catch (e) { this._arcLen = 0; }
    }

    _updateMinimap() {
      const cv = this.el.minimap;
      if (!cv) return;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      const W = cv.width, H = cv.height;
      ctx.clearRect(0, 0, W, H);
      const samples = this.track.samples;
      // world bounds [-108, 108] -> canvas with small padding
      const sc = (W - 16) / 220;
      const ox = W / 2, oy = H / 2;
      const mapX = (x) => ox + x * sc;
      const mapZ = (z) => oy + z * sc;
      // track ribbon outline
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < samples.length; i += 4) {
        const sm = samples[i];
        if (i === 0) ctx.moveTo(mapX(sm.x), mapZ(sm.z));
        else ctx.lineTo(mapX(sm.x), mapZ(sm.z));
      }
      ctx.closePath();
      ctx.strokeStyle = 'rgba(8, 12, 20, 0.85)'; ctx.lineWidth = 7.5; ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 196, 130, 0.65)'; ctx.lineWidth = 2.2; ctx.stroke();
      // start/finish tick
      const s0 = samples[0];
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(mapX(s0.x - s0.rx * 5), mapZ(s0.z - s0.rz * 5));
      ctx.lineTo(mapX(s0.x + s0.rx * 5), mapZ(s0.z + s0.rz * 5));
      ctx.stroke();
      // cars
      const colors = ['#ff8a3d', '#35d8e8', '#ff5048', '#ffd24a', '#b07cff'];
      for (const car of this.cars) {
        const x = mapX(car.pos[0]), y = mapZ(car.pos[2]);
        if (car.isPlayer) {
          ctx.beginPath(); ctx.arc(x, y, 5.2, 0, TAU);
          ctx.fillStyle = '#fff'; ctx.fill();
          ctx.beginPath(); ctx.arc(x, y, 3.6, 0, TAU);
          ctx.fillStyle = colors[car.colorIdx]; ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1; ctx.stroke();
        } else {
          ctx.beginPath(); ctx.arc(x, y, 3.2, 0, TAU);
          ctx.fillStyle = colors[car.colorIdx]; ctx.fill();
          ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.lineWidth = 1; ctx.stroke();
        }
      }
    }

    _updateHUD(force) {
      const el = this.el, p = this.player, T = this.track;
      // ranking (progress etc)
      this._updateRanking();
      const lapShown = p.finished ? TOTAL_LAPS : clamp(p.lapCount === 0 ? 1 : p.lapCount, 1, TOTAL_LAPS);
      const lapStr = `${lapShown}/${TOTAL_LAPS}`;
      if (force || el.lapVal._v !== lapStr) { el.lapVal._v = lapStr; el.lapVal.textContent = lapStr; }
      const posStr = `P${p.position}/${this.cars.length}`;
      if (force || el.posVal._v !== posStr) { el.posVal._v = posStr; el.posVal.textContent = posStr; el.posVal.dataset.pos = String(p.position); }
      const totStr = fmtTime(this.raceStarted && !p.finished ? this.raceTime : (p.finishTime || 0));
      if (force || el.timeVal._v !== totStr) { el.timeVal._v = totStr; el.timeVal.textContent = totStr; }
      const curLap = p.finished ? (p.lastLap || 0) : (p.lapCount >= 1 && this.raceStarted ? this.raceTime - p.lapStart : 0);
      const curStr = fmtTime(curLap);
      if (force || el.curLapVal._v !== curStr) { el.curLapVal._v = curStr; el.curLapVal.textContent = curStr; }
      const bestStr = fmtTime(p.bestLap);
      if (force || el.bestLapVal._v !== bestStr) { el.bestLapVal._v = bestStr; el.bestLapVal.textContent = bestStr; }

      const kmh = Math.round(Math.hypot(p.vx, p.vz) * 3.6);
      const kmhStr = String(kmh);
      if (force || el.speedVal._v !== kmhStr) { el.speedVal._v = kmhStr; el.speedVal.textContent = kmhStr; }
      const gi = this._gearOf(Math.hypot(p.vx, p.vz));
      const gearStr = this.raceStarted ? (p.speed < -0.5 ? 'R' : String(gi.gear)) : 'N';
      if (force || el.gearVal._v !== gearStr) { el.gearVal._v = gearStr; el.gearVal.textContent = gearStr; }
      if (this._arcLen) {
        const rpm = this.raceStarted ? gi.rpm : 0.12;
        el.rpmArc.style.strokeDashoffset = `${this._arcLen * (1 - rpm)}`;
        el.rpmArc.classList.toggle('redline', rpm > 0.9 || p.nitroActive);
      }
      const nit = Math.round(p.nitro);
      if (force || el.nitroFill._v !== nit) {
        el.nitroFill._v = nit;
        el.nitroFill.style.width = nit + '%';
        el.nitroFill.classList.toggle('low', nit < 22);
      }
      el.speedVal.classList.toggle('boost', !!p.nitroActive);

      // minimap every other frame
      this._mapTick = (this._mapTick || 0) + 1;
      if (force || (this._mapTick % 2 === 0)) this._updateMinimap();
    }
  }

  window.Game = Game;
})();
