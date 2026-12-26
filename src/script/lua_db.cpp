#include "script/lua_engine.h"
#include "script/lua_protobuf.h"

#include "client/messages.pb.h"
#include "core/crypto.h"
#include "db/user_store.h"
#include "idgen/id_allocator.h"

extern "C" {
#include "lauxlib.h"
#include "lua.h"
}

#include <algorithm>
#include <charconv>
#include <chrono>
#include <limits>
#include <stdexcept>
#include <thread>

namespace game::script {
namespace {

using game::db::SnapshotColumn;
using game::db::SnapshotTable;
using game::db::UserStore;
using game::db::generated::DUser;
using game::db::generated::DUserArsenal;
using game::db::generated::DUserFighter;
using game::db::generated::DUserItem;
using game::db::generated::DUserCounter;
using game::db::generated::DUserBehavior;
using game::db::generated::DUserQuest;

int Reject(lua_State* L, const char* reason) {
    lua_pushboolean(L, false);
    lua_pushstring(L, reason);
    return 2;
}

int FinishSubmit(lua_State* L, int ref, game::db::SubmitStatus status) {
    using game::db::SubmitStatus;
    if (status == SubmitStatus::kAccepted) {
        lua_pushboolean(L, true);
        return 1;
    }
    luaL_unref(L, LUA_REGISTRYINDEX, ref);
    if (status == SubmitStatus::kInvalidArgument) return Reject(L, "invalid_argument");
    return Reject(L, "not_running");
}

std::string_view ReadString(lua_State* L, int index) {
    size_t length;
    const char* value = luaL_checklstring(L, index, &length);
    return {value, length};
}

int ReadServerId(lua_State* L) {
    const auto sid = luaL_checkinteger(L, 1);
    return sid > 0 && sid <= game::idgen::IdAllocator::kMaxServerId ? static_cast<int>(sid) : 0;
}

// 暴露字段信息和分片键，SQL 模板留在 C++。VARCHAR 用最大字符数表示。
void PushColumns(lua_State* L, const std::vector<SnapshotColumn>& columns) {
    lua_createtable(L, 0, static_cast<int>(columns.size()));
    for (const auto& col : columns) {
        if (col.type == SnapshotColumn::Varchar) lua_pushinteger(L, col.max_chars);
        else lua_pushstring(L, col.type == SnapshotColumn::Int ? "int" : "bigint");
        lua_setfield(L, -2, col.name.c_str());
    }
}

// 将栈顶值按 DDL 类型读取，禁止浮点数和字符串隐式转换为整数。
std::optional<game::db::SqlParam> ReadValue(lua_State* L, const SnapshotColumn& col) {
    if (col.type == SnapshotColumn::Varchar && lua_type(L, -1) == LUA_TSTRING) {
        const auto value = ReadString(L, -1);
        const auto length = std::count_if(value.begin(), value.end(), [](unsigned char byte) {
            return (byte & 0xc0) != 0x80;
        });
        if (length <= col.max_chars) return game::db::SqlParam(value);
    } else if (col.type != SnapshotColumn::Varchar && lua_isinteger(L, -1)) {
        const auto n = lua_tointeger(L, -1);
        if (col.type == SnapshotColumn::Int &&
            (n < std::numeric_limits<int>::min() || n > std::numeric_limits<int>::max())) return {};
        if (col.name == "server_id" && n <= 0) return {};
        return game::db::SqlParam(n);
    }
    return {};
}

bool BindColumn(lua_State* L, int index, const SnapshotColumn& col, game::db::SqlParams& params) {
    lua_pushstring(L, col.name.c_str());
    lua_rawget(L, index);
    auto value = ReadValue(L, col);
    lua_pop(L, 1);
    if (!value) return false;
    params.push_back(std::move(*value));
    return true;
}

// 创建时复用同一份列定义。主键由服务端发号，不接受 Lua 覆盖。
template<class Row>
bool ReadNewRow(lua_State* L, int source, Row& row) {
    const auto& columns = game::db::TableStore<Row>::Columns();
    lua_pushnil(L);
    while (lua_next(L, source)) {
        if (lua_type(L, -2) != LUA_TSTRING) return false;
        const auto name = ReadString(L, -2);
        const auto it = std::find_if(columns.begin(), columns.end(),
            [name](const SnapshotColumn& col) { return col.name == name; });
        if (it == columns.end()) return false;
        const auto index = static_cast<size_t>(it - columns.begin());
        if (index == Row::kKeys.front()) return false;
        const auto value = ReadValue(L, *it);
        if (!value) return false;
        std::visit([&](auto field) {
            using T = std::remove_reference_t<decltype(row.*field)>;
            if constexpr (std::is_same_v<T, std::string>) row.*field = value->StrVal();
            else row.*field = static_cast<T>(value->IntVal());
        }, Row::kColumns[index].member);
        lua_pop(L, 1);
    }
    return true;
}

bool BindKeys(lua_State* L, const SnapshotTable& table, game::db::SqlParams& params, int64_t& shard) {
    size_t count = 0;
    lua_pushnil(L);
    while (lua_next(L, 2)) {
        lua_pop(L, 1);
        if (++count > table.keys.size()) {
            lua_pop(L, 1);
            return false;
        }
    }
    if (count != table.keys.size()) return false;
    for (const auto& col : table.keys) {
        if (!BindColumn(L, 2, col, params)) return false;
        if (col.name == table.shard_key) shard = params.back().IntVal();
    }
    return shard >= 0;
}

// Lua 的遍历顺序不固定。只收集已登记的脏列序号，SET 与参数按同一顺序生成。
std::optional<game::db::SqlTemplate> BindUpdate(lua_State* L, const game::db::SnapshotPlan& plan,
                                                game::db::SqlParams& params) {
    std::vector<size_t> selected;
    lua_pushnil(L);
    while (lua_next(L, 3)) {
        const auto id = lua_type(L, -2) == LUA_TSTRING
            ? plan.FieldIndex(ReadString(L, -2)) : std::nullopt;
        if (!id) {
            lua_pop(L, 2);
            return std::nullopt;
        }
        selected.push_back(*id);
        lua_pop(L, 1);
    }
    if (selected.empty()) return std::nullopt;
    std::sort(selected.begin(), selected.end());
    const auto& table = plan.Table();
    params.reserve(selected.size() + table.keys.size() + table.touch_updated_at);
    for (auto id : selected) {
        if (!BindColumn(L, 3, table.fields[id], params)) return std::nullopt;
    }
    if (table.touch_updated_at) params.emplace_back(game::core::TimeUtil::NowSec());
    return plan.Update(selected);
}

// 快照仅返回完整主键和本表可写字段。
bool PushRecord(lua_State* L, const game::db::QueryResult& data, const SnapshotTable& table) {
    if (data.rows.empty()) {
        lua_pushnil(L);
        return true;
    }
    const size_t keys = table.keys.size();
    const auto& fields = table.fields;
    if (data.rows.size() != 1 || data.columns.size() != keys + fields.size() ||
        data.rows[0].size() != data.columns.size()) return false;
    lua_createtable(L, 0, static_cast<int>(data.columns.size()));
    for (size_t i = 0; i < data.columns.size(); ++i) {
        const auto& key = data.columns[i];
        const auto& value = data.rows[0][i];
        const auto& col = i < keys ? table.keys[i] : fields[i - keys];
        if (key != col.name) {
            lua_pop(L, 1);
            return false;
        }
        if (col.type == SnapshotColumn::Varchar) {
            lua_pushlstring(L, value.data(), value.size());
        } else {
            lua_Integer number;
            auto end = value.data() + value.size();
            auto [ptr, error] = std::from_chars(value.data(), end, number);
            if (error != std::errc{} || ptr != end) {
                lua_pop(L, 1);
                return false;
            }
            lua_pushinteger(L, number);
        }
        lua_setfield(L, -2, key.c_str());
    }
    return true;
}

}  // namespace

// 每次初始化 VM 都创建新的数据库上下文，旧回调通过弱引用识别已关闭的 VM。
struct LuaEngine::Database {
    explicit Database(game::db::DBProxy& db) : proxy(db), ids(db) {}
    game::db::DBProxy& proxy;
    game::idgen::IdAllocator ids;
};

int LuaEngine::L_DbStats(lua_State* L) {
    const auto& db = FromLua(L)->db_;
    lua_createtable(L, 0, 4);
    lua_pushboolean(L, db != nullptr); lua_setfield(L, -2, "enabled");
    lua_pushinteger(L, db ? db->proxy.Pending() : 0); lua_setfield(L, -2, "pending");
    lua_pushinteger(L, db ? db->proxy.PeakPending() : 0); lua_setfield(L, -2, "peak_pending");
    lua_newtable(L);
    if (db) {
        lua_Integer index = 1;
        for (const auto pending : db->proxy.PendingByWorker()) {
            lua_pushinteger(L, pending);
            lua_rawseti(L, -2, index++);
        }
    }
    lua_setfield(L, -2, "workers");
    return 1;
}

LuaEngine::LuaEngine() {
    game::db::generated::RegisterSnapshots([this](const SnapshotTable& table) {
        if (!RegisterSnapshotTable(table)) throw std::logic_error("Invalid generated table " + table.name);
    });
}

void LuaEngine::InitDatabase(game::db::DBProxy& proxy) {
    db_ = std::make_shared<Database>(proxy);
}

// 启服和创角复用同一份列描述，未显式传入的字段也按生成行的零值发布。
bool LuaEngine::PublishUserBase(const DUser& user) {
    if (!PushGlobalFunc("OnUserBase")) return true;
    lua_createtable(L_, 0, DUser::kColumns.size());
    for (const auto& column : DUser::kColumns) {
        auto value = column.Read(user);
        if (value.IsInt()) lua_pushinteger(L_, value.IntVal());
        else lua_pushlstring(L_, value.StrVal().data(), value.StrVal().size());
        lua_setfield(L_, -2, column.name.data());
    }
    return ProtectedCall(1, 0, "OnUserBase");
}

bool LuaEngine::PreloadUsers() {
    if (!PushGlobalFunc("OnUserBase")) return true;  // 独立脚本可以不使用常驻数据
    lua_pop(L_, 2);
    auto& db = db_->proxy;
    // 此时尚未监听 WebSocket。只在初始化期间等候，逐页派发，不把全服结果压入回包队列。
    auto query = [&](game::db::SqlTemplate sql, game::db::SqlParams params) {
        game::db::DBResult result;
        using namespace std::chrono_literals;
        while (db.Pending()) {
            if (!db.Poll()) std::this_thread::sleep_for(1ms);
        }
        const auto status = db.AsyncQuery(0, std::move(sql), std::move(params),
            [&](game::db::DBResult r) { result = std::move(r); });
        if (status == game::db::SubmitStatus::kAccepted) {
            while (!db.Poll(1)) std::this_thread::sleep_for(1ms);
        }
        return result;
    };
    if (!query("SELECT user_id, item_id, quantity, updated_at FROM d_user_item LIMIT 0", {}).ok) {
        LOG_ERROR("[DB] Cannot read d_user_item. Check schema and SELECT permissions against sql/init.sql");
        return false;
    }
    constexpr int page_size = 512;
    int64_t cursor = 0;
    size_t count = 0;
    for (;;) {
        auto page = query(DUser::kSelectPage, {cursor, page_size});
        if (!page.ok) return false;
        for (size_t i = 0; i < page.data.rows.size(); ++i) {
            auto user = UserStore::DecodeAt(page.data, i);
            if (!user || user->user_id <= cursor || !PublishUserBase(*user)) return false;
            cursor = user->user_id;
            ++count;
        }
        if (page.data.rows.size() < page_size) break;
    }
    LOG_INFO("[DB] Loaded %zu resident player bases", count);

    // 同步分页预载异步 PvP 防守快照，供离线对手匹配秒级读取。
    if (PushGlobalFunc("OnDefenseSnapshot")) {
        lua_pop(L_, 2);
        constexpr game::db::SqlTemplate kSelectSnapshotPage =
            "SELECT `user_id`, `server_id`, `name`, `species_id`, `level`, `combat_power`, "
            "`base_hp_max`, `base_str`, `base_agi`, `base_spd`, `weapon_csv`, `skill_csv`, "
            "`snapshot_ver`, `updated_at` FROM `d_defense_snapshot` WHERE `user_id` > ? "
            "ORDER BY `user_id` LIMIT ?";
        int64_t snap_cursor = 0;
        size_t snap_count = 0;
        for (;;) {
            auto page = query(kSelectSnapshotPage, {snap_cursor, page_size});
            if (!page.ok) {
                LOG_WARN("[DB] Skip defense snapshot preload errno=%u", page.error_code);
                break;
            }
            for (const auto& r : page.data.rows) {
                if (r.size() != 14) return false;
                auto to_i64 = [](const std::string& s, int64_t& out) {
                    const auto* end = s.data() + s.size();
                    const auto [ptr, ec] = std::from_chars(s.data(), end, out);
                    return ec == std::errc{} && ptr == end;
                };
                int64_t uid = 0, sid = 0, sp = 0, lv = 0, power = 0;
                int64_t hp = 0, str = 0, agi = 0, spd = 0, ver = 0, upd = 0;
                if (!to_i64(r[0], uid) || !to_i64(r[1], sid) || !to_i64(r[3], sp) || !to_i64(r[4], lv) ||
                    !to_i64(r[5], power) || !to_i64(r[6], hp) || !to_i64(r[7], str) || !to_i64(r[8], agi) ||
                    !to_i64(r[9], spd) || !to_i64(r[12], ver) || !to_i64(r[13], upd) || uid <= snap_cursor) {
                    return false;
                }
                if (!PushGlobalFunc("OnDefenseSnapshot")) break;
                lua_createtable(L_, 0, 14);
                auto set_i = [&](const char* k, int64_t v) { lua_pushinteger(L_, v); lua_setfield(L_, -2, k); };
                auto set_s = [&](const char* k, const std::string& v) {
                    lua_pushlstring(L_, v.data(), v.size()); lua_setfield(L_, -2, k);
                };
                set_i("user_id", uid); set_i("server_id", sid); set_s("name", r[2]);
                set_i("species_id", sp); set_i("level", lv); set_i("combat_power", power);
                set_i("base_hp_max", hp); set_i("base_str", str); set_i("base_agi", agi); set_i("base_spd", spd);
                set_s("weapon_csv", r[10]); set_s("skill_csv", r[11]);
                set_i("snapshot_ver", ver); set_i("updated_at", upd);
                if (!ProtectedCall(1, 0, "OnDefenseSnapshot")) return false;
                snap_cursor = uid;
                ++snap_count;
            }
            if (page.data.rows.size() < page_size) break;
        }
        LOG_INFO("[DB] Loaded %zu resident defense snapshots", snap_count);
    }

    // 同步分页预载单服排行榜历史纪录、乐斗周榜有效首胜与已结算奖单。
    if (PushGlobalFunc("OnRankEntry")) {
        lua_pop(L_, 2);
        auto parse_i64_col = [](const std::string& s, int64_t& out) {
            const auto* end = s.data() + s.size();
            const auto [ptr, ec] = std::from_chars(s.data(), end, out);
            return ec == std::errc{} && ptr == end;
        };
        auto set_int = [&](const char* k, int64_t v) {
            lua_pushinteger(L_, v);
            lua_setfield(L_, -2, k);
        };

        // 1. d_rank_entry
        constexpr game::db::SqlTemplate kEntryPage =
            "SELECT `server_id`, `score_type`, `user_id`, `score`, `reached_at`, `reach_seq` "
            "FROM `d_rank_entry` "
            "WHERE (`server_id`, `score_type`, `user_id`) > (?, ?, ?) "
            "ORDER BY `server_id`, `score_type`, `user_id` LIMIT ?";
        int64_t c_sid = 0, c_type = 0, c_uid = 0;
        size_t entry_count = 0;
        for (;;) {
            auto page = query(kEntryPage, {c_sid, c_type, c_uid, page_size});
            if (!page.ok) {
                LOG_ERROR("[DB] Failed to preload d_rank_entry errno=%u", page.error_code);
                return false;
            }
            for (const auto& r : page.data.rows) {
                if (r.size() != 6) return false;
                int64_t v[6]{};
                for (int i = 0; i < 6; ++i) {
                    if (!parse_i64_col(r[i], v[i])) return false;
                }
                if (!PushGlobalFunc("OnRankEntry")) break;
                lua_createtable(L_, 0, 6);
                set_int("server_id", v[0]);
                set_int("score_type", v[1]);
                set_int("user_id", v[2]);
                set_int("score", v[3]);
                set_int("reached_at", v[4]);
                set_int("reach_seq", v[5]);
                if (!ProtectedCall(1, 0, "OnRankEntry")) return false;
                c_sid = v[0]; c_type = v[1]; c_uid = v[2];
                ++entry_count;
            }
            if (page.data.rows.size() < page_size) break;
        }
        LOG_INFO("[DB] Loaded %zu rank history entries", entry_count);

        // 2. d_rank_pvp_win
        if (PushGlobalFunc("OnRankPvpWin")) {
            lua_pop(L_, 2);
            constexpr game::db::SqlTemplate kWinPage =
                "SELECT `server_id`, `board_id`, `period_id`, `user_id`, `day_key`, `target_uid`, "
                "`reached_at`, `reach_seq` FROM `d_rank_pvp_win` "
                "WHERE (`server_id`, `board_id`, `period_id`, `user_id`, `day_key`, `target_uid`) > (?, ?, ?, ?, ?, ?) "
                "ORDER BY `server_id`, `board_id`, `period_id`, `user_id`, `day_key`, `target_uid` LIMIT ?";
            int64_t w_sid = 0, w_bid = 0, w_pid = 0, w_uid = 0, w_day = 0, w_tgt = 0;
            size_t win_count = 0;
            for (;;) {
                auto page = query(kWinPage, {w_sid, w_bid, w_pid, w_uid, w_day, w_tgt, page_size});
                if (!page.ok) {
                    LOG_ERROR("[DB] Failed to preload d_rank_pvp_win errno=%u", page.error_code);
                    return false;
                }
                for (const auto& r : page.data.rows) {
                    if (r.size() != 8) return false;
                    int64_t v[8]{};
                    for (int i = 0; i < 8; ++i) {
                        if (!parse_i64_col(r[i], v[i])) return false;
                    }
                    if (!PushGlobalFunc("OnRankPvpWin")) break;
                    lua_createtable(L_, 0, 8);
                    set_int("server_id", v[0]);
                    set_int("board_id", v[1]);
                    set_int("period_id", v[2]);
                    set_int("user_id", v[3]);
                    set_int("day_key", v[4]);
                    set_int("target_uid", v[5]);
                    set_int("reached_at", v[6]);
                    set_int("reach_seq", v[7]);
                    if (!ProtectedCall(1, 0, "OnRankPvpWin")) return false;
                    w_sid = v[0]; w_bid = v[1]; w_pid = v[2]; w_uid = v[3]; w_day = v[4]; w_tgt = v[5];
                    ++win_count;
                }
                if (page.data.rows.size() < page_size) break;
            }
            LOG_INFO("[DB] Loaded %zu rank pvp first-wins", win_count);
        }

        // 3. d_rank_reward（历史已结算获奖名单快照）
        if (PushGlobalFunc("OnRankReward")) {
            lua_pop(L_, 2);
            constexpr game::db::SqlTemplate kRewardPage =
                "SELECT `server_id`, `board_id`, `period_id`, `user_id`, `rank_no`, `score`, "
                "`reached_at`, `reach_seq`, `gold` FROM `d_rank_reward` "
                "WHERE (`server_id`, `board_id`, `period_id`, `rank_no`) > (?, ?, ?, ?) "
                "ORDER BY `server_id`, `board_id`, `period_id`, `rank_no` LIMIT ?";
            int64_t r_sid = 0, r_bid = 0, r_pid = 0, r_rno = 0;
            size_t reward_count = 0;
            for (;;) {
                auto page = query(kRewardPage, {r_sid, r_bid, r_pid, r_rno, page_size});
                if (!page.ok) {
                    LOG_ERROR("[DB] Failed to preload d_rank_reward errno=%u", page.error_code);
                    return false;
                }
                for (const auto& r : page.data.rows) {
                    if (r.size() != 9) return false;
                    int64_t v[9]{};
                    for (int i = 0; i < 9; ++i) {
                        if (!parse_i64_col(r[i], v[i])) return false;
                    }
                    if (!PushGlobalFunc("OnRankReward")) break;
                    lua_createtable(L_, 0, 9);
                    set_int("server_id", v[0]);
                    set_int("board_id", v[1]);
                    set_int("period_id", v[2]);
                    set_int("user_id", v[3]);
                    set_int("rank_no", v[4]);
                    set_int("score", v[5]);
                    set_int("reached_at", v[6]);
                    set_int("reach_seq", v[7]);
                    set_int("gold", v[8]);
                    if (!ProtectedCall(1, 0, "OnRankReward")) return false;
                    r_sid = v[0]; r_bid = v[1]; r_pid = v[2]; r_rno = v[4];
                    ++reward_count;
                }
                if (page.data.rows.size() < page_size) break;
            }
            LOG_INFO("[DB] Loaded %zu rank reward rows", reward_count);
        }
    }
    return true;
}

bool LuaEngine::RegisterSnapshotTable(SnapshotTable table) {
    if (L_) return false;
    auto plan = game::db::SnapshotPlan::Compile(std::move(table));
    if (!plan) return false;
    const auto& name = plan->Table().name;
    return snapshot_tables_.try_emplace(name, std::move(*plan)).second;
}

int LuaEngine::L_SnapshotTables(lua_State* L) {
    auto* engine = FromLua(L);
    lua_newtable(L);
    if (!engine) return 1;
    for (const auto& [name, plan] : engine->snapshot_tables_) {
        const auto& table = plan.Table();
        lua_createtable(L, 0, 4);
        lua_pushstring(L, table.shard_key.c_str());
        lua_setfield(L, -2, "shard_key");
        PushColumns(L, table.keys);
        lua_setfield(L, -2, "keys");
        lua_pushboolean(L, name == DUserCounter::kTable || name == DUserBehavior::kTable ||
                           name == DUserQuest::kTable);
        lua_setfield(L, -2, "full_snapshot");
        PushColumns(L, table.fields);
        lua_setfield(L, -2, "fields");
        lua_setfield(L, -2, name.c_str());
    }
    return 1;
}

int LuaEngine::L_DbLoadRecord(lua_State* L) { return SubmitRecord(L, false); }
int LuaEngine::L_DbSaveRecord(lua_State* L) { return SubmitRecord(L, true); }

int LuaEngine::SubmitRecord(lua_State* L, bool save) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    const int cb = save ? 4 : 3;
    if (lua_type(L, 1) != LUA_TSTRING || !lua_istable(L, 2) ||
        (save && !lua_istable(L, 3)) || !lua_isfunction(L, cb)) return Reject(L, "invalid_argument");
    const auto it = engine->snapshot_tables_.find(std::string(ReadString(L, 1)));
    if (it == engine->snapshot_tables_.end()) return Reject(L, "unknown_table");
    const auto& plan = it->second;
    const auto* table = &plan.Table();
    int64_t shard = -1;
    game::db::SqlParams params;
    std::optional<game::db::SqlTemplate> update;
    if (save) {
        update = BindUpdate(L, plan, params);
        if (!update) return Reject(L, "invalid_fields");
    }
    if (!BindKeys(L, *table, params, shard)) return Reject(L, "invalid_key");
    const bool item = table->name == DUserItem::kTable;
    const bool counter = table->name == DUserCounter::kTable;
    const bool behavior = table->name == DUserBehavior::kTable;
    const bool quest = table->name == DUserQuest::kTable;
    if (item && save) {
        // BindUpdate 绑定可写列和时间，BindKeys 追加复合键。首次获得物品时没有旧行。
        static_assert(DUserItem::kWritable.size() == 1 &&
                      DUserItem::kColumns[DUserItem::kWritable[0]].name == "quantity" &&
                      DUserItem::kColumns[DUserItem::kKeys[0]].name == "user_id" &&
                      DUserItem::kColumns[DUserItem::kKeys[1]].name == "item_id");
        if (params.size() != 4 || params[0].IntVal() < 0 || shard <= 0 || params[3].IntVal() <= 0)
            return Reject(L, "invalid_fields");
        update = game::db::SqlTemplate(
            "INSERT INTO d_user_item (quantity, updated_at, user_id, item_id) VALUES (?, ?, ?, ?) AS incoming "
            "ON DUPLICATE KEY UPDATE quantity = incoming.quantity, updated_at = incoming.updated_at");
    } else if (behavior && save) {
        static_assert(DUserBehavior::kWritable.size() == 3 &&
                      DUserBehavior::kColumns[DUserBehavior::kWritable[0]].name == "period_id" &&
                      DUserBehavior::kColumns[DUserBehavior::kWritable[1]].name == "reset_at" &&
                      DUserBehavior::kColumns[DUserBehavior::kWritable[2]].name == "progress" &&
                      DUserBehavior::kColumns[DUserBehavior::kKeys[0]].name == "user_id" &&
                      DUserBehavior::kColumns[DUserBehavior::kKeys[1]].name == "rule_id");
        if (params.size() != 6 || params[0].IntVal() < 0 || params[1].IntVal() < 0 ||
            (params[0].IntVal() == 0) != (params[1].IntVal() == 0) ||
            params[2].IntVal() < 0 || shard <= 0 || params[5].IntVal() <= 0)
            return Reject(L, "invalid_fields");
        update = game::db::SqlTemplate(
            "INSERT INTO d_user_behavior (period_id, reset_at, progress, updated_at, user_id, rule_id) "
            "VALUES (?, ?, ?, ?, ?, ?) AS incoming ON DUPLICATE KEY UPDATE "
            "period_id = incoming.period_id, reset_at = incoming.reset_at, "
            "progress = incoming.progress, updated_at = incoming.updated_at");
    } else if (counter && save) {
        // 周期与两类已用次数必须同时覆盖，避免新周期继承上期的付费次数。
        static_assert(DUserCounter::kWritable.size() == 4 &&
                      DUserCounter::kColumns[DUserCounter::kWritable[0]].name == "period_id" &&
                      DUserCounter::kColumns[DUserCounter::kWritable[1]].name == "reset_at" &&
                      DUserCounter::kColumns[DUserCounter::kWritable[2]].name == "free_used" &&
                      DUserCounter::kColumns[DUserCounter::kWritable[3]].name == "paid_used" &&
                      DUserCounter::kColumns[DUserCounter::kKeys[0]].name == "user_id" &&
                      DUserCounter::kColumns[DUserCounter::kKeys[1]].name == "counter_id" &&
                      DUserCounter::kColumns[DUserCounter::kKeys[2]].name == "scope_id");
        if (params.size() != 8 || params[0].IntVal() <= 0 || params[1].IntVal() <= 0 ||
            params[2].IntVal() < 0 || params[3].IntVal() < 0 || shard <= 0 ||
            params[6].IntVal() <= 0 || params[7].IntVal() < 0)
            return Reject(L, "invalid_fields");
        update = game::db::SqlTemplate(
            "INSERT INTO d_user_counter (period_id, reset_at, free_used, paid_used, updated_at, user_id, counter_id, scope_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) AS incoming ON DUPLICATE KEY UPDATE "
            "period_id = incoming.period_id, reset_at = incoming.reset_at, "
            "free_used = incoming.free_used, paid_used = incoming.paid_used, updated_at = incoming.updated_at");
    } else if (quest && save) {
        static_assert(DUserQuest::kWritable.size() == 3 &&
                      DUserQuest::kColumns[DUserQuest::kWritable[0]].name == "period_id" &&
                      DUserQuest::kColumns[DUserQuest::kWritable[1]].name == "reset_at" &&
                      DUserQuest::kColumns[DUserQuest::kWritable[2]].name == "claimed_at" &&
                      DUserQuest::kColumns[DUserQuest::kKeys[0]].name == "user_id" &&
                      DUserQuest::kColumns[DUserQuest::kKeys[1]].name == "quest_id");
        if (params.size() != 6 || params[0].IntVal() < 0 || params[1].IntVal() < 0 ||
            (params[0].IntVal() == 0) != (params[1].IntVal() == 0) ||
            params[2].IntVal() <= 0 || shard <= 0 || params[5].IntVal() <= 0)
            return Reject(L, "invalid_fields");
        update = game::db::SqlTemplate(
            "INSERT INTO d_user_quest (period_id, reset_at, claimed_at, updated_at, user_id, quest_id) "
            "VALUES (?, ?, ?, ?, ?, ?) AS incoming ON DUPLICATE KEY UPDATE "
            "period_id = incoming.period_id, reset_at = incoming.reset_at, "
            "claimed_at = incoming.claimed_at, updated_at = incoming.updated_at");
    }
    lua_pushvalue(L, cb);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    auto callback = [weak = std::weak_ptr(engine->db_), engine, table, ref, save,
                     upsert = item || counter || behavior || quest](game::db::DBResult r) {
        // MySQL 对更新既有行的 UPSERT 返回 2，实际只确认一条快照。
        if (upsert && save && r.ok && r.affected_rows == 2) r.affected_rows = 1;
        if (!weak.expired()) engine->OnRecordResult(ref, save, r, *table);
    };
    const auto status = save
        ? engine->db_->proxy.AsyncExecute(shard, std::move(*update), std::move(params), std::move(callback))
        : engine->db_->proxy.AsyncQuery(shard, plan.Load(), std::move(params), std::move(callback));
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_PrepareIds(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    const auto* error = engine->db_->ids.Prepare(ReadServerId(L), ReadString(L, 2));
    if (error) return Reject(L, error);
    lua_pushboolean(L, true);
    return 1;
}

int LuaEngine::L_NextId(lua_State* L) {
    auto* engine = FromLua(L);
    const auto result = engine && engine->db_
        ? engine->db_->ids.Next(ReadServerId(L), ReadString(L, 2))
        : game::idgen::IdResult{0, "db_disabled"};
    if (result.error) {
        lua_pushnil(L);
        lua_pushstring(L, result.error);
        return 2;
    }
    lua_pushinteger(L, result.id);
    return 1;
}

bool ReadArsenalList(lua_State* L, int index, std::vector<DUserArsenal>& out) {
    const auto len = lua_rawlen(L, index);
    out.clear();
    out.reserve(len);
    for (lua_Unsigned i = 1; i <= len; ++i) {
        lua_rawgeti(L, index, static_cast<lua_Integer>(i));
        if (!lua_istable(L, -1)) {
            lua_pop(L, 1);
            return false;
        }
        auto read_int = [&](const char* field, int64_t& dst) -> bool {
            lua_getfield(L, -1, field);
            if (!lua_isinteger(L, -1)) {
                lua_pop(L, 1);
                return false;
            }
            dst = lua_tointeger(L, -1);
            lua_pop(L, 1);
            return true;
        };
        int64_t entry_id = 0, entry_type = 0, obtained_at = 0;
        const bool ok = read_int("entry_id", entry_id) && read_int("entry_type", entry_type) &&
                        read_int("obtained_at", obtained_at);
        lua_pop(L, 1);
        if (!ok || entry_id <= 0 || entry_id > std::numeric_limits<int32_t>::max() ||
            (entry_type != 1 && entry_type != 2) || obtained_at < 0) {
            return false;
        }
        out.push_back(DUserArsenal{0, static_cast<int32_t>(entry_id), static_cast<int32_t>(entry_type), obtained_at});
    }
    return true;
}

int LuaEngine::L_DbInsertUser(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 4 || !lua_istable(L, 1) || !lua_istable(L, 2) ||
        !lua_istable(L, 3) || !lua_isfunction(L, 4))
        return Reject(L, "invalid_argument");
    DUser row;
    DUserFighter fighter;
    std::vector<DUserArsenal> arsenal;
    if (!ReadNewRow(L, 1, row) || !ReadNewRow(L, 2, fighter) ||
        !ReadArsenalList(L, 3, arsenal)) {
        return Reject(L, "invalid_fields");
    }
    if (row.account.empty() || row.server_id <= 0) return Reject(L, "invalid_argument");
    const auto next = engine->db_->ids.Next(row.server_id, "user");
    if (next.error) return Reject(L, next.error);

