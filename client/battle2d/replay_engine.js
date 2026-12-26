// 企鹅大乐斗 2D 标准战报演出引擎（直接对接服务端 proto/client/brawl.proto BattleReplay）
// 支持：4 套可复用武器动作模板 + 全部 12 种 BattleActionType + 8 种 BattleFlag + 连击衔接 + 跳过/倍速 + 权威血量同步

import { DojoArena, STAGE_W, STAGE_H, GROUND_Y } from "./arena.js";
import { BattleHUD } from "./hud.js";
import { VFXSystem } from "./vfx.js";
import { PenguinFighter } from "./sprites.js";
import {
  ACTION,
  FLAG,
  WEAPON_CATALOG,
  SKILL_CATALOG,
  buildFallbackWeaponCanvas,
} from "./catalog.js";
import { audio } from "./audio.js";

const LEFT_HOME_X = 335;
const RIGHT_HOME_X = 945;

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInCubic = (t) => t * t * t;
const easeOutBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const lerp = (a, b, t) => a + (b - a) * t;

export function formatEventText(ev, replay) {
  const atkName = ev.actor_side === 1 ? replay.attacker.name : replay.defender.name;
  const defName = ev.actor_side === 1 ? replay.defender.name : replay.attacker.name;
  const wName = WEAPON_CATALOG[ev.ref_id]?.name || "";
  const sName = SKILL_CATALOG[ev.ref_id]?.name || "";
  const extraW = WEAPON_CATALOG[ev.extra_ref_id]?.name || "兵器";
  const miss = (ev.flags & FLAG.MISS) !== 0;
  const crit = (ev.flags & FLAG.CRIT) !== 0;

  switch (ev.action_type) {
    case ACTION.STUN_SKIP:
      return `[R${ev.round}] ${atkName} 晕头转向，跳过本回合`;
    case ACTION.DOT_TICK:
      return `[R${ev.round}] ${atkName} 毒发扣血 -${ev.damage}`;
    case ACTION.SELF_HURT:
      return `[R${ev.round}] ${atkName} 的【${wName}】回弹砸到自己 -${ev.damage}`;
    case ACTION.FEIGN_DEATH:
      return `[R${ev.round}] ${atkName} 触发【现场躺平】免死回血 +${ev.heal}`;
    case ACTION.DISARM:
      return `[R${ev.round}] ${atkName} 震飞了 ${defName} 的【${extraW}】！`;
    case ACTION.STEAL_WEAPON:
      return `[R${ev.round}] ${atkName} 顺手抢走了 ${defName} 的【${extraW}】${ev.damage > 0 ? `并造成 -${ev.damage}` : ""}`;
    case ACTION.THROW_WEAPON:
      return `[R${ev.round}] ${atkName} 上头【掀桌狂扔】甩出【${wName}】暴击 -${ev.damage}！`;
    case ACTION.SKILL_CAST:
      return `[R${ev.round}] ${atkName} 施展【${sName}】${miss ? "被闪避" : `${crit ? "暴击 " : ""}-${ev.damage}`}${ev.heal > 0 ? ` 回血+${ev.heal}` : ""}`;
    case ACTION.COUNTER:
      return `[R${ev.round}] ${atkName} 顺势反击${wName ? `【${wName}】` : ""}${miss ? "被闪避" : ` -${ev.damage}`}`;
    case ACTION.COMBO:
      return `[R${ev.round}] ${atkName} 连击追击${wName ? `【${wName}】` : ""}${miss ? "被闪避" : `${crit ? "暴击 " : ""}-${ev.damage}`}`;
    case ACTION.FIST_ATK:
      return `[R${ev.round}] ${atkName} 徒手出拳${miss ? "被闪避" : `${crit ? "暴击 " : ""}-${ev.damage}`}`;
    default:
      return `[R${ev.round}] ${atkName} 挥出【${wName || "重击"}】${miss ? "被闪避" : `${crit ? "暴击 " : ""}-${ev.damage}`}`;
  }
}

