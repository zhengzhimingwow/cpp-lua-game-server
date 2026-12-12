-- 《都市搞笑动物大乱斗》M1 离线综合测试（覆盖战斗引擎、全武器/技能、三选一、强制选卡与真实 Protobuf 往返）
local cfg = require("config.brawl_cfg")
local engine = require("gamesvr.brawl_engine")
local handler = require("gamesvr.handler")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local brawl = require("gamesvr.brawl")

-- ==================== 1. 战斗引擎确定性与全武器/全技能遍历 ====================
do
    local all_weapons, all_skills = {}, {}
    for wid in pairs(cfg.WEAPONS) do all_weapons[#all_weapons + 1] = wid end
    for sid in pairs(cfg.SKILLS) do all_skills[#all_skills + 1] = sid end
    table.sort(all_weapons)
    table.sort(all_skills)
    assert(#all_weapons == 15 and #all_skills == 10)

    local a_spec = {
        uid = 1001, name = "满配暴躁大橘", species_id = 2, level = 15,
        base_hp_max = 350, base_str = 30, base_agi = 28, base_spd = 26,
        weapon_ids = all_weapons, skill_ids = all_skills,
    }
    local d_spec = {
        uid = 0, npc_stage_id = 10, name = "整条街老大·金链黑猫", species_id = 6, level = 20,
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

    -- 跑 60 场不同 seed，验证全部 15 把武器、全部主动/触发技能及核心特效均能正常触发且无异常
    local seen_weapons, seen_skills, seen_actions = {}, {}, {}
    for seed = 1, 60 do
        local rep = engine.simulate(a_spec, d_spec, { replay_id = seed, timestamp = 1700000000, seed = seed * 7919 })
        assert(rep.winner_side == 1 or rep.winner_side == 2)
        for _, ev in ipairs(rep.events) do
            seen_actions[ev.action_type] = true
            if cfg.WEAPONS[ev.ref_id] then seen_weapons[ev.ref_id] = true end
            if cfg.SKILLS[ev.ref_id] then seen_skills[ev.ref_id] = true end
        end
    end
    for _, wid in ipairs(all_weapons) do
        assert(seen_weapons[wid], "weapon never triggered: " .. wid)
    end
    for _, sid in ipairs({ 2001, 2002, 2003, 2004, 2010 }) do
        assert(seen_skills[sid], "skill never triggered: " .. sid)
    end
    assert(seen_actions[engine.ACTION.THROW_WEAPON], "掀桌狂扔 never triggered")
    assert(seen_actions[engine.ACTION.STEAL_WEAPON], "皮搋子偷武器 never triggered")
    assert(seen_actions[engine.ACTION.DOT_TICK], "螺蛳粉中毒 never triggered")
    assert(seen_actions[engine.ACTION.COMBO] and seen_actions[engine.ACTION.COUNTER])

    -- 30 回合超时判定验证
    local tank_a = { uid = 1, name = "肉盾A", species_id = 1, level = 1, base_hp_max = 99999, base_str = 1, base_agi = 1, base_spd = 10, weapon_ids = {1001}, skill_ids = {} }
    local tank_b = { uid = 2, name = "肉盾B", species_id = 1, level = 1, base_hp_max = 99999, base_str = 1, base_agi = 1, base_spd = 10, weapon_ids = {1001}, skill_ids = {} }
    local timeout_rep = engine.simulate(tank_a, tank_b, { seed = 7, max_rounds = 30 })
    assert(timeout_rep.events[#timeout_rep.events].round <= 30)
    assert(timeout_rep.winner_side == 1 or timeout_rep.winner_side == 2)
end

-- ==================== 2. 属性计算与三选一盲盒抽取 ====================
do
    local stats_base, power_base = engine.calc_stats({ base_hp_max = 100, base_str = 20, base_agi = 10, base_spd = 20 }, { 1001 }, {})
    local stats_buff, power_buff = engine.calc_stats({ base_hp_max = 100, base_str = 20, base_agi = 10, base_spd = 20 }, { 1001 }, { 2006, 2007, 2008, 2009 })
    assert(stats_base.str == 20 and stats_buff.str == 23) -- +15%
    assert(stats_base.spd == 20 and stats_buff.spd == 22) -- +10%
    assert(stats_buff.dodge_rate == stats_base.dodge_rate + 1200)
    assert(stats_buff.combo_rate == stats_base.combo_rate + 1500)
    assert(stats_buff.counter_rate == stats_base.counter_rate + 1500)
    assert(power_buff > power_base)

    -- 池空兜底：全部武器技能都拥有时，三选一应返回 3 个不重复的 9001..9004
    local full_owned = {}
    for wid in pairs(cfg.WEAPONS) do full_owned[wid] = true end
    for sid in pairs(cfg.SKILLS) do full_owned[sid] = true end
    local fallback = engine.roll_upgrade_options(full_owned, engine.new_rng(123))
    assert(#fallback == 3 and fallback[1] ~= fallback[2] and fallback[2] ~= fallback[3] and fallback[1] ~= fallback[3])
    for _, id in ipairs(fallback) do assert(cfg.FALLBACK_BOOSTS[id], "expected fallback boost: " .. id) end
end

-- ==================== 3. 完整 M1 协议与业务流程测试（内存模拟 DB） ====================
do
    local fake_now = 1700000000
    local mem_db = { users = {}, wallets = {}, fighters = {}, arsenals = {} }
    local next_uid = 1000000000001
    local sent_packets = {}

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
    cpp.db_insert_user = function(base, wallet, fighter, arsenal, cb)
        local uid = next_uid; next_uid = next_uid + 1
        base.user_id = uid
        wallet.user_id = uid
        fighter.user_id = uid
        mem_db.users[uid] = base
        mem_db.wallets[uid] = wallet
        mem_db.fighters[uid] = fighter
        mem_db.arsenals[uid] = arsenal
        PlayerBase.register(base)
        cb(true, uid, 0)
        return true
    end
    cpp.db_load_record = function(tbl, key, cb)
        local uid = key.user_id
        local row = tbl == "d_user_wallet" and mem_db.wallets[uid] or mem_db.fighters[uid]
        cb(true, row, 0)
        return true
    end
    cpp.db_save_record = function(_, _, _, cb)
        cb(true, 1, 0)
        return true
    end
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

    local sess = assert(G.State.sessions[1])

    -- 未登录调用业务接口 -> ERROR_NOT_LOGGED_IN
    assert(handler.C2S_FighterInfo(sess) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
    assert(handler.C2S_PveChallenge(sess, { stage_id = 1 }) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = 1002 }) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)

    -- 创角参数校验
    assert(handler.C2S_DevLogin(sess, { server_id = 1, account = "cat1", name = "", species_id = 2 }, 1) == cpp.ErrorCode.ERROR_INVALID_NAME)
    assert(handler.C2S_DevLogin(sess, { server_id = 1, account = "cat1", name = "暴躁小橘", species_id = 99 }, 1) == cpp.ErrorCode.ERROR_INVALID_SPECIES)

    -- 正常首次登录自动创角
    assert(handler.C2S_DevLogin(sess, { server_id = 1, account = "cat1", name = "暴躁小橘", species_id = 2 }, 1) == cpp.ErrorCode.ERROR_OK)
    local login_pkt = sent_packets[#sent_packets]
    assert(login_pkt and login_pkt.name == "S2C_DevLogin" and login_pkt.data.is_new_user == true)
    assert(login_pkt.data.profile.level == 1 and login_pkt.data.profile.stamina == 100)
    assert(#login_pkt.data.profile.weapon_ids == 1 and login_pkt.data.profile.weapon_ids[1] == 1001)

    -- 已登录重复登录 -> ERROR_ALREADY_LOGGED_IN
    assert(handler.C2S_DevLogin(sess, { server_id = 1, account = "cat1", name = "暴躁小橘", species_id = 2 }, 1) == cpp.ErrorCode.ERROR_ALREADY_LOGGED_IN)

    -- C2S_FighterInfo 往返校验
    local info_name, info_fields = handler.C2S_FighterInfo(sess)
    assert(info_name == "S2C_FighterInfo")
    local info_pb = verify_proto(info_name, info_fields)
    assert(info_pb.profile.species_id == 2 and info_pb.profile.pve_max_cleared == 0)

    -- 未解锁第 2 关 -> ERROR_STAGE_LOCKED
    assert(handler.C2S_PveChallenge(sess, { stage_id = 2 }) == cpp.ErrorCode.ERROR_STAGE_LOCKED)
    -- 无待选盲盒时选卡 -> ERROR_NO_PENDING_PICK
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = 1002 }) == cpp.ErrorCode.ERROR_NO_PENDING_PICK)

    -- 踢馆第 1 关（大橘 100 HP / 12 STR vs 65 HP / 7 STR，必胜或高概率胜；为稳定测试打到首胜升 2 级）
    local ch_name, ch_fields
    for _ = 1, 5 do
        ch_name, ch_fields = handler.C2S_PveChallenge(sess, { stage_id = 1 })
        assert(ch_name == "S2C_PveChallenge")
        local ch_pb = verify_proto(ch_name, ch_fields)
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

    -- 正常选择第 1 个候选项，确认入库并解除锁定
    local pick1 = prof.pending_upgrade.option_ids[1]
    assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = pick1 }, 1) == cpp.ErrorCode.ERROR_OK)
    local up_pkt = sent_packets[#sent_packets]
    assert(up_pkt.name == "S2C_ChooseUpgrade" and up_pkt.data.chosen_id == pick1)
    assert(PlayerArsenal.has(sess.user_id, pick1))
    assert(up_pkt.data.profile.pending_upgrade.remaining_count == prof.pending_upgrade.remaining_count - 1)

    -- 若连升 2 级，把剩余待选也选完，验证下一组候选自动生成且不重复已拥有的 pick1
    while up_pkt.data.profile.pending_upgrade.remaining_count > 0 do
        local opts = up_pkt.data.profile.pending_upgrade.option_ids
        assert(#opts == 3)
        for _, id in ipairs(opts) do assert(id ~= pick1) end
        local next_pick = opts[1]
        assert(handler.C2S_ChooseUpgrade(sess, { chosen_id = next_pick }, 1) == cpp.ErrorCode.ERROR_OK)
        up_pkt = sent_packets[#sent_packets]
        assert(up_pkt.name == "S2C_ChooseUpgrade" and PlayerArsenal.has(sess.user_id, next_pick))
    end

    -- 选完盲盒后可以顺利挑战下一关
    local next_stage = math.min(2, up_pkt.data.profile.pve_max_cleared + 1)
    local ch2_name, ch2_fields = handler.C2S_PveChallenge(sess, { stage_id = next_stage })
    assert(ch2_name == "S2C_PveChallenge")
    local ch2_pb = verify_proto(ch2_name, ch2_fields)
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

    -- 池空保底属性强化（9001..9004）同步生效测试
    local str_before = PlayerFighter.get(sess.user_id, "base_str")
    PlayerFighter.update(sess.user_id, { pending_pick_cnt = 1, pick_opt_1 = 9001, pick_opt_2 = 9002, pick_opt_3 = 9003 })
    local b_name, b_fields = handler.C2S_ChooseUpgrade(sess, { chosen_id = 9001 }, 1)
    assert(b_name == "S2C_ChooseUpgrade")
    local b_pb = verify_proto(b_name, b_fields)
    assert(PlayerFighter.get(sess.user_id, "base_str") == str_before + 4)
    assert(b_pb.profile.pending_upgrade.remaining_count == 0)

    -- ==================== 4. M2 异步 PvP、防守快照、战报回放与复仇测试 ====================
    local mem_snaps, mem_records, mem_replays = {}, {}, {}
    cpp.get_date_int = function() return 20261212 end
    cpp.db_upsert_defense_snapshot = function(row, cb)
        mem_snaps[row.user_id] = row
        cb(true, 1, 0)
        return true
    end
    cpp.db_insert_battle_record = function(row, cb)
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
    cpp.db_load_battle_replay = function(replay_id, cb)
        cb(true, mem_replays[replay_id], 0)
        return true
    end

    -- 2 号玩家登录创建对手快照
    local sess2 = assert(G.State.sessions[2])
    assert(handler.C2S_DevLogin(sess2, { server_id = 1, account = "cat2", name = "广场白猫", species_id = 5 }, 2) == cpp.ErrorCode.ERROR_OK)
    local uid1, uid2 = sess.user_id, sess2.user_id
    assert(G.State.defense_snapshots[uid1] and G.State.defense_snapshots[uid2])

    -- 拉取 PvP 对手列表（应包含真人 uid2 + 机器人补足至 6 个）
    local t_name, t_fields = handler.C2S_PvpTargetList(sess, { refresh = false })
    assert(t_name == "S2C_PvpTargetList")
    local t_pb = verify_proto(t_name, t_fields)
    assert(#t_pb.targets == 6)
    local has_real, has_bot = false, false
    local bot_seed_pick = 0
    for _, t in ipairs(t_pb.targets) do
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
    assert(handler.C2S_PvpChallenge(sess, { target_uid = 0, bot_seed = bot_seed_pick, revenge_record_id = 0 }, 1) == cpp.ErrorCode.ERROR_OK)
    assert(sent_packets[#sent_packets].name == "S2C_PvpChallenge")

    -- 让 uid2 变弱，确保 uid1 打赢 uid2 并生成可复仇战报
    G.State.defense_snapshots[uid2].base_hp_max = 10
    G.State.defense_snapshots[uid2].base_str = 1
    for _ = 1, 3 do
        PlayerFighter.update(uid1, { stamina = 100, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
        assert(handler.C2S_PvpChallenge(sess, { target_uid = uid2, bot_seed = 0, revenge_record_id = 0 }, 1) == cpp.ErrorCode.ERROR_OK)
        assert(sent_packets[#sent_packets].name == "S2C_PvpChallenge")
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
    assert(handler.C2S_PvpChallenge(sess2, { target_uid = uid1, bot_seed = 0, revenge_record_id = rev_rec.record_id }, 2) == cpp.ErrorCode.ERROR_OK)
    local rev_res = sent_packets[#sent_packets]
    assert(rev_res.name == "S2C_PvpChallenge" and rev_res.data.replay.battle_type == 3)
    if not rev_res.data.reward.stamina_refilled then
        assert(rev_res.data.profile.stamina == 45)
    end

    -- 同一条战报禁止重复复仇 -> S2C_Error 206
    PlayerFighter.update(uid2, { stamina = 50, stamina_updated_at = fake_now, pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0 })
    assert(handler.C2S_PvpChallenge(sess2, { target_uid = uid1, bot_seed = 0, revenge_record_id = rev_rec.record_id }, 2) == cpp.ErrorCode.ERROR_OK)
    local dup_err = sent_packets[#sent_packets]
    assert(dup_err.name == "S2C_Error" and dup_err.data.code == cpp.ErrorCode.ERROR_REVENGE_UNAVAILABLE)
end