    row.user_id = next.id;
    fighter.user_id = next.id;
    for (auto& item : arsenal) item.user_id = next.id;
    lua_pushvalue(L, 4);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = game::db::CreatePlayer(engine->db_->proxy, row, fighter, arsenal,
        [weak = std::weak_ptr(engine->db_), engine, ref, row](game::db::DBResult r) {
            if (weak.expired()) return;
            if (r.ok && !engine->PublishUserBase(row)) r.ok = false;
            if (!r.ok) {
                // 失败时可能已有部分记录落库，保留本次分配的 UID 供核对。
                LOG_WARN("[Player] Create unconfirmed server=%d uid=%lld errno=%u",
                         row.server_id, static_cast<long long>(row.user_id), r.error_code);
            }
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, row.user_id);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_insert_user");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbLoadItems(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_isinteger(L, 1) || lua_tointeger(L, 1) <= 0 || !lua_isfunction(L, 2))
        return Reject(L, "invalid_argument");
    const auto uid = lua_tointeger(L, 1);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(uid,
        "SELECT user_id, item_id, quantity, updated_at FROM d_user_item WHERE user_id = ? AND quantity <> 0", {uid},
        [weak = std::weak_ptr(engine->db_), engine, ref, uid](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_createtable(state, 0, static_cast<int>(r.data.rows.size()));
            for (size_t i = 0; r.ok && i < r.data.rows.size(); ++i) {
                auto row = game::db::TableStore<DUserItem>::DecodeAt(r.data, i);
                if (!row || row->user_id != uid || row->quantity <= 0) {
                    r.ok = false;
                    break;
                }
                lua_pushinteger(state, row->quantity);
                lua_rawseti(state, -2, row->item_id);
            }
            if (!r.ok) {
                lua_pop(state, 1);
                lua_pushnil(state);
            }
            lua_pushboolean(state, r.ok);
            lua_insert(state, -2);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_load_items");
        });
    return FinishSubmit(L, ref, status);
}

// 周期计数和行为进度均按角色一次性载入，按生成的列顺序解码。
template<class Row>
int LuaEngine::LoadProgressRows(lua_State* L, game::db::SqlTemplate query, const char* label) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_isinteger(L, 1) || lua_tointeger(L, 1) <= 0 || !lua_isfunction(L, 2))
        return Reject(L, "invalid_argument");
    const auto uid = lua_tointeger(L, 1);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(uid, std::move(query),
        {uid, game::core::TimeUtil::NowSec()},
        [weak = std::weak_ptr(engine->db_), engine, ref, uid, label](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_createtable(state, static_cast<int>(r.data.rows.size()), 0);
            for (size_t i = 0; r.ok && i < r.data.rows.size(); ++i) {
                auto row = game::db::TableStore<Row>::DecodeAt(r.data, i);
                if (!row || row->user_id != uid) {
                    r.ok = false;
                    break;
                }
                lua_createtable(state, 0, Row::kColumns.size() - 1);
                for (const auto& column : Row::kColumns) {
                    if (column.name == "updated_at") continue;
                    lua_pushinteger(state, column.Read(*row).IntVal());
                    lua_setfield(state, -2, column.name.data());
                }
                lua_rawseti(state, -2, static_cast<lua_Integer>(i + 1));
            }
            if (!r.ok) {
                lua_pop(state, 1);
                lua_pushnil(state);
            }
            lua_pushboolean(state, r.ok);
            lua_insert(state, -2);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, label);
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbLoadCounters(lua_State* L) {
    return LoadProgressRows<DUserCounter>(L,
        "SELECT user_id, counter_id, scope_id, period_id, reset_at, free_used, paid_used, updated_at "
        "FROM d_user_counter WHERE user_id = ? AND reset_at > ?", "db_load_counters");
}

int LuaEngine::L_DbLoadBehaviors(lua_State* L) {
    return LoadProgressRows<DUserBehavior>(L,
        "SELECT user_id, rule_id, period_id, reset_at, progress, updated_at "
        "FROM d_user_behavior WHERE user_id = ? AND (reset_at = 0 OR reset_at > ?)", "db_load_behaviors");
}

int LuaEngine::L_DbLoadQuests(lua_State* L) {
    return LoadProgressRows<DUserQuest>(L,
        "SELECT user_id, quest_id, period_id, reset_at, claimed_at, updated_at "
        "FROM d_user_quest WHERE user_id = ? AND (reset_at = 0 OR reset_at > ?)", "db_load_quests");
}

int LuaEngine::L_DbLoadArsenal(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_isinteger(L, 1) || !lua_isfunction(L, 2))
        return Reject(L, "invalid_argument");
    const auto uid = lua_tointeger(L, 1);
    if (uid <= 0) return Reject(L, "invalid_argument");
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(uid, game::db::kSelectArsenalSql, {uid},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            if (!r.ok) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, r.error_code);
                engine->ProtectedCall(3, 0, "db_load_arsenal");
                return;
            }
            bool decoded = true;
            lua_createtable(state, static_cast<int>(r.data.rows.size()), 0);
            for (size_t i = 0; i < r.data.rows.size(); ++i) {
                const auto& cols = r.data.rows[i];
                if (cols.size() != 3) { decoded = false; break; }
                int64_t vals[3]{};
                for (size_t c = 0; c < 3; ++c) {
                    const auto* end = cols[c].data() + cols[c].size();
                    const auto [ptr, ec] = std::from_chars(cols[c].data(), end, vals[c]);
                    if (ec != std::errc{} || ptr != end) { decoded = false; break; }
                }
                if (!decoded) break;
                lua_createtable(state, 0, 3);
                lua_pushinteger(state, vals[0]);
                lua_setfield(state, -2, "entry_id");
                lua_pushinteger(state, vals[1]);
                lua_setfield(state, -2, "entry_type");
                lua_pushinteger(state, vals[2]);
                lua_setfield(state, -2, "obtained_at");
                lua_rawseti(state, -2, static_cast<lua_Integer>(i + 1));
            }
            if (!decoded) {
                lua_pop(state, 1);
                lua_pushboolean(state, false);
                lua_pushnil(state);
            } else {
                lua_pushboolean(state, true);
                lua_insert(state, -2);
            }
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_load_arsenal");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbInsertArsenal(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 5 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) ||
        !lua_isinteger(L, 3) || !lua_isinteger(L, 4) || !lua_isfunction(L, 5))
        return Reject(L, "invalid_argument");
    const auto uid = lua_tointeger(L, 1);
    const auto entry_id = lua_tointeger(L, 2);
    const auto entry_type = lua_tointeger(L, 3);
    const auto obtained_at = lua_tointeger(L, 4);
    if (uid <= 0 || entry_id <= 0 || entry_id > std::numeric_limits<int32_t>::max() ||
        (entry_type != 1 && entry_type != 2) || obtained_at < 0)
        return Reject(L, "invalid_argument");
    lua_pushvalue(L, 5);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        uid, game::db::kInsertArsenalSql, {uid, entry_id, entry_type, obtained_at},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_insert_arsenal");
        });
    return FinishSubmit(L, ref, status);
}

