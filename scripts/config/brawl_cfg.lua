-- 脚本热更先构建独立候选表。配置数据热更始终写入业务持有的已发布根表。
local Enum = require("common.enum")
local seed = require("config.enum_seed")
local enums = require("config.enums")
local ResetType, BehaviorMode, RewardID = enums.ResetType, enums.BehaviorMode, enums.RewardID
local RankScoreType, RankScheduleType = enums.RankScoreType, enums.RankScheduleType
local QuestCategory = enums.QuestCategory
local M = {}
local root = package.loaded["config.brawl_cfg"] or M

-- 只捕获配置根表。失败的候选版本不能改变业务已持有的枚举。
---@type ItemID
M.ItemID = Enum.readonly("ItemID", function() return root.ENUMS.ItemID end)
---@type CounterID
M.CounterID = Enum.readonly("CounterID", function() return root.ENUMS.CounterID end)
---@type BehaviorType
M.BehaviorType = Enum.readonly("BehaviorType", function() return root.ENUMS.BehaviorType end)
---@type RankBoardID
M.RankBoardID = Enum.readonly("RankBoardID", function() return root.ENUMS.RankBoardID end)

local CONST = {
    TUANTUAN_ID = 7, -- 创角、关卡和陪练统一使用红巾企鹅
    MAX_LEVEL = 30,
    STAMINA_MAX = 100,
    STAMINA_RECOVER_SEC = 360, -- 每 6 分钟回复 1 点
    PVE_STAMINA_COST = 10,
    INIT_WEAPON_ID = 1006,     -- 创角赠送：开山金锤
    MAX_BATTLE_ROUNDS = 30,
    PICK_OPTIONS = 3,          -- 升级盲盒三选一
    FORCE_PICK_BEFORE_BATTLE = true, -- 强制先选完升级盲盒才能开启下一局
}

-- 池空保底属性强化 ID（复用三选一协议）
local FALLBACK_BOOSTS = {
    [9001] = { id = 9001, name = "铁臂苦练", field = "base_str", delta = 4 },
    [9002] = { id = 9002, name = "轻功身法", field = "base_agi", delta = 4 },
    [9003] = { id = 9003, name = "疾风步法", field = "base_spd", delta = 4 },
    [9004] = { id = 9004, name = "铁布衫功", field = "base_hp_max", delta = 35 },
}

local INT_MAX = 2147483647

local function integer(row, path, field, min, max)
    local value = row[field]
    min, max = min or 0, max or INT_MAX
    if math.type(value) ~= "integer" or value < min or value > max then
        error(string.format("%s.%s expected integer in [%d, %d], got %s",
            path, field, min, max, tostring(value)), 0)
    end
    return value
end

local function text(row, path, field, limit, allow_empty)
    local value = row[field]
    local len = type(value) == "string" and utf8.len(value)
    if not len or len > limit or (len == 0 and not allow_empty) then
        error(string.format("%s.%s expected UTF-8 text of length %d..%d",
            path, field, allow_empty and 0 or 1, limit), 0)
    end
    return value
end

-- 不依赖数据库返回顺序，也不与调用方共享可修改的行。
local function index(raw, name, key, lo, hi, validate)
    local rows = raw[name]
    if type(rows) ~= "table" then error(name .. " missing table", 0) end
    local count = 0
    for i in pairs(rows) do
        if math.type(i) ~= "integer" or i < 1 then error(name .. " expected array", 0) end
        count = count + 1
    end
    local result = {}
    for i = 1, count do
        local src = rows[i]
        if type(src) ~= "table" then error(name .. " missing row " .. i, 0) end
        local id = integer(src, name .. " row " .. i, key, lo, hi)
        local path = string.format("%s[%d]", name, id)
        if result[id] then error(path .. " duplicate " .. key, 0) end
        local row = {}
        for field, value in pairs(src) do row[field] = value end
        validate(row, path)
        result[id] = row
    end
    return result
end

local function require_ids(rows, name, first, last)
    for id = first, last or first do
        if not rows[id] then error(string.format("%s missing ID %d", name, id), 0) end
    end
end

local function validate_species(row, path)
    text(row, path, "name", 32)
    text(row, path, "slogan", 128, true)
    for _, field in ipairs({"init_hp", "init_str", "init_agi", "init_spd"}) do
        integer(row, path, field, 1)
    end
