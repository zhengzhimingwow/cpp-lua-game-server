-- 入口负责连接 C++ 与 Lua。生命周期和自然时钟统一由模块管理器调度。
G = {State = {sessions = {}}}

local Manager = require("common.module_manager")
local Event = require("common.event")
local modules = Manager.new(require("gamesvr.modules"), Event)
require("common.player_modules").bind(modules.order)
local config = modules:get("config.brawl_cfg")
local handler = modules:get("gamesvr.handler")
local autosave = modules:get("common.autosave")
local async = modules:get("common.async")
local player = modules:get("gamesvr.player")
local PlayerBase = modules:get("gamesvr.player_base")
local pvp = modules:get("gamesvr.pvp")
local rank = modules:get("gamesvr.rank")
local monitor = modules:get("gamesvr.monitor")

function OnInit()
    return modules:init()
end

function OnStart()
    return modules:start()
end

function OnConfigReload(tables)
    return config.reload(tables)
end

-- 监听端口前按 UID 分页加载。新角色在创角写入成功后走同一个入口。
function OnUserBase(row)
    PlayerBase.register(row)
end

-- 启服同步预载异步 PvP 防守快照，供离线对手匹配直接读取。
function OnDefenseSnapshot(row)
    pvp.register_snapshot(row)
end

-- 启服同步预载单服排行榜历史纪录、乐斗首胜与结算奖单。
function OnRankEntry(row)
    rank.register_entry(row)
end

function OnRankPvpWin(row)
    rank.register_pvp_win(row)
end

function OnRankReward(row)
    rank.register_reward(row)
end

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
    player.logout(conn_id, reason)
    handler.on_close(conn_id, reason)
end

function OnSecond(dt) modules:clock("on_second", dt) end
function OnMinute(dt) modules:clock("on_minute", dt) end
function OnHour(dt)   modules:clock("on_hour", dt) end
function OnDay(dt)    modules:clock("on_day", dt) end
function OnWeek(dt)   modules:clock("on_week", dt) end

function OnMonitor()
    monitor.dump()
end

function G.reload(names)
    return modules:reload(names)
end

function OnReload(names)
    return G.reload(names)
end

local function prepare_stop(name, fn)
    local ok, err = xpcall(fn, debug.traceback)
    if not ok then cpp.log_error("[Shutdown] " .. name .. " failed: " .. tostring(err)) end
    return ok
end

function OnShutdown()
    -- 先冻结变更并关闭等待中的协程，再拆除各模块，最后由 C++ 驱动断连和存盘。
    local frozen = prepare_stop("common.autosave", autosave.begin_shutdown)
    local cancelled = prepare_stop("common.async", async.shutdown)
    local stopped = modules:shutdown()
    return frozen and cancelled and stopped
end

function OnFlushRecords()
    return autosave.flush_all() + rank.flush_pending()
end
