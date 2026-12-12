-- ============================================================================
-- Lua 业务总入口（贯彻“数据 State 与 逻辑 Code 分离”以支持不停机热更新）
-- ============================================================================

-- 全局持久状态表：热更新任何逻辑模块时，G.State 中的在线会话和玩家内存数据 100% 保留
G = G or {}
G.State = G.State or {
    sessions = {},  -- [conn_id] = { peer = "...", connect_time = 0, msg_count = 0 }
}
G.State.players = G.State.players or {}  -- [user_id] 在线玩家和等待下线保存的快照
G.State.loading = G.State.loading or {}  -- [user_id] 正在读库的会话

-- 校验整个候选表后再替换旧逻辑，避免热更时静默丢失某条请求。
local function valid_handlers(mod)
    if type(mod) ~= "table" then return false end
    for _, name in ipairs({"on_connect", "on_close", "on_minute", "on_shutdown"}) do
        if type(rawget(mod, name)) ~= "function" then
            cpp.log_error("[Protocol] Missing callback " .. name)
            return false
        end
    end
    for name in pairs(cpp.MessageId) do
        if name:sub(1, 4) == "C2S_" and type(rawget(mod, name)) ~= "function" then
            cpp.log_error("[Protocol] Missing handler " .. name)
            return false
        end
    end
    for name in next, mod do
        if type(name) == "string" and name:sub(1, 4) == "C2S_" and not cpp.MessageId[name] then
            cpp.log_error("[Protocol] Unknown handler " .. name)
            return false
        end
    end
    return true
end

-- 安全热更新模块（原地更新旧表字段，保证所有缓存的 require 引用即时生效；语法/运行错自动回滚）
function G.reload(mod_name)
    local path, err = package.searchpath(mod_name, package.path)
    if not path then
        cpp.log_error(string.format("[HotReload] Module '%s' not found: %s", mod_name, tostring(err)))
        return false, "module_not_found"
    end

    local chunk, load_err = loadfile(path)
    if not chunk then
        cpp.log_error(string.format("[HotReload] Syntax error in '%s': %s", mod_name, tostring(load_err)))
        return false, "syntax_error"
    end

    local ok, new_mod = pcall(chunk)
    if not ok then
        cpp.log_error(string.format("[HotReload] Runtime error loading '%s': %s", mod_name, tostring(new_mod)))
        return false, "runtime_error"
    end

    if mod_name == "gamesvr.handler" and not valid_handlers(new_mod) then
        return false, "invalid_handlers"
    end
    local old_mod = package.loaded[mod_name]
    if type(old_mod) == "table" and type(new_mod) == "table" then
        -- 1. 清理已被新代码删除的旧函数/字段
        for k in pairs(old_mod) do
            if new_mod[k] == nil then
                old_mod[k] = nil
            end
        end
        -- 2. 原地覆盖写入新函数/字段，保持 old_mod 表地址不变
        for k, v in pairs(new_mod) do
            old_mod[k] = v
        end
    else
        package.loaded[mod_name] = new_mod
    end

    cpp.log_info(string.format("[HotReload] Reloaded module '%s' successfully!", mod_name))
    return true, "ok"
end

-- 加载业务处理器（后续按模块拆分）
local handler = require("gamesvr.handler")
assert(valid_handlers(handler), "invalid gamesvr.handler")
local autosave = require("common.autosave")
local async = require("common.async")
local player = require("gamesvr.player")
local PlayerBase = require("gamesvr.player_base")
local pvp = require("gamesvr.pvp")

-- 监听端口前按 UID 分页加载。新角色在两张表提交后走同一个入口。
function OnUserBase(row)
    PlayerBase.register(row)
end

-- 启服同步预载异步 PvP 防守快照，供离线对手匹配直接读取。
function OnDefenseSnapshot(row)
    pvp.register_snapshot(row)
end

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

-- ============================================================================
-- 供 C++ 底座回调的全局入口函数
-- ============================================================================

function OnConnect(conn_id, peer_addr)
    handler.on_connect(conn_id, peer_addr)
end

-- C++ 已完成消息号、方向、结构校验。按当前模块表查找，热更新后不用重连。
function OnClientMessage(conn_id, name, req)
    local sess = G.State.sessions[conn_id]
    if not sess then return cpp.ErrorCode.ERROR_INTERNAL end
    sess.msg_count = sess.msg_count + 1
    local reply, fields = handler[name](sess, req, conn_id)
    -- 非零错误由 C++ 统一回包。显式返回 ERROR_OK 表示处理器已自行处理响应。
    if type(reply) ~= "string" then return reply end
    local ok, reason = cpp.send_proto(conn_id, reply, fields)
    if not ok then
        cpp.log_error(string.format("[Protocol] %s -> %s failed: %s", name, reply, reason))
        return cpp.ErrorCode.ERROR_INTERNAL
    end
    return cpp.ErrorCode.ERROR_OK
end

function OnClose(conn_id, reason)
    player.logout(conn_id)
    handler.on_close(conn_id, reason)
end

function OnMinute(dt)
    handler.on_minute(dt)
end

function OnHour(dt)
    cpp.log_info(string.format("[Lua][OnHour] %04d-%02d-%02d %02d:00 weekday=%d",
        dt.year, dt.month, dt.day, dt.hour, dt.weekday))
end

function OnDay(dt)
    cpp.log_info(string.format("[Lua][OnDay] Cross day %04d-%02d-%02d weekday=%d",
        dt.year, dt.month, dt.day, dt.weekday))
end

function OnWeek(dt)
    cpp.log_info(string.format("[Lua][OnWeek] Cross week %04d-%02d-%02d",
        dt.year, dt.month, dt.day))
end

function OnReload(mod_name)
    local ok = G.reload(mod_name)
    return ok
end

function OnShutdown()
    autosave.begin_shutdown()
    async.shutdown()
    handler.on_shutdown()
end

function OnFlushRecords()
    return autosave.flush_all()
end

local now_dt = cpp.get_datetime()
cpp.log_info(string.format("[Lua] main.lua loaded. date=%04d-%02d-%02d weekday=%d",
    now_dt.year, now_dt.month, now_dt.day, now_dt.weekday))