void LuaEngine::OnRecordResult(int ref, bool save, const game::db::DBResult& result,
                               const SnapshotTable& table) {
    lua_pushcfunction(L_, &LuaEngine::TracebackHandler);
    lua_rawgeti(L_, LUA_REGISTRYINDEX, ref);
    luaL_unref(L_, LUA_REGISTRYINDEX, ref);
    lua_pushboolean(L_, result.ok);
    if (!result.ok) {
        lua_pushnil(L_);
    } else if (save) {
        lua_pushinteger(L_, result.affected_rows);
    } else if (!PushRecord(L_, result.data, table)) {
        LOG_ERROR("[DBProxy] Unexpected result for %s", table.name.c_str());
        lua_pop(L_, 1);
        lua_pushboolean(L_, false);
        lua_pushnil(L_);
    }
    lua_pushinteger(L_, result.error_code);
    ProtectedCall(3, 0, save ? "db_save_record" : "db_load_record");
}

namespace {

bool ReadTableInt(lua_State* L, int idx, const char* field, int64_t& out) {
    lua_getfield(L, idx, field);
    if (!lua_isinteger(L, -1)) { lua_pop(L, 1); return false; }
    out = lua_tointeger(L, -1);
    lua_pop(L, 1);
    return true;
}

bool ReadTableStr(lua_State* L, int idx, const char* field, std::string& out, size_t max_chars) {
    lua_getfield(L, idx, field);
    if (lua_type(L, -1) != LUA_TSTRING) { lua_pop(L, 1); return false; }
    size_t len = 0;
    const char* s = lua_tolstring(L, -1, &len);
    const auto chars = static_cast<size_t>(std::count_if(s, s + len, [](unsigned char b) { return (b & 0xc0) != 0x80; }));
    if (chars > max_chars) { lua_pop(L, 1); return false; }
    out.assign(s, len);
    lua_pop(L, 1);
    return true;
}

std::string BytesToHex(std::string_view raw) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.resize(raw.size() * 2);
    for (size_t i = 0; i < raw.size(); ++i) {
        const auto b = static_cast<unsigned char>(raw[i]);
        out[i * 2] = kHex[b >> 4];
        out[i * 2 + 1] = kHex[b & 0x0f];
    }
    return out;
}

