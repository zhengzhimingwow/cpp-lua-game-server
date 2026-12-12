#pragma once

#include <memory>
#include <string>

struct lua_State;
namespace google::protobuf {
class Message;
}

namespace game::script {

// 使用 proto 原字段名。整数限于 Lua 有符号 64 位范围，枚举用已声明的数字。
// repeated 对应从 1 开始的数组，未设置的显式 presence 字段省略。暂不支持 map。
// 成功压入一个 table，失败保持栈不变。只投影当前消息定义中的字段。
[[nodiscard]] bool PushProto(lua_State* L, const google::protobuf::Message& msg, std::string& error);

// 用已缓存的原型创建消息。拒绝未知字段和隐式类型转换，失败返回空指针，始终保持栈不变。
[[nodiscard]] std::unique_ptr<google::protobuf::Message> ReadProto(
    lua_State* L, int index, const google::protobuf::Message& prototype, std::string& error);

}  // namespace game::script
