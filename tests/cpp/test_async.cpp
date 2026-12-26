// 使用真实 Lua VM 和单次定时器，不启动网络或数据库。
#include "core/timer.h"
#include "script/lua_engine.h"

extern "C" {
#include "lauxlib.h"
#include "lua.h"
}

#include <cstdio>
#include <cstdlib>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (false)

namespace {
void Run(lua_State* L, const char* code) {
    CHECK(lua_gettop(L) == 0);
    if (luaL_dostring(L, code) != LUA_OK) {
        std::fprintf(stderr, "%s failed: %s\n", code, lua_tostring(L, -1));
        std::exit(1);
    }
    CHECK(lua_gettop(L) == 0);
}
}  // namespace

int main() {
    unsetenv("GAME_SERVER_IDS");
    game::core::TimerManager timers;
    game::script::LuaEngine engine;
    CHECK(engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers));
    lua_State* L = engine.State();
    engine.OnConnect(1, "first");
    engine.OnConnect(2, "second");
    Run(L, "dofile('" TEST_SCRIPT_DIR "/test_async.lua')");
    CHECK(engine.ReloadModules({"gamesvr.handler", "common.async"}));
    Run(L, "after_reload()");

    // 推进短定时器，等待外部回调的长超时尚未到期。
    CHECK(timers.Tick(game::core::TimeUtil::SteadyMs() + 1000) > 0);
    Run(L, "after_timers()");
    engine.OnClose(1, "disconnect");
    Run(L, "after_disconnect()");
    engine.OnConnect(1, "reused");
    Run(L, "after_reconnect()");

    CHECK(engine.OnShutdown());
    CHECK(timers.NextExpireInMs(game::core::TimeUtil::SteadyMs(), 120000) == 120000);
    CHECK(timers.Tick(game::core::TimeUtil::SteadyMs() + 120000) == 0);
    Run(L, "after_shutdown()");
    engine.Shutdown();
    std::puts("=== ALL ASYNC TESTS PASSED ===");
}