constexpr game::db::SqlTemplate kInsertReplay =
    "INSERT INTO `d_battle_replay` (`replay_id`, `created_at`, `payload_hex`) VALUES (?, ?, ?)";

const char* EncodeReplay(lua_State* L, int index, std::string& hex) {
    std::string err, bytes;
    auto msg = ReadProto(L, index, client::BattleReplay::default_instance(), err);
    if (!msg) return "invalid_payload";
    if (!msg->SerializeToString(&bytes)) return "serialize_failed";
    if (bytes.size() > 7000) return "replay_too_large";
    hex = BytesToHex(bytes);
    return nullptr;
}

// 列表、按 ID 读取和物理清理共用同一条过期边界。
int64_t BattleCutoff() {
    constexpr int64_t kRetentionSec = 7 * 86400;
    return game::core::TimeUtil::NowSec() - kRetentionSec;
}

bool HexToBytes(std::string_view hex, std::string& out) {
    if (hex.size() % 2 != 0) return false;
    auto nib = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    out.resize(hex.size() / 2);
    for (size_t i = 0; i < out.size(); ++i) {
        const int hi = nib(hex[i * 2]);
        const int lo = nib(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<char>((hi << 4) | lo);
    }
    return true;
}

bool ParseI64(const std::string& s, int64_t& out) {
    const auto* end = s.data() + s.size();
    const auto [ptr, ec] = std::from_chars(s.data(), end, out);
    return ec == std::errc{} && ptr == end;
}

}  // namespace

