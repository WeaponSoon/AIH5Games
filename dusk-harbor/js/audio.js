/* Lightweight synthesized WebAudio sound effects (no external assets) */
(function () {
  'use strict';

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuf = null;
      this.ambientStarted = false;
      this.volume = 0.55;
      this.engine = null;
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
        comp.threshold.value = -16;
        comp.knee.value = 18;
        comp.ratio.value = 5;
        comp.attack.value = 0.003;
        comp.release.value = 0.18;
        master.connect(comp);
        comp.connect(ctx.destination);
        this.master = master;

        // white noise buffer
        const len = Math.floor(ctx.sampleRate * 2);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        this.noiseBuf = buf;
        this._startAmbient();
        this._initEngine();
      } catch (e) {
        console.warn('audio init failed', e);
        this.ctx = null;
      }
    }

    _startAmbient() {
      if (!this.ctx || this.ambientStarted) return;
      this.ambientStarted = true;
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 340;
      lp.Q.value = 0.4;
      const g = ctx.createGain();
      g.gain.value = 0.07;
      // slow wind swell
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.11;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.035;
      lfo.connect(lfoGain);
      lfoGain.connect(g.gain);
      lfo.start();
      src.connect(lp); lp.connect(g); g.connect(this.master);
      src.start();
    }

    _initEngine() {
      const ctx = this.ctx;
      if (!ctx) return;
      const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 58;
      const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 29;
      const g2 = ctx.createGain(); g2.gain.value = 0.45;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260; lp.Q.value = 1.2;
      const gain = ctx.createGain(); gain.gain.value = 0.0;
      o1.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(gain); gain.connect(this.master);
      o1.start(); o2.start();
      this.engine = { o1, o2, lp, gain };
    }

    /* speed01: 0..1, active: engine audible */
    setEngine(speed01, throttle, active) {
      if (!this.engine || !this.ctx) return;
      const t = this.ctx.currentTime;
      const s = Math.max(0, Math.min(1, speed01 || 0));
      const base = 52 + s * 150 + (throttle ? 22 : 0);
      this.engine.o1.frequency.setTargetAtTime(base, t, 0.08);
      this.engine.o2.frequency.setTargetAtTime(base * 0.5, t, 0.08);
      this.engine.lp.frequency.setTargetAtTime(240 + s * 620 + (throttle ? 120 : 0), t, 0.1);
      this.engine.gain.gain.setTargetAtTime(active ? 0.035 + s * 0.045 + (throttle ? 0.015 : 0) : 0.0, t, 0.12);
    }

    resume() {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    suspend() {
      if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
    }

    _noise(opts) {
      const ctx = this.ctx; if (!ctx) return;
      const t0 = ctx.currentTime + (opts.delay || 0);
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = opts.type || 'bandpass';
      filter.frequency.setValueAtTime(opts.freq || 1000, t0);
      if (opts.freqEnd) filter.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), t0 + opts.dur);
      filter.Q.value = opts.q === undefined ? 0.8 : opts.q;
      const g = ctx.createGain();
      const peak = opts.gain === undefined ? 0.2 : opts.gain;
      const attack = opts.attack === undefined ? 0.002 : opts.attack;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
      src.connect(filter); filter.connect(g); g.connect(this.master);
      src.start(t0, Math.random() * 1.2);
      src.stop(t0 + opts.dur + 0.03);
    }

    _tone(opts) {
      const ctx = this.ctx; if (!ctx) return;
      const t0 = ctx.currentTime + (opts.delay || 0);
      const osc = ctx.createOscillator();
      osc.type = opts.type || 'sine';
      osc.frequency.setValueAtTime(opts.freq, t0);
      if (opts.freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(10, opts.freqEnd), t0 + opts.dur);
      const g = ctx.createGain();
      const peak = opts.gain === undefined ? 0.15 : opts.gain;
      const attack = opts.attack === undefined ? 0.002 : opts.attack;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
      osc.connect(g); g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + opts.dur + 0.03);
    }

    play(name, opt = {}) {
      if (!this.ctx) return;
      const pan = opt.pan || 0;
      switch (name) {
        case 'shoot':
          this._noise({ type: 'bandpass', freq: 1500, freqEnd: 320, q: 0.7, dur: 0.11, gain: 0.28 });
          this._noise({ type: 'highpass', freq: 3200, q: 0.5, dur: 0.045, gain: 0.12 });
          this._tone({ type: 'triangle', freq: 160, freqEnd: 46, dur: 0.1, gain: 0.32 });
          break;
        case 'enemyShoot':
          this._tone({ type: 'sawtooth', freq: 460, freqEnd: 130, dur: 0.2, gain: 0.08 });
          this._tone({ type: 'sine', freq: 900, freqEnd: 220, dur: 0.14, gain: 0.05 });
          break;
        case 'empty':
          this._tone({ type: 'square', freq: 220, freqEnd: 140, dur: 0.04, gain: 0.06 });
          break;
        case 'hit':
          this._tone({ type: 'square', freq: 1320, freqEnd: 1100, dur: 0.035, gain: 0.07 });
          break;
        case 'crit':
          this._tone({ type: 'square', freq: 1900, freqEnd: 1500, dur: 0.045, gain: 0.09 });
          this._tone({ type: 'sine', freq: 2600, dur: 0.05, gain: 0.04 });
          break;
        case 'kill':
          this._tone({ type: 'triangle', freq: 880, dur: 0.09, gain: 0.1 });
          this._tone({ type: 'triangle', freq: 1320, dur: 0.14, gain: 0.1, delay: 0.07 });
          break;
        case 'impact':
          this._noise({ type: 'bandpass', freq: 1700 + Math.random() * 900, q: 1.2, dur: 0.06, gain: 0.09 });
          break;
        case 'explosion':
          this._noise({ type: 'lowpass', freq: 900, freqEnd: 70, q: 0.5, dur: 0.75, gain: 0.5 });
          this._tone({ type: 'sine', freq: 85, freqEnd: 26, dur: 0.6, gain: 0.42 });
          this._noise({ type: 'bandpass', freq: 2400, freqEnd: 500, q: 0.7, dur: 0.22, gain: 0.14 });
          break;
        case 'reloadStart':
          this._noise({ type: 'bandpass', freq: 900, q: 2.0, dur: 0.05, gain: 0.12 });
          this._tone({ type: 'square', freq: 320, freqEnd: 200, dur: 0.05, gain: 0.05 });
          break;
        case 'reloadEnd':
          this._noise({ type: 'bandpass', freq: 1400, q: 2.2, dur: 0.05, gain: 0.14 });
          this._noise({ type: 'bandpass', freq: 700, q: 1.6, dur: 0.07, gain: 0.1, delay: 0.09 });
          this._tone({ type: 'square', freq: 240, freqEnd: 170, dur: 0.06, gain: 0.06, delay: 0.09 });
          break;
        case 'hurt':
          this._tone({ type: 'sine', freq: 140, freqEnd: 55, dur: 0.2, gain: 0.28 });
          this._noise({ type: 'lowpass', freq: 700, dur: 0.14, gain: 0.2 });
          break;
        case 'step':
          this._noise({ type: 'lowpass', freq: 260, q: 0.7, dur: 0.07, gain: 0.08 });
          break;
        case 'jump':
          this._noise({ type: 'lowpass', freq: 420, dur: 0.09, gain: 0.07 });
          break;
        case 'land':
          this._noise({ type: 'lowpass', freq: 180, dur: 0.12, gain: 0.16 });
          this._tone({ type: 'sine', freq: 70, freqEnd: 40, dur: 0.1, gain: 0.14 });
          break;
        case 'wave':
          [330, 440, 550].forEach((f, i) => {
            this._tone({ type: 'triangle', freq: f, dur: 0.22, gain: 0.08, delay: i * 0.09 });
          });
          break;
        case 'clear':
          [440, 550, 660, 880].forEach((f, i) => {
            this._tone({ type: 'triangle', freq: f, dur: 0.24, gain: 0.08, delay: i * 0.08 });
          });
          break;
        case 'spawn':
          this._tone({ type: 'sine', freq: 180, freqEnd: 620, dur: 0.28, gain: 0.07 });
          break;
        case 'win':
          [523, 659, 784, 1047, 1319].forEach((f, i) => {
            this._tone({ type: 'triangle', freq: f, dur: 0.5, gain: 0.11, delay: i * 0.13 });
          });
          break;
        case 'lose':
          [330, 262, 196, 131].forEach((f, i) => {
            this._tone({ type: 'sawtooth', freq: f, freqEnd: f * 0.92, dur: 0.55, gain: 0.08, delay: i * 0.17 });
          });
          break;
        default:
          break;
      }
    }
  }

  window.AudioEngine = AudioEngine;
})();
