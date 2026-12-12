// ============================================================================
// 统一标准「国潮胖猫」7 关节 2D 骨骼动画机（requestAnimationFrame 逐帧插值）
// 武器柄真实夹在掌底与前景猫爪之间，随肩臂关节举过头顶、猛劈、横扫、投掷与直拳轰击
// ============================================================================

import { buildRigSVG, renderCatFace, weaponInHandInner } from "./svg_art.js";

const DEFAULT_POSE = {
  x: 0,
  y: 0,
  sx: 1,
  sy: 1,
  bodyRot: 0,
  headRot: 0,
  armFrontRot: 116,  // 待机自然下垂贴在胖肚皮旁（不再横举！）
  armFrontX: 0,
  armFrontSx: 1,
  armBackRot: 64,   // 后手同步自然下垂
  armBackX: 0,
  armBackSx: 1,
  legFrontRot: 4,
  legBackRot: -4,
  tailRot: 0,
};

function lerp(a, b, t) {
  return a + (b - a) * t;
}

const EASE = {
  linear: (t) => t,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inCubic: (t) => t * t * t,
  outBack: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
};

export class FighterRig {
  constructor(containerEl, shadowEl, side) {
    this.container = containerEl;
    this.shadow = shadowEl;
    this.side = side;
    this.dir = side === 1 ? 1 : -1;
    this.speciesId = 2;
    this.pose = { ...DEFAULT_POSE };
    this.idleActive = true;
    this.speed = 1;
    this.skipCheck = () => false;
    this.nodes = {};
    this._rafId = null;
    this._idleStart = performance.now();
  }

  mount(speciesId) {
    this.speciesId = speciesId;
    this.container.innerHTML = buildRigSVG(speciesId);
    this.nodes = {
      pelvis: this.container.querySelector(".bone-pelvis"),
      head: this.container.querySelector(".bone-head"),
      face: this.container.querySelector(".face-layer"),
      armFront: this.container.querySelector(".bone-arm-front"),
      armBack: this.container.querySelector(".bone-arm-back"),
      legFront: this.container.querySelector(".bone-leg-front"),
      legBack: this.container.querySelector(".bone-leg-back"),
      tail: this.container.querySelector(".bone-tail"),
      punchLines: this.container.querySelector(".punch-lines"),
      weaponSocket: this.container.querySelector(".weapon-socket"),
    };
    this.pose = { ...DEFAULT_POSE };
    this.idleActive = true;
    this.setPunchLines(false);
    this.applyPose(this.pose);
    this.startIdleLoop();
  }