int LuaEngine::L_DbUpsertDefenseSnapshot(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_istable(L, 1) || !lua_isfunction(L, 2))
        return Reject(L, "invalid_argument");

    int64_t uid = 0, sid = 0, sp = 0, lv = 0, power = 0, hp = 0, str = 0, agi = 0, spd = 0, ver = 0, upd = 0;
    std::string name, wcsv, scsv;
    if (!ReadTableInt(L, 1, "user_id", uid) || uid <= 0 ||
        !ReadTableInt(L, 1, "server_id", sid) || sid <= 0 ||
        !ReadTableStr(L, 1, "name", name, 64) ||
        !ReadTableInt(L, 1, "species_id", sp) ||
        !ReadTableInt(L, 1, "level", lv) ||
        !ReadTableInt(L, 1, "combat_power", power) ||
        !ReadTableInt(L, 1, "base_hp_max", hp) ||
        !ReadTableInt(L, 1, "base_str", str) ||
        !ReadTableInt(L, 1, "base_agi", agi) ||
        !ReadTableInt(L, 1, "base_spd", spd) ||
        !ReadTableStr(L, 1, "weapon_csv", wcsv, 256) ||
        !ReadTableStr(L, 1, "skill_csv", scsv, 256) ||
        !ReadTableInt(L, 1, "snapshot_ver", ver) ||
        !ReadTableInt(L, 1, "updated_at", upd)) {
        return Reject(L, "invalid_fields");
    }

    constexpr game::db::SqlTemplate kUpsertSql =
        "INSERT INTO `d_defense_snapshot` (`user_id`, `server_id`, `name`, `species_id`, `level`, "
        "`combat_power`, `base_hp_max`, `base_str`, `base_agi`, `base_spd`, `weapon_csv`, `skill_csv`, "
        "`snapshot_ver`, `updated_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
        "ON DUPLICATE KEY UPDATE `server_id` = VALUES(`server_id`), `name` = VALUES(`name`), "
        "`species_id` = VALUES(`species_id`), `level` = VALUES(`level`), "
        "`combat_power` = VALUES(`combat_power`), `base_hp_max` = VALUES(`base_hp_max`), "
        "`base_str` = VALUES(`base_str`), `base_agi` = VALUES(`base_agi`), `base_spd` = VALUES(`base_spd`), "
        "`weapon_csv` = VALUES(`weapon_csv`), `skill_csv` = VALUES(`skill_csv`), "
        "`snapshot_ver` = VALUES(`snapshot_ver`), `updated_at` = VALUES(`updated_at`)";

    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    game::db::SqlParams params{uid, sid, name, sp, lv, power, hp, str, agi, spd, wcsv, scsv, ver, upd};
    const auto status = engine->db_->proxy.AsyncExecute(uid, kUpsertSql, std::move(params),
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_upsert_defense_snapshot");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbInsertBattleRecord(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_istable(L, 1) || !lua_isfunction(L, 2))
        return Reject(L, "invalid_argument");

    int64_t rid = 0, owner = 0, rep_id = 0, btype = 0, is_atk = 0, opp_uid = 0;
    int64_t opp_sp = 0, opp_lv = 0, opp_pow = 0, is_win = 0, can_rev = 0, rev_exp = 0, created = 0;
    std::string opp_name, summary;
    if (!ReadTableInt(L, 1, "record_id", rid) || rid <= 0 ||
        !ReadTableInt(L, 1, "owner_uid", owner) || owner <= 0 ||
        !ReadTableInt(L, 1, "replay_id", rep_id) || rep_id <= 0 ||
        !ReadTableInt(L, 1, "battle_type", btype) ||
        !ReadTableInt(L, 1, "is_attacker", is_atk) ||
        !ReadTableInt(L, 1, "opponent_uid", opp_uid) ||
        !ReadTableStr(L, 1, "opponent_name", opp_name, 64) ||
        !ReadTableInt(L, 1, "opponent_species_id", opp_sp) ||
        !ReadTableInt(L, 1, "opponent_level", opp_lv) ||
        !ReadTableInt(L, 1, "opponent_power", opp_pow) ||
        !ReadTableInt(L, 1, "is_win", is_win) ||
        !ReadTableInt(L, 1, "can_revenge", can_rev) ||
        !ReadTableInt(L, 1, "revenge_expire_at", rev_exp) ||
        !ReadTableInt(L, 1, "created_at", created) ||
        !ReadTableStr(L, 1, "summary_text", summary, 160)) {
        return Reject(L, "invalid_fields");
    }

    constexpr game::db::SqlTemplate kInsertSql =
        "INSERT INTO `d_battle_record` (`record_id`, `owner_uid`, `replay_id`, `battle_type`, "
        "`is_attacker`, `opponent_uid`, `opponent_name`, `opponent_species_id`, `opponent_level`, "
        "`opponent_power`, `is_win`, `can_revenge`, `revenge_expire_at`, `created_at`, `summary_text`) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

    // PVE 在玩家分片上先存正文再存摘要。同一玩家紧接着查列表和回放时按 FIFO 排在写入之后。
    std::vector<game::db::SqlStatement> inserts;
    if (btype == client::BATTLE_TYPE_PVE) {
        lua_getfield(L, 1, "replay");
        if (!lua_istable(L, -1)) return Reject(L, "missing_replay");
        std::string hex;
        if (const auto* error = EncodeReplay(L, lua_gettop(L), hex)) return Reject(L, error);
        lua_pop(L, 1);
        inserts.push_back({kInsertReplay, {rep_id, created, std::move(hex)}});
    }
    game::db::SqlParams params{rid, owner, rep_id, btype, is_atk, opp_uid, opp_name,
                               opp_sp, opp_lv, opp_pow, is_win, can_rev, rev_exp, created, summary};
    inserts.push_back({kInsertSql, std::move(params)});
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncInsertRows(owner, std::move(inserts),
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_insert_battle_record");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbMarkRevengeUsed(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) || !lua_isfunction(L, 3))
        return Reject(L, "invalid_argument");
    const auto owner = lua_tointeger(L, 1);
    const auto record_id = lua_tointeger(L, 2);
    if (owner <= 0 || record_id <= 0) return Reject(L, "invalid_argument");

    constexpr game::db::SqlTemplate kUpdateSql =
        "UPDATE `d_battle_record` SET `can_revenge` = 0 WHERE `record_id` = ? AND `owner_uid` = ? AND `can_revenge` = 1";
    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(owner, kUpdateSql, {record_id, owner},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_mark_revenge_used");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbLoadBattleRecords(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) || !lua_isfunction(L, 3))
        return Reject(L, "invalid_argument");
    const auto owner = lua_tointeger(L, 1);
    const auto limit = lua_tointeger(L, 2);
    if (owner <= 0 || limit <= 0 || limit > 100) return Reject(L, "invalid_argument");

    constexpr game::db::SqlTemplate kSelectSql =
        "SELECT `record_id`, `replay_id`, `battle_type`, `is_attacker`, `opponent_uid`, `opponent_name`, "
        "`opponent_species_id`, `opponent_level`, `opponent_power`, `is_win`, `can_revenge`, "
        "`revenge_expire_at`, `created_at`, `summary_text` FROM `d_battle_record` "
        "WHERE `owner_uid` = ? AND `created_at` > ? ORDER BY `created_at` DESC, `record_id` DESC LIMIT ?";

    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(owner, kSelectSql, {owner, BattleCutoff(), limit},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            if (!r.ok) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, r.error_code);
                engine->ProtectedCall(3, 0, "db_load_battle_records");
                return;
            }
            bool ok = true;
            lua_createtable(state, static_cast<int>(r.data.rows.size()), 0);
            for (size_t i = 0; i < r.data.rows.size(); ++i) {
                const auto& c = r.data.rows[i];
                if (c.size() != 14) { ok = false; break; }
                int64_t rid = 0, rep_id = 0, btype = 0, is_atk = 0, opp_uid = 0;
                int64_t opp_sp = 0, opp_lv = 0, opp_pow = 0, is_win = 0, can_rev = 0, rev_exp = 0, created = 0;
                if (!ParseI64(c[0], rid) || !ParseI64(c[1], rep_id) || !ParseI64(c[2], btype) ||
                    !ParseI64(c[3], is_atk) || !ParseI64(c[4], opp_uid) || !ParseI64(c[6], opp_sp) ||
                    !ParseI64(c[7], opp_lv) || !ParseI64(c[8], opp_pow) || !ParseI64(c[9], is_win) ||
                    !ParseI64(c[10], can_rev) || !ParseI64(c[11], rev_exp) || !ParseI64(c[12], created)) {
                    ok = false; break;
                }
                lua_createtable(state, 0, 14);
                auto si = [&](const char* k, int64_t v) { lua_pushinteger(state, v); lua_setfield(state, -2, k); };
                auto sb = [&](const char* k, bool v) { lua_pushboolean(state, v); lua_setfield(state, -2, k); };
                auto ss = [&](const char* k, const std::string& v) {
                    lua_pushlstring(state, v.data(), v.size()); lua_setfield(state, -2, k);
                };
                si("record_id", rid); si("replay_id", rep_id); si("battle_type", btype);
                sb("is_attacker", is_atk != 0); si("opponent_uid", opp_uid); ss("opponent_name", c[5]);
                si("opponent_species_id", opp_sp); si("opponent_level", opp_lv); si("opponent_power", opp_pow);
                sb("is_win", is_win != 0); sb("can_revenge", can_rev != 0);
                si("revenge_expire_at", rev_exp); si("created_at", created); ss("summary_text", c[13]);
                lua_rawseti(state, -2, static_cast<lua_Integer>(i + 1));
            }
            if (!ok) {
                lua_pop(state, 1);
                lua_pushboolean(state, false);
                lua_pushnil(state);
            } else {
                lua_pushboolean(state, true);
                lua_insert(state, -2);
            }
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_load_battle_records");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbInsertBattleReplay(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 4 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) ||
        !lua_istable(L, 3) || !lua_isfunction(L, 4))
        return Reject(L, "invalid_argument");
    const auto replay_id = lua_tointeger(L, 1);
    const auto created_at = lua_tointeger(L, 2);
    if (replay_id <= 0 || created_at < 0) return Reject(L, "invalid_argument");

    std::string hex;
    if (const auto* error = EncodeReplay(L, 3, hex)) return Reject(L, error);
    lua_pushvalue(L, 4);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        replay_id, kInsertReplay, {replay_id, created_at, std::move(hex)},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_insert_battle_replay");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbLoadBattleReplay(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) || !lua_isfunction(L, 3))
        return Reject(L, "invalid_argument");
    const auto owner = lua_tointeger(L, 1);
    const auto replay_id = lua_tointeger(L, 2);
    if (owner <= 0 || replay_id <= 0) return Reject(L, "invalid_argument");

    constexpr game::db::SqlTemplate kSelectSql =
        "SELECT `payload_hex` FROM `d_battle_replay` WHERE `replay_id` = ? AND `created_at` > ?";
    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(owner, kSelectSql, {replay_id, BattleCutoff()},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            if (!r.ok) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, r.error_code);
                engine->ProtectedCall(3, 0, "db_load_battle_replay");
                return;
            }
            if (r.data.rows.empty()) {
                lua_pushboolean(state, true);
                lua_pushnil(state);
                lua_pushinteger(state, 0);
                engine->ProtectedCall(3, 0, "db_load_battle_replay");
                return;
            }
            std::string raw;
            client::BattleReplay replay;
            std::string err;
            if (r.data.rows[0].size() != 1 || !HexToBytes(r.data.rows[0][0], raw) ||
                !replay.ParseFromString(raw)) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, 0);
                engine->ProtectedCall(3, 0, "db_load_battle_replay");
                return;
            }
            lua_pushboolean(state, true);
            if (!PushProto(state, replay, err)) {
                lua_pop(state, 1);
                lua_pushboolean(state, false);
                lua_pushnil(state);
            }
            lua_pushinteger(state, 0);
            engine->ProtectedCall(3, 0, "db_load_battle_replay");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbPruneBattleHistory(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || lua_type(L, 1) != LUA_TSTRING || !lua_isfunction(L, 2))
        return Reject(L, "invalid_argument");
    const auto kind = ReadString(L, 1);
    if (kind != "records" && kind != "replays") return Reject(L, "invalid_argument");
    constexpr game::db::SqlTemplate records =
        "DELETE FROM `d_battle_record` WHERE `created_at` <= ? ORDER BY `created_at`, `record_id` LIMIT ?";
    constexpr game::db::SqlTemplate replays =
        "DELETE FROM `d_battle_replay` WHERE `created_at` <= ? ORDER BY `created_at`, `replay_id` LIMIT ?";
    constexpr int64_t kBatch = 500;
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        0, kind == "records" ? records : replays, {BattleCutoff(), kBatch},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            lua_pushinteger(state, r.ok ? r.affected_rows : r.error_code);
            lua_pushboolean(state, r.ok && r.affected_rows == kBatch);
            engine->ProtectedCall(3, 0, "db_prune_battle_history");
        });
    return FinishSubmit(L, ref, status);
}

}  // namespace game::script

namespace game::db {

// 仅用于生成整期获奖快照（1..100 行）的单条多行 INSERT 参数化模板。
class RankSqlBuilder {
public:
    static constexpr size_t kMaxBatchRows = 100;

    static std::optional<SqlTemplate> BatchInsertRewards(size_t row_count) {
        if (row_count == 0 || row_count > kMaxBatchRows) return std::nullopt;
        std::string sql =
            "INSERT INTO `d_rank_reward` "
            "(`server_id`, `board_id`, `period_id`, `user_id`, `rank_no`, `score`, "
            "`reached_at`, `reach_seq`, `gold`) VALUES ";
        sql.reserve(sql.size() + row_count * 31);
        for (size_t i = 0; i < row_count; ++i) {
            if (i > 0) sql.append(", ");
            sql.append("(?, ?, ?, ?, ?, ?, ?, ?, ?)");
        }
        return SqlTemplate(std::move(sql));
    }
};

// 通用邮件系统批量参数化模板（1..100 行批量投递 / 批量领奖 / 批量删除）。
class MailSqlBuilder {
public:
    static constexpr size_t kMaxBatchRows = 100;

