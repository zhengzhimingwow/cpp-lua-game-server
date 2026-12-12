// ============================================================================
// GPU 加速战斗导演 v2（BattleDirector）
// 驱动双侧 7 关节 FighterRig 骨骼动画机：
// 蹦跳冲锋 -> 蓄力 -> 真挥拳/举臂劈砍/连拳 -> 命中顿帧/冲击波 -> 受击击退扬尘 -> 跳回
// ============================================================================

import { ACTION, FLAG, WEAPONS, SKILLS } from "./game_data.js";
import { weaponSVG } from "./svg_art.js";
import { FighterRig } from "./rig_animator.js";
import { sfx } from "./sfx.js";

export class BattleDirector {
  constructor(dom) {
    this.dom = dom;
    this.speed = 1;
    this.skipRequested = false;
    this.running = false;
    this.rigL = new FighterRig(dom.bodyL, dom.shadowL, 1);
    this.rigR = new FighterRig(dom.bodyR, dom.shadowR, 2);
    this.rigL.skipCheck = () => this.skipRequested;
    this.rigR.skipCheck = () => this.skipRequested;
  }

  setSpeed(mult) {
    this.speed = mult;
    this.rigL.speed = mult;
    this.rigR.speed = mult;
  }

  requestSkip() {
    this.skipRequested = true;
  }

  sleep(ms) {
    if (this.skipRequested) return Promise.resolve();
    const actual = Math.max(12, Math.round(ms / this.speed));
    return new Promise((resolve) => {
      const id = setTimeout(resolve, actual);
      const poll = setInterval(() => {
        if (this.skipRequested) {
          clearTimeout(id);
          clearInterval(poll);
          resolve();
        }
      }, 25);
      setTimeout(() => clearInterval(poll), actual + 30);
    });
  }

  meleeDistance() {
    const w = this.dom.stage.clientWidth || 780;
    // 精准对齐猫爪武器落点，保证挥拳与劈砍尖端恰好砸到对手脑门
    return Math.max(125, Math.round(w * 0.57 - 115));
  }

  updateHp(side, hp, hpMax) {
    const pct = Math.max(0, Math.min(100, Math.round((hp / Math.max(1, hpMax)) * 100)));
    const bar = side === 1 ? this.dom.hpBarL : this.dom.hpBarR;
    const trail = side === 1 ? this.dom.hpTrailL : this.dom.hpTrailR;
    const txt = side === 1 ? this.dom.hpTxtL : this.dom.hpTxtR;
    bar.style.width = `${pct}%`;
    setTimeout(() => { trail.style.width = `${pct}%`; }, Math.round(240 / this.speed));
    txt.textContent = `${hp} / ${hpMax}`;
  }

  spawnFloat(side, text, cls = "") {
    const div = document.createElement("div");
    div.className = `float-text ${cls}`;
    div.textContent = text;
    div.style.left = side === 1 ? "23%" : "77%";
    div.style.top = "30%";
    this.dom.fxLayer.appendChild(div);
    setTimeout(() => div.remove(), 1350);
  }

  spawnDust(side, offsetX = 0) {
    const div = document.createElement("div");
    div.className = "dust-fx";
    const basePct = side === 1 ? 20 : 80;
    div.style.left = `calc(${basePct}% + ${offsetX}px)`;
    div.style.bottom = "36px";
    this.dom.fxLayer.appendChild(div);
    setTimeout(() => div.remove(), 460);
  }

