-- 周期额度按 (角色, 玩法, 对象) 独立记录。只存已用量，剩余额度使用最新配置计算。
local async = require("common.async")
local autosave = require("common.autosave")
local players = require("common.player_modules")
local items = require("gamesvr.player_items")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerModule, ItemReason = enums.PlayerModule, enums.ItemReason
local period = require("common.period")
local M = {}

local function valid_scope(rule, scope)
    return math.type(scope) == "integer" and
        ((rule.scoped == 0 and scope == 0) or (rule.scoped == 1 and scope > 0))
end

local function track(p, row)
    local record, why = autosave.track("d_user_counter", row, p)
    if not record then return nil, why end
    local records = p.modules[PlayerModule.COUNTERS].records
    local id = row.counter_id
    records[id] = records[id] or {}
    records[id][row.scope_id] = record
    return record
end

function M.on_player_load(p, data, timeout_ms)
    data.records = {}
    data.now = cpp.now_sec()
    local ok, rows, errno = async.await(function(done)
        return cpp.db_load_counters(p.user_id, done)
    end, timeout_ms)
    if not ok then return false, rows or "db_error", errno end
    if type(rows) ~= "table" then return false, "invalid_counters" end
    for _, row in ipairs(rows) do
        local rule = cfg.COUNTERS[row.counter_id]
        if row.user_id ~= p.user_id or not rule or not valid_scope(rule, row.scope_id)
            or math.type(row.period_id) ~= "integer" or row.period_id <= 0
            or math.type(row.reset_at) ~= "integer" or row.reset_at <= 0
            or math.type(row.free_used) ~= "integer" or row.free_used < 0
            or math.type(row.paid_used) ~= "integer" or row.paid_used < 0 then
            return false, "invalid_counters"
        end
        local record, why = track(p, row)
        if not record then return false, why end
    end
    return true
end

-- 访问时按服务端时间确定周期。系统时钟短暂回拨不能让在线玩家重复领取额度。
function M.on_player_day(_, data)
    data.now = math.max(data.now, cpp.now_sec())
end

local function context(uid, id)
    local p = players.get(uid)
    if not p then return nil, "offline" end
    local rule = math.type(id) == "integer" and cfg.COUNTERS[id]
    if not rule then return nil, "invalid_counter" end
    local data = p.modules[PlayerModule.COUNTERS]
    data.now = math.max(data.now, cpp.now_sec())
    local period_id, reset_at = period.current(rule, data.now)
    if not period_id then return nil, "inactive" end
    return p, rule, data, period_id, reset_at
end

local function usage(data, rule, scope, period_id)
    local bucket = data.records[rule.counter_id]
    local record = bucket and bucket[scope]
    local row = record and record.row
    local current = row and row.period_id == period_id and row.reset_at > data.now
    local free, paid = current and row.free_used or 0, current and row.paid_used or 0
    return {
        scope_id = scope, free_used = free, paid_used = paid,
        free_left = math.max(0, rule.free_limit - free),
        paid_left = math.max(0, rule.paid_limit - paid),
    }, record
end

function M.get(uid, id, scope)
    local p, rule, data, period_id, reset_at = context(uid, id)
    if not p then return nil, rule end
    if not valid_scope(rule, scope) then return nil, "invalid_scope" end
    local state = usage(data, rule, scope, period_id)
    state.period_id, state.reset_at = period_id, reset_at
    return state
end

function M.list(uid, id, scopes)
    local p, rule, data, period_id, reset_at = context(uid, id)
    if not p then return nil, rule end
    if scopes == nil then scopes = {} end
    if type(scopes) ~= "table" then return nil, "invalid_scope" end
    if rule.scoped == 0 and #scopes == 0 then scopes = {0} end
    if #scopes < 1 or #scopes > 100 then return nil, "invalid_scope" end
    local result = {counter_id = id, period_id = period_id, reset_at = reset_at,
        reset_type = rule.reset_type, server_time = data.now, free_limit = rule.free_limit,
        paid_limit = rule.paid_limit, usages = {}}
    if rule.paid_limit > 0 then
        result.price = {item_id = rule.cost_item, quantity = rule.cost_qty, name = cfg.ITEMS[rule.cost_item].name}
    end
    local seen = {}
    for i, scope in ipairs(scopes) do
        if not valid_scope(rule, scope) or seen[scope] then return nil, "invalid_scope" end
        seen[scope] = true
        result.usages[i] = usage(data, rule, scope, period_id)
    end
    return result
end

-- 支持单次、十连等整批操作。调用方只能确认总价，不能指定实际扣款或覆盖额度。
local function apply(uid, id, scope, count, payment, commit)
    if G.State.stopping then return false, "stopping" end
    local p, rule, data, period_id, reset_at = context(uid, id)
    if not p then return false, rule end
    if not valid_scope(rule, scope) then return false, "invalid_scope" end
    if math.type(count) ~= "integer" or count < 1 then return false, "invalid_count" end
    local state, record = usage(data, rule, scope, period_id)
    local free = math.min(count, state.free_left)
    local paid = count - free
    if paid > state.paid_left then return false, "limit" end
    local cost
    if paid > 0 then
        if paid > math.maxinteger // rule.cost_qty then return false, "overflow" end
        cost = {item_id = rule.cost_item, quantity = paid * rule.cost_qty}
        if type(payment) ~= "table" or payment.item_id ~= cost.item_id or payment.quantity ~= cost.quantity then
            return false, "confirm_cost", cost
        end
        local ok, why = items.check(uid, {cost})
        if not ok then return false, why end
    end
    local result = {free = free, paid = paid, cost = cost}
    if not commit then return true, result end
    if not record then
        local why
        record, why = track(p, {user_id = uid, counter_id = id, scope_id = scope,
            period_id = 0, reset_at = 0, free_used = 0, paid_used = 0})
        if not record then return false, why end
    end
    -- 预检到提交之间无等待。先记次，扣款发出 ITEMS_CHANGED 时观察者已能看到本次用量。
    local ok, why = autosave.update(record, {period_id = period_id, reset_at = reset_at,
        free_used = state.free_used + free, paid_used = state.paid_used + paid})
    if not ok then return false, why end
    if cost then assert(items.spend(uid, {cost}, ItemReason.COUNTER, id)) end
    return true, result
end

function M.check(uid, id, scope, count, payment)
    return apply(uid, id, scope, count, payment, false)
end

function M.use(uid, id, scope, count, payment)
    return apply(uid, id, scope, count, payment, true)
end

return M
