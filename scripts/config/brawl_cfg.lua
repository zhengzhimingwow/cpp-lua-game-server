-- 脚本热更先构建独立候选表。配置数据热更始终写入业务持有的已发布根表。
local M = {}

local CONST = {
    MAX_LEVEL = 30,
    STAMINA_MAX = 100,
    STAMINA_RECOVER_SEC = 360, -- 每 6 分钟回复 1 点
    PVE_STAMINA_COST = 10,
    INIT_WEAPON_ID = 1001,     -- 创角赠送：卷起来的招聘传单
    MAX_BATTLE_ROUNDS = 30,
    PICK_OPTIONS = 3,          -- 升级盲盒三选一
    FORCE_PICK_BEFORE_BATTLE = true, -- 强制先选完升级盲盒才能开启下一局
}

-- 池空保底属性强化 ID（复用三选一协议）
local FALLBACK_BOOSTS = {
    [9001] = { id = 9001, name = "肌肉突击训练", field = "base_str", delta = 4 },
    [9002] = { id = 9002, name = "早高峰闪避课", field = "base_agi", delta = 4 },
    [9003] = { id = 9003, name = "百米抢座冲刺", field = "base_spd", delta = 4 },
    [9004] = { id = 9004, name = "疯狂贴秋膘",   field = "base_hp_max", delta = 35 },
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

local function publish(target, raw)
    if type(raw) ~= "table" then error("expected config tables", 0) end
    local species = index(raw, "s_species", "species_id", 1, 6, validate_species)
    local levels = index(raw, "s_level_exp", "level", 1, CONST.MAX_LEVEL, validate_level)
    local weapons = index(raw, "s_weapon", "weapon_id", 1001, 1999, validate_weapon)
    local skills = index(raw, "s_skill", "skill_id", 2001, 2999, validate_skill)
    require_ids(species, "s_species", 1, 6)
    require_ids(levels, "s_level_exp", 1, CONST.MAX_LEVEL)
    require_ids(weapons, "s_weapon", CONST.INIT_WEAPON_ID)
    require_ids(weapons, "s_weapon", 1004)
    require_ids(skills, "s_skill", 2003)
    require_ids(skills, "s_skill", 2005)
    local active = package.loaded["config.brawl_cfg"] or target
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
        -- 物种和等级已检查为从 1 开始的连续主键。
        integer(row, path, "boss_species_id", 1, #species)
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

    -- 所有检查和转换已完成，切换期间不让出主线程，已 require 的模块沿用同一个根表。
    target.SPECIES, target.LEVEL_EXP, target.WEAPONS = species, levels, weapons
    target.SKILLS, target.PVE_STAGES = skills, stages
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
