// 在执行过 sql/init.sql、sql/cfg_seed.sql 的独立测试库运行。覆盖号段、配置热更和 Lua 真实存盘。
#include "core/logger.h"
#include "db/config_manager.h"
#include "db/db_proxy.h"
#include "db/snapshot_table.h"
#include "db/test_tables.gen.h"
#include "db/user_store.h"
#include "idgen/id_allocator.h"
#include "script/lua_engine.h"

extern "C" {
#include "lauxlib.h"
#include "lua.h"
}

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <set>
#include <thread>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (0)

namespace {
using namespace game::db;
using game::idgen::IdAllocator;
using namespace std::chrono_literals;

constexpr int kSid = 8765432;
constexpr int64_t kBase = kSid * IdAllocator::kStride;

bool HasReason(const char* actual, std::string_view expected) {
    return actual && actual == expected;
}

void Drain(DBProxy& db) {
    auto deadline = std::chrono::steady_clock::now() + 5s;
    while (db.Pending()) {
        CHECK(std::chrono::steady_clock::now() < deadline);
        if (!db.Poll()) std::this_thread::sleep_for(1ms);
    }
}

void DispatchOne(DBProxy& db) {
    CHECK(db.Pending() > 0);
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (!db.Poll(1)) {
        CHECK(std::chrono::steady_clock::now() < deadline);
        std::this_thread::sleep_for(1ms);
    }
}

void Run(lua_State* state, const char* code) {
    if (luaL_dostring(state, code) != LUA_OK) {
        std::fprintf(stderr, "Lua test failed: %s\n", lua_tostring(state, -1));
        std::exit(1);
    }
}

void TestSnapshotPlan() {
    auto user = SnapshotPlan::Compile(UserStore::Snapshot());
    CHECK(user && user->Load().Text().ends_with("FROM `d_user` WHERE `user_id` = ?"));
    auto exp = user->FieldIndex("exp");
    auto item = SnapshotPlan::Compile(TableStore<generated::DUserItem>::Snapshot());
    CHECK(exp && !user->FieldIndex("gold"));
    CHECK(item && item->FieldIndex("quantity") && !item->FieldIndex("exp"));
    const size_t exp_only[] = {*exp};
    auto sql = user->Update(exp_only);
    CHECK(sql && sql->Text() ==
          "UPDATE `d_user` SET `exp` = ?, `updated_at` = ? WHERE `user_id` = ?");
    SnapshotTable spec{"d_wide", {{"user_id", SnapshotColumn::BigInt}}, {}, "user_id"};
    for (int i = 0; i < 100; ++i) {
        spec.fields.push_back({"f" + std::to_string(i), SnapshotColumn::Int});
    }
    auto plan = SnapshotPlan::Compile(spec);
    CHECK(plan && plan->FieldIndex("f99") == 99 && !plan->FieldIndex("server_id"));
    constexpr size_t sparse[] = {0, 65, 99};
    constexpr size_t duplicate[] = {3, 3};
    constexpr size_t unordered[] = {3, 2};
    constexpr size_t unknown[] = {100};
    CHECK(!plan->Update({}) && !plan->Update(duplicate) && !plan->Update(unordered));
    CHECK(!plan->Update(unknown));
    auto update = plan->Update(sparse);
    plan.reset();
    CHECK(update && update->Text() ==
          "UPDATE `d_wide` SET `f0` = ?, `f65` = ?, `f99` = ?, `updated_at` = ? "
          "WHERE `user_id` = ?");
    spec.fields[0].name = "server_id";
    CHECK(!SnapshotPlan::Compile(spec));
    spec.fields[0].name = "user_id";
    CHECK(!SnapshotPlan::Compile(spec));
    spec.fields[0].name = "bad`column";
    CHECK(!SnapshotPlan::Compile(spec));
}

void TestRanges(DBProxy& db, const DBProxyConfig& config, MysqlConn& control) {
    IdAllocator ids(db);
    CHECK(ids.Next(0, "user").id == 0);
    CHECK(ids.Next(IdAllocator::kMaxServerId + 1, "user").id == 0);
    CHECK(ids.Next(kSid, "bad name").id == 0);
    CHECK(db.Pending() == 0);
    constexpr SqlTemplate seed =
        "INSERT INTO d_id_alloc (server_id, biz_type, max_seq, step) VALUES (?, ?, ?, ?)";
    CHECK(control.Execute(seed, {kSid, "test_range", 0, 5}) == 1);
    CHECK(control.Execute(seed, {kSid, "test_end", IdAllocator::kStride - 3, 5}) == 1);
    CHECK(control.Execute(seed, {kSid, "test_bad", 0, 0}) == 1);

    CHECK(HasReason(ids.Prepare(kSid, "test_range"), "pending"));
    CHECK(!ids.Next(kSid, "test_range").id && db.Pending() == 1);
    Drain(db);
    for (int i = 1; i <= 3; ++i) CHECK(ids.Next(kSid, "test_range").id == kBase + i);
    CHECK(db.Pending() == 0);
    CHECK(ids.Next(kSid, "test_range").id == kBase + 4 && db.Pending() == 1);
    CHECK(ids.Next(kSid, "test_range").id == kBase + 5);
    CHECK(!ids.Next(kSid, "test_range").id);
    Drain(db);
    CHECK(ids.Next(kSid, "test_range").id == kBase + 6);

    // 新实例不会接着使用旧实例的本地剩余号段。
    IdAllocator restarted(db);
    CHECK(restarted.Prepare(kSid, "test_range"));
    Drain(db);
    CHECK(restarted.Next(kSid, "test_range").id == kBase + 11);
    CHECK(ids.Next(kSid, "test_range").id == kBase + 7);

    CHECK(ids.Prepare(kSid, "test_end"));
    Drain(db);
    CHECK(ids.Next(kSid, "test_end").id == kBase + IdAllocator::kStride - 2);
    CHECK(ids.Next(kSid, "test_end").id == kBase + IdAllocator::kStride - 1);
    CHECK(HasReason(ids.Next(kSid, "test_end").error, "exhausted"));
    CHECK(ids.Prepare(kSid, "test_bad"));
    Drain(db);
    CHECK(HasReason(ids.Next(kSid, "test_bad").error, "invalid_segment"));

    // 两个独立代理交替申请同一业务的号段，覆盖首次插入竞争及 CAS 竞争。
    DBProxy other;
    CHECK(other.Start(config));
    IdAllocator peer(other);
    CHECK(ids.Prepare(kSid, "test_race"));
    CHECK(peer.Prepare(kSid, "test_race"));
    Drain(db);
    Drain(other);
    const auto first = ids.Next(kSid, "test_race").id;
    const auto second = peer.Next(kSid, "test_race").id;
    CHECK(first > kBase && second > kBase && std::abs(first - second) == 10000);
    CHECK(peer.Prepare(kSid, "test_range"));
    Drain(other);
    std::set<int64_t> seen;
    for (int i = 0; i < 100; ++i) {
        const auto a = restarted.Next(kSid, "test_range").id;
        const auto b = peer.Next(kSid, "test_range").id;
        CHECK(a > kBase && b > kBase && seen.insert(a).second && seen.insert(b).second);
        Drain(db);
        Drain(other);
    }
    other.Stop();
    CHECK(seen.size() == 200);
    for (auto biz : {"test_range", "test_end", "test_bad", "test_race"}) {
        CHECK(control.Execute("DELETE FROM d_id_alloc WHERE server_id = ? AND biz_type = ?",
                              {kSid, biz}) == 1);
    }
}

void TestCreateAutocommit(DBProxy& db, MysqlConn& control) {
    constexpr auto uid = kBase + 7;
    generated::DUser base{.user_id = uid, .server_id = kSid, .account = "autocommit", .name = "test", .species_id = 7};
    generated::DUserFighter fighter{.user_id = uid, .stamina = 100, .base_hp_max = 100, .base_str = 10, .base_agi = 10, .base_spd = 10};
    std::vector<generated::DUserArsenal> arsenal{{.user_id = uid, .entry_id = 1001, .entry_type = 1, .obtained_at = 1}};
    auto expect_create = [&](unsigned int expected_error) {
        int calls = 0;
        CHECK(CreatePlayer(db, base, fighter, arsenal, [&](DBResult r) {
            CHECK(r.ok == (expected_error == 0) && r.error_code == expected_error);
            CHECK(r.affected_rows == (r.ok ? 3 : -1));
            ++calls;
        }) == SubmitStatus::kAccepted);
        CHECK(db.Pending() == 1);
        Drain(db);
        CHECK(calls == 1);
    };
    auto transaction_count = [&] {
        unsigned long long count = 0;
        CHECK(db.AsyncQuery(uid, "SHOW SESSION STATUS WHERE Variable_name IN (?, ?, ?)",
            {"Com_begin", "Com_commit", "Com_rollback"}, [&](DBResult r) {
                CHECK(r.ok && r.data.rows.size() == 3);
                for (const auto& row : r.data.rows) count += std::stoull(row.at(1));
            }) == SubmitStatus::kAccepted);
        Drain(db);
        return count;
    };
    const auto before = transaction_count();
    // 斗士档案冲突时，其他连接已能读取基础行，原体力不变。
    CHECK(control.Execute("INSERT INTO d_user_fighter (user_id, stamina) VALUES (?, ?)", {uid, 77}) == 1);
    expect_create(1062);
    QueryResult result;
    CHECK(control.Query("SELECT account, stamina FROM d_user JOIN d_user_fighter USING(user_id) "
                        "WHERE user_id = ?", {uid}, result));
    CHECK(result.rows.size() == 1 && result.rows[0][0] == base.account && result.rows[0][1] == "77");
    CHECK(control.Execute("DELETE FROM d_user_fighter WHERE user_id = ? AND stamina = ?", {uid, 77}) == 1);

    // 此时只有基础行。首条 INSERT 冲突时不再执行斗士档案 INSERT。
    expect_create(1062);
    CHECK(control.Query("SELECT user_id FROM d_user_fighter WHERE user_id = ?", {uid}, result));
    CHECK(result.rows.empty());
    CHECK(control.Execute("DELETE FROM d_user WHERE user_id = ? AND account = ?", {uid, base.account}) == 1);

    // 成功时无需额外提交，独立连接立即读到两行。
    expect_create(0);
    CHECK(control.Query("SELECT stamina FROM d_user JOIN d_user_fighter USING(user_id) "
                        "WHERE user_id = ? AND account = ?", {uid, base.account}, result));
    CHECK(result.rows.size() == 1 && result.rows[0][0] == "100");
    CHECK(control.Query("SELECT item_id FROM d_user_item WHERE user_id = ?", {uid}, result));
    CHECK(result.rows.empty());
    CHECK(control.Execute("DELETE FROM d_user_arsenal WHERE user_id = ?", {uid}) == 1);
    CHECK(control.Execute("DELETE FROM d_user_fighter WHERE user_id = ?", {uid}) == 1);
    CHECK(control.Execute("DELETE FROM d_user WHERE user_id = ? AND account = ?", {uid, base.account}) == 1);
    CHECK(transaction_count() == before);
}

void TestPlayers(DBProxy& db, MysqlConn& control) {
    game::core::TimerManager timers;
    game::script::LuaEngine engine;
    CHECK(engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers, &db));
    auto* L = engine.State();
    // 只读配置库。重载中连续触发两次只追加一批，旧快照在持有期间仍可用。
    {
        const auto old = engine.Config();
        const auto* row = old->Get<generated::SSpecies>().Find(7);
        CHECK(row && old->version == 1);
        engine.TickConfig(true);
        engine.TickConfig(true);
        engine.TickConfig(true);
        Drain(db);
        CHECK(engine.Config() == old);
        engine.TickConfig(false);
        CHECK(engine.Config()->version == 2 && db.Pending() > 0);
        Drain(db);
        engine.TickConfig(false);
        CHECK(engine.Config()->version == 3 && db.Pending() == 0);
        CHECK(row->init_hp == engine.Config()->Get<generated::SSpecies>().Find(7)->init_hp);
        Run(L, "assert(cpp.config_version() == 3)");
    }
    lua_pushinteger(L, kSid);
    lua_setglobal(L, "sid");
    Run(L, "dofile('" TEST_SCRIPT_DIR "/test_player.lua')");
    Drain(db);
    Run(L, "create_user()");
    Drain(db);
    Run(L, "assert(original_base and not G.State.players[uid]); check_offline()");
    engine.OnConnect(99, "disconnect_during_login");
    Run(L, "assert(async.run(99, function() player.load(uid); resumed_after_close = true end)); "
           "assert(G.State.loading[uid] and async.pending() == 1)");
    engine.OnClose(99, "test");
    Run(L, "assert(not G.State.loading[uid] and async.pending() == 0)");
    Drain(db);
    Run(L, "assert(not resumed_after_close and not G.State.players[uid] and not G.State.loading[uid])");
    engine.OnConnect(1, "test");
    // 首次登录超时后立即重试，同一分片的旧回包先到，不能唤醒新等待或释放它的占位。
    Run(L, "load_user(1, true)");
    CHECK(timers.Tick(game::core::TimeUtil::SteadyMs() + 1000) == 1);
    CHECK(db.Pending() == 2);
    Run(L, "local d = require('gamesvr.monitor').snapshot().db; "
           "assert(d.enabled and d.pending == 2 and d.peak_pending >= 2 and #d.workers == 1 and d.workers[1] == 2); "
           "d.workers[1] = 0; assert(cpp.db_stats().workers[1] == 2)");
    Run(L, "check_retry_pending(1)");
    CHECK(engine.ReloadModule("common.async"));
    DispatchOne(db);
    CHECK(db.Pending() == 1);
    Run(L, "check_retry_pending(1)");
    Drain(db);
    Run(L, "local d = cpp.db_stats(); assert(d.pending == 0 and d.peak_pending >= 2 and d.workers[1] == 0)");
    Run(L, "assert(loaded_conn == 1 and async.pending() == 0); change_progress()");
    CHECK(timers.NextExpireInMs(game::core::TimeUtil::SteadyMs(), 300000) > 179000);
    CHECK(timers.Tick(game::core::TimeUtil::SteadyMs() + 240001) == 1);
    CHECK(db.Pending() == 1);
    CHECK(engine.ReloadModules({"gamesvr.player", "gamesvr.player_base",
                                "gamesvr.player_items", "common.autosave"}));
    Run(L, "change_during_save()");
    Drain(db);
    const SqlParams key{kBase + 1};
    auto read_gold = [&]() {
        QueryResult result;
        CHECK(control.Query("SELECT quantity FROM d_user_item WHERE user_id = ? AND item_id = 1", key, result));
        return result.rows.at(0).at(0);
    };
    CHECK(read_gold() == "11");