  destroy() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = null;
  }

  setFace(expr) {
    if (this.nodes.face) {
      this.nodes.face.innerHTML = renderCatFace(this.speciesId, expr);
    }
  }

  setWeapon(weaponId) {
    if (this.nodes.weaponSocket) {
      this.nodes.weaponSocket.innerHTML = weaponInHandInner(weaponId);
    }
  }

  setPunchLines(on) {
    if (this.nodes.punchLines) {
      this.nodes.punchLines.setAttribute("opacity", on ? "1" : "0");
    }
  }

  startIdleLoop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    const loop = (now) => {
      if (this.idleActive && this.nodes.pelvis) {
        const t = ((now - this._idleStart) / 1000) * 4.5;
        const bob = Math.sin(t);
        const guard = Math.sin(t * 1.3 + 0.5);
        this.applyPose({
          ...this.pose,
          sy: 1 + bob * 0.036,
          sx: 1 - bob * 0.026,
          y: this.pose.y - Math.abs(bob) * 2.4,
          headRot: bob * 3.8,
          armFrontRot: 116 + guard * 5,
          armBackRot: 64 - guard * 5,
          tailRot: Math.sin(t * 1.4) * 12,
        });
      }
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  applyPose(p) {
    if (!this.nodes.pelvis) return;
    const worldX = p.x * this.dir;
    this.container.style.transform = `translate3d(${worldX.toFixed(1)}px, 0, 0) scaleX(${this.dir})`;
    if (this.shadow) {
      const airScale = Math.max(0.42, 1 + p.y / 145);
      this.shadow.style.transform = `translate3d(${worldX.toFixed(1)}px, 0, 0) translateX(-50%) scale(${airScale.toFixed(2)})`;
      this.shadow.style.opacity = `${Math.max(0.16, 0.5 * airScale).toFixed(2)}`;
    }
    this.nodes.pelvis.setAttribute(
      "transform",
      `translate(0, ${(-22 + p.y).toFixed(1)}) rotate(${p.bodyRot.toFixed(1)}) scale(${p.sx.toFixed(3)}, ${p.sy.toFixed(3)})`
    );
    this.nodes.head.setAttribute("transform", `translate(1, -28) rotate(${p.headRot.toFixed(1)})`);
    this.nodes.armFront.setAttribute(
      "transform",
      `translate(${(-21 + p.armFrontX).toFixed(1)}, -8) rotate(${p.armFrontRot.toFixed(1)}) scale(${p.armFrontSx.toFixed(2)}, 1)`
    );
    this.nodes.armBack.setAttribute(
      "transform",
      `translate(${(21 + p.armBackX).toFixed(1)}, -8) rotate(${p.armBackRot.toFixed(1)}) scale(${p.armBackSx.toFixed(2)}, 1)`
    );
    this.nodes.legFront.setAttribute("transform", `translate(10, 12) rotate(${p.legFrontRot.toFixed(1)})`);
    this.nodes.legBack.setAttribute("transform", `translate(-11, 12) rotate(${p.legBackRot.toFixed(1)})`);
    this.nodes.tail.setAttribute("transform", `translate(-20, 4) rotate(${p.tailRot.toFixed(1)})`);
  }

  tweenTo(target, durationMs, easeName = "outCubic", onFrame = null) {
    if (this.skipCheck()) {
      Object.assign(this.pose, target);
      this.applyPose(this.pose);
      return Promise.resolve();
    }
    this.idleActive = false;
    const from = { ...this.pose };
    const to = { ...this.pose, ...target };
    const ease = EASE[easeName] || EASE.outCubic;
    const dur = Math.max(16, durationMs / this.speed);
    const start = performance.now();

    return new Promise((resolve) => {
      const step = (now) => {
        if (this.skipCheck()) {
          this.pose = to;
          this.applyPose(to);
          return resolve();
        }
        const rawT = Math.min(1, (now - start) / dur);
        const k = ease(rawT);
        const cur = {};
        for (const key of Object.keys(DEFAULT_POSE)) {
          cur[key] = lerp(from[key], to[key], k);
        }
        if (onFrame) onFrame(cur, rawT);
        this.pose = cur;
        this.applyPose(cur);
        if (rawT < 1) {
          requestAnimationFrame(step);
        } else {
          this.pose = to;
          this.applyPose(to);
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  wait(ms) {
    if (this.skipCheck()) return Promise.resolve();
    const dur = Math.max(12, ms / this.speed);
    return new Promise((resolve) => setTimeout(resolve, dur));
  }

  // 0. 掏家伙亮相：猫爪举起武器“叮！”一下亮出来，留足看清武器的时间
  async drawWeapon(weaponId) {
    this.setWeapon(weaponId);
    await this.tweenTo({
      bodyRot: -10, headRot: -6,
      armFrontRot: -68, armFrontX: 4, sx: 1.05, sy: 0.95,
    }, 220, "outBack");
    await this.wait(190);
  }

  // 1. 双腿交替蹦跳冲锋 / 撤回（持武器冲锋时保持举持姿势，空手时自然垂手轻摆）
  async hopMove(targetX, hops = 2, durationMs = 420, onStep = null) {
    const startX = this.pose.x;
    const forward = targetX >= startX ? 1 : -1;
    const hasWeapon = this.nodes.weaponSocket && this.nodes.weaponSocket.innerHTML.length > 0;
    const armTarget = hasWeapon ? -36 : 116;
    let lastHopIdx = -1;
    await this.tweenTo({ x: targetX, y: 0, bodyRot: 0, legFrontRot: 4, legBackRot: -4, armFrontRot: armTarget, armBackRot: 64 }, durationMs, "linear", (cur, t) => {
      const phase = t * hops * Math.PI;
      const bounce = Math.abs(Math.sin(phase));
      const stride = Math.sin(phase * 2);
      const hopIdx = Math.floor(t * hops);
      if (hopIdx !== lastHopIdx && onStep) {
        lastHopIdx = hopIdx;
        onStep(cur.x);
      }
      cur.x = lerp(startX, targetX, t);
      cur.y = -bounce * 30;
      cur.bodyRot = forward * (10 + bounce * 8);
      cur.sx = 1 - bounce * 0.08;
      cur.sy = 1 + bounce * 0.1;
      cur.legFrontRot = stride * 42;
      cur.legBackRot = -stride * 42;
      cur.armFrontRot = armTarget + (hasWeapon ? -stride * 12 : -stride * 18);
      cur.armBackRot = 64 + stride * 20;
      cur.headRot = forward * 5;
      cur.tailRot = -forward * (12 + bounce * 16);
    });
    await this.tweenTo({ sx: 1.12, sy: 0.88, bodyRot: 0 }, 90, "outCubic");
    await this.tweenTo({ sx: 1, sy: 1 }, 85, "outCubic");
  }

  // 2. 徒手三段式爆发重拳
  async punchStrike(onImpact) {
    await this.tweenTo({
      bodyRot: -20, headRot: -8, sx: 1.1, sy: 0.9,
      armFrontRot: -18, armFrontX: -14, armFrontSx: 0.88,
      armBackRot: -34, legFrontRot: -14, legBackRot: 20,
    }, 240, "outCubic");
    await this.wait(70);

    this.setPunchLines(true);
    await this.tweenTo({
      bodyRot: 26, headRot: 12, sx: 1.16, sy: 0.88,
      armFrontRot: -4, armFrontX: 40, armFrontSx: 1.55,
      armBackRot: 52, armBackX: -8, legFrontRot: 26, legBackRot: -28,
    }, 150, "outBack");
    if (onImpact) await onImpact();

    this.setPunchLines(false);
    await this.tweenTo({
      bodyRot: 2, headRot: 0, sx: 1, sy: 1,
      armFrontRot: 116, armFrontX: 0, armFrontSx: 1,
      armBackRot: 64, armBackX: 0, legFrontRot: 4, legBackRot: -4,
    }, 220, "outCubic");
  }

  // 3. 狂风猫猫拳（左右双猫爪交替连打，节奏清晰可见）
  async catFlurryStrike(hitIndex, onImpact) {
    const isBack = hitIndex % 2 === 1;
    this.setPunchLines(!isBack);
    if (isBack) {
      await this.tweenTo({
        bodyRot: 22, headRot: 8, sx: 1.1, sy: 0.92,
        armBackRot: -8, armBackX: 38, armBackSx: 1.52,
        armFrontRot: 70, armFrontX: -8, armFrontSx: 0.92,
      }, 145, "outBack");
    } else {
      await this.tweenTo({
        bodyRot: 24, headRot: 10, sx: 1.12, sy: 0.9,
        armFrontRot: -6, armFrontX: 40, armFrontSx: 1.55,
        armBackRot: 76, armBackX: -8, armBackSx: 0.92,
      }, 145, "outBack");
    }
    if (onImpact) await onImpact();
    this.setPunchLines(false);
    await this.tweenTo({
      bodyRot: 4, armFrontX: 0, armFrontSx: 1, armBackX: 0, armBackSx: 1,
      armFrontRot: 116, armBackRot: 64, sx: 1, sy: 1,
    }, 125, "outCubic");
  }

  // 4. 重武器举臂过顶暴劈（蓄力高举停顿，劈落力量感拉满）
  async heavyWeaponSlam(onImpact) {
    await this.tweenTo({
      bodyRot: -24, headRot: -14, y: -12, sx: 0.91, sy: 1.11,
      armFrontRot: -144, armFrontX: -6, armFrontSx: 1.06,
      armBackRot: 76, legFrontRot: -22, legBackRot: 24, tailRot: -22,
    }, 300, "outCubic");
    await this.wait(165);
    await this.tweenTo({
      bodyRot: 28, headRot: 14, y: 2, sx: 1.18, sy: 0.85,
      armFrontRot: 48, armFrontX: 24, armFrontSx: 1.24,
      armBackRot: 95, legFrontRot: 28, legBackRot: -30, tailRot: 26,
    }, 145, "inCubic");
    if (onImpact) await onImpact();
    await this.tweenTo({
      bodyRot: 0, headRot: 0, y: 0, sx: 1, sy: 1,
      armFrontRot: 116, armFrontX: 0, armFrontSx: 1,
      armBackRot: 64, legFrontRot: 4, legBackRot: -4, tailRot: 0,
    }, 240, "outCubic");
  }

  // 5. 轻/中武器快速横扫抽打
  async fastWeaponSwipe(onImpact) {
    await this.tweenTo({
      bodyRot: -15, sx: 1.06, sy: 0.94,
      armFrontRot: -98, armFrontX: -6, armBackRot: 76,
    }, 200, "outCubic");
    await this.wait(60);
    await this.tweenTo({
      bodyRot: 23, headRot: 8, sx: 1.13, sy: 0.9,
      armFrontRot: 36, armFrontX: 26, armFrontSx: 1.24,
      armBackRot: 88, legFrontRot: 20, legBackRot: -22,
    }, 135, "outBack");
    if (onImpact) await onImpact();
    await this.tweenTo({
      bodyRot: 0, headRot: 0, sx: 1, sy: 1,
      armFrontRot: 116, armFrontX: 0, armFrontSx: 1,
      armBackRot: 64, legFrontRot: 4, legBackRot: -4,
    }, 210, "outCubic");
  }

  // 6. 投掷甩手动作
  async throwMotion(onRelease) {
    await this.tweenTo({
      bodyRot: -22, headRot: -10, sx: 0.94, sy: 1.07,
      armFrontRot: -156, armFrontX: -8, legFrontRot: -18, legBackRot: 22,
    }, 260, "outCubic");
    await this.wait(80);
    await this.tweenTo({
      bodyRot: 24, headRot: 10, sx: 1.12, sy: 0.92,
      armFrontRot: 22, armFrontX: 28, armFrontSx: 1.2,
      legFrontRot: 22, legBackRot: -22,
    }, 140, "outCubic");
    if (onRelease) await onRelease();
    await this.tweenTo({
      bodyRot: 0, headRot: 0, sx: 1, sy: 1,
      armFrontRot: 116, armFrontX: 0, armFrontSx: 1,
      legFrontRot: 4, legBackRot: -4,
    }, 210, "outCubic");
  }

  // 7. 泰山压顶高空坐脸砸落
  async skySlamMotion(targetX, onImpact) {
    await this.tweenTo({ sx: 1.3, sy: 0.65, y: 6, armFrontRot: -120, armBackRot: -120 }, 220, "outCubic");
    await this.tweenTo({ x: targetX, y: -210, sx: 0.8, sy: 1.3, bodyRot: 15 }, 320, "outCubic");
    await this.wait(110);
    await this.tweenTo({ x: targetX, y: 4, sx: 1.48, sy: 0.68, bodyRot: 0, armFrontRot: 45, armBackRot: 55 }, 220, "inCubic");
    if (onImpact) await onImpact();
    await this.tweenTo({ y: 0, sx: 1, sy: 1, armFrontRot: 116, armBackRot: 64 }, 260, "outBack");
  }

  // 8. 受击物理击退
  async hitKnockback(heavy = false, onSlide = null) {
    const push = heavy ? -40 : -24;
    this.setFace("hit");
    if (onSlide) onSlide();
    await this.tweenTo({
      x: push, y: heavy ? -15 : -5,
      bodyRot: heavy ? -34 : -22, headRot: -20,
      sx: 0.84, sy: 1.16,
      armFrontRot: -75, armBackRot: -88,
      legFrontRot: -34, legBackRot: 12,
    }, 170, "outCubic");
    await this.wait(heavy ? 260 : 180);
    await this.tweenTo({
      x: 0, y: 0, bodyRot: 0, headRot: 0, sx: 1, sy: 1,
      armFrontRot: 116, armBackRot: 64, legFrontRot: 4, legBackRot: -4,
    }, 260, "outBack");
  }

  // 9. 闪避后仰滑步
  async dodgeBack() {
    await this.tweenTo({
      x: -44, y: -12, bodyRot: -36, headRot: 14,
      armFrontRot: -40, armBackRot: 80, legFrontRot: -30, legBackRot: 30,
    }, 210, "outCubic");
    await this.wait(220);
    await this.tweenTo({
      x: 0, y: 0, bodyRot: 0, headRot: 0,
      armFrontRot: 116, armBackRot: 64, legFrontRot: 4, legBackRot: -4,
    }, 230, "outBack");
  }

  // 10. 现场躺平碰瓷复活
  async feignDeathRevive() {
    this.setFace("dizzy");
    await this.tweenTo({
      x: -16, y: 26, bodyRot: -92, headRot: -10,
      armFrontRot: 116, armBackRot: 64, legFrontRot: 0, legBackRot: 0,
    }, 280, "outCubic");
    await this.wait(600);
    this.setFace("victory");
    await this.tweenTo({
      x: 0, y: -32, bodyRot: 0, headRot: 0, sx: 0.82, sy: 1.24,
      armFrontRot: -130, armBackRot: -130,
    }, 280, "outBack");
    await this.tweenTo({ y: 0, sx: 1.15, sy: 0.86, armFrontRot: 116, armBackRot: 64 }, 200, "outCubic");
    await this.tweenTo({ sx: 1, sy: 1 }, 160, "outCubic");
  }

  // 11. KO / 胜利
  async playKO() {
    this.idleActive = false;
    this.setPunchLines(false);
    this.setFace("ko");
    await this.tweenTo({
      x: -24, y: 28, bodyRot: -94, headRot: -15,
      armFrontRot: 55, armBackRot: 65, legFrontRot: -15, legBackRot: 10,
    }, 280, "outBack");
  }

  async playVictory() {
    this.idleActive = false;
    this.setPunchLines(false);
    this.setFace("victory");
    await this.tweenTo({
      x: 0, y: -28, bodyRot: 0, sx: 0.9, sy: 1.14,
      armFrontRot: -125, armBackRot: -125, legFrontRot: -18, legBackRot: 18,
    }, 220, "outCubic");
    await this.tweenTo({ y: 0, sx: 1.1, sy: 0.92, armFrontRot: -105, armBackRot: -105, legFrontRot: 4, legBackRot: -4 }, 170, "outCubic");
    await this.tweenTo({ sx: 1, sy: 1 }, 120, "outCubic");
  }

  setIdle(active) {
    this.idleActive = active;
  }
}
