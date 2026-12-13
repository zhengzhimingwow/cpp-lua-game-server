#include "db/snapshot_table.h"

#include <unordered_set>

namespace game::db {
namespace {

bool Identifier(std::string_view name) {
    return !name.empty() && name.size() <= 64 &&
           name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_") == std::string_view::npos;
}

}  // namespace

std::optional<SnapshotPlan> SnapshotPlan::Compile(SnapshotTable table) {
    if (!Identifier(table.name) || !table.name.starts_with("d_") ||
        table.name == "d_id_alloc" || table.fields.empty()) return std::nullopt;
    std::unordered_set<std::string_view> seen;
    bool shard = false;
    for (const auto* columns : {&table.keys, &table.fields}) {
        for (const auto& col : *columns) {
            if (!Identifier(col.name) || !seen.insert(col.name).second ||
                (col.type == SnapshotColumn::Varchar && col.max_chars <= 0) ||
                (table.touch_updated_at && col.name == "updated_at")) return std::nullopt;
            // 仅当区服是主键的一部分时才登记它，普通快照不能修改区服。
            if (col.name == "server_id" && (columns != &table.keys || col.type != SnapshotColumn::Int))
                return std::nullopt;
            if (columns == &table.keys && col.name == table.shard_key &&
                col.type != SnapshotColumn::Varchar) shard = true;
        }
    }
    if (!shard) return std::nullopt;
    return SnapshotPlan(std::move(table));
}

SnapshotPlan::SnapshotPlan(SnapshotTable table) : table_(std::move(table)), load_(std::string{}) {
    std::string select = "SELECT ";
    std::string where = " WHERE ";
    for (size_t i = 0; i < table_.keys.size(); ++i) {
        const auto& key = table_.keys[i];
        if (i) {
            select += ", ";
            where += " AND ";
        }
        select += "`" + key.name + "`";
        where += "`" + key.name + "` = ?";
    }
    for (const auto& col : table_.fields) {
        select += ", `" + col.name + "`";
        field_ids_.emplace(col.name, assignments_.size());
        assignments_.push_back("`" + col.name + "` = ?");
    }
    load_ = SqlTemplate(select + " FROM `" + table_.name + "`" + where);
    prefix_ = "UPDATE `" + table_.name + "` SET ";
    suffix_ = (table_.touch_updated_at ? ", `updated_at` = ?" : "") + where;
}

std::optional<size_t> SnapshotPlan::FieldIndex(std::string_view name) const {
    const auto it = field_ids_.find(std::string(name));
    if (it == field_ids_.end()) return std::nullopt;
    return it->second;
}

std::optional<SqlTemplate> SnapshotPlan::Update(std::span<const size_t> selected) const {
    if (selected.empty()) return std::nullopt;
    std::string sql = prefix_;
    for (size_t i = 0; i < selected.size(); ++i) {
        const auto index = selected[i];
        if (index >= assignments_.size() || (i && index <= selected[i - 1])) return std::nullopt;
        if (i) sql += ", ";
        sql += assignments_[index];
    }
    sql += suffix_;
    return SqlTemplate(std::move(sql));
}

}  // namespace game::db
