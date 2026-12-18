// 双方使用同一套团团骨骼，按服务端战报逐条播放。
import { ACTION, FLAG, WEAPONS, SKILLS } from "./game_data.js";
import { weaponSVG } from "./svg_art.js";
import { Flight } from "./tuantuan/flight.js";
import { moves } from "./tuantuan/prop_motion.js";
import { burst, emotionBurst } from "./tuantuan/bursts.js";
import { FighterRig } from "./tuantuan/fighter.js";
import { escapeHtml } from "./web.js";
import { sfx } from "./sfx.js";

export class BattleDirector {
  constructor(dom) {
    this.dom = dom;
    this.speed = 1;
    this.skipRequested = false;
    this.running = false;
    this.trailTimers = [];
    this.hitCount = { 1: 0, 2: 0 };
    this.hpNow = { 1: 100, 2: 100 };
    this.hpMax = { 1: 100, 2: 100 };
    this.rigL = new FighterRig(dom.bodyL, dom.shadowL, 1, dom.fighterR);
    this.rigR = new FighterRig(dom.bodyR, dom.shadowR, 2, dom.fighterL);
    this.rigL.skipCheck = () => this.skipRequested;
    this.rigR.skipCheck = () => this.skipRequested;
  }

  destroy() {
    this.requestSkip();
    this.rigL.destroy();
    this.rigR.destroy();
    this.flight?.dispose();
    this.dom.fxLayer.replaceChildren();
    clearTimeout(this.bannerTimer);
    this.dom.banner.classList.remove("show");
    this.dom.stage.classList.remove("dim-stage", "shake-light", "shake-heavy");
    delete this.dom.stage.dataset.phase;
    delete this.dom.stage.dataset.winner;
    delete this.dom.roundTag.dataset.round;
    this.trailTimers.forEach(id => clearTimeout(id));
  }

  setSpeed(mult) {
    this.speed = mult;
    this.rigL.speed = mult;
    this.rigR.speed = mult;
  }

  requestSkip() {
    this.skipRequested = true;
  }

  async sleep(ms) {
    let last = performance.now();
    while (!this.skipRequested && ms > 0) {
      const now = await new Promise(requestAnimationFrame);
      ms -= Math.max(0, now - last) * this.speed;
      last = now;
    }
  }

  // 所有特效都在舞台局部坐标内。显式计入镜像、起跳和冲锋，避免竖屏旋转交换坐标轴。
  point(side, joint) {
    const rig = side === 1 ? this.rigL : this.rigR;
    let p = {x:.5, y:.5};
    if (rig.actor) {
      if (typeof joint === "string") p = rig.actor.point(joint);
      else {
        const v = joint.clone().project(rig.actor.camera);
        p = {x:(1+v.x)/2, y:(1-v.y)/2};
      }
    }
    const canvas = rig.actor?.gl.domElement ?? rig.body;
    return {
      x: rig.centerX + rig.dir * (p.x - .5) * canvas.clientWidth,
      y: rig.anchor.offsetTop + rig.body.offsetTop + (p.y - rig.lift) * canvas.clientHeight,
    };
  }

  updateHp(side, hp, hpMax) {
    const pct = Math.max(0, Math.min(100, Math.round((hp / Math.max(1, hpMax)) * 100)));
    const bar = side === 1 ? this.dom.hpBarL : this.dom.hpBarR;
    const trail = side === 1 ? this.dom.hpTrailL : this.dom.hpTrailR;
    const txt = side === 1 ? this.dom.hpTxtL : this.dom.hpTxtR;
    bar.style.width = `${pct}%`;
    clearTimeout(this.trailTimers[side]);
    this.trailTimers[side] = setTimeout(() => { trail.style.width = `${pct}%`; }, 240 / this.speed);
    txt.textContent = `${hp} / ${hpMax}`;
  }

  spawnFloat(side, text, cls = "") {
    const rig = side === 1 ? this.rigL : this.rigR;
    const stage = this.dom.stage;
    const div = document.createElement("div");
    div.className = `float-text ${cls}`;
    div.textContent = text;
    div.style.left = `${100 * rig.centerX / stage.clientWidth}%`;
    div.style.top = cls === "status" ? "42%" : "31%";
    this.dom.fxLayer.appendChild(div);
    setTimeout(() => div.remove(), 1350);
  }

