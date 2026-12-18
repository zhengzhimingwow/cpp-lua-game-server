// ============================================================================
// 《小象团团 · 街头乐斗》商业横版 H5 客户端主控逻辑
// ============================================================================

import { gameEndpoint, escapeHtml } from "./web.js";
import { GameSocket, ERROR_CODE } from "./proto_codec.js";
import { PVE_STAGES, WEAPONS, describeItem } from "./game_data.js";
import { tuantuanPortrait, weaponSVG } from "./svg_art.js";
import { BattleDirector } from "./battle_director.js";
import { practiceFor } from "./practice.js";
import { greet } from "./tuantuan/companion.js";
import { sfx } from "./sfx.js";

const $ = (id) => document.getElementById(id);

const state = {
  profile: null,
  busy: false,
  staminaTimer: null,
  activeTab: "pve",
  stageUses: new Map(),
  stagePrice: null,
  stagePeriod: "",
  stageTimer: null,
  pvpTargets: [],
  pvpNextRefreshAt: 0,
  records: [],
  pendingRevengeCount: 0,
  lastPracticeId: 0,
};

let director = null;
let battleSpeed = 1;
const titleActors = [];
let lobbyActor = null;

function toast(msg, tone = "info") {
  const el = $("toast");
  el.textContent = msg;
  el.className = `toast show ${tone}`;
  clearTimeout(el._tid);
  el._tid = setTimeout(() => el.classList.remove("show"), 2600);
}

const COIN_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#ffcf24" stroke="#8f4300" stroke-width="2"/><circle cx="12" cy="12" r="6.8" fill="#ffe873" stroke="#d97700" stroke-width="1.4"/><text x="12" y="15.5" text-anchor="middle" font-size="10" font-weight="900" fill="#8f4300">¥</text></svg>';
const MEDAL_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12,2 15,8.5 22,9.3 16.8,14 18.2,21 12,17.6 5.8,21 7.2,14 2,9.3 9,8.5" fill="#46e0ff" stroke="#0b4f82" stroke-width="1.8"/></svg>';
const SOUND_ON_SVG = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.48 4.48 0 0 0 2.5-4zm0-8.5v2.06A7 7 0 0 1 19 12a7 7 0 0 1-2.5 5.44v2.06A9 9 0 0 0 21 12a9 9 0 0 0-4.5-8.5z"/></svg>';
const SOUND_OFF_SVG = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3 3.5-3.5-1.4-1.4L15 10.6l-3.6-3.5L10 8.5 13.6 12 10 15.5l1.4 1.4 3.6-3.5 3.6 3.5 1.4-1.4L16.5 12z"/></svg>';

