player = require("gamesvr.player")
async = require("common.async")
PlayerBase = require("gamesvr.player_base")
PlayerWallet = require("gamesvr.player_wallet")
assert(player.update == nil and player.get_base == nil)
assert(cpp.db_create_user == nil and cpp.db_save_user == nil and cpp.db_load_user == nil)
local ready, why = cpp.prepare_ids(sid, "user")
assert(not ready and why == "pending")

function create_user()
    assert(cpp.prepare_ids(sid, "user"))
    local row = {server_id = sid, account = "reject"}
    assert(not cpp.db_insert_user(row, error))
    assert(not cpp.db_insert_user(row, {}, {}, {}, {}))
    for _, bad in ipairs({{user_id = 7}, {gold = 1}, {unknown = 1}, {level = 1.1}, {level = 2147483648},
                          {name = string.rep("名", 65)}, {["level\0"] = 1}}) do
        bad.server_id, bad.account = sid, "test_auto_save"
        local ok, reason = cpp.db_insert_user(bad, {}, {}, {}, error)
        assert(not ok and reason == "invalid_fields")
    end
    for _, bad in ipairs({{user_id = 7}, {level = 1}, {gold = "0"}}) do
        local ok, reason = cpp.db_insert_user(row, bad, {}, {}, error)
        assert(not ok and reason == "invalid_fields")
    end
    assert(async.run(nil, function()
        local ok, id = player.create(sid, "test_auto_save", "存档'角色", 3)
        assert(ok and id == sid * 1000000000000 + 1)
        uid = id
        original_base = assert(G.State.residents[uid].base)
        assert(original_base.gold == nil and original_base.level == 1)
    end))
end

function check_offline()
    assert(G.State.residents[uid].base == original_base)
    assert(PlayerBase.exists(uid))
    assert(PlayerBase.get(uid, "level") == original_base.level)
    local amount, why = PlayerWallet.get(uid, "gold")
    assert(amount == nil and why == "offline")
    assert(not PlayerBase.update(uid, {level = 99}))
    assert(not PlayerWallet.update(uid, {gold = 99}))
end

function load_user(conn_id, timeout_first)
    assert(async.run(conn_id, function()
        local ok, why = player.load(uid + 1)
        assert(not ok and why == "not_found")
        if timeout_first then
            ok, why = player.load(uid, 10)
            assert(not ok and why == "timeout")
            assert(not G.State.loading[uid] and not G.State.sessions[conn_id].loading)
        end
        local ok, id = player.load(uid)
        assert(ok and id == uid)
        assert(G.State.players[uid].modules.base.record.row == original_base)
        assert(not G.State.loading[uid] and not G.State.sessions[conn_id].loading)
        loaded_conn = conn_id
    end))
end

function check_retry_pending(conn_id)
    local sess = assert(G.State.sessions[conn_id])
    assert(G.State.loading[uid] == sess and sess.loading == uid)
    assert(not loaded_conn and not G.State.players[uid] and async.pending() == 1)
end

function change_progress()
    local p = assert(G.State.players[uid].modules.base.record)
    local w = assert(G.State.players[uid].modules.wallet.record)
    assert(p.row == original_base and w.row.gold == 0 and w.row.level == nil)
    assert(p.name == "d_user" and w.name == "d_user_wallet" and p.group == w.group)
    assert(not p.dirty and not p.timer and p.row.name == "存档'角色")
    assert(p.row.level == 1 and p.row.create_time > 0 and p.row.updated_at == p.row.create_time)
    assert(p.key.user_id == uid and p.key.server_id == nil and p.row.server_id == sid)
    local function rejected() error("unexpected callback") end
    assert(not cpp.db_load_record("d_user WHERE 1", p.key, rejected))
    assert(not cpp.db_load_record("d_id_alloc", p.key, rejected))
    for _, key in ipairs({{}, {server_id = sid}, {user_id = uid, server_id = sid}}) do
        local ok, reason = cpp.db_load_record("d_user", key, rejected)
        assert(not ok and reason == "invalid_key")
    end
    for _, bad in ipairs({{}, {[1] = 1}, {account = "other"}, {server_id = sid},
                          {updated_at = 0}, {["gold = ?"] = 1}, {exp = 1, ["gold\0"] = 2}}) do
        local ok, why = cpp.db_save_record("d_user", p.key, bad, rejected)
        assert(not ok and why == "invalid_fields")
    end
    assert(not cpp.db_save_record("d_user", p.key, {level = 2, gold = 1, exp = 1}, rejected))
    assert(not cpp.db_save_record("d_user", p.key, {level = 2147483648, exp = 1}, rejected))
    assert(not cpp.db_save_record("d_user_wallet", w.key, {level = 2, gold = 1}, rejected))
    assert(not cpp.db_save_record("d_user_wallet", w.key, {gold = "1"}, rejected))
    assert(PlayerBase.get(uid, "level") == 1 and PlayerBase.get(uid, "gold") == nil)
    assert(PlayerWallet.get(uid, "gold") == 0 and PlayerWallet.get(uid, "level") == nil)
    assert(not PlayerBase.update(uid, nil))
    assert(not PlayerBase.update(uid, {level = 12, account = "invalid"}))
    assert(not PlayerBase.update(uid, {level = 12, gold = 5}))
    assert(not PlayerWallet.update(uid, {gold = 5, exp = 1}))
    assert(not PlayerWallet.update(uid, {gold = "5"}))
    assert(not PlayerWallet.update(uid, {user_id = uid, gold = 5}))
    assert(p.version == 0 and w.version == 0)
    assert(w.row.gold == 0 and not w.dirty and not w.timer)
    assert(p.row.level == 1 and not p.dirty)
    -- 修改后未入队就改回原值，最后一个脏列撤销时也取消定时器。
    assert(PlayerBase.update(uid, {exp = 12, level = 2}))
    assert(PlayerBase.update(uid, {exp = 0}))
    assert(p.dirty_fields.level and not p.dirty_fields.exp and p.timer)
    assert(PlayerBase.update(uid, {level = 1}))
    assert(not p.timer and not p.dirty and not next(p.dirty_fields))
    assert(PlayerWallet.update(uid, {gold = 10}))
    local timer = w.timer
    assert(PlayerWallet.update(uid, {gold = 11}))
    assert(w.dirty and timer and w.timer == timer and not p.dirty and not p.timer)
