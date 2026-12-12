-- 由 test_db_proxy.cpp 在独立的 Lua VM 加载，分片容量为 2。
local sid, uid = 12345, 12345000000000001
local progress = {level = 21, exp = 100, gold = 456}
local stage = 0
assert(cpp.db_load_user(uid, function(ok, user, errno)
    assert(ok and errno == 0 and user.user_id == uid and user.server_id == sid)
    assert(user.name == "跨服?'玩家" and user.gold == 100)
    stage = 1
end))
assert(cpp.db_save_user(uid, progress, function(ok, rows, errno)
    assert(ok and rows == 1 and errno == 0 and stage == 1)
    stage = 2
end))
progress.gold = 999 -- 已入队的数据应保持不变
local accepted, reason = cpp.db_load_user(uid, function() error("rejected") end)
assert(not accepted and reason == "queue_full")

function OnShutdown()
    assert(stage == 2)
    assert(cpp.db_load_user(uid, function(ok, user)
        assert(ok and user.gold == 456 and user.level == 21 and user.exp == 100)
        local queued, why = cpp.db_load_user(uid, function() end)
        assert(not queued and why == "not_running")
        stage = 3
    end))
    -- 选择同一分片上的另一个 UID，读取不存在的玩家。
    assert(cpp.db_load_user(uid + 2, function(ok, user)
        assert(ok and user == nil and stage == 3)
        db_test_passed = true
    end))
end
