#pragma once

#include "core/timer.h"

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>

namespace game::core {

struct AppConfig {
    std::string app_name = "gamesvr";
    std::string log_dir = "logs";
    int tick_sleep_ms = 10;        // 主循环空闲最大休眠毫秒数
    int slow_frame_warn_ms = 50;   // 单帧耗时超过该值打印慢帧告警
};

// 单线程主循环应用骨架
class App {
public:
    explicit App(AppConfig config);
    ~App() = default;

    TimerManager& Timers() { return timers_; }

    // 注册每帧更新钩子（主线程派发 DB 回包等）
    void SetTickHook(std::function<void(int64_t now_steady_ms)> hook);

    // 注册空闲等待/网络 Poll 钩子（替代 sleep_for，收到网络包 0ms 立即唤醒主循环）
    void SetWaitHook(std::function<void(int timeout_ms)> hook);

    // 注册优雅停服钩子（停服前执行脏数据全量落盘、释放资源）
    void SetShutdownHook(std::function<bool()> hook);

    // 启动主循环（阻塞直到收到退出信号或调用 Stop()）
    int Run();

    // 主动请求停止主循环
    void Stop();

private:
    static void SignalHandler(int sig);

    AppConfig config_;
    TimerManager timers_;
    std::function<void(int64_t)> tick_hook_;
    std::function<void(int)> wait_hook_;
    std::function<bool()> shutdown_hook_;
    bool running_ = false;

    static std::atomic<bool> g_signal_stop_;
    static std::atomic<int> g_last_signal_;
};

}  // namespace game::core
