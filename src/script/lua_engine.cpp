#include "script/lua_engine.h"

#include "core/logger.h"

#include <climits>

extern "C" {
#include "lauxlib.h"
#include "lua.h"
#include "lualib.h"
}

namespace game::script {

namespace {
constexpr const char* kEngineRegistryKey = "__game_lua_engine_ptr";
}

LuaEngine::~LuaEngine() {
    Shutdown();
}

LuaEngine* LuaEngine::FromLua(lua_State* L) {
    lua_getfield(L, LUA_REGISTRYINDEX, kEngineRegistryKey);
    auto* engine = static_cast<LuaEngine*>(lua_touserdata(L, -1));
    lua_pop(L, 1);
    return engine;
}

int LuaEngine::TracebackHandler(lua_State* L) {
    const char* msg = lua_tostring(L, 1);
    if (!msg) {
        if (luaL_callmeta(L, 1, "__tostring") && lua_type(L, -1) == LUA_TSTRING) {
            return 1;
        }
        msg = "(error object is not a string)";
    }
    luaL_traceback(L, L, msg, 1);
    return 1;
}

bool LuaEngine::Init(const std::string& script_dir,
                     const std::string& entry_file,
                     game::net::TcpServer* tcp_server,
                     game::core::TimerManager* timers,
                     game::db::DBProxy* db) {
    if (L_) {
        LOG_WARN("[Lua] LuaEngine already initialized.");
        return false;
    }

    tcp_server_ = tcp_server;
    timers_ = timers;

    L_ = luaL_newstate();
    if (!L_) {
        LOG_ERROR("[Lua] Failed to create lua_State.");
        return false;
    }
    luaL_openlibs(L_);
    if (db) InitDatabase(*db);

    // 把 C++ LuaEngine 指针存进 Lua Registry，供 C 函数回调取回
    lua_pushlightuserdata(L_, this);
    lua_setfield(L_, LUA_REGISTRYINDEX, kEngineRegistryKey);

    // 设置 Lua 模块搜索路径 package.path 指向 script_dir
    lua_getglobal(L_, "package");
    lua_getfield(L_, -1, "path");
    const char* old_path = lua_tostring(L_, -1);
    std::string new_path = script_dir + "/?.lua;" + script_dir + "/?/init.lua";
    if (old_path && old_path[0] != '\0') {
        new_path += ";";
        new_path += old_path;
    }
    lua_pop(L_, 1);
    lua_pushlstring(L_, new_path.data(), new_path.size());
    lua_setfield(L_, -2, "path");
    lua_pop(L_, 1);

    RegisterCppModule();

    std::string entry_path = script_dir + "/" + entry_file;
    LOG_INFO("[Lua] Loading entry script: %s", entry_path.c_str());

    lua_pushcfunction(L_, &LuaEngine::TracebackHandler);
    int err_idx = lua_gettop(L_);

    if (luaL_loadfile(L_, entry_path.c_str()) != LUA_OK) {
        LOG_ERROR("[Lua] Load entry failed: %s", lua_tostring(L_, -1));
        lua_pop(L_, 2);
        Shutdown();
        return false;
    }

    if (lua_pcall(L_, 0, 0, err_idx) != LUA_OK) {
        LOG_ERROR("[Lua] Execute entry failed:\n%s", lua_tostring(L_, -1));
        lua_pop(L_, 2);
        Shutdown();
        return false;
    }
    lua_pop(L_, 1);  // pop TracebackHandler

    LOG_INFO("[Lua] Lua 5.4 VM initialized successfully.");
    return true;
}

void LuaEngine::Shutdown() {
    if (!L_) return;

    db_.reset();  // 初始化中途失败时，尚未派发的数据库回调随旧 VM 一起失效
    if (timers_) {
        for (const auto& [tid, ref] : timer_refs_) {
            timers_->Cancel(tid);
            luaL_unref(L_, LUA_REGISTRYINDEX, ref);
        }
    }
    timer_refs_.clear();

    lua_close(L_);
    L_ = nullptr;
    LOG_INFO("[Lua] Lua VM closed.");
}

void LuaEngine::RegisterCppModule() {
    static const luaL_Reg kCppFuncs[] = {
        {"log_debug",        &LuaEngine::L_LogDebug},
        {"log_info",         &LuaEngine::L_LogInfo},
        {"log_warn",         &LuaEngine::L_LogWarn},
        {"log_error",        &LuaEngine::L_LogError},
        {"log_audit",        &LuaEngine::L_LogAudit},
        {"send",             &LuaEngine::L_Send},
        {"close",            &LuaEngine::L_Close},
        {"now_sec",          &LuaEngine::L_NowSec},
        {"now_ms",           &LuaEngine::L_NowMs},
        {"get_datetime",     &LuaEngine::L_GetDateTime},
        {"get_date_int",     &LuaEngine::L_GetDateInt},
        {"is_same_day",      &LuaEngine::L_IsSameDay},
        {"is_same_week",     &LuaEngine::L_IsSameWeek},
        {"add_timer_once",   &LuaEngine::L_AddTimerOnce},
        {"add_timer_repeat", &LuaEngine::L_AddTimerRepeat},
        {"cancel_timer",     &LuaEngine::L_CancelTimer},
        {"db_load_user",     &LuaEngine::L_DbLoadUser},
        {"db_save_user",     &LuaEngine::L_DbSaveUser},
        {"db_insert_user",   &LuaEngine::L_DbInsertUser},
        {"snapshot_tables",  &LuaEngine::L_SnapshotTables},
        {"db_load_record",   &LuaEngine::L_DbLoadRecord},
        {"db_save_record",   &LuaEngine::L_DbSaveRecord},
        {"prepare_ids",      &LuaEngine::L_PrepareIds},
        {"next_id",          &LuaEngine::L_NextId},
        {nullptr,            nullptr},
    };

    luaL_newlib(L_, kCppFuncs);
    lua_setglobal(L_, "cpp");
}

bool LuaEngine::PushGlobalFunc(const char* name) {
    if (!L_) return false;
    lua_pushcfunction(L_, &LuaEngine::TracebackHandler);
    lua_getglobal(L_, name);
    if (!lua_isfunction(L_, -1)) {
        lua_pop(L_, 2);
        return false;
    }
    return true;
}

bool LuaEngine::ProtectedCall(int nargs, int nresults, const char* context) {
    // 栈布局: [..., TracebackHandler, func, arg1, ..., argN]
    int err_idx = lua_gettop(L_) - nargs - 1;
    if (lua_pcall(L_, nargs, nresults, err_idx) != LUA_OK) {
        LOG_ERROR("[Lua] Runtime error in %s:\n%s", context, lua_tostring(L_, -1));
        lua_pop(L_, 1);          // pop error msg
        lua_remove(L_, err_idx); // remove TracebackHandler
        return false;
    }
    lua_remove(L_, err_idx);     // remove TracebackHandler，保留 nresults
    return true;
}

void LuaEngine::PushDateTimeTable(const game::core::DateTime& dt) {
    lua_createtable(L_, 0, 8);
    lua_pushinteger(L_, dt.year);    lua_setfield(L_, -2, "year");
    lua_pushinteger(L_, dt.month);   lua_setfield(L_, -2, "month");
    lua_pushinteger(L_, dt.day);     lua_setfield(L_, -2, "day");
    lua_pushinteger(L_, dt.hour);    lua_setfield(L_, -2, "hour");
    lua_pushinteger(L_, dt.minute);  lua_setfield(L_, -2, "minute");
    lua_pushinteger(L_, dt.second);  lua_setfield(L_, -2, "second");
    lua_pushinteger(L_, dt.weekday); lua_setfield(L_, -2, "weekday");
    lua_pushinteger(L_, dt.yday);    lua_setfield(L_, -2, "yday");
}

void LuaEngine::OnConnect(game::net::ConnId conn_id, const std::string& peer_addr) {
    if (!PushGlobalFunc("OnConnect")) return;
    lua_pushinteger(L_, static_cast<lua_Integer>(conn_id));
    lua_pushlstring(L_, peer_addr.data(), peer_addr.size());
    ProtectedCall(2, 0, "OnConnect");
}

void LuaEngine::OnMessage(game::net::ConnId conn_id, uint16_t msg_id, std::string_view payload) {
    if (!PushGlobalFunc("OnMessage")) return;
    lua_pushinteger(L_, static_cast<lua_Integer>(conn_id));
    lua_pushinteger(L_, static_cast<lua_Integer>(msg_id));
    lua_pushlstring(L_, payload.data(), payload.size());
    ProtectedCall(3, 0, "OnMessage");
}

void LuaEngine::OnClose(game::net::ConnId conn_id, const std::string& reason) {
    if (!PushGlobalFunc("OnClose")) return;
    lua_pushinteger(L_, static_cast<lua_Integer>(conn_id));
    lua_pushlstring(L_, reason.data(), reason.size());
    ProtectedCall(2, 0, "OnClose");
}

void LuaEngine::OnClockEvent(const char* lua_func_name, const game::core::DateTime& dt) {
    if (!PushGlobalFunc(lua_func_name)) return;
    PushDateTimeTable(dt);
    ProtectedCall(1, 0, lua_func_name);
}

bool LuaEngine::OnShutdown() {
    if (!PushGlobalFunc("OnShutdown")) return true;
    return ProtectedCall(0, 0, "OnShutdown");
}

int LuaEngine::FlushRecords() {
    const char* hook = "OnFlushRecords";
    if (!PushGlobalFunc(hook)) {
        hook = "OnFlushPlayers";  // 兼容已有业务入口
        if (!PushGlobalFunc(hook)) return 0;
    }
    if (!ProtectedCall(0, 1, hook)) return -1;
    const auto remaining = lua_isinteger(L_, -1) ? lua_tointeger(L_, -1) : -1;
    lua_pop(L_, 1);
    return remaining >= 0 && remaining <= INT_MAX ? static_cast<int>(remaining) : -1;
}

bool LuaEngine::ReloadModule(const std::string& mod_name) {
    if (!PushGlobalFunc("OnReload")) return false;
    lua_pushlstring(L_, mod_name.data(), mod_name.size());
    if (!ProtectedCall(1, 1, "OnReload")) {
        return false;
    }
    bool ok = lua_toboolean(L_, -1) != 0;
    lua_pop(L_, 1);
    return ok;
}

void LuaEngine::ReleaseTimerRef(game::core::TimerId id) {
    auto it = timer_refs_.find(id);
    if (it != timer_refs_.end()) {
        if (L_) {
            luaL_unref(L_, LUA_REGISTRYINDEX, it->second);
        }
        timer_refs_.erase(it);
    }
}

// ============================================================================
// Lua -> C++ 导出函数实现
// ============================================================================

int LuaEngine::LuaLogImpl(lua_State* L, game::core::LogLevel level) {
    const char* msg = luaL_checkstring(L, 1);

    // 自动提取 Lua 调用处的文件名和行号，便于线上定位脚本问题
    lua_Debug ar{};
    const char* src = "lua";
    int line = 0;
    if (lua_getstack(L, 1, &ar) && lua_getinfo(L, "Sl", &ar)) {
        if (ar.short_src[0] != '\0') src = ar.short_src;
        line = ar.currentline;
    }

    game::core::Logger::Instance().Log(level, src, line, "%s", msg);
    return 0;
}

int LuaEngine::L_LogDebug(lua_State* L) { return LuaLogImpl(L, game::core::LogLevel::kDebug); }
int LuaEngine::L_LogInfo(lua_State* L)  { return LuaLogImpl(L, game::core::LogLevel::kInfo); }
int LuaEngine::L_LogWarn(lua_State* L)  { return LuaLogImpl(L, game::core::LogLevel::kWarn); }
int LuaEngine::L_LogError(lua_State* L) { return LuaLogImpl(L, game::core::LogLevel::kError); }

int LuaEngine::L_LogAudit(lua_State* L) {
    int server_id = static_cast<int>(luaL_checkinteger(L, 1));
    int64_t user_id = static_cast<int64_t>(luaL_checkinteger(L, 2));
    const char* action = luaL_checkstring(L, 3);
    const char* detail = luaL_checkstring(L, 4);
    game::core::Logger::Instance().Audit(server_id, user_id, action, "%s", detail);
    return 0;
}

int LuaEngine::L_Send(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->tcp_server_) {
        lua_pushboolean(L, 0);
        return 1;
    }
    auto conn_id = static_cast<game::net::ConnId>(luaL_checkinteger(L, 1));
    auto msg_id  = static_cast<uint16_t>(luaL_checkinteger(L, 2));
    size_t len = 0;
    const char* data = luaL_checklstring(L, 3, &len);
    bool ok = engine->tcp_server_->Send(conn_id, msg_id, std::string_view(data, len));
    lua_pushboolean(L, ok ? 1 : 0);
    return 1;
}

