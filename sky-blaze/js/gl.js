/* Small WebGL2 helper layer: programs, textures, framebuffers */
(function () {
  'use strict';

  function compile(gl, type, src, name) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      console.error(`[Shader ${name}] ${type === gl.VERTEX_SHADER ? 'VS' : 'FS'} compile error:\n${log}`);
      const lines = src.split('\n');
      const m = /ERROR: \d+:(\d+)/.exec(log || '');
      if (m) {
        const ln = parseInt(m[1], 10);
        const from = Math.max(0, ln - 3), to = Math.min(lines.length, ln + 2);
        console.error(lines.slice(from, to).map((l, i) => `${from + i + 1}: ${l}`).join('\n'));
      }
      throw new Error(`Shader compile failed: ${name}\n${log}`);
    }
    return sh;
  }

  class Program {
    constructor(gl, vsSrc, fsSrc, name) {
      this.gl = gl;
      this.name = name;
      const vs = compile(gl, gl.VERTEX_SHADER, vsSrc, name);
      const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, name);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(prog);
        console.error(`[Program ${name}] link error: ${log}`);
        throw new Error(`Program link failed: ${name}\n${log}`);
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      this.program = prog;
      this._loc = new Map();
      this._unit = 0;
    }
    use() { this.gl.useProgram(this.program); this._unit = 0; return this; }
    loc(name) {
      if (!this._loc.has(name)) this._loc.set(name, this.gl.getUniformLocation(this.program, name));
      return this._loc.get(name);
    }
    i(n, v) { const l = this.loc(n); if (l) this.gl.uniform1i(l, v); return this; }
    f(n, v) { const l = this.loc(n); if (l) this.gl.uniform1f(l, v); return this; }
    v2(n, x, y) { const l = this.loc(n); if (l) this.gl.uniform2f(l, x, y); return this; }
    v3(n, x, y, z) { const l = this.loc(n); if (l) { if (Array.isArray(x)) this.gl.uniform3f(l, x[0], x[1], x[2]); else this.gl.uniform3f(l, x, y, z); } return this; }
    v4(n, x, y, z, w) { const l = this.loc(n); if (l) { if (Array.isArray(x)) this.gl.uniform4f(l, x[0], x[1], x[2], x[3]); else this.gl.uniform4f(l, x, y, z, w); } return this; }
    v4v(n, arr) { const l = this.loc(n); if (l) this.gl.uniform4fv(l, arr); return this; }
    fv(n, arr) { const l = this.loc(n); if (l) this.gl.uniform1fv(l, arr); return this; }
    m4(n, m) { const l = this.loc(n); if (l) this.gl.uniformMatrix4fv(l, false, m); return this; }
    tex(n, texture, target) {
      const gl = this.gl;
      const unit = this._unit++;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target || gl.TEXTURE_2D, texture);
      const l = this.loc(n);
      if (l) gl.uniform1i(l, unit);
      return unit;
    }
    bindTexAt(unit, n, texture) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      const l = this.loc(n);
      if (l) gl.uniform1i(l, unit);
    }
  }

  function createTexture(gl, w, h, opts = {}) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (opts.hdr === false) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, opts.wrap || gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, opts.wrap || gl.CLAMP_TO_EDGE);
    return tex;
  }

  function createFBO(gl, colors, depthW, depthH) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    colors.forEach((tex, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0));
    gl.drawBuffers(colors.length ? colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i) : [gl.NONE]);
    let rb = null;
    if (depthW) {
      rb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, depthW, depthH);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      console.error('Framebuffer incomplete: 0x' + status.toString(16));
      throw new Error('Framebuffer incomplete');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, rb };
  }

  window.GL = { Program, createTexture, createFBO };
})();