  spawnImpact(side, isCrit, isPunch = false, atkSide = 1) {
    // 1. 160° 国潮水墨弧光刀光（武器挥砍时刷出凌厉大月牙拖尾！）
    if (!isPunch) {
      const arc = document.createElement("div");
      arc.className = `guochao-arc ${isCrit ? "crit" : ""}`;
      arc.style.left = side === 1 ? "26%" : "74%";
      arc.style.top = "48%";
      arc.style.setProperty("--arc-dir", atkSide === 1 ? "1" : "-1");
      arc.innerHTML = `<svg viewBox="0 0 140 140">
        <defs>
          <linearGradient id="slashGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="${isCrit ? "#ff2a55" : "#ffd166"}" stop-opacity="0"/>
            <stop offset="55%" stop-color="${isCrit ? "#ff9f1c" : "#fff3b0"}" stop-opacity="0.95"/>
            <stop offset="100%" stop-color="#ffffff" stop-opacity="1"/>
          </linearGradient>
        </defs>
        <path d="M26,18 Q120,24 114,122 Q94,54 26,18 Z" fill="url(#slashGrad)" stroke="#1e1b18" stroke-width="2.5"/>
      </svg>`;
      this.dom.fxLayer.appendChild(arc);
      setTimeout(() => arc.remove(), 340);
    }

    // 2. 打击冲击光环
    const ring = document.createElement("div");
    ring.className = `impact-ring ${isCrit ? "crit" : ""} ${isPunch ? "punch" : ""}`;
    ring.style.left = side === 1 ? "25%" : "75%";
    ring.style.top = "50%";
    this.dom.fxLayer.appendChild(ring);
    setTimeout(() => ring.remove(), 360);

    // 3. 漫画飞溅火星粒子
    const count = isCrit ? 8 : 5;
    for (let k = 0; k < count; k++) {
      const sp = document.createElement("div");
      sp.className = `spark-fx ${isCrit ? "crit" : ""}`;
      const ang = (Math.PI * 2 * k) / count + (Math.random() - 0.5) * 0.4;
      const dist = (isCrit ? 62 : 40) + Math.random() * 24;
      sp.style.left = side === 1 ? "25%" : "75%";
      sp.style.top = "50%";
      sp.style.setProperty("--sx", `${Math.round(Math.cos(ang) * dist)}px`);
      sp.style.setProperty("--sy", `${Math.round(Math.sin(ang) * dist)}px`);
      this.dom.fxLayer.appendChild(sp);
      setTimeout(() => sp.remove(), 400);
    }
  }

  spawnDrawGlint(side) {
    const g = document.createElement("div");
    g.className = "draw-glint";
    g.style.left = side === 1 ? "23%" : "77%";
    g.style.top = "44%";
    g.textContent = "✦";
    this.dom.fxLayer.appendChild(g);
    setTimeout(() => g.remove(), 360);
  }

  showBanner(text, tone = "skill") {
    const el = this.dom.banner;
    el.textContent = text;
    el.className = `stage-banner show ${tone}`;
    setTimeout(() => el.classList.remove("show"), Math.round(1350 / this.speed));
  }

  shakeStage(heavy = false) {
    const st = this.dom.stage;
    st.classList.remove("shake-light", "shake-heavy");
    void st.offsetWidth;
    st.classList.add(heavy ? "shake-heavy" : "shake-light");
  }

  async flyProjectile(fromSide, weaponId, boomerangSelf = false) {
    const el = document.createElement("div");
    el.className = "proj-fx";
    el.innerHTML = weaponSVG(weaponId);
    const startX = fromSide === 1 ? 24 : 76;
    const endX = boomerangSelf ? startX : (fromSide === 1 ? 74 : 26);
    const midX = boomerangSelf ? (fromSide === 1 ? 54 : 46) : 50;
    el.style.left = `${startX}%`;
    el.style.top = "44%";
    this.dom.fxLayer.appendChild(el);

    const steps = 18;
    const dur = Math.max(120, Math.round(480 / this.speed));
    for (let i = 1; i <= steps; i++) {
      if (this.skipRequested) break;
      const t = i / steps;
      const omt = 1 - t;
      const x = omt * omt * startX + 2 * omt * t * midX + t * t * endX;
      const y = omt * omt * 44 + 2 * omt * t * 12 + t * t * 48;
      const rot = t * 720 * (fromSide === 1 ? 1 : -1);
      el.style.left = `${x}%`;
      el.style.top = `${y}%`;
      el.style.transform = `translate(-50%, -50%) rotate(${rot}deg) scale(${1 + Math.sin(t * Math.PI) * 0.35})`;
      await new Promise((r) => setTimeout(r, dur / steps));
    }
    el.remove();
  }

  spawnDisarmFly(victimSide, weaponId) {
    const el = document.createElement("div");
    el.className = "disarm-fx";
    el.innerHTML = weaponSVG(weaponId);
    el.style.left = victimSide === 1 ? "24%" : "76%";
    el.style.top = "44%";
    el.style.setProperty("--fly-x", victimSide === 1 ? "-170px" : "170px");
    this.dom.fxLayer.appendChild(el);
    setTimeout(() => el.remove(), 700);
  }

  appendLog(round, html) {
    const li = document.createElement("div");
    li.className = "log-line";
    li.innerHTML = `<span class="log-round">R${round}</span> ${html}`;
    this.dom.logList.appendChild(li);
    this.dom.logList.scrollTop = this.dom.logList.scrollHeight;
  }

