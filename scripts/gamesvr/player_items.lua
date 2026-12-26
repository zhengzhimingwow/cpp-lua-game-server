-- 单服在线玩家的可堆叠资源。所有物品以 (user_id, item_id) 按需建行。
local async = require("common.async")
local autosave = require("common.autosave")
local players = require("common.player_modules")
local cfg = require("config.brawl_cfg")
local Event = require("common.event")
local EVENT = require("gamesvr.events")
local enums = require("config.enums")
local PlayerModule = enums.PlayerModule
local RewardID, ItemReason = enums.RewardID, enums.ItemReason
local reason_names = require("common.enum").reverse(ItemReason)
local M = {}

G.State.gold_claims = G.State.gold_claims or {}

local function track(p, id, quantity)
    local record, why = autosave.track("d_user_item", {
        user_id = p.user_id, item_id = id, quantity = quantity,
    }, p)
    if not record then return nil, why end
    p.modules[PlayerModule.ITEMS].records[id] = record
    return record
end

function M.on_player_load(p, data, timeout_ms)
    data.records = {}
    local ok, rows, errno = async.await(function(done)
        return cpp.db_load_items(p.user_id, done)
    end, timeout_ms)
    if not ok then return false, rows or "db_error", errno end
    if type(rows) ~= "table" then return false, "invalid_items" end
    for id, n in pairs(rows) do
        if math.type(id) ~= "integer" or not cfg.ITEMS[id] or
            math.type(n) ~= "integer" or n <= 0 then return false, "invalid_items" end
        local record, why = track(p, id, n)
        if not record then return false, why end
    end
    return true
end

local function balance(p, id)
    local r = p.modules[PlayerModule.ITEMS].records[id]
    return r and r.row.quantity or 0
end

function M.get(uid, id)
    local p = players.get(uid)
    if not p then return nil, "offline" end
    if math.type(id) ~= "integer" or not cfg.ITEMS[id] then return nil, "invalid_item" end
    return balance(p, id)
end

local function amount(id, n)
    return {item_id = id, quantity = n, name = cfg.ITEMS[id].name}
end

