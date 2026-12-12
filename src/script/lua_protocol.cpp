#include "script/lua_engine.h"
#include "script/lua_protobuf.h"

#include "client/messages.pb.h"

extern "C" {
#include "lua.h"
}

#include <algorithm>
#include <chrono>
#include <unordered_set>
#include <utility>
#include <vector>

namespace game::script {
namespace {

using google::protobuf::FileDescriptor;
using google::protobuf::Message;
using net::ConnId;

constexpr auto kSlowMessage = std::chrono::milliseconds(50);
constexpr auto kMaxPayload = net::WsServer::kMaxBodyBytes - net::WsServer::kMsgIdBytes;

// 顶层协议按名字关联 MessageId。例：C2S_HeroLevelUp -> MSG_C2S_HERO_LEVEL_UP。
std::string MessageSymbol(std::string_view name) {
    std::string symbol = "MSG_";
    symbol.append(name.substr(0, 4));
    for (size_t i = 4; i < name.size(); ++i) {
        const char c = name[i];
        if (c >= 'A' && c <= 'Z') {
            if (i != 4) symbol += '_';
            symbol += c;
        } else if (c >= 'a' && c <= 'z') {
            symbol += static_cast<char>(c - 'a' + 'A');
        } else {
            symbol += c;
        }
    }
    return symbol;
}

int SendFailed(lua_State* L, const char* reason) {
    lua_pushboolean(L, 0);
    lua_pushstring(L, reason);
    return 2;
}

}  // namespace

struct LuaEngine::Protocol {
    struct Route {
        std::string name;
        const Message* prototype;
        bool request;
    };
    struct Stats {
        int64_t count = 0;
        int64_t errors = 0;
        int64_t total_us = 0;
        int64_t max_us = 0;

        void Add(int64_t us, bool failed) {
            ++count;
            errors += failed;
            total_us += us;
            max_us = std::max(max_us, us);
        }
    };
    struct Counters { Stats total, window; };
    std::unordered_map<uint16_t, Route> routes;
    std::unordered_map<std::string, uint16_t> ids;
    std::unordered_map<uint16_t, Counters> stats;