  setStatusBadge(side, key, active) {
    const box = side === 1 ? this.dom.statusL : this.dom.statusR;
    const cls = `st-${key}`;
    let badge = box.querySelector(`.${cls}`);
    if (active && !badge) {
      badge = document.createElement("span");
      badge.className = `status-pill ${cls}`;
      const labels = { stun: "💫晕", poison: "🤢毒", shield: "🍳盾", antiheal: "🚫禁疗" };
      badge.textContent = labels[key] || key;
      box.appendChild(badge);
    } else if (!active && badge) {
      badge.remove();
    }
  }

  formatEventText(ev, attackerName, defenderName) {
    const actor = ev.actor_side === 1 ? `<b>${attackerName}</b>` : `<b class="enemy-name">${defenderName}</b>`;
    const target = ev.actor_side === 1 ? `<b class="enemy-name">${defenderName}</b>` : `<b>${attackerName}</b>`;
    const w = WEAPONS[ev.ref_id];
    const sk = SKILLS[ev.ref_id];
    const extraW = WEAPONS[ev.extra_ref_id];
    const isMiss = (ev.flags & FLAG.MISS) !== 0;
    const isCrit = (ev.flags & FLAG.CRIT) !== 0;

    if (ev.action_type === ACTION.STUN_SKIP) return `${actor} 头晕眼花冒星星，跳过本回合！`;
    if (ev.action_type === ACTION.DOT_TICK) return `${actor} 被隔夜螺蛳粉熏得直流泪，掉血 <span class="dmg">-${ev.damage}</span>！`;
    if (ev.action_type === ACTION.FEIGN_DEATH) return `${actor} 触发【现场躺平】碰瓷成功！回血 <span class="heal">+${ev.heal}</span>！`;
    if (ev.action_type === ACTION.SELF_HURT) return `${actor} 的【${w ? w.name : "耳机盒"}】弹回来砸肿自己脚，<span class="dmg">-${ev.damage}</span>！`;
    if (ev.action_type === ACTION.STEAL_WEAPON) {
      return `${actor} 用皮搋子“啵”地吸走了 ${target} 的【${extraW ? extraW.name : "武器"}】！`;
    }
    if (ev.action_type === ACTION.THROW_WEAPON) {
      return `${actor} 彻底上头发动【掀桌狂扔】，把【${w ? w.name : "武器"}】砸向 ${target}，暴击 <span class="crit">-${ev.damage}</span>！`;
    }

    let prefix = "";
    if (ev.action_type === ACTION.COUNTER) prefix = "【反击】";
    if (ev.action_type === ACTION.COMBO) prefix = "【连击】";

    if (ev.action_type === ACTION.SKILL_CAST && sk) {
      if (isMiss) return `${actor} 施展【${sk.name}】，但被 ${target} 丝滑闪避！`;
      let tail = `造成 ${isCrit ? `<span class="crit">暴击 -${ev.damage}</span>` : `<span class="dmg">-${ev.damage}</span>`}`;
      if (ev.heal > 0) tail += ` 并回血 <span class="heal">+${ev.heal}</span>`;
      if (ev.flags & FLAG.DISARMED) tail += `，缴械了【${extraW ? extraW.name : "武器"}】`;
      return `${actor} ${sk.flavor} ${tail}！`;
    }

    const tool = w ? `【${w.name}】` : "一记重拳";
    if (isMiss) return `${prefix}${actor} 挥出${tool}打向 ${target}，结果被潇洒躲开！`;
    let msg = `${prefix}${actor} ${w ? w.flavor : "冲上前抡圆胳膊一拳轰在对手脸上"}，命中 ${target} ${isCrit ? `<span class="crit">暴击 -${ev.damage}</span>` : `<span class="dmg">-${ev.damage}</span>`}`;
    if (ev.flags & FLAG.STUN) msg += "（拍晕！）";
    if (ev.flags & FLAG.POISON) msg += "（中毒！）";
    if (ev.flags & FLAG.SHIELD) msg += "（平底锅护盾！）";
    if (ev.flags & FLAG.DISARMED) msg += `（吓飞了【${extraW ? extraW.name : "武器"}】！）`;
    return msg + "！";
  }

