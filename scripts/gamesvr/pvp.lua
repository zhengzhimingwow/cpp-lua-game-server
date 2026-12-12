-- ============================================================================
-- 《都市国潮猫猫大乱斗》M2 异步 PvP、防守快照、战报落库与一键复仇
-- ============================================================================

local async = require("common.async")
local cfg = require("config.brawl_cfg")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local engine = require("gamesvr.brawl_engine")

local M = {}

G.State.defense_snapshots = G.State.defense_snapshots or {}
G.State.pvp_daily = G.State.pvp_daily or { date_int = 0, counts = {} }
G.State.pvp_seq = G.State.pvp_seq or { record = 0, refresh = 0 }

local PVP_STAMINA_COST = 10
local REVENGE_STAMINA_COST = 5
local DAILY_TARGET_LIMIT = 3
local REFRESH_COOLDOWN_SEC = 10
local REVENGE_VALID_SEC = 86400
local TARGET_LIST_SIZE = 6
local RECORD_LIST_LIMIT = 30

local BOT_NAMES = {
    "楼下抢食橘座", "深夜跑酷奶牛", "工位摸鱼狸花", "公园领舞白猫",
    "小区巡逻黑猫", "外卖盒守护三花", "天台晒太阳肥橘", "早高峰挤门奶牛",
    "茶水间八卦狸花", "广场音响霸主白", "便利店蹲点黑猫", "空调房钉子户三花",
}