const sock = new GameSocket({
  onStatus(status, text) {
    if (status !== "connected") clearTimeout(state.stageTimer);
    const dot = $("conn-dot");
    dot.className = `conn-dot ${status}`;
    const shortLabel = status === "connected" ? "已连接" : status === "connecting" ? "连接中" : "未连接";
    $("conn-text").textContent = shortLabel;
    $("conn-pill").title = text || shortLabel;
  },
  onError(err) {
    state.busy = false;
    const msg = ERROR_CODE[err.code] || `错误码 ${err.code}`;
    toast(msg, "error");
    if (state.profile && [220, 221, 222].includes(err.code)) refreshStageUses();
    if (err.code === 204 && state.profile) {
      openUpgradeModalIfNeeded();
    }
  },
  async onMessage(name, payload) {
    if (name === "S2C_DevLogin") {
      state.busy = false;
      state.profile = payload.profile;
      state.stageUses.clear();
      state.stagePrice = null;
      closeOverlays();
      showScreen("lobby");
      renderLobby();
      toast(payload.is_new_user ? "🎉 创角成功！欢迎来到街头乐斗！" : "👋 欢迎回来，街头霸主！");
      openUpgradeModalIfNeeded();
      sock.send("C2S_BattleRecordList", {});
      $("item-list").replaceChildren();
      sock.send("C2S_ItemList", {});
      refreshStageUses();
    } else if (name === "S2C_CounterList" && payload.counter_id === 1) {
      state.stageUses = new Map(payload.usages.map(u => [Number(u.scope_id), u]));
      state.stagePrice = payload.price;
      state.stagePeriod = ["", "今日", "本周", "本期"][payload.reset_type];
      clearTimeout(state.stageTimer);
      const seconds = Number(payload.reset_at - payload.server_time);
      state.stageTimer = setTimeout(refreshStageUses, Math.min(86400, Math.max(1, seconds)) * 1000);
      renderStages(state.profile);
    } else if (name === "S2C_ItemList") {
      renderItems(payload.items || []);
    } else if (name === "S2C_FighterInfo") {
      state.profile = payload.profile;
      renderLobby();
      refreshStageUses();
    } else if (name === "S2C_PveChallenge" || name === "S2C_PvpChallenge") {
      await handleBattleResult(payload, name === "S2C_PvpChallenge");
    } else if (name === "S2C_ChooseUpgrade") {
      state.busy = false;
      const item = describeItem(payload.chosen_id);
      sfx.play("levelup");
      toast(`✨ 领悟成功：【${item.name}】！`, "success");
      state.profile = payload.profile;
      renderLobby();
      if (state.profile.pending_upgrade && state.profile.pending_upgrade.remaining_count > 0) {
        renderUpgradeModal();
      } else {
        $("upgrade-modal").classList.add("hidden");
      }
    } else if (name === "S2C_PvpTargetList") {
      state.busy = false;
      state.pvpTargets = payload.targets || [];
      state.pvpNextRefreshAt = Number(payload.next_refresh_at || 0);
      renderPvpTargets();
    } else if (name === "S2C_BattleRecordList") {
      state.busy = false;
      state.records = payload.records || [];
      state.pendingRevengeCount = payload.pending_revenge_count || 0;
      renderRevengeBadge();
      renderRecords();
    } else if (name === "S2C_GetBattleReplay") {
      await handleReplayPlayback(payload.replay);
    }
  },
});

function showScreen(name) {
  $("screen-login").classList.toggle("hidden", name !== "login");
  $("screen-lobby").classList.toggle("hidden", name !== "lobby");
  if (name === "lobby") {
    // 释放标题页的两个 WebGL 上下文，挂载大厅 3D 主角展台。
    while (titleActors.length) titleActors.pop()?.dispose();
    if (!lobbyActor) {
      greet($("lobby-tuantuan"), { rival: false, yaw: .34, span: 5.5, center: 2.15 })
        .then(handle => { lobbyActor = handle; })
        .catch(e => console.warn("大厅团团使用静态立绘", e));
    }
  }
}

function openOverlay(id, focusId) {
  closeOverlays();
  $(id).classList.remove("hidden");
  if (focusId) $(focusId)?.focus();
}

function closeOverlays() {
  $("training-overlay").classList.add("hidden");
  $("login-overlay").classList.add("hidden");
}

async function doLogin() {
  if (state.busy || director) return;
  const wsUrl = $("input-ws").value.trim();
  const account = $("input-account").value.trim();
  const name = $("input-name").value.trim() || account;
  if (!account) return toast("请输入账号", "error");

  state.busy = true;
  try {
    await sock.connect(wsUrl);
    sock.send("C2S_DevLogin", {
      server_id: 1,
      account,
      name,
    });
  } catch (e) {
    state.busy = false;
    toast("连接游戏服失败，请检查服务地址和网络", "error");
  }
}

// ==================== 大厅渲染 ====================
function renderItems(items) {
  const box = $("item-list");
  if (!items.length) {
    box.innerHTML = `<span>${COIN_SVG}金币 <b>0</b></span>`;
    return;
  }
  box.replaceChildren(...items.map(item => {
    const label = document.createElement("span");
    label.innerHTML = item.item_id === 1 ? COIN_SVG : MEDAL_SVG;
    const count = document.createElement("b");
    count.textContent = item.quantity.toString();
    label.append(item.name, count);
    return label;
  }));
}

