/* GLSL sources for Sky Blaze: nebula backdrop, ship shading, instanced FX, bloom & grade */
(function () {
  'use strict';
  const VS_HEAD = `#version 300 es
precision highp float;
precision highp int;
`;
  const FS_HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;
  const FULLSCREEN_VS = VS_HEAD + `
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

  /* ---------------- Background: deep-space nebula + ringed planet + parallax stars ---------------- */
  const background = {
    vs: FULLSCREEN_VS,
    fs: FS_HEAD + `
in vec2 vUV;
uniform float uTime;
uniform float uAspect;
uniform float uWarp;
uniform float uScroll;
out vec4 oColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = m * p + vec2(3.1, 1.7); a *= 0.5; }
  return s;
}

void main() {
  vec2 uv = vUV;
  vec2 s = vec2((uv.x - 0.5) * uAspect, uv.y - 0.5);
  float t = uTime;

  vec3 col = vec3(0.0012, 0.0022, 0.010);

  // ---- drifting nebula clouds (kept deep & contrasty so ships/bullets pop) ----
  vec2 q = vec2(s.x * 1.5, s.y * 2.0 + uScroll * 0.018);
  vec2 wq = vec2(fbm(q * 1.3 + vec2(1.7, 9.2) + t * 0.010), fbm(q * 1.3 + vec2(8.3, 2.8) - t * 0.008));
  float n1 = fbm(q * 1.7 + wq * 1.7);
  float n2 = fbm(q * 3.1 - wq * 1.1 + vec2(4.0, 1.0));
  float cloud = pow(smoothstep(0.40, 0.86, n1 * 0.78 + n2 * 0.34), 1.5);
  vec3 nebA = vec3(0.012, 0.026, 0.13);
  vec3 nebB = vec3(0.10, 0.016, 0.13);
  vec3 nebC = vec3(0.005, 0.07, 0.11);
  vec3 neb = mix(nebA, nebB, smoothstep(0.28, 0.72, n2)) + nebC * pow(cloud, 2.0) * 0.7;
  col += neb * cloud * 0.55;

  // diagonal galactic band
  float band = exp(-pow((s.y * 1.9 + s.x * 0.5 + 0.10 + 0.05 * sin(t * 0.05)), 2.0) * 5.5);
  col += vec3(0.03, 0.05, 0.14) * band * (0.30 + 0.55 * fbm(q * 2.2 + 5.0)) * 0.22;
  col += vec3(0.16, 0.06, 0.22) * pow(cloud, 3.0) * 0.10 * smoothstep(-0.15, 0.45, s.y);

  // ---- ringed planet ----
  vec2 pc = vec2(uAspect * 0.33, 0.30);
  float Rp = 0.29;
  vec2 d = s - pc;
  float r = length(d);
  // tilted rings
  float ang = 0.36;
  vec2 rp = vec2(d.x * cos(ang) + d.y * sin(ang), -d.x * sin(ang) + d.y * cos(ang));
  float ringR = length(vec2(rp.x / 0.62, rp.y / 0.17));
  float ringMask = smoothstep(0.55, 0.72, ringR) * (1.0 - smoothstep(1.04, 1.32, ringR));
  float ringBands = 0.45 + 0.35 * sin(ringR * 28.0) * 0.5 + 0.35 * fbm(vec2(ringR * 8.0, 2.0));
  float ring = (1.0 - smoothstep(0.0, 0.35, abs(ringR - 1.0) - 0.28)) * ringMask * ringBands;
  vec3 ringCol = mix(vec3(0.42, 0.26, 0.68), vec3(0.10, 0.34, 0.72), smoothstep(0.65, 1.1, ringR));
  // ring shadow cast on planet handled by compositing ring first, planet on top
  col += ringCol * ring * 0.42;

  if (r < Rp) {
    float z = sqrt(max(Rp * Rp - r * r, 0.0)) / Rp;
    vec3 n = normalize(vec3(d.x / Rp, d.y / Rp, z));
    vec3 L = normalize(vec3(-0.62, 0.46, 0.64));
    float ndl = max(dot(n, L), 0.0);
    float lon = atan(d.y, d.x);
    float bands = fbm(vec2(lon * 1.6 + t * 0.006, d.y / Rp * 5.5)) * 0.7 + 0.3;
    float swirl = fbm(vec2(lon * 3.0 - d.y * 4.0, d.y / Rp * 9.0 + t * 0.01));
    vec3 base = mix(vec3(0.004, 0.010, 0.040), vec3(0.020, 0.070, 0.135), bands * 0.8 + swirl * 0.25);
    base = mix(base, vec3(0.075, 0.045, 0.14), smoothstep(0.55, 0.9, swirl) * 0.4);
    vec3 lit = base * (0.10 + ndl * 0.95) + vec3(0.10, 0.34, 0.72) * pow(ndl, 3.0) * 0.22;
    // warm sunset strip along terminator
    lit += vec3(1.0, 0.40, 0.16) * pow(max(1.0 - abs(ndl - 0.12) * 5.0, 0.0), 2.0) * 0.11;
    // atmospheric limb
    float rim = pow(1.0 - z, 2.8);
    lit += vec3(0.10, 0.38, 0.85) * rim * (0.20 + ndl * 1.0);
    // city lights on night side (non-radial clusters)
    float city = smoothstep(0.80, 0.95, vnoise(vec2((d.x / Rp + swirl * 0.5) * 9.0, d.y * 24.0)));
    lit += vec3(1.0, 0.55, 0.2) * city * (1.0 - ndl) * 0.22 * smoothstep(0.0, 0.35, z);
    col = mix(col, lit, 1.0 - smoothstep(Rp - 0.003, Rp, r));
  }
  // outer atmosphere halo + crescent scatter
  float halo = exp(-max(r - Rp, 0.0) * 24.0) * step(Rp, r);
  col += vec3(0.08, 0.30, 0.72) * halo * 0.26;

  // ---- procedural starfield (3 parallax layers) ----
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float sc = 20.0 + fi * 16.0;
    float speed = 0.16 + fi * 0.20;
    vec2 st = vec2((s.x + 0.9) * sc + fi * 7.3, (s.y + 0.5) * sc * 1.15 + uScroll * speed * sc * 0.05 + fi * 3.1);
    vec2 ci = floor(st);
    vec2 f = fract(st);
    float h = hash21(ci + fi * 17.3);
    float on = step(0.83, h);
    vec2 off = vec2(0.25 + 0.5 * hash21(ci + 1.7), 0.25 + 0.5 * hash21(ci + 5.3));
    vec2 dv = f - off;
    dv.y *= (1.0 + uWarp * 1.4 + fi * 0.12);
    float tw = 0.6 + 0.4 * sin(t * (1.4 + h * 4.0) + h * 40.0);
    float star = exp(-dot(dv, dv) * (330.0 / (1.0 + uWarp * 0.5))) * on * tw;
    vec3 scCol = mix(vec3(0.65, 0.82, 1.0), vec3(1.0, 0.8, 0.62), hash21(ci + 9.1));
    col += scCol * star * (0.42 + fi * 0.20);
    // warp streaks only when warping hard (bomb / boss rage)
    float wAmt = smoothstep(0.25, 0.8, uWarp);
    float streak = exp(-abs(dv.x) * 70.0) * (1.0 - smoothstep(0.05, 0.55, abs(dv.y * 0.35))) * step(0.62, h) * wAmt;
    col += vec3(0.5, 0.8, 1.0) * streak * 0.7;
  }

  // subtle vertical gradient darkening at screen edges
  col *= 1.0 - 0.35 * smoothstep(0.35, 0.75, abs(uv.y - 0.5));
  oColor = vec4(max(col, vec3(0.0)), 1.0);
}
`
  };

  /* ---------------- 3D ship shader (stylised PBR / rim light / emissive strips) ---------------- */
  const ship = {
    vs: VS_HEAD + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
uniform mat4 uModel;
uniform mat4 uViewProj;
uniform mat3 uNormalMat;
out vec3 vWorldPos;
out vec3 vNormal;
out vec4 vColor;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  gl_Position = uViewProj * wp;
}
`,
    fs: FS_HEAD + `
in vec3 vWorldPos;
in vec3 vNormal;
in vec4 vColor;
uniform vec3 uTint;
uniform float uEmissiveBoost;
uniform float uFlash;
uniform vec3 uFlashPos;
uniform vec3 uFlashColor;
uniform float uTime;
out vec4 oColor;
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = vec3(0.0, 0.0, 1.0);
  if (dot(N, V) < 0.0) N = -N;
  vec3 L = normalize(vec3(-0.36, 0.62, 0.70));
  vec3 L2 = normalize(vec3(0.55, -0.35, 0.75));
  float ndl = max(dot(N, L), 0.0);
  float wrap = max((dot(N, L) + 0.38) / 1.38, 0.0);
  vec3 albedo = vColor.rgb * uTint;
  float em = max(vColor.a, 0.0);

  vec3 lightCol = vec3(1.0, 0.93, 0.84) * 0.95;
  vec3 col = albedo * (vec3(0.05, 0.07, 0.13) + lightCol * wrap * 0.8);
  // specular highlight
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), 46.0);
  col += lightCol * spec * 0.65 * (1.0 - clamp(em, 0.0, 1.0));
  // cyan fill from the right-bottom
  float fill = max(dot(N, L2), 0.0);
  col += albedo * vec3(0.10, 0.34, 0.60) * fill * 0.55;
  col += vec3(0.10, 0.30, 0.55) * pow(max(dot(N, normalize(L2 + V)), 0.0), 24.0) * 0.35;

  // rim / fresnel glow
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += vec3(0.18, 0.55, 1.0) * fres * (0.35 + 0.55 * (1.0 - clamp(em, 0.0, 1.0)));

  // dynamic explosion light
  vec3 lv = uFlashPos - vWorldPos;
  float d2 = dot(lv, lv);
  float dl = sqrt(max(d2, 1e-4));
  col += albedo * uFlashColor * (max(dot(N, lv / dl), 0.0) * 0.85 + 0.15) / (1.0 + d2 * 0.09);

  // emissive strips & engines (HDR)
  col += vColor.rgb * em * uEmissiveBoost;

  // hit flash
  col += vec3(1.0, 0.92, 0.82) * uFlash;
  oColor = vec4(col, 1.0);
}
`
  };

  /* ---------------- Instanced additive FX quads (glow, rings, lasers, flames, flares) ---------------- */
  const fx = {
    vs: VS_HEAD + `
layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec3 iPos;
layout(location = 2) in vec2 iSize;
layout(location = 3) in vec4 iParams; // rot, shape, p1, p2
layout(location = 4) in vec4 iColor;  // primary rgb, intensity
layout(location = 5) in vec4 iColor2; // core rgb, core intensity
uniform mat4 uViewProj;
out vec2 vUV;
flat out float vShape;
flat out float vP1;
flat out float vP2;
flat out vec4 vColor;
flat out vec4 vColor2;
void main() {
  float c = cos(iParams.x), s = sin(iParams.x);
  vec2 local = vec2(aQuad.x * iSize.x, aQuad.y * iSize.y);
  vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec3 wp = iPos + vec3(rot, 0.0);
  gl_Position = uViewProj * vec4(wp, 1.0);
  vUV = aQuad;
  vShape = iParams.y;
  vP1 = iParams.z;
  vP2 = iParams.w;
  vColor = iColor;
  vColor2 = iColor2;
}
`,
    fs: FS_HEAD + `
in vec2 vUV;
flat in float vShape;
flat in float vP1;
flat in float vP2;
flat in vec4 vColor;
flat in vec4 vColor2;
out vec4 oColor;
void main() {
  vec2 uv = vUV;
  float r = length(uv);
  vec3 col = vec3(0.0);
  if (vShape < 0.5) {
    // soft glow orb with hot core
    float halo = exp(-r * r * 4.2) * (1.0 - smoothstep(0.62, 1.0, r));
    float core = pow(max(1.0 - r * 1.75, 0.0), 3.0);
    col = vColor.rgb * halo * vColor.a + vColor2.rgb * core * vColor2.a;
  } else if (vShape < 1.5) {
    // expanding shockwave ring
    float d = abs(r - vP1);
    float thick = max(vP2, 0.01);
    float edge = 1.0 - smoothstep(0.84, 1.0, r);
    float ring = exp(-(d * d) / (thick * thick)) * edge;
    float inner = exp(-d * 9.0) * 0.38 * edge;
    col = vColor.rgb * ring * vColor.a + vColor2.rgb * inner * vColor2.a;
  } else if (vShape < 2.5) {
    // laser bolt / plasma lance (masks keep every quad edge strictly black)
    float xmask = 1.0 - smoothstep(0.72, 1.0, abs(uv.x));
    float halo = exp(-uv.x * uv.x * 5.5) * (1.0 - smoothstep(0.70, 1.0, abs(uv.y))) * xmask;
    float core = exp(-uv.x * uv.x * 44.0) * (1.0 - smoothstep(0.84, 1.0, abs(uv.y))) * xmask;
    col = vColor.rgb * halo * vColor.a + vColor2.rgb * core * vColor2.a;
  } else if (vShape < 3.5) {
    // engine exhaust flame (top of quad = nozzle)
    float t = uv.y * 0.5 + 0.5;
    float wdt = mix(0.20, 0.92, t);
    float xmask = 1.0 - smoothstep(0.74, 1.0, abs(uv.x));
    float g = exp(-(uv.x * uv.x) / (wdt * wdt) * 3.4) * smoothstep(0.0, 0.30, t) * t * xmask;
    float core = exp(-(uv.x * uv.x) / (wdt * wdt) * 17.0) * smoothstep(0.45, 1.0, t) * t * xmask;
    col = vColor.rgb * g * vColor.a + vColor2.rgb * core * vColor2.a;
  } else if (vShape < 4.5) {
    // star flare / sparkle
    float glow = exp(-r * r * 4.6);
    float cross = exp(-abs(uv.x) * 28.0 - abs(uv.y) * 3.2) + exp(-abs(uv.x) * 3.2 - abs(uv.y) * 28.0);
    float diag = exp(-abs(uv.x - uv.y) * 46.0 - abs(uv.x + uv.y) * 3.8) +
                 exp(-abs(uv.x + uv.y) * 46.0 - abs(uv.x - uv.y) * 3.8);
    float mask = (1.0 - smoothstep(0.72, 1.0, abs(uv.x))) * (1.0 - smoothstep(0.72, 1.0, abs(uv.y)));
    col = (vColor.rgb * glow * vColor.a + vColor2.rgb * (cross + diag * 0.32) * vColor2.a) * mask;
  } else {
    // soft round puff / trail dot
    float g = exp(-r * r * 3.2) * (1.0 - smoothstep(0.72, 1.0, r));
    col = vColor.rgb * g * vColor.a;
  }
  oColor = vec4(max(col, vec3(0.0)), 1.0);
}
`
  };

  /* ---------------- Post-process ---------------- */
  const bright = {
    vs: FULLSCREEN_VS,
    fs: FS_HEAD + `
in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
out vec4 oColor;
void main() {
  vec3 c = texture(uTex, vUV + uTexel * vec2(-0.5, -0.5)).rgb;
  c += texture(uTex, vUV + uTexel * vec2(0.5, -0.5)).rgb;
  c += texture(uTex, vUV + uTexel * vec2(-0.5, 0.5)).rgb;
  c += texture(uTex, vUV + uTexel * vec2(0.5, 0.5)).rgb;
  c *= 0.25;
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
  oColor = vec4(min(c * contrib, vec3(30.0)), 1.0);
}
`
  };

  const blur = {
    vs: FULLSCREEN_VS,
    fs: FS_HEAD + `
in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uDirection;
out vec4 oColor;
void main() {
  vec3 c = texture(uTex, vUV).rgb * 0.227027;
  c += texture(uTex, vUV + uDirection).rgb * 0.316216;
  c += texture(uTex, vUV - uDirection).rgb * 0.316216;
  c += texture(uTex, vUV + uDirection * 2.0).rgb * 0.070270;
  c += texture(uTex, vUV - uDirection * 2.0).rgb * 0.070270;
  oColor = vec4(c, 1.0);
}
`
  };

  const downsample = {
    vs: FULLSCREEN_VS,
    fs: FS_HEAD + `
in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uTexel;
out vec4 oColor;
void main() {
  vec3 c = texture(uTex, vUV + uTexel * vec2(-0.5, -0.5)).rgb;
  c += texture(uTex, vUV + uTexel * vec2(0.5, -0.5)).rgb;
  c += texture(uTex, vUV + uTexel * vec2(-0.5, 0.5)).rgb;
  c += texture(uTex, vUV + uTexel * vec2(0.5, 0.5)).rgb;
  oColor = vec4(c * 0.25, 1.0);
}
`
  };

  const composite = {
    vs: FULLSCREEN_VS,
    fs: FS_HEAD + `
in vec2 vUV;
uniform sampler2D uScene;
uniform sampler2D uBloomA;
uniform sampler2D uBloomB;
uniform sampler2D uBloomC;
uniform sampler2D uStreak;
uniform float uTime;
uniform float uExposure;
uniform float uCA;
uniform float uFlash;
uniform float uBloomStrength;
uniform float uWarpBlur;
out vec4 oColor;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 dir = vUV - 0.5;
  float d2 = dot(dir, dir);
  // chromatic aberration (stronger in corners, boosted on hit / boss phase)
  float ca = uCA * (0.25 + d2 * 2.4);
  vec3 col;
  col.r = texture(uScene, vUV + dir * ca).r;
  col.g = texture(uScene, vUV).g;
  col.b = texture(uScene, vUV - dir * ca).b;

  // radial speed blur during bombs / phase transitions
  if (uWarpBlur > 0.001) {
    vec3 acc = col;
    for (int i = 1; i <= 4; i++) {
      vec2 u2 = 1.0 - dir * (float(i) * 0.014 * uWarpBlur);
      vec2 uu = vUV - dir * (float(i) * 0.014 * uWarpBlur);
      acc.r += texture(uScene, uu + dir * ca).r;
      acc.g += texture(uScene, uu).g;
      acc.b += texture(uScene, uu - dir * ca).b;
    }
    col = mix(col, acc / 5.0, min(uWarpBlur, 1.0) * 0.75);
  }

  vec3 bloom = texture(uBloomA, vUV).rgb * 0.55 + texture(uBloomB, vUV).rgb * 0.75 + texture(uBloomC, vUV).rgb * 0.95;
  vec3 streak = texture(uStreak, vUV).rgb;
  col += bloom * uBloomStrength + streak * vec3(0.34, 0.58, 1.0) * 0.40;

  // screen flash (bomb / boss death / damage)
  col += uFlash * vec3(1.0, 0.94, 0.88) * (0.55 + 0.55 * exp(-d2 * 7.0));

  col *= uExposure;
  col = aces(col);
  col = pow(col, vec3(1.0 / 2.2));
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, 1.16);
  col += vec3(-0.010, 0.002, 0.018) * (1.0 - luma);
  col *= vec3(1.01, 1.0, 0.985);

  float vig = 1.0 - d2 * 1.18;
  col *= clamp(vig, 0.0, 1.0);

  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 43.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += n * 0.016;
  oColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`
  };

  const fxaa = {
    vs: FULLSCREEN_VS,
    fs: FS_HEAD + `
in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uTexel;
out vec4 oColor;
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec2 inv = uTexel;
  vec3 rgbM = texture(uTex, vUV).rgb;
  float lumaM = luma(rgbM);
  float lumaNW = luma(texture(uTex, vUV + vec2(-1.0, -1.0) * inv).rgb);
  float lumaNE = luma(texture(uTex, vUV + vec2(1.0, -1.0) * inv).rgb);
  float lumaSW = luma(texture(uTex, vUV + vec2(-1.0, 1.0) * inv).rgb);
  float lumaSE = luma(texture(uTex, vUV + vec2(1.0, 1.0) * inv).rgb);
  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  vec2 dir;
  dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
  dir.y = ((lumaNW + lumaSW) - (lumaNE + lumaSE));
  float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.125, 1.0 / 128.0);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * inv;
  vec3 rgbA = 0.5 * (texture(uTex, vUV + dir * (1.0 / 3.0 - 0.5)).rgb + texture(uTex, vUV + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 rgbB = rgbA * 0.5 + 0.25 * (texture(uTex, vUV + dir * -0.5).rgb + texture(uTex, vUV + dir * 0.5).rgb);
  float lumaB = luma(rgbB);
  oColor = vec4((lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB, 1.0);
}
`
  };

  window.SHADERS = { FULLSCREEN_VS, background, ship, fx, bright, blur, downsample, composite, fxaa };
})();
