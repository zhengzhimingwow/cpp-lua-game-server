// MySQL 连接封装测试：Quote 文本协议、参数化读写、防注入、低权限账号、探活和断线重连
// 运行：./build/test_mysql_conn（执行过 sql/init.sql 的本地测试库，可用 MYSQL_UNIX_PORT 指定套接字）
#include "core/logger.h"
#include "db/mysql_conn.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <string>
#include <thread>
#include <type_traits>

#define CHECK(cond)                                                                       \
    do {                                                                                  \
        if (!(cond)) {                                                                    \
            std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #cond, __FILE__, __LINE__); \
            std::exit(1);                                                                 \
        }                                                                                 \
    } while (0)

using game::db::MysqlConfig;
using game::db::MysqlConn;
using game::db::QueryResult;
using game::db::SqlTemplate;

static_assert(!std::is_convertible_v<std::string, SqlTemplate>);
static_assert(!std::is_convertible_v<std::string_view, SqlTemplate>);
static_assert(!std::is_convertible_v<const char*, SqlTemplate>);

// 会话初始化、业务读写和计数查询都应走文本协议。
void CheckTextProtocol(MysqlConn& conn) {
    QueryResult result;
    CHECK(conn.Query("SHOW SESSION STATUS", result));
    auto counter = [&](std::string_view key) {
        for (const auto& row : result.rows) {
            if (row.at(0) == key) return std::stoi(row.at(1));
        }
        return -1;
    };
    CHECK(counter("Com_stmt_prepare") == 0);
    CHECK(counter("Com_stmt_execute") == 0);
    CHECK(counter("Com_stmt_close") == 0);
    CHECK(counter("Com_select") > 0);
}

void CheckQuote(MysqlConn& conn) {
    QueryResult data;
    const std::string special = std::string("中文🎮 ? ' \" ; \\ # /* */ -- \t\r\n") +
                                '\0' + '\032' + std::string(512, '\'') + "\\";
    constexpr auto low = std::numeric_limits<int64_t>::min();
    constexpr auto high = std::numeric_limits<int64_t>::max();
    CHECK(conn.Query("  select ? AS a, ? AS b, ? AS c, ? AS d, ? AS e, 1-? AS diff",
                     {special, "", low, high, "literal ?", -2}, data));
    CHECK(data.rows.size() == 1 && data.columns.size() == 6);
    CHECK(data.rows[0][0] == special && data.rows[0][1].empty());
    CHECK(data.rows[0][2] == std::to_string(low) && data.rows[0][3] == std::to_string(high));
    CHECK(data.rows[0][4] == "literal ?" && data.rows[0][5] == "3");
    CHECK(conn.Query("SELECT ? AS `v`", {"x' OR '1'='1"}, data));
    CHECK(data.rows.at(0).at(0) == "x' OR '1'='1");
}

// 模板由 C++ 或 SnapshotPlan 提供。歧义占位符、注释和会话字符集修改必须在发包前拒绝。
void CheckInvalidTemplates(MysqlConn& conn) {
    QueryResult data;
    auto reject = [&](SqlTemplate sql) {
        CHECK(!conn.Query(sql, {123}, data));
        CHECK(conn.LastErrno() == 0 && !conn.LastError().empty() && data.rows.empty());
    };
    reject("SELECT ? AS `name?`");
    reject("SELECT `?`");
    reject("SELECT ? /* comment */");
    reject("SELECT 1 -- ?");
    reject("SELECT 1 # ?");
    reject("SELECT _utf8mb4?");
    reject("SELECT ?suffix");
    reject("SELECT ??");
    reject("SET @wrong_method = ?");
    CHECK(conn.Execute("SELECT ?", {1}) == -1 && conn.LastErrno() == 0);
    CHECK(conn.Execute("START TRANSACTION") == -1 && conn.LastErrno() == 0);
    CHECK(conn.Execute("BEGIN") == -1 && conn.LastErrno() == 0);
    CHECK(conn.Execute("COMMIT") == -1 && conn.LastErrno() == 0);
    CHECK(conn.Execute("ROLLBACK") == -1 && conn.LastErrno() == 0);
    CHECK(conn.Execute("SET NAMES latin1") == -1 && conn.LastErrno() == 0);
    CHECK(conn.Execute("SET @@session.character_set_client = ?", {"latin1"}) == -1);
    CHECK(conn.Execute("SET @test_quote = ?", {"before"}) == 0);
    CHECK(conn.Execute("SET @test_quote = ?", {"after", 1}) == -1);
    CHECK(conn.Query("SELECT @test_quote", data) && data.rows.at(0).at(0) == "before");
}

