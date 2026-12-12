#pragma once

#include "db/mysql_conn.h"

#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>

namespace game::db {

struct DBProxyConfig {
    MysqlConfig mysql;
    size_t worker_count = 4;
    size_t queue_capacity = 1024;  // 每个分片的上限，包含执行中及等待回调的任务
    uint32_t keepalive_sec = 30;   // 空闲探活间隔上限，0 表示关闭
};

enum class SubmitStatus { kAccepted, kNotRunning, kQueueFull, kInvalidArgument, kWrongThread };

struct DBResult {
    bool ok = false;
    int64_t affected_rows = -1;  // 写入成功时有效，0 表示没有行发生变化
    QueryResult data;            // 查询结果
    unsigned int error_code = 0;
    std::string error;           // 仅供内部诊断，可能含参数值
};

using DBCallback = std::function<void(DBResult)>;

// 在逻辑主线程创建、提交、派发和销毁。每个分片由独立线程串行读写 MySQL。
// 只有 kAccepted 会收到一次回调。回调运行在 Poll 或 Stop 的调用栈上。
class DBProxy {
public:
    DBProxy();
    ~DBProxy();
    DBProxy(const DBProxy&) = delete;
    DBProxy& operator=(const DBProxy&) = delete;

    // 启动时等待所有连接就绪，任何一个失败则回收全部线程。
    bool Start(const DBProxyConfig& config);
    // 同一业务对象读写共享分片键，玩家关联表统一传 user_id。
    [[nodiscard]] SubmitStatus AsyncExecute(int64_t shard_key, SqlTemplate sql, SqlParams params,
                                            DBCallback callback);
    [[nodiscard]] SubmitStatus AsyncQuery(int64_t shard_key, SqlTemplate sql, SqlParams params,
                                          DBCallback callback);
    [[nodiscard]] SubmitStatus AsyncInsertRows(int64_t shard_key, std::vector<SqlStatement> inserts,
                                               DBCallback callback);

    size_t Poll(size_t max_callbacks = 128);
    size_t Pending() const { return pending_; }  // 主线程读取
    // 停止接单，等待所有已接收的任务执行完毕，派发剩余回调。可重复调用。
    void Stop();

private:
    struct Worker;
    struct Completion {
        Worker* worker;
        DBCallback callback;
        DBResult result;
    };
    struct Query : SqlStatement {};
    struct Execute : SqlStatement {};
    using Operation = std::variant<Query, Execute, std::vector<SqlStatement>>;
    enum class State { kStopped, kStarting, kRunning, kStopping };

    SubmitStatus Submit(int64_t shard_key, Operation op, DBCallback callback);
    void WorkerLoop(Worker& worker, MysqlConfig config, uint32_t keepalive_sec);
    void JoinWorkers();

    const std::thread::id owner_;
    State state_ = State::kStopped;
    size_t capacity_ = 0;
    size_t pending_ = 0;
    std::vector<std::unique_ptr<Worker>> workers_;
    std::mutex completed_mutex_;
    std::deque<Completion> completed_;
};

}  // namespace game::db
