-- ============================================================================
-- GameSvr 业务消息处理器（纯逻辑模块，无本地状态，可随时不停机 G.reload 热更）
-- ============================================================================

local M = {}

-- 示例协议号（后续接入 Protobuf 统一管理）
local MSG_ECHO      = 1001  -- 业务测试回显
local MSG_GM_RELOAD = 9999  -- 内部热更新指令：payload 为模块名，如 "gamesvr.handler"

function M.on_connect(conn_id, peer_addr)
    G.State.sessions[conn_id] = {
        peer = peer_addr,
        connect_time = cpp.now_sec(),
        msg_count = 0,
    }
    cpp.log_info(string.format("[Handler] Session created conn_id=%d peer=%s", conn_id, peer_addr))
end

function M.on_message(conn_id, msg_id, payload)
    local sess = G.State.sessions[conn_id]
    if not sess then
        cpp.log_warn(string.format("[Handler] Message from unknown conn_id=%d", conn_id))
        return
    end
    sess.msg_count = sess.msg_count + 1

    if msg_id == MSG_ECHO then
        local reply = string.format("v1:count=%d:%s", sess.msg_count, payload)
        cpp.log_info(string.format("[Handler] Echo conn_id=%d reply='%s'", conn_id, reply))
        cpp.send(conn_id, MSG_ECHO, reply)
        return
    end

    if msg_id == MSG_GM_RELOAD then
        local mod_name = payload
        local ok, reason = G.reload(mod_name)
        cpp.log_audit(0, 0, "GM_HOT_RELOAD",
            string.format("conn_id=%d | mod=%s | ok=%s | reason=%s",
                conn_id, mod_name, tostring(ok), tostring(reason)))
        cpp.send(conn_id, MSG_GM_RELOAD, ok and "reload_ok" or ("reload_fail:" .. reason))
        return
    end

    cpp.log_warn(string.format("[Handler] Unknown msg_id=%d from conn_id=%d", msg_id, conn_id))
end

function M.on_close(conn_id, reason)
    local sess = G.State.sessions[conn_id]
    if sess then
        cpp.log_info(string.format("[Handler] Session closed conn_id=%d peer=%s handled_msgs=%d reason=%s",
            conn_id, sess.peer, sess.msg_count, reason))
        G.State.sessions[conn_id] = nil
    end
end

function M.on_minute(dt)
    local count = 0
    for _ in pairs(G.State.sessions) do
        count = count + 1
    end
    cpp.log_info(string.format("[Handler][OnMinute] %04d-%02d-%02d %02d:%02d sessions=%d",
        dt.year, dt.month, dt.day, dt.hour, dt.minute, count))
end

function M.on_shutdown()
    local count = 0
    for _ in pairs(G.State.sessions) do
        count = count + 1
    end
    cpp.log_info(string.format("[Handler][OnShutdown] Flushing %d active sessions before exit...", count))
end

return M
