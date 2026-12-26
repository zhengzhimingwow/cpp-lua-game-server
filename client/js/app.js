// ============================================================================
// 《企鹅大乐斗》全屏 2D 武馆主界面 + 覆盖式子界面浮窗控制器
// ============================================================================

import { gameEndpoint, escapeHtml } from "./net/web.js";
import { GameSocket, ERROR_CODE } from "./net/proto_codec.js";
import { PVE_STAGES, WEAPONS, describeItem } from "./data/game_data.js";
import { tuantuanPortrait, weaponSVG } from "./ui/svg_art.js";
import { BattleDirector, getShared2DEngine, setBattleAudioMuted } from "./ui/battle_director.js";
import { practiceFor } from "./data/practice.js";
import { sfx } from "./ui/sfx.js";

const $ = (id) => document.getElementById(id);

const COIN_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#ffcf24" stroke="#8f4300" stroke-width="2"/><circle cx="12" cy="12" r="6.8" fill="#ffe873" stroke="#d97700" stroke-width="1.4"/><text x="12" y="15.5" text-anchor="middle" font-size="10" font-weight="900" fill="#8f4300">¥</text></svg>';
const BANANA_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17C11 19 18 14 19 6C17 7 15 11 10 13C7 14 5 14 4 15Z" fill="#ffe042" stroke="#8f5a00" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const STAR_SVG = '<svg class="coin-svg" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12,2 15,8.5 22,9.3 16.8,14 18.2,21 12,17.6 5.8,21 7.2,14 2,9.3 9,8.5" fill="#46e0ff" stroke="#0b4f82" stroke-width="1.8"/></svg>';

const DRAWERS = {
  pve: { emblem: "🥊", title: "闯关踢馆" },
  pvp: { emblem: "⚔️", title: "乐斗" },
  bag: { emblem: "🎒", title: "背包" },
  stats: { emblem: "📊", title: "角色属性" },
  arsenal: { emblem: "🗡️", title: "武库" },
  records: { emblem: "📜", title: "战报" },
  rank: { emblem: "🏆", title: "排行榜" },
  mail: { emblem: "✉️", title: "邮件" },
  quest: { emblem: "📋", title: "任务" },
  training: { emblem: "🎯", title: "试招" },
};

const ALL_DRAWERS = Object.keys(DRAWERS);
const AUTH_STORAGE_KEY = "tuantuan_auth_v1";
const SERVER_WS_URL = gameEndpoint(window.location.href);

const state = {
  profile: null,
  account: "",
  authMode: "login", // "login" | "register"
  loginPending: false,
  logoutPending: false,
  wasKicked: false,
  battlePending: false,
  upgradePending: false,
  renamePending: false,
  changePwdPending: false,
  battleKind: null, // "practice" | "replay" | "live" | null
  staminaTimer: null,
  activeDrawer: "none",
  items: [],
  stageUses: new Map(),
  stagePrice: null,
  stagePeriod: "",
  stageTimer: null,
  selectedPveStage: 0,
  pvpTargets: [],
  pvpNextRefreshAt: 0,
  records: [],
  pendingRevengeCount: 0,
  lastPracticeId: 0,
  rankPeriods: [],
  rankTab: "1",          // "1"|"2"|"3"|"4"
  rankBoardId: 1,
  rankPeriodId: 0n,
  rankSettledView: false,
  rankPage: 1,
  rankBoardVer: 0n,
  rankListData: null,
  rankListInFlight: false,
  rankListDirty: false,
  mails: [],
  mailRedCount: 0,
  mailSelectedId: 0n,
  mailServerTime: 0,
  mailPending: false,
  quests: [],
  questTab: 4,
  questClaimable: 0,
  questCounts: { 1: 0, 2: 0, 3: 0, 4: 0 },
  questServerTime: 0,
  questClaimPending: false,
};

let director = null;
let battleSpeed = 1;
let battleToken = 0;
let standbyToken = 0;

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

function setAuthError(msg = "") {
  const el = $("auth-error");
  if (!el) return;
  if (msg) {
    el.textContent = msg;
    el.classList.remove("hidden");
  } else {
    el.textContent = "";
    el.classList.add("hidden");
  }
}

function setAuthSubmitting(busy) {
  state.loginPending = busy;
  const btn = $("btn-login");
  if (!btn) return;
  btn.disabled = busy;
  if (busy) {
    btn.textContent = state.authMode === "register" ? "注册中..." : "登录中...";
  } else {
    btn.textContent = state.authMode === "register" ? "注 册" : "登 录";
  }
}

