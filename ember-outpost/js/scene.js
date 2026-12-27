/* World definition: terrain, materials, static batched geometry, colliders, lights, spawn points */
(function () {
  'use strict';
  const { vec3, m4, fbm2, smoothstep, clamp, lerp } = window.M;
  const Geom = window.Geometry;
  const PI = Math.PI;

  /* Direction pointing TOWARD the sun (low golden-hour sun, front-right of spawn view) */
  const SUN_DIR = vec3.normalize([0.34, 0.165, -1.0]);

  /* ---------------- Terrain ---------------- */
  function terrainHeight(x, z) {
    const r = Math.hypot(x, z);
    let h = (fbm2(x * 0.045 + 3.1, z * 0.045 - 1.7, 4) - 0.5) * 2.4 +
            Math.sin(x * 0.11 + 0.5) * Math.cos(z * 0.09 - 0.3) * 0.55;
    h *= 0.25 + 0.75 * smoothstep(12, 30, r);
    // low canyon rim: keeps the golden-hour sun visible above the skyline
    const rim = smoothstep(32, 92, r);
    const ridge = fbm2(x * 0.026 + 9.0, z * 0.026 + 4.0, 4);
    h += rim * rim * (6.0 + 9.5 * ridge + 2.0 * Math.sin(Math.atan2(z, x) * 5.0 + ridge * 6.0));
    const edge = smoothstep(20, 29, r) * (1 - rim) * 1.6 * fbm2(x * 0.12 + 1.3, z * 0.12 + 7.1, 3);
    h += edge;
    return h;
  }

  /* ---------------- Sun light color computed with the same atmosphere model ---------------- */
  function computeSunLight(dir) {
    const Re = 6371.0, Ra = 6471.0, Hr = 8.0, Hm = 1.2;
    const betaR = [5.8e-3, 13.5e-3, 33.1e-3];
    const betaM = 10.0e-3;
    const ro = [0, Re + 0.2, 0];
    const b = ro[1] * dir[1];
    const c = ro[1] * ro[1] - Ra * Ra;
    const tMax = -b + Math.sqrt(b * b - c);
    const N = 512;
    const dt = tMax / N;
    let odR = 0, odM = 0;
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * dt;
      const px = ro[0] + dir[0] * t, py = ro[1] + dir[1] * t, pz = ro[2] + dir[2] * t;
      const h = Math.max(Math.hypot(px, py, pz) - Re, 0);
      odR += Math.exp(-h / Hr) * dt;
      odM += Math.exp(-h / Hm) * dt;
    }
    const out = [0, 0, 0];
    for (let k = 0; k < 3; k++) out[k] = Math.exp(-(betaR[k] * odR + betaM * odM * 1.1)) * 26.0;
    return out;
  }

  /* ---------------- GI proxy colours / styles (approximate surface cache albedo) ---------------- */
  const GI_MAT_INFO = {
    concrete:  { color: [0.40, 0.38, 0.35], style: 0 },
    metal:     { color: [0.20, 0.22, 0.25], style: 1 },
    metalDark: { color: [0.16, 0.18, 0.21], style: 1 },
    rust:      { color: [0.40, 0.21, 0.10], style: 2 },
    paintTeal: { color: [0.10, 0.29, 0.31], style: 3 },
    rock:      { color: [0.28, 0.25, 0.21], style: 4 },
    tarmac:    { color: [0.23, 0.23, 0.25], style: 1 },
    water:     { color: [0.05, 0.06, 0.07], style: 1 }
  };

  /* ---------------- Materials ---------------- */
  const MATERIALS = {
    terrain:     { tex: 'ground',     uvScale: [1 / 6.0, 1 / 6.0],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    concrete:    { tex: 'concrete',   uvScale: [1 / 3.2, 1 / 3.2],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    metal:       { tex: 'metal',      uvScale: [1 / 2.4, 1 / 2.4],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    metalDark:   { tex: 'metal',      uvScale: [1 / 1.8, 1 / 1.8],   baseColor: [0.42, 0.44, 0.5], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    rust:        { tex: 'rust',       uvScale: [1 / 2.8, 1 / 2.8],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    paintTeal:   { tex: 'paintTeal',  uvScale: [1 / 2.8, 1 / 2.8],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    rock:        { tex: 'rock',       uvScale: [1 / 2.6, 1 / 2.6],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    tarmac:      { tex: 'tarmac',     uvScale: [1 / 4.5, 1 / 4.5],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    water:       { tex: null,         uvScale: [1, 1],               baseColor: [0.02, 0.026, 0.032], metallic: 0, roughness: 0.055, emissive: [0, 0, 0], castShadow: false },
    emissiveAmber: { tex: null, uvScale: [1, 1], baseColor: [0.12, 0.06, 0.02], metallic: 0, roughness: 0.35, emissive: [5.0, 2.0, 0.55], castShadow: false },
    emissiveCyan:  { tex: null, uvScale: [1, 1], baseColor: [0.02, 0.08, 0.1], metallic: 0, roughness: 0.3, emissive: [0.35, 2.6, 3.6], castShadow: false },
    emissiveWarm:  { tex: null, uvScale: [1, 1], baseColor: [0.1, 0.07, 0.04], metallic: 0, roughness: 0.4, emissive: [1.6, 0.75, 0.28], castShadow: false },
    emissiveRed:   { tex: null, uvScale: [1, 1], baseColor: [0.1, 0.02, 0.01], metallic: 0, roughness: 0.35, emissive: [5.5, 0.45, 0.2], castShadow: false },
    gunmetal:    { tex: 'gunmetal',   uvScale: [1 / 0.32, 1 / 0.32], baseColor: [0.58, 0.61, 0.68], metallic: 0.88, roughness: 1.35, emissive: [0, 0, 0], castShadow: true },
    polymer:     { tex: 'polymer',    uvScale: [1 / 0.18, 1 / 0.18], baseColor: [0.8, 0.82, 0.88], metallic: 1, roughness: 1.05, emissive: [0, 0, 0], castShadow: true },
    robotMetal:  { tex: 'metal',      uvScale: [1 / 1.1, 1 / 1.1],   baseColor: [0.52, 0.55, 0.63], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    robotAccent: { tex: 'paintTeal',  uvScale: [1 / 0.9, 1 / 0.9],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    robotEmissive: { tex: null, uvScale: [1, 1], baseColor: [0.15, 0.02, 0.01], metallic: 0, roughness: 0.3, emissive: [6.5, 0.95, 0.25], castShadow: false }
  };

  /* ---------------- Terrain mesh ---------------- */
  function buildTerrainMesh() {
    const size = 120, seg = 150;
    const m = Geom.emptyMesh();
    const step = (size * 2) / seg;
    const cols = seg + 1;
    const e = 0.35;
    for (let j = 0; j < cols; j++) {
      const z = -size + j * step;
      for (let i = 0; i < cols; i++) {
        const x = -size + i * step;
        const y = terrainHeight(x, z);
        const dhdx = (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e);
        const dhdz = (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
        const n = vec3.normalize([-dhdx, 1, -dhdz]);
        const t = vec3.normalize([1, dhdx, 0]);
        m.positions.push(x, y, z);
        m.normals.push(n[0], n[1], n[2]);
        m.uvs.push(x, z);
        m.tangents.push(t[0], t[1], t[2], -1);
      }
    }
    for (let j = 0; j < seg; j++) {
      for (let i = 0; i < seg; i++) {
        const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
        m.indices.push(a, c, b, b, c, d);
      }
    }
    return m;
  }

  function buildPuddle(cx, cz, y, rx, rz, yaw, seed, uvScale) {
    const m = Geom.emptyMesh();
    const rings = 5, seg = 30;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const shape = (a) => 1 + 0.16 * Math.sin(a * 3 + seed) + 0.09 * Math.sin(a * 5 - seed * 2.3);
    // center
    m.positions.push(cx, y, cz); m.normals.push(0, 1, 0); m.uvs.push(cx * uvScale, cz * uvScale); m.tangents.push(1, 0, 0, -1);
    for (let r = 1; r <= rings; r++) {
      const rr = r / rings;
      for (let s = 0; s <= seg; s++) {
        const a = (s / seg) * PI * 2;
        const k = shape(a) * rr;
        const lx = Math.cos(a) * rx * k, lz = Math.sin(a) * rz * k;
        const x = cx + lx * cosY - lz * sinY;
        const z = cz + lx * sinY + lz * cosY;
        m.positions.push(x, y, z); m.normals.push(0, 1, 0);
        m.uvs.push(x * uvScale, z * uvScale); m.tangents.push(1, 0, 0, -1);
      }
    }
    const row = seg + 1;
    for (let s = 0; s < seg; s++) m.indices.push(0, 1 + s + 1, 1 + s);
    for (let r = 0; r < rings - 1; r++) {
      for (let s = 0; s < seg; s++) {
        const a = 1 + r * row + s, b = a + 1, c = a + row, d = c + 1;
        m.indices.push(a, b, c, b, d, c);
      }
    }
    return m;
  }

  function build(gl) {
    const colliders = { obbs: [], cylinders: [] };
    const giModels = [];
    const builders = {};
    const specials = [];
    const lights = [];
    const rocksList = [];

    const giInfo = (mat) => GI_MAT_INFO[mat] || { color: [0.3, 0.3, 0.3], style: 0 };
    function addGIBox(cx, cy, cz, w, h, d, yaw, mat) {
      const info = giInfo(mat);
      giModels.push({
        shape: 'box', cx, cy, cz, hx: w / 2, hy: h / 2, hz: d / 2, yaw,
        color: info.color, style: info.style, emissive: null, emissiveIntensity: 0
      });
    }
    function addGIEmissiveBox(cx, cy, cz, w, h, d, yaw, color, intensity) {
      giModels.push({
        shape: 'box', cx, cy, cz, hx: w / 2, hy: h / 2, hz: d / 2, yaw,
        color: [0, 0, 0], style: 1, emissive: color, emissiveIntensity: intensity
      });
    }

    const builder = (name) => {
      if (!builders[name]) builders[name] = new Geom.Builder();
      return builders[name];
    };

    /* group: local coordinate frame placed on terrain */
    function group(x, z, yaw, yOffset = 0) {
      const y = terrainHeight(x, z) + yOffset;
      return { x, y, z, yaw, M: m4.compose(x, y, z, 0, yaw, 0) };
    }
    function worldOf(g, lx, ly, lz) { return m4.transformPoint(g.M, [lx, ly, lz]); }

    function addBoxLocal(g, mat, lx, ly, lz, w, h, d, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0);
      const world = m4.mul(g.M, local);
      builder(mat).add(Geom.box(w, h, d), world, { uvScale: opts.uvScale, uvOffset: opts.uvOffset });
      if (opts.collider) {
        const c = worldOf(g, lx, ly, lz);
        const yawW = g.yaw + (opts.ry || 0);
        colliders.obbs.push({
          type: 'obb', cx: c[0], cy: c[1], cz: c[2],
          hx: w / 2, hy: h / 2, hz: d / 2, yaw: yawW
        });
        // every collider is also a GI model with its own SDF (box) + surface cache material
        addGIBox(c[0], c[1], c[2], w, h, d, yawW, mat);
      }
    }
    function addCylLocal(g, mat, lx, ly, lz, rTop, rBot, h, seg = 18, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0);
      const world = m4.mul(g.M, local);
      builder(mat).add(Geom.cylinder(rTop, rBot, h, seg, opts.caps !== false), world, { uvScale: opts.uvScale });
      if (opts.collider) {
        const c = worldOf(g, lx, ly, lz);
        const r = Math.max(rTop, rBot);
        colliders.cylinders.push({ type: 'circle', cx: c[0], cy: c[1], cz: c[2], r, hy: h / 2 });
        const info = giInfo(mat);
        giModels.push({
          shape: 'cylinder', cx: c[0], cy: c[1], cz: c[2], hx: r, hy: h / 2, hz: r, yaw: 0,
          color: info.color, style: info.style, emissive: null, emissiveIntensity: 0
        });
      }
    }
    function addSphereLocal(g, mat, lx, ly, lz, r, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0, opts.sx || 1, opts.sy || 1, opts.sz || 1);
      builder(mat).add(Geom.sphere(r, opts.wSeg || 14, opts.hSeg || 9), m4.mul(g.M, local));
    }

    /* ================= A. Tarmac pad + puddles ================= */
    const pad = group(0, -1.2, -0.16);
    const PAD_TOP = 0.13;
    addBoxLocal(pad, 'tarmac', 0, -0.3 + PAD_TOP, 0, 24, 0.6, 17, { collider: true });
    const padTopY = pad.y + PAD_TOP;
    const puddleDefs = [
      [-3.4, 2.9, 3.3, 1.7, 0.55, 1.3],
      [3.6, -1.9, 2.2, 1.25, -0.35, 2.1],
      [-6.1, -3.9, 1.45, 0.8, 0.9, 3.7],
      [4.6, 4.6, 1.3, 0.72, 0.2, 4.2]
    ];
    for (const [lx, lz, rx, rz, yawL, seed] of puddleDefs) {
      const c = worldOf(pad, lx, PAD_TOP + 0.012, lz);
      const yawW = pad.yaw + yawL;
      const mesh = Geom.uploadMeshArrays(gl, buildPuddle(c[0], c[2], c[1], rx, rz, yawW, seed, 1 / 4.5));
      specials.push({ material: 'water', mesh, castShadow: false });
    }

    /* ================= B. Bunker (back-left) ================= */
    {
      const g = group(-9.0, -16.0, -0.3);
      addBoxLocal(g, 'concrete', 0, 2.25, 0, 11, 5.4, 7.6, { collider: true });
      addBoxLocal(g, 'concrete', 0, 5.17, 0, 11.8, 0.35, 8.3);
      // corner buttresses
      for (const sx of [-5.35, 5.35]) for (const sz of [-3.55, 3.55]) {
        addBoxLocal(g, 'concrete', sx, 2.3, sz, 0.62, 5.5, 0.62);
      }
      // door: frame + twin amber panels
      addBoxLocal(g, 'metalDark', -1.58, 1.55, 3.95, 0.36, 3.6, 0.42);
      addBoxLocal(g, 'metalDark', 1.58, 1.55, 3.95, 0.36, 3.6, 0.42);
      addBoxLocal(g, 'metalDark', 0, 3.5, 3.95, 3.6, 0.42, 0.42);
      addBoxLocal(g, 'emissiveAmber', -0.66, 1.62, 3.84, 1.22, 3.05, 0.12);
      addBoxLocal(g, 'emissiveAmber', 0.66, 1.62, 3.84, 1.22, 3.05, 0.12);
      // top sign strip
      addBoxLocal(g, 'emissiveAmber', 0, 4.72, 3.86, 5.6, 0.12, 0.1);
      // side window strips
      addBoxLocal(g, 'emissiveWarm', -5.53, 3.55, -0.4, 0.08, 0.32, 3.1);
      addBoxLocal(g, 'emissiveCyan', 5.53, 3.55, 0.2, 0.08, 0.26, 2.4);
      // vertical pipes near front-right corner
      addCylLocal(g, 'metalDark', 4.92, 2.6, 3.98, 0.13, 0.13, 5.1, 12);
      addCylLocal(g, 'rust', 4.55, 2.6, 4.0, 0.09, 0.09, 5.1, 10);
      addBoxLocal(g, 'metalDark', 3.2, 4.98, 4.0, 3.6, 0.12, 0.12);
      // roof vents
      addBoxLocal(g, 'metalDark', -2.2, 5.68, -1.2, 1.5, 0.65, 1.2);
      addBoxLocal(g, 'metalDark', 1.2, 5.6, 0.8, 1.1, 0.5, 1.6);
      addBoxLocal(g, 'rust', 3.6, 5.55, -1.6, 1.0, 0.4, 1.0);
      // antenna mast on roof
      addCylLocal(g, 'metalDark', -4.0, 8.0, -2.3, 0.06, 0.09, 6.2, 10);
      addBoxLocal(g, 'metalDark', -4.0, 9.4, -2.3, 1.8, 0.07, 0.07, { ry: 0.6 });
      addBoxLocal(g, 'metalDark', -4.0, 10.3, -2.3, 1.2, 0.06, 0.06, { ry: -0.4 });
      addSphereLocal(g, 'emissiveRed', -4.0, 11.13, -2.3, 0.11, { wSeg: 8, hSeg: 6 });
      const doorL = worldOf(g, 0, 2.2, 5.6);
      lights.push({ pos: doorL, color: [1.0, 0.48, 0.18], intensity: 12, radius: 12 });
      // glowing bunker door as a GI emissive surface (surface cache tile emits warm light into probes)
      const doorC = worldOf(g, 0, 1.62, 3.88);
      addGIEmissiveBox(doorC[0], doorC[1], doorC[2], 2.55, 3.05, 0.14, g.yaw, [1.0, 0.44, 0.14], 3.2);
    }

    /* ================= C. Watch tower (front-right) ================= */
    {
      const g = group(11.2, -12.2, 0.45);
      addBoxLocal(g, 'concrete', 0, 3.2, 0, 2.9, 7.4, 2.9, { collider: true });
      addBoxLocal(g, 'concrete', 0, 8.1, 0, 3.8, 2.4, 3.8);
      addBoxLocal(g, 'metalDark', 0, 9.43, 0, 4.25, 0.24, 4.25);
      // cabin frame columns
      for (const sx of [-1.88, 1.88]) for (const sz of [-1.88, 1.88]) {
        addBoxLocal(g, 'metalDark', sx, 8.1, sz, 0.16, 2.45, 0.16);
      }
      // glowing windows
      addBoxLocal(g, 'emissiveCyan', 0, 8.45, 1.92, 2.4, 0.3, 0.08);
      addBoxLocal(g, 'emissiveCyan', 1.92, 8.45, 0, 0.08, 0.3, 2.4);
      addBoxLocal(g, 'emissiveWarm', -1.92, 7.9, 0.3, 0.08, 0.24, 1.6);
      // small platform rail on front
      addBoxLocal(g, 'metalDark', 0, 7.25, 2.0, 3.9, 0.08, 0.08);
      addBoxLocal(g, 'metalDark', 0, 7.0, 2.0, 3.9, 0.06, 0.06);
      // roof antenna
      addCylLocal(g, 'metalDark', 1.1, 11.2, -0.8, 0.05, 0.08, 3.3, 8);
      addBoxLocal(g, 'metalDark', 1.1, 11.8, -0.8, 1.1, 0.06, 0.06, { ry: 0.5 });
      addSphereLocal(g, 'emissiveRed', 1.1, 12.9, -0.8, 0.1, { wSeg: 8, hSeg: 6 });
      const wl = worldOf(g, 0, 8.6, 3.0);
      lights.push({ pos: wl, color: [0.32, 0.85, 1.0], intensity: 7, radius: 11 });
      const winC = worldOf(g, 0, 8.45, 1.96);
      addGIEmissiveBox(winC[0], winC[1], winC[2], 2.4, 0.3, 0.1, g.yaw, [0.25, 0.85, 1.0], 2.2);
    }

    /* ================= D. Gantry bridge (spans the arena, backlit by sun) ================= */
    {
      const g = group(-2.6, -8.8, -0.12);
      const halfSpan = 10.6;
      // pedestals + lattice legs
      for (const sx of [-9.8, 9.8]) {
        addBoxLocal(g, 'concrete', sx, 0.18, 0, 1.55, 1.1, 1.55, { collider: true });
        const legBase = 0.73;
        for (const lx of [-0.46, 0.46]) for (const lz of [-0.46, 0.46]) {
          addBoxLocal(g, 'metalDark', sx + lx, legBase + 3.35, lz, 0.14, 6.7, 0.14);
        }
        // horizontal ties
        for (const ly of [2.35, 4.35, 6.2]) {
          addBoxLocal(g, 'metalDark', sx, ly, 0.46, 1.08, 0.1, 0.1);
          addBoxLocal(g, 'metalDark', sx, ly, -0.46, 1.08, 0.1, 0.1);
          addBoxLocal(g, 'metalDark', sx + 0.46, ly, 0, 0.1, 0.1, 1.08);
          addBoxLocal(g, 'metalDark', sx - 0.46, ly, 0, 0.1, 0.1, 1.08);
        }
        // X braces on front/back faces
        for (const lz of [-0.49, 0.49]) {
          for (const [y0, y1] of [[1.15, 2.35], [2.35, 4.35], [4.35, 6.2]]) {
            const dy = y1 - y0, len = Math.hypot(1.02, dy), ang = Math.atan2(dy, 1.02);
            addBoxLocal(g, 'metalDark', sx, (y0 + y1) / 2, lz, len, 0.075, 0.075, { rz: ang });
            addBoxLocal(g, 'metalDark', sx, (y0 + y1) / 2, lz, len, 0.075, 0.075, { rz: -ang });
          }
        }
        for (const lx of [-0.49, 0.49]) {
          for (const [y0, y1] of [[1.15, 2.35], [2.35, 4.35], [4.35, 6.2]]) {
            const dy = y1 - y0, len = Math.hypot(1.02, dy), ang = Math.atan2(dy, 1.02);
            addBoxLocal(g, 'metalDark', sx + lx, (y0 + y1) / 2, 0, 0.075, 0.075, len, { rx: -ang });
          }
        }
      }
      // truss chords (two levels, front/back)
      for (const lz of [-0.55, 0.55]) {
        addBoxLocal(g, 'metalDark', 0, 7.72, lz, halfSpan * 2, 0.28, 0.28);
        addBoxLocal(g, 'metalDark', 0, 9.02, lz, halfSpan * 2, 0.28, 0.28);
        // verticals + diagonals
        const bays = 12;
        for (let i = 0; i <= bays; i++) {
          const bx = -halfSpan + 0.25 + (i / bays) * (halfSpan * 2 - 0.5);
          if (i % 2 === 0) addBoxLocal(g, 'metalDark', bx, 8.37, lz, 0.13, 1.32, 0.13);
          if (i < bays) {
            const bx2 = -halfSpan + 0.25 + ((i + 1) / bays) * (halfSpan * 2 - 0.5);
            const dx = bx2 - bx;
            const len = Math.hypot(dx, 1.12);
            const ang = Math.atan2(1.12, dx) * (i % 2 === 0 ? 1 : -1);
            addBoxLocal(g, 'metalDark', (bx + bx2) / 2, 8.37, lz, len, 0.09, 0.09, { rz: ang });
          }
        }
      }
      // cross members
      for (let i = 0; i <= 7; i++) {
        const bx = -halfSpan + 0.4 + i * 2.9;
        addBoxLocal(g, 'metalDark', bx, 7.72, 0, 0.16, 0.16, 1.1);
        addBoxLocal(g, 'metalDark', bx, 9.02, 0, 0.16, 0.16, 1.1);
      }
      // big pipes running along the bridge
      addCylLocal(g, 'rust', 0, 8.05, -0.22, 0.19, 0.19, halfSpan * 2, 14, { rz: PI / 2 });
      addCylLocal(g, 'paintTeal', 0, 8.42, 0.28, 0.13, 0.13, halfSpan * 2, 12, { rz: PI / 2 });
      addCylLocal(g, 'metalDark', 0, 7.95, 0.1, 0.09, 0.09, halfSpan * 2, 10, { rz: PI / 2 });
      // hanging lamps + emissive bars + point lights
      for (const lx of [-5.4, 0.4, 5.9]) {
        addBoxLocal(g, 'metalDark', lx, 7.5, 0, 0.05, 0.5, 0.05);
        addBoxLocal(g, 'metalDark', lx, 7.2, 0, 0.85, 0.16, 0.46);
        addBoxLocal(g, 'emissiveAmber', lx, 7.1, 0, 0.68, 0.06, 0.3);
        const lp = worldOf(g, lx, 6.95, 0);
        lights.push({ pos: lp, color: [1.0, 0.52, 0.2], intensity: 20, radius: 16 });
        const lc = worldOf(g, lx, 7.1, 0);
        addGIEmissiveBox(lc[0], lc[1], lc[2], 0.68, 0.07, 0.3, g.yaw, [1.0, 0.45, 0.12], 5.0);
      }
      // gantry deck proxy as one GI occluder box (SDF) + surface cache tile
      const deckC = worldOf(g, 0, 8.37, 0);
      addGIBox(deckC[0], deckC[1], deckC[2], halfSpan * 2, 1.4, 1.25, g.yaw, 'metalDark');
      // hazard emissive strips on both pedestals
      addBoxLocal(g, 'emissiveAmber', -9.8, 0.78, 0.8, 1.35, 0.06, 0.04);
      addBoxLocal(g, 'emissiveAmber', 9.8, 0.78, 0.8, 1.35, 0.06, 0.04);
    }

    /* ================= E. Shipping containers ================= */
    function container(x, z, yaw, mat, stack = false) {
      const g = group(x, z, yaw);
      const baseY = stack ? 2.55 : 0;
      if (!stack) {
        addBoxLocal(g, mat, 0, -0.18 + 1.3, 0, 6.0, 2.6, 2.5, { collider: true });
        // corner posts & top rail for silhouette
        for (const sx of [-2.95, 2.95]) for (const sz of [-1.22, 1.22]) {
          addBoxLocal(g, 'metalDark', sx, 1.15, sz, 0.14, 2.62, 0.14);
        }
        addBoxLocal(g, 'metalDark', 0, 2.46, 1.22, 6.05, 0.12, 0.14);
        addBoxLocal(g, 'metalDark', 0, 2.46, -1.22, 6.05, 0.12, 0.14);
      } else {
        // stacked unit slightly rotated, its ground reference is height offset
        const gy = terrainHeight(x, z) + 2.42;
        g.y = gy;
        g.M = m4.compose(g.x, g.y, g.z, 0, g.yaw, 0);
        addBoxLocal(g, mat, 0.15, baseY - 2.55 + 1.3, 0, 5.8, 2.6, 2.45);
      }
      return g;
    }
    container(7.2, 2.4, 0.95, 'rust');
    container(-13.4, 2.2, -0.55, 'paintTeal');
    container(-3.6, -3.7, 0.16, 'rust');
    {
      // stacked container manually on top of the rust one
      const g = group(-3.6, -3.7, 0.16 + 0.3, 2.4);
      addBoxLocal(g, 'paintTeal', 0.15, 1.3, 0, 5.8, 2.6, 2.45);
      for (const sx of [-2.75, 3.05]) for (const sz of [-1.2, 1.2]) {
        addBoxLocal(g, 'metalDark', sx, 1.3, sz, 0.14, 2.62, 0.14);
      }
      const stC = worldOf(g, 0.15, 1.3, 0);
      addGIBox(stC[0], stC[1], stC[2], 5.8, 2.6, 2.45, g.yaw, 'paintTeal');
    }
    container(15.2, -19.0, -0.42, 'paintTeal');
    // small emissive marker light on a container
    {
      const g = group(7.2, 2.4, 0.95);
      addBoxLocal(g, 'emissiveCyan', 2.4, 2.62, 0.9, 0.5, 0.07, 0.12);
    }

    /* ================= F. Silos ================= */
    function silo(x, z, r, h, mat, bodyMat) {
      const g = group(x, z, 0);
      addCylLocal(g, mat, 0, h / 2 - 0.4, 0, r, r, h, 26, { collider: true });
      for (const by of [h * 0.22, h * 0.5, h * 0.78]) {
        addCylLocal(g, 'metalDark', 0, by - 0.4, 0, r + 0.06, r + 0.06, 0.18, 26, { caps: false });
      }
      addCylLocal(g, 'metalDark', 0, h - 0.4 + 0.12, 0, r + 0.08, r + 0.08, 0.24, 26);
      addCylLocal(g, bodyMat, 0, h - 0.4 + 0.55, 0, 0.25, 0.6, 0.65, 12);
      // side pipe
      addCylLocal(g, 'metalDark', r + 0.16, h * 0.45 - 0.4, 0.4, 0.09, 0.09, h * 0.8, 10);
      // warning beacon
      const top = worldOf(g, 0, h + 0.35, 0);
      addSphereLocal(g, 'emissiveRed', 0, h + 0.32, 0, 0.12, { wSeg: 8, hSeg: 6 });
      return top;
    }
    silo(-15.6, -5.4, 2.25, 6.4, 'rust', 'metalDark');
    silo(17.2, -20.4, 1.9, 4.9, 'paintTeal', 'metalDark');

    /* ================= G. Concrete barriers ================= */
    const barriers = [
      [2.6, 7.2, 0.45, 2.9], [-4.9, 7.9, -0.25, 2.6], [8.6, 5.3, 1.15, 2.7],
      [-8.9, 1.2, 0.65, 2.9], [5.0, -5.2, 0.18, 2.6], [-14.6, 9.2, 0.3, 2.5],
      [14.5, 5.0, -0.5, 2.6], [-12.0, -2.0, 0.9, 2.3]
    ];
    for (const [x, z, yaw, len] of barriers) {
      const g = group(x, z, yaw);
      addBoxLocal(g, 'concrete', 0, 0.46, 0, len, 1.02, 0.42, { collider: true });
      addBoxLocal(g, 'concrete', 0, 0.99, 0, len * 0.82, 0.16, 0.3);
      // hazard yellow-ish paint strip via emissiveWarm very dim? keep concrete
    }

    /* ================= H. Crates (metal cargo boxes) ================= */
    const crates = [
      [1.2, 4.7, 1.1, 0.3, 'paintTeal'], [8.1, 6.6, 1.05, 0.85, 'rust'],
      [-10.8, 8.7, 1.2, -0.4, 'paintTeal'], [14.3, 1.0, 1.15, 0.2, 'rust'],
      [-6.4, -0.4, 1.0, 0.6, 'paintTeal'], [3.0, -11.8, 1.05, 0.35, 'rust'],
      [-16.2, 4.2, 1.0, 0.7, 'paintTeal'], [11.8, 10.6, 1.1, -0.3, 'rust']
    ];
    for (const [x, z, size, yaw, mat] of crates) {
      const g = group(x, z, yaw);
      addBoxLocal(g, mat, 0, size / 2 - 0.06, 0, size, size, size, { collider: true });
      addBoxLocal(g, 'metalDark', 0, size - 0.04, 0, size * 0.9, 0.07, size * 0.9);
      addBoxLocal(g, 'metalDark', 0, 0.1, 0, size * 1.02, 0.09, size * 1.02);
    }
    {
      // stacked smaller crate on the first teal crate
      const g = group(1.24, 4.78, 0.55);
      addBoxLocal(g, 'rust', 0, 1.1 + 0.45 - 0.06, 0, 0.9, 0.9, 0.9, { collider: false });
    }

    /* ================= I. Barrels ================= */
    const barrels = [
      [6.1, 5.2, 'rust'], [7.0, 5.7, 'paintTeal'], [5.6, 6.0, 'rust'],
      [-11.3, 5.9, 'rust'], [-12.1, 6.6, 'paintTeal'],
      [14.0, -3.1, 'rust'], [15.0, -3.8, 'paintTeal'],
      [11.6, -14.6, 'rust'], [-14.9, -1.6, 'paintTeal']
    ];
    for (const [x, z, mat] of barrels) {
      const g = group(x, z, 0);
      addCylLocal(g, mat, 0, 0.46, 0, 0.32, 0.32, 0.96, 14, { collider: true });
      addCylLocal(g, 'metalDark', 0, 0.28, 0, 0.335, 0.335, 0.06, 14, { caps: false });
      addCylLocal(g, 'metalDark', 0, 0.7, 0, 0.335, 0.335, 0.06, 14, { caps: false });
    }

    /* ================= J. Radio mast ================= */
    {
      const g = group(3.4, -17.6, 0.2);
      addCylLocal(g, 'metalDark', 0, 4.6, 0, 0.07, 0.13, 9.6, 10, { collider: true });
      for (const [ly, ry] of [[5.2, 0.5], [6.8, -0.4], [8.2, 0.8]]) {
        addBoxLocal(g, 'metalDark', 0, ly, 0, 2.4, 0.06, 0.06, { ry });
      }
      addSphereLocal(g, 'emissiveRed', 0, 9.5, 0, 0.12, { wSeg: 8, hSeg: 6 });
    }

    /* ================= K. Boulders & rim spires ================= */
    const rockProtos = [];
    for (let i = 0; i < 6; i++) rockProtos.push(Geom.rock(i + 1, 2, 0.34));
    function addRock(proto, x, z, s, sy, yaw, sink, withCollider) {
      const y = terrainHeight(x, z) + s * 0.45 - sink;
      const M = m4.compose(x, y, z, 0, yaw, 0, s, sy, s);
      builder('rock').add(rockProtos[proto % rockProtos.length], M);
      if (withCollider) {
        colliders.cylinders.push({ type: 'circle', cx: x, cy: y, cz: z, r: s * 0.78, hy: s * 0.85 });
      }
    }
    // inside arena (cover)
    const innerRocks = [
      [20.0, 7.0, 1.35, 0.45], [-19.0, 10.8, 1.6, 0.9], [2.4, -20.2, 1.5, -0.3],
      [9.4, -21.0, 1.75, 1.4], [-18.2, -16.8, 1.9, 0.2], [20.6, -8.6, 1.45, 2.0],
      [-6.0, 18.8, 1.25, -0.9], [13.2, 15.6, 1.5, 0.6], [-21.5, 0.5, 1.3, 1.1]
    ];
    innerRocks.forEach(([x, z, s, yaw], i) => addRock(i, x, z, s, 0.9 + (i % 3) * 0.15, yaw, 0.15, true));
    // medium rocks scattered around the rim base
    for (let i = 0; i < 22; i++) {
      const a = i * 2.399 + 0.4;
      const r = 27.5 + (i % 5) * 2.2;
      const s = 1.1 + ((i * 7) % 5) * 0.45;
      addRock((i * 3 + 1) % 6, Math.cos(a) * r, Math.sin(a) * r, s, 0.9 + (i % 4) * 0.12, i * 1.3, 0.3, false);
    }
    // rim rock outcrops / cliff chunks (kept low enough not to wall off the sun)
    for (let i = 0; i < 20; i++) {
      const a = i * 2.15 + 0.9;
      const r = 52 + ((i * 11) % 7) * 6.0;
      const s = 3.0 + ((i * 5) % 6) * 0.95;
      addRock((i * 2) % 6, Math.cos(a) * r, Math.sin(a) * r, s, 1.05 + (i % 3) * 0.22, i * 0.9, 1.0, false);
    }

    /* ================= L. Distant silhouette masts ================= */
    for (const [x, z, h] of [[-42, -58, 13], [46, -60, 15], [30, 66, 11]]) {
      const y = terrainHeight(x, z);
      builder('metalDark').add(Geom.cylinder(0.1, 0.22, h, 6), m4.compose(x, y + h / 2, z, 0, 0, 0));
      builder('emissiveRed').add(Geom.sphere(0.18, 6, 4), m4.compose(x, y + h + 0.1, z, 0, 0, 0));
    }

    /* ================= Build GPU meshes ================= */
    const staticBatches = [];
    for (const name of Object.keys(builders)) {
      const mesh = builders[name].build(gl);
      staticBatches.push({ material: name, mesh, castShadow: MATERIALS[name].castShadow, count: mesh.count });
    }
    const terrainMesh = Geom.uploadMeshArrays(gl, buildTerrainMesh());
    specials.push({ material: 'terrain', mesh: terrainMesh, castShadow: true });

    const spawnPoints = [
      [-17.0, 13.0], [16.5, 11.5], [-18.5, -2.8], [19.0, -2.0], [-14.5, -22.0],
      [6.5, -23.0], [21.0, -16.0], [-20.5, 15.0], [12.0, 18.0], [-10.0, -23.0]
    ].map(([x, z]) => [x, terrainHeight(x, z), z]);

    const sunColor = computeSunLight(SUN_DIR);

    return {
      sunDir: SUN_DIR,
      sunColor,
      materials: MATERIALS,
      staticBatches,
      specials,
      colliders,
      giModels,
      lights,
      spawnPoints,
      arenaRadius: 25.5,
      terrainHeight
    };
  }

  window.Scene = { build, terrainHeight, MATERIALS, SUN_DIR, computeSunLight };
})();