    static std::optional<SqlTemplate> BatchInsert(size_t row_count) {
        if (row_count == 0 || row_count > kMaxBatchRows) return std::nullopt;
        std::string sql =
            "INSERT IGNORE INTO `d_mail` "
            "(`mail_id`, `user_id`, `mail_type`, `title`, `content`, `attachments_csv`, "
            "`source_key`, `is_read`, `claimed_at`, `created_at`, `expire_at`) VALUES ";
        sql.reserve(sql.size() + row_count * 37);
        for (size_t i = 0; i < row_count; ++i) {
            if (i > 0) sql.append(", ");
            sql.append("(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        }
        return SqlTemplate(std::move(sql));
    }

    static std::optional<SqlTemplate> ClaimBatch(size_t id_count) {
        if (id_count == 0 || id_count > kMaxBatchRows) return std::nullopt;
        std::string sql =
            "UPDATE `d_mail` SET `is_read` = 1, `claimed_at` = ? "
            "WHERE `user_id` = ? AND `claimed_at` = 0 AND `attachments_csv` <> ? "
            "AND `expire_at` > ? AND `mail_id` IN (";
        sql.reserve(sql.size() + id_count * 3 + 2);
        for (size_t i = 0; i < id_count; ++i) {
            if (i > 0) sql.append(", ");
            sql.push_back('?');
        }
        sql.push_back(')');
        return SqlTemplate(std::move(sql));
    }

    static std::optional<SqlTemplate> DeleteBatch(size_t id_count) {
        if (id_count == 0 || id_count > kMaxBatchRows) return std::nullopt;
        std::string sql =
            "DELETE FROM `d_mail` WHERE `user_id` = ? "
            "AND (`attachments_csv` = ? OR `claimed_at` > 0) AND `mail_id` IN (";
        sql.reserve(sql.size() + id_count * 3 + 2);
        for (size_t i = 0; i < id_count; ++i) {
            if (i > 0) sql.append(", ");
            sql.push_back('?');
        }
        sql.push_back(')');
        return SqlTemplate(std::move(sql));
    }
};

}  // namespace game::db

namespace game::script {

namespace {

void PushRankedEntry(lua_State* L, const game::core::RankedEntryView& item) {
    lua_createtable(L, 0, 6);
    lua_pushinteger(L, item.rank_no);    lua_setfield(L, -2, "rank_no");
    lua_pushinteger(L, item.user_id);    lua_setfield(L, -2, "user_id");
    lua_pushinteger(L, item.score);      lua_setfield(L, -2, "score");
    lua_pushinteger(L, item.reached_at); lua_setfield(L, -2, "reached_at");
    lua_pushinteger(L, item.reach_seq);  lua_setfield(L, -2, "reach_seq");
    lua_pushinteger(L, item.version);    lua_setfield(L, -2, "version");
}

}  // namespace

// ==================== Boost.MultiIndex 单服排行榜内存索引 ====================

int LuaEngine::L_RankUpsert(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->rank_store_) return 0;
    const auto key = std::string(ReadString(L, 1));
    const auto uid = luaL_checkinteger(L, 2);
    const auto score = luaL_checkinteger(L, 3);
    const auto reached_at = luaL_checkinteger(L, 4);
    const auto reach_seq = luaL_checkinteger(L, 5);
    const bool strict = lua_gettop(L) >= 6 ? lua_toboolean(L, 6) != 0 : true;
    const auto res = engine->rank_store_->Upsert(key, uid, score, reached_at, reach_seq, strict);
    lua_pushboolean(L, res.updated);
    lua_pushinteger(L, res.version);
    return 2;
}

int LuaEngine::L_RankGet(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->rank_store_) { lua_pushnil(L); return 1; }
    const auto key = std::string(ReadString(L, 1));
    const auto uid = luaL_checkinteger(L, 2);
    const auto item = engine->rank_store_->Find(key, uid);
    if (!item) {
        lua_pushnil(L);
        return 1;
    }
    PushRankedEntry(L, *item);
    return 1;
}

int LuaEngine::L_RankPage(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->rank_store_) { lua_pushnil(L); return 1; }
    const auto key = std::string(ReadString(L, 1));
    const auto min_score = luaL_checkinteger(L, 2);
    const auto offset = luaL_checkinteger(L, 3);
    const auto limit = luaL_checkinteger(L, 4);
    if (offset < 0 || limit < 0) return luaL_error(L, "invalid rank_page offset/limit");
    const auto page = engine->rank_store_->Page(key, min_score, static_cast<size_t>(offset),
                                                static_cast<size_t>(limit));
    lua_createtable(L, 0, 3);
    lua_createtable(L, static_cast<int>(page.entries.size()), 0);
    for (size_t i = 0; i < page.entries.size(); ++i) {
        PushRankedEntry(L, page.entries[i]);
        lua_rawseti(L, -2, static_cast<lua_Integer>(i + 1));
    }
    lua_setfield(L, -2, "entries");
    lua_pushinteger(L, static_cast<lua_Integer>(page.total_qualified));
    lua_setfield(L, -2, "total_qualified");
    lua_pushinteger(L, page.version);
    lua_setfield(L, -2, "version");
    return 1;
}

int LuaEngine::L_RankTop(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->rank_store_) { lua_newtable(L); return 1; }
    const auto key = std::string(ReadString(L, 1));
    const auto min_score = luaL_checkinteger(L, 2);
    const auto limit = luaL_checkinteger(L, 3);
    const auto max_reached_at = lua_gettop(L) >= 4 ? luaL_checkinteger(L, 4) : 0;
    if (limit < 0) return luaL_error(L, "invalid rank_top limit");
    const auto rows = engine->rank_store_->TopBefore(key, min_score, static_cast<size_t>(limit),
                                                     max_reached_at);
    lua_createtable(L, static_cast<int>(rows.size()), 0);
    for (size_t i = 0; i < rows.size(); ++i) {
        PushRankedEntry(L, rows[i]);
        lua_rawseti(L, -2, static_cast<lua_Integer>(i + 1));
    }
    return 1;
}

int LuaEngine::L_RankStats(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->rank_store_) { lua_pushnil(L); return 1; }
    const auto key = std::string(ReadString(L, 1));
    const auto s = engine->rank_store_->Stats(key);
    lua_createtable(L, 0, 4);
    lua_pushinteger(L, static_cast<lua_Integer>(s.size)); lua_setfield(L, -2, "size");
    lua_pushinteger(L, s.version);                        lua_setfield(L, -2, "version");
    lua_pushinteger(L, s.max_reached_at);                 lua_setfield(L, -2, "max_reached_at");
    lua_pushinteger(L, s.max_reach_seq);                  lua_setfield(L, -2, "max_reach_seq");
    return 1;
}

int LuaEngine::L_RankClear(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->rank_store_) return 0;
    if (lua_gettop(L) >= 1 && lua_type(L, 1) == LUA_TSTRING) {
        engine->rank_store_->Clear(std::string(ReadString(L, 1)));
    } else {
        engine->rank_store_->ClearAll();
    }
    return 0;
}

// ==================== 排行榜异步持久化接口 ====================

int LuaEngine::L_DbRankUpsertEntry(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 7 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) ||
        !lua_isinteger(L, 3) || !lua_isinteger(L, 4) || !lua_isinteger(L, 5) ||
        !lua_isinteger(L, 6) || !lua_isfunction(L, 7)) {
        return Reject(L, "invalid_argument");
    }
    const auto sid = lua_tointeger(L, 1);
    const auto stype = lua_tointeger(L, 2);
    const auto uid = lua_tointeger(L, 3);
    const auto score = lua_tointeger(L, 4);
    const auto reached_at = lua_tointeger(L, 5);
    const auto reach_seq = lua_tointeger(L, 6);
    if (sid <= 0 || stype <= 0 || uid <= 0 || score < 0 || reached_at < 0 || reach_seq < 0) {
        return Reject(L, "invalid_argument");
    }

    // MySQL 按从左到右求值 SET：先用旧 score 判定更新 reached_at/reach_seq，再更新 score。
    constexpr game::db::SqlTemplate kUpsertEntry =
        "INSERT INTO `d_rank_entry` (`server_id`, `score_type`, `user_id`, `score`, `reached_at`, `reach_seq`) "
        "VALUES (?, ?, ?, ?, ?, ?) AS incoming "
        "ON DUPLICATE KEY UPDATE "
        "`reached_at` = IF(`d_rank_entry`.`score` < incoming.`score`, incoming.`reached_at`, `d_rank_entry`.`reached_at`), "
        "`reach_seq` = IF(`d_rank_entry`.`score` < incoming.`score`, incoming.`reach_seq`, `d_rank_entry`.`reach_seq`), "
        "`score` = IF(`d_rank_entry`.`score` < incoming.`score`, incoming.`score`, `d_rank_entry`.`score`)";

    lua_pushvalue(L, 7);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        uid, kUpsertEntry, {sid, stype, uid, score, reached_at, reach_seq},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_rank_upsert_entry");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbRankInsertPvpWin(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 9 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) ||
        !lua_isinteger(L, 3) || !lua_isinteger(L, 4) || !lua_isinteger(L, 5) ||
        !lua_isinteger(L, 6) || !lua_isinteger(L, 7) || !lua_isinteger(L, 8) ||
        !lua_isfunction(L, 9)) {
        return Reject(L, "invalid_argument");
    }
    const auto sid = lua_tointeger(L, 1);
    const auto bid = lua_tointeger(L, 2);
    const auto pid = lua_tointeger(L, 3);
    const auto uid = lua_tointeger(L, 4);
    const auto day_key = lua_tointeger(L, 5);
    const auto target_uid = lua_tointeger(L, 6);
    const auto reached_at = lua_tointeger(L, 7);
    const auto reach_seq = lua_tointeger(L, 8);
    if (sid <= 0 || bid <= 0 || pid <= 0 || uid <= 0 || day_key <= 0 || target_uid <= 0 ||
        reached_at < 0 || reach_seq < 0) {
        return Reject(L, "invalid_argument");
    }

    constexpr game::db::SqlTemplate kInsertWin =
        "INSERT INTO `d_rank_pvp_win` "
        "(`server_id`, `board_id`, `period_id`, `user_id`, `day_key`, `target_uid`, `reached_at`, `reach_seq`) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

    lua_pushvalue(L, 9);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        uid, kInsertWin, {sid, bid, pid, uid, day_key, target_uid, reached_at, reach_seq},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_rank_insert_pvp_win");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbRankInsertRewards(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_istable(L, 2) || !lua_isfunction(L, 3)) {
        return Reject(L, "invalid_argument");
    }
    const auto shard = lua_tointeger(L, 1);
    const auto count = lua_rawlen(L, 2);
    if (shard < 0 || count == 0 || count > game::db::RankSqlBuilder::kMaxBatchRows) {
        return Reject(L, "invalid_argument");
    }
    auto sql = game::db::RankSqlBuilder::BatchInsertRewards(count);
    if (!sql) return Reject(L, "invalid_argument");

    game::db::SqlParams params;
    params.reserve(count * 9);
    for (lua_Unsigned i = 1; i <= count; ++i) {
        lua_rawgeti(L, 2, static_cast<lua_Integer>(i));
        if (!lua_istable(L, -1)) { lua_pop(L, 1); return Reject(L, "invalid_fields"); }
        int64_t sid = 0, bid = 0, pid = 0, uid = 0, rno = 0;
        int64_t score = 0, rat = 0, rseq = 0, gold = 0;
        const bool ok = ReadTableInt(L, -1, "server_id", sid) &&
                        ReadTableInt(L, -1, "board_id", bid) &&
                        ReadTableInt(L, -1, "period_id", pid) &&
                        ReadTableInt(L, -1, "user_id", uid) &&
                        ReadTableInt(L, -1, "rank_no", rno) &&
                        ReadTableInt(L, -1, "score", score) &&
                        ReadTableInt(L, -1, "reached_at", rat) &&
                        ReadTableInt(L, -1, "reach_seq", rseq) &&
                        ReadTableInt(L, -1, "gold", gold);
        lua_pop(L, 1);
        if (!ok || sid <= 0 || bid <= 0 || pid <= 0 || uid <= 0 || rno <= 0 ||
            rno > 100 || gold <= 0 || rat < 0 || rseq < 0) {
            return Reject(L, "invalid_fields");
        }
        params.emplace_back(sid);
        params.emplace_back(bid);
        params.emplace_back(pid);
        params.emplace_back(uid);
        params.emplace_back(rno);
        params.emplace_back(score);
        params.emplace_back(rat);
        params.emplace_back(rseq);
        params.emplace_back(gold);
    }

    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        shard, std::move(*sql), std::move(params),
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_rank_insert_rewards");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbRankLoadPeriodRewards(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 4 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) ||
        !lua_isinteger(L, 3) || !lua_isfunction(L, 4)) {
        return Reject(L, "invalid_argument");
    }
    const auto sid = lua_tointeger(L, 1);
    const auto bid = lua_tointeger(L, 2);
    const auto pid = lua_tointeger(L, 3);
    if (sid <= 0 || bid <= 0 || pid <= 0) return Reject(L, "invalid_argument");

    constexpr game::db::SqlTemplate kLoadPeriod =
        "SELECT `server_id`, `board_id`, `period_id`, `user_id`, `rank_no`, `score`, "
        "`reached_at`, `reach_seq`, `gold` FROM `d_rank_reward` "
        "WHERE `server_id` = ? AND `board_id` = ? AND `period_id` = ? ORDER BY `rank_no` ASC";

    lua_pushvalue(L, 4);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(
        sid, kLoadPeriod, {sid, bid, pid},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            if (!r.ok) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, r.error_code);
                engine->ProtectedCall(3, 0, "db_rank_load_period_rewards");
                return;
            }
            bool decoded = true;
            lua_createtable(state, static_cast<int>(r.data.rows.size()), 0);
            for (size_t i = 0; i < r.data.rows.size(); ++i) {
                const auto& cols = r.data.rows[i];
                if (cols.size() != 9) { decoded = false; break; }
                int64_t v[9]{};
                for (int c = 0; c < 9; ++c) {
                    if (!ParseI64(cols[c], v[c])) { decoded = false; break; }
                }
                if (!decoded) break;
                lua_createtable(state, 0, 9);
                lua_pushinteger(state, v[0]); lua_setfield(state, -2, "server_id");
                lua_pushinteger(state, v[1]); lua_setfield(state, -2, "board_id");
                lua_pushinteger(state, v[2]); lua_setfield(state, -2, "period_id");
                lua_pushinteger(state, v[3]); lua_setfield(state, -2, "user_id");
                lua_pushinteger(state, v[4]); lua_setfield(state, -2, "rank_no");
                lua_pushinteger(state, v[5]); lua_setfield(state, -2, "score");
                lua_pushinteger(state, v[6]); lua_setfield(state, -2, "reached_at");
                lua_pushinteger(state, v[7]); lua_setfield(state, -2, "reach_seq");
                lua_pushinteger(state, v[8]); lua_setfield(state, -2, "gold");
                lua_rawseti(state, -2, static_cast<lua_Integer>(i + 1));
            }
            if (!decoded) {
                lua_pop(state, 1);
                lua_pushboolean(state, false);
                lua_pushnil(state);
            } else {
                lua_pushboolean(state, true);
                lua_insert(state, -2);
            }
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_rank_load_period_rewards");
        });
    return FinishSubmit(L, ref, status);
}

