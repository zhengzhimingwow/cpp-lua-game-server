// 零外部音频文件的 Web Audio 2D 武侠打击音效合成器（覆盖全部 12 种动作与 8 种状态）
class BattleAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuf = null;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    if (!this.noiseBuf) {
      const len = Math.ceil(this.ctx.sampleRate * 0.4);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    return this.ctx;
  }

  tone(f0, f1, dur, type = "triangle", gain = 0.2, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(24, f0), t0);
    if (f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(24, f1), t0 + dur);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.012, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  noise(f0, f1, dur, gain = 0.25, delay = 0, q = 1.6) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = "bandpass";
    flt.Q.value = q;
    flt.frequency.setValueAtTime(f0, t0);
    flt.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + dur * 0.16);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(flt).connect(g).connect(ctx.destination);
    src.start(t0, 0, Math.min(0.39, dur));
  }

  jump() {
    this.tone(190, 490, 0.16, "sine", 0.14);
    this.noise(500, 1400, 0.11, 0.12);
  }

  dash() {
    this.noise(420, 2200, 0.16, 0.24, 0, 1.2);
    this.tone(240, 120, 0.12, "triangle", 0.1);
  }

  step(alt = false) {
    const f = alt ? 195 : 165;
    this.tone(f, 75, 0.055, "triangle", 0.11);
    this.noise(900, 320, 0.04, 0.09, 0, 1.4);
  }

  whooshHeavy() {
    this.noise(700, 180, 0.22, 0.34, 0, 1.1);
    this.tone(320, 95, 0.2, "sine", 0.16);
  }

  throwSpin() {
    this.tone(420, 860, 0.14, "sine", 0.13);
    this.noise(1400, 2600, 0.14, 0.2, 0, 2.0);
  }

  hammerSlam() {
    this.tone(160, 34, 0.32, "triangle", 0.36);
    this.tone(92, 28, 0.38, "sine", 0.32);
    this.noise(1600, 260, 0.24, 0.36, 0, 0.8);
    this.tone(680, 320, 0.14, "sawtooth", 0.1, 0.015);
    this.tone(980, 1420, 0.16, "sine", 0.09, 0.03);
  }

  slash(high = false) {
    const base = high ? 1.28 : 1.0;
    this.noise(2800 * base, 650 * base, 0.15, 0.32, 0, 1.8);
    this.tone(540 * base, 145 * base, 0.14, "sawtooth", 0.14);
    this.tone(1180 * base, 1760 * base, 0.12, "triangle", 0.12, 0.015);
    this.tone(180, 56, 0.18, "triangle", 0.24, 0.01);
  }

  punch() {
    this.tone(230, 68, 0.14, "triangle", 0.26);
    this.noise(1500, 420, 0.1, 0.22);
  }

  dodge() {
    this.tone(640, 280, 0.12, "sine", 0.13);
    this.noise(2200, 700, 0.1, 0.14);
  }

  counter() {
    this.tone(880, 1320, 0.1, "triangle", 0.15);
    this.tone(1320, 1760, 0.14, "sine", 0.11, 0.05);
  }

  shieldUp() {
    this.tone(360, 740, 0.2, "sine", 0.15);
    this.tone(740, 1100, 0.18, "triangle", 0.11, 0.06);
  }

  shieldBreak() {
    this.noise(3200, 900, 0.18, 0.28, 0, 1.2);
    this.tone(920, 260, 0.16, "triangle", 0.18);
  }

  disarm() {
    this.tone(980, 320, 0.16, "triangle", 0.18);
    this.tone(1480, 740, 0.14, "sine", 0.12, 0.05);
  }

  steal() {
    this.tone(240, 880, 0.14, "sine", 0.22);
    this.tone(880, 1320, 0.12, "triangle", 0.12, 0.06);
  }

  revive() {
    this.tone(210, 640, 0.18, "triangle", 0.22);
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, f * 1.02, 0.16, "sine", 0.14, 0.06 + i * 0.055));
  }

  poison() {
    this.tone(220, 460, 0.09, "sine", 0.15);
    this.tone(280, 560, 0.09, "sine", 0.13, 0.06);
  }

  selfBonk() {
    // 搞笑敲脑门闷响
    this.tone(320, 110, 0.14, "sine", 0.26);
    this.tone(540, 220, 0.1, "triangle", 0.14, 0.02);
  }

  stunSkip() {
    this.tone(740, 560, 0.14, "sine", 0.12);
    this.tone(620, 480, 0.14, "sine", 0.1, 0.1);
  }

  bounce() {
    this.tone(150, 72, 0.12, "sine", 0.16);
    this.noise(600, 220, 0.08, 0.14);
  }

  swap() {
    [784, 1046, 1318, 1568].forEach((hz, i) => {
      this.tone(hz, hz * 1.03, 0.16, "sine", 0.11 - i * 0.014, i * 0.042);
    });
  }

  ko() {
    this.tone(130, 36, 0.45, "triangle", 0.32);
    this.tone(523, 523, 0.22, "triangle", 0.14, 0.08);
    this.tone(659, 659, 0.22, "triangle", 0.14, 0.17);
    this.tone(784, 784, 0.26, "triangle", 0.16, 0.26);
    this.tone(1046, 1046, 0.38, "sine", 0.18, 0.36);
  }
}

export const audio = new BattleAudio();
