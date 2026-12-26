// 使用真实入口、Lua VM 与时钟桥接。依赖图和热更夹具只存在于当前测试中。
#include "script/lua_engine.h"

extern "C" {
#include "lauxlib.h"
#include "lua.h"
}

#include <cstdio>
#include <cstdlib>
#include <string_view>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (false)

static void Run(lua_State* L, const char* code) {
    CHECK(lua_gettop(L) == 0);
    if (luaL_dostring(L, code) != LUA_OK) {
        std::fprintf(stderr, "%s failed: %s\n", code, lua_tostring(L, -1));
        std::exit(1);
    }
    CHECK(lua_gettop(L) == 0);
}

int main(int argc, char** argv) {
    game::core::TimerManager timers;
    game::script::LuaEngine engine;
    if (argc == 2) {
        const std::string_view suite(argv[1]);
        CHECK(suite == "--players" || suite == "--events" || suite == "--monitor" ||
              suite == "--items" || suite == "--counters" || suite == "--behavior" ||
              suite == "--rank" || suite == "--quest" || suite == "--auth");
        unsetenv("GAME_SERVER_IDS");
        CHECK(engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers));
        if (suite == "--auth") {
            Run(engine.State(), "dofile('" TEST_SCRIPT_DIR "/test_auth.lua')");
            CHECK(engine.OnShutdown());
            engine.Shutdown();
            std::puts("=== ALL AUTH TESTS PASSED ===");
            return 0;
        }
        if (suite == "--quest") {
            Run(engine.State(), "dofile('" TEST_SCRIPT_DIR "/test_quest.lua')");
            CHECK(engine.OnShutdown());
            engine.Shutdown();
            std::puts("=== ALL QUEST TESTS PASSED ===");
            return 0;
        }
        if (suite == "--rank") {
            Run(engine.State(), "dofile('" TEST_SCRIPT_DIR "/test_rank.lua')");
            CHECK(engine.OnShutdown());
            engine.Shutdown();
            std::puts("=== ALL RANK TESTS PASSED ===");
            return 0;
        }
        if (suite == "--behavior") {
            Run(engine.State(), "dofile('" TEST_SCRIPT_DIR "/test_player_behavior.lua')");
            CHECK(engine.OnShutdown());
            engine.Shutdown();
            std::puts("=== ALL BEHAVIOR TESTS PASSED ===");
            return 0;
        }
        if (suite == "--counters") {
            Run(engine.State(), "dofile('" TEST_SCRIPT_DIR "/test_player_counters.lua')");
            CHECK(engine.OnShutdown());
            engine.Shutdown();
            std::puts("=== ALL COUNTER TESTS PASSED ===");
            return 0;
        }
        if (suite == "--items") {
            Run(engine.State(), "dofile('" TEST_SCRIPT_DIR "/test_player_items.lua')");
            CHECK(engine.OnShutdown());
            engine.Shutdown();
            std::puts("=== ALL ITEM TESTS PASSED ===");
            return 0;
        }
        if (suite == "--monitor") {
            auto* L = engine.State();
            engine.OnConnect(1, "test");
            Run(L, "cpp.send_proto = function() return true end");
            engine.OnMessage(1, 1103, {});
            engine.OnMessage(1, 1101, {});
            engine.OnMessage(1, 65535, {});
            Run(L, "dofile('" TEST_SCRIPT_DIR "/test_monitor.lua')");
            engine.OnMonitor();
            engine.OnClockEvent("OnMinute", game::core::TimeUtil::GetDateTime(1700000000));
            Run(L, "check_monitor_windows()");
            CHECK(engine.OnShutdown());
            Run(L, "check_monitor_stopped()");
            engine.Shutdown();
            std::puts("=== ALL MONITOR TESTS PASSED ===");
            return 0;
        }
        Run(engine.State(), suite == "--players" ? "dofile('" TEST_SCRIPT_DIR "/test_player_modules.lua')"
                                                 : "dofile('" TEST_SCRIPT_DIR "/test_event.lua')");
        CHECK(engine.OnShutdown());
        Run(engine.State(), suite == "--players" ? "check_players_stopped()" : "check_events_stopped()");
        engine.Shutdown();
        std::puts(suite == "--players" ? "=== ALL PLAYER MODULE TESTS PASSED ===" : "=== ALL EVENT TESTS PASSED ===");
        return 0;
    }
    CHECK(argc == 1);
    setenv("GAME_SERVER_IDS", "0", 1);
    CHECK(!engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers));
    CHECK(!engine.State());

    unsetenv("GAME_SERVER_IDS");
    CHECK(engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers));
    lua_State* L = engine.State();
    Run(L, "dofile('" TEST_SCRIPT_DIR "/test_module_manager.lua')");
    const auto dt = game::core::TimeUtil::GetDateTime(1700000000);
    for (auto name : {"OnSecond", "OnMinute", "OnHour", "OnDay", "OnWeek"}) {
        engine.OnClockEvent(name, dt);
    }
    Run(L, "check_clocks()");
    CHECK(!engine.ReloadModule("gamesvr.modules"));
    CHECK(!engine.OnShutdown());
    CHECK(!engine.OnShutdown());
    engine.OnClockEvent("OnMinute", dt);
    Run(L, "check_shutdown()");
    engine.Shutdown();

    std::puts("=== ALL MODULE MANAGER TESTS PASSED ===");
}
