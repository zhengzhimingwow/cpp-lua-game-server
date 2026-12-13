// 离线验证《都市搞笑动物大乱斗》M1 战斗引擎、升级三选一、体力懒恢复与真实 Protobuf 编解码。
#include "client/messages.pb.h"
#include "core/timer.h"
#include "db/config_manager.h"
#include "script/lua_engine.h"
#include "script/lua_protobuf.h"

extern "C" {
#include "lauxlib.h"
#include "lua.h"
}

#include <cstdio>
#include <cstdlib>
#include <string>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (false)

namespace {

// 暴露一个仅限测试用的 Protobuf 往返校验函数：把 Lua 表按真实 client proto 编码再解码校验。
int L_VerifyProto(lua_State* L) {
    const char* name = luaL_checkstring(L, 1);
    luaL_checktype(L, 2, LUA_TTABLE);
    const std::string full = std::string("game.client.") + name;
    const auto* desc = google::protobuf::DescriptorPool::generated_pool()->FindMessageTypeByName(full);
    if (!desc) return luaL_error(L, "unknown proto %s", full.c_str());
    const auto* proto = google::protobuf::MessageFactory::generated_factory()->GetPrototype(desc);
    if (!proto) return luaL_error(L, "missing prototype %s", full.c_str());

    std::string error;
    auto msg = game::script::ReadProto(L, 2, *proto, error);
    if (!msg) return luaL_error(L, "ReadProto(%s) failed: %s", name, error.c_str());
    std::string bytes;
    if (!msg->SerializeToString(&bytes)) return luaL_error(L, "Serialize(%s) failed", name);
    auto decoded = std::unique_ptr<google::protobuf::Message>(proto->New());
    if (!decoded->ParseFromString(bytes)) return luaL_error(L, "Parse(%s) failed", name);
    if (!game::script::PushProto(L, *decoded, error)) {
        return luaL_error(L, "PushProto(%s) failed: %s", name, error.c_str());
    }
    return 1;
}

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
    const auto snapshot = engine.Config();
    CHECK(snapshot && snapshot->version == 1);
    const auto& species = snapshot->Get<game::db::generated::SSpecies>();
    CHECK(species.Rows().size() == 1 && species.Find(7));
    const auto* first = snapshot->Get<game::db::generated::SPveStage>().Find(1);
    CHECK(first && first->stage_id == 1 && first->boss_species_id == 7);
    Run(L, "assert(cpp.config_version() == 1)");
    Run(L, "dofile('" TEST_SCRIPT_DIR "/test_config.lua')");
    lua_pushcfunction(L, &L_VerifyProto);
    lua_setglobal(L, "verify_proto");

    engine.OnConnect(1, "brawl_test_client");
    engine.OnConnect(2, "brawl_test_client_2");
    Run(L, "dofile('" TEST_SCRIPT_DIR "/test_brawl.lua')");

    // 验证热更新 brawl_engine / brawl / pvp / handler 均正常通过校验。
    CHECK(engine.ReloadModule("gamesvr.brawl_engine"));
    CHECK(engine.ReloadModule("gamesvr.brawl"));
    CHECK(engine.ReloadModule("gamesvr.pvp"));
    CHECK(engine.ReloadModule("gamesvr.handler"));

    engine.OnClose(2, "done");
    engine.OnClose(1, "done");
    CHECK(engine.OnShutdown());
    engine.Shutdown();
    std::puts("=== ALL BRAWL M1 TESTS PASSED ===");
}
