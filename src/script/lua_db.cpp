#include "script/lua_engine.h"

#include "db/user_store.h"
#include "idgen/id_allocator.h"

extern "C" {
#include "lauxlib.h"
#include "lua.h"
}

#include <algorithm>
#include <charconv>
#include <limits>
#include <stdexcept>

namespace game::script {
namespace {

using game::db::SnapshotColumn;
using game::db::SnapshotTable;
using game::db::UserStore;
using game::db::generated::DUser;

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
    if (status == SubmitStatus::kQueueFull) return Reject(L, "queue_full");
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
bool ReadNewUser(lua_State* L, DUser& row) {
    const auto& columns = UserStore::Columns();
    lua_pushnil(L);
    while (lua_next(L, 1)) {
        if (lua_type(L, -2) != LUA_TSTRING) return false;
        const auto name = ReadString(L, -2);
        const auto it = std::find_if(columns.begin(), columns.end(),
            [name](const SnapshotColumn& col) { return col.name == name; });
        if (it == columns.end()) return false;
        const auto index = static_cast<size_t>(it - columns.begin());
        if (index == DUser::kKeys.front()) return false;
        const auto value = ReadValue(L, *it);
        if (!value) return false;
        std::visit([&](auto field) {
            using T = std::remove_reference_t<decltype(row.*field)>;
            if constexpr (std::is_same_v<T, std::string>) row.*field = value->StrVal();
            else row.*field = static_cast<T>(value->IntVal());
        }, DUser::kColumns[index].member);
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

// 完整行与快照均按 DDL 派生的列描述解码。
bool PushRecord(lua_State* L, const game::db::QueryResult& data, const SnapshotTable* table) {
    if (data.rows.empty()) {
        lua_pushnil(L);
        return true;
    }
    const size_t keys = table ? table->keys.size() : 0;
    const auto& fields = table ? table->fields : UserStore::Columns();
    if (data.rows.size() != 1 || data.columns.size() != keys + fields.size() ||
        data.rows[0].size() != data.columns.size()) return false;
    lua_createtable(L, 0, static_cast<int>(data.columns.size()));
    for (size_t i = 0; i < data.columns.size(); ++i) {
        const auto& key = data.columns[i];
        const auto& value = data.rows[0][i];
        const auto& col = i < keys ? table->keys[i] : fields[i - keys];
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
    explicit Database(game::db::DBProxy& db) : proxy(db), users(db), ids(db) {}
    game::db::DBProxy& proxy;
    game::db::UserStore users;
    game::idgen::IdAllocator ids;
};

LuaEngine::LuaEngine() {
    game::db::generated::RegisterSnapshots([this](const SnapshotTable& table) {
        if (!RegisterSnapshotTable(table)) throw std::logic_error("Invalid generated table " + table.name);
    });
}

void LuaEngine::InitDatabase(game::db::DBProxy& proxy) {
    db_ = std::make_shared<Database>(proxy);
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
        lua_createtable(L, 0, 3);
        lua_pushstring(L, table.shard_key.c_str());
        lua_setfield(L, -2, "shard_key");
        PushColumns(L, table.keys);
        lua_setfield(L, -2, "keys");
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
    lua_pushvalue(L, cb);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    auto callback = [weak = std::weak_ptr(engine->db_), engine, table, ref, save](game::db::DBResult r) {
        if (!weak.expired()) engine->OnRecordResult(ref, save, r, table);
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

int LuaEngine::L_DbInsertUser(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");
    luaL_checktype(L, 1, LUA_TTABLE);
    luaL_checktype(L, 2, LUA_TFUNCTION);
    DUser row;
    if (!ReadNewUser(L, row)) return Reject(L, "invalid_fields");
    if (row.account.empty() || row.server_id <= 0) return Reject(L, "invalid_argument");
    const auto next = engine->db_->ids.Next(row.server_id, "user");
    if (next.error) return Reject(L, next.error);

    row.user_id = next.id;
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    const auto status = engine->db_->users.Create(row,
        [weak = std::weak_ptr(engine->db_), engine, ref, uid = next.id](game::db::DBResult r) {
            if (weak.expired()) return;
            auto* state = engine->L_;
            lua_pushcfunction(state, &LuaEngine::TracebackHandler);
            lua_rawgeti(state, LUA_REGISTRYINDEX, ref);
            luaL_unref(state, LUA_REGISTRYINDEX, ref);
            lua_pushboolean(state, r.ok);
            if (r.ok) lua_pushinteger(state, uid);
            else lua_pushnil(state);
            lua_pushinteger(state, r.error_code);
            engine->ProtectedCall(3, 0, "db_insert_user");
        });
    return FinishSubmit(L, ref, status);
}

int LuaEngine::L_DbLoadUser(lua_State* L) {
    return SubmitUserRequest(L, false);
}

int LuaEngine::L_DbSaveUser(lua_State* L) {
    return SubmitUserRequest(L, true);
}

int LuaEngine::SubmitUserRequest(lua_State* L, bool save) {
    auto* engine = FromLua(L);
    if (!engine || !engine->db_) return Reject(L, "db_disabled");

    const lua_Integer user_id = luaL_checkinteger(L, 1);
    if (user_id <= 0) return Reject(L, "invalid_argument");
    if (save) {
        // (uid, values, callback) 转为 ("d_user", {user_id = uid}, values, callback)。
        luaL_checktype(L, 2, LUA_TTABLE);
        luaL_checktype(L, 3, LUA_TFUNCTION);
        lua_pushstring(L, DUser::kTable);
        lua_replace(L, 1);
        lua_createtable(L, 0, 1);
        lua_pushinteger(L, user_id);
        lua_setfield(L, -2, UserStore::Snapshot().keys.front().name.c_str());
        lua_insert(L, 2);
        return SubmitRecord(L, true);
    }
    luaL_checktype(L, 2, LUA_TFUNCTION);
    lua_pushvalue(L, 2);
    const int ref = luaL_ref(L, LUA_REGISTRYINDEX);
    // 回调只在主线程运行。若旧 VM 已关闭，其 Registry 也已销毁，不能再使用旧引用。
    auto callback = [weak = std::weak_ptr(engine->db_), engine, ref](game::db::DBResult r) {
        if (!weak.expired()) engine->OnRecordResult(ref, false, r, nullptr);
    };
    const auto status = engine->db_->users.Load(DUser{.user_id = user_id}, std::move(callback));
    return FinishSubmit(L, ref, status);
}

void LuaEngine::OnRecordResult(int ref, bool save, const game::db::DBResult& result,
                               const SnapshotTable* table) {
    lua_pushcfunction(L_, &LuaEngine::TracebackHandler);
    lua_rawgeti(L_, LUA_REGISTRYINDEX, ref);
    luaL_unref(L_, LUA_REGISTRYINDEX, ref);
    lua_pushboolean(L_, result.ok);
    if (!result.ok) {
        lua_pushnil(L_);
    } else if (save) {
        lua_pushinteger(L_, result.affected_rows);
    } else if (!PushRecord(L_, result.data, table)) {
        LOG_ERROR("[DBProxy] Unexpected result for %s", table ? table->name.c_str() : DUser::kTable);
        lua_pop(L_, 1);
        lua_pushboolean(L_, false);
        lua_pushnil(L_);
    }
    lua_pushinteger(L_, result.error_code);
    const char* context = table ? (save ? "db_save_record" : "db_load_record")
                                : (save ? "db_save_user" : "db_load_user");
    ProtectedCall(3, 0, context);
}

}  // namespace game::script
