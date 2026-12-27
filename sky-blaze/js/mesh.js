/* Procedural 3D ship meshes with per-vertex colour + emissive weight (no textures) */
(function () {
  'use strict';
  const { m4 } = window.M;

  function empty() { return { positions: [], normals: [], indices: [] }; }

  function pushTri(out, a, b, c, n) {
    const base = out.positions.length / 3;
    out.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    out.normals.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
    out.indices.push(base, base + 1, base + 2);
  }

  function addFace(out, o, U, V) {
    const n = window.M.vec3.normalize(window.M.vec3.cross(U, V));
    const p0 = o, p1 = [o[0] + U[0], o[1] + U[1], o[2] + U[2]];
    const p2 = [p1[0] + V[0], p1[1] + V[1], p1[2] + V[2]];
    const p3 = [o[0] + V[0], o[1] + V[1], o[2] + V[2]];
    pushTri(out, p0, p1, p2, n);
    pushTri(out, p0, p2, p3, n);
  }

  function box(w, h, d) {
    const m = empty();
    const hw = w / 2, hh = h / 2, hd = d / 2;
    addFace(m, [hw, -hh, hd], [0, 0, -d], [0, h, 0]);
    addFace(m, [-hw, -hh, -hd], [0, 0, d], [0, h, 0]);
    addFace(m, [-hw, hh, hd], [w, 0, 0], [0, 0, -d]);
    addFace(m, [-hw, -hh, -hd], [w, 0, 0], [0, 0, d]);
    addFace(m, [-hw, -hh, hd], [w, 0, 0], [0, h, 0]);
    addFace(m, [hw, -hh, -hd], [-w, 0, 0], [0, h, 0]);
    return m;
  }

  function cylinder(rTop, rBot, h, seg = 12) {
    const m = empty();
    const bottom = -h / 2, top = h / 2;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const nx0 = h * c0, ny = rBot - rTop, nz0 = h * s0;
      const nl0 = Math.hypot(nx0, ny, nz0) || 1;
      const nx1 = h * c1, nz1 = h * s1;
      const nl1 = Math.hypot(nx1, ny, nz1) || 1;
      const b0 = [rBot * c0, bottom, rBot * s0], t0 = [rTop * c0, top, rTop * s0];
      const b1 = [rBot * c1, bottom, rBot * s1], t1 = [rTop * c1, top, rTop * s1];
      const n0 = [nx0 / nl0, ny / nl0, nz0 / nl0], n1 = [nx1 / nl1, ny / nl1, nz1 / nl1];
      // two triangles with per-vertex normals
      const base = m.positions.length / 3;
      m.positions.push(b0[0], b0[1], b0[2], t0[0], t0[1], t0[2], t1[0], t1[1], t1[2], b1[0], b1[1], b1[2]);
      m.normals.push(n0[0], n0[1], n0[2], n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n1[0], n1[1], n1[2]);
      m.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    if (rTop > 1e-4) {
      const base = m.positions.length / 3;
      m.positions.push(0, top, 0);
      m.normals.push(0, 1, 0);
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        m.positions.push(Math.cos(a) * rTop, top, Math.sin(a) * rTop);
        m.normals.push(0, 1, 0);
      }
      for (let i = 0; i < seg; i++) m.indices.push(base, base + 2 + i, base + 1 + i);
    }
    if (rBot > 1e-4) {
      const base = m.positions.length / 3;
      m.positions.push(0, bottom, 0);
      m.normals.push(0, -1, 0);
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        m.positions.push(Math.cos(a) * rBot, bottom, Math.sin(a) * rBot);
        m.normals.push(0, -1, 0);
      }
      for (let i = 0; i < seg; i++) m.indices.push(base, base + 1 + i, base + 2 + i);
    }
    return m;
  }

  function sphere(r, wSeg = 12, hSeg = 8) {
    const m = empty();
    for (let j = 0; j <= hSeg; j++) {
      const theta = (j / hSeg) * Math.PI;
      const st = Math.sin(theta), ct = Math.cos(theta);
      for (let i = 0; i <= wSeg; i++) {
        const phi = (i / wSeg) * Math.PI * 2;
        const nx = st * Math.cos(phi), ny = ct, nz = st * Math.sin(phi);
        m.positions.push(nx * r, ny * r, nz * r);
        m.normals.push(nx, ny, nz);
      }
    }
    const row = wSeg + 1;
    for (let j = 0; j < hSeg; j++) {
      for (let i = 0; i < wSeg; i++) {
        const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
        m.indices.push(a, b, c, b, d, c);
      }
    }
    return m;
  }

  class Builder {
    constructor() { this.pos = []; this.nor = []; this.col = []; this.idx = []; }
    get vertexCount() { return this.pos.length / 3; }
    add(prim, matrix, color, em = 0) {
      if (!matrix) matrix = m4.create();
      const nm = m4.normalMat3(matrix);
      const base = this.pos.length / 3;
      const P = prim.positions, N = prim.normals;
      const vc = P.length / 3;
      for (let i = 0; i < vc; i++) {
        const px = P[i * 3], py = P[i * 3 + 1], pz = P[i * 3 + 2];
        this.pos.push(
          matrix[0] * px + matrix[4] * py + matrix[8] * pz + matrix[12],
          matrix[1] * px + matrix[5] * py + matrix[9] * pz + matrix[13],
          matrix[2] * px + matrix[6] * py + matrix[10] * pz + matrix[14]
        );
        const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
        let tnx = nm[0] * nx + nm[3] * ny + nm[6] * nz;
        let tny = nm[1] * nx + nm[4] * ny + nm[7] * nz;
        let tnz = nm[2] * nx + nm[5] * ny + nm[8] * nz;
        const nl = Math.hypot(tnx, tny, tnz) || 1;
        this.nor.push(tnx / nl, tny / nl, tnz / nl);
        this.col.push(color[0], color[1], color[2], em);
      }
      const I = prim.indices;
      for (let i = 0; i < I.length; i++) this.idx.push(I[i] + base);
      return this;
    }
    build(gl) {
      const vc = this.pos.length / 3;
      const data = new Float32Array(vc * 10);
      for (let i = 0; i < vc; i++) {
        const o = i * 10;
        data[o] = this.pos[i * 3]; data[o + 1] = this.pos[i * 3 + 1]; data[o + 2] = this.pos[i * 3 + 2];
        data[o + 3] = this.nor[i * 3]; data[o + 4] = this.nor[i * 3 + 1]; data[o + 5] = this.nor[i * 3 + 2];
        data[o + 6] = this.col[i * 4]; data[o + 7] = this.col[i * 4 + 1]; data[o + 8] = this.col[i * 4 + 2]; data[o + 9] = this.col[i * 4 + 3];
      }
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 24);
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(this.idx), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao, count: this.idx.length };
    }
  }

  /* helper to add parts concisely */
  function partFactory(B) {
    const boxP = box(1, 1, 1), cylCache = new Map(), sphCache = new Map();
    const getCyl = (rt, rb, h, seg) => {
      const key = `${rt}|${rb}|${h}|${seg}`;
      if (!cylCache.has(key)) cylCache.set(key, cylinder(rt, rb, h, seg));
      return cylCache.get(key);
    };
    const getSph = (seg, rings) => {
      const key = `${seg}|${rings}`;
      if (!sphCache.has(key)) sphCache.set(key, sphere(1, seg, rings));
      return sphCache.get(key);
    };
    return {
      box(color, em, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
        B.add(boxP, m4.compose(x, y, z, rx, ry, rz, w, h, d), color, em);
      },
      cyl(color, em, x, y, z, rTop, rBot, h, rx = 0, ry = 0, rz = 0, seg = 10) {
        B.add(getCyl(rTop, rBot, h, seg), m4.compose(x, y, z, rx, ry, rz), color, em);
      },
      sphere(color, em, x, y, z, rx, ry, rz, sx, sy, sz, seg = 12, rings = 8) {
        B.add(getSph(seg, rings), m4.compose(x, y, z, rx, ry, rz, sx, sy, sz), color, em);
      }
    };
  }

  /* ---------------- ship builders ---------------- */
  const HULL_WHITE = [0.56, 0.64, 0.82];
  const HULL_BLUE = [0.14, 0.28, 0.56];
  const HULL_DARK = [0.10, 0.13, 0.20];
  const CYAN = [0.18, 0.78, 1.0];
  const ORANGE = [1.0, 0.42, 0.10];
  const MAGENTA = [1.0, 0.20, 0.72];
  const RED = [1.0, 0.16, 0.12];

  function buildPlayer() {
    const b = new Builder(), p = partFactory(b);
    // main fuselage
    p.box(HULL_WHITE, 0, 0, 0.15, 0, 0.52, 1.8, 0.34);
    p.cyl(HULL_WHITE, 0, 0, 1.35, 0, 0.03, 0.28, 0.9, 0, 0, 0, 8);      // nose cone
    p.box(HULL_BLUE, 0, 0, -0.88, 0, 0.68, 0.78, 0.38);
    p.box(HULL_DARK, 0, 0, -1.28, 0, 0.42, 0.18, 0.30);
    // cockpit canopy
    p.sphere([0.05, 0.34, 0.62], 1.3, 0, 0.42, 0.19, 0, 0, 0, 0.22, 0.42, 0.17, 12, 8);
    p.box(HULL_DARK, 0, 0, 0.92, 0.02, 0.14, 0.5, 0.12);
    // wings (forward swept) + wingtip blades
    for (const s of [-1, 1]) {
      p.box(HULL_BLUE, 0, s * 0.92, -0.22, -0.02, 1.6, 0.52, 0.075, 0, 0, s * 0.26);
      p.box(HULL_WHITE, 0, s * 1.68, 0.06, -0.04, 0.72, 0.32, 0.06, 0, 0, s * 0.44);
      // glowing wing stripe
      p.box(CYAN, 3.2, s * 0.92, 0.02, 0.03, 1.28, 0.075, 0.08, 0, 0, s * 0.26);
      // wingtip cannon pod + muzzle light
      p.box(HULL_DARK, 0, s * 1.92, -0.16, 0.02, 0.16, 0.95, 0.16);
      p.cyl(HULL_WHITE, 0, s * 1.92, 0.46, 0.02, 0.045, 0.07, 0.55, 0, 0, 0, 8);
      p.sphere(ORANGE, 4.0, s * 1.92, 0.74, 0.02, 0, 0, 0, 0.07, 0.07, 0.07, 8, 6);
      // vertical tail fins
      p.box(HULL_BLUE, 0, s * 0.34, -1.02, -0.18, 0.07, 0.55, 0.5, 0, 0, s * 0.2);
      p.box(CYAN, 2.0, s * 0.36, -0.9, -0.02, 0.06, 0.06, 0.36, 0, 0, s * 0.2);
      // engine nacelles
      p.cyl(HULL_DARK, 0, s * 0.38, -1.0, -0.02, 0.18, 0.20, 0.78, 0, 0, 0, 10);
      p.cyl(HULL_BLUE, 0, s * 0.38, -0.62, -0.02, 0.215, 0.215, 0.16, 0, 0, 0, 10);
      p.cyl(CYAN, 3.5, s * 0.38, -1.40, -0.02, 0.155, 0.155, 0.06, 0, 0, 0, 10);
      p.sphere(CYAN, 4.5, s * 0.38, -1.45, -0.02, 0, 0, 0, 0.12, 0.14, 0.12, 8, 6);
    }
    // spine + intake details
    p.box(HULL_WHITE, 0, 0, 0.2, 0.2, 0.12, 1.0, 0.08);
    p.box(CYAN, 2.6, 0, 0.22, 0.25, 0.06, 0.6, 0.04);
    p.box(HULL_DARK, 0, 0, -0.55, 0.18, 0.26, 0.25, 0.08);
    p.box(HULL_BLUE, 0, 0, -0.65, -0.2, 0.5, 0.32, 0.12);
    return b.build.bind(b);
  }

  function buildScout() {
    const b = new Builder(), p = partFactory(b);
    const RED_A = [0.62, 0.09, 0.12], DARK_R = [0.14, 0.09, 0.12], EDGE = [0.85, 0.28, 0.25];
    // nose points down (-Y)
    p.cyl(RED_A, 0, 0, -0.25, 0.02, 0.30, 0.035, 1.25, 0, 0, 0, 8);
    p.box(DARK_R, 0, 0, 0.42, 0, 0.46, 0.72, 0.30);
    p.box(EDGE, 0, 0, 0.78, 0.02, 0.28, 0.14, 0.26);
    for (const s of [-1, 1]) {
      p.box(RED_A, 0, s * 0.66, 0.34, 0, 1.0, 0.34, 0.065, 0, 0, s * 0.38);
      p.box(EDGE, 0, s * 1.09, 0.54, 0, 0.45, 0.16, 0.05, 0, 0, s * 0.55);
      p.box(RED, 2.6, s * 0.6, 0.2, 0.04, 0.7, 0.055, 0.07, 0, 0, s * 0.38);
      p.cyl(DARK_R, 0, s * 0.36, 0.78, -0.02, 0.085, 0.105, 0.42, 0, 0, 0, 8);
      p.sphere(ORANGE, 3.8, s * 0.36, 1.0, -0.02, 0, 0, 0, 0.075, 0.09, 0.075, 8, 6);
    }
    // glowing eye
    p.sphere([1.0, 0.48, 0.12], 4.2, 0, 0.16, 0.19, 0, 0, 0, 0.17, 0.15, 0.12, 10, 7);
    p.box(DARK_R, 0, 0, 0.48, 0.17, 0.3, 0.08, 0.05);
    return b.build.bind(b);
  }

  function buildWeaver() {
    const b = new Builder(), p = partFactory(b);
    const PLUM = [0.36, 0.12, 0.46], DARK = [0.12, 0.08, 0.18], PINK = [0.9, 0.45, 0.95];
    p.sphere(PLUM, 0.9, 0, 0.1, 0, 0, 0, 0, 0.5, 0.62, 0.34, 12, 8);
    p.box(DARK, 0, 0, 0.38, -0.02, 0.42, 0.55, 0.28);
    p.box(DARK, 0, 0, 0.68, 0.05, 0.24, 0.16, 0.2);
    for (const s of [-1, 1]) {
      // crescent forward-curving blades
      p.box(PLUM, 0, s * 0.72, 0.08, 0, 1.25, 0.5, 0.08, 0, 0, -s * 0.42);
      p.box(PINK, 0, s * 1.42, -0.26, 0, 0.85, 0.26, 0.065, 0, 0, -s * 0.68);
      p.box([1.0, 0.22, 0.82], 3.0, s * 0.66, 0.0, 0.05, 0.92, 0.08, 0.075, 0, 0, -s * 0.42);
      p.box([1.0, 0.22, 0.82], 3.0, s * 1.42, -0.22, 0.04, 0.6, 0.06, 0.06, 0, 0, -s * 0.68);
      p.sphere(ORANGE, 3.6, s * 0.55, 0.7, -0.04, 0, 0, 0, 0.09, 0.1, 0.09, 8, 6);
    }
    p.sphere([1.0, 0.28, 0.85], 4.4, 0, 0.12, 0.25, 0, 0, 0, 0.2, 0.22, 0.15, 10, 7);
    return b.build.bind(b);
  }

  function buildHeavy() {
    const b = new Builder(), p = partFactory(b);
    const STEEL = [0.30, 0.32, 0.37], DARK = [0.13, 0.14, 0.18], RUST = [0.5, 0.26, 0.12], GOLD = [0.78, 0.55, 0.2];
    p.box(STEEL, 0, 0, 0.05, 0, 1.55, 1.5, 0.75);
    p.box(DARK, 0, 0, 0.15, 0.3, 1.15, 0.85, 0.3);
    p.box(RUST, 0, 0, -0.55, 0.28, 1.25, 0.42, 0.28, 0.25, 0, 0);
    p.box(RUST, 0, 0, 0.82, -0.1, 1.7, 0.32, 0.7);
    p.sphere(STEEL, 0, 0, 0.78, 0.05, 0, 0, 0, 1.0, 0.42, 0.62, 12, 8);
    for (const s of [-1, 1]) {
      p.box(STEEL, 0, s * 1.08, 0.1, 0, 0.64, 1.15, 0.78);
      p.box(GOLD, 0, s * 1.1, 0.42, 0.36, 0.5, 0.22, 0.16);
      p.box(DARK, 0, s * 1.32, -0.25, 0.15, 0.32, 0.75, 0.4, 0, 0, s * 0.2);
      p.box([1.0, 0.5, 0.12], 2.6, s * 1.08, 0.0, 0.39, 0.4, 0.09, 0.05);
      // turret barrels pointing down
      p.cyl(DARK, 0, s * 0.5, -0.72, 0.3, 0.16, 0.2, 0.5, 0, 0, 0, 10);
      p.cyl(GOLD, 0, s * 0.5, -1.02, 0.3, 0.07, 0.09, 0.38, 0, 0, 0, 8);
      p.sphere(ORANGE, 3.4, s * 0.5, -1.2, 0.3, 0, 0, 0, 0.075, 0.075, 0.075, 8, 6);
      // engines
      p.cyl(DARK, 0, s * 0.82, 0.85, -0.15, 0.24, 0.28, 0.45, 0, 0, 0, 10);
      p.sphere(ORANGE, 4.0, s * 0.82, 1.09, -0.15, 0, 0, 0, 0.2, 0.14, 0.2, 8, 6);
      // hull ribs
      p.box(DARK, 0, s * 0.78, 0.3, 0.38, 0.12, 0.9, 0.1);
    }
    // reactor core
    p.cyl(GOLD, 0, 0, 0.12, 0.38, 0.48, 0.48, 0.14, Math.PI / 2, 0, 0, 14);
    p.sphere([1.0, 0.58, 0.12], 4.6, 0, 0.12, 0.43, 0, 0, 0, 0.36, 0.36, 0.24, 12, 8);
    return b.build.bind(b);
  }

  function buildKamikaze() {
    const b = new Builder(), p = partFactory(b);
    const BLACK = [0.10, 0.09, 0.13], CRIM = [0.6, 0.08, 0.1];
    p.cyl(BLACK, 0, 0, -0.45, 0.02, 0.24, 0.03, 1.65, 0, 0, 0, 8);
    p.box(CRIM, 0, 0, 0.38, 0, 0.38, 0.62, 0.26);
    p.sphere(RED, 4.2, 0, 0.12, 0.18, 0, 0, 0, 0.15, 0.24, 0.12, 8, 6);
    for (const s of [-1, 1]) {
      p.box(CRIM, 0, s * 0.6, 0.45, 0, 0.95, 0.22, 0.05, 0, 0, s * 0.52);
      p.box(RED, 3.0, s * 0.62, 0.4, 0.035, 0.75, 0.055, 0.055, 0, 0, s * 0.52);
      p.box(BLACK, 0, s * 0.28, 0.55, -0.1, 0.08, 0.7, 0.34, 0, 0, s * 0.25);
      p.sphere(RED, 4.4, s * 0.28, 0.98, -0.08, 0, 0, 0, 0.11, 0.22, 0.11, 8, 6);
    }
    return b.build.bind(b);
  }

  function buildElite() {
    const b = new Builder(), p = partFactory(b);
    const STEEL = [0.22, 0.24, 0.32], DARK = [0.10, 0.1, 0.16], GOLD = [0.82, 0.6, 0.22], VIOLET = [0.7, 0.32, 1.0];
    p.box(STEEL, 0, 0, 0.15, 0, 1.1, 1.7, 0.55);
    p.sphere(DARK, 0, 0, -0.55, 0.05, 0, 0, 0, 0.55, 0.7, 0.38, 10, 7);
    p.box(GOLD, 0, 0, 0.95, -0.05, 0.72, 0.4, 0.5);
    p.box(GOLD, 0, 0, -0.92, 0.12, 0.55, 0.3, 0.36, 0.3, 0, 0);
    for (const s of [-1, 1]) {
      p.box(STEEL, 0, s * 0.92, 0.32, -0.03, 1.25, 0.42, 0.09, 0, 0, s * 0.3);
      p.box(GOLD, 0, s * 1.62, 0.12, -0.08, 0.95, 0.3, 0.07, 0, 0, s * 0.12);
      p.box(VIOLET, 2.8, s * 0.95, 0.26, 0.04, 0.95, 0.07, 0.075, 0, 0, s * 0.3);
      p.box(GOLD, 0, s * 0.7, -0.35, 0.0, 0.8, 0.26, 0.06, 0, 0, -s * 0.45);
      p.cyl(DARK, 0, s * 0.72, -0.82, 0.15, 0.14, 0.18, 0.48, 0, 0, 0, 10);
      p.cyl(GOLD, 0, s * 0.72, -1.1, 0.15, 0.065, 0.08, 0.3, 0, 0, 0, 8);
      p.sphere(ORANGE, 3.8, s * 0.42, 0.98, -0.12, 0, 0, 0, 0.14, 0.18, 0.14, 8, 6);
      p.sphere([1.0, 0.35, 0.1], 3.2, s * 1.9, 0.02, 0, 0, 0, 0, 0.12, 0.12, 0.12, 8, 6);
    }
    p.sphere([0.75, 0.35, 1.05], 4.5, 0, 0.14, 0.36, 0, 0, 0, 0.34, 0.4, 0.24, 12, 8);
    p.cyl([1.0, 0.4, 0.12], 3.0, 0, 0.14, 0.55, 0.2, 0.2, 0.08, Math.PI / 2, 0, 0, 12);
    return b.build.bind(b);
  }

  function buildBoss() {
    const b = new Builder(), p = partFactory(b);
    const STEEL = [0.14, 0.17, 0.24], ARMOR = [0.27, 0.30, 0.37], DARK = [0.08, 0.09, 0.13];
    const CRIM = [0.52, 0.08, 0.12], GOLD = [0.82, 0.56, 0.18];
    const MAG = [1.0, 0.20, 0.72], ORG = [1.0, 0.45, 0.10];
    // main hull
    p.box(STEEL, 0, 0, 0.1, 0, 4.4, 2.5, 1.35);
    p.box(ARMOR, 0, 0, 0.95, -0.1, 3.2, 0.55, 0.9, 0.15, 0, 0);
    p.box(ARMOR, 0, 0, -0.65, 0.55, 3.0, 0.8, 0.6, -0.25, 0, 0);
    p.box(CRIM, 0, 0, -1.05, 0.3, 2.2, 0.34, 0.5);
    p.box(DARK, 0, 0, 1.2, -0.15, 2.4, 0.5, 0.9);
    // bridge tower
    p.box(ARMOR, 0, 0, 1.62, -0.05, 1.5, 0.72, 0.85);
    p.box(DARK, 0, 0, 1.98, -0.05, 1.05, 0.16, 0.65);
    p.sphere([0.2, 0.8, 1.0], 3.4, 0, 1.7, 0.42, 0, 0, 0, 0.5, 0.11, 0.12, 10, 6);
    for (const s of [-1, 1]) {
      p.cyl(DARK, 0, s * 0.9, 2.45, -0.1, 0.03, 0.05, 1.1, 0, 0, 0, 6);
      p.sphere(RED, 4.2, s * 0.9, 3.02, -0.1, 0, 0, 0, 0.06, 0.06, 0.06, 6, 4);
      // side pods
      p.box(STEEL, 0, s * 3.15, 0.05, 0, 1.5, 2.2, 1.25);
      p.box(ARMOR, 0, s * 3.15, 0.55, 0.62, 1.1, 0.85, 0.3, 0.15, 0, 0);
      p.box(CRIM, 0, s * 3.15, -0.95, 0.2, 1.25, 0.4, 0.9);
      // heavy cannons on pods
      p.cyl(ARMOR, 0, s * 3.15, -1.42, 0.35, 0.26, 0.34, 0.9, 0, 0, 0, 12);
      p.cyl(GOLD, 0, s * 3.15, -1.95, 0.35, 0.13, 0.17, 0.5, 0, 0, 0, 10);
      p.sphere(ORG, 3.8, s * 3.15, -2.22, 0.35, 0, 0, 0, 0.11, 0.09, 0.11, 8, 6);
      // pod energy window
      p.box(MAG, 3.4, s * 3.15, 0.72, 0.66, 0.75, 0.16, 0.08);
      p.box(ORG, 3.0, s * 3.15, -0.35, 0.66, 0.95, 0.08, 0.06);
      // wings / blades
      p.box(STEEL, 0, s * 4.85, 0.72, -0.3, 2.1, 0.62, 0.14, 0, 0, s * 0.22);
      p.box(CRIM, 0, s * 5.75, 1.03, -0.34, 1.35, 0.34, 0.1, 0, 0, s * 0.34);
      p.box(MAG, 2.9, s * 4.9, 0.86, 0.05, 1.75, 0.075, 0.09, 0, 0, s * 0.2);
      // lower turrets
      p.cyl(DARK, 0, s * 1.72, -1.35, 0.48, 0.32, 0.4, 0.7, 0, 0, 0, 12);
      p.cyl(GOLD, 0, s * 1.72, -1.82, 0.48, 0.11, 0.15, 0.55, 0, 0, 0, 8);
      p.sphere(ORG, 3.6, s * 1.72, -2.1, 0.48, 0, 0, 0, 0.09, 0.08, 0.09, 8, 6);
      // engines at back/top
      p.cyl(DARK, 0, s * 2.0, 1.42, -0.2, 0.45, 0.55, 0.6, 0, 0, 0, 12);
      p.sphere(ORG, 4.2, s * 2.0, 1.74, -0.2, 0, 0, 0, 0.36, 0.22, 0.36, 10, 6);
      p.cyl(DARK, 0, s * 0.85, 1.38, -0.25, 0.3, 0.38, 0.5, 0, 0, 0, 10);
      p.sphere(MAG, 4.0, s * 0.85, 1.64, -0.25, 0, 0, 0, 0.24, 0.16, 0.24, 8, 6);
      // hull glow strips
      p.box(ORG, 2.8, s * 1.25, 0.78, 0.59, 0.55, 0.12, 0.07);
      p.box(MAG, 3.2, s * 1.3, -0.3, 0.74, 0.72, 0.08, 0.06);
      // side armour ribs
      p.box(DARK, 0, s * 2.75, 0.2, 0.65, 0.22, 1.75, 0.16);
      p.box(ARMOR, 0, s * 2.2, -0.86, 0.2, 0.5, 0.6, 0.75, 0.3, 0, 0);
    }
    // central reactor ring + core
    p.cyl(DARK, 0, 0, 0.05, 0.72, 1.32, 1.32, 0.26, Math.PI / 2, 0, 0, 18);
    p.cyl(GOLD, 0, 0, 0.05, 0.86, 1.02, 1.02, 0.12, Math.PI / 2, 0, 0, 18);
    p.sphere(MAG, 5.0, 0, 0.05, 0.95, 0, 0, 0, 0.86, 0.86, 0.42, 16, 10);
    p.sphere([1.0, 0.75, 0.9], 3.6, 0, 0.05, 1.14, 0, 0, 0, 0.36, 0.36, 0.18, 10, 6);
    // armor spikes / fins
    for (const s of [-1, 1]) {
      p.box(ARMOR, 0, s * 1.15, 1.42, -0.35, 0.18, 0.9, 0.6, 0, 0, s * 0.35);
    }
    p.box([0.24, 0.2, 0.26], 0, 0, -1.25, 0.25, 2.6, 0.22, 0.45);
    return b.build.bind(b);
  }

  function buildPickup(kind) {
    const b = new Builder(), p = partFactory(b);
    const col = kind === 'power' ? [0.25, 1.0, 0.55] : kind === 'shield' ? [0.25, 0.65, 1.0] : [1.0, 0.55, 0.15];
    p.sphere(col, 3.6, 0, 0, 0, 0, 0, 0, 0.36, 0.46, 0.36, 6, 4);
    p.box([1, 1, 1], 1.6, 0, 0, 0, 0.06, 0.72, 0.06);
    p.box([1, 1, 1], 1.6, 0, 0, 0, 0.72, 0.06, 0.06);
    return b.build.bind(b);
  }

  function buildShips(gl) {
    const builders = {
      player: buildPlayer(), scout: buildScout(), weaver: buildWeaver(), heavy: buildHeavy(),
      kamikaze: buildKamikaze(), elite: buildElite(), boss: buildBoss()
    };
    const out = {};
    for (const k of Object.keys(builders)) out[k] = builders[k](gl);
    out.power = buildPickup('power')(gl);
    out.shield = buildPickup('shield')(gl);
    out.bomb = buildPickup('bomb')(gl);
    return out;
  }

  window.Mesh = { buildShips, Builder };
})();
