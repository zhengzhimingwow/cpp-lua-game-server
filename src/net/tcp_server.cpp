#include "net/tcp_server.h"

#include "core/logger.h"

#include <arpa/inet.h>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

#if defined(__linux__)
#include <sys/epoll.h>
#elif defined(__APPLE__)
#include <sys/event.h>
#include <sys/time.h>
#else
#error "Unsupported platform: only Linux (epoll) and macOS (kqueue) are supported."
#endif

namespace game::net {

namespace {

constexpr int kMaxPollEvents = 128;

uint32_t ReadUint32BE(const char* p) {
    uint32_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return ntohl(v);
}

uint16_t ReadUint16BE(const char* p) {
    uint16_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return ntohs(v);
}

void WriteUint32BE(char* p, uint32_t v) {
    uint32_t net_v = htonl(v);
    std::memcpy(p, &net_v, sizeof(net_v));
}

void WriteUint16BE(char* p, uint16_t v) {
    uint16_t net_v = htons(v);
    std::memcpy(p, &net_v, sizeof(net_v));
}

}  // namespace

TcpServer::~TcpServer() {
    Stop();
}

bool TcpServer::SetNonBlocking(int fd) {
    int flags = ::fcntl(fd, F_GETFL, 0);
    if (flags < 0) return false;
    return ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

bool TcpServer::InitPoller() {
#if defined(__linux__)
    poll_fd_ = ::epoll_create1(EPOLL_CLOEXEC);
#elif defined(__APPLE__)
    poll_fd_ = ::kqueue();
#endif
    if (poll_fd_ < 0) {
        LOG_ERROR("[Net] Failed to create poller fd: %s", std::strerror(errno));
        return false;
    }
    return true;
}

bool TcpServer::AddPollRead(int fd) {
#if defined(__linux__)
    epoll_event ev{};
    ev.events = EPOLLIN;
    ev.data.fd = fd;
    if (::epoll_ctl(poll_fd_, EPOLL_CTL_ADD, fd, &ev) != 0) {
        LOG_ERROR("[Net] epoll_ctl ADD fd=%d failed: %s", fd, std::strerror(errno));
        return false;
    }
    return true;
#elif defined(__APPLE__)
    struct kevent ev{};
    EV_SET(&ev, fd, EVFILT_READ, EV_ADD | EV_ENABLE, 0, 0, nullptr);
    if (::kevent(poll_fd_, &ev, 1, nullptr, 0, nullptr) != 0) {
        LOG_ERROR("[Net] kevent ADD READ fd=%d failed: %s", fd, std::strerror(errno));
        return false;
    }
    return true;
#endif
}

void TcpServer::SetPollWrite(int fd, bool enable) {
#if defined(__linux__)
    epoll_event ev{};
    ev.events = EPOLLIN | (enable ? EPOLLOUT : 0);
    ev.data.fd = fd;
    if (::epoll_ctl(poll_fd_, EPOLL_CTL_MOD, fd, &ev) != 0) {
        LOG_WARN("[Net] epoll_ctl MOD fd=%d write=%d failed: %s",
                 fd, enable ? 1 : 0, std::strerror(errno));
    }
#elif defined(__APPLE__)
    struct kevent ev{};
    uint16_t flags = enable ? (EV_ADD | EV_ENABLE) : EV_DELETE;
    EV_SET(&ev, fd, EVFILT_WRITE, flags, 0, 0, nullptr);
    if (::kevent(poll_fd_, &ev, 1, nullptr, 0, nullptr) != 0 && errno != ENOENT) {
        LOG_WARN("[Net] kevent WRITE fd=%d enable=%d failed: %s",
                 fd, enable ? 1 : 0, std::strerror(errno));
    }
#endif
}

void TcpServer::DelPoll(int fd) {
    if (poll_fd_ < 0 || fd < 0) return;
#if defined(__linux__)
    ::epoll_ctl(poll_fd_, EPOLL_CTL_DEL, fd, nullptr);
#elif defined(__APPLE__)
    struct kevent evs[2];
    EV_SET(&evs[0], fd, EVFILT_READ, EV_DELETE, 0, 0, nullptr);
    EV_SET(&evs[1], fd, EVFILT_WRITE, EV_DELETE, 0, 0, nullptr);
    ::kevent(poll_fd_, evs, 2, nullptr, 0, nullptr);
#endif
}

bool TcpServer::Start(const std::string& host, uint16_t port) {
    if (listen_fd_ >= 0) {
        LOG_WARN("[Net] TcpServer already started.");
        return false;
    }

    listen_fd_ = ::socket(AF_INET, SOCK_STREAM, 0);
    if (listen_fd_ < 0) {
        LOG_ERROR("[Net] socket() failed: %s", std::strerror(errno));
        return false;
    }

    int opt = 1;
    ::setsockopt(listen_fd_, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

    if (!SetNonBlocking(listen_fd_)) {
        LOG_ERROR("[Net] Failed to set listen fd non-blocking: %s", std::strerror(errno));
        Stop();
        return false;
    }

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    if (::inet_pton(AF_INET, host.c_str(), &addr.sin_addr) <= 0) {
        LOG_ERROR("[Net] Invalid listen host '%s'", host.c_str());
        Stop();
        return false;
    }

    if (::bind(listen_fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
        LOG_ERROR("[Net] bind(%s:%u) failed: %s", host.c_str(), port, std::strerror(errno));
        Stop();
        return false;
    }

    if (::listen(listen_fd_, SOMAXCONN) != 0) {
        LOG_ERROR("[Net] listen(%s:%u) failed: %s", host.c_str(), port, std::strerror(errno));
        Stop();
        return false;
    }

    if (!InitPoller() || !AddPollRead(listen_fd_)) {
        Stop();
        return false;
    }

#if defined(__linux__)
    const char* backend = "epoll";
#else
    const char* backend = "kqueue";
#endif
    LOG_INFO("[Net] TcpServer listening on %s:%u (backend=%s, max_body=%uB)",
             host.c_str(), port, backend, kMaxBodyBytes);
    return true;
}

void TcpServer::Stop() {
    if (listen_fd_ < 0 && poll_fd_ < 0 && conns_.empty()) {
        return;
    }

    std::vector<int> fds;
    fds.reserve(fd_to_conn_.size());
    for (const auto& [fd, _] : fd_to_conn_) {
        fds.push_back(fd);
    }
    for (int fd : fds) {
        CloseByFd(fd, "server_shutdown");
    }

    if (listen_fd_ >= 0) {
        DelPoll(listen_fd_);
        ::close(listen_fd_);
        listen_fd_ = -1;
    }
    if (poll_fd_ >= 0) {
        ::close(poll_fd_);
        poll_fd_ = -1;
    }
    LOG_INFO("[Net] TcpServer stopped.");
}

void TcpServer::Poll(int timeout_ms) {
    if (poll_fd_ < 0) return;

#if defined(__linux__)
    epoll_event events[kMaxPollEvents];
    int n = ::epoll_wait(poll_fd_, events, kMaxPollEvents, timeout_ms);
    if (n < 0) {
        if (errno != EINTR) {
            LOG_ERROR("[Net] epoll_wait error: %s", std::strerror(errno));
        }
        return;
    }
    for (int i = 0; i < n; ++i) {
        int fd = events[i].data.fd;
        uint32_t ev = events[i].events;
        if (fd == listen_fd_) {
            HandleAccept();
            continue;
        }
        if (ev & (EPOLLERR | EPOLLHUP)) {
            CloseByFd(fd, "epoll_err_or_hup");
            continue;
        }
        if (ev & EPOLLIN) {
            HandleRead(fd);
        }
        if ((ev & EPOLLOUT) && fd_to_conn_.count(fd) > 0) {
            HandleWrite(fd);
        }
    }
#elif defined(__APPLE__)
    struct kevent events[kMaxPollEvents];
    struct timespec ts{};
    ts.tv_sec = timeout_ms / 1000;
    ts.tv_nsec = (timeout_ms % 1000) * 1000000L;
    int n = ::kevent(poll_fd_, nullptr, 0, events, kMaxPollEvents, &ts);
    if (n < 0) {
        if (errno != EINTR) {
            LOG_ERROR("[Net] kevent wait error: %s", std::strerror(errno));
        }
        return;
    }
    for (int i = 0; i < n; ++i) {
        int fd = static_cast<int>(events[i].ident);
        if (fd == listen_fd_) {
            HandleAccept();
            continue;
        }
        if (events[i].flags & EV_ERROR) {
            CloseByFd(fd, "kqueue_ev_error");
            continue;
        }
        if (events[i].filter == EVFILT_READ) {
            HandleRead(fd);
        } else if (events[i].filter == EVFILT_WRITE && fd_to_conn_.count(fd) > 0) {
            HandleWrite(fd);
        }
    }
#endif
}

void TcpServer::HandleAccept() {
    while (true) {
        sockaddr_in peer{};
        socklen_t peer_len = sizeof(peer);
        int client_fd = ::accept(listen_fd_, reinterpret_cast<sockaddr*>(&peer), &peer_len);
        if (client_fd < 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                break;
            }
            if (errno == EINTR) {
                continue;
            }
            LOG_ERROR("[Net] accept() failed: %s", std::strerror(errno));
            break;
        }

        if (!SetNonBlocking(client_fd)) {
            LOG_ERROR("[Net] Failed to set client fd=%d non-blocking: %s",
                      client_fd, std::strerror(errno));
            ::close(client_fd);
            continue;
        }

        // 游戏包禁用 Nagle 算法，降低小包延迟
        int nodelay = 1;
        ::setsockopt(client_fd, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof(nodelay));
#if defined(__APPLE__)
        int nosigpipe = 1;
        ::setsockopt(client_fd, SOL_SOCKET, SO_NOSIGPIPE, &nosigpipe, sizeof(nosigpipe));
#endif

        if (!AddPollRead(client_fd)) {
            ::close(client_fd);
            continue;
        }

        char ip_buf[INET_ADDRSTRLEN] = {};
        ::inet_ntop(AF_INET, &peer.sin_addr, ip_buf, sizeof(ip_buf));
        std::string peer_addr = std::string(ip_buf) + ":" + std::to_string(ntohs(peer.sin_port));

        ConnId conn_id = next_conn_id_++;
        Connection conn;
        conn.id = conn_id;
        conn.fd = client_fd;
        conn.peer_addr = peer_addr;

        conns_.emplace(conn_id, std::move(conn));
        fd_to_conn_[client_fd] = conn_id;

        LOG_INFO("[Net] Accepted conn_id=%llu fd=%d peer=%s total_conns=%zu",
                 static_cast<unsigned long long>(conn_id), client_fd,
                 peer_addr.c_str(), conns_.size());

        if (on_connect_) {
            on_connect_(conn_id, peer_addr);
        }
    }
}

void TcpServer::HandleRead(int fd) {
    auto fd_it = fd_to_conn_.find(fd);
    if (fd_it == fd_to_conn_.end()) return;
    ConnId conn_id = fd_it->second;

    char tmp[8192];
    while (true) {
        ssize_t n = ::recv(fd, tmp, sizeof(tmp), 0);
        if (n > 0) {
            auto conn_it = conns_.find(conn_id);
            if (conn_it == conns_.end()) return;
            conn_it->second.recv_buf.append(tmp, static_cast<size_t>(n));
        } else if (n == 0) {
            CloseByFd(fd, "peer_closed");
            return;
        } else {
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                break;
            }
            if (errno == EINTR) {
                continue;
            }
            CloseByFd(fd, std::string("recv_error: ") + std::strerror(errno));
            return;
        }
    }

    // 循环拆包：处理粘包与半包
    while (true) {
        auto conn_it = conns_.find(conn_id);
        if (conn_it == conns_.end() || conn_it->second.closing) {
            return;
        }
        Connection& conn = conn_it->second;
        size_t readable = conn.recv_buf.size() - conn.recv_offset;
        if (readable < kHeaderBytes) {
            break;  // 半包：包头未齐
        }

        const char* base = conn.recv_buf.data() + conn.recv_offset;
        uint32_t body_len = ReadUint32BE(base);
        if (body_len < kMsgIdBytes || body_len > kMaxBodyBytes) {
            LOG_WARN("[Net] Invalid packet length=%u from conn_id=%llu peer=%s, kicking client",
                     body_len, static_cast<unsigned long long>(conn_id), conn.peer_addr.c_str());
            CloseByFd(fd, "invalid_packet_length");
            return;
        }

        size_t total_frame = static_cast<size_t>(kHeaderBytes) + body_len;
        if (readable < total_frame) {
            break;  // 半包：包体未齐，等待下一次 recv
        }

        uint16_t msg_id = ReadUint16BE(base + kHeaderBytes);
        std::string payload(base + kHeaderBytes + kMsgIdBytes, body_len - kMsgIdBytes);

        // 先推进读游标，再触发业务回调（防止回调中重入或关闭连接导致状态错乱）
        conn.recv_offset += total_frame;
        if (conn.recv_offset == conn.recv_buf.size()) {
            conn.recv_buf.clear();
            conn.recv_offset = 0;
        } else if (conn.recv_offset >= 65536) {
            conn.recv_buf.erase(0, conn.recv_offset);
            conn.recv_offset = 0;
        }

        if (on_message_) {
            on_message_(conn_id, msg_id, payload);
        }
    }
}

void TcpServer::HandleWrite(int fd) {
    auto fd_it = fd_to_conn_.find(fd);
    if (fd_it == fd_to_conn_.end()) return;
    auto conn_it = conns_.find(fd_it->second);
    if (conn_it == conns_.end()) return;

    Connection& conn = conn_it->second;
    while (conn.send_offset < conn.send_buf.size()) {
        size_t remain = conn.send_buf.size() - conn.send_offset;
        int flags = 0;
#if defined(__linux__)
        flags = MSG_NOSIGNAL;
#endif
        ssize_t n = ::send(fd, conn.send_buf.data() + conn.send_offset, remain, flags);
        if (n > 0) {
            conn.send_offset += static_cast<size_t>(n);
        } else if (n < 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                break;
            }
            if (errno == EINTR) {
                continue;
            }
            CloseByFd(fd, std::string("send_error: ") + std::strerror(errno));
            return;
        }
    }

    if (conn.send_offset == conn.send_buf.size()) {
        conn.send_buf.clear();
        conn.send_offset = 0;
        if (conn.write_watching) {
            SetPollWrite(fd, false);
            conn.write_watching = false;
        }
    } else if (conn.send_offset >= 65536) {
        conn.send_buf.erase(0, conn.send_offset);
        conn.send_offset = 0;
    }
}

bool TcpServer::Send(ConnId conn_id, uint16_t msg_id, std::string_view payload) {
    auto it = conns_.find(conn_id);
    if (it == conns_.end() || it->second.closing) {
        LOG_WARN("[Net] Send failed: conn_id=%llu not found or closing (msg_id=%u)",
                 static_cast<unsigned long long>(conn_id), msg_id);
        return false;
    }

    if (payload.size() + kMsgIdBytes > kMaxBodyBytes) {
        LOG_ERROR("[Net] Send failed: payload too large (%zuB) for conn_id=%llu msg_id=%u",
                  payload.size(), static_cast<unsigned long long>(conn_id), msg_id);
        return false;
    }

    Connection& conn = it->second;
    size_t pending = conn.send_buf.size() - conn.send_offset;
    uint32_t body_len = static_cast<uint32_t>(kMsgIdBytes + payload.size());
    size_t frame_len = kHeaderBytes + body_len;

    if (pending + frame_len > kMaxSendBufSize) {
        LOG_WARN("[Net] Send buffer overflow (%zuB) on conn_id=%llu peer=%s, kicking slow client",
                 pending + frame_len, static_cast<unsigned long long>(conn_id), conn.peer_addr.c_str());
        CloseByFd(conn.fd, "send_buffer_overflow");
        return false;
    }

    // 封装帧头 + payload
    size_t old_size = conn.send_buf.size();
    conn.send_buf.resize(old_size + frame_len);
    char* dst = conn.send_buf.data() + old_size;
    WriteUint32BE(dst, body_len);
    WriteUint16BE(dst + kHeaderBytes, msg_id);
    if (!payload.empty()) {
        std::memcpy(dst + kHeaderBytes + kMsgIdBytes, payload.data(), payload.size());
    }

    // 如果未监听写事件，尝试立即非阻塞发送一次，减少内核事件注册开销
    if (!conn.write_watching) {
        HandleWrite(conn.fd);
        // HandleWrite 可能因为错误触发了 CloseByFd，需重新检查连接是否存活
        auto check_it = conns_.find(conn_id);
        if (check_it == conns_.end()) {
            return false;
        }
        if (check_it->second.send_offset < check_it->second.send_buf.size()) {
            SetPollWrite(check_it->second.fd, true);
            check_it->second.write_watching = true;
        }
    }
    return true;
}

void TcpServer::Close(ConnId conn_id, const std::string& reason) {
    auto it = conns_.find(conn_id);
    if (it == conns_.end()) return;
    CloseByFd(it->second.fd, reason);
}

void TcpServer::CloseByFd(int fd, const std::string& reason) {
    auto fd_it = fd_to_conn_.find(fd);
    if (fd_it == fd_to_conn_.end()) return;

    ConnId conn_id = fd_it->second;
    auto conn_it = conns_.find(conn_id);
    std::string peer_addr = (conn_it != conns_.end()) ? conn_it->second.peer_addr : "unknown";
    if (conn_it != conns_.end()) {
        conn_it->second.closing = true;
    }

    DelPoll(fd);
    ::close(fd);
    fd_to_conn_.erase(fd_it);
    conns_.erase(conn_id);

    LOG_INFO("[Net] Closed conn_id=%llu fd=%d peer=%s reason=%s remain_conns=%zu",
             static_cast<unsigned long long>(conn_id), fd, peer_addr.c_str(),
             reason.c_str(), conns_.size());

    if (on_close_) {
        on_close_(conn_id, reason);
    }
}

}  // namespace game::net
