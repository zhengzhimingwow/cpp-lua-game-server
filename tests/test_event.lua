local Event = require("common.event")
local async = require("common.async")

local function expect(first, second, actual, detail)
    assert(actual == first and detail == second,
        ("expected (%s, %s), got (%s, %s)"):format(first, second, actual, detail))
end

local function noop() end
expect(nil, "invalid_event", Event.on("", noop))
expect(nil, "invalid_event", Event.once(42, noop))
expect(nil, "invalid_event", Event.emit(nil))
expect(nil, "invalid_callback", Event.on("test.args", {}))
expect(nil, "invalid_callback", Event.once("test.args", nil))
expect(0, 0, Event.emit("test.args"))

-- 同一函数可独立订阅，返回 false 仍算成功。中间的监听器报错不影响后续调用。
local trace, args = ""
local function receive(...)
    trace, args = trace .. "r", table.pack(...)
    return false
end
local a = Event.on("test.args", receive)
local bad = Event.once("test.args", function()
    trace = trace .. "!"
    error("expected failure")
end)
local b = Event.on("test.args", receive)
assert(math.type(a) == "integer" and math.type(b) == "integer" and a ~= b)
assert(math.type(bad) == "integer" and bad ~= a and bad ~= b)
local payload = {}
expect(2, 1, Event.emit("test.args", nil, payload, 9007199254740993, nil))
assert(trace == "r!r" and args.n == 4 and args[1] == nil and args[2] == payload)
assert(args[3] == 9007199254740993 and args[4] == nil)
assert(Event.off(bad) == false and Event.off(a) == true and Event.off(a) == false)
expect(1, 0, Event.emit("test.args"))
assert(trace == "r!rr" and args.n == 0 and Event.off(b) == true)

-- 嵌套派发看不到正在执行的 once。回到外层后仍禁止热更，跳过已注销项，新项下次生效。
local victim, removed, late, reloaded, why, inner_ok, inner_failed
trace = ""
Event.once("test.edit", function(label)
    trace = trace .. "O"
    if label == "outer" then
        inner_ok, inner_failed = Event.emit("test.edit", "inner")
        reloaded, why = G.reload("common.async")
        removed = Event.off(victim)
        late = Event.on("test.edit", function() trace = trace .. "+" end)
    end
end)
victim = Event.on("test.edit", function() trace = trace .. "V" end)
local tail = Event.on("test.edit", function(label) trace = trace .. label end)
expect(2, 0, Event.emit("test.edit", "outer"))
assert(inner_ok == 2 and inner_failed == 0 and trace == "OVinnerouter")
assert(reloaded == false and why == "event_in_progress")
assert(removed == true and math.type(late) == "integer")
assert(G.reload("common.async"))
expect(2, 0, Event.emit("test.edit", "next"))
assert(trace == "OVinnerouternext+" and Event.off(tail) and Event.off(late))

-- 逆序热更两个模块。常驻监听按依赖顺序先执行，新增临时监听留到下次。
do
    local load, first, extra = loadfile, true
    local token = assert(Event.on("test.order", function() trace = trace .. "T" end))
    loadfile = function(...)
        local chunk = assert(load(...))
        return function(name, path)
            local mod = chunk(name, path)
            mod.on_reload = function()
                expect(nil, "not_running", Event.emit("test.order"))
                expect(nil, "not_running", Event.on("test.order", noop))
                assert(not Event.off(token))
            end
            mod.events = {["test.order"] = function()
                if name == "gamesvr.brawl" then
                    trace = trace .. "B"
                    if first then
                        first = false
                        extra = Event.once("test.order", function() trace = trace .. "+" end)
                    end
                    error("isolated module listener")
                end
                trace = trace .. "H"
            end}
            return mod
        end
    end
    local batch = {"gamesvr.handler", "gamesvr.brawl"}
    assert(G.reload(batch))
    loadfile = load
    trace = ""
    expect(2, 1, Event.emit("test.order"))
    assert(trace == "BHT" and extra)
    expect(3, 1, Event.emit("test.order"))
    assert(trace == "BHTBHT+" and not Event.off(extra))
    assert(G.reload(batch))
    expect(1, 0, Event.emit("test.order"))
    assert(Event.off(token))
end

-- 频繁注销只留下有效回调，整理后仍按注册顺序派发。
do
    local ids, seen = {}, {}
    for i = 1, 100 do
        ids[i] = assert(Event.on("test.bulk", function() seen[#seen + 1] = i end))
    end
    for i = 1, 100 do
        if i % 5 ~= 0 then assert(Event.off(ids[i])) end
    end
    expect(20, 0, Event.emit("test.bulk"))
    for i = 1, 20 do
        assert(seen[i] == i * 5 and Event.off(ids[seen[i]]))
    end
    expect(0, 0, Event.emit("test.bulk"))
end

-- 互相触发的监听到深度上限后只失败一次，退出时必须恢复派发和热更。
do
    local calls, errors = 0, 0
    local function recurse(next_name, back)
        calls = calls + 1
        local _, count = Event.emit(next_name, back, next_name)
        errors = errors + count
    end
    local x = Event.on("test.x", recurse)
    local y = Event.on("test.y", recurse)
    expect(1, 0, Event.emit("test.x", "test.y", "test.x"))
    assert(calls == 32 and errors == 1)
    assert(Event.off(x) and Event.off(y) and G.reload("common.async"))
end

-- 即使调用者可挂起，监听器也必须同步结束。
local continued
Event.once("test.yield", function() coroutine.yield("unexpected") end)
Event.once("test.yield", function() continued = true end)
local co = coroutine.create(function() return Event.emit("test.yield") end)
local resumed, ok, failed = coroutine.resume(co)
assert(resumed and coroutine.status(co) == "dead" and continued and ok == 1 and failed == 1)
local slept, reason, pending = nil, nil, async.pending()
Event.once("test.sleep", function() slept, reason = async.sleep(1) end)
assert(async.run(nil, function() ok, failed = Event.emit("test.sleep") end))
assert(ok == 1 and failed == 0 and slept == false and reason == "not_yieldable")
assert(async.pending() == pending)

-- 闭包是对象唯一的强引用，分别验证注销、一次性派发和停服释放。
local weak = setmetatable({}, {__mode = "v"})
local function watch(key, subscribe)
    local value = {}
    weak[key] = value
    return subscribe("test." .. key, function() return value end)
end
local cancelled = watch("cancelled", Event.on)
watch("fired", Event.once)
local live, unused = watch("live", Event.on), watch("unused", Event.once)
collectgarbage("collect")
assert(weak.cancelled and weak.fired and weak.live and weak.unused)
assert(Event.off(cancelled))
expect(1, 0, Event.emit("test.fired"))
collectgarbage("collect")
assert(not weak.cancelled and not weak.fired and weak.live and weak.unused)

-- 停服取消挂起任务，清理函数也不能向仍未拆除的模块发通知。
local closing
assert(async.run(nil, function()
    local guard <close> = setmetatable({}, {__close = function()
        closing = table.pack(Event.emit("test.live"))
    end})
    async.sleep(60000)
end))

function check_events_stopped()
    expect(nil, "not_running", table.unpack(closing, 1, closing.n))
    expect(nil, "not_running", Event.on("test.live", noop))
    expect(nil, "not_running", Event.once("test.live", noop))
    expect(nil, "not_running", Event.emit("test.live"))
    assert(Event.off(live) == false and Event.off(unused) == false)
    collectgarbage("collect")
    assert(not weak.live and not weak.unused)
end
