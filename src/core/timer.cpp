#include "core/timer.h"

#include "core/logger.h"

#include <algorithm>

namespace game::core {

TimerId TimerManager::AddOnce(int64_t delay_ms, TimerCallback cb) {
    if (delay_ms < 0) delay_ms = 0;
    TimerId id = next_id_++;
    TimerNode node;
    node.id = id;
    node.expire_ms = TimeUtil::SteadyMs() + delay_ms;
    node.interval_ms = 0;
    node.cb = std::move(cb);
    heap_.push(std::move(node));
    return id;
}

TimerId TimerManager::AddRepeat(int64_t interval_ms, TimerCallback cb) {
    if (interval_ms <= 0) interval_ms = 1;
    TimerId id = next_id_++;
    TimerNode node;
    node.id = id;
    node.expire_ms = TimeUtil::SteadyMs() + interval_ms;
    node.interval_ms = interval_ms;
    node.cb = std::move(cb);
    heap_.push(std::move(node));
    return id;
}

TimerId TimerManager::AddClockListener(std::vector<ClockListener>& list, ClockCallback cb) {
    TimerId id = next_id_++;
    list.push_back(ClockListener{id, std::move(cb)});
    return id;
}

TimerId TimerManager::OnSecond(ClockCallback cb) {
    return AddClockListener(second_listeners_, std::move(cb));
}

TimerId TimerManager::OnMinute(ClockCallback cb) {
    return AddClockListener(minute_listeners_, std::move(cb));
}

TimerId TimerManager::OnHour(ClockCallback cb) {
    return AddClockListener(hour_listeners_, std::move(cb));
}

TimerId TimerManager::OnDay(ClockCallback cb) {
    return AddClockListener(day_listeners_, std::move(cb));
}

TimerId TimerManager::OnWeek(ClockCallback cb) {
    return AddClockListener(week_listeners_, std::move(cb));
}

void TimerManager::Cancel(TimerId id) {
    if (id != 0) {
        cancelled_.insert(id);
    }
}

void TimerManager::FireClockListeners(std::vector<ClockListener>& list, const DateTime& dt) {
    if (list.empty()) return;

    // 拷贝一份当前列表，避免回调中新增/取消监听器导致迭代器失效
    auto snapshot = list;
    bool has_removed = false;

    for (const auto& listener : snapshot) {
        if (cancelled_.find(listener.id) != cancelled_.end()) {
            has_removed = true;
            continue;
        }
        if (listener.cb) {
            listener.cb(dt);
        }
    }

    if (has_removed) {
        list.erase(std::remove_if(list.begin(), list.end(),
                                  [this](const ClockListener& item) {
                                      auto it = cancelled_.find(item.id);
                                      if (it != cancelled_.end()) {
                                          cancelled_.erase(it);
                                          return true;
                                      }
                                      return false;
                                  }),
                   list.end());
    }
}

void TimerManager::TickClock(int64_t now_unix_sec) {
    if (last_wall_sec_ == 0) {
        // 首次启动只记录基准时间，不误触发整点/跨天回调
        last_wall_sec_ = now_unix_sec;
        last_dt_ = TimeUtil::GetDateTime(now_unix_sec);
        return;
    }

    if (now_unix_sec == last_wall_sec_) {
        return;
    }

    if (now_unix_sec < last_wall_sec_) {
        if (last_wall_sec_ - now_unix_sec >= 2) {
            LOG_WARN("[Clock] Wall clock moved backwards by %lld sec (%lld -> %lld)",
                     static_cast<long long>(last_wall_sec_ - now_unix_sec),
                     static_cast<long long>(last_wall_sec_),
                     static_cast<long long>(now_unix_sec));
        }
        return;
    }

    int64_t prev_sec = last_wall_sec_;
    DateTime prev_dt = last_dt_;
    DateTime now_dt = TimeUtil::GetDateTime(now_unix_sec);

    last_wall_sec_ = now_unix_sec;
    last_dt_ = now_dt;

    // 1. 每自然秒
    FireClockListeners(second_listeners_, now_dt);

    // 2. 每整分钟
    bool cross_day = (now_dt.day != prev_dt.day ||
                      now_dt.month != prev_dt.month ||
                      now_dt.year != prev_dt.year);
    bool cross_hour = cross_day || (now_dt.hour != prev_dt.hour);
    bool cross_minute = cross_hour || (now_dt.minute != prev_dt.minute);

    if (cross_minute) {
        FireClockListeners(minute_listeners_, now_dt);
    }

    if (cross_hour) {
        LOG_INFO("[Clock] Cross hour: %04d-%02d-%02d %02d:00 (weekday=%d)",
                 now_dt.year, now_dt.month, now_dt.day, now_dt.hour, now_dt.weekday);
        FireClockListeners(hour_listeners_, now_dt);
    }

    if (cross_day) {
        LOG_INFO("[Clock] Cross day: %04d-%02d-%02d -> %04d-%02d-%02d (weekday=%d)",
                 prev_dt.year, prev_dt.month, prev_dt.day,
                 now_dt.year, now_dt.month, now_dt.day, now_dt.weekday);
        FireClockListeners(day_listeners_, now_dt);

        if (!TimeUtil::IsSameWeek(prev_sec, now_unix_sec)) {
            LOG_INFO("[Clock] Cross week: new week starts on %04d-%02d-%02d (weekday=%d)",
                     now_dt.year, now_dt.month, now_dt.day, now_dt.weekday);
            FireClockListeners(week_listeners_, now_dt);
        }
    }
}

int TimerManager::Tick(int64_t now_steady_ms) {
    // 先驱动自然时钟整点回调
    TickClock(TimeUtil::NowSec());

    // 再驱动相对间隔定时器
    int fired = 0;
    while (!heap_.empty() && heap_.top().expire_ms <= now_steady_ms) {
        TimerNode node = std::move(const_cast<TimerNode&>(heap_.top()));
        heap_.pop();

        auto it = cancelled_.find(node.id);
        if (it != cancelled_.end()) {
            cancelled_.erase(it);
            continue;
        }

        if (node.cb) {
            node.cb();
        }
        ++fired;

        if (node.interval_ms > 0 && cancelled_.find(node.id) == cancelled_.end()) {
            node.expire_ms = now_steady_ms + node.interval_ms;
            heap_.push(std::move(node));
        }
    }
    return fired;
}

int64_t TimerManager::NextExpireInMs(int64_t now_steady_ms, int64_t default_ms) {
    // 已完成的异步请求会取消超时定时器，计算唤醒时间前跳过这些堆顶节点。
    while (!heap_.empty() && cancelled_.erase(heap_.top().id)) {
        heap_.pop();
    }
    if (heap_.empty()) {
        return default_ms;
    }
    int64_t diff = heap_.top().expire_ms - now_steady_ms;
    if (diff < 0) return 0;
    return diff < default_ms ? diff : default_ms;
}

}  // namespace game::core
