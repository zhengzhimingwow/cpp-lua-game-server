-- ============================================================================
-- 《都市搞笑动物大乱斗》M2 异步 PvP、防守快照、战报落库与一键复仇
-- ============================================================================

local async = require("common.async")
local PlayerModules = require("common.player_modules")
local Event = require("common.event")
local EVENT = require("gamesvr.events")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerModule, ItemReason = enums.PlayerModule, enums.ItemReason
local CounterID = cfg.CounterID
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local items = require("gamesvr.player_items")
local counters = require("gamesvr.player_counters")
local engine = require("gamesvr.brawl_engine")

local M = {}

function M.on_init()
    G.State.defenders = {}  -- 按区服索引有防守快照的常驻玩家
end

local PVP_STAMINA_COST = 10
local REVENGE_STAMINA_COST = 5
local REFRESH_COOLDOWN_SEC = 10
local REVENGE_VALID_SEC = 86400
local TARGET_LIST_SIZE = 6
local RECORD_LIST_LIMIT = 30

local BOT_NAMES = {
    "擂台扫地鹅", "铁锤小师弟", "弯镰游侠鹅", "南山习武鹅",
    "东篱挑水鹅", "青瓦看门鹅", "晨练打拳鹅", "武馆记名鹅",
    "金锤陪练鹅", "月影快刀鹅", "红巾热身鹅", "蓝巾切磋鹅",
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

-- 快照属于常驻玩家，匹配索引只引用玩家，不复制防守数据。
local function set_snapshot(resident, snap)
    local index = G.State.defenders
    local old = resident.defense
    if old and old.server_id ~= snap.server_id then index[old.server_id][snap.user_id] = nil end
    resident.defense = snap
    local bucket = index[snap.server_id] or {}
    index[snap.server_id] = bucket
    bucket[snap.user_id] = resident
end

local function snapshot(uid)
    local resident = G.State.residents[uid]
    return resident and resident.defense
end

-- 基础资料先于快照预载。没有所属角色的历史快照不能作为匹配目标。
function M.register_snapshot(row)
    local resident = G.State.residents[row.user_id]
    if not resident then
        cpp.log_warn(("[PvP] Missing resident for snapshot uid=%d"):format(row.user_id))
        return
    end
    set_snapshot(resident, {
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
    })
end

-- 玩家属性/武库变化后发布最新防守快照（内存即时生效 + 异步 UPSERT 落库）
local function publish_snapshot(uid, now)
    local f = PlayerFighter.row(uid)
    local a = PlayerArsenal.get(uid)
    local p = PlayerModules.get(uid)
    if not f or not a or not p then return end

    local weapons, skills = {}, {}
    for i, id in ipairs(a.weapons) do weapons[i] = id end
    for i, id in ipairs(a.skills) do skills[i] = id end

    local prev = p.resident.defense
    local ver = (prev and prev.snapshot_ver or 0) + 1
    local snap = {
        user_id = uid,
        server_id = PlayerBase.get(uid, "server_id") or 1,
        name = PlayerBase.get(uid, "name") or "",
        species_id = PlayerBase.get(uid, "species_id") or cfg.CONST.TUANTUAN_ID,
        level = PlayerBase.get(uid, "level") or 1,
        combat_power = PlayerBase.get(uid, "combat_power"),
        base_hp_max = f.base_hp_max,
        base_str = f.base_str,
        base_agi = f.base_agi,
        base_spd = f.base_spd,
        weapons = weapons,
        skills = skills,
        snapshot_ver = ver,
        updated_at = now,
    }
    set_snapshot(p.resident, snap)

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
        local accepted, reason = cpp.db_upsert_defense_snapshot(db_row, function(ok, _, errno)
            if not ok then
                cpp.log_warn(string.format("[PvP] Upsert defense snapshot failed uid=%d errno=%d", uid, errno or 0))
            end
        end)
        if not accepted then
            cpp.log_warn(string.format("[PvP] Defense snapshot rejected uid=%d reason=%s", uid, reason))
        end
    end
end

-- 角色面板和武库已更新，在本次请求回包前刷新防守快照。
M.events = {
    [EVENT.PLAYER_LOGIN] = function(uid, _, now) publish_snapshot(uid, now) end,
    [EVENT.LEVEL_CHANGE] = function(uid, _, _, now) publish_snapshot(uid, now) end,
    [EVENT.NAME_CHANGED] = function(uid, _, _, now) publish_snapshot(uid, now) end,
    [EVENT.UPGRADE_CHOSEN] = function(uid, _, now) publish_snapshot(uid, now) end,
}

-- 按确定性 bot_seed 和参考等级生成机器人快照
function M.build_bot_spec(bot_seed, ref_level)
    local rng = engine.new_rng(bot_seed * 2654435761 + 17)
    local lv = math.max(1, math.min(cfg.CONST.MAX_LEVEL, (ref_level or 1) + rng:range(-1, 1)))
    local sp = cfg.SPECIES[cfg.CONST.TUANTUAN_ID]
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
    if #skill_keys > 0 then
        local extra_s = math.min(3, lv // 2)
        for _ = 1, extra_s do
            local pick = skill_keys[rng:range(1, #skill_keys)]
            if not owned[pick] then
                owned[pick] = true
                skills[#skills + 1] = pick
            end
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
        species_id = sp.species_id,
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

local function generate_targets(uid, my_sid, my_level, now, refresh)
    local rng = engine.new_rng((uid * 1315423911) ~ (now << 7) ~ refresh)

    local near, far = {}, {}
    for other_uid, resident in pairs(G.State.defenders[my_sid] or {}) do
        if other_uid ~= uid then
            local snap = resident.defense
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

    -- 真实玩家不足 6 名时自动以机器人补齐
    local slot = 0
    while #targets < TARGET_LIST_SIZE do
        slot = slot + 1
        local seed = ((refresh * 31 + slot * 997 + my_level * 13) & 0x3fffffff) + 1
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
        local snap = (not t.is_bot) and snapshot(t.target_uid) or nil
        local used = not t.is_bot and counters.get(uid, CounterID.PVP_TARGET, t.target_uid)
        out[i] = {
            target_uid = t.target_uid,
            bot_seed = t.bot_seed,
            is_bot = t.is_bot,
            name = snap and snap.name or t.name,
            species_id = snap and snap.species_id or t.species_id,
            level = snap and snap.level or t.level,
            combat_power = snap and snap.combat_power or t.combat_power,
            period_attacked = used and used.free_used or 0,
            period_limit = used and cfg.COUNTERS[CounterID.PVP_TARGET].free_limit or 0,
        }
    end
    return out
end

-- C2S_PvpTargetList
function M.target_list(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local p = PlayerModules.get(uid)
    if not p or not PlayerFighter.row(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local data = p.modules[PlayerModule.PVP]
    local next_at = data.next_refresh_at or 0
    if req.refresh then
        if now < next_at then
            return cpp.ErrorCode.ERROR_REFRESH_COOLDOWN
        end
        data.targets = nil
        next_at = now + REFRESH_COOLDOWN_SEC
        data.next_refresh_at = next_at
    end

    if not data.targets then
        local my_sid = PlayerBase.get(uid, "server_id") or 1
        local my_lv = PlayerBase.get(uid, "level") or 1
        data.refresh = (data.refresh or 0) + 1
        data.targets = generate_targets(uid, my_sid, my_lv, now, data.refresh)
    end

    return "S2C_PvpTargetList", {
        targets = decorate_targets(uid, data.targets),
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
        def_text = string.format("【%s】上门找茬，反被你的【%s】轻松击退！", a_name, tool)
    end
    return atk_text, def_text
end

local function send_error(conn_id, msg_id, code)
    cpp.send_proto(conn_id, "S2C_Error", { request_id = msg_id, code = code })
end

local function counter_error(why)
    if why == "limit" then return cpp.ErrorCode.ERROR_PVP_TARGET_LIMIT end
    if why == "inactive" then return cpp.ErrorCode.ERROR_COUNTER_INACTIVE end
    return cpp.ErrorCode.ERROR_INTERNAL
end

-- C2S_PvpChallenge：支持普通异步乐斗（10 体力）与战报一键复仇（5 体力）
function M.pvp_challenge(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local p = PlayerModules.get(uid)
    local f = PlayerFighter.row(uid)
    local a = PlayerArsenal.get(uid)
    if not p or not f or not a then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if p.modules[PlayerModule.BRAWL].upgrade_in_flight or p.modules[PlayerModule.PVP].in_flight then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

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
            if not snapshot(tuid) then
                return cpp.ErrorCode.ERROR_TARGET_NOT_FOUND
            end
            local ok, why = counters.check(uid, CounterID.PVP_TARGET, tuid, 1)
            if not ok then return counter_error(why) end
        elseif tuid < 0 or bseed <= 0 then
            return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
        end
    end

    local pvp_guard = { __close = function(g) g.data.in_flight = nil end }

    local started = async.run(conn_id, function()
        p.modules[PlayerModule.PVP].in_flight = true
        local guard <close> = setmetatable({ data = p.modules[PlayerModule.PVP] }, pvp_guard)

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
            if not found or not found.can_revenge or (found.revenge_expire_at or 0) < cpp.now_sec() then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_REVENGE_UNAVAILABLE)
                return
            end
            target_uid = found.opponent_uid or 0
            local snap = target_uid > 0 and snapshot(target_uid) or nil
            if snap then
                defender_spec = snapshot_to_actor_spec(snap)
            else
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_TARGET_NOT_FOUND)
                return
            end
        else
            if target_uid > 0 then
                local snap = snapshot(target_uid)
                if not snap then
                    send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_TARGET_NOT_FOUND)
                    return
                end
                defender_spec = snapshot_to_actor_spec(snap)
            else
                defender_spec = M.build_bot_spec(req.bot_seed, my_lv)
            end
        end

        local replay_id, atk_record_id, def_record_id = brawl.history_ids(my_sid, target_uid > 0)
        if not replay_id then
            send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        if is_revenge then
            -- 原子标为已复仇，防止并发重复复仇
            local ok_m, affected = async.await(function(done)
                return cpp.db_mark_revenge_used(uid, revenge_record_id, done)
            end)
            if not ok_m or (affected or 0) < 1 then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_REVENGE_UNAVAILABLE)
                return
            end
        end

        -- 挂起后重新校验在线状态、三选一和体力
        if PlayerModules.get(uid) ~= p or not p.conn_id then return end
        if items.is_claim_busy(uid) then
            send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_PLAYER_BUSY)
            return
        end
        local cur_f = PlayerFighter.row(uid)
        local cur_a = PlayerArsenal.get(uid)
        if not cur_f or not cur_a then return end
        if cfg.CONST.FORCE_PICK_BEFORE_BATTLE and cur_f.pending_pick_cnt > 0 then
            send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_PENDING_PICK_FIRST)
            return
        end
        local now_ts = cpp.now_sec()
        local stamina_now = brawl.sync_stamina(uid, now_ts)
        if stamina_now < stamina_cost then
            send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, cpp.ErrorCode.ERROR_STAMINA_NOT_ENOUGH)
            return
        end

        local new_stamina = stamina_now - stamina_cost
        local new_stamina_ts = (stamina_now >= cfg.CONST.STAMINA_MAX) and now_ts or cur_f.stamina_updated_at

        local seed = brawl.make_rng_seed(uid, now_ts)
        local rng = engine.new_rng(seed)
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
            -- 发号等待期间可能跨天或热更额度，提交前再次检查。
            local ok, why = counters.use(uid, CounterID.PVP_TARGET, target_uid, 1)
            if not ok then
                send_error(conn_id, cpp.MessageId.C2S_PvpChallenge, counter_error(why))
                return
            end
        end

        local reward, profile = brawl.settle_battle_exp(
            uid, exp_gained, new_stamina, new_stamina_ts, now_ts, rng, nil
        )
        reward.items, reward.items_capped = items.battle(uid, won, false, is_revenge and ItemReason.REVENGE or ItemReason.PVP)
        -- 在第一次等待战报写入前通知，断线取消后续协程也不会漏掉已结算的对局。
        Event.emit(EVENT.PVP_SETTLED, uid, target_uid, replay_id, won, is_revenge, now_ts)

        -- 持久化完整战报与攻守双方摘要
        local atk_summary, def_summary = make_summary_texts(replay, is_revenge)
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
            return cpp.db_load_battle_replay(uid, replay_id, done)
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