end

local function validate_level(row, path)
    if row.level == CONST.MAX_LEVEL then
        integer(row, path, "need_exp", 0, 0)
    else
        integer(row, path, "need_exp", 1, math.maxinteger)
    end
    integer(row, path, "hp_gain")
    -- 属性点逐点随机分配，限制单次在主线程执行的循环次数。
    integer(row, path, "stat_points", 0, 10000)
    integer(row, path, "pick_count")
end

local function validate_weapon(row, path)
    text(row, path, "name", 32)
    text(row, path, "flavor_text", 128, true)
    integer(row, path, "category", 1, 4)
    integer(row, path, "base_dmg")
    integer(row, path, "attr_scale_bp")
    integer(row, path, "hit_mod_bp", -10000, 10000)
    integer(row, path, "max_uses")
    integer(row, path, "effect_prob_bp", 0, 10000)
    integer(row, path, "drop_weight")
    local effect = integer(row, path, "effect_type", 0, 14)
    integer(row, path, "effect_val")
    integer(row, path, "effect_val2")
    -- 战斗引擎以 1004 记录中毒事件。连击次数必须是有效的闭区间。
    if (effect == 3) ~= (row.weapon_id == 1004) then
        error(path .. ".effect_type poison is bound to weapon 1004", 0)
    end
    if effect == 9 then
        local low = integer(row, path, "effect_val", 1, CONST.MAX_BATTLE_ROUNDS)
        integer(row, path, "effect_val2", low, CONST.MAX_BATTLE_ROUNDS)
    elseif effect == 3 then
        integer(row, path, "effect_val", 1)
        integer(row, path, "effect_val2", 0, 10000)
    elseif effect == 2 or effect == 6 or effect == 7 or effect == 8 or effect == 11 or effect == 13 then
        integer(row, path, "effect_val", 0, 10000)
    end
end

