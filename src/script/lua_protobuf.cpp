#include "script/lua_protobuf.h"

#include <google/protobuf/descriptor.h>
#include <google/protobuf/message.h>
#include <utf8_validity.h>

extern "C" {
#include "lua.h"
}

#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <utility>

namespace game::script {
namespace {

using Field = google::protobuf::FieldDescriptor;
using google::protobuf::Message;
using google::protobuf::Reflection;

static_assert(std::numeric_limits<lua_Integer>::digits == 63);

// 单次转换共享预算，限制空子消息、循环引用或共享子表重复展开造成的内存放大。
constexpr int kMaxDepth = 32;
constexpr int kMaxValues = 65536;
constexpr size_t kMaxBytes = 1024 * 1024;

struct Conversion {
    const Message* source;
    Message* target;
    std::string& error;
    std::string scratch{};
    int remaining = kMaxValues;
    size_t bytes = kMaxBytes;

    bool Fail(const char* reason, const Field* field = nullptr) {
        error = reason;
        if (field) {
            error += " ";
            error.append(field->full_name().data(), field->full_name().size());
        }
        return false;
    }

    bool CheckString(const Field* field, const char* data, size_t size) {
        if (size > bytes) return Fail("string budget exceeded", field);
        bytes -= size;
        if (field->type() == Field::TYPE_STRING && !utf8_range::IsStructurallyValid({data, size}))
            return Fail("invalid UTF-8", field);
        return true;
    }

