#include "core/logger.h"

#include "core/time_util.h"

#include <cstdarg>
#include <cstring>
#include <filesystem>

namespace game::core {

Logger& Logger::Instance() {
    static Logger instance;
    return instance;
}

Logger::~Logger() {
    Shutdown();
}

bool Logger::Init(const std::string& log_dir,
                  const std::string& app_name,
                  LogLevel min_level,
                  bool console_output) {
    std::lock_guard<std::mutex> lock(mutex_);
    log_dir_ = log_dir;
    app_name_ = app_name;
    min_level_ = min_level;
    console_output_ = console_output;

    std::error_code ec;
    std::filesystem::create_directories(log_dir_, ec);
    if (ec) {
        std::fprintf(stderr, "[Logger] Failed to create log dir '%s': %s\n",
                     log_dir_.c_str(), ec.message().c_str());
        return false;
    }

    current_date_.clear();
    RotateIfNeededLocked(TimeUtil::FormatDate(TimeUtil::NowSec()));
    initialized_ = (server_fp_ != nullptr && audit_fp_ != nullptr);
    return initialized_;
}

void Logger::Shutdown() {
    std::lock_guard<std::mutex> lock(mutex_);
    if (server_fp_) {
        std::fflush(server_fp_);
        std::fclose(server_fp_);
        server_fp_ = nullptr;
    }
    if (audit_fp_) {
        std::fflush(audit_fp_);
        std::fclose(audit_fp_);
        audit_fp_ = nullptr;
    }
    initialized_ = false;
}

void Logger::Flush() {
    std::lock_guard<std::mutex> lock(mutex_);
    if (server_fp_) std::fflush(server_fp_);
    if (audit_fp_) std::fflush(audit_fp_);
}

void Logger::SetLevel(LogLevel level) {
    std::lock_guard<std::mutex> lock(mutex_);
    min_level_ = level;
}

void Logger::RotateIfNeededLocked(const std::string& today) {
    if (today == current_date_ && server_fp_ != nullptr && audit_fp_ != nullptr) {
        return;
    }

    if (server_fp_) {
        std::fflush(server_fp_);
        std::fclose(server_fp_);
        server_fp_ = nullptr;
    }
    if (audit_fp_) {
        std::fflush(audit_fp_);
        std::fclose(audit_fp_);
        audit_fp_ = nullptr;
    }

    current_date_ = today;
    std::string server_path = log_dir_ + "/" + app_name_ + "_" + today + ".log";
    std::string audit_path  = log_dir_ + "/audit_" + today + ".log";

    server_fp_ = std::fopen(server_path.c_str(), "a");
    audit_fp_  = std::fopen(audit_path.c_str(), "a");
}

const char* Logger::LevelName(LogLevel level) {
    switch (level) {
        case LogLevel::kDebug: return "DEBUG";
        case LogLevel::kInfo:  return "INFO ";
        case LogLevel::kWarn:  return "WARN ";
        case LogLevel::kError: return "ERROR";
        case LogLevel::kFatal: return "FATAL";
    }
    return "UNKWN";
}

const char* Logger::BaseName(const char* path) {
    if (!path) return "";
    const char* slash = std::strrchr(path, '/');
    return slash ? (slash + 1) : path;
}

void Logger::Log(LogLevel level, const char* file, int line, const char* fmt, ...) {
    if (level < min_level_.load(std::memory_order_relaxed)) {
        return;
    }

    int64_t now_ms = TimeUtil::NowMs();
    std::string time_str = TimeUtil::FormatDateTimeMs(now_ms);
    std::string today = time_str.substr(0, 10);

    char msg_buf[2048];
    va_list args;
    va_start(args, fmt);
    std::vsnprintf(msg_buf, sizeof(msg_buf), fmt, args);
    va_end(args);

    char line_buf[2304];
    std::snprintf(line_buf, sizeof(line_buf), "[%s][%s][%s:%d] %s\n",
                  time_str.c_str(), LevelName(level), BaseName(file), line, msg_buf);

    std::lock_guard<std::mutex> lock(mutex_);
    if (initialized_) {
        RotateIfNeededLocked(today);
        if (server_fp_) {
            std::fputs(line_buf, server_fp_);
            // WARN 及以上立即落盘，避免崩溃时丢失关键报错现场
            if (level >= LogLevel::kWarn) {
                std::fflush(server_fp_);
            }
        }
    }

    if (console_output_ || !initialized_) {
        FILE* out = (level >= LogLevel::kError) ? stderr : stdout;
        std::fputs(line_buf, out);
        if (level >= LogLevel::kWarn) {
            std::fflush(out);
        }
    }
}

void Logger::Audit(int server_id, int64_t user_id, const char* action, const char* fmt, ...) {
    int64_t now_ms = TimeUtil::NowMs();
    std::string time_str = TimeUtil::FormatDateTimeMs(now_ms);
    std::string today = time_str.substr(0, 10);

    char detail_buf[2048];
    va_list args;
    va_start(args, fmt);
    std::vsnprintf(detail_buf, sizeof(detail_buf), fmt, args);
    va_end(args);

    char line_buf[2304];
    std::snprintf(line_buf, sizeof(line_buf),
                  "[%s][AUDIT] svr=%d | uid=%lld | action=%s | %s\n",
                  time_str.c_str(), server_id, static_cast<long long>(user_id),
                  action ? action : "", detail_buf);

    std::lock_guard<std::mutex> lock(mutex_);
    if (initialized_) {
        RotateIfNeededLocked(today);
        if (audit_fp_) {
            std::fputs(line_buf, audit_fp_);
            // 审计日志直接刷盘，确保玩家资产与操作轨迹不丢失
            std::fflush(audit_fp_);
        }
    }

    if (console_output_ || !initialized_) {
        std::fputs(line_buf, stdout);
        std::fflush(stdout);
    }
}

}  // namespace game::core
