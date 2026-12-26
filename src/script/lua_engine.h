#pragma once

#include "core/logger.h"
#include "core/rank_index.h"
#include "core/time_util.h"
#include "core/timer.h"
#include "db/snapshot_table.h"
#include "net/ws_server.h"

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

struct lua_State;

namespace game::db {
class ConfigManager;
struct ConfigSnapshot;
class DBProxy;
struct DBResult;
namespace generated { struct DUser; }
}

namespace game::script {

// Lua 5.4 虚拟机封装：
// 1. 导出 C++ 高性能底层能力给 Lua（日志/审计、网络收发、日历时间、定时器）
// 2. 统一通过 lua_pcall + traceback 安全调用 Lua 业务入口，任何脚本报错绝不拖崩 C++ 主进程
// 3. 配合 scripts/main.lua 支持数据与逻辑分离的不停机模块热更新
class LuaEngine {
public:
    LuaEngine();
    ~LuaEngine();

    LuaEngine(const LuaEngine&) = delete;
    LuaEngine& operator=(const LuaEngine&) = delete;

    // 仅允许服务端在启动 Lua 之前登记可定时存盘的动态表。
    bool RegisterSnapshotTable(game::db::SnapshotTable table);

    bool Init(const std::string& script_dir,
              const std::string& entry_file,
              game::net::WsServer* ws_server,
              game::core::TimerManager* timers,
              game::db::DBProxy* db = nullptr);

    void Shutdown();

    // 网络生命周期转发给 Lua 全局入口函数
    void OnConnect(game::net::ConnId conn_id, const std::string& peer_addr);
    void OnMessage(game::net::ConnId conn_id, uint16_t msg_id, std::string_view payload);
    void OnClose(game::net::ConnId conn_id, const std::string& reason);

    // 自然时钟整点回调转发给 Lua
    void OnClockEvent(const char* lua_func_name, const game::core::DateTime& dt);
    void OnMonitor();

    // 每次初始化只通知一次，重复调用返回首次结果。Shutdown 也会补发未执行的通知。
    bool OnShutdown();
    // 主线程停服期间仍允许提交存盘，返回尚未确认的记录数，脚本错误返回 -1。
    int FlushRecords();

    // 整批交给 Lua 校验、排序和发布，单模块入口使用同一流程。
    bool ReloadModules(const std::vector<std::string>& names);
    bool ReloadModule(const std::string& mod_name);
    // 在主循环派发 DB 回包后检查配置批次，发布过程中不让出主线程。
    void TickConfig(bool reload);
    std::shared_ptr<const game::db::ConfigSnapshot> Config() const;

    lua_State* State() const { return L_; }

private:
    void RegisterCppModule();
    bool PushGlobalFunc(const char* name);
    bool ProtectedCall(int nargs, int nresults, const char* context);
    bool CallLifecycle(const char* name);
    // 协程与主线程共享 Registry，但各自使用独立的 Lua 栈。
    static void PushDateTimeTable(lua_State* L, const game::core::DateTime& dt);
    void ReleaseTimerRef(lua_State* L, game::core::TimerId id);

