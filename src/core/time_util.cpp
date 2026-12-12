#include "core/time_util.h"

#include <chrono>
#include <cstdio>
#include <ctime>

namespace game::core {

int64_t TimeUtil::NowSec() {
    using namespace std::chrono;
    return duration_cast<seconds>(system_clock::now().time_since_epoch()).count();
}

int64_t TimeUtil::NowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

int64_t TimeUtil::SteadyMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}

DateTime TimeUtil::GetDateTime(int64_t unix_sec) {
    std::time_t t = static_cast<std::time_t>(unix_sec);
    std::tm tm_val{};
    localtime_r(&t, &tm_val);

    DateTime dt;
    dt.year    = tm_val.tm_year + 1900;
    dt.month   = tm_val.tm_mon + 1;
    dt.day     = tm_val.tm_mday;
    dt.hour    = tm_val.tm_hour;
    dt.minute  = tm_val.tm_min;
    dt.second  = tm_val.tm_sec;
    dt.weekday = (tm_val.tm_wday == 0) ? 7 : tm_val.tm_wday;
    dt.yday    = tm_val.tm_yday + 1;
    return dt;
}

DateTime TimeUtil::NowDateTime() {
    return GetDateTime(NowSec());
}

int TimeUtil::GetWeekday(int64_t unix_sec) {
    return GetDateTime(unix_sec).weekday;
}

int TimeUtil::GetDayOfMonth(int64_t unix_sec) {
    return GetDateTime(unix_sec).day;
}

int TimeUtil::GetDateInt(int64_t unix_sec) {
    DateTime dt = GetDateTime(unix_sec);
    return dt.year * 10000 + dt.month * 100 + dt.day;
}

int64_t TimeUtil::MakeTimestamp(int year, int month, int day,
                                int hour, int minute, int second) {
    std::tm tm_val{};
    tm_val.tm_year  = year - 1900;
    tm_val.tm_mon   = month - 1;
    tm_val.tm_mday  = day;
    tm_val.tm_hour  = hour;
    tm_val.tm_min   = minute;
    tm_val.tm_sec   = second;
    tm_val.tm_isdst = -1;  // 自动匹配部署机房的夏令时规则
    return static_cast<int64_t>(std::mktime(&tm_val));
}

int64_t TimeUtil::GetDayStartSec(int64_t unix_sec, int reset_offset_sec) {
    std::time_t t = static_cast<std::time_t>(unix_sec - reset_offset_sec);
    std::tm tm_val{};
    localtime_r(&t, &tm_val);
    tm_val.tm_hour  = 0;
    tm_val.tm_min   = 0;
    tm_val.tm_sec   = 0;
    tm_val.tm_isdst = -1;
    return static_cast<int64_t>(std::mktime(&tm_val)) + reset_offset_sec;
}

int64_t TimeUtil::GetWeekStartSec(int64_t unix_sec, int reset_offset_sec) {
    std::time_t t = static_cast<std::time_t>(unix_sec - reset_offset_sec);
    std::tm tm_val{};
    localtime_r(&t, &tm_val);

    // 将日期回退到本周一（mktime 自动处理跨月/跨年借位）
    int days_from_monday = (tm_val.tm_wday == 0) ? 6 : (tm_val.tm_wday - 1);
    tm_val.tm_mday -= days_from_monday;
    tm_val.tm_hour  = 0;
    tm_val.tm_min   = 0;
    tm_val.tm_sec   = 0;
    tm_val.tm_isdst = -1;
    return static_cast<int64_t>(std::mktime(&tm_val)) + reset_offset_sec;
}

int64_t TimeUtil::GetMonthStartSec(int64_t unix_sec) {
    std::time_t t = static_cast<std::time_t>(unix_sec);
    std::tm tm_val{};
    localtime_r(&t, &tm_val);
    tm_val.tm_mday  = 1;
    tm_val.tm_hour  = 0;
    tm_val.tm_min   = 0;
    tm_val.tm_sec   = 0;
    tm_val.tm_isdst = -1;
    return static_cast<int64_t>(std::mktime(&tm_val));
}

bool TimeUtil::IsSameDay(int64_t ts1_sec, int64_t ts2_sec, int reset_offset_sec) {
    return GetDayStartSec(ts1_sec, reset_offset_sec) ==
           GetDayStartSec(ts2_sec, reset_offset_sec);
}

bool TimeUtil::IsSameWeek(int64_t ts1_sec, int64_t ts2_sec, int reset_offset_sec) {
    return GetWeekStartSec(ts1_sec, reset_offset_sec) ==
           GetWeekStartSec(ts2_sec, reset_offset_sec);
}

bool TimeUtil::IsSameMonth(int64_t ts1_sec, int64_t ts2_sec) {
    DateTime d1 = GetDateTime(ts1_sec);
    DateTime d2 = GetDateTime(ts2_sec);
    return d1.year == d2.year && d1.month == d2.month;
}

std::string TimeUtil::FormatDate(int64_t unix_sec) {
    DateTime dt = GetDateTime(unix_sec);
    char buf[16];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02d", dt.year, dt.month, dt.day);
    return buf;
}

std::string TimeUtil::FormatDateTimeMs(int64_t unix_ms) {
    int64_t sec = unix_ms / 1000;
    int ms = static_cast<int>(unix_ms % 1000);
    if (ms < 0) {
        ms += 1000;
        sec -= 1;
    }

    DateTime dt = GetDateTime(sec);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02d %02d:%02d:%02d.%03d",
                  dt.year, dt.month, dt.day,
                  dt.hour, dt.minute, dt.second, ms);
    return buf;
}

}  // namespace game::core