  // 结算单次命中视觉/音效/受击击退
  async resolveHitFeedback(ev, atkSide, defSide, atkRig, defRig, a, d, isHeavy) {
    const isMiss = (ev.flags & FLAG.MISS) !== 0;
    const isCrit = (ev.flags & FLAG.CRIT) !== 0;
    const wcfg = WEAPONS[ev.ref_id];
    const skcfg = SKILLS[ev.ref_id];

    if (isMiss) {
      sfx.play("miss");
      this.spawnFloat(defSide, "闪避 MISS", "miss");
      await defRig.dodgeBack();
      return;
    }

    if (isCrit) sfx.play("crit");
    else if (wcfg && wcfg.sfx) sfx.play(wcfg.sfx);
    else if (skcfg) sfx.play("skill");
    else sfx.play("hit");

    const heavyHit = isCrit || isHeavy || ev.action_type === ACTION.THROW_WEAPON;
    this.spawnImpact(defSide, heavyHit, !wcfg, atkSide);
    this.shakeStage(heavyHit);

    const defEl = defSide === 1 ? this.dom.fighterL : this.dom.fighterR;
    defEl.classList.add("flash-white");
    setTimeout(() => defEl.classList.remove("flash-white"), Math.round(130 / this.speed));

    this.spawnFloat(defSide, isCrit ? `暴击 -${ev.damage}!` : `-${ev.damage}`, isCrit ? "crit" : "dmg");
    if (ev.heal > 0) this.spawnFloat(atkSide, `+${ev.heal}`, "heal");

    if ((ev.flags & FLAG.DISARMED) && ev.extra_ref_id > 0) {
      this.spawnDisarmFly(defSide, ev.extra_ref_id);
      this.spawnFloat(defSide, "武器被打飞!", "status");
    }
    if (ev.flags & FLAG.STUN) this.setStatusBadge(defSide, "stun", true);
    if (ev.flags & FLAG.POISON) this.setStatusBadge(defSide, "poison", true);
    if (ev.flags & FLAG.ANTI_HEAL) this.setStatusBadge(defSide, "antiheal", true);
    if (ev.flags & FLAG.SHIELD) this.setStatusBadge(atkSide, "shield", true);

    this.updateHp(1, ev.attacker_hp_after, a.hp_max);
    this.updateHp(2, ev.defender_hp_after, d.hp_max);

    // 命中顿帧（攻击方保持劈砍/直拳末端姿势，受击方同步击退滑行扬尘）
    const knockPromise = defRig.hitKnockback(heavyHit, () => this.spawnDust(defSide, 0));
    await this.sleep(heavyHit ? 160 : 120);
    await knockPromise;

    const defHp = defSide === 1 ? ev.attacker_hp_after : ev.defender_hp_after;
    defRig.setFace(defHp <= 0 ? "ko" : "idle");
    defRig.setIdle(defHp > 0);
  }

  async play(replay) {
    this.running = true;
    this.skipRequested = false;

    const a = replay.attacker;
    const d = replay.defender;

    this.dom.nameL.textContent = `${a.name} Lv.${a.level}`;
    this.dom.nameR.textContent = `${d.name} Lv.${d.level}`;
    this.dom.roundTag.textContent = "开战！";
    this.dom.logList.innerHTML = "";
    this.dom.statusL.innerHTML = "";
    this.dom.statusR.innerHTML = "";
    this.dom.fighterL.className = "fighter fighter-left";
    this.dom.fighterR.className = "fighter fighter-right";

    this.rigL.speed = this.speed;
    this.rigR.speed = this.speed;
    this.rigL.mount(a.species_id);
    this.rigR.mount(d.species_id);

    this.updateHp(1, a.hp_max, a.hp_max);
    this.updateHp(2, d.hp_max, d.hp_max);

    await this.sleep(620);

    const events = replay.events;
    let i = 0;
    while (i < events.length) {
      if (this.skipRequested) break;
      const ev = events[i];
      this.dom.roundTag.textContent = `第 ${ev.round} 回合`;

      const atkSide = ev.actor_side;
      const defSide = atkSide === 1 ? 2 : 1;
      const atkRig = atkSide === 1 ? this.rigL : this.rigR;
      const defRig = defSide === 1 ? this.rigL : this.rigR;
      const atkWrap = atkSide === 1 ? this.dom.fighterL : this.dom.fighterR;
      const defWrap = defSide === 1 ? this.dom.fighterL : this.dom.fighterR;

      // 让攻击方位于更高图层，避免挥拳/武器被对手遮挡
      atkWrap.style.zIndex = "7";
      defWrap.style.zIndex = "5";

      // ---- 1. 非攻击类特殊事件 ----
      if (ev.action_type === ACTION.STUN_SKIP) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        this.setStatusBadge(atkSide, "stun", false);
        atkRig.setFace("dizzy");
        this.spawnFloat(atkSide, "💫 眩晕跳过", "status");
        await this.sleep(420);
        atkRig.setFace("idle");
        i++;
        continue;
      }

      if (ev.action_type === ACTION.DOT_TICK) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("hit");
        this.spawnFloat(atkSide, `🤢 -${ev.damage}`, "poison");
        this.updateHp(1, ev.attacker_hp_after, a.hp_max);
        this.updateHp(2, ev.defender_hp_after, d.hp_max);
        await atkRig.hitKnockback(false);
        const hp = atkSide === 1 ? ev.attacker_hp_after : ev.defender_hp_after;
        atkRig.setFace(hp <= 0 ? "ko" : "idle");
        atkRig.setIdle(hp > 0);
        i++;
        continue;
      }