int LuaEngine::L_Close(lua_State* L) {
    auto* engine = FromLua(L);
    if (engine && engine->tcp_server_) {
        auto conn_id = static_cast<game::net::ConnId>(luaL_checkinteger(L, 1));
        const char* reason = luaL_optstring(L, 2, "lua_close");
        engine->tcp_server_->Close(conn_id, reason);
    }
    return 0;
}

int LuaEngine::L_NowSec(lua_State* L) {
    lua_pushinteger(L, static_cast<lua_Integer>(game::core::TimeUtil::NowSec()));
    return 1;
}

int LuaEngine::L_NowMs(lua_State* L) {
    lua_pushinteger(L, static_cast<lua_Integer>(game::core::TimeUtil::NowMs()));
    return 1;
}

int LuaEngine::L_GetDateTime(lua_State* L) {
    auto* engine = FromLua(L);
    int64_t ts = lua_isnoneornil(L, 1)
                     ? game::core::TimeUtil::NowSec()
                     : static_cast<int64_t>(luaL_checkinteger(L, 1));
    engine->PushDateTimeTable(game::core::TimeUtil::GetDateTime(ts));
    return 1;
}

int LuaEngine::L_GetDateInt(lua_State* L) {
    int64_t ts = lua_isnoneornil(L, 1)
                     ? game::core::TimeUtil::NowSec()
                     : static_cast<int64_t>(luaL_checkinteger(L, 1));
    lua_pushinteger(L, game::core::TimeUtil::GetDateInt(ts));
    return 1;
}

