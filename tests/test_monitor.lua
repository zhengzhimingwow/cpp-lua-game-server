local monitor = require("gamesvr.monitor")
local Event = require("common.event")
local logs = {}
cpp.log_info = function(line) logs[#logs + 1] = line end
cpp.log_warn = cpp.log_info
local function logged(text)
    for _, line in ipairs(logs) do
        if line:find(text, 1, true) then return line end
    end
    error("missing " .. text .. "\n" .. table.concat(logs, "\n"))
end

-- 可控单调时钟，验证嵌套耗时和同轮多个失败监听的统计口径。
local now = 0
cpp.steady_us = function() return now end
Event.on("inner", function() now = now + 5 end)
Event.once("outer", function() Event.emit("inner") end)
for _ = 1, 2 do
    Event.once("outer", function() now = now + 25000; error("listener") end)
end
Event.emit("outer")
Event.emit("outer")
logged("Slow dispatch name=outer elapsed_us=50005")
local s = monitor.snapshot()
assert(s.sessions == 1 and s.online == 0 and s.lua_bytes > 0 and s.elapsed_ms >= 0)
assert(not s.db.enabled and s.db.pending == 0 and s.db.peak_pending == 0 and #s.db.workers == 0)
assert(s.message_count == 3 and s.message_errors == 2 and s.messages[1103].errors == 0)
assert(s.messages[0].errors == 1 and s.messages[1101].errors == 1)
assert(s.event_count == 3 and s.event_errors == 1 and s.events.inner.max_us == 5)
local row = s.events.outer
assert(row.listeners == 3 and row.listener_errors == 2 and row.errors == 1)
assert(row.count == 2 and row.total_us == 50005 and row.max_us == 50005 and row.avg_us == 25002.5)
row.count, s.messages[0].count = -1, -1
local clock = G.State.monitor
assert(G.reload("*") and G.State.monitor == clock)

function check_monitor_windows()
    for _, scope in ipairs({"total", "minute"}) do
        local line = logged("[Monitor] scope=" .. scope)
        assert(line:find("messages=3 message_errors=2 events=3 event_errors=1", 1, true))
        logged("[Monitor][Message] scope=" .. scope .. " id=0 name=unknown count=1 errors=1")
        logged("[Monitor][Event] scope=" .. scope .. " name=outer count=2 errors=1 total_us=50005 avg_us=25002.50 max_us=50005")
    end
    logs = {}
    Event.emit("outer")
    OnMinute({})
    logged("messages=0 message_errors=0 events=1 event_errors=0")
    logged("name=outer count=1 errors=0 total_us=0 avg_us=0.00 max_us=0")
    assert(#logs == 2 and monitor.snapshot().events.outer.count == 3)
    logs = {}
    OnMinute({})
    assert(#logs == 1 and monitor.snapshot().message_count == 3)
    logged("messages=0 message_errors=0 events=0 event_errors=0")

    Event.emit("bad\nlabel")
    Event.emit(("a"):rep(65))
    for i = 1, 100 do Event.emit("test." .. i) end
    local events = monitor.snapshot().events
    assert(events["*"].count == 40 and events["test.62"] and not events["test.63"])
end

function check_monitor_stopped()
    local line = logged("[Monitor] scope=shutdown")
    assert(line:find("events=102 event_errors=0", 1, true))
    logged("[Monitor][Event] scope=shutdown name=* count=40")
end