// ============================================================================
// 通用邮件系统 d_mail 异步读写接口
// ============================================================================

int LuaEngine::L_DbMailLoad(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 4 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) ||
        !lua_isinteger(L, 3) || !lua_isfunction(L, 4)) {
        return Reject(L, "invalid_argument");
    }
    const auto uid = lua_tointeger(L, 1);
    const auto limit = lua_tointeger(L, 2);
    const auto now_sec = lua_tointeger(L, 3);
    if (uid <= 0 || limit <= 0 || limit > 100 || now_sec < 0) {
        return Reject(L, "invalid_argument");
    }

    constexpr game::db::SqlTemplate kLoadMails =
        "SELECT `mail_id`, `user_id`, `mail_type`, `title`, `content`, `attachments_csv`, "
        "`source_key`, `is_read`, `claimed_at`, `created_at`, `expire_at` FROM `d_mail` "
        "WHERE `user_id` = ? AND `expire_at` > ? ORDER BY `created_at` DESC, `mail_id` DESC LIMIT ?";

    lua_pushvalue(L, 4);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(
        uid, kLoadMails, {uid, now_sec, limit},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            if (!r.ok) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, r.error_code);
                engine->ProtectedCall(3, 0, "db_mail_load");
                return;
            }
            bool decoded = true;
            lua_createtable(state, static_cast<int>(r.data.rows.size()), 0);
            for (size_t i = 0; i < r.data.rows.size(); ++i) {
                const auto& c = r.data.rows[i];
                if (c.size() != 11) { decoded = false; break; }
                int64_t mid = 0, r_uid = 0, mtype = 0, is_read = 0, claimed = 0, created = 0, expire = 0;
                if (!ParseI64(c[0], mid) || !ParseI64(c[1], r_uid) || !ParseI64(c[2], mtype) ||
                    !ParseI64(c[7], is_read) || !ParseI64(c[8], claimed) ||
                    !ParseI64(c[9], created) || !ParseI64(c[10], expire)) {
                    decoded = false; break;
                }
                lua_createtable(state, 0, 11);
                auto si = [&](const char* k, int64_t v) { lua_pushinteger(state, v); lua_setfield(state, -2, k); };
                auto ss = [&](const char* k, const std::string& v) {
                    lua_pushlstring(state, v.data(), v.size()); lua_setfield(state, -2, k);
                };
                si("mail_id", mid);
                si("user_id", r_uid);
                si("mail_type", mtype);
                ss("title", c[3]);
                ss("content", c[4]);
                ss("attachments_csv", c[5]);
                ss("source_key", c[6]);
                si("is_read", is_read);
                si("claimed_at", claimed);
                si("created_at", created);
                si("expire_at", expire);
                lua_rawseti(state, -2, static_cast<lua_Integer>(i + 1));
            }
            if (!decoded) {
                lua_pop(state, 1);
                lua_pushboolean(state, false);
                lua_pushnil(state);
            } else {
                lua_pushboolean(state, true);
                lua_insert(state, -2);
            }
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_mail_load");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbMailInsertBatch(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_istable(L, 2) || !lua_isfunction(L, 3)) {
        return Reject(L, "invalid_argument");
    }
    const auto shard = lua_tointeger(L, 1);
    const auto count = lua_rawlen(L, 2);
    if (shard < 0 || count == 0 || count > game::db::MailSqlBuilder::kMaxBatchRows) {
        return Reject(L, "invalid_argument");
    }
    auto sql = game::db::MailSqlBuilder::BatchInsert(count);
    if (!sql) return Reject(L, "invalid_argument");

    game::db::SqlParams params;
    params.reserve(count * 11);
    for (lua_Unsigned i = 1; i <= count; ++i) {
        lua_rawgeti(L, 2, static_cast<lua_Integer>(i));
        if (!lua_istable(L, -1)) { lua_pop(L, 1); return Reject(L, "invalid_fields"); }
        int64_t mid = 0, uid = 0, mtype = 0, is_read = 0, claimed = 0, created = 0, expire = 0;
        std::string title, content, att_csv, src_key;
        const bool ok = ReadTableInt(L, -1, "mail_id", mid) &&
                        ReadTableInt(L, -1, "user_id", uid) &&
                        ReadTableInt(L, -1, "mail_type", mtype) &&
                        ReadTableStr(L, -1, "title", title, 64) &&
                        ReadTableStr(L, -1, "content", content, 512) &&
                        ReadTableStr(L, -1, "attachments_csv", att_csv, 256) &&
                        ReadTableStr(L, -1, "source_key", src_key, 96) &&
                        ReadTableInt(L, -1, "is_read", is_read) &&
                        ReadTableInt(L, -1, "claimed_at", claimed) &&
                        ReadTableInt(L, -1, "created_at", created) &&
                        ReadTableInt(L, -1, "expire_at", expire);
        lua_pop(L, 1);
        if (!ok || mid <= 0 || uid <= 0 || mtype <= 0 || title.empty() || src_key.empty() ||
            (is_read != 0 && is_read != 1) || claimed < 0 || created <= 0 || expire <= created) {
            return Reject(L, "invalid_fields");
        }
        params.emplace_back(mid);
        params.emplace_back(uid);
        params.emplace_back(mtype);
        params.emplace_back(std::move(title));
        params.emplace_back(std::move(content));
        params.emplace_back(std::move(att_csv));
        params.emplace_back(std::move(src_key));
        params.emplace_back(is_read);
        params.emplace_back(claimed);
        params.emplace_back(created);
        params.emplace_back(expire);
    }

    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        shard, std::move(*sql), std::move(params),
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_mail_insert_batch");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbMailMarkRead(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_isinteger(L, 2) || !lua_isfunction(L, 3)) {
        return Reject(L, "invalid_argument");
    }
    const auto uid = lua_tointeger(L, 1);
    const auto mid = lua_tointeger(L, 2);
    if (uid <= 0 || mid <= 0) return Reject(L, "invalid_argument");

    constexpr game::db::SqlTemplate kMarkRead =
        "UPDATE `d_mail` SET `is_read` = 1 WHERE `mail_id` = ? AND `user_id` = ? AND `is_read` = 0";

    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        uid, kMarkRead, {mid, uid},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_mail_mark_read");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbMailClaim(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 4 || !lua_isinteger(L, 1) || !lua_istable(L, 2) ||
        !lua_isinteger(L, 3) || !lua_isfunction(L, 4)) {
        return Reject(L, "invalid_argument");
    }
    const auto uid = lua_tointeger(L, 1);
    const auto count = lua_rawlen(L, 2);
    const auto now_sec = lua_tointeger(L, 3);
    if (uid <= 0 || count == 0 || count > game::db::MailSqlBuilder::kMaxBatchRows || now_sec <= 0) {
        return Reject(L, "invalid_argument");
    }
    auto sql = game::db::MailSqlBuilder::ClaimBatch(count);
    if (!sql) return Reject(L, "invalid_argument");

    game::db::SqlParams params;
    params.reserve(4 + count);
    params.emplace_back(now_sec);
    params.emplace_back(uid);
    params.emplace_back(std::string_view(""));
    params.emplace_back(now_sec);
    for (lua_Unsigned i = 1; i <= count; ++i) {
        lua_rawgeti(L, 2, static_cast<lua_Integer>(i));
        if (!lua_isinteger(L, -1)) { lua_pop(L, 1); return Reject(L, "invalid_argument"); }
        const auto mid = lua_tointeger(L, -1);
        lua_pop(L, 1);
        if (mid <= 0) return Reject(L, "invalid_argument");
        params.emplace_back(mid);
    }

    lua_pushvalue(L, 4);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        uid, std::move(*sql), std::move(params),
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_mail_claim");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbMailDelete(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 3 || !lua_isinteger(L, 1) || !lua_istable(L, 2) || !lua_isfunction(L, 3)) {
        return Reject(L, "invalid_argument");
    }
    const auto uid = lua_tointeger(L, 1);
    const auto count = lua_rawlen(L, 2);
    if (uid <= 0 || count == 0 || count > game::db::MailSqlBuilder::kMaxBatchRows) {
        return Reject(L, "invalid_argument");
    }
    auto sql = game::db::MailSqlBuilder::DeleteBatch(count);
    if (!sql) return Reject(L, "invalid_argument");

    game::db::SqlParams params;
    params.reserve(2 + count);
    params.emplace_back(uid);
    params.emplace_back(std::string_view(""));
    for (lua_Unsigned i = 1; i <= count; ++i) {
        lua_rawgeti(L, 2, static_cast<lua_Integer>(i));
        if (!lua_isinteger(L, -1)) { lua_pop(L, 1); return Reject(L, "invalid_argument"); }
        const auto mid = lua_tointeger(L, -1);
        lua_pop(L, 1);
        if (mid <= 0) return Reject(L, "invalid_argument");
        params.emplace_back(mid);
    }

    lua_pushvalue(L, 3);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        uid, std::move(*sql), std::move(params),
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, r.affected_rows);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_mail_delete");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbMailPrune(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_isinteger(L, 1) || !lua_isfunction(L, 2)) {
        return Reject(L, "invalid_argument");
    }
    const auto now_sec = lua_tointeger(L, 1);
    if (now_sec < 0) return Reject(L, "invalid_argument");
    constexpr game::db::SqlTemplate kPrune =
        "DELETE FROM `d_mail` WHERE `expire_at` <= ? ORDER BY `expire_at`, `mail_id` LIMIT ?";
    constexpr int64_t kBatch = 500;
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(
        0, kPrune, {now_sec, kBatch},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            lua_pushinteger(state, r.ok ? r.affected_rows : r.error_code);
            lua_pushboolean(state, r.ok && r.affected_rows == kBatch);
            engine->ProtectedCall(3, 0, "db_mail_prune");
        });
    return FinishSubmit(L, ref, status);
}