void KillSession(const MysqlConfig& cfg, uint64_t id) {
    MysqlConn killer(cfg);
    CHECK(killer.Connect());
    CHECK(killer.Execute("KILL CONNECTION ?", {static_cast<int64_t>(id)}) >= 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
}

int main() {
    game::core::Logger::Instance().Init("logs", "test_mysql");

    MysqlConfig cfg;
    cfg.user = "game_svr";
    cfg.password = "game_svr_dev_pwd";
    cfg.database = "game_svr_db";
    const char* socket = std::getenv("MYSQL_UNIX_PORT");
    if (socket) cfg.host = "localhost";

    MysqlConn conn(cfg);
    CHECK(conn.Connect());

    constexpr int kTestServer = 999;
    constexpr int kOtherServer = 998;
    constexpr long long kTestUid = 999000000000001LL;
    constexpr long long kOtherUid = 998000000000001LL;
    QueryResult res;
    if (socket) {
        CHECK(conn.Query("SELECT @@socket", res));
        CHECK(res.rows.at(0).at(0) == socket);
    }
    CheckQuote(conn);
    CheckInvalidTemplates(conn);
    CheckTextProtocol(conn);
    CHECK(conn.SessionWaitTimeoutSec() > 0);

    // 0. 权限检查在测试事务外完成，避免 DDL 隐式提交。业务账号无建表权限。
    if (conn.Execute("CREATE TABLE d_perm_check (id INT)") != -1) {
        conn.Execute("DROP TABLE d_perm_check");
        CHECK(!"game_svr account must NOT have CREATE privilege");
    }
    CHECK(conn.LastErrno() == 1142);
    // 只操作本次插入的行，连接关闭时自动回滚，禁止整服清表。
    CHECK(conn.Execute("SET autocommit = 0") >= 0);

    // 1. 不同区服允许相同账号，角色名中的 SQL 字符必须原样保存。
    const std::string tricky_name = "O'Brien\"; DROP TABLE d_user; -- \\";
    constexpr SqlTemplate insert_user =
        "INSERT INTO d_user (user_id, server_id, account, name, create_time, updated_at) "
        "VALUES (?, ?, ?, ?, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())";
    CHECK(conn.Execute(insert_user, {kTestUid, kTestServer, "test_acc", tricky_name}) == 1);
    CHECK(conn.Execute(insert_user, {kOtherUid, kOtherServer, "test_acc", "跨服玩家"}) == 1);

    CHECK(conn.Query("SELECT name, level FROM d_user WHERE user_id = ?", {kTestUid}, res));
    CHECK(res.rows.size() == 1);
    CHECK(res.rows[0][res.ColumnIndex("name")] == tricky_name);
    CHECK(res.rows[0][res.ColumnIndex("level")] == "0");  // 业务创角才初始化为 1

    // 2. 跨服传入的账号始终是一个值，不改变查询条件。
    constexpr SqlTemplate find_user = "SELECT user_id FROM d_user WHERE server_id = ? AND account = ?";
    CHECK(conn.Query(find_user, {kTestServer, "test_acc"}, res));
    CHECK(res.rows.size() == 1 && res.rows[0][0] == std::to_string(kTestUid));
    CHECK(conn.Query(find_user, {kOtherServer, "test_acc"}, res));
    CHECK(res.rows.size() == 1 && res.rows[0][0] == std::to_string(kOtherUid));
    CHECK(conn.Query(find_user, {kTestServer, "x' OR '1'='1"}, res));
    CHECK(res.rows.empty());

    // 3. 按全局 UID 和物品编号更新，另一个区服同账号的角色不受影响。
    CHECK(conn.Execute("INSERT INTO d_user_item (user_id, item_id) VALUES (?, 1), (?, 1)",
                       {kTestUid, kOtherUid}) == 2);
    constexpr SqlTemplate add_gold =
        "UPDATE d_user_item SET quantity = quantity + ? WHERE user_id = ? AND item_id = 1";
    CHECK(conn.Execute(add_gold, {100, kTestUid}) == 1);
    CHECK(conn.Query("SELECT quantity FROM d_user_item WHERE user_id = ? AND item_id = 1", {kOtherUid}, res));
    CHECK(res.rows.at(0).at(0) == "0");
    CHECK(conn.Query("SELECT quantity FROM d_user_item WHERE user_id = ? AND item_id = 1", {kTestUid}, res));
    CHECK(res.rows[0][0] == "100");

    // 4. 唯一键冲突 (server_id, account) -> -1，错误码 1062
    CHECK(conn.Execute("INSERT INTO d_user (user_id, server_id, account, name) VALUES (?, ?, ?, ?)",
                       {kTestUid + 1, kTestServer, "test_acc", "duplicate"}) == -1);
    CHECK(conn.LastErrno() == 1062);
    CHECK(conn.Execute(insert_user, {kTestUid, kTestServer, "test_acc", "duplicate"}) == -1);
    CHECK(conn.LastErrno() == 1062);
    CHECK(conn.Execute(insert_user, {kTestUid + 1, kTestServer, "after_error", "ok"}) == 1);

    // 5. 占位符数量与参数不一致 -> 拒绝执行
    CHECK(conn.Execute("UPDATE d_user_item SET quantity = ? WHERE user_id = ? AND item_id = 1", {999}) == -1);
    CHECK(!conn.Query("SELECT ? AS v", {1, 2}, res));
    CHECK(res.rows.empty() && res.columns.empty());
    CHECK(!conn.Query("UPDATE d_user_item SET quantity = ? WHERE user_id = ? AND item_id = 1", {999, kTestUid}, res));
    CHECK(conn.Query("SELECT quantity FROM d_user_item WHERE user_id = ? AND item_id = 1", {kTestUid}, res));
    CHECK(res.rows[0][0] == "100");  // 未被修改

    // 6. 模板中直接拼值（带引号）-> 拒绝执行
    CHECK(conn.Execute("UPDATE d_user SET name = 'hacked' WHERE user_id = ?", {kTestUid}) == -1);
    // 模板中带分号（多语句）-> 拒绝执行
    CHECK(conn.Execute("UPDATE d_user_item SET quantity = ? WHERE user_id = ? AND item_id = 1; SELECT 1", {0, kTestUid}) == -1);
    CHECK(!conn.Query("SELECT 1; SELECT 2", res));

    // 7. 禁用反斜杠转义时仍能按字节往返，包含中文、引号、问号和内嵌 NUL。
    CHECK(conn.Execute("SET SESSION sql_mode = ?", {"STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES,ANSI_QUOTES"}) >= 0);
    CheckQuote(conn);
    std::string name = "跨服?🎮";
    name.push_back('\0');
    name += tricky_name;
    CHECK(conn.Execute("UPDATE d_user SET name = ? WHERE user_id = ?", {name, kTestUid}) == 1);
    CHECK(conn.Query("SELECT name FROM d_user WHERE user_id IN (?, ?) ORDER BY user_id",
                     {kTestUid, kOtherUid}, res));
    CHECK(res.rows.size() == 2 && res.rows[0][0] == "跨服玩家" && res.rows[1][0] == name);
    CHECK(conn.Query(find_user, {kTestServer, "x' OR '1'='1"}, res));
    CHECK(res.rows.empty());

    // 8. 覆盖长列读取、NULL、空串和有符号 BIGINT。
    const std::string long_text = std::string(4096, 'a') + name;
    CHECK(conn.Query("SELECT ? AS v, NULL, ?, CAST(? AS SIGNED)", {long_text, "", -kTestUid}, res));
    CHECK(res.rows.size() == 1 && res.rows[0].size() == 4);
    CHECK(res.rows[0][0] == long_text && res.rows[0][1].empty() && res.rows[0][2].empty());
    CHECK(res.rows[0][3] == std::to_string(-kTestUid));
    CHECK(conn.Execute("DELETE FROM d_user WHERE user_id = ?", {kOtherUid}) == 1);

    CheckTextProtocol(conn);

    // 9. 新会话恢复默认 SQL 模式，查询重试须按新连接重新转义原始参数。
    constexpr SqlTemplate probe = "SELECT ? AS v, CAST(? AS SIGNED)";
    CHECK(conn.Query(probe, {123, 1}, res) && res.rows.at(0).at(0) == "123");
    CHECK(conn.Query(probe, {name, 2}, res) && res.rows.at(0).at(0) == name);
    uint64_t old_tid = conn.ServerThreadId();
    KillSession(cfg, old_tid);
    CHECK(conn.Query(probe, {name, kTestUid}, res));
    CHECK(res.rows[0][0] == name && res.rows[0][1] == std::to_string(kTestUid));
    CHECK(conn.ServerThreadId() != old_tid);
    CHECK(conn.LastErrno() == 0 && conn.LastError().empty());

    // 10. 原连接未提交的数据应已自动回滚。
    CHECK(conn.Query("SELECT user_id FROM d_user WHERE user_id IN (?, ?)", {kTestUid, kOtherUid}, res));
    CHECK(res.rows.empty());

    // 11. 健康探活保留会话，探活失败立即换连接，重新读取连接设置。
    const auto active = conn.ServerThreadId();
    CHECK(conn.KeepAlive() && conn.ServerThreadId() == active);
    KillSession(cfg, active);
    CHECK(conn.KeepAlive() && conn.ServerThreadId() != active);
    CHECK(conn.Query(probe, {"alive", 3}, res) && res.rows.at(0).at(0) == "alive");

    CheckTextProtocol(conn);
    std::printf("=== ALL MYSQL CONN TESTS PASSED (old_tid=%llu new_tid=%llu) ===\n",
                static_cast<unsigned long long>(old_tid),
                static_cast<unsigned long long>(conn.ServerThreadId()));
    game::core::Logger::Instance().Shutdown();
    return 0;
}