-- 主动、触发被动、常驻被动由不同分支处理。两项触发被动在引擎中按技能 ID 查找。
local skill_types = {1, 1, 2, 1, 2, 3, 3, 3, 3, 1}
local function validate_skill(row, path)
    text(row, path, "name", 32)
    text(row, path, "flavor_text", 128, true)
    local effect = integer(row, path, "effect_type", 1, #skill_types)
    if integer(row, path, "skill_type", 1, 3) ~= skill_types[effect] then
        error(path .. ".skill_type incompatible with effect_type " .. effect, 0)
    end
    if (effect == 3) ~= (row.skill_id == 2003) or (effect == 5) ~= (row.skill_id == 2005) then
        error(path .. ".effect_type invalid passive skill ID (expected 2003 or 2005)", 0)
    end
    integer(row, path, "cooldown")
    integer(row, path, "max_triggers")
    integer(row, path, "trigger_prob_bp", 0, 10000)
    integer(row, path, "param1", 0, (effect == 3 or (effect >= 7 and effect <= 9)) and 10000 or INT_MAX)
    if effect == 2 then
        integer(row, path, "param2", 1, CONST.MAX_BATTLE_ROUNDS)
    else
        integer(row, path, "param2", 0, effect == 10 and 10000 or INT_MAX)
    end
    integer(row, path, "drop_weight")
end

-- 保留策划填写的出场顺序。追加分隔符使首尾空项和连续逗号也能被检测到。
local function parse_ids(row, path, field, entries)
    local csv = text(row, path, field, 128, true)
    local ids, seen = {}, {}
    if csv == "" then return ids end
    for token in (csv .. ","):gmatch("([^,]*),") do
        local digits = token:match("^%s*(%d+)%s*$")
        local id = digits and math.tointeger(digits)
        if not id or not entries[id] then
            error(string.format("%s.%s invalid ID '%s'", path, field, token), 0)
        end
        if seen[id] then error(path .. "." .. field .. " duplicate ID " .. id, 0) end
        seen[id] = true
        ids[#ids + 1] = id
    end
    return ids
end

local function keep_published_ids(old, new, name)
    -- 离线玩家也可能持有这些条目或待选项。停投只调整权重，不能直接热删。
    if not old then return end
    for id in pairs(old) do
        if not new[id] then error(string.format("%s cannot remove published ID %d", name, id), 0) end
    end
end

-- 种子里已使用的符号及热加符号都不能改名或换号。
local function enum_values(name, rows)
    local values = name == "CounterID" and {NONE = seed.CounterID.NONE} or {}
    for id, row in pairs(rows) do
        local code = text(row, ("%s[%d]"):format(name, id), "code", 48)
        if not code:match("^[A-Z][A-Z0-9_]*$") then error(name .. " invalid code " .. code, 0) end
        if values[code] then error(name .. " duplicate code " .. code, 0) end
        values[code] = id
    end
    local previous = root.ENUMS and root.ENUMS[name] or seed[name]
    for code, id in pairs(previous) do
        if values[code] ~= id then error(name .. "." .. code .. " expected ID " .. id, 0) end
    end
    return values
end

local function item_config(raw)
    local show_zero = {}
    local items = index(raw, "s_item", "item_id", 1, INT_MAX, function(row, path)
        text(row, path, "name", 32)
        integer(row, path, "max_count", 1, math.maxinteger)
        if integer(row, path, "show_zero", 0, 1) == 1 then
            show_zero[#show_zero + 1] = row.item_id
        end
    end)
    local rewards, seen = {}, {}
    if type(raw.s_reward) ~= "table" then error("s_reward missing table", 0) end
    local count = 0
    for i, row in pairs(raw.s_reward) do
        if math.type(i) ~= "integer" or i < 1 or type(row) ~= "table" then error("s_reward invalid row", 0) end
        count = count + 1
        local id = integer(row, "s_reward", "reward_id", 1)
        local path = ("s_reward[%d]"):format(id)
        local item = integer(row, path, "item_id", 1)
        if not items[item] then error(path .. " unknown item " .. item, 0) end
        local quantity = integer(row, path, "quantity", 1, items[item].max_count)
        if not rewards[id] then rewards[id], seen[id] = {}, {} end
        if seen[id][item] then error(path .. " duplicate item " .. item, 0) end
        seen[id][item] = quantity
        table.insert(rewards[id], {item_id = item, quantity = quantity})
    end
    for i = 1, count do
        if not raw.s_reward[i] then error("s_reward missing row", 0) end
    end
    for _, id in pairs(RewardID) do require_ids(rewards, "s_reward", id) end
    -- 首通额外奖励与胜利奖励一起合并，先排除有符号整数溢出。
    for item, amount in pairs(seen[RewardID.FIRST_CLEAR]) do
        if amount > math.maxinteger - (seen[RewardID.WIN][item] or 0) then error("s_reward first clear overflow", 0) end
    end
    return items, rewards, show_zero
end

local function validate_reset(row, path, minimum)
    integer(row, path, "reset_type", minimum, ResetType.PERIOD)
    local timed = row.reset_type == ResetType.DAILY or row.reset_type == ResetType.WEEKLY
    integer(row, path, "reset_sec", 0, timed and 86399 or 0)
    if row.reset_type == ResetType.WEEKLY then
        integer(row, path, "weekday", 1, 7)
    else
        integer(row, path, "weekday", 0, 0)
    end
end

local function schedules(raw, name, key)
    local periods = raw[name]
    if type(periods) ~= "table" then error(name .. " missing table", 0) end
    local result, count = {}, 0
    for i, row in pairs(periods) do
        if math.type(i) ~= "integer" or i < 1 or type(row) ~= "table" then error(name .. " invalid row", 0) end
        count = count + 1
        local id = integer(row, name, key, 1)
        local path = ("%s[%d]"):format(name, id)
        local period = integer(row, path, "period_id", 1, math.maxinteger)
        local start = integer(row, path, "start_at", 1, math.maxinteger - 1)
        local finish = integer(row, path, "end_at", start + 1, math.maxinteger)
        result[id] = result[id] or {}
        table.insert(result[id], {period_id = period, start_at = start, end_at = finish})
    end
    for i = 1, count do
        if not periods[i] then error(name .. " missing row", 0) end
    end
    for id, windows in pairs(result) do
        local path = ("%s[%d]"):format(name, id)
        table.sort(windows, function(x, y) return x.start_at < y.start_at end)
        local seen, last = {}, 0
        for _, window in ipairs(windows) do
            if seen[window.period_id] then error(path .. " duplicate period", 0) end
            if window.start_at < last then error(path .. " overlapping periods", 0) end
            seen[window.period_id], last = true, window.end_at
        end
    end
    return result
end

local function counter_config(raw, items, previous)
    local counters = index(raw, "s_counter", "counter_id", 1, INT_MAX, function(row, path)
        text(row, path, "name", 32)
        integer(row, path, "scoped", 0, 1)
        validate_reset(row, path, ResetType.DAILY)
        integer(row, path, "free_limit")
        integer(row, path, "paid_limit")
        integer(row, path, "cost_item")
        integer(row, path, "cost_qty", 0, math.maxinteger)
        if row.paid_limit == 0 then
            if row.cost_item ~= 0 or row.cost_qty ~= 0 then error(path .. " unexpected price", 0) end
        else
            local item = items[row.cost_item]
            if not item or row.cost_qty < 1 or row.cost_qty > item.max_count then
                error(path .. " invalid price", 0)
            end
        end
        local old = previous and previous[row.counter_id]
        if old and old.scoped ~= row.scoped then error(path .. " cannot change scope", 0) end
    end)
    keep_published_ids(previous, counters, "s_counter")
    local CounterID = seed.CounterID
    require_ids(counters, "s_counter", CounterID.PVE)
    require_ids(counters, "s_counter", CounterID.PVP_TARGET)
    if counters[CounterID.PVE].scoped ~= 1 or counters[CounterID.PVP_TARGET].scoped ~= 1 or
        counters[CounterID.PVP_TARGET].paid_limit ~= 0 then
        error("s_counter invalid battle scope or PvP price", 0)
    end
    local windows = schedules(raw, "s_counter_period", "counter_id")
    for id, rows in pairs(windows) do
        local rule = counters[id]
        if not rule or rule.reset_type ~= ResetType.PERIOD then error("s_counter_period invalid counter " .. id, 0) end
        rule.periods = rows
    end
    for id, rule in pairs(counters) do
        if rule.reset_type == ResetType.PERIOD and not rule.periods then
            error(("s_counter_period[%d] missing periods"):format(id), 0)
        end
    end
    return counters
end

-- 条件在发布时编译，不执行配置中的 Lua 代码。行为上报只遍历该类型的规则。
local comparisons = {
    ["="] = function(a, b) return a == b end,
    ["!="] = function(a, b) return a ~= b end,
    [">"] = function(a, b) return a > b end,
    [">="] = function(a, b) return a >= b end,
    ["<"] = function(a, b) return a < b end,
    ["<="] = function(a, b) return a <= b end,
}

local function parse_filters(source, fields, path)
    local conditions = {}
    if source == "" then return conditions end
    for part in (source .. ","):gmatch("([^,]*),") do
        local key, op, value = part:match("^%s*([%a_][%w_]*)%s*([!=<>]+)%s*(.-)%s*$")
        local kind = fields[key]
        if not kind or not comparisons[op] or value == "" or
            (kind ~= "int" and op ~= "=" and op ~= "!=") then
            error(path .. " invalid filter " .. part, 0)
        end
        if type(kind) == "table" then
            local id = kind.values[value]
            if not id then error(path .. " invalid enum " .. part, 0) end
            value = id
        elseif kind == "int" then
            value = value:match("^%d+$") and tonumber(value)
            if math.type(value) ~= "integer" then error(path .. " invalid integer " .. part, 0) end
        elseif kind == "bool" then
            if value ~= "true" and value ~= "false" then error(path .. " invalid boolean " .. part, 0) end
            value = value == "true"
        end
        conditions[#conditions + 1] = {field = key, compare = comparisons[op], value = value}
    end
    return conditions
end

local function behavior_config(raw, active, values)
    local previous = active.BEHAVIOR_RULES
    local field_types = {int = "int", str = "str", bool = "bool"}
    for name, members in pairs(values) do
        field_types[name] = {values = members, names = Enum.reverse(members)}
    end
    local types = index(raw, "s_behavior_type", "type_id", 1, INT_MAX, function(row, path)
        row.schema, row.rules = {}, {}
        if text(row, path, "fields", 256, true) ~= "" then
            for part in (row.fields .. ","):gmatch("([^,]*),") do
                local field, kind = part:match("^%s*([%a_][%w_]*):(%a+)%s*$")
                if not field or #field > 32 or row.schema[field] or
                    not field_types[kind] then
                    error(path .. " invalid field " .. part, 0)
                end
                row.schema[field] = field_types[kind]
            end
        end
    end)
    values.BehaviorType = enum_values("BehaviorType", types)
    -- 已接入的埋点在热更前后仍使用同一份参数约定。
    for id, old in pairs(active.BEHAVIOR_TYPES or {}) do
        if old.fields ~= types[id].fields then
            error("s_behavior_type changed schema " .. old.code, 0)
        end
    end
    local windows = schedules(raw, "s_behavior_period", "schedule_id")
    local rules = index(raw, "s_behavior_rule", "rule_id", 1, INT_MAX, function(row, path)
        text(row, path, "name", 64)
        local action = types[integer(row, path, "type_id", 1)]
        if not action then error(path .. " unknown behavior type", 0) end
        integer(row, path, "enabled", 0, 1)
        integer(row, path, "target", 0, math.maxinteger)
        validate_reset(row, path, ResetType.PERMANENT)
        if row.reset_type == ResetType.PERIOD then
            row.periods = windows[integer(row, path, "schedule_id", 1)]
            if not row.periods then error(path .. " unknown schedule", 0) end
        else
            integer(row, path, "schedule_id", 0, 0)
        end
        if row.mode == BehaviorMode.COUNT then
            if row.value_field ~= "" then error(path .. " count requires empty value_field", 0) end
        elseif row.mode == BehaviorMode.SUM or row.mode == BehaviorMode.MAX then
            if action.schema[row.value_field] ~= "int" then error(path .. " invalid value_field", 0) end
        else
            error(path .. " invalid mode", 0)
        end
        row.conditions = parse_filters(text(row, path, "filters", 256, true), action.schema, path)
        -- 进度由规则号标识，热更不能把另一种行为累计到原先的记录上。
        local old = previous and previous[row.rule_id]
        if old then
            for _, key in ipairs({"type_id", "mode", "value_field", "filters", "reset_type",
                                  "reset_sec", "weekday", "schedule_id"}) do
                if old[key] ~= row[key] then error(path .. " changed " .. key .. ", use a new rule_id", 0) end
            end
        end
        if row.enabled == 1 then table.insert(action.rules, row) end
    end)
    keep_published_ids(previous, rules, "s_behavior_rule")
    for _, action in pairs(types) do
        table.sort(action.rules, function(a, b) return a.rule_id < b.rule_id end)
    end
    return types, rules
end

local function rank_config(raw, active, items, values)
    local server_cfg = index(raw, "s_server_config", "server_id", 0, INT_MAX, function(row, path)
        integer(row, path, "open_at", 1, math.maxinteger)
    end)
    if not server_cfg[0] then error("s_server_config missing default server_id 0", 0) end

    local gold_cap = items[1].max_count
    if type(raw.s_rank_reward_tier) ~= "table" then error("s_rank_reward_tier missing table", 0) end
    local tiers, tier_count = {}, 0
    for i, row in pairs(raw.s_rank_reward_tier) do
        if math.type(i) ~= "integer" or i < 1 or type(row) ~= "table" then
            error("s_rank_reward_tier invalid row", 0)
        end
        tier_count = tier_count + 1
        local tid = integer(row, "s_rank_reward_tier", "tier_id", 1)
        local path = ("s_rank_reward_tier[%d]"):format(tid)
        local rf = integer(row, path, "rank_from", 1, 100)
        local rt = integer(row, path, "rank_to", rf, 100)
        local gold = integer(row, path, "gold", 1, gold_cap)
        tiers[tid] = tiers[tid] or {}
        table.insert(tiers[tid], {tier_id = tid, rank_from = rf, rank_to = rt, gold = gold})
    end
    for i = 1, tier_count do
        if not raw.s_rank_reward_tier[i] then error("s_rank_reward_tier missing row", 0) end
    end
    for tid, list in pairs(tiers) do
        table.sort(list, function(a, b) return a.rank_from < b.rank_from end)
        local expected = 1
        for _, t in ipairs(list) do
            if t.rank_from ~= expected then
                error(("s_rank_reward_tier[%d] non-contiguous or overlapping rank %d (expected %d)"):format(
                    tid, t.rank_from, expected), 0)
            end
            expected = t.rank_to + 1
        end
        if expected ~= 101 then
            error(("s_rank_reward_tier[%d] must cover ranks 1..100 continuously"):format(tid), 0)
        end
    end
    keep_published_ids(active.RANK_TIERS, tiers, "s_rank_reward_tier")

    local prev_boards = active.RANK_BOARDS
    local boards = index(raw, "s_rank_board", "board_id", 1, INT_MAX, function(row, path)
        text(row, path, "name", 32)
        integer(row, path, "score_type", RankScoreType.POWER, RankScoreType.PVP_WIN)
        integer(row, path, "min_score", 1, math.maxinteger)
        integer(row, path, "schedule_type", RankScheduleType.FIXED, RankScheduleType.WEEKLY)
        local tid = integer(row, path, "reward_tier_id", 1)
        if not tiers[tid] then error(path .. " unknown reward_tier_id " .. tid, 0) end
        integer(row, path, "top_n", 1, 100)
        integer(row, path, "enabled", 0, 1)
        if row.score_type == RankScoreType.PVP_WIN and row.schedule_type ~= RankScheduleType.WEEKLY then
            error(path .. " pvp win board requires weekly schedule", 0)
        end
        local old = prev_boards and prev_boards[row.board_id]
        if old and (old.score_type ~= row.score_type or old.schedule_type ~= row.schedule_type) then
            error(path .. " cannot change score_type or schedule_type", 0)
        end
    end)
    keep_published_ids(prev_boards, boards, "s_rank_board")
    values.RankBoardID = enum_values("RankBoardID", boards)

    if type(raw.s_rank_period) ~= "table" then error("s_rank_period missing table", 0) end
    local periods, pcount, seen_period = {}, 0, {}
    for i, row in pairs(raw.s_rank_period) do
        if math.type(i) ~= "integer" or i < 1 or type(row) ~= "table" then
            error("s_rank_period invalid row", 0)
        end
        pcount = pcount + 1
        local bid = integer(row, "s_rank_period", "board_id", 1)
        local board = boards[bid]
        if not board or board.schedule_type ~= RankScheduleType.FIXED then
            error("s_rank_period invalid fixed board " .. bid, 0)
        end
        local pid = integer(row, ("s_rank_period[%d]"):format(bid), "period_id", 1, math.maxinteger)
        local path = ("s_rank_period[%d:%d]"):format(bid, pid)
        seen_period[bid] = seen_period[bid] or {}
        if seen_period[bid][pid] then error(path .. " duplicate period_id", 0) end
        seen_period[bid][pid] = true

        local sday = integer(row, path, "start_day", 0)
        local eday = integer(row, path, "end_day", 0)
        local sat = integer(row, path, "start_at", 0, math.maxinteger)
        local eat = integer(row, path, "end_at", 0, math.maxinteger)
        local rel = sday > 0 or eday > 0
        local abs = sat > 0 or eat > 0
        if rel == abs then error(path .. " must specify either relative days or absolute timestamps", 0) end
        if rel then
            if sday < 1 or eday < sday then error(path .. " invalid start_day/end_day", 0) end
        else
            if sat < 1 or eat <= sat then error(path .. " invalid start_at/end_at", 0) end
        end

        local mscore = integer(row, path, "min_score", 0, math.maxinteger)
        local rtid = integer(row, path, "reward_tier_id", 0)
        if rtid > 0 and not tiers[rtid] then error(path .. " unknown reward_tier_id", 0) end

        periods[bid] = periods[bid] or {}
        table.insert(periods[bid], {
            board_id = bid, period_id = pid,
            start_day = sday, end_day = eday,
            start_at = sat, end_at = eat,
            min_score = mscore > 0 and mscore or board.min_score,
            reward_tier_id = rtid > 0 and rtid or board.reward_tier_id,
        })
    end
    for i = 1, pcount do
        if not raw.s_rank_period[i] then error("s_rank_period missing row", 0) end
    end
    for bid, list in pairs(periods) do
        table.sort(list, function(a, b) return a.period_id < b.period_id end)
    end
    -- 已发布期次不可删除或修改关键规则（期号开启后不得改号或换规则）。
    if active.RANK_PERIODS then
        for bid, old_list in pairs(active.RANK_PERIODS) do
            local new_map = {}
            for _, np in ipairs(periods[bid] or {}) do new_map[np.period_id] = np end
            for _, op in ipairs(old_list) do
                local np = new_map[op.period_id]
                if not np then
                    error(("s_rank_period[%d:%d] cannot remove published period"):format(bid, op.period_id), 0)
                end
                for _, k in ipairs({"start_day", "end_day", "start_at", "end_at", "min_score", "reward_tier_id"}) do
                    if op[k] ~= np[k] then
                        error(("s_rank_period[%d:%d] cannot mutate %s, use a new period_id"):format(bid, op.period_id, k), 0)
                    end
                end
            end
        end
    end
    return server_cfg, tiers, boards, periods
end

local quest_reset_by_category = {
    [QuestCategory.DAILY] = ResetType.DAILY,
    [QuestCategory.WEEKLY] = ResetType.WEEKLY,
    [QuestCategory.ACHIEVEMENT] = ResetType.PERMANENT,
    [QuestCategory.MAIN] = ResetType.PERMANENT,
}

local function quest_config(raw, active, rules, rewards, items)
    local previous = active.QUESTS
    local quests = index(raw, "s_quest", "quest_id", 1, INT_MAX, function(row, path)
        local cat = integer(row, path, "category", QuestCategory.DAILY, QuestCategory.MAIN)
        integer(row, path, "sort_order", 0)
        integer(row, path, "prev_quest_id", 0, INT_MAX)
        text(row, path, "title", 48)
        text(row, path, "desc_text", 128)
        local jump = text(row, path, "jump_type", 24, true)
        if jump ~= "" and not jump:match("^[a-z][a-z0-9_]*$") then
            error(path .. " invalid jump_type " .. jump, 0)
        end
        local rule_id = integer(row, path, "rule_id", 1)
        local rule = rules[rule_id]
        if not rule then error(path .. " unknown behavior rule " .. rule_id, 0) end
        integer(row, path, "enabled", 0, 1)
        if row.enabled == 1 and rule.enabled ~= 1 then
            error(path .. " references disabled behavior rule " .. rule_id, 0)
        end
        if rule.reset_type ~= quest_reset_by_category[cat] then
            error(path .. " category incompatible with behavior rule reset_type", 0)
        end
        integer(row, path, "target", 1, math.maxinteger)
        local reward_id = integer(row, path, "reward_id", 1)
        local pack = rewards[reward_id]
        if not pack or #pack == 0 then error(path .. " unknown reward_id " .. reward_id, 0) end
        local old = previous and previous[row.quest_id]
        if old and old.category ~= cat then
            error(path .. " cannot change category, use a new quest_id", 0)
        end
        row.rewards = {}
        for i, entry in ipairs(pack) do
            row.rewards[i] = {
                item_id = entry.item_id,
                quantity = entry.quantity,
                name = items[entry.item_id].name,
            }
        end
    end)
    -- 校验前置任务链路（同分类、已启用且无环）
    for qid, q in pairs(quests) do
        local path = ("s_quest[%d]"):format(qid)
        if q.prev_quest_id > 0 then
            local prev = quests[q.prev_quest_id]
            if not prev then error(path .. " unknown prev_quest_id " .. q.prev_quest_id, 0) end
            if prev.category ~= q.category then
                error(path .. " prev_quest_id category mismatch", 0)
            end
            if q.enabled == 1 and prev.enabled ~= 1 then
                error(path .. " references disabled prev_quest_id " .. q.prev_quest_id, 0)
            end
            local seen = { [qid] = true }
            local cur = prev
            while cur do
                if seen[cur.quest_id] then error(path .. " cyclic prev_quest_id", 0) end
                seen[cur.quest_id] = true
                cur = cur.prev_quest_id > 0 and quests[cur.prev_quest_id] or nil
            end
        end
    end
    keep_published_ids(previous, quests, "s_quest")
    local quest_list = {}
    for _, q in pairs(quests) do
        if q.enabled == 1 then quest_list[#quest_list + 1] = q end
    end
    table.sort(quest_list, function(a, b)
        if a.category ~= b.category then return a.category < b.category end
        if a.sort_order ~= b.sort_order then return a.sort_order < b.sort_order end
        return a.quest_id < b.quest_id
    end)
    return quests, quest_list
end

local function publish(target, raw)
    if type(raw) ~= "table" then error("expected config tables", 0) end
    local species = index(raw, "s_species", "species_id", CONST.TUANTUAN_ID, CONST.TUANTUAN_ID, validate_species)
    local levels = index(raw, "s_level_exp", "level", 1, CONST.MAX_LEVEL, validate_level)
    local weapons = index(raw, "s_weapon", "weapon_id", 1001, 1999, validate_weapon)
    local skills = index(raw, "s_skill", "skill_id", 2001, 2999, validate_skill)
    require_ids(species, "s_species", CONST.TUANTUAN_ID)
    require_ids(levels, "s_level_exp", 1, CONST.MAX_LEVEL)
    require_ids(weapons, "s_weapon", CONST.INIT_WEAPON_ID)
    local active = root
    keep_published_ids(active.WEAPONS, weapons, "s_weapon")
    keep_published_ids(active.SKILLS, skills, "s_skill")
    -- PvP 机器人从正权重武器中抽取附加武器。
    local has_drops = false
    for _, w in pairs(weapons) do
        if w.drop_weight > 0 then has_drops = true; break end
    end
    if not has_drops then error("s_weapon requires a positive drop_weight", 0) end

    local stages = index(raw, "s_pve_stage", "stage_id", 1, 10, function(row, path)
        text(row, path, "boss_name", 32)
        integer(row, path, "boss_species_id", CONST.TUANTUAN_ID, CONST.TUANTUAN_ID)
        integer(row, path, "boss_level", 1, #levels)
        for _, field in ipairs({"boss_hp", "boss_str", "boss_agi", "boss_spd"}) do
            integer(row, path, field, 1)
        end
        for _, field in ipairs({"win_exp", "first_clear_exp", "lose_exp"}) do
            integer(row, path, field)
        end
        row.weapons = parse_ids(row, path, "weapon_csv", weapons)
        row.skills = parse_ids(row, path, "skill_csv", skills)
    end)
    require_ids(stages, "s_pve_stage", 1, 10)
    local items, rewards, show_zero = item_config(raw)
    keep_published_ids(active.ITEMS, items, "s_item")
    local counters = counter_config(raw, items, active.COUNTERS)
    local values = {
        ItemID = enum_values("ItemID", items),
        CounterID = enum_values("CounterID", counters),
        ItemDirection = enums.ItemDirection,
        ItemReason = enums.ItemReason,
    }
    local types, rules = behavior_config(raw, active, values)
    local server_cfg, rank_tiers, rank_boards, rank_periods = rank_config(raw, active, items, values)
    local quests, quest_list = quest_config(raw, active, rules, rewards, items)

    -- 所有检查和转换已完成，切换期间不让出主线程，已 require 的模块沿用同一个根表。
    target.SPECIES, target.LEVEL_EXP, target.WEAPONS = species, levels, weapons
    target.SKILLS, target.PVE_STAGES = skills, stages
    target.ITEMS, target.REWARDS, target.SHOW_ZERO = items, rewards, show_zero
    target.COUNTERS = counters
    target.ENUMS = values
    target.BEHAVIOR_TYPES, target.BEHAVIOR_RULES = types, rules
    target.SERVER_CONFIG = server_cfg
    target.RANK_TIERS, target.RANK_BOARDS, target.RANK_PERIODS = rank_tiers, rank_boards, rank_periods
    target.QUESTS, target.QUEST_LIST = quests, quest_list
    return true
end

local ok, err = pcall(publish, M, cpp.config_tables())
if not ok then
    local stage = package.loaded["config.brawl_cfg"] and "Lua reload" or "Startup"
    error("[Config] " .. stage .. " rejected: " .. tostring(err), 0)
end
M.CONST, M.FALLBACK_BOOSTS = CONST, FALLBACK_BOOSTS

function M.reload(raw)
    return publish(require("config.brawl_cfg"), raw)
end

return M
