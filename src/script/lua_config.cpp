#include "script/lua_engine.h"
#include "db/config_manager.h"

extern "C" {
#include "lua.h"
}

namespace game::script {
namespace {

// 只在启动和热更时转换整批配置。Lua 得到独立的行副本，无法写回 C++ 或数据库。
template<class Row>
void PushTable(lua_State* L, const game::db::ConfigTable<Row>& table) {
    lua_createtable(L, static_cast<int>(table.Rows().size()), 0);
    lua_Integer index = 0;
    for (const auto& row : table.Rows()) {
        lua_createtable(L, 0, static_cast<int>(Row::kColumns.size()));
        for (const auto& column : Row::kColumns) {
            const auto value = column.Read(row);
            if (value.IsInt()) lua_pushinteger(L, value.IntVal());
            else lua_pushlstring(L, value.StrVal().data(), value.StrVal().size());
            lua_setfield(L, -2, column.name.data());
        }
        lua_rawseti(L, -2, ++index);
    }
    lua_setfield(L, -2, Row::kTable);
}

void PushTables(lua_State* L, const game::db::ConfigSnapshot& snapshot) {
    lua_createtable(L, 0, std::tuple_size_v<decltype(snapshot.tables)>);
    std::apply([L](const auto&... tables) { (PushTable(L, tables), ...); }, snapshot.tables);
}

}  // namespace

std::shared_ptr<const game::db::ConfigSnapshot> LuaEngine::Config() const {
    return configs_ ? configs_->Current() : nullptr;
}

int LuaEngine::L_ConfigTables(lua_State* L) {
    const auto snapshot = FromLua(L)->Config();
    if (!snapshot) return 0;
    PushTables(L, *snapshot);
    return 1;
}

int LuaEngine::L_ConfigVersion(lua_State* L) {
    const auto snapshot = FromLua(L)->Config();
    lua_pushinteger(L, snapshot ? snapshot->version : 0);
    return 1;
}

void LuaEngine::TickConfig(bool reload) {
    if (!configs_) return;
    configs_->Tick(reload, [this](const game::db::ConfigSnapshot& candidate) {
        if (!PushGlobalFunc("OnConfigReload")) return false;
        PushTables(L_, candidate);
        if (!ProtectedCall(1, 1, "OnConfigReload")) return false;
        const bool accepted = lua_isboolean(L_, -1) && lua_toboolean(L_, -1);
        lua_pop(L_, 1);
        return accepted;
    });
}

}  // namespace game::script
