local quest = require("gamesvr.quest")
local behavior = require("gamesvr.player_behavior")
local items = require("gamesvr.player_items")
local handler = require("gamesvr.handler")
local events = require("gamesvr.events")
local Event = require("common.event")
local save = require("common.autosave")
local async = require("common.async")
local cfg = require("config.brawl_cfg")
local E = cpp.ErrorCode

local uid = 9007199254740993
local veteran_uid = uid + 1

-- 2026-12-27 是周日，2026-12-28 05:00 是周一每周重置线。
local function ts(day, hour)
    return os.time({ year = 2026, month = 12, day = day, hour = hour, min = 0, sec = 0 })
end

local now = ts(27, 23)
cpp.now_sec = function() return now end

local quest_writes = {}
local pending_saves = {}
cpp.db_save_record = function(tbl, key, fields, done)
    if tbl == "d_user_quest" then
        quest_writes[#quest_writes + 1] = {
            uid = key.user_id, quest_id = key.quest_id, fields = fields, done = done,
        }
    end
    pending_saves[#pending_saves + 1] = done
    return true
end
cpp.db_upsert_defense_snapshot = function(_, cb) cb(true, 1, 0); return true end
cpp.db_rank_upsert_entry = function(_, cb) cb(true, 1, 0); return true end
cpp.db_rank_insert_pvp_win = function(_, cb) cb(true, 1, 0); return true end

local function drain_saves()
    local batch = pending_saves
    pending_saves = {}
    for _, done in ipairs(batch) do done(true, 1) end
end

local PlayerBase = require("gamesvr.player_base")

local function make_player(id, opts)
    opts = opts or {}
    local base_row = {
        user_id = id, server_id = 1, account = "acc_" .. tostring(id),
        level = opts.level or 1, name = "团团", species_id = 7, combat_power = 200,
    }
    if not PlayerBase.exists(id) then
        PlayerBase.register(base_row)
    end
    local p = {
        user_id = id,
        conn_id = id == uid and 1 or 2,
        resident = G.State.residents[id],
        modules = {
            base = { record = { row = base_row } },
            fighter = { record = { row = {
                user_id = id, pve_max_cleared = opts.pve_max_cleared or 0,
                base_hp_max = 100, base_str = 10, base_agi = 10, base_spd = 10,
            } } },
            arsenal = { weapons = { 1001 }, weapon_set = { [1001] = true }, skills = {}, skill_set = {} },
            items = {},
            behavior = {},
            quest = {},
        },
    }
    cpp.db_load_items = function(_, cb) cb(true, opts.items or {}, 0); return true end
    cpp.db_load_behaviors = function(_, cb) cb(true, opts.behaviors or {}, 0); return true end
    cpp.db_load_quests = function(_, cb) cb(true, opts.quests or {}, 0); return true end
    assert(async.run(nil, function()
        assert(items.on_player_load(p, p.modules.items))
        assert(behavior.on_player_load(p, p.modules.behavior))
        assert(quest.on_player_load(p, p.modules.quest))
    end))
    G.State.players[id] = p
    return p
end

local function find_quest(list, qid)
    for _, q in ipairs(list) do
        if q.quest_id == qid then return q end
    end
    return nil
end

-- 1. 未登录与非法参数拦截
assert(handler.C2S_QuestList({}) == E.ERROR_NOT_LOGGED_IN)
assert(handler.C2S_ClaimQuest({}, { quest_id = 1001 }) == E.ERROR_NOT_LOGGED_IN)
assert(handler.C2S_ClaimAllQuests({}, { category = 0 }) == E.ERROR_NOT_LOGGED_IN)

local p = make_player(uid)
local sess = { user_id = uid }

assert(handler.C2S_ClaimQuest(sess, { quest_id = 99999 }) == E.ERROR_QUEST_NOT_FOUND)
assert(handler.C2S_ClaimQuest(sess, { quest_id = 1001 }) == E.ERROR_QUEST_NOT_REACHED)
assert(handler.C2S_ClaimAllQuests(sess, { category = 9 }) == E.ERROR_INVALID_ARGUMENT)
assert(handler.C2S_ClaimAllQuests(sess, { category = 0 }) == E.ERROR_QUEST_NONE_CLAIMABLE)

-- 2. 登录事件自动点亮每日打卡(1001)，单条领奖并防重领
Event.emit(events.PLAYER_LOGIN, uid, true, now)
local msg, list_res = handler.C2S_QuestList(sess)
assert(msg == "S2C_QuestList" and list_res.claimable_count == 1 and list_res.daily_claimable == 1)
local q1001 = find_quest(list_res.quests, 1001)
assert(q1001 and q1001.reached and not q1001.claimed and q1001.progress == 1 and q1001.target == 1)

local cmsg, cres = handler.C2S_ClaimQuest(sess, { quest_id = 1001 })
assert(cmsg == "S2C_ClaimQuest" and cres.quest.claimed and cres.claimable_count == 0)
assert(items.get(uid, cfg.ItemID.GOLD) == 30 and items.get(uid, cfg.ItemID.BANANA) == 2)
assert(handler.C2S_ClaimQuest(sess, { quest_id = 1001 }) == E.ERROR_QUEST_ALREADY_CLAIMED)

-- 刷盘验证 d_user_quest 写入完整字段
assert(save.flush_owner(p))
drain_saves()
assert(#quest_writes == 1 and quest_writes[1].quest_id == 1001 and quest_writes[1].fields.claimed_at == now)

-- 3. 踢馆 3 场 + 乐斗 3 胜：验证同规则多档任务(1002/1003)、周常(2003)与成就(3001/3002)
for st = 1, 3 do
    Event.emit(events.PVE_SETTLED, uid, st, 100 + st, true, st == 1, now)
end
for i = 1, 3 do
    Event.emit(events.PVP_SETTLED, uid, 8800 + i, 200 + i, true, false, now)
end

local _, list2 = handler.C2S_QuestList(sess)
-- 可领：每日 1002, 1003, 1004 (3项)；每周 2003 (1项)；成就 3001, 3002, 3008 (3项)；主线仅已解锁的 4001 (1项)
assert(list2.daily_claimable == 3, "daily=" .. list2.daily_claimable)
assert(list2.weekly_claimable == 1, "weekly=" .. list2.weekly_claimable)
assert(list2.achievement_claimable == 3, "ach=" .. list2.achievement_claimable)
assert(list2.main_claimable == 1, "main=" .. list2.main_claimable)
assert(list2.claimable_count == 8)
-- 主线串联锁定校验：未领 4001 前，即使已通第 3 关也禁止跳领 4002
assert(find_quest(list2.quests, 4001).unlocked and find_quest(list2.quests, 4001).jump_type == "pve")
assert(not find_quest(list2.quests, 4002).unlocked)
assert(handler.C2S_ClaimQuest(sess, { quest_id = 4002 }) == E.ERROR_QUEST_LOCKED)
-- 领取 4001 后，4002 立刻解锁且已达标
local mmsg, mres = handler.C2S_ClaimQuest(sess, { quest_id = 4001 })
assert(mmsg == "S2C_ClaimQuest" and mres.quest.claimed)
local _, list_after_m1 = handler.C2S_QuestList(sess)
assert(find_quest(list_after_m1.quests, 4002).unlocked and find_quest(list_after_m1.quests, 4002).reached)
assert(not find_quest(list_after_m1.quests, 4003).unlocked)
-- 主线分类一键领取按顺序级联领取 4002 -> 4003，随后 4004 解锁但未达标
local amain, amain_res = handler.C2S_ClaimAllQuests(sess, { category = 4 })
assert(amain == "S2C_ClaimAllQuests" and #amain_res.claimed_quest_ids == 2)
assert(amain_res.claimed_quest_ids[1] == 4002 and amain_res.claimed_quest_ids[2] == 4003)
assert(amain_res.main_claimable == 0)
assert(find_quest(amain_res.quests, 4004).unlocked and not find_quest(amain_res.quests, 4004).reached)

-- 4. 排行榜领奖互斥锁校验
G.State.gold_claims[uid] = { uid = uid, release_waiters = {} }
assert(handler.C2S_ClaimQuest(sess, { quest_id = 1002 }) == E.ERROR_PLAYER_BUSY)
assert(handler.C2S_ClaimAllQuests(sess, { category = 1 }) == E.ERROR_PLAYER_BUSY)
G.State.gold_claims[uid] = nil

-- 5. 按分类一键领取（先领每日 3 项，再领每周 + 成就）
local gold_before = items.get(uid, cfg.ItemID.GOLD)
local amsg, ares = handler.C2S_ClaimAllQuests(sess, { category = 1 })
assert(amsg == "S2C_ClaimAllQuests" and #ares.claimed_quest_ids == 3)
assert(ares.daily_claimable == 0 and ares.weekly_claimable == 1 and ares.achievement_claimable == 3)
-- 1002(+30) + 1003(+60) + 1004(+60) = +150 金币
assert(items.get(uid, cfg.ItemID.GOLD) == gold_before + 150)

-- 一键领取剩余全部（category=0 -> 2003 + 3001 + 3002 + 3008）
local amsg2, ares2 = handler.C2S_ClaimAllQuests(sess, { category = 0 })
assert(amsg2 == "S2C_ClaimAllQuests" and #ares2.claimed_quest_ids == 4 and ares2.claimable_count == 0)
assert(handler.C2S_ClaimAllQuests(sess, { category = 0 }) == E.ERROR_QUEST_NONE_CLAIMABLE)

-- 6. 热更不丢领奖记录
assert(G.reload("*"))
local _, list_reload = handler.C2S_QuestList(sess)
assert(list_reload.claimable_count == 0 and find_quest(list_reload.quests, 3001).claimed)

-- 7. 跨日重置（12-28 00:00）：每日任务重置可再领，周常(周一05:00前)与成就仍保持已领
now = ts(28, 0)
Event.emit(events.PLAYER_LOGIN, uid, false, now)
local _, list_day2 = handler.C2S_QuestList(sess)
assert(find_quest(list_day2.quests, 1001).reached and not find_quest(list_day2.quests, 1001).claimed)
assert(find_quest(list_day2.quests, 2003).claimed)
assert(find_quest(list_day2.quests, 3001).claimed)
local _, c_day2 = handler.C2S_ClaimQuest(sess, { quest_id = 1001 })
assert(c_day2.quest.claimed)

-- 8. 跨周重置（12-28 05:00 周一五点）：周常 2003 重置可再领，永久成就 3001 终身不可再领
now = ts(28, 5)
local _, list_week2 = handler.C2S_QuestList(sess)
assert(not find_quest(list_week2.quests, 2003).claimed and find_quest(list_week2.quests, 2003).progress == 0)
assert(find_quest(list_week2.quests, 3001).claimed)
assert(handler.C2S_ClaimQuest(sess, { quest_id = 3001 }) == E.ERROR_QUEST_ALREADY_CLAIMED)

-- 9. 老角色保底进度补齐（无历史 behavior 记录，仅凭 Lv.6 与通关 3 关即可直接领成就与主线）
local _vp = make_player(veteran_uid, { level = 6, pve_max_cleared = 3, items = { [cfg.ItemID.BANANA] = 99997 } })
local vsess = { user_id = veteran_uid }
local _, vlist = handler.C2S_QuestList(vsess)
-- 3001(stage1), 3002(stage3), 3005(lv3), 3006(lv6) 全部可领；主线当前解锁第 1 章 4001 且已达标
assert(vlist.achievement_claimable == 4, "veteran ach=" .. vlist.achievement_claimable)
assert(vlist.main_claimable == 1 and find_quest(vlist.quests, 4001).progress == 3)

-- 10. 物品上限保护：香蕉上限 99999，当前已有 99997（仅剩 2 个空间）；
-- 3001/3002/3005 仅发金币+星星徽章（可领），3006 发 15 香蕉（超上限），一键领应成功发放前 3 个并保留 3006 待领！
local _, vclaim = handler.C2S_ClaimAllQuests(vsess, { category = 3 })
assert(#vclaim.claimed_quest_ids == 3 and vclaim.achievement_claimable == 1)
assert(not find_quest(vclaim.quests, 3006).claimed)
-- 单领 3006 返回 ERROR_QUEST_ITEM_LIMIT 且不误标已领
assert(handler.C2S_ClaimQuest(vsess, { quest_id = 3006 }) == E.ERROR_QUEST_ITEM_LIMIT)
local _, vlist2 = handler.C2S_QuestList(vsess)
assert(not find_quest(vlist2.quests, 3006).claimed and vlist2.achievement_claimable == 1)
