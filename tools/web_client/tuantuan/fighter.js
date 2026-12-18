// 每场战斗共用一份模型数据。动作时间取自战报播放时钟，位移留给舞台。
import { Actor, loadModel, readMood } from "./actor.js";
import { moveFor } from "./prop_motion.js";
import { weaponSVG, tuantuanPortrait } from "../svg_art.js";

const arc = u => 4 * u * (1 - u);
const ease = u => u * u * (3 - 2 * u);

export class FighterRig {
  constructor(body, shadow, side, opponent) {
    this.body = body;
    this.shadow = shadow;
    this.anchor = body.parentElement;
    this.opponent = opponent;
    this.reach = 0;
    this.dir = side === 1 ? 1 : -1;
    this.time = side === 1 ? 0 : .82;
    this.speed = 1;
    this.face = "idle";
    this.mood = side === 1 ? readMood() : "lively";
    this.skipCheck = () => false;
  }

  async mount() {
    const canvas = document.createElement("canvas");
    this.body.replaceChildren(canvas);
    try {
      const model = await loadModel();
      if (this.destroyed) return;
      this.actor = new Actor(canvas, model, { rival: this.dir === -1 });
    } catch (e) {
      // 静态立绘也能跟随舞台移动，战报仍可播放、跳过和结算。
      console.warn("团团 3D 模型暂不可用，使用立绘播放", e);
      canvas.insertAdjacentHTML("afterend", tuantuanPortrait(this.dir === -1));
      canvas.remove();
      this.fallback = document.createElement("div");
      this.fallback.className = "held-item";
      this.body.append(this.fallback);
    }
    this.reset();
    // 只改变舞台宽度也会改变冲锋距离，立绘降级时同样需要重定位。
    this.resize = new ResizeObserver(() => {
      this.actor?.resize();
      this.place();
      this.draw(this.clip, this.pose);
    });
    this.resize.observe(this.anchor.parentElement);
    this.resize.observe(this.body);
    this.setIdle(true);
  }

  destroy() {
    this.destroyed = true;
    this.setIdle(false);
    this.resize?.disconnect();
    this.actor?.dispose();
    this.body.replaceChildren();
  }

  // 冲锋保留进度，离地和后退按角色尺寸计。转屏时重算像素位置，保持接触帧对齐。
  move(progress = 0, lift = 0, recoil = 0) {
    this.progress = progress;
    this.lift = lift;
    this.recoil = recoil;
    this.place();
  }

  get homeX() { return this.anchor.offsetLeft + this.anchor.offsetWidth / 2; }
  get centerX() { return this.homeX + this.dir * this.x; }

  place() {
    const size = this.body.clientWidth;
    const gap = Math.abs(this.opponent.offsetLeft - this.anchor.offsetLeft);
    this.x = Math.max(0, gap - this.reach * size) * this.progress - this.recoil * size;
    this.anchor.style.transform = `translateX(${this.dir * this.x}px)`;
    this.body.style.translate = `0 ${-100 * this.lift}%`;
    this.shadow.style.transform = `translateX(-50%) scale(${1 - Math.min(.5, this.lift * 1.75)})`;
  }

  draw(clip, u) {
    this.clip = clip;
    this.pose = u;
    this.actor?.render(clip, u, this.time, this.mood, this.face);
    if (this.weapon && this.fallback) {
      const angle = this.motion.clip === clip ? 24 + 55*Math.sin(Math.PI*u) : 24;
      this.fallback.style.transform = `translate(-50%, -80%) rotate(${angle}deg)`;
    }
  }

  // 预采样接触帧，用实际的握点、道具长度与转角算冲锋距离，不提交到画面。
  contactReach() {
    if (!this.weapon) return .49;
    if (!this.actor) return .64;
    this.actor.sample(this.motion.clip,.5,this.time,this.mood,this.face);
    const reach = this.actor.props.contact().x / this.actor.span;
    this.actor.sample(this.clip,this.pose,this.time,this.mood,this.face);
    return reach+.11;
  }

  setIdle(active) {
    cancelAnimationFrame(this.idleFrame);
    if (!active || this.destroyed) return;
    let last = performance.now();
    const loop = now => {
      this.time += Math.max(0, now-last) * this.speed / 1000;
      last = now;
      this.draw("Idle", (this.time / 2) % 1);
      this.idleFrame = requestAnimationFrame(loop);
    };
    loop(last);
  }

  reset() {
    this.knockout = null;
    this.setIdle(false);
    this.setFace("idle");
    this.setWeapon(0);
    this.move(0);
    this.draw("Idle", 0);
  }

  setFace(face) { this.face = face; }

  setWeapon(id, toss=false) {
    this.weapon = id;
    this.motion = moveFor(id,toss);
    this.actor?.props.equip(id,toss);
    if (this.fallback) this.fallback.innerHTML = id ? weaponSVG(id) : "";
  }