function renderLobby() {
  const p = state.profile;
  if (!p) return;
  $("hero-name").textContent = p.name;
  $("hero-level").textContent = `Lv.${p.level}`;
  $("hero-power").textContent = p.combat_power.toString();

  const need = Number(p.next_level_exp);
  const exp = Number(p.exp);
  const expPct = need > 0 ? Math.min(100, Math.round((exp / need) * 100)) : 100;
  $("exp-bar").style.width = `${expPct}%`;
  $("exp-text").textContent = need > 0 ? `${exp}/${need}` : "MAX";

  const s = p.stats || {};
  $("stat-grid").innerHTML = `
    <div class="stat-box primary"><span>❤️ 生命</span><b>${s.hp_max || 0}</b></div>
    <div class="stat-box primary"><span>💪 力量</span><b>${s.str || 0}</b></div>
    <div class="stat-box primary"><span>💨 敏捷</span><b>${s.agi || 0}</b></div>
    <div class="stat-box primary"><span>⚡ 速度</span><b>${s.spd || 0}</b></div>
    <div class="stat-box"><span>闪避</span><b>${((s.dodge_rate || 0) / 100).toFixed(1)}%</b></div>
    <div class="stat-box"><span>暴击</span><b>${((s.crit_rate || 0) / 100).toFixed(1)}%</b></div>
    <div class="stat-box"><span>连击</span><b>${((s.combo_rate || 0) / 100).toFixed(1)}%</b></div>
    <div class="stat-box"><span>反击</span><b>${((s.counter_rate || 0) / 100).toFixed(1)}%</b></div>
  `;

  updateStaminaDisplay();
  renderPendingBanner();
  renderArsenal(p);
  renderStages(p);
  renderRevengeBadge();
}

function switchTab(tab) {
  state.activeTab = tab;
  for (const key of ["pve", "pvp", "records", "arsenal"]) {
    $(`tab-${key}`).classList.toggle("active", tab === key);
    $(`panel-${key}`).classList.toggle("hidden", tab !== key);
  }
  if (tab === "pve" && state.profile) refreshStageUses();
  if (tab === "pvp" && state.profile) {
    sock.send("C2S_PvpTargetList", { refresh: false });
  } else if (tab === "records" && state.profile) {
    sock.send("C2S_BattleRecordList", {});
  }
}

function renderRevengeBadge() {
  const dot = $("revenge-dot");
  if (state.pendingRevengeCount > 0) {
    dot.textContent = String(state.pendingRevengeCount);
    dot.classList.remove("hidden");
  } else {
    dot.classList.add("hidden");
  }
}

function renderPvpTargets() {
  const box = $("pvp-list");
  if (!state.pvpTargets.length) {
    box.innerHTML = '<div class="empty-tip">暂无匹配对手，点击上方“换一批”刷新天台对手</div>';
    return;
  }
  box.innerHTML = state.pvpTargets.map((t, idx) => {
    const maxed = !t.is_bot && t.period_attacked >= t.period_limit;
    return `
      <article class="stage-card ${maxed ? "locked" : ""}">
        <div class="stage-card-top">
          <div class="stage-avatar">${tuantuanPortrait(true)}</div>
          <div class="stage-info">
            <div class="stage-badges">
              <span class="stage-lv">Lv.${t.level}</span>
              ${t.is_bot ? '<span class="badge-bot">街头路人</span>' : '<span class="badge-real">真人镜像</span>'}
            </div>
            <div class="stage-name">${escapeHtml(t.name)}</div>
            <div class="stage-metrics">
              <span>🔥 战力 <b>${t.combat_power.toString()}</b></span>
              <span>${!t.is_bot ? `已挑战 ${t.period_attacked}/${t.period_limit}` : "胜 +30 EXP"}</span>
            </div>
          </div>
        </div>
        <div class="stage-card-foot">
          <div class="quota-pills">
            <span class="quota-pill">${t.is_bot ? "无限切磋" : `本周期 ${t.period_attacked}/${t.period_limit}`}</span>
          </div>
          <button class="btn-fight btn-pvp-go" data-idx="${idx}" ${maxed ? "disabled" : ""}>
            ${maxed ? "已达上限" : "⚔️ 揍他 -10⚡"}
          </button>
        </div>
      </article>
    `;
  }).join("");

  box.querySelectorAll(".btn-pvp-go").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy) return;
      const t = state.pvpTargets[Number(btn.dataset.idx)];
      state.busy = true;
      sock.send("C2S_PvpChallenge", {
        target_uid: t.target_uid,
        bot_seed: t.bot_seed,
        revenge_record_id: 0n,
      });
    };
  });
}

