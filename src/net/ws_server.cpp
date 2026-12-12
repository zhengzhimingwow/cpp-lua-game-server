#include "net/ws_server.h"

#include "core/logger.h"

#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/beast/core/flat_buffer.hpp>
#include <boost/beast/websocket.hpp>

#include <chrono>
#include <deque>
#include <unordered_map>
#include <vector>

namespace game::net {
namespace asio = boost::asio;
namespace websocket = boost::beast::websocket;
using boost::system::error_code;
using asio::ip::tcp;
using namespace std::chrono_literals;

struct WsServer::Impl {
    struct Session;

    explicit Impl(WsServer& owner) : server(owner) {}
    void Accept();

    WsServer& server;
    asio::io_context io{1};
    tcp::acceptor acceptor{io};
    asio::steady_timer accept_retry{io};
    std::unordered_map<ConnId, std::shared_ptr<Session>> sessions;
    size_t connected = 0;
    bool stop_requested = false;
};

struct WsServer::Impl::Session : std::enable_shared_from_this<Session> {
    enum class State { Handshake, Open, Closing, Done };

    Impl& host;
    ConnId id;
    std::string peer;
    websocket::stream<tcp::socket, false> ws;
    boost::beast::flat_buffer input{kMaxBodyBytes};
    std::deque<std::string> output;
    size_t pending = 0;
    State state = State::Handshake;
    websocket::close_code close_code = websocket::close_code::normal;
    std::string close_reason;

    Session(Impl& host, ConnId id, std::string peer, tcp::socket socket)
        : host(host), id(id), peer(std::move(peer)), ws(std::move(socket)) {}

    void Handshake() {
        ws.set_option(websocket::stream_base::timeout{10s, 90s, true});
        ws.read_message_max(kMaxBodyBytes);
        ws.binary(true);
        ws.async_accept([self = shared_from_this()](error_code ec) {
            if (self->state != State::Handshake) return;
            if (ec) return self->Finish("handshake_failed");
            self->state = State::Open;
            ++self->host.connected;
            auto& server = self->host.server;
            if (server.on_connect_) server.on_connect_(self->id, self->peer);
            self->Read();
        });
    }

    void Read() {
        if (state != State::Open) return;
        ws.async_read(input, [self = shared_from_this()](error_code ec, size_t size) {
            if (ec) return self->Finish(ec == websocket::error::closed ? "peer_closed" : ec.message());
            if (self->state != State::Open) return;
            if (!self->ws.got_binary()) {
                return self->Close("expected_binary", websocket::close_code::unknown_data);
            }
            if (size < kMsgIdBytes) {
                return self->Close("missing_message_id", websocket::close_code::bad_payload);
            }
            const auto* data = static_cast<const unsigned char*>(self->input.data().data());
            const uint16_t msg_id = (static_cast<uint16_t>(data[0]) << 8) | data[1];
            auto& server = self->host.server;
            if (server.on_message_) {
                server.on_message_(self->id, msg_id,
                    {reinterpret_cast<const char*>(data + kMsgIdBytes), size - kMsgIdBytes});
            }
            self->input.consume(size);
            self->Read();
        });
    }

    bool Send(uint16_t msg_id, std::string_view payload) {
        if (state != State::Open || payload.size() > kMaxBodyBytes - kMsgIdBytes) return false;
        const size_t size = payload.size() + kMsgIdBytes;
        // 同时限制字节数与队列长度，避免大量极小消息耗尽内存。
        if (pending + size > kMaxSendBufSize || output.size() >= 4096) {
            LOG_WARN("[WS] Send queue full conn_id=%llu", static_cast<unsigned long long>(id));
            Finish("send_buffer_overflow");
            return false;
        }
        auto& bytes = output.emplace_back();
        bytes.reserve(size);
        bytes.push_back(static_cast<char>(msg_id >> 8));
        bytes.push_back(static_cast<char>(msg_id & 0xff));
        bytes.append(payload);
        pending += size;
        if (output.size() == 1) Write();
        return true;
    }

    // Beast 要求写操作串行。队首在回调完成前一直持有缓冲。
    void Write() {
        ws.async_write(asio::buffer(output.front()), [self = shared_from_this()](error_code ec, size_t) {
            if (self->state == State::Done) return;
            if (ec) return self->Finish(ec.message());
            self->pending -= self->output.front().size();
            self->output.pop_front();
            if (!self->output.empty()) self->Write();
            else if (self->state == State::Closing) self->SendClose();
        });
    }

    void Close(const std::string& reason, websocket::close_code code) {
        if (state == State::Handshake) return Finish(reason);
        if (state != State::Open) return;
        state = State::Closing;
        close_code = code;
        close_reason = reason;
        if (output.empty()) SendClose();
    }

