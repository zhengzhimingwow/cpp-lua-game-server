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
#include <cstring>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace {

// 信号可能落在 DB 工作线程，处理器只设置标记。Lua 始终在主线程执行。
static_assert(std::atomic<bool>::is_always_lock_free);
std::atomic<bool> reload_requested{false};
std::atomic<bool> lua_reload_requested{false};
std::atomic<bool> monitor_requested{false};

bool IsModuleName(std::string_view name) {
    if (name == "*") return true;
    bool first = true;
    for (char c : name) {
        if (c == '.' && !first) {
            first = true;
        } else if (c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                   (!first && c >= '0' && c <= '9')) {
            first = false;
        } else {
            return false;
        }
    }
    return !first;
}

bool ReloadLua(game::script::LuaEngine& lua, const std::string& path) {
    // 不跟随清单软链接，不等待 FIFO 写端。检查与读取使用同一个描述符。
    const int fd = ::open(path.c_str(), O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) {
        LOG_ERROR("[HotReload] Cannot open %s", path.c_str());
        return false;
    }
    constexpr int kMaxBytes = 16 * 1024;
    char buffer[kMaxBytes + 1];
    struct stat info{};
    const bool valid = ::fstat(fd, &info) == 0 && S_ISREG(info.st_mode) &&
                       info.st_size > 0 && info.st_size <= kMaxBytes;
    // 多读一字节，长度变化或短读时拒绝整批，避免只发布前半份清单。
    const auto size = valid ? ::read(fd, buffer, sizeof(buffer)) : -1;
    ::close(fd);
    if (size <= 0 || size != info.st_size || std::memchr(buffer, '\0', size)) {
        LOG_ERROR("[HotReload] Expected a regular text file of 1..%d bytes: %s", kMaxBytes, path.c_str());
        return false;
    }

    std::istringstream input(std::string(buffer, size));
    std::vector<std::string> names;
    std::string line;
    for (size_t number = 1; std::getline(input, line); ++number) {
        auto name = std::string_view(line).substr(0, line.find('#'));
        constexpr auto space = " \t\r";
        const auto first = name.find_first_not_of(space);
        if (first == name.npos) continue;
        name = name.substr(first, name.find_last_not_of(space) - first + 1);
        if (!IsModuleName(name)) {
            LOG_ERROR("[HotReload] Invalid module name in %s line %zu", path.c_str(), number);
            return false;
        }
        names.emplace_back(name);
    }
    if (names.empty()) {
        LOG_ERROR("[HotReload] No modules in %s", path.c_str());
        return false;
    }
    return lua.ReloadModules(names);
}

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
        LOG_WARN("[DBProxy] Disabled (GAME_DB_PASSWORD is unset). Character login is unavailable.");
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
        !ReadUnsigned("GAME_DB_KEEPALIVE_SEC", config.keepalive_sec, 0)) {
        LOG_ERROR("[DBProxy] Invalid database settings");
        return false;
    }
    enabled = db.Start(config);
    return enabled;
}

// 停服时先提交所有可写快照，回调仍可能触发读回核对、失败重试或补存新版本。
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
    std::signal(SIGUSR1, [](int) { lua_reload_requested.store(true, std::memory_order_relaxed); });
    std::signal(SIGUSR2, [](int) { monitor_requested.store(true, std::memory_order_relaxed); });
    app.SetTickHook([&db, db_enabled, &lua_engine, list = script_dir + "/reload.list"](int64_t) {
        const bool reload = reload_requested.exchange(false, std::memory_order_relaxed);
        if (reload) {
            const bool ok = lua_engine.ReloadModule("gamesvr.handler");
            LOG_INFO("[HotReload] SIGHUP gamesvr.handler ok=%d", ok);
            game::core::Logger::Instance().Flush();
        }
        if (lua_reload_requested.exchange(false, std::memory_order_relaxed)) {
            const bool ok = ReloadLua(lua_engine, list);
            LOG_INFO("[HotReload] SIGUSR1 ok=%d", ok);
            game::core::Logger::Instance().Flush();
        }
        if (monitor_requested.exchange(false, std::memory_order_relaxed)) {
            lua_engine.OnMonitor();
            game::core::Logger::Instance().Flush();
        }
        if (db_enabled) {
            db.Poll();
            lua_engine.TickConfig(reload);
        }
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

    // 监听失败和正常停服共用清理顺序。OnShutdown 和 OnClose 仍可提交存盘。
    auto shutdown = [&lua_engine, &ws_server, &db]() {
        LOG_INFO("[ShutdownHook] Lua OnShutdown -> WebSocket stop -> DB drain -> Lua close");
        const bool notified = lua_engine.OnShutdown();
        ws_server.Stop();
        const bool saved = FlushRecords(lua_engine, db);
        db.Stop();
        lua_engine.Shutdown();
        return notified && saved;
    };
    const char* listen_host = std::getenv("GAME_LISTEN_HOST");
    if (!ws_server.Start(listen_host ? listen_host : "0.0.0.0", listen_port)) {
        shutdown();
        return 1;
    }
    app.SetShutdownHook(shutdown);

    // 3. 网络 Poll 接管主循环空闲等待（收到包 0ms 立即唤醒）
    app.SetWaitHook([&ws_server](int timeout_ms) {
        ws_server.Poll(timeout_ms);
    });

    // 4. 自然时钟整点事件转发给 Lua
    app.Timers().OnSecond([&lua_engine](const game::core::DateTime& dt) {
        lua_engine.OnClockEvent("OnSecond", dt);
    });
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

    return app.Run();
}
