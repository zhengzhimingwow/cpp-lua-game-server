local ItemReason = require("config.enums").ItemReason
-- 《都市搞笑动物大乱斗》M1 离线综合测试（覆盖战斗引擎、全武器/技能、三选一、强制选卡与真实 Protobuf 往返）
local cfg = require("config.brawl_cfg")
local engine = require("gamesvr.brawl_engine")
local handler = require("gamesvr.handler")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local brawl = require("gamesvr.brawl")
local Event = require("common.event")
local EVENT = require("gamesvr.events")

-- ==================== 1. 战斗引擎确定性与双武器（开山金锤 / 金月弯镰）遍历 ====================
do
    local all_weapons, all_skills = {}, {}
    for wid in pairs(cfg.WEAPONS) do all_weapons[#all_weapons + 1] = wid end
    for sid in pairs(cfg.SKILLS) do all_skills[#all_skills + 1] = sid end
    table.sort(all_weapons)
    table.sort(all_skills)
    assert(#all_weapons == 2 and all_weapons[1] == 1006 and all_weapons[2] == 1008 and #all_skills == 0)

    local a_spec = {
        uid = 1001, name = "满配企鹅", species_id = 7, level = 15,
        base_hp_max = 350, base_str = 30, base_agi = 28, base_spd = 26,
        weapon_ids = all_weapons, skill_ids = all_skills,
    }
    local d_spec = {
        uid = 0, npc_stage_id = 10, name = "武馆总教头·金巾霸主", species_id = 7, level = 20,
        base_hp_max = 420, base_str = 30, base_agi = 26, base_spd = 25,
        weapon_ids = all_weapons, skill_ids = all_skills,
    }

    -- 同 seed 必须输出完全一致的战报
    local r1 = engine.simulate(a_spec, d_spec, { replay_id = 42, battle_type = 1, timestamp = 1700000000, seed = 987654321 })
    local r2 = engine.simulate(a_spec, d_spec, { replay_id = 42, battle_type = 1, timestamp = 1700000000, seed = 987654321 })
    assert(r1.winner_side == r2.winner_side and #r1.events == #r2.events and #r1.events > 0)
    for i = 1, #r1.events do
        local e1, e2 = r1.events[i], r2.events[i]
        assert(e1.round == e2.round and e1.actor_side == e2.actor_side and
               e1.action_type == e2.action_type and e1.damage == e2.damage and
               e1.attacker_hp_after == e2.attacker_hp_after and
               e1.defender_hp_after == e2.defender_hp_after)
    end
    -- 验证真实 Protobuf 编码/解码往返
    local pb_replay = verify_proto("BattleReplay", r1)
    assert(pb_replay.replay_id == 42 and pb_replay.winner_side == r1.winner_side and #pb_replay.events == #r1.events)

    -- 跑 60 场不同 seed，验证双武器、连击与反击均能正常触发且无异常
    local seen_weapons, seen_actions = {}, {}
    for seed = 1, 60 do
        local rep = engine.simulate(a_spec, d_spec, { replay_id = seed, timestamp = 1700000000, seed = seed * 7919 })
        assert(rep.winner_side == 1 or rep.winner_side == 2)
        for _, ev in ipairs(rep.events) do
            seen_actions[ev.action_type] = true
            if cfg.WEAPONS[ev.ref_id] then seen_weapons[ev.ref_id] = true end
        end
    end
    for _, wid in ipairs(all_weapons) do
        assert(seen_weapons[wid], "weapon never triggered: " .. wid)
    end
    assert(seen_actions[engine.ACTION.COMBO] and seen_actions[engine.ACTION.COUNTER])

    -- 30 回合超时判定验证
    local tank_a = { uid = 1, name = "肉盾A", species_id = 7, level = 1, base_hp_max = 99999, base_str = 1, base_agi = 1, base_spd = 10, weapon_ids = {1006}, skill_ids = {} }
    local tank_b = { uid = 2, name = "肉盾B", species_id = 7, level = 1, base_hp_max = 99999, base_str = 1, base_agi = 1, base_spd = 10, weapon_ids = {1006}, skill_ids = {} }
    local timeout_rep = engine.simulate(tank_a, tank_b, { seed = 7, max_rounds = 30 })
    assert(timeout_rep.events[#timeout_rep.events].round <= 30)
    assert(timeout_rep.winner_side == 1 or timeout_rep.winner_side == 2)
end

-- ==================== 2. 属性计算与三选一盲盒抽取 ====================
do
    local stats_one, power_one = engine.calc_stats({ base_hp_max = 100, base_str = 20, base_agi = 10, base_spd = 20 }, { 1006 }, {})
    local stats_two, power_two = engine.calc_stats({ base_hp_max = 100, base_str = 20, base_agi = 10, base_spd = 20 }, { 1006, 1008 }, {})
    assert(stats_one.str == 20 and stats_one.spd == 20 and stats_one.combo_rate == 5000)
    assert(power_two > power_one)

    -- 仅持有初始开山金锤时，三选一应包含金月弯镰(1008)及两项不重复的属性强化
    local first_picks = engine.roll_upgrade_options({ [1006] = true }, engine.new_rng(123))
    assert(#first_picks == 3 and first_picks[1] == 1008)

    -- 池空兜底：双武器都拥有时，三选一应返回 3 个不重复的 9001..9004
    local full_owned = { [1006] = true, [1008] = true }
    local fallback = engine.roll_upgrade_options(full_owned, engine.new_rng(123))
    assert(#fallback == 3 and fallback[1] ~= fallback[2] and fallback[2] ~= fallback[3] and fallback[1] ~= fallback[3])
    for _, id in ipairs(fallback) do assert(cfg.FALLBACK_BOOSTS[id], "expected fallback boost: " .. id) end
end

-- ==================== 3. 完整 M1 协议与业务流程测试（内存模拟 DB） ====================
do
    local fake_now = 1700000000
    local mem_db = { users = {}, fighters = {}, arsenals = {} }
    local next_uid = 1000000000001
    local sent_packets = {}

    -- 监听器的异常会被隔离，只记录实参，回到请求方再核对事件和快照写入次数。
    local tokens, emitted, writes, versions = {}, {}, {}, {}
    for _, name in pairs(EVENT) do
        if name ~= EVENT.BEHAVIOR_CHANGED then
            tokens[#tokens + 1] = assert(Event.on(name, function(...)
                emitted[#emitted + 1] = table.pack(name, ...)
            end))
        end
    end
    cpp.db_upsert_defense_snapshot = function(row, cb)
        writes[#writes + 1] = row
        cb(true, 1, 0)
        return true
    end
    local function expect_none()
        assert(#emitted == 0 and #writes == 0)
    end
    local function take_event(name, uid, ...)
        local expected = table.pack(name, uid, ...)
        local actual = assert(table.remove(emitted, 1), "missing " .. name)
        assert(actual.n == expected.n)
        for i = 1, expected.n do assert(actual[i] == expected[i], name .. " argument " .. i) end
    end
    local function expect_snapshot(name, uid, ...)
        take_event(name, uid, ...)
        assert(#writes == 1)
        versions[uid] = (versions[uid] or 0) + 1
        local snap = assert(G.State.residents[uid].defense)
        for _, row in ipairs({snap, writes[1]}) do
            assert(row.user_id == uid and row.updated_at == fake_now and row.snapshot_ver == versions[uid])
            assert(row.level == PlayerBase.get(uid, "level"))
            assert(row.combat_power == PlayerBase.get(uid, "combat_power"))
        end
        writes = {}
    end
    local function expect_items(uid, replay, first)
        local entry = assert(table.remove(emitted, 1))
        assert(entry[1] == EVENT.ITEMS_CHANGED and entry[2] == uid)
        assert(entry[3] == ({ItemReason.PVE, ItemReason.PVP, ItemReason.REVENGE})[replay.battle_type])
        local gold = entry[4][1]
        assert(gold.item_id == 1 and gold.after - gold.before == (first and 50 or replay.winner_side == 1 and 20 or 5))
        return entry[4]
    end
    local function expect_battle(uid, target, result)
        local reward, replay = result.reward, result.replay
        assert(replay.timestamp == fake_now)
        if reward.level_after > reward.level_before then
            expect_snapshot(EVENT.LEVEL_CHANGE, uid, reward.level_before, reward.level_after, fake_now)
        end
        local changes = expect_items(uid, replay, reward.first_clear)
        assert(not reward.items_capped and #changes == #reward.items)
        for i, row in ipairs(reward.items) do
            assert(row.item_id == changes[i].item_id and row.quantity == changes[i].after - changes[i].before)
        end
        if replay.battle_type == 1 then
            take_event(EVENT.PVE_SETTLED, uid, target, replay.replay_id, replay.winner_side == 1,
                reward.first_clear, fake_now)
        else
            take_event(EVENT.PVP_SETTLED, uid, target, replay.replay_id, replay.winner_side == 1,
                replay.battle_type == 3, fake_now)
        end
        expect_none()
    end

    cpp.db_enabled = true
    cpp.now_sec = function() return fake_now end
    cpp.now_ms = function() return fake_now * 1000 end
    cpp.prepare_ids = function() return true end
    cpp.next_id = function(sid) next_uid = next_uid + 1; return next_uid end
    cpp.send_proto = function(conn_id, name, fields)
        local decoded = verify_proto(name, fields)
        sent_packets[#sent_packets + 1] = { conn_id = conn_id, name = name, data = decoded }
        return true
    end
    local mem_accounts = {}
    cpp.db_auth_load = function(account, cb)
        cb(true, mem_accounts[account], 0)
        return true
    end
    cpp.db_auth_create = function(row, cb)
        if mem_accounts[row.account] then
            cb(false, 0, 1062)
            return true
        end
        mem_accounts[row.account] = {
            account = row.account,
            password_salt = row.password_salt,
            password_hash = row.password_hash,
            token_hash = row.token_hash,
            token_expire_at = row.token_expire_at,
            status = 0,
            last_login_at = row.now,
            created_at = row.now,
        }
        cb(true, 1, 0)
        return true
    end
    cpp.db_auth_update_token = function(account, token_hash, expire_at, last_login, cb)
        local row = mem_accounts[account]
        if not row then cb(true, 0, 0); return true end
        row.token_hash = token_hash
        row.token_expire_at = expire_at
        if last_login > 0 then row.last_login_at = last_login end
        cb(true, 1, 0)
        return true
    end

    cpp.db_insert_user = function(base, fighter, arsenal, cb)
        local uid = next_uid; next_uid = next_uid + 1
        base.user_id = uid
        fighter.user_id = uid
        mem_db.users[uid] = base
        mem_db.fighters[uid] = fighter
        mem_db.arsenals[uid] = arsenal
        PlayerBase.register(base)
        cb(true, uid, 0)
        return true
    end
    cpp.db_load_record = function(tbl, key, cb)
        local uid = key.user_id
        assert(tbl == "d_user_fighter")
        local row = mem_db.fighters[uid]
        cb(true, row, 0)
        return true
    end
    -- 与 DBProxy 一致，提交时只入队，等 flush 返回后再确认。
    local save_callbacks = {}
    cpp.db_save_record = function(_, _, _, cb)
        save_callbacks[#save_callbacks + 1] = cb
        return true
    end
    cpp.db_load_items = function(_, cb) cb(true, {}, 0); return true end
    cpp.db_load_counters = function(_, cb) cb(true, {}, 0); return true end
    cpp.db_load_behaviors = function(_, cb) cb(true, {}, 0); return true end
    cpp.db_load_quests = function(_, cb) cb(true, {}, 0); return true end
    cpp.db_load_arsenal = function(uid, cb)
        cb(true, mem_db.arsenals[uid] or {}, 0)
        return true
    end
    cpp.db_insert_arsenal = function(uid, entry_id, entry_type, obtained_at, cb)
        local list = mem_db.arsenals[uid] or {}
        list[#list + 1] = { entry_id = entry_id, entry_type = entry_type, obtained_at = obtained_at }
        mem_db.arsenals[uid] = list
        cb(true, 1, 0)
        return true
    end

    local mem_records, mem_replays = {}, {}
    cpp.db_insert_battle_record = function(row, cb)
        if row.battle_type == 1 then
            assert(row.replay.replay_id == row.replay_id and row.replay.timestamp == row.created_at)
            mem_replays[row.replay_id] = verify_proto("BattleReplay", row.replay)
        end
        local list = mem_records[row.owner_uid] or {}
        table.insert(list, 1, {
            record_id = row.record_id, replay_id = row.replay_id, battle_type = row.battle_type,
            is_attacker = row.is_attacker ~= 0, opponent_uid = row.opponent_uid, opponent_name = row.opponent_name,
            opponent_species_id = row.opponent_species_id, opponent_level = row.opponent_level,
            opponent_power = row.opponent_power, is_win = row.is_win ~= 0,
            can_revenge = row.can_revenge ~= 0, revenge_expire_at = row.revenge_expire_at,
            created_at = row.created_at, summary_text = row.summary_text,
        })
        mem_records[row.owner_uid] = list
        cb(true, 1, 0)
        return true
    end
    cpp.db_mark_revenge_used = function(owner_uid, record_id, cb)
        local affected = 0
        for _, rec in ipairs(mem_records[owner_uid] or {}) do
            if rec.record_id == record_id and rec.can_revenge then
                rec.can_revenge = false
                affected = 1
                break
            end
        end
        cb(true, affected, 0)
        return true
    end
    cpp.db_load_battle_records = function(owner_uid, limit, cb)
        local out = {}
        for i, rec in ipairs(mem_records[owner_uid] or {}) do
            if i > limit then break end
            out[i] = rec
        end
        cb(true, out, 0)
        return true
    end
    cpp.db_insert_battle_replay = function(replay_id, _, replay, cb)
        mem_replays[replay_id] = verify_proto("BattleReplay", replay)
        cb(true, 1, 0)
        return true
    end
    cpp.db_load_battle_replay = function(owner, replay_id, cb)
        assert(mem_records[owner])
        cb(true, mem_replays[replay_id], 0)
        return true
    end
    cpp.db_mail_load = function(_, _, _, cb) cb(true, {}, 0); return true end

    local sess = assert(G.State.sessions[1])

    -- 未登录调用业务接口 -> ERROR_NOT_LOGGED_IN
    assert(handler.C2S_FighterInfo(sess) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
    assert(handler.C2S_PveChallenge(sess, { stage_id = 1 }) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = 1002 }) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)

    -- 创角参数校验
    assert(handler.C2S_Register(sess, { server_id = 1, account = "player1", password = "secret123", name = "" }, 1) == cpp.ErrorCode.ERROR_INVALID_NAME)
    assert(handler.C2S_Register(sess, { server_id = 1, account = "", password = "secret123", name = "飞奔团团" }, 1) == cpp.ErrorCode.ERROR_INVALID_ACCOUNT)
    expect_none()

    -- 正常首次注册自动创角
    assert(handler.C2S_Register(sess, { server_id = 1, account = "player1", password = "secret123", name = "飞奔团团" }, 1) == cpp.ErrorCode.ERROR_OK)
    local login_pkt = sent_packets[#sent_packets]
    assert(login_pkt and login_pkt.name == "S2C_Register" and login_pkt.data.is_new_user == true)
    assert(#login_pkt.data.session_token == 64 and login_pkt.data.account == "player1")
    assert(login_pkt.data.profile.species_id == 7 and login_pkt.data.profile.stats.hp_max == 100)
    assert(login_pkt.data.profile.level == 1 and login_pkt.data.profile.stamina == 100)
    assert(#login_pkt.data.profile.weapon_ids == 1 and login_pkt.data.profile.weapon_ids[1] == 1006)
    local behavior = require("gamesvr.player_behavior")
    assert(behavior.get(sess.user_id, 501).progress == 1)
    expect_snapshot(EVENT.PLAYER_LOGIN, sess.user_id, true, fake_now)

    -- 在两次通知之间热更订阅模块，保留旧快照，避免重复注册。
    local initial = G.State.residents[sess.user_id].defense
    assert(initial.species_id == 7 and initial.base_hp_max == 100)
    assert(initial.base_str == 10 and initial.base_agi == 10 and initial.base_spd == 10)
    assert(G.reload("gamesvr.pvp"))
    assert(G.State.residents[sess.user_id].defense == initial)

    -- 已登录重复登录 -> ERROR_ALREADY_LOGGED_IN
    assert(handler.C2S_Login(sess, { server_id = 1, account = "player1", password = "secret123", name = "飞奔团团" }, 1) == cpp.ErrorCode.ERROR_ALREADY_LOGGED_IN)

    -- C2S_FighterInfo 往返校验
    local info_name, info_fields = handler.C2S_FighterInfo(sess)
    assert(info_name == "S2C_FighterInfo")
    local info_pb = verify_proto(info_name, info_fields)
    assert(info_pb.profile.species_id == 7 and info_pb.profile.pve_max_cleared == 0)

    -- C2S_Rename 校验（非法名拒绝 + 正常改名更新内存/防守快照与自动存盘）
    assert(handler.C2S_Rename(sess, { name = "   " }) == cpp.ErrorCode.ERROR_INVALID_NAME)
    assert(handler.C2S_Rename(sess, { name = "bad\nname" }) == cpp.ErrorCode.ERROR_INVALID_NAME)
    assert(handler.C2S_Rename(sess, { name = string.rep("鹅", 25) }) == cpp.ErrorCode.ERROR_INVALID_NAME)
    local rn_name, rn_fields = handler.C2S_Rename(sess, { name = "  红巾拳王  " })
    assert(rn_name == "S2C_Rename")
    local rn_pb = verify_proto(rn_name, rn_fields)
    assert(rn_pb.profile.name == "红巾拳王" and PlayerBase.get(sess.user_id, "name") == "红巾拳王")
    assert(G.State.residents[sess.user_id].defense.name == "红巾拳王")
    expect_snapshot(EVENT.NAME_CHANGED, sess.user_id, "飞奔团团", "红巾拳王", fake_now)

    -- 未解锁第 2 关 -> ERROR_STAGE_LOCKED
    assert(handler.C2S_PveChallenge(sess, { stage_id = 2 }) == cpp.ErrorCode.ERROR_STAGE_LOCKED)
    -- 无待选盲盒时选卡 -> ERROR_NO_PENDING_PICK
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = 1002 }) == cpp.ErrorCode.ERROR_NO_PENDING_PICK)
    expect_none()

    -- 踢馆第 1 关（团团 100 HP / 10 STR vs 65 HP / 7 STR，必胜或高概率胜；为稳定测试打到首胜升 2 级）
    local next_id = cpp.next_id
    cpp.next_id = function() return nil, "pending" end
    assert(handler.C2S_PveChallenge(sess, {stage_id = 1}) == cpp.ErrorCode.ERROR_INTERNAL)
    assert(not next(mem_records) and PlayerFighter.row(sess.user_id).stamina == 100)
    assert(behavior.get(sess.user_id, 105).progress == 0)
    cpp.next_id = next_id
    local ch_name, ch_fields
    for _ = 1, 5 do
        ch_name, ch_fields = handler.C2S_PveChallenge(sess, { stage_id = 1 })
        assert(ch_name == "S2C_PveChallenge")
        local ch_pb = verify_proto(ch_name, ch_fields)
        assert(ch_pb.replay.attacker.species_id == 7 and ch_pb.replay.defender.species_id == 7)
        expect_battle(sess.user_id, 1, ch_pb)
        assert(handler.C2S_BattleRecordList(sess, {}, 1) == cpp.ErrorCode.ERROR_OK)
        local history = sent_packets[#sent_packets].data
        local rec = history.records[1]
        assert(rec.opponent_species_id == 7)
        assert(rec.battle_type == 1 and rec.is_attacker and rec.opponent_uid == 0)
        assert(not rec.can_revenge and history.pending_revenge_count == 0)
        assert(rec.opponent_name == ch_pb.replay.defender.name and rec.opponent_power > 0)
        assert(rec.replay_id == ch_pb.replay.replay_id and rec.is_win == (ch_pb.replay.winner_side == 1))
        assert(handler.C2S_GetBattleReplay(sess, {replay_id = rec.replay_id}, 1) == cpp.ErrorCode.ERROR_OK)
        local saved = sent_packets[#sent_packets].data.replay
        assert(saved.defender.npc_stage_id == 1 and #saved.events == #ch_pb.replay.events)
        if ch_pb.reward.level_after >= 2 then
            assert(ch_pb.reward.stamina_refilled == true)
            assert(ch_pb.profile.stamina == 100)
            assert(ch_pb.profile.pending_upgrade.remaining_count >= 1)
            assert(#ch_pb.profile.pending_upgrade.option_ids == 3)
            break
        end
    end
    local prof = brawl.build_profile(sess.user_id, fake_now)
    assert(prof.level >= 2 and prof.pending_upgrade.remaining_count >= 1)

    -- 强制先选完再打下一局！
    assert(handler.C2S_PveChallenge(sess, { stage_id = 1 }) == cpp.ErrorCode.ERROR_PENDING_PICK_FIRST)
    -- 选一个不在候选里的 ID -> ERROR_INVALID_PICK_OPTION
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = 99999 }) == cpp.ErrorCode.ERROR_INVALID_PICK_OPTION)
    expect_none()

    -- 模拟一次异步入库失败。等待期间和失败后都不能通知已选卡。
    local pick1 = prof.pending_upgrade.option_ids[1]
    local insert, finish = cpp.db_insert_arsenal
    cpp.db_insert_arsenal = function(_, _, _, _, cb) finish = cb; return true end
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = pick1 }, 1) == cpp.ErrorCode.ERROR_OK)
    expect_none()
    finish(false, 0, 1205)
    cpp.db_insert_arsenal = insert
    assert(sent_packets[#sent_packets].name == "S2C_Error" and not PlayerArsenal.has(sess.user_id, pick1))
    expect_none()

    -- 重试成功，确认入库并解除锁定
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = pick1 }, 1) == cpp.ErrorCode.ERROR_OK)
    local up_pkt = sent_packets[#sent_packets]
    assert(up_pkt.name == "S2C_ChooseUpgrade" and up_pkt.data.chosen_id == pick1)
    assert(PlayerArsenal.has(sess.user_id, pick1))
    assert(up_pkt.data.profile.pending_upgrade.remaining_count == prof.pending_upgrade.remaining_count - 1)
    assert(behavior.get(sess.user_id, 601).progress == 1)
    expect_snapshot(EVENT.UPGRADE_CHOSEN, sess.user_id, pick1, fake_now)

    -- 若连升 2 级，把剩余待选也选完，验证下一组候选自动生成且不重复已拥有的武器 pick1
    while up_pkt.data.profile.pending_upgrade.remaining_count > 0 do
        local opts = up_pkt.data.profile.pending_upgrade.option_ids
        assert(#opts == 3)
        if cfg.WEAPONS[pick1] then
            for _, id in ipairs(opts) do assert(id ~= pick1) end
        end
        local next_pick = opts[1]
        assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = next_pick }, 1) == cpp.ErrorCode.ERROR_OK)
        up_pkt = sent_packets[#sent_packets]
        assert(up_pkt.name == "S2C_ChooseUpgrade")
        if cfg.WEAPONS[next_pick] then assert(PlayerArsenal.has(sess.user_id, next_pick)) end
        expect_snapshot(EVENT.UPGRADE_CHOSEN, sess.user_id, next_pick, fake_now)
    end

    -- 选完盲盒后可以顺利挑战下一关
    local next_stage = math.min(2, up_pkt.data.profile.pve_max_cleared + 1)
    local ch2_name, ch2_fields = handler.C2S_PveChallenge(sess, { stage_id = next_stage })
    assert(ch2_name == "S2C_PveChallenge")
    local ch2_pb = verify_proto(ch2_name, ch2_fields)
    expect_battle(sess.user_id, next_stage, ch2_pb)
    if not ch2_pb.reward.stamina_refilled then
        assert(ch2_pb.profile.stamina == 90 and ch2_pb.profile.next_stamina_at == fake_now + 360)
        -- 推进 720 秒，体力应懒恢复 2 点 -> 92
        fake_now = fake_now + 720
        local _, sync_fields = handler.C2S_FighterInfo(sess)
        local sync_pb = verify_proto("S2C_FighterInfo", sync_fields)
        assert(sync_pb.profile.stamina == 92 and sync_pb.profile.next_stamina_at == fake_now + 360)
    end

    -- 清空体力测试 ERROR_STAMINA_NOT_ENOUGH（先确保无待选盲盒）
    PlayerFighter.update(sess.user_id, { stamina = 5, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
    assert(handler.C2S_PveChallenge(sess, { stage_id = 1 }) == cpp.ErrorCode.ERROR_STAMINA_NOT_ENOUGH)
    expect_none()

    -- 池空保底属性强化（9001..9004）同步生效测试
    local str_before = PlayerFighter.get(sess.user_id, "base_str")
    PlayerFighter.update(sess.user_id, { pending_pick_cnt = 1, pick_opt_1 = 9001, pick_opt_2 = 9002, pick_opt_3 = 9003 })
    local b_name, b_fields = handler.C2S_ChooseUpgrade(sess, { chosen_id = 9001 }, 1)
    assert(b_name == "S2C_ChooseUpgrade")
    local b_pb = verify_proto(b_name, b_fields)
    assert(PlayerFighter.get(sess.user_id, "base_str") == str_before + 4)
    assert(b_pb.profile.pending_upgrade.remaining_count == 0)
    expect_snapshot(EVENT.UPGRADE_CHOSEN, sess.user_id, 9001, fake_now)
    assert(G.State.residents[sess.user_id].defense.base_str == str_before + 4)

    -- 清理在途时不重复提交。满批续删，失败和空闲按分钟重试，热更保留在途标记。
    do
        local clock, prune = cpp.steady_ms, cpp.db_prune_battle_history
        local ms, calls, callbacks = 0, 0, {}
        cpp.steady_ms = function() return ms end
        cpp.db_prune_battle_history = function(kind, done)
            calls = calls + 1
            callbacks[kind] = done
            return true
        end
        OnSecond({})
        assert(G.reload("gamesvr.brawl"))
        OnSecond({})
        assert(calls == 2)
        callbacks.records(true, 500, true)
        callbacks.replays(false, 1000, false)
        OnSecond({})
        assert(calls == 3)
        callbacks.records(true, 0, false)
        ms = 59999
        OnSecond({})
        assert(calls == 3)
        ms = 60000
        OnSecond({})
        assert(calls == 5)
        callbacks.records(true, 0, false)
        callbacks.replays(true, 0, false)
        cpp.steady_ms, cpp.db_prune_battle_history = clock, prune
    end

    -- ==================== 4. M2 异步 PvP、防守快照、战报回放与复仇测试 ====================
    cpp.get_date_int = function() return 20261212 end
    -- 2 号玩家注册登录创建对手快照
    local sess2 = assert(G.State.sessions[2])
    assert(handler.C2S_Register(sess2, { server_id = 1, account = "player2", password = "secret123", name = "广场舞团团" }, 2) == cpp.ErrorCode.ERROR_OK)
    local uid1, uid2 = sess.user_id, sess2.user_id
    assert(G.State.residents[uid1].defense and G.State.residents[uid2].defense)
    expect_snapshot(EVENT.PLAYER_LOGIN, uid2, true, fake_now)

    -- 拉取 PvP 对手列表（应包含真人 uid2 + 机器人补足至 6 个）
    local t_name, t_fields = handler.C2S_PvpTargetList(sess, { refresh = false })
    assert(t_name == "S2C_PvpTargetList")
    local t_pb = verify_proto(t_name, t_fields)
    assert(#t_pb.targets == 6)
    local has_real, has_bot = false, false
    local bot_seed_pick = 0
    for _, t in ipairs(t_pb.targets) do
        assert(t.species_id == 7)
        if t.target_uid == uid2 and not t.is_bot then has_real = true end
        if t.is_bot and t.bot_seed > 0 then has_bot = true; bot_seed_pick = t.bot_seed end
    end
    assert(has_real and has_bot)

    -- 刷新冷却检查：先刷新 1 次成功，立即再刷被拒绝
    local r1_name, r1_fields = handler.C2S_PvpTargetList(sess, { refresh = true })
    assert(r1_name == "S2C_PvpTargetList")
    assert(verify_proto(r1_name, r1_fields).next_refresh_at == fake_now + 10)
    assert(handler.C2S_PvpTargetList(sess, { refresh = true }) == cpp.ErrorCode.ERROR_REFRESH_COOLDOWN)

    -- 恢复体力，攻打机器人 + 攻打真人 uid2（连打 3 次触发每日上限）
    PlayerFighter.update(uid1, { stamina = 100, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
    assert(handler.C2S_PvpChallenge(sess, { target_uid = -1, bot_seed = bot_seed_pick }, 1) == cpp.ErrorCode.ERROR_INVALID_ARGUMENT)
    expect_none()
    assert(handler.C2S_PvpChallenge(sess, { target_uid = 0, bot_seed = bot_seed_pick, revenge_record_id = 0 }, 1) == cpp.ErrorCode.ERROR_OK)
    assert(sent_packets[#sent_packets].name == "S2C_PvpChallenge")
    expect_battle(uid1, 0, sent_packets[#sent_packets].data)

    -- 让 uid2 变弱，确保 uid1 打赢 uid2 并生成可复仇战报
    G.State.residents[uid2].defense.base_hp_max = 10
    G.State.residents[uid2].defense.base_str = 1
    for _ = 1, 3 do
        PlayerFighter.update(uid1, { stamina = 100, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
        assert(handler.C2S_PvpChallenge(sess, { target_uid = uid2, bot_seed = 0, revenge_record_id = 0 }, 1) == cpp.ErrorCode.ERROR_OK)
        assert(sent_packets[#sent_packets].name == "S2C_PvpChallenge")
        expect_battle(uid1, uid2, sent_packets[#sent_packets].data)
    end
    -- 第 4 次主动打同一真人 -> ERROR_PVP_TARGET_LIMIT
    PlayerFighter.update(uid1, { stamina = 100, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
    assert(handler.C2S_PvpChallenge(sess, { target_uid = uid2, bot_seed = 0, revenge_record_id = 0 }, 1) == cpp.ErrorCode.ERROR_PVP_TARGET_LIMIT)

    -- uid2 拉取战报列表，应看到可复仇红点，并能按 replay_id 拉回完整战报
    assert(handler.C2S_BattleRecordList(sess2, {}, 2) == cpp.ErrorCode.ERROR_OK)
    local rec_pkt = sent_packets[#sent_packets]
    assert(rec_pkt.name == "S2C_BattleRecordList" and rec_pkt.data.pending_revenge_count >= 1)
    local rev_rec = rec_pkt.data.records[1]
    assert(rev_rec.can_revenge == true and rev_rec.opponent_uid == uid1)

    assert(handler.C2S_GetBattleReplay(sess2, { replay_id = rev_rec.replay_id }, 2) == cpp.ErrorCode.ERROR_OK)
    local rep_pkt = sent_packets[#sent_packets]
    assert(rep_pkt.name == "S2C_GetBattleReplay" and rep_pkt.data.replay.replay_id == rev_rec.replay_id)

    -- uid2 发起一键复仇（只耗 5 体力！）
    PlayerFighter.update(uid2, { stamina = 50, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
    -- 等待复仇资格确认期间没有结算。结算以恢复时刻和战报中的真实对手为准。
    local mark, confirm = cpp.db_mark_revenge_used
    cpp.db_mark_revenge_used = function(owner, id, cb)
        confirm = function() mark(owner, id, cb) end
        return true
    end
    assert(handler.C2S_PvpChallenge(sess2, { revenge_record_id = rev_rec.record_id }, 2) == cpp.ErrorCode.ERROR_OK)
    expect_none()
    fake_now = fake_now + 1
    cpp.db_mark_revenge_used = mark
    confirm()
    local rev_res = sent_packets[#sent_packets]
    assert(rev_res.name == "S2C_PvpChallenge" and rev_res.data.replay.battle_type == 3)
    expect_battle(uid2, uid1, rev_res.data)
    if not rev_res.data.reward.stamina_refilled then
        assert(rev_res.data.profile.stamina == 45)
    end

    -- 同一条战报禁止重复复仇 -> S2C_Error 206
    PlayerFighter.update(uid2, { stamina = 50, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
    assert(handler.C2S_PvpChallenge(sess2, { target_uid = uid1, bot_seed = 0, revenge_record_id = rev_rec.record_id }, 2) == cpp.ErrorCode.ERROR_OK)
    local dup_err = sent_packets[#sent_packets]
    assert(dup_err.name == "S2C_Error" and dup_err.data.code == cpp.ErrorCode.ERROR_REVENGE_UNAVAILABLE)
    expect_none()

    -- 一次结算连升两级，只应发布一次最终等级和对应快照。
    local before = PlayerBase.get(uid2, "level")
    local gain = cfg.LEVEL_EXP[before].need_exp + cfg.LEVEL_EXP[before + 1].need_exp - PlayerBase.get(uid2, "exp")
    brawl.settle_battle_exp(uid2, gain, 45, fake_now, fake_now, engine.new_rng(123))
    expect_snapshot(EVENT.LEVEL_CHANGE, uid2, before, before + 2, fake_now)
    assert(behavior.get(uid2, 401).progress == before + 2)
    assert(behavior.get(uid2, 201).progress == 0)

    local player = require("gamesvr.player")
    assert(player.flush(uid1))
    assert(player.flush(uid2))
    assert(#save_callbacks >= 2)
    for _, cb in ipairs(save_callbacks) do cb(true, 1, 0) end
    assert(not next(G.State.autosave.dirty))

    -- 老账号重新登录也要刷新快照，并标记为非首次创角。
    OnClose(2, "relogin")
    take_event(EVENT.PLAYER_LOGOUT, uid2, 2, "relogin", fake_now)
    OnClose(2, "duplicate")
    expect_none()
    OnConnect(2, "brawl_test_client_2")
    assert(handler.C2S_Login(G.State.sessions[2], { server_id = 1, account = "player2", password = "secret123" }, 2) == cpp.ErrorCode.ERROR_OK)
    expect_snapshot(EVENT.PLAYER_LOGIN, uid2, false, fake_now)
    expect_none()

    -- 战报仍在写库时断线。已结算的战斗应先于下线通知，迟到回包不得重发。
    local finish_replay, pending_replay
    cpp.db_insert_battle_replay = function(_, _, replay, cb)
        pending_replay, finish_replay = replay, cb
        return true
    end
    local packets = #sent_packets
    assert(handler.C2S_PvpChallenge(sess, { bot_seed = bot_seed_pick }, 1) == cpp.ErrorCode.ERROR_OK)
    assert(finish_replay and #sent_packets == packets)
    local level = PlayerBase.get(uid1, "level")
    if level > pending_replay.attacker.level then
        expect_snapshot(EVENT.LEVEL_CHANGE, uid1, pending_replay.attacker.level, level, fake_now)
    end
    expect_items(uid1, pending_replay, false)
    take_event(EVENT.PVP_SETTLED, uid1, 0, pending_replay.replay_id, pending_replay.winner_side == 1, false, fake_now)
    OnClose(1, "disconnect")
    take_event(EVENT.PLAYER_LOGOUT, uid1, 1, "disconnect", fake_now)
    finish_replay(true, 1, 0)
    assert(#sent_packets == packets)
    expect_none()
    for _, token in ipairs(tokens) do Event.off(token) end
end
