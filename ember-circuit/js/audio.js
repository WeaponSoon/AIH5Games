/* Synthesized racing audio: continuous engine tone, wind, skid noise + one-shot cues (WebAudio, no assets) */
(function () {
  'use strict';

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.engine = null;
      this.skid = null;
      this.wind = null;
      this.noiseBuf = null;
      this.volume = 0.55;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        const ctx = new AC();
        this.ctx = ctx;
        const master = ctx.createGain();
        master.gain.value = this.volume;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 5;
        comp.attack.value = 0.004; comp.release.value = 0.2;
        master.connect(comp); comp.connect(ctx.destination);
        this.master = master;

        const len = Math.floor(ctx.sampleRate * 2);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        this.noiseBuf = buf;

        this._startEngine();
        this._startAmbient();
      } catch (e) {
        console.warn('audio init failed', e);
        this.ctx = null;
      }
    }

    _startEngine() {
      const ctx = this.ctx;
      const g = ctx.createGain();
      g.gain.value = 0.0001;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass'; filter.frequency.value = 500; filter.Q.value = 1.6;
      const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 60;
      const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 120;
      const o3 = ctx.createOscillator(); o3.type = 'square'; o3.frequency.value = 30;
      const g2 = ctx.createGain(); g2.gain.value = 0.35;
      const g3 = ctx.createGain(); g3.gain.value = 0.25;
      o1.connect(filter);
      o2.connect(g2); g2.connect(filter);
      o3.connect(g3); g3.connect(filter);
      filter.connect(g); g.connect(this.master);
      o1.start(); o2.start(); o3.start();

      // intake / exhaust noise layer
      const nSrc = ctx.createBufferSource(); nSrc.buffer = this.noiseBuf; nSrc.loop = true;
      const nFilter = ctx.createBiquadFilter(); nFilter.type = 'bandpass'; nFilter.frequency.value = 380; nFilter.Q.value = 0.7;
      const nGain = ctx.createGain(); nGain.gain.value = 0.0001;
      nSrc.connect(nFilter); nFilter.connect(nGain); nGain.connect(this.master);
      nSrc.start();
      this.engine = { o1, o2, o3, filter, gain: g, nSrc, nFilter, nGain };
    }

    _startAmbient() {
      const ctx = this.ctx;
      // wind rush (pitch/gain scaled by speed)
      const wSrc = ctx.createBufferSource(); wSrc.buffer = this.noiseBuf; wSrc.loop = true;
      const wFilter = ctx.createBiquadFilter(); wFilter.type = 'bandpass'; wFilter.frequency.value = 500; wFilter.Q.value = 0.5;
      const wGain = ctx.createGain(); wGain.gain.value = 0.0001;
      wSrc.connect(wFilter); wFilter.connect(wGain); wGain.connect(this.master);
      wSrc.start();
      this.wind = { filter: wFilter, gain: wGain };
      // tire skid layer
      const sSrc = ctx.createBufferSource(); sSrc.buffer = this.noiseBuf; sSrc.loop = true;
      const sFilter = ctx.createBiquadFilter(); sFilter.type = 'bandpass'; sFilter.frequency.value = 1350; sFilter.Q.value = 2.2;
      const sGain = ctx.createGain(); sGain.gain.value = 0.0001;
      sSrc.connect(sFilter); sFilter.connect(sGain); sGain.connect(this.master);
      sSrc.start();
      this.skid = { filter: sFilter, gain: sGain };
    }

    /* called every frame; all args 0..1 */
    setEngine(rpm, throttle, speed, skid, boosting) {
      if (!this.ctx || !this.engine) return;
      const t = this.ctx.currentTime;
      const e = this.engine;
      const f = 46 + rpm * 150 + (boosting ? 16 : 0);
      e.o1.frequency.setTargetAtTime(f, t, 0.035);
      e.o2.frequency.setTargetAtTime(f * 2.01, t, 0.035);
      e.o3.frequency.setTargetAtTime(f * 0.5, t, 0.05);
      e.filter.frequency.setTargetAtTime(260 + rpm * 1700 + speed * 700 + (boosting ? 500 : 0), t, 0.05);
      e.gain.gain.setTargetAtTime(0.035 + throttle * 0.075 + rpm * 0.06 + (boosting ? 0.03 : 0), t, 0.07);
      e.nFilter.frequency.setTargetAtTime(280 + rpm * 900 + (boosting ? 400 : 0), t, 0.06);
      e.nGain.gain.setTargetAtTime(0.015 + throttle * 0.055 + (boosting ? 0.03 : 0), t, 0.08);
      if (this.wind) {
        this.wind.gain.gain.setTargetAtTime(0.008 + speed * speed * 0.075, t, 0.12);
        this.wind.filter.frequency.setTargetAtTime(360 + speed * 520, t, 0.12);
      }
      if (this.skid) {
        this.skid.gain.gain.setTargetAtTime(Math.min(0.16, skid * 0.16), t, 0.05);
        this.skid.filter.frequency.setTargetAtTime(1100 + skid * 500, t, 0.08);
      }
    }

    resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }
    suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }

    _tone(opts) {
      const ctx = this.ctx; if (!ctx) return;
      const t0 = ctx.currentTime + (opts.delay || 0);
      const osc = ctx.createOscillator();
      osc.type = opts.type || 'sine';
      osc.frequency.setValueAtTime(opts.freq, t0);
      if (opts.freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), t0 + opts.dur);
      const g = ctx.createGain();
      const peak = opts.gain === undefined ? 0.15 : opts.gain;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
      osc.connect(g); g.connect(this.master);
      osc.start(t0); osc.stop(t0 + opts.dur + 0.03);
    }

    _noise(opts) {
      const ctx = this.ctx; if (!ctx) return;
      const t0 = ctx.currentTime + (opts.delay || 0);
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = opts.type || 'bandpass';
      filter.frequency.setValueAtTime(opts.freq || 800, t0);
      if (opts.freqEnd) filter.frequency.exponentialRampToValueAtTime(Math.max(30, opts.freqEnd), t0 + opts.dur);
      filter.Q.value = opts.q === undefined ? 0.8 : opts.q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(opts.gain === undefined ? 0.15 : opts.gain, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
      src.connect(filter); filter.connect(g); g.connect(this.master);
      src.start(t0, Math.random()); src.stop(t0 + opts.dur + 0.03);
    }

    play(name) {
      if (!this.ctx) return;
      switch (name) {
        case 'beep':
          this._tone({ type: 'triangle', freq: 440, dur: 0.22, gain: 0.18 });
          break;
        case 'go':
          this._tone({ type: 'triangle', freq: 880, dur: 0.55, gain: 0.22 });
          this._tone({ type: 'sine', freq: 1320, dur: 0.45, gain: 0.1, delay: 0.03 });
          break;
        case 'lap':
          this._tone({ type: 'triangle', freq: 660, dur: 0.16, gain: 0.12 });
          this._tone({ type: 'triangle', freq: 990, dur: 0.3, gain: 0.14, delay: 0.13 });
          break;
        case 'best':
          [660, 880, 1320].forEach((f, i) => this._tone({ type: 'triangle', freq: f, dur: 0.3, gain: 0.13, delay: i * 0.11 }));
          break;
        case 'finalLap':
          [523, 659, 784, 1047].forEach((f, i) => this._tone({ type: 'triangle', freq: f, dur: 0.28, gain: 0.12, delay: i * 0.09 }));
          break;
        case 'crash':
          this._noise({ type: 'lowpass', freq: 900, freqEnd: 120, q: 0.6, dur: 0.35, gain: 0.42 });
          this._tone({ type: 'sine', freq: 110, freqEnd: 42, dur: 0.28, gain: 0.32 });
          break;
        case 'scrape':
          this._noise({ type: 'bandpass', freq: 2100, freqEnd: 900, q: 1.4, dur: 0.22, gain: 0.18 });
          break;
        case 'boost':
          this._noise({ type: 'bandpass', freq: 500, freqEnd: 2400, q: 0.8, dur: 0.45, gain: 0.22 });
          this._tone({ type: 'sawtooth', freq: 180, freqEnd: 420, dur: 0.35, gain: 0.07 });
          break;
        case 'nitroEmpty':
          this._tone({ type: 'square', freq: 240, freqEnd: 120, dur: 0.12, gain: 0.06 });
          break;
        case 'checkpoint':
          this._tone({ type: 'sine', freq: 880, dur: 0.09, gain: 0.06 });
          break;
        case 'finish':
          [523, 659, 784, 1047, 1319].forEach((f, i) => this._tone({ type: 'triangle', freq: f, dur: 0.5, gain: 0.13, delay: i * 0.12 }));
          break;
        case 'lose':
          [392, 330, 262, 196].forEach((f, i) => this._tone({ type: 'sawtooth', freq: f, dur: 0.45, gain: 0.07, delay: i * 0.15 }));
          break;
        case 'click':
          this._tone({ type: 'square', freq: 300, dur: 0.04, gain: 0.05 });
          break;
        default: break;
      }
    }
  }

  window.AudioEngine = AudioEngine;
})();
