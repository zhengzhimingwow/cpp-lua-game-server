local Manager = require("common.module_manager")
local trace = {}
local function add(value)
    trace[#trace + 1] = value
end

local function expect(expected)
    local actual = table.concat(trace, ",")
    assert(actual == expected, actual .. " expected " .. expected)
    trace = {}
end

local function reject(specs, message)
    local ok, err = pcall(Manager.new, specs)
    assert(not ok and tostring(err):find(message, 1, true), tostring(err))
end

-- 清单有误时不执行任何模块顶层代码。
package.preload.a = function() add("loaded"); return {} end
reject({{name = "a"}, {name = "a"}}, "duplicate module a")
reject({{name = "a", deps = {"absent"}}}, "missing dependency absent")
reject({{name = "a", deps = {"b"}}, {name = "b", deps = {"a"}}}, "dependency cycle")
reject({{name = "a", deps = {"a"}}}, "dependency cycle")
reject({{name = "a"}, [3] = {name = "b"}}, "missing index 2")
reject({{name = "a", deps = {bad = true}}}, "invalid index")
reject({{name = "a", player_key = ""}}, "invalid player_key")
reject({{name = "a", player_key = "bag"}, {name = "b", player_key = "bag"}}, "duplicate player_key bag")
expect("")
package.loaded.bad_player = {on_player_day = true}
reject({{name = "bad_player"}}, "requires player_key")
reject({{name = "bad_player", player_key = "bad"}}, "bad_player.on_player_day")
package.preload.bad = function() return {on_minute = 42} end
reject({{name = "bad"}}, "bad.on_minute")
package.preload.bad_return = function() return true end
reject({{name = "bad_return"}}, "must return a table")
for _, events in ipairs({false, {[""] = function() end}, {tick = true}, setmetatable({}, {})}) do
    package.loaded.bad_events = {events = events}
    reject({{name = "bad_events"}}, "bad_events")
end
local late = {events = {}}
function late.on_start() late.events.tick = 1 end
package.loaded.late = late
local invalid = Manager.new({{name = "late"}})
assert(invalid:init())
local started, why = pcall(invalid.start, invalid)
assert(not started and why:find("late.events[tick]", 1, true) and invalid:shutdown())

-- 菱形依赖，注册顺序与启动顺序不同。共享依赖只执行一次。
local specs = {
    {name = "d", deps = {"b", "c"}},
    {name = "c", deps = {"a"}},
    {name = "b", deps = {"a"}},
    {name = "a"},
}
for _, name in ipairs({"a", "b", "c", "d"}) do
    package.preload[name] = function()
        add("load." .. name)
        return {
            on_init = function() add("init." .. name) end,
            on_start = function() add("start." .. name) end,
            on_shutdown = function() add("stop." .. name) end,
        }
    end
end
local function fixture()
    for _, spec in ipairs(specs) do package.loaded[spec.name] = nil end
    local manager = Manager.new(specs)
    expect("load.a,load.b,load.c,load.d")
    return manager
end

local manager = fixture()
assert(manager:get("a") == require("a"))
assert(not pcall(manager.get, manager, "missing"))
require("b").on_init = function() error("failed init") end
assert(not manager:init())
assert(not pcall(manager.start, manager))
assert(manager:shutdown() and manager:shutdown())
expect("init.a,stop.a")

manager = fixture()
require("b").on_start = function() return false, "failed start" end
assert(manager:init() and not manager:start())
assert(manager:shutdown())
expect("init.a,init.b,init.c,init.d,start.a,stop.d,stop.c,stop.b,stop.a")

manager = fixture()
require("a").on_second = function() error("isolated") end
require("b").on_second = function(dt) add("second." .. dt.second) end
require("c").on_shutdown = function() error("failed stop") end
manager:clock("on_second", {second = 1})
assert(manager:init() and manager:start())
assert(not pcall(manager.init, manager) and not pcall(manager.start, manager))
expect("init.a,init.b,init.c,init.d,start.a,start.b,start.c,start.d")
manager:clock("on_second", {second = 2})
expect("second.2")

-- 只替换测试加载器，验证候选表拒绝、旧表地址、时钟增删、重载不重复初始化。
local old = require("b")
local search, load = package.searchpath, loadfile
local candidate
package.searchpath = function(name) assert(name == "b"); return "b.lua" end
loadfile = function(path) assert(path == "b.lua"); return function() return candidate end end
for _, bad in ipairs({
    {on_reload = function() error("bad reload") end},
    {on_reload = function() return false end},
    {on_second = true},
    {on_reload = function() candidate.on_start = "bad" end},
}) do
    candidate = bad
    assert(not manager:reload("b"))
    manager:clock("on_second", {second = 3})
    expect("second.3")
end
candidate = {
    on_init = function() add("init.again") end,
    on_start = function() add("start.again") end,
    on_reload = function() add("reload") end,
    on_day = function() add("day") end,
    on_shutdown = function() add("new.stop.b") end,
}
assert(manager:reload("b"))
package.searchpath, loadfile = search, load
assert(require("b") == old and old.on_second == nil)
manager:clock("on_second", {second = 4})
manager:clock("on_day", {})
expect("reload,day")
assert(not manager:shutdown() and not manager:shutdown())
manager:clock("on_day", {})
assert(not manager:reload("b"))
expect("stop.d,new.stop.b,stop.a")

-- 同一批先编译所有脚本，再依次载入，最后执行钩子。后置失败不改变旧时钟列表。
manager = fixture()
require("a").on_week = function() add("old.week") end
assert(manager:init() and manager:start())
expect("init.a,init.b,init.c,init.d,start.a,start.b,start.c,start.d")
local base, other = require("a"), require("c")
local fail = true
package.searchpath = function(name) return name end
loadfile = function(name)
    add("compile." .. name)
    return function()
        add("load." .. name)
        local mod = {}
        if name == "a" then
            mod.on_second = function() add("new.second") end
        end
        mod.on_reload = function()
            add("hook." .. name)
            assert(not manager:reload("a"))
            if name == "b" and fail then
                other.leaked = true
                error("reject batch")
            end
        end
        return mod
    end
end
local batch = {"b", "a"}
local order = "compile.a,compile.b,load.a,load.b,hook.a,hook.b"
assert(not manager:reload(batch) and not other.leaked)
assert(base == require("a") and not base.on_second)
manager:clock("on_second", {})
manager:clock("on_week", {})
expect(order .. ",old.week")
fail = false
assert(manager:reload(batch))
manager:clock("on_second", {})
manager:clock("on_week", {})
expect(order .. ",new.second")
package.searchpath, loadfile = search, load
local co = coroutine.create(function() return manager:reload("a") end)
local resumed, ok, reason = coroutine.resume(co)
assert(resumed and not ok and reason == "not_main_thread")
assert(manager:shutdown())
expect("stop.d,stop.c")

-- 不能用缺少停服接口的文件覆盖仍在服务中的模块。
local autosave, async = require("common.autosave"), require("common.async")
local flush, shutdown = autosave.flush_all, async.shutdown
loadfile = function() return function() return {} end end
assert(not G.reload("common.autosave") and autosave.flush_all == flush)
assert(not G.reload("common.async") and async.shutdown == shutdown)
loadfile = load

-- 用真实 C++ 时钟入口转发到五个 Lua 钩子。
local handler = require("gamesvr.handler")
local monitor = require("gamesvr.monitor")
for _, name in ipairs({"minute", "hour", "day", "week"}) do
    local mod = name == "minute" and monitor or handler
    mod["on_" .. name] = function(dt)
        assert(dt.year == 2023 and dt.month == 11)
        add(name)
    end
end
function check_clocks()
    expect("minute,hour,day,week")
end
handler.on_shutdown = function() add("stop"); return false end
function check_shutdown()
    expect("stop")
    assert(G.State.stopping and not G.reload("gamesvr.handler"))
end
