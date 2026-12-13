local behavior = require("gamesvr.player_behavior")
local handler = require("gamesvr.handler")
local events = require("gamesvr.events")
local Event = require("common.event")
local save = require("common.autosave")
local async = require("common.async")
local cfg = require("config.brawl_cfg")
local BehaviorType, ItemID = cfg.BehaviorType, cfg.ItemID
local uid = 9007199254740993
local function ts(day, hour)
    return os.time({year = 2026, month = 12, day = day, hour = hour, min = 0, sec = 0})
end
local now = ts(27, 23)
cpp.now_sec = function() return now end
local function login(id)
    local p = {user_id = id, conn_id = 1, modules = {behavior = {}}}
    cpp.db_load_behaviors = function(user, cb)
        assert(user == id)
        local rows = {}
        if user == uid then
            rows[1] = {user_id = id, rule_id = 105, progress = 9007199254740993, period_id = 0, reset_at = 0}
        end
        cb(true, rows, 0)
        return true
    end
    assert(async.run(nil, function() assert(behavior.on_player_load(p, p.modules.behavior)) end))
    G.State.players[id] = p
    return p
end
local function reject(why, ok, reason)
    assert(not ok and reason == why, tostring(reason))
end
local function value(id) return assert(behavior.get(uid, id)).progress end
local function hit(stage, won)
    local passed, failed = Event.emit(events.PVE_SETTLED, uid, stage, 101, won, false, now)
    assert(passed == 1 and failed == 0)
end

