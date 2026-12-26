#pragma once

#include <mysql.h>

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

namespace game::db {

struct MysqlConfig {
    std::string host = "127.0.0.1";
    uint16_t port = 3306;
    std::string user = "game_svr";  // 游戏进程使用低权限账号，禁止使用 root
    std::string password;
    std::string database;
    std::string charset = "utf8mb4";
    int connect_timeout_sec = 3;
    int read_timeout_sec = 10;
    int write_timeout_sec = 10;
    int slow_sql_ms = 100;  // 超过该耗时打印慢 SQL 告警
};

// 普通 SQL 只接受编译期字面量。动态表由 SnapshotPlan 用已校验的表结构选择列。
class SqlTemplate {
public:
    template <std::size_t N>
    consteval SqlTemplate(const char (&sql)[N]) : text_(std::string_view(sql, N - 1)) {
        // 直接检查输入，避免 GCC 13 在常量求值时对构造中的 variant 调用 get_if。
        if (sql[N - 1] != '\0') throw "Invalid SQL template";
        for (std::size_t i = 0; i + 1 < N; ++i) {
            if (sql[i] == '\0') throw "Invalid SQL template";
        }
    }

    constexpr std::string_view Text() const {
        if (auto* literal = std::get_if<std::string_view>(&text_)) return *literal;
        return std::get<std::string>(text_);
    }

private:
    friend class SnapshotPlan;
    friend class RankSqlBuilder;
    friend class MailSqlBuilder;
    // 生成的模板随异步请求持有，不能引用主线程的临时字符串。
    explicit SqlTemplate(std::string&& owned) : text_(std::move(owned)) {}
    std::variant<std::string_view, std::string> text_;
};

// SQL 参数：只允许整数与字符串（对应字段白名单 INT / BIGINT / VARCHAR）
// - 整数按十进制输出，字符串在执行连接上按字节长度转义并加单引号
// - 刻意不支持 uint64_t（超出 BIGINT 有符号范围会出错），需要时请显式转换为 int64_t
class SqlParam {
public:
    SqlParam(int v) : is_int_(true), int_val_(v) {}
    SqlParam(unsigned int v) : is_int_(true), int_val_(static_cast<int64_t>(v)) {}
    SqlParam(long v) : is_int_(true), int_val_(static_cast<int64_t>(v)) {}
    SqlParam(long long v) : is_int_(true), int_val_(static_cast<int64_t>(v)) {}
    SqlParam(const char* v) : is_int_(false), str_val_(v ? v : "") {}
    SqlParam(std::string v) : is_int_(false), str_val_(std::move(v)) {}
    SqlParam(std::string_view v) : is_int_(false), str_val_(v) {}
    SqlParam(bool) = delete;  // 防止 bool 被静默当成 0/1

    bool IsInt() const { return is_int_; }
    int64_t IntVal() const { return int_val_; }
    const std::string& StrVal() const { return str_val_; }

private:
    bool is_int_ = true;
    int64_t int_val_ = 0;
    std::string str_val_;
};

using SqlParams = std::vector<SqlParam>;

struct SqlStatement {
    SqlTemplate sql;
    SqlParams params;
};

// 查询结果（统一以字符串返回，NULL 返回空串）
struct QueryResult {
    std::vector<std::string> columns;
    std::vector<std::vector<std::string>> rows;

    // 按列名查找下标，找不到返回 -1
    int ColumnIndex(std::string_view name) const;
};

// 单个 MySQL 连接封装（非线程安全：一个连接只能被一个线程使用）
//
// 防注入规则：
// 1. GameSvr 和 World 共用 Execute / Query，所有动态值一律用 ? 占位：
//      conn.Execute("UPDATE d_user_item SET quantity = ? WHERE user_id = ? AND item_id = ?", {n, uid, id});
// 2. 仅使用代码预定义的模板或 SnapshotPlan 根据已登记表和列生成的模板。连接不开启多语句模式。
// 3. 模板禁止字符串字面量、反斜杠、注释和分号。发送前检查操作类型与占位符数量。
class MysqlConn {
public:
    explicit MysqlConn(MysqlConfig cfg);
    ~MysqlConn();

    MysqlConn(const MysqlConn&) = delete;
    MysqlConn& operator=(const MysqlConn&) = delete;

    // 在启动 DBProxy 工作线程之前初始化客户端库。独立连接也会自动调用。
    static bool InitLibrary();
    bool Connect();
    void Close();
    // 由持有连接的线程在空闲时调用。探活失败时重建会话。
    bool KeepAlive();
    // 建连时读取的会话空闲超时，读取失败返回 0。
    uint32_t SessionWaitTimeoutSec() const { return wait_timeout_sec_; }
    bool IsConnected() const { return mysql_ != nullptr; }

    // 参数化写操作（INSERT / UPDATE / DELETE），返回影响行数；失败返回 -1
    // 断线策略：2006(未发出) 自动重连并重试一次；2013(执行中断线) 只重连不重试，防止重复写入
    int64_t Execute(const SqlTemplate& sql, const SqlParams& params = {});
    // 按顺序执行单行 INSERT。失败立即返回 -1，前面已自动提交的行保留。
    int64_t InsertRows(const std::vector<SqlStatement>& inserts);

    // 参数化查询；失败返回 false。查询幂等，断线自动重连并重试一次
    bool Query(const SqlTemplate& sql, const SqlParams& params, QueryResult& out);
    bool Query(const SqlTemplate& sql, QueryResult& out) { return Query(sql, {}, out); }

    // 当前连接在 MySQL 服务端的线程 ID（用于排查与测试）
    uint64_t ServerThreadId() const;

    unsigned int LastErrno() const { return last_errno_; }
    const std::string& LastError() const { return last_error_; }

private:
    bool InitSession();
    // out 为空表示写操作。成功返回影响行数或查询行数，失败返回 -1。
    int64_t RunQuoted(const SqlTemplate& sql, const SqlParams& params, QueryResult* out);
    int64_t RunOnce(std::string_view sql, const SqlParams& params, QueryResult* out);
    bool Reconnect();
    void RecordBindError(std::string_view sql_tpl, const std::string& reason);
    static bool IsConnLost(unsigned int err);

    MysqlConfig cfg_;
    MYSQL* mysql_ = nullptr;
    uint32_t wait_timeout_sec_ = 0;
    unsigned int last_errno_ = 0;
    std::string last_error_;
};

}  // namespace game::db
