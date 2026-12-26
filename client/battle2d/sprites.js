// 统一企鹅 2D 分件角色渲染系统（红围巾 / 蓝围巾 / 金围巾霸主，100% 企鹅美术体系）
// 支持：独立可动双翅与奔跑双脚、精准红缠柄武器挂点、动态表情、轮廓受击闪白、护盾/中毒/禁疗/眩晕/脑门大包状态

const flashBuffer = document.createElement("canvas");
flashBuffer.width = 460;
flashBuffer.height = 460;
const flashCtx = flashBuffer.getContext("2d");

export class PenguinFighter {
  constructor(opts) {
    this.id = opts.id;
    this.sideIndex = opts.sideIndex; // 1 = 攻方(我方), 2 = 守方(敌方)
    this.name = opts.name;
    this.level = opts.level || 1;
    this.side = opts.side; // "left" | "right"
    this.homeX = opts.homeX;
    this.groundY = opts.groundY;
    this.x = opts.homeX;
    this.y = opts.groundY;
    this.jumpY = 0;

    this.maxHp = opts.maxHp || 360;
    this.hp = this.maxHp;
    this.hpLag = this.maxHp;
    this.hpLagDelay = 0;
    this.avatarShake = 0;

    // 2D 变形与骨骼状态（局部空间：前方统一为 -X）
    this.scaleX = 1;
    this.scaleY = 1;
    this.rot = 0;
    this.skewX = 0;
    this.hitFlash = 0;
    this.expr = "normal"; // "normal" | "blink" | "hurt" | "dizzy" | "happy" | "ko"
    this.knockedOut = false;

    // 战斗状态标记
    this.stunned = false;
    this.stunTimer = 0;
    this.shielded = false;
    this.poisoned = false;
    this.antiHeal = false;
    this.bumpTimer = 0; // 未中自伤脑门大包

    // 双翅与武器挂点（局部空间：0 = 原图自然斜下垂姿态）
    this.frontArmAngle = 0;
    this.backArmAngle = 0;
    this.weaponId = opts.weaponId || null; // 数字 weapon_id，如 1006 / 1008
    this.weaponAngle = 0;
    this.weaponScale = 1;
    this.weaponOffsetX = 0;
    this.weaponOffsetY = 0;
    this.weaponTrail = 0;
    this.weaponLayer = null; // null=跟随武器默认 | "front" | "back"
    this.weaponHidden = false;

    // 奔跑步态参数
    this.runWeight = 0;
    this.runPhase = 0;

    // 贴图与武器注册表引用
    this.bodyImg = opts.bodyImg || null;
    this.weaponRegistry = opts.weaponRegistry || {};

    this.idlePhase = Math.random() * Math.PI * 2;
    this.blinkClock = 1.6 + Math.random() * 2.5;
    this.blinkDur = 0;
  }

  reset(fullHp = true) {
    this.x = this.homeX;
    this.y = this.groundY;
    this.jumpY = 0;
    this.scaleX = 1;
    this.scaleY = 1;
    this.rot = 0;
    this.skewX = 0;
    this.hitFlash = 0;
    this.expr = "normal";
    this.knockedOut = false;
    this.stunned = false;
    this.stunTimer = 0;
    this.shielded = false;
    this.poisoned = false;
    this.antiHeal = false;
    this.bumpTimer = 0;
    this.frontArmAngle = 0;
    this.backArmAngle = 0;
    this.weaponScale = 1;
    this.weaponOffsetX = 0;
    this.weaponOffsetY = 0;
    this.weaponTrail = 0;
    this.weaponLayer = null;
    this.weaponHidden = false;
    this.runWeight = 0;
    this.runPhase = 0;
    this.syncWeaponIdleAngle();
    if (fullHp) {
      this.hp = this.maxHp;
      this.hpLag = this.maxHp;
      this.hpLagDelay = 0;
      this.avatarShake = 0;
    }
  }

  setWeapon(weaponId) {
    this.weaponId = weaponId || null;
    this.weaponHidden = false;
    this.syncWeaponIdleAngle();
  }

  syncWeaponIdleAngle() {
    const w = this.weaponId ? this.weaponRegistry[this.weaponId] : null;
    this.weaponAngle = w ? w.idleAngle : 0;
  }

