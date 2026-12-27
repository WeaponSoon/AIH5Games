/* Synthesized SFX + looping synthwave BGM (WebAudio, no assets) */
(function () {
  'use strict';

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.sfxGain = null;
      this.musicGain = null;
      this.noiseBuf = null;
      this.muted = false;
      this._timer = null;
      this._step = 0;
      this._nextTime = 0;
      this._bpm = 112;
      this._shootCount = 0;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return;
      }
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        this.ctx = ctx;
        const master = ctx.createGain();
        master.gain.value = this.muted ? 0 : 0.62;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14; comp.knee.value = 16; comp.ratio.value = 5;
        comp.attack.value = 0.003; comp.release.value = 0.2;
        master.connect(comp); comp.connect(ctx.destination);
        this.master = master;
        const sfx = ctx.createGain(); sfx.gain.value = 0.85; sfx.connect(master); this.sfxGain = sfx;
        const music = ctx.createGain(); music.gain.value = 0.5; music.connect(master); this.musicGain = music;

        const len = Math.floor(ctx.sampleRate * 2);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this.noiseBuf = buf;
        this._startMusic();
      } catch (e) {
        console.warn('audio init failed', e);
        this.ctx = null;
      }
    }

    resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }
    suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }
    toggleMute() {
      this.muted = !this.muted;
      if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.62, this.ctx.currentTime, 0.03);
      return this.muted;
    }

    /* ---------------- low-level synths ---------------- */
    _tone(dest, type, f0, f1, dur, gain, delay = 0, attack = 0.004) {
      const ctx = this.ctx; if (!ctx) return;
      const t = ctx.currentTime + delay;
      const osc = ctx.createOscillator(); osc.type = type;
      osc.frequency.setValueAtTime(f0, t);
      if (f1 && f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g); g.connect(dest || this.sfxGain);
      osc.start(t); osc.stop(t + dur + 0.03);
    }
    _noise(dest, type, freq, freqEnd, q, dur, gain, delay = 0, attack = 0.003) {
      const ctx = this.ctx; if (!ctx) return;
      const t = ctx.currentTime + delay;
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
      const flt = ctx.createBiquadFilter(); flt.type = type;
      flt.frequency.setValueAtTime(freq, t);
      if (freqEnd) flt.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), t + dur);
      flt.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(flt); flt.connect(g); g.connect(dest || this.sfxGain);
      src.start(t, Math.random() * 1.4); src.stop(t + dur + 0.03);
    }

    /* ---------------- SFX ---------------- */
    play(name) {
      if (!this.ctx) return;
      switch (name) {
        case 'shoot': {
          this._shootCount++;
          // soft, slightly alternating pulse so continuous auto-fire stays pleasant
          const f = 620 + (this._shootCount % 2) * 70;
          this._tone(this.sfxGain, 'triangle', f, f * 0.55, 0.045, 0.028);
          this._noise(this.sfxGain, 'highpass', 2600, 0, 0.5, 0.03, 0.018);
          break;
        }
        case 'hit':
          this._noise(this.sfxGain, 'bandpass', 1800, 900, 2.0, 0.035, 0.035);
          break;
        case 'enemyShoot':
          this._tone(this.sfxGain, 'sawtooth', 260, 150, 0.09, 0.022);
          break;
        case 'explode':
          this._noise(this.sfxGain, 'lowpass', 1200, 90, 0.6, 0.38, 0.30);
          this._tone(this.sfxGain, 'sine', 110, 38, 0.32, 0.26);
          this._noise(this.sfxGain, 'highpass', 2600, 1200, 0.5, 0.12, 0.07);
          break;
        case 'bigExplode':
          this._noise(this.sfxGain, 'lowpass', 1400, 55, 0.5, 0.95, 0.48);
          this._tone(this.sfxGain, 'sine', 90, 26, 0.85, 0.42);
          this._tone(this.sfxGain, 'triangle', 180, 55, 0.6, 0.2, 0.05);
          this._noise(this.sfxGain, 'bandpass', 2200, 600, 0.8, 0.3, 0.16, 0.04);
          break;
        case 'pickup':
          this._tone(this.sfxGain, 'sine', 880, 1320, 0.09, 0.09);
          this._tone(this.sfxGain, 'sine', 1320, 1760, 0.12, 0.06, 0.05);
          break;
        case 'powerup':
          [523, 659, 784, 1047].forEach((f, i) => this._tone(this.sfxGain, 'triangle', f, f, 0.16, 0.09, i * 0.055));
          this._noise(this.sfxGain, 'highpass', 5000, 0, 0.5, 0.22, 0.04, 0.05);
          break;
        case 'hitPlayer':
          this._tone(this.sfxGain, 'sawtooth', 190, 55, 0.3, 0.26);
          this._noise(this.sfxGain, 'lowpass', 800, 140, 0.7, 0.24, 0.22);
          break;
        case 'bomb':
          this._noise(this.sfxGain, 'lowpass', 3600, 60, 0.5, 1.0, 0.5);
          this._tone(this.sfxGain, 'sine', 130, 28, 0.8, 0.45);
          this._noise(this.sfxGain, 'highpass', 3200, 500, 0.6, 0.55, 0.18);
          this._tone(this.sfxGain, 'triangle', 300, 1200, 0.35, 0.08);
          break;
        case 'warning':
          for (let i = 0; i < 3; i++) {
            this._tone(this.sfxGain, 'square', 440, 440, 0.22, 0.07, i * 0.46);
            this._tone(this.sfxGain, 'square', 620, 620, 0.22, 0.07, i * 0.46 + 0.23);
          }
          break;
        case 'phase':
          this._tone(this.sfxGain, 'sawtooth', 110, 440, 0.5, 0.14);
          this._tone(this.sfxGain, 'triangle', 220, 880, 0.5, 0.1, 0.05);
          this._noise(this.sfxGain, 'bandpass', 500, 3000, 1.2, 0.45, 0.12);
          break;
        case 'victory':
          [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) => {
            this._tone(this.sfxGain, 'triangle', f, f, 0.45, 0.11, i * 0.12);
            this._tone(this.sfxGain, 'sine', f / 2, f / 2, 0.45, 0.06, i * 0.12);
          });
          break;
        case 'gameover':
          [392, 330, 262, 196, 131].forEach((f, i) => {
            this._tone(this.sfxGain, 'sawtooth', f, f * 0.94, 0.55, 0.09, i * 0.18);
          });
          break;
        default: break;
      }
    }

    /* ---------------- looping synthwave sequencer ---------------- */
    _startMusic() {
      if (!this.ctx || this._timer) return;
      this._nextTime = this.ctx.currentTime + 0.1;
      this._step = 0;
      this._timer = setInterval(() => this._scheduleMusic(), 25);
    }
    _scheduleMusic() {
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return;
      if (this._nextTime < ctx.currentTime) this._nextTime = ctx.currentTime + 0.05;
      const stepDur = 60 / this._bpm / 4;
      while (this._nextTime < ctx.currentTime + 0.16) {
        this._playStep(this._step, this._nextTime, stepDur);
        this._step++;
        this._nextTime += stepDur;
      }
    }
    _playStep(step, t, stepDur) {
      const ctx = this.ctx;
      const mg = this.musicGain;
      const chords = [
        { root: 55.0, notes: [220.0, 261.63, 329.63, 440.0] },    // Am
        { root: 43.65, notes: [174.61, 220.0, 261.63, 349.23] }, // F
        { root: 65.41, notes: [261.63, 329.63, 392.0, 523.25] }, // C
        { root: 49.0, notes: [196.0, 246.94, 293.66, 392.0] }    // G
      ];
      const bar = Math.floor(step / 16) % 4;
      const s = step % 16;
      const ch = chords[bar];
      // kick every beat
      if (s % 4 === 0) {
        const osc = ctx.createOscillator(); osc.type = 'sine';
        osc.frequency.setValueAtTime(130, t);
        osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.22, t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
        osc.connect(g); g.connect(mg);
        osc.start(t); osc.stop(t + 0.22);
      }
      // bass line
      if ([0, 2, 3, 6, 8, 10, 11, 14].includes(s)) {
        const f = ch.root * ((s === 6 || s === 14) ? 2 : 1);
        const osc = ctx.createOscillator(); osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(f, t);
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 5;
        flt.frequency.setValueAtTime(520, t);
        flt.frequency.exponentialRampToValueAtTime(180, t + stepDur * 1.8);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.13, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 1.9);
        osc.connect(flt); flt.connect(g); g.connect(mg);
        osc.start(t); osc.stop(t + stepDur * 2.1);
      }
      // arpeggio
      const arpIdx = [0, 1, 2, 3, 2, 1, 0, 2, 1, 2, 3, 2, 1, 0, 2, 3][s];
      {
        const f = ch.notes[arpIdx] * 2;
        const osc = ctx.createOscillator(); osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, t);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.035, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 1.35);
        osc.connect(g); g.connect(mg);
        osc.start(t); osc.stop(t + stepDur * 1.5);
        // octave shimmer every 4th step
        if (s % 4 === 2) {
          const o2 = ctx.createOscillator(); o2.type = 'sine';
          o2.frequency.setValueAtTime(f * 2, t);
          const g2 = ctx.createGain();
          g2.gain.setValueAtTime(0.0001, t);
          g2.gain.linearRampToValueAtTime(0.018, t + 0.01);
          g2.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 2.5);
          o2.connect(g2); g2.connect(mg);
          o2.start(t); o2.stop(t + stepDur * 2.7);
        }
      }
      // hi-hat noise on off-steps
      if (s % 2 === 1) {
        const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
        const flt = ctx.createBiquadFilter(); flt.type = 'highpass'; flt.frequency.value = 7000;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.028, t + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
        src.connect(flt); flt.connect(g); g.connect(mg);
        src.start(t, Math.random()); src.stop(t + 0.06);
      }
      // pad chord at start of each bar
      if (s === 0) {
        const dur = stepDur * 16;
        ch.notes.forEach((f, i) => {
          const osc = ctx.createOscillator(); osc.type = i === 0 ? 'sawtooth' : 'triangle';
          osc.frequency.setValueAtTime(f * (i === 0 ? 0.5 : 1), t);
          osc.detune.value = (i - 1.5) * 5;
          const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 900;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(0.022, t + 0.5);
          g.gain.setValueAtTime(0.022, t + dur - 0.5);
          g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
          osc.connect(flt); flt.connect(g); g.connect(mg);
          osc.start(t); osc.stop(t + dur + 0.05);
        });
      }
    }
  }

  window.AudioEngine = AudioEngine;
})();