assert(handler.C2S_BehaviorList({}, {}) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
reject("offline", behavior.record(uid, BehaviorType.LOGIN, {is_new = false}))
local p, other = login(uid), login(uid + 1)
local session = {user_id = uid}
for _, ids in ipairs({{}, {101, 101}, {101, 999}}) do
    assert(handler.C2S_BehaviorList(session, {rule_ids = ids}) == cpp.ErrorCode.ERROR_INVALID_ARGUMENT)
end
local name, list = handler.C2S_BehaviorList(session, {rule_ids = {105, 101}})
assert(name == "S2C_BehaviorList" and list.entries[1].progress == 9007199254740993)
list.entries[1].progress = 0
assert(value(105) == 9007199254740993 and value(101) == 0 and not next(G.State.autosave.dirty))
reject("invalid_type", behavior.record(uid, "login", {is_new = false}))
reject("invalid_type", behavior.record(uid, 999, {}))
reject("invalid_fields", behavior.record(uid, BehaviorType.ITEM, {
    item_id = cfg.ItemID.GOLD, direction = 999, reason = 1, quantity = 1, counter_id = 0,
}))
reject("invalid_fields", behavior.record(uid, BehaviorType.PVE, {stage_id = 1, won = 1, first_clear = false}))
reject("invalid_fields", behavior.record(uid, BehaviorType.PVE, {stage_id = 1, won = true}))
reject("invalid_fields", behavior.record(uid, BehaviorType.LOGIN, {is_new = true, extra = 42}))

local notices, seen = {}, {}
local token = assert(Event.on(events.BEHAVIOR_CHANGED, function(id, type_id, changes)
    notices[#notices + 1] = {id = id, type_id = type_id, changes = changes}
    seen[#seen + 1] = value(105)
end))
hit(3, true)
assert(#notices == 1 and notices[1].type_id == BehaviorType.PVE and seen[1] == 9007199254740994)
for i, change in ipairs(notices[1].changes) do assert(change.rule_id == 100 + i) end
assert(#notices[1].changes == 5 and value(104) == 1 and value(103) == 3)
hit(2, true)
assert(G.reload("*"))
hit(7, false)
assert(value(101) == 3 and value(102) == 2 and value(103) == 3 and value(104) == 1)
assert(notices[3].changes[1].crossed and behavior.get(uid, 101).reached)
hit(4, true)
assert(not notices[4].changes[1].crossed and value(101) == 4 and value(103) == 4)
assert(value(105) == 9007199254740997 and not behavior.get(uid, 105).reached)
assert(behavior.get(uid + 1, 101).progress == 0 and not next(other.modules.behavior.records))

-- 上一日存盘在途。日、周、期、永久分别切换，同一规则复用记录。
local writes = {}
cpp.db_save_record = function(tbl, key, fields, done)
    assert(tbl == "d_user_behavior" and key.user_id == uid)
    writes[#writes + 1] = {id = key.rule_id, fields = fields, done = done}
    return true
end
local r = p.modules.behavior.records[101]
assert(save.flush(r) and writes[1].fields.progress == 4)
now = ts(28, 0)
assert(value(101) == 0 and value(102) == 3 and value(104) == 2)
hit(1, false)
writes[1].done(true, 1)
assert(save.flush(r) and writes[2].fields.progress == 1 and writes[2].fields.period_id == now)
writes[2].done(true, 1)
now = ts(28, 5)
assert(value(102) == 0 and value(101) == 1 and value(103) == 4)
now = 1798732800
assert(value(104) == 0 and behavior.get(uid, 104).period_id == 202701)
hit(5, true)
assert(value(104) == 1)
now = 1801411200
assert(not behavior.get(uid, 104).active and value(104) == 0)
hit(8, true)
assert(value(104) == 0 and value(103) == 8)

-- 只在配置中加入新行为和三条规则。一次十连命中三条，无需额外函数或事件。
local raw = cpp.config_tables()
table.insert(raw.s_item, {item_id = 6001, code = "TICKET", name = "抽奖券", max_count = 99, show_zero = 0})
table.insert(raw.s_behavior_type, {type_id = 7, code = "DRAW", fields = "pool:int,amount:int,source:str"})
local function rule(id, mode, field, filters)
    table.insert(raw.s_behavior_rule, {rule_id = id, name = "抽奖", type_id = 7, mode = mode,
        value_field = field, filters = filters, target = 10, reset_type = 0, reset_sec = 0,
        weekday = 0, schedule_id = 0, enabled = 1})
end
rule(701, "sum", "amount", "pool=2,source!=trial")
rule(702, "count", "", "amount>=10")
rule(703, "max", "amount", "pool>1,pool<=3")
assert(not pcall(function() return BehaviorType.DRAW end))
local last = raw.s_behavior_rule[#raw.s_behavior_rule]
local filters = last.filters
last.filters = "unknown=2"
assert(not pcall(OnConfigReload, raw))
assert(not pcall(function() return ItemID.TICKET end))
assert(not pcall(function() return BehaviorType.DRAW end))
last.filters = filters
assert(OnConfigReload(raw))
assert(ItemID.TICKET == 6001)
assert(BehaviorType.DRAW == 7 and cfg.BehaviorType.DRAW == 7)
local function draw(n, source)
    return behavior.record(uid, BehaviorType.DRAW, {pool = 2, amount = n, source = source})
end
local ok, changed = draw(10, "shop")
assert(ok and changed == 3 and value(701) == 10 and value(702) == 1 and value(703) == 10)
assert(notices[#notices].changes[1].crossed)
assert(draw(1, "trial") and value(701) == 10 and value(703) == 10)
reject("invalid_fields", draw(-1, "shop"))
reject("invalid_fields", draw(0.5, "shop"))
assert(draw(math.maxinteger, "shop") and value(701) == math.maxinteger and value(702) == 2)
assert(draw(10, "shop") and value(701) == math.maxinteger and value(702) == 3)
raw.s_behavior_rule[#raw.s_behavior_rule].enabled = 0
assert(OnConfigReload(raw))
reject("invalid_rule", behavior.get(uid, 703))
assert(Event.off(token))
assert(behavior.record(uid + 1, BehaviorType.DRAW, {pool = 2, amount = 1, source = "shop"}))
assert(behavior.get(uid + 1, 701).progress == 1)
p.conn_id, other.conn_id = nil, nil
cpp.db_save_record = function(_, _, _, done)
    writes[#writes + 1] = {done = done}
    return true
end
local released = 0
local function finish() released = released + 1 end
assert(save.release(p, finish) and save.release(other, finish))
for i = 3, #writes do writes[i].done(true, 1) end
assert(released == 2 and not next(G.State.autosave.records))
G.State.players[uid], G.State.players[uid + 1] = nil, nil
