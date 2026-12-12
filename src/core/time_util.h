#pragma once

#include <cstdint>
#include <string>

namespace game::core {

// 业务友好的本地日历时间结构（按服务器部署机房的系统时区解析）
struct DateTime {
    int year = 0;     // 完整年份，如 2026
    int month = 0;    // 月份 1..12
    int day = 0;      // 几号 1..31
    int hour = 0;     // 小时 0..23
    int minute = 0;   // 分钟 0..59
    int second = 0;   // 秒   0..59
    int weekday = 0;  // 周几 1..7 (1=周一, 2=周二, ..., 7=周日)
    int yday = 0;     // 一年中的第几天 1..366
};

class TimeUtil {
public:
    // Unix UTC 秒级时间戳（用于入库 BIGINT 字段与协议传输）
    static int64_t NowSec();

    // Unix UTC 毫秒级时间戳
    static int64_t NowMs();

    // 单调递增毫秒时钟（不受系统改时间/NTP回拨影响，专用于定时器与帧耗统计）
    static int64_t SteadyMs();

    // 按当前服务器所在机房的系统时区解析为完整日历结构
    static DateTime GetDateTime(int64_t unix_sec);
    static DateTime NowDateTime();

    // 获取周几：1=周一, ..., 7=周日
    static int GetWeekday(int64_t unix_sec);

    // 获取当月几号：1..31
    static int GetDayOfMonth(int64_t unix_sec);

    // 获取 YYYYMMDD 整数日期键（如 20261212，适合每日签到/限购 key）
    static int GetDateInt(int64_t unix_sec);

    // 将服务器本地时区的年月日时分秒转为 Unix 秒级时间戳（适合解析活动配置时间）
    static int64_t MakeTimestamp(int year, int month, int day,
                                 int hour = 0, int minute = 0, int second = 0);

    // 获取当天逻辑起始时间戳（reset_offset_sec=0 表示 0 点，18000 表示凌晨 5 点刷新）
    static int64_t GetDayStartSec(int64_t unix_sec, int reset_offset_sec = 0);

    // 获取本周一逻辑起始时间戳（周一为一周起点）
    static int64_t GetWeekStartSec(int64_t unix_sec, int reset_offset_sec = 0);

    // 获取本月 1 号 0 点时间戳
    static int64_t GetMonthStartSec(int64_t unix_sec);

    // 跨天 / 跨周 / 跨月判定
    static bool IsSameDay(int64_t ts1_sec, int64_t ts2_sec, int reset_offset_sec = 0);
    static bool IsSameWeek(int64_t ts1_sec, int64_t ts2_sec, int reset_offset_sec = 0);
    static bool IsSameMonth(int64_t ts1_sec, int64_t ts2_sec);

    // 格式化日期: "YYYY-MM-DD"
    static std::string FormatDate(int64_t unix_sec);

    // 格式化完整时间: "YYYY-MM-DD HH:MM:SS.mmm"
    static std::string FormatDateTimeMs(int64_t unix_ms);
};

}  // namespace game::core
