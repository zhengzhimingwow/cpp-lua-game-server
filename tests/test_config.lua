-- 以离线 SQL 种子为原始行，验证整批发布以及已加载玩法的读路径。
local cfg = require("config.brawl_cfg")
local engine = require("gamesvr.brawl_engine")
local Fighter = require("gamesvr.player_fighter")

-- 测试按主键定位要改的种子行，不依赖 SQL 文件中的书写顺序。
local function seed_rows()
    local raw = cpp.config_tables()
    local keys = {
        s_species = "species_id", s_level_exp = "level", s_weapon = "weapon_id",
        s_skill = "skill_id", s_pve_stage = "stage_id", s_item = "item_id", s_counter = "counter_id",
        s_behavior_type = "type_id", s_behavior_rule = "rule_id",
    }
    for name, key in pairs(keys) do
        table.sort(raw[name], function(a, b) return a[key] < b[key] end)
    end
    return raw
end

local function picks()
    return table.concat(engine.roll_upgrade_options({}, engine.new_rng(7321)), ",")
end

local function strength()
    return engine.calc_stats({ base_str = 20 }, {}, { 2006 }).str
end

local seed = cpp.config_tables()
local ItemID, CounterID, BehaviorType = cfg.ItemID, cfg.CounterID, cfg.BehaviorType
assert(ItemID.GOLD == 1 and CounterID.PVP_TARGET == 2 and BehaviorType.LOGIN == 5)
assert(not pcall(function() return ItemID.GLOD end))
assert(not pcall(function() BehaviorType.LOGIN = 99 end))
assert(not pcall(function() require("config.enums").ItemReason.PVE = 99 end))
assert(#seed.s_species == 1 and cfg.CONST.TUANTUAN_ID == 7)
assert(ItemID.BANANA == 3001 and ItemID.STAR_BADGE == 3002)
assert(cfg.WEAPONS[1009].name == "星光激光笔" and cfg.SKILLS[2002].name == "旋风连拳")
for _, stage in ipairs(cfg.PVE_STAGES) do assert(stage.boss_species_id == 7) end
local tuantuan = Fighter.new_row(0)
assert(cfg.SPECIES[7].name == "小象团团" and tuantuan.base_hp_max == 100)
assert(tuantuan.base_str == 10 and tuantuan.base_agi == 10 and tuantuan.base_spd == 10)
assert(cfg.LEVEL_EXP[1].need_exp == 30 and cfg.LEVEL_EXP[30].need_exp == 0)
assert(cfg.WEAPONS[1006].hit_mod_bp == -1500 and strength() == 23)
assert(#cfg.PVE_STAGES[1].skills == 0)
assert(table.concat(cfg.PVE_STAGES[5].weapons, ",") == "1013,1010")
assert(table.concat(cfg.PVE_STAGES[5].skills, ",") == "2007,2004")
assert(picks() == "1014,1013,1003")

-- 普通 Lua 模块热更后，下一次配置发布仍要更新业务缓存的根表。
assert(G.reload("config.brawl_cfg"))

-- 打乱输入行的顺序，保留 CSV 出场顺序与按 ID 排序的抽取结果。
local previous = cfg.SPECIES[7]
local candidate = seed_rows()
candidate.s_species[1].init_hp = 117
candidate.s_level_exp[1].need_exp = 9007199254740993
candidate.s_skill[6].param2 = 2500
candidate.s_pve_stage[5].weapon_csv = "1010, 1013"
for _, rows in pairs(candidate) do
    rows[1], rows[#rows] = rows[#rows], rows[1]
end
assert(OnConfigReload(candidate) == true)
assert(require("config.brawl_cfg") == cfg and previous.init_hp == 100)
assert(cfg.LEVEL_EXP[1].need_exp == 9007199254740993)
assert(candidate.s_pve_stage[5].weapons == nil)
assert(table.concat(cfg.PVE_STAGES[5].weapons, ",") == "1010,1013")
candidate.s_species[1].init_hp = 1
assert(Fighter.new_row(0).base_hp_max == 117 and strength() == 25)
assert(picks() == "1014,1013,1003")

-- 任意配置出错都不能提前切换其他表。
local active = {}
for _, name in ipairs({"SPECIES", "LEVEL_EXP", "WEAPONS", "SKILLS", "PVE_STAGES", "ITEMS", "REWARDS", "SHOW_ZERO", "COUNTERS", "ENUMS", "BEHAVIOR_TYPES", "BEHAVIOR_RULES", "QUESTS", "QUEST_LIST"}) do
    active[name] = cfg[name]
end
local function find_row(rows, key, id)
    for _, row in ipairs(rows) do
        if row[key] == id then return row end
    end
    error("missing row " .. key .. "=" .. tostring(id))
end
local function reject(message, mutate)
    local raw = seed_rows()
    mutate(raw)
    local ok, err = pcall(OnConfigReload, raw)
    assert(not ok and tostring(err):find(message, 1, true), tostring(err))
    for name, rows in pairs(active) do assert(cfg[name] == rows, name) end
    assert(Fighter.new_row(0).base_hp_max == 117 and strength() == 25)
end

reject("s_species missing table", function(r) r.s_species = nil end)
reject("invalid field", function(r) r.s_behavior_type[1].fields = "x:int,x:int" end)
reject("changed schema", function(r) r.s_behavior_type[1].fields = "stage_id:int,won:bool" end)
reject("duplicate code", function(r) r.s_behavior_type[1].code = "PVP" end)
reject("invalid code", function(r) r.s_counter[2].code = "bad-code" end)
reject("duplicate code", function(r) r.s_counter[2].code = "NONE" end)
reject("expected ID", function(r) r.s_item[1].code, r.s_item[2].code = r.s_item[2].code, r.s_item[1].code end)
reject("ItemID.GOLD expected ID", function(r) r.s_item[1].code = "COIN" end)
reject("BehaviorType.PVE expected ID", function(r) r.s_behavior_type[1].code = "OTHER" end)
reject("invalid enum", function(r) find_row(r.s_behavior_rule, "rule_id", 301).filters = "item_id=GLOD" end)
reject("unknown ItemReason", function(r) find_row(r.s_behavior_rule, "rule_id", 301).filters = "reason=BAD" end)
reject("invalid filter", function(r) find_row(r.s_behavior_rule, "rule_id", 301).filters = "direction>SPEND" end)
reject("unknown behavior rule", function(r) r.s_quest[1].rule_id = 9999 end)
reject("category incompatible", function(r) r.s_quest[1].rule_id = 103 end)
reject("unknown reward_id", function(r) r.s_quest[1].reward_id = 9999 end)
reject("cannot change category", function(r) r.s_quest[1].category = 2; r.s_quest[1].rule_id = 102 end)
reject("cannot remove published ID", function(r) table.remove(r.s_quest) end)
reject("unknown behavior type", function(r) r.s_behavior_rule[1].type_id = 999 end)
reject("invalid mode", function(r) r.s_behavior_rule[1].mode = "eval" end)
reject("invalid filter", function(r) r.s_behavior_rule[1].filters = "stag_id=1" end)
reject("invalid boolean", function(r) r.s_behavior_rule[1].filters = "won=1" end)
reject("invalid integer", function(r) r.s_behavior_rule[1].filters = "stage_id>=1.5" end)
reject("invalid value_field", function(r) r.s_behavior_rule[3].value_field = "won" end)
reject("unknown schedule", function(r) r.s_behavior_rule[4].schedule_id = 999 end)
reject("overlapping periods", function(r) r.s_behavior_period[2].start_at = r.s_behavior_period[1].start_at end)
reject("use a new rule_id", function(r) r.s_behavior_rule[1].filters = "won=true" end)
reject("s_counter[1].reset_type", function(r) r.s_counter[1].reset_type = 4 end)
reject("s_counter[4].weekday", function(r) r.s_counter[4].weekday = 0 end)
reject("s_counter[3].reset_sec", function(r) r.s_counter[3].reset_sec = 86400 end)
reject("overlapping periods", function(r) r.s_counter_period[2].start_at = r.s_counter_period[1].start_at end)
reject("duplicate period", function(r) r.s_counter_period[2].period_id = r.s_counter_period[1].period_id end)
reject("missing periods", function(r) r.s_counter_period = {} end)
reject("s_counter[1].free_limit", function(r) r.s_counter[1].free_limit = -1 end)
reject("invalid price", function(r) r.s_counter[1].cost_item = 9999 end)
reject("invalid price", function(r) r.s_counter[1].cost_qty = 0 end)
reject("unexpected price", function(r) r.s_counter[2].cost_qty = 1 end)
reject("cannot change scope", function(r) r.s_counter[3].scoped = 1 end)
reject("cannot remove published ID", function(r) table.remove(r.s_counter, 3) end)
reject("s_item[1].show_zero", function(r) r.s_item[1].show_zero = 2 end)
reject("s_item[3001].max_count", function(r) r.s_item[2].max_count = 0 end)
reject("unknown item", function(r) r.s_reward[1].item_id = 9999 end)
reject("duplicate item", function(r) r.s_reward[#r.s_reward + 1] = r.s_reward[1] end)
reject("quantity", function(r) r.s_reward[1].quantity = -1 end)
reject("first clear overflow", function(r)
    for _, row in ipairs(r.s_reward) do
        if row.item_id == 1 and row.reward_id == 1 then row.quantity = math.maxinteger end
    end
end)
reject("s_species missing row", function(r) r.s_species[2], r.s_species[1] = r.s_species[1], nil end)
reject("duplicate species_id", function(r) r.s_species[2] = r.s_species[1] end)
reject("s_species missing ID 7", function(r) table.remove(r.s_species) end)
reject("s_species row 2.species_id", function(r) r.s_species[2] = {species_id = 1} end)
reject("s_species row 1.species_id", function(r) r.s_species[1].species_id = 8 end)
reject("s_species[7].init_hp", function(r) r.s_species[1].init_hp = 0 end)
reject("s_level_exp missing ID 4", function(r) table.remove(r.s_level_exp, 4) end)
reject("s_level_exp[1].need_exp", function(r) r.s_level_exp[1].need_exp = 0 end)
reject("s_level_exp[30].need_exp", function(r) r.s_level_exp[30].need_exp = 1 end)
reject("s_level_exp[2].hp_gain", function(r) r.s_level_exp[2].hp_gain = 1.5 end)
reject("s_level_exp[2].stat_points", function(r) r.s_level_exp[2].stat_points = 10001 end)
reject("s_weapon missing ID 1001", function(r) table.remove(r.s_weapon, 1) end)
reject("s_weapon[1004].effect_type", function(r) r.s_weapon[4].effect_type = 0 end)
reject("s_weapon[1002].effect_prob_bp", function(r) r.s_weapon[2].effect_prob_bp = 10001 end)
reject("s_weapon[1010].effect_val2", function(r) r.s_weapon[10].effect_val2 = 1 end)
reject("s_weapon requires a positive drop_weight", function(r)
    for _, w in ipairs(r.s_weapon) do w.drop_weight = 0 end
end)
reject("s_skill missing ID 2005", function(r) table.remove(r.s_skill, 5) end)
reject("s_skill[2002].skill_type", function(r) r.s_skill[2].skill_type = 3 end)
reject("s_skill[2002].param2", function(r) r.s_skill[2].param2 = 31 end)
reject("s_skill[2001].drop_weight", function(r) r.s_skill[1].drop_weight = -1 end)
reject("s_weapon cannot remove published ID 1009", function(r)
    r.s_pve_stage[8].weapon_csv = "1008,1015"
    table.remove(r.s_weapon, 9)
end)
reject("s_skill cannot remove published ID 2006", function(r)
    r.s_pve_stage[6].skill_csv = "2005"
    table.remove(r.s_skill, 6)
end)
reject("s_pve_stage missing ID 10", function(r) table.remove(r.s_pve_stage) end)
for _, id in ipairs({1, 6, 8}) do
    reject("s_pve_stage[3].boss_species_id", function(r) r.s_pve_stage[3].boss_species_id = id end)
end
reject("s_pve_stage[3].boss_level", function(r) r.s_pve_stage[3].boss_level = 31 end)
for _, bad in ipairs({"1001,", ",1001", "1001,,1002", "1001,1001", "1e3", "1999", "2001"}) do
    reject("s_pve_stage[1].weapon_csv", function(r) r.s_pve_stage[1].weapon_csv = bad end)
end
reject("s_pve_stage[3].skill_csv", function(r) r.s_pve_stage[3].skill_csv = "2999" end)
reject("s_pve_stage[10].lose_exp", function(r) r.s_pve_stage[10].lose_exp = -1 end)

assert(OnConfigReload(seed))
assert(Fighter.new_row(0).base_hp_max == 100 and strength() == 23)