    Run(L, "fail_item_save()");
    CHECK(db.AsyncQuery(kBase + 1, "SELECT 1", {}, [](DBResult r) { CHECK(r.ok); })
          == SubmitStatus::kAccepted);
    CHECK(timers.Tick(game::core::TimeUtil::SteadyMs() + 31000) == 1);
    CHECK(db.Pending() == 2);
    Drain(db);
    CHECK(read_gold() == "22");
    // 在数据库中变更区服，在线对象仍保留旧区服。存盘、回包丢失核对及重登只依赖 UID。
    CHECK(control.Execute("UPDATE d_user SET server_id = ? WHERE user_id = ?",
                          {kSid + 1, kBase + 1}) == 1);
    Run(L, "assert(PlayerBase.get(uid,'server_id') == sid)");
    Run(L, "lose_save_response()");
    Drain(db);
    Run(L, "local w = G.State.players[uid].modules.items.records[1]; assert(not w.dirty and not w.saving and not w.verify)");
    CHECK(read_gold() == "25");
    // 模拟另一写入方变更未提交的列，实际读库确认部分 UPDATE 不会覆盖它们。
    auto check_progress = [&](std::string_view level, std::string_view exp, std::string_view gold) {
        QueryResult result;
        CHECK(control.Query("SELECT level, exp, quantity FROM d_user JOIN d_user_item USING(user_id) "
                            "WHERE user_id = ? AND item_id = 1", key, result));
        const auto& row = result.rows.at(0);
        CHECK(row[0] == level && row[1] == exp && row[2] == gold);
    };
    CHECK(control.Execute("UPDATE d_user_item SET quantity = 900 WHERE user_id = ? AND item_id = 1", key) == 1);
    Run(L, "save_exp_only()");
    Drain(db);
    check_progress("1", "250", "900");
    Run(L, "save_two_then_change()");
    CHECK(db.Pending() == 1);
    Drain(db);
    check_progress("2", "260", "900");
    CHECK(control.Execute("UPDATE d_user SET level = 6 WHERE user_id = ?", key) == 1);
    Run(L, "save_remaining_fields()");
    CHECK(db.Pending() == 2);
    Drain(db);
    Run(L, "local ok, why = player.flush(uid); assert(not ok and why == 'clean')");
    check_progress("6", "250", "27");
    Run(L, "check_uid_snapshot()");
    Drain(db);
    Run(L, "assert(uid_snapshot_checked)");
    Run(L, "assert(cpp.db_save_record('d_user', {user_id=uid}, {level=7}, function(ok, n) partial_ok=ok and n==1 end))");
    Drain(db);
    Run(L, "assert(partial_ok)");
    check_progress("7", "250", "27");
    Run(L, "change_before_logout()");
    engine.OnClose(1, "test");
    Run(L, "check_offline()");
    engine.OnConnect(2, "test");
    Run(L, "assert(async.run(2, function() local ok, why = player.load(uid); "
           "assert(not ok and why == 'player_busy') end))");
    Drain(db);
    CHECK(read_gold() == "44");
    Run(L, "assert(not G.State.players[uid]); check_offline(); load_user(2)");
    Drain(db);
    // 重登保留常驻行，不能让外部写入的区服或等级覆盖内存。物品重新读库。
    Run(L, "assert(PlayerBase.get(uid,'server_id') == sid and original_base.level == 2)");
    Run(L, "ItemID = require('config.brawl_cfg').ItemID; ItemReason = require('config.enums').ItemReason");
    Run(L, "assert(Items.get(uid,ItemID.GOLD) == 44); assert(Items.grant(uid, {{item_id=ItemID.GOLD,quantity=11}}, ItemReason.QUEST))");
    CHECK(engine.OnShutdown());
    engine.OnClose(2, "shutdown");
    CHECK(engine.FlushRecords() == 1);
    Drain(db);
    CHECK(engine.FlushRecords() == 0 && read_gold() == "55");
    engine.Shutdown();

