-- 会话和角色归属由业务层校验。多表存盘交给共用模块。
local autosave = require("common.autosave")
local async = require("common.async")
local PlayerBase = require("gamesvr.player_base")
local PlayerWallet = require("gamesvr.player_wallet")
local M = {}

function M.create(server_id, account, name, timeout_ms)
    local now = cpp.now_sec()
    local base = PlayerBase.new_row(server_id, account, name, now)
    local wallet = PlayerWallet.new_row(now)
    local ok, id, errno = async.await(function(done)
        return cpp.db_insert_user(base, wallet, done)
    end, timeout_ms)
    if not ok then return false, id or "db_error", errno or 0 end
    return true, id, 0
end

local function bind(user_id, conn_id, wallet)
    local p = {user_id = user_id, conn_id = conn_id}
    local ok, why = PlayerBase.attach(p)
    if not ok then return nil, why end
    ok, why = PlayerWallet.attach(p, wallet)
    if not ok then
        autosave.release(p)
        return nil, why
    end
    return p
end

-- 正常返回、异常、超时、断线关闭协程都要归还本次登录的占位。
local loading_guard = {
    __close = function(guard)
        local uid, sess = guard.uid, guard.sess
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
    if sess.user_id or sess.loading or state.players[user_id] or state.loading[user_id] then
        return false, "player_busy"
    end
    if not cpp.db_enabled then return false, "db_disabled" end
    if not PlayerBase.exists(user_id) then return false, "not_found" end
    local guard <close> = setmetatable({uid = user_id, sess = sess}, loading_guard)
    sess.loading, state.loading[user_id] = user_id, sess
    local ok, wallet, errno = async.await(function(done)
        return PlayerWallet.load(user_id, done)
    end, timeout_ms)
    if not ok then return false, wallet or "db_error", errno or 0 end
    if state.loading[user_id] ~= sess or state.sessions[conn_id] ~= sess then
        return false, "no_session"
    end
    local p, why = bind(user_id, conn_id, wallet)
    if not p then return false, why == "record_busy" and "player_busy" or why, 0 end
    state.players[user_id] = p
    sess.user_id = user_id
    return true, user_id, 0
end

function M.flush(user_id)
    return autosave.flush_owner(G.State.players[user_id])
end

function M.logout(conn_id)
    local sess = G.State.sessions[conn_id]
    if not sess then return end
    async.cancel_session(sess)
    local p = G.State.players[sess.user_id]
    if not p or p.conn_id ~= conn_id then return end
    p.conn_id, sess.user_id = nil, nil
    autosave.release(p, function()
        if G.State.players[p.user_id] == p then G.State.players[p.user_id] = nil end
    end)
end

return M
