-- 一个 VM 一份有序模块清单。这里只保存模块根表引用，数据全部由玩家持有。
local async = require("common.async")
local autosave = require("common.autosave")
local M = {}
local entries

function M.bind(order)
    assert(not entries, "player modules already bound")
    entries = {}
    for _, entry in ipairs(order) do
        if entry.player_key then entries[#entries + 1] = entry end
    end
end

-- 业务读取只看已完成登录且仍绑定连接的实例。
---@param key? PlayerModule
function M.get(uid, key)
    local p = G.State.players[uid]
    if not p or not p.conn_id then return nil, "offline" end
    if not key then return p end
    local data = p.modules[key]
    if not data then error("unknown player module " .. key, 2) end
    return data
end

-- 以 UID 为单主键、随玩家存盘的必需行。读库失败与缺行分别处理。
function M.load_record(p, data, name, missing, timeout_ms)
    local ok, row, errno = async.await(function(done)
        return cpp.db_load_record(name, {user_id = p.user_id}, done)
    end, timeout_ms)
    if not ok then return false, row or "db_error", errno end
    if not row then return false, missing end
    if row.user_id ~= p.user_id then return false, "invalid_key" end
    local record, why = autosave.track(name, row, p)
    if not record then return false, why end
    data.record = record
    return true
end

-- 加载期间 p 只在登录协程内可见。先登记空表，异常或取消也能释放当前模块。
function M.load(p, timeout_ms)
    for _, entry in ipairs(entries) do
        local data = {}
        p.modules[entry.player_key] = data
        local fn = entry.mod.on_player_load
        if fn then
            local ok, result, why, errno = xpcall(fn, debug.traceback, p, data, timeout_ms)
            if not ok then
                cpp.log_error(("[Player] uid=%d %s.on_player_load failed: %s")
                    :format(p.user_id, entry.name, type(result) == "string" and result or type(result)))
                return false, "load_error", 0
            end
            if result == false then return false, why or "load_error", errno or 0 end
        end
    end
    return true
end

-- 加载以外的回调只能同步通知。每次从模块根表取函数，热更不替换玩家实例。
local function notify(entry, hook, p, ...)
    local fn = entry.mod[hook]
    if not fn then return end
    local ok, why = cpp.call_sync(fn, p, p.modules[entry.player_key], ...)
    if not ok then
        cpp.log_error(("[Player] uid=%d %s.%s failed: %s"):format(p.user_id, entry.name, hook, why))
    end
end

function M.day(p, today)
    local previous = p.resident.day
    if previous and previous >= today then return end
    p.resident.day = today
    for _, entry in ipairs(entries) do notify(entry, "on_player_day", p, today, previous) end
end

function M.login(p)
    M.day(p, cpp.get_date_int())
    for _, entry in ipairs(entries) do notify(entry, "on_player_login", p) end
end

function M.logout(p, reason)
    for i = #entries, 1, -1 do notify(entries[i], "on_player_logout", p, reason) end
end

function M.release(p)
    -- 逆序释放，依赖一直保留到其使用者完成清理。加载中断只清理已进入的模块。
    for i = #entries, 1, -1 do
        local entry = entries[i]
        if p.modules[entry.player_key] then
            notify(entry, "on_player_release", p)
            p.modules[entry.player_key] = nil
        end
    end
end

return M