  spawnDust(side) {
    const rig = side === 1 ? this.rigL : this.rigR;
    const div = document.createElement("div");
    div.className = "dust-fx";
    const ground = rig.anchor.offsetTop + rig.shadow.offsetTop + rig.shadow.offsetHeight * .5;
    div.style.left = `${100 * rig.centerX / this.dom.stage.clientWidth}%`;
    div.style.bottom = `${100 * (1 - ground / this.dom.stage.clientHeight)}%`;
    this.dom.fxLayer.appendChild(div);
    setTimeout(() => div.remove(), 460);
  }

  spawnImpact(side, isCrit, id, atkSide) {
    const atk = atkSide === 1 ? this.rigL : this.rigR;
    const target = this.point(side,"Chest");
    const size = atk.body.clientWidth;
    const point = id && atk.actor?.props.id === id
      ? this.point(atkSide, atk.actor.props.contact())
      : {x:target.x-atk.dir*size*.11,y:target.y};
    const left = `${point.x}px`, top = `${point.y}px`;
    const ring = document.createElement("div");
    ring.className = `impact-ring ${isCrit ? "crit" : ""} ${id ? "" : "punch"}`;
    ring.style.left = left;
    ring.style.top = top;
    this.dom.fxLayer.appendChild(ring);
    setTimeout(() => ring.remove(), 360);

    if (id) {
      burst(this.dom.fxLayer,id,point.x,point.y,size/280,atk.dir,this.speed);
      return;
    }
    // 徒手攻击的火星。
    const count = isCrit ? 8 : 5;
    for (let k = 0; k < count; k++) {
      const sp = document.createElement("div");
      sp.className = `spark-fx ${isCrit ? "crit" : ""}`;
      const ang = (Math.PI * 2 * k) / count + (Math.random() - 0.5) * 0.4;
      const dist = ((isCrit ? 62 : 40) + Math.random() * 24) * size / 280;
      sp.style.left = left;
      sp.style.top = top;
      sp.style.setProperty("--sx", `${Math.round(Math.cos(ang) * dist)}px`);
      sp.style.setProperty("--sy", `${Math.round(Math.sin(ang) * dist)}px`);
      this.dom.fxLayer.appendChild(sp);
      setTimeout(() => sp.remove(), 400);
    }
  }

  spawnEmotion(side, kind, joint = "Head") {
    const rig = side === 1 ? this.rigL : this.rigR;
    const anchor = this.point(side, joint);
    const size = rig.body.clientWidth;
    emotionBurst(this.dom.fxLayer, kind, anchor.x, anchor.y, size / 280, rig.dir, this.speed);
  }

  spawnDrawGlint(side, id) {
    const g = document.createElement("div");
    g.className = "draw-glint";
    const joint = ["Nose", "Puff"].includes(moves[id].clip) ? "Tip" : "HandR";
    const hand = this.point(side,joint);
    g.style.left = `${hand.x}px`;
    g.style.top = `${hand.y}px`;
    g.style.color = moves[id].accent;
    g.textContent = "✦";
    this.dom.fxLayer.appendChild(g);
    setTimeout(() => g.remove(), 360);
  }

