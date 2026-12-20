-- ============================================================================
-- 《都市搞笑动物大乱斗》纯函数战斗引擎、属性计算与三选一盲盒抽取
-- 全整数/万分比运算，确定性 RNG，无数据库或网络副作用，可直接热更和单元测试。
-- ============================================================================

local cfg = require("config.brawl_cfg")
local M = {}

local ACTION = {
    WEAPON_ATK = 1,
    SKILL_CAST = 2,
    FIST_ATK = 3,
    COUNTER = 4,
    COMBO = 5,
    THROW_WEAPON = 6,
    DISARM = 7,
    STEAL_WEAPON = 8,
    FEIGN_DEATH = 9,
    DOT_TICK = 10,
    SELF_HURT = 11,
    STUN_SKIP = 12,
}

local FLAG = {
    NONE = 0,
    MISS = 1,
    CRIT = 2,
    STUN = 4,
    POISON = 8,
    ANTI_HEAL = 16,
    SHIELD = 32,
    WEAPON_CONSUMED = 64,
    DISARMED = 128,
}

M.ACTION = ACTION
M.FLAG = FLAG

-- 64 位 xorshift64* 确定性 PRNG（使用 Lua 5.4 精确 64 位整数运算）
function M.new_rng(seed)
    local state = math.tointeger(seed) or 0x9e3779b97f4a7c15
    if state == 0 then state = 0x9e3779b97f4a7c15 end
    local rng = {}
    function rng:next_u64()
        state = state ~ (state >> 12)
        state = state ~ (state << 25)
        state = state ~ (state >> 27)
        return state * 0x2545f4914f6cdd1d
    end
    -- 返回 [lo, hi] 闭区间内的随机整数
    function rng:range(lo, hi)
        if hi <= lo then return lo end
        local span = hi - lo + 1
        local v = self:next_u64() & 0x7fffffffffffffff
        return lo + (v % span)
    end
    -- 万分比命中判定：prob_bp in [0, 10000]
    function rng:chance_bp(prob_bp)
        if prob_bp <= 0 then return false end
        if prob_bp >= 10000 then return true end
        return self:range(1, 10000) <= prob_bp
    end
    return rng
end

local function clamp(v, lo, hi)
    if v < lo then return lo end
    if v > hi then return hi end
    return v
end

-- 根据裸属性、武库与技能计算最终战斗面板与展示战力（与 BRAWL_MVP_DESIGN.md 一致）
function M.calc_stats(base, weapon_ids, skill_ids)
    local str_pct = 0
    local spd_pct = 0
    local dodge_add = 0
    local combo_add = 0
    local counter_add = 0
    local counter_dmg_bonus = 0

    for _, sid in ipairs(skill_ids or {}) do
        local sk = cfg.SKILLS[sid]
        if sk and sk.skill_type == 3 then
            if sk.effect_type == 6 then
                str_pct = str_pct + sk.param2
            elseif sk.effect_type == 7 then
                dodge_add = dodge_add + sk.param1
                spd_pct = spd_pct + sk.param2
            elseif sk.effect_type == 8 then
                combo_add = combo_add + sk.param1
            elseif sk.effect_type == 9 then
                counter_add = counter_add + sk.param1
                counter_dmg_bonus = counter_dmg_bonus + sk.param2
            end
        end
    end

    local hp_max = math.max(1, base.base_hp_max or base.hp_max or 100)
    local raw_str = base.base_str or base.str or 10
    local raw_agi = base.base_agi or base.agi or 10
    local raw_spd = base.base_spd or base.spd or 10

    local str = raw_str + (raw_str * str_pct) // 10000
    local agi = raw_agi
    local spd = raw_spd + (raw_spd * spd_pct) // 10000
    local atk_base = 10 + str * 2

    local stats = {
        hp_max = hp_max,
        str = str,
        agi = agi,
        spd = spd,
        atk_base = atk_base,
        hit_rate = 9000,
        dodge_rate = clamp(500 + agi * 40 + dodge_add, 0, 5500),
        crit_rate = clamp(500 + agi * 30, 0, 6500),
        crit_dmg = 15000,
        combo_rate = clamp(5000 + combo_add, 0, 8000),
        counter_rate = clamp(500 + counter_add, 0, 4500),
    }

    local weapon_cnt = weapon_ids and #weapon_ids or 0
    local skill_cnt = skill_ids and #skill_ids or 0
    local combat_power = hp_max + (str + agi + spd) * 12 + weapon_cnt * 40 + skill_cnt * 60
    return stats, combat_power, counter_dmg_bonus
