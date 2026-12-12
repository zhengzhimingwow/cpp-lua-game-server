// ============================================================================
// 《都市搞笑动物大乱斗》H5 客户端主控逻辑
// ============================================================================

import { GameSocket, ERROR_CODE } from "./proto_codec.js";
import { SPECIES, PVE_STAGES, describeItem } from "./game_data.js";
import { animalSVG, weaponSVG } from "./svg_art.js";
import { BattleDirector } from "./battle_director.js";
import { sfx } from "./sfx.js";

const $ = (id) => document.getElementById(id);

const state = {
  profile: null,
  selectedSpecies: 2,
  busy: false,
  staminaTimer: null,
  activeTab: "pve",
  pvpTargets: [],
  pvpNextRefreshAt: 0,
  records: [],
  pendingRevengeCount: 0,
};

let director = null;

function toast(msg, tone = "info") {
  const el = $("toast");
  el.textContent = msg;
  el.className = `toast show ${tone}`;
  clearTimeout(el._tid);
  el._tid = setTimeout(() => el.classList.remove("show"), 2600);
}

const sock = new GameSocket({
  onStatus(status, text) {
    const dot = $("conn-dot");
    dot.className = `conn-dot ${status}`;
    $("conn-text").textContent = text;
  },
  onError(err) {
    state.busy = false;
    const msg = ERROR_CODE[err.code] || `错误码 ${err.code}`;
    toast(msg, "error");
    if (err.code === 204 && state.profile) {
      openUpgradeModalIfNeeded();
    }
  },
  async onMessage(name, payload) {
    if (name === "S2C_DevLogin") {
      state.busy = false;
      state.profile = payload.profile;
      showScreen("lobby");
      renderLobby();
      toast(payload.is_new_user ? "🎉 创角成功！欢迎来到街头大乱斗！" : "👋 欢迎回来，街头霸主！");
      openUpgradeModalIfNeeded();
      // 登录即自动拉一次战报，亮起被偷袭复仇红点
      sock.send("C2S_BattleRecordList", {});
    } else if (name === "S2C_FighterInfo") {
      state.profile = payload.profile;
      renderLobby();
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

// ==================== 登录/选动物界面 ====================
function initSpeciesPicker() {
  const grid = $("species-grid");
  grid.innerHTML = "";
  Object.values(SPECIES).forEach((sp) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `species-card ${sp.id === state.selectedSpecies ? "active" : ""}`;
    card.innerHTML = `
      <div class="sp-avatar">${animalSVG(sp.id, "idle")}</div>
      <div class="sp-name">${sp.name}</div>
      <div class="sp-tag">${sp.tag}</div>
      <div class="sp-stats">血${sp.hp} 力${sp.str} 敏${sp.agi} 速${sp.spd}</div>
    `;
    card.onclick = () => {
      state.selectedSpecies = sp.id;
      grid.querySelectorAll(".species-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      $("species-slogan").textContent = `“${sp.slogan}”`;
    };
    grid.appendChild(card);
  });
  $("species-slogan").textContent = `“${SPECIES[state.selectedSpecies].slogan}”`;
}

async function doLogin() {
  if (state.busy) return;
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
      species_id: state.selectedSpecies,
    });
  } catch (e) {
    state.busy = false;
    toast("连接服务端失败，请检查本机 9001 端口是否已启动", "error");
  }
}

// ==================== 大厅渲染 ====================
function renderLobby() {
  const p = state.profile;
  if (!p) return;
  const sp = SPECIES[p.species_id] || SPECIES[3];
  $("hero-avatar").innerHTML = animalSVG(p.species_id, "idle");
  $("hero-name").textContent = p.name;
  $("hero-species").textContent = sp.name;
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
    const maxed = !t.is_bot && t.today_attacked >= t.daily_limit;
    return `
      <div class="stage-row ${maxed ? "locked" : ""}">
        <div class="stage-avatar">${animalSVG(t.species_id)}</div>
        <div class="stage-info">
          <div class="stage-title">
            ${t.name}
            <span class="stage-lv">Lv.${t.level}</span>
            ${t.is_bot ? '<span class="badge-bot">街头路人</span>' : '<span class="badge-real">真人镜像</span>'}
          </div>
          <div class="stage-sub">战力 <b style="color:#ffd166;">${t.combat_power.toString()}</b>${!t.is_bot ? ` · 今日已揍 ${t.today_attacked}/${t.daily_limit}` : " · 胜 +30 EXP"}</div>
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
    box.innerHTML = '<div class="empty-tip">还没有乐斗战报，快去“异步乐斗”找只猫练练手吧！</div>';
    return;
  }
  box.innerHTML = state.records.map((r, idx) => {
    const timeStr = new Date(Number(r.created_at) * 1000).toLocaleTimeString("zh-CN", { hour12: false });
    const roleTag = r.is_attacker ? "主动出击" : "遭人偷袭";
    return `
      <div class="stage-row">
        <div class="stage-avatar">${animalSVG(r.opponent_species_id || 2)}</div>
        <div class="stage-info">
          <div class="stage-title">
            ${r.opponent_name}
            <span class="stage-lv">Lv.${r.opponent_level}</span>
            <span class="${r.is_win ? "badge-win" : "badge-lose"}">${r.is_win ? "胜" : "败"}</span>
            <span class="mini-badge">${roleTag} · ${timeStr}</span>
          </div>
          <div class="stage-sub">${r.summary_text}</div>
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

function renderStages(p) {
  const list = $("stage-list");
  const maxUnlocked = p.pve_max_cleared + 1;
  list.innerHTML = PVE_STAGES.map((st) => {
    const cleared = st.id <= p.pve_max_cleared;
    const locked = st.id > maxUnlocked;
    return `
      <div class="stage-row ${locked ? "locked" : ""} ${cleared ? "cleared" : ""}">
        <div class="stage-avatar">${animalSVG(st.species_id, "idle")}</div>
        <div class="stage-info">
          <div class="stage-title">
            <span class="stage-num">第${st.id}关</span> ${st.name}
            <span class="stage-lv">Lv.${st.level}</span>
            ${cleared ? '<span class="tag-cleared">已通关</span>' : ""}
          </div>
          <div class="stage-sub">${st.tag} · HP ${st.hp} · 胜 +${st.win_exp} EXP${!cleared ? `（首通 +${st.first_exp}）` : ""}</div>
        </div>
        <button class="btn-fight" data-stage="${st.id}" ${locked ? "disabled" : ""}>
          ${locked ? "🔒 未解锁" : "⚔️ 开打 (-10体)"}
        </button>
      </div>
    `;
  }).join("");

  list.querySelectorAll(".btn-fight").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy) return;
      const stageId = Number(btn.dataset.stage);
      state.busy = true;
      try {
        sock.send("C2S_PveChallenge", { stage_id: stageId });
      } catch (e) {
        state.busy = false;
        toast(e.message, "error");
      }
    };
  });
}

