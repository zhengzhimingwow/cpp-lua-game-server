#pragma once

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <mutex>
#include <string>

namespace game::core {

enum class LogLevel : int {
    kDebug = 0,
    kInfo  = 1,
    kWarn  = 2,
    kError = 3,
    kFatal = 4,
};

// 完备的游戏服务端日志系统：
// 1. 运行日志 (server_YYYY-MM-DD.log): 带毫秒时间、级别、源文件与行号，WARN及以上自动强刷盘防崩溃丢日志
// 2. 玩家数据审计日志 (audit_YYYY-MM-DD.log): 固定结构 svr= | uid= | action= | detail=，方便线上秒级 grep 查账
class Logger {
public:
    static Logger& Instance();

    bool Init(const std::string& log_dir,
              const std::string& app_name = "server",
              LogLevel min_level = LogLevel::kDebug,
              bool console_output = true);

    void Shutdown();
    void Flush();
    void SetLevel(LogLevel level);
    bool IsInitialized() const { return initialized_; }

    void Log(LogLevel level, const char* file, int line, const char* fmt, ...)
#if defined(__clang__) || defined(__GNUC__)
        __attribute__((format(printf, 5, 6)))
#endif
        ;

    // 玩家关键数据变更审计日志（充值、货币/道具增减、登录登出、跨服扣费/发奖等）
    void Audit(int server_id, int64_t user_id, const char* action, const char* fmt, ...)
#if defined(__clang__) || defined(__GNUC__)
        __attribute__((format(printf, 5, 6)))
#endif
        ;

private:
    Logger() = default;
    ~Logger();
    Logger(const Logger&) = delete;
    Logger& operator=(const Logger&) = delete;

    void RotateIfNeededLocked(const std::string& today);
    static const char* LevelName(LogLevel level);
    static const char* BaseName(const char* path);

    std::mutex mutex_;
    std::string log_dir_;
    std::string app_name_ = "server";
    std::string current_date_;
    std::atomic<LogLevel> min_level_{LogLevel::kDebug};
    bool console_output_ = true;
    bool initialized_ = false;
    FILE* server_fp_ = nullptr;
    FILE* audit_fp_ = nullptr;
};

}  // namespace game::core

#define LOG_DEBUG(fmt, ...) \
    ::game::core::Logger::Instance().Log(::game::core::LogLevel::kDebug, __FILE__, __LINE__, fmt __VA_OPT__(,) __VA_ARGS__)
#define LOG_INFO(fmt, ...) \
    ::game::core::Logger::Instance().Log(::game::core::LogLevel::kInfo, __FILE__, __LINE__, fmt __VA_OPT__(,) __VA_ARGS__)
#define LOG_WARN(fmt, ...) \
    ::game::core::Logger::Instance().Log(::game::core::LogLevel::kWarn, __FILE__, __LINE__, fmt __VA_OPT__(,) __VA_ARGS__)
#define LOG_ERROR(fmt, ...) \
    ::game::core::Logger::Instance().Log(::game::core::LogLevel::kError, __FILE__, __LINE__, fmt __VA_OPT__(,) __VA_ARGS__)
#define LOG_FATAL(fmt, ...) \
    ::game::core::Logger::Instance().Log(::game::core::LogLevel::kFatal, __FILE__, __LINE__, fmt __VA_OPT__(,) __VA_ARGS__)

// 玩家数据变更审计打点宏（方便查玩家资产与操作轨迹）
#define LOG_AUDIT(server_id, user_id, action, fmt, ...) \
    ::game::core::Logger::Instance().Audit((server_id), (user_id), (action), fmt __VA_OPT__(,) __VA_ARGS__)
