-- ============================================================================
-- 《都市搞笑动物大乱斗》M1 只读配置表（与 sql/cfg_seed.sql 保持一一对应）
-- 供服务端在尚未接入 game_cfg_db 加载器前直接 require("config.brawl_cfg") 使用。
-- ============================================================================

local M = {}

M.CONST = {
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
M.FALLBACK_BOOSTS = {
    [9001] = { id = 9001, name = "肌肉突击训练", field = "base_str", delta = 4 },
    [9002] = { id = 9002, name = "早高峰闪避课", field = "base_agi", delta = 4 },
    [9003] = { id = 9003, name = "百米抢座冲刺", field = "base_spd", delta = 4 },
    [9004] = { id = 9004, name = "疯狂贴秋膘",   field = "base_hp_max", delta = 35 },
}

M.SPECIES = {
    [1] = { species_id = 1, name = "摸鱼三花猫", init_hp = 112, init_str = 9,  init_agi = 9,  init_spd = 9  },
    [2] = { species_id = 2, name = "暴躁大橘猫", init_hp = 100, init_str = 12, init_agi = 9,  init_spd = 9  },
    [3] = { species_id = 3, name = "社畜狸花猫", init_hp = 100, init_str = 10, init_agi = 10, init_spd = 10 },
    [4] = { species_id = 4, name = "拆家奶牛猫", init_hp = 94,  init_str = 9,  init_agi = 11, init_spd = 12 },
    [5] = { species_id = 5, name = "广场舞白猫", init_hp = 98,  init_str = 10, init_agi = 12, init_spd = 10 },
    [6] = { species_id = 6, name = "扛把子黑猫", init_hp = 104, init_str = 13, init_agi = 8,  init_spd = 8  },
}

M.LEVEL_EXP = {}
do
    local early = { [1] = 30, [2] = 50, [3] = 80, [4] = 110 }
    for lv = 1, M.CONST.MAX_LEVEL do
        local need = 0
        if lv < M.CONST.MAX_LEVEL then
            need = early[lv] or (100 + (lv - 4) * 45)
        end
        M.LEVEL_EXP[lv] = {
            level = lv,
            need_exp = need,
            hp_gain = lv == 1 and 0 or 15,
            stat_points = lv == 1 and 0 or 6,
            pick_count = lv == 1 and 0 or 1,
        }
    end
end

M.WEAPONS = {
    [1001] = { weapon_id = 1001, name = "卷起来的招聘传单", category = 2, base_dmg = 18, attr_scale_bp = 12000, hit_mod_bp = 500,   max_uses = 0, effect_type = 0,  effect_prob_bp = 0,     effect_val = 0,    effect_val2 = 0,     drop_weight = 0   },
    [1002] = { weapon_id = 1002, name = "共享单车车座",     category = 4, base_dmg = 28, attr_scale_bp = 14000, hit_mod_bp = 0,     max_uses = 2, effect_type = 1,  effect_prob_bp = 2500,  effect_val = 1,    effect_val2 = 0,     drop_weight = 100 },
    [1003] = { weapon_id = 1003, name = "路边塑料折凳",     category = 2, base_dmg = 22, attr_scale_bp = 12500, hit_mod_bp = 200,   max_uses = 0, effect_type = 2,  effect_prob_bp = 10000, effect_val = 1500, effect_val2 = 0,     drop_weight = 100 },
    [1004] = { weapon_id = 1004, name = "隔夜螺蛳粉",       category = 2, base_dmg = 20, attr_scale_bp = 11500, hit_mod_bp = 300,   max_uses = 0, effect_type = 3,  effect_prob_bp = 10000, effect_val = 2,    effect_val2 = 600,   drop_weight = 100 },
    [1005] = { weapon_id = 1005, name = "尖叫鸡",           category = 1, base_dmg = 12, attr_scale_bp = 8000,  hit_mod_bp = 1000,  max_uses = 0, effect_type = 4,  effect_prob_bp = 5000,  effect_val = 0,    effect_val2 = 0,     drop_weight = 100 },
    [1006] = { weapon_id = 1006, name = "老板画的大饼",     category = 1, base_dmg = 42, attr_scale_bp = 16000, hit_mod_bp = -1500, max_uses = 0, effect_type = 5,  effect_prob_bp = 10000, effect_val = 4000, effect_val2 = 0,     drop_weight = 90  },
    [1007] = { weapon_id = 1007, name = "外卖保温箱",       category = 1, base_dmg = 34, attr_scale_bp = 14500, hit_mod_bp = -300,  max_uses = 0, effect_type = 6,  effect_prob_bp = 10000, effect_val = 5000, effect_val2 = 0,     drop_weight = 95  },
    [1008] = { weapon_id = 1008, name = "广场舞双扇",       category = 3, base_dmg = 15, attr_scale_bp = 11000, hit_mod_bp = 500,   max_uses = 0, effect_type = 7,  effect_prob_bp = 10000, effect_val = 3500, effect_val2 = 0,     drop_weight = 100 },
    [1009] = { weapon_id = 1009, name = "激光逗猫笔",       category = 3, base_dmg = 22, attr_scale_bp = 12500, hit_mod_bp = 800,   max_uses = 0, effect_type = 8,  effect_prob_bp = 10000, effect_val = 2500, effect_val2 = 0,     drop_weight = 100 },
    [1010] = { weapon_id = 1010, name = "高空冰美式",       category = 4, base_dmg = 14, attr_scale_bp = 9000,  hit_mod_bp = 500,   max_uses = 1, effect_type = 9,  effect_prob_bp = 10000, effect_val = 2,    effect_val2 = 3,     drop_weight = 95  },
    [1011] = { weapon_id = 1011, name = "过期五仁月饼",     category = 4, base_dmg = 32, attr_scale_bp = 13500, hit_mod_bp = 0,     max_uses = 1, effect_type = 10, effect_prob_bp = 10000, effect_val = 2,    effect_val2 = 0,     drop_weight = 90  },
    [1012] = { weapon_id = 1012, name = "物业防爆钢叉",     category = 1, base_dmg = 38, attr_scale_bp = 15000, hit_mod_bp = 0,     max_uses = 0, effect_type = 11, effect_prob_bp = 10000, effect_val = 3000, effect_val2 = 20000, drop_weight = 70  },
    [1013] = { weapon_id = 1013, name = "地铁皮搋子",       category = 2, base_dmg = 19, attr_scale_bp = 11500, hit_mod_bp = 400,   max_uses = 0, effect_type = 12, effect_prob_bp = 3500,  effect_val = 0,    effect_val2 = 0,     drop_weight = 95  },
    [1014] = { weapon_id = 1014, name = "城中村平底锅",     category = 2, base_dmg = 24, attr_scale_bp = 13000, hit_mod_bp = 200,   max_uses = 0, effect_type = 13, effect_prob_bp = 10000, effect_val = 3500, effect_val2 = 0,     drop_weight = 100 },
    [1015] = { weapon_id = 1015, name = "甩飞蓝牙耳机盒",   category = 1, base_dmg = 36, attr_scale_bp = 15500, hit_mod_bp = -800,  max_uses = 0, effect_type = 14, effect_prob_bp = 10000, effect_val = 10,   effect_val2 = 0,     drop_weight = 95  },
}

M.SKILLS = {
    [2001] = { skill_id = 2001, name = "泰山压顶",   skill_type = 1, cooldown = 4, max_triggers = 0, trigger_prob_bp = 2500,  effect_type = 1,  param1 = 19000, param2 = 0,    drop_weight = 80  },
    [2002] = { skill_id = 2002, name = "狂风猫猫拳", skill_type = 1, cooldown = 3, max_triggers = 0, trigger_prob_bp = 2500,  effect_type = 2,  param1 = 5500,  param2 = 3,    drop_weight = 95  },
    [2003] = { skill_id = 2003, name = "现场躺平",   skill_type = 2, cooldown = 0, max_triggers = 1, trigger_prob_bp = 6500,  effect_type = 3,  param1 = 3000,  param2 = 0,    drop_weight = 85  },
    [2004] = { skill_id = 2004, name = "顺手牵羊",   skill_type = 1, cooldown = 3, max_triggers = 0, trigger_prob_bp = 2500,  effect_type = 4,  param1 = 8000,  param2 = 0,    drop_weight = 95  },
    [2005] = { skill_id = 2005, name = "掀桌狂扔",   skill_type = 2, cooldown = 0, max_triggers = 2, trigger_prob_bp = 2000,  effect_type = 5,  param1 = 22000, param2 = 0,    drop_weight = 95  },
    [2006] = { skill_id = 2006, name = "撸铁猛兽",   skill_type = 3, cooldown = 0, max_triggers = 0, trigger_prob_bp = 10000, effect_type = 6,  param1 = 1,     param2 = 1500, drop_weight = 100 },
    [2007] = { skill_id = 2007, name = "早高峰闪避", skill_type = 3, cooldown = 0, max_triggers = 0, trigger_prob_bp = 10000, effect_type = 7,  param1 = 1200,  param2 = 1000, drop_weight = 100 },
    [2008] = { skill_id = 2008, name = "疯狂连点",   skill_type = 3, cooldown = 0, max_triggers = 0, trigger_prob_bp = 10000, effect_type = 8,  param1 = 1500,  param2 = 0,    drop_weight = 100 },
    [2009] = { skill_id = 2009, name = "记仇小本本", skill_type = 3, cooldown = 0, max_triggers = 0, trigger_prob_bp = 10000, effect_type = 9,  param1 = 1500,  param2 = 2500, drop_weight = 100 },
    [2010] = { skill_id = 2010, name = "疯狂炫饭",   skill_type = 1, cooldown = 3, max_triggers = 0, trigger_prob_bp = 2500,  effect_type = 10, param1 = 11000, param2 = 6000, drop_weight = 95  },
}

M.PVE_STAGES = {
    [1]  = { stage_id = 1,  boss_name = "早点摊蹭饭流浪橘",     boss_species_id = 2, boss_level = 1,  boss_hp = 65,  boss_str = 7,  boss_agi = 6,  boss_spd = 6,  weapons = { 1001 },                     skills = {},                               win_exp = 30, first_clear_exp = 40,  lose_exp = 12 },
    [2]  = { stage_id = 2,  boss_name = "小区保安大狸花",       boss_species_id = 3, boss_level = 2,  boss_hp = 95,  boss_str = 10, boss_agi = 9,  boss_spd = 9,  weapons = { 1001, 1002 },               skills = {},                               win_exp = 32, first_clear_exp = 45,  lose_exp = 12 },
    [3]  = { stage_id = 3,  boss_name = "夜市螺蛳粉三花摊主",   boss_species_id = 1, boss_level = 4,  boss_hp = 135, boss_str = 13, boss_agi = 12, boss_spd = 11, weapons = { 1004, 1014 },               skills = { 2010 },                         win_exp = 35, first_clear_exp = 55,  lose_exp = 14 },
    [4]  = { stage_id = 4,  boss_name = "公园甩鞭广场舞白猫",   boss_species_id = 5, boss_level = 6,  boss_hp = 170, boss_str = 15, boss_agi = 16, boss_spd = 15, weapons = { 1005, 1008 },               skills = { 2008 },                         win_exp = 40, first_clear_exp = 65,  lose_exp = 15 },
    [5]  = { stage_id = 5,  boss_name = "地铁挤门王奶牛猫",     boss_species_id = 4, boss_level = 8,  boss_hp = 210, boss_str = 17, boss_agi = 19, boss_spd = 21, weapons = { 1013, 1010 },               skills = { 2007, 2004 },                   win_exp = 45, first_clear_exp = 75,  lose_exp = 16 },
    [6]  = { stage_id = 6,  boss_name = "健身私教黑猫拳王",     boss_species_id = 6, boss_level = 10, boss_hp = 265, boss_str = 26, boss_agi = 15, boss_spd = 16, weapons = { 1006, 1007 },               skills = { 2006, 2005 },                   win_exp = 50, first_clear_exp = 90,  lose_exp = 18 },
    [7]  = { stage_id = 7,  boss_name = "摸鱼总监睡衣三花",     boss_species_id = 1, boss_level = 12, boss_hp = 330, boss_str = 22, boss_agi = 20, boss_spd = 18, weapons = { 1006, 1003, 1011 },         skills = { 2003, 2009 },                   win_exp = 55, first_clear_exp = 105, lose_exp = 20 },
    [8]  = { stage_id = 8,  boss_name = "菜场砍价战神白猫姨",   boss_species_id = 5, boss_level = 15, boss_hp = 385, boss_str = 26, boss_agi = 28, boss_spd = 26, weapons = { 1008, 1009, 1015 },         skills = { 2002, 2008, 2005 },             win_exp = 62, first_clear_exp = 120, lose_exp = 22 },
    [9]  = { stage_id = 9,  boss_name = "城中村包租婆大胖橘",   boss_species_id = 2, boss_level = 18, boss_hp = 460, boss_str = 33, boss_agi = 26, boss_spd = 24, weapons = { 1012, 1014, 1004 },         skills = { 2001, 2003, 2010 },             win_exp = 70, first_clear_exp = 140, lose_exp = 25 },
    [10] = { stage_id = 10, boss_name = "整条街老大·金链黑猫",  boss_species_id = 6, boss_level = 20, boss_hp = 540, boss_str = 38, boss_agi = 34, boss_spd = 32, weapons = { 1012, 1006, 1002, 1013 },   skills = { 2001, 2002, 2003, 2004, 2009 }, win_exp = 80, first_clear_exp = 180, lose_exp = 30 },
}

return M
