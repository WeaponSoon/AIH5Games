/* Deferred renderer: CSM shadows, G-buffer, PBR lighting, SSR, volumetric fog, forward weapon, bloom, tonemap, FXAA */
(function () {
  'use strict';
  const { m4, vec3, clamp, lerp } = window.M;

  const SHADOW_SIZE = 2048;
  const SKY_W = 512, SKY_H = 256;
  const CASCADE_SPLIT = [9.3, 20.6, 44.2, 140.0];

  /* 16 hemisphere samples (tangent-space, denser near the origin) for SSAO */
  function buildAOKernel() {
    let s = 0x9e3779b9 >>> 0;
    const rnd = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const k = new Float32Array(16 * 3);
    for (let i = 0; i < 16; i++) {
      let x = rnd() * 2 - 1, y = rnd() * 2 - 1, z = 0.15 + rnd() * 0.85;
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      const scale = 0.12 + 0.88 * Math.pow((i + 1) / 16, 2);
      k[i * 3] = x * scale; k[i * 3 + 1] = y * scale; k[i * 3 + 2] = z * scale;
    }
    return k;
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', {
        antialias: false, alpha: false, depth: false, stencil: false,
        powerPreference: 'high-performance', preserveDrawingBuffer: false
      });
      if (!gl) throw new Error('当前浏览器不支持 WebGL2');
      this.gl = gl;
      const extF = gl.getExtension('EXT_color_buffer_float');
      const extHF = gl.getExtension('EXT_color_buffer_half_float');
      if (!extF && !extHF) throw new Error('当前设备不支持浮点渲染目标（EXT_color_buffer_float）');
      gl.getExtension('OES_texture_float_linear');
      this.floatOK = !!extF || !!extHF;
      console.log('[renderer] EXT_color_buffer_float:', !!extF, 'half_float:', !!extHF);

      this.width = 1;
      this.height = 1;
      this.quality = { fogSteps: 36, ssrSteps: 44, maxPointSize: 140 };
      this.time = 0;
      this.frameIndex = 0;
      this._initResources();
    }

    _initResources() {
      const gl = this.gl;
      const S = window.SHADERS;
      // empty VAO for gl_VertexID fullscreen passes
      this.emptyVAO = gl.createVertexArray();

      // programs
      this.prog = {
        skyLUT: new GL.Program(gl, S.skyLUT.vs, S.skyLUT.fs, 'skyLUT'),
        shadow: new GL.Program(gl, S.shadow.vs, S.shadow.fs, 'shadow'),
        gbuffer: new GL.Program(gl, S.gbuffer.vs, S.gbuffer.fs, 'gbuffer'),
        ao: new GL.Program(gl, S.ao.vs, S.ao.fs, 'ao'),
        aoBlur: new GL.Program(gl, S.aoBlur.vs, S.aoBlur.fs, 'aoBlur'),
        lighting: new GL.Program(gl, S.lighting.vs, S.lighting.fs, 'lighting'),
        ssr: new GL.Program(gl, S.ssr.vs, S.ssr.fs, 'ssr'),
        fog: new GL.Program(gl, S.fog.vs, S.fog.fs, 'fog'),
        composite: new GL.Program(gl, S.composite.vs, S.composite.fs, 'composite'),
        weapon: new GL.Program(gl, S.weapon.vs, S.weapon.fs, 'weapon'),
        points: new GL.Program(gl, S.points.vs, S.points.fs, 'points'),
        lines: new GL.Program(gl, S.lines.vs, S.lines.fs, 'lines'),
        flash: new GL.Program(gl, S.flash.vs, S.flash.fs, 'flash'),
        bloomBright: new GL.Program(gl, S.bloomBright.vs, S.bloomBright.fs, 'bloomBright'),
        blur: new GL.Program(gl, S.blur.vs, S.blur.fs, 'blur'),
        tonemap: new GL.Program(gl, S.tonemap.vs, S.tonemap.fs, 'tonemap'),
        fxaa: new GL.Program(gl, S.fxaa.vs, S.fxaa.fs, 'fxaa')
      };

      // textures & scene
      this.textures = Textures.createAll(gl);
      this.scene = Scene.build(gl);
      this.sunDir = this.scene.sunDir;
      // prepare material GPU handles
      this.materials = {};
      for (const name of Object.keys(this.scene.materials)) {
        const def = this.scene.materials[name];
        const tex = def.tex ? this.textures[def.tex] : this.textures._white;
        this.materials[name] = Object.assign({}, def, { gpu: tex, name });
      }

      // sky LUT
      this._buildSkyLUT();

      // shadow maps
      this.shadowFBOs = [];
      this.shadowTex = [];
      for (let i = 0; i < 4; i++) {
        const tex = GL.createDepthTexture(gl, SHADOW_SIZE, SHADOW_SIZE, true);
        const fbo = GL.createFBO(gl, [], { texture: tex });
        this.shadowTex.push(tex);
        this.shadowFBOs.push(fbo);
      }

      // CSM buffers
      this.shadowMats = new Float32Array(4 * 16);
      this.cascadeTexel = new Float32Array(4);
      this.cascadeDepthRange = new Float32Array(4);
      this.cascadeSplits = new Float32Array(CASCADE_SPLIT);
      this.lightVP = m4.create();

      // dynamic point lights staging
      this.lightPos = new Float32Array(16 * 3);
      this.lightColor = new Float32Array(16 * 3);
      this.lightRadius = new Float32Array(16);
      this.lightCount = 0;

      // SSAO parameters + hemisphere kernel
      this.aoKernel = buildAOKernel();
      this.aoParams = { radius: 1.0, bias: 0.028, strength: 2.0 };

      // fog in-scattering lamps (static local lights, up to 4)
      this.fogLightPos = new Float32Array(4 * 3);
      this.fogLightColor = new Float32Array(4 * 3);
      this.fogLightRadius = new Float32Array(4);
      this.fogLightCount = 0;
      {
        const locals = this.scene.lights.filter((l) => l.intensity >= 9).slice(0, 4);
        this.fogLightCount = locals.length;
        locals.forEach((l, i) => {
          this.fogLightPos[i * 3] = l.pos[0]; this.fogLightPos[i * 3 + 1] = l.pos[1]; this.fogLightPos[i * 3 + 2] = l.pos[2];
          // warm local lamps scatter mostly their visible colour
          this.fogLightColor[i * 3] = l.color[0] * l.intensity;
          this.fogLightColor[i * 3 + 1] = l.color[1] * l.intensity;
          this.fogLightColor[i * 3 + 2] = l.color[2] * l.intensity;
          this.fogLightRadius[i] = l.radius * 0.9;
        });
      }

      // dynamic additive buffers
      this.pointsVAO = gl.createVertexArray();
      this.pointsVBO = gl.createBuffer();
      gl.bindVertexArray(this.pointsVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pointsVBO);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
      gl.bindVertexArray(null);
      this.linesVAO = gl.createVertexArray();
      this.linesVBO = gl.createBuffer();
      gl.bindVertexArray(this.linesVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.linesVBO);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      gl.bindVertexArray(null);

      // targets for current size
      this.targets = null;
      this.targetResources = [];
      this.setSize(this.canvas.width, this.canvas.height);
    }

    _buildSkyLUT() {
      const gl = this.gl;
      const tex = GL.createTexture(gl, SKY_W, SKY_H, {
        internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT,
        filter: gl.LINEAR, mipmap: true, wrapS: gl.REPEAT, wrapT: gl.CLAMP_TO_EDGE, levels: 10
      });
      const fbo = GL.createFBO(gl, [tex], null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, SKY_W, SKY_H);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      const p = this.prog.skyLUT.use();
      p.v3('uSunDir', this.sunDir);
      gl.bindVertexArray(this.emptyVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.deleteFramebuffer(fbo);
      this.skyLUT = tex;
    }

    _track(resource, type) {
      this.targetResources.push({ resource, type });
      return resource;
    }

    _destroyTargets() {
      const gl = this.gl;
      for (const { resource, type } of this.targetResources) {
        if (type === 'tex') gl.deleteTexture(resource);
        else if (type === 'fbo') gl.deleteFramebuffer(resource);
        else if (type === 'rb') gl.deleteRenderbuffer(resource);
      }
      this.targetResources = [];
    }

    _colorTarget(w, h) {
      return this._track(GL.createTexture(this.gl, w, h, {
        internal: this.gl.RGBA16F, format: this.gl.RGBA, type: this.gl.HALF_FLOAT,
        filter: this.gl.LINEAR, wrapS: this.gl.CLAMP_TO_EDGE, wrapT: this.gl.CLAMP_TO_EDGE
      }), 'tex');
    }

    _fbo(colors, depth, w, h) {
      const gl = this.gl;
      const fbo = this._track(GL.createFBO(gl, colors, depth), 'fbo');
      if (depth && depth.renderbuffer && fbo._depthRB) {
        // GL.createFBO already created the renderbuffer; track it for deletion
        this.targetResources.push({ resource: fbo._depthRB, type: 'rb' });
      }
      return fbo;
    }

    setSize(w, h) {
      w = Math.max(64, Math.floor(w));
      h = Math.max(64, Math.floor(h));
      if (w === this.width && h === this.height && this.targets) return;
      this.width = w;
      this.height = h;
      this.canvas.width = w;
      this.canvas.height = h;
      this._destroyTargets();
      const gl = this.gl;

      const gAlbedo = this._colorTarget(w, h);
      const gNormal = this._colorTarget(w, h);
      const gEmissive = this._colorTarget(w, h);
      const gDepth = this._track(GL.createDepthTexture(gl, w, h, false), 'tex');
      const gbufFBO = this._fbo([gAlbedo, gNormal, gEmissive], { texture: gDepth }, w, h);

      const litTex = this._colorTarget(w, h);
      const litFBO = this._fbo([litTex], null);

      const ssrTex = this._colorTarget(w, h);
      const ssrFBO = this._fbo([ssrTex], null);

      const compositeTex = this._colorTarget(w, h);
      const compositeFBO = this._fbo([compositeTex], { renderbuffer: true, width: w, height: h }, w, h);

      const fw = Math.max(1, Math.ceil(w / 2)), fh = Math.max(1, Math.ceil(h / 2));
      const fogTex = this._colorTarget(fw, fh);
      const fogFBO = this._fbo([fogTex], null);

      // half-res SSAO ping-pong targets (aoA holds the final blurred AO)
      const aoA = this._colorTarget(fw, fh);
      const aoB = this._colorTarget(fw, fh);
      const aoAFBO = this._fbo([aoA], null);
      const aoBFBO = this._fbo([aoB], null);

      const hw = Math.max(1, Math.floor(w / 2)), hh = Math.max(1, Math.floor(h / 2));
      const qw = Math.max(1, Math.floor(w / 4)), qh = Math.max(1, Math.floor(h / 4));
      const halfA = this._colorTarget(hw, hh), halfB = this._colorTarget(hw, hh);
      const halfAFBO = this._fbo([halfA], null), halfBFBO = this._fbo([halfB], null);
      const quarterA = this._colorTarget(qw, qh), quarterB = this._colorTarget(qw, qh);
      const quarterAFBO = this._fbo([quarterA], null), quarterBFBO = this._fbo([quarterB], null);

      const ldrTex = this._track(GL.createTexture(gl, w, h, {
        internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE,
        filter: gl.LINEAR, wrapS: gl.CLAMP_TO_EDGE, wrapT: gl.CLAMP_TO_EDGE
      }), 'tex');
      const ldrFBO = this._fbo([ldrTex], null);

      this.targets = {
        w, h, fw, fh, hw, hh, qw, qh,
        gAlbedo, gNormal, gEmissive, gDepth, gbufFBO,
        litTex, litFBO, ssrTex, ssrFBO,
        compositeTex, compositeFBO,
        fogTex, fogFBO, aoA, aoB, aoAFBO, aoBFBO, halfA, halfB, halfAFBO, halfBFBO,
        quarterA, quarterB, quarterAFBO, quarterBFBO,
        ldrTex, ldrFBO
      };
    }

    /* ---------------- CSM computation ---------------- */
    _computeCSM(camera) {
      const view = camera.view;
      const right = [view[0], view[4], view[8]];
      const up = [view[1], view[5], view[9]];
      const forward = [-view[2], -view[6], -view[10]];
      const pos = camera.pos;
      const near = camera.near, far = camera.far;
      const tanY = Math.tan(camera.fovY * 0.5);
      const tanX = tanY * camera.aspect;
      const sunDir = this.sunDir;
      // fixed light rotation (view from direction of sun)
      const lightRot = m4.lookAt([0, 0, 0], [-sunDir[0], -sunDir[1], -sunDir[2]], [0, 1, 0]);
      let prevSplit = near;
      for (let c = 0; c < 4; c++) {
        const sliceNear = Math.max(prevSplit, near);
        const sliceFar = Math.min(CASCADE_SPLIT[c], far);
        prevSplit = CASCADE_SPLIT[c];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [sliceNear, sliceFar]) {
          const px = pos[0] + forward[0] * sz + right[0] * (sx * tanX * sz) + up[0] * (sy * tanY * sz);
          const py = pos[1] + forward[1] * sz + right[1] * (sx * tanX * sz) + up[1] * (sy * tanY * sz);
          const pz = pos[2] + forward[2] * sz + right[2] * (sx * tanX * sz) + up[2] * (sy * tanY * sz);
          const lx = lightRot[0] * px + lightRot[4] * py + lightRot[8] * pz;
          const ly = lightRot[1] * px + lightRot[5] * py + lightRot[9] * pz;
          const lz = lightRot[2] * px + lightRot[6] * py + lightRot[10] * pz;
          if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
          if (ly < minY) minY = ly; if (ly > maxY) maxY = ly;
          if (lz < minZ) minZ = lz; if (lz > maxZ) maxZ = lz;
        }
        const centerX = (minX + maxX) * 0.5;
        const centerY = (minY + maxY) * 0.5;
        const half = Math.max(maxX - minX, maxY - minY) * 0.5 * 1.02 + 0.05;
        const texel = (2 * half) / SHADOW_SIZE;
        // snap center to texel grid -> stable shadows while moving
        const snapX = Math.floor(centerX / texel) * texel;
        const snapY = Math.floor(centerY / texel) * texel;
        // extend depth range far toward the sun so off-slice casters are included
        const nearP = -(maxZ + 110.0);
        const farP = -(minZ - 15.0);
        const proj = m4.ortho(snapX - half, snapX + half, snapY - half, snapY + half, nearP, farP);
        const mat = m4.mul(proj, lightRot);
        this.shadowMats.set(mat, c * 16);
        this.cascadeTexel[c] = texel;
        this.cascadeDepthRange[c] = Math.max(farP - nearP, 1.0);
      }
    }

    _setShadowUniforms(p) {
      const gl = this.gl;
      p.m4v('uShadowMat', this.shadowMats);
      p.fv('uCascadeSplits', this.cascadeSplits);
      p.fv('uCascadeTexel', this.cascadeTexel);
      p.fv('uCascadeDepthRange', this.cascadeDepthRange);
      p.f('uShadowTexelSize', 1 / SHADOW_SIZE);
      p.v3('uSunDir', this.sunDir);
      p.m4('uView', this._view);
      for (let i = 0; i < 4; i++) {
        p.bindTexAt(5 + i, 'uShadowMap' + i, this.shadowTex[i], gl.TEXTURE_2D);
      }
    }

    _collectLights(extraLights, cameraPos) {
      // Build up to 16 lights; dynamic lights first (closest/most important)
      const list = [];
      if (extraLights) for (const l of extraLights) list.push(l);
      for (const l of this.scene.lights) list.push(l);
      // Sort static lights by distance to camera if overflow (keep dynamic at front)
      const n = Math.min(16, list.length);
      let dynCount = extraLights ? Math.min(extraLights.length, 16) : 0;
      let statics = list.slice(dynCount);
      if (dynCount + statics.length > 16) {
        statics = statics
          .map((l) => ({ l, d: vec3.dist(l.pos, cameraPos) }))
          .sort((a, b) => a.d - b.d)
          .slice(0, 16 - dynCount)
          .map((o) => o.l);
      }
      const finalList = list.slice(0, dynCount).concat(statics).slice(0, 16);
      this.lightCount = finalList.length;
      for (let i = 0; i < finalList.length; i++) {
        const l = finalList[i];
        this.lightPos[i * 3] = l.pos[0]; this.lightPos[i * 3 + 1] = l.pos[1]; this.lightPos[i * 3 + 2] = l.pos[2];
        const inten = l.intensity === undefined ? 1 : l.intensity;
        this.lightColor[i * 3] = l.color[0] * inten;
        this.lightColor[i * 3 + 1] = l.color[1] * inten;
        this.lightColor[i * 3 + 2] = l.color[2] * inten;
        this.lightRadius[i] = l.radius || 10;
      }
    }

    _setLightUniforms(p) {
      p.i('uLightCount', this.lightCount);
      p.v3v('uLightPos[0]', this.lightPos);
      p.v3v('uLightColor[0]', this.lightColor);
      p.fv('uLightRadius[0]', this.lightRadius);
    }

    _bindMaterial(p, mat, overrideEmissive) {
      p.v3('uBaseColor', mat.baseColor);
      p.f('uMetallic', mat.metallic);
      p.f('uRoughness', mat.roughness);
      p.v3('uEmissive', overrideEmissive || mat.emissive);
      p.v2('uUVScale', mat.uvScale[0], mat.uvScale[1]);
      p.bindTexAt(0, 'uAlbedoMap', mat.gpu.albedo);
      p.bindTexAt(1, 'uNormalMap', mat.gpu.normal);
    }

    _fullscreen() {
      const gl = this.gl;
      gl.bindVertexArray(this.emptyVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /**
     * frame: {
     *   camera: {pos, view, proj, invProj, fovY, aspect, near, far},
     *   time,
     *   dynamicLights: [{pos,color,intensity,radius}],
     *   enemies: [{parts:[{material, mesh, matrix}]}],
     *   weapon: {batches:[{material, mesh, matrix}], flash:{active, pos, size, alpha, seed, color}},
     *   pointData: Float32Array, pointCount,
     *   lineData: Float32Array, lineCount,
     *   weaponFov: radians,
     *   quality: {fogSteps, ssrSteps}
     * }
     */
    render(frame) {
      const gl = this.gl;
      const T = this.targets;
      const w = T.w, h = T.h;
      const camera = frame.camera;
      this.time = frame.time;
      this.frameIndex++;
      this._view = camera.view;
      this._computeCSM(camera);
      const invView = m4.invert(camera.view);
      const viewProj = m4.mul(camera.proj, camera.view);
      const invViewProj = m4.invert(viewProj);
      this._collectLights(frame.dynamicLights, camera.pos);

      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.frontFace(gl.CCW);

      const identity = m4.create();
      const enemies = frame.enemies || [];

      /* ---------- 1. Cascaded shadow maps ---------- */
      const shadowP = this.prog.shadow.use();
      gl.cullFace(gl.BACK);
      for (let c = 0; c < 4; c++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBOs[c]);
        gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
        gl.depthMask(true);
        gl.clearDepth(1.0);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        shadowP.use();
        const lvp = new Float32Array(this.shadowMats.buffer, c * 16 * 4, 16);
        shadowP.m4('uLightVP', lvp);
        // static batches
        for (const batch of this.scene.staticBatches) {
          if (!batch.castShadow) continue;
          shadowP.m4('uModel', identity);
          gl.bindVertexArray(batch.mesh.vao);
          gl.drawElements(gl.TRIANGLES, batch.mesh.count, gl.UNSIGNED_INT, 0);
        }
        for (const sp of this.scene.specials) {
          if (!sp.castShadow) continue;
          shadowP.m4('uModel', identity);
          gl.bindVertexArray(sp.mesh.vao);
          gl.drawElements(gl.TRIANGLES, sp.mesh.count, gl.UNSIGNED_INT, 0);
        }
        for (const en of enemies) {
          if (en.hidden) continue;
          for (const part of en.parts) {
            const mat = this.materials[part.material];
            if (!mat.castShadow) continue;
            shadowP.m4('uModel', part.matrix);
            gl.bindVertexArray(part.mesh.vao);
            gl.drawElements(gl.TRIANGLES, part.mesh.count, gl.UNSIGNED_INT, 0);
          }
        }
      }

      /* ---------- 2. G-buffer ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.gbufFBO);
      gl.viewport(0, 0, w, h);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const gP = this.prog.gbuffer.use();
      gP.m4('uView', camera.view);
      gP.m4('uProj', camera.proj);
      const drawGBuffer = (mesh, mat, matrix, overrideEmissive) => {
        gP.m4('uModel', matrix);
        gP.m3('uNormalMat', m4.normalMat3(matrix));
        this._bindMaterial(gP, mat, overrideEmissive);
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
      };
      for (const batch of this.scene.staticBatches) {
        drawGBuffer(batch.mesh, this.materials[batch.material], identity, null);
      }
      for (const sp of this.scene.specials) {
        drawGBuffer(sp.mesh, this.materials[sp.material], identity, null);
      }
      for (const en of enemies) {
        if (en.hidden) continue;
        for (const part of en.parts) {
          drawGBuffer(part.mesh, this.materials[part.material], part.matrix, part.emissive || null);
        }
      }

      /* ---------- 2.5 SSAO (half res) + bilateral blur ---------- */
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.aoAFBO);
      gl.viewport(0, 0, T.fw, T.fh);
      const aoP = this.prog.ao.use();
      aoP.bindTexAt(0, 'uDepthTex', T.gDepth);
      aoP.bindTexAt(1, 'uNormalTex', T.gNormal);
      aoP.m4('uProj', camera.proj);
      aoP.m4('uInvProj', camera.invProj);
      aoP.m4('uView', camera.view);
      aoP.v3v('uAOKernel[0]', this.aoKernel);
      aoP.f('uAORadius', frame.aoRadius !== undefined ? frame.aoRadius : this.aoParams.radius);
      aoP.f('uAOBias', frame.aoBias !== undefined ? frame.aoBias : this.aoParams.bias);
      aoP.f('uAOStrength', frame.aoStrength !== undefined ? frame.aoStrength : this.aoParams.strength);
      this._fullscreen();
      const blurAO = (srcTex, dstFBO, dx, dy) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFBO);
        gl.viewport(0, 0, T.fw, T.fh);
        const p = this.prog.aoBlur.use();
        p.bindTexAt(0, 'uAOTex', srcTex);
        p.bindTexAt(1, 'uDepthTex', T.gDepth);
        p.v2('uBlurDir', dx / T.fw, dy / T.fh);
        this._fullscreen();
      };
      // two separable passes (effective 9x9 footprint) to remove hemisphere sampling noise
      blurAO(T.aoA, T.aoBFBO, 1, 0);
      blurAO(T.aoB, T.aoAFBO, 0, 1);
      blurAO(T.aoA, T.aoBFBO, 1, 0);
      blurAO(T.aoB, T.aoAFBO, 0, 1);

      /* ---------- 3. Deferred PBR lighting (+ sky) ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.litFBO);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      const lP = this.prog.lighting.use();
      lP.bindTexAt(0, 'uGAlbedo', T.gAlbedo);
      lP.bindTexAt(1, 'uGNormal', T.gNormal);
      lP.bindTexAt(2, 'uGEmissive', T.gEmissive);
      lP.bindTexAt(3, 'uGDepth', T.gDepth);
      lP.bindTexAt(4, 'uSkyLUT', this.skyLUT);
      lP.bindTexAt(9, 'uAOTex', T.aoA);
      lP.v2('uAOSize', T.fw, T.fh);
      lP.m4('uInvViewProj', invViewProj);
      lP.v3('uCamPos', camera.pos);
      lP.v3('uSunColor', this.scene.sunColor);
      lP.v3('uAmbientColor', 0.72, 0.72, 0.78);
      lP.f('uSunDiscIntensity', 14.0);
      this._setShadowUniforms(lP);
      this._setLightUniforms(lP);
      this._fullscreen();

      /* ---------- 4. SSR + environment specular ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.ssrFBO);
      gl.viewport(0, 0, w, h);
      const sP = this.prog.ssr.use();
      sP.bindTexAt(0, 'uLitTex', T.litTex);
      sP.bindTexAt(1, 'uDepthTex', T.gDepth);
      sP.bindTexAt(2, 'uNormalTex', T.gNormal);
      sP.bindTexAt(3, 'uAlbedoTex', T.gAlbedo);
      sP.bindTexAt(4, 'uSkyLUT', this.skyLUT);
      sP.bindTexAt(5, 'uAOTex', T.aoA);
      sP.m4('uProj', camera.proj);
      sP.m4('uInvProj', camera.invProj);
      sP.m4('uView', camera.view);
      sP.m4('uInvView', invView);
      sP.v3('uSunDir', this.sunDir);
      sP.f('uNear', camera.near);
      sP.i('uSSRSteps', frame.quality && frame.quality.ssrSteps ? frame.quality.ssrSteps : this.quality.ssrSteps);
      sP.f('uSSRMaxDist', 30.0);
      this._fullscreen();

      /* ---------- 5. Volumetric fog (half res) ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.fogFBO);
      gl.viewport(0, 0, T.fw, T.fh);
      const fP = this.prog.fog.use();
      fP.bindTexAt(0, 'uDepthTex', T.gDepth);
      fP.bindTexAt(1, 'uSkyLUT', this.skyLUT);
      fP.m4('uInvViewProj', invViewProj);
      fP.v3('uCamPos', camera.pos);
      fP.v3('uSunColor', this.scene.sunColor);
      fP.i('uFogSteps', frame.quality && frame.quality.fogSteps ? frame.quality.fogSteps : this.quality.fogSteps);
      fP.f('uFogDensity', frame.fogDensity !== undefined ? frame.fogDensity : 0.014);
      fP.f('uFogFalloff', frame.fogFalloff !== undefined ? frame.fogFalloff : 0.045);
      fP.f('uFogMistDensity', frame.fogMistDensity !== undefined ? frame.fogMistDensity : 0.03);
      fP.f('uFogMistHeight', frame.fogMistHeight !== undefined ? frame.fogMistHeight : 0.4);
      fP.f('uFogMistThickness', frame.fogMistThickness !== undefined ? frame.fogMistThickness : 1.6);
      fP.f('uFogMaxDist', 115.0);
      fP.f('uFogSunStrength', frame.fogSunStrength !== undefined ? frame.fogSunStrength : 3.0);
      fP.f('uFogAmbientStrength', frame.fogAmbientStrength !== undefined ? frame.fogAmbientStrength : 0.32);
      fP.f('uTime', this.time);
      fP.i('uFogLightCount', this.fogLightCount);
      fP.v3v('uFogLightPos[0]', this.fogLightPos);
      fP.v3v('uFogLightColor[0]', this.fogLightColor);
      fP.fv('uFogLightRadius[0]', this.fogLightRadius);
      this._setShadowUniforms(fP);
      this._fullscreen();

      /* ---------- 6. Composite scene + fog ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.compositeFBO);
      gl.viewport(0, 0, w, h);
      const cP = this.prog.composite.use();
      cP.bindTexAt(0, 'uSceneTex', T.ssrTex);
      cP.bindTexAt(1, 'uDepthTex', T.gDepth);
      cP.bindTexAt(2, 'uFogTex', T.fogTex);
      cP.v2('uFogSize', T.fw, T.fh);
      cP.f('uNear', camera.near);
      cP.f('uFar', camera.far);
      this._fullscreen();

      /* ---------- 7. Additive particles / tracers / bolts (depth tested against scene) ---------- */
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, T.gbufFBO);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, T.compositeFBO);
      gl.depthMask(true);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.compositeFBO);
      gl.viewport(0, 0, w, h);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.disable(gl.CULL_FACE);
      if (frame.pointCount > 0 && frame.pointData) {
        const pP = this.prog.points.use();
        pP.m4('uView', camera.view);
        pP.m4('uProj', camera.proj);
        pP.f('uPointScale', camera.proj[5] * h * 0.5);
        pP.f('uMaxSize', this.quality.maxPointSize);
        gl.bindVertexArray(this.pointsVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.pointsVBO);
        gl.bufferData(gl.ARRAY_BUFFER, frame.pointData.subarray(0, frame.pointCount * 7), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.POINTS, 0, frame.pointCount);
      }
      if (frame.lineCount > 0 && frame.lineData) {
        const lP2 = this.prog.lines.use();
        lP2.m4('uView', camera.view);
        lP2.m4('uProj', camera.proj);
        gl.bindVertexArray(this.linesVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.linesVBO);
        gl.bufferData(gl.ARRAY_BUFFER, frame.lineData.subarray(0, frame.lineCount * 6), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINES, 0, frame.lineCount);
      }
      gl.disable(gl.BLEND);

      /* ---------- 8. Weapon forward pass ---------- */
      gl.depthMask(true);
      gl.clearDepth(1.0);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.disable(gl.BLEND);
      const wpn = frame.weapon;
      const weaponProj = m4.perspective(frame.weaponFov || 0.95, camera.aspect, 0.02, 12.0);
      if (wpn && wpn.batches && wpn.batches.length) {
        const wP = this.prog.weapon.use();
        wP.m4('uWeaponProj', weaponProj);
        wP.m4('uView', camera.view);
        wP.bindTexAt(2, 'uSkyLUT', this.skyLUT);
        wP.v3('uCamPos', camera.pos);
        wP.v3('uSunColor', this.scene.sunColor);
        wP.v3('uAmbientColor', 0.72, 0.72, 0.78);
        this._setShadowUniforms(wP);
        this._setLightUniforms(wP);
        for (const part of wpn.batches) {
          const mat = this.materials[part.material];
          wP.m4('uModel', part.matrix);
          wP.m3('uNormalMat', m4.normalMat3(part.matrix));
          wP.v3('uBaseColor', mat.baseColor);
          wP.f('uMetallic', mat.metallic);
          wP.f('uRoughness', mat.roughness);
          wP.v3('uEmissive', part.emissive || mat.emissive);
          wP.v2('uUVScale', mat.uvScale[0], mat.uvScale[1]);
          wP.bindTexAt(0, 'uAlbedoMap', mat.gpu.albedo);
          wP.bindTexAt(1, 'uNormalMap', mat.gpu.normal);
          gl.bindVertexArray(part.mesh.vao);
          gl.drawElements(gl.TRIANGLES, part.mesh.count, gl.UNSIGNED_INT, 0);
        }
      }

      /* ---------- 9. Muzzle flash (additive billboard) ---------- */
      if (wpn && wpn.flash && wpn.flash.active) {
        const fl = wpn.flash;
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.disable(gl.CULL_FACE);
        const flP = this.prog.flash.use();
        flP.m4('uView', camera.view);
        flP.m4('uWeaponProj', weaponProj);
        flP.v3('uFlashPos', fl.pos);
        flP.v3('uCamRight', camera.right);
        flP.v3('uCamUp', camera.up);
        flP.f('uFlashSize', fl.size);
        flP.v3('uFlashColor', fl.color);
        flP.f('uFlashAlpha', fl.alpha);
        flP.f('uFlashSeed', fl.seed);
        gl.bindVertexArray(this.emptyVAO);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disable(gl.BLEND);
      }
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);

      /* ---------- 10. Bloom chain ---------- */
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.halfAFBO);
      gl.viewport(0, 0, T.hw, T.hh);
      let bP = this.prog.bloomBright.use();
      bP.bindTexAt(0, 'uTex', T.compositeTex);
      bP.v2('uTexel', 1 / w, 1 / h);
      bP.f('uThreshold', 1.05);
      bP.f('uKnee', 0.55);
      this._fullscreen();
      // quarter bright
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.quarterAFBO);
      gl.viewport(0, 0, T.qw, T.qh);
      bP = this.prog.bloomBright.use();
      bP.bindTexAt(0, 'uTex', T.compositeTex);
      bP.v2('uTexel', 2 / w, 2 / h);
      bP.f('uThreshold', 1.15);
      bP.f('uKnee', 0.6);
      this._fullscreen();
      // blur helper
      const blur = (srcTex, dstFBO, dw, dh, dirX, dirY, srcW, srcH) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFBO);
        gl.viewport(0, 0, dw, dh);
        const p = this.prog.blur.use();
        p.bindTexAt(0, 'uTex', srcTex);
        p.v2('uDirection', dirX / srcW, dirY / srcH);
        this._fullscreen();
      };
      // half: A -> B (H), B -> A (V)
      blur(T.halfA, T.halfBFBO, T.hw, T.hh, 1, 0, T.hw, T.hh);
      blur(T.halfB, T.halfAFBO, T.hw, T.hh, 0, 1, T.hw, T.hh);
      // quarter: A -> B (H), B -> A (V)
      blur(T.quarterA, T.quarterBFBO, T.qw, T.qh, 1, 0, T.qw, T.qh);
      blur(T.quarterB, T.quarterAFBO, T.qw, T.qh, 0, 1, T.qw, T.qh);

      /* ---------- 11. Tonemap & grade ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.ldrFBO);
      gl.viewport(0, 0, w, h);
      const tmP = this.prog.tonemap.use();
      tmP.bindTexAt(0, 'uSceneTex', T.compositeTex);
      tmP.bindTexAt(1, 'uBloomA', T.halfA);
      tmP.bindTexAt(2, 'uBloomB', T.quarterA);
      tmP.f('uBloomStrength', frame.bloomStrength !== undefined ? frame.bloomStrength : 0.55);
      tmP.f('uExposure', frame.exposure !== undefined ? frame.exposure : 1.0);
      tmP.f('uSaturation', 1.08);
      tmP.f('uVignette', 0.62);
      tmP.f('uGrain', 0.018);
      tmP.f('uTime', this.time);
      this._fullscreen();

      /* ---------- 12. FXAA to canvas ---------- */
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      const fxP = this.prog.fxaa.use();
      fxP.bindTexAt(0, 'uTex', T.ldrTex);
      fxP.v2('uTexel', 1 / w, 1 / h);
      this._fullscreen();
      gl.bindVertexArray(null);
    }

    /* Debug: sample the HDR scene / bloom? not needed */
  }

  window.Renderer = Renderer;
})();