  setHpAuthoritative(newHp, isHit = false) {
    const prev = this.hp;
    this.hp = Math.max(0, Math.min(this.maxHp, newHp));
    if (this.hp < prev || isHit) {
      this.hpLagDelay = 0.24;
      this.hitFlash = 1;
      this.avatarShake = 1;
    } else if (this.hp > prev) {
      this.hpLag = Math.max(this.hpLag, this.hp);
    }
    this.knockedOut = this.hp <= 0;
  }

  update(dt, time) {
    this.idlePhase = time * 4.2 + (this.side === "left" ? 1.1 : 0);
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 5.8);
    if (this.bumpTimer > 0) this.bumpTimer = Math.max(0, this.bumpTimer - dt);
    if (this.stunTimer > 0 && !this.knockedOut && !this.stunned) {
      this.stunTimer = Math.max(0, this.stunTimer - dt);
      if (this.stunTimer === 0 && this.expr === "dizzy") this.expr = "normal";
    }
    if (this.expr === "normal") {
      this.blinkClock -= dt;
      if (this.blinkClock <= 0) {
        this.blinkDur = 0.11;
        this.blinkClock = 2.4 + Math.random() * 2.8;
      }
    }
    if (this.blinkDur > 0) this.blinkDur = Math.max(0, this.blinkDur - dt);
  }

  getWeaponWorldPos() {
    const dir = this.side === "right" ? 1 : -1;
    const w = this.weaponId ? this.weaponRegistry[this.weaponId] : null;
    const layer = this.weaponLayer || (w ? w.handAttach : "front");
    const localX = (layer === "front" ? -92 : 91) + this.weaponOffsetX;
    const localY = (layer === "front" ? -68 : -78) + this.weaponOffsetY;
    return {
      x: this.x + localX * dir,
      y: this.y - this.jumpY + localY,
    };
  }

  drawAvatar(ctx, r) {
    if (this.bodyImg && this.bodyImg.complete) {
      const bw = this.bodyImg.naturalWidth;
      const bh = this.bodyImg.naturalHeight;
      ctx.save();
      if (this.side === "left") ctx.scale(-1, 1);
      ctx.drawImage(
        this.bodyImg,
        bw * 0.14,
        bh * 0.02,
        bw * 0.62,
        bh * 0.64,
        -r * 1.04,
        -r * 1.0,
        r * 2.08,
        r * 2.02
      );
      ctx.restore();
    }
  }

  snapshotDrawer() {
    const snap = {
      x: this.x,
      y: this.y,
      jumpY: this.jumpY,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rot: this.rot,
      skewX: this.skewX,
      frontArmAngle: this.frontArmAngle,
      backArmAngle: this.backArmAngle,
      weaponId: this.weaponId,
      weaponAngle: this.weaponAngle,
      weaponScale: this.weaponScale,
      weaponOffsetX: this.weaponOffsetX,
      weaponOffsetY: this.weaponOffsetY,
      weaponLayer: this.weaponLayer,
      weaponHidden: this.weaponHidden,
      runWeight: this.runWeight,
      runPhase: this.runPhase,
    };
    return (ctx) => {
      const saved = {};
      for (const k of Object.keys(snap)) {
        saved[k] = this[k];
        this[k] = snap[k];
      }
      const prevFlash = this.hitFlash;
      this.hitFlash = 0;
      this.drawBodyOnly(ctx, 0, true);
      this.hitFlash = prevFlash;
      for (const k of Object.keys(snap)) this[k] = saved[k];
    };
  }

  draw(ctx, time) {
    // 1. 地面接触阴影
    const shadowScale = Math.max(0.42, 1 - this.jumpY / 360);
    ctx.save();
    ctx.translate(this.x, this.groundY + 4);
    ctx.scale(shadowScale * this.scaleX, shadowScale);
    ctx.translate(15, 1);
    ctx.scale(105, 26);
    const penumbra = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    penumbra.addColorStop(0, "rgba(70,33,27,0.48)");
    penumbra.addColorStop(1, "rgba(70,33,27,0)");
    ctx.globalAlpha *= shadowScale;
    ctx.fillStyle = penumbra;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
    if (this.jumpY < 42) {
      ctx.save();
      ctx.globalAlpha *= (1 - this.jumpY / 42) * (1 - this.runWeight * 0.65);
      ctx.fillStyle = "rgba(71,35,18,0.32)";
      ctx.beginPath();
      ctx.ellipse(this.x, this.groundY, 59 * Math.abs(this.scaleX), 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // 2. 企鹅本体 + 武器
    if (this.hitFlash > 0.05) {
      this.drawWithHitFlash(ctx, time);
    } else {
      this.drawBodyOnly(ctx, time, false);
    }

    // 3. 持续状态表现（护盾光罩、中毒气泡、脑门大包、眩晕金星）
    if (this.shielded && !this.knockedOut) this.drawShieldAura(ctx, time);
    if (this.poisoned && !this.knockedOut) this.drawPoisonAura(ctx, time);
    if (this.bumpTimer > 0) this.drawHeadBump(ctx, time);
    if (this.stunned || this.stunTimer > 0 || this.knockedOut || this.expr === "dizzy") {
      this.drawStunStars(ctx, time);
    }
  }

  drawWithHitFlash(ctx, time) {
    flashCtx.clearRect(0, 0, 460, 460);
    flashCtx.save();
    flashCtx.translate(230 - this.x, 340 - (this.y - this.jumpY));
    this.drawBodyOnly(flashCtx, time, false);
    flashCtx.globalCompositeOperation = "source-atop";
    flashCtx.fillStyle = `rgba(255, 248, 224, ${Math.min(0.86, this.hitFlash * 0.88)})`;
    flashCtx.fillRect(this.x - 230, this.y - this.jumpY - 340, 460, 460);
    flashCtx.restore();
    ctx.drawImage(flashBuffer, this.x - 230, this.y - this.jumpY - 340);
  }

  drawBodyOnly(ctx, time, isGhost) {
    const flip = this.side === "right" ? 1 : -1;
    const breath =
      this.jumpY === 0 && this.runWeight < 0.05 && !this.knockedOut && this.expr !== "hurt"
        ? Math.sin(this.idlePhase) * 0.025
        : 0;
    const strideBob = this.runWeight > 0.01 ? -Math.abs(Math.sin(this.runPhase)) * 12 * this.runWeight : 0;
    const strideWaddle = this.runWeight > 0.01 ? Math.cos(this.runPhase) * 0.055 * this.runWeight : 0;

    ctx.save();
    ctx.translate(this.x, this.y - this.jumpY + strideBob);
    ctx.scale(flip, 1);
    if (this.skewX) ctx.transform(1, 0, this.skewX, 1, 0, 0);
    ctx.rotate(this.rot + strideWaddle);
    ctx.scale(this.scaleX * (1 - breath * 0.5), this.scaleY * (1 + breath));
    this.drawPenguin(ctx, time, isGhost);
    ctx.restore();
  }

  drawPenguinFoot(ctx, x, y, rot) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = "#f5a62c";
    ctx.strokeStyle = "#5a2d0d";
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.ellipse(0, 0, 26, 13.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  drawPenguin(ctx, time, isGhost) {
    const W = 228;
    const H = 206;
    const idleBob = Math.sin(this.idlePhase) * 0.06;
    const wDef = !this.weaponHidden && this.weaponId ? this.weaponRegistry[this.weaponId] : null;
    const effectiveLayer = this.weaponLayer || (wDef ? wDef.handAttach : "front");
    const holdOnBack = effectiveLayer === "back";

    const rw = this.runWeight;
    const ph = this.runPhase;
    const airTuck = Math.min(1, this.jumpY / 90);
    const f1x = -34 * (1 - rw) + (Math.cos(ph) * 40 - 4) * rw + airTuck * 10;
    const f1y = -16 * (1 - rw) + (-14 + Math.min(0, Math.sin(ph) * 24)) * rw - airTuck * 6;
    const f1r = 0.12 * (1 - rw) + (Math.sin(ph) * 0.45 + 0.14) * rw + airTuck * 0.35;

    const f2x = 28 * (1 - rw) + (Math.cos(ph + Math.PI) * 40 + 6) * rw + airTuck * 14;
    const f2y = -13 * (1 - rw) + (-12 + Math.min(0, Math.sin(ph + Math.PI) * 24)) * rw - airTuck * 2;
    const f2r = -0.06 * (1 - rw) + (Math.sin(ph + Math.PI) * 0.45 + 0.14) * rw + airTuck * 0.42;

    // 0. 远侧脚
    this.drawPenguinFoot(ctx, f2x, f2y, f2r);

    // A. 后翅 + 后手武器
    ctx.save();
    ctx.translate(57, -95);
    const armRunSwing = rw * Math.cos(ph) * 0.32;
    ctx.rotate(this.backArmAngle + (holdOnBack ? armRunSwing * 0.25 : idleBob - armRunSwing));
    if (holdOnBack && wDef && !isGhost) {
      this.drawAttachedWeapon(ctx, wDef, 35 + this.weaponOffsetX, 17 + this.weaponOffsetY);
    }
    this.drawPenguinFlipper(ctx, 1, holdOnBack && wDef && !isGhost);
    ctx.restore();

    // B. 近侧脚
    this.drawPenguinFoot(ctx, f1x, f1y, f1r);

    // B2. 前翅（待机从围巾下自然伸出；挥砍/高举时自动浮到前景）
    const armOverBody = !holdOnBack && Math.abs(this.frontArmAngle) > 0.25;
    const drawFrontArm = () => {
      ctx.save();
      ctx.translate(-66, -93);
      ctx.rotate(this.frontArmAngle + (holdOnBack ? armRunSwing - idleBob : idleBob * 0.45));
      if (!holdOnBack && wDef && !isGhost) {
        this.drawAttachedWeapon(ctx, wDef, -27 + this.weaponOffsetX, 24 + this.weaponOffsetY);
      }
      this.drawPenguinFlipper(ctx, -1, !holdOnBack && wDef && !isGhost);
      ctx.restore();
    };
    if (!armOverBody) drawFrontArm();

    // C. 真实 GPT 企鹅主体素体
    if (this.bodyImg && this.bodyImg.complete) {
      ctx.drawImage(this.bodyImg, -W * 0.5, -H, W, H);
    }

    // D. 动态表情覆盖层
    const activeExpr = this.expr === "normal" && this.blinkDur > 0 ? "blink" : this.expr;
    if (activeExpr !== "normal") {
      this.drawPenguinExprOverlay(ctx, W, H, activeExpr, time);
    }

    // E. 挥砍动作中的前翅
    if (armOverBody) drawFrontArm();
  }

  drawPenguinFlipper(ctx, dir, gripping) {
    ctx.save();
    ctx.fillStyle = "#060607";
    if (dir < 0) {
      ctx.beginPath();
      ctx.moveTo(6, -12);
      ctx.bezierCurveTo(-10, -2, -26, 12, -33, 24);
      ctx.bezierCurveTo(-36, 30, -27, 36, -19, 32);
      ctx.bezierCurveTo(-8, 27, 6, 20, 14, 14);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(-4, -13);
      ctx.bezierCurveTo(16, -6, 34, 4, 41, 16);
      ctx.bezierCurveTo(44, 23, 35, 30, 24, 27);
      ctx.bezierCurveTo(12, 24, 0, 19, -8, 13);
      ctx.closePath();
      ctx.fill();
    }
    if (gripping) {
      const x = (dir < 0 ? -27 : 35) + this.weaponOffsetX;
      const y = (dir < 0 ? 24 : 17) + this.weaponOffsetY;
      ctx.beginPath();
      ctx.ellipse(x, y, 12, 10, -dir * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#494149";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, 7, 3.5, 4.9);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawAttachedWeapon(ctx, wDef, gx, gy) {
    const img = wDef.img;
    if (!img) return;
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const ww = iw * wDef.scale * this.weaponScale;
    const wh = ih * wDef.scale * this.weaponScale;
    const pivotX = ww * wDef.gripX;
    const pivotY = wh * wDef.gripY;

    ctx.save();
    ctx.translate(gx, gy);
    ctx.rotate(this.weaponAngle);
    if (this.weaponTrail > 0.05) {
      ctx.save();
      ctx.globalAlpha = this.weaponTrail * 0.55;
      ctx.filter = "brightness(1.45) drop-shadow(0 0 12px rgba(255,215,85,0.9))";
      if (wDef.flipX) ctx.scale(-1, 1);
      ctx.drawImage(img, -pivotX, -pivotY, ww, wh);
      ctx.restore();
    }
    if (wDef.flipX) ctx.scale(-1, 1);
    ctx.drawImage(img, -pivotX, -pivotY, ww, wh);
    // 在贴图内部叠加握柄接触暗部，随握点旋转，避免透明边缘出现黑圈。
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0, 8, 13, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.filter = "brightness(0.62)";
    ctx.drawImage(img, -pivotX, -pivotY, ww, wh);
    ctx.restore();
    ctx.restore();
  }

  drawPenguinExprOverlay(ctx, W, H, expr, time) {
    const lx = -W * 0.5 + W * 0.298;
    const ly = -H + H * 0.354;
    const rx = -W * 0.5 + W * 0.448;
    const ry = -H + H * 0.362;

    ctx.save();
    ctx.fillStyle = "#050506";
    ctx.beginPath();
    ctx.ellipse(lx, ly, 15, 13.5, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(rx, ry, 21, 15.5, 0.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (expr === "blink") {
      ctx.strokeStyle = "#f2c15a";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(lx, ly - 1, 10, 0.22 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rx, ry - 1, 13, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
    } else if (expr === "hurt") {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(lx - 7, ly - 7);
      ctx.lineTo(lx + 5, ly);
      ctx.lineTo(lx - 7, ly + 7);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rx + 9, ry - 8);
      ctx.lineTo(rx - 6, ry);
      ctx.lineTo(rx + 9, ry + 8);
      ctx.stroke();
    } else if (expr === "dizzy" || expr === "ko") {
      for (const [ex, ey, er] of [
        [lx, ly, 10],
        [rx, ry, 13],
      ]) {
        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(time * 9);
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(0, 0, er, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#18181a";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let a = 0; a < Math.PI * 4.5; a += 0.35) {
          const rad = (a / (Math.PI * 4.5)) * (er - 2);
          const px = Math.cos(a) * rad;
          const py = Math.sin(a) * rad;
          if (a === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      }
    } else if (expr === "happy") {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.arc(lx, ly + 5, 9, 1.15 * Math.PI, 1.85 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rx, ry + 6, 12, 1.15 * Math.PI, 1.85 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ==================== 状态表现叠加层 ====================
  drawShieldAura(ctx, time) {
    const cx = this.x;
    const cy = this.y - this.jumpY - 96;
    const pulse = 1 + Math.sin(time * 6) * 0.03;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pulse, pulse);
    const g = ctx.createRadialGradient(-24, -36, 12, 0, 0, 106);
    g.addColorStop(0, "rgba(220, 250, 255, 0.25)");
    g.addColorStop(0.7, "rgba(80, 208, 255, 0.14)");
    g.addColorStop(1, "rgba(62, 195, 255, 0.48)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 104, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(158, 240, 255, 0.85)";
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.restore();
  }

  drawPoisonAura(ctx, time) {
    const cx = this.x;
    const cy = this.y - this.jumpY - 96;
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const p = (time * 0.9 + i * 0.25) % 1;
      const bx = cx + Math.sin(time * 3 + i * 2.1) * 62;
      const by = cy + 45 - p * 155;
      const r = 6 + Math.sin(p * Math.PI) * 6;
      ctx.globalAlpha = Math.sin(p * Math.PI) * 0.85;
      ctx.fillStyle = i % 2 === 0 ? "#9e5cff" : "#66e85c";
      ctx.strokeStyle = "#2b0d47";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  drawHeadBump(ctx, time) {
    const cx = this.x;
    const cy = this.y - this.jumpY - 196;
    const throb = 1 + Math.sin(time * 24) * 0.12;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(throb, throb);
    ctx.fillStyle = "#ff5c5c";
    ctx.strokeStyle = "#5c1414";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, 18, 15, 0, Math.PI, Math.PI * 2);
    ctx.ellipse(0, -10, 13, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // 蒸汽小弧线
    ctx.strokeStyle = "#ffe5e5";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(-5, -14, 4, Math.PI, Math.PI * 1.7);
    ctx.stroke();
    ctx.restore();
  }

  drawStunStars(ctx, time) {
    const cx = this.x;
    const cy = this.y - this.jumpY - 198;
    ctx.save();
    ctx.strokeStyle = "rgba(255, 224, 110, 0.72)";
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, 56, 15, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    for (let i = 0; i < 3; i++) {
      const ang = time * 4.8 + (i * Math.PI * 2) / 3;
      const sx = cx + Math.cos(ang) * 58;
      const sy = cy + Math.sin(ang) * 16;
      const zScale = 0.8 + Math.sin(ang) * 0.25;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(zScale, zScale);
      ctx.rotate(time * 3 + i);
      ctx.fillStyle = "#ffe65c";
      ctx.strokeStyle = "#7a3908";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
        const rad = k % 2 === 0 ? 13 : 5.5;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
}