    void SendClose() {
        ws.async_close(close_code, [self = shared_from_this()](error_code) {
            self->Finish(self->close_reason);
        });
    }

    void Finish(const std::string& reason) {
        if (state == State::Done) return;
        const bool notify = state != State::Handshake;
        state = State::Done;
        error_code ignored;
        ws.next_layer().close(ignored);
        host.sessions.erase(id);
        if (!notify) return;
        --host.connected;
        auto& server = host.server;
        if (server.on_close_) server.on_close_(id, close_reason.empty() ? reason : close_reason);
    }
};

void WsServer::Impl::Accept() {
    acceptor.async_accept([this](error_code ec, tcp::socket socket) {
        if (!acceptor.is_open()) return;
        if (ec) {
            LOG_WARN("[WS] Accept failed: %s", ec.message().c_str());
            // 描述符等资源耗尽时，避免主线程空转和连续刷日志。
            accept_retry.expires_after(1s);
            accept_retry.async_wait([this](error_code retry_ec) {
                if (!retry_ec && acceptor.is_open()) Accept();
            });
            return;
        }
        Accept();
        const auto endpoint = socket.remote_endpoint(ec);
        if (ec) return;
        socket.set_option(tcp::no_delay(true), ec);
        auto peer = endpoint.address().to_string() + ":" + std::to_string(endpoint.port());
        const auto id = server.next_conn_id_++;
        auto session = std::make_shared<Session>(*this, id, std::move(peer), std::move(socket));
        sessions.emplace(id, session);
        session->Handshake();
    });
}

WsServer::WsServer() = default;
WsServer::~WsServer() { Stop(); }

bool WsServer::Start(const std::string& host, uint16_t port) {
    if (impl_) return false;
    auto impl = std::make_unique<Impl>(*this);
    auto& listener = impl->acceptor;
    error_code ec;
    const auto address = asio::ip::make_address_v4(host, ec);
    if (!ec) listener.open(tcp::v4(), ec);
    if (!ec) listener.set_option(tcp::acceptor::reuse_address(true), ec);
    if (!ec) listener.bind({address, port}, ec);
    if (!ec) listener.listen(asio::socket_base::max_listen_connections, ec);
    if (ec) {
        LOG_ERROR("[WS] Listen %s:%u failed: %s", host.c_str(), port, ec.message().c_str());
        return false;
    }
    impl_ = std::move(impl);
    impl_->Accept();
    LOG_INFO("[WS] Listening on ws://%s:%u/ (max_message=%uB)", host.c_str(), port, kMaxBodyBytes);
    return true;
}

void WsServer::Poll(int timeout_ms) {
    if (!impl_) return;
    auto& io = impl_->io;
    if (timeout_ms > 0) io.run_one_for(std::chrono::milliseconds(timeout_ms));
    // 等到一个事件就唤醒，并限制单轮派发量，让定时器和 DB 回调有机会运行。
    for (int i = 0; i < 128 && !impl_->stop_requested; ++i) {
        if (!io.poll_one()) break;
    }
    if (impl_->stop_requested) Stop();
}

bool WsServer::Send(ConnId id, uint16_t msg_id, std::string_view payload) {
    if (!impl_) return false;
    auto it = impl_->sessions.find(id);
    if (it == impl_->sessions.end()) return false;
    auto session = it->second;
    return session->Send(msg_id, payload);
}

void WsServer::Close(ConnId id, const std::string& reason) {
    if (!impl_) return;
    auto it = impl_->sessions.find(id);
    if (it == impl_->sessions.end()) return;
    auto session = it->second;
    session->Close(reason, websocket::close_code::normal);
}

size_t WsServer::ConnectionCount() const {
    return impl_ ? impl_->connected : 0;
}

void WsServer::Stop() {
    if (!impl_ || !impl_->acceptor.is_open()) return;
    // 回调发起的停服请求在本次派发结束后执行，避免销毁正在运行的 io_context。
    if (impl_->io.get_executor().running_in_this_thread()) {
        impl_->stop_requested = true;
        return;
    }
    error_code ignored;
    impl_->acceptor.close(ignored);
    impl_->accept_retry.cancel();
    std::vector<std::shared_ptr<Impl::Session>> sessions;
    sessions.reserve(impl_->sessions.size());
    for (auto& [_, session] : impl_->sessions) sessions.push_back(session);
    for (auto& session : sessions) session->Close("server_shutdown", websocket::close_code::going_away);
    // 统一限时，避免未回复 Close 的客户端阻塞停服存盘。
    impl_->io.run_for(100ms);
    for (auto& session : sessions) session->Finish("server_shutdown");
    sessions.clear();
    impl_->io.poll();
    impl_.reset();
    LOG_INFO("[WS] Server stopped.");
}

}  // namespace game::net