    // Lua -> C++ 导出函数
    static int L_LogDebug(lua_State* L);
    static int L_LogInfo(lua_State* L);
    static int L_LogWarn(lua_State* L);
    static int L_LogError(lua_State* L);
    static int L_LogAudit(lua_State* L);
    static int L_CallSync(lua_State* L);
    static int L_SendProto(lua_State* L);
    static int L_MessageStats(lua_State* L);
    static int L_TakeMessageWindow(lua_State* L);
    static int L_DbStats(lua_State* L);
    static int L_Close(lua_State* L);
    static int L_NowSec(lua_State* L);
    static int L_NowMs(lua_State* L);
    static int L_SteadyMs(lua_State* L);
    static int L_SteadyUs(lua_State* L);
    static int L_GetDateTime(lua_State* L);
    static int L_GetDateInt(lua_State* L);
    static int L_IsSameDay(lua_State* L);
    static int L_IsSameWeek(lua_State* L);
    static int L_AddTimerOnce(lua_State* L);
    static int L_AddTimerRepeat(lua_State* L);
    static int L_CancelTimer(lua_State* L);
    static int L_ConfigTables(lua_State* L);
    static int L_ConfigVersion(lua_State* L);
    static int L_DbInsertUser(lua_State* L);
    static int L_DbLoadArsenal(lua_State* L);
    static int L_DbLoadItems(lua_State* L);
    static int L_DbLoadCounters(lua_State* L);
    static int L_DbLoadBehaviors(lua_State* L);
    static int L_DbLoadQuests(lua_State* L);
    static int L_AuthHashPassword(lua_State* L);
    static int L_AuthVerifyPassword(lua_State* L);
    static int L_AuthNewToken(lua_State* L);
    static int L_AuthHashToken(lua_State* L);
    static int L_AuthConstEq(lua_State* L);
    static int L_DbAuthLoad(lua_State* L);
    static int L_DbAuthCreate(lua_State* L);
    static int L_DbAuthUpdateToken(lua_State* L);
    static int L_DbAuthUpdatePassword(lua_State* L);
    template<class Row>
    static int LoadProgressRows(lua_State* L, game::db::SqlTemplate query, const char* label);
    static int L_DbInsertArsenal(lua_State* L);
    static int L_DbUpsertDefenseSnapshot(lua_State* L);
    static int L_DbInsertBattleRecord(lua_State* L);
    static int L_DbMarkRevengeUsed(lua_State* L);
    static int L_DbLoadBattleRecords(lua_State* L);
    static int L_DbInsertBattleReplay(lua_State* L);
    static int L_DbLoadBattleReplay(lua_State* L);
    static int L_DbPruneBattleHistory(lua_State* L);
    static int L_RankUpsert(lua_State* L);
    static int L_RankGet(lua_State* L);
    static int L_RankPage(lua_State* L);
    static int L_RankTop(lua_State* L);
    static int L_RankStats(lua_State* L);
    static int L_RankClear(lua_State* L);
    static int L_DbRankUpsertEntry(lua_State* L);
    static int L_DbRankInsertPvpWin(lua_State* L);
    static int L_DbRankInsertRewards(lua_State* L);
    static int L_DbRankLoadPeriodRewards(lua_State* L);
    static int L_DbMailLoad(lua_State* L);
    static int L_DbMailInsertBatch(lua_State* L);
    static int L_DbMailMarkRead(lua_State* L);
    static int L_DbMailClaim(lua_State* L);
    static int L_DbMailDelete(lua_State* L);
    static int L_DbMailPrune(lua_State* L);
    static int L_SnapshotTables(lua_State* L);
    static int L_DbLoadRecord(lua_State* L);
    static int L_DbSaveRecord(lua_State* L);
    static int SubmitRecord(lua_State* L, bool save);
    static int L_NextId(lua_State* L);
    static int L_PrepareIds(lua_State* L);
    struct Protocol;
    bool InitProtocol();
    void RegisterProtocol();
    int DispatchMessage(game::net::ConnId conn_id, uint16_t msg_id, std::string_view payload);

    struct Database;
    void InitDatabase(game::db::DBProxy& proxy);
    bool PreloadUsers();
    bool PublishUserBase(const game::db::generated::DUser& user);
    void OnRecordResult(int ref, bool save, const game::db::DBResult& result,
                        const game::db::SnapshotTable& table);

    static int LuaLogImpl(lua_State* L, game::core::LogLevel level);
    static int TracebackHandler(lua_State* L);
    static LuaEngine* FromLua(lua_State* L);

    lua_State* L_ = nullptr;
    bool shutdown_pending_ = false;
    bool shutdown_ok_ = true;
    game::net::WsServer* ws_server_ = nullptr;
    game::core::TimerManager* timers_ = nullptr;
    std::shared_ptr<Protocol> protocol_;
    std::shared_ptr<game::db::ConfigManager> configs_;
    std::shared_ptr<Database> db_;
    std::unique_ptr<game::core::RankBoardStore> rank_store_;
    std::unordered_map<std::string, game::db::SnapshotPlan> snapshot_tables_;
    std::unordered_map<game::core::TimerId, int> timer_refs_;
};

}  // namespace game::script
