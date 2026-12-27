/* Procedural geometry: primitives, rock generator, mesh builder, GPU upload */
(function () {
  'use strict';
  const { vec3, m4 } = window.M;

  const IDENTITY = m4.create();

  function emptyMesh() {
    return { positions: [], normals: [], uvs: [], tangents: [], indices: [] };
  }

  function pushVertex(mesh, p, n, u, v, t, w) {
    mesh.positions.push(p[0], p[1], p[2]);
    mesh.normals.push(n[0], n[1], n[2]);
    mesh.uvs.push(u, v);
    mesh.tangents.push(t[0], t[1], t[2], w);
  }

  /* Adds a planar quad given origin and U/V edge vectors. N = normalize(U x V). */
  function addFace(mesh, o, U, V) {
    const lu = vec3.len(U), lv = vec3.len(V);
    const n = vec3.normalize(vec3.cross(U, V));
    const t = vec3.scale(U, 1 / lu);
    const base = mesh.positions.length / 3;
    const p0 = o;
    const p1 = vec3.add(o, U);
    const p2 = vec3.add(p1, V);
    const p3 = vec3.add(o, V);
    pushVertex(mesh, p0, n, 0, 0, t, 1);
    pushVertex(mesh, p1, n, lu, 0, t, 1);
    pushVertex(mesh, p2, n, lu, lv, t, 1);
    pushVertex(mesh, p3, n, 0, lv, t, 1);
    mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  function box(w, h, d) {
    const m = emptyMesh();
    const hw = w / 2, hh = h / 2, hd = d / 2;
    // +X
    addFace(m, [hw, -hh, hd], [0, 0, -d], [0, h, 0]);
    // -X
    addFace(m, [-hw, -hh, -hd], [0, 0, d], [0, h, 0]);
    // +Y
    addFace(m, [-hw, hh, hd], [w, 0, 0], [0, 0, -d]);
    // -Y
    addFace(m, [-hw, -hh, -hd], [w, 0, 0], [0, 0, d]);
    // +Z
    addFace(m, [-hw, -hh, hd], [w, 0, 0], [0, h, 0]);
    // -Z
    addFace(m, [hw, -hh, -hd], [-w, 0, 0], [0, h, 0]);
    return m;
  }

  function cylinder(rTop, rBot, h, seg = 24, caps = true) {
    const m = emptyMesh();
    const bottom = -h / 2, top = h / 2;
    const base = 0;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      const nx = h * c, ny = rBot - rTop, nz = h * s;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const n = [nx / nl, ny / nl, nz / nl];
      const t = [-s, 0, c];
      const u = a * ((rTop + rBot) * 0.5);
      pushVertex(m, [rBot * c, bottom, rBot * s], n, u, 0, t, -1);
      pushVertex(m, [rTop * c, top, rTop * s], n, u, h, t, -1);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3;
      m.indices.push(a, b, d, a, d, c);
    }
    if (caps) {
      if (rTop > 1e-5) {
        const cb = m.positions.length / 3;
        pushVertex(m, [0, top, 0], [0, 1, 0], 0, 0, [1, 0, 0], -1);
        for (let i = 0; i <= seg; i++) {
          const a = (i / seg) * Math.PI * 2;
          const x = Math.cos(a) * rTop, z = Math.sin(a) * rTop;
          pushVertex(m, [x, top, z], [0, 1, 0], x, z, [1, 0, 0], -1);
        }
        for (let i = 0; i < seg; i++) {
          m.indices.push(cb, cb + 2 + i, cb + 1 + i);
        }
      }
      if (rBot > 1e-5) {
        const cb = m.positions.length / 3;
        pushVertex(m, [0, bottom, 0], [0, -1, 0], 0, 0, [1, 0, 0], 1);
        for (let i = 0; i <= seg; i++) {
          const a = (i / seg) * Math.PI * 2;
          const x = Math.cos(a) * rBot, z = Math.sin(a) * rBot;
          pushVertex(m, [x, bottom, z], [0, -1, 0], x, z, [1, 0, 0], 1);
        }
        for (let i = 0; i < seg; i++) {
          m.indices.push(cb, cb + 1 + i, cb + 2 + i);
        }
      }
    }
    return m;
  }

  function sphere(r, wSeg = 20, hSeg = 12) {
    const m = emptyMesh();
    for (let j = 0; j <= hSeg; j++) {
      const theta = (j / hSeg) * Math.PI;
      const st = Math.sin(theta), ct = Math.cos(theta);
      for (let i = 0; i <= wSeg; i++) {
        const phi = (i / wSeg) * Math.PI * 2;
        const cp = Math.cos(phi), sp = Math.sin(phi);
        const n = [st * cp, ct, st * sp];
        const p = [n[0] * r, n[1] * r, n[2] * r];
        const t = [-sp, 0, cp];
        pushVertex(m, p, n, phi * r * 0.5, (Math.PI - theta) * r * 0.5, t, 1);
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

  function disc(radius, seg = 32) {
    const m = emptyMesh();
    pushVertex(m, [0, 0, 0], [0, 1, 0], 0, 0, [1, 0, 0], -1);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const x = Math.cos(a) * radius, z = Math.sin(a) * radius;
      pushVertex(m, [x, 0, z], [0, 1, 0], x, z, [1, 0, 0], -1);
    }
    for (let i = 0; i < seg; i++) m.indices.push(0, i + 2, i + 1);
    return m;
  }

  /* ---------- 3D value noise + rock ---------- */
  function hash3(x, y, z) {
    let h = x * 374761393 + y * 668265263 + z * 2147483647;
    h = (h ^ (h >>> 13)) * 1274126177;
    h = h ^ (h >>> 16);
    return ((h >>> 0) % 100000) / 100000;
  }
  function noise3(x, y, z) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
    const c000 = hash3(ix, iy, iz), c100 = hash3(ix + 1, iy, iz);
    const c010 = hash3(ix, iy + 1, iz), c110 = hash3(ix + 1, iy + 1, iz);
    const c001 = hash3(ix, iy, iz + 1), c101 = hash3(ix + 1, iy, iz + 1);
    const c011 = hash3(ix, iy + 1, iz + 1), c111 = hash3(ix + 1, iy + 1, iz + 1);
    const x00 = c000 + (c100 - c000) * ux, x10 = c010 + (c110 - c010) * ux;
    const x01 = c001 + (c101 - c001) * ux, x11 = c011 + (c111 - c011) * ux;
    const y0 = x00 + (x10 - x00) * uy, y1 = x01 + (x11 - x01) * uy;
    return y0 + (y1 - y0) * uz;
  }
  function fbm3(x, y, z, oct = 3) {
    let a = 0.5, f = 1, s = 0, n = 0;
    for (let i = 0; i < oct; i++) {
      s += noise3(x * f, y * f, z * f) * a;
      n += a; a *= 0.5; f *= 2.07;
    }
    return s / n;
  }

  /* Boulder: subdivided icosphere, displaced with noise, smooth normals. */
  function rock(seed = 1, detail = 2, roughness = 0.32) {
    const t = (1 + Math.sqrt(5)) / 2;
    let verts = [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
    ].map(vec3.normalize);
    let faces = [
      [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
      [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
    ];
    for (let d = 0; d < detail; d++) {
      const cache = new Map();
      const newFaces = [];
      const midpoint = (a, b) => {
        const key = a < b ? a + '_' + b : b + '_' + a;
        let idx = cache.get(key);
        if (idx === undefined) {
          idx = verts.length;
          verts.push(vec3.normalize(vec3.scale(vec3.add(verts[a], verts[b]), 0.5)));
          cache.set(key, idx);
        }
        return idx;
      };
      for (const f of faces) {
        const ab = midpoint(f[0], f[1]);
        const bc = midpoint(f[1], f[2]);
        const ca = midpoint(f[2], f[0]);
        newFaces.push([f[0], ab, ca], [f[1], bc, ab], [f[2], ca, bc], [ab, bc, ca]);
      }
      faces = newFaces;
    }
    const s = seed * 13.37;
    const disp = verts.map((v) => {
      const n1 = fbm3(v[0] * 1.35 + s, v[1] * 1.35 - s * 0.7, v[2] * 1.35 + s * 0.3, 3);
      const n2 = fbm3(v[0] * 3.4 - s, v[1] * 3.4 + s, v[2] * 3.4 + s * 0.5, 2);
      return 1 + (n1 - 0.5) * 2 * roughness + (n2 - 0.5) * roughness * 0.55;
    });
    const pos = verts.map((v, i) => vec3.scale(v, disp[i]));
    // smooth normals from faces
    const nrm = pos.map(() => [0, 0, 0]);
    for (const f of faces) {
      const a = pos[f[0]], b = pos[f[1]], c = pos[f[2]];
      const fn = vec3.cross(vec3.sub(b, a), vec3.sub(c, a));
      nrm[f[0]] = vec3.add(nrm[f[0]], fn);
      nrm[f[1]] = vec3.add(nrm[f[1]], fn);
      nrm[f[2]] = vec3.add(nrm[f[2]], fn);
    }
    const m = emptyMesh();
    for (let i = 0; i < pos.length; i++) {
      const v = verts[i];
      const n = vec3.normalize(nrm[i]);
      let t = vec3.cross([0, 1, 0], n);
      if (vec3.len(t) < 1e-3) t = [1, 0, 0];
      t = vec3.normalize(t);
      const u = (Math.atan2(v[2], v[0]) / (Math.PI * 2) + 0.5) * Math.PI * 2;
      const vv = Math.acos(Math.max(-1, Math.min(1, v[1]))) * 1.5;
      pushVertex(m, pos[i], n, u, vv, t, 1);
    }
    for (const f of faces) m.indices.push(f[0], f[1], f[2]);
    return m;
  }

  /* ---------- CPU mesh builder (merge transformed primitives) ---------- */
  class Builder {
    constructor() {
      this.mesh = emptyMesh();
    }
    get count() { return this.mesh.indices.length; }
    add(prim, matrix, opts = {}) {
      if (!matrix) matrix = IDENTITY;
      const nm = m4.normalMat3(matrix);
      const su = opts.uvScale ? opts.uvScale[0] : 1;
      const sv = opts.uvScale ? opts.uvScale[1] : 1;
      const ou = opts.uvOffset ? opts.uvOffset[0] : 0;
      const ov = opts.uvOffset ? opts.uvOffset[1] : 0;
      const out = this.mesh;
      const base = out.positions.length / 3;
      const P = prim.positions, N = prim.normals, UV = prim.uvs, T = prim.tangents;
      const vc = P.length / 3;
      for (let i = 0; i < vc; i++) {
        const px = P[i * 3], py = P[i * 3 + 1], pz = P[i * 3 + 2];
        out.positions.push(
          matrix[0] * px + matrix[4] * py + matrix[8] * pz + matrix[12],
          matrix[1] * px + matrix[5] * py + matrix[9] * pz + matrix[13],
          matrix[2] * px + matrix[6] * py + matrix[10] * pz + matrix[14]
        );
        const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
        const tnx = nm[0] * nx + nm[3] * ny + nm[6] * nz;
        const tny = nm[1] * nx + nm[4] * ny + nm[7] * nz;
        const tnz = nm[2] * nx + nm[5] * ny + nm[8] * nz;
        const nl = Math.hypot(tnx, tny, tnz) || 1;
        out.normals.push(tnx / nl, tny / nl, tnz / nl);
        out.uvs.push(UV[i * 2] * su + ou, UV[i * 2 + 1] * sv + ov);
        const tx = T[i * 4], ty = T[i * 4 + 1], tz = T[i * 4 + 2];
        let ttx = matrix[0] * tx + matrix[4] * ty + matrix[8] * tz;
        let tty = matrix[1] * tx + matrix[5] * ty + matrix[9] * tz;
        let ttz = matrix[2] * tx + matrix[6] * ty + matrix[10] * tz;
        // Gram-Schmidt against transformed normal
        const nl2 = Math.hypot(tnx, tny, tnz) || 1;
        const nnx = tnx / nl2, nny = tny / nl2, nnz = tnz / nl2;
        const dt = ttx * nnx + tty * nny + ttz * nnz;
        ttx -= nnx * dt; tty -= nny * dt; ttz -= nnz * dt;
        const tl = Math.hypot(ttx, tty, ttz) || 1;
        out.tangents.push(ttx / tl, tty / tl, ttz / tl, T[i * 4 + 3]);
      }
      const I = prim.indices;
      for (let i = 0; i < I.length; i++) out.indices.push(I[i] + base);
      return this;
    }
    build(gl) {
      return uploadMeshArrays(gl, this.mesh);
    }
  }

  function uploadMeshArrays(gl, m) {
    const vc = m.positions.length / 3;
    const inter = new Float32Array(vc * 12);
    for (let i = 0; i < vc; i++) {
      const o = i * 12;
      inter[o] = m.positions[i * 3]; inter[o + 1] = m.positions[i * 3 + 1]; inter[o + 2] = m.positions[i * 3 + 2];
      inter[o + 3] = m.normals[i * 3]; inter[o + 4] = m.normals[i * 3 + 1]; inter[o + 5] = m.normals[i * 3 + 2];
      inter[o + 6] = m.uvs[i * 2]; inter[o + 7] = m.uvs[i * 2 + 1];
      inter[o + 8] = m.tangents[i * 4]; inter[o + 9] = m.tangents[i * 4 + 1];
      inter[o + 10] = m.tangents[i * 4 + 2]; inter[o + 11] = m.tangents[i * 4 + 3];
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, inter, gl.STATIC_DRAW);
    const stride = 48;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(m.indices), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, count: m.indices.length, indexed: true, vertexCount: vc };
  }

  /* Build one merged GPU mesh from [{prim, matrix, opts?}, ...] */
  function merge(gl, parts) {
    const b = new Builder();
    for (const p of parts) b.add(p.prim || p.mesh, p.matrix, p.opts);
    return b.build(gl);
  }

  /* Convert a Blender-exported part ({p,n,u,i}) into our mesh arrays with tangents */
  function fromBlenderPart(data) {
    const pos = data.p, nor = data.n, uvs = data.u, idx = data.i;
    const vc = pos.length / 3;
    const tan = new Float32Array(vc * 3), bit = new Float32Array(vc * 3);
    for (let k = 0; k < idx.length; k += 3) {
      const i0 = idx[k], i1 = idx[k + 1], i2 = idx[k + 2];
      const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
      const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
      const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
      const u0 = uvs[i0 * 2], v0 = uvs[i0 * 2 + 1];
      const u1 = uvs[i1 * 2], v1 = uvs[i1 * 2 + 1];
      const u2 = uvs[i2 * 2], v2 = uvs[i2 * 2 + 1];
      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      const du1 = u1 - u0, dv1 = v1 - v0, du2 = u2 - u0, dv2 = v2 - v0;
      const det = du1 * dv2 - du2 * dv1;
      const r = Math.abs(det) > 1e-9 ? 1 / det : 0;
      const tx = (e1x * dv2 - e2x * dv1) * r, ty = (e1y * dv2 - e2y * dv1) * r, tz = (e1z * dv2 - e2z * dv1) * r;
      const bx = (e2x * du1 - e1x * du2) * r, by = (e2y * du1 - e1y * du2) * r, bz = (e2z * du1 - e1z * du2) * r;
      for (const ii of [i0, i1, i2]) {
        tan[ii * 3] += tx; tan[ii * 3 + 1] += ty; tan[ii * 3 + 2] += tz;
        bit[ii * 3] += bx; bit[ii * 3 + 1] += by; bit[ii * 3 + 2] += bz;
      }
    }
    const tangents = new Float32Array(vc * 4);
    for (let i = 0; i < vc; i++) {
      const nx = nor[i * 3], ny = nor[i * 3 + 1], nz = nor[i * 3 + 2];
      let tx = tan[i * 3], ty = tan[i * 3 + 1], tz = tan[i * 3 + 2];
      const d = nx * tx + ny * ty + nz * tz;
      tx -= nx * d; ty -= ny * d; tz -= nz * d;
      const l = Math.hypot(tx, ty, tz);
      if (l < 1e-6) { tx = 1; ty = 0; tz = 0; } else { tx /= l; ty /= l; tz /= l; }
      // handedness: bitangent = cross(n,t) * w
      const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;
      const w = (cx * bit[i * 3] + cy * bit[i * 3 + 1] + cz * bit[i * 3 + 2]) < 0 ? -1 : 1;
      tangents[i * 4] = tx; tangents[i * 4 + 1] = ty; tangents[i * 4 + 2] = tz; tangents[i * 4 + 3] = w;
    }
    return { positions: pos, normals: nor, uvs, tangents, indices: idx };
  }

  window.Geometry = {
    emptyMesh, box, cylinder, sphere, disc, rock, Builder,
    uploadMeshArrays, merge, noise3, fbm3, fromBlenderPart
  };
})();
