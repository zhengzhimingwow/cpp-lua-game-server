#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <string_view>
#include <unordered_map>

namespace game::net {

using ConnId = uint64_t;

// 极简高性能跨平台单线程 TCP 服务端（Linux: epoll / macOS: kqueue）
// 二进制帧格式（解决粘包/半包）：
//   [4字节大端 uint32: body_len = 2 + payload.size()]
//   [2字节大端 uint16: msg_id]
//   [payload 字节流]
class TcpServer {
public:
    static constexpr uint32_t kHeaderBytes    = 4;
    static constexpr uint32_t kMsgIdBytes     = 2;
    static constexpr uint32_t kMaxBodyBytes   = 1024 * 1024;      // 单包最大 1MB（防恶意大包 OOM）
    static constexpr size_t   kMaxSendBufSize = 4 * 1024 * 1024;  // 单连接写缓冲上限 4MB（防慢客户端撑爆内存）

    using ConnectCallback = std::function<void(ConnId conn_id, const std::string& peer_addr)>;
    using MessageCallback = std::function<void(ConnId conn_id, uint16_t msg_id, std::string_view payload)>;
    using CloseCallback   = std::function<void(ConnId conn_id, const std::string& reason)>;

    TcpServer() = default;
    ~TcpServer();

    TcpServer(const TcpServer&) = delete;
    TcpServer& operator=(const TcpServer&) = delete;

    // 绑定并开始监听，例如 Start("0.0.0.0", 9001)
    bool Start(const std::string& host, uint16_t port);

    // 关闭监听与所有活跃连接
    void Stop();

    // 驱动一次网络 IO 事件（timeout_ms=0 非阻塞；>0 在空闲时休眠等待事件，收到包立刻 0ms 唤醒）
    void Poll(int timeout_ms);

    // 向指定连接发送一帧消息（自动封装 4字节长度 + 2字节msg_id + payload）
    bool Send(ConnId conn_id, uint16_t msg_id, std::string_view payload);

    // 主动断开指定连接（记录原因日志并触发 OnClose）
    void Close(ConnId conn_id, const std::string& reason = "server_close");

    size_t ConnectionCount() const { return conns_.size(); }

    void SetOnConnect(ConnectCallback cb) { on_connect_ = std::move(cb); }
    void SetOnMessage(MessageCallback cb) { on_message_ = std::move(cb); }
    void SetOnClose(CloseCallback cb)     { on_close_   = std::move(cb); }

private:
    struct Connection {
        ConnId id = 0;
        int fd = -1;
        std::string peer_addr;
        std::string recv_buf;
        size_t recv_offset = 0;
        std::string send_buf;
        size_t send_offset = 0;
        bool write_watching = false;
        bool closing = false;
    };

    bool InitPoller();
    bool AddPollRead(int fd);
    void SetPollWrite(int fd, bool enable);
    void DelPoll(int fd);
    static bool SetNonBlocking(int fd);

    void HandleAccept();
    void HandleRead(int fd);
    void HandleWrite(int fd);
    void CloseByFd(int fd, const std::string& reason);

    int listen_fd_ = -1;
    int poll_fd_ = -1;
    ConnId next_conn_id_ = 1;

    std::unordered_map<ConnId, Connection> conns_;
    std::unordered_map<int, ConnId> fd_to_conn_;

    ConnectCallback on_connect_;
    MessageCallback on_message_;
    CloseCallback on_close_;
};

}  // namespace game::net
