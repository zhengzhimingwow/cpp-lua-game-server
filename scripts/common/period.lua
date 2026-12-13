-- 额度与行为计数共用周期边界。永久返回 (0, 0)，活动空档返回 nil。
local ResetType = require("config.enums").ResetType
local M = {}

function M.current(rule, now)
    if rule.reset_type == ResetType.PERMANENT then return 0, 0 end
    if rule.reset_type == ResetType.PERIOD then
        -- 期次按开始时间排序，区间左闭右开，空档期不可用。
        local lo, hi = 1, #rule.periods
        while lo <= hi do
            local mid = (lo + hi) // 2
            local window = rule.periods[mid]
            if now < window.start_at then hi = mid - 1
            elseif now >= window.end_at then lo = mid + 1
            else return window.period_id, window.end_at end
        end
        return nil
    end

    -- 用本地日历构造两端时间，跨月、跨年由 os.time 归一化。
    local dt = cpp.get_datetime(now)
    local weekly = rule.reset_type == ResetType.WEEKLY
    local days = weekly and 7 or 1
    local back = weekly and (dt.weekday - rule.weekday) % 7 or 0
    local sec = rule.reset_sec
    local function boundary(delta)
        return os.time({year = dt.year, month = dt.month, day = dt.day + delta,
            hour = sec // 3600, min = sec // 60 % 60, sec = sec % 60})
    end
    local start = boundary(-back)
    if start > now then return boundary(-back - days), start end
    return start, boundary(days - back)
end

return M
