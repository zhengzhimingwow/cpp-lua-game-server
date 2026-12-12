#include "core/app.h"
#include "core/logger.h"
#include "db/db_proxy.h"
#include "net/ws_server.h"
#include "script/lua_engine.h"

#include <atomic>
#include <charconv>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <string>
#include <string_view>
#include <thread>

namespace {

// 信号可能落在 DB 工作线程，处理器只设置标记。Lua 始终在主线程执行。
static_assert(std::atomic<bool>::is_always_lock_free);
std::atomic<bool> reload_requested{false};

template <class T>
bool ReadUnsigned(const char* name, T& value, unsigned minimum = 1) {
    const char* text = std::getenv(name);
    if (!text) return true;
    const char* end = text + std::string_view(text).size();
    auto [ptr, error] = std::from_chars(text, end, value);
    if (error != std::errc{} || ptr != end || value < minimum) {
        LOG_ERROR("[DBProxy] Invalid setting %s", name);
        return false;
    }
    return true;
}

bool StartDatabase(game::db::DBProxy& db, bool& enabled) {
    const char* password = std::getenv("GAME_DB_PASSWORD");
    if (!password) {
        LOG_INFO("[DBProxy] Disabled (GAME_DB_PASSWORD is unset)");
        return true;
    }
    game::db::DBProxyConfig config;
    config.mysql.password = password;
    config.mysql.database = "game_svr_db";
    if (auto* host = std::getenv("GAME_DB_HOST")) config.mysql.host = host;
    if (auto* user = std::getenv("GAME_DB_USER")) config.mysql.user = user;
    if (auto* name = std::getenv("GAME_DB_NAME")) config.mysql.database = name;
    if (config.mysql.user == "root") {
        LOG_ERROR("[DBProxy] Use a dedicated game account instead of root");
        return false;
    }
    if (config.mysql.password.empty() || config.mysql.user.empty() ||
        config.mysql.host.empty() || config.mysql.database.empty() ||
        !ReadUnsigned("GAME_DB_PORT", config.mysql.port) ||
        !ReadUnsigned("GAME_DB_WORKERS", config.worker_count) ||
        !ReadUnsigned("GAME_DB_QUEUE_CAPACITY", config.queue_capacity) ||
        !ReadUnsigned("GAME_DB_KEEPALIVE_SEC", config.keepalive_sec, 0)) {
        LOG_ERROR("[DBProxy] Invalid database settings");
        return false;
    }
    enabled = db.Start(config);
    return enabled;
}

// 停服分批补交所有动态表的脏记录。先 Stop 会使队列满时被拒绝的任务无法补交。
bool FlushRecords(game::script::LuaEngine& lua, game::db::DBProxy& db) {
    for (;;) {
        const int dirty = lua.FlushRecords();
        if (dirty == 0) return true;
        size_t batch = db.Pending();
        if (dirty < 0 || !batch) {
            LOG_ERROR("[Shutdown] Record snapshots unconfirmed: %d", dirty);
            return false;
        }
        while (batch > 0) {
            const auto count = db.Poll(batch);
            batch -= count;
            if (count == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
    }
}

}  // namespace

int main(int argc, char* argv[]) {
    game::core::AppConfig cfg;
    uint16_t listen_port = 9001;
    std::string script_dir = "scripts";

    if (argc > 1) cfg.app_name = argv[1];
    if (argc > 2) listen_port = static_cast<uint16_t>(std::atoi(argv[2]));
    if (argc > 3) script_dir = argv[3];

    if (!game::core::Logger::Instance().Init(cfg.log_dir, cfg.app_name)) {
        return 1;
    }

    game::core::App app(cfg);
    game::net::WsServer ws_server;
    game::db::DBProxy db;
    game::script::LuaEngine lua_engine;

    // 1. 数据库可选，启用时所有工作线程就绪后才加载 Lua 业务。
    bool db_enabled = false;
    if (!StartDatabase(db, db_enabled)) return 1;
    if (!lua_engine.Init(script_dir, "main.lua", &ws_server, &app.Timers(),
                         db_enabled ? &db : nullptr)) {
        LOG_FATAL("Failed to initialize LuaEngine, aborting startup.");
        return 1;
    }

    std::signal(SIGHUP, [](int) { reload_requested.store(true, std::memory_order_relaxed); });
    app.SetTickHook([&db, db_enabled, &lua_engine](int64_t) {
        if (reload_requested.exchange(false, std::memory_order_relaxed)) {
            const bool ok = lua_engine.ReloadModule("gamesvr.handler");
            LOG_INFO("[HotReload] SIGHUP gamesvr.handler ok=%d", ok);
            game::core::Logger::Instance().Flush();
        }
        if (db_enabled) db.Poll();
    });

    // 2. 由 LuaEngine 校验客户端协议并分发到 Lua 业务层。
    ws_server.SetOnConnect([&lua_engine](game::net::ConnId conn_id, const std::string& peer) {
        lua_engine.OnConnect(conn_id, peer);
    });
    ws_server.SetOnMessage([&lua_engine](game::net::ConnId conn_id, uint16_t msg_id,
                                          std::string_view payload) {
        lua_engine.OnMessage(conn_id, msg_id, payload);
    });
    ws_server.SetOnClose([&lua_engine](game::net::ConnId conn_id, const std::string& reason) {
        lua_engine.OnClose(conn_id, reason);
    });

    const char* listen_host = std::getenv("GAME_LISTEN_HOST");
    if (!ws_server.Start(listen_host ? listen_host : "0.0.0.0", listen_port)) {
        return 1;
    }

    // 3. 网络 Poll 接管主循环空闲等待（收到包 0ms 立即唤醒）
    app.SetWaitHook([&ws_server](int timeout_ms) {
        ws_server.Poll(timeout_ms);
    });

    // 4. 自然时钟整点事件转发给 Lua
    app.Timers().OnMinute([&lua_engine](const game::core::DateTime& dt) {
        lua_engine.OnClockEvent("OnMinute", dt);
    });
    app.Timers().OnHour([&lua_engine](const game::core::DateTime& dt) {
        lua_engine.OnClockEvent("OnHour", dt);
    });
    app.Timers().OnDay([&lua_engine](const game::core::DateTime& dt) {
        lua_engine.OnClockEvent("OnDay", dt);
    });
    app.Timers().OnWeek([&lua_engine](const game::core::DateTime& dt) {
        lua_engine.OnClockEvent("OnWeek", dt);
    });

    // 5. OnShutdown 和 OnClose 仍可提交存盘。DB 回调全部派发后才释放 Lua VM。
    app.SetShutdownHook([&lua_engine, &ws_server, &db]() {
        LOG_INFO("[ShutdownHook] Lua OnShutdown -> WebSocket stop -> DB drain -> Lua close");
        const bool notified = lua_engine.OnShutdown();
        ws_server.Stop();
        const bool saved = FlushRecords(lua_engine, db);
        db.Stop();
        lua_engine.Shutdown();
        return notified && saved;
    });

    return app.Run();
}
