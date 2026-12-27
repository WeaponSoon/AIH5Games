/* Procedural tileable PBR textures: albedo(RGB, sRGB) + metal(A), normal(RGB) + roughness(A) */
(function () {
  'use strict';
  const { clamp, lerp, smoothstep } = window.M;

  const SIZE = 256;

  function ihash(x, y, seed) {
    let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 362437);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  }

  /* periodic value noise: x,y in cells, period in cells */
  function vnoise(x, y, period, seed) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const w = (n) => ((n % period) + period) % period;
    const x0 = w(ix), x1 = w(ix + 1), y0 = w(iy), y1 = w(iy + 1);
    const a = ihash(x0, y0, seed), b = ihash(x1, y0, seed);
    const c = ihash(x0, y1, seed), d = ihash(x1, y1, seed);
    return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
  }

  function fbm(u, v, freq, oct, seed) {
    let amp = 0.5, sum = 0, norm = 0, f = freq;
    for (let i = 0; i < oct; i++) {
      sum += vnoise(u * f, v * f, f, seed + i * 131) * amp;
      norm += amp; amp *= 0.5; f *= 2;
    }
    return sum / norm;
  }

  const fract = (x) => x - Math.floor(x);

  function clampByte(x) { return Math.max(0, Math.min(255, Math.round(x))); }

  /* Each material returns per-pixel fields in sRGB byte space (r,g,b), metal 0..1, rough 0..1, height arbitrary. */
  const MATERIAL_GENERATORS = {
    concrete(u, v) {
      const n1 = fbm(u, v, 4, 5, 11);
      const n2 = fbm(u, v, 32, 3, 23);
      const big = fbm(u, v, 2, 3, 37);
      const fine = fbm(u, v, 4, 4, 61);
      // occasional hairline crack (fine, subtle, not a camo pattern)
      const crack = smoothstep(0.012, 0.0, Math.abs(fine - 0.5)) *
                    smoothstep(0.55, 0.72, fbm(u, v, 3, 3, 67));
      const streak = smoothstep(0.58, 0.85, fbm(u * 0.35, v, 8, 3, 71)) * 0.35;
      let g = 124 + (n1 - 0.5) * 34 + (n2 - 0.5) * 18 + (big - 0.5) * 16;
      g *= 1 - crack * 0.32;
      g *= 1 - streak * 0.26;
      const height = n2 * 0.3 + n1 * 0.45 + (1 - crack) * 0.05 - crack * 0.35;
      return {
        r: g * 1.02, g: g, b: g * 0.95, metal: 0.0,
        rough: clamp(0.82 + (n2 - 0.5) * 0.22 + crack * 0.08, 0.55, 1), height
      };
    },
    metal(u, v) {
      const n1 = fbm(u, v, 8, 4, 101);
      const n2 = fbm(u, v, 48, 2, 113);
      const pu = u * 4, pv = v * 4;
      const fu = fract(pu), fv = fract(pv);
      const edge = Math.min(Math.min(fu, 1 - fu), Math.min(fv, 1 - fv));
      const seam = smoothstep(0.0, 0.035, edge); // 0 at seams
      const rivD = Math.min(
        Math.hypot(fu - 0.07, fv - 0.07), Math.hypot(fu - 0.93, fv - 0.07),
        Math.hypot(fu - 0.07, fv - 0.93), Math.hypot(fu - 0.93, fv - 0.93)
      );
      const rivet = smoothstep(0.028, 0.012, rivD);
      const scratch = smoothstep(0.72, 0.9, fbm(u * 1.0, v * 0.12, 64, 2, 127));
      let base = 92 + (n1 - 0.5) * 32 + (n2 - 0.5) * 16 + scratch * 22;
      base *= 0.52 + 0.48 * seam;
      base += rivet * 22;
      const height = n2 * 0.35 + seam * 0.55 + rivet * 0.8 + scratch * 0.1;
      return {
        r: base * 0.94, g: base * 0.97, b: base * 1.04,
        metal: clamp(0.9 - (1 - seam) * 0.35, 0, 1),
        rough: clamp(0.32 + (n1 - 0.5) * 0.25 + (1 - seam) * 0.3 + scratch * 0.08, 0.12, 0.9),
        height
      };
    },
    rust(u, v) {
      const n1 = fbm(u, v, 4, 5, 201);
      const n2 = fbm(u, v, 16, 3, 211);
      const n3 = fbm(u, v, 48, 2, 227);
      const patch = smoothstep(0.5, 0.74, fbm(u, v, 4, 4, 223));
      const rib = Math.sin(u * Math.PI * 2 * 12) * 0.5 + 0.5;
      const streak = fbm(u * 0.5, v, 10, 3, 229);
      let r = 116 + (n1 - 0.5) * 44 + (n2 - 0.5) * 22 + (n3 - 0.5) * 16 + rib * 13 + (streak - 0.5) * 22;
      let g = 64 + (n1 - 0.5) * 26 + (n2 - 0.5) * 14 + (n3 - 0.5) * 10 + rib * 7 + (streak - 0.5) * 14;
      let b = 36 + (n1 - 0.5) * 16 + (n2 - 0.5) * 10 + rib * 4;
      // dark steel showing through worn patches
      const wear = patch * 0.42;
      r = lerp(r, 72 + n2 * 22, wear);
      g = lerp(g, 66 + n2 * 18, wear);
      b = lerp(b, 60 + n2 * 16, wear);
      const height = n2 * 0.4 + n3 * 0.25 + rib * 0.55 + n1 * 0.35 - wear * 0.2;
      return {
        r, g, b,
        metal: clamp(0.22 + wear * 0.5, 0, 1),
        rough: clamp(0.74 + (n1 - 0.5) * 0.2 - wear * 0.25, 0.3, 1),
        height
      };
    },
    paintTeal(u, v) {
      const n1 = fbm(u, v, 4, 5, 301);
      const n2 = fbm(u, v, 20, 3, 311);
      const n3 = fbm(u, v, 48, 2, 327);
      const nPeel = fbm(u, v, 8, 4, 317) + (n2 - 0.5) * 0.22;
      const peel = smoothstep(0.585, 0.655, nPeel);
      const rib = Math.sin(u * Math.PI * 2 * 12) * 0.5 + 0.5;
      let r = 44 + (n1 - 0.5) * 20 + (n3 - 0.5) * 12 + rib * 8;
      let g = 104 + (n1 - 0.5) * 26 + (n3 - 0.5) * 16 + rib * 14;
      let b = 106 + (n1 - 0.5) * 24 + (n3 - 0.5) * 14 + rib * 14;
      // rust where paint peeled (kept close in value to the paint so it reads as weathering, not camo)
      const rustR = 116 + (n2 - 0.5) * 34, rustG = 72 + (n2 - 0.5) * 22, rustB = 42 + (n2 - 0.5) * 14;
      const p = peel * 0.85;
      r = lerp(r, rustR, p); g = lerp(g, rustG, p); b = lerp(b, rustB, p);
      const height = n2 * 0.3 + n3 * 0.2 + rib * 0.65 + (1 - peel) * 0.12;
      return {
        r, g, b,
        metal: clamp(0.38 + peel * 0.05 - (1 - peel) * 0.12, 0, 1),
        rough: clamp(0.52 + (n1 - 0.5) * 0.2 + peel * 0.28, 0.25, 1),
        height
      };
    },
    ground(u, v) {
      const n1 = fbm(u, v, 4, 5, 401);
      const n2 = fbm(u, v, 16, 4, 409);
      const n3 = fbm(u, v, 64, 2, 419);
      const pebble = smoothstep(0.82, 0.93, n3) * smoothstep(0.45, 0.75, fbm(u, v, 32, 2, 421));
      let r = 110 + (n1 - 0.5) * 38 + (n2 - 0.5) * 16 + (n3 - 0.5) * 8 + pebble * 26;
      let g = 94 + (n1 - 0.5) * 32 + (n2 - 0.5) * 14 + (n3 - 0.5) * 6 + pebble * 24;
      let b = 72 + (n1 - 0.5) * 24 + (n2 - 0.5) * 10 + (n3 - 0.5) * 5 + pebble * 20;
      const height = n2 * 0.7 + n3 * 0.22 + pebble * 0.6 + n1 * 0.4;
      return {
        r, g, b, metal: 0.0,
        rough: clamp(0.88 + (n2 - 0.5) * 0.2, 0.6, 1), height
      };
    },
    tarmac(u, v) {
      const n1 = fbm(u, v, 4, 4, 501);
      const n2 = fbm(u, v, 64, 2, 509);
      const n3 = fbm(u, v, 12, 3, 521);
      const smoothSpot = smoothstep(0.4, 0.68, fbm(u, v, 3, 3, 541));
      let g = 86 + (n1 - 0.5) * 18 + (n2 - 0.5) * 9 + (n3 - 0.5) * 8;
      return {
        r: g * 1.0, g: g * 1.01, b: g * 1.06, metal: 0.0,
        // big smooth/damp patches give SSR natural variation
        rough: clamp(0.78 - smoothSpot * 0.36 + (n2 - 0.5) * 0.08, 0.25, 1),
        height: n2 * 0.16 + n3 * 0.26
      };
    },
    rock(u, v) {
      const n1 = fbm(u, v * 1.6, 4, 5, 601);
      const n2 = fbm(u, v, 24, 3, 613);
      const ridge = Math.abs(fbm(u * 1.2, v, 7, 4, 617) - 0.5);
      const crack = smoothstep(0.025, 0.0, ridge);
      let g = 98 + (n1 - 0.5) * 52 + (n2 - 0.5) * 30 - crack * 34;
      return {
        r: g * 1.03, g: g * 0.97, b: g * 0.92, metal: 0.0,
        rough: clamp(0.92 + (n2 - 0.5) * 0.12, 0.6, 1),
        height: n2 * 0.55 + n1 * 0.75 + crack * 0.7
      };
    },
    glass(u, v) {
      // modern curtain-wall glazing: 4x8 mullion grid, tinted panels with sky/reflection variation
      const n1 = fbm(u, v, 4, 4, 901);
      const n2 = fbm(u * 1.4, v * 0.6, 12, 3, 911);
      const pu = fract(u * 8), pv = fract(v * 4);
      const edge = Math.min(Math.min(pu, 1 - pu), Math.min(pv, 1 - pv));
      const mullion = smoothstep(0.0, 0.045, edge); // 0 on mullions
      const panelTint = 0.75 + 0.5 * fract(Math.sin((Math.floor(u * 8) * 91.7 + Math.floor(v * 4) * 53.3)) * 43758.5);
      const refl = smoothstep(0.35, 0.8, fbm(u * 0.8 + 0.3, v * 0.35, 4, 3, 921));
      let r = (34 + n1 * 22 + refl * 46 + (n2 - 0.5) * 14) * panelTint;
      let g = (50 + n1 * 26 + refl * 54 + (n2 - 0.5) * 16) * panelTint;
      let b = (64 + n1 * 30 + refl * 62 + (n2 - 0.5) * 18) * panelTint;
      r = lerp(22, r, mullion); g = lerp(26, g, mullion); b = lerp(30, b, mullion);
      return {
        r, g, b,
        metal: clamp(0.72 + refl * 0.2 - (1 - mullion) * 0.4, 0, 1),
        rough: clamp(0.12 + (1 - refl) * 0.2 + (1 - mullion) * 0.35 + (n2 - 0.5) * 0.1, 0.06, 0.9),
        height: mullion * 0.9 + n2 * 0.1
      };
    },
    brick(u, v) {
      // running-bond red brick wall
      const rows = 16, cols = 8;
      const fv = v * rows;
      const row = Math.floor(fv);
      const fu = u * cols + (row % 2 === 0 ? 0.0 : 0.5);
      const col = Math.floor(fu);
      const bu = fu - col, bv = fv - row;
      const mortarH = smoothstep(0.0, 0.06, bv) * smoothstep(0.0, 0.06, 1 - bv);
      const mortarV = smoothstep(0.0, 0.035, bu) * smoothstep(0.0, 0.035, 1 - bu);
      const brick = mortarH * mortarV;
      const tileRand = fract(Math.sin(col * 127.1 + row * 311.7) * 43758.5453);
      const n1 = fbm(u, v, 4, 4, 931);
      const n2 = fbm(u, v, 64, 2, 937);
      let r = 122 + (tileRand - 0.5) * 34 + (n1 - 0.5) * 24 + (n2 - 0.5) * 14;
      let g = 62 + (tileRand - 0.5) * 20 + (n1 - 0.5) * 16 + (n2 - 0.5) * 8;
      let b = 46 + (tileRand - 0.5) * 14 + (n1 - 0.5) * 12;
      const mortar = 142;
      r = lerp(mortar, r, brick); g = lerp(136, g, brick); b = lerp(124, b, brick);
      return {
        r, g, b, metal: 0.0,
        rough: clamp(0.86 + (n1 - 0.5) * 0.16 - (1 - brick) * 0.08, 0.6, 1),
        height: brick * 0.9 + n2 * 0.12
      };
    },
    grass(u, v) {
      const n1 = fbm(u, v, 4, 4, 941);
      const n2 = fbm(u, v, 24, 3, 947);
      const n3 = fbm(u, v, 64, 2, 953);
      const blade = smoothstep(0.55, 0.8, n3);
      let r = 48 + (n1 - 0.5) * 24 + (n2 - 0.5) * 18 + blade * 16;
      let g = 82 + (n1 - 0.5) * 32 + (n2 - 0.5) * 26 + blade * 28;
      let b = 34 + (n1 - 0.5) * 14 + (n2 - 0.5) * 10 + blade * 8;
      return {
        r, g, b, metal: 0.0,
        rough: clamp(0.9 + (n2 - 0.5) * 0.14, 0.65, 1),
        height: n2 * 0.55 + n3 * 0.35 + blade * 0.4
      };
    },
    gunmetal(u, v) {
      const n1 = fbm(u * 0.5, v * 2.0, 32, 2, 701);
      const n2 = fbm(u, v, 8, 3, 709);
      const scratch = smoothstep(0.74, 0.92, fbm(u * 3.0, v * 0.25, 64, 1, 719));
      const base = 60 + (n1 - 0.5) * 26 + (n2 - 0.5) * 22 + scratch * 24;
      return {
        r: base * 0.94, g: base * 0.97, b: base * 1.06,
        metal: 0.95,
        rough: clamp(0.34 + (n1 - 0.5) * 0.22 + (n2 - 0.5) * 0.12 + scratch * 0.06, 0.14, 0.75),
        height: n1 * 0.45 + n2 * 0.35 + scratch * 0.15
      };
    },
    polymer(u, v) {
      const n1 = fbm(u, v, 16, 3, 801);
      const n2 = fbm(u, v, 64, 2, 809);
      const base = 46 + (n1 - 0.5) * 18 + (n2 - 0.5) * 24;
      return {
        r: base, g: base * 1.03, b: base * 1.08,
        metal: 0.04,
        rough: clamp(0.68 + (n1 - 0.5) * 0.2, 0.4, 1),
        height: n2 * 0.6 + n1 * 0.5
      };
    }
  };

  const NORMAL_STRENGTH = {
    concrete: 0.75, metal: 2.0, rust: 1.2, paintTeal: 1.1,
    ground: 0.95, tarmac: 0.45, rock: 1.1, gunmetal: 0.9, polymer: 1.0,
    glass: 1.5, brick: 1.1, grass: 0.85
  };

  function generatePair(gl, name, gen, size, aniso) {
    const r = new Float32Array(size * size);
    const g = new Float32Array(size * size);
    const b = new Float32Array(size * size);
    const metal = new Float32Array(size * size);
    const rough = new Float32Array(size * size);
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const p = gen(u, v);
        const i = y * size + x;
        r[i] = p.r; g[i] = p.g; b[i] = p.b;
        metal[i] = p.metal; rough[i] = p.rough; height[i] = p.height;
      }
    }
    const albedoData = new Uint8Array(size * size * 4);
    const normalData = new Uint8Array(size * size * 4);
    const strength = NORMAL_STRENGTH[name] || 2.5;
    const wrap = (n) => ((n % size) + size) % size;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const o = i * 4;
        albedoData[o] = clampByte(r[i]);
        albedoData[o + 1] = clampByte(g[i]);
        albedoData[o + 2] = clampByte(b[i]);
        albedoData[o + 3] = clampByte(metal[i] * 255);

        const hl = height[y * size + wrap(x - 1)];
        const hr = height[y * size + wrap(x + 1)];
        const hd = height[wrap(y - 1) * size + x];
        const hu = height[wrap(y + 1) * size + x];
        // scale derivative: height units ~ 1 over one texel -> adjust strength
        let nx = -(hr - hl) * strength;
        let ny = -(hu - hd) * strength;
        let nz = 1.0;
        const nl = Math.hypot(nx, ny, nz);
        nx /= nl; ny /= nl; nz /= nl;
        normalData[o] = clampByte((nx * 0.5 + 0.5) * 255);
        normalData[o + 1] = clampByte((ny * 0.5 + 0.5) * 255);
        normalData[o + 2] = clampByte((nz * 0.5 + 0.5) * 255);
        normalData[o + 3] = clampByte(rough[i] * 255);
      }
    }

    const albedoTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, albedoTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.SRGB8_ALPHA8, size, size);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, albedoData);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    const normalTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, normalTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, normalData);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    if (aniso) {
      const maxAniso = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
    }
    return { albedo: albedoTex, normal: normalTex };
  }

  function createAll(gl, size = SIZE) {
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const out = {};
    const t0 = performance.now();
    for (const name of Object.keys(MATERIAL_GENERATORS)) {
      out[name] = generatePair(gl, name, MATERIAL_GENERATORS[name], size, aniso);
    }
    // solid helpers
    const white = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, white);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    const flatN = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, flatN);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 255, 255]));
    out._white = { albedo: white, normal: flatN };
    console.log(`[textures] generated ${Object.keys(MATERIAL_GENERATORS).length} materials in ${(performance.now() - t0).toFixed(0)}ms`);
    return out;
  }

  window.Textures = { createAll, SIZE };
})();