function renderRecords() {
  const box = $("record-list");
  if (!state.records.length) {
    box.innerHTML = '<div class="empty-tip">还没有战报记录，快去“街头踢馆”或“异步乐斗”打一场吧！</div>';
    return;
  }
  box.innerHTML = state.records.map((r, idx) => {
    const timeStr = new Date(Number(r.created_at) * 1000).toLocaleTimeString("zh-CN", { hour12: false });
    const roleTag = r.battle_type === 1 ? "街头踢馆" : (r.is_attacker ? "主动出击" : "遭人偷袭");
    return `
      <article class="record-card ${r.is_win ? "win" : "lose"}">
        <div class="result-stamp ${r.is_win ? "win" : "lose"}">${r.is_win ? "胜" : "败"}</div>
        <div class="stage-avatar">${tuantuanPortrait(r.is_attacker)}</div>
        <div class="stage-info">
          <div class="stage-badges">
            <span class="stage-name">${escapeHtml(r.opponent_name)}</span>
            <span class="stage-lv">Lv.${r.opponent_level}</span>
            <span class="mini-badge">${roleTag} · ${timeStr}</span>
          </div>
          <div class="record-summary">${escapeHtml(r.summary_text)}</div>
        </div>
        <div class="record-actions">
          <button class="btn-replay" data-idx="${idx}">▶ 回放</button>
          ${r.can_revenge ? `<button class="btn-revenge" data-idx="${idx}">🔥 复仇 -5⚡</button>` : ""}
        </div>
      </article>
    `;
  }).join("");

  box.querySelectorAll(".btn-replay").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy) return;
      const r = state.records[Number(btn.dataset.idx)];
      state.busy = true;
      sock.send("C2S_GetBattleReplay", { replay_id: r.replay_id });
    };
  });
  box.querySelectorAll(".btn-revenge").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy) return;
      const r = state.records[Number(btn.dataset.idx)];
      state.busy = true;
      sock.send("C2S_PvpChallenge", {
        target_uid: r.opponent_uid,
        bot_seed: 0,
        revenge_record_id: r.record_id,
      });
    };
  });
}

function updateStaminaDisplay() {
  const p = state.profile;
  if (!p) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const nextAt = Number(p.next_stamina_at);
  $("stamina-val").textContent = `${p.stamina}/${p.stamina_max}`;
  if (p.stamina >= p.stamina_max || nextAt <= 0) {
    $("stamina-cd").textContent = "已满";
  } else {
    const left = Math.max(0, nextAt - nowSec);
    const m = String(Math.floor(left / 60)).padStart(2, "0");
    const s = String(left % 60).padStart(2, "0");
    $("stamina-cd").textContent = `+1 ${m}:${s}`;
  }
}

function renderPendingBanner() {
  const pend = state.profile?.pending_upgrade;
  const btn = $("btn-open-upgrade");
  if (pend && pend.remaining_count > 0) {
    btn.classList.remove("hidden");
    btn.textContent = `🎁 领悟三选一 (${pend.remaining_count})`;
  } else {
    btn.classList.add("hidden");
  }
}

