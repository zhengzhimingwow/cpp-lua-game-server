-- 每日任务、每周任务与成长成就系统。
-- 进度完全复用 gamesvr.player_behavior，领奖记录按 (user_id, quest_id) 延迟快照落库 d_user_quest。
local async = require("common.async")
local autosave = require("common.autosave")
local players = require("common.player_modules")
local period = require("common.period")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerItems = require("gamesvr.player_items")
local PlayerBehavior = require("gamesvr.player_behavior")

local PlayerModule = enums.PlayerModule
local ItemReason = enums.ItemReason
local ResetType = enums.ResetType
local BehaviorMode = enums.BehaviorMode
local QuestCategory = enums.QuestCategory

local M = {}

local function track(p, row)
    local record, why = autosave.track("d_user_quest", row, p)
    if record then p.modules[PlayerModule.QUEST].records[row.quest_id] = record end
    return record, why
end

function M.on_player_load(p, data, timeout_ms)
    data.records, data.now = {}, cpp.now_sec()
    local ok, rows, errno = async.await(function(done)
        return cpp.db_load_quests(p.user_id, done)
    end, timeout_ms)
    if not ok then return false, rows or "db_error", errno end
    if type(rows) ~= "table" then return false, "invalid_quests" end
    for _, row in ipairs(rows) do
        if type(row) ~= "table" or row.user_id ~= p.user_id or
            math.type(row.quest_id) ~= "integer" or row.quest_id <= 0 or
            math.type(row.period_id) ~= "integer" or row.period_id < 0 or
            math.type(row.reset_at) ~= "integer" or row.reset_at < 0 or
            (row.period_id == 0) ~= (row.reset_at == 0) or
            math.type(row.claimed_at) ~= "integer" or row.claimed_at <= 0 then
            return false, "invalid_quests"
        end
        local record, why = track(p, row)
        if not record then return false, why end
    end
    return true
end

local function clone_rewards(rewards)
    local out = {}
    for i, r in ipairs(rewards) do
        out[i] = { item_id = r.item_id, quantity = r.quantity, name = r.name }
    end
    return out
end

-- 老角色若在任务/行为规则上线前已经升级或通关，对永久 MAX 成就自动按当前最高档案保底补齐进度。
local function baseline_progress(uid, rule)
    if rule.reset_type ~= ResetType.PERMANENT or rule.mode ~= BehaviorMode.MAX then
        return 0
    end
    if rule.type_id == cfg.BehaviorType.LEVEL and rule.value_field == "level" then
        return PlayerBase.get(uid, "level") or 0
    end
    if rule.type_id == cfg.BehaviorType.PVE and rule.value_field == "stage_id" then
        return PlayerFighter.get(uid, "pve_max_cleared") or 0
    end
    return 0
end

local function player_server_id(uid, p)
    return PlayerBase.get(uid, "server_id") or (p.resident and p.resident.base and p.resident.base.server_id) or 0
end

local function check_claimed(q_data, q, key, now)
    local rule = cfg.BEHAVIOR_RULES[q.rule_id]
    local record = q_data.records[q.quest_id]
    local row = record and record.row
    if row and row.claimed_at > 0 then
        if rule.reset_type == ResetType.PERMANENT then
            return true, row.claimed_at, record
        elseif key ~= nil and row.period_id == key and (row.reset_at == 0 or row.reset_at > now) then
            return true, row.claimed_at, record
        end
    end
    return false, 0, record
end

local function is_unlocked(q_data, q, now, extra_claimed)
    local prev_id = q.prev_quest_id or 0
    if prev_id <= 0 then return true end
    if extra_claimed and extra_claimed[prev_id] then return true end
    local prev_q = cfg.QUESTS[prev_id]
    if not prev_q then return false end
    local prev_rule = cfg.BEHAVIOR_RULES[prev_q.rule_id]
    local prev_key = period.current(prev_rule, now)
    local prev_claimed = check_claimed(q_data, prev_q, prev_key, now)
    return prev_claimed
end

