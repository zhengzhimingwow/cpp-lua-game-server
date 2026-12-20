// ============================================================================
// 《小象大乐斗》全屏战斗主界面 + 覆盖式子界面浮窗控制器（王者/率土架构）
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

const COIN_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#ffcf24" stroke="#8f4300" stroke-width="2"/><circle cx="12" cy="12" r="6.8" fill="#ffe873" stroke="#d97700" stroke-width="1.4"/><text x="12" y="15.5" text-anchor="middle" font-size="10" font-weight="900" fill="#8f4300">¥</text></svg>';
const BANANA_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17C11 19 18 14 19 6C17 7 15 11 10 13C7 14 5 14 4 15Z" fill="#ffe042" stroke="#8f5a00" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const STAR_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12,2 15,8.5 22,9.3 16.8,14 18.2,21 12,17.6 5.8,21 7.2,14 2,9.3 9,8.5" fill="#46e0ff" stroke="#0b4f82" stroke-width="1.8"/></svg>';
const SOUND_ON_SVG = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.48 4.48 0 0 0 2.5-4zm0-8.5v2.06A7 7 0 0 1 19 12a7 7 0 0 1-2.5 5.44v2.06A9 9 0 0 0 21 12a9 9 0 0 0-4.5-8.5z"/></svg>';
const SOUND_OFF_SVG = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3 3.5-3.5-1.4-1.4L15 10.6l-3.6-3.5L10 8.5 13.6 12 10 15.5l1.4 1.4 3.6-3.5 3.6 3.5 1.4-1.4L16.5 12z"/></svg>';

const DRAWERS = {
  login: { emblem: "🔑", title: "账号通行证 · 登录与注册", meta: () => (state.authMode === "register" ? "注册新号 / 认领旧档" : "支持刷新免密重连") },
  pve: { emblem: "🥊", title: "闯关踢馆 · 十霸关卡", meta: () => `已通 ${state.profile?.pve_max_cleared || 0}/${PVE_STAGES.length} 关` },
  pvp: { emblem: "⚔️", title: "异步乐斗 · 天台切磋", meta: () => "离线镜像 · 每日限挑 3 次" },
  bag: { emblem: "🎒", title: "我的背包与属性", meta: () => `物品 ${state.items.length} 种` },
  arsenal: {
    emblem: "🗡️",
    title: "武库图鉴",
    meta: () => {
      const w = state.profile?.weapon_ids?.length || 0;
      const s = state.profile?.skill_ids?.length || 0;
      return `武器 ${w} · 技能 ${s}`;
    },
  },
  records: { emblem: "📜", title: "战报与复仇", meta: () => `最近 ${state.records.length} 场` },
  rank: {
    emblem: "🏆",
    title: "单服排行榜 · 周期发奖",
    meta: () => (state.rankUnclaimed > 0 ? `有 ${state.rankUnclaimed} 份待领金币` : "同分先到者排前"),
  },
  quest: {
    emblem: "📋",
    title: "任务与成就 · 领奖中心",
    meta: () => (state.questClaimable > 0 ? `可领 ${state.questClaimable} 项奖励` : "完成挑战领丰厚道具"),
  },
  training: { emblem: "🎯", title: "道场试招 · 道具演武", meta: () => "15 件搞笑趣味道具" },
  guide: { emblem: "📖", title: "十霸图鉴", meta: () => "登录后逐关挑战" },
};

const ALL_DRAWERS = Object.keys(DRAWERS);
const AUTH_STORAGE_KEY = "tuantuan_auth_v1";

const state = {
  profile: null,
  account: "",
  authMode: "login", // "login" | "register"
  loginPending: false,
  logoutPending: false,
  wasKicked: false,
  battlePending: false,
  upgradePending: false,
  battleKind: null, // "practice" | "replay" | "live" | null
  staminaTimer: null,
  activeDrawer: "none",
  items: [],
  stageUses: new Map(),
  stagePrice: null,
  stagePeriod: "",
  stageTimer: null,
  pvpTargets: [],
  pvpNextRefreshAt: 0,
  records: [],
  pendingRevengeCount: 0,
  lastPracticeId: 0,
  rankPeriods: [],
  rankUnclaimed: 0,
  rankTab: "1",          // "1"|"2"|"3"|"4"|"rewards"
  rankBoardId: 1,
  rankPeriodId: 0n,
  rankSettledView: false,
  rankPage: 1,
  rankBoardVer: 0n,
  rankListData: null,
  rankRewards: [],
  rankListInFlight: false,
  rankListDirty: false,
  rankClaimPending: false,
  quests: [],
  questTab: 1,
  questClaimable: 0,
  questCounts: { 1: 0, 2: 0, 3: 0 },
  questServerTime: 0,
  questClaimPending: false,
};

let director = null;
let battleSpeed = 1;
let battleToken = 0;
let standbyToken = 0;
const standbyActors = [];

function itemIconSvg(id) {
  if (id === 1) return COIN_SVG;
  if (id === 3001) return BANANA_SVG;
  return STAR_SVG;
}

function toast(msg, tone = "info") {
  const el = $("toast");
  el.textContent = msg;
  el.className = `toast show ${tone}`;
  clearTimeout(el._tid);
  el._tid = setTimeout(() => el.classList.remove("show"), 2600);
}

function loadSavedAuth() {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!data || typeof data.account !== "string" || typeof data.session_token !== "string") return null;
    if (data.session_token.length !== 64) return null;
    if (Number(data.token_expire_at || 0) <= nowSec + 10) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function saveAuth(data) {
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
      server_id: Number(data.server_id || 1),
      account: String(data.account || ""),
      session_token: String(data.session_token || ""),
      token_expire_at: Number(data.token_expire_at || 0),
      origin: window.location.origin,
      ws_url: typeof data.ws_url === "string" ? data.ws_url : "",
    }));
  } catch {
    // 无痕模式或禁用存储时忽略本地持久化
  }
}

function clearSavedAuth() {
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {}
}

