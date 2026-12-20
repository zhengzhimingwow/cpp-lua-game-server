-- C++ 登记表、键和可写列。Lua 按字段跟踪变更，按记录调度和确认存盘。
local M = {}
local schemas = cpp.snapshot_tables()
for _, schema in pairs(schemas) do
    schema.order = {}
    for key in pairs(schema.keys) do table.insert(schema.order, key) end
    table.sort(schema.order)
end

G.State.autosave = G.State.autosave or {records = {}, groups = {}, dirty = {}}
local state = G.State.autosave

local function valid(kind, value)
    if type(kind) == "number" then
        if type(value) ~= "string" or #value > 4 * kind then return false end
        local length = utf8.len(value)
        return length and length <= kind
    end
    return math.type(value) == "integer" and
        (kind == "bigint" or (kind == "int" and value >= -2147483648 and value <= 2147483647))
end

-- row 来自已加载的数据库记录，可包含非存盘字段。owner 用于一次释放同一对象的多表多行。
function M.track(name, row, owner)
    if G.State.stopping then return nil, "stopping" end
    local schema = schemas[name]
    if not schema then return nil, "unknown_table" end
    if type(row) ~= "table" then return nil, "invalid_fields" end
    owner = owner or row
    if type(owner) ~= "table" then return nil, "invalid_owner" end
    local group = state.groups[owner]
    if group and group.closing then return nil, "closing" end
    -- 键按固定顺序编码，整数保留 64 位，字符串带长度，避免拼接复合键冲突。
    local key, parts = {}, {name, "\0"}
    for _, field in ipairs(schema.order) do
        local value = rawget(row, field)
        if not valid(schema.keys[field], value) then return nil, "invalid_key" end
        key[field] = value
        parts[#parts + 1] = string.pack(type(value) == "string" and ">s4" or ">i8", value)
    end
    if key[schema.shard_key] < 0 or (key.server_id and key.server_id <= 0) then
        return nil, "invalid_key"
    end
    local id = table.concat(parts)
    if state.records[id] then return nil, "record_busy" end
    for field, kind in pairs(schema.fields) do
        if not valid(kind, rawget(row, field)) then return nil, "invalid_fields" end
    end
    group = group or {records = {}, owner = owner}
    local record = {id = id, name = name, key = key, row = row, group = group,
                    version = 0, dirty = false, dirty_fields = {}, failures = 0}
    state.groups[owner] = group
    group.records[record] = true
    state.records[id] = record
    return record
end

local function detach(r)
    local group = r.group
    state.records[r.id], group.records[r] = nil, nil
    if not next(group.records) then
        state.groups[group.owner] = nil
        if group.done then group.done() end
    end
end

local function cancel_timer(r)
    if r.timer then
        cpp.cancel_timer(r.timer)
        r.timer = nil
    end
end

local function mark_clean(r)
    cancel_timer(r)
    r.dirty, state.dirty[r], r.failures = false, nil, 0
end

local function schedule(r, delay)
    if G.State.stopping or r.timer or r.saving then return end
    r.timer = cpp.add_timer_once(delay or math.random(180000, 240000), function()
        r.timer = nil
        require("common.autosave").flush(r)
    end)
end

function M.update(r, changes)
    if G.State.stopping then return false, "stopping" end
    if type(r) ~= "table" or state.records[r.id] ~= r then return false, "not_tracked" end
    if r.group.closing then return false, "closing" end
    if type(changes) ~= "table" then return false, "invalid_fields" end
    local fields, changed = schemas[r.name].fields, false
    for field, value in next, changes do
        if not valid(fields[field], value) then return false, "invalid_fields" end
        if rawget(r.row, field) ~= value then changed = true end
    end
    if not changed then return true end
    -- 整批校验成功后才修改。只为实际变化的字段记录版本，未入队前改回原值可撤销。
    r.version = r.version + 1
    for field, value in next, changes do
        local old = rawget(r.row, field)
        if old ~= value then
            local dirty = r.dirty_fields[field] or {original = old}
            dirty.version = r.version
            rawset(r.row, field, value)
            if value == dirty.original then
                r.dirty_fields[field] = nil
            else
                r.dirty_fields[field] = dirty
            end
        end
    end
    if next(r.dirty_fields) then
        r.dirty, state.dirty[r] = true, true
        schedule(r)
    else
        mark_clean(r)
    end
    return true
end

local function notify_clean(r, ok, reason)
    local waiters = r.clean_waiters
    if not waiters then return end
    r.clean_waiters = nil
    for _, cb in ipairs(waiters) do cb(ok, reason) end
end

local function failed(r, reason)
    r.saving = nil
    r.failures = r.failures + 1
    local server_id = r.key.server_id or rawget(r.row, "server_id") or "-"
    cpp.log_warn(string.format("[Save] table=%s server=%s shard_key=%d version=%d reason=%s failures=%d",
        r.name, server_id, r.key[schemas[r.name].shard_key], r.version, tostring(reason), r.failures))
    notify_clean(r, false, reason)
    schedule(r, math.min(30000, 1000 * (1 << math.min(r.failures, 5))))
end

local function confirmed(r, snapshot)
    r.saving, r.verify, r.failures = nil, nil, 0
    -- 只确认该次提交的字段。回包前又修改的列以已落库值为新的比较基准。
    for field, saved in pairs(snapshot.values) do
        local dirty = r.dirty_fields[field]
        if dirty.version <= snapshot.version or rawget(r.row, field) == saved then
            r.dirty_fields[field] = nil
        else
            dirty.original = saved
        end
    end
    if not next(r.dirty_fields) then
        mark_clean(r)
        notify_clean(r, true)
        if r.group.closing then detach(r) end
    elseif r.group.closing and not G.State.stopping then
        require("common.autosave").flush(r)
    else
        schedule(r)
    end
end

-- 写入零行或执行中断线，先按完整记录键查回。读失败时下一次仍然优先核对。
local function verify(r, snapshot)
    r.verify = snapshot
    local accepted, reason = cpp.db_load_record(r.name, r.key, function(ok, row, errno)
        if not ok then return failed(r, errno) end
        r.verify = nil
        if not row then return failed(r, "missing_record") end
        for field, value in pairs(r.key) do
            if row[field] ~= value then return failed(r, "key_mismatch") end
        end
        for field, value in pairs(snapshot.written or snapshot.values) do
            if row[field] ~= value then return failed(r, "snapshot_mismatch") end
        end
        confirmed(r, snapshot)
    end)
    if not accepted then failed(r, reason) end
    return accepted, reason
end

function M.flush(r)
    if type(r) ~= "table" or state.records[r.id] ~= r or not r.dirty then return false, "clean" end
    if r.saving then return false, "in_flight" end
    cancel_timer(r)
    if G.State.stopping and r.failures >= 3 then return false, "retry_limit" end
    if r.verify then
        r.saving = r.verify
        return verify(r, r.verify)
    end
    local snapshot = {version = r.version, values = {}}
    for field in pairs(r.dirty_fields) do snapshot.values[field] = rawget(r.row, field) end
    -- 整行 UPSERT 同时写入未变更列。版本确认只处理本轮脏列，读回核对全部写入值。
    local schema = schemas[r.name]
    if schema.full_snapshot then
        snapshot.written = {}
        for field in pairs(schema.fields) do snapshot.written[field] = rawget(r.row, field) end
    end
    r.saving = snapshot
    local accepted, reason = cpp.db_save_record(r.name, r.key, snapshot.written or snapshot.values, function(ok, rows, errno)
        if ok and rows == 1 then
            confirmed(r, snapshot)
        elseif (ok and rows == 0) or errno == 2013 then
            verify(r, snapshot)
        else
            failed(r, ok and "unexpected_row_count" or errno)
        end
    end)
    if accepted then
        -- 写入结果尚未确认，改回入队前的值也需要保留，不能把它当成未变更。
        for field in pairs(snapshot.values) do r.dirty_fields[field].original = nil end
    else
        failed(r, reason)
    end
    return accepted, reason
end

-- 等待单条记录当前所有脏列和在途写入全部落库确认（供原子跨表领奖前对齐余额使用）。
function M.wait_clean(r, done)
    if type(done) ~= "function" then return false, "invalid_callback" end
    if type(r) ~= "table" or state.records[r.id] ~= r then return false, "not_tracked" end
    if not r.dirty and not r.saving then
        done(true)
        return true
    end
    r.clean_waiters = r.clean_waiters or {}
    r.clean_waiters[#r.clean_waiters + 1] = done
    if not r.saving then
        local ok, reason = M.flush(r)
        if not ok and reason ~= "in_flight" then
            -- failed() 已触发 notify_clean；若因其他原因未触发则显式通知
            notify_clean(r, false, reason)
        end
    end
    return true
end

-- 仅在记录处于干净态且经数据库读回确认后，同步内存基线而不标脏。
function M.sync_baseline(r, values)
    if type(r) ~= "table" or state.records[r.id] ~= r then return false, "not_tracked" end
    if r.dirty or r.saving or r.group.closing then return false, "busy" end
    if type(values) ~= "table" then return false, "invalid_fields" end
    local fields = schemas[r.name].fields
    for field, value in next, values do
        if not valid(fields[field], value) then return false, "invalid_fields" end
    end
    for field, value in next, values do
        rawset(r.row, field, value)
    end
    return true
end

-- 主动存盘不卸载对象。每条记录独立入队，返回第一个未能提交的原因。
function M.flush_owner(owner)
    local group = state.groups[owner]
    if not group then return false, "clean" end
    local dirty, rejected = false, nil
    for r in pairs(group.records) do
        if r.dirty then
            dirty = true
            local ok, reason = M.flush(r)
            if not ok then rejected = rejected or reason end
        end
    end
    if not dirty then return false, "clean" end
    return not rejected, rejected
end

-- 下线或卸载业务对象。该对象名下所有表的脏记录均确认后才通知调用方释放对象。
function M.release(owner, done)
    if done ~= nil and type(done) ~= "function" then return false, "invalid_callback" end
    local group = state.groups[owner]
    if not group then return false, "not_tracked" end
    if group.closing then return false, "closing" end
    group.closing, group.done = true, done
    for r in pairs(group.records) do
        cancel_timer(r)
        if not r.dirty then detach(r)
        elseif not G.State.stopping then M.flush(r) end
    end
    return true
end

function M.begin_shutdown()
    if G.State.stopping then return end
    G.State.stopping = true
    for r in pairs(state.dirty) do
        cancel_timer(r)
        r.failures = 0
    end
end

function M.flush_all()
    M.begin_shutdown()
    local remaining = 0
    for r in pairs(state.dirty) do
        remaining = remaining + 1
        if not r.saving then M.flush(r) end
    end
    return remaining
end

return M