    int PushStats(lua_State* L, bool take_window);
};

bool LuaEngine::InitProtocol() {
    auto protocol = std::make_shared<Protocol>();
    const auto* ids = client::MessageId_descriptor();
    const auto* errors = client::ErrorCode_descriptor();
    for (int i = 0; i < errors->value_count(); ++i) {
        const auto* code = errors->value(i);
        if (code->number() < 0 || errors->FindValueByNumber(code->number()) != code) {
            LOG_ERROR("[Protocol] Invalid or duplicate error code %d", code->number());
            return false;
        }
    }

    // 只遍历客户端入口文件及同包依赖，启动时一次性解析并缓存消息原型。
    std::vector<const FileDescriptor*> files{ids->file()};
    std::unordered_set<const FileDescriptor*> visited;
    while (!files.empty()) {
        const auto* file = files.back();
        files.pop_back();
        if (!visited.insert(file).second || file->package() != ids->file()->package()) continue;
        for (int i = 0; i < file->dependency_count(); ++i) files.push_back(file->dependency(i));
        for (int i = 0; i < file->message_type_count(); ++i) {
            const auto* desc = file->message_type(i);
            std::string name(desc->name());
            const bool request = name.starts_with("C2S_");
            if (!request && !name.starts_with("S2C_")) continue;  // 普通数据结构
            const auto* id = ids->FindValueByName(MessageSymbol(name));
            const auto* prototype = google::protobuf::MessageFactory::generated_factory()->GetPrototype(desc);
            if (!id || id->number() <= 0 || !std::in_range<uint16_t>(id->number()) ||
                !prototype ||
                !protocol->routes.emplace(id->number(), Protocol::Route{name, prototype, request}).second) {
                LOG_ERROR("[Protocol] Missing, invalid or duplicate MessageId for %s", name.c_str());
                return false;
            }
            protocol->ids.emplace(name, id->number());
        }
    }
    if (ids->value(0)->number() != 0 ||
        protocol->routes.size() + 1 != static_cast<size_t>(ids->value_count())) {
        LOG_ERROR("[Protocol] Every nonzero MessageId must correspond to one C2S_ or S2C_ message");
        return false;
    }
    LOG_INFO("[Protocol] Registered %zu client messages and %d error codes",
             protocol->routes.size(), errors->value_count());
    protocol_ = std::move(protocol);
    return true;
}

void LuaEngine::RegisterProtocol() {
    lua_newtable(L_);
    for (const auto& [name, id] : protocol_->ids) {
        lua_pushinteger(L_, id);
        lua_setfield(L_, -2, name.c_str());
    }
    lua_setfield(L_, -2, "MessageId");

    lua_newtable(L_);
    const auto* errors = client::ErrorCode_descriptor();
    for (int i = 0; i < errors->value_count(); ++i) {
        const auto* code = errors->value(i);
        lua_pushlstring(L_, code->name().data(), code->name().size());
        lua_pushinteger(L_, code->number());
        lua_rawset(L_, -3);
    }
    lua_setfield(L_, -2, "ErrorCode");
}

int LuaEngine::L_SendProto(lua_State* L) {
    auto* engine = FromLua(L);
    if (!engine || !engine->ws_server_) return SendFailed(L, "network unavailable");
    if (!lua_isinteger(L, 1) || lua_tointeger(L, 1) <= 0 ||
        lua_type(L, 2) != LUA_TSTRING || !lua_istable(L, 3)) {
        return SendFailed(L, "expected conn_id, message name and table");
    }
    auto& protocol = *engine->protocol_;
    size_t length;
    const char* name = lua_tolstring(L, 2, &length);
    const auto found = protocol.ids.find(std::string(name, length));
    if (found == protocol.ids.end()) return SendFailed(L, "unknown message");
    const auto id = found->second;
    const auto& route = protocol.routes.at(id);
    if (route.request) return SendFailed(L, "expected S2C message");

    std::string error;
    auto reply = ReadProto(L, 3, *route.prototype, error);
    if (!reply) return SendFailed(L, error.c_str());
    if (reply->ByteSizeLong() > kMaxPayload) return SendFailed(L, "message too large");
    std::string bytes;
    if (!reply->SerializeToString(&bytes)) return SendFailed(L, "serialization failed");
    const auto conn = static_cast<ConnId>(lua_tointeger(L, 1));
    if (!engine->ws_server_->Send(conn, id, bytes)) return SendFailed(L, "send failed");
    lua_pushboolean(L, 1);
    return 1;
}

int LuaEngine::DispatchMessage(ConnId conn_id, uint16_t msg_id, std::string_view payload) {
    const auto found = protocol_->routes.find(msg_id);
    if (found == protocol_->routes.end()) return client::ERROR_UNKNOWN_MESSAGE;
    const auto& route = found->second;
    if (!route.request) return client::ERROR_WRONG_DIRECTION;

    std::unique_ptr<Message> request(route.prototype->New());
    if (payload.size() > kMaxPayload || !request->ParseFromArray(payload.data(), payload.size())) {
        return client::ERROR_INVALID_PAYLOAD;
    }
    const auto top = lua_gettop(L_);
    if (!PushGlobalFunc("OnClientMessage")) return client::ERROR_INTERNAL;
    lua_pushinteger(L_, static_cast<lua_Integer>(conn_id));
    lua_pushlstring(L_, route.name.data(), route.name.size());
    std::string error;
    if (!PushProto(L_, *request, error)) {
        lua_settop(L_, top);
        return client::ERROR_INVALID_PAYLOAD;
    }
    if (!ProtectedCall(3, 1, route.name.c_str())) return client::ERROR_INTERNAL;
    const auto result = lua_isinteger(L_, -1) ? lua_tointeger(L_, -1) : -1;
    lua_pop(L_, 1);
    if (!std::in_range<int>(result) || !client::ErrorCode_IsValid(static_cast<int>(result))) {
        LOG_ERROR("[Protocol] Invalid ErrorCode from %s", route.name.c_str());
        return client::ERROR_INTERNAL;
    }
    return static_cast<int>(result);
}

void LuaEngine::OnMessage(ConnId conn_id, uint16_t msg_id, std::string_view payload) {
    if (!L_) return;
    using namespace std::chrono;
    const auto start = steady_clock::now();
    const int code = DispatchMessage(conn_id, msg_id, payload);
    if (code != client::ERROR_OK && ws_server_) {
        client::S2C_Error reply;
        reply.set_request_id(msg_id);
        reply.set_code(static_cast<client::ErrorCode>(code));
        ws_server_->Send(conn_id, client::MSG_S2C_ERROR, reply.SerializeAsString());
    }

    // 未知 ID 统一归入 0，避免外部输入任意扩张统计表。
    const auto elapsed = duration_cast<microseconds>(steady_clock::now() - start);
    const bool known = protocol_->routes.contains(msg_id);
    auto& s = protocol_->stats[known ? msg_id : 0];
    s.total.Add(elapsed.count(), code != client::ERROR_OK);
    s.window.Add(elapsed.count(), code != client::ERROR_OK);
    if (elapsed >= kSlowMessage) {
        LOG_WARN("[Protocol] Slow message conn=%llu id=%u elapsed_us=%lld code=%d",
                 static_cast<unsigned long long>(conn_id), static_cast<unsigned>(msg_id),
                 static_cast<long long>(elapsed.count()), code);
    }
}

int LuaEngine::Protocol::PushStats(lua_State* L, bool take_window) {
    lua_newtable(L);
    for (auto& [id, counters] : stats) {
        auto& s = take_window ? counters.window : counters.total;
        if (!s.count) continue;
        lua_createtable(L, 0, 4);
        lua_pushinteger(L, s.count);    lua_setfield(L, -2, "count");
        lua_pushinteger(L, s.errors);   lua_setfield(L, -2, "errors");
        lua_pushinteger(L, s.total_us); lua_setfield(L, -2, "total_us");
        lua_pushinteger(L, s.max_us);   lua_setfield(L, -2, "max_us");
        lua_rawseti(L, -2, id);
        if (take_window) s = {};
    }
    return 1;
}

int LuaEngine::L_MessageStats(lua_State* L) {
    return FromLua(L)->protocol_->PushStats(L, false);
}

int LuaEngine::L_TakeMessageWindow(lua_State* L) {
    return FromLua(L)->protocol_->PushStats(L, true);
}

}  // namespace game::script