int LuaEngine::L_IsSameDay(lua_State* L) {
    int64_t ts1 = static_cast<int64_t>(luaL_checkinteger(L, 1));
    int64_t ts2 = static_cast<int64_t>(luaL_checkinteger(L, 2));
    int offset  = static_cast<int>(luaL_optinteger(L, 3, 0));
    lua_pushboolean(L, game::core::TimeUtil::IsSameDay(ts1, ts2, offset) ? 1 : 0);
    return 1;
}

int LuaEngine::L_IsSameWeek(lua_State* L) {
    int64_t ts1 = static_cast<int64_t>(luaL_checkinteger(L, 1));
    int64_t ts2 = static_cast<int64_t>(luaL_checkinteger(L, 2));
    int offset  = static_cast<int>(luaL_optinteger(L, 3, 0));
    lua_pushboolean(L, game::core::TimeUtil::IsSameWeek(ts1, ts2, offset) ? 1 : 0);
    return 1;
}

int LuaEngine::L_AddTimerOnce(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->timers_) {
        lua_pushinteger(L, 0);
        return 1;
    }
    int64_t delay_ms = static_cast<int64_t>(luaL_checkinteger(L, 1));
    luaL_checktype(L, 2, LUA_TFUNCTION);

    lua_pushvalue(L, 2);
    int ref = luaL_ref(L, LUA_REGISTRYINDEX);

    // 通过 ID 直接释放引用，避免每次玩家存盘都遍历全部定时器。
    auto id = std::make_shared<game::core::TimerId>();
    auto tid = engine->timers_->AddOnce(delay_ms, [engine, ref, id]() {
        if (!engine->L_) return;
        lua_State* state = engine->L_;
        lua_pushcfunction(state, &LuaEngine::TracebackHandler);
        lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
        engine->ReleaseTimerRef(*id);
        engine->ProtectedCall(0, 0, "LuaTimerOnce");
    });
    *id = tid;
    engine->timer_refs_[tid] = ref;
    lua_pushinteger(L, static_cast<lua_Integer>(tid));
    return 1;
}