export class Battle2DEngine {
  constructor(canvas, { assetBase = "assets", showCanvasHud = true, onTelemetry = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.assetBase = assetBase;
    this.showCanvasHud = showCanvasHud;
    this.onTelemetry = onTelemetry;
    this.onHpChange = null;
    this.onRoundChange = null;

    this.arena = new DojoArena();
    this.hud = new BattleHUD();
    this.vfx = new VFXSystem();

    this.charImages = {}; // char_penguin_red / char_penguin_blue / char_penguin_gold
    this.weaponRegistry = {}; // weapon_id -> { img, gripX, gripY, scale, flipX, idleAngle, handAttach, motion, hitStyle, name, skillName, isRealWebp }
    this.loadedWebpCount = 0;
    this.loadedWebpBytes = 0;

    this.left = null;
    this.right = null;
    this.sideMap = { 1: null, 2: null }; // side 1 (attacker) / side 2 (defender)

    this.speed = 1;
    this.time = 0;
    this.hitstop = 0;
    this.shakeTime = 0;
    this.shakeMag = 0;
    this.cameraZoom = 1;

    this.seqToken = 0;
    this.activeWaiters = [];
    this.skipRequested = false;
    this.currentReplay = null;

    this.fpsFrames = 0;
    this.fpsAcc = 0;
    this.fps = 60;
    this._raf = 0;

    this.setupDPR();
    window.addEventListener("resize", () => this.setupDPR());
  }

  setupDPR() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = STAGE_W * dpr;
    this.canvas.height = STAGE_H * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  async init() {
    const bust = "?v=5";
    const res = await fetch(`${this.assetBase}/manifest.json${bust}`);
    const manifest = await res.json();

    let totalBytes = 0;
    let webpCount = 0;
    const loadWebp = async (file) => {
      const r = await fetch(`${this.assetBase}/${file}${bust}`);
      const blob = await r.blob();
      totalBytes += blob.size;
      webpCount++;
      const img = new Image();
      img.src = URL.createObjectURL(blob);
      await img.decode();
      return img;
    };

    // 1. 加载统一企鹅三套素体（红巾主角 / 蓝巾对手 / 金巾擂主）
    for (const [cid, info] of Object.entries(manifest.characters || {})) {
      this.charImages[cid] = await loadWebp(info.file);
    }

    // 2. 加载真实 GPT 武器 WebP
    const manifestWeapons = manifest.weapons || {};
    for (const [widStr, wInfo] of Object.entries(manifestWeapons)) {
      const wid = Number(widStr);
      const cat = WEAPON_CATALOG[wid] || {};
      const img = await loadWebp(wInfo.file);
      this.weaponRegistry[wid] = {
        id: wid,
        img,
        isRealWebp: true,
        name: wInfo.name || cat.name || `武器${wid}`,
        skillName: wInfo.skill_name || cat.skillName || "强力一击",
        motion: wInfo.motion || cat.motion || "swing",
        hitStyle: cat.hitStyle || "gold",
        gripX: wInfo.gripX,
        gripY: wInfo.gripY,
        scale: wInfo.scale,
        flipX: Boolean(wInfo.flipX),
        idleAngle: wInfo.idleAngle ?? 0.04,
        handAttach: wInfo.handAttach || "front",
      };
    }

    // 3. 为其余尚未出 PNG 的武器生成同画风矢量占位贴图（零外链开销）
    for (const [widStr, cat] of Object.entries(WEAPON_CATALOG)) {
      const wid = Number(widStr);
      if (this.weaponRegistry[wid]) continue;
      const fb = buildFallbackWeaponCanvas(wid);
      this.weaponRegistry[wid] = {
        id: wid,
        img: fb.canvas,
        isRealWebp: false,
        name: cat.name,
        skillName: cat.skillName,
        motion: cat.motion,
        hitStyle: cat.hitStyle,
        gripX: fb.gripX,
        gripY: fb.gripY,
        scale: fb.scale,
        flipX: false,
        idleAngle: 0.04,
        handAttach: "front",
      };
    }

    this.loadedWebpCount = webpCount;
    this.loadedWebpBytes = totalBytes;
    this.emitTelemetry();

    let last = performance.now();
    const loop = (now) => {
      const rawDt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.update(rawDt);
      this.render();
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  emitTelemetry() {
    if (this.onTelemetry) {
      this.onTelemetry({
        webpCount: this.loadedWebpCount,
        kb: (this.loadedWebpBytes / 1024).toFixed(1),
        fps: this.fps,
      });
    }
  }

  setSpeed(mult) {
    this.speed = mult;
  }

  flushWaiters() {
    const waiters = this.activeWaiters.splice(0);
    for (const w of waiters) w.resolve(false);
  }

  stop() {
    this.seqToken++;
    this.skipRequested = false;
    this.flushWaiters();
    this.hud.clearKO();
  }

  destroy() {
    this.stop();
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  // 待机态：两位企鹅站在武馆擂台呼吸眨眼，支持点击打招呼互动
  enterStandby({
    leftVariant = "char_penguin_red",
    rightVariant = "char_penguin_blue",
    leftWeaponId = 1006,
    rightWeaponId = 1008,
  } = {}) {
    this.stop();
    this.currentReplay = null;
    this.vfx.clear();

    const makeIdle = (sidePos, variant, weaponId, name) => {
      const f = new PenguinFighter({
        id: `standby_${sidePos}`,
        sideIndex: sidePos === "left" ? 1 : 2,
        name,
        level: 1,
        side: sidePos,
        homeX: sidePos === "left" ? LEFT_HOME_X : RIGHT_HOME_X,
        groundY: GROUND_Y,
        maxHp: 100,
        weaponId,
        bodyImg: this.charImages[variant] || this.charImages.char_penguin_red,
        weaponRegistry: this.weaponRegistry,
      });
      f.reset(true);
      return f;
    };

    this.left = makeIdle("left", leftVariant, leftWeaponId, "红巾企鹅");
    this.right = makeIdle("right", rightVariant, rightWeaponId, "蓝巾企鹅");
    this.sideMap[1] = this.left;
    this.sideMap[2] = this.right;
  }

  async greetSide(sidePos) {
    if (this.currentReplay) return;
    const f = sidePos === "left" ? this.left : this.right;
    if (!f || f.jumpY > 0) return;
    const token = this.seqToken;
    audio.jump();
    f.expr = "happy";
    this.vfx.addDust(f.x, GROUND_Y, sidePos === "left" ? -1 : 1, 4, 0.85);
    await this.tween(0.42, token, (t) => {
      f.jumpY = Math.sin(t * Math.PI) * 76;
      f.frontArmAngle = Math.sin(t * Math.PI) * 0.72;
      f.rot = Math.sin(t * Math.PI * 2) * 0.1;
    });
    if (token === this.seqToken) {
      f.jumpY = 0;
      f.frontArmAngle = 0;
      f.rot = 0;
      f.expr = "normal";
    }
  }

  setBannerText(text, roundNum = null) {
    this.hud.setBanner(text, roundNum);
    if (this.onRoundChange) this.onRoundChange(this.hud.roundNum, text);
  }

  emitHp() {
    if (this.onHpChange && this.sideMap[1] && this.sideMap[2]) {
      this.onHpChange(
        this.sideMap[1].hp,
        this.sideMap[1].maxHp,
        this.sideMap[2].hp,
        this.sideMap[2].maxHp
      );
    }
  }

  skip() {
    if (!this.currentReplay) return;
    this.skipRequested = true;
    this.seqToken++;
    this.flushWaiters();
    this.vfx.clear();

    const replay = this.currentReplay;
    const events = replay.events || [];
    const lastEv = events[events.length - 1];
    const f1 = this.sideMap[1];
    const f2 = this.sideMap[2];
    if (f1 && f2) {
      f1.reset(false);
      f2.reset(false);
      if (lastEv) {
        f1.setHpAuthoritative(lastEv.attacker_hp_after, false);
        f2.setHpAuthoritative(lastEv.defender_hp_after, false);
        this.setBannerText("战斗结算", lastEv.round);
      }
      f1.hpLag = f1.hp;
      f2.hpLag = f2.hp;
      this.emitHp();
      this.applyFinalBanner(replay);
    }
  }

  wait(sec, token) {
    return new Promise((resolve) => {
      if (token !== this.seqToken || this.skipRequested) return resolve(false);
      this.activeWaiters.push({ rem: sec, token, resolve });
    });
  }

  tween(dur, token, onStep) {
    return new Promise((resolve) => {
      if (token !== this.seqToken || this.skipRequested) return resolve(false);
      if (dur <= 0) {
        onStep(1);
        return resolve(true);
      }
      this.activeWaiters.push({ rem: dur, dur, elapsed: 0, token, onStep, resolve });
    });
  }

  triggerHitstop(sec, shakeMag = 14, zoom = 1.035) {
    this.hitstop = Math.max(this.hitstop, sec);
    this.shakeTime = Math.max(this.shakeTime, 0.24);
    this.shakeMag = Math.max(this.shakeMag, shakeMag);
    this.cameraZoom = Math.max(this.cameraZoom, zoom);
  }

  // ==================== 通用步态移动原语（绝不闪现） ====================
  async runTo(fighter, targetX, token, {
    speedPx = 600,
    strideFreq = 22,
    lean = -0.17,
    skew = 0.08,
    dustDir = 1,
    afterimage = false,
  } = {}) {
    const startX = fighter.x;
    const dist = Math.abs(targetX - startX);
    if (dist < 10) return true;
    const dur = Math.max(0.24, dist / speedPx);
    let lastStepIdx = -1;
    let tick = 0;

    fighter.runWeight = 1;
    const ok = await this.tween(dur, token, (t) => {
      const progress = t < 0.1 ? (t * t) / 0.2 : 0.05 + ((t - 0.1) / 0.9) * 0.95;
      fighter.x = lerp(startX, targetX, progress);
      fighter.runPhase = t * dur * strideFreq;
      fighter.rot = lean;
      fighter.skewX = skew * Math.min(1, t * 5);
      const stepIdx = Math.floor(fighter.runPhase / Math.PI);
      if (stepIdx !== lastStepIdx) {
        lastStepIdx = stepIdx;
        audio.step(stepIdx % 2 === 1);
        this.vfx.addDust(fighter.x + dustDir * 24, GROUND_Y + 2, dustDir, 2, 0.78);
      }
      tick++;
      if (afterimage && t > 0.3 && tick % 6 === 0) {
        this.vfx.addAfterimage(fighter.snapshotDrawer());
      }
    });
    fighter.runWeight = 0;
    fighter.skewX = 0;
    return ok;
  }

  async hopHome(fighter, token) {
    if (Math.abs(fighter.x - fighter.homeX) < 12) {
      fighter.x = fighter.homeX;
      fighter.jumpY = 0;
      fighter.rot = 0;
      fighter.frontArmAngle = 0;
      fighter.backArmAngle = 0;
      fighter.weaponLayer = null;
      fighter.weaponOffsetX = 0;
      fighter.weaponOffsetY = 0;
      fighter.weaponTrail = 0;
      fighter.syncWeaponIdleAngle();
      return true;
    }
    const dir = fighter.side === "right" ? -1 : 1;
    const startX = fighter.x;
    const midX = lerp(startX, fighter.homeX, 0.52);
    const startArm = fighter.frontArmAngle;
    const startWpn = fighter.weaponAngle;
    const wDef = fighter.weaponId ? this.weaponRegistry[fighter.weaponId] : null;
    const targetWpn = wDef ? wDef.idleAngle : 0;

    if (
      !(await this.tween(0.28, token, (t) => {
        fighter.x = lerp(startX, midX, t);
        fighter.jumpY = Math.sin(t * Math.PI) * 68;
        fighter.rot = Math.sin(t * Math.PI) * 0.14;
        fighter.frontArmAngle = lerp(startArm, 0, t);
        fighter.backArmAngle = lerp(fighter.backArmAngle, 0, t);
        fighter.weaponAngle = lerp(startWpn, targetWpn, t);
        fighter.weaponOffsetX = 0;
        fighter.weaponOffsetY = 0;
      }))
    ) {
      return false;
    }
    audio.step(false);
    this.vfx.addDust(fighter.x, GROUND_Y, dir, 3, 0.72);
    if (
      !(await this.tween(0.26, token, (t) => {
        fighter.x = lerp(midX, fighter.homeX, easeOutCubic(t));
        fighter.jumpY = Math.sin(t * Math.PI) * 52;
        fighter.rot = Math.sin(t * Math.PI) * 0.1;
      }))
    ) {
      return false;
    }
    fighter.x = fighter.homeX;
    fighter.jumpY = 0;
    fighter.rot = 0;
    fighter.weaponLayer = null;
    fighter.weaponTrail = 0;
    fighter.expr = fighter.knockedOut ? "ko" : "normal";
    return true;
  }

  async ensureWeapon(fighter, weaponId, token) {
    if (!weaponId || !this.weaponRegistry[weaponId]) return true;
    if (fighter.weaponId === weaponId && !fighter.weaponHidden) return true;
    audio.swap();
    const wp = fighter.getWeaponWorldPos();
    this.vfx.addWeaponSwapGlow(wp.x, wp.y);
    if (fighter.weaponId && !fighter.weaponHidden) {
      if (!(await this.tween(0.16, token, (t) => { fighter.weaponScale = lerp(1, 0.15, t); }))) return false;
    }
    fighter.setWeapon(weaponId);
    fighter.weaponLayer = "front";
    if (!(await this.tween(0.18, token, (t) => { fighter.weaponScale = easeOutBack(t); }))) return false;
    fighter.weaponScale = 1;
    return true;
  }

  // ==================== 统一命中 / 闪避 / 状态结算 ====================
  async resolveStrikeImpact(attacker, defender, ev, {
    hitStyle = "gold",
    heavy = false,
    token,
    comboCount = 1,
  }) {
    const dir = attacker.side === "right" ? -1 : 1;
    const flags = ev.flags || 0;
    const isMiss = (flags & FLAG.MISS) !== 0;
    const isCrit = (flags & FLAG.CRIT) !== 0;
    const isStun = (flags & FLAG.STUN) !== 0;
    const isPoison = (flags & FLAG.POISON) !== 0;
    const isAntiHeal = (flags & FLAG.ANTI_HEAL) !== 0;
    const grantsShield = (flags & FLAG.SHIELD) !== 0;
    const consumed = (flags & FLAG.WEAPON_CONSUMED) !== 0;

    if (isMiss) {
      audio.dodge();
      this.vfx.addDamagePopup(defender.x, defender.y - 165, 0, { label: "闪避!", style: "dodge" });
      this.vfx.addAfterimage(defender.snapshotDrawer());
      const base = defender.x;
      await this.tween(0.26, token, (t) => {
        const s = Math.sin(t * Math.PI);
        defender.x = base + dir * s * 64;
        defender.rot = -s * 0.22;
        defender.jumpY = s * 28;
      });
      defender.x = defender.homeX;
      defender.rot = 0;
      defender.jumpY = 0;
      if (consumed) attacker.weaponHidden = true;
      return true;
    }

    // 真实命中
    if (defender.shielded) {
      defender.shielded = false;
      audio.shieldBreak();
      this.vfx.addShieldBreak(defender.x, defender.y - 96);
    }

    this.triggerHitstop(heavy || isCrit ? 0.088 : 0.068, heavy || isCrit ? 22 : 14, heavy || isCrit ? 1.048 : 1.028);
    if (comboCount >= 2) {
      this.vfx.triggerCombo(comboCount, defender.side);
    }

    this.vfx.addImpactBurst(defender.x, defender.y - 88, hitStyle, heavy || isCrit ? 1.32 : 1.08);
    this.vfx.addDust(defender.x, GROUND_Y, dir, heavy ? 7 : 4, heavy ? 1.3 : 0.95);
    if (heavy) this.arena.addGroundCrack(defender.x, GROUND_Y + 6, 1.15);

    this.vfx.addDamagePopup(defender.x - dir * 10, defender.y - 170, ev.damage, { crit: isCrit });
    if (isCrit) {
      this.vfx.addDamagePopup(defender.x - dir * 10, defender.y - 222, 0, { label: "暴击!", style: "callout" });
    }

    // 同步权威血量
    const f1 = this.sideMap[1];
    const f2 = this.sideMap[2];
    f1.setHpAuthoritative(ev.attacker_hp_after, f1 === defender);
    f2.setHpAuthoritative(ev.defender_hp_after, f2 === defender);
    this.emitHp();

    // 施加状态标记与气泡
    if (isStun) {
      defender.stunned = true;
      this.vfx.addDamagePopup(defender.x, defender.y - 210, 0, { label: "眩晕!", style: "callout" });
    }
    if (isPoison) {
      defender.poisoned = true;
      this.vfx.addDamagePopup(defender.x, defender.y - 210, 0, { label: "中毒!", style: "poison" });
    }
    if (isAntiHeal) {
      defender.antiHeal = true;
      this.vfx.addDamagePopup(defender.x, defender.y - 210, 0, { label: "禁疗!", style: "callout" });
    }
    if (grantsShield) {
      attacker.shielded = true;
      audio.shieldUp();
      this.vfx.addDamagePopup(attacker.x, attacker.y - 190, 0, { label: "🛡 护盾!", style: "dodge" });
    }
    if (ev.heal > 0) {
      this.vfx.addHealBurst(attacker.x, attacker.y, ev.heal);
    }
    if (consumed) attacker.weaponHidden = true;

    attacker.expr = "blink";
    defender.expr = "hurt";

    // 受击击飞与弹地动画
    const peakH = heavy ? 132 : isCrit ? 96 : 42;
    const knockDist = heavy ? 38 : 24;
    const dStart = defender.x;
    defender.scaleX = heavy ? 1.42 : 0.84;
    defender.scaleY = heavy ? 0.54 : 1.18;

    await this.tween(heavy ? 0.18 : 0.14, token, (t) => {
      defender.scaleX = lerp(defender.scaleX, 0.9, t);
      defender.scaleY = lerp(defender.scaleY, 1.12, t);
      defender.jumpY = lerp(0, peakH, easeOutCubic(t));
      defender.x = lerp(dStart, defender.homeX + dir * knockDist, t);
      defender.rot = lerp(0.05, heavy ? -0.58 : -0.26, t);
    });
    if (token !== this.seqToken) return false;

    attacker.expr = "normal";
    await this.tween(heavy ? 0.32 : 0.2, token, (t) => {
      const fall = heavy
        ? (t < 0.68 ? Math.pow(1 - t / 0.68, 2) * peakH : Math.sin(((t - 0.68) / 0.32) * Math.PI) * 28)
        : Math.pow(1 - t, 2) * peakH;
      defender.jumpY = Math.max(0, fall);
      defender.x = lerp(defender.homeX + dir * knockDist, defender.homeX, t);
      defender.rot = lerp(heavy ? -0.58 : -0.26, 0, easeOutCubic(t));
    });
    if (token !== this.seqToken) return false;

    if (heavy) {
      audio.bounce();
      this.vfx.addDust(defender.x, GROUND_Y, -dir, 4, 0.9);
    }
    defender.jumpY = 0;
    defender.x = defender.homeX;
    defender.scaleX = 1;
    defender.scaleY = 1;
    defender.rot = 0;
    defender.expr = defender.knockedOut ? "ko" : defender.stunned ? "dizzy" : "normal";
    return true;
  }

  // ==================== 4 套可复用武器动作模板 ====================

  // 模板 1：slam（助跑 + 腾空高举 + 前景弧光砸地）
  async motionSlam(attacker, defender, ev, wDef, token, { chained = false, comboCount = 1 } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    const contactX = defender.homeX - dir * 172;
    const takeoffX = chained ? attacker.x : lerp(attacker.homeX, contactX, 0.52);

    if (!chained) {
      attacker.weaponLayer = "back";
      attacker.frontArmAngle = 0.25;
      attacker.backArmAngle = 0.05;
      attacker.weaponAngle = 2.15;
      if (!(await this.runTo(attacker, takeoffX, token, { speedPx: 560, strideFreq: 21, lean: -0.15, dustDir: -dir }))) {
        return false;
      }
    }

    audio.jump();
    this.vfx.addDust(attacker.x, GROUND_Y, -dir, 5, 1.05);
    const jStart = attacker.x;
    attacker.weaponLayer = "back";
    await this.tween(0.38, token, (t) => {
      attacker.x = lerp(jStart, contactX, easeOutCubic(t));
      attacker.jumpY = Math.sin(t * Math.PI) * 165;
      attacker.rot = lerp(-0.14, -0.24, t);
      attacker.backArmAngle = lerp(0.05, -1.05, easeOutCubic(t));
      attacker.frontArmAngle = lerp(0.25, 0.72, t);
      attacker.weaponAngle = lerp(2.15, 1.9, t);
    });
    if (token !== this.seqToken) return false;

    audio.whooshHeavy();
    attacker.weaponLayer = "front";
    await this.tween(0.13, token, (t) => {
      const e = easeInCubic(t);
      attacker.jumpY = lerp(24, 0, e);
      attacker.rot = lerp(-0.24, -0.05, e);
      attacker.frontArmAngle = lerp(1.15, 0.36, e);
      attacker.backArmAngle = lerp(-1.05, 0, e);
      attacker.weaponAngle = lerp(-0.25, -1.12, e);
      attacker.scaleX = lerp(1, 1.16, e);
      attacker.scaleY = lerp(1, 0.86, e);
    });
    if (token !== this.seqToken) return false;

    if ((ev.flags & FLAG.MISS) === 0) audio.hammerSlam();
    const isCyan = wDef.hitStyle === "cyan";
    this.vfx.addSlashArc({
      x: (attacker.x + defender.x) * 0.5 + dir * 20,
      y: GROUND_Y - 68,
      rx: 245,
      ry: 215,
      startAngle: dir < 0 ? -Math.PI * 0.08 : -Math.PI * 0.92,
      endAngle: dir < 0 ? -Math.PI * 0.98 : -Math.PI * 0.02,
      thickness: 52,
      outerColor: isCyan ? "#1eb8f5" : "#ff7e17",
      midColor: isCyan ? "#9ef0ff" : "#ffe14d",
      coreColor: "#ffffff",
      life: 0.28,
    });

    attacker.scaleX = 1;
    attacker.scaleY = 1;
    return this.resolveStrikeImpact(attacker, defender, ev, {
      hitStyle: wDef.hitStyle,
      heavy: true,
      token,
      comboCount,
    });
  }

  // 模板 2：slash（拖刀奔跑冲刺 + 冰青横斩 / 连击自动变上挑二连斩！）
  async motionSlash(attacker, defender, ev, wDef, token, { chained = false, comboCount = 1 } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    const slashX = defender.homeX - dir * 158;
    const isUppercut = chained && comboCount >= 2;

    if (!chained) {
      attacker.weaponLayer = "back";
      await this.tween(0.18, token, (t) => {
        attacker.frontArmAngle = lerp(0, 0.42, t);
        attacker.backArmAngle = lerp(0, 0.12, t);
        attacker.weaponAngle = lerp(0.15, 2.38, t);
      });
      if (token !== this.seqToken) return false;
      attacker.weaponTrail = 0.85;
      if (
        !(await this.runTo(attacker, slashX, token, {
          speedPx: 630,
          strideFreq: 24,
          lean: -0.2,
          skew: 0.12,
          dustDir: -dir,
          afterimage: true,
        }))
      ) {
        return false;
      }
    } else {
      // 上挑前短暂下沉蓄力
      await this.tween(0.12, token, (t) => {
        attacker.weaponAngle = lerp(-1.25, -1.72, t);
        attacker.scaleX = lerp(1, 1.12, t);
        attacker.scaleY = lerp(1, 0.88, t);
      });
      if (token !== this.seqToken) return false;
    }

    attacker.weaponLayer = "front";
    attacker.weaponTrail = 0;
    attacker.scaleX = 1;
    attacker.scaleY = 1;
    attacker.rot = isUppercut ? 0.08 : -0.06;

    if (!isUppercut) {
      if ((ev.flags & FLAG.MISS) === 0) audio.slash(false);
      attacker.frontArmAngle = 0.48;
      attacker.backArmAngle = 0;
      attacker.weaponAngle = -1.25;
      this.vfx.addSlashArc({
        x: defender.x - dir * 20,
        y: defender.y - 76,
        rx: 255,
        ry: 72,
        startAngle: dir < 0 ? -0.35 : Math.PI - 0.5,
        endAngle: dir < 0 ? Math.PI + 0.25 : -0.35,
        thickness: 44,
        outerColor: "#1eb8f5",
        midColor: "#9ef0ff",
        coreColor: "#ffffff",
        rotation: dir * -0.06,
        life: 0.24,
      });
    } else {
      if ((ev.flags & FLAG.MISS) === 0) audio.slash(true);
      attacker.frontArmAngle = 1.08;
      attacker.weaponAngle = -0.32;
      attacker.jumpY = 26;
      this.vfx.addSlashArc({
        x: defender.x - dir * 10,
        y: defender.y - 98,
        rx: 175,
        ry: 168,
        startAngle: dir < 0 ? Math.PI * 0.42 : Math.PI * 0.58,
        endAngle: dir < 0 ? Math.PI * 1.48 : -Math.PI * 0.48,
        thickness: 48,
        outerColor: "#1eb8f5",
        midColor: "#fff082",
        coreColor: "#ffffff",
        life: 0.28,
      });
    }

    const ok = await this.resolveStrikeImpact(attacker, defender, ev, {
      hitStyle: wDef.hitStyle || "cyan",
      heavy: isUppercut,
      token,
      comboCount,
    });
    attacker.jumpY = 0;
    attacker.rot = 0;
    return ok;
  }

  // 模板 3：throw（远程蓄力抛射 + 武器高速自转抛物线飞行！）
  async motionThrow(attacker, defender, ev, wDef, token, { comboCount = 1, isFrenzy = false } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    attacker.weaponLayer = "front";
    await this.tween(0.18, token, (t) => {
      attacker.rot = lerp(0, 0.2, t);
      attacker.frontArmAngle = lerp(0, 1.15, t);
      attacker.weaponAngle = lerp(0.05, 0.75, t);
      attacker.scaleX = lerp(1, 1.12, t);
      attacker.scaleY = lerp(1, 0.9, t);
    });
    if (token !== this.seqToken) return false;

    // 脱手抛射！
    audio.throwSpin();
    const startPos = attacker.getWeaponWorldPos();
    const isMiss = (ev.flags & FLAG.MISS) !== 0;
    const targetX = isMiss ? defender.x + dir * 210 : defender.x;
    const targetY = isMiss ? defender.y - 165 : defender.y - 95;
    const flyDur = isFrenzy ? 0.34 : 0.36;

    attacker.weaponHidden = true;
    attacker.rot = -0.14;
    attacker.frontArmAngle = 0.28;
    attacker.scaleX = 0.94;
    attacker.scaleY = 1.08;

    this.vfx.addFlyingWeapon({
      img: wDef.img,
      x0: startPos.x,
      y0: startPos.y,
      x1: targetX,
      y1: targetY,
      arcH: isFrenzy ? 115 : 95,
      dur: flyDur,
      scale: wDef.scale * (isFrenzy ? 1.15 : 0.95),
      rotSpeed: dir * (isFrenzy ? 28 : 22),
      glow: isFrenzy ? "#ff6c1a" : wDef.hitStyle === "poison" ? "#7be85c" : "#ffe152",
    });

    await this.tween(flyDur, token, (t) => {
      attacker.rot = lerp(-0.14, 0, t);
      attacker.scaleX = lerp(0.94, 1, t);
      attacker.scaleY = lerp(1.08, 1, t);
    });
    if (token !== this.seqToken) return false;

    if (!isMiss) {
      if (isFrenzy) audio.hammerSlam();
      else if (wDef.hitStyle === "poison") audio.poison();
      else audio.punch();
      // 击中后武器弹飞消失
      this.vfx.addFlyingWeapon({
        img: wDef.img,
        x0: defender.x,
        y0: defender.y - 95,
        x1: defender.x - dir * 130,
        y1: defender.y - 240,
        arcH: 70,
        dur: 0.36,
        scale: wDef.scale * 0.85,
        rotSpeed: -dir * 24,
        glow: "#ffffff",
        fadeOut: true,
      });
    }

    const ok = await this.resolveStrikeImpact(attacker, defender, ev, {
      hitStyle: isFrenzy ? "red" : wDef.hitStyle,
      heavy: isFrenzy,
      token,
      comboCount,
    });
    attacker.frontArmAngle = 0;
    if ((ev.flags & FLAG.WEAPON_CONSUMED) === 0 && !isFrenzy) {
      attacker.weaponHidden = false;
    }
    return ok;
  }

  // 模板 4：swing（奔跑贴身 + 迅猛平拍/重敲/勾拉）
  async motionSwing(attacker, defender, ev, wDef, token, { chained = false, comboCount = 1 } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    const hitX = defender.homeX - dir * 155;

    if (!chained) {
      attacker.weaponLayer = "front";
      if (
        !(await this.runTo(attacker, hitX, token, {
          speedPx: 610,
          strideFreq: 23,
          lean: -0.16,
          dustDir: -dir,
        }))
      ) {
        return false;
      }
    }

    attacker.weaponLayer = "front";
    await this.tween(0.11, token, (t) => {
      attacker.frontArmAngle = lerp(0.1, 0.95, t);
      attacker.weaponAngle = lerp(0.05, 0.35, t);
    });
    if (token !== this.seqToken) return false;

    await this.tween(0.09, token, (t) => {
      attacker.frontArmAngle = lerp(0.95, 0.25, easeInCubic(t));
      attacker.weaponAngle = lerp(0.35, -1.05, easeInCubic(t));
      attacker.rot = lerp(0.05, -0.1, t);
    });
    if (token !== this.seqToken) return false;

    if ((ev.flags & FLAG.MISS) === 0) audio.punch();
    this.vfx.addSlashArc({
      x: defender.x - dir * 24,
      y: defender.y - 88,
      rx: 170,
      ry: 105,
      startAngle: dir < 0 ? -Math.PI * 0.25 : -Math.PI * 0.75,
      endAngle: dir < 0 ? -Math.PI * 1.1 : Math.PI * 0.1,
      thickness: 36,
      outerColor: "#ff9929",
      midColor: "#ffe96b",
      coreColor: "#ffffff",
      life: 0.22,
    });

    const ok = await this.resolveStrikeImpact(attacker, defender, ev, {
      hitStyle: wDef.hitStyle || "gold",
      heavy: false,
      token,
      comboCount,
    });
    attacker.rot = 0;
    return ok;
  }

  // ==================== 徒手 / 技能 / 特殊事件演出 ====================
  async motionFist(attacker, defender, ev, token, { chained = false, comboCount = 1, rapid = false } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    const hitX = defender.homeX - dir * 136;
    const prevHidden = attacker.weaponHidden;
    attacker.weaponHidden = true;

    if (!chained) {
      if (
        !(await this.runTo(attacker, hitX, token, {
          speedPx: rapid ? 720 : 620,
          strideFreq: 25,
          lean: -0.18,
          dustDir: -dir,
          afterimage: rapid,
        }))
      ) {
        return false;
      }
    }

    const alt = comboCount % 2 === 0;
    await this.tween(rapid ? 0.08 : 0.12, token, (t) => {
      if (alt) attacker.backArmAngle = lerp(0, -1.2, t);
      else attacker.frontArmAngle = lerp(0, 0.72, t);
      attacker.rot = lerp(0, -0.14, t);
      attacker.scaleX = lerp(1, 1.14, t);
      attacker.scaleY = lerp(1, 0.9, t);
    });
    if (token !== this.seqToken) return false;

    if ((ev.flags & FLAG.MISS) === 0) audio.punch();
    const ok = await this.resolveStrikeImpact(attacker, defender, ev, {
      hitStyle: rapid ? "cyan" : "red",
      heavy: (ev.flags & FLAG.CRIT) !== 0,
      token,
      comboCount,
    });

    attacker.frontArmAngle = 0;
    attacker.backArmAngle = 0;
    attacker.rot = 0;
    attacker.scaleX = 1;
    attacker.scaleY = 1;
    attacker.weaponHidden = prevHidden;
    return ok;
  }

  async motionSkill(attacker, defender, ev, token, { chained = false, comboCount = 1 } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    const sid = ev.ref_id;

    if (sid === 2002) {
      // 旋风连拳：连段贴身拳风
      return this.motionFist(attacker, defender, ev, token, { chained, comboCount, rapid: true });
    }

    if (sid === 2001) {
      // 泰山压顶：冲天大跳重磅坐压！
      const prevHidden = attacker.weaponHidden;
      attacker.weaponHidden = true;
      const takeX = lerp(attacker.homeX, defender.homeX, 0.45);
      if (!(await this.runTo(attacker, takeX, token, { speedPx: 580, dustDir: -dir }))) return false;
      audio.jump();
      this.vfx.addDust(attacker.x, GROUND_Y, -dir, 6, 1.2);
      const sX = attacker.x;
      await this.tween(0.46, token, (t) => {
        attacker.x = lerp(sX, defender.homeX, easeOutCubic(t));
        attacker.jumpY = Math.sin(t * Math.PI) * 255;
        attacker.rot = t * Math.PI * 2;
        attacker.scaleX = 1.12;
        attacker.scaleY = 0.92;
      });
      if (token !== this.seqToken) return false;
      attacker.rot = 0;
      attacker.jumpY = 0;
      audio.hammerSlam();
      const ok = await this.resolveStrikeImpact(attacker, defender, ev, {
        hitStyle: "gold",
        heavy: true,
        token,
        comboCount,
      });
      attacker.weaponHidden = prevHidden;
      return ok;
    }

    if (sid === 2004) {
      // 顺手牵羊：贴身一击并偷走对手兵器
      return this.motionSteal(attacker, defender, ev, token, { chained });
    }

    // 2010 疯狂炫饭 / 其他主动技：疾冲猛扑 + 吸血光柱
    const hitX = defender.homeX - dir * 138;
    if (!chained) {
      if (!(await this.runTo(attacker, hitX, token, { speedPx: 660, strideFreq: 25, lean: -0.2, dustDir: -dir, afterimage: true }))) {
        return false;
      }
    }
    audio.punch();
    return this.resolveStrikeImpact(attacker, defender, ev, {
      hitStyle: "red",
      heavy: false,
      token,
      comboCount,
    });
  }

  async motionDisarm(attacker, defender, ev, token) {
    const dir = attacker.side === "right" ? -1 : 1;
    const lostId = ev.extra_ref_id || defender.weaponId || 1006;
    const wDef = this.weaponRegistry[lostId] || this.weaponRegistry[1006];
    audio.disarm();
    this.vfx.addDamagePopup(defender.x, defender.y - 195, 0, {
      label: `缴械【${wDef.name}】!`,
      style: "callout",
    });
    const wp = defender.getWeaponWorldPos();
    defender.weaponHidden = true;
    this.vfx.addFlyingWeapon({
      img: wDef.img,
      x0: wp.x,
      y0: wp.y,
      x1: defender.x + dir * 180,
      y1: -120,
      arcH: 140,
      dur: 0.56,
      scale: wDef.scale,
      rotSpeed: dir * 26,
      glow: "#ffcf4d",
      fadeOut: true,
    });
    await this.wait(0.45, token);
    return true;
  }

  async motionSteal(attacker, defender, ev, token, { chained = false } = {}) {
    const dir = attacker.side === "right" ? -1 : 1;
    const stolenId = ev.extra_ref_id || 1008;
    const wDef = this.weaponRegistry[stolenId] || this.weaponRegistry[1008];
    const hitX = defender.homeX - dir * 148;

    if (!chained && Math.abs(attacker.x - hitX) > 30) {
      if (ev.ref_id && this.weaponRegistry[ev.ref_id]) {
        await this.ensureWeapon(attacker, ev.ref_id, token);
      }
      if (!(await this.runTo(attacker, hitX, token, { speedPx: 640, strideFreq: 24, dustDir: -dir }))) return false;
    }

    audio.steal();
    this.vfx.addDamagePopup(defender.x, defender.y - 205, 0, {
      label: `夺走【${wDef.name}】!`,
      style: "callout",
    });

    if (ev.damage > 0) {
      await this.resolveStrikeImpact(attacker, defender, ev, { hitStyle: "gold", heavy: false, token });
    }
    const from = defender.getWeaponWorldPos();
    const to = attacker.getWeaponWorldPos();
    defender.weaponHidden = true;
    this.vfx.addFlyingWeapon({
      img: wDef.img,
      x0: from.x,
      y0: from.y,
      x1: to.x,
      y1: to.y,
      arcH: 130,
      dur: 0.42,
      scale: wDef.scale,
      rotSpeed: -dir * 18,
      glow: "#ffe466",
    });
    if (!(await this.wait(0.42, token))) return false;
    attacker.setWeapon(stolenId);
    this.vfx.addWeaponSwapGlow(to.x, to.y);
    return true;
  }

  async motionFeignDeath(actor, ev, token) {
    this.hud.setBanner("现场躺平 · 免死回血", ev.round);
    this.vfx.addDamagePopup(actor.x, actor.y - 205, 0, { label: "现场躺平!", style: "callout" });
    actor.expr = "dizzy";
    await this.tween(0.26, token, (t) => {
      actor.rot = lerp(0, 0.72, easeOutCubic(t));
      actor.scaleX = lerp(1, 1.24, t);
      actor.scaleY = lerp(1, 0.74, t);
    });
    if (token !== this.seqToken) return false;
    audio.revive();
    const f1 = this.sideMap[1];
    const f2 = this.sideMap[2];
    f1.setHpAuthoritative(ev.attacker_hp_after, false);
    f2.setHpAuthoritative(ev.defender_hp_after, false);
    this.vfx.addHealBurst(actor.x, actor.y, ev.heal);
    actor.knockedOut = false;
    actor.stunned = false;
    actor.expr = "happy";
    await this.tween(0.32, token, (t) => {
      actor.rot = lerp(0.72, 0, easeOutBack(t));
      actor.scaleX = lerp(1.24, 1, t);
      actor.scaleY = lerp(0.74, 1, t);
      actor.jumpY = Math.sin(t * Math.PI) * 58;
    });
    if (token !== this.seqToken) return false;
    actor.jumpY = 0;
    actor.expr = "normal";
    return true;
  }

  async motionDotTick(actor, ev, token) {
    audio.poison();
    this.vfx.addImpactBurst(actor.x, actor.y - 102, "poison", 0.95);
    this.vfx.addDamagePopup(actor.x, actor.y - 172, ev.damage, { style: "poison" });
    const f1 = this.sideMap[1];
    const f2 = this.sideMap[2];
    f1.setHpAuthoritative(ev.attacker_hp_after, f1 === actor);
    f2.setHpAuthoritative(ev.defender_hp_after, f2 === actor);
    actor.expr = "hurt";
    await this.tween(0.24, token, (t) => {
      actor.scaleX = 1 + Math.sin(t * Math.PI * 2) * 0.1;
      actor.scaleY = 1 - Math.sin(t * Math.PI * 2) * 0.1;
    });
    actor.scaleX = 1;
    actor.scaleY = 1;
    actor.expr = actor.knockedOut ? "ko" : "normal";
    return true;
  }

  async motionSelfHurt(actor, ev, token) {
    audio.selfBonk();
    actor.bumpTimer = 2.2;
    actor.expr = "dizzy";
    this.vfx.addImpactBurst(actor.x, actor.y - 178, "red", 0.9);
    this.vfx.addDamagePopup(actor.x, actor.y - 210, 0, { label: "砸到自己!", style: "callout" });
    this.vfx.addDamagePopup(actor.x, actor.y - 165, ev.damage, { crit: false });
    const f1 = this.sideMap[1];
    const f2 = this.sideMap[2];
    f1.setHpAuthoritative(ev.attacker_hp_after, f1 === actor);
    f2.setHpAuthoritative(ev.defender_hp_after, f2 === actor);
    await this.tween(0.34, token, (t) => {
      actor.scaleX = 1 + Math.sin(t * Math.PI) * 0.22;
      actor.scaleY = 1 - Math.sin(t * Math.PI) * 0.22;
    });
    actor.scaleX = 1;
    actor.scaleY = 1;
    actor.expr = actor.knockedOut ? "ko" : "normal";
    return true;
  }

  async motionStunSkip(actor, ev, token) {
    this.hud.setBanner("眩晕跳过", ev.round);
    audio.stunSkip();
    actor.expr = "dizzy";
    this.vfx.addDamagePopup(actor.x, actor.y - 195, 0, { label: "眩晕跳过!", style: "callout" });
    await this.tween(0.45, token, (t) => {
      actor.rot = Math.sin(t * Math.PI * 4) * 0.14;
    });
    actor.rot = 0;
    actor.stunned = false;
    actor.expr = "normal";
    return true;
  }

  // ==================== 公共主入口：直接播放标准 BattleReplay ====================
  async playReplay(replay, {
    attackerVariant = "char_penguin_red",
    defenderVariant = "char_penguin_blue",
    attackerOnLeft = false,
    onEvent = null,
    onHpChange = null,
    onRoundChange = null,
    onComplete = null,
  } = {}) {
    this.stop();
    const token = this.seqToken;
    this.currentReplay = replay;
    this.onHpChange = onHpChange;
    this.onRoundChange = onRoundChange;
    this.vfx.clear();

    const makeFighter = (spec, sideIndex, sidePos, variant) => {
      const f = new PenguinFighter({
        id: `side_${sideIndex}`,
        sideIndex,
        name: spec.name || (sideIndex === 1 ? "红巾企鹅" : "蓝巾企鹅"),
        level: spec.level || 1,
        side: sidePos,
        homeX: sidePos === "left" ? LEFT_HOME_X : RIGHT_HOME_X,
        groundY: GROUND_Y,
        maxHp: spec.hp_max || 360,
        weaponId: (spec.weapon_ids && spec.weapon_ids[0]) || 1006,
        bodyImg: this.charImages[variant] || this.charImages.char_penguin_red,
        weaponRegistry: this.weaponRegistry,
      });
      f.reset(true);
      return f;
    };

    const f1 = makeFighter(replay.attacker, 1, attackerOnLeft ? "left" : "right", attackerVariant);
    const f2 = makeFighter(replay.defender, 2, attackerOnLeft ? "right" : "left", defenderVariant);
    this.sideMap[1] = f1;
    this.sideMap[2] = f2;
    this.left = attackerOnLeft ? f1 : f2;
    this.right = attackerOnLeft ? f2 : f1;

    this.setBannerText(replay._title || "大乐斗开始", 1);
    this.emitHp();
    if (!(await this.wait(0.38, token))) return;

    const events = replay.events || [];
    let comboSide = 0;
    let comboCount = 0;

    const isChainedFollowup = (curr, next) => {
      if (!next) return false;
      if (next.actor_side !== curr.actor_side) return false;
      if (next.action_type === ACTION.COMBO) return true;
      if (next.action_type === ACTION.DISARM || next.action_type === ACTION.STEAL_WEAPON) return true;
      if (curr.action_type === ACTION.SKILL_CAST && next.action_type === ACTION.SKILL_CAST && curr.ref_id === next.ref_id) {
        return true;
      }
      if (curr.action_type === ACTION.WEAPON_ATK && next.action_type === ACTION.WEAPON_ATK && curr.ref_id === next.ref_id) {
        return true;
      }
      return false;
    };

    let chainedNow = false;
    for (let i = 0; i < events.length; i++) {
      if (token !== this.seqToken) return;
      const ev = events[i];
      const nextEv = events[i + 1];
      const atk = this.sideMap[ev.actor_side];
      const def = this.sideMap[ev.actor_side === 1 ? 2 : 1];

      if (onEvent) onEvent(ev, formatEventText(ev, replay), i, events.length);

      // 连续打击计数（用于弹出 "2 连击 / 3 连击"）
      const isOffensive = [
        ACTION.WEAPON_ATK,
        ACTION.COMBO,
        ACTION.COUNTER,
        ACTION.FIST_ATK,
        ACTION.SKILL_CAST,
        ACTION.THROW_WEAPON,
      ].includes(ev.action_type);

      if (isOffensive && (ev.flags & FLAG.MISS) === 0) {
        if (comboSide === ev.actor_side && chainedNow) comboCount++;
        else {
          comboSide = ev.actor_side;
          comboCount = 1;
        }
      } else if (!chainedNow) {
        comboSide = 0;
        comboCount = 0;
      }

      let ok = true;
      switch (ev.action_type) {
        case ACTION.STUN_SKIP:
          ok = await this.motionStunSkip(atk, ev, token);
          break;
        case ACTION.DOT_TICK:
          ok = await this.motionDotTick(atk, ev, token);
          break;
        case ACTION.SELF_HURT:
          ok = await this.motionSelfHurt(atk, ev, token);
          break;
        case ACTION.FEIGN_DEATH:
          ok = await this.motionFeignDeath(atk, ev, token);
          break;
        case ACTION.DISARM:
          this.hud.setBanner("震锣缴械", ev.round);
          ok = await this.motionDisarm(atk, def, ev, token);
          break;
        case ACTION.STEAL_WEAPON:
          this.hud.setBanner("乾坤夺兵", ev.round);
          ok = await this.motionSteal(atk, def, ev, token, { chained: chainedNow });
          break;
        case ACTION.THROW_WEAPON: {
          const wDef = this.weaponRegistry[ev.ref_id] || this.weaponRegistry[1006];
          this.hud.setBanner(`掀桌狂扔 · ${wDef.name}`, ev.round);
          this.vfx.addDamagePopup(atk.x, atk.y - 205, 0, { label: "掀桌狂扔!", style: "callout" });
          if (!(await this.ensureWeapon(atk, wDef.id, token))) return;
          ok = await this.motionThrow(atk, def, ev, wDef, token, { comboCount, isFrenzy: true });
          break;
        }
        case ACTION.SKILL_CAST: {
          const sk = SKILL_CATALOG[ev.ref_id] || { name: "绝招" };
          this.hud.setBanner(sk.name, ev.round);
          ok = await this.motionSkill(atk, def, ev, token, { chained: chainedNow, comboCount });
          break;
        }
        case ACTION.FIST_ATK:
          this.hud.setBanner("企鹅铁拳", ev.round);
          ok = await this.motionFist(atk, def, ev, token, { chained: chainedNow, comboCount });
          break;
        case ACTION.COUNTER:
        case ACTION.COMBO:
        case ACTION.WEAPON_ATK:
        default: {
          if (ev.action_type === ACTION.COUNTER) {
            audio.counter();
            this.vfx.addDamagePopup(atk.x, atk.y - 205, 0, { label: "反击!", style: "callout" });
          }
          const wDef = ev.ref_id ? this.weaponRegistry[ev.ref_id] : null;
          if (!wDef) {
            this.hud.setBanner(ev.action_type === ACTION.COUNTER ? "徒手反击" : "连击追击", ev.round);
            ok = await this.motionFist(atk, def, ev, token, { chained: chainedNow, comboCount });
          } else {
            const title =
              ev.action_type === ACTION.COUNTER
                ? `反击 · ${wDef.name}`
                : `${wDef.skillName}`;
            this.setBannerText(title, ev.round);
            if (!chainedNow && !(await this.ensureWeapon(atk, wDef.id, token))) return;
            if (wDef.motion === "slam") {
              ok = await this.motionSlam(atk, def, ev, wDef, token, { chained: chainedNow, comboCount });
            } else if (wDef.motion === "slash") {
              ok = await this.motionSlash(atk, def, ev, wDef, token, { chained: chainedNow, comboCount });
            } else if (wDef.motion === "throw") {
              ok = await this.motionThrow(atk, def, ev, wDef, token, { comboCount });
            } else {
              ok = await this.motionSwing(atk, def, ev, wDef, token, { chained: chainedNow, comboCount });
            }
          }
          break;
        }
      }
      if (!ok || token !== this.seqToken) return;

      const chainNext = isChainedFollowup(ev, nextEv);
      if (!chainNext) {
        await this.hopHome(atk, token);
        chainedNow = false;
        if (nextEv && !(await this.wait(0.24, token))) return;
      } else {
        chainedNow = true;
        if (!(await this.wait(0.08, token))) return;
      }
    }

    if (token !== this.seqToken) return;
    if (!replay._previewOnly) {
      this.applyFinalBanner(replay);
    }
    if (onComplete) onComplete(replay);
  }

  applyFinalBanner(replay) {
    const winSide = replay.winner_side || 1;
    const winner = this.sideMap[winSide];
    const loser = this.sideMap[winSide === 1 ? 2 : 1];
    if (winner) winner.expr = "happy";
    if (loser && loser.hp <= 0) loser.expr = "ko";
    audio.ko();
    this.hud.showKO(
      winSide === 1 ? "大获全胜!" : "惜败一招!",
      `${winner?.name || ""} 战胜了 ${loser?.name || ""}`
    );
  }

  // ==================== 帧更新与渲染 ====================
  update(rawDt) {
    this.fpsFrames++;
    this.fpsAcc += rawDt;
    if (this.fpsAcc >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsAcc);
      this.fpsFrames = 0;
      this.fpsAcc = 0;
      this.emitTelemetry();
    }

    if (this.shakeTime > 0) this.shakeTime = Math.max(0, this.shakeTime - rawDt);
    this.cameraZoom += (1 - this.cameraZoom) * Math.min(1, rawDt * 12);

    if (this.hitstop > 0) {
      this.hitstop = Math.max(0, this.hitstop - rawDt);
      return;
    }

    const dt = rawDt * this.speed;
    this.time += dt;

    for (let i = this.activeWaiters.length - 1; i >= 0; i--) {
      const w = this.activeWaiters[i];
      if (w.token !== this.seqToken) {
        this.activeWaiters.splice(i, 1);
        w.resolve(false);
        continue;
      }
      if (w.onStep) {
        w.elapsed += dt;
        const p = Math.min(1, w.elapsed / w.dur);
        w.onStep(p);
        if (p >= 1) {
          this.activeWaiters.splice(i, 1);
          w.resolve(true);
        }
      } else {
        w.rem -= dt;
        if (w.rem <= 0) {
          this.activeWaiters.splice(i, 1);
          w.resolve(true);
        }
      }
    }

    this.arena.update(dt);
    if (this.left) this.left.update(dt, this.time);
    if (this.right) this.right.update(dt, this.time);
    this.vfx.update(dt);
    this.hud.update(dt, this.left, this.right);
  }

  render() {
    const ctx = this.ctx;
    ctx.save();

    const shakeRatio = this.shakeTime / 0.24;
    const sx = this.shakeTime > 0 ? (Math.random() - 0.5) * this.shakeMag * shakeRatio : 0;
    const sy = this.shakeTime > 0 ? (Math.random() - 0.5) * this.shakeMag * 0.72 * shakeRatio : 0;
    if (this.cameraZoom !== 1 || sx !== 0 || sy !== 0) {
      ctx.translate(STAGE_W * 0.5 + sx, STAGE_H * 0.5 + sy);
      ctx.scale(this.cameraZoom, this.cameraZoom);
      ctx.translate(-STAGE_W * 0.5, -STAGE_H * 0.5);
    }

    this.arena.drawBack(ctx, this.time);
    this.vfx.drawBack(ctx);

    if (this.left && this.right) {
      const rightOnTop = this.right.jumpY >= this.left.jumpY || Math.abs(this.right.x - this.right.homeX) > 20;
      if (rightOnTop) {
        this.left.draw(ctx, this.time);
        this.right.draw(ctx, this.time);
      } else {
        this.right.draw(ctx, this.time);
        this.left.draw(ctx, this.time);
      }
    }

    this.vfx.drawFront(ctx);
    ctx.restore();
    if (this.showCanvasHud) {
      this.hud.draw(ctx, this.left, this.right);
    }
  }
}
