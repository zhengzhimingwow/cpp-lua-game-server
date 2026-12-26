// 《企鹅大乐斗》正式 H5 战斗导演（基于原生 Canvas 2D Battle2DEngine，零 Three.js/GLB 开销）
import { Battle2DEngine, formatEventText } from "../../battle2d/replay_engine.js";
import { audio } from "../../battle2d/audio.js";
import { escapeHtml } from "../net/web.js";

let sharedEngine = null;
let sharedReady = null;

export function getShared2DEngine(canvas) {
  if (!sharedEngine) {
    sharedEngine = new Battle2DEngine(canvas, {
      assetBase: "./battle2d/assets",
      showCanvasHud: false, // 正式主界面使用 index.html 顶部商业血条 HUD
    });
    sharedReady = sharedEngine.init();
  }
  return { engine: sharedEngine, ready: sharedReady };
}

export function setBattleAudioMuted(muted) {
  audio.muted = Boolean(muted);
}

export class BattleDirector {
  constructor(dom) {
    this.dom = dom;
    this.speed = 1;
    this.skipRequested = false;
    this.running = false;
    this.trailTimers = [];
    const { engine, ready } = getShared2DEngine(dom.canvas);
    this.engine = engine;
    this.ready = ready;
  }

  destroy() {
    this.skipRequested = true;
    this.running = false;
    this.engine?.stop();
    this.trailTimers.forEach((id) => clearTimeout(id));
    this.trailTimers.length = 0;
  }

  setSpeed(mult) {
    this.speed = mult;
    this.engine?.setSpeed(mult);
  }

  requestSkip() {
    this.skipRequested = true;
    this.engine?.skip();
  }

  updateHp(side, hp, hpMax) {
    const pct = Math.max(0, Math.min(100, Math.round((hp / Math.max(1, hpMax)) * 100)));
    const bar = side === 1 ? this.dom.hpBarL : this.dom.hpBarR;
    const trail = side === 1 ? this.dom.hpTrailL : this.dom.hpTrailR;
    const txt = side === 1 ? this.dom.hpTxtL : this.dom.hpTxtR;
    bar.style.width = `${pct}%`;
    clearTimeout(this.trailTimers[side]);
    this.trailTimers[side] = setTimeout(() => {
      trail.style.width = `${pct}%`;
    }, 240 / Math.max(0.5, this.speed));
    txt.textContent = `${Math.ceil(hp)} / ${hpMax}`;
  }

  appendLog(text) {
    if (!this.dom.logList) return;
    const row = document.createElement("div");
    row.className = "log-line";
    row.innerHTML = escapeHtml(text);
    this.dom.logList.appendChild(row);
    this.dom.logList.scrollTop = this.dom.logList.scrollHeight;
  }

  async play(replay) {
    this.running = true;
    this.skipRequested = false;
    await this.ready;
    if (this.skipRequested) {
      this.running = false;
      return;
    }

    const atk = replay.attacker;
    const def = replay.defender;
    this.dom.nameL.textContent = `${atk.name} Lv.${atk.level}`;
    this.dom.nameR.textContent = `${def.name} Lv.${def.level}`;
    this.dom.logList.replaceChildren();
    this.dom.roundTag.textContent = "第 1 回合";

    const isPveBoss = replay.battle_type === 1;
    const rightAvatar = this.dom.avatarR;
    if (rightAvatar) {
      rightAvatar.src = isPveBoss
        ? "./battle2d/assets/avatar_penguin_gold.webp"
        : "./battle2d/assets/avatar_penguin_blue.webp";
    }

    this.updateHp(1, atk.hp_max, atk.hp_max);
    this.updateHp(2, def.hp_max, def.hp_max);

    this.engine.setSpeed(this.speed);
    await this.engine.playReplay(replay, {
      attackerVariant: "char_penguin_red",
      defenderVariant: isPveBoss ? "char_penguin_gold" : "char_penguin_blue",
      attackerOnLeft: true,
      onEvent: (_ev, text) => {
        this.appendLog(text);
      },
      onHpChange: (hp1, max1, hp2, max2) => {
        this.updateHp(1, hp1, max1);
        this.updateHp(2, hp2, max2);
      },
      onRoundChange: (round, bannerText) => {
        if (round > 0) this.dom.roundTag.textContent = `第 ${round} 回合 · ${bannerText}`;
        else this.dom.roundTag.textContent = bannerText;
      },
    });

    // 确保跳过或播完后最终血量 100% 与服务端战报一致
    const events = replay.events || [];
    const lastEv = events[events.length - 1];
    if (lastEv) {
      this.updateHp(1, lastEv.attacker_hp_after, atk.hp_max);
      this.updateHp(2, lastEv.defender_hp_after, def.hp_max);
      if (this.skipRequested && this.dom.logList.childElementCount < events.length) {
        this.dom.logList.replaceChildren();
        for (const ev of events) this.appendLog(formatEventText(ev, replay));
      }
    }
    this.running = false;
  }
}
