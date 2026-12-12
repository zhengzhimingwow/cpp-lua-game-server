#pragma once

#include "db/db_proxy.h"

#include <map>
#include <memory>
#include <string>
#include <string_view>

namespace game::idgen {

struct IdResult {
    int64_t id = 0;
    const char* error = nullptr;  // 非空表示未发号，pending 表示正在异步申请
};

// 主线程使用。每个 (区服, 业务类型) 拥有独立的当前号段和备用号段。
class IdAllocator {
public:
    static constexpr int64_t kStride = 1'000'000'000'000LL;
    static constexpr int kMaxServerId = 9'000'000;

    explicit IdAllocator(db::DBProxy& db) : db_(db) {}
    IdAllocator(const IdAllocator&) = delete;
    IdAllocator& operator=(const IdAllocator&) = delete;

    // 可选预热，返回 nullptr 表示已有可用号段。Next 在首次使用时也会发起申请。
    [[nodiscard]] const char* Prepare(int server_id, std::string_view biz_type);
    [[nodiscard]] IdResult Next(int server_id, std::string_view biz_type);

private:
    struct Pool;
    using Key = std::pair<int, std::string>;
    std::shared_ptr<Pool> GetPool(int server_id, std::string_view biz_type);

    db::DBProxy& db_;
    std::map<Key, std::shared_ptr<Pool>> pools_;
};

}  // namespace game::idgen
