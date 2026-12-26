-- test_async.cpp 驱动连接、热更、定时器和停服。任务中的异常会被隔离，
-- 所以每个阶段还要在主线程断言任务确实执行到了预期位置。
local async = require("common.async")
local done = {}
local function capture(key)
    return function(callback)
        done[key] = callback
        return true
    end
end

local function check_datetime()
    local _, main = coroutine.running()
    assert(not main)
    local ts = cpp.now_sec()
    local dt = cpp.get_datetime(ts)
    assert(dt.year * 10000 + dt.month * 100 + dt.day == cpp.get_date_int(ts))
end

assert(not cpp.db_enabled and async.pending() == 0)
do
    local ok, reason = async.await(capture("outside"))
    assert(not ok and reason == "not_in_task" and not done.outside)
    assert(async.run(nil, function()
        table.sort({2, 1}, function(a, b)
            local started, why = async.await(capture("sort"))
            assert(not started and why == "not_yieldable" and not done.sort)
            return a < b
        end)
        assert(not pcall(async.await, function() error("submit failed") end))
        assert(not async.await(capture("invalid"), 0) and not done.invalid)
    end))
    local cleaned
    ok, reason = async.run(nil, function()
        local guard <close> = setmetatable({}, {__close = function() cleaned = true end})
        error(setmetatable({}, {__tostring = function() error("must not call") end}))
    end)
    assert(not ok and reason == "task_error" and cleaned and async.pending() == 0)

    -- DB 回调可能先于同帧 Tick 到达。将单调时钟精确推进到截止时间。
    local original, now, outcome = cpp.steady_ms, 1000
    cpp.steady_ms = function() return now end
    assert(async.run(1, function()
        local success, why = async.await(capture("deadline"), 100)
        assert(not success)
        outcome = why
    end))
    now = 1100
    done.deadline(true, "too late")
    cpp.steady_ms = original
    assert(outcome == "timeout" and async.pending() == 0)
end
local immediate, completed, woke, timed_out, faulted
assert(async.run(1, function()
    check_datetime()
    local sync = table.pack(async.await(function(callback)
        callback(nil, "sync", nil)
        callback(false, "duplicate")
        return true
    end, 60000))
    assert(sync.n == 3 and sync[1] == nil and sync[2] == "sync" and sync[3] == nil)
    local ok, reason = async.await(function(callback)
        done.rejected = callback
        return false, "not_running"
    end, 60000)
    assert(ok == false and reason == "not_running")
    immediate = true

    local result = table.pack(async.await(capture("first"), 60000))
    assert(result.n == 4 and result[1] == true and result[2] == nil)
    assert(result[3] == 9007199254740993 and result[4] == nil)
    completed = async.await(capture("second"), 60000)
end))
assert(immediate and done.first and not done.second)

assert(async.run(nil, function()
    assert(async.sleep(1) == true)
    faulted = true
    error("expected failure after resume")
end))
assert(async.run(2, function()
    assert(async.sleep(10) == true)
    check_datetime()
    woke = true
end))
assert(async.run(nil, function()
    local ok, reason = async.await(capture("timeout"), 20)
    assert(ok == false and reason == "timeout")
    timed_out = true
    assert(async.await(capture("retry"), 60000) == "retried")
    timed_out = "retried"
end))
assert(async.pending() == 4 and not woke and not faulted and not timed_out)

function after_reload()
    assert(require("common.async") == async and async.pending() == 4)
    done.rejected(true)
    assert(not done.second and async.pending() == 4)
    done.first(true, nil, 9007199254740993, nil)
    assert(done.second)
    done.first("duplicate")
    assert(not completed and async.pending() == 4)
end

local old_session = G.State.sessions[1]
local stale, other, current
local function forbidden() stale = true end

function after_timers()
    assert(faulted and woke and timed_out == true and async.pending() == 2)
    done.timeout(true)
    assert(timed_out == true and async.pending() == 2)
    done.retry("retried")
    done.second("finished")
    assert(timed_out == "retried" and completed == "finished" and async.pending() == 0)

    -- 同一连接上的两项等待都要取消，其他连接和非会话任务继续运行。
    assert(async.run(1, function() async.await(capture("old"), 60000); forbidden() end))
    assert(async.run(1, function() async.sleep(50); forbidden() end))
    assert(async.run(2, function() other = async.await(capture("other"), 60000) end))
    assert(async.run(nil, function() async.await(capture("background"), 60000); forbidden() end))
    assert(async.pending() == 4)
end

function after_disconnect()
    assert(not G.State.sessions[1] and not stale and async.pending() == 2)
    local ok, reason = async.run(1, forbidden)
    assert(ok == false and reason == "no_session" and not stale)
end

function after_reconnect()
    assert(G.State.sessions[1] and G.State.sessions[1] ~= old_session)
    assert(async.run(1, function() current = async.await(capture("new"), 60000) end))
    done.old("late")
    assert(not stale and not current and async.pending() == 3)
    done.new("new")
    done.other("other")
    assert(current == "new" and other == "other" and async.pending() == 1)
    assert(async.run(1, function() async.sleep(50); forbidden() end))
    assert(async.pending() == 2)
end

function after_shutdown()
    assert(async.pending() == 0)
    done.background(true)
    local ok, reason = async.run(nil, forbidden)
    assert(ok == false and reason == "stopping" and not stale and async.pending() == 0)
end