function renderArsenal(p) {
  const weapons = p.weapon_ids || [];
  const skills = p.skill_ids || [];
  const items = [...weapons, ...skills];
  $("arsenal-count").textContent = String(items.length);
  $("arsenal-summary").textContent = `武器 ${weapons.length} · 技能 ${skills.length}`;

  // 主角身旁的快速可视化武库图标条
  const dock = $("showcase-loadout");
  const preview = items.slice(0, 5);
  dock.innerHTML = preview.map((id) => {
    const d = describeItem(id);
    return `<button type="button" class="loadout-pip ${d.kind}" title="${escapeHtml(d.name)}：${escapeHtml(d.desc)}">${weaponSVG(id)}</button>`;
  }).join("") + (items.length > 5 ? `<button type="button" class="loadout-more">+${items.length - 5}</button>` : "");
  dock.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => switchTab("arsenal");
  });

  const box = $("arsenal-list");
  if (!items.length) {
    box.innerHTML = '<div class="empty-tip">升级触发三选一，收集你的搞笑街头神装！</div>';
    return;
  }
  box.innerHTML = items.map((id) => {
    const d = describeItem(id);
    return `
      <article class="arsenal-card ${d.kind}">
        <div class="arsenal-icon">${weaponSVG(id)}</div>
        <div class="arsenal-meta">
          <div class="arsenal-title">${escapeHtml(d.name)} <span class="mini-badge">${escapeHtml(d.badge)}</span></div>
          <div class="arsenal-desc">${escapeHtml(d.desc)}</div>
        </div>
      </article>
    `;
  }).join("");
}

function refreshStageUses() {
  if (sock.ws?.readyState !== WebSocket.OPEN) return;
  sock.send("C2S_CounterList", { counter_id: 1, scope_ids: PVE_STAGES.map(st => st.id) });
}

function renderStages(p) {
  const list = $("stage-list");
  const maxUnlocked = p.pve_max_cleared + 1;
  list.innerHTML = PVE_STAGES.map((st) => {
    const cleared = st.id <= p.pve_max_cleared;
    const locked = st.id > maxUnlocked;
    const frontier = st.id === maxUnlocked;
    const uses = state.stageUses.get(st.id);
    const exhausted = uses && !uses.free_left && !uses.paid_left;
    const paid = uses && !uses.free_left && uses.paid_left > 0;
    return `
      <article class="stage-card ${locked ? "locked" : ""} ${cleared ? "cleared" : ""} ${frontier ? "frontier" : ""}">
        <div class="stage-card-top">
          <div class="stage-avatar">${tuantuanPortrait(true)}</div>
          <div class="stage-info">
            <div class="stage-badges">
              <span class="stage-num">第${st.id}关</span>
              <span class="stage-lv">Lv.${st.level}</span>
              ${cleared ? '<span class="tag-cleared">✓ 已通关</span>' : frontier ? '<span class="tag-next">当前目标</span>' : ""}
            </div>
            <div class="stage-name">${escapeHtml(st.name)}</div>
            <div class="stage-metrics">
              <span>❤️ ${st.hp}</span>
              <span>★ +${st.win_exp} EXP</span>
              ${!cleared ? `<span>首通 <b>+${st.first_exp}</b></span>` : `<span>${escapeHtml(st.tag)}</span>`}
            </div>
          </div>
        </div>
        <div class="stage-card-foot">
          <div class="quota-pills">
            ${!locked && uses
              ? `<span class="quota-pill">${state.stagePeriod}免费 ${uses.free_left}</span><span class="quota-pill">付费 ${uses.paid_left}</span>`
              : `<span class="quota-pill">${escapeHtml(st.tag)}</span>`}
          </div>
          <button class="btn-fight ${paid ? "paid" : ""}" data-stage="${st.id}" ${locked || exhausted ? "disabled" : ""}>
            ${locked ? "🔒 未解锁" : exhausted ? "次数用尽" : paid ? `${COIN_SVG} 付费战` : "⚔️ 开打"}
          </button>
        </div>
      </article>
    `;
  }).join("");

  list.querySelectorAll(".btn-fight").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy) return;
      const stageId = Number(btn.dataset.stage);
      const uses = state.stageUses.get(stageId);
      const req = { stage_id: stageId };
      if (uses && !uses.free_left) {
        const price = state.stagePrice;
        if (!price || !uses.paid_left) return;
        if (!window.confirm(`第${stageId}关免费次数已用完。消耗 ${price.quantity} ${price.name} 和 10 体力挑战一次？`)) return;
        req.confirmed_cost = { item_id: price.item_id, quantity: price.quantity };
      }
      state.busy = true;
      try {
        sock.send("C2S_PveChallenge", req);
      } catch (e) {
        state.busy = false;
        toast(e.message, "error");
      }
    };
  });
}

