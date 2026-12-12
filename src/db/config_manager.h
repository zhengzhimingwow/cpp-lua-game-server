#pragma once

#include "db/config_table.h"
#include "db/tables.gen.h"

#include <functional>
#include <memory>
#include <tuple>

namespace game::db {

// 每种 DDL 行类型仅有一份对应的容器。持有快照的调用方可以跨热更使用原版行。
struct ConfigSnapshot {
    std::int64_t version = 1;
    generated::ConfigTables<ConfigTable> tables;

    template<class Row>
    const ConfigTable<Row>& Get() const {
        return std::get<ConfigTable<Row>>(tables);
    }
};

// 主线程独占。启动时等待读库，运行时由 DBProxy 回包填充候选版本。
class ConfigManager {
public:
    [[nodiscard]] bool Init(DBProxy* db);
    std::shared_ptr<const ConfigSnapshot> Current() const { return current_; }
    using Publish = std::function<bool(const ConfigSnapshot&)>;
    void Tick(bool reload, const Publish& publish);

private:
    struct Batch;
    void Begin();
    DBProxy* db_ = nullptr;
    std::shared_ptr<const ConfigSnapshot> current_;
    std::shared_ptr<Batch> pending_;
    bool requested_ = false;
};

}  // namespace game::db
