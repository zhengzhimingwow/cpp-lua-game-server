-- 会话和角色归属由业务层校验。多表存盘交给共用模块。
local autosave = require("common.autosave")
local async = require("common.async")
local Event = require("common.event")
local EVENT = require("gamesvr.events")
local PlayerModules = require("common.player_modules")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local PlayerItems = require("gamesvr.player_items")
local M = {}

function M.on_init()
    G.State.players = {}  -- 在线玩家和等待下线存盘的快照
    G.State.loading = {}  -- 正在读库的会话
    -- 支持进程内多个区服。未配置时按首次用号请求异步申请。
    local server_ids = os.getenv("GAME_SERVER_IDS")
    if server_ids then
        for value in (server_ids .. ","):gmatch("([^,]*),") do
            local sid = math.tointeger(value)
            assert(sid and sid > 0 and sid <= 9000000, "invalid GAME_SERVER_IDS")
            local ready, reason = cpp.prepare_ids(sid, "user")
            if not ready and reason ~= "pending" then
                cpp.log_warn(string.format("[ID] warmup server=%d reason=%s", sid, reason))
            end
        end
    end
end

local function initial_combat_power(fighter, arsenal)
    local weapon_cnt = #arsenal
    return fighter.base_hp_max + (fighter.base_str + fighter.base_agi + fighter.base_spd) * 12 + weapon_cnt * 40
end

function M.create(server_id, account, name, timeout_ms)
    local now = cpp.now_sec()
    local fighter = PlayerFighter.new_row(now)
    local arsenal = PlayerArsenal.new_init_rows(now)
    local base = PlayerBase.new_row(server_id, account, name, now, initial_combat_power(fighter, arsenal))
    local ok, id, errno = async.await(function(done)
        return cpp.db_insert_user(base, fighter, arsenal, done)
    end, timeout_ms)
    if not ok then return false, id or "db_error", errno or 0 end
    return true, id, 0
end

function M.get(uid)
    return PlayerModules.get(uid)
end

function M.on_day(dt)
    local today = dt.year * 10000 + dt.month * 100 + dt.day
    for _, p in pairs(G.State.players) do
        if p.conn_id then PlayerModules.day(p, today) end
    end
end

local function release(p)
    if PlayerItems.defer_release(p.user_id, function() release(p) end) then
        return
    end
    local function done()
        PlayerModules.release(p)
        if G.State.players[p.user_id] == p then G.State.players[p.user_id] = nil end
    end
    local ok, why = autosave.release(p, done)
    -- 第一个存盘句柄挂接之前也可能失败。
    if not ok and why == "not_tracked" then done() end
end

-- 正常返回、异常、超时、断线关闭协程都要归还本次登录的占位。
local loading_guard = {
    __close = function(guard)
        local uid, sess = guard.uid, guard.sess
        if guard.pending then release(guard.pending) end
        if G.State.loading[uid] == sess then G.State.loading[uid] = nil end
        if sess.loading == uid then sess.loading = nil end
    end,
}

-- 连接由调度器绑定，调用方只传已校验归属的 UID。
function M.load(user_id, timeout_ms)
    local state = G.State
    local sess, conn_id = async.session()
    if state.stopping then return false, "stopping" end
    if not sess then return false, "no_session" end
    if math.type(user_id) ~= "integer" or user_id <= 0 then
        return false, "invalid_argument"
    end
    if sess.user_id or sess.loading or state.players[user_id] or state.loading[user_id] or
        PlayerItems.is_claim_busy(user_id) then
        return false, "player_busy"
    end
    if not cpp.db_enabled then return false, "db_disabled" end
    local resident = state.residents[user_id]
    if not resident then return false, "not_found" end
    local p = {user_id = user_id, resident = resident, modules = {}}
    local guard <close> = setmetatable({uid = user_id, sess = sess, pending = p}, loading_guard)
    sess.loading, state.loading[user_id] = user_id, sess
    local ok, why, errno = PlayerModules.load(p, timeout_ms)
    if not ok then return false, why == "record_busy" and "player_busy" or why, errno end
    if state.loading[user_id] ~= sess or state.sessions[conn_id] ~= sess or sess.closing then
        return false, "no_session"
    end
    guard.pending = nil
    p.conn_id, state.players[user_id], sess.user_id = conn_id, p, user_id
    PlayerModules.login(p)
    return true, user_id, 0
end

function M.flush(user_id)
    return autosave.flush_owner(G.State.players[user_id])
end

function M.logout(conn_id, reason, keep_session)
    local sess = G.State.sessions[conn_id]
    if not sess then return end
    local was_closing = sess.closing
    async.cancel_session(sess)
    if keep_session and not was_closing then
        sess.closing = nil
    end
    sess.account = nil
    local p = G.State.players[sess.user_id]
    if not p or p.conn_id ~= conn_id then return end
    p.conn_id, sess.user_id = nil, nil
    PlayerModules.logout(p, reason)
    release(p)
    -- 连接已经解绑，存盘可能仍在等待确认。停服后的断连不再向业务模块派发。
    Event.emit(EVENT.PLAYER_LOGOUT, p.user_id, conn_id, reason, cpp.now_sec())
end

return M
