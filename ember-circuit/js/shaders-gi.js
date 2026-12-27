/* Dynamic diffuse GI: global SDF build, surface cache bake, probe SDF ray tracing, SH projection */
(function () {
  'use strict';
  const S = (window.SHADERS = window.SHADERS || {});
  const H = S.headFS;

  const FIB_DIR = `
vec3 giFibDir(int i, int n) {
  float fi = float(i);
  float u = (fi + 0.5) / float(n);
  float z = 1.0 - 2.0 * u;
  float r = sqrt(max(0.0, 1.0 - z * z));
  float phi = fi * 2.399963229728653;
  return vec3(cos(phi) * r, z, sin(phi) * r);
}
`;

  /* ---------------- Global distance field (64 x 32 x 64 RG16F 3D texture, built slice by slice) ---------------- */
  S.giGDF = {
    vs: S.fullscreenVS,
    fs: H + `
precision highp sampler3D;
in vec2 vUV;
uniform float uSlice;
uniform sampler2D uTerrainH;
uniform int uModelCount;
uniform vec4 uModelA[64]; // cx, cy, cz, type (0 box, 1 cylinder, 2 ellipsoid)
uniform vec4 uModelB[64]; // hx, hy, hz, cosYaw
uniform vec4 uModelC[64]; // sinYaw, cacheTileId+1, -, -
uniform vec3 uGDFMin;
uniform vec3 uGDFSize;
out vec4 oColor;

float sdBox(vec3 p, vec3 c, vec3 h, float cy, float sy) {
  vec3 d = p - c;
  vec3 l = vec3(cy * d.x - sy * d.z, d.y, sy * d.x + cy * d.z);
  vec3 q = abs(l) - h;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
float sdCylinder(vec3 p, vec3 c, float r, float hy) {
  vec2 d = vec2(length(p.xz - c.xz) - r, abs(p.y - c.y) - hy);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}
float sdEllipsoid(vec3 p, vec3 c, vec3 r) {
  vec3 q = p - c;
  float k0 = length(q / r);
  float k1 = length(q / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-4);
}

void main() {
  // 64 x 32 slice; reconstruct world position from gl_FragCoord + slice index
  vec3 uvw = vec3(gl_FragCoord.x / 64.0, gl_FragCoord.y / 32.0, (uSlice + 0.5) / 64.0);
  vec3 p = uGDFMin + uvw * uGDFSize;

  // terrain heightfield proxy (tile 0 -> stored as tileId + 1 = 1), covers [-150, 150]^2
  vec2 huv = (p.xz + 150.0) / 300.0;
  float th = texture(uTerrainH, clamp(huv, vec2(0.0), vec2(1.0))).r;
  float best = (p.y - th) * 0.8;
  float bestTile = 1.0;

  for (int i = 0; i < 64; i++) {
    if (i >= uModelCount) break;
    vec4 a = uModelA[i];
    vec4 b = uModelB[i];
    vec4 c = uModelC[i];
    int type = int(a.w + 0.5);
    float d;
    if (type == 0) d = sdBox(p, a.xyz, b.xyz, b.w, c.x);
    else if (type == 1) d = sdCylinder(p, a.xyz, b.x, b.y);
    else d = sdEllipsoid(p, a.xyz, b.xyz);
    if (d < best) { best = d; bestTile = c.y; }
  }
  oColor = vec4(clamp(best, -4.0, 16.0), bestTile, 0.0, 1.0);
}
`
  };

  /* ---------------- Surface cache tile baker (procedural albedo / emissive tiles in a 256x256 atlas) ---------------- */
  S.giCacheBake = {
    vs: S.fullscreenVS,
    fs: H + `
in vec2 vUV;
uniform vec2 uTileOrigin;
uniform vec3 uBaseColor;
uniform float uStyle;
uniform vec3 uEmissiveColor;
uniform float uEmissiveIntensity;
uniform float uHasEmissive;
out vec4 oColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += vnoise(p) * a; p *= 2.03; a *= 0.5; }
  return s;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - uTileOrigin) / 32.0;
  if (uHasEmissive > 0.5) {
    // pure emissive tile: RGB = cached emitted radiance, alpha < 0 marks emissive
    float w = 0.86 + 0.14 * fbm(uv * 6.0 + 3.1);
    oColor = vec4(uEmissiveColor * uEmissiveIntensity * w, -1.0);
    return;
  }
  vec2 seed = vec2(uStyle * 13.7 + 1.3, uStyle * 7.1 + 2.7);
  float n = fbm(uv * (uStyle > 4.5 ? 3.0 : 5.0) + seed);
  float n2 = fbm(uv * 14.0 + seed * 1.7);
  float v = 0.72 + 0.36 * (n - 0.5) * 2.0 + 0.18 * (n2 - 0.5) * 2.0;
  vec3 col = uBaseColor * clamp(v, 0.45, 1.25);
  if (uStyle > 0.5 && uStyle < 1.5) {
    // metal panels: seam lines on a 4x4 grid
    vec2 g = abs(fract(uv * 4.0) - 0.5);
    float seam = smoothstep(0.455, 0.5, max(g.x, g.y));
    col *= 1.0 - seam * 0.35;
  } else if (uStyle > 1.5 && uStyle < 2.5) {
    // rust: darker patina patches
    float pat = smoothstep(0.48, 0.66, fbm(uv * 4.0 + seed + 5.0));
    col = mix(col, vec3(0.09, 0.08, 0.08), pat * 0.45);
  } else if (uStyle > 2.5 && uStyle < 3.5) {
    // teal paint with peeled rust patches
    float peel = smoothstep(0.56, 0.68, fbm(uv * 6.0 + seed + 9.0));
    col = mix(col, vec3(0.34, 0.17, 0.08), peel * 0.7);
  } else if (uStyle > 4.5) {
    // terrain sand with dirt patches
    float pat = smoothstep(0.35, 0.7, fbm(uv * 3.0 + seed));
    col = mix(col, vec3(0.24, 0.20, 0.15), pat * 0.35);
  }
  oColor = vec4(col, 0.0);
}
`
  };

  /* ---------------- Probe software ray trace through the global SDF (128 rays per probe, viewport 128x1) ---------------- */
  S.giTrace = {
    vs: S.fullscreenVS,
    fs: H + `
precision highp sampler3D;
` + S.common + FIB_DIR + `
in vec2 vUV;
uniform sampler3D uGDF;
uniform sampler2D uSkyLUT;
uniform sampler2D uCacheAtlas;
uniform vec3 uProbePos;
uniform vec3 uGDFMin;
uniform vec3 uGDFSize;
uniform vec3 uAmbientColor;
uniform vec3 uSunColor;
uniform int uRayCount;
uniform float uGIMaxDist;
out vec4 oColor;

float sampleGDF(vec3 p) {
  vec3 uvw = (p - uGDFMin) / uGDFSize;
  if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return 1.5;
  return texture(uGDF, uvw).r;
}
vec3 gdfNormal(vec3 p, float eps) {
  const vec2 k = vec2(1.0, -1.0);
  vec3 n = k.xyy * sampleGDF(p + k.xyy * eps) +
           k.yyx * sampleGDF(p + k.yyx * eps) +
           k.yxy * sampleGDF(p + k.yxy * eps) +
           k.xxx * sampleGDF(p + k.xxx * eps);
  float l = length(n);
  return l > 1e-5 ? n / l : vec3(0.0, 1.0, 0.0);
}

void main() {
  int ri = int(gl_FragCoord.x);
  vec3 dir = giFibDir(ri, uRayCount);
  vec3 ro = uProbePos;
  // if the probe sits inside geometry, push it out along the SDF gradient
  float d0 = sampleGDF(ro);
  if (d0 < 0.3) {
    vec3 g = gdfNormal(ro, 1.2);
    ro += g * (0.5 - d0);
  }

  float t = 0.18;
  bool hit = false;
  vec3 p = ro;
  for (int s = 0; s < 56; s++) {
    p = ro + dir * t;
    vec3 uvw = (p - uGDFMin) / uGDFSize;
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) break;
    float d = texture(uGDF, uvw).r;
    if (d < 0.14) { hit = true; break; }
    t += max(d * 0.85, 0.35);
    if (t > uGIMaxDist) break;
  }

  vec3 radiance;
  if (hit) {
    vec3 n = gdfNormal(p, 1.1);
    vec3 uvw = clamp((p - uGDFMin) / uGDFSize, vec3(0.0), vec3(1.0));
    ivec3 texel = clamp(ivec3(uvw * vec3(64.0, 32.0, 64.0)), ivec3(0), ivec3(63, 31, 63));
    float tg = texelFetch(uGDF, texel, 0).g;          // tile id of nearest model, resolved at hit
    int tile = int(tg + 0.5) - 1;
    if (tile < 0) tile = 0;

    // planar projection of the hit point picks the surface-cache texel (low precision is fine for diffuse GI)
    vec3 an = abs(n);
    vec2 cuv;
    if (an.y >= an.x && an.y >= an.z) cuv = p.xz;
    else if (an.x >= an.z) cuv = p.zy;
    else cuv = p.xy;
    // 12x12 tiles of 32x32 in a 512x512 atlas
    float tx = float(tile % 12);
    float ty = float(tile / 12);
    vec2 luv = fract(cuv * 0.3 + vec2(0.13, 0.37));
    vec2 auv = ((vec2(tx, ty) + luv) * 32.0) / 512.0;
    vec4 cache = texture(uCacheAtlas, auv);

    if (cache.a < -0.5) {
      // cached emissive radiance
      radiance = cache.rgb;
    } else {
      vec3 albedo = cache.rgb;
      float ndl = max(dot(n, uSunDir), 0.0);
      float shadow = computeShadow(p + n * 0.15, n);
      // Lambertian exit radiance of the hit surface (diffuse BRDF = albedo / PI)
      vec3 sun = uSunColor * ndl * shadow / 3.14159265;
      vec3 amb = textureLod(uSkyLUT, dirToSkyUV(normalize(n + vec3(0.0, 0.25, 0.0))), 7.0).rgb * uAmbientColor;
      radiance = albedo * (sun + amb);
    }
  } else {
    radiance = textureLod(uSkyLUT, dirToSkyUV(dir), 1.2).rgb;
  }
  oColor = vec4(min(max(radiance, vec3(0.0)), vec3(18.0)), 1.0);
}
`
  };

  /* ---------------- SH9 projection of the traced probe radiance (viewport 9x1 into one probe row) ---------------- */
  S.giProbeSH = {
    vs: S.fullscreenVS,
    fs: H + FIB_DIR + `
in vec2 vUV;
uniform sampler2D uRayRad;
uniform int uRayCount;
out vec4 oColor;
const float GI_PI = 3.14159265359;

void main() {
  int c = int(gl_FragCoord.x - 0.5); // 0..8
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 128; i++) {
    if (i >= uRayCount) break;
    vec3 L = texelFetch(uRayRad, ivec2(i, 0), 0).rgb;
    vec3 d = giFibDir(i, uRayCount);
    float y;
    if (c == 0) y = 0.282095;
    else if (c == 1) y = 0.488603 * d.y;
    else if (c == 2) y = 0.488603 * d.z;
    else if (c == 3) y = 0.488603 * d.x;
    else if (c == 4) y = 1.092548 * d.x * d.y;
    else if (c == 5) y = 1.092548 * d.y * d.z;
    else if (c == 6) y = 0.315392 * (3.0 * d.z * d.z - 1.0);
    else if (c == 7) y = 1.092548 * d.x * d.z;
    else y = 0.546274 * (d.x * d.x - d.y * d.y);
    sum += L * y;
  }
  float R = float(uRayCount);
  float k;
  if (c == 0) k = 4.0 * GI_PI / R;
  else if (c <= 3) k = (8.0 * GI_PI / 3.0) / R;
  else k = GI_PI / R;
  vec3 coef = sum * k;
  // stored coefficients already include the cosine-lobe convolution ([1, 2/3, 1/4] * SH band) so
  // final diffuse radiance = albedo * dot(coef, Y(n)); damp l=2 slightly to avoid ringing
  if (c >= 4) coef *= 0.8;
  oColor = vec4(coef, 1.0);
}
`
  };
})();