const sock = new GameSocket({
  onStatus(status, text) {
    if (status !== "connected") clearTimeout(state.stageTimer);
    const dot = $("conn-dot");
    dot.className = `conn-dot ${status}`;
    const shortLabel = status === "connected" ? "已连接" : status === "connecting" ? "连接中" : "未连接";
    $("conn-text").textContent = shortLabel;
    $("conn-pill").title = text || shortLabel;
    if (status === "disconnected") {
      const wasOnline = Boolean(state.profile);
      const wasKicked = state.wasKicked;
      state.wasKicked = false;
      state.loginPending = false;
      state.logoutPending = false;
      if (wasOnline && !wasKicked) {
        enterGuestMode();
        toast("连接已断开，刷新页面或点击登录可快速重连", "error");
      }
    }
  },
  onError(err) {
    state.loginPending = false;
    state.logoutPending = false;
    state.battlePending = false;
    state.upgradePending = false;
    state.rankListInFlight = false;
    state.rankClaimPending = false;
    state.questClaimPending = false;
    const msg = ERROR_CODE[err.code] || `错误码 ${err.code}`;
    toast(msg, "error");
    if ((err.code === 110 || err.code === 111) && !state.profile) {
      clearSavedAuth();
      switchAuthMode("login");
      openDrawer("login");
    }
    if (state.profile && [220, 221, 222].includes(err.code)) refreshStageUses();
    if (err.code === 204 && state.profile) {
      openUpgradeModalIfNeeded();
    }
  },
  async onMessage(name, payload) {
    if (name === "S2C_Register" || name === "S2C_Login" || name === "S2C_TokenLogin") {
      handleAuthSuccess(name, payload);
    } else if (name === "S2C_Logout") {
      clearSavedAuth();
      enterGuestMode();
      switchAuthMode("login");
      openDrawer("login");
      toast("👋 已安全退出登录，可随时切换其他账号");
    } else if (name === "S2C_Kicked") {
      state.wasKicked = true;
      clearSavedAuth();
      enterGuestMode();
      switchAuthMode("login");
      openDrawer("login");
      toast(`⚠️ ${payload.message || "您的账号已在其他设备登录，当前连接已下线"}`, "error");
    } else if (name === "S2C_CounterList" && payload.counter_id === 1) {
      state.stageUses = new Map(payload.usages.map(u => [Number(u.scope_id), u]));
      state.stagePrice = payload.price;
      state.stagePeriod = ["", "今日", "本周", "本期"][payload.reset_type];
      clearTimeout(state.stageTimer);
      const seconds = Number(payload.reset_at - payload.server_time);
      state.stageTimer = setTimeout(refreshStageUses, Math.min(86400, Math.max(1, seconds)) * 1000);
      renderStages(state.profile);
    } else if (name === "S2C_ItemList") {
      state.items = payload.items || [];
      renderItems(state.items);
      refreshDrawerMeta();
    } else if (name === "S2C_FighterInfo") {
      state.profile = payload.profile;
      renderLobby();
      refreshStageUses();
    } else if (name === "S2C_PveChallenge" || name === "S2C_PvpChallenge") {
      state.battlePending = false;
      await handleBattleResult(payload, name === "S2C_PvpChallenge");
    } else if (name === "S2C_ChooseUpgrade") {
      state.upgradePending = false;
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
      if (state.activeDrawer === "rank" && state.rankTab !== "rewards") {
        requestRankList(true);
      }
      if (sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_QuestList", {});
      }
    } else if (name === "S2C_PvpTargetList") {
      state.pvpTargets = payload.targets || [];
      state.pvpNextRefreshAt = Number(payload.next_refresh_at || 0);
      renderPvpTargets();
    } else if (name === "S2C_BattleRecordList") {
      state.records = payload.records || [];
      state.pendingRevengeCount = payload.pending_revenge_count || 0;
      renderRevengeBadge();
      renderRecords();
      refreshDrawerMeta();
    } else if (name === "S2C_GetBattleReplay") {
      state.battlePending = false;
      await handleReplayPlayback(payload.replay);
    } else if (name === "S2C_RankPeriods") {
      state.rankPeriods = payload.periods || [];
      state.rankUnclaimed = payload.unclaimed_count || 0;
      renderRankBadges();
      syncRankPeriodSelect();
      if (state.activeDrawer === "rank" && state.rankTab !== "rewards") {
        requestRankList(false);
      }
      refreshDrawerMeta();
    } else if (name === "S2C_RankList") {
      state.rankListInFlight = false;
      if (state.rankListDirty) {
        state.rankListDirty = false;
        requestRankList(false);
        return;
      }
      if (payload.unchanged && state.rankListData &&
          state.rankListData.board_id === payload.board_id &&
          state.rankListData.period_id === payload.period_id &&
          state.rankListData.settled_view === payload.settled_view &&
          state.rankListData.page === payload.page) {
        state.rankListData = {
          ...state.rankListData,
          status: payload.status,
          server_time: payload.server_time,
          my_status: payload.my_status || state.rankListData.my_status,
        };
        renderRankList(state.rankListData);
      } else {
        state.rankListData = payload;
        state.rankBoardId = payload.board_id;
        state.rankPeriodId = payload.period_id;
        state.rankSettledView = payload.settled_view;
        state.rankPage = payload.page;
        state.rankBoardVer = payload.board_ver;
        renderRankList(payload);
      }
    } else if (name === "S2C_RankRewards") {
      state.rankRewards = payload.records || [];
      state.rankUnclaimed = payload.unclaimed_count || 0;
      renderRankBadges();
      renderRankRewards();
      refreshDrawerMeta();
    } else if (name === "S2C_ClaimRankReward") {
      state.rankClaimPending = false;
      sfx.play("levelup");
      const rec = payload.record;
      toast(`🎉 领取成功！获得 ${rec.gold.toString()} 金币！`, "success");
      $("top-gold").textContent = payload.gold_balance.toString();
      sock.send("C2S_ItemList", {});
      sock.send("C2S_RankPeriods", {});
      if (state.rankTab === "rewards") {
        sock.send("C2S_RankRewards", { page: 1, page_size: 30 });
      } else {
        requestRankList(false);
      }
    } else if (name === "S2C_QuestList") {
      applyQuestSnapshot(payload);
    } else if (name === "S2C_ClaimQuest") {
      state.questClaimPending = false;
      sfx.play("levelup");
      const gains = formatGrantedItems(payload.granted);
      toast(`🎉 领取【${payload.quest.title}】成功！${gains}`, "success");
      const idx = state.quests.findIndex(q => q.quest_id === payload.quest.quest_id);
      if (idx >= 0) state.quests[idx] = payload.quest;
      recomputeQuestCounts();
      renderQuestBadges();
      renderQuestList();
      refreshDrawerMeta();
      if (sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_ItemList", {});
      }
    } else if (name === "S2C_ClaimAllQuests") {
      state.questClaimPending = false;
      sfx.play("levelup");
      const gains = formatGrantedItems(payload.granted);
      toast(`🎁 一键领取 ${payload.claimed_quest_ids.length} 项奖励！${gains}`, "success");
      applyQuestSnapshot(payload);
      if (sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_ItemList", {});
      }
    }
  },
});

function handleAuthSuccess(name, payload) {
  state.loginPending = false;
  state.logoutPending = false;
  state.wasKicked = false;
  state.profile = payload.profile;
  state.account = payload.account || $("input-account").value.trim();
  $("input-password").value = "";

  if (payload.session_token && payload.session_token.length === 64) {
    saveAuth({
      server_id: 1,
      account: state.account,
      session_token: payload.session_token,
      token_expire_at: Number(payload.token_expire_at || 0),
      ws_url: sock.url || $("input-ws").value.trim(),
    });
  }

  state.stageUses.clear();
  state.stagePrice = null;
  state.items = [];
  state.pvpTargets = [];
  state.records = [];
  state.pendingRevengeCount = 0;
  state.rankPeriods = [];
  state.rankUnclaimed = 0;
  state.rankListData = null;
  state.rankRewards = [];
  state.quests = [];
  state.questClaimable = 0;
  state.questCounts = { 1: 0, 2: 0, 3: 0 };

  enterLoggedInMode();
  renderLobby();
  if (name === "S2C_Register") {
    toast(
      payload.is_new_user
        ? "🎉 注册并创角成功！欢迎来到小象大乐斗！"
        : "🎉 账号注册成功，已自动绑定你的历史角色！",
      "success"
    );
  } else if (name === "S2C_TokenLogin") {
    toast("⚡ 已自动免密重连，欢迎回来！", "success");
  } else {
    toast("👋 登录成功，欢迎回到天台！", "success");
  }
  openUpgradeModalIfNeeded();
  sock.send("C2S_BattleRecordList", {});
  sock.send("C2S_ItemList", {});
  sock.send("C2S_RankPeriods", {});
  sock.send("C2S_QuestList", {});
  refreshStageUses();
}

function enterLoggedInMode() {
  $("cabinet").dataset.loggedIn = "true";
  $("topbar-guest").classList.add("hidden");
  $("topbar-hero").classList.remove("hidden");
  $("topbar-resources").classList.remove("hidden");
  $("standby-logo").classList.add("hidden");
  $("standby-status").classList.remove("hidden");
  document.querySelectorAll(".guest-only").forEach(el => el.classList.add("hidden"));
  document.querySelectorAll(".auth-only").forEach(el => el.classList.remove("hidden"));
  if (state.activeDrawer === "login" || state.activeDrawer === "guide") {
    closeDrawer();
  }
}