const sock = new GameSocket({
  onStatus(status) {
    if (status !== "connected") clearTimeout(state.stageTimer);
    if (status === "disconnected") {
      const wasOnline = Boolean(state.profile);
      const wasKicked = state.wasKicked;
      state.wasKicked = false;
      setAuthSubmitting(false);
      state.logoutPending = false;
      if (wasOnline && !wasKicked) {
        showAuthScreen("连接已断开，请重新登录");
      }
    }
  },
  onError(err) {
    const wasAuth = state.loginPending;
    const wasChangePwd = state.changePwdPending;
    setAuthSubmitting(false);
    state.logoutPending = false;
    state.battlePending = false;
    state.upgradePending = false;
    state.renamePending = false;
    state.changePwdPending = false;
    state.rankListInFlight = false;
    state.mailPending = false;
    state.questClaimPending = false;
    const msg = ERROR_CODE[err.code] || `操作失败（错误码 ${err.code}）`;
    if (wasChangePwd) {
      setChangePwdError(msg);
      return;
    }
    if (!state.profile || wasAuth) {
      if (err.code === 110) {
        clearSavedAuth();
        setAuthError("");
      } else {
        if (err.code === 111) clearSavedAuth();
        setAuthError(msg);
      }
      return;
    }
    toast(msg, "error");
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
      showAuthScreen("");
      toast("已退出登录");
    } else if (name === "S2C_ChangePassword") {
      state.changePwdPending = false;
      if (payload.session_token && payload.session_token.length === 64) {
        saveAuth({
          server_id: 1,
          account: state.account,
          session_token: payload.session_token,
          token_expire_at: Number(payload.token_expire_at || 0),
          ws_url: sock.url || SERVER_WS_URL,
        });
      }
      closeChangePwdForm();
      toast("密码修改成功！", "success");
    } else if (name === "S2C_Kicked") {
      state.wasKicked = true;
      clearSavedAuth();
      showAuthScreen(payload.message || "您的账号已在其他设备登录，请重新登录");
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
    } else if (name === "S2C_Rename") {
      state.renamePending = false;
      state.profile = payload.profile;
      closeRenameForm();
      renderLobby();
      toast(`改名成功，你好【${payload.profile.name}】！`, "success");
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
      if (state.activeDrawer === "rank") {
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
      syncRankPeriodSelect();
      if (state.activeDrawer === "rank") {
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
      state.rankListData = payload;
      state.rankBoardId = payload.board_id;
      state.rankPeriodId = payload.period_id;
      state.rankSettledView = payload.settled_view;
      state.rankPage = payload.page;
      state.rankBoardVer = payload.board_ver;
      renderRankList(payload);
    } else if (name === "S2C_MailList") {
      state.mailPending = false;
      state.mails = payload.mails || [];
      state.mailRedCount = payload.red_count || 0;
      state.mailServerTime = Number(payload.server_time || 0);
      renderMailBadge();
      renderMailPanel();
    } else if (name === "S2C_MailRead") {
      const m = state.mails.find(x => x.mail_id === payload.mail_id);
      if (m) m.is_read = true;
      state.mailRedCount = payload.red_count || 0;
      renderMailBadge();
      renderMailPanel();
    } else if (name === "S2C_MailClaim") {
      state.mailPending = false;
      sfx.play("levelup");
      const m = state.mails.find(x => x.mail_id === payload.mail_id);
      if (m) {
        m.is_read = true;
        m.claimed_at = payload.claimed_at;
      }
      state.mailRedCount = payload.red_count || 0;
      const gains = formatGrantedItems(payload.granted);
      toast(`已领取 ${gains}`, "success");
      renderMailBadge();
      renderMailPanel();
      if (sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_ItemList", {});
      }
    } else if (name === "S2C_MailClaimAll") {
      state.mailPending = false;
      sfx.play("levelup");
      const claimedSet = new Set((payload.claimed_mail_ids || []).map(String));
      const nowSec = BigInt(Math.floor(Date.now() / 1000));
      for (const m of state.mails) {
        if (claimedSet.has(String(m.mail_id))) {
          m.is_read = true;
          m.claimed_at = nowSec;
        }
      }
      state.mailRedCount = payload.red_count || 0;
      const gains = formatGrantedItems(payload.granted);
      toast(payload.partial_limit ? `部分已领 ${gains}` : `已领取 ${gains}`, "success");
      renderMailBadge();
      renderMailPanel();
      if (sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_ItemList", {});
      }
    } else if (name === "S2C_MailDelete") {
      state.mailPending = false;
      const delSet = new Set((payload.deleted_mail_ids || []).map(String));
      state.mails = state.mails.filter(m => !delSet.has(String(m.mail_id)));
      if (delSet.has(String(state.mailSelectedId))) state.mailSelectedId = 0n;
      state.mailRedCount = payload.red_count || 0;
      renderMailBadge();
      renderMailPanel();
    } else if (name === "S2C_MailNotify") {
      state.mailRedCount = payload.red_count || 0;
      renderMailBadge();
      if (state.activeDrawer === "mail" && sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_MailList", {});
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
      renderMainQuestTracker();
      refreshDrawerMeta();
      if (sock.ws?.readyState === WebSocket.OPEN) {
        sock.send("C2S_ItemList", {});
        // 主线任务领奖会解锁下一章，立即同步完整任务链
        if (payload.quest.category === 4) {
          sock.send("C2S_QuestList", {});
        }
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
  setAuthSubmitting(false);
  setAuthError("");
  state.logoutPending = false;
  state.wasKicked = false;
  state.profile = payload.profile;
  state.account = payload.account || $("input-account").value.trim();
  $("input-password").value = "";
  $("input-confirm-password").value = "";

  if (payload.session_token && payload.session_token.length === 64) {
    saveAuth({
      server_id: 1,
      account: state.account,
      session_token: payload.session_token,
      token_expire_at: Number(payload.token_expire_at || 0),
      ws_url: sock.url || SERVER_WS_URL,
    });
  }

  state.stageUses.clear();
  state.stagePrice = null;
  state.items = [];
  state.pvpTargets = [];
  state.records = [];
  state.pendingRevengeCount = 0;
  state.rankPeriods = [];
  state.rankListData = null;
  state.mails = [];
  state.mailRedCount = 0;
  state.mailSelectedId = 0n;
  state.mailPending = false;
  state.quests = [];
  state.questClaimable = 0;
  state.questCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };

  enterLoggedInMode();
  renderLobby();
  if (name === "S2C_Register") {
    toast("注册成功！", "success");
  } else if (name === "S2C_Login") {
    toast("登录成功！", "success");
  }
  openUpgradeModalIfNeeded();
  sock.send("C2S_BattleRecordList", {});
  sock.send("C2S_ItemList", {});
  sock.send("C2S_RankPeriods", {});
  sock.send("C2S_QuestList", {});
  sock.send("C2S_MailList", {});
  refreshStageUses();
}

function enterLoggedInMode() {
  $("cabinet").dataset.loggedIn = "true";
  $("auth-screen").classList.add("hidden");
  document.querySelectorAll(".auth-only").forEach(el => el.classList.remove("hidden"));
  closeDrawer();
  mountStandbyActors();
}

function showAuthScreen(errorMsg = "") {
  clearTimeout(state.stageTimer);
  state.profile = null;
  state.account = "";
  setAuthSubmitting(false);
  state.logoutPending = false;
  state.battlePending = false;
  state.upgradePending = false;
  state.renamePending = false;
  state.changePwdPending = false;
  state.stageUses.clear();
  state.stagePrice = null;
  state.items = [];
  state.pvpTargets = [];
  state.records = [];
  state.pendingRevengeCount = 0;
  state.rankPeriods = [];
  state.rankListData = null;
  state.rankListInFlight = false;
  state.rankListDirty = false;
  state.mails = [];
  state.mailRedCount = 0;
  state.mailSelectedId = 0n;
  state.mailPending = false;
  state.quests = [];
  state.questClaimable = 0;
  state.questCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  state.questClaimPending = false;

  if (state.battleKind) {
    stopCurrentDirector();
    setArenaMode("standby");
  }

  closeDrawer();
  closeSettingsModal();
  closePowerModal();
  $("upgrade-modal").classList.add("hidden");
  $("btn-open-upgrade").classList.add("hidden");
  $("main-quest-tracker")?.classList.add("hidden");
  $("top-gold").textContent = "0";
  renderRevengeBadge();
  renderMailBadge();
  renderQuestBadges();

  $("cabinet").dataset.loggedIn = "false";
  document.querySelectorAll(".auth-only").forEach(el => el.classList.add("hidden"));
  $("input-password").value = "";
  $("input-confirm-password").value = "";
  switchAuthMode("login");
  setAuthError(errorMsg);
  $("auth-screen").classList.remove("hidden");
}

function switchAuthMode(mode) {
  state.authMode = mode === "register" ? "register" : "login";
  const isReg = state.authMode === "register";
  $("auth-tab-login").classList.toggle("active", !isReg);
  $("auth-tab-login").setAttribute("aria-selected", String(!isReg));
  $("auth-tab-register").classList.toggle("active", isReg);
  $("auth-tab-register").setAttribute("aria-selected", String(isReg));
  $("field-name").classList.toggle("hidden", !isReg);
  $("field-confirm-password").classList.toggle("hidden", !isReg);
  $("input-password").autocomplete = isReg ? "new-password" : "current-password";
  $("btn-login").textContent = isReg ? "注 册" : "登 录";
  $("auth-switch-tip").textContent = isReg ? "已有账号？" : "还没有账号？";
  $("btn-auth-switch").textContent = isReg ? "直接登录" : "立即注册";
  setAuthError("");
}

async function ensureConnected(wsUrl) {
  if (sock.ws && sock.ws.readyState === WebSocket.OPEN && sock.url === wsUrl) {
    return;
  }
  await sock.connect(wsUrl);
}

async function doLogin() {
  if (state.loginPending) return;
  setAuthError("");
  const account = $("input-account").value.trim();
  const password = $("input-password").value;
  const confirmPassword = $("input-confirm-password").value;
  const name = $("input-name").value.trim() || account;

  if (!account) {
    return setAuthError("请输入账号");
  }
  if (!/^[A-Za-z0-9_]{3,32}$/.test(account)) {
    return setAuthError("账号须为 3~32 位字母、数字或下划线");
  }
  if (password.length < 6 || password.length > 64) {
    return setAuthError("密码长度须为 6~64 位");
  }
  if (state.authMode === "register" && password !== confirmPassword) {
    return setAuthError("两次输入的密码不一致，请重新核对");
  }

  setAuthSubmitting(true);
  try {
    await ensureConnected(SERVER_WS_URL);
    if (state.authMode === "register") {
      sock.send("C2S_Register", { server_id: 1, account, password, name });
    } else {
      sock.send("C2S_Login", { server_id: 1, account, password, name });
    }
  } catch {
    setAuthSubmitting(false);
    setAuthError("暂时无法连接游戏服务器，请稍后再试");
  }
}

async function attemptTokenAutoLogin(saved) {
  if (state.loginPending || state.profile) return;
  setAuthSubmitting(true);
  $("btn-login").textContent = "自动登录中...";
  try {
    await ensureConnected(SERVER_WS_URL);
    sock.send("C2S_TokenLogin", {
      server_id: saved.server_id || 1,
      account: saved.account,
      session_token: saved.session_token,
    });
  } catch {
    setAuthSubmitting(false);
    setAuthError("自动登录未连接成功，请手动登录");
  }
}

function doLogout() {
  if (!state.profile || state.logoutPending) return;
  closeSettingsModal();
  state.logoutPending = true;
  clearSavedAuth();
  if (sock.ws?.readyState === WebSocket.OPEN) {
    sock.send("C2S_Logout", { revoke_token: true });
  } else {
    showAuthScreen("");
    toast("已退出登录");
  }
}

function openSettingsModal() {
  const accEl = $("settings-account");
  if (accEl && state.profile) {
    accEl.textContent = `${state.profile.name}（${state.account}）`;
  }
  $("settings-modal").classList.remove("hidden");
}

function closeSettingsModal() {
  closeChangePwdForm();
  $("settings-modal").classList.add("hidden");
}

function setChangePwdError(msg = "") {
  const el = $("change-pwd-error");
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
}

function openChangePwdForm() {
  if (!state.profile) return;
  $("input-old-pwd").value = "";
  $("input-new-pwd").value = "";
  $("input-confirm-new-pwd").value = "";
  setChangePwdError("");
  $("change-pwd-form").classList.remove("hidden");
  $("btn-open-change-pwd").classList.add("hidden");
  $("input-old-pwd").focus();
}

function closeChangePwdForm() {
  state.changePwdPending = false;
  setChangePwdError("");
  if ($("input-old-pwd")) $("input-old-pwd").value = "";
  if ($("input-new-pwd")) $("input-new-pwd").value = "";
  if ($("input-confirm-new-pwd")) $("input-confirm-new-pwd").value = "";
  $("change-pwd-form")?.classList.add("hidden");
  $("btn-open-change-pwd")?.classList.remove("hidden");
}

function submitChangePassword() {
  if (state.changePwdPending || !state.profile) return;
  const oldPwd = $("input-old-pwd").value;
  const newPwd = $("input-new-pwd").value;
  const confirmPwd = $("input-confirm-new-pwd").value;
  if (!oldPwd) return setChangePwdError("请输入原密码");
  if (newPwd.length < 6 || newPwd.length > 64) return setChangePwdError("新密码长度须为 6~64 位");
  if (newPwd !== confirmPwd) return setChangePwdError("两次输入的新密码不一致");
  if (newPwd === oldPwd) return setChangePwdError("新密码不能与原密码相同");
  setChangePwdError("");
  state.changePwdPending = true;
  sock.send("C2S_ChangePassword", { old_password: oldPwd, new_password: newPwd });
}

function renderPowerModal() {
  const p = state.profile;
  if (!p) return;
  const s = p.stats || {};
  const hp = Number(s.hp_max || 0);
  const str = Number(s.str || 0);
  const agi = Number(s.agi || 0);
  const spd = Number(s.spd || 0);
  const weaponCnt = (p.weapon_ids || []).length;
  const skillCnt = (p.skill_ids || []).length;

  const hpPower = hp;
  const strPower = str * 12;
  const agiPower = agi * 12;
  const spdPower = spd * 12;
  const weaponPower = weaponCnt * 40;
  const skillPower = skillCnt * 60;
  const total = Number(p.combat_power || 0n);

  $("power-modal-total").textContent = `🔥 ${total}`;
  $("power-formula-expr").textContent = skillCnt > 0
    ? "总战力 = 生命 × 1 + (力量 + 敏捷 + 速度) × 12 + 兵器数 × 40 + 技能数 × 60"
    : "总战力 = 生命 × 1 + (力量 + 敏捷 + 速度) × 12 + 兵器数 × 40";

  const rows = [
    { name: "❤️ 生命", calc: `${hp} × 1`, val: hpPower },
    { name: "💪 力量", calc: `${str} × 12`, val: strPower },
    { name: "💨 敏捷", calc: `${agi} × 12`, val: agiPower },
    { name: "⚡ 速度", calc: `${spd} × 12`, val: spdPower },
    { name: "🗡️ 兵器", calc: `${weaponCnt} × 40`, val: weaponPower },
  ];
  if (skillCnt > 0) {
    rows.push({ name: "✨ 技能", calc: `${skillCnt} × 60`, val: skillPower });
  }

  $("power-breakdown").innerHTML = rows.map((r) => `
    <div class="power-item">
      <span class="power-item-name">${r.name}</span>
      <span class="power-item-calc">${r.calc}</span>
      <span class="power-item-val">+${r.val}</span>
    </div>
  `).join("");
}

function openPowerModal() {
  if (!state.profile) return;
  renderPowerModal();
  $("power-modal").classList.remove("hidden");
}

function closePowerModal() {
  $("power-modal").classList.add("hidden");
}

function syncSoundSwitchUI() {
  const on = !sfx.muted;
  const btn = $("btn-mute");
  if (btn) {
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-checked", String(on));
  }
  const txt = $("sound-status-text");
  if (txt) {
    txt.textContent = on ? "已开启" : "已关闭";
  }
}

// ==================== 覆盖式子界面浮窗控制（战斗进行中随时弹出/切换/收起） ====================
function refreshDrawerMeta() {
  if (state.activeDrawer === "none") return;
  const metaEl = $("drawer-meta");
  const isFighting = Boolean(director?.running);
  if (isFighting) {
    metaEl.textContent = "⚔️ 战斗中";
    metaEl.classList.add("live-battle");
    return;
  }
  metaEl.classList.remove("live-battle");
  metaEl.textContent = "";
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
  if (name === "pve") {
    const maxUnlocked = Math.min(PVE_STAGES.length, (state.profile.pve_max_cleared || 0) + 1);
    state.selectedPveStage = maxUnlocked;
    renderStages(state.profile);
    refreshStageUses();
  }
  else if (name === "bag") sock.send("C2S_ItemList", {});
  else if (name === "stats") sock.send("C2S_FighterInfo", {});
  else if (name === "pvp") sock.send("C2S_PvpTargetList", { refresh: false });
  else if (name === "records") sock.send("C2S_BattleRecordList", {});
  else if (name === "rank") {
    sock.send("C2S_RankPeriods", {});
  } else if (name === "mail") {
    sock.send("C2S_MailList", {});
    renderMailPanel();
  } else if (name === "quest") {
    sock.send("C2S_QuestList", {});
    renderQuestList();
  }
}

function closeDrawer() {
  state.activeDrawer = "none";
  $("cabinet").dataset.drawer = "none";
  $("sub-overlay").classList.add("hidden");
  closeRenameForm();
  for (const key of ALL_DRAWERS) {
    $(`panel-${key}`)?.classList.add("hidden");
  }
  document.querySelectorAll("button[data-drawer]").forEach((btn) => {
    btn.classList.remove("active");
  });
}

function setRenameError(msg = "") {
  const el = $("rename-error");
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
}

function openRenameForm() {
  if (!state.profile) return;
  $("input-rename").value = state.profile.name || "";
  setRenameError("");
  $("rename-form").classList.remove("hidden");
  $("btn-open-rename").classList.add("hidden");
  $("input-rename").focus();
  $("input-rename").select();
}

function closeRenameForm() {
  state.renamePending = false;
  setRenameError("");
  $("rename-form")?.classList.add("hidden");
  $("btn-open-rename")?.classList.remove("hidden");
}

function submitRename() {
  if (state.renamePending || !state.profile) return;
  const newName = $("input-rename").value.trim();
  if (!newName) return setRenameError("角色名不能为空");
  if ([...newName].length > 24 || new TextEncoder().encode(newName).length > 64) {
    return setRenameError("角色名不能超过 24 字");
  }
  if (/[\x00-\x1F\x7F]/.test(newName)) {
    return setRenameError("角色名包含非法字符");
  }
  if (newName === state.profile.name) {
    closeRenameForm();
    return;
  }
  setRenameError("");
  state.renamePending = true;
  sock.send("C2S_Rename", { name: newName });
}

function toggleDrawer(name) {
  if (state.activeDrawer === name) closeDrawer();
  else openDrawer(name);
}

// ==================== 待机双企鹅 2D 武馆站台与互动 ====================
function disposeStandbyActors() {
  standbyToken++;
}

function mountStandbyActors() {
  disposeStandbyActors();
  const token = standbyToken;
  const canvas = $("stage-canvas-2d");
  if (!canvas) return;
  const { engine, ready } = getShared2DEngine(canvas);
  const owned = state.profile?.weapon_ids || [];
  const leftWeaponId = owned.includes(1006) ? 1006 : (owned[0] || 1006);
  const rightWeaponId = leftWeaponId === 1006 ? 1008 : 1006;

  ready.then(() => {
    if (token !== standbyToken) return;
    engine.enterStandby({
      leftVariant: "char_penguin_red",
      rightVariant: "char_penguin_blue",
      leftWeaponId,
      rightWeaponId,
    });
    const heroBtn = document.querySelector(".companion-art");
    const rivalBtn = document.querySelector(".companion-rival");
    if (heroBtn) {
      heroBtn.disabled = false;
      heroBtn.onclick = () => engine.greetSide("left");
    }
    if (rivalBtn) {
      rivalBtn.disabled = false;
      rivalBtn.onclick = () => engine.greetSide("right");
    }
  }).catch((e) => console.warn("企鹅 2D 待机加载失败", e));
}

function setArenaMode(mode) {
  const isBattle = mode === "battle";
  $("cabinet").dataset.mode = mode;
  $("arena-standby").classList.toggle("hidden", isBattle);
  $("battle-hud").classList.toggle("hidden", !isBattle);
  $("battle-controls").classList.toggle("hidden", !isBattle);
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
  if ($("stats-hero-name")) $("stats-hero-name").textContent = p.name;
  if ($("stats-hero-sub")) $("stats-hero-sub").textContent = `Lv.${p.level}`;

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

  // 更新右下角主战按钮关数
  const nextStage = PVE_STAGES.find(st => st.id === p.pve_max_cleared + 1) || PVE_STAGES[PVE_STAGES.length - 1];
  $("pve-cta-sub").textContent = `第${nextStage.id}关`;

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

// ==================== 🏆 单服排行榜渲染（奖励统一经邮件发放） ====================
const RANK_SCORE_LABELS = {
  1: "战力",
  2: "等级",
  3: "关卡",
  4: "胜场",
};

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
  if (status === 3) return "已结算";
  if (status === 2) return "结算中";
  if (Number(endAt || 0) <= 0) return "";
  const left = Math.max(0, Number(endAt) - Number(now));
  const days = Math.floor(left / 86400);
  const hrs = Math.floor((left % 86400) / 3600);
  const mins = Math.floor((left % 3600) / 60);
  if (status === 4) {
    const toStart = Math.max(0, Number(startAt) - Number(now));
    return `${Math.ceil(toStart / 3600)}h后开榜`;
  }
  return days > 0 ? `${days}天${hrs}时` : `${hrs}时${mins}分`;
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
      ? `第 ${p.period_id.toString()} 期（${stText}）`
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
    box.innerHTML = '<div class="empty-tip">暂无上榜</div>';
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

  // 本人名次与预计/结算奖励（奖励经邮箱自动投递）
  const me = data.my_status || {};
  const myBar = $("rank-my-bar");
  const rankText = me.ranked
    ? `<b>第 ${me.rank_no} 名</b>`
    : "未上榜";
  const scoreText = `${scoreLabel} <b>${(me.score || 0n).toString()}</b>`;
  const prizeHtml = me.reward_gold > 0n
    ? `<span class="rank-prize-pill">${COIN_SVG}${me.reward_gold.toString()}</span>`
    : "";
  myBar.innerHTML = `<span>${rankText}</span><span>${scoreText}</span>${prizeHtml}`;

  const maxPage = Math.max(1, Math.ceil((data.total_entries || 0) / (data.page_size || 20)));
  $("rank-page-text").textContent = `${data.page} / ${maxPage}`;
  $("btn-rank-prev").disabled = data.page <= 1;
  $("btn-rank-next").disabled = data.page >= maxPage;
}

// ==================== ✉️ 通用邮件系统渲染 ====================
function renderMailBadge() {
  const dot = $("mail-dot");
  if (!dot) return;
  const n = state.mailRedCount || 0;
  if (n > 0) {
    dot.textContent = String(n);
    dot.classList.remove("hidden");
  } else {
    dot.classList.add("hidden");
  }
}

function mailHasUnclaimed(m) {
  return (m.attachments?.length || 0) > 0 && BigInt(m.claimed_at || 0n) === 0n;
}

function formatMailExpire(expireAt, nowSec) {
  const left = Math.max(0, Number(expireAt || 0n) - Number(nowSec || Math.floor(Date.now() / 1000)));
  const days = Math.ceil(left / 86400);
  return days > 1 ? `剩 ${days} 天` : "即将过期";
}

function selectMail(mailId) {
  state.mailSelectedId = mailId;
  const m = state.mails.find(x => x.mail_id === mailId);
  if (m && !m.is_read && sock.ws?.readyState === WebSocket.OPEN) {
    m.is_read = true;
    sock.send("C2S_MailRead", { mail_id: mailId });
  }
  renderMailPanel();
}

function renderMailPanel() {
  const body = $("mail-body");
  const listEl = $("mail-list");
  const detailEl = $("mail-detail");
  if (!body || !listEl || !detailEl) return;

  const mails = state.mails || [];
  const claimableCnt = mails.filter(mailHasUnclaimed).length;
  const cleanableCnt = mails.filter(m => m.is_read && !mailHasUnclaimed(m)).length;

  $("mail-summary").textContent = `${mails.length} 封`;
  const claimAllBtn = $("btn-mail-claim-all");
  claimAllBtn.disabled = claimableCnt === 0 || state.mailPending;
  claimAllBtn.textContent = claimableCnt > 0 ? `一键领取 (${claimableCnt})` : "一键领取";
  const cleanBtn = $("btn-mail-clean");
  cleanBtn.disabled = cleanableCnt === 0 || state.mailPending;

  if (!mails.length) {
    body.classList.add("empty");
    listEl.innerHTML = "";
    listEl.classList.add("hidden");
    detailEl.classList.add("hidden");
    let empty = body.querySelector(".empty-tip");
    if (!empty) {
      empty = document.createElement("div");
      empty.className = "empty-tip";
      empty.textContent = "暂无邮件";
      body.append(empty);
    }
    return;
  }

  body.classList.remove("empty");
  body.querySelector(".empty-tip")?.remove();
  listEl.classList.remove("hidden");
  detailEl.classList.remove("hidden");

  let sel = mails.find(m => m.mail_id === state.mailSelectedId);
  if (!sel) {
    sel = mails[0];
    state.mailSelectedId = sel.mail_id;
    if (!sel.is_read && state.activeDrawer === "mail" && sock.ws?.readyState === WebSocket.OPEN) {
      sel.is_read = true;
      sock.send("C2S_MailRead", { mail_id: sel.mail_id });
    }
  }

  listEl.innerHTML = mails.map((m) => {
    const active = m.mail_id === sel.mail_id;
    const unclaimed = mailHasUnclaimed(m);
    const hasAtt = (m.attachments?.length || 0) > 0;
    const flagHtml = unclaimed
      ? `<span class="mail-att-flag">${COIN_SVG}待领</span>`
      : hasAtt
        ? '<span class="mail-att-flag claimed">已领</span>'
        : "";
    return `
      <button type="button" class="mail-item ${active ? "active" : ""} ${m.is_read && !unclaimed ? "read" : ""}" data-mail-id="${m.mail_id.toString()}">
        <span class="mail-item-top">
          ${!m.is_read ? '<span class="mail-unread-dot"></span>' : ""}
          <span class="mail-item-title">${escapeHtml(m.title)}</span>
        </span>
        <span class="mail-item-meta">
          <span>${formatRankTime(m.created_at)}</span>
          ${flagHtml}
        </span>
      </button>
    `;
  }).join("");

  listEl.querySelectorAll("[data-mail-id]").forEach((btn) => {
    btn.onclick = () => selectMail(BigInt(btn.dataset.mailId));
  });

  const selUnclaimed = mailHasUnclaimed(sel);
  const selClaimed = (sel.attachments?.length || 0) > 0 && !selUnclaimed;
  const attsHtml = (sel.attachments || []).map((a) => `
    <span class="mail-att-chip ${selClaimed ? "claimed" : ""}">
      ${itemIconSvg(a.item_id)}${escapeHtml(a.name)} ×${a.quantity.toString()}${selClaimed ? " ✓" : ""}
    </span>
  `).join("");

  const footBtn = selUnclaimed
    ? `<button id="btn-mail-claim" class="btn-claim-gold" type="button" ${state.mailPending ? "disabled" : ""}>领取</button>`
    : `<button id="btn-mail-del" class="mini-action" type="button" ${state.mailPending ? "disabled" : ""}>删除</button>`;

  detailEl.innerHTML = `
    <div class="mail-detail-head">
      <h3 class="mail-detail-title">${escapeHtml(sel.title)}</h3>
      <span class="mail-detail-time">${formatRankTime(sel.created_at)} · ${formatMailExpire(sel.expire_at, state.mailServerTime)}</span>
    </div>
    <p class="mail-detail-content">${escapeHtml(sel.content)}</p>
    ${attsHtml ? `<div class="mail-detail-atts">${attsHtml}</div>` : ""}
    <div class="mail-detail-foot">${footBtn}</div>
  `;

  const claimBtn = $("btn-mail-claim");
  if (claimBtn) {
    claimBtn.onclick = () => {
      if (state.mailPending || !state.profile) return;
      state.mailPending = true;
      sock.send("C2S_MailClaim", { mail_id: sel.mail_id });
    };
  }
  const delBtn = $("btn-mail-del");
  if (delBtn) {
    delBtn.onclick = () => {
      if (state.mailPending || !state.profile) return;
      state.mailPending = true;
      sock.send("C2S_MailDelete", { mail_id: sel.mail_id });
    };
  }
}

// ==================== 📋 主线、每日、每周任务与成长成就渲染 ====================
function formatGrantedItems(list) {
  return (list || []).map(i => `${i.name} +${i.quantity.toString()}`).join(" · ");
}

function getMainQuestState() {
  const chain = state.quests
    .filter(q => q.category === 4)
    .sort((a, b) => (a.sort_order - b.sort_order) || (a.quest_id - b.quest_id));
  const idx = chain.findIndex(q => !q.claimed);
  return {
    chain,
    total: chain.length,
    activeIndex: idx,
    active: idx >= 0 ? chain[idx] : null,
  };
}

function renderMainQuestTracker() {
  const el = $("main-quest-tracker");
  if (!el) return;
  if (!state.profile) {
    el.classList.add("hidden");
    return;
  }
  const { active, activeIndex, total } = getMainQuestState();
  if (!active) {
    el.classList.add("hidden");
    return;
  }

  const prog = Number(active.progress || 0n);
  const target = Math.max(1, Number(active.target || 1n));
  const shown = Math.min(prog, target);
  const claimable = Boolean(active.unlocked && active.reached && !active.claimed);

  el.classList.remove("hidden");
  el.classList.toggle("claimable", claimable);
  $("mqt-step").textContent = `主线 ${activeIndex + 1}/${total}`;
  $("mqt-title").textContent = active.title;
  $("mqt-desc").textContent = active.desc_text;
  $("mqt-prog").textContent = `${shown}/${target}`;
  $("mqt-reward").innerHTML = (active.rewards || [])
    .slice(0, 2)
    .map(r => `${itemIconSvg(r.item_id)}×${r.quantity.toString()}`)
    .join(" ");
  const btn = $("btn-mqt-action");
  btn.textContent = claimable ? "🎁 领奖" : "前往 ▸";

  const trigger = (ev) => {
    ev.stopPropagation();
    if (claimable) {
      if (state.questClaimPending) return;
      state.questClaimPending = true;
      sock.send("C2S_ClaimQuest", { quest_id: active.quest_id });
    } else {
      jumpForQuest(active);
    }
  };
  el.onclick = trigger;
  btn.onclick = trigger;
}

function applyQuestSnapshot(payload) {
  state.quests = payload.quests || [];
  state.questClaimable = payload.claimable_count || 0;
  state.questCounts = {
    1: payload.daily_claimable || 0,
    2: payload.weekly_claimable || 0,
    3: payload.achievement_claimable || 0,
    4: payload.main_claimable || 0,
  };
  state.questServerTime = Number(payload.server_time || 0);
  renderQuestBadges();
  renderQuestList();
  renderMainQuestTracker();
  refreshDrawerMeta();
}

function recomputeQuestCounts() {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let total = 0;
  for (const q of state.quests) {
    if (q.unlocked && q.reached && !q.claimed) {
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
  setBadge("quest-dot-4", state.questCounts[4]);
}

function formatQuestReset(cat, resetAt, now) {
  if (cat === 4 || cat === 3) return "";
  const ts = Number(resetAt || 0);
  if (ts <= 0) return "";
  const left = Math.max(0, ts - Number(now || Math.floor(Date.now() / 1000)));
  const days = Math.floor(left / 86400);
  const hrs = Math.floor((left % 86400) / 3600);
  const mins = Math.floor((left % 3600) / 60);
  return days > 0 ? `${days}天${hrs}时后重置` : `${hrs}时${mins}分后重置`;
}

function switchQuestTab(cat) {
  state.questTab = Number(cat) || 4;
  document.querySelectorAll("[data-quest-tab]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.questTab) === state.questTab);
  });
  renderQuestList();
}

function jumpForQuest(q) {
  const jt = q.jump_type || "";
  if (jt === "upgrade" && state.profile?.pending_upgrade?.remaining_count > 0) {
    closeDrawer();
    openUpgradeModalIfNeeded();
    return;
  }
  if (jt && DRAWERS[jt]) {
    openDrawer(jt);
    return;
  }
  openDrawer("pve");
}

function renderQuestList() {
  const listEl = $("quest-list");
  if (!listEl) return;
  const cat = state.questTab;
  const allRows = state.quests.filter(q => q.category === cat);
  const claimedCnt = allRows.filter(q => q.claimed).length;
  const claimableCnt = allRows.filter(q => q.unlocked && q.reached && !q.claimed).length;

  // 主线仅展示已解锁章节（当前主线 + 已完成章节），隐藏后续未解锁主线
  const visibleRows = cat === 4 ? allRows.filter(q => q.unlocked || q.claimed) : allRows;

  $("quest-summary").textContent = `${claimedCnt} / ${allRows.length}`;
  const sampleReset = allRows.find(q => Number(q.reset_at || 0) > 0)?.reset_at || 0n;
  $("quest-reset-tip").textContent = formatQuestReset(cat, sampleReset, state.questServerTime);

  const claimAllBtn = $("btn-quest-claim-all");
  claimAllBtn.disabled = claimableCnt === 0 || state.questClaimPending;
  claimAllBtn.textContent = claimableCnt > 0 ? `一键领取 (${claimableCnt})` : "一键领取";

  if (!visibleRows.length) {
    listEl.innerHTML = '<div class="empty-tip">暂无任务</div>';
    return;
  }

  // 排序：可领取置顶 → 进行中 → 已领取垫底，同状态保持配置顺序
  const ordered = [...visibleRows].sort((a, b) => {
    const rankOf = (x) => (x.unlocked && x.reached && !x.claimed ? 0 : !x.claimed ? 1 : 2);
    const ra = rankOf(a), rb = rankOf(b);
    if (ra !== rb) return ra - rb;
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.quest_id - b.quest_id;
  });

  const mainOrderMap = new Map();
  if (cat === 4) {
    const sortedMain = [...allRows].sort((a, b) => (a.sort_order - b.sort_order) || (a.quest_id - b.quest_id));
    sortedMain.forEach((m, i) => mainOrderMap.set(m.quest_id, i + 1));
  }

  listEl.innerHTML = ordered.map((q) => {
    const claimable = q.unlocked && q.reached && !q.claimed;
    const prog = Number(q.progress || 0n);
    const target = Math.max(1, Number(q.target || 1n));
    const shownProg = Math.min(prog, target);
    const pct = Math.min(100, Math.round((shownProg / target) * 100));
    const rewardsHtml = (q.rewards || []).map(r => (
      `<span class="quest-reward-pill">${itemIconSvg(r.item_id)}${escapeHtml(r.name)} ×${r.quantity.toString()}</span>`
    )).join("");
    let actionHtml;
    if (q.claimed) {
      actionHtml = '<span class="claimed-pill">✓ 已领</span>';
    } else if (claimable) {
      actionHtml = `<button class="btn-claim-gold btn-quest-claim" data-qid="${q.quest_id}" type="button">领奖</button>`;
    } else {
      actionHtml = `<button class="btn-quest-go" data-qid="${q.quest_id}" type="button">前往</button>`;
    }
    const chapterChip = cat === 4
      ? `<span class="stage-num">第${mainOrderMap.get(q.quest_id) || 1}章</span>`
      : "";
    return `
      <article class="quest-card ${claimable ? "claimable" : ""} ${q.claimed ? "claimed" : ""}">
        <div class="quest-main">
          <div class="quest-head">
            ${chapterChip}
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

function renderPvpTargets() {
  const box = $("pvp-list");
  if (!state.pvpTargets.length) {
    box.innerHTML = '<div class="empty-tip">暂无匹配对手，请稍后再试</div>';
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
    box.innerHTML = '<div class="empty-tip">暂无战报</div>';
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
  const cdEl = $("stamina-cd");
  if (p.stamina >= p.stamina_max || nextAt <= 0) {
    cdEl.textContent = "";
    cdEl.classList.add("hidden");
  } else {
    const left = Math.max(0, nextAt - nowSec);
    const m = String(Math.floor(left / 60)).padStart(2, "0");
    const s = String(left % 60).padStart(2, "0");
    cdEl.textContent = `+1 ${m}:${s}`;
    cdEl.classList.remove("hidden");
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
  const ownedWeapons = new Set(p.weapon_ids || []);
  const skills = p.skill_ids || [];
  $("arsenal-count").textContent = String(ownedWeapons.size + skills.length);

  const box = $("arsenal-list");
  const allWeaponList = Object.values(WEAPONS);
  const cards = allWeaponList.map((w) => {
    const owned = ownedWeapons.has(w.id);
    const d = describeItem(w.id);
    return `
      <article class="arsenal-card weapon ${owned ? "" : "locked"}">
        <div class="arsenal-icon">${weaponSVG(w.id)}</div>
        <div class="arsenal-meta">
          <div class="arsenal-title">
            ${escapeHtml(d.name)}
            <span class="mini-badge">${escapeHtml(d.badge)}</span>
            ${owned ? "" : '<span class="mini-badge locked-badge">🔒 未解锁</span>'}
          </div>
          <div class="arsenal-desc">${escapeHtml(d.desc)}</div>
        </div>
      </article>
    `;
  });

  for (const sid of skills) {
    const d = describeItem(sid);
    cards.push(`
      <article class="arsenal-card ${d.kind}">
        <div class="arsenal-icon">${weaponSVG(sid)}</div>
        <div class="arsenal-meta">
          <div class="arsenal-title">${escapeHtml(d.name)} <span class="mini-badge">${escapeHtml(d.badge)}</span></div>
          <div class="arsenal-desc">${escapeHtml(d.desc)}</div>
        </div>
      </article>
    `);
  }

  box.innerHTML = cards.join("");
}

function refreshStageUses() {
  if (sock.ws?.readyState !== WebSocket.OPEN) return;
  const maxUnlocked = Math.min(PVE_STAGES.length, (state.profile?.pve_max_cleared || 0) + 1);
  const ids = PVE_STAGES.filter(st => st.id <= maxUnlocked).map(st => st.id);
  sock.send("C2S_CounterList", { counter_id: 1, scope_ids: ids });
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
  if (!list || !p) return;
  const maxUnlocked = Math.min(PVE_STAGES.length, p.pve_max_cleared + 1);
  const playable = PVE_STAGES.filter((st) => st.id <= maxUnlocked);
  if (!state.selectedPveStage || state.selectedPveStage > maxUnlocked) {
    state.selectedPveStage = maxUnlocked;
  }
  const st = playable.find((x) => x.id === state.selectedPveStage) || playable[playable.length - 1];
  const cleared = st.id <= p.pve_max_cleared;
  const frontier = st.id === maxUnlocked;
  const uses = state.stageUses.get(st.id);
  const exhausted = uses && !uses.free_left && !uses.paid_left;
  const paid = uses && !uses.free_left && uses.paid_left > 0;

  const switcherHtml = playable.length > 1
    ? `<div class="pve-switcher" role="tablist" aria-label="选择已解锁关卡">${playable.map((item) => {
        const isCur = item.id === st.id;
        const isDone = item.id <= p.pve_max_cleared;
        return `<button type="button" class="pve-tab-pill ${isCur ? "active" : ""}" data-select-stage="${item.id}">
          第${item.id}关${isDone ? " ✓" : " 🔥"}
        </button>`;
      }).join("")}</div>`
    : "";

  const weaponsHtml = (st.weapons || []).map((wid) => {
    const w = WEAPONS[wid];
    if (!w) return "";
    return `<span class="pve-weapon-chip">${weaponSVG(wid)}<span>${escapeHtml(w.name)}</span></span>`;
  }).join("");

  const quotaText = uses
    ? (paid
        ? `付费 <b>${uses.paid_left}</b> 次`
        : `免费 <b>${uses.free_left}</b> 次`)
    : "免费 <b>10</b> 次";

  list.className = "pve-stage-wrap";
  list.innerHTML = `
    ${switcherHtml}
    <article class="pve-spotlight">
      <div class="pve-boss-showcase">
        <div class="stage-badges">
          <span class="stage-num">第 ${st.id} 关</span>
          <span class="stage-lv">Lv.${st.level}</span>
          ${cleared ? '<span class="tag-cleared">✓ 已通</span>' : ""}
        </div>
        <div class="pve-boss-medallion">${tuantuanPortrait(false, true)}</div>
        <h3 class="pve-boss-title">${escapeHtml(st.name)}</h3>
        <div class="pve-boss-weapons">${weaponsHtml}</div>
      </div>

      <div class="pve-boss-intel">
        <div class="pve-intel-block">
          <div class="pve-boss-stats">
            <div class="pve-stat-chip"><span>❤️ 生命</span><b>${st.hp}</b></div>
            <div class="pve-stat-chip"><span>💪 力量</span><b>${st.str}</b></div>
            <div class="pve-stat-chip"><span>💨 敏捷</span><b>${st.agi}</b></div>
            <div class="pve-stat-chip"><span>⚡ 速度</span><b>${st.spd}</b></div>
          </div>
        </div>

        <div class="pve-intel-block">
          <div class="pve-rewards-row">
            <span class="pve-reward-chip">★ +${st.win_exp}</span>
            <span class="pve-reward-chip">${COIN_SVG}+20</span>
            <span class="pve-reward-chip">${BANANA_SVG}×2</span>
            ${!cleared ? `<span class="pve-reward-chip first-bonus">首通 ★+${st.first_exp} · ${COIN_SVG}+30 · ${STAR_SVG}×1</span>` : ""}
          </div>
        </div>

        <div class="pve-action-box">
          <div class="pve-cost-meta">
            <span>⚡ <b>10</b></span>
            <span>${quotaText}</span>
          </div>
          <button class="btn-fight pve-cta-btn ${paid ? "paid" : ""}" data-stage="${st.id}" ${exhausted ? "disabled" : ""}>
            ${exhausted ? "次数用尽" : paid ? `${COIN_SVG} 付费开打` : "⚔️ 开打"}
          </button>
        </div>
      </div>
    </article>
  `;

  list.querySelectorAll("[data-select-stage]").forEach((btn) => {
    btn.onclick = () => {
      state.selectedPveStage = Number(btn.dataset.selectStage);
      renderStages(state.profile);
    };
  });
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
  $("result-title").textContent = propId ? WEAPONS[propId].name : `${replay.attacker.name}胜`;
  $("result-title").className = "win";
  $("result-detail").textContent = "演武演示";
  $("btn-close-battle").textContent = "确定";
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
    if (state.activeDrawer === "rank") {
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
  $("btn-close-battle").textContent = hasPick ? "三选一" : "确定";
  $("battle-result").classList.remove("hidden");
}

async function handleReplayPlayback(replay) {
  const completed = await playBattle(replay, "replay");
  if (!completed) return;

  $("result-title").textContent = "战报回放";
  $("result-title").className = "win";
  $("result-detail").innerHTML = `<div>${escapeHtml(replay.attacker.name)} VS ${escapeHtml(replay.defender.name)} · 胜：<b>${escapeHtml(replay.winner_side === 1 ? replay.attacker.name : replay.defender.name)}</b></div>`;
  $("btn-close-battle").textContent = "确定";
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
  $("upgrade-sub").textContent = `剩余 ${pend.remaining_count} 次`;
  const grid = $("upgrade-cards");
  grid.innerHTML = pend.option_ids.map((id) => {
    const d = describeItem(id);
    return `
      <button type="button" class="upgrade-card ${d.kind}" data-id="${id}">
        <div class="up-badge">${escapeHtml(d.badge)}</div>
        <div class="up-icon">${weaponSVG(id)}</div>
        <div class="up-name">${escapeHtml(d.name)}</div>
        <div class="up-desc">${escapeHtml(d.desc)}</div>
        <div class="up-cta">选择</div>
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
  const item = WEAPONS[id] || WEAPONS[1006];
  $("practice-prop").value = String(item.id);
  $("training-icon").innerHTML = weaponSVG(item.id);
  $("training-weapon-name").textContent = item.name;
  $("training-weapon-tag").textContent = item.category;
  $("practice-desc").textContent = item.desc;
  $("training-chips").querySelectorAll(".prop-chip").forEach(chip => {
    chip.classList.toggle("active", Number(chip.dataset.id) === item.id);
  });
}

// ==================== 初始化绑定 ====================
function createDirector() {
  return new BattleDirector({
    canvas: $("stage-canvas-2d"),
    avatarR: $("hud-avatar-right"),
    roundTag: $("round-tag"),
    logList: $("battle-log"),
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
  $("hero-avatar").innerHTML = tuantuanPortrait();

  // 初始化当前实装兵器试招（开山金锤 / 金月弯镰）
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
    chip.innerHTML = `${weaponSVG(item.id)}<span>${escapeHtml(item.name)}</span>`;
    chip.onclick = () => syncTrainingPreview(item.id);
    chips.append(chip);
  }
  picker.onchange = () => syncTrainingPreview(Number(picker.value));
  syncTrainingPreview(1006);

  // 标准登录 / 注册表单交互
  document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.onclick = () => switchAuthMode(btn.dataset.authMode);
  });
  $("btn-auth-switch").onclick = () => {
    switchAuthMode(state.authMode === "login" ? "register" : "login");
    $("input-account").focus();
  };
  $("btn-toggle-pwd").onclick = () => {
    const pwd = $("input-password");
    const confirm = $("input-confirm-password");
    const show = pwd.type === "password";
    pwd.type = show ? "text" : "password";
    confirm.type = show ? "text" : "password";
    $("btn-toggle-pwd").textContent = show ? "隐藏" : "显示";
  };
  for (const id of ["input-account", "input-password", "input-confirm-password", "input-name"]) {
    $(id).addEventListener("input", () => setAuthError(""));
  }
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
  $("btn-hero-avatar").onclick = () => toggleDrawer("stats");
  $("hero-name").onclick = () => toggleDrawer("stats");
  $("btn-open-rename").onclick = openRenameForm;
  $("btn-rename-cancel").onclick = closeRenameForm;
  $("input-rename").addEventListener("input", () => setRenameError(""));
  $("rename-form").onsubmit = (event) => {
    event.preventDefault();
    submitRename();
  };
  $("btn-power-formula").onclick = (event) => {
    event.stopPropagation();
    openPowerModal();
  };
  $("btn-quick-bag").onclick = () => toggleDrawer("bag");
  $("btn-close-drawer").onclick = closeDrawer;
  $("sub-overlay").onclick = (event) => {
    if (event.target === $("sub-overlay")) closeDrawer();
  };

  // 全屏舞台实战控制
  $("btn-drill").onclick = () => playPractice(Number($("practice-prop").value));
  $("btn-replay-practice").onclick = () => playPractice(state.lastPracticeId);
  $("btn-speed").onclick = () => {
    battleSpeed = battleSpeed === 1 ? 2 : 1;
    director?.setSpeed(battleSpeed);
    $("btn-speed").textContent = `${battleSpeed}x`;
  };
  $("btn-log").onclick = () => setBattleLogOpen($("battle-log").classList.contains("hidden"));
  $("btn-skip").onclick = () => director?.requestSkip();
  $("btn-close-battle").onclick = () => {
    const hasPick = state.profile?.pending_upgrade?.remaining_count > 0 && state.battleKind === "live";
    closeBattle();
    if (hasPick) openUpgradeModalIfNeeded();
  };

  // 战力公式弹窗、系统设置弹窗、升级三选一弹窗 & Escape 快捷关闭
  $("btn-close-power").onclick = closePowerModal;
  $("power-modal").onclick = (event) => {
    if (event.target === $("power-modal")) closePowerModal();
  };
  $("btn-settings").onclick = openSettingsModal;
  $("btn-close-settings").onclick = closeSettingsModal;
  $("btn-open-change-pwd").onclick = openChangePwdForm;
  $("btn-change-pwd-cancel").onclick = closeChangePwdForm;
  for (const id of ["input-old-pwd", "input-new-pwd", "input-confirm-new-pwd"]) {
    $(id).addEventListener("input", () => setChangePwdError(""));
  }
  $("change-pwd-form").onsubmit = (event) => {
    event.preventDefault();
    submitChangePassword();
  };
  $("settings-modal").onclick = (event) => {
    if (event.target === $("settings-modal")) closeSettingsModal();
  };
  $("btn-open-upgrade").onclick = openUpgradeModalIfNeeded;
  $("btn-close-upgrade").onclick = () => $("upgrade-modal").classList.add("hidden");
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("power-modal").classList.contains("hidden")) {
      closePowerModal();
    } else if (!$("settings-modal").classList.contains("hidden")) {
      closeSettingsModal();
    } else if (!$("upgrade-modal").classList.contains("hidden")) {
      $("upgrade-modal").classList.add("hidden");
    } else if (state.activeDrawer !== "none") {
      closeDrawer();
    }
  });

  // 任务与成就浮窗交互
  document.querySelectorAll("[data-quest-tab]").forEach((btn) => {
    btn.onclick = () => switchQuestTab(btn.dataset.questTab);
  });
  $("btn-quest-claim-all").onclick = () => {
    if (state.questClaimPending || !state.profile) return;
    state.questClaimPending = true;
    sock.send("C2S_ClaimAllQuests", { category: state.questTab });
  };

  // 邮件浮窗快捷按钮
  $("btn-mail-claim-all").onclick = () => {
    if (state.mailPending || !state.profile) return;
    state.mailPending = true;
    sock.send("C2S_MailClaimAll", {});
  };
  $("btn-mail-clean").onclick = () => {
    if (state.mailPending || !state.profile) return;
    state.mailPending = true;
    sock.send("C2S_MailDelete", { mail_id: 0n });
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
  syncSoundSwitchUI();
  $("btn-mute").onclick = () => {
    sfx.muted = !sfx.muted;
    setBattleAudioMuted(sfx.muted);
    syncSoundSwitchUI();
  };

  state.staminaTimer = setInterval(updateStaminaDisplay, 1000);
  mountStandbyActors();

  // 若本地存在未过期的会话令牌，自动登录进入游戏；否则直接停留在登录页
  const savedAuth = loadSavedAuth();
  if (savedAuth) {
    $("input-account").value = savedAuth.account;
    attemptTokenAutoLogin(savedAuth);
  } else {
    $("input-account").focus();
  }
});