function M.list(uid)
    local p = players.get(uid)
    if not p then return nil, "offline" end
    local result = {}
    for _, id in ipairs(cfg.SHOW_ZERO) do
        if balance(p, id) == 0 then result[#result + 1] = amount(id, 0) end
    end
    for id, r in pairs(p.modules[PlayerModule.ITEMS].records) do
        if r.row.quantity > 0 then result[#result + 1] = amount(id, r.row.quantity) end
    end
    table.sort(result, function(a, b) return a.item_id < b.item_id end)
    return result
end

-- 只接受连续数组。先合并重复项，扣除和发放分开累计，不能用本次收入垫付消耗。
local function collect(rows, totals, field)
    if type(rows) ~= "table" or not next(rows) then return false, "invalid_list" end
    local count, last = 0, 0
    for i, row in next, rows do
        if math.type(i) ~= "integer" or i <= 0 or type(row) ~= "table" then return false, "invalid_list" end
        count, last = count + 1, math.max(last, i)
        local id, n = rawget(row, "item_id"), rawget(row, "quantity")
        if math.type(id) ~= "integer" or not cfg.ITEMS[id] then return false, "invalid_item" end
        if math.type(n) ~= "integer" or n <= 0 then return false, "invalid_quantity" end
        local t = totals[id] or {cost = 0, gain = 0}
        if n > math.maxinteger - t[field] then return false, "overflow" end
        t[field], totals[id] = t[field] + n, t
    end
    if count ~= last then return false, "invalid_list" end
    return true
end

local function apply(uid, costs, gains, reason, check_only, cap, counter_id, bypass_claim_lock)
    if G.State.stopping then return false, "stopping" end
    local p = players.get(uid)
    if not p then return false, "offline" end
    if not check_only then
        if math.type(reason) ~= "integer" or not reason_names[reason] then return false, "invalid_reason" end
        if reason == ItemReason.COUNTER then
            if not costs or gains or math.type(counter_id) ~= "integer" or not cfg.COUNTERS[counter_id] then
                return false, "invalid_counter"
            end
        elseif counter_id ~= nil then
            return false, "invalid_counter"
        end
    end
    local totals, ids = {}, {}
    if costs ~= nil then
        local ok, why = collect(costs, totals, "cost")
        if not ok then return false, why end
    end
    if gains ~= nil then
        local ok, why = collect(gains, totals, "gain")
        if not ok then return false, why end
    end
    if not next(totals) then return false, "invalid_list" end
    if not check_only and not bypass_claim_lock and G.State.gold_claims[uid] then
        return false, "gold_busy"
    end
    for id in pairs(totals) do ids[#ids + 1] = id end
    table.sort(ids)
    local changes, credited, capped = {}, {}, false
    for _, id in ipairs(ids) do
        local t, before = totals[id], balance(p, id)
        if before < t.cost then return false, "insufficient", id end
        local remaining = before - t.cost
        -- 热更调低上限后保留存量，仍可正常扣减。
        local room = math.max(0, cfg.ITEMS[id].max_count - remaining)
        if t.gain > room then
            if not cap then return false, "limit", id end
            t.gain, capped = room, true
        end
        local after = remaining + t.gain
        if t.gain > 0 then credited[#credited + 1] = amount(id, t.gain) end
        if after ~= before then changes[#changes + 1] = {item_id = id, before = before, after = after} end
    end
    if check_only then return true end

    -- 在修改任一余额前准备好所有句柄。校验到提交之间没有等待或业务回调。
    local records = p.modules[PlayerModule.ITEMS].records
    for _, change in ipairs(changes) do
        local id = change.item_id
        if not records[id] then
            local record, why = track(p, id, 0)
            if not record then return false, why end
        end
    end
    for _, change in ipairs(changes) do
        assert(autosave.update(records[change.item_id], {quantity = change.after}))
    end
    if #changes > 0 then Event.emit(EVENT.ITEMS_CHANGED, uid, reason, changes, counter_id or cfg.CounterID.NONE) end
    return true, credited, capped
end

function M.check(uid, costs)
    return apply(uid, costs, nil, nil, true)
end

function M.can_grant(uid, gains)
    return apply(uid, nil, gains, nil, true)
end

---@param reason ItemReason
function M.grant(uid, gains, reason, bypass_claim_lock)
    return apply(uid, nil, gains, reason, false, false, nil, bypass_claim_lock)
end

---@param reason ItemReason
function M.spend(uid, costs, reason, counter_id)
    return apply(uid, costs, nil, reason, false, false, counter_id)
end

---@param reason ItemReason
function M.exchange(uid, costs, gains, reason)
    if costs == nil or gains == nil then return false, "invalid_list" end
    return apply(uid, costs, gains, reason)
end

---@param reason ItemReason
function M.reward(uid, reward_id, reason)
    local pack = cfg.REWARDS[reward_id]
    if math.type(reward_id) ~= "integer" or not pack then return false, "invalid_reward" end
    return M.grant(uid, pack, reason)
end

-- 战斗已经结算，按剩余空间发放，返回实际获得量。首通加成与基础奖励只通知一次。
---@param reason ItemReason
function M.battle(uid, won, first_clear, reason)
    local rows = cfg.REWARDS[won and RewardID.WIN or RewardID.LOSS]
    if first_clear then
        rows = {table.unpack(rows)}
        for _, row in ipairs(cfg.REWARDS[RewardID.FIRST_CLEAR]) do rows[#rows + 1] = row end
    end
    local ok, credited, capped = apply(uid, nil, rows, reason, false, true)
    assert(ok, credited)
    return credited, capped
end

function M.is_claim_busy(uid)
    return G.State.gold_claims[uid] ~= nil
end

function M.defer_release(uid, fn)
    local claim = G.State.gold_claims[uid]
    if not claim then return false end
    claim.release_waiters[#claim.release_waiters + 1] = fn
    return true
end

-- 通用异步领奖互斥锁（邮件附件等异步 DB 确认期间防并发改物品及延迟下线释放）
function M.begin_claim(uid)
    if G.State.stopping then return nil, "stopping" end
    if not G.State.players[uid] then return nil, "offline" end
    if G.State.gold_claims[uid] then return nil, "busy" end
    local claim = { uid = uid, release_waiters = {} }
    G.State.gold_claims[uid] = claim
    return claim
end

function M.end_claim(claim)
    if not claim then return end
    local uid = claim.uid
    if G.State.gold_claims[uid] == claim then
        G.State.gold_claims[uid] = nil
    end
    local waiters = claim.release_waiters
    claim.release_waiters = {}
    for _, fn in ipairs(waiters) do
        fn()
    end
end

return M