      if (ev.action_type === ACTION.FEIGN_DEATH) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("revive");
        this.showBanner("🛌 现场躺平 · 碰瓷复活！", "revive");
        this.updateHp(1, ev.attacker_hp_after, a.hp_max);
        this.updateHp(2, ev.defender_hp_after, d.hp_max);
        await atkRig.feignDeathRevive();
        this.spawnFloat(atkSide, `+${ev.heal} 复活!`, "heal");
        atkRig.setFace("idle");
        atkRig.setIdle(true);
        i++;
        continue;
      }

      if (ev.action_type === ACTION.SELF_HURT) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("hit");
        await this.flyProjectile(atkSide, ev.ref_id, true);
        this.shakeStage(false);
        this.spawnFloat(atkSide, `砸自己 -${ev.damage}!`, "dmg");
        this.updateHp(1, ev.attacker_hp_after, a.hp_max);
        this.updateHp(2, ev.defender_hp_after, d.hp_max);
        await atkRig.hitKnockback(false, () => this.spawnDust(atkSide, 0));
        atkRig.setFace("idle");
        atkRig.setIdle(true);
        i++;
        continue;
      }

      if (ev.action_type === ACTION.STEAL_WEAPON) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("steal");
        this.showBanner("🪠 地铁皮搋子 · 偷走武器！", "skill");
        await this.flyProjectile(defSide, ev.extra_ref_id, false);
        this.spawnFloat(atkSide, "偷到手!", "status");
        await this.sleep(240);
        i++;
        continue;
      }

      // ---- 2. 合并【狂风猫猫拳】连续多拳，一趟冲锋打出左右三连拳！ ----
      if (ev.action_type === ACTION.SKILL_CAST && ev.ref_id === 2002) {
        const batch = [ev];
        while (
          i + batch.length < events.length &&
          events[i + batch.length].round === ev.round &&
          events[i + batch.length].actor_side === atkSide &&
          events[i + batch.length].action_type === ACTION.SKILL_CAST &&
          events[i + batch.length].ref_id === 2002
        ) {
          batch.push(events[i + batch.length]);
        }
        this.showBanner("🐾 狂风猫猫拳 · 连续出击！", "skill");
        atkRig.setFace("attack");
        atkRig.setWeapon(0);
        const dist = this.meleeDistance();
        await atkRig.hopMove(dist, 2, 400, (curX) => this.spawnDust(atkSide, curX * atkRig.dir));

        for (let k = 0; k < batch.length; k++) {
          if (this.skipRequested) break;
          const hitEv = batch[k];
          this.appendLog(hitEv.round, this.formatEventText(hitEv, a.name, d.name));
          await atkRig.catFlurryStrike(k, async () => {
            await this.resolveHitFeedback(hitEv, atkSide, defSide, atkRig, defRig, a, d, false);
          });
        }

        await atkRig.hopMove(0, 2, 400, (curX) => this.spawnDust(atkSide, curX * atkRig.dir));
        atkRig.setFace("idle");
        atkRig.setIdle(true);
        await this.sleep(360);
        i += batch.length;
        continue;
      }

      // ---- 3. 常规攻击 / 主动大招 / 投掷 / 掀桌狂扔 / 连击 / 反击 ----
      this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
      const wcfg = WEAPONS[ev.ref_id];
      const skcfg = SKILLS[ev.ref_id];
      const isThrow = ev.action_type === ACTION.THROW_WEAPON || (wcfg && wcfg.anim === "throw");
      const isSkySlam = ev.action_type === ACTION.SKILL_CAST && ev.ref_id === 2001;
      const dist = this.meleeDistance();

      atkRig.setFace("attack");

      if (ev.action_type === ACTION.THROW_WEAPON) {
        this.showBanner("💢 掀桌狂扔 · 必暴！", "crit");
      } else if (ev.action_type === ACTION.SKILL_CAST && skcfg) {
        this.showBanner(`✨ ${skcfg.name}！`, "skill");
      } else if (ev.action_type === ACTION.COUNTER) {
        this.spawnFloat(atkSide, "反击!", "status");
      } else if (ev.action_type === ACTION.COMBO) {
        this.spawnFloat(atkSide, "连击!", "status");
      }

      if (isSkySlam) {
        // 泰山压顶：压暗舞台 -> 高空跳起 -> 巨大化坐脸砸落 -> 跳回
        sfx.play("skill");
        this.dom.stage.classList.add("dim-stage");
        atkRig.setWeapon(0);
        await atkRig.skySlamMotion(dist, async () => {
          this.spawnDust(defSide, 0);
          await this.resolveHitFeedback(ev, atkSide, defSide, atkRig, defRig, a, d, true);
        });
        this.dom.stage.classList.remove("dim-stage");
        await atkRig.hopMove(0, 2, 420, (curX) => this.spawnDust(atkSide, curX * atkRig.dir));
      } else if (isThrow && ev.ref_id > 0) {
        // 投掷：先亮出武器 -> 真实甩臂蓄力 -> 脱手抛物线旋转飞行 -> 命中反馈
        this.spawnDrawGlint(atkSide);
        await atkRig.drawWeapon(ev.ref_id);
        await atkRig.throwMotion(async () => {
          sfx.play("throw");
          atkRig.setWeapon(0);
          await this.flyProjectile(atkSide, ev.ref_id, false);
          await this.resolveHitFeedback(ev, atkSide, defSide, atkRig, defRig, a, d, ev.action_type === ACTION.THROW_WEAPON);
        });
      } else {
        // 近战：掏武器闪光亮相 -> 双腿交替蹦跳冲过去 -> 真挥拳 / 重劈 / 快扫 -> 蹦跳回来
        if (wcfg) {
          this.spawnDrawGlint(atkSide);
          await atkRig.drawWeapon(wcfg.id);
        } else {
          atkRig.setWeapon(0);
        }
        await atkRig.hopMove(dist, 2, 420, (curX) => this.spawnDust(atkSide, curX * atkRig.dir));

        const onHit = async () => {
          await this.resolveHitFeedback(ev, atkSide, defSide, atkRig, defRig, a, d, wcfg && wcfg.anim === "heavy");
        };

        if (wcfg && wcfg.anim === "heavy") {
          await atkRig.heavyWeaponSlam(onHit);
        } else if (wcfg) {
          await atkRig.fastWeaponSwipe(onHit);
        } else {
          await atkRig.punchStrike(onHit);
        }

        atkRig.setWeapon(0);
        await atkRig.hopMove(0, 2, 400, (curX) => this.spawnDust(atkSide, curX * atkRig.dir));
      }

      atkRig.setFace("idle");
      atkRig.setIdle(true);
      await this.sleep(360);
      i++;
    }

    // ---- 终局同步 ----
    const lastEv = events[events.length - 1];
    if (lastEv) {
      this.updateHp(1, lastEv.attacker_hp_after, a.hp_max);
      this.updateHp(2, lastEv.defender_hp_after, d.hp_max);
    }
    if (this.skipRequested) {
      this.dom.logList.innerHTML = "";
      for (const ev of events) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
      }
      this.rigL.setWeapon(0);
      this.rigR.setWeapon(0);
      this.rigL.applyPose({ ...this.rigL.pose, x: 0, y: 0, bodyRot: 0 });
      this.rigR.applyPose({ ...this.rigR.pose, x: 0, y: 0, bodyRot: 0 });
    }

    const playerWon = replay.winner_side === 1;
    if (playerWon) {
      sfx.play("victory");
      await Promise.all([this.rigL.playVictory(), this.rigR.playKO()]);
    } else {
      sfx.play("defeat");
      await Promise.all([this.rigL.playKO(), this.rigR.playVictory()]);
    }
    this.dom.roundTag.textContent = playerWon ? "🏆 胜利！" : "💀 惜败...";
    this.running = false;
  }
}
