-- 以离线 SQL 种子为原始行，验证五表整批发布以及已加载玩法的读路径。
local cfg = require("config.brawl_cfg")
local engine = require("gamesvr.brawl_engine")
local Fighter = require("gamesvr.player_fighter")

-- 测试按主键定位要改的种子行，不依赖 SQL 文件中的书写顺序。
local function seed_rows()
    local raw = cpp.config_tables()
    local keys = {
        s_species = "species_id", s_level_exp = "level", s_weapon = "weapon_id",
        s_skill = "skill_id", s_pve_stage = "stage_id",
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
assert(cfg.SPECIES[3].name == "社畜狸花猫" and Fighter.new_row(3, 0).base_hp_max == 100)
assert(cfg.LEVEL_EXP[1].need_exp == 30 and cfg.LEVEL_EXP[30].need_exp == 0)
assert(cfg.WEAPONS[1006].hit_mod_bp == -1500 and strength() == 23)
assert(#cfg.PVE_STAGES[1].skills == 0)
assert(table.concat(cfg.PVE_STAGES[5].weapons, ",") == "1013,1010")
assert(table.concat(cfg.PVE_STAGES[5].skills, ",") == "2007,2004")
assert(picks() == "1014,1013,1003")

-- 普通 Lua 模块热更后，下一次配置发布仍要更新业务缓存的根表。
assert(G.reload("config.brawl_cfg"))

-- 打乱输入行的顺序，保留 CSV 出场顺序与按 ID 排序的抽取结果。
local previous = cfg.SPECIES[3]
local candidate = seed_rows()
candidate.s_species[3].init_hp = 117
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
candidate.s_species[3].init_hp = 1
assert(Fighter.new_row(3, 0).base_hp_max == 117 and strength() == 25)
assert(picks() == "1014,1013,1003")

-- 即使错误位于最后一张表的最后一行，也不能提前切换其余四张表。
local active = {}
for _, name in ipairs({"SPECIES", "LEVEL_EXP", "WEAPONS", "SKILLS", "PVE_STAGES"}) do
    active[name] = cfg[name]
end
local function reject(message, mutate)
    local raw = seed_rows()
    mutate(raw)
    local ok, err = pcall(OnConfigReload, raw)
    assert(not ok and tostring(err):find(message, 1, true), tostring(err))
    for name, rows in pairs(active) do assert(cfg[name] == rows, name) end
    assert(Fighter.new_row(3, 0).base_hp_max == 117 and strength() == 25)
end

reject("s_species missing table", function(r) r.s_species = nil end)
reject("s_species missing row", function(r) r.s_species[2] = nil end)
reject("duplicate species_id", function(r) r.s_species[2].species_id = 1 end)
reject("s_species missing ID 6", function(r) table.remove(r.s_species) end)
reject("s_species[3].init_hp", function(r) r.s_species[3].init_hp = 0 end)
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
reject("s_pve_stage[3].boss_species_id", function(r) r.s_pve_stage[3].boss_species_id = 7 end)
reject("s_pve_stage[3].boss_level", function(r) r.s_pve_stage[3].boss_level = 31 end)
for _, bad in ipairs({"1001,", ",1001", "1001,,1002", "1001,1001", "1e3", "1999", "2001"}) do
    reject("s_pve_stage[1].weapon_csv", function(r) r.s_pve_stage[1].weapon_csv = bad end)
end
reject("s_pve_stage[3].skill_csv", function(r) r.s_pve_stage[3].skill_csv = "2999" end)
reject("s_pve_stage[10].lose_exp", function(r) r.s_pve_stage[10].lose_exp = -1 end)

assert(OnConfigReload(seed))
assert(Fighter.new_row(3, 0).base_hp_max == 100 and strength() == 23)
