/* CarAssets — decodes the Blender-authored vehicle meshes packed in car-models.js into GPU VAOs.
 * Binary layout per material part (little endian):
 *   u32 vertexCount, u32 indexCount, 6xf32 (centre xyz, half extents xyz),
 *   i16[3] quantised positions, i8[4] normals (+pad), i16[2] UVs (fixed 1/2048 m), u16[indexCount] indices. */
(function () {
  'use strict';

  function b64Buffer(b64) {
    const bin = atob(b64);
    const n = bin.length;
    const buf = new ArrayBuffer(n);
    const u8 = new Uint8Array(buf);
    for (let i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    return buf;
  }

  function decodePart(part) {
    const buf = b64Buffer(part.d);
    const dv = new DataView(buf);
    const nV = dv.getUint32(0, true);
    const nI = dv.getUint32(4, true);
    const cx = dv.getFloat32(8, true), cy = dv.getFloat32(12, true), cz = dv.getFloat32(16, true);
    const hx = dv.getFloat32(20, true), hy = dv.getFloat32(24, true), hz = dv.getFloat32(28, true);
    const posQ = new Int16Array(buf, 32, nV * 3);
    const nrmQ = new Int8Array(buf, 32 + nV * 6, nV * 4);
    const uvQ = new Int16Array(buf, 32 + nV * 10, nV * 2);
    const idx = new Uint16Array(buf, 32 + nV * 14, nI);

    const positions = new Float32Array(nV * 3);
    const normals = new Float32Array(nV * 3);
    const uvs = new Float32Array(nV * 2);
    const tangents = new Float32Array(nV * 4);
    const kx = hx / 32767, ky = hy / 32767, kz = hz / 32767;
    for (let i = 0; i < nV; i++) {
      const o = i * 3;
      positions[o] = cx + posQ[o] * kx;
      positions[o + 1] = cy + posQ[o + 1] * ky;
      positions[o + 2] = cz + posQ[o + 2] * kz;
      const nx = nrmQ[i * 4] / 127, ny = nrmQ[i * 4 + 1] / 127, nz = nrmQ[i * 4 + 2] / 127;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals[o] = nx / nl; normals[o + 1] = ny / nl; normals[o + 2] = nz / nl;
      uvs[i * 2] = uvQ[i * 2] / 2048;
      uvs[i * 2 + 1] = uvQ[i * 2 + 1] / 2048;
    }

    // tangents from UV derivatives (accumulated per triangle)
    const tan = new Float32Array(nV * 3);
    const bit = new Float32Array(nV * 3);
    for (let t = 0; t < nI; t += 3) {
      const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
      const x0 = positions[i0 * 3], y0 = positions[i0 * 3 + 1], z0 = positions[i0 * 3 + 2];
      const e1x = positions[i1 * 3] - x0, e1y = positions[i1 * 3 + 1] - y0, e1z = positions[i1 * 3 + 2] - z0;
      const e2x = positions[i2 * 3] - x0, e2y = positions[i2 * 3 + 1] - y0, e2z = positions[i2 * 3 + 2] - z0;
      const du1 = uvs[i1 * 2] - uvs[i0 * 2], dv1 = uvs[i1 * 2 + 1] - uvs[i0 * 2 + 1];
      const du2 = uvs[i2 * 2] - uvs[i0 * 2], dv2 = uvs[i2 * 2 + 1] - uvs[i0 * 2 + 1];
      const det = du1 * dv2 - du2 * dv1;
      const r = Math.abs(det) > 1e-12 ? 1 / det : 0;
      const tx = (e1x * dv2 - e2x * dv1) * r, ty = (e1y * dv2 - e2y * dv1) * r, tz = (e1z * dv2 - e2z * dv1) * r;
      const bx = (e2x * du1 - e1x * du2) * r, by = (e2y * du1 - e1y * du2) * r, bz = (e2z * du1 - e1z * du2) * r;
      for (const i of (i0 === i1 ? [i0, i2] : i1 === i2 ? [i0, i1] : [i0, i1, i2])) {
        tan[i * 3] += tx; tan[i * 3 + 1] += ty; tan[i * 3 + 2] += tz;
        bit[i * 3] += bx; bit[i * 3 + 1] += by; bit[i * 3 + 2] += bz;
      }
    }
    for (let i = 0; i < nV; i++) {
      const o = i * 3;
      const nx = normals[o], ny = normals[o + 1], nz = normals[o + 2];
      let tx = tan[o], ty = tan[o + 1], tz = tan[o + 2];
      const d = nx * tx + ny * ty + nz * tz;
      tx -= nx * d; ty -= ny * d; tz -= nz * d;
      let tl = Math.hypot(tx, ty, tz);
      if (tl < 1e-8) {
        // degenerate UV: pick any tangent orthogonal to the normal
        if (Math.abs(nx) < 0.9) { tx = 0; ty = -nz; tz = ny; } else { tx = nz; ty = 0; tz = -nx; }
        tl = Math.hypot(tx, ty, tz) || 1;
      }
      tx /= tl; ty /= tl; tz /= tl;
      const w = (ny * tz - nz * ty) * bit[o] + (nz * tx - nx * tz) * bit[o + 1] + (nx * ty - ny * tx) * bit[o + 2];
      tangents[i * 4] = tx; tangents[i * 4 + 1] = ty; tangents[i * 4 + 2] = tz; tangents[i * 4 + 3] = w < 0 ? -1 : 1;
    }
    return { positions, normals, uvs, tangents, indices: idx };
  }

  function buildAsset(gl, asset) {
    const parts = {};
    for (const name in asset.parts) {
      parts[name] = window.Geometry.uploadMeshArrays(gl, decodePart(asset.parts[name]));
    }
    return parts;
  }

  /** Decode every car and wheel asset into GPU meshes. Called once from Game._buildCarMeshes(). */
  function init(gl) {
    const src = window.CAR_MODELS;
    if (!src || !src.cars) return null;
    const wheels = {};
    for (const k in src.wheels) wheels[k] = buildAsset(gl, src.wheels[k]);
    const cars = {};
    for (const k in src.cars) {
      const c = src.cars[k];
      cars[k] = { parts: buildAsset(gl, c), axles: c.axles, gi: c.gi };
    }
    return { cars, wheels };
  }

  window.CarAssets = { init, decodePart };
})();
