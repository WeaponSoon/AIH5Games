/* Ember Circuit world: canyon circuit, track spline, PBR materials, batched geometry, GI models, colliders */
(function () {
  'use strict';
  const { vec3, m4, fbm2, smoothstep, clamp, lerp } = window.M;
  const Geom = window.Geometry;
  const PI = Math.PI;

  /* Direction pointing TOWARD the sun (low golden-hour sun ahead-right of the start straight) */
  const SUN_DIR = vec3.normalize([0.52, 0.2, -0.86]);

  const TRACK_LIFT = 0.1;
  const TRACK_HALF = 5.8;        // asphalt half width
  const KERB_OUT = 6.55;         // outer edge of kerbs
  const DRIVABLE_RADIUS = 113;

  /* ---------------- Terrain: rolling desert basin + canyon rim ---------------- */
  function terrainHeight(x, z) {
    const r = Math.hypot(x, z);
    let h = Math.sin(x * 0.021 + 0.6) * Math.cos(z * 0.024 - 0.4) * 1.9 +
            Math.sin((x + z) * 0.016 + 1.1) * 1.25 +
            (fbm2(x * 0.018 + 3.7, z * 0.018 - 2.1, 4) - 0.5) * 3.2;
    // shallow infield bowl so the paddock sits naturally lower than the outer rim
    h -= (1 - smoothstep(18, 62, r)) * 1.2;
    const rim = smoothstep(122, 232, r);
    const ridge = fbm2(x * 0.012 + 9.0, z * 0.012 + 4.0, 4);
    // low canyon rim so the golden-hour sun stays visible above the skyline
    h += rim * rim * (8.0 + 18.0 * ridge + 4.0 * Math.sin(Math.atan2(z, x) * 5.0 + ridge * 6.0));
    return h;
  }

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

  /* ---------------- GI proxy material info ---------------- */
  const GI_MAT_INFO = {
    concrete:  { color: [0.40, 0.38, 0.35], style: 0 },
    metal:     { color: [0.20, 0.22, 0.25], style: 1 },
    metalDark: { color: [0.16, 0.18, 0.21], style: 1 },
    rust:      { color: [0.40, 0.21, 0.10], style: 2 },
    paintTeal: { color: [0.10, 0.29, 0.31], style: 3 },
    rock:      { color: [0.28, 0.25, 0.21], style: 4 },
    tarmac:    { color: [0.23, 0.23, 0.25], style: 1 },
    track:     { color: [0.17, 0.17, 0.19], style: 1 },
    carCarbon: { color: [0.06, 0.06, 0.07], style: 1 },
    kerbWhite: { color: [0.62, 0.62, 0.6], style: 0 }
  };

  /* ---------------- Materials ---------------- */
  const MATERIALS = {
    terrain:     { tex: 'ground',     uvScale: [1 / 6.0, 1 / 6.0],   baseColor: [1, 1, 1], metallic: 1, roughness: 1, emissive: [0, 0, 0], castShadow: true },
    track:       { tex: 'tarmac',     uvScale: [1 / 5.5, 1 / 5.5],   baseColor: [0.82, 0.85, 0.94], metallic: 1, roughness: 0.82, emissive: [0, 0, 0], castShadow: false },
    kerbRed:     { tex: 'concrete',   uvScale: [1 / 0.9, 1 / 0.9],   baseColor: [2.3, 0.18, 0.12], metallic: 0, roughness: 0.85, emissive: [0, 0, 0], castShadow: true },
    kerbWhite:   { tex: 'concrete',   uvScale: [1 / 0.9, 1 / 0.9],   baseColor: [1.9, 1.9, 1.85], metallic: 0, roughness: 0.85, emissive: [0, 0, 0], castShadow: true },
    trackDark:   { tex: 'tarmac',     uvScale: [1 / 1.2, 1 / 1.2],   baseColor: [0.12, 0.12, 0.14], metallic: 1, roughness: 0.9, emissive: [0, 0, 0], castShadow: false },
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
    headlight:     { tex: null, uvScale: [1, 1], baseColor: [0.1, 0.1, 0.12], metallic: 0, roughness: 0.25, emissive: [3.2, 3.6, 4.2], castShadow: false },
    taillight:     { tex: null, uvScale: [1, 1], baseColor: [0.12, 0.01, 0.01], metallic: 0, roughness: 0.3, emissive: [5.2, 0.32, 0.16], castShadow: false },
    nitroGlow:     { tex: null, uvScale: [1, 1], baseColor: [0.02, 0.05, 0.1], metallic: 0, roughness: 0.3, emissive: [0.8, 2.2, 4.2], castShadow: false },

    /* race cars: metallic clear-coat paint variants (carpaint texture) + trim materials */
    carPaint0: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.66, 0.115, 0.018], metallic: 0.72, roughness: 1.38, emissive: [0, 0, 0], castShadow: true },
    carPaint1: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.022, 0.34, 0.44], metallic: 0.72, roughness: 1.38, emissive: [0, 0, 0], castShadow: true },
    carPaint2: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.66, 0.048, 0.026], metallic: 0.72, roughness: 1.38, emissive: [0, 0, 0], castShadow: true },
    carPaint3: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.66, 0.40, 0.028], metallic: 0.72, roughness: 1.38, emissive: [0, 0, 0], castShadow: true },
    carPaint4: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.31, 0.08, 0.56], metallic: 0.72, roughness: 1.38, emissive: [0, 0, 0], castShadow: true },
    carCarbon: { tex: null,       uvScale: [1, 1], baseColor: [0.024, 0.025, 0.030], metallic: 0.45, roughness: 0.42, emissive: [0, 0, 0], castShadow: true },
    carGlass:  { tex: null,       uvScale: [1, 1], baseColor: [0.016, 0.024, 0.034], metallic: 0.35, roughness: 0.06, emissive: [0, 0, 0], castShadow: false },
    carTire:   { tex: null,       uvScale: [1, 1], baseColor: [0.032, 0.032, 0.035], metallic: 0, roughness: 0.92, emissive: [0, 0, 0], castShadow: true },
    carRim:    { tex: null,       uvScale: [1, 1], baseColor: [1.55, 1.58, 1.68], metallic: 0.30, roughness: 0.36, emissive: [0, 0, 0], castShadow: true },
    carBarrel: { tex: null,       uvScale: [1, 1], baseColor: [0.030, 0.030, 0.036], metallic: 0.15, roughness: 0.62, emissive: [0, 0, 0], castShadow: true },
    carChrome: { tex: null,       uvScale: [1, 1], baseColor: [0.85, 0.87, 0.92], metallic: 1, roughness: 0.14, emissive: [0, 0, 0], castShadow: true },
    /* livery accent paint (stripes / roof panels / fins) paired with each carPaint */
    carAccent0: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [1.05, 1.02, 0.94], metallic: 0.16, roughness: 0.95, emissive: [0, 0, 0], castShadow: true },
    carAccent1: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.95, 1.08, 1.12], metallic: 0.16, roughness: 0.95, emissive: [0, 0, 0], castShadow: true },
    carAccent2: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [1.10, 1.00, 0.84], metallic: 0.16, roughness: 0.95, emissive: [0, 0, 0], castShadow: true },
    carAccent3: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.032, 0.030, 0.028], metallic: 0.42, roughness: 0.9, emissive: [0, 0, 0], castShadow: true },
    carAccent4: { tex: 'carpaint', uvScale: [1 / 0.9, 1 / 0.9], baseColor: [0.92, 0.97, 1.15], metallic: 0.16, roughness: 0.95, emissive: [0, 0, 0], castShadow: true },
    carDark:    { tex: null,      uvScale: [1, 1], baseColor: [0.018, 0.018, 0.021], metallic: 0.1, roughness: 0.72, emissive: [0, 0, 0], castShadow: true },
    carDisc:    { tex: null,      uvScale: [1, 1], baseColor: [0.36, 0.36, 0.39], metallic: 0.5, roughness: 0.5, emissive: [0, 0, 0], castShadow: true },
    carCaliper: { tex: null,      uvScale: [1, 1], baseColor: [1.15, 0.42, 0.03], metallic: 0.15, roughness: 0.45, emissive: [0, 0, 0], castShadow: true }
  };

  /* ================= Track spline ================= */
  function buildTrack() {
    // closed loop around the desert basin; includes two chicanes and a long sweeping back section
    const control = [
      [0, 92], [30, 88], [58, 74], [82, 52], [80, 24], [60, 8], [48, -14], [66, -34],
      [84, -54], [66, -80], [36, -90], [4, -92], [-26, -86], [-40, -62], [-32, -36], [-48, -14],
      [-76, -2], [-92, 26], [-82, 56], [-54, 76], [-26, 88]
    ];
    const sub = 24, nc = control.length;
    const pts = [];
    for (let i = 0; i < nc; i++) {
      const p0 = control[(i - 1 + nc) % nc], p1 = control[i], p2 = control[(i + 1) % nc], p3 = control[(i + 2) % nc];
      for (let j = 0; j < sub; j++) {
        const t = j / sub, t2 = t * t, t3 = t2 * t;
        const x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
        const z = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
        pts.push({ x, z });
      }
    }
    const N = pts.length;
    const samples = new Array(N);
    let total = 0;
    for (let i = 0; i < N; i++) {
      const prev = pts[(i - 1 + N) % N], cur = pts[i], next = pts[(i + 1) % N];
      let tx = next.x - prev.x, tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      const y = terrainHeight(cur.x, cur.z) + TRACK_LIFT;
      const segLen = i > 0 ? Math.hypot(cur.x - pts[i - 1].x, cur.z - pts[i - 1].z) : 0;
      if (i > 0) total += segLen;
      samples[i] = {
        x: cur.x, z: cur.z, y, tx, tz, rx: tz, rz: -tx,
        s: total, dist: segLen, curv: 0
      };
    }
    const last = samples[N - 1];
    const closeLen = Math.hypot(samples[0].x - last.x, samples[0].z - last.z);
    const L = total + closeLen;
    for (let i = 0; i < N; i++) {
      const nxt = samples[(i + 1) % N];
      const ds = i === N - 1 ? closeLen : (nxt.s - samples[i].s);
      const cross = samples[i].tx * nxt.tz - samples[i].tz * nxt.tx;
      const dot = samples[i].tx * nxt.tx + samples[i].tz * nxt.tz;
      const ang = Math.atan2(cross, dot);
      samples[i].curv = ang / Math.max(ds, 0.01);
      samples[i].dist = ds;
    }

    const wrapS = (s) => ((s % L) + L) % L;

    function sampleAt(s) {
      s = wrapS(s);
      const f = (s / L) * N;
      const i0 = Math.floor(f) % N, i1 = (i0 + 1) % N;
      const t = f - Math.floor(f);
      const a = samples[i0], b = samples[i1];
      const tx = a.tx + (b.tx - a.tx) * t, tz = a.tz + (b.tz - a.tz) * t;
      const tl = Math.hypot(tx, tz) || 1;
      const ntx = tx / tl, ntz = tz / tl;
      return {
        x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t,
        y: a.y + (b.y - a.y) * t,
        tx: ntx, tz: ntz, rx: ntz, rz: -ntx,
        yaw: Math.atan2(ntx, ntz),
        curv: a.curv + (b.curv - a.curv) * t,
        s
      };
    }

    function nearest(x, z, hint) {
      let best = -1, bestD = 1e18;
      if (hint >= 0 && hint < N) {
        for (let k = -14; k <= 14; k++) {
          const i = ((hint + k) % N + N) % N;
          const sm = samples[i];
          const dx = x - sm.x, dz = z - sm.z;
          const d = dx * dx + dz * dz;
          if (d < bestD) { bestD = d; best = i; }
        }
        if (bestD > 60 * 60) { best = -1; bestD = 1e18; }
      }
      if (best < 0) {
        for (let i = 0; i < N; i++) {
          const sm = samples[i];
          const dx = x - sm.x, dz = z - sm.z;
          const d = dx * dx + dz * dz;
          if (d < bestD) { bestD = d; best = i; }
        }
      }
      const sm = samples[best];
      const dx = x - sm.x, dz = z - sm.z;
      const along = dx * sm.tx + dz * sm.tz;
      const lateral = dx * sm.rx + dz * sm.rz;
      let s = wrapS(sm.s + along);
      return {
        index: best, s, lateral,
        y: sm.y, tx: sm.tx, tz: sm.tz, rx: sm.rx, rz: sm.rz,
        x: sm.x, yaw: Math.atan2(sm.tx, sm.tz)
      };
    }

    return { samples, length: L, halfWidth: TRACK_HALF, kerbOut: KERB_OUT, sampleAt, nearest, wrapS, control };
  }

  /* ---------------- Track ribbon mesh ---------------- */
  function buildTrackMesh(track) {
    const { samples, length } = track;
    const N = samples.length;
    const m = Geom.emptyMesh();
    const cols = 4;                    // 5 lateral vertices across the asphalt
    const e = 0.6;
    for (let j = 0; j <= N; j++) {
      const sm = samples[j % N];
      const sCoord = j === N ? length : sm.s;
      for (let c = 0; c <= cols; c++) {
        const off = -TRACK_HALF + (c / cols) * TRACK_HALF * 2;
        const x = sm.x + sm.rx * off, z = sm.z + sm.rz * off;
        const h = terrainHeight(x, z);
        const dhdx = (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e);
        const dhdz = (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
        const n = vec3.normalize([-dhdx, 1, -dhdz]);
        // tangent along +u (lateral right)
        const t = vec3.normalize([sm.rx, dhdx * sm.rx + dhdz * sm.rz, sm.rz]);
        m.positions.push(x, h + TRACK_LIFT, z);
        m.normals.push(n[0], n[1], n[2]);
        m.uvs.push(off, sCoord);
        m.tangents.push(t[0], t[1], t[2], -1);
      }
    }
    const row = cols + 1;
    for (let j = 0; j < N; j++) {
      for (let c = 0; c < cols; c++) {
        const a = j * row + c, b = a + 1, cc = a + row, d = cc + 1;
        m.indices.push(a, cc, b, b, cc, d);
      }
    }
    return m;
  }

  /* ---------------- Terrain mesh ---------------- */
  function buildTerrainMesh() {
    const size = 265, seg = 150;
    const m = Geom.emptyMesh();
    const step = (size * 2) / seg;
    const cols = seg + 1;
    const e = 0.5;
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

  /* ---------------- Conforming puddle mesh (water material) ---------------- */
  function buildPuddle(cx, cz, rx, rz, yaw, seed) {
    const m = Geom.emptyMesh();
    const rings = 5, seg = 28;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const shape = (a) => 1 + 0.16 * Math.sin(a * 3 + seed) + 0.09 * Math.sin(a * 5 - seed * 2.3);
    const put = (x, z) => {
      const y = terrainHeight(x, z) + TRACK_LIFT + 0.018;
      const e = 0.4;
      const dhdx = (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e);
      const dhdz = (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
      const n = vec3.normalize([-dhdx, 1, -dhdz]);
      m.positions.push(x, y, z);
      m.normals.push(n[0], n[1], n[2]);
      m.uvs.push(x, z);
      m.tangents.push(1, dhdx, 0, -1);
    };
    put(cx, cz);
    for (let r = 1; r <= rings; r++) {
      const rr = r / rings;
      for (let s = 0; s <= seg; s++) {
        const a = (s / seg) * PI * 2;
        const k = shape(a) * rr;
        const lx = Math.cos(a) * rx * k, lz = Math.sin(a) * rz * k;
        put(cx + lx * cosY - lz * sinY, cz + lx * sinY + lz * cosY);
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

  /* ================= Build ================= */
  function build(gl) {
    const track = buildTrack();
    const L = track.length;
    const colliders = { obbs: [], cylinders: [] };
    const giModels = [];
    const builders = {};
    const specials = [];
    const lights = [];

    const builder = (name) => {
      if (!builders[name]) builders[name] = new Geom.Builder();
      return builders[name];
    };
    const giInfo = (mat) => GI_MAT_INFO[mat] || { color: [0.3, 0.3, 0.3], style: 0 };

    function group(x, z, yaw, yOff = 0) {
      const y = terrainHeight(x, z) + yOff;
      return { x, y, z, yaw, M: m4.compose(x, y, z, 0, yaw, 0) };
    }
    function worldOf(g, lx, ly, lz) { return m4.transformPoint(g.M, [lx, ly, lz]); }
    function addGIBox(cx, cy, cz, w, h, d, yaw, mat) {
      const info = giInfo(mat);
      giModels.push({ shape: 'box', cx, cy, cz, hx: w / 2, hy: h / 2, hz: d / 2, yaw, color: info.color, style: info.style, emissive: null, emissiveIntensity: 0 });
    }
    function addGIEmissiveBox(cx, cy, cz, w, h, d, yaw, color, intensity) {
      giModels.push({ shape: 'box', cx, cy, cz, hx: w / 2, hy: h / 2, hz: d / 2, yaw, color: [0, 0, 0], style: 1, emissive: color, emissiveIntensity: intensity });
    }
    function addBoxLocal(g, mat, lx, ly, lz, w, h, d, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0);
      builder(mat).add(Geom.box(w, h, d), m4.mul(g.M, local), { uvScale: opts.uvScale });
      if (opts.collider) {
        const c = worldOf(g, lx, ly, lz);
        const yawW = g.yaw + (opts.ry || 0);
        colliders.obbs.push({ type: 'obb', cx: c[0], cy: c[1], cz: c[2], hx: w / 2, hy: h / 2, hz: d / 2, yaw: yawW });
        addGIBox(c[0], c[1], c[2], w, h, d, yawW, mat);
      }
    }
    function addCylLocal(g, mat, lx, ly, lz, rTop, rBot, h, seg = 14, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0);
      builder(mat).add(Geom.cylinder(rTop, rBot, h, seg, opts.caps !== false), m4.mul(g.M, local));
      if (opts.collider) {
        const c = worldOf(g, lx, ly, lz);
        const r = Math.max(rTop, rBot);
        colliders.cylinders.push({ type: 'circle', cx: c[0], cy: c[1], cz: c[2], r, hy: h / 2 });
        const info = giInfo(mat);
        giModels.push({ shape: 'cylinder', cx: c[0], cy: c[1], cz: c[2], hx: r, hy: h / 2, hz: r, yaw: 0, color: info.color, style: info.style, emissive: null, emissiveIntensity: 0 });
      }
    }
    function addSphereLocal(g, mat, lx, ly, lz, r, opts = {}) {
      const local = m4.compose(lx, ly, lz, opts.rx || 0, opts.ry || 0, opts.rz || 0, opts.sx || 1, opts.sy || 1, opts.sz || 1);
      builder(mat).add(Geom.sphere(r, opts.wSeg || 12, opts.hSeg || 8), m4.mul(g.M, local));
    }

    /* group aligned to the track at arc-length s: local X = track right, local Z = forward */
    function trackGroup(s, yOff = 0) {
      const f = track.sampleAt(s);
      const y = terrainHeight(f.x, f.z) + yOff;
      const yaw = Math.atan2(f.tx, f.tz);
      return {
        x: f.x, y, z: f.z, yaw, s, f,
        M: m4.compose(f.x, y, f.z, 0, yaw, 0)
      };
    }
    function infieldSide(s) {
      const f = track.sampleAt(s);
      // dot(right, direction to origin)
      return (f.rx * (-f.x) + f.rz * (-f.z)) >= 0 ? 1 : -1;
    }
    function distToTrack(x, z) {
      return Math.abs(track.nearest(x, z, -1).lateral);
    }

    /* ================= 1. Terrain + track + puddles + kerbs ================= */
    const terrainMesh = Geom.uploadMeshArrays(gl, buildTerrainMesh());
    specials.push({ material: 'terrain', mesh: terrainMesh, castShadow: true });
    const trackMesh = Geom.uploadMeshArrays(gl, buildTrackMesh(track));
    specials.push({ material: 'track', mesh: trackMesh, castShadow: false });

    // kerbs: alternating red/white blocks along both edges
    for (let i = 0; i < track.samples.length; i += 2) {
      const a = track.samples[i];
      const b = track.samples[(i + 2) % track.samples.length];
      const midx = (a.x + b.x) * 0.5, midz = (a.z + b.z) * 0.5;
      const len = Math.hypot(b.x - a.x, b.z - a.z) + 0.04;
      const dirx = b.x - a.x, dirz = b.z - a.z;
      const yaw = Math.atan2(dirx, dirz);
      const rx = dirz / len, rz = -dirx / len;
      const mat = (i / 2) % 2 === 0 ? 'kerbRed' : 'kerbWhite';
      for (const side of [-1, 1]) {
        const ox = midx + rx * side * (TRACK_HALF + 0.38);
        const oz = midz + rz * side * (TRACK_HALF + 0.38);
        const y = terrainHeight(ox, oz) + TRACK_LIFT + 0.025;
        builder(mat).add(Geom.box(0.74, 0.07, len), m4.compose(ox, y, oz, 0, yaw, 0));
      }
    }
    // checkered start/finish line at s = 0
    {
      const g = trackGroup(0, 0.02);
      const cell = (TRACK_HALF * 2) / 10;
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 10; c++) {
          const mat = ((r + c) % 2 === 0) ? 'kerbWhite' : 'trackDark';
          addBoxLocal(g, mat, -TRACK_HALF + cell * (c + 0.5), 0.03, r === 0 ? 0.45 : -0.45, cell, 0.035, 0.86);
        }
      }
    }
    // wet patches / puddles on the circuit (strong SSR showcase)
    const puddleFrac = [
      [0.055, -1.6, 3.4, 1.5, 0.4, 1.3],
      [0.185, 1.8, 2.7, 1.3, -0.5, 2.2],
      [0.335, -1.2, 3.8, 1.6, 0.25, 3.1],
      [0.475, 2.0, 2.6, 1.2, 0.6, 4.4],
      [0.615, -1.8, 3.5, 1.45, -0.3, 5.2],
      [0.745, 1.1, 3.0, 1.35, 0.5, 6.3],
      [0.875, -0.8, 3.2, 1.4, -0.4, 7.1],
      [0.955, 1.9, 2.4, 1.15, 0.2, 8.0]
    ];
    for (const [frac, off, rx, rz, yawL, seed] of puddleFrac) {
      const f = track.sampleAt(frac * L);
      const cx = f.x + f.rx * off, cz = f.z + f.rz * off;
      const yaw = Math.atan2(f.tx, f.tz) + yawL;
      const mesh = Geom.uploadMeshArrays(gl, buildPuddle(cx, cz, rx, rz, yaw, seed));
      specials.push({ material: 'water', mesh, castShadow: false });
    }

    /* ================= 2. Start / finish gantry + paddock + grandstand ================= */
    const gateSpans = [];
    function addGantry(s, opts = {}) {
      const g = trackGroup(s);
      const span = opts.span || 9.0;
      const H = opts.height || 7.8;
      const lampMat = opts.cyan ? 'emissiveCyan' : 'emissiveAmber';
      // concrete bases + steel lattice columns
      for (const side of [-1, 1]) {
        addBoxLocal(g, 'concrete', side * span, 0.35, 0, 1.5, 0.9, 1.5, { collider: true });
        for (const lx of [-0.38, 0.38]) for (const lz of [-0.38, 0.38]) {
          addBoxLocal(g, 'metalDark', side * span + lx, 0.8 + (H - 1.4) / 2, lz, 0.14, H - 1.4, 0.14);
        }
        for (let y = 2.0; y < H - 0.6; y += 1.7) {
          addBoxLocal(g, 'metalDark', side * span, y, 0.4, 0.82, 0.08, 0.08);
          addBoxLocal(g, 'metalDark', side * span, y, -0.4, 0.82, 0.08, 0.08);
          addBoxLocal(g, 'metalDark', side * span + 0.4, y, 0, 0.08, 0.08, 0.82);
        }
      }
      // truss deck + diagonal face beams
      addBoxLocal(g, 'metalDark', 0, H, 0.45, span * 2 + 0.5, 0.32, 0.34);
      addBoxLocal(g, 'metalDark', 0, H, -0.45, span * 2 + 0.5, 0.32, 0.34);
      addBoxLocal(g, 'metalDark', 0, H + 1.25, 0.45, span * 2 + 0.5, 0.3, 0.32);
      addBoxLocal(g, 'metalDark', 0, H + 1.25, -0.45, span * 2 + 0.5, 0.3, 0.32);
      const bays = 12;
      for (let i = 0; i <= bays; i++) {
        const bx = -span + (i / bays) * span * 2;
        addBoxLocal(g, 'metalDark', bx, H + 0.62, 0.45, 0.14, 1.3, 0.14);
        addBoxLocal(g, 'metalDark', bx, H + 0.62, -0.45, 0.14, 1.3, 0.14);
        if (i < bays) {
          const bx2 = -span + ((i + 1) / bays) * span * 2;
          const len = Math.hypot(bx2 - bx, 1.15);
          const ang = Math.atan2(1.15, bx2 - bx) * (i % 2 === 0 ? 1 : -1);
          addBoxLocal(g, 'metalDark', (bx + bx2) / 2, H + 0.62, 0.45, len, 0.08, 0.08, { rz: ang });
        }
      }
      // luminous strips under the deck + hanging lamps
      addBoxLocal(g, lampMat, 0, H - 0.25, 0, span * 2 - 1.5, 0.09, 0.26);
      for (const lx of (opts.lamps || [-span * 0.55, 0, span * 0.55])) {
        addBoxLocal(g, 'metalDark', lx, H - 0.55, 0, 0.9, 0.18, 0.44);
        addBoxLocal(g, 'emissiveAmber', lx, H - 0.66, 0, 0.72, 0.06, 0.3);
        const lp = worldOf(g, lx, H - 0.9, 0);
        lights.push({ pos: lp, color: [1.0, 0.52, 0.2], intensity: opts.lightIntensity || 16, radius: 15 });
        const lc = worldOf(g, lx, H - 0.66, 0);
        addGIEmissiveBox(lc[0], lc[1], lc[2], 0.72, 0.07, 0.3, g.yaw, [1.0, 0.45, 0.12], 4.5);
      }
      // GI occluder deck + columns
      const dc = worldOf(g, 0, H + 0.62, 0);
      addGIBox(dc[0], dc[1], dc[2], span * 2 + 0.5, 1.3, 1.2, g.yaw, 'metalDark');
      for (const side of [-1, 1]) {
        const cc = worldOf(g, side * span, 1.5, 0);
        addGIBox(cc[0], cc[1], cc[2], 1.2, 3.0, 1.2, g.yaw, 'metalDark');
      }
      gateSpans.push({ s, span });
      return g;
    }

    // main start/finish gantry (s = 0) + rear gate on the back straight
    addGantry(0, { span: 9.2, height: 8.2, lamps: [-5.2, 0, 5.2], lightIntensity: 18 });
    addGantry(L * 0.50, { span: 8.8, height: 7.6, cyan: true, lamps: [-4.8, 4.8], lightIntensity: 10 });
    addGantry(L * 0.80, { span: 8.8, height: 7.4, lamps: [-4.8, 4.8], lightIntensity: 9 });

    // paddock / pit building along the start straight (infield side)
    {
      const s = L - 22;
      const side = infieldSide(s);
      const g = trackGroup(s);
      const lat = side * (TRACK_HALF + 12.5);
      addBoxLocal(g, 'concrete', lat, 2.75 - 0.35, 0, 10.0, 5.5, 34.0, { collider: true });
      addBoxLocal(g, 'metalDark', lat, 5.42, 0, 10.8, 0.35, 35.0);
      addBoxLocal(g, 'concrete', lat, 5.9, -8.0, 6.0, 1.1, 12.0);
      // glowing garage doors facing the track
      for (const dz of [-12.0, -6.8, -1.6, 3.6, 8.8, 14.0]) {
        addBoxLocal(g, 'emissiveAmber', lat - side * 5.06, 1.55, dz, 0.12, 2.9, 3.8);
      }
      addBoxLocal(g, 'emissiveCyan', lat - side * 5.07, 4.65, 4.0, 0.1, 0.34, 12.0);
      // sign mast
      addCylLocal(g, 'metalDark', lat - side * 4.0, 8.2, -13.0, 0.08, 0.12, 4.6);
      addBoxLocal(g, 'emissiveRed', lat - side * 4.0, 10.55, -13.0, 0.22, 0.22, 0.22);
      const dl = worldOf(g, lat - side * 7.5, 4.2, 0);
      lights.push({ pos: dl, color: [1.0, 0.5, 0.2], intensity: 14, radius: 16 });
      const ec = worldOf(g, lat - side * 5.1, 1.7, 1.0);
      addGIEmissiveBox(ec[0], ec[1], ec[2], 0.2, 2.9, 26.0, g.yaw, [1.0, 0.42, 0.12], 2.6);
    }
    // grandstand opposite the pit building (outside)
    {
      const s = L - 24;
      const side = -infieldSide(s);
      const g = trackGroup(s);
      const lat = side * (TRACK_HALF + 11.5);
      for (let step = 0; step < 4; step++) {
        addBoxLocal(g, 'concrete', lat + side * step * 1.45, 0.45 + step * 0.7, 0, 1.6, 0.9 + step * 1.4, 30.0, step === 0 ? { collider: true } : {});
      }
      addBoxLocal(g, 'metalDark', lat + side * 5.4, 8.4, 0, 8.6, 0.3, 31.0, { ry: 0 });
      for (const dz of [-14, -7, 0, 7, 14]) addBoxLocal(g, 'metalDark', lat + side * 1.4, 4.3, dz, 0.18, 6.0, 0.18);
      addBoxLocal(g, 'emissiveCyan', lat - side * 0.35, 7.9, 0, 0.12, 0.28, 26.0);
      // canopy support columns
      for (const dz of [-14, -7, 0, 7, 14]) {
        addCylLocal(g, 'metalDark', lat - side * 0.6, 4.1, dz, 0.13, 0.16, 8.2, 10, { collider: true });
      }
    }

    /* ================= 3. Trackside props: light poles, barriers, containers, silos, rocks ================= */
    // light poles around the circuit
    const poleFracs = [0.09, 0.20, 0.31, 0.43, 0.55, 0.67, 0.78, 0.90];
    poleFracs.forEach((frac, idx) => {
      const s = frac * L;
      const side = idx % 2 === 0 ? infieldSide(s) : -infieldSide(s);
      const g = trackGroup(s);
      const lat = side * (TRACK_HALF + 4.6);
      addCylLocal(g, 'metalDark', lat, 3.55, 0, 0.1, 0.16, 7.1, 10, { collider: true });
      addBoxLocal(g, 'metalDark', lat - side * 0.75, 7.05, 0, 1.6, 0.12, 0.12);
      addBoxLocal(g, 'emissiveAmber', lat - side * 1.42, 6.92, 0, 0.62, 0.08, 0.28);
      if (idx === 2 || idx === 5) {
        const lc = worldOf(g, lat - side * 1.42, 6.9, 0);
        addGIEmissiveBox(lc[0], lc[1], lc[2], 0.62, 0.08, 0.28, g.yaw, [1.0, 0.45, 0.12], 4.0);
        lights.push({ pos: lc, color: [1.0, 0.52, 0.2], intensity: 11, radius: 13 });
      }
    });

    // concrete barriers on corner exits
    const barrierFracs = [0.115, 0.155, 0.29, 0.37, 0.455, 0.54, 0.595, 0.69, 0.765, 0.845, 0.905, 0.965];
    barrierFracs.forEach((frac, i) => {
      const s = frac * L;
      const side = (i % 3 === 0) ? infieldSide(s) : -infieldSide(s);
      const g = trackGroup(s);
      addBoxLocal(g, 'concrete', side * (TRACK_HALF + 3.9), 0.48, 0, 0.46, 1.0, 3.0, { collider: true });
      addBoxLocal(g, 'concrete', side * (TRACK_HALF + 3.9), 1.0, 0, 0.34, 0.16, 2.5);
    });

    // barrels / tire stacks near some corners
    const barrelSpots = [
      [0.10, 1, 8.6], [0.105, 1, 9.6], [0.11, 1, 8.6],
      [0.33, -1, 8.8], [0.336, -1, 9.7],
      [0.56, 1, 8.9], [0.566, 1, 9.8], [0.572, 1, 8.8],
      [0.79, -1, 8.7], [0.797, -1, 9.6],
      [0.93, 1, 8.6], [0.936, 1, 9.5]
    ];
    for (const [frac, side, lat] of barrelSpots) {
      const s = frac * L;
      const g = trackGroup(s);
      addCylLocal(g, (Math.round(frac * 1000) % 2) ? 'rust' : 'paintTeal', side * lat, 0.46, 0, 0.32, 0.32, 0.96, 12, { collider: true });
    }

    // containers in the infield & outer service areas (far from the track corridor)
    const containerSpots = [
      [-12, 16, 0.55, 'rust'], [10, 20, -0.35, 'paintTeal'], [-15, -12, 0.9, 'paintTeal'],
      [14, -14, -0.7, 'rust'], [0, -30, 0.18, 'rust'], [24, 2, 0.25, 'paintTeal'],
      [103, 22, 0.5, 'rust'], [-100, -44, -0.5, 'paintTeal'], [48, 106, 0.15, 'rust']
    ];
    for (const [x, z, yaw, mat] of containerSpots) {
      if (distToTrack(x, z) < 12.5) continue;
      const g = group(x, z, yaw);
      addBoxLocal(g, mat, 0, 1.15, 0, 6.0, 2.6, 2.5, { collider: true });
      for (const sx of [-2.95, 2.95]) for (const sz of [-1.22, 1.22]) {
        addBoxLocal(g, 'metalDark', sx, 1.15, sz, 0.14, 2.62, 0.14);
      }
      addBoxLocal(g, 'metalDark', 0, 2.46, 1.22, 6.05, 0.12, 0.14);
      addBoxLocal(g, 'metalDark', 0, 2.46, -1.22, 6.05, 0.12, 0.14);
    }

    // silos & storage tanks in the infield / outer ring
    const siloSpots = [
      [-22, 2, 3.0, 8.4, 'rust'], [19, -2, 2.4, 6.4, 'paintTeal'],
      [42, 96, 2.8, 7.2, 'rust'], [-96, 44, 2.6, 6.8, 'paintTeal']
    ];
    for (const [x, z, r, h, mat] of siloSpots) {
      if (distToTrack(x, z) < r + 9.5) continue;
      const g = group(x, z, 0);
      addCylLocal(g, mat, 0, h / 2 - 0.3, 0, r, r, h, 22, { collider: true });
      for (const by of [h * 0.25, h * 0.55, h * 0.82]) {
        addCylLocal(g, 'metalDark', 0, by - 0.3, 0, r + 0.06, r + 0.06, 0.16, 22, { caps: false });
      }
      addCylLocal(g, 'metalDark', 0, h - 0.2, 0, r + 0.08, r + 0.08, 0.22, 22);
      addCylLocal(g, 'metalDark', 0, h + 0.35, 0, 0.24, 0.55, 0.6, 10);
      addSphereLocal(g, 'emissiveRed', 0, h + 0.78, 0, 0.1, { wSeg: 8, hSeg: 6 });
    }

    // radio mast landmark in the infield
    {
      const g = group(-2, -2, 0.3);
      addCylLocal(g, 'metalDark', 0, 8.2, 0, 0.12, 0.26, 16.4, 10, { collider: true });
      for (const [ly, ry] of [[6.5, 0.5], [9.2, -0.4], [11.8, 0.8], [14.0, 0.2]]) {
        addBoxLocal(g, 'metalDark', 0, ly, 0, 3.2 - (ly - 6.5) * 0.14, 0.07, 0.07, { ry });
      }
      addSphereLocal(g, 'emissiveRed', 0, 16.55, 0, 0.15, { wSeg: 8, hSeg: 6 });
    }

    // crates near the paddock
    const crateSpots = [[-6, 24, 1.2, 0.3, 'paintTeal'], [-5, 25.4, 1.0, 0.8, 'rust'], [6, 30, 1.1, -0.4, 'rust'], [-20, 12, 1.15, 0.5, 'paintTeal']];
    for (const [x, z, size, yaw, mat] of crateSpots) {
      if (distToTrack(x, z) < 10) continue;
      const g = group(x, z, yaw);
      addBoxLocal(g, mat, 0, size / 2 - 0.06, 0, size, size, size, { collider: true });
      addBoxLocal(g, 'metalDark', 0, size - 0.04, 0, size * 0.9, 0.07, size * 0.9);
    }

    // rocks: infield boulders + outer rim clusters
    const rockProtos = [];
    for (let i = 0; i < 6; i++) rockProtos.push(Geom.rock(i + 1, 2, 0.34));
    function addRock(proto, x, z, s, sy, yaw, sink, withCollider) {
      const y = terrainHeight(x, z) + s * 0.45 - sink;
      builder('rock').add(rockProtos[proto % rockProtos.length], m4.compose(x, y, z, 0, yaw, 0, s, sy, s));
      if (withCollider) {
        colliders.cylinders.push({ type: 'circle', cx: x, cy: y, cz: z, r: s * 0.78, hy: s * 0.85 });
        giModels.push({ shape: 'ellipsoid', cx: x, cy: y, cz: z, hx: s * 0.82, hy: s * 0.9 * sy, hz: s * 0.82, yaw: 0, color: giInfo('rock').color, style: 4, emissive: null, emissiveIntensity: 0 });
      }
    }
    const innerRocks = [[-24, 22, 2.2, 0.4], [12, 28, 1.8, 1.1], [26, 12, 2.4, -0.5], [-28, -14, 2.6, 0.7], [8, -22, 1.9, 1.4], [-8, -14, 1.4, 0.2], [30, -20, 2.4, 0.9], [-30, 24, 1.8, 1.7]];
    innerRocks.forEach(([x, z, s, yaw], i) => {
      if (distToTrack(x, z) > s + 8.5) addRock(i, x, z, s, 0.95 + (i % 3) * 0.15, yaw, 0.2, true);
    });
    // outer ring boulders (just beyond & near the track outside; colliders when inside drivable radius)
    for (let i = 0; i < 34; i++) {
      const a = i * 2.399 + 0.7;
      const r = 100 + ((i * 13) % 9) * 4.5;
      const s = 1.4 + ((i * 7) % 6) * 0.65;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (distToTrack(x, z) < s + 10.5) continue;
      addRock(i % 6, x, z, s, 0.95 + (i % 4) * 0.14, i * 1.1, 0.3, r < DRIVABLE_RADIUS + 2);
    }
    // big rim spires / canyon chunks (non-colliding scenery outside the drivable basin)
    for (let i = 0; i < 26; i++) {
      const a = i * 2.15 + 0.5;
      const r = 132 + ((i * 11) % 8) * 9.0;
      const s = 5.5 + ((i * 5) % 7) * 1.8;
      addRock((i * 2) % 6, Math.cos(a) * r, Math.sin(a) * r, s, 1.2 + (i % 3) * 0.35, i * 0.8, 1.4, false);
    }

    // distant silhouette masts on the rim
    for (const [x, z, h] of [[-98, -120, 16], [120, -96, 18], [80, 140, 14], [-136, 64, 17]]) {
      const y = terrainHeight(x, z);
      builder('metalDark').add(Geom.cylinder(0.12, 0.26, h, 6), m4.compose(x, y + h / 2, z, 0, 0, 0));
      builder('emissiveRed').add(Geom.sphere(0.2, 6, 4), m4.compose(x, y + h + 0.1, z, 0, 0, 0));
    }

    /* ================= GPU upload ================= */
    const staticBatches = [];
    for (const name of Object.keys(builders)) {
      const mesh = builders[name].build(gl);
      staticBatches.push({ material: name, mesh, castShadow: MATERIALS[name].castShadow, count: mesh.count });
    }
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
      terrainHeight,
      track,
      trackLift: TRACK_LIFT,
      drivableRadius: DRIVABLE_RADIUS
    };
  }

  window.Scene = { build, terrainHeight, MATERIALS, SUN_DIR, computeSunLight, TRACK_LIFT };
})();
