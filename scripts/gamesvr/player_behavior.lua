-- 业务只上报已经发生的行为。每个规则有独立的周期和进度，目标值不截断进度。
local async = require("common.async")
local autosave = require("common.autosave")
local players = require("common.player_modules")
local period = require("common.period")
local Event = require("common.event")
local EVENT = require("gamesvr.events")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerModule = enums.PlayerModule
local BehaviorType, BehaviorMode = cfg.BehaviorType, enums.BehaviorMode
local ItemDirection = enums.ItemDirection
local M = {}

local function track(p, row)
    local record, why = autosave.track("d_user_behavior", row, p)
    if record then p.modules[PlayerModule.BEHAVIOR].records[row.rule_id] = record end
    return record, why
end

function M.on_player_load(p, data, timeout_ms)
    data.records, data.now = {}, cpp.now_sec()
    local ok, rows, errno = async.await(function(done)
        return cpp.db_load_behaviors(p.user_id, done)
    end, timeout_ms)
    if not ok then return false, rows or "db_error", errno end
    if type(rows) ~= "table" then return false, "invalid_behaviors" end
    for _, row in ipairs(rows) do
        if type(row) ~= "table" or row.user_id ~= p.user_id or
            math.type(row.rule_id) ~= "integer" or row.rule_id <= 0 or
            math.type(row.period_id) ~= "integer" or row.period_id < 0 or
            math.type(row.reset_at) ~= "integer" or row.reset_at < 0 or
            (row.period_id == 0) ~= (row.reset_at == 0) or
            math.type(row.progress) ~= "integer" or row.progress < 0 then
            return false, "invalid_behaviors"
        end
        local record, why = track(p, row)
        if not record then return false, why end
    end
    return true
end

local function current(data, rule)
    local key, reset_at = period.current(rule, data.now)
    local record = data.records[rule.rule_id]
    local row = record and record.row
    local valid = row and row.period_id == key and (row.reset_at == 0 or row.reset_at > data.now)
    return valid and row.progress or 0, key, reset_at, record
end

local function snapshot(data, id)
    local rule = math.type(id) == "integer" and cfg.BEHAVIOR_RULES[id]
    if not rule or rule.enabled ~= 1 then return nil, "invalid_rule" end
    local value, key, reset_at = current(data, rule)
    return {rule_id = id, name = rule.name, progress = value, target = rule.target,
        reached = rule.target > 0 and value >= rule.target, active = key ~= nil,
        period_id = key or 0, reset_at = reset_at or 0}
end

function M.get(uid, id)
    local data = players.get(uid, PlayerModule.BEHAVIOR)
    if not data then return nil, "offline" end
    data.now = math.max(data.now, cpp.now_sec())
    return snapshot(data, id)
end

function M.list(uid, ids)
    local data = players.get(uid, PlayerModule.BEHAVIOR)
    if not data then return nil, "offline" end
    if type(ids) ~= "table" or #ids < 1 or #ids > 100 then return nil, "invalid_list" end
    data.now = math.max(data.now, cpp.now_sec())
    local entries, seen = {}, {}
    for i = 1, #ids do
        local id = ids[i]
        if seen[id] then return nil, "invalid_list" end
        local entry, why = snapshot(data, id)
        if not entry then return nil, why end
        entries[i], seen[id] = entry, true
    end
    return entries
end

local function matches(rule, fields)
    for _, condition in ipairs(rule.conditions) do
        if not condition.compare(fields[condition.field], condition.value) then return false end
    end
    return true
end

local function valid_fields(schema, fields)
    if type(fields) ~= "table" then return false end
    for name, kind in pairs(schema) do
        local value = rawget(fields, name)
        if type(kind) == "table" and (math.type(value) ~= "integer" or not kind.names[value]) then
            return false
        end
        if kind == "int" and (math.type(value) ~= "integer" or value < 0) then return false end
        if kind == "bool" and type(value) ~= "boolean" then return false end
        if kind == "str" and type(value) ~= "string" then return false end
    end
    for name in next, fields do
        if not schema[name] then return false end
    end
    return true
end

---@param type_id BehaviorType
function M.record(uid, type_id, fields)
    if G.State.stopping then return false, "stopping" end
    local p = players.get(uid)
    if not p then return false, "offline" end
    local spec = math.type(type_id) == "integer" and cfg.BEHAVIOR_TYPES[type_id]
    if not spec then return false, "invalid_type" end
    if fields == nil then fields = {} end
    if not valid_fields(spec.schema, fields) then return false, "invalid_fields" end
    local data = p.modules[PlayerModule.BEHAVIOR]
    data.now = math.max(data.now, cpp.now_sec())
    local changes, pending = {}, {}
    for _, rule in ipairs(spec.rules) do
        if matches(rule, fields) then
            local before, key, reset_at, record = current(data, rule)
            if key then
                local n = rule.mode == BehaviorMode.COUNT and 1 or fields[rule.value_field]
                local after
                if rule.mode == BehaviorMode.MAX then
                    after = math.max(before, n)
                else
                    -- 永久进度饱和后保持最大值，其他规则继续计数。
                    after = before + math.min(n, math.maxinteger - before)
                end
                if after ~= before then
                    if not record then
                        local why
                        record, why = track(p, {user_id = uid, rule_id = rule.rule_id,
                            period_id = 0, reset_at = 0, progress = 0})
                        if not record then return false, why end
                    end
                    pending[#pending + 1] = {record = record, reset_at = reset_at}
                    changes[#changes + 1] = {rule_id = rule.rule_id, period_id = key,
                        before = before, after = after, crossed = before < rule.target and after >= rule.target}
                end
            end
        end
    end
    -- 所有命中规则更新完才通知，监听者可以直接查询其他目标的最新进度。
    for i, change in ipairs(changes) do
        local entry = pending[i]
        assert(autosave.update(entry.record, {period_id = change.period_id,
            reset_at = entry.reset_at, progress = change.after}))
    end
    if #changes > 0 then Event.emit(EVENT.BEHAVIOR_CHANGED, uid, type_id, changes) end
    return true, #changes
end

-- 已有结算事件只在这里转换一次。新玩法也可以直接调用 record。
local function report(uid, type_id, fields)
    local ok, why = M.record(uid, type_id, fields)
    if not ok then error(("record type=%d uid=%d failed: %s"):format(type_id, uid, why)) end
end

M.events = {
    [EVENT.PVE_SETTLED] = function(uid, stage, _, won, first)
        report(uid, BehaviorType.PVE, {stage_id = stage, won = won, first_clear = first})
    end,
    [EVENT.PVP_SETTLED] = function(uid, target, _, won, revenge)
        report(uid, BehaviorType.PVP, {target_uid = target, won = won, revenge = revenge})
    end,
    [EVENT.ITEMS_CHANGED] = function(uid, reason, changes, counter_id)
        for _, change in ipairs(changes) do
            local delta = change.after - change.before
            report(uid, BehaviorType.ITEM, {item_id = change.item_id, direction = delta > 0 and ItemDirection.GAIN or ItemDirection.SPEND,
                quantity = math.abs(delta), reason = reason, counter_id = counter_id})
        end
    end,
    [EVENT.LEVEL_CHANGE] = function(uid, before, level)
        report(uid, BehaviorType.LEVEL, {level = level, delta = level - before})
    end,
    [EVENT.PLAYER_LOGIN] = function(uid, is_new)
        report(uid, BehaviorType.LOGIN, {is_new = is_new})
    end,
    [EVENT.UPGRADE_CHOSEN] = function(uid, chosen)
        report(uid, BehaviorType.UPGRADE, {chosen_id = chosen})
    end,
}

return M
