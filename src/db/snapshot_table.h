#pragma once

#include "db/mysql_conn.h"

#include <optional>
#include <span>
#include <unordered_map>

namespace game::db {

// 由服务端代码注册，键和可写列各声明一次。
struct SnapshotColumn {
    enum Type { Int, BigInt, Varchar };
    std::string name;
    Type type;
    int max_chars = 0;  // VARCHAR 的字符数
};

struct SnapshotTable {
    std::string name;
    std::vector<SnapshotColumn> keys;    // 表的完整主键，按声明顺序绑定
    std::vector<SnapshotColumn> fields;  // 可写列，登记顺序同时决定参数顺序
    std::string shard_key;               // keys 中的整数列，决定 DBProxy 分片
    bool touch_updated_at = true;
};

// 校验并冻结表描述。读写共用完整 WHERE，部分更新只接受严格递增的列序号。
class SnapshotPlan {
public:
    static std::optional<SnapshotPlan> Compile(SnapshotTable table);
    const SnapshotTable& Table() const { return table_; }
    const SqlTemplate& Load() const { return load_; }
    std::optional<size_t> FieldIndex(std::string_view name) const;
    std::optional<SqlTemplate> Update(std::span<const size_t> selected) const;

private:
    explicit SnapshotPlan(SnapshotTable table);
    SnapshotTable table_;
    SqlTemplate load_;
    std::string prefix_;
    std::string suffix_;
    std::unordered_map<std::string, size_t> field_ids_;
    std::vector<std::string> assignments_;
};

}  // namespace game::db
