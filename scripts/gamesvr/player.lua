-- 会话和角色归属由业务层校验。多表存盘交给共用模块。
local autosave = require("common.autosave")
local M = {}

-- 新角色的业务初值统一在这里设置。数据库行和生成的结构体只提供零值。
function M.create(server_id, account, name, callback)
    local now = cpp.now_sec()
    return cpp.db_insert_user({
        server_id = server_id, account = account, name = name,
        level = 1, create_time = now, updated_at = now,
    }, callback)
end

-- 拒绝重复上线，防止旧会话下线存盘未完成时从库里加载过期数据。
function M.load(conn_id, user_id, callback)
    local state = G.State
    local sess = state.sessions[conn_id]
    if state.stopping then return false, "stopping" end
    if not sess then return false, "no_session" end
    if math.type(user_id) ~= "integer" or type(callback) ~= "function" then
        return false, "invalid_argument"
    end
    if sess.user_id or sess.loading or state.players[user_id] or state.loading[user_id] then
        return false, "player_busy"
    end
    local accepted, reason = cpp.db_load_user(user_id, function(ok, user, errno)
        if state.loading[user_id] ~= sess then return end
        state.loading[user_id] = nil
        sess.loading = nil
        if state.stopping or state.sessions[conn_id] ~= sess then return end
        if not ok or not user then
            callback(false, ok and "not_found" or "db_error", errno)
            return
        end
        local record, why = autosave.track("d_user", user)
        if not record then
            callback(false, why == "record_busy" and "player_busy" or why, 0)
            return
        end
        user.conn_id, user.progress = conn_id, record
        state.players[user_id] = user
        sess.user_id = user_id
        callback(true, user_id, 0)
    end)
    if accepted then
        sess.loading = user_id
        state.loading[user_id] = sess
    end
    return accepted, reason
end

function M.update(user_id, changes)
    local p = G.State.players[user_id]
    if G.State.stopping then return false, "stopping" end
    if not p or not p.conn_id then return false, "offline" end
    local ok, reason = autosave.update(p.progress, changes)
    if reason == "invalid_fields" then return false, "invalid_progress" end
    return ok, reason
end

function M.flush(user_id)
    return autosave.flush_owner(G.State.players[user_id])
end

function M.logout(conn_id)
    local sess = G.State.sessions[conn_id]
    if not sess then return end
    if sess.loading then G.State.loading[sess.loading] = nil end
    local p = G.State.players[sess.user_id]
    if not p or p.conn_id ~= conn_id then return end
    p.conn_id, sess.user_id = nil, nil
    autosave.release(p, function()
        if G.State.players[p.user_id] == p then G.State.players[p.user_id] = nil end
    end)
end

return M
