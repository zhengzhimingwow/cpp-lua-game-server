// ============================================================================
// Web Audio API 实时合成魔性搞笑音效（零外部音频文件）
// ============================================================================

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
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
    return this.ctx;
  }

  tone(freqStart, freqEnd, dur, type = "triangle", gainPeak = 0.2, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t0);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + dur);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gainPeak, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  play(name) {
    if (this.muted) return;
    switch (name) {
      case "hit":
        this.tone(220, 70, 0.11, "triangle", 0.25);
        this.tone(480, 140, 0.06, "square", 0.08);
        break;
      case "crit":
        this.tone(180, 45, 0.22, "sawtooth", 0.28);
        this.tone(880, 1320, 0.16, "triangle", 0.16, 0.02);
        break;
      case "pan": // 平底锅清脆“咣当”
        this.tone(920, 860, 0.32, "sine", 0.24);
        this.tone(1390, 1310, 0.26, "triangle", 0.16);
        this.tone(420, 380, 0.22, "square", 0.09);
        break;
      case "chicken": // 尖叫鸡魔性惨叫
        this.tone(650, 1180, 0.14, "sawtooth", 0.14);
        this.tone(1180, 420, 0.26, "sawtooth", 0.16, 0.13);
        break;
      case "miss":
        this.tone(520, 260, 0.12, "sine", 0.12);
        break;
      case "throw":
        this.tone(360, 720, 0.14, "sine", 0.12);
        break;
      case "steal": // 皮搋子“啵!”
        this.tone(160, 620, 0.11, "sine", 0.24);
        break;
      case "revive": // 躺平复活“duang!”
        this.tone(240, 660, 0.18, "triangle", 0.22);
        this.tone(440, 880, 0.2, "sine", 0.18, 0.09);
        break;
      case "skill":
        this.tone(320, 960, 0.22, "sawtooth", 0.14);
        this.tone(640, 1280, 0.18, "triangle", 0.14, 0.06);
        break;
      case "victory":
        [523, 659, 784, 1046].forEach((f, i) => this.tone(f, f, 0.16, "triangle", 0.18, i * 0.09));
        break;
      case "defeat":
        [392, 349, 311, 261].forEach((f, i) => this.tone(f, f * 0.96, 0.2, "sawtooth", 0.12, i * 0.12));
        break;
      case "levelup":
        [523, 659, 784, 987, 1318].forEach((f, i) => this.tone(f, f, 0.14, "sine", 0.18, i * 0.07));
        break;
      default:
        this.tone(300, 120, 0.1, "triangle", 0.15);
    }
  }
}

export const sfx = new SoundEngine();
