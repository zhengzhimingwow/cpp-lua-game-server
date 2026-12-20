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

local function apply(uid, costs, gains, reason, check_only, cap, counter_id)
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
    if not check_only and totals[cfg.ItemID.GOLD] and G.State.gold_claims[uid] then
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

---@param reason ItemReason
function M.grant(uid, gains, reason)
    return apply(uid, nil, gains, reason)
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

-- 按 UID 串行执行排行榜金币原子领奖：
-- 1) 暂缓在线金币变动并等待旧金币快照确认落库
-- 2) 幂等补建零数量金币行
-- 3) 执行单条 JOIN UPDATE 原子加金币并标记 claimed_at
-- 4) 读回核对奖单和余额并同步内存基线；断线仅取消回包，核对完成前阻止释放和重登
function M.claim_rank_gold(uid, server_id, board_id, period_id, now, on_done)
    if G.State.stopping then return false, "stopping" end
    local p = G.State.players[uid]
    if not p then return false, "offline" end
    if G.State.gold_claims[uid] then return false, "busy" end
    if not cpp.db_enabled then return false, "db_disabled" end

    local claim = { uid = uid, release_waiters = {} }
    G.State.gold_claims[uid] = claim

    local claim_guard = {
        __close = function()
            if G.State.gold_claims[uid] == claim then
                G.State.gold_claims[uid] = nil
            end
            for _, fn in ipairs(claim.release_waiters) do
                fn()
            end
        end,
    }

    local started, why = async.run(nil, function()
        local _guard <close> = setmetatable({}, claim_guard)
        local gold_id = cfg.ItemID.GOLD
        local max_gold = cfg.ITEMS[gold_id].max_count
        local records = p.modules[PlayerModule.ITEMS].records
        local gold_rec = records[gold_id]
        local before_gold = gold_rec and gold_rec.row.quantity or 0

        -- 1. 等旧金币脏快照全部确认，防止旁路加币被旧余额覆盖
        if gold_rec then
            local ok_clean, reason = async.await(function(done)
                return autosave.wait_clean(gold_rec, done)
            end, 8000)
            if not ok_clean then
                on_done(false, "flush_failed", nil, reason)
                return
            end
            before_gold = gold_rec.row.quantity
        else
            -- 2. 尚无金币行时按 (user_id, 1) 幂等补建零行
            local ok_ins = async.await(function(done)
                return cpp.db_rank_ensure_gold_row(uid, done)
            end, 5000)
            if not ok_ins then
                on_done(false, "ensure_failed")
                return
            end
            gold_rec = track(p, gold_id, 0)
            before_gold = gold_rec and gold_rec.row.quantity or 0
        end

        -- 3. 单条自动提交多表 JOIN UPDATE 原子加金币并标记已领
        local ok_upd, affected, upd_errno = async.await(function(done)
            return cpp.db_rank_claim_reward(server_id, board_id, period_id, uid, now, max_gold, done)
        end, 5000)

        -- 4. 无论成功、0行、超时或2013，统一读回核对奖单和最新余额（必要时重试一次）
        local ok_ver, verified
        for _ = 1, 2 do
            ok_ver, verified = async.await(function(done)
                return cpp.db_rank_verify_claim(server_id, board_id, period_id, uid, done)
            end, 5000)
            if ok_ver then break end
        end
        if not ok_ver then
            on_done(false, "verify_failed", nil, upd_errno)
            return
        end
        if not verified then
            on_done(false, "not_found")
            return
        end

        -- 同步内存金币基线（不标脏，避免把已确认的余额再刷回库）
        if gold_rec then
            autosave.sync_baseline(gold_rec, { quantity = verified.gold_balance })
        elseif verified.gold_balance > 0 then
            gold_rec = track(p, gold_id, verified.gold_balance)
        end

        if verified.gold_balance ~= before_gold and G.State.players[uid] == p and p.conn_id then
            Event.emit(EVENT.ITEMS_CHANGED, uid, ItemReason.RANK, {
                { item_id = gold_id, before = before_gold, after = verified.gold_balance },
            }, cfg.CounterID.NONE)
        end

        if ok_upd and affected == 2 and verified.claimed_at > 0 then
            on_done(true, "claimed", verified)
        elseif verified.claimed_at > 0 then
            -- 若 UPDATE 因超时/2013未回包但实际已由本次写入成功，按已领取返回成功；否则明确告知已领
            if not ok_upd and verified.claimed_at == now and verified.gold_balance == before_gold + verified.gold then
                on_done(true, "claimed", verified)
            else
                on_done(false, "already_claimed", verified)
            end
        elseif verified.gold_balance > max_gold - verified.gold then
            on_done(false, "overflow", verified)
        else
            on_done(false, "claim_failed", verified)
        end
    end)

    if not started then
        G.State.gold_claims[uid] = nil
        return false, why
    end
    return true
end

return M