// ==================== 战斗演出与结算 ====================
async function handleBattleResult(payload, isPvp = false) {
  const modal = $("battle-modal");
  const resultBox = $("battle-result");
  resultBox.classList.add("hidden");
  modal.classList.remove("hidden");
  $("btn-skip").disabled = false;

  await director.play(payload.replay);

  // 更新大厅数据并展示结算
  state.profile = payload.profile;
  state.busy = false;
  renderLobby();
  if (isPvp) {
    sock.send("C2S_BattleRecordList", {});
    if (state.activeTab === "pvp") sock.send("C2S_PvpTargetList", { refresh: false });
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
  $("btn-close-battle").textContent =
    state.profile.pending_upgrade?.remaining_count > 0 ? "🎁 立即开启升级三选一盲盒！" : "返回大厅";
  resultBox.classList.remove("hidden");
  $("btn-skip").disabled = true;
}

async function handleReplayPlayback(replay) {
  const modal = $("battle-modal");
  const resultBox = $("battle-result");
  resultBox.classList.add("hidden");
  modal.classList.remove("hidden");
  $("btn-skip").disabled = false;

  await director.play(replay);
  state.busy = false;

  $("result-title").textContent = "📺 战报回放结束";
  $("result-title").className = "win";
  $("result-detail").innerHTML = `<div>${replay.attacker.name} VS ${replay.defender.name} · 胜者：<b>${replay.winner_side === 1 ? replay.attacker.name : replay.defender.name}</b></div>`;
  $("btn-close-battle").textContent = "关闭回放";
  resultBox.classList.remove("hidden");
  $("btn-skip").disabled = true;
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
window.addEventListener("DOMContentLoaded", () => {
  initSpeciesPicker();

  director = new BattleDirector({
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

  $("btn-login").onclick = doLogin;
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
  $("btn-mute").onclick = () => {
    sfx.muted = !sfx.muted;
    $("btn-mute").textContent = sfx.muted ? "🔇 音效关" : "🔊 音效开";
  };
  $("btn-speed").onclick = () => {
    const next = director.speed === 1 ? 2 : 1;
    director.setSpeed(next);
    $("btn-speed").textContent = `${next}x 倍速`;
  };
  $("btn-skip").onclick = () => director.requestSkip();
  $("btn-close-battle").onclick = () => {
    $("battle-modal").classList.add("hidden");
    openUpgradeModalIfNeeded();
  };

  state.staminaTimer = setInterval(updateStaminaDisplay, 1000);
});
