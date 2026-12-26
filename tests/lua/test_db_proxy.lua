-- 由 test_db_proxy.cpp 在独立的 Lua VM 加载，连续提交同一玩家的读、写、读。
local uid = 12345000000000001
local key = {user_id = uid}
local progress = {level = 21, exp = 100}
local stage = 0
local wrong, err = cpp.db_save_record("d_user", key, {gold = 1}, error)
assert(not wrong and err == "invalid_fields")
assert(cpp.db_load_record("d_user", key, function(ok, user, errno)
    assert(ok and errno == 0 and user.user_id == uid and user.server_id == nil)
    assert(user.level == 10 and user.exp == 50 and user.gold == nil)
    stage = 1
end))
assert(cpp.db_save_record("d_user", key, progress, function(ok, rows, errno)
    assert(ok and rows == 1 and errno == 0 and stage == 1)
    stage = 2
end))
progress.exp = 999 -- 已入队的数据应保持不变
assert(cpp.db_load_record("d_user", key, function(ok, user, errno)
    assert(ok and errno == 0 and stage == 2)
    assert(user.user_id == uid and user.level == 21 and user.exp == 100)
    stage = 3
end))

function OnShutdown()
    assert(stage == 3)
    assert(cpp.db_load_record("d_user", key, function(ok, user)
        assert(ok and user.gold == nil and user.level == 21 and user.exp == 100)
        local queued, why = cpp.db_load_record("d_user", key, function() end)
        assert(not queued and why == "not_running")
        stage = 4
    end))
    -- 选择同一分片上的另一个 UID，读取不存在的玩家。
    assert(cpp.db_load_record("d_user", {user_id = uid + 2}, function(ok, user)
        assert(ok and user == nil and stage == 4)
        db_test_passed = true
    end))
end
