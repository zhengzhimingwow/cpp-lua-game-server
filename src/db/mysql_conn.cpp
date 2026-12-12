#include "db/mysql_conn.h"

#include "core/logger.h"
#include "core/time_util.h"

#include <errmsg.h>

#include <algorithm>
#include <charconv>
#include <limits>
#include <memory>

namespace game::db {

namespace {

constexpr unsigned int kErrClientInteractionTimeout = 4031;  // 服务端因空闲超时断开
constexpr size_t kMaxSqlLogLen = 512;

struct MysqlLibrary {
    bool ready = mysql_library_init(0, nullptr, nullptr) == 0;
    ~MysqlLibrary() {
        if (ready) mysql_library_end();
    }
};

// 日志中截断过长 SQL，防止大包刷爆日志
std::string SqlForLog(std::string_view sql) {
    if (sql.size() <= kMaxSqlLogLen) return std::string(sql);
    return std::string(sql.substr(0, kMaxSqlLogLen)) +
           "...(truncated, total=" + std::to_string(sql.size()) + "B)";
}

// 只解析项目约定的单条模板。业务值完全不参与扫描，值里的问号不会成为占位符。
constexpr std::string_view kSpace = " \t\r\n";
constexpr std::string_view kIdentifier =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_";

std::string UpperAscii(std::string_view text) {
    std::string result(text);
    for (char& c : result) {
        if (c >= 'a' && c <= 'z') c -= 'a' - 'A';
    }
    return result;
}

const char* TemplateError(std::string_view sql, size_t count, bool query) {
    const auto first = sql.find_first_not_of(kSpace);
    if (first == sql.npos) return "empty template";
    sql.remove_prefix(first);
    const auto verb = UpperAscii(sql.substr(0, sql.find_first_of(kSpace)));
    // Query 在断线后可能重试，必须在发包前拦住误传的写操作。
    if (query) {
        if (verb != "SELECT" && verb != "SHOW" && verb != "DESCRIBE" && verb != "DESC" &&
            verb != "EXPLAIN") return "unsupported Query statement";
    } else if (verb != "INSERT" && verb != "UPDATE" && verb != "DELETE" && verb != "REPLACE" &&
               verb != "SET" && verb != "KILL" && verb != "CREATE" && verb != "DROP" &&
               verb != "BEGIN" && verb != "START" && verb != "COMMIT" && verb != "ROLLBACK") {
        return "unsupported Execute statement";
    }
    if (verb == "SET") {
        // 连接字符集只能由客户端 API 设置，不能在会话中单独改变服务端的解释方式。
        const auto upper = UpperAscii(sql);
        if (upper.find("NAMES") != sql.npos || upper.find("CHARACTER") != sql.npos ||
            upper.find("CHARSET") != sql.npos || upper.find("COLLATION") != sql.npos) {
            return "use connection configuration for character sets";
        }
    }
    size_t placeholders = 0;
    for (size_t i = 0; i < sql.size(); ++i) {
        const char c = sql[i];
        if (c == '`') {
            const auto end = sql.find('`', i + 1);
            if (end == sql.npos || end == i + 1 ||
                sql.substr(i + 1, end - i - 1).find_first_not_of(kIdentifier) != sql.npos) {
                return "invalid quoted identifier";
            }
            i = end;
        } else if (c == '?') {
            // 占位符须为独立的值，禁止拼接字符集引入符、变量名或标识符。
            constexpr std::string_view delimiters = " \t\r\n(),=<>!+-*/%&|^~";
            if ((i && delimiters.find(sql[i - 1]) == sql.npos) ||
                (i + 1 < sql.size() && delimiters.find(sql[i + 1]) == sql.npos)) {
                return "placeholder must be a standalone value";
            }
            ++placeholders;
        } else if (c == '\'' || c == '"' || c == '\\' || c == ';' || c == '#' || c == '\0' ||
                   (c == '-' && sql.substr(i, 2) == "--") ||
                   (c == '/' && sql.substr(i, 2) == "/*")) {
            return "invalid SQL template, use ? for values";
        }
    }
    return placeholders == count ? nullptr : "placeholder count does not match parameters";
}

// 仅在当前执行连接上转义，重连后须基于原始参数重新生成 SQL。
bool QuoteSql(MYSQL* mysql, std::string_view sql, const SqlParams& params, std::string& out) {
    const auto limit = std::min<size_t>(out.max_size(), std::numeric_limits<unsigned long>::max());
    if (sql.size() > limit) return false;
    size_t capacity = sql.size();
    for (const auto& param : params) {
        const size_t remaining = limit - capacity;
        if (param.IsInt()) {
            if (remaining < 20) return false;
            capacity += 20;
        } else {
            const auto bytes = param.StrVal().size();
            if (remaining < 2 || bytes > (remaining - 2) / 2) return false;
            capacity += 2 * bytes + 2;
        }
    }
    out.reserve(capacity);
    for (const auto& param : params) {
        const auto pos = sql.find('?');
        if (pos == sql.npos) return false;
        out.append(sql.substr(0, pos));
        sql.remove_prefix(pos + 1);
        if (param.IsInt()) {
            char buffer[24];
            const auto [end, error] = std::to_chars(buffer, buffer + sizeof(buffer), param.IntVal());
            if (error != std::errc{}) return false;
            if (*buffer == '-' && !out.empty() && out.back() == '-') out.push_back(' ');
            out.append(buffer, end);
            continue;
        }

        const auto& value = param.StrVal();
        out.push_back('\'');
        const size_t start = out.size();
        // 官方接口需要 2 * length + 1 字节。用右引号替换返回的结尾 NUL。
        out.resize(start + value.size() * 2 + 1);
        const auto len = mysql_real_escape_string_quote(mysql, out.data() + start, value.data(),
                                                        static_cast<unsigned long>(value.size()), '\'');
        if (len > value.size() * 2) return false;
        out.resize(start + len + 1);
        out.back() = '\'';
    }
    out.append(sql);
    return true;
}

}  // namespace

int QueryResult::ColumnIndex(std::string_view name) const {
    for (size_t i = 0; i < columns.size(); ++i) {
        if (columns[i] == name) return static_cast<int>(i);
    }
    return -1;
}

MysqlConn::MysqlConn(MysqlConfig cfg) : cfg_(std::move(cfg)) {}

MysqlConn::~MysqlConn() {
    Close();
}

bool MysqlConn::IsConnLost(unsigned int err) {
    return err == CR_SERVER_GONE_ERROR || err == CR_SERVER_LOST ||
           err == kErrClientInteractionTimeout;
}

bool MysqlConn::InitLibrary() {
    // C++ 保证局部静态对象只初始化一次，所有工作线程退出后再释放。
    static const MysqlLibrary library;
    return library.ready;
}

bool MysqlConn::Connect() {
    if (!InitLibrary()) {
        last_errno_ = 0;
        last_error_ = "mysql_library_init failed";
        LOG_ERROR("[DB] %s", last_error_.c_str());
        return false;
    }
    Close();
    mysql_ = mysql_init(nullptr);
    if (!mysql_) {
        last_errno_ = 0;
        last_error_ = "mysql_init failed (out of memory)";
        LOG_ERROR("[DB] %s", last_error_.c_str());
        return false;
    }

    unsigned int connect_timeout = static_cast<unsigned int>(cfg_.connect_timeout_sec);
    unsigned int read_timeout = static_cast<unsigned int>(cfg_.read_timeout_sec);
    unsigned int write_timeout = static_cast<unsigned int>(cfg_.write_timeout_sec);
    mysql_options(mysql_, MYSQL_OPT_CONNECT_TIMEOUT, &connect_timeout);
    mysql_options(mysql_, MYSQL_OPT_READ_TIMEOUT, &read_timeout);
    mysql_options(mysql_, MYSQL_OPT_WRITE_TIMEOUT, &write_timeout);
    if (mysql_options(mysql_, MYSQL_SET_CHARSET_NAME, cfg_.charset.c_str())) {
        last_errno_ = mysql_errno(mysql_);
        last_error_ = mysql_error(mysql_);
        LOG_ERROR("[DB] Cannot configure connection character set errno=%u", last_errno_);
        Close();
        return false;
    }

    // client_flag = 0：明确不开启 CLIENT_MULTI_STATEMENTS，禁止一次执行多条语句
    constexpr unsigned long kClientFlags = 0;

    int64_t start_ms = game::core::TimeUtil::SteadyMs();
    MYSQL* ok = mysql_real_connect(mysql_, cfg_.host.c_str(), cfg_.user.c_str(),
                                   cfg_.password.c_str(),
                                   cfg_.database.empty() ? nullptr : cfg_.database.c_str(),
                                   cfg_.port, nullptr, kClientFlags);
    int64_t cost = game::core::TimeUtil::SteadyMs() - start_ms;

    // 每条独立写的成功回包都应对应一次提交，尤其是持久化号段的分配。
    if (!ok || mysql_autocommit(mysql_, true)) {
        last_errno_ = mysql_errno(mysql_);
        last_error_ = mysql_error(mysql_);
        LOG_ERROR("[DB] Connect failed %s:%u db=%s user=%s errno=%u err=%s cost=%lldms",
                  cfg_.host.c_str(), cfg_.port, cfg_.database.c_str(), cfg_.user.c_str(),
                  last_errno_, last_error_.c_str(), static_cast<long long>(cost));
        mysql_close(mysql_);
        mysql_ = nullptr;
        return false;
    }

    if (!InitSession()) {
        Close();
        return false;
    }
    cost = game::core::TimeUtil::SteadyMs() - start_ms;
    last_errno_ = 0;
    last_error_.clear();
    LOG_INFO("[DB] Connected %s:%u db=%s user=%s charset=%s server_version=%s thread_id=%llu "
             "protocol=quote cost=%lldms",
             cfg_.host.c_str(), cfg_.port, cfg_.database.c_str(), cfg_.user.c_str(),
             cfg_.charset.c_str(), mysql_get_server_info(mysql_),
             static_cast<unsigned long long>(mysql_thread_id(mysql_)),
             static_cast<long long>(cost));
    return true;
}

void MysqlConn::Close() {
    wait_timeout_sec_ = 0;
    if (mysql_) {
        mysql_close(mysql_);
        mysql_ = nullptr;
    }
}

bool MysqlConn::KeepAlive() {
    if (!mysql_) return Connect();
    const auto id = ServerThreadId();
    if (mysql_ping(mysql_) == 0 && ServerThreadId() == id) return true;
    // 重走完整连接初始化，包括设置字符集和自动提交。
    LOG_WARN("[DB] Keepalive failed thread_id=%llu errno=%u",
             static_cast<unsigned long long>(id), mysql_errno(mysql_));
    return Reconnect();
}

bool MysqlConn::InitSession() {
    // 与保活共用一次查询，确保 Quote 所用的客户端字符集和服务端实际解码方式一致。
    constexpr SqlTemplate sql = "SELECT @@SESSION.wait_timeout, @@SESSION.character_set_client, "
                                "@@SESSION.character_set_connection";
    QueryResult result;
    if (RunOnce(sql.Text(), {}, &result) < 0) return false;
    const char* charset = mysql_character_set_name(mysql_);
    if (!charset || result.rows.size() != 1 || result.rows[0].size() != 3 ||
        result.rows[0][1] != charset || result.rows[0][2] != charset) {
        RecordBindError(sql.Text(), "connection character set mismatch");
        return false;
    }
    const auto& timeout = result.rows[0][0];
    const auto* end = timeout.data() + timeout.size();
    const auto [ptr, error] = std::from_chars(timeout.data(), end, wait_timeout_sec_);
    if (error != std::errc{} || ptr != end) {
        wait_timeout_sec_ = 0;
        LOG_WARN("[DB] Cannot read session wait_timeout, using configured interval");
    }
    return true;
}

bool MysqlConn::Reconnect() {
    LOG_WARN("[DB] Reconnecting to %s:%u db=%s ...",
             cfg_.host.c_str(), cfg_.port, cfg_.database.c_str());
    return Connect();
}

void MysqlConn::RecordBindError(std::string_view sql_tpl, const std::string& reason) {
    last_errno_ = 0;
    last_error_ = reason;
    LOG_ERROR("[DB] SQL validation failed (%s) tpl=%s",
              reason.c_str(), SqlForLog(sql_tpl).c_str());
}

int64_t MysqlConn::Execute(const SqlTemplate& sql, const SqlParams& params) {
    return RunQuoted(sql, params, nullptr);
}

int64_t MysqlConn::InsertRows(const std::vector<SqlStatement>& inserts) {
    if (inserts.empty()) {
        RecordBindError("", "empty insert batch");
        return -1;
    }
    for (const auto& [sql, params] : inserts) {
        auto text = sql.Text();
        const char* error = TemplateError(text, params.size(), false);
        if (error || !text.starts_with("INSERT INTO ")) {
            RecordBindError(text, error ? error : "expected INSERT INTO");
            return -1;
        }
    }
    if (!mysql_ && !Connect()) return -1;
    // 常规 Execute 可能自动重连。事务内只能在原连接上执行，失败时关闭连接回滚。
    try {
        if (RunOnce("START TRANSACTION", {}, nullptr) < 0) {
            Close();
            return -1;
        }
        for (const auto& [sql, params] : inserts) {
            const auto rows = RunOnce(sql.Text(), params, nullptr);
            if (rows != 1) {
                if (rows >= 0) RecordBindError(sql.Text(), "expected one inserted row");
                if (mysql_rollback(mysql_)) Close();
                return -1;
            }
        }
        if (RunOnce("COMMIT", {}, nullptr) < 0) {
            Close();
            return -1;
        }
    } catch (...) {
        Close();
        throw;
    }
    last_errno_ = 0;
    last_error_.clear();
    return static_cast<int64_t>(inserts.size());
}

bool MysqlConn::Query(const SqlTemplate& sql, const SqlParams& params, QueryResult& out) {
    return RunQuoted(sql, params, &out) >= 0;
}

int64_t MysqlConn::RunQuoted(const SqlTemplate& sql, const SqlParams& params, QueryResult* out) {
    if (out) *out = {};
    const std::string_view text = sql.Text();
    if (const char* error = TemplateError(text, params.size(), out != nullptr)) {
        RecordBindError(text, error);
        return -1;
    }
    if (!mysql_ && !Connect()) return -1;

    const int64_t start_ms = game::core::TimeUtil::SteadyMs();
    for (int attempt = 0; attempt < 2; ++attempt) {
        const int64_t rows = RunOnce(text, params, out);
        if (rows >= 0) {
            last_errno_ = 0;
            last_error_.clear();
            const int64_t cost = game::core::TimeUtil::SteadyMs() - start_ms;
            const bool slow = cost >= cfg_.slow_sql_ms;
            // 只记录模板。参数以及可能回显参数的 MySQL 错误详情不写入日志。
            game::core::Logger::Instance().Log(
                slow ? game::core::LogLevel::kWarn : game::core::LogLevel::kDebug,
                __FILE__, __LINE__, "[DB] %s%s cost=%lldms rows=%lld tpl=%s",
                slow ? "Slow SQL " : "", out ? "Query" : "Execute",
                static_cast<long long>(cost), static_cast<long long>(rows), SqlForLog(text).c_str());
            return rows;
        }

        if (out) *out = {};  // 读取中途断线时丢弃不完整的结果集
        if (!IsConnLost(last_errno_)) return -1;
        if (attempt != 0) {
            Close();  // 重试期间再次断线，丢弃当前会话。
            return -1;
        }

        // 写入执行中断线时结果未知，保留原始错误给上层对账，禁止自动重放。
        if (!out && last_errno_ == CR_SERVER_LOST) {
            const auto err = last_errno_;
            auto detail = std::move(last_error_);
            Reconnect();
            last_errno_ = err;
            last_error_ = std::move(detail);
            LOG_WARN("[DB] Write outcome unknown, NOT retrying: tpl=%s", SqlForLog(text).c_str());
            return -1;
        }
        if (!Reconnect()) return -1;
        LOG_WARN("[DB] Retrying SQL after reconnect: tpl=%s", SqlForLog(text).c_str());
    }
    return -1;
}

int64_t MysqlConn::RunOnce(std::string_view sql, const SqlParams& params, QueryResult* out) {
    std::string quoted;
    if (!QuoteSql(mysql_, sql, params, quoted)) {
        RecordBindError(sql, "SQL too long or Quote failed");
        return -1;
    }

    auto fail = [&](const char* stage) -> int64_t {
        last_errno_ = mysql_errno(mysql_);
        last_error_ = mysql_error(mysql_);
        LOG_ERROR("[DB] %s failed errno=%u tpl=%s", stage, last_errno_, SqlForLog(sql).c_str());
        return -1;
    };
    // NO_BACKSLASH_ESCAPES 下文字中可能保留 NUL，收发都必须按字节长度处理。
    if (mysql_real_query(mysql_, quoted.data(), static_cast<unsigned long>(quoted.size()))) {
        return fail("query");
    }
    const auto count = mysql_field_count(mysql_);
    if (count == 0) {
        if (!out) return static_cast<int64_t>(mysql_affected_rows(mysql_));
        RecordBindError(sql, "Query returned no result set");
        return -1;
    }

    std::unique_ptr<MYSQL_RES, decltype(&mysql_free_result)> result(mysql_use_result(mysql_),
                                                                   mysql_free_result);
    if (!result) return fail("use_result");
    if (!out) {
        RecordBindError(sql, "Execute returned a result set");
        return -1;
    }
    auto* fields = mysql_fetch_fields(result.get());
    out->columns.reserve(count);
    for (unsigned int i = 0; i < count; ++i) {
        out->columns.emplace_back(fields[i].name, fields[i].name_length);
    }
    while (MYSQL_ROW values = mysql_fetch_row(result.get())) {
        const auto* lengths = mysql_fetch_lengths(result.get());
        if (!lengths) return fail("fetch_lengths");
        auto& row = out->rows.emplace_back(count);
        for (unsigned int i = 0; i < count; ++i) {
            if (values[i]) row[i].assign(values[i], lengths[i]);
        }
    }
    if (mysql_errno(mysql_)) return fail("fetch");
    return static_cast<int64_t>(out->rows.size());
}

uint64_t MysqlConn::ServerThreadId() const {
    return mysql_ ? static_cast<uint64_t>(mysql_thread_id(mysql_)) : 0;
}

}  // namespace game::db
