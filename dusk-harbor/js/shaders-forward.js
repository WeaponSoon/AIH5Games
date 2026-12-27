/* Forward / post shaders: weapon viewmodel, additive sprites & lines, muzzle flash, bloom, tonemap, FXAA */
(function () {
  'use strict';
  const S = (window.SHADERS = window.SHADERS || {});
  const H = S.headFS, VH = S.headVS;

  const PBR_UNIFORMS = `
uniform vec3 uCamPos;
uniform vec3 uSunColor;
uniform vec3 uAmbientColor;
uniform int uLightCount;
uniform vec3 uLightPos[16];
uniform vec3 uLightColor[16];
uniform float uLightRadius[16];
`;

  /* ---------------- Weapon forward pass ---------------- */
  S.weapon = {
    vs: VH + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUV;
layout(location = 3) in vec4 aTangent;
uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uWeaponProj;
uniform mat3 uNormalMat;
out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vTangent;
out vec2 vUV;
out float vTanSign;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(uNormalMat * aNormal);
  vTangent = mat3(uModel) * aTangent.xyz;
  vTanSign = aTangent.w;
  vUV = aUV;
  gl_Position = uWeaponProj * uView * wp;
}
`,
    fs: H + S.common + `
in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vTangent;
in vec2 vUV;
in float vTanSign;
uniform sampler2D uAlbedoMap;
uniform sampler2D uNormalMap;
uniform sampler2D uSkyLUT;
uniform vec3 uBaseColor;
uniform float uMetallic;
uniform float uRoughness;
uniform vec3 uEmissive;
uniform vec2 uUVScale;
` + PBR_UNIFORMS + `
out vec4 oColor;
void main() {
  vec2 uv = vUV * uUVScale;
  vec4 alb = texture(uAlbedoMap, uv);
  vec4 nm = texture(uNormalMap, uv);
  vec3 N = normalize(vNormal);
  vec3 T = normalize(vTangent - N * dot(N, vTangent));
  vec3 B = cross(N, T) * vTanSign;
  vec3 nts = nm.rgb * 2.0 - 1.0;
  N = normalize(T * nts.x + B * nts.y + N * nts.z);
  vec3 albedo = alb.rgb * uBaseColor;
  float metal = clamp(uMetallic * alb.a, 0.0, 1.0);
  float rough = clamp(uRoughness * nm.a, 0.04, 1.0);
  vec3 V = normalize(uCamPos - vWorldPos);
  float NoV = max(dot(N, V), 1e-4);

  vec3 color = vec3(0.0);
  float shadow = computeShadow(vWorldPos, N);
  color += directLightBRDF(N, V, uSunDir, albedo, metal, rough) * uSunColor * shadow;
  for (int i = 0; i < 16; i++) {
    if (i >= uLightCount) break;
    vec3 lv = uLightPos[i] - vWorldPos;
    float dist = length(lv);
    vec3 L = lv / max(dist, 1e-4);
    float att = pointAttenuation(dist, uLightRadius[i]);
    color += directLightBRDF(N, V, L, albedo, metal, rough) * uLightColor[i] * att;
  }
  vec3 skyAmb = textureLod(uSkyLUT, dirToSkyUV(normalize(N + vec3(0.0, 0.35, 0.0))), 7.0).rgb;
  color += albedo * (1.0 - metal) * skyAmb * uAmbientColor;
  vec3 R = reflect(-V, N);
  vec3 f0 = mix(vec3(0.04), albedo, metal);
  vec3 reflDir = normalize(mix(R, N, rough * rough * 0.72));
  vec3 env = textureLod(uSkyLUT, dirToSkyUV(reflDir), rough * 6.3).rgb;
  float cosSun = max(dot(R, uSunDir), 0.0);
  env += vec3(1.0, 0.75, 0.45) * 2.4 * smoothstep(0.985, 0.9998, cosSun) * (1.0 - rough);
  color += env * envBRDFApprox(f0, rough, NoV);
  color += uEmissive;
  oColor = vec4(color, 1.0);
}
`
  };

  /* ---------------- Additive point sprites ---------------- */
  S.points = {
    vs: VH + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
layout(location = 2) in float aSize;
uniform mat4 uView;
uniform mat4 uProj;
uniform float uPointScale;
uniform float uMaxSize;
out vec3 vColor;
void main() {
  vec4 vp = uView * vec4(aPos, 1.0);
  gl_Position = uProj * vp;
  float dist = max(-vp.z, 0.05);
  gl_PointSize = clamp(uPointScale * aSize / dist, 1.0, uMaxSize);
  vColor = aColor;
}
`,
    fs: H + `
in vec3 vColor;
out vec4 oColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float glow = pow(1.0 - r2, 2.2);
  float core = pow(max(1.0 - r * 1.9, 0.0), 3.0);
  oColor = vec4(vColor * (glow + core * 0.9), 1.0);
}
`
  };

  /* ---------------- Additive dynamic lines (tracers / plasma) ---------------- */
  S.lines = {
    vs: VH + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
uniform mat4 uView;
uniform mat4 uProj;
out vec3 vColor;
void main() {
  gl_Position = uProj * uView * vec4(aPos, 1.0);
  vColor = aColor;
}
`,
    fs: H + `
in vec3 vColor;
out vec4 oColor;
void main() {
  oColor = vec4(vColor, 1.0);
}
`
  };

  /* ---------------- Muzzle flash billboard ---------------- */
  S.flash = {
    vs: VH + `
uniform mat4 uView;
uniform mat4 uWeaponProj;
uniform vec3 uFlashPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uFlashSize;
out vec2 vUV;
void main() {
  vec2 q = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vec3 wp = uFlashPos + (uCamRight * q.x + uCamUp * q.y) * uFlashSize;
  vUV = q;
  gl_Position = uWeaponProj * uView * vec4(wp, 1.0);
}
`,
    fs: H + `
in vec2 vUV;
uniform vec3 uFlashColor;
uniform float uFlashAlpha;
uniform float uFlashSeed;
out vec4 oColor;
void main() {
  vec2 p = vUV;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float star = pow(abs(cos(ang * 2.5 + uFlashSeed)), 11.0) * 0.65 +
               pow(abs(cos(ang * 4.0 - uFlashSeed * 1.7)), 26.0) * 0.35;
  float glow = exp(-r * 5.2) * 1.35;
  float rays = star * exp(-r * 3.4);
  float falloff = smoothstep(1.0, 0.72, r);
  float alpha = clamp(glow + rays, 0.0, 1.0) * falloff * uFlashAlpha;
  oColor = vec4(uFlashColor * alpha * 1.9, 1.0);
}
`
  };

  /* ---------------- Bloom ---------------- */
  S.bloomBright = {
    vs: S.fullscreenVS,
    fs: H + `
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
  c = min(c * contrib, vec3(30.0));
  oColor = vec4(c, 1.0);
}
`
  };

  S.blur = {
    vs: S.fullscreenVS,
    fs: H + `
in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uDirection;
out vec4 oColor;
void main() {
  vec3 c = texture(uTex, vUV).rgb * 0.227027;
  c += texture(uTex, vUV + uDirection * 1.0).rgb * 0.316216;
  c += texture(uTex, vUV - uDirection * 1.0).rgb * 0.316216;
  c += texture(uTex, vUV + uDirection * 2.0).rgb * 0.070270;
  c += texture(uTex, vUV - uDirection * 2.0).rgb * 0.070270;
  oColor = vec4(c, 1.0);
}
`
  };

  /* ---------------- Tonemap / grade ---------------- */
  S.tonemap = {
    vs: S.fullscreenVS,
    fs: H + `
in vec2 vUV;
uniform sampler2D uSceneTex;
uniform sampler2D uBloomA;
uniform sampler2D uBloomB;
uniform float uBloomStrength;
uniform float uExposure;
uniform float uSaturation;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
out vec4 oColor;
vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
void main() {
  vec3 c = texture(uSceneTex, vUV).rgb;
  vec3 bloom = texture(uBloomA, vUV).rgb * 0.55 + texture(uBloomB, vUV).rgb * 0.85;
  c += bloom * uBloomStrength;
  c *= uExposure;
  // gentle filmic lift before the curve
  c = acesFilm(c);
  c = pow(c, vec3(1.0 / 2.2));
  // film grade: slightly teal shadows, warm highlights
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, uSaturation);
  c += vec3(-0.008, 0.004, 0.014) * (1.0 - luma);
  c *= vec3(1.02, 1.0, 0.97);
  vec2 q = vUV - 0.5;
  float vig = 1.0 - dot(q, q) * uVignette;
  c *= clamp(vig, 0.0, 1.0);
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c += n * uGrain;
  oColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`
  };

  /* ---------------- FXAA ---------------- */
  S.fxaa = {
    vs: S.fullscreenVS,
    fs: H + `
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
  float lumaNE = luma(texture(uTex, vUV + vec2( 1.0, -1.0) * inv).rgb);
  float lumaSW = luma(texture(uTex, vUV + vec2(-1.0,  1.0) * inv).rgb);
  float lumaSE = luma(texture(uTex, vUV + vec2( 1.0,  1.0) * inv).rgb);
  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  vec2 dir;
  dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
  dir.y = ((lumaNW + lumaSW) - (lumaNE + lumaSE));
  float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.25 * 0.125, 1.0 / 128.0);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * inv;
  vec3 rgbA = 0.5 * (texture(uTex, vUV + dir * (1.0 / 3.0 - 0.5)).rgb +
                     texture(uTex, vUV + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 rgbB = rgbA * 0.5 + 0.25 * (texture(uTex, vUV + dir * -0.5).rgb +
                                   texture(uTex, vUV + dir * 0.5).rgb);
  float lumaB = luma(rgbB);
  oColor = vec4((lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB, 1.0);
}
`
  };
})();
