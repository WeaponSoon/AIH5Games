/* Shared GLSL chunks: atmosphere, PBR BRDF, cascaded shadow sampling */
(function () {
  'use strict';
  const SH = (window.SHADERS = window.SHADERS || {});

  SH.headFS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
`;
  SH.headVS = `#version 300 es
precision highp float;
precision highp int;
`;
  SH.fullscreenVS = `#version 300 es
precision highp float;
out vec2 vUV;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 1.0, 1.0);
}
`;

  /* ---------------- Atmosphere (single-scattering Nishita style) ---------------- */
  SH.atmosphere = `
const float ATMO_PI = 3.14159265359;
const float ATMO_RE = 6371.0;
const float ATMO_RA = 6471.0;
const float ATMO_HR = 8.0;
const float ATMO_HM = 1.2;
const vec3 ATMO_BETA_R = vec3(5.8e-3, 13.5e-3, 33.1e-3);
const vec3 ATMO_BETA_M = vec3(10.0e-3);
const float ATMO_MIE_G = 0.76;
const float ATMO_SUN_INTENSITY = 26.0;
const float ATMO_CAM_ALT = 0.2;

vec2 atmoRaySphere(vec3 ro, vec3 rd, float radius) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - radius * radius;
  float d = b * b - c;
  if (d < 0.0) return vec2(1e9, -1e9);
  float s = sqrt(d);
  return vec2(-b - s, -b + s);
}

vec3 atmosphereSky(vec3 rd, vec3 sunDir) {
  rd = normalize(rd);
  sunDir = normalize(sunDir);
  vec3 ro = vec3(0.0, ATMO_RE + ATMO_CAM_ALT, 0.0);
  vec2 planetHit = atmoRaySphere(ro, rd, ATMO_RE);
  if (planetHit.x > 0.0 && planetHit.x < 1e8) {
    return vec3(0.035, 0.030, 0.026) * 6.0;
  }
  float tMax = atmoRaySphere(ro, rd, ATMO_RA).y;
  const int STEPS = 16;
  const int LSTEPS = 12;
  float mu = dot(rd, sunDir);
  float phaseR = 3.0 / (16.0 * ATMO_PI) * (1.0 + mu * mu);
  float g = ATMO_MIE_G;
  float g2 = g * g;
  float phaseM = 3.0 / (8.0 * ATMO_PI) * ((1.0 - g2) * (1.0 + mu * mu)) /
                 ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  float prevT = 0.0;
  for (int i = 0; i < STEPS; i++) {
    float f = (float(i) + 0.5) / float(STEPS);
    float t = tMax * f * f * 0.35 + tMax * f * 0.65;
    float dt = t - prevT;
    prevT = t;
    vec3 p = ro + rd * t;
    float h = max(length(p) - ATMO_RE, 0.0);
    float densR = exp(-h / ATMO_HR);
    float densM = exp(-h / ATMO_HM);

    vec2 ground = atmoRaySphere(p, sunDir, ATMO_RE);
    bool blocked = ground.x > 0.0 && ground.x < 1e8;
    float odR = 0.0;
    float odM = 0.0;
    if (!blocked) {
      float sunTMax = atmoRaySphere(p, sunDir, ATMO_RA).y;
      // the density decays over ~Hr/sin(elevation) along the sun ray; sample only that useful span
      float sinE = max(sunDir.y, 0.035);
      float lSpan = min(sunTMax, ATMO_HR / sinE * 9.0);
      float dl = lSpan / float(LSTEPS);
      for (int j = 0; j < LSTEPS; j++) {
        float lt = (float(j) + 0.5) * dl;
        vec3 q = p + sunDir * lt;
        float hq = max(length(q) - ATMO_RE, 0.0);
        odR += exp(-hq / ATMO_HR) * dl;
        odM += exp(-hq / ATMO_HM) * dl;
      }
    } else {
      odR = 1e5;
      odM = 1e5;
    }
    vec3 trans = exp(-(ATMO_BETA_R * odR + ATMO_BETA_M * odM * 1.1));
    sumR += densR * trans * dt;
    sumM += densM * trans * dt;
  }
  return ATMO_SUN_INTENSITY * (sumR * ATMO_BETA_R * phaseR + sumM * ATMO_BETA_M * phaseM);
}

