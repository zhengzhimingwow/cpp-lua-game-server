local counters = require("gamesvr.player_counters")
local handler = require("gamesvr.handler")
local items = require("gamesvr.player_items")
local cfg = require("config.brawl_cfg")
local ItemID, CounterID = cfg.ItemID, cfg.CounterID
local async = require("common.async")
local save = require("common.autosave")
local uid = 9007199254740993
local p = {user_id = uid, conn_id = 1, modules = {behavior = {records = {}, now = 0}, counters = {}, items = {}}}
local sess = {user_id = uid}
local function ts(y, m, d, hour)
    return os.time({year = y, month = m, day = d, hour = hour, min = 0, sec = 0})
end
local now = ts(2026, 12, 27, 5) - 1
cpp.now_sec = function() return now end
local function reject(reason, ok, why)
    assert(not ok and why == reason, tostring(why))
end
local function gold(n) return {item_id = ItemID.GOLD, quantity = n} end
reject("offline", counters.use(uid, CounterID.DRAW, 0, 1))
assert(handler.C2S_CounterList({}, {}) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
cpp.db_load_items = function(_, cb) cb(true, {[1] = 200}, 0); return true end
cpp.db_load_counters = function(_, cb)
    cb(true, {{user_id = uid, counter_id = CounterID.WEEKLY_DUNGEON, scope_id = 8, free_used = 3, paid_used = 2,
        period_id = ts(2026, 12, 21, 5), reset_at = ts(2026, 12, 28, 5)}}, 0)
    return true
end
assert(async.run(nil, function()
    assert(items.on_player_load(p, p.modules.items))
    assert(counters.on_player_load(p, p.modules.counters))
end))
G.State.players[uid] = p
local name, list = handler.C2S_CounterList(sess, {counter_id = CounterID.DRAW})
assert(name == "S2C_CounterList" and list.price.quantity == 20 and list.reset_at == now + 1)
assert(list.usages[1].free_left == 1 and list.usages[1].paid_left == 99)
reject("invalid_scope", counters.list(uid, CounterID.PVE, {}))
reject("invalid_scope", counters.list(uid, CounterID.PVE, {1, 1}))
reject("invalid_scope", counters.use(uid, CounterID.DRAW, 1, 1))
reject("invalid_counter", counters.use(uid, 99, 0, 1))
for _, count in ipairs({0, -1, 0.5, "1"}) do reject("invalid_count", counters.use(uid, CounterID.DRAW, 0, count)) end
reject("limit", counters.use(uid, CounterID.DRAW, 0, 101))
reject("confirm_cost", counters.use(uid, CounterID.DRAW, 0, 10))
reject("confirm_cost", counters.use(uid, CounterID.DRAW, 0, 10, gold(1)))
reject("confirm_cost", counters.use(uid, CounterID.DRAW, 0, 10, {item_id = ItemID.BANANA, quantity = 180}))
reject("insufficient", counters.use(uid, CounterID.DRAW, 0, 12, gold(220)))
assert(counters.check(uid, CounterID.DRAW, 0, 10, gold(180)))
assert(not next(G.State.autosave.dirty) and not p.modules.counters.records[CounterID.DRAW])
assert(items.get(uid, ItemID.GOLD) == 200)
local ok, spent = counters.use(uid, CounterID.DRAW, 0, 10, gold(180))
assert(ok and spent.free == 1 and spent.paid == 9 and items.get(uid, ItemID.GOLD) == 20)
local draw = counters.get(uid, CounterID.DRAW, 0)
assert(draw.free_left == 0 and draw.paid_used == 9)
assert(G.reload("*") and counters.get(uid, CounterID.DRAW, 0).paid_used == 9)

-- 昨日写入在途，今天首次使用与昨天免费次数相同，仍须覆盖所有列，包括已清零的付费次数。
local writes = {}
cpp.db_save_record = function(tbl, key, fields, cb)
    writes[#writes + 1] = {name = tbl, key = key, fields = fields, done = cb}
    return true
end
local record = p.modules.counters.records[CounterID.DRAW][0]
assert(save.flush(record) and writes[1].fields.paid_used == 9)
now = now + 1
assert(counters.get(uid, CounterID.DRAW, 0).free_left == 1 and counters.get(uid, CounterID.DRAW, 0).paid_used == 0)
assert(counters.use(uid, CounterID.DRAW, 0, 1, gold(20)) and items.get(uid, ItemID.GOLD) == 20)
writes[1].done(true, 1)
assert(save.flush(record) and writes[2].fields.paid_used == 0 and writes[2].fields.free_used == 1)
assert(writes[2].fields.period_id == now and writes[2].fields.reset_at == ts(2026, 12, 28, 5))
writes[2].done(true, 1)
assert(not record.dirty)

-- 周一五点，与日界、自然年边界无关。对象分别记次。
now = ts(2026, 12, 28, 5) - 1
counters.on_player_day(p, p.modules.counters)
reject("limit", counters.use(uid, CounterID.WEEKLY_DUNGEON, 8, 1))
assert(counters.get(uid, CounterID.WEEKLY_DUNGEON, 9).free_left == 3)
now = now + 1
assert(counters.use(uid, CounterID.WEEKLY_DUNGEON, 8, 1))
local weekly = counters.get(uid, CounterID.WEEKLY_DUNGEON, 8)
assert(weekly.free_left == 2 and weekly.paid_used == 0 and weekly.reset_at == ts(2027, 1, 4, 5))
now = now - 2
assert(counters.get(uid, CounterID.WEEKLY_DUNGEON, 8).free_left == 2)

-- 活动按配置期号切换，两期恰好相接。服务器时区不影响 Unix 时间戳。
now = 1798732800 - 1
assert(counters.get(uid, CounterID.EVENT_DRAW, 0).period_id == 202612)
assert(counters.use(uid, CounterID.EVENT_DRAW, 0, 4, gold(20)))
assert(items.get(uid, ItemID.GOLD) == 0)
now = now + 1
local event = counters.get(uid, CounterID.EVENT_DRAW, 0)
assert(event.period_id == 202701 and event.free_left == 3 and event.paid_used == 0)
assert(counters.use(uid, CounterID.EVENT_DRAW, 0, 3))
assert(counters.get(uid, CounterID.WEEKLY_DUNGEON, 8).free_left == 2)
local raw = cpp.config_tables()
for _, rule in ipairs(raw.s_counter) do
    if rule.counter_id == CounterID.EVENT_DRAW then rule.free_limit = 1; rule.cost_qty = math.maxinteger end
end
assert(OnConfigReload(raw))
assert(counters.get(uid, CounterID.EVENT_DRAW, 0).free_left == 0 and counters.get(uid, CounterID.EVENT_DRAW, 0).free_used == 3)
reject("overflow", counters.use(uid, CounterID.EVENT_DRAW, 0, 2))
-- 非周一、非整点的重置配置，以及两期之间的空档。
local rule
for _, row in ipairs(raw.s_counter) do if row.counter_id == CounterID.WEEKLY_DUNGEON then rule = row end end
rule.weekday, rule.reset_sec = 7, 12 * 3600 + 123
raw.s_counter_period[#raw.s_counter_period + 1] = {counter_id = CounterID.EVENT_DRAW, period_id = 202702,
    start_at = 1801411300, end_at = 1801411400}
assert(OnConfigReload(raw))
now = ts(2027, 1, 3, 12) + 122
assert(counters.use(uid, CounterID.WEEKLY_DUNGEON, 7, 3))
assert(counters.get(uid, CounterID.WEEKLY_DUNGEON, 7).reset_at == now + 1)
now = now + 1
assert(counters.get(uid, CounterID.WEEKLY_DUNGEON, 7).free_left == 3)
now = 1801411200
reject("inactive", counters.use(uid, CounterID.EVENT_DRAW, 0, 1))
assert(handler.C2S_CounterList(sess, {counter_id = CounterID.EVENT_DRAW}) == cpp.ErrorCode.ERROR_COUNTER_INACTIVE)
assert(counters.get(uid, CounterID.WEEKLY_DUNGEON, 8).free_left == 3)
now = 1801411300
assert(counters.get(uid, CounterID.EVENT_DRAW, 0).period_id == 202702 and counters.get(uid, CounterID.EVENT_DRAW, 0).free_used == 0)
now = 1801411400
reject("inactive", counters.get(uid, CounterID.EVENT_DRAW, 0))

p.conn_id = nil
local released = false
assert(save.release(p, function() released = true end))
for i = 3, #writes do writes[i].done(true, 1) end
assert(released and not next(G.State.autosave.records))
G.State.players[uid] = nil
