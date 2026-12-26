// 经典 2D 大乐斗特效引擎
// 支持：月牙刀光涂抹、受击星芒、扬尘、换武圣光、飞兵投掷/缴械/偷取抛物线、漫画气泡与状态光柱

export class VFXSystem {
  constructor() {
    this.slashes = [];
    this.bursts = [];
    this.sparks = [];
    this.dusts = [];
    this.popups = [];
    this.swaps = [];
    this.afterimages = [];
    this.projectiles = []; // 投掷武器 / 缴械飞出 / 偷取飞回
    this.pillars = []; // 躺平回血绿光柱 / 护盾碎裂环
    this.combo = { count: 0, timer: 0, pop: 0, side: "left" };
  }

  clear() {
    this.slashes.length = 0;
    this.bursts.length = 0;
    this.sparks.length = 0;
    this.dusts.length = 0;
    this.popups.length = 0;
    this.swaps.length = 0;
    this.afterimages.length = 0;
    this.projectiles.length = 0;
    this.pillars.length = 0;
    this.combo.count = 0;
    this.combo.timer = 0;
  }

  addSlashArc({
    x,
    y,
    rx,
    ry,
    startAngle,
    endAngle,
    thickness = 46,
    outerColor = "#ff8c1a",
    midColor = "#ffe152",
    coreColor = "#ffffff",
    rotation = 0,
    life = 0.26,
  }) {
    this.slashes.push({
      x,
      y,
      rx,
      ry,
      startAngle,
      endAngle,
      thickness,
      outerColor,
      midColor,
      coreColor,
      rotation,
      age: 0,
      life,
    });
  }