local function parse_csv_ints(csv)
    local out = {}
    if type(csv) ~= "string" or #csv == 0 then return out end
    for token in csv:gmatch("[^,]+") do
        local v = math.tointeger(token)
        if v and v > 0 then out[#out + 1] = v end
    end
    return out
end

local function join_csv_ints(list)
    if not list or #list == 0 then return "" end
    local parts = {}
    for i, v in ipairs(list) do parts[i] = tostring(v) end
    return table.concat(parts, ",")
end

local function alloc_biz_id(server_id, biz_type)
    if cpp.db_enabled and cpp.next_id then
        local id, err = cpp.next_id(server_id, biz_type)
        if id then return id end
        if err == "not_prepared" or err == "exhausted" then
            cpp.prepare_ids(server_id, biz_type)
        end
    end
    G.State.pvp_seq.record = (G.State.pvp_seq.record or 0) + 1
    return (server_id or 1) * 1000000000000 + 500000 + G.State.pvp_seq.record
end

local function daily_key(uid, target_uid)
    return tostring(uid) .. ":" .. tostring(target_uid)
end

local function get_daily_attacked(uid, target_uid)
    if target_uid <= 0 then return 0 end
    local today = cpp.get_date_int and cpp.get_date_int() or 20261212
    local d = G.State.pvp_daily
    if d.date_int ~= today then
        d.date_int = today
        d.counts = {}
    end
    return d.counts[daily_key(uid, target_uid)] or 0
end

local function inc_daily_attacked(uid, target_uid)
    if target_uid <= 0 then return end
    local cur = get_daily_attacked(uid, target_uid)
    G.State.pvp_daily.counts[daily_key(uid, target_uid)] = cur + 1
end

-- 启服预载回调入口（由 main.lua 的 OnDefenseSnapshot 调用）
function M.register_snapshot(row)
    if not row or not row.user_id then return end
    G.State.defense_snapshots[row.user_id] = {
        user_id = row.user_id,
        server_id = row.server_id,
        name = row.name,
        species_id = row.species_id,
        level = row.level,
        combat_power = row.combat_power,
        base_hp_max = row.base_hp_max,
        base_str = row.base_str,
        base_agi = row.base_agi,
        base_spd = row.base_spd,
        weapons = parse_csv_ints(row.weapon_csv),
        skills = parse_csv_ints(row.skill_csv),
        snapshot_ver = row.snapshot_ver or 1,
        updated_at = row.updated_at or 0,
    }
end

-- 玩家属性/武库变化后发布最新防守快照（内存即时生效 + 异步 UPSERT 落库）
function M.publish_snapshot(uid, now)
    local f = PlayerFighter.row(uid)
    local a = PlayerArsenal.get(uid)
    if not f or not a or not PlayerBase.exists(uid) then return end
    now = now or cpp.now_sec()

    local weapons, skills = {}, {}
    for i, id in ipairs(a.weapons) do weapons[i] = id end
    for i, id in ipairs(a.skills) do skills[i] = id end
    local _, power = engine.calc_stats(f, weapons, skills)

    local prev = G.State.defense_snapshots[uid]
    local ver = (prev and prev.snapshot_ver or 0) + 1
    local snap = {
        user_id = uid,
        server_id = PlayerBase.get(uid, "server_id") or 1,
        name = PlayerBase.get(uid, "name") or "",
        species_id = PlayerBase.get(uid, "species_id") or 2,
        level = PlayerBase.get(uid, "level") or 1,
        combat_power = power,
        base_hp_max = f.base_hp_max,
        base_str = f.base_str,
        base_agi = f.base_agi,
        base_spd = f.base_spd,
        weapons = weapons,
        skills = skills,
        snapshot_ver = ver,
        updated_at = now,
    }
    G.State.defense_snapshots[uid] = snap

    if cpp.db_enabled and cpp.db_upsert_defense_snapshot then
        local db_row = {
            user_id = snap.user_id,
            server_id = snap.server_id,
            name = snap.name,
            species_id = snap.species_id,
            level = snap.level,
            combat_power = snap.combat_power,
            base_hp_max = snap.base_hp_max,
            base_str = snap.base_str,
            base_agi = snap.base_agi,
            base_spd = snap.base_spd,
            weapon_csv = join_csv_ints(weapons),
            skill_csv = join_csv_ints(skills),
            snapshot_ver = ver,
            updated_at = now,
        }
        cpp.db_upsert_defense_snapshot(db_row, function(ok, _, errno)
            if not ok then
                cpp.log_warn(string.format("[PvP] Upsert defense snapshot failed uid=%d errno=%d", uid, errno or 0))
            end
        end)
    end
end

-- 按确定性 bot_seed 和参考等级生成街头路人猫机器人快照
function M.build_bot_spec(bot_seed, ref_level)
    local rng = engine.new_rng(bot_seed * 2654435761 + 17)
    local lv = math.max(1, math.min(cfg.CONST.MAX_LEVEL, (ref_level or 1) + rng:range(-1, 1)))
    local species_id = rng:range(1, 6)
    local sp = cfg.SPECIES[species_id]
    local name = BOT_NAMES[rng:range(1, #BOT_NAMES)]

    local hp = sp.init_hp + (lv - 1) * 14
    local ds, da, dp = engine.roll_stat_growth((lv - 1) * 5, rng)
    local b_str = sp.init_str + ds
    local b_agi = sp.init_agi + da
    local b_spd = sp.init_spd + dp

    local weapons = { cfg.CONST.INIT_WEAPON_ID }
    local owned = { [cfg.CONST.INIT_WEAPON_ID] = true }
    local weapon_keys, skill_keys = {}, {}
    for wid, w in pairs(cfg.WEAPONS) do
        if w.drop_weight > 0 then weapon_keys[#weapon_keys + 1] = wid end
    end
    for sid in pairs(cfg.SKILLS) do skill_keys[#skill_keys + 1] = sid end
    table.sort(weapon_keys)
    table.sort(skill_keys)

    local extra_w = math.min(4, math.max(1, (lv + 1) // 2))
    for _ = 1, extra_w do
        local pick = weapon_keys[rng:range(1, #weapon_keys)]
        if not owned[pick] then
            owned[pick] = true
            weapons[#weapons + 1] = pick
        end
    end
    local skills = {}
    local extra_s = math.min(3, lv // 2)
    for _ = 1, extra_s do
        local pick = skill_keys[rng:range(1, #skill_keys)]
        if not owned[pick] then
            owned[pick] = true
            skills[#skills + 1] = pick
        end
    end

    local _, power = engine.calc_stats({
        base_hp_max = hp, base_str = b_str, base_agi = b_agi, base_spd = b_spd,
    }, weapons, skills)

    return {
        uid = 0,
        npc_stage_id = 0,
        bot_seed = bot_seed,
        is_bot = true,
        name = name,
        species_id = species_id,
        level = lv,
        combat_power = power,
        base_hp_max = hp,
        base_str = b_str,
        base_agi = b_agi,
        base_spd = b_spd,
        weapon_ids = weapons,
        skill_ids = skills,
    }
end

local function snapshot_to_actor_spec(snap)
    return {
        uid = snap.user_id,
        npc_stage_id = 0,
        name = snap.name,
        species_id = snap.species_id,
        level = snap.level,
        combat_power = snap.combat_power,
        base_hp_max = snap.base_hp_max,
        base_str = snap.base_str,
        base_agi = snap.base_agi,
        base_spd = snap.base_spd,
        weapon_ids = snap.weapons,
        skill_ids = snap.skills,
    }
end

local function shuffle(arr, rng)
    for i = #arr, 2, -1 do
        local j = rng:range(1, i)
        arr[i], arr[j] = arr[j], arr[i]
    end
end

local function generate_targets(uid, my_sid, my_level, now)
    G.State.pvp_seq.refresh = (G.State.pvp_seq.refresh or 0) + 1
    local rng = engine.new_rng((uid * 1315423911) ~ (now << 7) ~ G.State.pvp_seq.refresh)

    local near, far = {}, {}
    for other_uid, snap in pairs(G.State.defense_snapshots) do
        if other_uid ~= uid and snap.server_id == my_sid then
            if math.abs(snap.level - my_level) <= 2 then
                near[#near + 1] = snap
            else
                far[#far + 1] = snap
            end
        end
    end
    shuffle(near, rng)
    shuffle(far, rng)

    local targets = {}
    local function push_real(snap)
        if #targets >= TARGET_LIST_SIZE then return end
        targets[#targets + 1] = {
            target_uid = snap.user_id,
            bot_seed = 0,
            is_bot = false,
            name = snap.name,
            species_id = snap.species_id,
            level = snap.level,
            combat_power = snap.combat_power,
        }
    end
    for _, s in ipairs(near) do push_real(s) end
    for _, s in ipairs(far) do push_real(s) end

    -- 真实玩家不足 6 名时自动以街头猫机器人补齐
    local slot = 0
    while #targets < TARGET_LIST_SIZE do
        slot = slot + 1
        local seed = ((G.State.pvp_seq.refresh * 31 + slot * 997 + my_level * 13) & 0x3fffffff) + 1
        local bot = M.build_bot_spec(seed, my_level)
        targets[#targets + 1] = {
            target_uid = 0,
            bot_seed = seed,
            is_bot = true,
            name = bot.name,
            species_id = bot.species_id,
            level = bot.level,
            combat_power = bot.combat_power,
        }
    end
    return targets
end

local function decorate_targets(uid, list)
    local out = {}
    for i, t in ipairs(list) do
        -- 真人目标优先读取最新快照，展示实时等级与战力
        local snap = (not t.is_bot) and G.State.defense_snapshots[t.target_uid] or nil
        out[i] = {
            target_uid = t.target_uid,
            bot_seed = t.bot_seed,
            is_bot = t.is_bot,
            name = snap and snap.name or t.name,
            species_id = snap and snap.species_id or t.species_id,
            level = snap and snap.level or t.level,
            combat_power = snap and snap.combat_power or t.combat_power,
            today_attacked = t.is_bot and 0 or get_daily_attacked(uid, t.target_uid),
            daily_limit = DAILY_TARGET_LIMIT,
        }
    end
    return out
end

-- C2S_PvpTargetList
function M.target_list(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local p = G.State.players[uid]
    if not p or not PlayerFighter.row(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local next_at = p.pvp_next_refresh_at or 0
    if req.refresh then
        if now < next_at then
            return cpp.ErrorCode.ERROR_REFRESH_COOLDOWN
        end
        p.pvp_targets = nil
        next_at = now + REFRESH_COOLDOWN_SEC
        p.pvp_next_refresh_at = next_at
    end

    if not p.pvp_targets then
        local my_sid = PlayerBase.get(uid, "server_id") or 1
        local my_lv = PlayerBase.get(uid, "level") or 1
        p.pvp_targets = generate_targets(uid, my_sid, my_lv, now)
    end

    return "S2C_PvpTargetList", {
        targets = decorate_targets(uid, p.pvp_targets),
        next_refresh_at = now < next_at and next_at or 0,
    }
end

local function pick_highlight_item(replay, winner_side)
    for i = #replay.events, 1, -1 do
        local ev = replay.events[i]
        if ev.actor_side == winner_side and ev.ref_id > 0 then
            if cfg.WEAPONS[ev.ref_id] then return cfg.WEAPONS[ev.ref_id].name end
            if cfg.SKILLS[ev.ref_id] then return cfg.SKILLS[ev.ref_id].name end
        end
    end
    return "王八重拳"
end

local function make_summary_texts(replay, is_revenge)
    local a_name = replay.attacker.name
    local d_name = replay.defender.name
    local won = replay.winner_side == 1
    local tool = pick_highlight_item(replay, replay.winner_side)

    local atk_text, def_text
    if won then
        if is_revenge then
            atk_text = string.format("复仇成功！你抄起【%s】把【%s】按在地上狠狠摩擦！", tool, d_name)
            def_text = string.format("【%s】上门复仇成功，用【%s】把你拍翻在地！", a_name, tool)
        else
            atk_text = string.format("你用【%s】把【%s】打得满街找牙！", tool, d_name)
            def_text = string.format("你摸鱼时，【%s】用【%s】把你抽翻了！快来复仇！", a_name, tool)
        end
    else
        atk_text = string.format("你挑衅【%s】反被【%s】拍翻，灰头土脸撤退了！", d_name, tool)
        def_text = string.format("【%s】上门找茬，反被你的【%s】轻松教做猫！", a_name, tool)
    end
    return atk_text, def_text
end

local function send_error(conn_id, msg_id, code)
    cpp.send_proto(conn_id, "S2C_Error", { request_id = msg_id, code = code })
end

-- C2S_PvpChallenge：支持普通异步乐斗（10 体力）与战报一键复仇（5 体力）
function M.pvp_challenge(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local p = G.State.players[uid]
    local f = PlayerFighter.row(uid)
    local a = PlayerArsenal.get(uid)
    if not p or not f or not a then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if p.upgrade_in_flight or p.pvp_in_flight then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    -- 强制先选完升级三选一盲盒
    if cfg.CONST.FORCE_PICK_BEFORE_BATTLE and f.pending_pick_cnt > 0 then
        return cpp.ErrorCode.ERROR_PENDING_PICK_FIRST
    end

    local brawl = require("gamesvr.brawl")
    local is_revenge = (req.revenge_record_id or 0) > 0
    local stamina_cost = is_revenge and REVENGE_STAMINA_COST or PVP_STAMINA_COST
    local now = cpp.now_sec()
    local cur_stamina = brawl.sync_stamina(uid, now)
    if cur_stamina < stamina_cost then
        return cpp.ErrorCode.ERROR_STAMINA_NOT_ENOUGH
    end

    -- 普通挑战参数前置校验
    if not is_revenge then
        local tuid = req.target_uid or 0
        local bseed = req.bot_seed or 0
        if tuid > 0 then
            if tuid == uid then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end
            if not G.State.defense_snapshots[tuid] then
                return cpp.ErrorCode.ERROR_TARGET_NOT_FOUND
            end
            if get_daily_attacked(uid, tuid) >= DAILY_TARGET_LIMIT then
                return cpp.ErrorCode.ERROR_PVP_TARGET_LIMIT
            end
        elseif bseed <= 0 then
            return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
        end
    end

    local pvp_guard = { __close = function(g) g.player.pvp_in_flight = nil end }

    local started = async.run(conn_id, function()
        p.pvp_in_flight = true
        local guard <close> = setmetatable({ player = p }, pvp_guard)

        local now_ts = cpp.now_sec()
        local my_sid = PlayerBase.get(uid, "server_id") or 1
        local my_lv = PlayerBase.get(uid, "level") or 1
        local target_uid = req.target_uid or 0
        local defender_spec = nil
        local revenge_record_id = req.revenge_record_id or 0

        if is_revenge then
            if not cpp.db_enabled or not cpp.db_load_battle_records then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_INTERNAL)
                return
            end
            local ok_r, records = async.await(function(done)
                return cpp.db_load_battle_records(uid, RECORD_LIST_LIMIT, done)
            end)
            if not ok_r or type(records) ~= "table" then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_INTERNAL)
                return
            end
            local found = nil
            for _, rec in ipairs(records) do
                if rec.record_id == revenge_record_id then found = rec; break end
            end
            if not found or not found.can_revenge or (found.revenge_expire_at or 0) < now_ts then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_REVENGE_UNAVAILABLE)
                return
            end
            target_uid = found.opponent_uid or 0
            local snap = target_uid > 0 and G.State.defense_snapshots[target_uid] or nil
            if snap then
                defender_spec = snapshot_to_actor_spec(snap)
            else
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_TARGET_NOT_FOUND)
                return
            end
            -- 原子标为已复仇，防止并发重复复仇
            local ok_m, affected = async.await(function(done)
                return cpp.db_mark_revenge_used(uid, revenge_record_id, done)
            end)
            if not ok_m or (affected or 0) < 1 then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_REVENGE_UNAVAILABLE)
                return
            end
        else
            if target_uid > 0 then
                local snap = G.State.defense_snapshots[target_uid]
                if not snap then
                    send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_TARGET_NOT_FOUND)
                    return
                end
                defender_spec = snapshot_to_actor_spec(snap)
            else
                defender_spec = M.build_bot_spec(req.bot_seed, my_lv)
            end
        end

        -- 挂起后重新校验在线状态、三选一和体力
        if G.State.players[uid] ~= p or not p.conn_id then return end
        local cur_f = PlayerFighter.row(uid)
        local cur_a = PlayerArsenal.get(uid)
        if not cur_f or not cur_a then return end
        if cfg.CONST.FORCE_PICK_BEFORE_BATTLE and cur_f.pending_pick_cnt > 0 then
            send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_PENDING_PICK_FIRST)
            return
        end
        local stamina_now = brawl.sync_stamina(uid, now_ts)
        if stamina_now < stamina_cost then
            send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_STAMINA_NOT_ENOUGH)
            return
        end

        local new_stamina = stamina_now - stamina_cost
        local new_stamina_ts = (stamina_now >= cfg.CONST.STAMINA_MAX) and now_ts or cur_f.stamina_updated_at

        local seed = brawl.make_rng_seed(uid, now_ts)
        local rng = engine.new_rng(seed)
        local replay_id = alloc_biz_id(my_sid, "battle")
        local attacker_spec = {
            uid = uid,
            npc_stage_id = 0,
            name = PlayerBase.get(uid, "name"),
            species_id = PlayerBase.get(uid, "species_id"),
            level = PlayerBase.get(uid, "level"),
            base_hp_max = cur_f.base_hp_max,
            base_str = cur_f.base_str,
            base_agi = cur_f.base_agi,
            base_spd = cur_f.base_spd,
            weapon_ids = cur_a.weapons,
            skill_ids = cur_a.skills,
        }

        local battle_type = is_revenge and 3 or 2
        local replay = engine.simulate(attacker_spec, defender_spec, {
            replay_id = replay_id,
            battle_type = battle_type,
            timestamp = now_ts,
            seed = seed,
        })

        local won = replay.winner_side == 1
        local exp_gained = won and (30 + (is_revenge and 15 or 0)) or 12
        if not is_revenge and target_uid > 0 then
            inc_daily_attacked(uid, target_uid)
        end

        local reward, profile = brawl.settle_battle_exp(
            uid, exp_gained, new_stamina, new_stamina_ts, now_ts, rng, nil
        )

        -- 持久化完整战报与攻守双方摘要
        local atk_summary, def_summary = make_summary_texts(replay, is_revenge)
        local atk_record_id = alloc_biz_id(my_sid, "record")
        if cpp.db_enabled and cpp.db_insert_battle_replay and cpp.db_insert_battle_record then
            async.await(function(done)
                return cpp.db_insert_battle_replay(replay_id, now_ts, replay, done)
            end)
            async.await(function(done)
                return cpp.db_insert_battle_record({
                    record_id = atk_record_id,
                    owner_uid = uid,
                    replay_id = replay_id,
                    battle_type = battle_type,
                    is_attacker = 1,
                    opponent_uid = target_uid,
                    opponent_name = defender_spec.name,
                    opponent_species_id = defender_spec.species_id,
                    opponent_level = defender_spec.level,
                    opponent_power = defender_spec.combat_power or 0,
                    is_win = won and 1 or 0,
                    can_revenge = 0,
                    revenge_expire_at = 0,
                    created_at = now_ts,
                    summary_text = atk_summary,
                }, done)
            end)
            if target_uid > 0 then
                local def_record_id = alloc_biz_id(my_sid, "record")
                local can_rev = won and 1 or 0
                async.await(function(done)
                    return cpp.db_insert_battle_record({
                        record_id = def_record_id,
                        owner_uid = target_uid,
                        replay_id = replay_id,
                        battle_type = battle_type,
                        is_attacker = 0,
                        opponent_uid = uid,
                        opponent_name = attacker_spec.name,
                        opponent_species_id = attacker_spec.species_id,
                        opponent_level = attacker_spec.level,
                        opponent_power = profile.combat_power,
                        is_win = won and 0 or 1,
                        can_revenge = can_rev,
                        revenge_expire_at = can_rev == 1 and (now_ts + REVENGE_VALID_SEC) or 0,
                        created_at = now_ts,
                        summary_text = def_summary,
                    }, done)
                end)
            end
        end

        if G.State.sessions[conn_id] ~= sess then return end
        cpp.send_proto(conn_id, "S2C_PvpChallenge", {
            replay = replay,
            reward = reward,
            profile = profile,
            record_id = atk_record_id,
        })
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

-- C2S_BattleRecordList
function M.battle_record_list(sess, _, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if not cpp.db_enabled or not cpp.db_load_battle_records then
        return "S2C_BattleRecordList", { records = {}, pending_revenge_count = 0 }
    end

    local started = async.run(conn_id, function()
        local ok, records = async.await(function(done)
            return cpp.db_load_battle_records(uid, RECORD_LIST_LIMIT, done)
        end)
        if G.State.sessions[conn_id] ~= sess then return end
        if not ok or type(records) ~= "table" then
            send_error(conn_id, cpp.MessageId.C2S_BattleRecordList, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end
        local now = cpp.now_sec()
        local pending = 0
        for _, rec in ipairs(records) do
            if rec.can_revenge and (rec.revenge_expire_at or 0) > now then
                pending = pending + 1
            else
                rec.can_revenge = false
                rec.revenge_expire_at = 0
            end
        end
        cpp.send_proto(conn_id, "S2C_BattleRecordList", {
            records = records,
            pending_revenge_count = pending,
        })
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

-- C2S_GetBattleReplay
function M.get_battle_replay(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local replay_id = req.replay_id or 0
    if replay_id <= 0 then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end
    if not cpp.db_enabled or not cpp.db_load_battle_replay then
        return cpp.ErrorCode.ERROR_REPLAY_NOT_FOUND
    end

    local started = async.run(conn_id, function()
        local ok, replay = async.await(function(done)
            return cpp.db_load_battle_replay(replay_id, done)
        end)
        if G.State.sessions[conn_id] ~= sess then return end
        if not ok then
            send_error(conn_id, cpp.MessageId.C2S_GetBattleReplay, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end
        if not replay then
            send_error(conn_id, cpp.MessageId.C2S_GetBattleReplay, cpp.ErrorCode.ERROR_REPLAY_NOT_FOUND)
            return
        end
        cpp.send_proto(conn_id, "S2C_GetBattleReplay", { replay = replay })
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

return M
