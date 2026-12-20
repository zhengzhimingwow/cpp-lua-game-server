-- ============================================================================
-- 《都市搞笑动物大乱斗》M1 业务服务层
-- 负责开发期登录/创角、体力懒恢复、PVE 街头踢馆结算与强制升级三选一。
-- ============================================================================

local async = require("common.async")
local Event = require("common.event")
local EVENT = require("gamesvr.events")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerModule, ItemReason = enums.PlayerModule, enums.ItemReason
local CounterID = cfg.CounterID
local player = require("gamesvr.player")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local items = require("gamesvr.player_items")
local counters = require("gamesvr.player_counters")
local engine = require("gamesvr.brawl_engine")

local M = {}

function M.on_init()
    G.State.brawl = { seed_seq = 0, cleanup = {records = {}, replays = {}} }
end

-- 每张表至多一批在途。满批在下一秒继续，空闲或失败时一分钟后再查。
function M.on_second()
    if not cpp.db_enabled then return end
    local now = cpp.steady_ms()
    for kind, job in pairs(G.State.brawl.cleanup) do
        if not job.pending and now >= (job.next_at or 0) then
            job.pending = true
            local function finish(ok, result, more)
                job.pending = nil
                job.next_at = cpp.steady_ms() + (more and 0 or 60000)
                if not ok then
                    cpp.log_warn(("[History] cleanup %s failed: %s"):format(kind, result))
                elseif result > 0 then
                    cpp.log_info(("[History] cleanup %s deleted=%d"):format(kind, result))
                end
            end
            local accepted, reason = cpp.db_prune_battle_history(kind, finish)
            if not accepted then finish(false, reason) end
        end
    end
end

local function utf8_len_valid(str, max_chars)
    if type(str) ~= "string" or #str == 0 then return false end
    local len = utf8.len(str)
    return len ~= nil and len >= 1 and len <= max_chars
end

local function make_rng_seed(uid, now)
    local b = G.State.brawl
    b.seed_seq = b.seed_seq + 1
    local ms = cpp.now_ms and cpp.now_ms() or (now * 1000)
    return (uid * 1315423911) ~ (ms << 13) ~ (b.seed_seq * 2654435761)
end

M.make_rng_seed = make_rng_seed

-- PVE 和 PvP 共用两张表。号段未就绪时不能把进程内序号写入持久化主键。
function M.history_ids(server_id, two_sides)
    local replay = cpp.next_id(server_id, "battle")
    local attacker = cpp.next_id(server_id, "record")
    local defender = two_sides and cpp.next_id(server_id, "record")
    if not replay or not attacker or (two_sides and not defender) then
        cpp.log_warn(("[History] IDs unavailable server=%d"):format(server_id))
        return nil
    end
    return replay, attacker, defender
end

-- 体力懒恢复计算（如有恢复同步写回 autosave 脏标记）
function M.sync_stamina(uid, now)
    local f = assert(PlayerFighter.row(uid))
    local cap = cfg.CONST.STAMINA_MAX
    local interval = cfg.CONST.STAMINA_RECOVER_SEC
    local cur = f.stamina
    local ts = f.stamina_updated_at

    if cur >= cap then
        return cur, 0
    end
    if ts <= 0 or ts > now then
        PlayerFighter.update(uid, { stamina_updated_at = now })
        return cur, now + interval
    end
    local elapsed = now - ts
    local gained = elapsed // interval
    if gained > 0 then
        local new_stamina = math.min(cap, cur + gained)
        local new_ts = new_stamina >= cap and now or (ts + gained * interval)
        PlayerFighter.update(uid, { stamina = new_stamina, stamina_updated_at = new_ts })
        cur, ts = new_stamina, new_ts
    end
    local next_at = cur >= cap and 0 or (ts + interval)
    return cur, next_at
end

local function build_owned_set(arsenal)
    local owned = {}
    for id in pairs(arsenal.weapon_set) do owned[id] = true end
    for id in pairs(arsenal.skill_set) do owned[id] = true end
    return owned
end

