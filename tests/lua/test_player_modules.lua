local ItemReason = require("config.enums").ItemReason
local ItemID = require("config.brawl_cfg").ItemID
-- 使用真实入口、协程和自动存盘，控制读写回包到达时间。
local async = require("common.async")
local player = require("gamesvr.player")
local base = require("gamesvr.player_base")
local items = require("gamesvr.player_items")
local counters = require("gamesvr.player_counters")
local fighter = require("gamesvr.player_fighter")
local arsenal = require("gamesvr.player_arsenal")
local brawl = require("gamesvr.brawl")
local pvp = require("gamesvr.pvp")
local monitor = require("gamesvr.monitor")
local state = G.State
local today, now = 20261212, 1700000000
local a, b = 9007199254740993, 9007199254740994
cpp.db_enabled = true
cpp.get_date_int = function() return today end
cpp.now_sec = function() return now end
for id, uid in ipairs({a, b}) do
    local row = base.new_row(1, "user" .. id, "player" .. id, now, 100)
    row.user_id = uid
    base.register(row)
    OnDefenseSnapshot(row)
    OnConnect(id, "test")
end

local pause, finish, writes = false, nil, {}
cpp.db_load_record = function(name, key, done)
    assert(name == "d_user_fighter")
    local row = fighter.new_row(now)
    row.user_id = key.user_id
    done(true, row, 0)
    return true
end
local stored = {}
cpp.db_load_behaviors = function(_, done) done(true, {}, 0); return true end
cpp.db_load_quests = function(_, done) done(true, {}, 0); return true end
cpp.db_mail_load = function(_, _, _, done) done(true, {}, 0); return true end
cpp.db_load_counters = function(uid, done)
    done(true, stored[uid] or {}, 0)
    return true
end
cpp.db_load_items = function(_, done) done(true, {}, 0); return true end
cpp.db_load_arsenal = function(_, done)
    if pause then finish = done else done(true, arsenal.new_init_rows(now), 0) end
    return true
