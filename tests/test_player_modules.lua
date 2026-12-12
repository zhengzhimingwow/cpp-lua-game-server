-- 使用真实入口、协程和自动存盘，控制读写回包到达时间。
local async = require("common.async")
local player = require("gamesvr.player")
local base = require("gamesvr.player_base")
local wallet = require("gamesvr.player_wallet")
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
for id, uid in ipairs({a, b}) do
    local row = base.new_row(1, "user" .. id, "player" .. id, now, 3, 100)
    row.user_id = uid
    base.register(row)
    OnDefenseSnapshot(row)
    OnConnect(id, "test")
end

local pause, finish, writes = false, nil, {}
cpp.db_load_record = function(name, key, done)
    local row
    if name == "d_user_wallet" then
        row = wallet.new_row(now)
    else
        assert(name == "d_user_fighter")
        row = fighter.new_row(3, now)
    end
    row.user_id = key.user_id
    done(true, row, 0)
    return true
end
cpp.db_load_arsenal = function(_, done)
    if pause then finish = done else done(true, arsenal.new_init_rows(now), 0) end
    return true
end
cpp.db_save_record = function(name, key, fields, done)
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

-- 第四个模块挂起时，前面三个存盘句柄只属于未发布的实例。
local trace = {}
local function mark(value) trace[#trace + 1] = value end
local function expect(expected)
    assert(table.concat(trace, ",") == expected, table.concat(trace, ","))
    trace = {}
end
for key, mod in pairs({base = base, wallet = wallet, fighter = fighter, arsenal = arsenal}) do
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
expect("arsenal,fighter,wallet,base")
clean()
OnConnect(1, "reused")
pause = false
local original = arsenal.on_player_load
arsenal.on_player_load = function() error("expected load failure") end
assert(login(1, a)[2] == "load_error")
expect("arsenal,fighter,wallet,base")
clean()
arsenal.on_player_load = original

-- 同一个模块的两位玩家有独立对象。旧会话的回包不应写入重登后的武库。
assert(login(1, a)[1] and login(2, b)[1])
local first, second = player.get(a), player.get(b)
finish(true, {{entry_type = 1, entry_id = 9999}}, 0)
assert(not arsenal.has(a, 9999))
for _, key in ipairs({"base", "wallet", "fighter", "arsenal", "brawl", "pvp"}) do
    assert(first.modules[key] and second.modules[key] and first.modules[key] ~= second.modules[key])
end
assert(first.modules.base.record.row == first.resident.base)
assert(first.modules.wallet.record.group.owner == first)
assert(wallet.update(a, {gold = 10}) and wallet.get(b, "gold") == 0)
assert(fighter.update(a, {stamina = 77}) and fighter.get(b, "stamina") ~= 77)
metrics = monitor.snapshot()
assert(metrics.online == 2 and metrics.loading == 0 and metrics.dirty == 2 and metrics.async_pending == 0)
first.modules.pvp.next_refresh_at = 123
first.resident.pvp_daily = {date = today, counts = {[b] = 3}}
assert(not second.modules.pvp.next_refresh_at and not second.resident.pvp_daily)
local held = first.modules.wallet
assert(G.reload("*"))
assert(player.get(a) == first and first.modules.wallet == held and wallet.get(a, "gold") == 10)
assert(first.modules.pvp.next_refresh_at == 123)

-- 下线通知逆序、异常隔离。最后一条确认前拒绝重登和在线访问。
brawl.on_player_logout = function() mark("logout.brawl") end
pvp.on_player_logout = function(p, data, reason)
    if p == first and data.next_refresh_at == 123 and reason == "quit" then mark("logout.pvp") end
    error("expected logout failure")
end
pvp.on_player_release = function(p)
    if p.modules.wallet == held then mark("release.pvp") end
end
base.on_player_release = function() mark("release.base") end
OnClose(1, "quit")
metrics = monitor.snapshot()
assert(metrics.sessions == 1 and metrics.online == 1 and metrics.closing == 1 and metrics.dirty == 2)
expect("logout.pvp,logout.brawl")
assert(#writes == 2 and not player.get(a) and not wallet.update(a, {gold = 1}))
assert(state.players[a] == first and first.modules.wallet == held)
OnConnect(1, "again")
writes[1].done(true, 1, 0)
assert(login(1, a)[2] == "player_busy")
expect("")
writes[2].done(true, 1, 0)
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
assert(current.modules.wallet ~= held and not current.modules.pvp.next_refresh_at)
assert(pvp.pvp_challenge(state.sessions[1], {target_uid = b}, 1) == cpp.ErrorCode.ERROR_PVP_TARGET_LIMIT)
OnClose(2, "offline")
today = 20261213
for _ = 1, 2 do OnDay({year = 2026, month = 12, day = 13, weekday = 7}) end
expect("day." .. a)
assert(not current.resident.pvp_daily)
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