function enterGuestMode() {
  clearTimeout(state.stageTimer);
  state.profile = null;
  state.account = "";
  state.loginPending = false;
  state.logoutPending = false;
  state.battlePending = false;
  state.upgradePending = false;
  state.stageUses.clear();
  state.stagePrice = null;
  state.items = [];
  state.pvpTargets = [];
  state.records = [];
  state.pendingRevengeCount = 0;
  state.rankPeriods = [];
  state.rankUnclaimed = 0;
  state.rankListData = null;
  state.rankRewards = [];
  state.rankListInFlight = false;
  state.rankListDirty = false;
  state.rankClaimPending = false;
  state.quests = [];
  state.questClaimable = 0;
  state.questCounts = { 1: 0, 2: 0, 3: 0 };
  state.questClaimPending = false;

  if (state.battleKind === "live" || state.battleKind === "replay") {
    stopCurrentDirector();
    setArenaMode("standby");
  }

  $("upgrade-modal").classList.add("hidden");
  $("btn-open-upgrade").classList.add("hidden");
  $("top-gold").textContent = "0";
  renderRevengeBadge();
  renderRankBadges();
  renderQuestBadges();

  $("cabinet").dataset.loggedIn = "false";
  $("topbar-guest").classList.remove("hidden");
  $("topbar-hero").classList.add("hidden");
  $("topbar-resources").classList.add("hidden");
  $("standby-logo").classList.remove("hidden");
  $("standby-status").classList.add("hidden");
  document.querySelectorAll(".guest-only").forEach(el => el.classList.remove("hidden"));
  document.querySelectorAll(".auth-only").forEach(el => el.classList.add("hidden"));
  if (state.activeDrawer !== "none" && state.activeDrawer !== "login" &&
      state.activeDrawer !== "training" && state.activeDrawer !== "guide") {
    closeDrawer();
  }
}

function switchAuthMode(mode) {
  state.authMode = mode === "register" ? "register" : "login";
  const isReg = state.authMode === "register";
  $("auth-tab-login").classList.toggle("active", !isReg);
  $("auth-tab-register").classList.toggle("active", isReg);
  $("field-name").classList.toggle("hidden", !isReg);
  $("input-password").autocomplete = isReg ? "new-password" : "current-password";
  $("btn-login").textContent = isReg ? "✨ 注册并踏上天台" : "⚔ 登录并踏上天台";
  $("auth-hint").textContent = isReg
    ? "账号须为 3~32 位字母、数字或下划线，密码 6~64 位。若本区已有同名老角色将自动认领，进度零丢失。"
    : "登录成功后将自动保存安全会话令牌，刷新页面即可免密重连。已有老角色可在「注册新号」中用原账号认领。";
  refreshDrawerMeta();
}

async function ensureConnected(wsUrl) {
  if (sock.ws && sock.ws.readyState === WebSocket.OPEN && sock.url === wsUrl) {
    return;
  }
  await sock.connect(wsUrl);
}

async function doLogin() {
  if (state.loginPending) return;
  const wsUrl = $("input-ws").value.trim();
  const account = $("input-account").value.trim();
  const password = $("input-password").value;
  const name = $("input-name").value.trim() || account;

  if (!/^[A-Za-z0-9_]{3,32}$/.test(account)) {
    return toast("账号须为 3~32 位字母、数字或下划线", "error");
  }
  if (password.length < 6 || password.length > 64) {
    return toast("密码长度须为 6~64 位", "error");
  }

  state.loginPending = true;
  try {
    await ensureConnected(wsUrl);
    if (state.authMode === "register") {
      sock.send("C2S_Register", { server_id: 1, account, password, name });
    } else {
      sock.send("C2S_Login", { server_id: 1, account, password, name });
    }
  } catch {
    state.loginPending = false;
    toast("连接游戏服失败，请检查服务地址和网络", "error");
  }
}

async function attemptTokenAutoLogin(saved) {
  if (state.loginPending || state.profile) return;
  const wsUrl = $("input-ws").value.trim();
  state.loginPending = true;
  try {
    await ensureConnected(wsUrl);
    sock.send("C2S_TokenLogin", {
      server_id: saved.server_id || 1,
      account: saved.account,
      session_token: saved.session_token,
    });
  } catch {
    state.loginPending = false;
    toast("自动重连暂未连上游戏服，请点击登录", "error");
  }
}

function doLogout() {
  if (!state.profile || state.logoutPending) return;
  state.logoutPending = true;
  clearSavedAuth();
  if (sock.ws?.readyState === WebSocket.OPEN) {
    sock.send("C2S_Logout", { revoke_token: true });
  } else {
    enterGuestMode();
    switchAuthMode("login");
    openDrawer("login");
    toast("👋 已退出当前账号");
  }
}

// ==================== 覆盖式子界面浮窗控制（战斗进行中随时弹出/切换/收起） ====================
function refreshDrawerMeta() {
  if (state.activeDrawer === "none") return;
  const metaEl = $("drawer-meta");
  const isFighting = Boolean(director?.running);
  if (isFighting) {
    metaEl.textContent = "⚔️ 天台战斗实时进行中";
    metaEl.classList.add("live-battle");
    return;
  }
  metaEl.classList.remove("live-battle");
  const cfg = DRAWERS[state.activeDrawer];
  metaEl.textContent = cfg?.meta ? cfg.meta() : "";
}

function openDrawer(name) {
  if (!DRAWERS[name]) return;
  state.activeDrawer = name;
  $("cabinet").dataset.drawer = name;

  const cfg = DRAWERS[name];
  $("drawer-emblem").textContent = cfg.emblem;
  $("drawer-title").textContent = cfg.title;
  refreshDrawerMeta();

  for (const key of ALL_DRAWERS) {
    $(`panel-${key}`)?.classList.toggle("hidden", key !== name);
  }
  document.querySelectorAll("button[data-drawer]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.drawer === name);
  });
  $("sub-overlay").classList.remove("hidden");

  if (!state.profile) return;
  if (name === "pve") refreshStageUses();
  else if (name === "bag") sock.send("C2S_ItemList", {});
  else if (name === "pvp") sock.send("C2S_PvpTargetList", { refresh: false });
  else if (name === "records") sock.send("C2S_BattleRecordList", {});
  else if (name === "rank") {
    sock.send("C2S_RankPeriods", {});
    if (state.rankTab === "rewards") {
      sock.send("C2S_RankRewards", { page: 1, page_size: 30 });
    }
  } else if (name === "quest") {
    sock.send("C2S_QuestList", {});
    renderQuestList();
  }
}

function closeDrawer() {
  state.activeDrawer = "none";
  $("cabinet").dataset.drawer = "none";
  $("sub-overlay").classList.add("hidden");
  for (const key of ALL_DRAWERS) {
    $(`panel-${key}`)?.classList.add("hidden");
  }
  document.querySelectorAll("button[data-drawer]").forEach((btn) => {
    btn.classList.remove("active");
  });
}

function toggleDrawer(name) {
  if (state.activeDrawer === name) closeDrawer();
  else openDrawer(name);
}

// ==================== 待机双 3D 团团挂载与释放 ====================
function disposeStandbyActors() {
  standbyToken++;
  while (standbyActors.length) standbyActors.pop()?.dispose();
}

function mountStandbyActors() {
  disposeStandbyActors();
  const token = standbyToken;
  const heroBtn = document.querySelector(".companion-art");
  const rivalBtn = document.querySelector(".companion-rival");
  for (const [btn, opts, label] of [
    [heroBtn, { rival: false, yaw: .52 }, "明黄团团"],
    [rivalBtn, { rival: true, yaw: -.52 }, "青柠团团"],
  ]) {
    greet(btn, opts)
      .then(handle => {
        if (!handle) return;
        if (token !== standbyToken) handle.dispose();
        else standbyActors.push(handle);
      })
      .catch(e => console.warn(`${label}待机使用静态立绘`, e));
  }
}

