-- 主线程按需采样。只统计当前会话和活动记录，避免扫描离线角色。
local async = require("common.async")
local Event = require("common.event")
local M = {}
local names = {[0] = "unknown"}
for name, id in pairs(cpp.MessageId) do names[id] = name end

function M.on_start()
    local now = cpp.steady_ms()
    G.State.monitor = {started = now, window_start = now}
end

local function count(t)
    local n = 0
    for _ in pairs(t) do n = n + 1 end
    return n
end

local function summarize(rows)
    local total, errors = 0, 0
    for _, row in pairs(rows) do
        total, errors = total + row.count, errors + row.errors
        row.avg_us = row.total_us / row.count
    end
    return total, errors
end

local function sample(take_window)
    local state = G.State
    local clock = state.monitor
    local now = cpp.steady_ms()
    local s = {
        lua_bytes = math.floor(collectgarbage("count") * 1024),
        elapsed_ms = now - (take_window and clock.window_start or clock.started),
        sessions = count(state.sessions), loading = count(state.loading),
        online = 0, closing = 0, async_pending = async.pending(),
        dirty = count(state.autosave.dirty), db = cpp.db_stats(),
    }
    for _, p in pairs(state.players) do
        if p.conn_id then s.online = s.online + 1 else s.closing = s.closing + 1 end
    end
    if take_window then
        s.messages, s.events = cpp.take_message_window(), Event._take_window()
        clock.window_start = now
    else
        s.messages, s.events = cpp.message_stats(), Event.stats()
    end
    s.message_count, s.message_errors = summarize(s.messages)
    s.event_count, s.event_errors = summarize(s.events)
    return s
end

-- 累计快照不改变分钟统计。调用方只持有标量和独立的表。
function M.snapshot()
    return sample(false)
end

local function details(scope, kind, rows)
    local keys = {}
    for key in pairs(rows) do keys[#keys + 1] = key end
    table.sort(keys)
    for _, key in ipairs(keys) do
        local r = rows[key]
        local label = names[key] and ("id=%d name=%s"):format(key, names[key]) or "name=" .. key
        local listeners = r.listeners and (" listeners=%d listener_errors=%d"):format(r.listeners, r.listener_errors) or ""
        cpp.log_info(("[Monitor][%s] scope=%s %s count=%d errors=%d total_us=%d avg_us=%.2f max_us=%d%s")
            :format(kind, scope, label, r.count, r.errors, r.total_us, r.avg_us, r.max_us, listeners))
    end
end

local function report(scope)
    local s = sample(scope ~= "total")
    local db = s.db
    local busiest, backlog = -1, 0
    for i, n in ipairs(db.workers) do
        if n > backlog then busiest, backlog = i - 1, n end
    end
    cpp.log_info(("[Monitor] scope=%s elapsed_ms=%d sessions=%d online=%d loading=%d closing=%d " ..
        "lua_bytes=%d async_pending=%d dirty=%d db_enabled=%d db_pending=%d db_peak=%d " ..
        "db_workers=%d busiest_worker=%d busiest_pending=%d messages=%d message_errors=%d events=%d event_errors=%d")
        :format(scope, s.elapsed_ms, s.sessions, s.online, s.loading, s.closing,
            s.lua_bytes, s.async_pending, s.dirty, db.enabled and 1 or 0, db.pending, db.peak_pending,
            #db.workers, busiest, backlog, s.message_count, s.message_errors, s.event_count, s.event_errors))
    details(scope, "Message", s.messages)
    details(scope, "Event", s.events)
end

function M.dump()
    report("total")
end

function M.on_minute()
    report("minute")
end

function M.on_shutdown()
    if G.State.monitor then report("shutdown") end
end

return M
