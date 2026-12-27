/* Deferred pipeline shaders: sky LUT, shadows, G-buffer, lighting, SSR, volumetric fog, composite */
(function () {
  'use strict';
  const S = (window.SHADERS = window.SHADERS || {});
  const H = S.headFS, VH = S.headVS;

  /* ---------------- Sky LUT (equirectangular) ---------------- */
  S.skyLUT = {
    vs: S.fullscreenVS,
    fs: H + S.atmosphere + `
in vec2 vUV;
uniform vec3 uSunDir;
out vec4 oColor;
void main() {
  float phi = (vUV.x - 0.5) * 2.0 * ATMO_PI;
  float theta = vUV.y * ATMO_PI;
  vec3 d = vec3(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
  vec3 sd = normalize(uSunDir);
  vec3 c = atmosphereSky(d, sd);
  c = sunsetGrade(c, d, sd);
  // subtle sun disc baked into LUT for reflections
  float cosA = dot(d, sd);
  c += vec3(1.0, 0.62, 0.3) * 65.0 * smoothstep(0.9996, 0.9999, cosA);
  oColor = vec4(c, 1.0);
}
`
  };

  /* ---------------- CSM depth pass ---------------- */
  S.shadow = {
    vs: VH + `
layout(location = 0) in vec3 aPos;
uniform mat4 uModel;
uniform mat4 uLightVP;
void main() {
  gl_Position = uLightVP * uModel * vec4(aPos, 1.0);
}
`,
    fs: H + `
void main() {}
`
  };

  /* ---------------- G-buffer ---------------- */
  S.gbuffer = {
    vs: VH + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUV;
layout(location = 3) in vec4 aTangent;
uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProj;
uniform mat3 uNormalMat;
out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vUV;
out vec3 vTangent;
out float vTanSign;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(uNormalMat * aNormal);
  vTangent = mat3(uModel) * aTangent.xyz;
  vTanSign = aTangent.w;
  vUV = aUV;
  gl_Position = uProj * uView * wp;
}
`,
    fs: H + `
in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUV;
in vec3 vTangent;
in float vTanSign;
uniform sampler2D uAlbedoMap;
uniform sampler2D uNormalMap;
uniform vec3 uBaseColor;
uniform float uMetallic;
uniform float uRoughness;
uniform vec3 uEmissive;
uniform vec2 uUVScale;
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oEmissive;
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
  oAlbedo = vec4(albedo, metal);
  oNormal = vec4(N, rough);
  oEmissive = vec4(uEmissive, 1.0);
}
`
  };

  /* ---------------- Deferred lighting ---------------- */
  S.lighting = {
    vs: S.fullscreenVS,
    fs: H + S.common + `
in vec2 vUV;
uniform sampler2D uGAlbedo;
uniform sampler2D uGNormal;
uniform sampler2D uGEmissive;
uniform sampler2D uGDepth;
uniform sampler2D uSkyLUT;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec3 uSunColor;
uniform vec3 uAmbientColor;
uniform float uSunDiscIntensity;
uniform int uLightCount;
uniform vec3 uLightPos[16];
uniform vec3 uLightColor[16];
uniform float uLightRadius[16];
out vec4 oColor;

void main() {
  float depth = texture(uGDepth, vUV).r;
  vec4 ndc = vec4(vUV * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 wp = uInvViewProj * ndc;
  vec3 worldPos = wp.xyz / wp.w;
  vec3 V = normalize(uCamPos - worldPos);

  if (depth >= 0.99999) {
    vec3 viewDir = normalize(-V);
    vec3 sky = texture(uSkyLUT, dirToSkyUV(viewDir)).rgb;
    float cosSun = dot(viewDir, uSunDir);
    float sunAmt = max(cosSun, 0.0);
    sky += uSunColor * uSunDiscIntensity * smoothstep(0.99982, 0.99995, cosSun);
    // atmospheric halo around the sun (bloom-like aureole in the sky shader)
    sky += uSunColor * (0.55 * pow(sunAmt, 180.0) + 0.085 * pow(sunAmt, 16.0));
    oColor = vec4(sky, 1.0);
    return;
  }

  vec4 gA = texture(uGAlbedo, vUV);
  vec4 gN = texture(uGNormal, vUV);
  vec4 gE = texture(uGEmissive, vUV);
  vec3 albedo = gA.rgb;
  float metal = clamp(gA.a, 0.0, 1.0);
  vec3 N = normalize(gN.rgb);
  float rough = clamp(gN.a, 0.03, 1.0);

  vec3 color = vec3(0.0);

  // sun (CSM shadowed)
  float shadow = computeShadow(worldPos, N);
  color += directLightBRDF(N, V, uSunDir, albedo, metal, rough) * uSunColor * shadow;

  // dynamic point lights
  for (int i = 0; i < 16; i++) {
    if (i >= uLightCount) break;
    vec3 lv = uLightPos[i] - worldPos;
    float d2 = dot(lv, lv);
    float dist = sqrt(d2);
    vec3 L = lv / max(dist, 1e-4);
    float att = pointAttenuation(dist, uLightRadius[i]);
    color += directLightBRDF(N, V, L, albedo, metal, rough) * uLightColor[i] * att;
  }

  // ambient diffuse from pre-integrated sky (blurred LUT)
  vec3 ambDir = normalize(N + vec3(0.0, 0.35, 0.0));
  vec3 skyAmb = textureLod(uSkyLUT, dirToSkyUV(ambDir), 7.0).rgb;
  color += albedo * (1.0 - metal) * skyAmb * uAmbientColor;

  color += gE.rgb;
  oColor = vec4(color, 1.0);
}
`
  };

  /* ---------------- Screen-space reflections + environment specular ---------------- */
  S.ssr = {
    vs: S.fullscreenVS,
    fs: H + S.common + `
in vec2 vUV;
uniform sampler2D uLitTex;
uniform sampler2D uDepthTex;
uniform sampler2D uNormalTex;
uniform sampler2D uAlbedoTex;
uniform sampler2D uSkyLUT;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform mat4 uInvView;
uniform float uNear;
uniform int uSSRSteps;
uniform float uSSRMaxDist;
out vec4 oColor;

void main() {
  vec4 lit = texture(uLitTex, vUV);
  float depth = texture(uDepthTex, vUV).r;
  if (depth >= 0.99999) { oColor = lit; return; }
  vec4 gN = texture(uNormalTex, vUV);
  vec4 gA = texture(uAlbedoTex, vUV);
  vec3 Nw = normalize(gN.rgb);
  float rough = clamp(gN.a, 0.03, 1.0);
  vec3 albedo = gA.rgb;
  float metal = clamp(gA.a, 0.0, 1.0);

  vec4 vpH = uInvProj * vec4(vUV * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vpH /= vpH.w;
  vec3 P = vpH.xyz;
  vec3 N = normalize(mat3(uView) * Nw);
  vec3 V = normalize(-P);
  float NoV = max(dot(N, V), 1e-4);
  vec3 R = reflect(-V, N);
  vec3 f0 = mix(vec3(0.04), albedo, metal);
  vec3 specWeight = envBRDFApprox(f0, rough, NoV);

  vec3 Rworld = normalize(mat3(uInvView) * R);
  vec3 reflDir = normalize(mix(Rworld, Nw, rough * rough * 0.72));
  vec3 skyRefl = textureLod(uSkyLUT, dirToSkyUV(reflDir), rough * 6.3).rgb;
  // sun glint in sky reflection
  float cosSun = max(dot(Rworld, uSunDir), 0.0);
  skyRefl += vec3(1.0, 0.75, 0.45) * 2.2 * smoothstep(0.985, 0.9998, cosSun) * (1.0 - rough);

  vec3 reflColor = skyRefl;
  float ssrFade = 1.0 - smoothstep(0.16, 0.55, rough);
  if (ssrFade > 0.001) {
    float maxDist = uSSRMaxDist;
    vec3 origin = P + N * (0.05 + 0.002 * (-P.z));
    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    float prevT = 0.0;
    bool hit = false;
    float hitT = 0.0;
    int nSteps = uSSRSteps;
    for (int i = 0; i < 80; i++) {
      if (i >= nSteps) break;
      float f = (float(i) + 0.5 + (jitter - 0.5) * 0.45) / float(nSteps);
      float t = maxDist * f * f;
      vec3 pos = origin + R * t;
      if (pos.z > -0.05) break;
      vec4 clip = uProj * vec4(pos, 1.0);
      if (clip.w <= 0.0) break;
      vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
      if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) break;
      float sd = texture(uDepthTex, suv).r;
      if (sd < 0.99999) {
        vec4 sp = uInvProj * vec4(suv * 2.0 - 1.0, sd * 2.0 - 1.0, 1.0);
        sp /= sp.w;
        float diff = sp.z - pos.z;
        float thick = 0.10 + 0.055 * t + 0.018 * (-sp.z);
        if (diff > 0.0 && diff < thick && t > 0.12) {
          hit = true;
          hitT = t;
          break;
        }
      }
      prevT = t;
    }
    if (hit) {
      float tA = prevT, tB = hitT;
      for (int k = 0; k < 5; k++) {
        float tm = 0.5 * (tA + tB);
        vec3 pos = origin + R * tm;
        vec4 clip = uProj * vec4(pos, 1.0);
        vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
        float sd = texture(uDepthTex, suv).r;
        bool ok = false;
        if (sd < 0.99999) {
          vec4 sp = uInvProj * vec4(suv * 2.0 - 1.0, sd * 2.0 - 1.0, 1.0);
          sp /= sp.w;
          float diff = sp.z - pos.z;
          float thick = 0.10 + 0.055 * tm + 0.018 * (-sp.z);
          ok = diff > 0.0 && diff < thick;
        }
        if (ok) tB = tm; else tA = tm;
      }
      vec3 pos = origin + R * tB;
      vec4 clip = uProj * vec4(pos, 1.0);
      vec2 hitUV = clip.xy / clip.w * 0.5 + 0.5;
      vec2 clampedUV = clamp(hitUV, vec2(0.001), vec2(0.999));
      float edge = smoothstep(0.0, 0.07, min(min(hitUV.x, 1.0 - hitUV.x), min(hitUV.y, 1.0 - hitUV.y)));
      vec3 hitCol = texture(uLitTex, clampedUV).rgb;
      hitCol = min(hitCol, vec3(24.0));
      reflColor = mix(skyRefl, hitCol, edge * ssrFade);
    }
  }

  vec3 refl = reflColor * specWeight;
  // keep a little sky light leak so mirrored blacks never go fully dead in occluded areas
  oColor = vec4(lit.rgb + refl, 1.0);
}
`
  };

  /* ---------------- Volumetric height fog with CSM shadowed sun scattering (half res) ---------------- */
  S.fog = {
    vs: S.fullscreenVS,
    fs: H + S.common + `
in vec2 vUV;
uniform sampler2D uDepthTex;
uniform sampler2D uSkyLUT;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec3 uSunColor;
uniform int uFogSteps;
uniform float uFogDensity;       // exponential height haze density at ground level
uniform float uFogFalloff;       // height falloff of the haze (1 / m)
uniform float uFogMistDensity;   // peak density of the low-lying mist layer
uniform float uFogMistHeight;    // centre height of the mist layer
uniform float uFogMistThickness; // gaussian thickness of the mist layer
uniform float uFogMaxDist;
uniform float uFogSunStrength;
uniform float uFogAmbientStrength;
uniform float uTime;
uniform int uFogLightCount;
uniform vec3 uFogLightPos[4];
uniform vec3 uFogLightColor[4];
uniform float uFogLightRadius[4];
out vec4 oFog;

void main() {
  float depth = texture(uDepthTex, vUV).r;
  vec4 farP = uInvViewProj * vec4(vUV * 2.0 - 1.0, 1.0, 1.0);
  farP /= farP.w;
  vec3 rd = normalize(farP.xyz - uCamPos);
  float tMax = uFogMaxDist;
  if (depth < 0.99999) {
    vec4 wp = uInvViewProj * vec4(vUV * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    wp /= wp.w;
    tMax = min(tMax, length(wp.xyz - uCamPos));
  }
  if (tMax < 0.05) { oFog = vec4(0.0, 0.0, 0.0, 1.0); return; }

  // dual-lobe Henyey-Greenstein phase: strong forward lobe for crepuscular rays + faint back scatter
  float cosSun = dot(rd, uSunDir);
  float gF = 0.78, gF2 = gF * gF;
  float hgF = (1.0 - gF2) / (12.5663 * pow(max(1.0 + gF2 - 2.0 * gF * cosSun, 1e-4), 1.5));
  float gB = 0.25, gB2 = gB * gB;
  float hgB = (1.0 - gB2) / (12.5663 * pow(max(1.0 + gB2 + 2.0 * gB * cosSun, 1e-4), 1.5));
  float iso = 1.0 / 12.5663;
  float phase = iso * 0.20 + hgF * 0.68 + hgB * 0.12;

  // ambient in-scattered sky colour along the view ray (sampled from the atmosphere LUT)
  vec3 ambColor = textureLod(uSkyLUT, dirToSkyUV(vec3(rd.x, max(rd.y, 0.06), rd.z)), 6.0).rgb;
  // a touch of warm ground bounce for the low mist
  vec3 groundBounce = uSunColor * 0.012 + vec3(0.035, 0.032, 0.03);

  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  int steps = uFogSteps;
  float dt = tMax / float(steps);
  vec3 scatter = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < 64; i++) {
    if (i >= steps) break;
    float t = (float(i) + jitter) * dt;
    vec3 p = uCamPos + rd * t;
    float h = max(p.y, 0.0);

    // --- height fog: exponential haze + gaussian low mist with animated wisps ---
    float haze = uFogDensity * exp(-uFogFalloff * h);
    float mh = (h - uFogMistHeight) / max(uFogMistThickness, 0.05);
    float mistLayer = exp(-mh * mh);
    float wisp = 0.58 + 0.42 * sin(p.x * 0.19 + uTime * 0.06 + sin(p.z * 0.13 + 0.7)) *
                           cos(p.z * 0.16 - uTime * 0.045 + p.x * 0.06);
    wisp = clamp(wisp, 0.18, 1.12);
    float mist = uFogMistDensity * mistLayer * wisp;
    float dens = (haze + mist) * (0.93 + 0.07 * sin(p.x * 0.09 + p.z * 0.06 + uTime * 0.07));

    // --- sun shadow test per march step (CSM) -> volumetric light shafts ---
    float vis = sampleFogShadow(p);
    vec3 sunScatter = uSunColor * uFogSunStrength * phase * vis;
    vec3 ambScatter = (ambColor * uFogAmbientStrength + groundBounce * (0.35 + mistLayer * 0.65));

    // --- local lamp in-scattering (no shadow, gives soft volumetric halos around the gantry lamps) ---
    vec3 lampScatter = vec3(0.0);
    for (int j = 0; j < 4; j++) {
      if (j >= uFogLightCount) break;
      vec3 lv = uFogLightPos[j] - p;
      float d = length(lv);
      float att = max(1.0 - d / max(uFogLightRadius[j], 0.1), 0.0);
      att = (att * att) / (1.0 + 0.42 * d * d);
      lampScatter += uFogLightColor[j] * att;
    }

    vec3 inScatter = dens * (sunScatter + ambScatter + lampScatter * 1.35);
    float stepT = exp(-dens * 1.12 * dt);
    scatter += T * inScatter * (1.0 - stepT) / 1.12;
    T *= stepT;
  }
  oFog = vec4(scatter, T);
}
`
  };

  /* ---------------- Composite scene + depth-aware fog upsample ---------------- */
  S.composite = {
    vs: S.fullscreenVS,
    fs: H + `
in vec2 vUV;
uniform sampler2D uSceneTex;
uniform sampler2D uDepthTex;
uniform sampler2D uFogTex;
uniform vec2 uFogSize;
uniform float uNear;
uniform float uFar;
out vec4 oColor;

float linearDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
}

void main() {
  vec3 scene = texture(uSceneTex, vUV).rgb;
  float dC = texture(uDepthTex, vUV).r;
  float zC = linearDepth(dC);
  vec2 halfCoord = vUV * uFogSize - 0.5;
  vec2 base = floor(halfCoord);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  vec2 lo = vec2(0.5) / uFogSize;
  vec2 hi = vec2(1.0) - lo;
  // 3x3 depth-aware tent upsample: keeps shafts crisp at silhouettes without blocky halos
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 cell = base + vec2(float(x), float(y)) + 0.5;
      vec2 cuv = clamp(cell / uFogSize, lo, hi);
      float dN = texture(uDepthTex, cuv).r;
      float zN = linearDepth(dN);
      float depthW = 1.0 / (0.02 + abs(zN - zC) * 0.32);
      float tentX = 1.0 - 0.5 * abs(cell.x - vUV.x * uFogSize.x);
      float tentY = 1.0 - 0.5 * abs(cell.y - vUV.y * uFogSize.y);
      float w = depthW * max(tentX, 0.05) * max(tentY, 0.05);
      acc += texture(uFogTex, cuv) * w;
      wsum += w;
    }
  }
  vec4 fog = acc / max(wsum, 1e-5);
  vec3 color = scene * fog.a + fog.rgb;
  oColor = vec4(color, 1.0);
}
`
  };
})();
