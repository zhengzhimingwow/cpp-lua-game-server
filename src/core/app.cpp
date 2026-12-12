#include "core/app.h"

#include "core/logger.h"
#include "core/time_util.h"

#include <chrono>
#include <csignal>
#include <thread>

namespace game::core {

std::atomic<bool> App::g_signal_stop_{false};
std::atomic<int> App::g_last_signal_{0};

App::App(AppConfig config) : config_(std::move(config)) {}

void App::SetTickHook(std::function<void(int64_t now_steady_ms)> hook) {
    tick_hook_ = std::move(hook);
}

void App::SetWaitHook(std::function<void(int timeout_ms)> hook) {
    wait_hook_ = std::move(hook);
}

void App::SetShutdownHook(std::function<bool()> hook) {
    shutdown_hook_ = std::move(hook);
}

void App::SignalHandler(int sig) {
    g_last_signal_.store(sig, std::memory_order_relaxed);
    g_signal_stop_.store(true, std::memory_order_relaxed);
}

void App::Stop() {
    running_ = false;
}

int App::Run() {
    if (!Logger::Instance().IsInitialized()) {
        if (!Logger::Instance().Init(config_.log_dir, config_.app_name, LogLevel::kDebug, true)) {
            return 1;
        }
    }

    g_signal_stop_.store(false);
    g_last_signal_.store(0);
    std::signal(SIGINT, &App::SignalHandler);
    std::signal(SIGTERM, &App::SignalHandler);
    std::signal(SIGPIPE, SIG_IGN);

    running_ = true;
    LOG_INFO("Server [%s] started. tick_sleep_ms=%d, slow_frame_warn_ms=%d",
             config_.app_name.c_str(), config_.tick_sleep_ms, config_.slow_frame_warn_ms);

    int64_t last_flush_ms = TimeUtil::SteadyMs();

    while (running_ && !g_signal_stop_.load(std::memory_order_relaxed)) {
        int64_t frame_start = TimeUtil::SteadyMs();

        if (tick_hook_) {
            tick_hook_(frame_start);
        }

        timers_.Tick(frame_start);

        // 每秒定时刷一次 INFO/DEBUG 日志缓冲，避免正常运行日志长时间滞留内存
        if (frame_start - last_flush_ms >= 1000) {
            Logger::Instance().Flush();
            last_flush_ms = frame_start;
        }

        int64_t frame_cost = TimeUtil::SteadyMs() - frame_start;
        if (frame_cost >= config_.slow_frame_warn_ms) {
            LOG_WARN("Slow frame detected! cost=%lldms (threshold=%dms)",
                     static_cast<long long>(frame_cost), config_.slow_frame_warn_ms);
        }

        int64_t sleep_ms = timers_.NextExpireInMs(TimeUtil::SteadyMs(), config_.tick_sleep_ms);
        if (wait_hook_) {
            wait_hook_(static_cast<int>(sleep_ms));
        } else if (sleep_ms > 0) {
            std::this_thread::sleep_for(std::chrono::milliseconds(sleep_ms));
        }
    }

    int sig = g_last_signal_.load(std::memory_order_relaxed);
    if (sig != 0) {
        LOG_INFO("Received signal %d, starting graceful shutdown...", sig);
    } else {
        LOG_INFO("Stop requested, starting graceful shutdown...");
    }

    const bool clean = !shutdown_hook_ || shutdown_hook_();
    if (clean) {
        LOG_INFO("Server [%s] exited cleanly.", config_.app_name.c_str());
    } else {
        LOG_ERROR("Server [%s] shutdown incomplete.", config_.app_name.c_str());
    }
    Logger::Instance().Shutdown();
    return clean ? 0 : 1;
}

}  // namespace game::core
