/* Minimal math helpers (vec3 arrays + column-major mat4) */
(function () {
  'use strict';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const damp = (cur, target, rate, dt) => lerp(cur, target, 1 - Math.exp(-rate * dt));
  const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
  const randInt = (a, b) => Math.floor(rand(a, b + 1));
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const TAU = Math.PI * 2;

  const vec3 = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    normalize: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  };

  const m4 = {
    create: () => { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
    identity: (out) => { out.fill(0); out[0] = out[5] = out[10] = out[15] = 1; return out; },
    mul: (a, b, out) => {
      if (!out) out = new Float32Array(16);
      const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
      const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
      const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
      const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
      for (let i = 0; i < 4; i++) {
        const b0 = b[i * 4], b1 = b[i * 4 + 1], b2 = b[i * 4 + 2], b3 = b[i * 4 + 3];
        out[i * 4] = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
        out[i * 4 + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
        out[i * 4 + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
        out[i * 4 + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
      }
      return out;
    },
    /* T * Ry * Rx * Rz * S (rotations in radians) */
    compose: (tx, ty, tz, rx, ry, rz, sx = 1, sy = 1, sz = 1) => {
      const m = new Float32Array(16);
      const cx = Math.cos(rx), sxr = Math.sin(rx);
      const cy = Math.cos(ry), syr = Math.sin(ry);
      const cz = Math.cos(rz), szr = Math.sin(rz);
      const r00 = cy * cz + syr * sxr * szr;
      const r01 = -cy * szr + syr * sxr * cz;
      const r02 = syr * cx;
      const r10 = cx * szr;
      const r11 = cx * cz;
      const r12 = -sxr;
      const r20 = -syr * cz + cy * sxr * szr;
      const r21 = syr * szr + cy * sxr * cz;
      const r22 = cy * cx;
      m[0] = r00 * sx; m[1] = r10 * sx; m[2] = r20 * sx; m[3] = 0;
      m[4] = r01 * sy; m[5] = r11 * sy; m[6] = r21 * sy; m[7] = 0;
      m[8] = r02 * sz; m[9] = r12 * sz; m[10] = r22 * sz; m[11] = 0;
      m[12] = tx; m[13] = ty; m[14] = tz; m[15] = 1;
      return m;
    },
    ortho: (l, r, b, t, n, f) => {
      const out = new Float32Array(16);
      out[0] = 2 / (r - l);
      out[5] = 2 / (t - b);
      out[10] = -2 / (f - n);
      out[12] = -(r + l) / (r - l);
      out[13] = -(t + b) / (t - b);
      out[14] = -(f + n) / (f - n);
      out[15] = 1;
      return out;
    },
    /* return rows/axes (rotation part) helper for normals: mat3 from mat4 upper-left (assume uniform scale / rotation) */
    normalMat3: (m) => new Float32Array([
      m[0], m[1], m[2],
      m[4], m[5], m[6],
      m[8], m[9], m[10]
    ])
  };

  function hash2(x, y) {
    let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  }

  window.M = { clamp, lerp, smoothstep, damp, rand, randInt, pick, TAU, vec3, m4, hash2 };
})();