    // 重启后以数据库为准，未上线前即可查询基础信息，物品尚未加载。
    CHECK(engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers, &db));
    L = engine.State();
    lua_pushinteger(L, kBase + 1);
    lua_setglobal(L, "uid");
    Run(L, "player=require('gamesvr.player'); local base=require('gamesvr.player_base'); "
           "assert(base.get(uid,'level')==7 and base.get(uid,'exp')==250 and not G.State.players[uid])");
    engine.OnConnect(3, "spend_all");
    Run(L, "ItemID = require('config.brawl_cfg').ItemID; ItemReason = require('config.enums').ItemReason");
    Run(L, "Items=require('gamesvr.player_items'); async=require('common.async'); "
           "assert(async.run(3, function() assert(player.load(uid)) end))");
    Drain(db);
    Run(L, "assert(Items.get(uid, ItemID.GOLD) == 55); assert(Items.spend(uid, {{item_id=ItemID.GOLD,quantity=55}}, ItemReason.CRAFT)); "
           "local bag = Items.list(uid); assert(#bag == 1 and bag[1].item_id == 1 and bag[1].quantity == 0)");
    engine.OnClose(3, "test");
    Drain(db);
    CHECK(read_gold() == "0");

    // 零数量不挂接，重登后首次获得仍应更新原有的零值行。
    engine.OnConnect(4, "empty_items");
    Run(L, "assert(async.run(4, function() assert(player.load(uid)) end))");
    Drain(db);
    Run(L, "assert(Items.get(uid, ItemID.GOLD) == 0 and not next(G.State.players[uid].modules.items.records)); "
           "assert(Items.grant(uid, {{item_id=ItemID.GOLD,quantity=7}}, ItemReason.QUEST))");
    engine.OnClose(4, "test");
    Drain(db);
    CHECK(read_gold() == "7");
    CHECK(control.Execute("DELETE FROM d_user_item WHERE user_id = ? AND item_id = 1", key) == 1);

    CHECK(control.Execute("DELETE FROM d_user_fighter WHERE user_id = ?", key) == 1);
    engine.OnConnect(5, "missing_fighter");
    Run(L, "assert(async.run(5, function() local ok, why = player.load(uid); "
           "missing=not ok and why=='fighter_missing' end))");
    Drain(db);
    Run(L, "assert(missing and not G.State.players[uid] and not G.State.loading[uid]); "
           "assert(not next(G.State.autosave.records) and not next(G.State.autosave.groups))");
    engine.OnClose(5, "test");
    engine.Shutdown();

    CHECK(control.Execute("DELETE FROM d_id_alloc WHERE server_id = ? AND biz_type = ?",
                          {kSid, "user"}) == 1);
    // 老区已有玩家却缺发号记录时，禁止从头分配。
    IdAllocator legacy(db);
    CHECK(legacy.Prepare(kSid, "user"));
    Drain(db);
    CHECK(HasReason(legacy.Next(kSid, "user").error, "seed_required"));
    CHECK(control.Execute("DELETE FROM d_user_arsenal WHERE user_id = ?", {kBase + 1}) >= 0);
    CHECK(control.Execute("DELETE FROM d_user WHERE user_id = ? AND account = ?",
                          {kBase + 1, "test_auto_save"}) == 1);
}

