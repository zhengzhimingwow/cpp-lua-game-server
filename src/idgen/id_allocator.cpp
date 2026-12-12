#include "idgen/id_allocator.h"

#include "core/logger.h"
#include "core/time_util.h"

#include <algorithm>
#include <charconv>
#include <limits>

namespace game::idgen {
namespace {

constexpr int64_t kMaxSeq = IdAllocator::kStride - 1;
constexpr int64_t kDefaultStep = 10000;

struct Segment {
    int64_t next = 1;
    int64_t end = 0;
    int64_t prefetch_at = 0;
    bool Empty() const { return next > end; }
};

bool ParseNumber(const std::string& text, int64_t& value) {
    const auto end = text.data() + text.size();
    const auto [ptr, err] = std::from_chars(text.data(), end, value);
    return err == std::errc{} && ptr == end;
}

}  // namespace

struct IdAllocator::Pool : std::enable_shared_from_this<Pool> {
    db::DBProxy& db;
    int sid;
    std::string biz;
    Segment active, spare;
    bool fetching = false;
    const char* error = nullptr;
    int64_t retry_after = 0;

    Pool(db::DBProxy& proxy, int server_id, std::string_view type)
        : db(proxy), sid(server_id), biz(type) {}

    void Fail(const char* reason, unsigned int code = 0) {
        fetching = false;
        error = reason;
        retry_after = game::core::TimeUtil::SteadyMs() + 1000;
        LOG_WARN("[ID] Reserve failed server=%d biz=%s reason=%s errno=%u",
                 sid, biz.c_str(), reason, code);
    }

    void CheckSubmit(db::SubmitStatus status) {
        if (status != db::SubmitStatus::kAccepted) {
            Fail(status == db::SubmitStatus::kQueueFull ? "queue_full" : "not_running");
        }
    }

    void Fetch(int retries = 3) {
        fetching = true;
        error = nullptr;
        CheckSubmit(db.AsyncQuery(sid,
            "SELECT max_seq, step FROM d_id_alloc WHERE server_id = ? AND biz_type = ?",
            {sid, biz}, [weak = weak_from_this(), retries](db::DBResult result) {
                if (auto self = weak.lock()) self->Reserve(result, retries);
            }));
    }

    void Reserve(const db::DBResult& result, int retries) {
        if (!result.ok) return Fail("db_error", result.error_code);
        const bool create = result.data.rows.empty();
        int64_t old = 0, step = kDefaultStep;
        if (!create) {
            const auto& row = result.data.rows.front();
            if (row.size() != 2 || !ParseNumber(row[0], old) || !ParseNumber(row[1], step) ||
                old < 0 || step <= 0 || step > std::numeric_limits<int>::max() || old < active.end) {
                return Fail("invalid_segment");
            }
        } else if (active.end != 0) {
            return Fail("missing_segment");
        }
        if (old >= kMaxSeq) return Fail("exhausted");
        const auto count = std::min(step, kMaxSeq - old);
        const auto high = old + count;
        // 只有插入成功或旧上限与步长均匹配时，才拥有这次申请的号段。
        // 竞争失败重新读取，不确定的写入结果一律弃用，禁止从数据库最新上限倒推。
        auto finish = [weak = weak_from_this(), old, high, count, retries, create](db::DBResult r) {
            auto self = weak.lock();
            if (!self) return;
            if (create && self->biz == "user" && r.ok && r.affected_rows == 0) {
                return self->Fail("seed_required");
            }
            if ((r.ok && r.affected_rows == 0) || r.error_code == 1062) {
                if (retries > 0) return self->Fetch(retries - 1);
                return self->Fail("reserve_conflict", r.error_code);
            }
            if (!r.ok || r.affected_rows != 1) return self->Fail("db_error", r.error_code);
            self->fetching = false;
            Segment range{old + 1, high, high - count / 5};
            if (self->active.Empty()) self->active = range;
            else self->spare = range;
            LOG_INFO("[ID] Reserved server=%d biz=%s range=%lld..%lld", self->sid,
                     self->biz.c_str(), static_cast<long long>(range.next),
                     static_cast<long long>(high));
        };
        const auto now = game::core::TimeUtil::NowSec();
        if (create && biz == "user") {
            // 老服若缺发号记录，禁止从 1 重发。先由迁移流程恢复可信的历史上限。
            const int64_t base = sid * IdAllocator::kStride;
            CheckSubmit(db.AsyncExecute(sid,
                "INSERT INTO d_id_alloc (server_id, biz_type, max_seq, step, updated_at) "
                "SELECT ?, ?, ?, ?, ? WHERE @@session.autocommit = 1 "
                "AND NOT EXISTS (SELECT 1 FROM d_user WHERE user_id BETWEEN ? AND ?)",
                {sid, biz, high, step, now, base + 1, base + kMaxSeq}, std::move(finish)));
        } else if (create) {
            CheckSubmit(db.AsyncExecute(sid,
                "INSERT INTO d_id_alloc (server_id, biz_type, max_seq, step, updated_at) "
                "SELECT ?, ?, ?, ?, ? WHERE @@session.autocommit = 1",
                {sid, biz, high, step, now}, std::move(finish)));
        } else {
            CheckSubmit(db.AsyncExecute(sid,
                "UPDATE d_id_alloc SET max_seq = ?, updated_at = ? "
                "WHERE server_id = ? AND biz_type = ? AND max_seq = ? AND step = ? "
                "AND @@session.autocommit = 1",
                {high, now, sid, biz, old, step}, std::move(finish)));
        }
    }

    void Refill() {
        if (active.Empty() && !spare.Empty()) active = std::exchange(spare, Segment{});
        if (!spare.Empty() || fetching || active.end == kMaxSeq) return;
        if (!active.Empty() && active.next <= active.prefetch_at) return;
        if (error && game::core::TimeUtil::SteadyMs() < retry_after) return;
        Fetch();
    }

    const char* Ensure() {
        Refill();
        if (!active.Empty()) return nullptr;
        if (active.end == kMaxSeq) return "exhausted";
        return error ? error : "pending";
    }
};

std::shared_ptr<IdAllocator::Pool> IdAllocator::GetPool(int sid, std::string_view biz) {
    // 限制为小写 ASCII，避免不同进程与数据库不区分大小写的排序规则产生别名。
    if (sid <= 0 || sid > kMaxServerId || biz.empty() || biz.size() > 32 ||
        biz.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_") != std::string_view::npos) {
        return {};
    }
    auto& pool = pools_[{sid, std::string(biz)}];
    if (!pool) pool = std::make_shared<Pool>(db_, sid, biz);
    return pool;
}

const char* IdAllocator::Prepare(int sid, std::string_view biz) {
    auto pool = GetPool(sid, biz);
    return pool ? pool->Ensure() : "invalid_argument";
}

IdResult IdAllocator::Next(int sid, std::string_view biz) {
    auto pool = GetPool(sid, biz);
    if (!pool) return {0, "invalid_argument"};
    if (const char* error = pool->Ensure()) return {0, error};
    const int64_t id = sid * kStride + pool->active.next++;
    // 极小号段可能直到最后一个 ID 才达到 80%。此时让本次创角优先占用队列，
    // 避免 step=1 且队列容量为 1 时，预取请求永远抢占唯一名额。
    if (!pool->active.Empty()) pool->Refill();
    return {id, nullptr};
}

}  // namespace game::idgen
