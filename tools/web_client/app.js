// ============================================================================
// 《小象团团 · 街头乐斗》H5 客户端主控逻辑
// ============================================================================

import { gameEndpoint, escapeHtml } from "./web.js";
import { GameSocket, ERROR_CODE } from "./proto_codec.js";
import { PVE_STAGES, WEAPONS, describeItem } from "./game_data.js";
import { tuantuanPortrait, weaponSVG } from "./svg_art.js";
import { BattleDirector } from "./battle_director.js";
import { practiceFor } from "./practice.js";
import { greet } from "./tuantuan/companion.js";
import { createMeadow } from "./tuantuan/meadow.js";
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
};

let director = null;
let battleSpeed = 1;

function toast(msg, tone = "info") {
  const el = $("toast");
  el.textContent = msg;
  el.className = `toast show ${tone}`;
  clearTimeout(el._tid);
  el._tid = setTimeout(() => el.classList.remove("show"), 2600);
}

const sock = new GameSocket({
  onStatus(status, text) {
    if (status !== "connected") clearTimeout(state.stageTimer);
    const dot = $("conn-dot");
    dot.className = `conn-dot ${status}`;
    $("conn-text").textContent = text;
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
      showScreen("lobby");
      renderLobby();
      toast(payload.is_new_user ? "🎉 创角成功！欢迎来到街头乐斗！" : "👋 欢迎回来，街头霸主！");
      openUpgradeModalIfNeeded();
      // 登录即自动拉一次战报，亮起被偷袭复仇红点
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
      $("item-list").replaceChildren(...payload.items.map(item => {
        const label = document.createElement("span");
        const count = document.createElement("b");
        count.textContent = item.quantity.toString();
        label.append(item.name, count);
        return label;
      }));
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
  $("exp-text").textContent = need > 0 ? `EXP ${exp} / ${need}` : "已满级";

  // 4 维与二级属性面板
  const s = p.stats || {};
  $("stat-grid").innerHTML = `
    <div class="stat-box"><span>生命</span><b>${s.hp_max || 0}</b></div>
    <div class="stat-box"><span>力量</span><b>${s.str || 0}</b></div>
    <div class="stat-box"><span>敏捷</span><b>${s.agi || 0}</b></div>
    <div class="stat-box"><span>速度</span><b>${s.spd || 0}</b></div>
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
  $("tab-pve").classList.toggle("active", tab === "pve");
  $("tab-pvp").classList.toggle("active", tab === "pvp");
  $("tab-records").classList.toggle("active", tab === "records");
  $("panel-pve").classList.toggle("hidden", tab !== "pve");
  $("panel-pvp").classList.toggle("hidden", tab !== "pvp");
  $("panel-records").classList.toggle("hidden", tab !== "records");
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
    box.innerHTML = '<div class="empty-tip">暂无匹配对手，点击上方“换一批对手”</div>';
    return;
  }
  box.innerHTML = state.pvpTargets.map((t, idx) => {
    const maxed = !t.is_bot && t.period_attacked >= t.period_limit;
    return `
      <div class="stage-row ${maxed ? "locked" : ""}">
        <div class="stage-avatar">${tuantuanPortrait(true)}</div>
        <div class="stage-info">
          <div class="stage-title">
            ${escapeHtml(t.name)}
            <span class="stage-lv">Lv.${t.level}</span>
            ${t.is_bot ? '<span class="badge-bot">街头路人</span>' : '<span class="badge-real">真人镜像</span>'}
          </div>
          <div class="stage-sub">战力 <b style="color:#ffd166;">${t.combat_power.toString()}</b>${!t.is_bot ? ` · 本周期已揍 ${t.period_attacked}/${t.period_limit}` : " · 胜 +30 EXP"}</div>
        </div>
        <button class="btn-fight btn-pvp-go" data-idx="${idx}" ${maxed ? "disabled" : ""}>
          ${maxed ? "今日已达上限" : "⚔️ 揍他 (-10体)"}
        </button>
      </div>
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
    box.innerHTML = '<div class="empty-tip">还没有乐斗战报，快去“异步乐斗”找个对手练练手吧！</div>';
    return;
  }
  box.innerHTML = state.records.map((r, idx) => {
    const timeStr = new Date(Number(r.created_at) * 1000).toLocaleTimeString("zh-CN", { hour12: false });
    const roleTag = r.is_attacker ? "主动出击" : "遭人偷袭";
    return `
      <div class="stage-row">
        <div class="stage-avatar">${tuantuanPortrait(r.is_attacker)}</div>
        <div class="stage-info">
          <div class="stage-title">
            ${escapeHtml(r.opponent_name)}
            <span class="stage-lv">Lv.${r.opponent_level}</span>
            <span class="${r.is_win ? "badge-win" : "badge-lose"}">${r.is_win ? "胜" : "败"}</span>
            <span class="mini-badge">${roleTag} · ${timeStr}</span>
          </div>
          <div class="stage-sub">${escapeHtml(r.summary_text)}</div>
        </div>
        <div class="record-actions">
          <button class="btn-replay" data-idx="${idx}">📺 回放</button>
          ${r.can_revenge ? `<button class="btn-revenge" data-idx="${idx}">🔥 复仇 (-5体)</button>` : ""}
        </div>
      </div>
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
  $("stamina-val").textContent = `${p.stamina} / ${p.stamina_max}`;
  if (p.stamina >= p.stamina_max || nextAt <= 0) {
    $("stamina-cd").textContent = "已回满";
  } else {
    const left = Math.max(0, nextAt - nowSec);
    const m = String(Math.floor(left / 60)).padStart(2, "0");
    const s = String(left % 60).padStart(2, "0");
    $("stamina-cd").textContent = `+1 (${m}:${s})`;
  }
}

function renderPendingBanner() {
  const pend = state.profile?.pending_upgrade;
  const btn = $("btn-open-upgrade");
  if (pend && pend.remaining_count > 0) {
    btn.classList.remove("hidden");
    btn.textContent = `🎁 还有 ${pend.remaining_count} 次升级盲盒待领悟（点击三选一）`;
  } else {
    btn.classList.add("hidden");
  }
}

function renderArsenal(p) {
  const box = $("arsenal-list");
  const items = [...(p.weapon_ids || []), ...(p.skill_ids || [])];
  $("arsenal-count").textContent = `武器 ${(p.weapon_ids || []).length} / 技能 ${(p.skill_ids || []).length}`;
  box.innerHTML = items.map((id) => {
    const d = describeItem(id);
    return `
      <div class="arsenal-card ${d.kind}">
        <div class="arsenal-icon">${weaponSVG(id)}</div>
        <div class="arsenal-meta">
          <div class="arsenal-title">${d.name} <span class="mini-badge">${d.badge}</span></div>
          <div class="arsenal-desc">${d.desc}</div>
        </div>
      </div>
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
    const uses = state.stageUses.get(st.id);
    const exhausted = uses && !uses.free_left && !uses.paid_left;
    const paid = uses && !uses.free_left && uses.paid_left > 0;
    return `
      <div class="stage-row ${locked ? "locked" : ""} ${cleared ? "cleared" : ""}">
        <div class="stage-avatar">${tuantuanPortrait(true)}</div>
        <div class="stage-info">
          <div class="stage-title">
            <span class="stage-num">第${st.id}关</span> ${st.name}
            <span class="stage-lv">Lv.${st.level}</span>
            ${cleared ? '<span class="tag-cleared">已通关</span>' : ""}
          </div>
          <div class="stage-sub">${st.tag} · HP ${st.hp} · 胜 +${st.win_exp} EXP${!cleared ? `（首通 +${st.first_exp}）` : ""}</div>
          ${!locked && uses ? `<div class="stage-sub">${state.stagePeriod}剩余 · 免费 ${uses.free_left} 次 · 付费 ${uses.paid_left} 次</div>` : ""}
        </div>
        <button class="btn-fight" data-stage="${st.id}" ${locked || exhausted ? "disabled" : ""}>
          ${locked ? "🔒 未解锁" : exhausted ? "次数已用完" : paid ? "付费挑战" : "⚔️ 开打 (-10体)"}
        </button>
      </div>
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
async function playBattle(replay, practice = false) {
  $("battle-result").classList.add("hidden");
  $("btn-replay-practice").classList.toggle("hidden", !practice);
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
  $("battle-modal").classList.add("hidden");
  document.querySelector("main").inert = false;
  if (state.profile) openUpgradeModalIfNeeded();
  else $("btn-practice").focus();
}

async function playPractice() {
  if (state.profile || state.busy || director) return;
  const id = Number($("practice-prop").value);
  const replay = practiceFor(id);
  try {
    await playBattle(replay, true);
  } catch (err) {
    closeBattle();
    console.error(err);
    toast("试玩加载失败，请刷新后重试", "error");
    return;
  }
  $("result-title").textContent = id ? WEAPONS[id].name : `${replay.attacker.name}赢啦！`;
  $("result-title").className = "win";
  $("result-detail").textContent = id ? "道具试招 · 伤害仅供演示" : "本场为离线试玩，无消耗和奖励。";
  $("btn-close-battle").textContent = "返回首页";
  $("battle-result").classList.remove("hidden");
}

async function handleBattleResult(payload, isPvp = false) {
  await playBattle(payload.replay);

  // 更新大厅数据并展示结算
  state.profile = payload.profile;
  state.busy = false;
  renderLobby();
  // 播放期间若掉线，仍可查看服务端已下发的结果并关闭窗口。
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
    state.profile.pending_upgrade?.remaining_count > 0 ? "🎁 立即开启升级三选一盲盒！" : "返回大厅";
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
        <div class="up-badge">${d.badge}</div>
        <div class="up-icon">${weaponSVG(id)}</div>
        <div class="up-name">${d.name}</div>
        <div class="up-desc">${d.desc}</div>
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

  $("login-form").onsubmit = (event) => {
    event.preventDefault();
    doLogin();
  };
  const picker = $("practice-prop");
  const intro = $("practice-desc").textContent;
  for (const item of Object.values(WEAPONS)) {
    picker.querySelector("optgroup").append(new Option(item.name,item.id));
  }
  picker.onchange = () => {
    const item = WEAPONS[picker.value];
    $("practice-desc").textContent = item ? item.flavor : intro;
    $("btn-practice").textContent = item ? "▶ 单件试招" : "▶ 试玩团团";
  };
  $("btn-practice").onclick = playPractice;
  $("btn-replay-practice").onclick = () => {
    closeBattle();
    playPractice();
  };
  $("btn-open-upgrade").onclick = openUpgradeModalIfNeeded;
  $("tab-pve").onclick = () => switchTab("pve");
  $("tab-pvp").onclick = () => switchTab("pvp");
  $("tab-records").onclick = () => switchTab("records");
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
    $("btn-mute").textContent = sfx.muted ? "🔇 音效关" : "🔊 音效开";
  };
  $("btn-speed").onclick = () => {
    battleSpeed = battleSpeed === 1 ? 2 : 1;
    director?.setSpeed(battleSpeed);
    $("btn-speed").textContent = `${battleSpeed}x 倍速`;
  };
  $("btn-skip").onclick = () => director.requestSkip();
  $("btn-close-battle").onclick = closeBattle;

  state.staminaTimer = setInterval(updateStaminaDisplay, 1000);
  const companion = $("companion");
  const meadow = createMeadow(companion.clientWidth / companion.clientHeight);
  meadow.setAttribute("aria-hidden", "true");
  companion.prepend(meadow);
  greet(companion.querySelector(".companion-art")).catch(e => console.warn("团团待机使用静态立绘", e));
});