// ==================== 战斗演出与结算 ====================
function setBattleLogOpen(open) {
  $("battle-log").classList.toggle("hidden", !open);
  $("btn-log").setAttribute("aria-pressed", String(open));
}

async function playBattle(replay, practice = false) {
  $("battle-result").classList.add("hidden");
  $("btn-replay-practice").classList.toggle("hidden", !practice);
  setBattleLogOpen(false);
  $("battle-modal").classList.remove("hidden");
  document.querySelector("main").inert = true;
  $("btn-skip").disabled = false;
  $("btn-speed").focus();
  try {
    director = createDirector();
    director.setSpeed(battleSpeed);
    await director.play(replay);
  } catch (err) {
    if (practice) throw err;
    console.error(err);
    toast("动画加载失败，已直接显示战报结果", "error");
  } finally {
    $("btn-skip").disabled = true;
  }
}

function closeBattle() {
  director?.destroy();
  director = null;
  setBattleLogOpen(false);
  $("battle-modal").classList.add("hidden");
  document.querySelector("main").inert = false;
  if (state.profile) openUpgradeModalIfNeeded();
  else $("btn-practice").focus();
}

async function playPractice(propId = 0) {
  if (state.profile || state.busy || director) return;
  closeOverlays();
  state.lastPracticeId = propId;
  const replay = practiceFor(propId);
  try {
    await playBattle(replay, true);
  } catch (err) {
    closeBattle();
    console.error(err);
    toast("试玩加载失败，请刷新后重试", "error");
    return;
  }
  $("result-title").textContent = propId ? WEAPONS[propId].name : `${replay.attacker.name}赢啦！`;
  $("result-title").className = "win";
  $("result-detail").textContent = propId ? "道具试招 · 伤害仅供演示" : "本场为离线试玩，无消耗和奖励。";
  $("btn-close-battle").textContent = "返回主界面";
  $("battle-result").classList.remove("hidden");
}

async function handleBattleResult(payload, isPvp = false) {
  await playBattle(payload.replay);

  state.profile = payload.profile;
  state.busy = false;
  renderLobby();
  if (sock.ws?.readyState === WebSocket.OPEN) {
    sock.send("C2S_ItemList", {});
    if (!isPvp) refreshStageUses();
    if (isPvp) {
      sock.send("C2S_BattleRecordList", {});
      if (state.activeTab === "pvp") sock.send("C2S_PvpTargetList", { refresh: false });
    }
  }

  const rw = payload.reward;
  const won = payload.replay.winner_side === 1;
  const leveledUp = rw.level_after > rw.level_before;
  if (leveledUp) sfx.play("levelup");

  const isRevenge = payload.replay.battle_type === 3;
  $("result-title").textContent = won
    ? (isRevenge ? "🔥 复仇大捷！" : "🏆 街头大捷！")
    : "😵 惨遭暴打！";
  $("result-title").className = won ? "win" : "lose";
  $("result-detail").innerHTML = `
    <div>获得经验：<b>+${rw.exp_gained.toString()} EXP</b> ${rw.first_clear ? '<span class="badge-first">首通奖励!</span>' : ""}${isRevenge && won ? '<span class="badge-first">复仇加成 +15!</span>' : ""}</div>
    ${leveledUp ? `<div class="lv-up-line">🎉 升级啦！Lv.${rw.level_before} → Lv.${rw.level_after}${rw.stamina_refilled ? "（体力已回满 100！）" : ""}</div>` : ""}
  `;
  const gains = document.createElement("div");
  gains.textContent = rw.items.map(item => `${item.name} +${item.quantity}`).join(" · ");
  if (rw.items_capped) gains.append("（部分物品已达上限）");
  $("result-detail").append(gains);
  $("btn-close-battle").textContent =
    state.profile.pending_upgrade?.remaining_count > 0 ? "🎁 开启升级三选一！" : "返回大厅";
  $("battle-result").classList.remove("hidden");
}