local function eval_quest(uid, q_data, q, now, extra_claimed)
    local rule = cfg.BEHAVIOR_RULES[q.rule_id]
    local key, reset_at = period.current(rule, now)
    local snap = PlayerBehavior.get(uid, q.rule_id)
    local progress = snap and snap.progress or 0
    local base_val = baseline_progress(uid, rule)
    if base_val > progress then progress = base_val end

    local claimed, claimed_at, record = check_claimed(q_data, q, key, now)
    local unlocked = is_unlocked(q_data, q, now, extra_claimed)
    local reached = (key ~= nil) and (progress >= q.target)
    local entry = {
        quest_id = q.quest_id,
        category = q.category,
        sort_order = q.sort_order,
        title = q.title,
        desc_text = q.desc_text,
        progress = progress,
        target = q.target,
        reached = reached,
        claimed = claimed,
        claimed_at = claimed_at,
        reset_at = reset_at or 0,
        rewards = clone_rewards(q.rewards),
        prev_quest_id = q.prev_quest_id or 0,
        unlocked = unlocked,
        jump_type = q.jump_type or "",
    }
    return entry, key, reset_at or 0, record
end

local function build_list_payload(uid)
    local q_data = players.get(uid, PlayerModule.QUEST)
    if not q_data then return nil, "offline" end
    local now = math.max(q_data.now, cpp.now_sec())
    q_data.now = now

    local quests = {}
    local claimable_count, daily_claimable, weekly_claimable, achievement_claimable, main_claimable = 0, 0, 0, 0, 0
    for i, q in ipairs(cfg.QUEST_LIST) do
        local entry = eval_quest(uid, q_data, q, now)
        quests[i] = entry
        if entry.unlocked and entry.reached and not entry.claimed then
            claimable_count = claimable_count + 1
            if q.category == QuestCategory.DAILY then
                daily_claimable = daily_claimable + 1
            elseif q.category == QuestCategory.WEEKLY then
                weekly_claimable = weekly_claimable + 1
            elseif q.category == QuestCategory.ACHIEVEMENT then
                achievement_claimable = achievement_claimable + 1
            elseif q.category == QuestCategory.MAIN then
                main_claimable = main_claimable + 1
            end
        end
    end
    return {
        quests = quests,
        claimable_count = claimable_count,
        daily_claimable = daily_claimable,
        weekly_claimable = weekly_claimable,
        achievement_claimable = achievement_claimable,
        main_claimable = main_claimable,
        server_time = now,
    }
end

local function mark_claimed(p, q_data, quest_id, period_id, reset_at, now)
    local record = q_data.records[quest_id]
    if not record then
        local why
        record, why = track(p, {
            user_id = p.user_id,
            quest_id = quest_id,
            period_id = 0,
            reset_at = 0,
            claimed_at = 0,
        })
        if not record then return false, why end
    end
    return autosave.update(record, {
        period_id = period_id,
        reset_at = reset_at,
        claimed_at = now,
    })
end

local function map_grant_error(why)
    if why == "limit" then return cpp.ErrorCode.ERROR_QUEST_ITEM_LIMIT end
    if why == "gold_busy" or why == "stopping" or why == "offline" then
        return cpp.ErrorCode.ERROR_PLAYER_BUSY
    end
    return cpp.ErrorCode.ERROR_INTERNAL
end