// 独立测试表的模板只编入测试程序。生产库无需建表，游戏账号也无需建表权限。
void TestDynamicTables(DBProxy& db, MysqlConn& control) {
    constexpr auto uid = kBase + 1;
    QueryResult result;
    CHECK(control.Query("SELECT 1 FROM d_test_state WHERE entity_id = ? LIMIT 1", {uid}, result));
    CHECK(result.rows.empty());
    CHECK(control.Execute("INSERT INTO d_user (server_id, user_id, account, name) VALUES (?, ?, ?, ?)",
                          {kSid, uid, "test_multiple_tables", "multi"}) == 1);
    CHECK(control.Execute("INSERT INTO d_user_fighter (user_id, stamina, base_hp_max, base_str, base_agi, base_spd) "
                          "VALUES (?, 100, 100, 10, 10, 10)", {uid}) == 1);
    using generated::DTestState;
    TableStore<DTestState> states(db);
    auto changed = [](DBResult r) { CHECK(r.ok && r.affected_rows == 1); };
    for (const auto& row : {DTestState{kSid, uid, "a", 1, "old"},
                            DTestState{kSid, uid, "b", 2, "old"},
                            DTestState{kSid + 1, uid, "a", 3, "old"}}) {
        CHECK(states.Create(row, changed) == SubmitStatus::kAccepted);
        Drain(db);
    }
    DTestState target{kSid, uid, "a", 1, "old"};
    target.label = "only a";
    CHECK(states.Save(target, {&DTestState::label}, changed) == SubmitStatus::kAccepted);
    Drain(db);
    CHECK(states.Load(target, [](DBResult r) {
        const auto row = TableStore<DTestState>::Decode(r.data);
        CHECK(r.ok && row && row->label == "only a" && row->score == 1);
    }) == SubmitStatus::kAccepted);
    Drain(db);
    constexpr char label[] = "文字'?\0值";
    std::string_view expected_label(label, sizeof(label) - 1);
    auto check_scores = [&](std::string_view a, std::string_view b, std::string_view world) {
        CHECK(control.Query("SELECT score, label FROM d_test_state WHERE entity_id = ? "
                            "ORDER BY server_id, slot", {uid}, result));
        CHECK(result.rows.size() == 3 && result.rows[0][0] == a && result.rows[1][0] == b &&
              result.rows[2][0] == world && result.rows[1][1] == "old" && result.rows[2][1] == "old");
        CHECK(result.rows[0][1] == expected_label);
    };

    game::core::TimerManager timers;
    game::script::LuaEngine engine;
    auto table = states.Snapshot();
    CHECK(table.shard_key == "entity_id" && table.keys.size() == 3 && !table.touch_updated_at);
    CHECK(engine.RegisterSnapshotTable(table));
    CHECK(!engine.RegisterSnapshotTable(table));
    table.name = "s_config";
    CHECK(!engine.RegisterSnapshotTable(table));
    table.name = "d_id_alloc";
    CHECK(!engine.RegisterSnapshotTable(table));
    CHECK(engine.Init(SCRIPT_DIR, "main.lua", nullptr, &timers, &db));
    auto* L = engine.State();
    lua_pushinteger(L, kSid);
    lua_setglobal(L, "sid");
    lua_pushinteger(L, uid);
    lua_setglobal(L, "uid");
    engine.OnConnect(1, "test");
    Run(L, "ItemID = require('config.brawl_cfg').ItemID; ItemReason = require('config.enums').ItemReason");
    Run(L, "player = require('gamesvr.player'); Items = require('gamesvr.player_items'); "
           "async = require('common.async'); assert(async.run(1, function() assert(player.load(uid)) end))");
    Drain(db);
    Run(L, "dofile('" TEST_SCRIPT_DIR "/test_autosave.lua')");
    for (auto code : {"attach_test(sid, 'a', 'a')", "attach_test(sid, 'b', 'b')",
                      "attach_test(sid + 1, 'a', 'world')"}) {
        Run(L, code);
        Drain(db);
    }
    Run(L, "change_one_row()");
    CHECK(engine.ReloadModule("common.autosave"));
    CHECK(timers.Tick(game::core::TimeUtil::SteadyMs() + 240001) == 1);
    Run(L, "update_in_flight()");
    Drain(db);
    check_scores("9007199254740993", "2", "3");
    // 只改了 score。故意让 label 与内存不同，零行读回也只能核对本次提交的列。
    expected_label = "other_writer";
    CHECK(control.Execute("UPDATE d_test_state SET score = ?, label = ? WHERE server_id = ? "
                          "AND entity_id = ? AND slot = ?", {8, expected_label, kSid, uid, "a"}) == 1);
    Run(L, "assert(player.flush(uid))");
    Drain(db);
    check_scores("8", "2", "3");
    Run(L, "assert(Items.grant(uid, {{item_id=ItemID.GOLD,quantity=50}}, ItemReason.QUEST)); assert(player.flush(uid)); change_before_release()");
    engine.OnClose(1, "test");
    CHECK(db.Pending() == 3);
    Run(L, "check_release(2)");
    // 物品和两条附属记录都已入队。只派发前两个回包，最后一条确认前仍禁止重登。
    DispatchOne(db);
    DispatchOne(db);
    CHECK(db.Pending() == 1);
    engine.OnConnect(2, "test");
    Run(L, "assert(async.run(2, function() local ok, why = player.load(uid); "
           "assert(not ok and why == 'player_busy') end)); check_release(1)");
    Drain(db);
    check_scores("11", "22", "3");
    Run(L, "assert(not G.State.players[uid]); assert(async.run(2, function() assert(player.load(uid)) end))");
    Drain(db);
    // 先提交旧余额再修改。停服首轮同时处理在途物品和独立区服记录，下一轮补交最新余额。
    Run(L, "assert(Items.get(uid,ItemID.GOLD) == 50); assert(Items.grant(uid, {{item_id=ItemID.GOLD,quantity=5}}, ItemReason.QUEST)); "
           "assert(player.flush(uid)); assert(Items.grant(uid, {{item_id=ItemID.GOLD,quantity=5}}, ItemReason.QUEST))");
    CHECK(db.Pending() == 1);
    CHECK(engine.OnShutdown());
    engine.OnClose(2, "shutdown");
    CHECK(engine.FlushRecords() == 2 && db.Pending() == 2);
    Drain(db);
    CHECK(control.Query("SELECT quantity FROM d_user_item WHERE user_id = ? AND item_id = 1", {uid}, result));
    CHECK(result.rows.at(0).at(0) == "55");
    CHECK(engine.FlushRecords() == 1 && db.Pending() == 1);
    Drain(db);
    CHECK(engine.FlushRecords() == 0);
    Run(L, "check_shutdown()");
    check_scores("11", "22", "33");
    CHECK(control.Query("SELECT quantity FROM d_user_item WHERE user_id = ? AND item_id = 1", {uid}, result));
    CHECK(result.rows.at(0).at(0) == "60");
    engine.Shutdown();
    CHECK(control.Execute("DELETE FROM d_test_state WHERE entity_id = ? AND server_id IN (?, ?)",
                          {uid, kSid, kSid + 1}) == 3);
    CHECK(control.Execute("DELETE FROM d_user_arsenal WHERE user_id = ?", {uid}) >= 0);
    CHECK(control.Execute("DELETE FROM d_user_fighter WHERE user_id = ?", {uid}) == 1);
    CHECK(control.Execute("DELETE FROM d_user_item WHERE user_id = ? AND item_id = 1", {uid}) == 1);
    CHECK(control.Execute("DELETE FROM d_user WHERE user_id = ? AND account = ?",
                          {uid, "test_multiple_tables"}) == 1);
    std::puts("=== MULTI-TABLE AUTOSAVE TESTS PASSED ===");
}
}  // namespace

