#pragma once

#include "core/time_util.h"

#include <cstdint>
#include <functional>
#include <queue>
#include <unordered_set>
#include <vector>

namespace game::core {

using TimerId = uint64_t;
using TimerCallback = std::function<void()>;
using ClockCallback = std::function<void(const DateTime&)>;

// 单线程定时器管理器：
// 1. 相对间隔定时器（基于单调时钟 SteadyMs，防系统改时间跳变）：AddOnce / AddRepeat
// 2. 自然时钟整点回调（基于系统时钟 NowSec，对齐整秒/整分/整点/零点跨天/周一跨周）：
//    OnSecond / OnMinute / OnHour / OnDay / OnWeek
class TimerManager {
public:
    // --- 相对间隔定时器 ---
    TimerId AddOnce(int64_t delay_ms, TimerCallback cb);
    TimerId AddRepeat(int64_t interval_ms, TimerCallback cb);

    // --- 自然时钟整点回调（回调参数为当前服务器时区日历时间） ---
    TimerId OnSecond(ClockCallback cb);
    TimerId OnMinute(ClockCallback cb);
    TimerId OnHour(ClockCallback cb);
    TimerId OnDay(ClockCallback cb);
    TimerId OnWeek(ClockCallback cb);

    // 取消任意类型定时器（相对定时器与自然时钟回调通用）
    void Cancel(TimerId id);

    // 主循环每帧调用：驱动相对定时器 + 自动推进自然时钟整点回调
    int Tick(int64_t now_steady_ms);

    // 手动推进自然时钟（供主循环调用，也便于单元测试模拟跨分/跨时/跨天/跨周）
    void TickClock(int64_t now_unix_sec);

    // 返回距离下一个定时器到期的毫秒数（用于主循环精准休眠）
    int64_t NextExpireInMs(int64_t now_steady_ms, int64_t default_ms = 10) const;

private:
    struct TimerNode {
        TimerId id = 0;
        int64_t expire_ms = 0;
        int64_t interval_ms = 0;  // > 0 表示周期定时器
        TimerCallback cb;

        bool operator>(const TimerNode& other) const {
            return expire_ms > other.expire_ms;
        }
    };

    struct ClockListener {
        TimerId id = 0;
        ClockCallback cb;
    };

    TimerId AddClockListener(std::vector<ClockListener>& list, ClockCallback cb);
    void FireClockListeners(std::vector<ClockListener>& list, const DateTime& dt);

    TimerId next_id_ = 1;
    std::priority_queue<TimerNode, std::vector<TimerNode>, std::greater<TimerNode>> heap_;
    std::unordered_set<TimerId> cancelled_;

    // 自然时钟状态与监听列表
    int64_t last_wall_sec_ = 0;
    DateTime last_dt_{};
    std::vector<ClockListener> second_listeners_;
    std::vector<ClockListener> minute_listeners_;
    std::vector<ClockListener> hour_listeners_;
    std::vector<ClockListener> day_listeners_;
    std::vector<ClockListener> week_listeners_;
};

}  // namespace game::core
