#include "script/lua_protobuf.h"
#include "lua_protobuf_fixture.pb.h"

extern "C" {
#include "lauxlib.h"
#include "lualib.h"
}

#include <cstdio>
#include <cstdlib>
#include <limits>
#include <string>

namespace {
using game::script::PushProto;
using game::script::ReadProto;
using game::test::Sample;

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "line %d failed: %s\n", __LINE__, #expr); std::abort(); \
} } while (false)

void RoundTrip(lua_State* L) {
    std::string error;
    CHECK(luaL_dostring(L, R"(
        return {id = math.mininteger, value = -2147483648, code = 4294967295,
            sequence = math.maxinteger, name = "中\0文", data = "\255\0", active = true,
            state = 1, ratio = 0.25, score = -123.5, level = 0, label = "",
            next = {item_id = 0}, children = {{id = 31}, {id = 32}},
            ids = {[2] = -1, [1] = 9007199254740993}, states = {1, 0, 1},
            chunks = {"a", "\0\255"}}
    )") == LUA_OK);
    const int top = lua_gettop(L);
    auto parsed = ReadProto(L, -1, Sample::default_instance(), error);
    CHECK(parsed);
    const auto& msg = static_cast<const Sample&>(*parsed);
    CHECK(lua_gettop(L) == top && error.empty());
    CHECK(msg.id() == LUA_MININTEGER && msg.value() == INT32_MIN && msg.code() == UINT32_MAX);
    CHECK(msg.sequence() == LUA_MAXINTEGER && msg.name() == std::string("中\0文", 7));
    CHECK(msg.data() == std::string("\xff\0", 2) && msg.active() && msg.state() == Sample::RUNNING);
    CHECK(msg.ratio() == 0.25f && msg.score() == -123.5 && msg.has_level() && msg.level() == 0);
    CHECK(msg.has_label() && msg.label().empty() && msg.next().has_item_id());
    CHECK(msg.children_size() == 2 && msg.children(1).id() == 32);
    CHECK(msg.ids(0) == 9007199254740993 && msg.ids(1) == -1 && msg.states(1) == Sample::IDLE);
    CHECK(msg.chunks(1) == std::string("\0\xff", 2));

    CHECK(PushProto(L, msg, error));
    CHECK(lua_gettop(L) == top + 1 && error.empty());
    lua_setglobal(L, "sample");
    CHECK(luaL_dostring(L, R"(
        assert(sample.id == math.mininteger and sample.sequence == math.maxinteger)
        assert(math.type(sample.ids[1]) == "integer" and sample.ids[1] == 9007199254740993)
        assert(sample.label == "" and sample.item_id == nil and sample.level == 0)
        assert(sample.next.level == nil and sample.next.next == nil and sample.next.item_id == 0)
        assert(sample.next.value == 0 and sample.next.active == false and sample.next.state == 0)
        assert(#sample.next.children == 0 and sample.chunks[2] == "\0\255")
        assert(sample.children[1].id == 31 and sample.children[2].id == 32)
        return sample
    )") == LUA_OK);
    lua_pushboolean(L, true);
    auto copy = ReadProto(L, top + 1, msg, error);
    CHECK(copy && lua_gettop(L) == top + 2);
    CHECK(copy->SerializeAsString() == msg.SerializeAsString());
    lua_pop(L, 3);

    // 新消息不继承原型上的字段，也不应执行元方法。
    CHECK(luaL_dostring(L, R"(
        local trap = function() error("metamethod called") end
        return setmetatable({ids = setmetatable({12}, {__len = trap})},
                            {__index = trap, __pairs = trap})
    )") == LUA_OK);
    const auto next = ReadProto(L, -1, msg, error);
    CHECK(next);
    const auto& fresh = static_cast<const Sample&>(*next);
    CHECK(!fresh.has_label() && fresh.id() == 0 && fresh.ids_size() == 1 && fresh.ids(0) == 12);
    CHECK(msg.has_label());
    lua_pop(L, 1);
}

void RejectInput(lua_State* L) {
    std::string error;
    Sample msg;
    msg.set_id(7);
    const int top = lua_gettop(L);
    CHECK(!ReadProto(L, top + 1, msg, error) && !error.empty());
    const char* invalid[] = {
        "return false", "return {[1]=2}", "return {unknown=1}", "return {['id\\0x']=1}",
        "return {id=1.0}", "return {id='1'}", "return {value=-2147483649}",
        "return {code=4294967296}", "return {sequence=-1}", "return {active=1}",
        "return {score='2'}", "return {ratio=1e39}", "return {score=0/0}", "return {ratio=1/0}",
        "return {state=2}", "return {state='RUNNING'}", "return {states={0,-1}}",
        "return {level=false}", "return {label='',item_id=0}", "return {next={typo=1}}",
        "return {name='\\255'}", "return {name='\\237\\160\\128'}", "return {data=123}",
        "return {ids=1}", "return {ids={[0]=1}}", "return {ids={1,nil,3}}",
        "return {ids={[1]=1,x=2}}", "return {ids={[math.maxinteger]=1}}",
        "return {children={{id=1},2}}", "local t={}; t.next=t; return t",
        "local t={}; for i=1,65537 do t[i]=i end; return {ids=t}",
        "local s=string.rep('a',524289); return {chunks={s,s}}"
    };
    for (auto script : invalid) {
        CHECK(luaL_dostring(L, script) == LUA_OK);
        CHECK(!ReadProto(L, -1, msg, error) && !error.empty());
        CHECK(lua_gettop(L) == top + 1 && msg.id() == 7 && !msg.has_next());
        lua_pop(L, 1);
    }
    game::test::WithMap map;
    CHECK(luaL_dostring(L, "return {counts={a=1}}") == LUA_OK);
    CHECK(!ReadProto(L, -1, map, error));
    lua_pop(L, 1);
    lua_newtable(L);
    CHECK(!ReadProto(L, -1, map, error));
    lua_pop(L, 1);
    CHECK(!PushProto(L, map, error) && lua_gettop(L) == top);
}

void RejectOutput(lua_State* L) {
    std::string error;
    Sample msg;
    const int top = lua_gettop(L);
    const auto reject = [&] {
        CHECK(!PushProto(L, msg, error) && !error.empty() && lua_gettop(L) == top);
        msg.Clear();
    };
    msg.set_sequence(UINT64_MAX);
    reject();
    msg.set_name("\xff");
    reject();
    msg.set_score(std::numeric_limits<double>::infinity());
    reject();
    msg.set_state(static_cast<Sample::State>(99));
    reject();
    msg.set_data(std::string(1024 * 1024 + 1, 'a'));
    reject();
    for (int i = 0; i < 65537; ++i) msg.add_ids(i);
    reject();
    auto* ptr = &msg;
    for (int i = 0; i < 31; ++i) ptr = ptr->mutable_next();
    CHECK(PushProto(L, msg, error));
    CHECK(ReadProto(L, -1, msg, error));
    lua_pop(L, 1);
    ptr->mutable_next();
    reject();
}

// 在创建 Lua table 时模拟内存不足，确认 pcall 捕获长跳后 VM 可继续使用。
void AllocationFailure(lua_State* L) {
    struct Allocator {
        void* data;
        lua_Alloc original;
    } allocator{};
    allocator.original = lua_getallocf(L, &allocator.data);
    const auto no_growth = [](void* ud, void* ptr, size_t old_size, size_t new_size) -> void* {
        auto* alloc = static_cast<Allocator*>(ud);
        if (new_size && (!ptr || new_size > old_size)) return nullptr;
        return alloc->original(alloc->data, ptr, old_size, new_size);
    };
    Sample msg;
    std::string error;
    const auto top = lua_gettop(L);
    lua_setallocf(L, no_growth, &allocator);
    const bool ok = PushProto(L, msg, error);
    lua_setallocf(L, allocator.original, allocator.data);
    CHECK(!ok && !error.empty() && lua_gettop(L) == top);
    CHECK(PushProto(L, msg, error) && error.empty());
    lua_pop(L, 1);
}
}  // namespace

int main() {
    auto* L = luaL_newstate();
    CHECK(L);
    luaL_openlibs(L);
    lua_pushinteger(L, 42);
    RoundTrip(L);
    RejectInput(L);
    RejectOutput(L);
    AllocationFailure(L);
    CHECK(lua_gettop(L) == 1 && lua_tointeger(L, 1) == 42);
    lua_close(L);
    std::puts("Lua Protobuf conversion tests passed");
}
