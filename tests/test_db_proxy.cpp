// 仅在执行过 sql/init.sql 的测试库运行。可用 MYSQL_UNIX_PORT 指定独立实例。
#include "core/logger.h"
#include "db/user_store.h"
#include "script/lua_engine.h"

extern "C" {
#include "lua.h"
}

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <stdexcept>
#include <thread>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (0)

using namespace game::db;
using namespace std::chrono_literals;

namespace {
constexpr int kServer = 12345;
constexpr int64_t kUid = 12345000000000001LL;  // 超过 double 的精确整数范围
constexpr auto kAccepted = SubmitStatus::kAccepted;

void Drain(DBProxy& db) {
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (db.Pending()) {
        CHECK(std::chrono::steady_clock::now() < deadline);
        if (db.Poll(1) == 0) std::this_thread::sleep_for(1ms);
    }
}

void CheckKeepAlive(DBProxyConfig config) {
    config.worker_count = 1;
    config.keepalive_sec = 1;
    DBProxy db;
    CHECK(db.Start(config));
    CHECK(db.AsyncExecute(0, "SET SESSION wait_timeout = 3", {},
                          [](DBResult r) { CHECK(r.ok); }) == kAccepted);
    Drain(db);
    auto session = [&] {
        std::string id;
        CHECK(db.AsyncQuery(0, "SELECT CONNECTION_ID(), @@SESSION.wait_timeout", {},
            [&](DBResult r) {
                CHECK(r.ok && r.data.rows.at(0).at(1) == "3");
                id = r.data.rows.at(0).at(0);
            }) == kAccepted);
        Drain(db);
        CHECK(!id.empty());
        return id;
    };
    const auto before = session();
    // 不调用 Poll，空闲超过 wait_timeout，仍应是原连接且没有占用业务队列。
    std::this_thread::sleep_for(4s);
    CHECK(db.Pending() == 0 && db.Poll() == 0);
    CHECK(session() == before);
    db.Stop();
}

// 用独立连接持有命名锁，确定性地阻塞一个分片，另一个必须能继续读写。
void CheckShards(DBProxy& db, MysqlConn& control) {
    const auto main_thread = std::this_thread::get_id();
    const std::string name = "dbproxy_" + std::to_string(control.ServerThreadId());
    QueryResult result;
    CHECK(control.Query("SELECT GET_LOCK(?, 0)", {name}, result));
    CHECK(result.rows.at(0).at(0) == "1");
    std::vector<int> order;
    std::string slow_id, fast_id;
    CHECK(db.AsyncQuery(kUid, "SELECT GET_LOCK(?, 10), CONNECTION_ID()", {name},
        [&](DBResult r) {
            CHECK(r.ok && r.data.rows.at(0).at(0) == "1");
            CHECK(std::this_thread::get_id() == main_thread);
            slow_id = r.data.rows[0][1];
            order.push_back(1);
        }) == kAccepted);
    CHECK(db.AsyncQuery(kUid, "SELECT RELEASE_LOCK(?), CONNECTION_ID()", {name},
        [&](DBResult r) {
            CHECK(r.ok && r.data.rows.at(0).at(0) == "1");
            CHECK(slow_id == r.data.rows[0][1]);
            order.push_back(2);
        }) == kAccepted);
    CHECK(db.AsyncQuery(kUid + 2, "SELECT CONNECTION_ID()", {}, [&](DBResult r) {
        CHECK(r.ok && r.data.rows.at(0).at(0) == slow_id);
        order.push_back(3);
    }) == kAccepted);
    CHECK(db.AsyncQuery(kUid + 1, "SELECT CONNECTION_ID()", {}, [&](DBResult r) {
        CHECK(r.ok && std::this_thread::get_id() == main_thread);
        fast_id = r.data.rows.at(0).at(0);
        order.push_back(0);
    }) == kAccepted);
    CHECK(db.Pending() == 4 && db.Poll(0) == 0);
    CHECK(db.PeakPending() == 4 && db.PendingByWorker() == std::vector<size_t>({1, 3}));
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (order.empty()) {
        CHECK(std::chrono::steady_clock::now() < deadline);
        if (!db.Poll(1)) std::this_thread::sleep_for(1ms);
    }
    CHECK(order.size() == 1 && order.front() == 0);
    CHECK(db.PeakPending() == 4 && db.PendingByWorker() == std::vector<size_t>({0, 3}));
    CHECK(control.Query("SELECT RELEASE_LOCK(?)", {name}, result));
    CHECK(result.rows.at(0).at(0) == "1");
    Drain(db);
    CHECK((order == std::vector<int>{0, 1, 2, 3}));
    CHECK(slow_id != fast_id);
}

// 连续提交到同一分片，全部入队后才派发回调。已执行但未派发的请求仍计入 Pending。
void CheckBurst(DBProxy& db) {
    constexpr unsigned int count = 2048;
    const auto main_thread = std::this_thread::get_id();
    unsigned int calls = 0;
    for (unsigned int i = 0; i < count; ++i) {
        CHECK(db.AsyncQuery(kUid, "SELECT ?", {i}, [&, i](DBResult r) {
            CHECK(std::this_thread::get_id() == main_thread);
            CHECK(calls == i && r.ok && r.data.rows.at(0).at(0) == std::to_string(i));
            ++calls;
            CHECK(db.Pending() == count - calls);
        }) == kAccepted);
    }
    CHECK(calls == 0 && db.Pending() == count);
    Drain(db);
    CHECK(calls == count && db.Pending() == 0 && db.Poll() == 0);
}

void CheckCallbacks(DBProxy& db) {
    int calls = 0;
    CHECK(db.AsyncQuery(kUid, "SELECT ?", {}, [&](DBResult r) {
        CHECK(!r.ok && !r.error.empty());
        ++calls;
        // 派发前先扣减 Pending，回调中可以继续向同一分片提交任务。
        CHECK(db.Pending() == 1);
        CHECK(db.AsyncQuery(kUid, "SELECT ?", {"new"}, [&](DBResult next) {
            CHECK(next.ok && next.data.rows.at(0).at(0) == "new" && calls == 2);
            ++calls;
        }) == kAccepted);
        CHECK(db.Pending() == 2);
        throw std::runtime_error("expected callback exception");
    }) == kAccepted);
    SqlParams params{"before"};
    CHECK(db.AsyncQuery(kUid, "SELECT ?", params, [&](DBResult r) {
        CHECK(r.ok && r.data.rows.at(0).at(0) == "before" && calls == 1);
        ++calls;
    }) == kAccepted);
    params = {"after"};
    std::thread wrong_thread([&] {
        CHECK(db.Poll() == 0);
        CHECK(db.AsyncQuery(kUid, "SELECT 1", {}, [](DBResult) {}) == SubmitStatus::kWrongThread);
    });
    wrong_thread.join();
    CHECK(calls == 0 && db.Pending() == 2);
    Drain(db);
    CHECK(calls == 3);
}

void CheckUserAndShutdown(DBProxy& db, MysqlConn& control) {
    using generated::DUser;
    using generated::DUserItem;
    UserStore users(db);
    TableStore<DUserItem> items(db);
    // 仅测试实例的这个分片使用手动提交，连接关闭自动回滚，不清理其他玩家的记录。
    auto success = [](DBResult r) { CHECK(r.ok); };
    CHECK(db.AsyncExecute(kUid, "SET autocommit = 0", {}, success) == kAccepted);
    DUser player{.user_id = kUid, .server_id = kServer, .account = "dbproxy_test", .name = "跨服?'玩家"};
    CHECK(users.Create(player, [](DBResult r) { CHECK(r.ok && r.affected_rows == 1); }) == kAccepted);
    Drain(db);

    DUserItem item{.user_id = kUid, .item_id = 1};
    CHECK(items.Create(item, success) == kAccepted);
    // 应用层可取到原始 MySQL 错误码，当前任务失败不影响后续任务。
    CHECK(db.AsyncExecute(kUid,
        "INSERT INTO d_user (server_id, user_id, account, name) VALUES (?, ?, ?, ?)",
        {kServer, kUid, "duplicate", "duplicate"}, [](DBResult r) {
            CHECK(!r.ok && r.error_code == 1062 && r.affected_rows == -1);
        }) == kAccepted);
    Drain(db);
    CHECK(items.Save({}, {&DUserItem::quantity}, success) == SubmitStatus::kInvalidArgument);
    CHECK(users.Save(player, {}, success) == SubmitStatus::kInvalidArgument);
    CHECK(users.Save(player, {&DUser::user_id}, success) == SubmitStatus::kInvalidArgument);
    CHECK(users.Save(player, {&DUser::exp, &DUser::exp}, success) == SubmitStatus::kInvalidArgument);
    CHECK(users.Save(player, {&DUser::account}, success) == SubmitStatus::kInvalidArgument);
    CHECK(users.Load({.user_id = -1}, success) == SubmitStatus::kInvalidArgument);
    CHECK(db.Pending() == 0);
    item.quantity = 9007199254740993LL;
    player.level = 999;
    CHECK(items.Save(item, {&DUserItem::quantity}, success) == kAccepted);
    CHECK(items.Load({.user_id = kUid, .item_id = 1}, [](DBResult r) {
        auto row = TableStore<DUserItem>::Decode(r.data);
        CHECK(r.ok && row && row->quantity == 9007199254740993LL);
    }) == kAccepted);
    Drain(db);
    CHECK(users.Load({.user_id = kUid}, [](DBResult r) {
        auto row = UserStore::Decode(r.data);
        CHECK(r.ok && row && row->user_id == kUid && row->name == "跨服?'玩家");
        CHECK(row->level == 0 && row->create_time == 0);
    }) == kAccepted);
    Drain(db);

    // 多轮快照与读取交错，读到的必须是紧邻的前一次写入值。
    for (int i = 1; i <= 10; ++i) {
        player.level = i;
        player.exp = i * 5;
        item.quantity = i * 10;
        CHECK(items.Save(item, {&DUserItem::quantity}, success) == kAccepted);
        CHECK(items.Load({.user_id = kUid, .item_id = 1}, [i](DBResult r) {
            const auto row = TableStore<DUserItem>::Decode(r.data);
            CHECK(r.ok && row && row->quantity == i * 10);
        }) == kAccepted);
        Drain(db);
        CHECK(users.Save(player, {&DUser::level, &DUser::exp}, [](DBResult r) {
            CHECK(r.ok && r.affected_rows == 1);
        }) == kAccepted);
        CHECK(users.Load({.user_id = kUid}, [i](DBResult r) {
            const auto row = UserStore::Decode(r.data);
            CHECK(r.ok && row && row->server_id == kServer);
            CHECK(row->level == i && row->exp == i * 5);
        }) == kAccepted);
        Drain(db);
    }

    game::script::LuaEngine lua;
    CHECK(lua.Init(TEST_SCRIPT_DIR, "test_db_proxy.lua", nullptr, nullptr, &db));
    Drain(db);
    CHECK(lua.OnShutdown());
    CHECK(db.Pending() == 2);
    db.Stop();  // 不再调用 Poll，验证 Stop 也会派发所有剩余回调。
    CHECK(db.Pending() == 0);
    lua_getglobal(lua.State(), "db_test_passed");
    CHECK(lua_toboolean(lua.State(), -1));
    lua_pop(lua.State(), 1);
    lua.Shutdown();

    QueryResult res;
    CHECK(control.Query("SELECT user_id FROM d_user WHERE user_id = ?", {kUid}, res));
    CHECK(res.rows.empty());
    CHECK(control.Query("SELECT user_id FROM d_user_item WHERE user_id = ?", {kUid}, res));
    CHECK(res.rows.empty());
}
}  // namespace