  addImpactBurst(x, y, style = "gold", scale = 1) {
    const palettes = {
      cyan: { outer: "#2ec4ff", mid: "#9bf0ff", core: "#ffffff", spark: "#6ee8ff" },
      red: { outer: "#ff4628", mid: "#ffad33", core: "#fffde0", spark: "#ff9b2e" },
      poison: { outer: "#7c2ee6", mid: "#5ee85e", core: "#e8ffe8", spark: "#a3ff7a" },
      gold: { outer: "#ff7e1a", mid: "#ffd842", core: "#ffffff", spark: "#ffe157" },
    };
    const palette = palettes[style] || palettes.gold;

    this.bursts.push({
      x,
      y,
      scale,
      palette,
      age: 0,
      life: 0.28,
      rot: Math.random() * Math.PI,
      spikes: 10,
    });

    const count = Math.round(14 * scale);
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = (240 + Math.random() * 440) * scale;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 60,
        size: (8 + Math.random() * 14) * scale,
        color: i % 3 === 0 ? palette.core : i % 2 === 0 ? palette.mid : palette.spark,
        outline: style === "cyan" ? "#105882" : style === "poison" ? "#2e1052" : "#6b2308",
        age: 0,
        life: 0.26 + Math.random() * 0.2,
        shape: style === "poison" ? "bubble" : i % 4 === 0 ? "star" : "shard",
      });
    }
  }

  // 护盾碎裂特效
  addShieldBreak(x, y) {
    this.pillars.push({ x, y, type: "shieldBreak", age: 0, life: 0.34 });
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const spd = 220 + Math.random() * 240;
      this.sparks.push({
        x: x + Math.cos(a) * 58,
        y: y + Math.sin(a) * 58,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 40,
        size: 13 + Math.random() * 8,
        color: i % 2 === 0 ? "#c8f6ff" : "#56d4ff",
        outline: "#135a82",
        age: 0,
        life: 0.36,
        shape: "shard",
      });
    }
  }

  // 躺平回血 / 吸血绿色光柱 + 上升光星
  addHealBurst(x, y, amount) {
    this.pillars.push({ x, y, type: "heal", age: 0, life: 0.65 });
    for (let i = 0; i < 14; i++) {
      this.sparks.push({
        x: x + (Math.random() - 0.5) * 110,
        y: y + (Math.random() - 0.5) * 70,
        vx: (Math.random() - 0.5) * 40,
        vy: -(120 + Math.random() * 160),
        size: 10 + Math.random() * 9,
        color: i % 2 === 0 ? "#ffffff" : "#5cff96",
        outline: "#126b36",
        age: 0,
        life: 0.55 + Math.random() * 0.2,
        shape: "star",
      });
    }
    if (amount > 0) {
      this.addDamagePopup(x, y - 135, amount, { label: `+${amount}`, style: "heal" });
    }
  }

  // 抛物线飞行武器（投掷、掀桌狂扔、缴械飞出、顺手牵羊偷取）
  addFlyingWeapon({
    img,
    x0,
    y0,
    x1,
    y1,
    arcH = 120,
    dur = 0.38,
    scale = 0.48,
    rotSpeed = 20,
    glow = "#ffe152",
    fadeOut = false,
  }) {
    this.projectiles.push({
      img,
      x0,
      y0,
      x1,
      y1,
      arcH,
      dur,
      age: 0,
      scale,
      rot: 0,
      rotSpeed,
      glow,
      fadeOut,
      trail: [],
    });
  }

  addDust(x, y, dir = 1, count = 4, scale = 1) {
    for (let i = 0; i < count; i++) {
      this.dusts.push({
        x: x + (Math.random() - 0.5) * 32 * scale,
        y: y + (Math.random() - 0.5) * 10,
        vx: dir * (50 + Math.random() * 120) * scale,
        vy: -(18 + Math.random() * 52) * scale,
        r: (14 + Math.random() * 16) * scale,
        age: 0,
        life: 0.34 + Math.random() * 0.2,
      });
    }
  }

  addWeaponSwapGlow(x, y) {
    this.swaps.push({ x, y, age: 0, life: 0.42 });
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      this.sparks.push({
        x: x + Math.cos(ang) * 20,
        y: y + Math.sin(ang) * 20,
        vx: Math.cos(ang) * (90 + Math.random() * 100),
        vy: Math.sin(ang) * (90 + Math.random() * 100) - 25,
        size: 11 + Math.random() * 10,
        color: i % 2 === 0 ? "#ffffff" : "#ffe76e",
        outline: "#c47d0d",
        age: 0,
        life: 0.36,
        shape: "star",
      });
    }
  }

  addAfterimage(drawFn) {
    this.afterimages.push({ drawFn, age: 0, life: 0.19 });
  }

  // 伤害跳字 / 漫画状态文字（crit / normal / heal / poison / dodge / callout）
  addDamagePopup(x, y, amount, { crit = false, label = "", style = "" } = {}) {
    const resolvedStyle = style || (crit ? "crit" : "normal");
    this.popups.push({
      x,
      y,
      vx: resolvedStyle === "callout" || resolvedStyle === "dodge" ? 0 : (Math.random() - 0.5) * 48,
      vy: resolvedStyle === "callout" ? -95 : crit ? -245 : -190,
      text: label || `-${amount}`,
      crit,
      style: resolvedStyle,
      age: 0,
      life: resolvedStyle === "callout" ? 1.05 : crit ? 1.05 : 0.88,
    });
  }

  triggerCombo(count, side = "left") {
    this.combo.count = count;
    this.combo.timer = 1.65;
    this.combo.pop = 1;
    this.combo.side = side;
  }

  update(dt) {
    for (let i = this.slashes.length - 1; i >= 0; i--) {
      this.slashes[i].age += dt;
      if (this.slashes[i].age >= this.slashes[i].life) this.slashes.splice(i, 1);
    }
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      this.bursts[i].age += dt;
      if (this.bursts[i].age >= this.bursts[i].life) this.bursts.splice(i, 1);
    }
    for (let i = this.pillars.length - 1; i >= 0; i--) {
      this.pillars[i].age += dt;
      if (this.pillars[i].age >= this.pillars[i].life) this.pillars.splice(i, 1);
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      pr.age += dt;
      pr.rot += pr.rotSpeed * dt;
      const t = Math.min(1, pr.age / pr.dur);
      const px = pr.x0 + (pr.x1 - pr.x0) * t;
      const py = pr.y0 + (pr.y1 - pr.y0) * t - Math.sin(t * Math.PI) * pr.arcH;
      pr.trail.push({ x: px, y: py });
      if (pr.trail.length > 7) pr.trail.shift();
      if (pr.age >= pr.dur) this.projectiles.splice(i, 1);
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= Math.pow(0.08, dt);
      s.vy += (s.shape === "bubble" ? -80 : 420) * dt;
      if (s.age >= s.life) this.sparks.splice(i, 1);
    }
    for (let i = this.dusts.length - 1; i >= 0; i--) {
      const d = this.dusts[i];
      d.age += dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.vx *= Math.pow(0.15, dt);
      d.r += 24 * dt;
      if (d.age >= d.life) this.dusts.splice(i, 1);
    }
    for (let i = this.swaps.length - 1; i >= 0; i--) {
      this.swaps[i].age += dt;
      if (this.swaps[i].age >= this.swaps[i].life) this.swaps.splice(i, 1);
    }
    for (let i = this.afterimages.length - 1; i >= 0; i--) {
      this.afterimages[i].age += dt;
      if (this.afterimages[i].age >= this.afterimages[i].life) this.afterimages.splice(i, 1);
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.age += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.style === "callout" || p.style === "heal" || p.style === "dodge") {
        p.vy *= Math.pow(0.15, dt);
      } else {
        p.vy += 620 * dt;
        if (p.vy > 0 && p.age > 0.32) p.vy *= 0.86;
      }
      if (p.age >= p.life) this.popups.splice(i, 1);
    }
    if (this.combo.timer > 0) {
      this.combo.timer = Math.max(0, this.combo.timer - dt);
      this.combo.pop = Math.max(0, this.combo.pop - dt * 4.5);
      if (this.combo.timer === 0) this.combo.count = 0;
    }
  }

  drawBack(ctx) {
    for (const a of this.afterimages) {
      const t = 1 - a.age / a.life;
      ctx.save();
      ctx.globalAlpha = t * 0.42;
      a.drawFn(ctx);
      ctx.restore();
    }

    for (const d of this.dusts) {
      const t = d.age / d.life;
      ctx.save();
      ctx.globalAlpha = (1 - t) * 0.82;
      ctx.fillStyle = "#fff8e6";
      ctx.strokeStyle = "rgba(182, 138, 86, 0.5)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  drawFront(ctx) {
    for (const sl of this.slashes) this.drawCrescentSlash(ctx, sl);
    for (const b of this.bursts) this.drawBurst(ctx, b);

    // 绿光回血柱 / 护盾碎裂环
    for (const pl of this.pillars) {
      const t = pl.age / pl.life;
      ctx.save();
      if (pl.type === "heal") {
        const alpha = Math.sin(t * Math.PI) * 0.65;
        const g = ctx.createLinearGradient(pl.x, pl.y - 240, pl.x, pl.y + 10);
        g.addColorStop(0, "rgba(110, 255, 160, 0)");
        g.addColorStop(0.5, `rgba(92, 245, 148, ${alpha})`);
        g.addColorStop(1, `rgba(220, 255, 228, ${alpha * 1.15})`);
        ctx.fillStyle = g;
        const w = 110 + Math.sin(t * Math.PI) * 28;
        ctx.fillRect(pl.x - w / 2, pl.y - 240, w, 250);
      } else if (pl.type === "shieldBreak") {
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = "#8ef0ff";
        ctx.lineWidth = 8 * (1 - t);
        ctx.beginPath();
        ctx.arc(pl.x, pl.y, 75 + t * 90, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 飞行武器（投掷 / 掀桌狂扔 / 缴械 / 偷取）
    for (const pr of this.projectiles) {
      const t = Math.min(1, pr.age / pr.dur);
      const px = pr.x0 + (pr.x1 - pr.x0) * t;
      const py = pr.y0 + (pr.y1 - pr.y0) * t - Math.sin(t * Math.PI) * pr.arcH;
      const alpha = pr.fadeOut ? Math.max(0, 1 - t * 0.85) : 1;

      // 发光尾迹
      if (pr.trail.length > 1) {
        ctx.save();
        ctx.lineCap = "round";
        for (let i = 1; i < pr.trail.length; i++) {
          const u = i / pr.trail.length;
          ctx.strokeStyle = pr.glow;
          ctx.globalAlpha = u * 0.45 * alpha;
          ctx.lineWidth = 10 + u * 18;
          ctx.beginPath();
          ctx.moveTo(pr.trail[i - 1].x, pr.trail[i - 1].y);
          ctx.lineTo(pr.trail[i].x, pr.trail[i].y);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (pr.img) {
        const iw = pr.img.naturalWidth || pr.img.width;
        const ih = pr.img.naturalHeight || pr.img.height;
        const dw = iw * pr.scale;
        const dh = ih * pr.scale;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(pr.rot);
        ctx.globalAlpha = alpha;
        ctx.drawImage(pr.img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }
    }

    for (const sw of this.swaps) {
      const t = sw.age / sw.life;
      const alpha = Math.sin(t * Math.PI);
      const r = 46 + t * 95;
      ctx.save();
      ctx.translate(sw.x, sw.y);
      ctx.globalAlpha = alpha * 0.92;
      const g = ctx.createRadialGradient(0, 0, 8, 0, 0, r);
      g.addColorStop(0, "rgba(255, 255, 255, 1)");
      g.addColorStop(0.45, "rgba(255, 232, 118, 0.72)");
      g.addColorStop(1, "rgba(255, 190, 48, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const s of this.sparks) {
      const t = 1 - s.age / s.life;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.globalAlpha = Math.min(1, t * 1.4);
      ctx.fillStyle = s.color;
      ctx.strokeStyle = s.outline;
      ctx.lineWidth = 1.8;
      if (s.shape === "star") {
        this.drawFourPointStar(ctx, s.size * (0.45 + 0.55 * t));
      } else if (s.shape === "bubble") {
        ctx.beginPath();
        ctx.arc(0, 0, s.size * (0.55 + 0.45 * t), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        const ang = Math.atan2(s.vy, s.vx);
        ctx.rotate(ang);
        const len = s.size * (0.6 + 0.7 * t);
        const wid = len * 0.36;
        ctx.beginPath();
        ctx.moveTo(len, 0);
        ctx.lineTo(-len * 0.4, wid);
        ctx.lineTo(-len * 0.9, 0);
        ctx.lineTo(-len * 0.4, -wid);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    for (const p of this.popups) {
      const t = p.age / p.life;
      const pop =
        p.age < 0.1
          ? 0.5 + (p.age / 0.1) * 0.82
          : p.age < 0.2
            ? 1.32 - ((p.age - 0.1) / 0.1) * 0.32
            : 1.0;
      const alpha = t > 0.7 ? (1 - t) / 0.3 : 1;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(pop, pop);
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";

      const isText = p.style === "callout" || p.style === "dodge";
      const fontSize = isText ? 34 : p.crit ? 54 : 44;
      ctx.font = isText
        ? `900 ${fontSize}px 'PingFang SC', 'Microsoft YaHei', sans-serif`
        : `900 ${fontSize}px 'Impact', 'Arial Black', 'PingFang SC', sans-serif`;
      ctx.lineWidth = p.crit ? 10 : 8;

      if (p.style === "heal") {
        ctx.strokeStyle = "#0e4d23";
        ctx.strokeText(p.text, 0, 0);
        ctx.fillStyle = "#6dff9e";
        ctx.fillText(p.text, 0, 0);
      } else if (p.style === "poison") {
        ctx.strokeStyle = "#331059";
        ctx.strokeText(p.text, 0, 0);
        ctx.fillStyle = "#c885ff";
        ctx.fillText(p.text, 0, 0);
      } else if (p.style === "dodge") {
        ctx.strokeStyle = "#103f59";
        ctx.strokeText(p.text, 0, 0);
        ctx.fillStyle = "#b5f3ff";
        ctx.fillText(p.text, 0, 0);
      } else if (p.style === "callout") {
        ctx.strokeStyle = "#4d1b08";
        ctx.strokeText(p.text, 0, 0);
        const cg = ctx.createLinearGradient(0, -18, 0, 18);
        cg.addColorStop(0, "#fff9cf");
        cg.addColorStop(1, "#ffbe3b");
        ctx.fillStyle = cg;
        ctx.fillText(p.text, 0, 0);
      } else {
        ctx.strokeStyle = "#4c1708";
        ctx.strokeText(p.text, 0, 0);
        const g = ctx.createLinearGradient(0, -fontSize * 0.5, 0, fontSize * 0.5);
        if (p.crit) {
          g.addColorStop(0, "#fff8b8");
          g.addColorStop(0.45, "#ffb829");
          g.addColorStop(1, "#ee3d14");
        } else {
          g.addColorStop(0, "#fff29e");
          g.addColorStop(0.55, "#ff9729");
          g.addColorStop(1, "#e04618");
        }
        ctx.fillStyle = g;
        ctx.fillText(p.text, 0, 0);
      }
      ctx.restore();
    }

    if (this.combo.count >= 2 && this.combo.timer > 0) {
      const alpha = Math.min(1, this.combo.timer / 0.35);
      const scale = 1 + Math.sin(this.combo.pop * Math.PI) * 0.28;
      const cx = this.combo.side === "left" ? 168 : 1082;
      const cy = 224;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);
      ctx.globalAlpha = alpha;

      ctx.beginPath();
      ctx.moveTo(-64, -28);
      ctx.lineTo(12, -28);
      ctx.lineTo(24, 0);
      ctx.lineTo(12, 28);
      ctx.lineTo(-64, 28);
      ctx.lineTo(-76, 0);
      ctx.closePath();
      const bg = ctx.createLinearGradient(0, -28, 0, 28);
      bg.addColorStop(0, "#d93b21");
      bg.addColorStop(1, "#7a140c");
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = "#ffd66b";
      ctx.lineWidth = 3.5;
      ctx.stroke();

      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.font = "900 44px 'Impact', 'Arial Black', sans-serif";
      ctx.textAlign = "center";
      ctx.lineWidth = 7;
      ctx.strokeStyle = "#421107";
      ctx.strokeText(String(this.combo.count), -26, 2);
      ctx.fillStyle = "#ffe56b";
      ctx.fillText(String(this.combo.count), -26, 2);

      ctx.font = "900 28px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#3a1207";
      ctx.strokeText("连击", 22, 3);
      ctx.fillStyle = "#fff4cf";
      ctx.fillText("连击", 22, 3);

      ctx.restore();
    }
  }

  drawCrescentSlash(ctx, sl) {
    const t = sl.age / sl.life;
    const alpha = t < 0.25 ? 1 : Math.max(0, 1 - (t - 0.25) / 0.75);
    const steps = 26;
    const span = sl.endAngle - sl.startAngle;

    const buildRibbon = (thickScale, radialOffset = 0) => {
      const outer = [];
      const inner = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const ang = sl.startAngle + span * u;
        const taper = Math.pow(Math.sin(u * Math.PI), 0.72);
        const w = sl.thickness * thickScale * taper * (1 - t * 0.28);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        outer.push([ca * (sl.rx + radialOffset + w * 0.5), sa * (sl.ry + radialOffset + w * 0.5)]);
        inner.push([ca * (sl.rx + radialOffset - w * 0.5), sa * (sl.ry + radialOffset - w * 0.5)]);
      }
      ctx.beginPath();
      ctx.moveTo(outer[0][0], outer[0][1]);
      for (let i = 1; i <= steps; i++) ctx.lineTo(outer[i][0], outer[i][1]);
      for (let i = steps; i >= 0; i--) ctx.lineTo(inner[i][0], inner[i][1]);
      ctx.closePath();
    };

    ctx.save();
    ctx.translate(sl.x, sl.y);
    ctx.rotate(sl.rotation);
    ctx.globalAlpha = alpha;
    buildRibbon(1.25, 0);
    ctx.fillStyle = sl.outerColor;
    ctx.fill();
    buildRibbon(0.84, 2);
    ctx.fillStyle = sl.midColor;
    ctx.fill();
    buildRibbon(0.42, 4);
    ctx.fillStyle = sl.coreColor;
    ctx.fill();
    ctx.restore();
  }

  drawBurst(ctx, b) {
    const t = b.age / b.life;
    const alpha = 1 - Math.pow(t, 1.5);
    const grow = (0.55 + t * 0.85) * b.scale;

    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.globalAlpha = alpha;

    ctx.beginPath();
    ctx.arc(0, 0, (44 + t * 135) * b.scale, 0, Math.PI * 2);
    ctx.strokeStyle = b.palette.mid;
    ctx.lineWidth = Math.max(1.5, 9 * (1 - t));
    ctx.stroke();

    ctx.rotate(b.rot + t * 0.35);
    const drawStar = (outerR, innerR, color) => {
      ctx.beginPath();
      const total = b.spikes * 2;
      for (let i = 0; i < total; i++) {
        const ang = (i / total) * Math.PI * 2;
        const jitter = i % 2 === 0 ? 1 + ((i * 7) % 3) * 0.12 : 1;
        const r = (i % 2 === 0 ? outerR * jitter : innerR) * grow;
        const px = Math.cos(ang) * r;
        const py = Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };

    drawStar(86, 26, b.palette.outer);
    drawStar(64, 20, b.palette.mid);
    drawStar(40, 12, b.palette.core);
    ctx.restore();
  }

  drawFourPointStar(ctx, r) {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const rad = i % 2 === 0 ? r : r * 0.28;
      const px = Math.cos(ang) * rad;
      const py = Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}
