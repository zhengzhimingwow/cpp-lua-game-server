-- 和 test_player.lua 在同一 VM 运行，验证多表、同表多行和独立区服数据。
local save = require("common.autosave")
local records = {}
local owner = assert(G.State.players[uid])

function attach_test(server_id, slot, name)
    local key = {server_id = server_id, entity_id = uid, slot = slot}
    assert(cpp.db_load_record("d_test_state", key, function(ok, row)
        assert(ok and row.entity_id == uid and row.slot == slot and row.server_id == server_id)
        local group
        if name ~= "world" then group = owner end
        records[name] = assert(save.track("d_test_state", row, group))
        local copy, why = save.track("d_test_state", row)
        assert(not copy and why == "record_busy")
    end))
end

function change_one_row()
    local a = assert(records.a)
    assert(records.b and records.world)
    -- 此表的实际复合主键含 server_id，缺少它就不能唯一定位记录。
    local ok, why = cpp.db_load_record("d_test_state", {entity_id = uid, slot = "a"}, error)
    assert(not ok and why == "invalid_key")
    assert(not save.track("s_config", a.row))
    assert(not save.track("d_id_alloc", a.row))
    assert(not save.update(a, {score = 30, slot = "b"}))
    assert(not save.update(a, {server_id = sid + 1}))
    assert(not save.update(a, {score = 0.25}))
    assert(not save.update(a, {label = string.rep("测", 33)}))
    assert(not save.update(a, {label = "\255"}))
    assert(not a.dirty and a.row.score == 1)
    assert(save.update(a, {score = 1}) and not a.timer)
    assert(save.update(a, {score = 9007199254740993, label = "文字'?\0值"}))
    assert(a.dirty and a.timer and not owner.modules.base.record.dirty and not next(owner.modules.items.records))
    assert(not records.b.dirty and not records.world.dirty)
end

function update_in_flight()
    local a = records.a
    assert(a.saving and save.update(a, {score = 8}))
    assert(a.saving.values.score == 9007199254740993)
end

function change_before_release()
    assert(not records.a.dirty and not records.b.dirty)
    assert(not next(records.a.dirty_fields))
    assert(save.update(records.a, {score = 11}))
    assert(save.update(records.b, {score = 22}))
    assert(save.update(records.world, {score = 33}))
end

function check_release(expected_pending)
    assert(G.State.players[uid] == owner and not owner.conn_id)
    local pending = 0
    for _, record in ipairs({records.a, records.b}) do
        assert(not save.update(record, {score = 44}))
        assert(not record.timer)
        if record.dirty then
            assert(record.saving and record.saving.values.score == record.row.score)
            pending = pending + 1
        else
            assert(not record.saving and not record.group.records[record])
        end
    end
    assert(pending == expected_pending)
    assert(records.world.dirty and not records.world.saving)
end

function check_shutdown()
    assert(not G.State.players[uid])
    assert(not records.world.dirty)
    assert(not next(G.State.autosave.dirty))
    assert(not save.update(records.world, {score = 99}))
end
