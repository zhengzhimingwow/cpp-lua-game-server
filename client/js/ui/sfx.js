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

  // 一小段共用的噪声通过带通滤波，模拟纸张、风和液体的短促摩擦声。
  rustle(start, end, dur, gain, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    if (!this.noise) {
      this.noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate / 4), ctx.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(start, t);
    filter.frequency.exponentialRampToValueAtTime(end, t + dur);
    const volume = ctx.createGain();
    volume.gain.setValueAtTime(0, t);
    volume.gain.linearRampToValueAtTime(gain, t + dur * .18);
    volume.gain.exponentialRampToValueAtTime(.0001, t + dur);
    src.connect(filter).connect(volume).connect(ctx.destination);
    src.start(t, 0, dur);
  }

  playProp(id, crit = false) {
    if (this.muted) return;
    // 暴击只增加低音和一声短促的高音，保留道具本身的音色。
    if (crit) {
      this.tone(195, 48, .21, "triangle", .21);
      this.tone(880, 1318, .17, "sine", .085, .04);
    }
    switch (id) {
      case 1001: // 纸卷拍响
        this.rustle(2400, 650, .11, .32);
        this.tone(328, 112, .115, "triangle", .2);
        break;
      case 1002: // 弹簧座垫
        this.tone(162, 435, .143, "sine", .22);
        this.tone(416, 147, .192, "triangle", .13, .092);
        break;
      case 1003: // 凳脚咔哒两声
        this.tone(435, 264, .086, "triangle", .2);
        this.rustle(1780, 780, .066, .18);
        this.tone(364, 192, .104, "triangle", .17, .071);
        break;
      case 1004: // 汤泡咕嘟
        this.tone(192, 487, .108, "sine", .22);
        this.tone(243, 629, .12, "sine", .18, .068);
        this.tone(178, 390, .13, "sine", .145, .145);
        break;
      case 1005: // 橡胶鸡，先吸气再变调
        this.tone(462, 968, .126, "triangle", .17);
        this.tone(933, 396, .254, "triangle", .177, .078);
        this.tone(1548, 673, .168, "sine", .051, .087);
        break;
      case 1006: // 加薪饼的硬币声
        this.tone(740, 740, .122, "sine", .16);
        this.tone(1109, 1109, .25, "sine", .144, .068);
        break;
      case 1007: // 保温箱落下，送达提示
        this.tone(207, 71, .195, "triangle", .22);
        this.tone(660, 660, .127, "sine", .132, .082);
        this.tone(495, 495, .185, "sine", .114, .159);
        break;
      case 1008: // 双扇一开一收
        this.rustle(610, 2300, .164, .4);
        this.rustle(2140, 456, .19, .373, .087);
        this.tone(348, 135, .124, "sine", .135, .096);
        break;
      case 1009: // 星光上行
        [784, 988, 1175, 1568].forEach((hz, i) =>
          this.tone(hz, hz, .169, "sine", .12 - i*.014, i*.043));
        break;
      case 1010: // 咖啡飞溅，随后是两粒冰块
        this.rustle(745, 2580, .215, .32);
        this.tone(297, 106, .138, "triangle", .155);
        this.tone(1198, 1177, .128, "sine", .091, .06);
        this.tone(932, 911, .097, "sine", .078, .127);
        break;
      case 1011: // 月饼碎屑
        this.tone(270, 79, .139, "triangle", .21);
        this.rustle(2250, 1460, .068, .25);
        this.rustle(1814, 592, .082, .214, .049);
        break;
      case 1012: // 月牙玩具上的星星铃
        this.tone(656, 645, .245, "sine", .15);
        this.tone(981, 957, .197, "triangle", .128, .061);
        break;
      case 1013: // 吸盘拔起的“啵”
        this.tone(113, 65, .079, "triangle", .155);
        this.tone(208, 848, .125, "sine", .24, .049);
        break;
      case 1014: // 锅沿、锅底和金属余音
        this.tone(411, 356, .216, "triangle", .14);
        this.tone(947, 885, .332, "sine", .135);
        this.tone(1431, 1370, .276, "sine", .086);
        break;
      case 1015: // 合盖与断开连接提示
        this.rustle(1625, 521, .072, .189);
        this.tone(904, 904, .104, "sine", .135);
        this.tone(571, 571, .168, "sine", .16, .09);
        break;
      default:
        this.play("hit");
    }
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
