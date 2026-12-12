-- 每个服务入口持有自己的管理器。生命周期和热更共用依赖顺序，业务接口仍由 require 取得。
local Manager = {}
Manager.__index = Manager
local get_meta, set_meta = debug.getmetatable, debug.setmetatable

local clocks = {"on_second", "on_minute", "on_hour", "on_day", "on_week"}
local hooks = {"on_init", "on_start", "on_reload", "on_shutdown", table.unpack(clocks)}
local player_hooks = {"on_player_load", "on_player_login", "on_player_day", "on_player_logout", "on_player_release"}

-- 不能让 ipairs 静默漏掉有空洞的注册项。
local function check_list(list, label)
    assert(type(list) == "table", label .. " must be an array")
    local n = 0
    for k in pairs(list) do
        assert(math.type(k) == "integer" and k >= 1, label .. " invalid index")
        n = n + 1
    end
    for i = 1, n do assert(list[i] ~= nil, label .. " missing index " .. i) end
end

-- 先检查完整依赖图，再执行任何模块文件。同级按清单顺序深度优先遍历。
local function resolve(specs)
    check_list(specs, "modules")
    local entries, order, visiting, player_keys = {}, {}, {}, {}
    for i, spec in ipairs(specs) do
        assert(type(spec) == "table" and type(spec.name) == "string" and spec.name ~= "",
            "invalid module at " .. i)
        local name = spec.name
        assert(not entries[name], "duplicate module " .. name)
        assert(spec.validate == nil or type(spec.validate) == "function", name .. " invalid validator")
        if spec.deps ~= nil then check_list(spec.deps, name .. ".deps") end
        local key = spec.player_key
        if key ~= nil then
            assert(type(key) == "string" and key ~= "", name .. " invalid player_key")
            assert(not player_keys[key], "duplicate player_key " .. key)
            player_keys[key] = true
        end
        entries[name] = {name = name, deps = spec.deps or {}, validate = spec.validate, player_key = key}
    end
    local function visit(entry)
        if entry.sorted then return end
        assert(not visiting[entry], "module dependency cycle at " .. entry.name)
        visiting[entry] = true
        entry.requires = {}
        for _, name in ipairs(entry.deps) do
            local dep = entries[name]
            assert(dep, entry.name .. " missing dependency " .. tostring(name))
            visit(dep)
            entry.requires[name] = true
            for indirect in pairs(dep.requires) do entry.requires[indirect] = true end
        end
        visiting[entry] = nil
        entry.sorted = true
        order[#order + 1] = entry
    end
    for _, spec in ipairs(specs) do visit(entries[spec.name]) end
    return entries, order
end

local function validate(entry, mod)
    assert(type(mod) == "table", entry.name .. " must return a table")
    assert(getmetatable(mod) == nil, entry.name .. " must return a plain table")
    for _, hook in ipairs(hooks) do
        local fn = rawget(mod, hook)
        assert(fn == nil or type(fn) == "function", entry.name .. "." .. hook .. " must be a function")
    end
    for _, hook in ipairs(player_hooks) do
        if mod[hook] ~= nil then
            assert(entry.player_key, entry.name .. "." .. hook .. " requires player_key")
            assert(type(mod[hook]) == "function", entry.name .. "." .. hook .. " must be a function")
        end
    end
    if mod.events ~= nil then
        assert(type(mod.events) == "table" and getmetatable(mod.events) == nil,
            entry.name .. ".events must be a plain table")
        for name, fn in next, mod.events do
            assert(type(name) == "string" and name ~= "", entry.name .. " invalid event name")
            assert(type(fn) == "function", entry.name .. ".events[" .. name .. "] must be a function")
        end
    end
    if entry.validate then assert(entry.validate(mod), entry.name .. " failed validation") end
end

local function traceback(err)
    if type(err) ~= "string" and type(err) ~= "number" then err = "error object: " .. type(err) end
    return debug.traceback(tostring(err), 2)
end

local function invoke(entry, hook, ...)
    local fn = rawget(entry.mod, hook)
    if not fn then return true end
    local ok, result, reason = xpcall(fn, traceback, ...)
    if ok and result ~= false then return true end
    local message = ok and (type(reason) == "string" and reason or "returned false") or result
    cpp.log_error("[Module] " .. entry.name .. "." .. hook .. " failed: " .. message)
    return false
end

-- 时钟与事件共用一次发布。每个事件只访问订阅该事件的模块，顺序与初始化顺序一致。
local function index_listeners(order)
    local listeners = {events = {}}
    for _, hook in ipairs(clocks) do
        local list = {}
        for _, entry in ipairs(order) do
            if rawget(entry.mod, hook) then list[#list + 1] = entry end
        end
        listeners[hook] = list
    end
    for _, entry in ipairs(order) do
        if entry.mod.events then
            for name, fn in next, entry.mod.events do
                local list = listeners.events[name] or {}
                list[#list + 1] = {module = entry.name, fn = fn}
                listeners.events[name] = list
            end
        end
    end
    return listeners
end

function Manager.new(specs, bus)
    local entries, order = resolve(specs)
    for _, entry in ipairs(order) do
        entry.mod = require(entry.name)
        validate(entry, entry.mod)
    end
    local self = setmetatable({entries = entries, order = order, phase = "loaded", initialized = 0,
        bus = bus}, Manager)
    if bus then bus._bind(self) end
    return self
end

-- 入口依赖的模块必须在清单里，漏注册时不能绕过生命周期直接使用。
function Manager:get(name)
    return assert(self.entries[name], "unregistered module " .. name).mod
end

-- 初始化和启动之间由 C++ 预载常驻行。任一阶段失败由宿主统一调用 shutdown。
function Manager:init()
    assert(self.phase == "loaded", "invalid module init phase")
    self.phase = "initializing"
    for i, entry in ipairs(self.order) do
        if not invoke(entry, "on_init") then return false end
        self.initialized = i
    end
    self.phase = "initialized"
    return true
end

function Manager:start()
    assert(self.phase == "initialized", "invalid module start phase")
    self.phase = "starting"
    for _, entry in ipairs(self.order) do
        if not invoke(entry, "on_start") then return false end
    end
    -- 启动钩子也能改写其他模块的订阅，和热更一样在发布前复核最终导出。
    for _, entry in ipairs(self.order) do
        validate(entry, entry.mod)
    end
    self.listeners = index_listeners(self.order)
    self.phase = "running"
    return true
end

function Manager:clock(hook, dt)
    if self.phase ~= "running" then return end
    for _, entry in ipairs(self.listeners[hook]) do
        invoke(entry, hook, dt)
    end
end

function Manager:shutdown()
    if self.phase == "stopped" then return self.shutdown_ok end
    if self.phase == "stopping" then return false end
    self.phase = "stopping"
    local ok = true
    for i = self.initialized, 1, -1 do
        if not invoke(self.order[i], "on_shutdown") then ok = false end
    end
    if self.bus then self.bus._shutdown() end
    self.listeners = nil
    self.phase, self.shutdown_ok = "stopped", ok
    return ok
end

-- 只重载明确选中的模块。依赖在同批时先更新，未选中的依赖继续提供现有接口。
local function plan_batch(self, names)
    if type(names) == "string" then names = {names} end
    check_list(names, "reload")
    assert(#names > 0, "empty reload list")
    local all = #names == 1 and names[1] == "*"
    local selected = {}
    if not all then
        for _, name in ipairs(names) do
            assert(type(name) == "string" and self.entries[name], "unknown module " .. tostring(name))
            assert(not selected[name], "duplicate module " .. name)
            selected[name] = true
        end
    end
    local plan = {}
    for _, entry in ipairs(self.order) do
        if all or selected[entry.name] then plan[#plan + 1] = entry end
    end
    assert(#plan > 0, "no registered modules")
    return plan
end

-- 只备份根表的字段和引用。不能在这里复制玩家、协程或存盘记录。
local function snapshot(batch, root)
    local fields = {}
    for key, value in next, root do fields[key] = value end
    batch.previous[root] = fields
    batch.metatables[root] = get_meta(root)
end

-- 根表地址始终不变。已经 require 的模块和本批中新加载的模块都持有同一份引用。
local function replace(dest, src)
    for key in next, dest do
        if rawget(src, key) == nil then rawset(dest, key, nil) end
    end
    for key, value in next, src do rawset(dest, key, value) end
end

-- 顶层 require 只能使用声明过的直接或间接启动依赖。运行时的相互调用不受限制。
local function compile(self, entry)
    local path = assert(package.searchpath(entry.name, package.path))
    local env = setmetatable({}, {__index = _G, __newindex = _G})
    rawset(env, "require", function(name)
        if rawget(env, "require") and self.entries[name] and not entry.requires[name] then
            error(entry.name .. " undeclared dependency " .. name, 2)
        end
        return require(name)
    end)
    local chunk = assert(loadfile(path, "t", env))
    return function()
        local mod = chunk(entry.name, path)
        rawset(env, "require", nil)
        assert(mod ~= entry.mod, "expected a fresh module table")
        validate(entry, mod)
        return mod
    end
end

-- 在同一主线程调用栈内试装。期间不派发网络、时钟或数据库回包，也不允许协程挂起。
local function apply_batch(self, batch, names)
    local plan = plan_batch(self, names)
    local chunks, candidates = {}, {}
    for i, entry in ipairs(plan) do
        batch.current = entry.name
        chunks[i] = compile(self, entry)
    end
    -- 包含未选中模块，避免失败的钩子经 require 误改其他模块的导出。
    local loaded, globals, state = package.loaded, G, G and G.State
    snapshot(batch, _G)
    snapshot(batch, package)
    snapshot(batch, loaded)
    if globals then snapshot(batch, globals) end
    if state then snapshot(batch, state) end
    for _, entry in ipairs(self.order) do
        snapshot(batch, entry.mod)
        if entry.mod.events then snapshot(batch, entry.mod.events) end
    end
    for i, entry in ipairs(plan) do
        batch.current = entry.name
        candidates[i] = chunks[i]()
        replace(entry.mod, candidates[i])
    end
    -- 所有文件都通过初检后再调用钩子，钩子可以看到本批依赖的新接口。
    for i, entry in ipairs(plan) do
        local mod = candidates[i]
        local hook = rawget(mod, "on_reload")
        if hook then
            batch.current = entry.name
            local ok, reason = hook()
            assert(ok ~= false, reason or "on_reload returned false")
            replace(entry.mod, mod)
        end
    end
    -- 失去原来的状态表会让挂起协程、存盘回包和新请求各自读写不同对象。
    assert(rawequal(package.loaded, loaded), "package.loaded replaced")
    assert(rawequal(G, globals) and rawequal(G and G.State, state), "G.State replaced")
    if state then
        for key, value in next, batch.previous[state] do
            if type(value) == "table" then
                assert(rawequal(rawget(state, key), value), "G.State." .. tostring(key) .. " replaced")
            end
        end
    end
    for _, entry in ipairs(self.order) do
        batch.current = entry.name
        assert(rawequal(loaded[entry.name], entry.mod), "module cache replaced")
        validate(entry, entry.mod)
    end
    local published = {}
    for i, entry in ipairs(plan) do published[i] = entry.name end
    return index_listeners(self.order), table.concat(published, ",")
end

function Manager:reload(names)
    if self.phase ~= "running" then return false, "not_running" end
    if self.bus and self.bus._dispatching() then return false, "event_in_progress" end
    local _, main = coroutine.running()
    if not main then return false, "not_main_thread" end
    self.phase = "reloading"
    local batch = {current = "selection", previous = {}, metatables = {}}
    local ok, result, published = xpcall(apply_batch, traceback, self, batch, names)
    if not ok then
        for root, fields in next, batch.previous do
            replace(root, fields)
            if not rawequal(get_meta(root), batch.metatables[root]) then
                set_meta(root, batch.metatables[root])
            end
        end
        self.phase = "running"
        cpp.log_error("[HotReload] " .. batch.current .. " rejected: " .. result)
        return false, result
    end
    self.listeners = result
    self.phase = "running"
    cpp.log_info("[HotReload] Published " .. published)
    return true
end

return Manager