local function merge_granted(list_a, list_b)
    local totals = {}
    for _, list in ipairs({ list_a, list_b }) do
        for _, item in ipairs(list or {}) do
            totals[item.item_id] = (totals[item.item_id] or 0) + item.quantity
        end
    end
    local ids = {}
    for id in pairs(totals) do ids[#ids + 1] = id end
    table.sort(ids)
    local out = {}
    for i, id in ipairs(ids) do
        out[i] = { item_id = id, quantity = totals[id], name = cfg.ITEMS[id].name }
    end
    return out
end

function M.list(sess)
    if not sess.user_id then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local payload = build_list_payload(sess.user_id)
    if not payload then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    return "S2C_QuestList", payload
end

function M.claim(sess, req)
    if not sess.user_id then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if G.State.stopping then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    local uid = sess.user_id
    local p = players.get(uid)
    if not p then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if PlayerItems.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local quest_id = req and req.quest_id
    if math.type(quest_id) ~= "integer" then return cpp.ErrorCode.ERROR_QUEST_NOT_FOUND end
    local q = cfg.QUESTS[quest_id]
    if not q or q.enabled ~= 1 then return cpp.ErrorCode.ERROR_QUEST_NOT_FOUND end

    local q_data = p.modules[PlayerModule.QUEST]
    local now = math.max(q_data.now, cpp.now_sec())
    q_data.now = now

    local entry, key, reset_at = eval_quest(uid, q_data, q, now)
    if entry.claimed then return cpp.ErrorCode.ERROR_QUEST_ALREADY_CLAIMED end
    if not entry.unlocked then return cpp.ErrorCode.ERROR_QUEST_LOCKED end
    if not entry.reached then return cpp.ErrorCode.ERROR_QUEST_NOT_REACHED end

    local ok, granted = PlayerItems.grant(uid, q.rewards, ItemReason.QUEST)
    if not ok then return map_grant_error(granted) end

    assert(mark_claimed(p, q_data, quest_id, key, reset_at, now))
    cpp.log_audit(player_server_id(uid, p), uid, "quest_claim",
        string.format("quest_id=%d category=%d period_id=%d", quest_id, q.category, key))

    local updated = eval_quest(uid, q_data, q, now)
    local summary = build_list_payload(uid)
    return "S2C_ClaimQuest", {
        quest = updated,
        granted = granted,
        claimable_count = summary and summary.claimable_count or 0,
    }
end

function M.claim_all(sess, req)
    if not sess.user_id then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if G.State.stopping then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    local uid = sess.user_id
    local p = players.get(uid)
    if not p then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if PlayerItems.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local category = req and req.category or 0
    if math.type(category) ~= "integer" or category < 0 or category > QuestCategory.MAIN then
        return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end

    local q_data = p.modules[PlayerModule.QUEST]
    local now = math.max(q_data.now, cpp.now_sec())
    q_data.now = now

    local candidates = {}
    local combined_rewards = {}
    local planned_claimed = {}
    for _, q in ipairs(cfg.QUEST_LIST) do
        if category == 0 or q.category == category then
            local entry, key, reset_at = eval_quest(uid, q_data, q, now, planned_claimed)
            if entry.unlocked and entry.reached and not entry.claimed then
                candidates[#candidates + 1] = { quest = q, key = key, reset_at = reset_at }
                planned_claimed[q.quest_id] = true
                for _, r in ipairs(q.rewards) do
                    combined_rewards[#combined_rewards + 1] = { item_id = r.item_id, quantity = r.quantity }
                end
            end
        end
    end
    if #candidates == 0 then return cpp.ErrorCode.ERROR_QUEST_NONE_CLAIMABLE end

    local claimed_ids = {}
    local total_granted = {}
    local ok, granted = PlayerItems.grant(uid, combined_rewards, ItemReason.QUEST)
    if ok then
        total_granted = granted
        for _, c in ipairs(candidates) do
            assert(mark_claimed(p, q_data, c.quest.quest_id, c.key, c.reset_at, now))
            claimed_ids[#claimed_ids + 1] = c.quest.quest_id
        end
    elseif granted == "limit" then
        -- 若总和触及单个物品上限，则按顺序逐条发放仍可容纳且前置已满足的任务，未领的保留待领状态。
        for _, c in ipairs(candidates) do
            if is_unlocked(q_data, c.quest, now) then
                local sub_ok, sub_granted = PlayerItems.grant(uid, c.quest.rewards, ItemReason.QUEST)
                if sub_ok then
                    assert(mark_claimed(p, q_data, c.quest.quest_id, c.key, c.reset_at, now))
                    claimed_ids[#claimed_ids + 1] = c.quest.quest_id
                    total_granted = merge_granted(total_granted, sub_granted)
                elseif sub_granted ~= "limit" then
                    return map_grant_error(sub_granted)
                end
            end
        end
        if #claimed_ids == 0 then return cpp.ErrorCode.ERROR_QUEST_ITEM_LIMIT end
    else
        return map_grant_error(granted)
    end

    cpp.log_audit(player_server_id(uid, p), uid, "quest_claim_all",
        string.format("category=%d count=%d", category, #claimed_ids))

    local summary = build_list_payload(uid)
    return "S2C_ClaimAllQuests", {
        claimed_quest_ids = claimed_ids,
        granted = total_granted,
        quests = summary.quests,
        claimable_count = summary.claimable_count,
        daily_claimable = summary.daily_claimable,
        weekly_claimable = summary.weekly_claimable,
        achievement_claimable = summary.achievement_claimable,
        main_claimable = summary.main_claimable,
        server_time = summary.server_time,
    }
end

return M