/* Artistic golden-hour grade layered on top of single scattering (adds missing multiple-scatter warmth) */
vec3 sunsetGrade(vec3 c, vec3 d, vec3 sunDir) {
  float cosS = dot(d, sunDir);
  float elev = clamp(d.y, 0.0, 1.0);
  float horizon = exp(-elev * 7.5);
  float nearSun = pow(max(cosS, 0.0), 3.0);
  float away = pow(max(-cosS * 0.5 + 0.5, 0.0), 2.0);
  vec3 col = c * mix(vec3(0.78, 0.76, 0.98), vec3(1.0, 0.92, 0.88), horizon);
  col *= 0.62 + 0.38 * (1.0 - horizon);
  vec3 gold = vec3(1.35, 0.52, 0.16);
  vec3 rose = vec3(0.6, 0.22, 0.34);
  col += gold * horizon * (0.16 + 1.75 * nearSun);
  col += rose * horizon * away * 0.42;
  col += vec3(0.5, 0.24, 0.09) * pow(max(cosS, 0.0), 6.0) * (1.0 - horizon) * 0.55;
  return col;
}
`;

  /* ---------------- Common PBR + shadow sampling ---------------- */
  SH.common = `
const float PI = 3.14159265359;
float saturate(float x) { return clamp(x, 0.0, 1.0); }

uniform mat4 uView;
uniform vec3 uSunDir;

uniform mat4 uShadowMat[4];
uniform sampler2DShadow uShadowMap0;
uniform sampler2DShadow uShadowMap1;
uniform sampler2DShadow uShadowMap2;
uniform sampler2DShadow uShadowMap3;
uniform float uCascadeSplits[4];
uniform float uCascadeTexel[4];
uniform float uCascadeDepthRange[4];
uniform float uShadowTexelSize;

float D_GGX(float NoH, float a) {
  float a2 = a * a;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d + 1e-7);
}
float G1_Schlick(float NoX, float k) {
  return NoX / (NoX * (1.0 - k) + k + 1e-7);
}
float G_Smith(float NoV, float NoL, float rough) {
  float r = rough + 1.0;
  float k = r * r / 8.0;
  return G1_Schlick(NoV, k) * G1_Schlick(NoL, k);
}
vec3 F_Schlick(vec3 f0, float VoH) {
  return f0 + (vec3(1.0) - f0) * pow(1.0 - VoH, 5.0);
}
vec3 directLightBRDF(vec3 N, vec3 V, vec3 L, vec3 albedo, float metal, float rough) {
  float NoL = max(dot(N, L), 0.0);
  if (NoL <= 0.0) return vec3(0.0);
  float NoV = max(dot(N, V), 1e-4);
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float VoH = max(dot(V, H), 0.0);
  vec3 f0 = mix(vec3(0.04), albedo, metal);
  float a = max(rough * rough, 0.003);
  float D = D_GGX(NoH, a);
  float G = G_Smith(NoV, NoL, rough);
  vec3 F = F_Schlick(f0, VoH);
  vec3 spec = (D * G * F) / (4.0 * NoV * NoL + 1e-4);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metal);
  return (kD * albedo / PI + spec) * NoL;
}
vec3 envBRDFApprox(vec3 f0, float rough, float NoV) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = rough * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  vec2 AB = vec2(-1.04, 1.04) * a004 + r.zw;
  return f0 * AB.x + AB.y;
}
vec2 dirToSkyUV(vec3 d) {
  d = normalize(d);
  return vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}
float pointAttenuation(float dist, float radius) {
  float ratio = dist / max(radius, 0.001);
  float ratio2 = ratio * ratio;
  float att = max(1.0 - ratio2 * ratio2, 0.0);
  return (att * att) / (1.0 + 0.35 * dist * dist);
}

