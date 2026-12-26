local ItemReason = require("config.enums").ItemReason
local ItemID = require("config.brawl_cfg").ItemID
local items = require("gamesvr.player_items")
local handler = require("gamesvr.handler")
local Event = require("common.event")
local names = require("gamesvr.events")
local async = require("common.async")
local save = require("common.autosave")
local cfg = require("config.brawl_cfg")
local uid = 9007199254740993
local p = {user_id = uid, conn_id = 1, modules = {behavior = {records = {}, now = 0}, items = {}}}
local session = {user_id = uid}
local function item(id, n) return {item_id = id, quantity = n} end
local function rejected(why, ok, err)
    assert(ok == false and err == why, tostring(err))
end

assert(handler.C2S_ItemList({}) == cpp.ErrorCode.ERROR_NOT_LOGGED_IN)
rejected("offline", items.reward(uid, 1, ItemReason.QUEST))
local stored = {[1] = 10, [3001] = 3}
cpp.db_load_items = function(id, cb)
    assert(id == uid)
    cb(true, stored, 0)
    return true
end
assert(async.run(nil, function() assert(items.on_player_load(p, p.modules.items)) end))
G.State.players[uid] = p

local events = {}
Event.on(names.ITEMS_CHANGED, function(id, reason, changes)
    events[#events + 1] = {id = id, reason = reason, changes = changes}
end)
local costs = {item(ItemID.GOLD, 7), item(ItemID.BANANA, 2)}
assert(items.check(uid, costs))
rejected("insufficient", items.spend(uid, {item(ItemID.GOLD, 5), item(ItemID.BANANA, 2), item(ItemID.BANANA, 2)}, ItemReason.CRAFT))
rejected("insufficient", items.exchange(uid, {item(ItemID.GOLD, 11)}, {item(ItemID.GOLD, 20)}, ItemReason.CRAFT))
rejected("limit", items.exchange(uid, costs, {item(ItemID.STAR_BADGE, 10000)}, ItemReason.CRAFT))
rejected("invalid_list", items.exchange(uid, nil, costs, ItemReason.CRAFT))
rejected("invalid_list", items.spend(uid, {[2] = item(ItemID.GOLD, 1)}, ItemReason.CRAFT))
rejected("invalid_quantity", items.grant(uid, {item(ItemID.GOLD, 0)}, ItemReason.QUEST))
rejected("invalid_quantity", items.spend(uid, {item(ItemID.GOLD, -1)}, ItemReason.CRAFT))
rejected("invalid_quantity", items.grant(uid, {item(ItemID.GOLD, 0.5)}, ItemReason.QUEST))
rejected("invalid_item", items.grant(uid, {item(ItemID.GOLD, 1), item(7777, 1)}, ItemReason.QUEST))
rejected("invalid_reward", items.reward(uid, 999, ItemReason.QUEST))
rejected("invalid_reason", items.grant(uid, {item(ItemID.GOLD, 1)}, "quest"))
rejected("invalid_reason", items.grant(uid, {item(ItemID.GOLD, 1)}, 999))
rejected("invalid_counter", items.spend(uid, {item(ItemID.GOLD, 1)}, ItemReason.COUNTER))
rejected("invalid_counter", items.spend(uid, {item(ItemID.GOLD, 1)}, ItemReason.QUEST, 1))
rejected("overflow", items.grant(uid, {item(ItemID.GOLD, math.maxinteger), item(ItemID.GOLD, 1)}, ItemReason.QUEST))
rejected("limit", items.grant(uid, {item(ItemID.GOLD, math.maxinteger)}, ItemReason.QUEST))
assert(#events == 0 and not next(G.State.autosave.dirty))
assert(items.get(uid, ItemID.GOLD) == 10 and items.get(uid, ItemID.BANANA) == 3 and items.get(uid, ItemID.STAR_BADGE) == 0)

assert(items.exchange(uid, costs, {item(ItemID.STAR_BADGE, 2), item(ItemID.STAR_BADGE, 1)}, ItemReason.CRAFT))
assert(items.get(uid, ItemID.GOLD) == 3 and items.get(uid, ItemID.BANANA) == 1 and items.get(uid, ItemID.STAR_BADGE) == 3)
local e = events[1]
assert(#events == 1 and e.id == uid and e.reason == ItemReason.CRAFT and #e.changes == 3)
assert(e.changes[1].before == 10 and e.changes[1].after == 3 and e.changes[3].item_id == 3002)
assert(items.spend(uid, {item(ItemID.BANANA, 1)}, ItemReason.CRAFT))
local name, response = handler.C2S_ItemList(session)
assert(name == "S2C_ItemList" and #response.items == 2 and response.items[2].item_id == 3002)
response.items[2].quantity = 0
assert(items.get(uid, ItemID.STAR_BADGE) == 3)
assert(items.reward(uid, 1, ItemReason.QUEST))
assert(items.get(uid, ItemID.BANANA) == 2 and items.get(uid, ItemID.GOLD) == 23)
assert(items.grant(uid, {item(ItemID.GOLD, math.maxinteger - 24), item(ItemID.BANANA, 99997)}, ItemReason.QUEST))
local gained, capped = items.battle(uid, true, true, ItemReason.PVE)
assert(capped and #gained == 2 and gained[1].quantity == 1 and gained[2].item_id == 3002)
assert(items.get(uid, ItemID.GOLD) == math.maxinteger and items.get(uid, ItemID.BANANA) == 99999)
cfg.ITEMS[3001].max_count = 42
assert(items.spend(uid, {item(ItemID.BANANA, 1)}, ItemReason.CRAFT) and items.get(uid, ItemID.BANANA) == 99998)
assert(G.reload("*") and items.get(uid, ItemID.BANANA) == 99998)

-- 在途快照未确认时扣完同一种物品。下线必须等待补写零值。
local writes, progress_done = {}
cpp.db_save_record = function(tbl, key, fields, cb)
    if tbl == "d_user_behavior" then
        assert(key.user_id == uid and key.rule_id == 301 and fields.progress == 1 and not progress_done)
        progress_done = cb
        return true
    end
    assert(tbl == "d_user_item" and key.user_id == uid and key.item_id)
    if key.item_id == 1 then assert(fields.quantity == math.maxinteger) end
    writes[#writes + 1] = {tbl = tbl, key = key, fields = fields, done = cb}
    return true
end
local r = p.modules.items.records[3001]
assert(save.flush(r) and writes[1].fields.quantity == 99998)
assert(items.spend(uid, {item(ItemID.BANANA, 99998)}, ItemReason.CRAFT))
p.conn_id = nil
local released = false
assert(save.release(p, function() released = true end))
rejected("offline", items.spend(uid, {item(ItemID.GOLD, 1)}, ItemReason.CRAFT))
assert(#writes == 3 and not released)
assert(writes[2].key.item_id == 1 or writes[3].key.item_id == 1)
for i = 1, 3 do writes[i].done(true, 1, 0) end
assert(#writes == 4 and not released)
assert(writes[4].tbl == "d_user_item" and writes[4].key.item_id == 3001 and writes[4].fields.quantity == 0)
writes[4].done(true, 1, 0)
assert(not released and progress_done)
progress_done(true, 1, 0)
assert(released and not next(G.State.autosave.dirty))
G.State.players[uid] = nil
