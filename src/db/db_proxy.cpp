#include "db/db_proxy.h"

#include "core/logger.h"
#include "core/time_util.h"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <future>

namespace game::db {

struct DBProxy::Worker {
    struct Request {
        Operation op;
        DBCallback callback;
    };

    std::thread thread;
    std::promise<bool> ready;
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<Request> requests;
    bool stopping = false;

    // 主线程统计排队、执行中及等待派发的请求，积压时仅告警。
    size_t pending = 0;
    int64_t next_warn_ms = 0;
};

DBProxy::DBProxy() : owner_(std::this_thread::get_id()) {}

DBProxy::~DBProxy() {
    Stop();
}

bool DBProxy::Start(const DBProxyConfig& config) {
    if (std::this_thread::get_id() != owner_ || state_ != State::kStopped ||
        config.worker_count == 0) {
        LOG_ERROR("[DBProxy] Invalid configuration, thread or startup state");
        return false;
    }
    if (!MysqlConn::InitLibrary()) {
        LOG_ERROR("[DBProxy] MySQL library initialization failed");
        return false;
    }

    state_ = State::kStarting;
    peak_pending_ = 0;
    try {
        workers_.reserve(config.worker_count);
        for (size_t i = 0; i < config.worker_count; ++i) {
            auto& worker = *workers_.emplace_back(std::make_unique<Worker>());
            worker.thread = std::thread(&DBProxy::WorkerLoop, this, std::ref(worker), config.mysql,
                                        config.keepalive_sec);
        }
        for (size_t i = 0; i < workers_.size(); ++i) {
            if (!workers_[i]->ready.get_future().get()) {
                LOG_ERROR("[DBProxy] Worker %zu failed to connect, aborting startup", i);
                Stop();
                return false;
            }
        }
    } catch (const std::exception& e) {
        LOG_ERROR("[DBProxy] Worker startup failed: %s", e.what());
        Stop();
        return false;
    }
    state_ = State::kRunning;
    LOG_INFO("[DBProxy] Ready workers=%zu keepalive_sec=%u",
             workers_.size(), config.keepalive_sec);
    return true;
}

SubmitStatus DBProxy::AsyncExecute(int64_t shard_key, SqlTemplate sql, SqlParams params,
                                   DBCallback callback) {
    return Submit(shard_key, Execute{{std::move(sql), std::move(params)}}, std::move(callback));
}

SubmitStatus DBProxy::AsyncQuery(int64_t shard_key, SqlTemplate sql, SqlParams params,
                                 DBCallback callback) {
    return Submit(shard_key, Query{{std::move(sql), std::move(params)}}, std::move(callback));
}

SubmitStatus DBProxy::AsyncInsertRows(int64_t shard_key, std::vector<SqlStatement> inserts,
                                     DBCallback callback) {
    if (inserts.empty()) return SubmitStatus::kInvalidArgument;
    return Submit(shard_key, std::move(inserts), std::move(callback));
}

SubmitStatus DBProxy::Submit(int64_t shard_key, Operation op, DBCallback callback) {
    if (std::this_thread::get_id() != owner_) return SubmitStatus::kWrongThread;
    if (state_ != State::kRunning) return SubmitStatus::kNotRunning;
    if (shard_key < 0 || !callback) return SubmitStatus::kInvalidArgument;

    const size_t index = static_cast<uint64_t>(shard_key) % workers_.size();
    Worker& worker = *workers_[index];
    {
        std::lock_guard lock(worker.mutex);
        worker.requests.push_back({std::move(op), std::move(callback)});
    }
    ++worker.pending;
    ++pending_;
    peak_pending_ = std::max(peak_pending_, pending_);
    worker.wake.notify_one();
    constexpr size_t kBacklogWarnThreshold = 1024;
    if (worker.pending >= kBacklogWarnThreshold) {
        const auto now = game::core::TimeUtil::SteadyMs();
        if (now >= worker.next_warn_ms) {
            LOG_WARN("[DBProxy] Backlog worker=%zu pending=%zu", index, worker.pending);
            worker.next_warn_ms = now + 5000;
        }
    }
    return SubmitStatus::kAccepted;
}

void DBProxy::WorkerLoop(Worker& worker, MysqlConfig config, uint32_t keepalive_sec) {
    // mysql_init 在 Connect 中初始化线程资源，先销毁连接再释放线程资源。
    struct ThreadCleanup {
        ~ThreadCleanup() { mysql_thread_end(); }
    } cleanup;
    MysqlConn conn(std::move(config));
    const bool connected = conn.Connect();
    worker.ready.set_value(connected);
    if (!connected) return;

    const auto ready = [&] { return worker.stopping || !worker.requests.empty(); };
    const std::chrono::milliseconds limit = std::chrono::seconds(keepalive_sec);
    while (true) {
        std::unique_lock lock(worker.mutex);
        if (!keepalive_sec) {
            worker.wake.wait(lock, ready);
        } else if (!ready()) {
            const std::chrono::milliseconds timeout = std::chrono::seconds(conn.SessionWaitTimeoutSec());
            const auto interval = timeout.count() ? std::min(limit, timeout / 2) : limit;
            if (!worker.wake.wait_for(lock, interval, ready)) {
                // 空闲才探活，不持有队列锁。重连失败时下一次空闲超时或业务请求再尝试。
                lock.unlock();
                conn.KeepAlive();
                continue;
            }
        }
        if (worker.requests.empty()) return;  // 停服时先处理完队列
        auto request = std::move(worker.requests.front());
        worker.requests.pop_front();
        lock.unlock();

        DBResult result;
        try {
            if (auto* query = std::get_if<Query>(&request.op)) {
                result.ok = conn.Query(query->sql, query->params, result.data);
            } else {
                auto* write = std::get_if<Execute>(&request.op);
                result.affected_rows = write ? conn.Execute(write->sql, write->params)
                    : conn.InsertRows(std::get<std::vector<SqlStatement>>(request.op));
                result.ok = result.affected_rows >= 0;
            }
            if (!result.ok) {
                result.error_code = conn.LastErrno();
                result.error = conn.LastError();
            }
        } catch (...) {
            LOG_ERROR("[DBProxy] Exception while executing SQL");
            result = {};
            result.error = "DB worker exception";
        }

        std::lock_guard done_lock(completed_mutex_);
        completed_.push_back({&worker, std::move(request.callback), std::move(result)});
    }
}

// 和 Pending() 一样只读主线程计数，不访问工作线程队列。
std::vector<size_t> DBProxy::PendingByWorker() const {
    std::vector<size_t> counts;
    counts.reserve(workers_.size());
    for (const auto& worker : workers_) counts.push_back(worker->pending);
    return counts;
}

size_t DBProxy::Poll(size_t max_callbacks) {
    if (std::this_thread::get_id() != owner_) return 0;
    size_t dispatched = 0;
    while (pending_ && dispatched < max_callbacks) {
        std::unique_lock lock(completed_mutex_);
        if (completed_.empty()) break;
        auto done = std::move(completed_.front());
        completed_.pop_front();
        lock.unlock();

        // 派发前更新计数并释放队列锁，回调可以继续提交任务。
        --done.worker->pending;
        --pending_;
        ++dispatched;
        try {
            done.callback(std::move(done.result));
        } catch (...) {
            LOG_ERROR("[DBProxy] Exception in DB callback");
        }
    }
    return dispatched;
}

void DBProxy::JoinWorkers() {
    for (auto& worker : workers_) {
        {
            std::lock_guard lock(worker->mutex);
            worker->stopping = true;
        }
        worker->wake.notify_one();
    }
    for (auto& worker : workers_) {
        if (worker->thread.joinable()) worker->thread.join();
    }
}

void DBProxy::Stop() {
    if (std::this_thread::get_id() != owner_) {
        LOG_ERROR("[DBProxy] Stop must run on the owner thread");
        return;
    }
    if (state_ == State::kStopped || state_ == State::kStopping) return;
    state_ = State::kStopping;
    LOG_INFO("[DBProxy] Draining pending=%zu", pending_);
    JoinWorkers();
    Poll(pending_);
    workers_.clear();
    state_ = State::kStopped;
    LOG_INFO("[DBProxy] Stopped pending=%zu", pending_);
}

}  // namespace game::db
