#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

namespace game::net {

using ConnId = uint64_t;

// 每条 WebSocket 二进制消息携带 [2 字节大端 msg_id][Protobuf]。
// 所有回调在主线程执行。握手成功才创建业务会话，消息视图只在本次回调中有效。
class WsServer {
public:
    static constexpr uint32_t kMsgIdBytes = 2;
    static constexpr uint32_t kMaxBodyBytes = 1024 * 1024;
    static constexpr size_t kMaxSendBufSize = 4 * 1024 * 1024;

    using ConnectCallback = std::function<void(ConnId, const std::string& peer_addr)>;
    using MessageCallback = std::function<void(ConnId, uint16_t msg_id, std::string_view payload)>;
    using CloseCallback = std::function<void(ConnId, const std::string& reason)>;

    WsServer();
    ~WsServer();
    WsServer(const WsServer&) = delete;
    WsServer& operator=(const WsServer&) = delete;

    bool Start(const std::string& host, uint16_t port);
    void Stop();
    void Poll(int timeout_ms);
    bool Send(ConnId id, uint16_t msg_id, std::string_view payload);
    void Close(ConnId id, const std::string& reason = "server_close");
    size_t ConnectionCount() const;

    void SetOnConnect(ConnectCallback cb) { on_connect_ = std::move(cb); }
    void SetOnMessage(MessageCallback cb) { on_message_ = std::move(cb); }
    void SetOnClose(CloseCallback cb) { on_close_ = std::move(cb); }

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
    ConnId next_conn_id_ = 1;
    ConnectCallback on_connect_;
    MessageCallback on_message_;
    CloseCallback on_close_;
};

}  // namespace game::net