int LuaEngine::L_AddTimerRepeat(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->timers_) {
        lua_pushinteger(L, 0);
        return 1;
    }
    int64_t interval_ms = static_cast<int64_t>(luaL_checkinteger(L, 1));
    luaL_checktype(L, 2, LUA_TFUNCTION);

    lua_pushvalue(L, 2);
    int ref = luaL_ref(L, LUA_REGISTRYINDEX);

    auto tid = engine->timers_->AddRepeat(interval_ms, [engine, ref]() {
        if (!engine->L_) return;
        lua_State* state = engine->L_;
        lua_pushcfunction(state, &LuaEngine::TracebackHandler);
        lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
        engine->ProtectedCall(0, 0, "LuaTimerRepeat");
    });

    engine->timer_refs_[tid] = ref;
    lua_pushinteger(L, static_cast<lua_Integer>(tid));
    return 1;
}

int LuaEngine::L_CancelTimer(lua_State* L) {
    auto* engine = FromLua(L);
    if (engine && engine->timers_) {
        auto tid = static_cast<game::core::TimerId>(luaL_checkinteger(L, 1));
        if (engine->timer_refs_.contains(tid)) {
            engine->timers_->Cancel(tid);
            engine->ReleaseTimerRef(tid);
        }
    }
    return 0;
}

}  // namespace game::script