float shadowTap(int i, vec2 uv, float ref) {
  if (i == 0) return texture(uShadowMap0, vec3(uv, ref));
  if (i == 1) return texture(uShadowMap1, vec3(uv, ref));
  if (i == 2) return texture(uShadowMap2, vec3(uv, ref));
  return texture(uShadowMap3, vec3(uv, ref));
}
int pickCascade(float viewZ) {
  int ci = 0;
  if (viewZ > uCascadeSplits[0]) ci = 1;
  if (viewZ > uCascadeSplits[1]) ci = 2;
  if (viewZ > uCascadeSplits[2]) ci = 3;
  return ci;
}
float sampleCascadePCF(int ci, vec3 worldPos, float NdotL, vec3 N) {
  vec3 wp = worldPos + N * (uCascadeTexel[ci] * 1.5);
  vec4 sc = uShadowMat[ci] * vec4(wp, 1.0);
  vec3 p = sc.xyz / sc.w * 0.5 + 0.5;
  if (p.x <= 0.001 || p.x >= 0.999 || p.y <= 0.001 || p.y >= 0.999 || p.z >= 1.0) return 1.0;
  float bias = (0.02 + 0.06 * (1.0 - clamp(NdotL, 0.0, 1.0))) / uCascadeDepthRange[ci];
  float ref = p.z - bias;
  vec2 t = vec2(uShadowTexelSize);
  float sum = 0.0;
  sum += shadowTap(ci, p.xy + vec2(-1.0, -1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2( 0.0, -1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2( 1.0, -1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2(-1.0,  0.0) * t, ref);
  sum += shadowTap(ci, p.xy, ref);
  sum += shadowTap(ci, p.xy + vec2( 1.0,  0.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2(-1.0,  1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2( 0.0,  1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2( 1.0,  1.0) * t, ref);
  return sum / 9.0;
}
/* Stable cascaded shadow lookup with smooth cascade blending */
float computeShadow(vec3 worldPos, vec3 N) {
  float viewZ = -(uView * vec4(worldPos, 1.0)).z;
  if (viewZ > uCascadeSplits[3]) return 1.0;
  int ci = pickCascade(viewZ);
  float NdotL = max(dot(N, uSunDir), 0.0);
  float s = sampleCascadePCF(ci, worldPos, NdotL, N);
  float farSplit = uCascadeSplits[ci];
  float nearSplit = ci == 0 ? 0.0 : uCascadeSplits[ci - 1];
  float blendStart = mix(nearSplit, farSplit, 0.88);
  if (ci < 3 && viewZ > blendStart) {
    float t = smoothstep(blendStart, farSplit, viewZ);
    float s2 = sampleCascadePCF(ci + 1, worldPos, NdotL, N);
    s = mix(s, s2, t);
  }
  return s;
}
/* Cheaper shadow sample used by volumetric fog */
float sampleFogShadow(vec3 pos) {
  float viewZ = -(uView * vec4(pos, 1.0)).z;
  if (viewZ <= 0.0 || viewZ > uCascadeSplits[3]) return 1.0;
  int ci = pickCascade(viewZ);
  vec4 sc = uShadowMat[ci] * vec4(pos, 1.0);
  vec3 p = sc.xyz / sc.w * 0.5 + 0.5;
  if (p.x <= 0.002 || p.x >= 0.998 || p.y <= 0.002 || p.y >= 0.998 || p.z >= 1.0) return 1.0;
  float ref = p.z - 0.028 / uCascadeDepthRange[ci];
  vec2 t = vec2(uShadowTexelSize) * 1.4;
  float sum = 0.0;
  sum += shadowTap(ci, p.xy + vec2(-1.0, -1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2( 1.0, -1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2(-1.0,  1.0) * t, ref);
  sum += shadowTap(ci, p.xy + vec2( 1.0,  1.0) * t, ref);
  return sum * 0.25;
}
`;
})();