end

function change_during_save()
    local p = G.State.players[uid].modules.wallet.record
    assert(p.saving and p.saving.values.gold == 11)
    assert(not p.saving.values.level and not p.saving.values.exp)
    assert(PlayerWallet.update(uid, {gold = 22}))
    assert(p.saving.values.gold == 11 and p.version > p.saving.version)
end

-- 模拟一次写入锁等待超时，随后由退避定时器触发真实写入。
function fail_wallet_save()
    local p = G.State.players[uid].modules.wallet.record
    assert(p.dirty and not p.saving and p.timer)
    local save, done = cpp.db_save_record
    cpp.db_save_record = function(name, key, snapshot, callback)
        assert(name == "d_user_wallet" and key.user_id == uid and snapshot.gold == 22)
        done = callback
        return true
    end
    assert(player.flush(uid))
    cpp.db_save_record = save
    assert(p.saving and not p.timer)
    done(false, nil, 1205)
    assert(not p.saving and p.dirty and p.timer and p.dirty_fields.gold and p.failures == 1)
end

function save_exp_only()
    local p = G.State.players[uid].modules.base.record
    assert(PlayerBase.update(uid, {level = 1, exp = 250}))
    assert(not p.dirty_fields.level and p.dirty_fields.exp and not p.dirty_fields.gold)
    assert(player.flush(uid))
    assert(p.saving.values.exp == 250 and not p.saving.values.gold and not p.saving.values.level)
end

function save_two_then_change()
    local p = G.State.players[uid].modules.base.record
    assert(not p.dirty and PlayerBase.update(uid, {exp = 260, level = 2}))
    assert(player.flush(uid))
    assert(p.saving.values.level == 2 and p.saving.values.exp == 260 and not p.saving.values.gold)
    -- 等级改动后又与在途值相同，确认 2 后无需补写等级。
    assert(PlayerBase.update(uid, {level = 3}))
    assert(PlayerBase.update(uid, {level = 2}))
    -- 经验改回入队前的值也必须补存，因为数据库即将确认的是 260。
    assert(PlayerBase.update(uid, {exp = 250}))
    assert(PlayerWallet.update(uid, {gold = 27}))
end

function save_remaining_fields()
    local p = G.State.players[uid].modules.base.record
    local w = G.State.players[uid].modules.wallet.record
    assert(not p.dirty_fields.level and p.dirty_fields.exp and not p.dirty_fields.gold)
    assert(w.dirty_fields.gold and not w.dirty_fields.exp)
    -- 同一 UID 的两张表一次提交，回包前再次 flush 不得重复入队。
    assert(player.flush(uid))
    assert(p.saving.values.exp == 250 and not p.saving.values.level and not p.timer)
    assert(w.saving.values.gold == 27 and not w.timer)
    local ok, reason = player.flush(uid)
    assert(not ok and reason == "in_flight")
end

function check_uid_snapshot()
    assert(cpp.db_load_record("d_user", {user_id = uid}, function(ok, row)
        assert(ok and row.user_id == uid and row.server_id == nil and row.exp == 250)
        -- 通用快照没有区服列，与完整玩家记录按相同主键去重。
        local record, reason = require("common.autosave").track("d_user", row)
        assert(not record and reason == "record_busy")
        uid_snapshot_checked = true
    end))
end

-- 真正写入 MySQL，但模拟回包丢失。模块应先读回核对，避免重复提交。
function lose_save_response()
    local save = cpp.db_save_record
    cpp.db_save_record = function(name, key, snapshot, callback)
        return save(name, key, snapshot, function(ok, rows)
            assert(ok and rows == 1)
            callback(false, nil, 2013)
        end)
    end
    assert(PlayerWallet.update(uid, {gold = 25}))
    assert(player.flush(uid))
    cpp.db_save_record = save
end

function change_before_logout()
    assert(not G.State.players[uid].modules.base.record.dirty)
    assert(PlayerWallet.update(uid, {gold = 33}))
    assert(player.flush(uid))
    assert(PlayerWallet.update(uid, {gold = 44}))
end