async function handleReplayPlayback(replay) {
  await playBattle(replay);
  state.busy = false;

  $("result-title").textContent = "📺 战报回放结束";
  $("result-title").className = "win";
  $("result-detail").innerHTML = `<div>${escapeHtml(replay.attacker.name)} VS ${escapeHtml(replay.defender.name)} · 胜者：<b>${escapeHtml(replay.winner_side === 1 ? replay.attacker.name : replay.defender.name)}</b></div>`;
  $("btn-close-battle").textContent = "关闭回放";
  $("battle-result").classList.remove("hidden");
}

// ==================== 升级三选一盲盒弹窗 ====================
function openUpgradeModalIfNeeded() {
  const pend = state.profile?.pending_upgrade;
  if (pend && pend.remaining_count > 0 && pend.option_ids.length > 0) {
    renderUpgradeModal();
    $("upgrade-modal").classList.remove("hidden");
  }
}

function renderUpgradeModal() {
  const pend = state.profile.pending_upgrade;
  $("upgrade-sub").textContent = `剩余领悟次数：${pend.remaining_count}（选完后才可继续开打）`;
  const grid = $("upgrade-cards");
  grid.innerHTML = pend.option_ids.map((id) => {
    const d = describeItem(id);
    return `
      <button type="button" class="upgrade-card ${d.kind}" data-id="${id}">
        <div class="up-badge">${escapeHtml(d.badge)}</div>
        <div class="up-icon">${weaponSVG(id)}</div>
        <div class="up-name">${escapeHtml(d.name)}</div>
        <div class="up-desc">${escapeHtml(d.desc)}</div>
        <div class="up-cta">点击领悟</div>
      </button>
    `;
  }).join("");

  grid.querySelectorAll(".upgrade-card").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy) return;
      state.busy = true;
      grid.querySelectorAll(".upgrade-card").forEach((b) => (b.disabled = true));
      sock.send("C2S_ChooseUpgrade", { chosen_id: Number(btn.dataset.id) });
    };
  });
}

// ==================== 道场试招面板同步 ====================
function syncTrainingPreview(id) {
  const item = WEAPONS[id] || WEAPONS[1005];
  $("practice-prop").value = String(item.id);
  $("training-icon").innerHTML = weaponSVG(item.id);
  $("training-weapon-name").textContent = item.name;
  $("training-weapon-tag").textContent = `武器 · ${item.category}`;
  $("practice-desc").textContent = `${item.desc} —— ${item.flavor}`;
  $("training-chips").querySelectorAll(".prop-chip").forEach(chip => {
    chip.classList.toggle("active", Number(chip.dataset.id) === item.id);
  });
}

// ==================== 初始化绑定 ====================
function createDirector() {
  return new BattleDirector({
    stage: $("battle-stage"),
    fxLayer: $("fx-layer"),
    banner: $("stage-banner"),
    roundTag: $("round-tag"),
    logList: $("battle-log"),
    fighterL: $("fighter-left"),
    fighterR: $("fighter-right"),
    bodyL: $("body-left"),
    bodyR: $("body-right"),
    shadowL: $("shadow-left"),
    shadowR: $("shadow-right"),
    statusL: $("status-left"),
    statusR: $("status-right"),
    nameL: $("name-left"),
    nameR: $("name-right"),
    hpBarL: $("hp-bar-left"),
    hpBarR: $("hp-bar-right"),
    hpTrailL: $("hp-trail-left"),
    hpTrailR: $("hp-trail-right"),
    hpTxtL: $("hp-txt-left"),
    hpTxtR: $("hp-txt-right"),
  });
}

