/* Small WebGL2 helper layer */
(function () {
  'use strict';

  function compileShader(gl, type, src, name) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      console.error(`[Shader ${name}] ${type === gl.VERTEX_SHADER ? 'VS' : 'FS'} compile error:\n${log}`);
      // print numbered source around errors for easier debugging
      const lines = src.split('\n');
      const m = /ERROR: \d+:(\d+)/.exec(log || '');
      if (m) {
        const ln = parseInt(m[1], 10);
        const from = Math.max(0, ln - 4), to = Math.min(lines.length, ln + 3);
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
      const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc, name);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc, name);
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
    use() {
      this.gl.useProgram(this.program);
      this._unit = 0;
      return this;
    }
    loc(name) {
      if (!this._loc.has(name)) this._loc.set(name, this.gl.getUniformLocation(this.program, name));
      return this._loc.get(name);
    }
    i(name, v) { const l = this.loc(name); if (l) this.gl.uniform1i(l, v); return this; }
    f(name, v) { const l = this.loc(name); if (l) this.gl.uniform1f(l, v); return this; }
    v2(name, x, y) { const l = this.loc(name); if (l) this.gl.uniform2f(l, x, y); return this; }
    v3(name, x, y, z) {
      const l = this.loc(name);
      if (l) { if (Array.isArray(x)) this.gl.uniform3f(l, x[0], x[1], x[2]); else this.gl.uniform3f(l, x, y, z); }
      return this;
    }
    v4(name, x, y, z, w) {
      const l = this.loc(name);
      if (l) { if (Array.isArray(x)) this.gl.uniform4f(l, x[0], x[1], x[2], x[3]); else this.gl.uniform4f(l, x, y, z, w); }
      return this;
    }
    v3v(name, arr) { const l = this.loc(name); if (l) this.gl.uniform3fv(l, arr); return this; }
    v4v(name, arr) { const l = this.loc(name); if (l) this.gl.uniform4fv(l, arr); return this; }
    fv(name, arr) { const l = this.loc(name); if (l) this.gl.uniform1fv(l, arr); return this; }
    iv(name, arr) { const l = this.loc(name); if (l) this.gl.uniform1iv(l, arr); return this; }
    m3(name, mat) { const l = this.loc(name); if (l) this.gl.uniformMatrix3fv(l, false, mat); return this; }
    m4(name, mat) { const l = this.loc(name); if (l) this.gl.uniformMatrix4fv(l, false, mat); return this; }
    m4v(name, arr) { const l = this.loc(name); if (l) this.gl.uniformMatrix4fv(l, false, arr); return this; }
    /* bind a texture to the next (or given) texture unit */
    tex(name, texture, target) {
      const gl = this.gl;
      const unit = this._unit++;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target || gl.TEXTURE_2D, texture);
      const l = this.loc(name);
      if (l) gl.uniform1i(l, unit);
      return unit;
    }
    bindTexAt(unit, name, texture, target) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target || gl.TEXTURE_2D, texture);
      const l = this.loc(name);
      if (l) gl.uniform1i(l, unit);
    }
  }

  function createTexture(gl, w, h, opts = {}) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const internal = opts.internal || gl.RGBA8;
    const format = opts.format || gl.RGBA;
    const type = opts.type || gl.UNSIGNED_BYTE;
    const levels = opts.levels !== undefined ? opts.levels : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
    const filter = opts.filter || gl.LINEAR;
    const minFilter = opts.mipmap ? gl.LINEAR_MIPMAP_LINEAR : filter;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, opts.wrapS || gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, opts.wrapT || gl.CLAMP_TO_EDGE);
    if (opts.compare) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    }
    if (opts.data) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, type, opts.data);
    }
    return tex;
  }

  function createDepthTexture(gl, w, h, compare = false) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, compare ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, compare ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (compare) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    }
    return tex;
  }

  /**
   * Build a framebuffer.
   * color: array of textures (or null for none) attached to COLOR_ATTACHMENTi
   * depth: { texture } | { renderbuffer: true } | null
   */
  function createFBO(gl, colorTextures, depth) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const colors = colorTextures || [];
    colors.forEach((tex, i) => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
    });
    gl.drawBuffers(colors.length ? colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i) : [gl.NONE]);
    if (colors.length === 0) {
      gl.readBuffer(gl.NONE);
    }
    if (depth) {
      if (depth.texture) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth.texture, 0);
      } else {
        const rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, depth.format || gl.DEPTH_COMPONENT24, depth.width, depth.height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
        fbo._depthRB = rb;
      }
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      console.error('Framebuffer incomplete:', status.toString(16));
      throw new Error('Framebuffer incomplete: 0x' + status.toString(16));
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  }

  window.GL = { Program, compileShader, createTexture, createDepthTexture, createFBO };
})();
