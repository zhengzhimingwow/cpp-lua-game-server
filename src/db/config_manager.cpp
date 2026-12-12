#include "db/config_manager.h"

#include "core/logger.h"
#include "db/config_seed.gen.h"

#include <chrono>
#include <exception>
#include <thread>

namespace game::db {

struct ConfigManager::Batch {
    std::shared_ptr<ConfigSnapshot> next = std::make_shared<ConfigSnapshot>();
    std::size_t waiting = 0;
    std::string error;

    template<class Row>
    void Decode(const QueryResult& data) {
        if (!error.empty()) return;
        auto& table = std::get<ConfigTable<Row>>(next->tables);
        try {
            if (!table.Load(data, error)) return;
        } catch (const std::exception& ex) {
            // DBProxy 会捕获回调异常，必须同时阻止这一批残缺数据被发布。
            error = std::string(Row::kTable) + " decode error: " + ex.what();
            return;
        }
        LOG_DEBUG("[Config] %s rows=%zu", Row::kTable, table.Rows().size());
    }
};

void ConfigManager::Begin() {
    pending_ = std::make_shared<Batch>();
    if (current_) pending_->next->version = current_->version + 1;
    auto load = [this]<class Row>(const ConfigTable<Row>&) {
        if (!db_) {
            pending_->Decode<Row>(generated::ConfigSeed(Row::kTable));
            return;
        }
        // 同一个分片顺序读取。工作线程不接触 Lua，停服时回调也只持有本批数据。
        const auto status = db_->AsyncQuery(0, Row::kSelectAll, {},
            [batch = pending_](DBResult result) {
                --batch->waiting;
                if (!batch->error.empty()) return;
                if (!result.ok) {
                    batch->error = std::string(Row::kTable) + " query failed errno=" +
                                   std::to_string(result.error_code);
                    return;
                }
                batch->Decode<Row>(result.data);
            });
        if (status == SubmitStatus::kAccepted) ++pending_->waiting;
        else pending_->error = std::string(Row::kTable) + " query not submitted";
    };
    std::apply([&](const auto&... tables) { (load(tables), ...); }, pending_->next->tables);
}

bool ConfigManager::Init(DBProxy* db) {
    if (current_ || pending_) return false;
    db_ = db;
    Begin();
    while (pending_->waiting) {
        if (!db_->Poll()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    auto batch = std::move(pending_);
    if (!batch->error.empty()) {
        LOG_ERROR("[Config] Startup rejected: %s", batch->error.c_str());
        return false;
    }
    current_ = std::move(batch->next);
    return true;
}

void ConfigManager::Tick(bool reload, const Publish& publish) {
    if (!db_ || !current_) return;
    requested_ |= reload;
    if (pending_ && !pending_->waiting) {
        auto batch = std::move(pending_);
        if (batch->error.empty() && publish(*batch->next)) {
            current_ = std::move(batch->next);
            LOG_INFO("[Config] Published version=%lld source=game_cfg_db",
                     static_cast<long long>(current_->version));
        } else {
            LOG_WARN("[Config] Reload rejected, keeping version=%lld: %s",
                     static_cast<long long>(current_->version),
                     batch->error.empty() ? "Lua validation failed" : batch->error.c_str());
        }
        game::core::Logger::Instance().Flush();
    }
    // 加载期间的多个请求合并为下一批，避免并发发布或遗漏最后一次修改。
    if (requested_ && !pending_) {
        requested_ = false;
        Begin();
    }
}

}  // namespace game::db