window.addEventListener("DOMContentLoaded", () => {
  $("input-ws").value = gameEndpoint(window.location.href);
  $("hero-avatar").innerHTML = tuantuanPortrait();

  // 初始化 15 件试招道具下拉框 + 可视化图标格
  const picker = $("practice-prop");
  const group = picker.querySelector("optgroup");
  const chips = $("training-chips");
  for (const item of Object.values(WEAPONS)) {
    group.append(new Option(`${item.name}（${item.category}）`, item.id));
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "prop-chip";
    chip.dataset.id = String(item.id);
    chip.title = item.name;
    chip.innerHTML = weaponSVG(item.id);
    chip.onclick = () => syncTrainingPreview(item.id);
    chips.append(chip);
  }
  picker.onchange = () => syncTrainingPreview(Number(picker.value));
  syncTrainingPreview(1005);

  // 主菜单与浮层控制
  $("btn-practice").onclick = () => playPractice(0);
  $("btn-training").onclick = () => openOverlay("training-overlay", "btn-drill");
  $("btn-close-training").onclick = closeOverlays;
  $("training-overlay").onclick = (e) => { if (e.target === $("training-overlay")) closeOverlays(); };
  $("btn-drill").onclick = () => playPractice(Number($("practice-prop").value));

  $("btn-adventure").onclick = () => openOverlay("login-overlay", "input-account");
  $("btn-exit-login").onclick = closeOverlays;
  $("login-overlay").onclick = (e) => { if (e.target === $("login-overlay")) closeOverlays(); };
  $("login-form").onsubmit = (event) => {
    event.preventDefault();
    doLogin();
  };

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeOverlays();
  });

  // 战斗播放控制
  $("btn-replay-practice").onclick = () => {
    const id = state.lastPracticeId;
    closeBattle();
    playPractice(id);
  };
  $("btn-speed").onclick = () => {
    battleSpeed = battleSpeed === 1 ? 2 : 1;
    director?.setSpeed(battleSpeed);
    $("btn-speed").textContent = `${battleSpeed}x 倍速`;
  };
  $("btn-log").onclick = () => {
    const open = $("battle-log").classList.contains("hidden");
    setBattleLogOpen(open);
  };
  $("btn-skip").onclick = () => director?.requestSkip();
  $("btn-close-battle").onclick = closeBattle;

  // 大厅控制
  $("btn-open-upgrade").onclick = openUpgradeModalIfNeeded;
  $("tab-pve").onclick = () => switchTab("pve");
  $("tab-pvp").onclick = () => switchTab("pvp");
  $("tab-records").onclick = () => switchTab("records");
  $("tab-arsenal").onclick = () => switchTab("arsenal");
  $("btn-pvp-refresh").onclick = () => {
    if (state.profile) sock.send("C2S_PvpTargetList", { refresh: true });
  };
  $("btn-rec-refresh").onclick = () => {
    if (state.profile) sock.send("C2S_BattleRecordList", {});
  };
  $("btn-refresh").onclick = () => {
    if (state.profile) sock.send("C2S_FighterInfo", {});
  };
  $("btn-items").onclick = () => {
    if (state.profile) sock.send("C2S_ItemList", {});
  };
  $("btn-mute").onclick = () => {
    sfx.muted = !sfx.muted;
    $("btn-mute").innerHTML = `${sfx.muted ? SOUND_OFF_SVG : SOUND_ON_SVG}<span class="mute-label">${sfx.muted ? "音效关" : "音效开"}</span>`;
  };

  state.staminaTimer = setInterval(updateStaminaDisplay, 1000);

  // 挂载标题页天台双团团 3D 骨骼待机与互动
  const heroBtn = document.querySelector(".companion-art");
  const rivalBtn = document.querySelector(".companion-rival");
  greet(heroBtn, { rival: false, yaw: .52 })
    .then(h => { if (h) titleActors.push(h); })
    .catch(e => console.warn("明黄团团待机使用静态立绘", e));
  greet(rivalBtn, { rival: true, yaw: -.52 })
    .then(h => { if (h) titleActors.push(h); })
    .catch(e => console.warn("青柠团团待机使用静态立绘", e));
});