end
cpp.db_save_record = function(name, key, fields, done)
    if name == "d_user_counter" then
        stored[key.user_id] = {{user_id = key.user_id, counter_id = key.counter_id, scope_id = key.scope_id,
            period_id = fields.period_id, reset_at = fields.reset_at, free_used = fields.free_used, paid_used = fields.paid_used}}
    end
    writes[#writes + 1] = {name = name, uid = key.user_id, fields = fields, done = done}
    return true
end

local function login(conn, uid)
    local result
    assert(async.run(conn, function() result = table.pack(player.load(uid)) end))
    return result
end

local function clean()
    assert(not next(state.loading) and not next(state.players))
    assert(not next(state.autosave.records) and not next(state.autosave.groups))
    assert(async.pending() == 0)
end

-- 武库加载挂起时，前面两个存盘句柄只属于未发布的实例。
local trace = {}
local function mark(value) trace[#trace + 1] = value end
local function expect(expected)
    assert(table.concat(trace, ",") == expected, table.concat(trace, ","))
    trace = {}
end
for key, mod in pairs({base = base, fighter = fighter, arsenal = arsenal}) do
    mod.on_player_release = function(p, data)
        assert(p.modules[key] == data)
        mark(key)
    end
end
pause = true
assert(not login(1, a) and finish and not player.get(a) and not state.sessions[1].user_id)
local metrics = monitor.snapshot()
assert(metrics.sessions == 2 and metrics.loading == 1 and metrics.online == 0 and metrics.async_pending == 1)
assert(login(2, a)[2] == "player_busy")
OnClose(1, "cancel")
expect("arsenal,fighter,base")
clean()
OnConnect(1, "reused")
pause = false
local original = arsenal.on_player_load
arsenal.on_player_load = function() error("expected load failure") end
assert(login(1, a)[2] == "load_error")
expect("arsenal,fighter,base")
clean()
arsenal.on_player_load = original

-- 同一个模块的两位玩家有独立对象。旧会话的回包不应写入重登后的武库。
assert(login(1, a)[1] and login(2, b)[1])
local first, second = player.get(a), player.get(b)
finish(true, {{entry_type = 1, entry_id = 9999}}, 0)
assert(not arsenal.has(a, 9999))
for _, key in ipairs({"base", "fighter", "arsenal", "items", "counters", "behavior", "quest", "mail", "brawl", "pvp"}) do
    assert(first.modules[key] and second.modules[key] and first.modules[key] ~= second.modules[key])
end
assert(first.modules.base.record.row == first.resident.base)
local empty = items.list(a)
assert(#empty == 1 and empty[1].item_id == 1 and empty[1].quantity == 0)
-- 零数量展示仅取决于配置，读取不会创建存盘记录。
local raw = cpp.config_tables()
for _, row in ipairs(raw.s_item) do row.show_zero = row.item_id == 3002 and 1 or 0 end
assert(OnConfigReload(raw))
empty = items.list(a)
assert(#empty == 1 and empty[1].item_id == 3002 and empty[1].quantity == 0)
assert(not next(first.modules.items.records))
assert(OnConfigReload(cpp.config_tables()))
assert(items.grant(a, {{item_id = ItemID.GOLD, quantity = 10}}, ItemReason.QUEST) and items.get(b, ItemID.GOLD) == 0)
assert(first.modules.items.records[1].group.owner == first)
assert(fighter.update(a, {stamina = 77}) and fighter.get(b, "stamina") ~= 77)
metrics = monitor.snapshot()
assert(metrics.online == 2 and metrics.loading == 0 and metrics.dirty == 2 and metrics.async_pending == 0)
first.modules.pvp.next_refresh_at = 123
assert(counters.use(a, 2, b, 3))
assert(not second.modules.pvp.next_refresh_at and counters.get(b, 2, a).free_left == 3)
local held = first.modules.items
assert(G.reload("*"))
assert(player.get(a) == first and first.modules.items == held and items.get(a, ItemID.GOLD) == 10)
assert(first.modules.pvp.next_refresh_at == 123)

-- 下线通知逆序、异常隔离。最后一条确认前拒绝重登和在线访问。
brawl.on_player_logout = function() mark("logout.brawl") end
pvp.on_player_logout = function(p, data, reason)
    if p == first and data.next_refresh_at == 123 and reason == "quit" then mark("logout.pvp") end
    error("expected logout failure")
end
pvp.on_player_release = function(p)
    if p.modules.items == held then mark("release.pvp") end
end
base.on_player_release = function() mark("release.base") end
OnClose(1, "quit")
metrics = monitor.snapshot()
assert(metrics.sessions == 1 and metrics.online == 1 and metrics.closing == 1 and metrics.dirty == 3)
expect("logout.pvp,logout.brawl")
assert(#writes == 3 and not player.get(a) and not items.grant(a, {{item_id = ItemID.GOLD, quantity = 1}}, ItemReason.QUEST))
assert(state.players[a] == first and first.modules.items == held)
OnConnect(1, "again")
writes[1].done(true, 1, 0)
assert(login(1, a)[2] == "player_busy")
expect("")
writes[2].done(true, 1, 0)
assert(login(1, a)[2] == "player_busy")
writes[3].done(true, 1, 0)
expect("release.pvp,release.base")
assert(not next(first.modules) and not state.players[a])
metrics = monitor.snapshot()
assert(metrics.closing == 0 and metrics.dirty == 0)

-- 登录和跨天按依赖正序。当天重登不清每日次数，跨天只通知在线玩家一次。
assert(G.reload("*"))
base.on_player_login = function(p)
    if player.get(p.user_id) == p and p.modules.arsenal then mark("login.base") end
end
pvp.on_player_login = function() mark("login.pvp") end
brawl.on_player_day = function(p, data, date, previous)
    if data == p.modules.brawl and date == today and previous == 20261212 then mark("day." .. p.user_id) end
end
assert(login(1, a)[1])
expect("login.base,login.pvp")
local current = player.get(a)
assert(current ~= first and current.resident == first.resident)
assert(current.modules.items ~= held and not current.modules.pvp.next_refresh_at)
assert(pvp.pvp_challenge(state.sessions[1], {target_uid = b}, 1) == cpp.ErrorCode.ERROR_PVP_TARGET_LIMIT)
OnClose(2, "offline")
today, now = 20261213, now + 86400
for _ = 1, 2 do OnDay({year = 2026, month = 12, day = 13, weekday = 7}) end
expect("day." .. a)
assert(counters.get(a, 2, b).free_left == 3)
OnConnect(2, "next day")
assert(login(2, b)[1])
expect("day." .. b .. ",login.base,login.pvp")
OnClose(2, "done")
OnClose(1, "done")
clean()

-- 停服关闭正在加载的协程，撤销已挂接记录。
OnConnect(1, "shutdown")
pause = true
assert(not login(1, a) and state.loading[a])
function check_players_stopped()
    finish(true, {}, 0)
    clean()
end
