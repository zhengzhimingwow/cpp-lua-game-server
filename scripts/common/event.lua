-- 一个 GameSvr VM 只绑定一个事件系统。常驻监听跟随模块版本，临时监听由订阅者注销。
local Event = {}
local service
local dynamic, handles = {}, {}
local next_id, depth = 0, 0
local MAX_DEPTH = 32
local totals, window, named = {}, {}, 0
local MAX_NAMES = 64

local function add(stats, name, elapsed, passed, failed)
    local s = stats[name]
    if not s then
        s = {count = 0, errors = 0, total_us = 0, max_us = 0, listeners = 0, listener_errors = 0}
        stats[name] = s
    end
    s.count = s.count + 1
    if failed > 0 then s.errors = s.errors + 1 end
    s.listeners = s.listeners + passed + failed
    s.listener_errors = s.listener_errors + failed
    s.total_us = s.total_us + elapsed
    s.max_us = math.max(s.max_us, elapsed)
end

local function record(name, start, passed, failed)
    local elapsed = cpp.steady_us() - start
    -- 只保留有限个短标签，动态事件名不能无限占用内存或在统计日志中插入换行。
    if not totals[name] then
        if named >= MAX_NAMES or #name > 64 or not name:match("^[%w_.%-]+$") then
            name = "*"
        else
            named = named + 1
        end
    end
    add(totals, name, elapsed, passed, failed)
    add(window, name, elapsed, passed, failed)
    if elapsed >= 50000 then
        cpp.log_warn(("[Event] Slow dispatch name=%s elapsed_us=%d"):format(name, elapsed))
    end
    return passed, failed
end

function Event.stats()
    local copy = {}
    for name, s in pairs(totals) do
        local item = {}
        for k, v in pairs(s) do item[k] = v end
        copy[name] = item
    end
    return copy
end

function Event._take_window()
    local previous = window
    window = {}
    return previous
end

function Event._bind(manager)
    assert(not service, "event service already bound")
    service = manager
end

function Event._shutdown()
    service = nil
    dynamic, handles = {}, {}
end

function Event._dispatching()
    return depth > 0
end

local function valid(name)
    return type(name) == "string" and name ~= ""
end

local function running()
    -- 停服取消协程时的 <close> 先于模块清理执行，此时已经不能再通知业务。
    return service and service.phase == "running" and not G.State.stopping
end

local function subscribe(name, fn, once)
    if not valid(name) then return nil, "invalid_event" end
    if type(fn) ~= "function" then return nil, "invalid_callback" end
    if not running() then return nil, "not_running" end
    local list = dynamic[name]
    if not list then
        list = {name = name, depth = 0, removed = 0}
        dynamic[name] = list
    end
    next_id = next_id + 1
    local item = {id = next_id, fn = fn, once = once, list = list}
    handles[next_id] = item
    list[#list + 1] = item
    return next_id
end

function Event.on(name, fn)
    return subscribe(name, fn, false)
end

function Event.once(name, fn)
    return subscribe(name, fn, true)
end

-- 注销立即释放闭包。空位过半再按原顺序整理，避免批量注销时逐次扫描整张表。
local function compact(list)
    if list.depth > 0 or list.removed * 2 < #list then return end
    if list.removed == #list then
        dynamic[list.name] = nil
        return
    end
    local n = 0
    for i = 1, #list do
        local item = list[i]
        if item.fn then
            n = n + 1
            list[n] = item
        end
    end
    for i = #list, n + 1, -1 do list[i] = nil end
    list.removed = 0
end

function Event.off(id)
    local item = handles[id]
    if not item or not service or service.phase == "reloading" then return false end
    local list = item.list
    handles[id], item.fn = nil, nil
    list.removed = list.removed + 1
    compact(list)
    return true
end

local function notify(name, source, fn, ...)
    local ok, trace = cpp.call_sync(fn, ...)
    if not ok then
        cpp.log_error(string.format("[Event] name=%s listener=%s failed: %s", name, source, trace))
    end
    return ok
end

function Event.emit(name, ...)
    if not valid(name) then return nil, "invalid_event" end
    if not running() then return nil, "not_running" end
    local start = cpp.steady_us()
    local fixed, list = service.listeners.events[name], dynamic[name]
    if not fixed and not list then return record(name, start, 0, 0) end
    if depth >= MAX_DEPTH then error("event nesting limit reached: " .. name) end

    depth = depth + 1
    -- 进入时固定本轮范围，常驻监听新增的临时订阅也从下一次派发开始生效。
    local limit = list and #list or 0
    if list then list.depth = list.depth + 1 end
    local passed, failed = 0, 0
    if fixed then
        for _, listener in ipairs(fixed) do
            if notify(name, listener.module, listener.fn, ...) then passed = passed + 1
            else failed = failed + 1 end
        end
    end
    if list then
        for i = 1, limit do
            local item = list[i]
            local fn = item.fn
            if fn then
                if item.once then Event.off(item.id) end
                if notify(name, item.id, fn, ...) then passed = passed + 1
                else failed = failed + 1 end
            end
        end
        list.depth = list.depth - 1
        if list.removed > 0 then compact(list) end
    end
    depth = depth - 1
    return record(name, start, passed, failed)
end

return Event
