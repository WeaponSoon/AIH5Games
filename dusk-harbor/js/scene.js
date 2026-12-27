/* Dusk Harbor — procedural harbour island city: terrain, roads, radial districts, buildings, plaza, props, GI models */
(function () {
  'use strict';
  const { vec3, m4, smoothstep, clamp, lerp, TAU } = window.M;
  const Geom = window.Geometry;
  const PI = Math.PI;

  /* Direction pointing TOWARD the low golden-hour sun (over the harbour, to the east) */
  const SUN_DIR = vec3.normalize([0.62, 0.17, 0.45]);
  const SUN_AZ = Math.atan2(SUN_DIR[2], SUN_DIR[0]);

  const CITY_R = 46.0;
  const BOUND_R = 44.6;
  const WATER_Y = -0.55;

  const SPOKE_COUNT = 5;
  const SPOKE_ANGLES = [];
  for (let k = 0; k < SPOKE_COUNT; k++) SPOKE_ANGLES.push(SUN_AZ + k * TAU / SPOKE_COUNT);

  const PLAZA_R = 6.15;
  const RING_R = 10.5, RING_W = 6.0;       // roundabout road 7.5 .. 13.5
  const OUTER_R = 41.1, OUTER_W = 5.2;     // perimeter road 38.5 .. 43.7
  const SPOKE_W = 8.2;
  const SPOKE_R0 = 11.3, SPOKE_R1 = 43.8;
  const ROWS = [
    { r: 18.7, dMin: 6.0, dMax: 7.0, hMin: 18, hMax: 36, tall: true },
    { r: 26.5, dMin: 6.6, dMax: 7.4, hMin: 14, hMax: 28, tall: false },
    { r: 34.0, dMin: 5.8, dMax: 6.2, hMin: 9, hMax: 19, tall: false }
  ];
  const HALF_WEDGE = PI / SPOKE_COUNT;
  const LANDMARK = {
    angle: SPOKE_ANGLES[0] + HALF_WEDGE, radius: 30.0, scale: 0.9,
    yaw: -(SPOKE_ANGLES[0] + HALF_WEDGE) - PI / 2
  };

  /* approximate palette for GI surface cache tiles */
  const GI_COLORS = {
    glass:    { color: [0.07, 0.11, 0.17], style: 1 },
    brick:    { color: [0.32, 0.14, 0.09], style: 0 },
    concrete: { color: [0.34, 0.33, 0.32], style: 0 },
    stone:    { color: [0.3, 0.31, 0.33], style: 0 },
    metal:    { color: [0.18, 0.2, 0.24], style: 1 }
  };

  /* ---------------- terrain ---------------- */
  function terrainHeight(x, z) {
    const r = Math.hypot(x, z);
    if (r <= CITY_R) return 0;
    return -smoothstep(CITY_R, CITY_R + 6.0, r) * 3.2;
  }

  function rng32(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function computeSunColor(dir) {
    const Re = 6371.0, Ra = 6471.0, Hr = 8.0, Hm = 1.2;
    const betaR = [5.8e-3, 13.5e-3, 33.1e-3];
    const betaM = 10.0e-3;
    const ro = [0, Re + 0.2, 0];
    const b = ro[1] * dir[1];
    const c = ro[1] * ro[1] - Ra * Ra;
    const tMax = -b + Math.sqrt(b * b - c);
    const N = 512, dt = tMax / N;
    let odR = 0, odM = 0;
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * dt;
      const px = dir[0] * t, py = ro[1] + dir[1] * t, pz = dir[2] * t;
      const h = Math.max(Math.hypot(px, py, pz) - Re, 0);
      odR += Math.exp(-h / Hr) * dt;
      odM += Math.exp(-h / Hm) * dt;
    }
    const out = [0, 0, 0];
    for (let k = 0; k < 3; k++) out[k] = Math.exp(-(betaR[k] * odR + betaM * odM * 1.1)) * 26.0;
    return out;
  }

  /* ---------------- materials ---------------- */
  const CITY_MATERIALS = {
    terrain:   { tex: 'concrete',   uvScale: [1 / 4.0, 1 / 4.0], baseColor: [0.72, 0.72, 0.75], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: false },
    sidewalk:  { tex: 'concrete',   uvScale: [1 / 2.4, 1 / 2.4], baseColor: [0.82, 0.81, 0.78], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: false },
    tarmac:    { tex: 'tarmac',     uvScale: [1 / 5.0, 1 / 5.0], baseColor: [0.75, 0.77, 0.85], metallic: 1, roughness: 0.86, emissive: [0, 0, 0], castShadow: false },
    roadPaint: { tex: null,         uvScale: [1, 1], baseColor: [0.62, 0.58, 0.46], metallic: 0, roughness: 0.72, emissive: [0, 0, 0], castShadow: false },
    water:     { tex: null,         uvScale: [1, 1], baseColor: [0.016, 0.024, 0.030], metallic: 0, roughness: 0.042, emissive: [0, 0, 0], castShadow: false },
    concrete:  { tex: 'concrete',   uvScale: [1 / 3.2, 1 / 3.2], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    concreteWarm: { tex: 'concrete', uvScale: [1 / 3.2, 1 / 3.2], baseColor: [1.06, 0.95, 0.82], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    brick:     { tex: 'brick',      uvScale: [1 / 2.6, 1 / 2.6], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    glass:     { tex: 'glass',      uvScale: [1 / 4.6, 1 / 4.6], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    metal:     { tex: 'metal',      uvScale: [1 / 2.4, 1 / 2.4], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    metalDark: { tex: 'metal',      uvScale: [1 / 1.8, 1 / 1.8], baseColor: [0.42, 0.44, 0.5], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    rust:      { tex: 'rust',       uvScale: [1 / 2.6, 1 / 2.6], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    paintTeal: { tex: 'paintTeal',  uvScale: [1 / 2.6, 1 / 2.6], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    rock:      { tex: 'rock',       uvScale: [1 / 3.0, 1 / 3.0], baseColor: [0.85, 0.85, 0.88], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: false },
    grass:     { tex: 'grass',      uvScale: [1 / 2.4, 1 / 2.4], baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: false },
    foliage:   { tex: null,         uvScale: [1, 1], baseColor: [0.055, 0.16, 0.065], metallic: 0, roughness: 0.82, emissive: [0, 0, 0], castShadow: true },
    palmTrunk: { tex: 'concrete',   uvScale: [1 / 1.3, 1 / 1.3], baseColor: [0.45, 0.33, 0.22], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    wood:      { tex: null,         uvScale: [1, 1], baseColor: [0.22, 0.11, 0.045], metallic: 0, roughness: 0.78, emissive: [0, 0, 0], castShadow: true },
    emissiveAmber: { tex: null, uvScale: [1, 1], baseColor: [0.12, 0.06, 0.02], metallic: 0, roughness: 0.35, emissive: [5.0, 2.0, 0.55], castShadow: false },
    emissiveCyan:  { tex: null, uvScale: [1, 1], baseColor: [0.02, 0.08, 0.1], metallic: 0, roughness: 0.3, emissive: [0.35, 2.2, 3.2], castShadow: false },
    emissivePink:  { tex: null, uvScale: [1, 1], baseColor: [0.1, 0.02, 0.07], metallic: 0, roughness: 0.35, emissive: [3.4, 0.45, 1.9], castShadow: false },
    emissiveWarm:  { tex: null, uvScale: [1, 1], baseColor: [0.1, 0.07, 0.04], metallic: 0, roughness: 0.4, emissive: [1.6, 0.75, 0.28], castShadow: false },
    emissiveRed:   { tex: null, uvScale: [1, 1], baseColor: [0.1, 0.02, 0.01], metallic: 0, roughness: 0.35, emissive: [5.5, 0.45, 0.2], castShadow: false },
    windowWarm:    { tex: null, uvScale: [1, 1], baseColor: [0.06, 0.05, 0.04], metallic: 0, roughness: 0.35, emissive: [0.95, 0.5, 0.22], castShadow: false },
    windowCool:    { tex: null, uvScale: [1, 1], baseColor: [0.03, 0.05, 0.06], metallic: 0, roughness: 0.3, emissive: [0.35, 0.75, 0.95], castShadow: false },
    // vehicles (Blender meshes)
    // car paint uses flat linear albedo (texture null) for crisp automotive colours
    carRed:    { tex: null, uvScale: [1, 1], baseColor: [0.46, 0.032, 0.028], metallic: 0.72, roughness: 0.40, emissive: [0, 0, 0], castShadow: true },
    carBlue:   { tex: null, uvScale: [1, 1], baseColor: [0.035, 0.09, 0.34], metallic: 0.72, roughness: 0.40, emissive: [0, 0, 0], castShadow: true },
    carWhite:  { tex: null, uvScale: [1, 1], baseColor: [0.54, 0.55, 0.58], metallic: 0.5, roughness: 0.42, emissive: [0, 0, 0], castShadow: true },
    carYellow: { tex: null, uvScale: [1, 1], baseColor: [0.58, 0.42, 0.035], metallic: 0.55, roughness: 0.42, emissive: [0, 0, 0], castShadow: true },
    carTeal:   { tex: null, uvScale: [1, 1], baseColor: [0.035, 0.3, 0.31], metallic: 0.7, roughness: 0.40, emissive: [0, 0, 0], castShadow: true },
    carBlack:  { tex: null, uvScale: [1, 1], baseColor: [0.022, 0.023, 0.027], metallic: 0.8, roughness: 0.36, emissive: [0, 0, 0], castShadow: true },
    carSilver: { tex: null, uvScale: [1, 1], baseColor: [0.34, 0.36, 0.39], metallic: 0.85, roughness: 0.36, emissive: [0, 0, 0], castShadow: true },
    carOrange: { tex: null, uvScale: [1, 1], baseColor: [0.55, 0.18, 0.03], metallic: 0.7, roughness: 0.40, emissive: [0, 0, 0], castShadow: true },
    carGlass:  { tex: null,      uvScale: [1, 1], baseColor: [0.07, 0.095, 0.14], metallic: 0.85, roughness: 0.06, emissive: [0, 0, 0], castShadow: true },
    polymer:   { tex: null,      uvScale: [1, 1], baseColor: [0.032, 0.034, 0.038], metallic: 0.05, roughness: 0.62, emissive: [0, 0, 0], castShadow: true },
    tire:      { tex: null,      uvScale: [1, 1], baseColor: [0.016, 0.017, 0.019], metallic: 0.0, roughness: 0.86, emissive: [0, 0, 0], castShadow: true },
    brakeDisc: { tex: null,      uvScale: [1, 1], baseColor: [0.12, 0.12, 0.13], metallic: 0.85, roughness: 0.45, emissive: [0, 0, 0], castShadow: true },
    chrome:    { tex: null,      uvScale: [1, 1], baseColor: [0.62, 0.64, 0.68], metallic: 1, roughness: 0.22, emissive: [0, 0, 0], castShadow: true },
    rimAlloy:  { tex: null,      uvScale: [1, 1], baseColor: [0.52, 0.54, 0.58], metallic: 0.96, roughness: 0.22, emissive: [0, 0, 0], castShadow: true },
    rimBronze: { tex: null,      uvScale: [1, 1], baseColor: [0.46, 0.29, 0.11], metallic: 1, roughness: 0.26, emissive: [0, 0, 0], castShadow: true },
    lightsFront: { tex: null, uvScale: [1, 1], baseColor: [0.42, 0.41, 0.36], metallic: 0, roughness: 0.2, emissive: [1.55, 1.32, 0.85], castShadow: false },
    taxiSign:  { tex: null, uvScale: [1, 1], baseColor: [0.3, 0.24, 0.05], metallic: 0, roughness: 0.4, emissive: [3.4, 2.3, 0.5], castShadow: false },
    // characters & drones
    skin:      { tex: null, uvScale: [1, 1], baseColor: [0.37, 0.23, 0.16], metallic: 0, roughness: 0.62, emissive: [0, 0, 0], castShadow: true },
    skinLight: { tex: null, uvScale: [1, 1], baseColor: [0.47, 0.32, 0.23], metallic: 0, roughness: 0.60, emissive: [0, 0, 0], castShadow: true },
    skinDark:  { tex: null, uvScale: [1, 1], baseColor: [0.18, 0.105, 0.068], metallic: 0, roughness: 0.62, emissive: [0, 0, 0], castShadow: true },
    hair:      { tex: null, uvScale: [1, 1], baseColor: [0.025, 0.018, 0.014], metallic: 0, roughness: 0.62, emissive: [0, 0, 0], castShadow: true },
    hairBrown: { tex: null, uvScale: [1, 1], baseColor: [0.10, 0.052, 0.025], metallic: 0, roughness: 0.62, emissive: [0, 0, 0], castShadow: true },
    hairGrey:  { tex: null, uvScale: [1, 1], baseColor: [0.17, 0.165, 0.16], metallic: 0, roughness: 0.64, emissive: [0, 0, 0], castShadow: true },
    shirt:     { tex: null, uvScale: [1, 1], baseColor: [0.15, 0.15, 0.16], metallic: 0, roughness: 0.80, emissive: [0, 0, 0], castShadow: true },
    eyeWhite:  { tex: null, uvScale: [1, 1], baseColor: [0.38, 0.36, 0.33], metallic: 0, roughness: 0.42, emissive: [0, 0, 0], castShadow: false },
    lip:       { tex: null, uvScale: [1, 1], baseColor: [0.23, 0.10, 0.085], metallic: 0, roughness: 0.55, emissive: [0, 0, 0], castShadow: false },
    jacket:    { tex: null, uvScale: [1, 1], baseColor: [0.065, 0.09, 0.16], metallic: 0, roughness: 0.72, emissive: [0, 0, 0], castShadow: true },
    jacketRed: { tex: null, uvScale: [1, 1], baseColor: [0.32, 0.05, 0.035], metallic: 0, roughness: 0.72, emissive: [0, 0, 0], castShadow: true },
    jacketGreen: { tex: null, uvScale: [1, 1], baseColor: [0.055, 0.2, 0.11], metallic: 0, roughness: 0.72, emissive: [0, 0, 0], castShadow: true },
    jacketTan: { tex: null, uvScale: [1, 1], baseColor: [0.34, 0.22, 0.11], metallic: 0, roughness: 0.72, emissive: [0, 0, 0], castShadow: true },
    jacketPink: { tex: null, uvScale: [1, 1], baseColor: [0.38, 0.1, 0.22], metallic: 0, roughness: 0.72, emissive: [0, 0, 0], castShadow: true },
    pantsLight: { tex: null, uvScale: [1, 1], baseColor: [0.11, 0.12, 0.14], metallic: 0, roughness: 0.75, emissive: [0, 0, 0], castShadow: true },
    pants:     { tex: null, uvScale: [1, 1], baseColor: [0.035, 0.045, 0.075], metallic: 0, roughness: 0.75, emissive: [0, 0, 0], castShadow: true },
    shoes:     { tex: null, uvScale: [1, 1], baseColor: [0.035, 0.03, 0.028], metallic: 0, roughness: 0.6, emissive: [0, 0, 0], castShadow: true },
    gunmetal:  { tex: 'gunmetal', uvScale: [1 / 0.32, 1 / 0.32], baseColor: [1.5, 1.6, 1.8], metallic: 0.88, roughness: 1.35, emissive: [0, 0, 0], castShadow: true },
    robotMetal: { tex: 'metal', uvScale: [1 / 1.1, 1 / 1.1], baseColor: [2.2, 2.35, 2.6], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    robotEmissive: { tex: null, uvScale: [1, 1], baseColor: [0.15, 0.02, 0.01], metallic: 0, roughness: 0.3, emissive: [6.5, 0.95, 0.25], castShadow: false }
  };

  /* ---------------- helpers ---------------- */
  function yawFromDir(fx, fz) { return Math.atan2(fx, fz); }

  function buildTerrainMesh(gl) {
    const size = 56, seg = 112, m = Geom.emptyMesh(), step = (size * 2) / seg, e = 0.4;
    for (let j = 0; j <= seg; j++) {
      const z = -size + j * step;
      for (let i = 0; i <= seg; i++) {
        const x = -size + i * step;
        const y = terrainHeight(x, z);
        m.positions.push(x, y, z);
        m.normals.push(0, 1, 0);
        m.uvs.push(x, z);
        m.tangents.push(1, 0, 0, -1);
      }
    }
    const cols = seg + 1;
    for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
      const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
      m.indices.push(a, c, b, b, c, d);
    }
    return Geom.uploadMeshArrays(gl, m);
  }

  function buildWaterMesh(gl) {
    const m = Geom.emptyMesh();
    const ext = 240, y = WATER_Y;
    const P = [[-ext, y, -ext], [ext, y, -ext], [ext, y, ext], [-ext, y, ext]];
    for (const p of P) {
      m.positions.push(p[0], p[1], p[2]);
      m.normals.push(0, 1, 0);
      m.uvs.push(p[0] * 0.05, p[2] * 0.05);
      m.tangents.push(1, 0, 0, -1);
    }
    // upward facing
    m.indices.push(0, 3, 2, 0, 2, 1);
    return Geom.uploadMeshArrays(gl, m);
  }

  /* ---------------- build ---------------- */
  function build(gl) {
    const colliders = { obbs: [], cylinders: [] };
    const giModels = [];
    const builders = {};
    const specials = [];
    const lampLights = [];
    const signs = [];
    const buildingsInfo = [];

    const builder = (mat) => builders[mat] || (builders[mat] = new Geom.Builder());
    const rand = rng32(20261227);
    const rr = (a, b) => a + (b - a) * rand();
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];

    // local frame: translate (x, y, z) and rotate around Y by yaw
    function frame(x, y, z, yaw) {
      return { x, y, z, yaw, M: m4.compose(x, y, z, 0, yaw, 0) };
    }
    function addLocalBox(F, mat, lx, ly, lz, w, h, d, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0);
      const world = m4.mul(F.M, local);
      builder(mat).add(Geom.box(w, h, d), world, { uvScale: opts.uvScale });
      if (opts.collider) {
        const c = m4.transformPoint(F.M, [lx, ly, lz]);
        colliders.obbs.push({
          type: 'obb', cx: c[0], cy: c[1], cz: c[2],
          hx: w / 2, hy: h / 2, hz: d / 2, yaw: F.yaw + (opts.ry || 0)
        });
      }
    }
    function addLocalCyl(F, mat, lx, ly, lz, rTop, rBot, h, seg = 14, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0);
      const world = m4.mul(F.M, local);
      builder(mat).add(Geom.cylinder(rTop, rBot, h, seg, opts.caps !== false), world);
      if (opts.collider) {
        const c = m4.transformPoint(F.M, [lx, ly, lz]);
        colliders.cylinders.push({
          type: 'circle', cx: c[0], cy: c[1], cz: c[2],
          r: Math.max(rTop, rBot), hy: h / 2
        });
      }
    }
    function addLocalSphere(F, mat, lx, ly, lz, r, sx = 1, sy = 1, sz = 1, ws = 14, hs = 9) {
      const local = m4.compose(lx, ly, lz, 0, 0, 0, sx, sy, sz);
      builder(mat).add(Geom.sphere(r, ws, hs), m4.mul(F.M, local));
    }
    function addGI(shape, cx, cy, cz, hx, hy, hz, yaw, pal, opts = {}) {
      giModels.push({
        shape, cx, cy, cz, hx, hy, hz, yaw,
        color: opts.color || pal.color, style: opts.style !== undefined ? opts.style : pal.style,
        emissive: opts.emissive || null, emissiveIntensity: opts.emissiveIntensity || 0
      });
    }

    /* ================= 1. Terrain + water + far islands ================= */
    const terrainMesh = buildTerrainMesh(gl);
    specials.push({ material: 'terrain', mesh: terrainMesh, castShadow: false });
    const waterMesh = buildWaterMesh(gl);
    specials.push({ material: 'water', mesh: waterMesh, castShadow: false });

    // distant rocky islets / headlands for the horizon silhouette
    const isletDefs = [
      [125, 25, 30, 16, 13], [150, -25, 42, 22, 17], [112, -68, 30, 17, 12],
      [24, 132, 38, 20, 16], [-60, 135, 34, 22, 14], [-135, 60, 44, 26, 18],
      [-150, -60, 34, 20, 13], [-40, -128, 30, 16, 11], [70, -140, 25, 13, 10]
    ];
    isletDefs.forEach(([x, z, sx, sy, sz], i) => {
      const prim = Geom.rock(20 + i, 2, 0.32);
      builder('rock').add(prim, m4.compose(x, WATER_Y + sy * 0.35, z, 0, i * 1.7, 0, sx, sy, sz));
    });

    /* ================= 2. Roads: ribbons + lane markings ================= */
    function ribbonRibbon(mat, pts, width, y) {
      const b = builder(mat);
      const m = Geom.emptyMesh();
      let along = 0;
      for (let i = 0; i < pts.length; i++) {
        const cur = pts[i];
        const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
        let dx = next[0] - prev[0], dz = next[1] - prev[1];
        const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
        const lx = -dz, lz = dx;
        const hw = width / 2;
        if (i > 0) along += Math.hypot(cur[0] - pts[i - 1][0], cur[1] - pts[i - 1][1]);
        const addV = (px, pz, u) => {
          m.positions.push(px, y, pz); m.normals.push(0, 1, 0); m.uvs.push(u, along);
          m.tangents.push(dz, 0, -dx, -1);
        };
        addV(cur[0] + lx * hw, cur[1] + lz * hw, 0);
        addV(cur[0] - lx * hw, cur[1] - lz * hw, width);
        if (i < pts.length - 1) {
          const a = i * 2;
          m.indices.push(a, a + 2, a + 3, a, a + 3, a + 1);
        }
      }
      b.add(m, null, { uvScale: [1 / 5.0, 1 / 5.0] });
    }
    // NOTE: points uv already in metres; ribbon builder uses uvScale override? apply uvScale in add opts; ensure texture scale ~5m
    function roadRing(radius, width, segs) {
      const pts = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * TAU;
        pts.push([Math.cos(a) * radius, Math.sin(a) * radius]);
      }
      ribbonRibbon('tarmac', pts, width, 0.022);
    }
    roadRing(RING_R, RING_W, 72);
    roadRing(OUTER_R, OUTER_W, 120);
    for (const a of SPOKE_ANGLES) {
      const c = Math.cos(a), s = Math.sin(a);
      const pts = [];
      for (let i = 0; i <= 4; i++) {
        const r = lerp(SPOKE_R0, SPOKE_R1, i / 4);
        pts.push([c * r, s * r]);
      }
      ribbonRibbon('tarmac', pts, SPOKE_W, 0.023);
    }
    // roundabout spoke aprons / plaza connection ring
    roadRing(PLAZA_R + 0.55, 1.1, 48);

    // lane markings (thin boxes)
    const paint = (x, z, yaw, len, widthStrip = 0.14) => {
      const F = frame(x, 0.045, z, yaw);
      addLocalBox(F, 'roadPaint', 0, 0, 0, widthStrip, 0.028, len);
    };
    for (const a of SPOKE_ANGLES) {
      const c = Math.cos(a), s = Math.sin(a);
      const yaw = Math.PI / 2 - a; // local Z along outward radial
      for (let r = 15.2; r < 37.6; r += 5.0) {
        // skip where the ring road / outer road crosses
        if (Math.abs(r - RING_R) < RING_W / 2 + 0.6 || Math.abs(r - OUTER_R) < OUTER_W / 2 + 0.6) continue;
        paint(c * r, s * r, yaw, 2.4);
      }
      // stop line before roundabout
      const F = frame(c * 15.4, 0.045, s * 15.4, yaw + PI / 2);
      addLocalBox(F, 'roadPaint', 0, 0, 0, 7.2, 0.028, 0.34);
    }
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * TAU;
      paint(Math.cos(a) * RING_R, Math.sin(a) * RING_R, -a, 2.0);
    }
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * TAU;
      paint(Math.cos(a) * OUTER_R, Math.sin(a) * OUTER_R, -a, 2.2);
    }
    // edge lines on outer road
    for (const rr2 of [OUTER_R - OUTER_W / 2 + 0.35, OUTER_R + OUTER_W / 2 - 0.35]) {
      const N = 90;
      for (let i = 0; i < N; i++) {
        const a = (i / N) * TAU;
        const F = frame(Math.cos(a) * rr2, 0.045, Math.sin(a) * rr2, -a);
        addLocalBox(F, 'roadPaint', 0, 0, 0, 0.1, 0.026, rr2 * TAU / N * 0.94);
      }
    }
    // crosswalks at each spoke crossing the outer road
    for (const a of SPOKE_ANGLES) {
      const c = Math.cos(a), s = Math.sin(a);
      for (let k = -3; k <= 3; k++) {
        const off = k * 1.05;
        const px = c * (OUTER_R - 3.5) + (-s) * off, pz = s * (OUTER_R - 3.5) + c * off;
        const F = frame(px, 0.05, pz, Math.PI / 2 - a);
        addLocalBox(F, 'roadPaint', 0, 0, 0, 0.5, 0.028, 2.6);
      }
    }

    /* ================= 3. Plaza (park + fountain) ================= */
    {
      // grass disc
      addLocalCyl(frame(0, 0, 0, 0), 'grass', 0, 0.055, 0, PLAZA_R, PLAZA_R, 0.11, 48);
      // low stone border ring
      const N = 40;
      for (let i = 0; i < N; i++) {
        const a = (i / N) * TAU;
        const F = frame(Math.cos(a) * (PLAZA_R + 0.2), 0.11, Math.sin(a) * (PLAZA_R + 0.2), -a);
        addLocalBox(F, 'concreteWarm', 0, 0.05, 0, 0.28, 0.24, 1.02);
      }
      // fountain basin
      addLocalCyl(frame(0, 0, 0, 0), 'concreteWarm', 0, 0.3, 0, 2.6, 2.85, 0.62, 28);
      addLocalCyl(frame(0, 0, 0, 0), 'water', 0, 0.58, 0, 2.35, 2.35, 0.08, 28);
      addLocalCyl(frame(0, 0, 0, 0), 'concreteWarm', 0, 1.05, 0, 0.75, 1.0, 1.6, 16);
      addLocalCyl(frame(0, 0, 0, 0), 'metalDark', 0, 2.1, 0, 0.42, 0.56, 0.5, 14);
      addLocalSphere(frame(0, 0, 0, 0), 'metalDark', 0, 2.75, 0, 0.62, 1, 1.18, 1, 18, 12);
      addLocalCyl(frame(0, 0, 0, 0), 'emissiveCyan', 0, 3.42, 0, 0.05, 0.16, 0.55, 10);
      // water jets as tiny glowing droplets
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * TAU;
        addLocalSphere(frame(0, 0, 0, 0), 'emissiveCyan', Math.cos(a) * 1.0, 1.0 + 0.35 * (i % 2), Math.sin(a) * 1.0, 0.05, 1, 1, 1, 6, 4);
      }
      colliders.cylinders.push({ type: 'circle', cx: 0, cy: 0.32, cz: 0, r: 2.9, hy: 0.62 });
      addGI('cylinder', 0, 0.55, 0, 2.85, 0.6, 2.85, 0, GI_COLORS.stone);

      // benches around plaza
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * TAU + 0.3;
        const F = frame(Math.cos(a) * 4.45, 0.11, Math.sin(a) * 4.45, -a + PI / 2);
        // local X tangent, local Z inward
        addLocalBox(F, 'wood', 0, 0.42, 0, 1.8, 0.09, 0.5);
        addLocalBox(F, 'wood', 0, 0.72, 0.23, 1.8, 0.42, 0.08);
        addLocalBox(F, 'metalDark', -0.75, 0.22, 0, 0.1, 0.44, 0.5);
        addLocalBox(F, 'metalDark', 0.75, 0.22, 0, 0.1, 0.44, 0.5);
      }
      // palm trees on plaza
      [[4.9, 0.5], [5.1, 2.2], [5.0, 3.8], [4.8, 5.2], [-5.2, 1.4], [-5.0, 3.6]].forEach(([r, a]) => addPalm(r * Math.cos(a), r * Math.sin(a), 0.11, 4.6 + (a % 1.2), true));
    }

    /* ================= 4. Street lamps, palms, promenade railing, sea wall ================= */
    function addLamp(x, z, yaw, color = [1.0, 0.62, 0.28], intensity = 11) {
      const F = frame(x, 0, z, yaw);
      addLocalCyl(F, 'metalDark', 0, 3.1, 0, 0.075, 0.12, 6.2, 8);
      addLocalCyl(F, 'metalDark', 0, 0.28, 0, 0.24, 0.3, 0.56, 10);
      addLocalBox(F, 'metalDark', 0, 6.15, -0.65, 0.08, 0.08, 1.4, { rx: 0 });
      addLocalBox(F, 'metalDark', 0, 6.02, -1.32, 0.34, 0.14, 0.62);
      addLocalBox(F, 'emissiveWarm', 0, 5.94, -1.32, 0.24, 0.05, 0.48);
      colliders.cylinders.push({ type: 'circle', cx: x, cy: 3.1, cz: z, r: 0.2, hy: 3.1 });
      const wp = m4.transformPoint(F.M, [0, 5.9, -1.32]);
      lampLights.push({ pos: wp, color, intensity, radius: 12 });
    }
    function addPalm(x, z, baseY, height, collide, lean = (rand() - 0.5) * 0.45, worldYaw = rand() * TAU) {
      const F = frame(x, baseY, z, worldYaw);
      // curved trunk from stacked tilted cylinder segments
      let ox = 0, oy = 0, tilt = 0;
      const segs = 4, segH = height / segs;
      for (let i = 0; i < segs; i++) {
        const rB = lerp(0.2, 0.105, i / segs), rT = lerp(0.2, 0.105, (i + 1) / segs);
        const m = m4.compose(ox, oy + segH / 2, 0, 0, 0, lean * (i + 0.5) / segs);
        builder('palmTrunk').add(Geom.cylinder(rT, rB, segH, 8), m4.mul(F.M, m));
        ox += Math.sin(lean * (i + 1) / segs) * segH;
        oy += Math.cos(lean * (i + 1) / segs) * segH;
      }
      // fronds
      const fronds = 8;
      for (let i = 0; i < fronds; i++) {
        const a = (i / fronds) * TAU + 0.3;
        const droop = -0.35 - (i % 3) * 0.14;
        const mBase = m4.compose(ox, oy, 0, 0, a, 0);
        const mLeaf = m4.compose(1.35, 0, 0, 0, 0, droop);
        const prim = Geom.box(2.7, 0.055, 0.5);
        builder('foliage').add(prim, m4.mul(F.M, m4.mul(mBase, mLeaf)));
      }
      addLocalSphere(F, 'palmTrunk', ox, oy + 0.08, 0, 0.24, 1, 1, 1, 8, 6);
      if (collide) colliders.cylinders.push({ type: 'circle', cx: x, cy: baseY + height / 2, cz: z, r: 0.27, hy: height / 2 });
    }

    // lamps along radial avenues
    for (let k = 0; k < SPOKE_COUNT; k++) {
      const a = SPOKE_ANGLES[k];
      const c = Math.cos(a), s = Math.sin(a);
      for (let r = 19; r <= 35; r += 8) {
        for (const side of [-1, 1]) {
          if ((Math.round(r) + side + k) % 2 === 0) continue; // sparse but both sides varied
          const lat = (SPOKE_W / 2 + 1.35) * side;
          const px = c * r - s * lat, pz = s * r + c * lat;
          // yaw so local -Z (lamp arm side) points toward the road
          const yaw = Math.atan2(side * s, -side * c) + PI;
          addLamp(px, pz, yaw);
        }
      }
    }
    // promenade lamps
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU + 0.2;
      addLamp(Math.cos(a) * 45.15, Math.sin(a) * 45.15, -a + PI, [1.0, 0.64, 0.3], 10);
    }
    // promenade palms (decorative, behind boundary)
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU + 0.42;
      addPalm(Math.cos(a) * 44.25, Math.sin(a) * 44.25, 0, 5.2 + (i % 3) * 0.7, false);
    }
    // railing along the promenade edge
    for (let i = 0; i < 84; i++) {
      const a = (i / 84) * TAU;
      const px = Math.cos(a) * 45.72, pz = Math.sin(a) * 45.72;
      const F = frame(px, 0, pz, -a);
      addLocalBox(F, 'metalDark', 0, 0.55, 0, 0.06, 0.9, 0.06);
      if (i % 2 === 0) {
        addLocalBox(F, 'metalDark', 0, 0.94, 0, 0.05, 0.05, 3.42);
        addLocalBox(F, 'metalDark', 0, 0.55, 0, 0.04, 0.04, 3.42);
      }
    }
    // stone sea wall ring
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * TAU + 0.02;
      const F = frame(Math.cos(a) * 46.15, 0, Math.sin(a) * 46.15, -a);
      addLocalBox(F, 'concrete', 0, -0.1, 0, 1.15, 2.2, 4.62);
      addLocalBox(F, 'concreteWarm', 0, 1.06, 0, 1.38, 0.18, 4.54);
    }

    /* ================= 5. Buildings in five radial wedge districts ================= */
    const styleSeq = ['glass', 'brick', 'concrete'];
    const paintBrick = ['brick', 'brick', 'concreteWarm', 'brick'];
    const neonMats = ['emissivePink', 'emissiveCyan', 'emissiveAmber', 'emissivePink'];

    function addWindows(F, w, d, h, y0, floorH, cols, modeMat) {
      // windows on all 4 facades
      for (let fy = y0 + floorH * 0.55; fy < h - 1.2; fy += floorH) {
        const wc = Math.max(1, Math.round(w / 1.85));
        for (let i = 0; i < wc; i++) {
          const lx = (i - (wc - 1) / 2) * (w / wc);
          const r = rand();
          const mat = r < 0.38 ? (r < 0.22 ? 'windowWarm' : 'windowCool') : modeMat;
          const ww = Math.min(1.35, (w / wc) * 0.62);
          addLocalBox(F, mat, lx, fy, d / 2 + 0.035, ww, 1.45, 0.07);
          addLocalBox(F, mat, lx, fy, -d / 2 - 0.035, ww, 1.45, 0.07);
        }
        const dc = Math.max(1, Math.round(d / 2.1));
        for (let i = 0; i < dc; i++) {
          const lz = (i - (dc - 1) / 2) * (d / dc);
          const r = rand();
          const mat = r < 0.32 ? (r < 0.17 ? 'windowWarm' : 'windowCool') : modeMat;
          const ww = Math.min(1.3, (d / dc) * 0.58);
          addLocalBox(F, mat, w / 2 + 0.035, fy, lz, 0.07, 1.45, ww);
          addLocalBox(F, mat, -w / 2 - 0.035, fy, lz, 0.07, 1.45, ww);
        }
      }
    }

    function makeBuilding(spec) {
      // spec: x,z,yaw,w,d,h,style,row,seed
      const { x, z, yaw, w, d, h, style } = spec;
      const F = frame(x, 0, z, yaw);
      // raised sidewalk plinth
      addLocalBox(F, 'sidewalk', 0, 0.075, 0, w + 2.2, 0.15, d + 2.2);
      // main collider (full height)
      colliders.obbs.push({ type: 'obb', cx: x, cy: h / 2, cz: z, hx: w / 2, hy: h / 2, hz: d / 2, yaw });
      // GI proxy model
      const pal = GI_COLORS[style] || GI_COLORS.concrete;
      addGI('box', x, h / 2, z, w / 2, h / 2, d / 2, yaw, pal);

      const signMat = pick(neonMats);
      if (style === 'glass') {
        const podH = 4.4;
        addLocalBox(F, 'concrete', 0, podH / 2, 0, w + 0.5, podH, d + 0.5);
        addLocalBox(F, 'glass', 0, podH + 0.15, 0, w * 0.9, 0.3, d * 0.9);
        const t1H = (h - podH) * 0.64;
        const w1 = w * 0.84, d1 = d * 0.84;
        addLocalBox(F, 'glass', 0, podH + t1H / 2, 0, w1, t1H, d1);
        // spandrel bands
        const floors = Math.max(2, Math.floor(t1H / 4.2));
        for (let i = 1; i < floors; i++) {
          const ly = podH + i * (t1H / floors);
          addLocalBox(F, 'metalDark', 0, ly, 0, w1 + 0.12, 0.13, d1 + 0.12);
        }
        // corner fins
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          addLocalBox(F, 'metalDark', sx * (w1 / 2 + 0.04), podH + t1H / 2, sz * (d1 / 2 + 0.04), 0.26, t1H, 0.26);
        }
        const top1 = podH + t1H;
        addLocalBox(F, 'metal', 0, top1 + 0.18, 0, w1 + 0.45, 0.4, d1 + 0.45);
        addLocalBox(F, signMat, 0, top1 + 0.45, 0, w1 * 0.86, 0.11, 0.12);
        const t2H = (h - top1) * 0.66 - 0.4;
        const w2 = w * 0.66, d2 = d * 0.66;
        if (t2H > 1.2) {
          addLocalBox(F, 'glass', 0, top1 + 0.4 + t2H / 2, 0, w2, t2H, d2);
          addLocalBox(F, 'metalDark', 0, top1 + 0.4 + t2H * 0.5, 0, w2 + 0.1, 0.12, d2 + 0.1);
          for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
            addLocalBox(F, 'metalDark', sx * (w2 / 2 + 0.04), top1 + 0.4 + t2H / 2, sz * (d2 / 2 + 0.04), 0.2, t2H, 0.2);
          }
        }
        const top2 = top1 + 0.4 + Math.max(t2H, 0);
        addLocalBox(F, 'metal', 0, top2 + 0.16, 0, w2 + 0.5, 0.36, d2 + 0.5);
        // crown + antenna + rooftop plant
        const t3H = Math.max(1.2, h - top2 - 0.4);
        addLocalBox(F, 'glass', 0, top2 + 0.34 + t3H * 0.5, 0, w2 * 0.62, t3H, d2 * 0.62);
        addLocalBox(F, 'metalDark', 0, top2 + 0.34 + t3H + 0.14, 0, w2 * 0.66 + 0.3, 0.28, d2 * 0.66 + 0.3);
        addLocalBox(F, 'metalDark', w2 * 0.18, top2 + 0.5, -d2 * 0.16, 1.4, 1.0, 1.6);
        addLocalCyl(F, 'metalDark', -w2 * 0.2, top2 + t3H + 3.0, d2 * 0.12, 0.035, 0.07, 5.6, 6);
        addLocalSphere(F, 'emissiveRed', -w2 * 0.2, top2 + t3H + 5.85, d2 * 0.12, 0.1, 1, 1, 1, 6, 4);
        // ground-floor storefront glazing & sign
        addLocalBox(F, 'windowWarm', 0, 1.45, d / 2 + 0.29, w * 0.7, 2.1, 0.08);
        addLocalBox(F, signMat, 0, 3.35, d / 2 + 0.34, w * 0.62, 0.22, 0.12);
        // vertical blade sign on corner
        if (rand() < 0.6) {
          addLocalBox(F, signMat, w / 2 - 0.4, podH + 2.4, d / 2 + 0.32, 0.34, 2.6, 0.14);
        }
        signs.push({ pos: m4.transformPoint(F.M, [0, 3.5, d / 2 + 0.5]), color: signMat === 'emissivePink' ? [1.0, 0.22, 0.7] : signMat === 'emissiveCyan' ? [0.22, 0.75, 1.0] : [1.0, 0.55, 0.2], intensity: 10, radius: 13 });
      } else if (style === 'brick') {
        const matBrick = pick(paintBrick);
        const baseH = 3.6;
        addLocalBox(F, 'concrete', 0, baseH / 2, 0, w + 0.35, baseH, d + 0.35);
        addLocalBox(F, matBrick, 0, baseH + (h - baseH) / 2, 0, w, h - baseH, d);
        // cornice + parapet
        addLocalBox(F, 'concrete', 0, h + 0.18, 0, w + 0.65, 0.36, d + 0.65);
        const pH = 0.75;
        addLocalBox(F, 'brick', 0, h + 0.36 + pH / 2, d / 2 - 0.16, w, pH, 0.3);
        addLocalBox(F, 'brick', 0, h + 0.36 + pH / 2, -d / 2 + 0.16, w, pH, 0.3);
        addLocalBox(F, 'brick', w / 2 - 0.16, h + 0.36 + pH / 2, 0, 0.3, pH, d);
        addLocalBox(F, 'brick', -w / 2 + 0.16, h + 0.36 + pH / 2, 0, 0.3, pH, d);
        addWindows(F, w, d, h, baseH, 3.1, 2, 'glass');
        // storefront
        addLocalBox(F, 'windowWarm', 0, 1.55, d / 2 + 0.19, w * 0.72, 2.2, 0.08);
        addLocalBox(F, 'metalDark', 0, 3.05, d / 2 + 0.42, w * 0.78, 0.14, 0.9);
        addLocalBox(F, signMat, 0, 3.4, d / 2 + 0.24, w * 0.55, 0.24, 0.1);
        // fire escape on front
        if (rand() < 0.55) {
          for (let fy = baseH + 1.5; fy < h - 1.0; fy += 6.2) {
            addLocalBox(F, 'metalDark', -w * 0.22, fy, d / 2 + 0.5, w * 0.36, 0.08, 1.1);
            addLocalBox(F, 'metalDark', -w * 0.22, fy + 0.42, d / 2 + 1.04, w * 0.36, 0.06, 0.05);
            addLocalBox(F, 'metalDark', -w * 0.4, fy + 0.22, d / 2 + 1.04, 0.06, 0.48, 0.05);
            addLocalBox(F, 'metalDark', -w * 0.04, fy + 0.22, d / 2 + 1.04, 0.06, 0.48, 0.05);
          }
        }
        // rooftop: water tank or AC units
        if (h > 13 && rand() < 0.6) {
          const tx = rr(-w * 0.2, w * 0.2), tz = rr(-d * 0.15, d * 0.15);
          for (const sx of [-0.7, 0.7]) for (const sz of [-0.7, 0.7]) {
            addLocalBox(F, 'metalDark', tx + sx, h + 1.0, tz + sz, 0.12, 1.4, 0.12);
          }
          addLocalCyl(F, 'rust', tx, h + 2.65, tz, 1.05, 1.05, 2.2, 12);
          addLocalCyl(F, 'metalDark', tx, h + 3.82, tz, 0.15, 1.15, 0.24, 12);
        } else {
          addLocalBox(F, 'metal', rr(-w * 0.18, w * 0.18), h + 0.95, rr(-d * 0.15, d * 0.15), 1.7, 1.1, 1.5);
          addLocalBox(F, 'metalDark', rr(-w * 0.2, w * 0.2), h + 0.85, rr(-d * 0.1, d * 0.1), 1.1, 0.9, 1.1);
        }
        // vertical neon sign
        if (rand() < 0.55) {
          addLocalBox(F, signMat, w / 2 - 0.35, baseH + 3.4, d / 2 + 0.3, 0.34, 3.2, 0.14);
        }
        signs.push({ pos: m4.transformPoint(F.M, [0, 3.2, d / 2 + 0.55]), color: signMat === 'emissivePink' ? [1.0, 0.22, 0.7] : signMat === 'emissiveCyan' ? [0.22, 0.75, 1.0] : [1.0, 0.55, 0.2], intensity: 9, radius: 12 });
      } else {
        // concrete apartment / mixed-use
        const matC = rand() < 0.4 ? 'concreteWarm' : 'concrete';
        addLocalBox(F, matC, 0, h / 2, 0, w, h, d);
        // ground floor band + storefront
        addLocalBox(F, 'concrete', 0, 1.8, 0, w + 0.3, 3.6, d + 0.3);
        addLocalBox(F, 'windowWarm', 0, 1.5, d / 2 + 0.17, w * 0.74, 2.1, 0.08);
        addLocalBox(F, 'metalDark', 0, 3.0, d / 2 + 0.72, w * 0.8, 0.12, 1.35);
        addLocalBox(F, signMat, 0, 3.42, d / 2 + 0.22, w * 0.58, 0.24, 0.1);
        // top parapet + roof mechanical
        addLocalBox(F, 'concrete', 0, h + 0.16, 0, w + 0.5, 0.32, d + 0.5);
        for (const [sx, sz, bw, bd] of [[0, d / 2 - 0.15, w, 0.28], [0, -d / 2 + 0.15, w, 0.28], [w / 2 - 0.15, 0, 0.28, d], [-w / 2 + 0.15, 0, 0.28, d]]) {
          addLocalBox(F, matC, sx, h + 0.32 + 0.35, sz, bw, 0.7, bd);
        }
        addWindows(F, w, d, h, 3.6, 3.15, 2, 'glass');
        // balconies on front
        const balcN = Math.max(1, Math.floor((h - 4.5) / 3.6));
        for (let i = 0; i < balcN; i++) {
          const fy = 5.0 + i * 3.15;
          if (fy > h - 1.5) break;
          for (const bx of [-w * 0.24, w * 0.24]) {
            addLocalBox(F, 'concrete', bx, fy, d / 2 + 0.52, w * 0.32, 0.12, 1.05);
            addLocalBox(F, 'metalDark', bx, fy + 0.48, d / 2 + 1.02, w * 0.32, 0.06, 0.06);
            addLocalBox(F, 'metalDark', bx - w * 0.16, fy + 0.25, d / 2 + 1.02, 0.05, 0.5, 0.05);
            addLocalBox(F, 'metalDark', bx + w * 0.16, fy + 0.25, d / 2 + 1.02, 0.05, 0.5, 0.05);
          }
        }
        // rooftop units
        addLocalBox(F, 'metal', rr(-w * 0.16, w * 0.16), h + 0.85, -rr(d * 0.05, d * 0.2), 2.0, 1.0, 1.7);
        const mx = rr(-w * 0.25, w * 0.25), mz = rr(-d * 0.15, d * 0.15);
        addLocalCyl(F, 'metalDark', mx, h + 2.8, mz, 0.05, 0.08, 4.2, 6);
        addLocalBox(F, 'metalDark', mx, h + 4.2, mz, 1.3, 0.05, 0.05);
        if (rand() < 0.5) addLocalBox(F, signMat, w / 2 - 0.32, 7.4, d / 2 + 0.28, 0.32, 2.8, 0.13);
        signs.push({ pos: m4.transformPoint(F.M, [0, 3.2, d / 2 + 0.55]), color: signMat === 'emissivePink' ? [1.0, 0.22, 0.7] : signMat === 'emissiveCyan' ? [0.22, 0.75, 1.0] : [1.0, 0.55, 0.2], intensity: 8, radius: 11 });
      }
      buildingsInfo.push({ x, z, w, d, yaw, h, style });
    }

    // generate three curved rows in each of the five wedges
    const halfWedge = PI / SPOKE_COUNT;
    for (let k = 0; k < SPOKE_COUNT; k++) {
      const a0 = SPOKE_ANGLES[k];
      const bis = a0 + halfWedge;
      for (let rowIdx = 0; rowIdx < ROWS.length; rowIdx++) {
        const row = ROWS[rowIdx];
        const r = row.r + rr(-0.35, 0.35);
        const clearance = (SPOKE_W / 2 + 1.5) / r;
        const hAng = Math.max(0.04, halfWedge - clearance);
        const arcLen = 2 * r * hAng * 0.9;
        let s = -arcLen / 2;
        let guard = 0;
        while (s < arcLen / 2 - 4.2 && guard++ < 5) {
          let w = rr(7.2, 11.2);
          const remaining = arcLen / 2 - s;
          if (remaining < w + 4.5) w = remaining;
          if (w < 4.4) break;
          const ang = bis + (s + w / 2) / r;
          const centerR = r + rr(-0.25, 0.25);
          // wedge 0 is kept open as the landmark tower plaza (unobstructed view from the harbour avenue)
          let skipped = k === 0;
          if (!skipped) {
            // style selection: glass favors inner tall rows near harbour & centre; outer rows more brick / concrete
            let style;
            const roll = rand();
            if (rowIdx === 0) style = roll < 0.5 ? 'glass' : roll < 0.8 ? 'brick' : 'concrete';
            else if (rowIdx === 1) style = roll < 0.34 ? 'glass' : roll < 0.68 ? 'brick' : 'concrete';
            else style = roll < 0.16 ? 'glass' : roll < 0.56 ? 'brick' : 'concrete';
            const depth = rr(row.dMin, row.dMax);
            let height = rr(row.hMin, row.hMax);
            if (style === 'glass') height = Math.max(height, rowIdx === 0 ? 24 : 15);
            if (style === 'brick') height = Math.min(height, rowIdx === 0 ? 26 : 21);
            const cx = Math.cos(ang) * centerR, cz = Math.sin(ang) * centerR;
            const yaw = -ang - PI / 2;
            makeBuilding({ x: cx, z: cz, yaw, w, d: depth, h: height, style, row: rowIdx });
          }
          s += w + rr(0.9, 1.9);
        }
      }
    }

    /* ================= 6. Landmark tower (Blender hero mesh) ================= */
    {
      const lx = Math.cos(LANDMARK.angle) * LANDMARK.radius;
      const lz = Math.sin(LANDMARK.angle) * LANDMARK.radius;
      const lM = m4.compose(lx, 0, lz, 0, LANDMARK.yaw, 0, LANDMARK.scale, LANDMARK.scale, LANDMARK.scale);
      const model = window.BLENDER_MODELS && window.BLENDER_MODELS.landmark;
      if (model) {
        for (const matName of Object.keys(model)) {
          const meshData = Geom.fromBlenderPart(model[matName]);
          const gpu = Geom.uploadMeshArrays(gl, meshData);
          specials.push({ material: matName, mesh: gpu, castShadow: matName !== 'emissiveCyan' && matName !== 'emissiveAmber', matrix: lM });
        }
      }
      // landmark square: pale stone pad, planters, palms and flood lamps (fits inside wedge 0 between the two avenues)
      const sqF = frame(lx, 0, lz, LANDMARK.yaw);
      addLocalBox(sqF, 'concreteWarm', 0, 0.05, 0, 15.0, 0.1, 15.0);
      addLocalBox(sqF, 'grass', 0, 0.13, 6.25, 11.0, 0.14, 1.05);
      addLocalBox(sqF, 'grass', 0, 0.13, -6.25, 11.0, 0.14, 1.05);
      for (const [px, pz] of [[-5.7, 5.4], [5.7, 5.4], [-5.7, -5.4], [5.7, -5.4], [-6.2, 0], [6.2, 0]]) {
        const wp = m4.transformPoint(sqF.M, [px, 0, pz]);
        addPalm(wp[0], wp[2], 0.14, 5.0 + ((Math.abs(px) + Math.abs(pz)) % 1.3 * 0.4), true, undefined, LANDMARK.yaw + (px > 0 ? 0 : 1.3));
      }
      for (const [px, pz] of [[-4.4, 4.4], [4.4, 4.4], [-4.4, -4.4], [4.4, -4.4]]) {
        const wp = m4.transformPoint(sqF.M, [px, 0, pz]);
        addLamp(wp[0], wp[2], LANDMARK.yaw + (px > 0 ? -PI / 2 : PI / 2), [1.0, 0.68, 0.36], 11);
      }
      // collider + GI proxies (scaled 0.9: 7.7m half footprint, 35m tall)
      colliders.obbs.push({ type: 'obb', cx: lx, cy: 17.5, cz: lz, hx: 7.75, hy: 17.5, hz: 7.75, yaw: LANDMARK.yaw });
      addGI('box', lx, 17.0, lz, 7.6, 17.0, 7.6, LANDMARK.yaw, GI_COLORS.glass);
      addGI('cylinder', lx, 32.6, lz, 2.2, 2.9, 2.2, 0, GI_COLORS.metal);
      lampLights.push({ pos: [lx, 5.0, lz], color: [0.35, 0.8, 1.0], intensity: 12, radius: 16 });
      signs.push({ pos: [lx, 4.8, lz], color: [0.3, 0.75, 1.0], intensity: 12, radius: 16 });
      buildingsInfo.push({ x: lx, z: lz, w: 15.0, d: 15.0, yaw: LANDMARK.yaw, h: 35, style: 'landmark' });
    }

    /* ================= 7. Kiosks / street props ================= */
    for (let k = 0; k < SPOKE_COUNT; k++) {
      const a = SPOKE_ANGLES[k] + halfWedge;
      const r = 16.0;
      const F = frame(Math.cos(a) * r, 0.15, Math.sin(a) * r, -a - PI / 2);
      // small bus stop / kiosk
      addLocalBox(F, 'metalDark', 0, 1.3, 0, 2.2, 0.09, 0.9);
      addLocalBox(F, 'metalDark', -0.95, 0.85, 0, 0.07, 1.7, 0.07);
      addLocalBox(F, 'metalDark', 0.95, 0.85, 0, 0.07, 1.7, 0.07);
      addLocalBox(F, 'glass', 0, 1.05, -0.38, 2.0, 1.25, 0.06);
      addLocalBox(F, 'emissiveCyan', 0, 1.78, -0.4, 1.8, 0.16, 0.07);
    }
    // a few hot-dog / news kiosk boxes near plaza ring
    for (let i = 0; i < 4; i++) {
      const a = SPOKE_ANGLES[i] + halfWedge * 0.55;
      const x = Math.cos(a) * 15.2, z = Math.sin(a) * 15.2;
      const F = frame(x, 0, z, -a);
      addLocalBox(F, 'paintTeal', 0, 0.85, 0, 1.5, 1.5, 1.25);
      addLocalBox(F, 'emissiveWarm', 0, 1.64, 0, 1.7, 0.12, 1.45);
      addLocalBox(F, 'metalDark', 0, 1.74, 0, 1.8, 0.1, 1.5);
      colliders.obbs.push({ type: 'obb', cx: x, cy: 0.8, cz: z, hx: 0.76, hy: 0.8, hz: 0.63, yaw: -a });
      lampLights.push({ pos: [x, 1.8, z], color: [1.0, 0.62, 0.28], intensity: 6, radius: 8 });
    }

    /* ================= 8. Vehicles & traffic / ped path data ================= */
    const vehicleDefs = [];
    function addVehicle(def) {
      const a = def.angle;
      const px = Math.cos(a) * def.radius + (def.lateral ? -Math.sin(a) * def.lateral : 0);
      const pz = Math.sin(a) * def.radius + (def.lateral ? Math.cos(a) * def.lateral : 0);
      const yaw = def.yaw !== undefined ? def.yaw : -a; // CCW tangent default
      vehicleDefs.push({ id: def.id, type: def.type, paint: def.paint, x: px, z: pz, yaw, tag: def.tag || null, skipTraffic: true });
    }
    const sunA = SUN_AZ;
    // mission 0: sports car parked on the harbour avenue (spoke 0) ~31m from centre on the left lane
    addVehicle({ id: 'missionSports', type: 'sports', paint: 'carRed', radius: 31.0, angle: sunA, lateral: 1.9, yaw: Math.PI / 2 - sunA, tag: 'missionSports' });
    // mission 2: cargo van parked on the outer ring on the opposite side
    addVehicle({ id: 'missionVan', type: 'van', paint: 'carWhite', radius: 42.0, angle: 3.55, yaw: Math.PI - 3.55, tag: 'missionVan' });
    // ambient parked cars along the outer kerb lane
    const parkedDefs = [
      { id: 'p0', type: 'taxi', paint: 'carYellow', radius: 42.0, angle: 0.28 },
      { id: 'p1', type: 'sedan', paint: 'carBlue', radius: 42.0, angle: 1.55 },
      { id: 'p2', type: 'sports', paint: 'carSilver', radius: 42.0, angle: 2.32 },
      { id: 'p3', type: 'sedan', paint: 'carTeal', radius: 42.0, angle: 4.42 },
      { id: 'p4', type: 'van', paint: 'carOrange', radius: 42.0, angle: 5.12 },
      { id: 'p5', type: 'sedan', paint: 'carBlack', radius: 42.0, angle: 5.86 },
      { id: 'p6', type: 'taxi', paint: 'carYellow', radius: 42.0, angle: 4.82 }
    ];
    for (const pd of parkedDefs) addVehicle({ ...pd, yaw: Math.PI - pd.angle });

    const trafficLoops = [
      { radius: 12.2, dir: 1, speed: 0.34, count: 3, cars: [
        { type: 'taxi', paint: 'carYellow' }, { type: 'sedan', paint: 'carBlue' }, { type: 'sedan', paint: 'carWhite' }
      ] },
      { radius: 9.25, dir: -1, speed: 0.3, count: 2, cars: [
        { type: 'sedan', paint: 'carTeal' }, { type: 'sports', paint: 'carOrange' }
      ] },
      { radius: 39.75, dir: -1, speed: 0.235, count: 4, cars: [
        { type: 'sedan', paint: 'carSilver' }, { type: 'taxi', paint: 'carYellow' },
        { type: 'van', paint: 'carTeal' }, { type: 'sedan', paint: 'carRed' }
      ] }
    ];
    const pedLoops = [
      { radius: 4.7, dir: 1, speed: 0.3, count: 4, baseY: 0.11 },
      { radius: 5.35, dir: -1, speed: 0.26, count: 3, baseY: 0.11 },
      { radius: 44.32, dir: 1, speed: 0.24, count: 6, baseY: 0.0 },
      { radius: 44.55, dir: -1, speed: 0.21, count: 4, baseY: 0.0 }
    ];

    /* ================= 9. Mission anchors & start position ================= */
    const dropoffHarbor = [Math.cos(sunA + 0.36) * OUTER_R, Math.sin(sunA + 0.36) * OUTER_R];
    const dropoffFinal = [Math.cos(sunA - 0.24) * OUTER_R, Math.sin(sunA - 0.24) * OUTER_R];
    // start on the west avenue (spoke 2), right-hand lane, looking east toward the roundabout, landmark and sunset harbour
    const startAngle = SPOKE_ANGLES[2];
    const startR = 18.4, startLat = -2.0;
    const start = {
      x: Math.cos(startAngle) * startR - Math.sin(startAngle) * startLat,
      z: Math.sin(startAngle) * startR + Math.cos(startAngle) * startLat,
      yaw: Math.atan2(-Math.cos(startAngle), -Math.sin(startAngle))
    };
    const missionDefs = [
      { id: 0, type: 'deliver', title: '取车送货', desc: '前往日落大道取走红色跑车，送到环港路交货点', carTag: 'missionSports', dropoff: dropoffHarbor, radius: 4.2, reward: 1800, drones: 0 },
      { id: 1, type: 'eliminate', title: '广场清场', desc: '中央广场有敌对无人机活动，前往并全部击毁', center: [0, 0], spawnRadius: 9.6, count: 5, radius: 15, reward: 2600, drones: 5 },
      { id: 2, type: 'deliver', title: '终极押运', desc: '驾驶白色货车穿越城区，把货物送到港区仓库，甩开追兵', carTag: 'missionVan', dropoff: dropoffFinal, radius: 4.5, reward: 5200, drones: 4 }
    ];

    /* ================= 10. GPU upload + assembled scene ================= */
    const staticBatches = [];
    for (const mat of Object.keys(builders)) {
      const mesh = builders[mat].build(gl);
      if (!mesh.count) continue;
      const def = CITY_MATERIALS[mat];
      staticBatches.push({ material: mat, mesh, castShadow: def ? def.castShadow : true, count: mesh.count });
    }

    // renderer fog uses up to 4 local lamps for volumetric glow
    const fogLights = signs.slice(0, 4);

    const city = {
      radius: CITY_R,
      boundRadius: BOUND_R,
      waterY: WATER_Y,
      sunAzimuth: sunA,
      spokeAngles: SPOKE_ANGLES,
      ringR: RING_R, ringW: RING_W,
      outerR: OUTER_R, outerW: OUTER_W,
      spokeW: SPOKE_W,
      plazaR: PLAZA_R,
      landmark: {
        x: Math.cos(LANDMARK.angle) * LANDMARK.radius,
        z: Math.sin(LANDMARK.angle) * LANDMARK.radius,
        w: 16.5, d: 16.5, h: 39,
        yaw: LANDMARK.yaw
      },
      buildings: buildingsInfo,
      vehicleDefs,
      trafficLoops,
      pedLoops,
      missionDefs,
      start,
      dropoffHarbor,
      dropoffFinal
    };

    return {
      sunDir: SUN_DIR,
      sunColor: computeSunColor(SUN_DIR),
      materials: CITY_MATERIALS,
      staticBatches,
      specials,
      colliders,
      giModels,
      lights: fogLights,
      lampLights,
      signs,
      spawnPoints: [[0, 0]], // unused (GI / combat helpers)
      arenaRadius: BOUND_R,
      terrainHeight,
      city
    };
  }

  window.Scene = { build, terrainHeight, CITY_MATERIALS, SUN_DIR, computeSunColor };
})();