local function refresh_power(uid)
    local f = assert(PlayerFighter.row(uid))
    local a = assert(PlayerArsenal.get(uid))
    local stats, power = engine.calc_stats(f, a.weapons, a.skills)
    if PlayerBase.get(uid, "combat_power") ~= power or PlayerBase.get(uid, "power_ver") ~= 1 then
        PlayerBase.update(uid, { combat_power = power, power_ver = 1 })
    end
    return stats, power
end

function M.build_profile(uid, now)
    local stamina, next_at = M.sync_stamina(uid, now)
    local f = assert(PlayerFighter.row(uid))
    local a = assert(PlayerArsenal.get(uid))
    local stats, power = refresh_power(uid)
    local level = PlayerBase.get(uid, "level")
    local exp = PlayerBase.get(uid, "exp")
    local lv_cfg = cfg.LEVEL_EXP[level]

    local opts = {}
    if f.pending_pick_cnt > 0 then
        if f.pick_opt_1 > 0 then opts[#opts + 1] = f.pick_opt_1 end
        if f.pick_opt_2 > 0 then opts[#opts + 1] = f.pick_opt_2 end
        if f.pick_opt_3 > 0 then opts[#opts + 1] = f.pick_opt_3 end
    end

    local weapons, skills = {}, {}
    for i, id in ipairs(a.weapons) do weapons[i] = id end
    for i, id in ipairs(a.skills) do skills[i] = id end

    return {
        user_id = uid,
        name = PlayerBase.get(uid, "name"),
        species_id = PlayerBase.get(uid, "species_id"),
        level = level,
        exp = exp,
        next_level_exp = lv_cfg and lv_cfg.need_exp or 0,
        combat_power = power,
        stamina = stamina,
        stamina_max = cfg.CONST.STAMINA_MAX,
        next_stamina_at = next_at,
        pve_max_cleared = f.pve_max_cleared,
        stats = stats,
        weapon_ids = weapons,
        skill_ids = skills,
        pending_upgrade = {
            remaining_count = f.pending_pick_cnt,
            option_ids = opts,
        },
    }
end

local function send_error(conn_id, msg_id, code)
    cpp.send_proto(conn_id, "S2C_Error", { request_id = msg_id, code = code })
end

-- C2S_DevLogin：开发期登录/自动创角（异步协程内执行数据库加载）
function M.dev_login(sess, req, conn_id)
    if sess.user_id then return cpp.ErrorCode.ERROR_ALREADY_LOGGED_IN end
    if sess.loading then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if not cpp.db_enabled then return cpp.ErrorCode.ERROR_DB_DISABLED end
    if not req.server_id or req.server_id <= 0 or not utf8_len_valid(req.account, 64) then
        return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end

    local existing_uid = PlayerBase.find_by_account(req.server_id, req.account)
    if not existing_uid and not utf8_len_valid(req.name, 64) then
        return cpp.ErrorCode.ERROR_INVALID_NAME
    end

    local started = async.run(conn_id, function()
        cpp.prepare_ids(req.server_id, "battle")
        cpp.prepare_ids(req.server_id, "record")
        local uid = PlayerBase.find_by_account(req.server_id, req.account)
        local is_new = false
        if not uid then
            -- 首次创角前若区服号段尚未预热，主动触发一次并短暂等待就绪。
            local ready, why = cpp.prepare_ids(req.server_id, "user")
            if not ready and why == "pending" then
                if not async.sleep(100) then return end
            end
            local ok, created_uid = player.create(req.server_id, req.account, req.name)
            if not ok then
                send_error(conn_id, cpp.MessageId.C2S_DevLogin, cpp.ErrorCode.ERROR_INTERNAL)
                return
            end
            uid = created_uid
            is_new = true
        end

        local ok, reason = player.load(uid)
        if not ok then
            local code = reason == "player_busy" and cpp.ErrorCode.ERROR_PLAYER_BUSY
                or cpp.ErrorCode.ERROR_INTERNAL
            send_error(conn_id, cpp.MessageId.C2S_DevLogin, code)
            return
        end

        local now = cpp.now_sec()
        local profile = M.build_profile(uid, now)
        Event.emit(EVENT.PLAYER_LOGIN, uid, is_new, now)
        cpp.send_proto(conn_id, "S2C_DevLogin", {
            is_new_user = is_new,
            profile = profile,
        })
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

-- C2S_FighterInfo
function M.fighter_info(sess)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if not PlayerFighter.row(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    return "S2C_FighterInfo", { profile = M.build_profile(uid, cpp.now_sec()) }
end

-- 共享战斗经验、连升多级、体力回满与三选一盲盒生成（PVE / PvP 共用）
function M.settle_battle_exp(uid, exp_gained, new_stamina, new_stamina_ts, now, rng, extra_fighter_changes, first_clear)
    local f = assert(PlayerFighter.row(uid))
    local a = assert(PlayerArsenal.get(uid))
    local level_before = PlayerBase.get(uid, "level")
    local level = level_before
    local exp = PlayerBase.get(uid, "exp") + exp_gained

    local hp_add, str_add, agi_add, spd_add = 0, 0, 0, 0
    local picks_add = 0
    local stamina_refilled = false

    while level < cfg.CONST.MAX_LEVEL do
        local lv_cfg = cfg.LEVEL_EXP[level]
        if not lv_cfg or lv_cfg.need_exp <= 0 or exp < lv_cfg.need_exp then
            break
        end
        exp = exp - lv_cfg.need_exp
        level = level + 1
        local next_cfg = cfg.LEVEL_EXP[level]
        hp_add = hp_add + next_cfg.hp_gain
        local ds, da, dp = engine.roll_stat_growth(next_cfg.stat_points, rng)
        str_add = str_add + ds
        agi_add = agi_add + da
        spd_add = spd_add + dp
        picks_add = picks_add + next_cfg.pick_count
        stamina_refilled = true
    end

    if stamina_refilled then
        new_stamina = cfg.CONST.STAMINA_MAX
        new_stamina_ts = now
    end

    local fighter_changes = {
        stamina = new_stamina,
        stamina_updated_at = new_stamina_ts,
    }
    if extra_fighter_changes then
        for k, v in pairs(extra_fighter_changes) do fighter_changes[k] = v end
    end
    if level > level_before then
        fighter_changes.base_hp_max = f.base_hp_max + hp_add
        fighter_changes.base_str = f.base_str + str_add
        fighter_changes.base_agi = f.base_agi + agi_add
        fighter_changes.base_spd = f.base_spd + spd_add
        local total_picks = f.pending_pick_cnt + picks_add
        fighter_changes.pending_pick_cnt = total_picks
        if total_picks > 0 and f.pick_opt_1 == 0 then
            local opts = engine.roll_upgrade_options(build_owned_set(a), rng)
            fighter_changes.pick_opt_1 = opts[1] or 0
            fighter_changes.pick_opt_2 = opts[2] or 0
            fighter_changes.pick_opt_3 = opts[3] or 0
        end
    end

    PlayerFighter.update(uid, fighter_changes)
    PlayerBase.update(uid, { level = level, exp = exp })
    local profile = M.build_profile(uid, now)
    if level > level_before then
        -- 单次结算可能连升多级，只通知一次最终结果。
        Event.emit(EVENT.LEVEL_CHANGE, uid, level_before, level, now)
    end

    local reward = {
        exp_gained = exp_gained,
        first_clear = first_clear == true,
        level_before = level_before,
        level_after = level,
        stamina_refilled = stamina_refilled,
    }
    return reward, profile
end

local function save_pve(uid, record_id, replay, power)
    local boss = replay.defender
    local won = replay.winner_side == 1
    local replay_id = replay.replay_id
    local function done(ok, _, reason)
        if not ok then
            cpp.log_error(("[History] PVE uid=%d replay=%d failed: %s"):format(uid, replay_id, reason))
        end
    end
    local accepted, reason = cpp.db_insert_battle_record({
        record_id = record_id, owner_uid = uid, replay_id = replay_id, replay = replay,
        battle_type = replay.battle_type, is_attacker = 1, opponent_uid = 0,
        opponent_name = boss.name, opponent_species_id = boss.species_id,
        opponent_level = boss.level, opponent_power = power, is_win = won and 1 or 0,
        can_revenge = 0, revenge_expire_at = 0, created_at = replay.timestamp,
        summary_text = ("第%d关 · %s%s"):format(boss.npc_stage_id, won and "击败" or "败给", boss.name),
    }, done)
    if not accepted then done(false, nil, reason) end
end

local function counter_error(why)
    if why == "inactive" then return cpp.ErrorCode.ERROR_COUNTER_INACTIVE end
    if why == "limit" then return cpp.ErrorCode.ERROR_COUNTER_LIMIT end
    if why == "confirm_cost" then return cpp.ErrorCode.ERROR_COUNTER_CONFIRM end
    if why == "insufficient" then return cpp.ErrorCode.ERROR_COUNTER_COST end
    return cpp.ErrorCode.ERROR_INTERNAL
end

-- C2S_PveChallenge（同步演算战斗并立即返回战报；若存在未选升级盲盒则强制拒绝）
function M.pve_challenge(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local p = player.get(uid)
    local f = PlayerFighter.row(uid)
    local a = PlayerArsenal.get(uid)
    if not p or not f or not a then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if p.modules[PlayerModule.BRAWL].upgrade_in_flight or p.modules[PlayerModule.PVP].in_flight or
        items.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    -- 强制先选完升级盲盒才能开启下一场战斗
    if cfg.CONST.FORCE_PICK_BEFORE_BATTLE and f.pending_pick_cnt > 0 then
        return cpp.ErrorCode.ERROR_PENDING_PICK_FIRST
    end

    local stage = cfg.PVE_STAGES[req.stage_id]
    if not stage or req.stage_id > f.pve_max_cleared + 1 then
        return cpp.ErrorCode.ERROR_STAGE_LOCKED
    end

    local now = cpp.now_sec()
    local stamina = M.sync_stamina(uid, now)
    local cost = cfg.CONST.PVE_STAMINA_COST
    if stamina < cost then
        return cpp.ErrorCode.ERROR_STAMINA_NOT_ENOUGH
    end

    local allowed, why = counters.check(uid, CounterID.PVE, stage.stage_id, 1, req.confirmed_cost)
    if not allowed then return counter_error(why) end
    local new_stamina = stamina - cost
    local new_stamina_ts = (stamina >= cfg.CONST.STAMINA_MAX) and now or f.stamina_updated_at

    local server_id = PlayerBase.get(uid, "server_id") or 1
    local replay_id, record_id = M.history_ids(server_id)
    if not replay_id then return cpp.ErrorCode.ERROR_INTERNAL end
    local seed = make_rng_seed(uid, now)
    local rng = engine.new_rng(seed)

    local attacker_spec = {
        uid = uid,
        npc_stage_id = 0,
        name = PlayerBase.get(uid, "name"),
        species_id = PlayerBase.get(uid, "species_id"),
        level = PlayerBase.get(uid, "level"),
        base_hp_max = f.base_hp_max,
        base_str = f.base_str,
        base_agi = f.base_agi,
        base_spd = f.base_spd,
        weapon_ids = a.weapons,
        skill_ids = a.skills,
    }
    local defender_spec = {
        uid = 0,
        npc_stage_id = stage.stage_id,
        name = stage.boss_name,
        species_id = stage.boss_species_id,
        level = stage.boss_level,
        base_hp_max = stage.boss_hp,
        base_str = stage.boss_str,
        base_agi = stage.boss_agi,
        base_spd = stage.boss_spd,
        weapon_ids = stage.weapons,
        skill_ids = stage.skills,
    }

    local replay = engine.simulate(attacker_spec, defender_spec, {
        replay_id = replay_id,
        battle_type = 1,
        timestamp = now,
        seed = seed,
    })

    -- 演算完成才结算。发号或演算失败不会消耗次数和物品。
    local used, result = counters.use(uid, CounterID.PVE, stage.stage_id, 1, req.confirmed_cost)
    if not used then return counter_error(result) end
    local won = replay.winner_side == 1
    local first_clear = won and stage.stage_id > f.pve_max_cleared
    local exp_gained = won and (stage.win_exp + (first_clear and stage.first_clear_exp or 0)) or stage.lose_exp
    local extra = first_clear and { pve_max_cleared = stage.stage_id } or nil
    local reward, profile = M.settle_battle_exp(uid, exp_gained, new_stamina, new_stamina_ts, now, rng, extra, first_clear)
    reward.items, reward.items_capped = items.battle(uid, won, first_clear, ItemReason.PVE)
    Event.emit(EVENT.PVE_SETTLED, uid, stage.stage_id, replay.replay_id, won, first_clear, now)
    local _, power = engine.calc_stats(defender_spec, stage.weapons, stage.skills)
    save_pve(uid, record_id, replay, power)

    return "S2C_PveChallenge", {
        replay = replay,
        reward = reward,
        profile = profile,
    }
end

local upgrade_guard = {
    __close = function(g)
        g.data.upgrade_in_flight = nil
    end,
}

-- C2S_ChooseUpgrade：升级三选一领悟确认（武器/技能先落库确认再扣减待选次数）
function M.choose_upgrade(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local p = player.get(uid)
    local f = PlayerFighter.row(uid)
    local a = PlayerArsenal.get(uid)
    if not p or not f or not a then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if p.modules[PlayerModule.BRAWL].upgrade_in_flight then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if f.pending_pick_cnt <= 0 then return cpp.ErrorCode.ERROR_NO_PENDING_PICK end

    local chosen_id = req.chosen_id
    if not chosen_id or chosen_id <= 0 or
       (chosen_id ~= f.pick_opt_1 and chosen_id ~= f.pick_opt_2 and chosen_id ~= f.pick_opt_3) then
        return cpp.ErrorCode.ERROR_INVALID_PICK_OPTION
    end

    local entry_type = nil
    if cfg.WEAPONS[chosen_id] then
        entry_type = 1
    elseif cfg.SKILLS[chosen_id] then
        entry_type = 2
    elseif not cfg.FALLBACK_BOOSTS[chosen_id] then
        return cpp.ErrorCode.ERROR_INVALID_PICK_OPTION
    end

    local function finalize_choice(now)
        local cur_f = PlayerFighter.row(uid)
        local cur_a = PlayerArsenal.get(uid)
        if not cur_f or not cur_a then return nil end

        local changes = {}
        local boost = cfg.FALLBACK_BOOSTS[chosen_id]
        if boost then
            changes[boost.field] = cur_f[boost.field] + boost.delta
        end

        local remain = math.max(0, cur_f.pending_pick_cnt - 1)
        changes.pending_pick_cnt = remain
        if remain > 0 then
            local rng = engine.new_rng(make_rng_seed(uid, now))
            local next_opts = engine.roll_upgrade_options(build_owned_set(cur_a), rng)
            changes.pick_opt_1 = next_opts[1] or 0
            changes.pick_opt_2 = next_opts[2] or 0
            changes.pick_opt_3 = next_opts[3] or 0
        else
            changes.pick_opt_1 = 0
            changes.pick_opt_2 = 0
            changes.pick_opt_3 = 0
        end

        PlayerFighter.update(uid, changes)
        local prof = M.build_profile(uid, now)
        Event.emit(EVENT.UPGRADE_CHOSEN, uid, chosen_id, now)
        return prof
    end

    -- 池空保底属性强化无需写 d_user_arsenal，同步完成即可。
    if not entry_type then
        local profile = finalize_choice(cpp.now_sec())
        if not profile then return cpp.ErrorCode.ERROR_INTERNAL end
        return "S2C_ChooseUpgrade", { chosen_id = chosen_id, profile = profile }
    end

    -- 武器或技能领悟需先异步 INSERT d_user_arsenal 确认落库，再扣减待选次数。
    local started = async.run(conn_id, function()
        p.modules[PlayerModule.BRAWL].upgrade_in_flight = true
        local guard <close> = setmetatable({ data = p.modules[PlayerModule.BRAWL] }, upgrade_guard)
        local now = cpp.now_sec()
        local ok = PlayerArsenal.add(uid, chosen_id, entry_type, now)
        if not ok then
            if G.State.sessions[conn_id] == sess then
                send_error(conn_id, cpp.MessageId.C2S_ChooseUpgrade, cpp.ErrorCode.ERROR_INTERNAL)
            end
            return
        end
        if player.get(uid) ~= p or not p.conn_id then return end
        local profile = finalize_choice(now)
        if not profile then
            send_error(conn_id, cpp.MessageId.C2S_ChooseUpgrade, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end
        cpp.send_proto(conn_id, "S2C_ChooseUpgrade", {
            chosen_id = chosen_id,
            profile = profile,
        })
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

return M
