-- 按需启动，提交回调和定时器均由 C++ 主线程派发。没有每帧轮询或常驻玩家协程。
local M = {}
local DEFAULT_TIMEOUT_MS = 5000
G.State.async = G.State.async or { tasks = {}, count = 0 }
local state = G.State.async

local function active(task)
    return not state.stopped and not G.State.stopping and
        (not task.session or (not task.session.closing and
            G.State.sessions[task.conn_id] == task.session))
end

-- 每次等待独占一个 ticket。即使底层请求仍在执行，旧回调也不再持有协程或会话。
local function disarm(ticket)
    local task = ticket.task
    if not task then return end
    task.wait, ticket.task = nil, nil
    if ticket.timer then cpp.cancel_timer(ticket.timer) end
end

local function error_text(err)
    -- 报错对象可以是任意 Lua 值，清理阶段不调用其 __tostring。
    if type(err) == "string" or type(err) == "number" then return tostring(err) end
    return "error object: " .. type(err)
end

local function finish(task, original_error)
    if not state.tasks[task.co] then return end
    if task.wait then disarm(task.wait) end
    if task.session then task.session.tasks[task] = nil end
    state.tasks[task.co] = nil
    state.count = state.count - 1
    -- 取消时执行 Lua 5.4 的 <close> 清理逻辑，不继续执行等待点之后的业务代码。
    local ok, err = coroutine.close(task.co)
    if not ok and not rawequal(err, original_error) then
        cpp.log_error("[Async] Close failed: " .. error_text(err))
    end
end

local function resume(task, ...)
    if not active(task) then
        finish(task)
        return false, "cancelled"
    end
    local ok, yielded = coroutine.resume(task.co, ...)
    if not ok then
        local trace = debug.traceback(task.co, "[Async] " .. error_text(yielded))
        finish(task, yielded)
        cpp.log_error(trace)
        return false, "task_error"
    end
    if coroutine.status(task.co) == "dead" then
        finish(task)
    elseif not task.wait or task.wait ~= yielded or not active(task) then
        cpp.log_error("[Async] Task suspended outside async.await/sleep or session closed")
        finish(task)
        return false, "invalid_yield"
    end
    return true
end

-- 只有确实需要等待的入口才调用 run。conn_id 为 nil 表示服务级任务。
function M.run(conn_id, fn, ...)
    if state.stopped or G.State.stopping then return false, "stopping" end
    if type(fn) ~= "function" then return false, "invalid_argument" end
    local session = G.State.sessions[conn_id]
    if conn_id ~= nil and (not session or session.closing) then return false, "no_session" end
    local task = {co = coroutine.create(fn), conn_id = conn_id, session = session}
    if session then
        session.tasks = session.tasks or {}
        session.tasks[task] = task
    end
    state.tasks[task.co] = task
    state.count = state.count + 1
    return resume(task, ...)
end

function M.session()
    local task = state.tasks[coroutine.running()]
    if task and active(task) then return task.session, task.conn_id end
end

local function complete(ticket, ...)
    if not ticket.task then return end
    if ticket.submitting then
        -- 某些接口命中本地缓存，会在提交函数返回前直接调用 done。
        if not ticket.result then ticket.result = table.pack(...) end
        return
    end
    local task = ticket.task
    disarm(ticket)
    resume(task, ...)
end

local function arm(ms, sleep)
    local task = state.tasks[coroutine.running()]
    if not task then return nil, "not_in_task" end
    if not coroutine.isyieldable() then return nil, "not_yieldable" end
    if task.wait or not active(task) then return nil, "invalid_state" end
    if math.type(ms) ~= "integer" or ms < 1 or ms > 0x7fffffff then
        return nil, "invalid_timeout"
    end
    local ticket = {task = task, deadline = cpp.steady_ms() + ms}
    ticket.timer = cpp.add_timer_once(ms, function()
        ticket.timer = nil
        if sleep then complete(ticket, true) else complete(ticket, false, "timeout") end
    end)
    if ticket.timer == 0 then return nil, "timer_unavailable" end
    task.wait = ticket
    return ticket
end

-- submit(done) 返回 true 表示已接单，或 false, reason 表示未入队。
-- done 的全部参数原样返回。超时只终止等待，不回滚已经提交的操作。
function M.await(submit, timeout_ms)
    if type(submit) ~= "function" then return false, "invalid_argument" end
    if timeout_ms == nil then timeout_ms = DEFAULT_TIMEOUT_MS end
    local ticket, why = arm(timeout_ms, false)
    if not ticket then return false, why end
    ticket.submitting = true
    local ok, accepted, reason = pcall(submit, function(...)
        -- 主循环先派发 DB 回包再推进定时器，回包和超时同帧也按单调时钟判定。
        if not ticket.task then return end
        if cpp.steady_ms() >= ticket.deadline then
            complete(ticket, false, "timeout")
        else
            complete(ticket, ...)
        end
    end)
    ticket.submitting = nil
    if not ok or not accepted or ticket.result then
        disarm(ticket)
        if not ok then error(accepted, 0) end
        if not accepted then return false, reason or "rejected" end
        local result = ticket.result
        ticket.result = nil
        return table.unpack(result, 1, result.n)
    end
    return coroutine.yield(ticket)
end

function M.sleep(ms)
    local ticket, why = arm(ms, true)
    if not ticket then return false, why end
    return coroutine.yield(ticket)
end

local function cancel(tasks)
    for _, task in pairs(tasks) do
        if coroutine.status(task.co) == "suspended" then finish(task) end
    end
end

function M.cancel_session(session)
    session.closing = true
    if session.tasks then cancel(session.tasks) end
end

function M.shutdown()
    state.stopped = true
    cancel(state.tasks)
end

function M.pending()
    return state.count
end

return M
