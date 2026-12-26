-- ============================================================================
-- GameSvr 业务消息处理器（纯逻辑模块，无本地状态，可随时不停机 G.reload 热更）
-- ============================================================================

local auth = require("gamesvr.auth")
local brawl = require("gamesvr.brawl")
local pvp = require("gamesvr.pvp")
local rank = require("gamesvr.rank")
local quest = require("gamesvr.quest")
local mail = require("gamesvr.mail")
local items = require("gamesvr.player_items")
local counters = require("gamesvr.player_counters")
local behavior = require("gamesvr.player_behavior")
local M = {}

function M.on_start()
    local dt = cpp.get_datetime()
    cpp.log_info(string.format("[Handler] Ready %04d-%02d-%02d weekday=%d",
        dt.year, dt.month, dt.day, dt.weekday))
end

function M.on_connect(conn_id, peer_addr)
    G.State.sessions[conn_id] = {
        peer = peer_addr,
        connect_time = cpp.now_sec(),
        msg_count = 0,
    }
    cpp.log_info(string.format("[Handler] Session created conn_id=%d peer=%s", conn_id, peer_addr))
end

-- 函数名对应 proto 的请求名。成功时返回响应名和字段表，失败时返回共享错误码。
function M.C2S_Echo(sess, req)
    -- 为帧中的消息号、Protobuf 字段头和回包计数留出空间。
    if #req.data == 0 or #req.data > 1024 * 1024 - 32 then
        return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end
    return "S2C_Echo", { data = req.data, count = sess.msg_count }
end

function M.C2S_Ping(_, req)
    return "S2C_Pong", { nonce = req.nonce, server_time_ms = cpp.now_ms() }
end

function M.C2S_Register(sess, req, conn_id)
    return auth.register(sess, req, conn_id)
end

function M.C2S_Login(sess, req, conn_id)
    return auth.login(sess, req, conn_id)
end

function M.C2S_TokenLogin(sess, req, conn_id)
    return auth.token_login(sess, req, conn_id)
end

function M.C2S_Logout(sess, req, conn_id)
    return auth.logout(sess, req, conn_id)
end

function M.C2S_ChangePassword(sess, req, conn_id)
    return auth.change_password(sess, req, conn_id)
end

function M.C2S_FighterInfo(sess)
    return brawl.fighter_info(sess)
end

function M.C2S_ItemList(sess)
    if not sess.user_id then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local list = items.list(sess.user_id)
    if not list then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    return "S2C_ItemList", {items = list}
end

function M.C2S_BehaviorList(sess, req)
    if not sess.user_id then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local entries, why = behavior.list(sess.user_id, req.rule_ids)
    if not entries then
        return why == "offline" and cpp.ErrorCode.ERROR_PLAYER_BUSY or cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end
    return "S2C_BehaviorList", {entries = entries}
end

function M.C2S_CounterList(sess, req)
    if not sess.user_id then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local list, why = counters.list(sess.user_id, req.counter_id, req.scope_ids)
    if not list then
        if why == "inactive" then return cpp.ErrorCode.ERROR_COUNTER_INACTIVE end
        return why == "offline" and cpp.ErrorCode.ERROR_PLAYER_BUSY or cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end
    return "S2C_CounterList", list
end

function M.C2S_PveChallenge(sess, req)
    return brawl.pve_challenge(sess, req)
end

function M.C2S_ChooseUpgrade(sess, req, conn_id)
    return brawl.choose_upgrade(sess, req, conn_id)
end

function M.C2S_Rename(sess, req)
    return brawl.rename(sess, req)
end

function M.C2S_PvpTargetList(sess, req)
    return pvp.target_list(sess, req)
end

function M.C2S_PvpChallenge(sess, req, conn_id)
    return pvp.pvp_challenge(sess, req, conn_id)
end

function M.C2S_BattleRecordList(sess, req, conn_id)
    return pvp.battle_record_list(sess, req, conn_id)
end

function M.C2S_GetBattleReplay(sess, req, conn_id)
    return pvp.get_battle_replay(sess, req, conn_id)
end

function M.C2S_RankPeriods(sess)
    return rank.periods(sess)
end

function M.C2S_RankList(sess, req)
    return rank.rank_list(sess, req)
end

function M.C2S_QuestList(sess)
    return quest.list(sess)
end

function M.C2S_ClaimQuest(sess, req)
    return quest.claim(sess, req)
end

function M.C2S_ClaimAllQuests(sess, req)
    return quest.claim_all(sess, req)
end

function M.C2S_MailList(sess)
    return mail.list(sess)
end

function M.C2S_MailRead(sess, req)
    return mail.read(sess, req)
end

function M.C2S_MailClaim(sess, req, conn_id)
    return mail.claim(sess, req, conn_id)
end

function M.C2S_MailClaimAll(sess, req, conn_id)
    return mail.claim_all(sess, req, conn_id)
end

function M.C2S_MailDelete(sess, req)
    return mail.delete(sess, req)
end

function M.on_close(conn_id, reason)
    local sess = G.State.sessions[conn_id]
    if sess then
        cpp.log_info(string.format("[Handler] Session closed conn_id=%d peer=%s handled_msgs=%d reason=%s",
            conn_id, sess.peer, sess.msg_count, reason))
        G.State.sessions[conn_id] = nil
    end
end

function M.on_hour(dt)
    cpp.log_info(string.format("[Lua][OnHour] %04d-%02d-%02d %02d:00 weekday=%d",
        dt.year, dt.month, dt.day, dt.hour, dt.weekday))
end

function M.on_day(dt)
    cpp.log_info(string.format("[Lua][OnDay] Cross day %04d-%02d-%02d weekday=%d",
        dt.year, dt.month, dt.day, dt.weekday))
end

function M.on_week(dt)
    cpp.log_info(string.format("[Lua][OnWeek] Cross week %04d-%02d-%02d",
        dt.year, dt.month, dt.day))
end

function M.on_shutdown()
    local count = 0
    for _ in pairs(G.State.sessions) do
        count = count + 1
    end
    cpp.log_info(string.format("[Handler][OnShutdown] Flushing %d active sessions before exit...", count))
end

return M
