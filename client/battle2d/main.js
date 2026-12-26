// 企鹅大乐斗 2D 独立演武场入口（当前实装 2 把真实 GPT 兵器：开山金锤 + 金月弯镰）

import { Battle2DEngine } from "./replay_engine.js";
import { SHOWCASE_REPLAY, FULL_MECHANICS_REPLAY, buildSingleDemoReplay } from "./demo_replays.js";
import { audio } from "./audio.js";

const canvas = document.getElementById("battle-canvas");
const telemetryEl = document.getElementById("telemetry-text");
const tickerEl = document.getElementById("battle-ticker");

let defenderVariant = "char_penguin_blue";
let lastReplay = SHOWCASE_REPLAY;

const engine = new Battle2DEngine(canvas, {
  assetBase: "assets",
  onTelemetry: ({ webpCount, kb, fps }) => {
    telemetryEl.textContent = `企鹅2D图集: ${webpCount} 张 WebP · 共 ${kb} KB · ${fps} FPS`;
  },
});

function runReplay(replay) {
  lastReplay = replay;
  const defName = defenderVariant === "char_penguin_gold" ? "金巾擂主" : "蓝巾企鹅";
  const cloned = {
    ...replay,
    defender: { ...replay.defender, name: replay === FULL_MECHANICS_REPLAY ? defName : replay.defender.name },
  };
  tickerEl.textContent = `▶ 正在播放标准战报 #${cloned.replay_id}（${cloned.events.length} 条战斗事件）`;
  engine.playReplay(cloned, {
    attackerVariant: "char_penguin_red",
    defenderVariant,
    onEvent: (_ev, text, idx, total) => {
      tickerEl.textContent = `(${idx + 1}/${total}) ${text}`;
    },
    onComplete: () => {
      if (cloned._previewOnly) {
        tickerEl.textContent = `✓ 试招完成：${cloned._title}（点击下方可切换兵器或播放完整对战演示）`;
      }
    },
  });
}

function bindUI() {
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode;
      const defName = defenderVariant === "char_penguin_gold" ? "金巾擂主" : "蓝巾企鹅";
      if (mode === "showcase") runReplay(SHOWCASE_REPLAY);
      else if (mode === "full") runReplay(FULL_MECHANICS_REPLAY);
      else if (mode === "hammer") runReplay(buildSingleDemoReplay(1006, defName));
      else if (mode === "sickle") runReplay(buildSingleDemoReplay(1008, defName));
    });
  });

  document.querySelectorAll("[data-rival]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-rival]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      defenderVariant = btn.dataset.rival;
      runReplay(lastReplay);
    });
  });

  document.querySelectorAll("[data-speed]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-speed]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      engine.setSpeed(parseFloat(btn.dataset.speed));
    });
  });

  document.getElementById("btn-skip").addEventListener("click", () => {
    engine.skip();
    tickerEl.textContent = "⏭ 已一键跳过并同步服务端最终血量与胜负结果";
  });

  const muteBtn = document.getElementById("btn-mute");
  muteBtn.addEventListener("click", () => {
    audio.muted = !audio.muted;
    muteBtn.textContent = audio.muted ? "🔇" : "🔊";
  });
}

(async () => {
  bindUI();
  await engine.init();
  runReplay(SHOWCASE_REPLAY);
})();

document.getElementById("stats").addEventListener("click", ({ currentTarget }) => {
  const pill = document.getElementById("telemetry-pill");
  pill.hidden = !pill.hidden;
  currentTarget.setAttribute("aria-pressed", String(!pill.hidden));
});