    bool Push(lua_State* L, const Message& msg, int depth);
    bool PushValue(lua_State* L, const Message& msg, const Field* field, int index, int depth);
    bool Read(lua_State* L, Message& msg, int depth);
    bool ReadValue(lua_State* L, Message& msg, const Field* field, int depth);
    bool ReadArray(lua_State* L, Message& msg, const Field* field, int depth);
};

bool Conversion::Push(lua_State* L, const Message& msg, int depth) {
    if (depth > kMaxDepth) return Fail("message too deep");
    const auto* desc = msg.GetDescriptor();
    const auto* ref = msg.GetReflection();
    lua_createtable(L, 0, desc->field_count());
    for (int i = 0; i < desc->field_count(); ++i) {
        const auto* field = desc->field(i);
        if (field->is_map()) return Fail("unsupported map", field);
        if (field->has_presence() && !ref->HasField(msg, field)) {
            if (field->is_required()) return Fail("missing required field", field);
            continue;
        }
        if (--remaining < 0) return Fail("too many values");
        lua_pushlstring(L, field->name().data(), field->name().size());
        if (field->is_repeated()) {
            const int count = ref->FieldSize(msg, field);
            if (count > remaining) return Fail("too many values", field);
            remaining -= count;
            lua_createtable(L, count, 0);
            for (int j = 0; j < count; ++j) {
                if (!PushValue(L, msg, field, j, depth)) return false;
                lua_rawseti(L, -2, j + 1);
            }
        } else if (!PushValue(L, msg, field, -1, depth)) {
            return false;
        }
        lua_rawset(L, -3);
    }
    return true;
}

bool Conversion::PushValue(lua_State* L, const Message& msg, const Field* f, int index, int depth) {
    const auto* ref = msg.GetReflection();
    const auto get = [&](auto single, auto repeated) {
        return index < 0 ? (ref->*single)(msg, f) : (ref->*repeated)(msg, f, index);
    };
    switch (f->cpp_type()) {
    case Field::CPPTYPE_INT32:
        lua_pushinteger(L, get(&Reflection::GetInt32, &Reflection::GetRepeatedInt32));
        break;
    case Field::CPPTYPE_INT64:
        lua_pushinteger(L, get(&Reflection::GetInt64, &Reflection::GetRepeatedInt64));
        break;
    case Field::CPPTYPE_UINT32:
        lua_pushinteger(L, get(&Reflection::GetUInt32, &Reflection::GetRepeatedUInt32));
        break;
    case Field::CPPTYPE_UINT64: {
        const auto n = get(&Reflection::GetUInt64, &Reflection::GetRepeatedUInt64);
        if (!std::in_range<lua_Integer>(n)) return Fail("uint64 exceeds Lua integer", f);
        lua_pushinteger(L, static_cast<lua_Integer>(n));
        break;
    }
    case Field::CPPTYPE_FLOAT:
    case Field::CPPTYPE_DOUBLE: {
        const double n = f->cpp_type() == Field::CPPTYPE_FLOAT
            ? get(&Reflection::GetFloat, &Reflection::GetRepeatedFloat)
            : get(&Reflection::GetDouble, &Reflection::GetRepeatedDouble);
        if (!std::isfinite(n)) return Fail("non-finite number", f);
        lua_pushnumber(L, n);
        break;
    }
    case Field::CPPTYPE_BOOL:
        lua_pushboolean(L, get(&Reflection::GetBool, &Reflection::GetRepeatedBool));
        break;
    case Field::CPPTYPE_ENUM: {
        const int n = get(&Reflection::GetEnumValue, &Reflection::GetRepeatedEnumValue);
        if (!f->enum_type()->FindValueByNumber(n)) return Fail("unknown enum value", f);
        lua_pushinteger(L, n);
        break;
    }
    case Field::CPPTYPE_STRING: {
        const auto& s = index < 0 ? ref->GetStringReference(msg, f, &scratch)
                                  : ref->GetRepeatedStringReference(msg, f, index, &scratch);
        if (!CheckString(f, s.data(), s.size())) return false;
        lua_pushlstring(L, s.data(), s.size());
        break;
    }
    case Field::CPPTYPE_MESSAGE:
        return Push(L, index < 0 ? ref->GetMessage(msg, f) : ref->GetRepeatedMessage(msg, f, index),
                    depth + 1);
    }
    return true;
}

// 只看原始键值，不触发 __index、__len 或 __pairs。
bool Conversion::Read(lua_State* L, Message& msg, int depth) {
    if (depth > kMaxDepth) return Fail("message too deep");
    if (!lua_istable(L, -1)) return Fail("expected message table");
    const auto* desc = msg.GetDescriptor();
    const auto* ref = msg.GetReflection();
    // 与输出方向一致，有 map 的消息即使传空表也拒绝，避免成功读取后无法回传。
    for (int i = 0; i < desc->field_count(); ++i) {
        if (desc->field(i)->is_map()) return Fail("unsupported map", desc->field(i));
    }
    const int table = lua_gettop(L);
    lua_pushnil(L);
    while (lua_next(L, table)) {
        if (--remaining < 0) return Fail("too many values");
        if (lua_type(L, -2) != LUA_TSTRING) return Fail("expected field name");
        size_t length;
        const char* key = lua_tolstring(L, -2, &length);
        if (length > kMaxBytes) return Fail("field name too long");
        const auto* f = desc->FindFieldByName({key, length});
        if (!f) return Fail("unknown field");
        if (f->containing_oneof() && ref->HasOneof(msg, f->containing_oneof()))
            return Fail("conflicting oneof fields", f);
        if (f->is_repeated()) {
            if (!ReadArray(L, msg, f, depth)) return false;
        } else if (!ReadValue(L, msg, f, depth)) {
            return false;
        }
        lua_pop(L, 1);
    }
    return true;
}

bool Conversion::ReadArray(lua_State* L, Message& msg, const Field* f, int depth) {
    if (!lua_istable(L, -1)) return Fail("expected array", f);
    const int table = lua_gettop(L);
    const auto length = lua_rawlen(L, table);
    if (length > static_cast<size_t>(remaining)) return Fail("too many values", f);
    // 有空洞的表可能有多个合法长度。逐个检查键，再按下标读取，保证顺序且不漏元素。
    size_t count = 0;
    lua_pushnil(L);
    while (lua_next(L, table)) {
        const auto key = lua_isinteger(L, -2) ? lua_tointeger(L, -2) : 0;
        if (key < 1 || static_cast<size_t>(key) > length)
            return Fail("invalid array index", f);
        ++count;
        lua_pop(L, 1);
    }
    if (count != length) return Fail("sparse array", f);
    remaining -= static_cast<int>(length);
    for (size_t i = 1; i <= length; ++i) {
        lua_rawgeti(L, table, i);
        if (!ReadValue(L, msg, f, depth)) return false;
        lua_pop(L, 1);
    }
    return true;
}

bool Conversion::ReadValue(lua_State* L, Message& msg, const Field* f, int depth) {
    const auto* ref = msg.GetReflection();
    const bool repeated = f->is_repeated();
    const auto put = [&](auto single, auto append, auto value) {
        if (repeated) (ref->*append)(&msg, f, value);
        else (ref->*single)(&msg, f, value);
    };
    const bool integer = lua_isinteger(L, -1);
    const auto n = integer ? lua_tointeger(L, -1) : 0;
    switch (f->cpp_type()) {
    case Field::CPPTYPE_INT32:
        if (!integer || !std::in_range<int32_t>(n)) return Fail("expected int32", f);
        put(&Reflection::SetInt32, &Reflection::AddInt32, n);
        break;
    case Field::CPPTYPE_INT64:
        if (!integer) return Fail("expected int64", f);
        put(&Reflection::SetInt64, &Reflection::AddInt64, n);
        break;
    case Field::CPPTYPE_UINT32:
        if (!integer || !std::in_range<uint32_t>(n)) return Fail("expected uint32", f);
        put(&Reflection::SetUInt32, &Reflection::AddUInt32, n);
        break;
    case Field::CPPTYPE_UINT64:
        if (!integer || n < 0) return Fail("expected uint64", f);
        put(&Reflection::SetUInt64, &Reflection::AddUInt64, n);
        break;
    case Field::CPPTYPE_FLOAT:
    case Field::CPPTYPE_DOUBLE: {
        if (lua_type(L, -1) != LUA_TNUMBER) return Fail("expected number", f);
        const double value = lua_tonumber(L, -1);
        if (!std::isfinite(value)) return Fail("non-finite number", f);
        if (f->cpp_type() == Field::CPPTYPE_FLOAT) {
            if (std::abs(value) > std::numeric_limits<float>::max() ||
                (value != 0 && static_cast<float>(value) == 0)) return Fail("float out of range", f);
            put(&Reflection::SetFloat, &Reflection::AddFloat, value);
        } else {
            put(&Reflection::SetDouble, &Reflection::AddDouble, value);
        }
        break;
    }
    case Field::CPPTYPE_BOOL:
        if (!lua_isboolean(L, -1)) return Fail("expected boolean", f);
        put(&Reflection::SetBool, &Reflection::AddBool, lua_toboolean(L, -1));
        break;
    case Field::CPPTYPE_ENUM:
        if (!integer || !std::in_range<int>(n) || !f->enum_type()->FindValueByNumber(n))
            return Fail("unknown enum value", f);
        put(&Reflection::SetEnumValue, &Reflection::AddEnumValue, n);
        break;
    case Field::CPPTYPE_STRING: {
        if (lua_type(L, -1) != LUA_TSTRING) return Fail("expected string", f);
        size_t size;
        const char* s = lua_tolstring(L, -1, &size);
        if (!CheckString(f, s, size)) return false;
        if (repeated) ref->AddString(&msg, f, std::string(s, size));
        else ref->SetString(&msg, f, std::string(s, size));
        break;
    }
    case Field::CPPTYPE_MESSAGE:
        return Read(L, *(repeated ? ref->AddMessage(&msg, f) : ref->MutableMessage(&msg, f)), depth + 1);
    }
    return true;
}

// Lua 内存错误可能 longjmp。所有拥有资源的对象留在 pcall 外层，内部只使用借用引用。
int Convert(lua_State* L) {
    auto& ctx = *static_cast<Conversion*>(lua_touserdata(L, 1));
    if (!lua_checkstack(L, 3 * kMaxDepth + 4)) {
        ctx.Fail("Lua stack overflow");
        return 0;
    }
    if (ctx.source) return ctx.Push(L, *ctx.source, 1) ? 1 : 0;
    ctx.Read(L, *ctx.target, 1);
    return 0;
}

bool Run(lua_State* L, Conversion& ctx, int index) {
    ctx.error.clear();
    if (!lua_checkstack(L, 3)) return ctx.Fail("Lua stack overflow");
    const int top = lua_gettop(L);
    lua_pushcfunction(L, Convert);
    lua_pushlightuserdata(L, &ctx);
    if (ctx.target) lua_pushvalue(L, index);
    if (lua_pcall(L, ctx.target ? 2 : 1, ctx.target ? 0 : 1, 0) != LUA_OK)
        ctx.Fail("Lua conversion failed");
    if (ctx.error.empty()) return true;
    lua_settop(L, top);
    return false;
}

}  // namespace

bool PushProto(lua_State* L, const Message& msg, std::string& error) {
    Conversion ctx{&msg, nullptr, error};
    return Run(L, ctx, 0);
}

std::unique_ptr<Message> ReadProto(lua_State* L, int index, const Message& prototype, std::string& error) {
    index = lua_absindex(L, index);
    if (index <= 0 || index > lua_gettop(L)) {
        error = "invalid Lua stack index";
        return nullptr;
    }
    std::unique_ptr<Message> fresh(prototype.New());
    Conversion ctx{nullptr, fresh.get(), error};
    if (!Run(L, ctx, index)) return nullptr;
    if (!fresh->IsInitialized()) {
        error = "missing required field";
        return nullptr;
    }
    return fresh;
}

}  // namespace game::script