  showBanner(text, tone = "skill") {
    const el = this.dom.banner;
    el.textContent = text;
    el.className = `stage-banner show ${tone}`;
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => el.classList.remove("show"), Math.round(1350 / this.speed));
  }

  shakeStage(heavy = false) {
    const st = this.dom.stage;
    st.classList.remove("shake-light", "shake-heavy");
    void st.offsetWidth;
    st.classList.add(heavy ? "shake-heavy" : "shake-light");
  }

  async flyProjectile(fromSide, id, kind = "throw") {
    if (this.skipRequested) return;
    const rig = fromSide === 1 ? this.rigL : this.rigR;
    const spec = kind === "throw" ? rig.motion : moves[id];
    const release = kind === "throw" ? rig.actor?.props.release() : null;
    const start = this.point(fromSide, release?.center ?? "HandR");
    let size = rig.body.clientWidth;
    const disarm = kind === "disarm";
    // 在离手帧记录相对于起点锚位的比例，击退不会拖动已脱手的武器。
    const startX = (start.x - rig.homeX) / size;
    const startY = (start.y - rig.anchor.offsetTop) / size;
    if (kind === "throw") {
      // 当帧撤下手持模型，保留质心和旋转交给飞行画布。
      rig.setWeapon(0);
      rig.draw(rig.clip,rig.pose);
    }
    const layer = this.dom.fxLayer;
    let el;
    if (rig.actor) {
      if (!this.flight) {
        const canvas = document.createElement("canvas");
        canvas.className = "proj-fx";
        this.flight = new Flight(canvas);
      }
      el = this.flight.gl.domElement;
      layer.appendChild(el);
      this.flight.launch(id,release,spec?.turns ?? 1.5,size,rig.dir);
    } else {
      el = document.createElement("div");
      el.className = "proj-fx";
      el.innerHTML = weaponSVG(id);
      layer.appendChild(el);
    }
    const ms = disarm ? 375 : spec?.flight ?? 480;
    let last = performance.now(), elapsed = 0;
    while (!this.skipRequested) {
      if (size !== rig.body.clientWidth) {
        size = rig.body.clientWidth;
        if (rig.actor) {
          el.style.width = el.style.height = `${size * this.flight.span / rig.actor.span}px`;
          this.flight.resize();
        }
      }
      const x0 = rig.homeX + size * startX, y0 = rig.anchor.offsetTop + size * startY;
      const end = disarm
        ? {x:x0 - rig.dir*size*.69, y:y0 - size*.15}
        : this.point(3-fromSide, "Chest");
      if (kind !== "steal" && !disarm) end.x -= rig.dir*size*.11;
      const clearance = Math.min(y0, end.y) - this.dom.stage.clientHeight * .28;
      const lift = Math.max(0, Math.min(size * .33, clearance));
      const t = Math.min(1,elapsed/ms);
      const x = (1-t)*x0 + t*end.x;
      const y = (1-t)*y0 + t*end.y - 4*t*(1-t)*lift;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.opacity = disarm ? 1-t*t : 1;
      if (rig.actor) this.flight.draw(t);
      else el.style.transform = `translate(-50%,-50%) rotate(${t*540*rig.dir}deg)`;
      if (t === 1) break;
      const now = await new Promise(requestAnimationFrame);
      elapsed += Math.max(0,now-last)*this.speed;
      last = now;
    }
    el.remove();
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
    attackerName = escapeHtml(attackerName);
    defenderName = escapeHtml(defenderName);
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
  async resolveHitFeedback(ev, atkSide, defSide, defRig, a, d, isHeavy) {
    if (this.skipRequested) return;
    this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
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

    if (wcfg) sfx.playProp(wcfg.id, isCrit);
    else if (isCrit) sfx.play("crit");
    else if (skcfg) sfx.play("skill");
    else sfx.play("hit");

    const heavyHit = isCrit || isHeavy || ev.action_type === ACTION.THROW_WEAPON;
    this.spawnImpact(defSide, heavyHit, wcfg?.id, atkSide);
    this.shakeStage(heavyHit);

    const defEl = defSide === 1 ? this.dom.fighterL : this.dom.fighterR;
    defEl.classList.add("flash-white");
    setTimeout(() => defEl.classList.remove("flash-white"), Math.round(75 / this.speed));

    this.spawnFloat(defSide, isCrit ? `暴击 -${ev.damage}!` : `-${ev.damage}`, isCrit ? "crit" : "dmg");
    if (ev.heal > 0) this.spawnFloat(atkSide, `+${ev.heal}`, "heal");

    let disarm;
    const disarmed = (ev.flags & FLAG.DISARMED) && ev.extra_ref_id > 0;
    if (disarmed) {
      disarm = this.flyProjectile(defSide, ev.extra_ref_id, "disarm");
      this.spawnFloat(defSide, "武器被打飞!", "status");
    }
    if (ev.flags & FLAG.STUN) this.setStatusBadge(defSide, "stun", true);
    if (ev.flags & FLAG.POISON) this.setStatusBadge(defSide, "poison", true);
    if (ev.flags & FLAG.ANTI_HEAL) this.setStatusBadge(defSide, "antiheal", true);
    if (ev.flags & FLAG.SHIELD) this.setStatusBadge(atkSide, "shield", true);

    this.hpNow[1] = ev.attacker_hp_after;
    this.hpNow[2] = ev.defender_hp_after;
    this.updateHp(1, ev.attacker_hp_after, a.hp_max);
    this.updateHp(2, ev.defender_hp_after, d.hp_max);

    this.hitCount[defSide] = (this.hitCount[defSide] || 0) + 1;
    const hitFace = heavyHit ? "cry" : "pain";
    this.spawnEmotion(defSide, heavyHit ? "tears_heavy" : "tears");
    await Promise.all([disarm, defRig.hitKnockback(heavyHit, () => this.spawnDust(defSide), hitFace)]);

    const defHp = defSide === 1 ? ev.attacker_hp_after : ev.defender_hp_after;
    const defMax = defSide === 1 ? a.hp_max : d.hp_max;
    if (defHp <= 0) {
      defRig.playKO();
    } else {
      // 受击后保留情绪余韵：暴击/重击/残血/缴械/中毒或初遭殴打时委屈落泪，连遭挨打则气鼓鼓发怒！
      const lowHp = defHp / Math.max(1, defMax) <= 0.45;
      const poisoned = (ev.flags & FLAG.POISON) !== 0;
      const beSad = disarmed || poisoned || heavyHit || lowHp || (this.hitCount[defSide] % 2 === 1);
      if (beSad) {
        defRig.setFace("sad");
      } else {
        defRig.setFace("angry");
        this.spawnEmotion(defSide, "anger");
      }
      defRig.setIdle(true);
    }
  }

  async play(replay) {
    this.running = true;
    this.skipRequested = false;

    const a = replay.attacker;
    const d = replay.defender;

    this.dom.stage.classList.remove("settled");
    this.dom.nameL.textContent = `${a.name} Lv.${a.level}`;
    this.dom.nameR.textContent = `${d.name} Lv.${d.level}`;
    this.dom.roundTag.textContent = "开战！";
    this.dom.roundTag.dataset.round = "01";
    this.dom.logList.innerHTML = "";
    this.dom.statusL.innerHTML = "";
    this.dom.statusR.innerHTML = "";
    this.dom.fighterL.className = "fighter fighter-left";
    this.dom.fighterR.className = "fighter fighter-right";

    this.rigL.speed = this.speed;
    this.rigR.speed = this.speed;
    this.hitCount = { 1: 0, 2: 0 };
    this.hpNow = { 1: a.hp_max, 2: d.hp_max };
    this.hpMax = { 1: a.hp_max, 2: d.hp_max };
    const stage = this.dom.stage;
    await Promise.all([this.rigL.mount(), this.rigR.mount()]);

    this.updateHp(1, a.hp_max, a.hp_max);
    this.updateHp(2, d.hp_max, d.hp_max);

    stage.dataset.phase = "intro";
    await this.sleep(620);
    stage.dataset.phase = "fight";

    const events = replay.events;
    let i = 0;
    while (i < events.length) {
      if (this.skipRequested) break;
      const ev = events[i];
      this.dom.roundTag.textContent = `第 ${ev.round} 回合`;
      this.dom.roundTag.dataset.round = String(ev.round).padStart(2, "0");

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
        this.hpNow[1] = ev.attacker_hp_after;
        this.hpNow[2] = ev.defender_hp_after;
        this.updateHp(1, ev.attacker_hp_after, a.hp_max);
        this.updateHp(2, ev.defender_hp_after, d.hp_max);
        this.spawnEmotion(atkSide, "tears");
        await atkRig.hitKnockback(false, null, "pain");
        const hp = atkSide === 1 ? ev.attacker_hp_after : ev.defender_hp_after;
        if (hp <= 0) atkRig.playKO();
        else {
          atkRig.setFace("sad");
          atkRig.setIdle(true);
        }
        i++;
        continue;
      }

      if (ev.action_type === ACTION.FEIGN_DEATH) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("revive");
        this.showBanner("🛌 现场躺平 · 碰瓷复活！", "revive");
        this.hpNow[1] = ev.attacker_hp_after;
        this.hpNow[2] = ev.defender_hp_after;
        this.updateHp(1, ev.attacker_hp_after, a.hp_max);
        this.updateHp(2, ev.defender_hp_after, d.hp_max);
        await atkRig.feignDeathRevive();
        this.spawnFloat(atkSide, `+${ev.heal} 复活!`, "heal");
        atkRig.setFace("angry");
        this.spawnEmotion(atkSide, "anger");
        atkRig.setIdle(true);
        i++;
        continue;
      }

      if (ev.action_type === ACTION.SELF_HURT) {
        await this.flyProjectile(defSide, ev.ref_id, "return");
        if (this.skipRequested) break;
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("hit");
        this.shakeStage(false);
        this.spawnFloat(atkSide, `砸自己 -${ev.damage}!`, "dmg");
        this.hpNow[1] = ev.attacker_hp_after;
        this.hpNow[2] = ev.defender_hp_after;
        this.updateHp(1, ev.attacker_hp_after, a.hp_max);
        this.updateHp(2, ev.defender_hp_after, d.hp_max);
        this.spawnEmotion(atkSide, "tears_heavy");
        await atkRig.hitKnockback(false, () => this.spawnDust(atkSide), "cry");
        atkRig.setFace("sad");
        atkRig.setIdle(true);
        i++;
        continue;
      }

      if (ev.action_type === ACTION.STEAL_WEAPON) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
        sfx.play("steal");
        this.showBanner("🪠 地铁皮搋子 · 偷走武器！", "skill");
        defRig.setFace("sad");
        this.spawnEmotion(defSide, "tears");
        await this.flyProjectile(defSide, ev.extra_ref_id, "steal");
        this.spawnFloat(atkSide, "偷到手!", "status");
        await this.sleep(240);
        i++;
        continue;
      }

      // ---- 2. 合并【旋风连拳】连续多拳，一趟冲锋打出三连拳！ ----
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
        this.showBanner("🌀 旋风连拳 · 连续出击！", "skill");
        atkRig.setFace(atkRig.face === "sad" ? "angry_cry" : "angry");
        this.spawnEmotion(atkSide, "anger");
        atkRig.setWeapon(0);
        await atkRig.hopMove(atkRig.contactReach(), 2, 400, () => this.spawnDust(atkSide));

        for (let k = 0; k < batch.length; k++) {
          if (this.skipRequested) break;
          const hitEv = batch[k];
          await atkRig.flurryStrike(k, async () => {
            await this.resolveHitFeedback(hitEv, atkSide, defSide, defRig, a, d, false);
          });
        }

        await atkRig.hopMove(0, 2, 400, () => this.spawnDust(atkSide));
        atkRig.setFace("idle");
        atkRig.setIdle(true);
        await this.sleep(360);
        i += batch.length;
        continue;
      }

      // ---- 3. 常规攻击 / 主动大招 / 投掷 / 掀桌狂扔 / 连击 / 反击 ----
      const wcfg = WEAPONS[ev.ref_id];
      const skcfg = SKILLS[ev.ref_id];
      const isThrow = wcfg && (ev.action_type === ACTION.THROW_WEAPON || wcfg.anim === "throw");
      const isSkySlam = ev.action_type === ACTION.SKILL_CAST && ev.ref_id === 2001;

      const furious = ev.action_type === ACTION.THROW_WEAPON || ev.action_type === ACTION.COUNTER
        || ev.action_type === ACTION.COMBO || ev.action_type === ACTION.SKILL_CAST
        || atkRig.face === "sad" || atkRig.face === "angry" || atkRig.face === "angry_cry";
      if (furious) {
        const tearyRage = atkRig.face === "sad" || (this.hpNow[atkSide] / Math.max(1, this.hpMax[atkSide]) <= 0.45);
        atkRig.setFace(tearyRage ? "angry_cry" : "angry");
        this.spawnEmotion(atkSide, "anger");
      } else {
        atkRig.setFace("attack");
      }

      if (ev.action_type === ACTION.THROW_WEAPON) {
        this.showBanner("💢 掀桌狂扔 · 必暴！", "crit");
      } else if (ev.action_type === ACTION.SKILL_CAST && skcfg) {
        this.showBanner(`✨ ${skcfg.name}！`, isSkySlam ? "slam" : "skill");
      } else if (ev.action_type === ACTION.COUNTER) {
        this.spawnFloat(atkSide, "反击!", "status");
      } else if (ev.action_type === ACTION.COMBO) {
        this.spawnFloat(atkSide, "连击!", "status");
      }

      if (isSkySlam) {
        // 泰山压顶：腾空收腿，落地时触发伤害。
        sfx.play("skill");
        this.dom.stage.classList.add("dim-stage");
        atkRig.setWeapon(0);
        await atkRig.skySlamMotion(async () => {
          this.spawnDust(defSide);
          await this.resolveHitFeedback(ev, atkSide, defSide, defRig, a, d, true);
        });
        this.dom.stage.classList.remove("dim-stage");
        await atkRig.hopMove(0, 2, 420, () => this.spawnDust(atkSide));
      } else {
        if (wcfg) {
          this.spawnDrawGlint(atkSide,wcfg.id);
          await atkRig.drawWeapon(wcfg.id,ev.action_type === ACTION.THROW_WEAPON);
        } else {
          atkRig.setWeapon(0);
        }
        const dust = () => this.spawnDust(atkSide);
        if (!isThrow) {
          await atkRig.hopMove(atkRig.contactReach(), 2, 420, dust);
        }
        const onHit = async () => {
          if (isThrow) {
            sfx.play("throw");
            await this.flyProjectile(atkSide,wcfg.id);
          }
          await this.resolveHitFeedback(ev,atkSide,defSide,defRig,a,d,wcfg?.anim === "heavy");
        };
        if (wcfg) await atkRig.propStrike(onHit);
        else await atkRig.punchStrike(onHit);
        atkRig.setWeapon(0);
        if (!isThrow) await atkRig.hopMove(0, 2, 400, dust);
      }

      atkRig.setFace("idle");
      atkRig.setIdle(true);
      await this.sleep(360);
      i++;
    }

    // ---- 终局同步 ----
    const lastEv = events[events.length - 1];
    if (lastEv) {
      this.dom.roundTag.dataset.round = String(lastEv.round).padStart(2, "0");
      this.updateHp(1, lastEv.attacker_hp_after, a.hp_max);
      this.updateHp(2, lastEv.defender_hp_after, d.hp_max);
    }
    if (this.skipRequested) {
      this.dom.stage.classList.add("settled");
      this.dom.statusL.replaceChildren();
      this.dom.statusR.replaceChildren();
      this.dom.logList.innerHTML = "";
      for (const ev of events) {
        this.appendLog(ev.round, this.formatEventText(ev, a.name, d.name));
      }
      this.rigL.reset();
      this.rigR.reset();
      this.dom.fxLayer.replaceChildren();
    }

    clearTimeout(this.bannerTimer);
    this.dom.banner.classList.remove("show");
    const playerWon = replay.winner_side === 1;
    stage.dataset.winner = playerWon ? "left" : "right";
    stage.dataset.phase = "result";
    if (playerWon) {
      sfx.play("victory");
      this.spawnEmotion(1, "stars", "Tip");
      await Promise.all([this.rigL.playVictory(), this.rigR.playKO()]);
    } else {
      sfx.play("defeat");
      this.spawnEmotion(2, "stars", "Tip");
      await Promise.all([this.rigL.playKO(), this.rigR.playVictory()]);
    }
    for (const side of ["L", "R"]) {
      this.dom["hpTrail" + side].style.width = this.dom["hpBar" + side].style.width;
    }
    this.dom.roundTag.textContent = playerWon ? "🏆 胜利！" : "💀 惜败...";
    this.running = false;
  }
}