  // 逐帧积分，播放途中也能切换倍速。跳过时只采样终点，绝不补发命中事件。
  async animate(ms, sample) {
    this.setIdle(false);
    let elapsed = 0;
    let last = performance.now();
    while (!this.skipCheck() && !this.destroyed && elapsed < ms) {
      const now = await new Promise(requestAnimationFrame);
      const step = Math.max(0, now-last) * this.speed;
      elapsed += step;
      this.time += step / 1000;
      last = now;
      if (elapsed < ms && !this.skipCheck() && !this.destroyed) sample(elapsed/ms);
    }
    if (!this.destroyed) sample(1);
  }

  // reach 为接触时两侧角色中心的间距（以角色宽度为单位），0 表示退回起点。
  async hopMove(reach, hops, ms, step) {
    const start = this.progress;
    const target = reach ? 1 : 0;
    if (reach) this.reach = reach;
    let landed = 0;
    await this.animate(ms, t => {
      const u = t * hops;
      const stride = u % 1;
      this.move(start + (target - start) * ease(t), .075 * arc(stride));
      this.draw("Hop", stride);
      if (Math.floor(u) > landed && !this.skipCheck()) {
        landed = Math.floor(u);
        step();
      }
    });
  }

  async drawWeapon(id, toss=false) {
    this.setWeapon(id,toss);
    await this.animate(this.motion.clip === "Heave" ? 230 : 165, t => {
      const scale = 1 + 2.5*(t-1)**3 + 1.5*(t-1)**2;
      if (this.actor) this.actor.props.amount = scale;
      else this.fallback.style.scale = String(scale);
      this.draw("Idle", (this.time / 2) % 1);
    });
  }

  // 精确停在接触帧。受击、飘字与扣血共用该帧，收势与对方击退并行。
  async strike(name, ms, impact, marker = .5, travel) {
    const sample = t => {
      travel?.(t);
      this.draw(name, t);
    };
    await this.animate(ms*marker, t => sample(t*marker));
    if (this.skipCheck() || this.destroyed) return;
    const feedback = impact();
    if (name !== "Throw" && name !== "Puff") {
      await this.animate(name === "Jab" ? 36 : name === "Heave" ? 102 : 72, () => {});
    }
    await Promise.all([
      feedback,
      this.animate(ms*(1-marker), t => sample(marker + t*(1-marker))),
    ]);
  }

  punchStrike(hit) { return this.strike("Punch", 490, hit); }
  flurryStrike(index, hit) { return this.strike(index === 2 ? "Punch" : "Jab", index === 2 ? 340 : 226, hit); }
  propStrike(hit) { return this.strike(this.motion.clip, this.motion.ms, hit); }

  skySlamMotion(hit) {
    this.reach = .21;
    return this.strike("Slam", 850, hit, .72, t => {
      const air = Math.min(1, Math.max(0, (t-.16)/.56));
      // 腾空时头顶约在画布 22% 处，给上方的血条和回合牌留出空间。
      const clearance = this.anchor.offsetTop - this.anchor.parentElement.clientHeight * .16;
      const height = Math.max(0, Math.min(.34, .21 + clearance / this.body.clientHeight));
      this.move(ease(air), height * arc(air));
    });
  }

  async hitKnockback(heavy, slide, face = "pain") {
    this.setFace(face);
    const distance = heavy ? .145 : .09;
    let landed = false;
    await this.animate(heavy ? 470 : 365, t => {
      const weight = t < .31 ? ease(t/.31) : ease((1-t)/.69);
      this.move(0, distance * .45 * arc(Math.min(1,t/.54)), distance * weight);
      this.draw("Hit", t);
      if (!landed && t >= .54 && !this.skipCheck()) {
        landed = true;
        slide?.();
      }
    });
  }

  async dodgeBack() {
    await this.animate(435, t => {
      this.move(0, .155 * .25 * arc(t), .155 * arc(t));
      this.draw("Dodge", t);
    });
    this.setIdle(true);
  }

  async feignDeathRevive() {
    await this.playKO();
    this.knockout = null;
    await this.animate(440, t => this.draw("KO", 1-t));
  }

  playKO() {
    this.setFace("ko_cry");
    return this.knockout ??= this.animate(620, t => this.draw("KO", t));
  }

  async playVictory() {
    this.setFace("idle");
    await this.animate(940, t => this.draw("Victory", t));
    if (this.destroyed) return;
    // 结算弹窗展示期间继续保持欢呼姿势并持续转鼻子
    this.setIdle(false);
    let u = 1;
    let last = performance.now();
    const loop = now => {
      if (this.destroyed) return;
      const dt = Math.min(.08, Math.max(0, now - last) / 1000);
      last = now;
      this.time += dt;
      u += dt / .94;
      this.draw("Victory", u);
      this.idleFrame = requestAnimationFrame(loop);
    };
    this.idleFrame = requestAnimationFrame(loop);
  }
}