int main(int argc, char** argv) {
    TestSnapshotPlan();
    CHECK(argc == 1 || (argc == 2 && std::string_view(argv[1]) == "--multi-table"));
    // 测试用自己的区服，不能按宿主环境的区服列表预分配号段。
    unsetenv("GAME_SERVER_IDS");
    CHECK(game::core::Logger::Instance().Init("logs", "test_persistence", game::core::LogLevel::kInfo));
    DBProxyConfig cfg;
    cfg.mysql.database = "game_svr_db";
    cfg.mysql.password = "game_svr_dev_pwd";
    cfg.worker_count = 1;
    const char* socket = std::getenv("MYSQL_UNIX_PORT");
    if (socket) cfg.mysql.host = "localhost";
    MysqlConn control(cfg.mysql);
    CHECK(control.Connect());
    QueryResult result;
    if (socket) {
        CHECK(control.Query("SELECT @@socket", result) && result.rows.at(0).at(0) == socket);
    }
    CHECK(control.Query("SELECT 1 FROM d_id_alloc WHERE server_id = ? LIMIT 1", {kSid}, result));
    CHECK(result.rows.empty());
    CHECK(control.Query("SELECT 1 FROM d_user WHERE server_id = ? LIMIT 1", {kSid}, result));
    CHECK(result.rows.empty());
    DBProxy db;
    CHECK(db.Start(cfg));
    TestRanges(db, cfg, control);
    TestCreateAutocommit(db, control);
    TestPlayers(db, control);
    if (argc == 2) TestDynamicTables(db, control);
    db.Stop();
    std::puts("=== ALL PERSISTENCE TESTS PASSED ===");
}
