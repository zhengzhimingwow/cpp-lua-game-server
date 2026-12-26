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
    return table.concat(engine.roll_upgrade_options({ [1006] = true }, engine.new_rng(7321)), ",")
end

local seed = cpp.config_tables()
local ItemID, CounterID, BehaviorType = cfg.ItemID, cfg.CounterID, cfg.BehaviorType
assert(ItemID.GOLD == 1 and CounterID.PVP_TARGET == 2 and BehaviorType.LOGIN == 5)
assert(not pcall(function() return ItemID.GLOD end))
assert(not pcall(function() BehaviorType.LOGIN = 99 end))
assert(not pcall(function() require("config.enums").ItemReason.PVE = 99 end))
assert(#seed.s_species == 1 and cfg.CONST.TUANTUAN_ID == 7)
assert(ItemID.BANANA == 3001 and ItemID.STAR_BADGE == 3002)
assert(cfg.WEAPONS[1006].name == "开山金锤" and cfg.WEAPONS[1008].name == "金月弯镰")
assert(#seed.s_weapon == 2 and #seed.s_skill == 0)
for _, stage in ipairs(cfg.PVE_STAGES) do assert(stage.boss_species_id == 7) end
local penguin = Fighter.new_row(0)
assert(cfg.SPECIES[7].name == "红巾企鹅" and penguin.base_hp_max == 100)
assert(penguin.base_str == 10 and penguin.base_agi == 10 and penguin.base_spd == 10)
assert(cfg.LEVEL_EXP[1].need_exp == 30 and cfg.LEVEL_EXP[30].need_exp == 0)
assert(cfg.WEAPONS[1006].hit_mod_bp == -500 and cfg.WEAPONS[1008].effect_val == 3500)
assert(#cfg.PVE_STAGES[1].skills == 0)
assert(table.concat(cfg.PVE_STAGES[5].weapons, ",") == "1006,1008")
assert(#cfg.PVE_STAGES[5].skills == 0)
local initial_picks = picks()
assert(initial_picks:find("1008", 1, true), initial_picks)

-- 普通 Lua 模块热更后，下一次配置发布仍要更新业务缓存的根表。
assert(G.reload("config.brawl_cfg"))

-- 打乱输入行的顺序，保留 CSV 出场顺序与按 ID 排序的抽取结果。
local previous = cfg.SPECIES[7]
local candidate = seed_rows()
candidate.s_species[1].init_hp = 117
candidate.s_level_exp[1].need_exp = 9007199254740993
candidate.s_weapon[1].base_dmg = 44
candidate.s_pve_stage[5].weapon_csv = "1008, 1006"
for _, rows in pairs(candidate) do
    if #rows > 1 then
        rows[1], rows[#rows] = rows[#rows], rows[1]
    end
end
assert(OnConfigReload(candidate) == true)
assert(require("config.brawl_cfg") == cfg and previous.init_hp == 100)
assert(cfg.LEVEL_EXP[1].need_exp == 9007199254740993)
assert(candidate.s_pve_stage[5].weapons == nil)
assert(table.concat(cfg.PVE_STAGES[5].weapons, ",") == "1008,1006")
candidate.s_species[1].init_hp = 1
assert(Fighter.new_row(0).base_hp_max == 117 and cfg.WEAPONS[1006].base_dmg == 44)
assert(picks() == initial_picks)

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
    assert(Fighter.new_row(0).base_hp_max == 117 and cfg.WEAPONS[1006].base_dmg == 44)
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
reject("unknown prev_quest_id", function(r) find_row(r.s_quest, "quest_id", 4002).prev_quest_id = 9999 end)
reject("prev_quest_id category mismatch", function(r) find_row(r.s_quest, "quest_id", 4002).prev_quest_id = 3001 end)
reject("cyclic prev_quest_id", function(r) find_row(r.s_quest, "quest_id", 4001).prev_quest_id = 4002 end)
reject("invalid jump_type", function(r) find_row(r.s_quest, "quest_id", 4001).jump_type = "BAD-JUMP" end)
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
reject("s_weapon missing ID 1006", function(r) table.remove(r.s_weapon, 1) end)
reject("s_weapon[1006].effect_type", function(r) r.s_weapon[1].effect_type = 3 end)
reject("s_weapon[1008].effect_prob_bp", function(r) r.s_weapon[2].effect_prob_bp = 10001 end)
reject("s_weapon requires a positive drop_weight", function(r)
    for _, w in ipairs(r.s_weapon) do w.drop_weight = 0 end
end)
reject("s_weapon cannot remove published ID 1008", function(r)
    for _, st in ipairs(r.s_pve_stage) do st.weapon_csv = "1006" end
    table.remove(r.s_weapon, 2)
end)
reject("s_pve_stage missing ID 10", function(r) table.remove(r.s_pve_stage) end)
for _, id in ipairs({1, 6, 8}) do
    reject("s_pve_stage[3].boss_species_id", function(r) r.s_pve_stage[3].boss_species_id = id end)
end
reject("s_pve_stage[3].boss_level", function(r) r.s_pve_stage[3].boss_level = 31 end)
for _, bad in ipairs({"1006,", ",1006", "1006,,1008", "1006,1006", "1e3", "1999", "2001"}) do
    reject("s_pve_stage[1].weapon_csv", function(r) r.s_pve_stage[1].weapon_csv = bad end)
end
reject("s_pve_stage[3].skill_csv", function(r) r.s_pve_stage[3].skill_csv = "2999" end)
reject("s_pve_stage[10].lose_exp", function(r) r.s_pve_stage[10].lose_exp = -1 end)

assert(OnConfigReload(seed))
assert(Fighter.new_row(0).base_hp_max == 100 and cfg.WEAPONS[1006].base_dmg == 34)