int main() {
    CHECK(game::core::Logger::Instance().Init("logs", "test_db_proxy"));
    DBProxyConfig cfg;
    cfg.mysql.database = "game_svr_db";
    cfg.mysql.password = "game_svr_dev_pwd";
    cfg.worker_count = 2;
    const char* socket = std::getenv("MYSQL_UNIX_PORT");
    if (socket) cfg.mysql.host = "localhost";
    MysqlConn control(cfg.mysql);
    CHECK(control.Connect());
    if (socket) {
        QueryResult res;
        CHECK(control.Query("SELECT @@socket", res));
        CHECK(res.rows.at(0).at(0) == socket);
    }

    DBProxy db;
    auto unexpected = [](DBResult) { CHECK(false); };
    CHECK(db.AsyncQuery(kUid, "SELECT 1", {}, unexpected) == SubmitStatus::kNotRunning);
    auto invalid = cfg;
    invalid.worker_count = 0;
    CHECK(!db.Start(invalid));
    invalid = cfg;
    invalid.mysql.database = "dbproxy_missing_test_database";
    CHECK(!db.Start(invalid));
    CHECK(db.Start(cfg));
    CHECK(!db.Start(cfg));
    CHECK(db.AsyncQuery(-1, "SELECT 1", {}, unexpected) == SubmitStatus::kInvalidArgument);
    CHECK(db.AsyncQuery(kUid, "SELECT 1", {}, {}) == SubmitStatus::kInvalidArgument);
    CheckShards(db, control);
    CheckBurst(db);
    CheckCallbacks(db);
    CheckUserAndShutdown(db, control);
    CHECK(db.AsyncQuery(kUid, "SELECT 1", {}, unexpected) == SubmitStatus::kNotRunning);
    db.Stop();
    CHECK(db.Start(cfg));
    CHECK(db.PeakPending() == 0 && db.PendingByWorker() == std::vector<size_t>({0, 0}));
    bool done = false;
    CHECK(db.AsyncQuery(kUid, "SELECT 1", {}, [&](DBResult r) { done = r.ok; }) == kAccepted);
    db.Stop();
    CHECK(done);
    CheckKeepAlive(cfg);
    std::puts("=== ALL DBPROXY TESTS PASSED ===");
}
