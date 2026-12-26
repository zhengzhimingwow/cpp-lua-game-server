-- 覆盖 docs/RANK_DESIGN.md 第 5 节验收清单全部核心场景（无数据库单机快速回归）。
local rank = require("gamesvr.rank")
local mail = require("gamesvr.mail")
local handler = require("gamesvr.handler")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerBase = require("gamesvr.player_base")
local PlayerItems = require("gamesvr.player_items")
local autosave = require("common.autosave")
local RankScoreType = enums.RankScoreType
local RankPeriodStatus = enums.RankPeriodStatus

local pushed_notifies = {}
cpp.send_proto = function(conn_id, name, fields)
    if name == "S2C_MailNotify" then
        pushed_notifies[#pushed_notifies + 1] = { conn_id = conn_id, data = fields }
    end
    return true
end

local function local_ts(year, month, day, hour, min, sec)
    return os.time({
        year = year, month = month, day = day,
        hour = hour or 0, min = min or 0, sec = sec or 0,
    })
end

local OPEN_TS = local_ts(2026, 12, 20, 0, 0, 0) -- 2026-12-20 00:00 (周日)
local now = OPEN_TS + 36000 -- 开服第 1 天 10:00
cpp.now_sec = function() return now end

-- 构造独立测试配置（含同类重叠多期：战力榜第 1 期 1~7 天、第 2 期 5~14 天）
local function build_test_config()
    local raw = cpp.config_tables()
    raw.s_server_config = {
        { server_id = 0, open_at = OPEN_TS },
        { server_id = 1, open_at = OPEN_TS },
        { server_id = 2, open_at = OPEN_TS },
    }
    raw.s_rank_period = {
        { board_id = 1, period_id = 1, start_day = 1, end_day = 7,  start_at = 0, end_at = 0, min_score = 0, reward_tier_id = 0 },
        { board_id = 1, period_id = 2, start_day = 5, end_day = 14, start_at = 0, end_at = 0, min_score = 0, reward_tier_id = 0 },
        { board_id = 2, period_id = 1, start_day = 1, end_day = 3,  start_at = 0, end_at = 0, min_score = 0, reward_tier_id = 0 },
        { board_id = 3, period_id = 1, start_day = 1, end_day = 5,  start_at = 0, end_at = 0, min_score = 0, reward_tier_id = 0 },
    }
    return raw
end

assert(OnConfigReload(build_test_config()))
cpp.rank_clear()
G.State.rank = nil
G.State.mail = nil
rank.on_init()
mail.on_init()

local function make_resident(uid, sid, name, level, power)
    if not PlayerBase.exists(uid) then
        PlayerBase.register({
            user_id = uid, server_id = sid, account = "acc_" .. uid, name = name,
            species_id = 7, level = level or 1, exp = 0,
            combat_power = power or 0, power_ver = 1,
            create_time = OPEN_TS, last_login_time = 0, last_logout_time = 0, updated_at = OPEN_TS,
        })
    end
end

local function make_online(uid, sid, name, init_gold)
    make_resident(uid, sid, name, 5, 1000)
    local p = {
        user_id = uid, conn_id = uid, resident = G.State.residents[uid],
        modules = {
            items = { records = {} },
            behavior = { now = now, records = {} },
            mail = { mails = {} },
        },
    }
    if init_gold and init_gold > 0 then
        local rec = assert(autosave.track("d_user_item", {
            user_id = uid, item_id = 1, quantity = init_gold,
        }, p))
        p.modules.items.records[1] = rec
    end
    G.State.players[uid] = p
    return { user_id = uid }
end

-- ==================== 1. 排序、高 UID 先到、同秒先后、降战力保纪录 ====================
local s_qing = make_online(9002, 1, "阿青", 100)
local s_cheng = make_online(1001, 1, "小橙", 100)
local s_other_srv = make_online(5001, 2, "二服路人", 100)

-- 同秒阿青(高 UID)先到 1200，小橙随后到 1200
assert(rank.submit_history(1, RankScoreType.POWER, 9002, 1200, now))
assert(rank.submit_history(1, RankScoreType.POWER, 1001, 1200, now))
-- 二服高分不影响一服
assert(rank.submit_history(2, RankScoreType.POWER, 5001, 9999, now))

local _, res = handler.C2S_RankList(s_qing, { board_id = 1, period_id = 1, settled_view = false, page = 1, board_ver = 0 })
assert(#res.entries == 2 and res.entries[1].user_id == 9002 and res.entries[2].user_id == 1001)
assert(res.my_status.ranked and res.my_status.rank_no == 1 and res.my_status.score == 1200)
local first_at = res.entries[1].reached_at
local ver1 = res.board_ver

-- 1200 -> 1100 -> 1200 不写榜、不换时间、不增版本
now = now + 120
assert(not rank.submit_history(1, RankScoreType.POWER, 9002, 1100, now))
now = now + 60
assert(not rank.submit_history(1, RankScoreType.POWER, 9002, 1200, now))
local _, res2 = handler.C2S_RankList(s_qing, { board_id = 1, period_id = 1, settled_view = false, page = 1, board_ver = 0 })
assert(res2.board_ver == ver1 and res2.entries[1].user_id == 9002 and res2.entries[1].reached_at == first_at)

-- 小橙升到 1201 反超；阿青随后也到 1201，小橙仍保持第 1
now = now + 60
assert(rank.submit_history(1, RankScoreType.POWER, 1001, 1201, now))
local cheng_at = now
now = now + 60
assert(rank.submit_history(1, RankScoreType.POWER, 9002, 1201, now))
local _, res3 = handler.C2S_RankList(s_qing, { board_id = 1, period_id = 1, settled_view = false, page = 1, board_ver = 0 })
assert(res3.entries[1].user_id == 1001 and res3.entries[1].reached_at == cheng_at)
assert(res3.entries[2].user_id == 9002 and res3.my_status.rank_no == 2)

-- ==================== 2. 边界同分（3/4, 10/11, 50/51, 100/101）与第 101 名查询 ====================
-- 构造 105 名额外玩家使一服战力榜超过 100 人，并在名次边界制造精确同分
local boundary_uids = {}
for i = 3, 105 do
    local uid = 20000 + i
    make_resident(uid, 1, "斗士" .. i, 5, 1000)
    -- 刻意让 3/4, 10/11, 50/51, 100/101 同分，验证先到者拿更高档
    local score
    if i == 3 or i == 4 then score = 1150
    elseif i == 10 or i == 11 then score = 1100
    elseif i == 50 or i == 51 then score = 1000
    elseif i == 100 or i == 101 then score = 700
    elseif i < 10 then score = 1150 - (i - 3)
    elseif i < 50 then score = 1100 - (i - 10)
    elseif i < 100 then score = 1000 - (i - 50)
    else score = 699 - (i - 101) end
    now = now + 1
    assert(rank.submit_history(1, RankScoreType.POWER, uid, score, now))
    boundary_uids[i] = uid
end
-- 未达门槛（< 600）的玩家：查榜显示未上榜
local s_low = make_online(30001, 1, "小萌新", 0)
assert(rank.submit_history(1, RankScoreType.POWER, 30001, 550, now + 1))
local _, res_low = handler.C2S_RankList(s_low, { board_id = 1, period_id = 1, settled_view = false, page = 1, board_ver = 0 })
assert(not res_low.my_status.ranked and res_low.my_status.rank_no == 0 and res_low.my_status.score == 550)
assert(res_low.total_entries == 100) -- 前 100 名展示封顶

-- 第 101 名仍可看到准确名次 101，预计金币 0
local s_101 = make_online(boundary_uids[101], 1, "边界101", 0)
local _, res_101 = handler.C2S_RankList(s_101, { board_id = 1, period_id = 1, settled_view = false, page = 5, board_ver = res_low.board_ver })
assert(res_101.page == 5 and #res_101.entries == 20 and res_101.entries[20].rank_no == 100)
assert(res_101.my_status.ranked and res_101.my_status.rank_no == 101 and res_101.my_status.reward_gold == 0)

-- 实时榜版本变化时，带旧 board_ver 翻页自动回到第 1 页
assert(rank.submit_history(1, RankScoreType.POWER, 1001, 1300, now + 2))
local _, res_stale = handler.C2S_RankList(s_101, { board_id = 1, period_id = 1, settled_view = false, page = 5, board_ver = res_low.board_ver })
assert(res_stale.page == 1 and res_stale.board_ver > res_low.board_ver)

-- ==================== 3. 乐斗周榜有效首胜规则与跨周清零 ====================
local day1 = local_ts(2026, 12, 20, 12, 0, 0) -- 周日
now = day1
-- 战败、复仇、机器人(0)、自己、跨服均不计分
assert(rank.record_pvp_win(9002, 1001, false, false, now) == 0)
assert(rank.record_pvp_win(9002, 1001, true,  true,  now) == 0)
assert(rank.record_pvp_win(9002, 0,    true,  false, now) == 0)
assert(rank.record_pvp_win(9002, 9002, true,  false, now) == 0)
assert(rank.record_pvp_win(9002, 5001, true,  false, now) == 0)
-- 同日连赢同一对手 2 次只计 1 分，赢不同对手再 +1
assert(rank.record_pvp_win(9002, 1001, true, false, now) == 1)
assert(rank.record_pvp_win(9002, 1001, true, false, now + 10) == 0)
assert(rank.record_pvp_win(9002, boundary_uids[3], true, false, now + 20) == 1)
-- 周日 23:59:59 计入上周
now = local_ts(2026, 12, 20, 23, 59, 59)
assert(rank.record_pvp_win(1001, 9002, true, false, now) == 1)

local _, pvp_w1 = handler.C2S_RankList(s_qing, { board_id = 4, period_id = 0, settled_view = false, page = 1, board_ver = 0 })
assert(pvp_w1.period_id == 20261214)
assert(#pvp_w1.entries == 2 and pvp_w1.entries[1].user_id == 9002 and pvp_w1.entries[1].score == 2)
assert(pvp_w1.entries[2].user_id == 1001 and pvp_w1.entries[2].score == 1)

-- 周一 00:00:00 跨周结算上周，新周从 0 开始，且次日再赢同一对手记新周 1 分
now = local_ts(2026, 12, 21, 0, 0, 0)
assert(rank.record_pvp_win(9002, 1001, true, false, now) == 1)
-- 上周（20261214）已结算：阿青 1500 金币，小橙 1000 金币
local _, pvp_w1_settled = handler.C2S_RankList(s_qing, { board_id = 4, period_id = 20261214, settled_view = true, page = 1, board_ver = 0 })
assert(pvp_w1_settled.status == RankPeriodStatus.SETTLED and #pvp_w1_settled.entries == 2)
assert(pvp_w1_settled.entries[1].user_id == 9002 and pvp_w1_settled.entries[1].gold == 1500)
assert(pvp_w1_settled.entries[2].user_id == 1001 and pvp_w1_settled.entries[2].gold == 1000)
-- 新周（20261221）从 0 累计，阿青当前 1 分
local _, pvp_w2 = handler.C2S_RankList(s_qing, { board_id = 4, period_id = 20261221, settled_view = false, page = 1, board_ver = 0 })
assert(pvp_w2.status == RankPeriodStatus.ACTIVE and #pvp_w2.entries == 1 and pvp_w2.entries[1].score == 1)

-- ==================== 4. 空榜结算 & 截止后达标不得补入 ====================
-- 等级榜（第 1 期开服第 1~3 天结束）无人达到 Lv.2，跨过第 3 天结束触发空榜结算
now = local_ts(2026, 12, 23, 0, 0, 5)
rank.check_due_settlements(1, now)
local _, lv_empty = handler.C2S_RankList(s_qing, { board_id = 2, period_id = 1, settled_view = true, page = 1, board_ver = 0 })
assert(lv_empty.status == RankPeriodStatus.SETTLED and #lv_empty.entries == 0)
-- 截止后突破 Lv.5，只影响实时常驻榜，不得补入已结算的空榜第 1 期
assert(rank.submit_history(1, RankScoreType.LEVEL, 9002, 5, now + 10))
local _, lv_empty_after = handler.C2S_RankList(s_qing, { board_id = 2, period_id = 1, settled_view = true, page = 1, board_ver = 0 })
assert(#lv_empty_after.entries == 0)
local _, lv_live = handler.C2S_RankList(s_qing, { board_id = 2, period_id = 1, settled_view = false, page = 1, board_ver = 0 })
assert(#lv_live.entries == 1 and lv_live.entries[1].score == 5)

-- ==================== 5. 同类多期重叠结算 & 边界发奖 & 分别领奖不重复 ====================
-- 推进到第 8 天 00:00（战力榜第 1 期截止，第 2 期仍在进行中！）
now = local_ts(2026, 12, 27, 0, 0, 0)
rank.check_due_settlements(1, now)

local _, p1_settled = handler.C2S_RankList(s_cheng, { board_id = 1, period_id = 1, settled_view = true, page = 1, board_ver = 0 })
assert(p1_settled.status == RankPeriodStatus.SETTLED and p1_settled.total_entries == 100)
assert(p1_settled.entries[1].user_id == 1001 and p1_settled.entries[1].gold == 3000)
assert(p1_settled.entries[2].user_id == 9002 and p1_settled.entries[2].gold == 2000)
-- 核对边界同分档位：第 3 名 1500 vs 第 4 名 1000；第 10 名 1000 vs 第 11 名 500
assert(p1_settled.entries[3].gold == 1500 and p1_settled.entries[4].gold == 1000)
assert(p1_settled.entries[10].gold == 1000 and p1_settled.entries[11].gold == 500)
local _, p1_page3 = handler.C2S_RankList(s_cheng, { board_id = 1, period_id = 1, settled_view = true, page = 3, board_ver = 0 })
assert(p1_page3.entries[10].rank_no == 50 and p1_page3.entries[10].gold == 500)
assert(p1_page3.entries[11].rank_no == 51 and p1_page3.entries[11].gold == 200)
-- 第 101 名不在第 1 期获奖名单中，且未收到任何奖励邮件
local _, p1_101 = handler.C2S_RankList(s_101, { board_id = 1, period_id = 1, settled_view = true, page = 5, board_ver = 0 })
assert(not p1_101.my_status.ranked and p1_101.my_status.reward_gold == 0)
local _, m101 = handler.C2S_MailList(s_101)
assert(#m101.mails == 0 and m101.red_count == 0)

-- 第 8 天阿青突破 1500 反超小橙：仅影响第 2 期，第 1 期固定快照纹丝不动！
assert(rank.submit_history(1, RankScoreType.POWER, 9002, 1500, now + 60))
local _, p1_frozen = handler.C2S_RankList(s_qing, { board_id = 1, period_id = 1, settled_view = true, page = 1, board_ver = 0 })
assert(p1_frozen.entries[1].user_id == 1001 and p1_frozen.entries[2].user_id == 9002 and p1_frozen.entries[2].score == 1201)

-- 推进到第 15 天 00:00，战力榜第 2 期截止：阿青拿第 1 名 3000，小橙拿第 2 名 2000
now = local_ts(2027, 1, 3, 0, 0, 0)
rank.check_due_settlements(1, now)
local _, p2_settled = handler.C2S_RankList(s_qing, { board_id = 1, period_id = 2, settled_view = true, page = 1, board_ver = 0 })
assert(p2_settled.status == RankPeriodStatus.SETTLED and p2_settled.entries[1].user_id == 9002 and p2_settled.entries[1].gold == 3000)
assert(p2_settled.entries[2].user_id == 1001 and p2_settled.entries[2].gold == 2000)

-- 热更 gamesvr.rank 与 gamesvr.mail 保留全部已结算榜、内存索引与未领邮件！
assert(G.reload({"gamesvr.mail", "gamesvr.rank"}))
assert(#pushed_notifies >= 4)

-- 核对阿青邮箱：4 封排行榜奖励邮件（战力1期2000 + 战力2期3000 + 乐斗周1 1500 + 乐斗周2 1500 = 8000）
local _, q_mails = handler.C2S_MailList(s_qing)
assert(#q_mails.mails == 4 and q_mails.claimable_count == 4 and q_mails.red_count == 4)

-- 幂等重发同一期排行榜邮件绝不重复入箱
local ok_dup, sent_dup = mail.send_rank_rewards(1, { board_id = 1, period_id = 1, board_name = "战力榜" },
    { { user_id = 9002, rank_no = 2, gold = 2000 } }, now)
assert(ok_dup and sent_dup == 0)
local _, q_mails_after_dup = handler.C2S_MailList(s_qing)
assert(#q_mails_after_dup.mails == 4)

-- 已读标记与未领附件防删除校验
local first_mid = q_mails.mails[1].mail_id
local r_name, r_res = handler.C2S_MailRead(s_qing, { mail_id = first_mid })
assert(r_name == "S2C_MailRead" and r_res.red_count == 4) -- 仍有未领附件，红点保持 4
assert(handler.C2S_MailDelete(s_qing, { mail_id = first_mid }) == cpp.ErrorCode.ERROR_MAIL_HAS_ATTACHMENT)

-- 单封领取 + 防重复领 + 一键领取剩余 3 封 + 一键清理已读已领
local gold_before = PlayerItems.get(9002, 1)
local first_gold = q_mails.mails[1].attachments[1].quantity
local c_name, c_res = handler.C2S_MailClaim(s_qing, { mail_id = first_mid }, 9002)
assert(c_name == "S2C_MailClaim" and c_res.granted[1].quantity == first_gold and c_res.red_count == 3)
assert(handler.C2S_MailClaim(s_qing, { mail_id = first_mid }, 9002) == cpp.ErrorCode.ERROR_MAIL_ALREADY_CLAIMED)

local all_name, all_res = handler.C2S_MailClaimAll(s_qing, {}, 9002)
assert(all_name == "S2C_MailClaimAll" and #all_res.claimed_mail_ids == 3 and not all_res.partial_limit and all_res.red_count == 0)
assert(PlayerItems.get(9002, 1) == gold_before + 8000)
assert(handler.C2S_MailClaimAll(s_qing, {}, 9002) == cpp.ErrorCode.ERROR_MAIL_NONE_CLAIMABLE)

local d_name, d_res = handler.C2S_MailDelete(s_qing, { mail_id = 0 })
assert(d_name == "S2C_MailDelete" and #d_res.deleted_mail_ids == 4 and d_res.red_count == 0)
local _, q_empty = handler.C2S_MailList(s_qing)
assert(#q_empty.mails == 0)

-- 余额溢出时拒绝领取并保留待领邮件，消耗出空间后可一键领取
local overflow_rec = G.State.players[1001].modules.items.records[1]
autosave.update(overflow_rec, { quantity = cfg.ITEMS[1].max_count - 10 })
local _, c_mails = handler.C2S_MailList(s_cheng)
assert(#c_mails.mails >= 2)
assert(handler.C2S_MailClaim(s_cheng, { mail_id = c_mails.mails[1].mail_id }, 1001) == cpp.ErrorCode.ERROR_MAIL_ITEM_LIMIT)
assert(handler.C2S_MailClaimAll(s_cheng, {}, 1001) == cpp.ErrorCode.ERROR_MAIL_ITEM_LIMIT)
autosave.update(overflow_rec, { quantity = 500 })
local ca_name, ca_res = handler.C2S_MailClaimAll(s_cheng, {}, 1001)
assert(ca_name == "S2C_MailClaimAll" and #ca_res.claimed_mail_ids == #c_mails.mails and ca_res.red_count == 0)
assert(PlayerItems.get(1001, 1) == 500 + 3000 + 2000 + 1000) -- 战力1期(3000) + 战力2期(2000) + 乐斗周1(1000)

-- ==================== 6. 配置校验拒绝非法档位与篡改已发布期次 ====================
local function reject_cfg(msg, mutate)
    local cand = build_test_config()
    mutate(cand)
    local ok, err = pcall(OnConfigReload, cand)
    assert(not ok and tostring(err):find(msg, 1, true), "expected " .. msg .. ", got " .. tostring(err))
end
reject_cfg("non-contiguous", function(r) r.s_rank_reward_tier[4].rank_from = 5 end)
reject_cfg("cover ranks 1..100", function(r) r.s_rank_reward_tier[6].rank_to = 99 end)
reject_cfg("cannot change score_type", function(r) r.s_rank_board[1].score_type = 2 end)
reject_cfg("cannot mutate end_day", function(r) r.s_rank_period[1].end_day = 9 end)
reject_cfg("cannot remove published period", function(r) table.remove(r.s_rank_period, 1) end)
-- 允许为已发布榜单追加全新期号（第 3 期）！
local add_p3 = build_test_config()
table.insert(add_p3.s_rank_period, {
    board_id = 1, period_id = 3, start_day = 15, end_day = 21, start_at = 0, end_at = 0, min_score = 0, reward_tier_id = 0,
})
assert(OnConfigReload(add_p3))

-- 清理玩家对象，避免影响后续停服
for _, uid in ipairs({9002, 1001, 5001, 30001, boundary_uids[101]}) do
    G.State.players[uid] = nil
end
G.State.autosave.records, G.State.autosave.groups, G.State.autosave.dirty = {}, {}, {}