function setArenaMode(mode) {
  const isBattle = mode === "battle";
  $("cabinet").dataset.mode = mode;
  $("arena-standby").classList.toggle("hidden", isBattle);
  $("battle-hud").classList.toggle("hidden", !isBattle);
  $("battle-controls").classList.toggle("hidden", !isBattle);
  $("fighter-left").classList.toggle("hidden", !isBattle);
  $("fighter-right").classList.toggle("hidden", !isBattle);
  if (isBattle) {
    disposeStandbyActors();
  } else {
    $("battle-result").classList.add("hidden");
    setBattleLogOpen(false);
    mountStandbyActors();
  }
  refreshDrawerMeta();
}

// ==================== 顶部悬浮 HUD、背包与各子界面渲染 ====================
function renderItems(items) {
  const gold = items.find(i => i.item_id === 1);
  $("top-gold").textContent = gold ? gold.quantity.toString() : "0";

  const box = $("item-list");
  if (!items.length) {
    box.innerHTML = `
      <div class="bag-slot">
        <div class="slot-ico">${COIN_SVG}</div>
        <div class="slot-name">金币</div>
        <div class="slot-qty">0</div>
      </div>
    `;
    return;
  }
  box.replaceChildren(...items.map(item => {
    const slot = document.createElement("div");
    slot.className = "bag-slot";
    const ico = document.createElement("div");
    ico.className = "slot-ico";
    ico.innerHTML = itemIconSvg(item.item_id);
    const name = document.createElement("div");
    name.className = "slot-name";
    name.textContent = item.name;
    const qty = document.createElement("div");
    qty.className = "slot-qty";
    qty.textContent = item.quantity.toString();
    slot.append(ico, name, qty);
    return slot;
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

  // 更新天台预告与右下角主战斜切按钮副标题
  const nextStage = PVE_STAGES.find(st => st.id === p.pve_max_cleared + 1) || PVE_STAGES[PVE_STAGES.length - 1];
  $("standby-target-title").textContent = p.pve_max_cleared >= PVE_STAGES.length
    ? `已通关全部十霸 · 可重温第 ${nextStage.id} 关`
    : `第 ${nextStage.id} 关 · ${nextStage.name}`;
  $("pve-cta-sub").textContent = `第${nextStage.id}关 · ${nextStage.name}`;

  updateStaminaDisplay();
  renderPendingBanner();
  renderArsenal(p);
  renderStages(p);
  renderRevengeBadge();
  refreshDrawerMeta();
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

// ==================== 🏆 单服排行榜与周期发奖渲染 ====================
const RANK_SCORE_LABELS = {
  1: "历史最高战力",
  2: "历史最高等级",
  3: "最高通关关卡",
  4: "本周有效胜场",
};

function renderRankBadges() {
  const n = state.rankUnclaimed || 0;
  for (const id of ["rank-dot", "rank-my-dot"]) {
    const el = $(id);
    if (!el) continue;
    if (n > 0) {
      el.textContent = String(n);
      el.classList.remove("hidden");
    } else {
      el.classList.add("hidden");
    }
  }
}

function formatRankTime(ts) {
  const n = Number(ts || 0);
  if (n <= 0) return "--";
  const d = new Date(n * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatDeadline(status, startAt, endAt, now) {
  if (status === 3) return "已结算 · 可查获奖名单";
  if (status === 2) return "结算中...";
  if (Number(endAt || 0) <= 0) return "常驻历史榜";
  const left = Math.max(0, Number(endAt) - Number(now));
  const days = Math.floor(left / 86400);
  const hrs = Math.floor((left % 86400) / 3600);
  const mins = Math.floor((left % 3600) / 60);
  if (status === 4) {
    const toStart = Math.max(0, Number(startAt) - Number(now));
    return `未开始 · ${Math.ceil(toStart / 3600)}h后开榜`;
  }
  return days > 0 ? `距截止 ${days}天${hrs}小时` : `距截止 ${hrs}小时${mins}分`;
}

function periodsForBoard(bid) {
  return state.rankPeriods.filter(p => p.board_id === bid);
}

function syncRankPeriodSelect() {
  const sel = $("rank-period-select");
  if (!sel) return;
  const list = periodsForBoard(state.rankBoardId);
  if (!list.length) {
    sel.innerHTML = '<option value="0">常驻实时榜</option>';
    state.rankPeriodId = 0n;
    return;
  }
  const hasCur = list.some(p => p.period_id === state.rankPeriodId);
  if (!hasCur) {
    const active = list.find(p => p.status === 1) || list[0];
    state.rankPeriodId = active.period_id;
    state.rankSettledView = active.status === 3;
  }
  sel.innerHTML = list.map(p => {
    const stText = p.status === 3 ? "已结算" : p.status === 1 ? "进行中" : p.status === 2 ? "结算中" : "未开始";
    const label = p.period_id > 0n
      ? `第 ${p.period_id.toString()} 期（${stText}）${p.has_unclaimed_reward ? " 🎁" : ""}`
      : "常驻实时榜";
    return `<option value="${p.period_id.toString()}">${escapeHtml(label)}</option>`;
  }).join("");
  sel.value = state.rankPeriodId.toString();

  const cur = list.find(p => p.period_id === state.rankPeriodId);
  const settledBtn = $("btn-rank-settled");
  const canSettled = Boolean(cur && cur.status === 3);
  settledBtn.disabled = !canSettled;
  if (!canSettled && state.rankSettledView) state.rankSettledView = false;
  $("btn-rank-live").classList.toggle("active", !state.rankSettledView);
  settledBtn.classList.toggle("active", state.rankSettledView);
}

// 串行发送查榜请求，避免快速切榜/翻页时旧回包覆盖新页面。
function requestRankList(keepVersion = false) {
  if (!state.profile || sock.ws?.readyState !== WebSocket.OPEN) return;
  if (state.rankListInFlight) {
    state.rankListDirty = true;
    return;
  }
  state.rankListInFlight = true;
  sock.send("C2S_RankList", {
    board_id: state.rankBoardId,
    period_id: state.rankPeriodId,
    settled_view: state.rankSettledView,
    page: state.rankPage,
    board_ver: keepVersion && !state.rankSettledView ? state.rankBoardVer : 0n,
  });
}

function switchRankTab(tab) {
  state.rankTab = String(tab);
  document.querySelectorAll("[data-rank-tab]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.rankTab === state.rankTab);
  });
  const isRewards = state.rankTab === "rewards";
  $("rank-board-view").classList.toggle("hidden", isRewards);
  $("rank-rewards-view").classList.toggle("hidden", !isRewards);
  if (isRewards) {
    if (state.profile && sock.ws?.readyState === WebSocket.OPEN) {
      sock.send("C2S_RankRewards", { page: 1, page_size: 30 });
    }
    return;
  }
  state.rankBoardId = Number(tab);
  state.rankPeriodId = 0n;
  state.rankSettledView = false;
  state.rankPage = 1;
  state.rankBoardVer = 0n;
  syncRankPeriodSelect();
  requestRankList(false);
}

function renderRankList(data) {
  const scoreLabel = RANK_SCORE_LABELS[data.score_type] || "成绩";
  $("rank-deadline").textContent = formatDeadline(data.status, data.start_at, data.end_at, data.server_time);
  $("btn-rank-live").classList.toggle("active", !data.settled_view);
  $("btn-rank-settled").classList.toggle("active", data.settled_view);
  $("btn-rank-settled").disabled = data.status !== 3;

  // 奖励档位预览条
  const tiers = data.tiers || [];
  $("rank-tiers-box").innerHTML = tiers.map(t => {
    const range = t.rank_from === t.rank_to ? `第${t.rank_from}名` : `${t.rank_from}-${t.rank_to}名`;
    return `<span class="tier-chip">${range} ${COIN_SVG}<b>${t.gold.toString()}</b></span>`;
  }).join("");

  const myUid = state.profile?.user_id || 0n;
  const box = $("rank-list");
  if (!data.entries.length) {
    box.innerHTML = `<div class="empty-tip">${
      data.settled_view
        ? "本期无人达标上榜（空榜结算）"
        : `暂无达标玩家（上榜条件：${scoreLabel} ≥ ${data.min_score.toString()}）`
    }</div>`;
  } else {
    box.innerHTML = data.entries.map(e => {
      const topCls = e.rank_no <= 3 ? `top-${e.rank_no}` : "";
      const meCls = e.user_id === myUid ? "is-me" : "";
      const medal = e.rank_no === 1 ? "👑" : e.rank_no === 2 ? "🥈" : e.rank_no === 3 ? "🥉" : String(e.rank_no);
      return `
        <div class="rank-row ${topCls} ${meCls}">
          <div class="rank-medal">${medal}</div>
          <div class="rank-avatar">${tuantuanPortrait(e.user_id !== myUid)}</div>
          <div class="rank-who">
            <div class="rank-who-top">
              <span class="rank-name">${escapeHtml(e.name)}</span>
              <span class="stage-lv">Lv.${e.level}</span>
            </div>
            <div class="rank-time">达成 ${formatRankTime(e.reached_at)}</div>
          </div>
          <div class="rank-score-col">
            <div class="rank-score-val">${e.score.toString()}</div>
            <div class="rank-score-lbl">${scoreLabel}</div>
          </div>
          ${e.gold > 0n ? `<div class="rank-prize-pill">${COIN_SVG}${e.gold.toString()}</div>` : ""}
        </div>
      `;
    }).join("");
  }

  // 本人名次与领奖状态（前 100 名以外同样展示准确名次）
  const me = data.my_status || {};
  const myBar = $("rank-my-bar");
  const rankText = me.ranked
    ? `我的名次：<b>第 ${me.rank_no} 名</b>`
    : `未上榜（需 ${scoreLabel} ≥ <b>${data.min_score.toString()}</b>）`;
  const scoreText = `${scoreLabel}：<b>${(me.score || 0n).toString()}</b>`;
  let actionHtml = "";
  if (data.settled_view && me.reward_gold > 0n) {
    if (me.claimed_at > 0n) {
      actionHtml = '<span class="claimed-pill">✓ 已领取</span>';
    } else {
      actionHtml = `<button id="btn-rank-claim-inline" class="btn-claim-gold" type="button">🎁 领取 ${me.reward_gold.toString()} 金币</button>`;
    }
  } else if (!data.settled_view && me.reward_gold > 0n) {
    actionHtml = `<span class="rank-prize-pill">预计 ${COIN_SVG}${me.reward_gold.toString()}</span>`;
  }
  myBar.innerHTML = `<span>${rankText}</span><span>${scoreText}</span>${actionHtml}`;
  const inlineClaim = $("btn-rank-claim-inline");
  if (inlineClaim) {
    inlineClaim.onclick = () => claimRankReward(data.board_id, data.period_id);
  }

  const maxPage = Math.max(1, Math.ceil((data.total_entries || 0) / (data.page_size || 20)));
  $("rank-page-text").textContent = `${data.page} / ${maxPage}`;
  $("btn-rank-prev").disabled = data.page <= 1;
  $("btn-rank-next").disabled = data.page >= maxPage;
}

function renderRankRewards() {
  const box = $("rank-reward-list");
  if (!state.rankRewards.length) {
    box.innerHTML = '<div class="empty-tip">暂无结算奖单，上榜结算后可在此一键领取金币！</div>';
    return;
  }
  box.innerHTML = state.rankRewards.map((r, idx) => {
    const claimed = r.claimed_at > 0n;
    const scoreLabel = RANK_SCORE_LABELS[r.score_type] || "成绩";
    return `
      <article class="rank-reward-card ${claimed ? "claimed" : ""}">
        <div class="rank-medal">第${r.rank_no}</div>
        <div class="stage-info">
          <div class="stage-badges">
            <span class="stage-num">${escapeHtml(r.board_name)}</span>
            <span class="stage-lv">第 ${r.period_id.toString()} 期</span>
          </div>
          <div class="stage-metrics">
            <span>${scoreLabel} <b>${r.score.toString()}</b></span>
            <span>达成 ${formatRankTime(r.reached_at)}</span>
            <span>奖励 ${COIN_SVG}<b>${r.gold.toString()}</b></span>
          </div>
        </div>
        ${claimed
          ? `<span class="claimed-pill">✓ 已领 ${formatRankTime(r.claimed_at)}</span>`
          : `<button class="btn-claim-gold btn-claim-row" data-idx="${idx}" type="button">🎁 领取金币</button>`}
      </article>
    `;
  }).join("");

  box.querySelectorAll(".btn-claim-row").forEach(btn => {
    btn.onclick = () => {
      const r = state.rankRewards[Number(btn.dataset.idx)];
      claimRankReward(r.board_id, r.period_id);
    };
  });
}

function claimRankReward(boardId, periodId) {
  if (state.rankClaimPending || !state.profile) return;
  state.rankClaimPending = true;
  sock.send("C2S_ClaimRankReward", { board_id: boardId, period_id: periodId });
}

// ==================== 📋 每日任务、每周任务与成长成就渲染 ====================
function formatGrantedItems(list) {
  return (list || []).map(i => `${i.name} +${i.quantity.toString()}`).join(" · ");
}

function applyQuestSnapshot(payload) {
  state.quests = payload.quests || [];
  state.questClaimable = payload.claimable_count || 0;
  state.questCounts = {
    1: payload.daily_claimable || 0,
    2: payload.weekly_claimable || 0,
    3: payload.achievement_claimable || 0,
  };
  state.questServerTime = Number(payload.server_time || 0);
  renderQuestBadges();
  renderQuestList();
  refreshDrawerMeta();
}

function recomputeQuestCounts() {
  const counts = { 1: 0, 2: 0, 3: 0 };
  let total = 0;
  for (const q of state.quests) {
    if (q.reached && !q.claimed) {
      total += 1;
      if (counts[q.category] !== undefined) counts[q.category] += 1;
    }
  }
  state.questClaimable = total;
  state.questCounts = counts;
}

function renderQuestBadges() {
  const setBadge = (id, count) => {
    const el = $(id);
    if (!el) return;
    if (count > 0) {
      el.textContent = String(count);
      el.classList.remove("hidden");
    } else {
      el.classList.add("hidden");
    }
  };
  setBadge("quest-dot", state.questClaimable);
  setBadge("quest-dot-1", state.questCounts[1]);
  setBadge("quest-dot-2", state.questCounts[2]);
  setBadge("quest-dot-3", state.questCounts[3]);
}

function formatQuestReset(resetAt, now) {
  const ts = Number(resetAt || 0);
  if (ts <= 0) return "永久成就 · 达成即可领取";
  const left = Math.max(0, ts - Number(now || Math.floor(Date.now() / 1000)));
  const days = Math.floor(left / 86400);
  const hrs = Math.floor((left % 86400) / 3600);
  const mins = Math.floor((left % 3600) / 60);
  return days > 0 ? `距重置 ${days}天${hrs}小时` : `距重置 ${hrs}小时${mins}分`;
}

function switchQuestTab(cat) {
  state.questTab = Number(cat) || 1;
  document.querySelectorAll("[data-quest-tab]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.questTab) === state.questTab);
  });
  renderQuestList();
}

function jumpForQuest(q) {
  if (q.quest_id === 1004 || q.quest_id === 2003 || q.quest_id === 3008 || q.quest_id === 3009) {
    openDrawer("pvp");
    return;
  }
  if (q.quest_id === 3010 && state.profile?.pending_upgrade?.remaining_count > 0) {
    closeDrawer();
    openUpgradeModalIfNeeded();
    return;
  }
  openDrawer("pve");
}

function renderQuestList() {
  const listEl = $("quest-list");
  if (!listEl) return;
  const cat = state.questTab;
  const rows = state.quests.filter(q => q.category === cat);
  const claimedCnt = rows.filter(q => q.claimed).length;
  const claimableCnt = rows.filter(q => q.reached && !q.claimed).length;

  $("quest-summary").textContent = `已完成 ${claimedCnt} / ${rows.length}${claimableCnt > 0 ? ` · 待领 ${claimableCnt}` : ""}`;
  const sampleReset = rows.find(q => Number(q.reset_at || 0) > 0)?.reset_at || 0n;
  $("quest-reset-tip").textContent = formatQuestReset(sampleReset, state.questServerTime);

  const claimAllBtn = $("btn-quest-claim-all");
  claimAllBtn.disabled = claimableCnt === 0 || state.questClaimPending;
  claimAllBtn.textContent = claimableCnt > 0 ? `🎁 一键领取 (${claimableCnt})` : "🎁 一键领取";

  if (!rows.length) {
    listEl.innerHTML = '<div class="empty-tip">暂无任务数据，正在同步最新进度...</div>';
    return;
  }

  // 排序：可领取置顶 → 进行中 → 已领取垫底，同状态保持配置顺序
  const ordered = [...rows].sort((a, b) => {
    const rankOf = (x) => (x.reached && !x.claimed ? 0 : !x.claimed ? 1 : 2);
    const ra = rankOf(a), rb = rankOf(b);
    if (ra !== rb) return ra - rb;
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.quest_id - b.quest_id;
  });

  listEl.innerHTML = ordered.map((q) => {
    const claimable = q.reached && !q.claimed;
    const prog = Number(q.progress || 0n);
    const target = Math.max(1, Number(q.target || 1n));
    const shownProg = Math.min(prog, target);
    const pct = Math.min(100, Math.round((shownProg / target) * 100));
    const rewardsHtml = (q.rewards || []).map(r => (
      `<span class="quest-reward-pill">${itemIconSvg(r.item_id)}${escapeHtml(r.name)} ×${r.quantity.toString()}</span>`
    )).join("");
    let actionHtml;
    if (q.claimed) {
      actionHtml = '<span class="claimed-pill">✓ 已领取</span>';
    } else if (claimable) {
      actionHtml = `<button class="btn-claim-gold btn-quest-claim" data-qid="${q.quest_id}" type="button">🎁 领奖</button>`;
    } else {
      actionHtml = `<button class="btn-quest-go" data-qid="${q.quest_id}" type="button">前往 ▸</button>`;
    }
    return `
      <article class="quest-card ${claimable ? "claimable" : ""} ${q.claimed ? "claimed" : ""}">
        <div class="quest-main">
          <div class="quest-head">
            <span class="quest-title">${escapeHtml(q.title)}</span>
            ${claimable ? '<span class="tag-next">可领取</span>' : ""}
          </div>
          <div class="quest-desc">${escapeHtml(q.desc_text)}</div>
          <div class="quest-prog-row">
            <div class="quest-prog-bar"><div class="quest-prog-fill" style="width:${pct}%"></div></div>
            <span class="quest-prog-txt">${shownProg} / ${target}</span>
          </div>
          <div class="quest-rewards">${rewardsHtml}</div>
        </div>
        ${actionHtml}
      </article>
    `;
  }).join("");

  listEl.querySelectorAll(".btn-quest-claim").forEach((btn) => {
    btn.onclick = () => {
      if (state.questClaimPending || !state.profile) return;
      state.questClaimPending = true;
      sock.send("C2S_ClaimQuest", { quest_id: Number(btn.dataset.qid) });
    };
  });
  listEl.querySelectorAll(".btn-quest-go").forEach((btn) => {
    btn.onclick = () => {
      const q = state.quests.find(x => x.quest_id === Number(btn.dataset.qid));
      if (q) jumpForQuest(q);
    };
  });
}

function renderGuideStages() {
  $("guide-list").innerHTML = PVE_STAGES.map((st) => `
    <article class="stage-card">
      <div class="stage-avatar">${tuantuanPortrait(true)}</div>
      <div class="stage-info">
        <div class="stage-badges">
          <span class="stage-num">第${st.id}关</span>
          <span class="stage-lv">Lv.${st.level}</span>
        </div>
        <div class="stage-name">${escapeHtml(st.name)}</div>
        <div class="stage-metrics">
          <span>❤️ ${st.hp}</span>
          <span>★ +${st.win_exp} EXP</span>
          <span>${escapeHtml(st.tag)}</span>
        </div>
      </div>
    </article>
  `).join("");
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
        <div class="stage-avatar">${tuantuanPortrait(true)}</div>
        <div class="stage-info">
          <div class="stage-badges">
            <span class="stage-lv">Lv.${t.level}</span>
            ${t.is_bot ? '<span class="badge-bot">路人陪练</span>' : '<span class="badge-real">真人镜像</span>'}
          </div>
          <div class="stage-name">${escapeHtml(t.name)}</div>
          <div class="stage-metrics">
            <span>🔥 战力 <b>${t.combat_power.toString()}</b></span>
            <span>${!t.is_bot ? `已打 ${t.period_attacked}/${t.period_limit}` : "胜 +30 EXP"}</span>
          </div>
        </div>
        <button class="btn-fight btn-pvp-go" data-idx="${idx}" ${maxed ? "disabled" : ""}>
          ${maxed ? "已达上限" : "⚔️ 揍他"}
        </button>
      </article>
    `;
  }).join("");

  box.querySelectorAll(".btn-pvp-go").forEach((btn) => {
    btn.onclick = () => {
      if (!canLaunchLiveBattle()) return;
      const t = state.pvpTargets[Number(btn.dataset.idx)];
      closeDrawer();
      state.battlePending = true;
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
    box.innerHTML = '<div class="empty-tip">还没有战报记录，快去“闯关踢馆”或“异步乐斗”打一场吧！</div>';
    return;
  }
  box.innerHTML = state.records.map((r, idx) => {
    const timeStr = new Date(Number(r.created_at) * 1000).toLocaleTimeString("zh-CN", { hour12: false });
    const roleTag = r.battle_type === 1 ? "踢馆" : (r.is_attacker ? "进攻" : "被袭");
    return `
      <article class="record-card ${r.is_win ? "win" : "lose"}">
        <div class="result-stamp ${r.is_win ? "win" : "lose"}">${r.is_win ? "胜" : "败"}</div>
        <div class="stage-avatar">${tuantuanPortrait(r.is_attacker)}</div>
        <div class="stage-info">
          <div class="stage-badges">
            <span class="stage-name">${escapeHtml(r.opponent_name)}</span>
            <span class="stage-lv">Lv.${r.opponent_level}</span>
            <span class="mini-badge">${roleTag} ${timeStr}</span>
          </div>
          <div class="record-summary">${escapeHtml(r.summary_text)}</div>
        </div>
        <div class="record-actions">
          <button class="btn-replay" data-idx="${idx}">▶ 回放</button>
          ${r.can_revenge ? `<button class="btn-revenge" data-idx="${idx}">🔥 复仇</button>` : ""}
        </div>
      </article>
    `;
  }).join("");

  box.querySelectorAll(".btn-replay").forEach((btn) => {
    btn.onclick = () => {
      if (!canLaunchReplay()) return;
      const r = state.records[Number(btn.dataset.idx)];
      closeDrawer();
      state.battlePending = true;
      sock.send("C2S_GetBattleReplay", { replay_id: r.replay_id });
    };
  });
  box.querySelectorAll(".btn-revenge").forEach((btn) => {
    btn.onclick = () => {
      if (!canLaunchLiveBattle()) return;
      const r = state.records[Number(btn.dataset.idx)];
      closeDrawer();
      state.battlePending = true;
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
    $("upgrade-badge-text").textContent = `三选一 (${pend.remaining_count})`;
  } else {
    btn.classList.add("hidden");
  }
}

function renderArsenal(p) {
  const weapons = p.weapon_ids || [];
  const skills = p.skill_ids || [];
  const items = [...weapons, ...skills];
  $("arsenal-count").textContent = String(items.length);

  // 背包内的已领悟武库缩略图标条
  const strip = $("bag-loadout");
  strip.innerHTML = items.map((id) => {
    const d = describeItem(id);
    return `<button type="button" class="loadout-pip ${d.kind}" title="${escapeHtml(d.name)}：${escapeHtml(d.desc)}">${weaponSVG(id)}</button>`;
  }).join("");
  strip.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => openDrawer("arsenal");
  });

  const box = $("arsenal-list");
  if (!items.length) {
    box.innerHTML = '<div class="empty-tip">升级触发三选一，收集你的搞笑神装！</div>';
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

function launchPveStage(stageId) {
  if (!canLaunchLiveBattle()) return;
  const uses = state.stageUses.get(stageId);
  const req = { stage_id: stageId };
  if (uses && !uses.free_left) {
    const price = state.stagePrice;
    if (!price || !uses.paid_left) return;
    if (!window.confirm(`第${stageId}关免费次数已用完。消耗 ${price.quantity} ${price.name} 和 10 体力挑战一次？`)) return;
    req.confirmed_cost = { item_id: price.item_id, quantity: price.quantity };
  }
  closeDrawer();
  state.battlePending = true;
  try {
    sock.send("C2S_PveChallenge", req);
  } catch (e) {
    state.battlePending = false;
    toast(e.message, "error");
  }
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
        <div class="stage-avatar">${tuantuanPortrait(true)}</div>
        <div class="stage-info">
          <div class="stage-badges">
            <span class="stage-num">第${st.id}关</span>
            <span class="stage-lv">Lv.${st.level}</span>
            ${cleared ? '<span class="tag-cleared">✓ 通关</span>' : frontier ? '<span class="tag-next">当前目标</span>' : ""}
          </div>
          <div class="stage-name">${escapeHtml(st.name)}</div>
          <div class="stage-metrics">
            <span>❤️ ${st.hp}</span>
            <span>★ +${st.win_exp}</span>
            ${!cleared ? `<span>首通 <b>+${st.first_exp}</b></span>` : ""}
            ${!locked && uses ? `<span>免费 ${uses.free_left} · 付费 ${uses.paid_left}</span>` : `<span>${escapeHtml(st.tag)}</span>`}
          </div>
        </div>
        <button class="btn-fight ${paid ? "paid" : ""}" data-stage="${st.id}" ${locked || exhausted ? "disabled" : ""}>
          ${locked ? "🔒 未解锁" : exhausted ? "次数用尽" : paid ? `${COIN_SVG} 付费` : "⚔️ 开打"}
        </button>
      </article>
    `;
  }).join("");

  list.querySelectorAll(".btn-fight").forEach((btn) => {
    btn.onclick = () => launchPveStage(Number(btn.dataset.stage));
  });
}

// ==================== 全屏主舞台实时战斗演出（可随时叠开任意功能浮窗） ====================
function setBattleLogOpen(open) {
  $("battle-log").classList.toggle("hidden", !open);
  $("btn-log").setAttribute("aria-pressed", String(open));
}

function canLaunchLiveBattle() {
  if (state.battlePending) return false;
  if (director?.running && state.battleKind === "live") {
    toast("战斗演出进行中，可点画面右上「跳过」立即结束并开打下一场");
    return false;
  }
  return true;
}

function canLaunchReplay() {
  if (state.battlePending) return false;
  if (director?.running && state.battleKind === "live") {
    toast("实时战斗进行中，请先等待本场结束或点击「跳过」");
    return false;
  }
  return true;
}

function stopCurrentDirector() {
  battleToken++;
  director?.destroy();
  director = null;
  state.battleKind = null;
}

async function playBattle(replay, kind = "live") {
  stopCurrentDirector();
  const token = battleToken;
  state.battleKind = kind;

  $("battle-result").classList.add("hidden");
  $("btn-replay-practice").classList.toggle("hidden", kind !== "practice");
  setBattleLogOpen(false);
  setArenaMode("battle");
  $("btn-skip").classList.remove("hidden");
  $("btn-skip").disabled = false;

  try {
    director = createDirector();
    director.setSpeed(battleSpeed);
    refreshDrawerMeta();
    await director.play(replay);
    return token === battleToken;
  } catch (err) {
    if (token !== battleToken) return false;
    if (kind === "practice") throw err;
    console.error(err);
    toast("动画加载失败，已直接显示战报结果", "error");
    return true;
  } finally {
    if (token === battleToken) {
      $("btn-skip").disabled = true;
      $("btn-skip").classList.add("hidden");
      refreshDrawerMeta();
    }
  }
}

function closeBattle() {
  stopCurrentDirector();
  setArenaMode("standby");
  if (state.profile) openUpgradeModalIfNeeded();
}

async function playPractice(propId = 0) {
  if (state.battlePending) return;
  if (director?.running && state.battleKind === "live") {
    toast("实时战斗进行中，请先点击画面右上「跳过」或等待结束");
    return;
  }
  closeDrawer();
  state.lastPracticeId = propId;
  const replay = practiceFor(propId);
  let completed = false;
  try {
    completed = await playBattle(replay, "practice");
  } catch (err) {
    closeBattle();
    console.error(err);
    toast("试玩加载失败，请刷新后重试", "error");
    return;
  }
  if (!completed) return;
  $("result-title").textContent = propId ? WEAPONS[propId].name : `${replay.attacker.name}赢啦！`;
  $("result-title").className = "win";
  $("result-detail").textContent = propId ? "道具试招 · 伤害仅供演示" : "本场为离线试玩，无消耗和奖励。";
  $("btn-close-battle").textContent = "收起战报";
  $("battle-result").classList.remove("hidden");
}

async function handleBattleResult(payload, isPvp = false) {
  const completed = await playBattle(payload.replay, "live");

  // 即使玩家正在背包/武库浮窗中查看，战斗结束也立刻同步角色、背包与关卡数据
  state.profile = payload.profile;
  renderLobby();
  if (sock.ws?.readyState === WebSocket.OPEN) {
    sock.send("C2S_ItemList", {});
    if (!isPvp) refreshStageUses();
    if (isPvp) {
      sock.send("C2S_BattleRecordList", {});
      if (state.activeDrawer === "pvp") sock.send("C2S_PvpTargetList", { refresh: false });
    }
    if (state.activeDrawer === "rank" && state.rankTab !== "rewards") {
      requestRankList(true);
    }
    sock.send("C2S_QuestList", {});
  }
  if (!completed) return;

  const rw = payload.reward;
  const won = payload.replay.winner_side === 1;
  const leveledUp = rw.level_after > rw.level_before;
  if (leveledUp) sfx.play("levelup");

  const isRevenge = payload.replay.battle_type === 3;
  $("result-title").textContent = won
    ? (isRevenge ? "🔥 复仇大捷！" : "🏆 乐斗大捷！")
    : "😵 惨遭暴打！";
  $("result-title").className = won ? "win" : "lose";
  $("result-detail").innerHTML = `
    <div>EXP <b>+${rw.exp_gained.toString()}</b>${rw.first_clear ? '<span class="badge-first">首通!</span>' : ""}${isRevenge && won ? '<span class="badge-first">复仇+15</span>' : ""}</div>
    ${leveledUp ? `<div class="lv-up-line">🎉 Lv.${rw.level_before} → Lv.${rw.level_after}${rw.stamina_refilled ? "（体力回满!）" : ""}</div>` : ""}
  `;
  const gains = document.createElement("div");
  gains.textContent = rw.items.map(item => `${item.name} +${item.quantity}`).join(" · ");
  if (rw.items_capped) gains.append("（部分达上限）");
  $("result-detail").append(gains);

  const hasPick = state.profile.pending_upgrade?.remaining_count > 0;
  $("btn-close-battle").textContent = hasPick ? "🎁 领悟三选一" : "收起战报";
  $("battle-result").classList.remove("hidden");
}

async function handleReplayPlayback(replay) {
  const completed = await playBattle(replay, "replay");
  if (!completed) return;

  $("result-title").textContent = "📺 战报回放结束";
  $("result-title").className = "win";
  $("result-detail").innerHTML = `<div>${escapeHtml(replay.attacker.name)} VS ${escapeHtml(replay.defender.name)} · 胜者：<b>${escapeHtml(replay.winner_side === 1 ? replay.attacker.name : replay.defender.name)}</b></div>`;
  $("btn-close-battle").textContent = "收起战报";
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
  $("upgrade-sub").textContent = `剩余领悟次数：${pend.remaining_count}（可先点右上角 ✕ 查背包武库，选完即可继续开打）`;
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
      if (state.upgradePending) return;
      state.upgradePending = true;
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
  renderGuideStages();

  // 初始化 15 件试招道具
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

  // 登录/注册表单与退出切号
  document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.onclick = () => switchAuthMode(btn.dataset.authMode);
  });
  switchAuthMode("login");
  $("login-form").onsubmit = (event) => {
    event.preventDefault();
    doLogin();
  };
  $("btn-logout").onclick = doLogout;

  // 四周悬浮入口 & 底部功能图标列 -> 统一打开覆盖式子界面（战斗不中断）
  document.querySelectorAll("button[data-drawer]").forEach((btn) => {
    btn.onclick = () => toggleDrawer(btn.dataset.drawer);
  });
  $("topbar-guest").onclick = () => toggleDrawer("login");
  $("topbar-hero").onclick = () => toggleDrawer("bag");
  $("btn-quick-bag").onclick = () => toggleDrawer("bag");
  $("btn-close-drawer").onclick = closeDrawer;
  $("sub-overlay").onclick = (event) => {
    if (event.target === $("sub-overlay")) closeDrawer();
  };

  // 全屏舞台实战控制
  $("btn-practice").onclick = () => playPractice(0);
  $("btn-drill").onclick = () => playPractice(Number($("practice-prop").value));
  $("btn-replay-practice").onclick = () => playPractice(state.lastPracticeId);
  $("btn-speed").onclick = () => {
    battleSpeed = battleSpeed === 1 ? 2 : 1;
    director?.setSpeed(battleSpeed);
    $("btn-speed").textContent = `${battleSpeed}x 倍速`;
  };
  $("btn-log").onclick = () => setBattleLogOpen($("battle-log").classList.contains("hidden"));
  $("btn-skip").onclick = () => director?.requestSkip();
  $("btn-close-battle").onclick = () => {
    const hasPick = state.profile?.pending_upgrade?.remaining_count > 0 && state.battleKind === "live";
    closeBattle();
    if (hasPick) openUpgradeModalIfNeeded();
  };

  // 升级三选一弹窗 & Escape 快捷关闭
  $("btn-open-upgrade").onclick = openUpgradeModalIfNeeded;
  $("btn-close-upgrade").onclick = () => $("upgrade-modal").classList.add("hidden");
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("upgrade-modal").classList.contains("hidden")) {
      $("upgrade-modal").classList.add("hidden");
    } else if (state.activeDrawer !== "none") {
      closeDrawer();
    }
  });

  // 数据刷新与音效
  $("btn-pvp-refresh").onclick = () => { if (state.profile) sock.send("C2S_PvpTargetList", { refresh: true }); };
  $("btn-rec-refresh").onclick = () => { if (state.profile) sock.send("C2S_BattleRecordList", {}); };
  $("btn-refresh").onclick = () => { if (state.profile) sock.send("C2S_FighterInfo", {}); };
  $("btn-items").onclick = () => { if (state.profile) sock.send("C2S_ItemList", {}); };

  // 任务与成就浮窗交互
  document.querySelectorAll("[data-quest-tab]").forEach((btn) => {
    btn.onclick = () => switchQuestTab(btn.dataset.questTab);
  });
  $("btn-quest-refresh").onclick = () => {
    if (state.profile) sock.send("C2S_QuestList", {});
  };
  $("btn-quest-claim-all").onclick = () => {
    if (state.questClaimPending || !state.profile) return;
    state.questClaimPending = true;
    sock.send("C2S_ClaimAllQuests", { category: state.questTab });
  };

  // 单服排行榜浮窗交互
  document.querySelectorAll("[data-rank-tab]").forEach((btn) => {
    btn.onclick = () => switchRankTab(btn.dataset.rankTab);
  });
  $("rank-period-select").onchange = () => {
    state.rankPeriodId = BigInt($("rank-period-select").value || "0");
    const cur = periodsForBoard(state.rankBoardId).find(p => p.period_id === state.rankPeriodId);
    state.rankSettledView = Boolean(cur && cur.status === 3);
    state.rankPage = 1;
    state.rankBoardVer = 0n;
    syncRankPeriodSelect();
    requestRankList(false);
  };
  $("btn-rank-live").onclick = () => {
    state.rankSettledView = false;
    state.rankPage = 1;
    state.rankBoardVer = 0n;
    requestRankList(false);
  };
  $("btn-rank-settled").onclick = () => {
    if ($("btn-rank-settled").disabled) return;
    state.rankSettledView = true;
    state.rankPage = 1;
    requestRankList(false);
  };
  $("btn-rank-tiers").onclick = () => $("rank-tiers-box").classList.toggle("hidden");
  $("btn-rank-refresh").onclick = () => {
    if (state.profile) {
      sock.send("C2S_RankPeriods", {});
      requestRankList(false);
    }
  };
  $("btn-rank-rewards-refresh").onclick = () => {
    if (state.profile) sock.send("C2S_RankRewards", { page: 1, page_size: 30 });
  };
  $("btn-rank-prev").onclick = () => {
    if (state.rankPage > 1) {
      state.rankPage -= 1;
      requestRankList(true);
    }
  };
  $("btn-rank-next").onclick = () => {
    state.rankPage += 1;
    requestRankList(true);
  };
  $("btn-mute").onclick = () => {
    sfx.muted = !sfx.muted;
    $("btn-mute").innerHTML = `${sfx.muted ? SOUND_OFF_SVG : SOUND_ON_SVG}<span class="mute-label">${sfx.muted ? "音效关" : "音效开"}</span>`;
  };

  state.staminaTimer = setInterval(updateStaminaDisplay, 1000);
  mountStandbyActors();

  // 仅当本地存在未过期的会话令牌时，自动尝试免密重连（全新游客不主动建链）
  const savedAuth = loadSavedAuth();
  if (savedAuth) {
    $("input-account").value = savedAuth.account;
    if (savedAuth.origin === window.location.origin && /^wss?:\/\//.test(savedAuth.ws_url || "")) {
      $("input-ws").value = savedAuth.ws_url;
    }
    attemptTokenAutoLogin(savedAuth);
  }
});