// ============================================================================
// 正式账号密码哈希、会话令牌与 d_account 异步读写
// ============================================================================

int LuaEngine::L_AuthHashPassword(lua_State* L) {
    if (lua_gettop(L) != 1 || lua_type(L, 1) != LUA_TSTRING) return Reject(L, "invalid_argument");
    std::string salt_hex, hash_hex;
    if (!game::core::crypto::HashPassword(ReadString(L, 1), salt_hex, hash_hex)) {
        return Reject(L, "crypto_error");
    }
    lua_pushlstring(L, salt_hex.data(), salt_hex.size());
    lua_pushlstring(L, hash_hex.data(), hash_hex.size());
    return 2;
}

int LuaEngine::L_AuthVerifyPassword(lua_State* L) {
    if (lua_gettop(L) != 3 || lua_type(L, 1) != LUA_TSTRING ||
        lua_type(L, 2) != LUA_TSTRING || lua_type(L, 3) != LUA_TSTRING) {
        lua_pushboolean(L, false);
        return 1;
    }
    lua_pushboolean(L, game::core::crypto::VerifyPassword(ReadString(L, 1), ReadString(L, 2), ReadString(L, 3)));
    return 1;
}

int LuaEngine::L_AuthNewToken(lua_State* L) {
    std::string token_hex, token_hash_hex;
    if (!game::core::crypto::GenerateSessionToken(token_hex, token_hash_hex)) {
        return Reject(L, "crypto_error");
    }
    lua_pushlstring(L, token_hex.data(), token_hex.size());
    lua_pushlstring(L, token_hash_hex.data(), token_hash_hex.size());
    return 2;
}

int LuaEngine::L_AuthHashToken(lua_State* L) {
    if (lua_gettop(L) != 1 || lua_type(L, 1) != LUA_TSTRING) return Reject(L, "invalid_argument");
    const std::string digest = game::core::crypto::Sha256Hex(ReadString(L, 1));
    if (digest.empty()) return Reject(L, "crypto_error");
    lua_pushlstring(L, digest.data(), digest.size());
    return 1;
}

int LuaEngine::L_AuthConstEq(lua_State* L) {
    if (lua_gettop(L) != 2 || lua_type(L, 1) != LUA_TSTRING || lua_type(L, 2) != LUA_TSTRING) {
        lua_pushboolean(L, false);
        return 1;
    }
    lua_pushboolean(L, game::core::crypto::ConstantTimeEquals(ReadString(L, 1), ReadString(L, 2)));
    return 1;
}

int LuaEngine::L_DbAuthLoad(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || lua_type(L, 1) != LUA_TSTRING || !lua_isfunction(L, 2)) {
        return Reject(L, "invalid_argument");
    }
    const auto account = ReadString(L, 1);
    if (account.empty() || account.size() > 64) return Reject(L, "invalid_argument");
    const int64_t shard = game::core::crypto::AccountShardKey(account);
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncQuery(shard,
        "SELECT `account`, `password_salt`, `password_hash`, `token_hash`, "
        "`token_expire_at`, `status`, `last_login_at`, `created_at` "
        "FROM `d_account` WHERE `account` = ?",
        {game::db::SqlParam(account)},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            if (!r.ok) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, r.error_code);
                engine->ProtectedCall(3, 0, "db_auth_load");
                return;
            }
            if (r.data.rows.empty()) {
                lua_pushboolean(state, true);
                lua_pushnil(state);
                lua_pushinteger(state, 0);
                engine->ProtectedCall(3, 0, "db_auth_load");
                return;
            }
            const auto& cols = r.data.rows[0];
            int64_t expire = 0, st = 0, last_login = 0, created = 0;
            if (cols.size() != 8 || !ParseI64(cols[4], expire) || !ParseI64(cols[5], st) ||
                !ParseI64(cols[6], last_login) || !ParseI64(cols[7], created)) {
                lua_pushboolean(state, false);
                lua_pushnil(state);
                lua_pushinteger(state, 0);
                engine->ProtectedCall(3, 0, "db_auth_load");
                return;
            }
            lua_pushboolean(state, true);
            lua_createtable(state, 0, 8);
            lua_pushlstring(state, cols[0].data(), cols[0].size()); lua_setfield(state, -2, "account");
            lua_pushlstring(state, cols[1].data(), cols[1].size()); lua_setfield(state, -2, "password_salt");
            lua_pushlstring(state, cols[2].data(), cols[2].size()); lua_setfield(state, -2, "password_hash");
            lua_pushlstring(state, cols[3].data(), cols[3].size()); lua_setfield(state, -2, "token_hash");
            lua_pushinteger(state, expire);     lua_setfield(state, -2, "token_expire_at");
            lua_pushinteger(state, st);         lua_setfield(state, -2, "status");
            lua_pushinteger(state, last_login); lua_setfield(state, -2, "last_login_at");
            lua_pushinteger(state, created);    lua_setfield(state, -2, "created_at");
            lua_pushinteger(state, 0);
            engine->ProtectedCall(3, 0, "db_auth_load");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbAuthCreate(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 2 || !lua_istable(L, 1) || !lua_isfunction(L, 2)) {
        return Reject(L, "invalid_argument");
    }
    auto read_str = [&](const char* field, size_t max_len, std::string& out) -> bool {
        lua_getfield(L, 1, field);
        if (lua_type(L, -1) != LUA_TSTRING) { lua_pop(L, 1); return false; }
        auto sv = ReadString(L, -1);
        lua_pop(L, 1);
        if (sv.size() > max_len) return false;
        out.assign(sv.data(), sv.size());
        return true;
    };
    auto read_i64 = [&](const char* field, int64_t& out) -> bool {
        lua_getfield(L, 1, field);
        if (!lua_isinteger(L, -1)) { lua_pop(L, 1); return false; }
        out = lua_tointeger(L, -1);
        lua_pop(L, 1);
        return out >= 0;
    };
    std::string account, salt, hash, token_hash;
    int64_t expire = 0, now = 0;
    if (!read_str("account", 64, account) || account.empty() ||
        !read_str("password_salt", 32, salt) || salt.size() != 32 ||
        !read_str("password_hash", 64, hash) || hash.size() != 64 ||
        !read_str("token_hash", 64, token_hash) ||
        !read_i64("token_expire_at", expire) || !read_i64("now", now) || now <= 0) {
        return Reject(L, "invalid_fields");
    }
    const int64_t shard = game::core::crypto::AccountShardKey(account);
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(shard,
        "INSERT INTO `d_account` (`account`, `password_salt`, `password_hash`, `token_hash`, "
        "`token_expire_at`, `status`, `last_login_at`, `created_at`, `updated_at`) "
        "VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
        {game::db::SqlParam(account), game::db::SqlParam(salt), game::db::SqlParam(hash),
         game::db::SqlParam(token_hash), expire, now, now, now},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            lua_pushinteger(state, r.ok ? static_cast<lua_Integer>(r.affected_rows) : 0);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_auth_create");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbAuthUpdateToken(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 5 || lua_type(L, 1) != LUA_TSTRING || lua_type(L, 2) != LUA_TSTRING ||
        !lua_isinteger(L, 3) || !lua_isinteger(L, 4) || !lua_isfunction(L, 5)) {
        return Reject(L, "invalid_argument");
    }
    const auto account = ReadString(L, 1);
    const auto token_hash = ReadString(L, 2);
    const int64_t expire = lua_tointeger(L, 3);
    const int64_t last_login = lua_tointeger(L, 4);
    if (account.empty() || account.size() > 64 || token_hash.size() > 64 ||
        expire < 0 || last_login < 0) {
        return Reject(L, "invalid_argument");
    }
    const int64_t now = game::core::TimeUtil::NowSec();
    const int64_t shard = game::core::crypto::AccountShardKey(account);
    lua_pushvalue(L, 5);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(shard,
        "UPDATE `d_account` SET `token_hash` = ?, `token_expire_at` = ?, "
        "`last_login_at` = IF(? > 0, ?, `last_login_at`), `updated_at` = ? "
        "WHERE `account` = ?",
        {game::db::SqlParam(token_hash), expire, last_login, last_login, now, game::db::SqlParam(account)},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            lua_pushinteger(state, r.ok ? static_cast<lua_Integer>(r.affected_rows) : 0);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_auth_update_token");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbAuthUpdatePassword(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    if (lua_gettop(L) != 6 || lua_type(L, 1) != LUA_TSTRING || lua_type(L, 2) != LUA_TSTRING ||
        lua_type(L, 3) != LUA_TSTRING || lua_type(L, 4) != LUA_TSTRING ||
        !lua_isinteger(L, 5) || !lua_isfunction(L, 6)) {
        return Reject(L, "invalid_argument");
    }
    const auto account = ReadString(L, 1);
    const auto salt = ReadString(L, 2);
    const auto hash = ReadString(L, 3);
    const auto token_hash = ReadString(L, 4);
    const int64_t expire = lua_tointeger(L, 5);
    if (account.empty() || account.size() > 64 || salt.size() != 32 || hash.size() != 64 ||
        token_hash.size() > 64 || expire < 0) {
        return Reject(L, "invalid_argument");
    }
    const int64_t now = game::core::TimeUtil::NowSec();
    const int64_t shard = game::core::crypto::AccountShardKey(account);
    lua_pushvalue(L, 6);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->proxy.AsyncExecute(shard,
        "UPDATE `d_account` SET `password_salt` = ?, `password_hash` = ?, "
        "`token_hash` = ?, `token_expire_at` = ?, `updated_at` = ? "
        "WHERE `account` = ?",
        {game::db::SqlParam(salt), game::db::SqlParam(hash), game::db::SqlParam(token_hash),
         expire, now, game::db::SqlParam(account)},
        [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            lua_pushinteger(state, r.ok ? static_cast<lua_Integer>(r.affected_rows) : 0);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_auth_update_password");
        });
    return FinishSubmit(L, ref, status);
}

}  // namespace game::script