end

-- 抽取最多 3 个升级盲盒候选项（未拥有武器/技能加权无放回抽取，池空以 9001..9004 补齐）
function M.roll_upgrade_options(owned_set, rng)
    rng = rng or M.new_rng(cpp and cpp.now_ms() or 1234567)
    owned_set = owned_set or {}
    local pool = {}

    local weapon_ids = {}
    for wid in pairs(cfg.WEAPONS) do weapon_ids[#weapon_ids + 1] = wid end
    table.sort(weapon_ids)
    for _, wid in ipairs(weapon_ids) do
        local w = cfg.WEAPONS[wid]
        if w.drop_weight > 0 and not owned_set[wid] then
            pool[#pool + 1] = { id = wid, weight = w.drop_weight }
        end
    end

    local skill_ids = {}
    for sid in pairs(cfg.SKILLS) do skill_ids[#skill_ids + 1] = sid end
    table.sort(skill_ids)
    for _, sid in ipairs(skill_ids) do
        local sk = cfg.SKILLS[sid]
        if sk.drop_weight > 0 and not owned_set[sid] then
            pool[#pool + 1] = { id = sid, weight = sk.drop_weight }
        end
    end

    local chosen = {}
    local need = cfg.CONST.PICK_OPTIONS
    while #chosen < need and #pool > 0 do
        local total = 0
        for _, item in ipairs(pool) do total = total + item.weight end
        local roll = rng:range(1, total)
        local acc = 0
        for i, item in ipairs(pool) do
            acc = acc + item.weight
            if roll <= acc then
                chosen[#chosen + 1] = item.id
                table.remove(pool, i)
                break
            end
        end
    end

    if #chosen < need then
        local boosts = { 9001, 9002, 9003, 9004 }
        while #chosen < need and #boosts > 0 do
            local idx = rng:range(1, #boosts)
            chosen[#chosen + 1] = table.remove(boosts, idx)
        end
    end

    return chosen
end

-- 升级随机属性分配（总计 points 点，随机分给 base_str / base_agi / base_spd）
function M.roll_stat_growth(points, rng)
    local d_str, d_agi, d_spd = 0, 0, 0
    for _ = 1, points do
        local r = rng:range(1, 3)
        if r == 1 then d_str = d_str + 1
        elseif r == 2 then d_agi = d_agi + 1
        else d_spd = d_spd + 1 end
    end
    return d_str, d_agi, d_spd
end

-- ==================== 战斗内部状态机 ====================

local function build_actor(spec, side)
    local stats, _, counter_dmg_bonus = M.calc_stats(spec, spec.weapon_ids, spec.skill_ids)
    local weapons = {}
    for _, wid in ipairs(spec.weapon_ids or {}) do
        local w = cfg.WEAPONS[wid]
        if w then
            weapons[#weapons + 1] = {
                id = wid,
                cfg = w,
                uses_left = w.max_uses > 0 and w.max_uses or -1,
            }
        end
    end
    local active_skills = {}
    local passives = {}
    for _, sid in ipairs(spec.skill_ids or {}) do
        local sk = cfg.SKILLS[sid]
        if sk then
            if sk.skill_type == 1 then
                active_skills[#active_skills + 1] = { id = sid, cfg = sk, cd = 0 }
            elseif sk.skill_type == 2 then
                passives[sid] = { id = sid, cfg = sk, left = sk.max_triggers > 0 and sk.max_triggers or -1 }
            end
        end
    end
    return {
        side = side,
        uid = spec.uid or 0,
        npc_stage_id = spec.npc_stage_id or 0,
        name = spec.name or "",
        species_id = spec.species_id or cfg.CONST.TUANTUAN_ID,
        level = spec.level or 1,
        stats = stats,
        hp = stats.hp_max,
        hp_max = stats.hp_max,
        counter_dmg_bonus = counter_dmg_bonus,
        init_weapon_ids = spec.weapon_ids or {},
        init_skill_ids = spec.skill_ids or {},
        weapons = weapons,
        active_skills = active_skills,
        passives = passives,
        -- 临时战斗状态
        stun_turns = 0,
        poison_turns = 0,
        poison_bp = 0,
        anti_heal_turns = 0,
        shield_bp = 0,
        temp_counter_bonus = 0,
    }
end

local function make_snapshot(actor)
    local wcopy, scopy = {}, {}
    for i, v in ipairs(actor.init_weapon_ids) do wcopy[i] = v end
    for i, v in ipairs(actor.init_skill_ids) do scopy[i] = v end
    return {
        uid = actor.uid,
        npc_stage_id = actor.npc_stage_id,
        name = actor.name,
        species_id = actor.species_id,
        level = actor.level,
        hp_max = actor.hp_max,
        weapon_ids = wcopy,
        skill_ids = scopy,
    }
end

local function weapon_primary_attr(stats, category)
    if category == 1 then return stats.str end
    if category == 3 or category == 4 then return stats.agi end
    return (stats.str + stats.agi) // 2
end

local function remove_weapon_at(actor, idx)
    return table.remove(actor.weapons, idx)
end

local function find_highest_dmg_weapon_index(actor)
    local best_idx, best_dmg = nil, -1
    for i, item in ipairs(actor.weapons) do
        if item.cfg.base_dmg > best_dmg then
            best_dmg = item.cfg.base_dmg
            best_idx = i
        end
    end
    return best_idx
end

-- 完整战斗模拟入口
function M.simulate(attacker_spec, defender_spec, opts)
    opts = opts or {}
    local rng = M.new_rng(opts.seed or 1)
    local max_rounds = opts.max_rounds or cfg.CONST.MAX_BATTLE_ROUNDS

    local a = build_actor(attacker_spec, 1)
    local d = build_actor(defender_spec, 2)
    local actors = { [1] = a, [2] = d }
    local events = {}

    local function push_event(round, actor_side, action_type, ref_id, extra_ref_id, flags, damage, heal)
        events[#events + 1] = {
            round = round,
            actor_side = actor_side,
            action_type = action_type,
            ref_id = ref_id or 0,
            extra_ref_id = extra_ref_id or 0,
            flags = flags or 0,
            damage = damage or 0,
            heal = heal or 0,
            attacker_hp_after = a.hp,
            defender_hp_after = d.hp,
        }
    end

    local function check_feign_death(round, victim)
        if victim.hp > 0 then return false end
        local fd = victim.passives[2003]
        if not fd or fd.left == 0 then return false end
        if not rng:chance_bp(fd.cfg.trigger_prob_bp) then return false end
        if fd.left > 0 then fd.left = fd.left - 1 end
        local heal_bp = fd.cfg.param1
        if victim.anti_heal_turns > 0 then
            heal_bp = heal_bp // 2
        end
        local heal = math.max(1, (victim.hp_max * heal_bp) // 10000)
        victim.hp = math.min(victim.hp_max, heal)
        push_event(round, victim.side, ACTION.FEIGN_DEATH, 2003, 0, FLAG.NONE, 0, victim.hp)
        return true
    end

    local function apply_damage(target, raw_dmg)
        local dmg = math.max(1, raw_dmg)
        if target.shield_bp > 0 then
            dmg = math.max(1, (dmg * (10000 - target.shield_bp)) // 10000)
            target.shield_bp = 0
        end
        target.hp = math.max(0, target.hp - dmg)
        return dmg
    end

    local function roll_float(dmg)
        local mult = rng:range(9000, 11000)
        return math.max(1, (dmg * mult) // 10000)
    end

    local function tick_cooldowns(actor)
        for _, sk in ipairs(actor.active_skills) do
            if sk.cd > 0 then sk.cd = sk.cd - 1 end
        end
    end

    -- 执行一次攻击（武器 / 徒手 / 反击 / 连击）
    local function perform_weapon_or_fist(round, atk, def, action_override, dmg_mult_bp)
        dmg_mult_bp = dmg_mult_bp or 10000
        local use_weapon_idx = nil
        if #atk.weapons > 0 and (action_override or rng:chance_bp(7000)) then
            use_weapon_idx = rng:range(1, #atk.weapons)
        end

        if not use_weapon_idx then
            -- 徒手攻击
            local action_type = action_override or ACTION.FIST_ATK
            local hit_bp = clamp(atk.stats.hit_rate - def.stats.dodge_rate, 3000, 9800)
            if not rng:chance_bp(hit_bp) then
                push_event(round, atk.side, action_type, 0, 0, FLAG.MISS, 0, 0)
                return false, nil
            end
            local raw = (atk.stats.atk_base * 8000) // 10000
            raw = (raw * dmg_mult_bp) // 10000
            local flags = FLAG.NONE
            if rng:chance_bp(atk.stats.crit_rate) then
                raw = (raw * atk.stats.crit_dmg) // 10000
                flags = flags | FLAG.CRIT
            end
            local dmg = apply_damage(def, roll_float(raw))
            push_event(round, atk.side, action_type, 0, 0, flags, dmg, 0)
            check_feign_death(round, def)
            return true, nil
        end

        local wslot = atk.weapons[use_weapon_idx]
        local wcfg = wslot.cfg
        local action_type = action_override or ACTION.WEAPON_ATK

        -- 检测【掀桌狂扔】（仅普通武器攻击时触发）
        local throw_passive = (not action_override) and atk.passives[2005] or nil
        if throw_passive and throw_passive.left ~= 0 and rng:chance_bp(throw_passive.cfg.trigger_prob_bp) then
            if throw_passive.left > 0 then throw_passive.left = throw_passive.left - 1 end
            remove_weapon_at(atk, use_weapon_idx)
            local primary = weapon_primary_attr(atk.stats, wcfg.category)
            local base = wcfg.base_dmg + (primary * wcfg.attr_scale_bp) // 10000
            local raw = (base * throw_passive.cfg.param1) // 10000
            local dmg = apply_damage(def, roll_float(raw))
            local flags = FLAG.CRIT | FLAG.WEAPON_CONSUMED
            push_event(round, atk.side, ACTION.THROW_WEAPON, wcfg.weapon_id, 0, flags, dmg, 0)
            check_feign_death(round, def)
            return true, nil
        end

        -- 计算武器消耗
        local consumed = false
        if wslot.uses_left > 0 then
            wslot.uses_left = wslot.uses_left - 1
            if wslot.uses_left == 0 then
                remove_weapon_at(atk, use_weapon_idx)
                consumed = true
            end
        end

        local eff = wcfg.effect_type
        local hits = 1
        if eff == 9 then
            hits = rng:range(wcfg.effect_val, wcfg.effect_val2)
        end

        local any_hit = false
        for h = 1, hits do
            if def.hp <= 0 or atk.hp <= 0 then break end
            local dodge = def.stats.dodge_rate
            if eff == 6 then
                dodge = (dodge * (10000 - wcfg.effect_val)) // 10000
            end
            local hit_bp = clamp(atk.stats.hit_rate + wcfg.hit_mod_bp - dodge, 3000, 9800)
            local flags = (consumed and h == hits) and FLAG.WEAPON_CONSUMED or FLAG.NONE

            if not rng:chance_bp(hit_bp) then
                push_event(round, atk.side, action_type, wcfg.weapon_id, 0, flags | FLAG.MISS, 0, 0)
                -- 1015 甩飞蓝牙耳机盒：未命中砸自己脚
                if eff == 14 and atk.hp > 0 then
                    local self_dmg = math.min(atk.hp, wcfg.effect_val)
                    atk.hp = math.max(0, atk.hp - self_dmg)
                    push_event(round, atk.side, ACTION.SELF_HURT, wcfg.weapon_id, 0, FLAG.NONE, self_dmg, 0)
                    check_feign_death(round, atk)
                end
            else
                any_hit = true
                local primary = weapon_primary_attr(atk.stats, wcfg.category)
                local raw = wcfg.base_dmg + (primary * wcfg.attr_scale_bp) // 10000
                raw = (raw * dmg_mult_bp) // 10000

                -- 1012 物业防爆钢叉：低血斩杀
                if eff == 11 and (def.hp * 10000) < (def.hp_max * wcfg.effect_val) then
                    raw = (raw * wcfg.effect_val2) // 10000
                end

                local crit_rate = atk.stats.crit_rate + (eff == 8 and wcfg.effect_val or 0)
                local crit_dmg = atk.stats.crit_dmg + (eff == 5 and wcfg.effect_val or 0)
                if rng:chance_bp(clamp(crit_rate, 0, 9500)) then
                    raw = (raw * crit_dmg) // 10000
                    flags = flags | FLAG.CRIT
                end

                -- 1003 好折凳：架好反击姿势
                if eff == 2 then
                    atk.temp_counter_bonus = wcfg.effect_val
                end
                -- 1002 拍晕
                if eff == 1 and rng:chance_bp(wcfg.effect_prob_bp) then
                    def.stun_turns = math.max(def.stun_turns, wcfg.effect_val)
                    flags = flags | FLAG.STUN
                end
                -- 1004 隔夜螺蛳粉：臭气中毒
                if eff == 3 and rng:chance_bp(wcfg.effect_prob_bp) then
                    def.poison_turns = wcfg.effect_val
                    def.poison_bp = wcfg.effect_val2
                    flags = flags | FLAG.POISON
                end
                -- 1011 过期五仁月饼：禁疗
                if eff == 10 then
                    def.anti_heal_turns = math.max(def.anti_heal_turns, wcfg.effect_val)
                    flags = flags | FLAG.ANTI_HEAL
                end
                -- 1014 平底锅：护盾
                if eff == 13 then
                    atk.shield_bp = math.max(atk.shield_bp, wcfg.effect_val)
                    flags = flags | FLAG.SHIELD
                end

                local dmg = apply_damage(def, roll_float(raw))
                local extra_ref = 0

                -- 1005 尖叫鸡：50% 缴械
                if eff == 4 and #def.weapons > 0 and rng:chance_bp(wcfg.effect_prob_bp) then
                    local idx = rng:range(1, #def.weapons)
                    local dropped = remove_weapon_at(def, idx)
                    extra_ref = dropped.id
                    flags = flags | FLAG.DISARMED
                end

                push_event(round, atk.side, action_type, wcfg.weapon_id, extra_ref, flags, dmg, 0)

                -- 1013 地铁皮搋子：35% 偷取对手 1 把武器
                if eff == 12 and def.hp > 0 and #def.weapons > 0 and rng:chance_bp(wcfg.effect_prob_bp) then
                    local idx = rng:range(1, #def.weapons)
                    local stolen = remove_weapon_at(def, idx)
                    atk.weapons[#atk.weapons + 1] = stolen
                    push_event(round, atk.side, ACTION.STEAL_WEAPON, wcfg.weapon_id, stolen.id, FLAG.NONE, 0, 0)
                end

                check_feign_death(round, def)
            end
        end

        return any_hit, wcfg
    end

    -- 释放主动技能
    local function cast_active_skill(round, atk, def, sk_slot)
        local sk = sk_slot.cfg
        sk_slot.cd = sk.cooldown
        local eff = sk.effect_type

        if eff == 1 then
            -- 2001 泰山压顶：必中重击
            local raw = (atk.stats.atk_base * sk.param1) // 10000
            local flags = FLAG.NONE
            if rng:chance_bp(atk.stats.crit_rate) then
                raw = (raw * atk.stats.crit_dmg) // 10000
                flags = flags | FLAG.CRIT
            end
            local dmg = apply_damage(def, roll_float(raw))
            push_event(round, atk.side, ACTION.SKILL_CAST, sk.skill_id, 0, flags, dmg, 0)
            check_feign_death(round, def)
            return true
        elseif eff == 2 then
            -- 2002 旋风连拳：连打 3 拳
            local any_hit = false
            for _ = 1, sk.param2 do
                if def.hp <= 0 then break end
                local hit_bp = clamp(atk.stats.hit_rate - def.stats.dodge_rate, 3000, 9800)
                if not rng:chance_bp(hit_bp) then
                    push_event(round, atk.side, ACTION.SKILL_CAST, sk.skill_id, 0, FLAG.MISS, 0, 0)
                else
                    any_hit = true
                    local raw = (atk.stats.atk_base * sk.param1) // 10000
                    local flags = FLAG.NONE
                    if rng:chance_bp(atk.stats.crit_rate) then
                        raw = (raw * atk.stats.crit_dmg) // 10000
                        flags = flags | FLAG.CRIT
                    end
                    local dmg = apply_damage(def, roll_float(raw))
                    push_event(round, atk.side, ACTION.SKILL_CAST, sk.skill_id, 0, flags, dmg, 0)
                    check_feign_death(round, def)
                end
            end
            return any_hit
        elseif eff == 4 then
            -- 2004 顺手牵羊：攻击 + 必缴械对手最高伤武器
            local raw = (atk.stats.atk_base * sk.param1) // 10000
            local dmg = apply_damage(def, roll_float(raw))
            local extra_ref = 0
            local flags = FLAG.NONE
            local hi_idx = find_highest_dmg_weapon_index(def)
            if hi_idx then
                local dropped = remove_weapon_at(def, hi_idx)
                extra_ref = dropped.id
                flags = flags | FLAG.DISARMED
            end
            push_event(round, atk.side, ACTION.SKILL_CAST, sk.skill_id, extra_ref, flags, dmg, 0)
            check_feign_death(round, def)
            return true
        elseif eff == 10 then
            -- 2010 疯狂炫饭：吸血攻击
            local hit_bp = clamp(atk.stats.hit_rate - def.stats.dodge_rate, 3000, 9800)
            if not rng:chance_bp(hit_bp) then
                push_event(round, atk.side, ACTION.SKILL_CAST, sk.skill_id, 0, FLAG.MISS, 0, 0)
                return false
            end
            local raw = (atk.stats.atk_base * sk.param1) // 10000
            local flags = FLAG.NONE
            if rng:chance_bp(atk.stats.crit_rate) then
                raw = (raw * atk.stats.crit_dmg) // 10000
                flags = flags | FLAG.CRIT
            end
            local dmg = apply_damage(def, roll_float(raw))
            local heal = 0
            if atk.anti_heal_turns <= 0 then
                heal = math.max(1, (dmg * sk.param2) // 10000)
                atk.hp = math.min(atk.hp_max, atk.hp + heal)
            end
            push_event(round, atk.side, ACTION.SKILL_CAST, sk.skill_id, 0, flags, dmg, heal)
            check_feign_death(round, def)
            return true
        end
        return false
    end

    -- 单个行动方完整出手回合
    local function run_turn(round, atk, def)
        atk.temp_counter_bonus = 0
        tick_cooldowns(atk)

        -- 回合前持续状态：中毒掉血
        if atk.poison_turns > 0 then
            atk.poison_turns = atk.poison_turns - 1
            local dot = math.max(1, (atk.hp_max * atk.poison_bp) // 10000)
            atk.hp = math.max(0, atk.hp - dot)
            push_event(round, atk.side, ACTION.DOT_TICK, 1004, 0, FLAG.POISON, dot, 0)
            check_feign_death(round, atk)
            if atk.hp <= 0 then return end
        end

        if atk.anti_heal_turns > 0 then
            atk.anti_heal_turns = atk.anti_heal_turns - 1
        end

        -- 眩晕跳过
        if atk.stun_turns > 0 then
            atk.stun_turns = atk.stun_turns - 1
            push_event(round, atk.side, ACTION.STUN_SKIP, 0, 0, FLAG.STUN, 0, 0)
            return
        end

        -- 决策：优先 25% 触发可用主动技，否则使用武器/徒手
        local ready_skills = {}
        for _, sk in ipairs(atk.active_skills) do
            if sk.cd <= 0 then ready_skills[#ready_skills + 1] = sk end
        end

        local used_weapon_cfg = nil
        local did_hit = false
        if #ready_skills > 0 and rng:chance_bp(2500) then
            local pick = ready_skills[rng:range(1, #ready_skills)]
            did_hit = cast_active_skill(round, atk, def, pick)
        else
            did_hit, used_weapon_cfg = perform_weapon_or_fist(round, atk, def, nil, 10000)
        end

        if atk.hp <= 0 or def.hp <= 0 then return end

        -- 防守方反击判定（被晕时不反击）
        if did_hit and def.stun_turns <= 0 then
            local counter_bp = clamp(def.stats.counter_rate + def.temp_counter_bonus, 0, 6500)
            if rng:chance_bp(counter_bp) then
                perform_weapon_or_fist(round, def, atk, ACTION.COUNTER, 10000 + def.counter_dmg_bonus)
            end
        end

        if atk.hp <= 0 or def.hp <= 0 then return end

        -- 攻击方连击判定（每回合最多 1 次）
        local combo_bp = atk.stats.combo_rate
        if used_weapon_cfg and used_weapon_cfg.effect_type == 7 then
            combo_bp = combo_bp + used_weapon_cfg.effect_val
        end
        if rng:chance_bp(clamp(combo_bp, 0, 10000)) then
            perform_weapon_or_fist(round, atk, def, ACTION.COMBO, 8500)
        end
    end

    -- 判定先手：SPD 高者优先，相同则随机
    local cur_side
    if a.stats.spd > d.stats.spd then
        cur_side = 1
    elseif d.stats.spd > a.stats.spd then
        cur_side = 2
    else
        cur_side = rng:range(1, 2)
    end

    local extra_used = false
    for round = 1, max_rounds do
        local atk = actors[cur_side]
        local def = actors[3 - cur_side]
        run_turn(round, atk, def)
        if a.hp <= 0 or d.hp <= 0 then break end

        -- 速度压制额外回合（连续最多触发 1 次，概率上限 2500）
        if not extra_used and atk.stats.spd > def.stats.spd then
            local extra_bp = math.min((atk.stats.spd - def.stats.spd) * 150, 2500)
            if rng:chance_bp(extra_bp) then
                extra_used = true
            else
                extra_used = false
                cur_side = 3 - cur_side
            end
        else
            extra_used = false
            cur_side = 3 - cur_side
        end
    end

    local winner_side
    if d.hp <= 0 and a.hp > 0 then
        winner_side = 1
    elseif a.hp <= 0 and d.hp > 0 then
        winner_side = 2
    else
        -- 超时按剩余生命百分比高者胜（同百分比攻方胜）
        if a.hp * d.hp_max >= d.hp * a.hp_max then
            winner_side = 1
        else
            winner_side = 2
        end
    end

    return {
        replay_id = opts.replay_id or 0,
        battle_type = opts.battle_type or 1,
        timestamp = opts.timestamp or 0,
        winner_side = winner_side,
        attacker = make_snapshot(a),
        defender = make_snapshot(d),
        events = events,
    }
end

return M
