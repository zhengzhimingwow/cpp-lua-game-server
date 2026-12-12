#pragma once

#include "core/time_util.h"
#include "db/db_proxy.h"
#include "db/snapshot_table.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <initializer_list>
#include <type_traits>

namespace game::db {

// 成员指针同时用于参数绑定和解码，字段名与顺序来自同一份 DDL。
template<class Row>
struct RowField {
    using Member = std::variant<std::int32_t Row::*, std::int64_t Row::*, std::string Row::*>;
    std::string_view name;
    Member member;
    int max_chars = 0;

    SnapshotColumn Describe() const {
        const auto type = max_chars ? SnapshotColumn::Varchar :
            std::holds_alternative<std::int32_t Row::*>(member) ? SnapshotColumn::Int : SnapshotColumn::BigInt;
        return {std::string(name), type, max_chars};
    }

    SqlParam Read(const Row& row) const {
        return std::visit([&](auto field) { return SqlParam(row.*field); }, member);
    }

    bool Assign(Row& row, const std::string& value) const {
        return std::visit([&](auto field) {
            auto& target = row.*field;
            if constexpr (std::is_same_v<std::remove_reference_t<decltype(target)>, std::string>) {
                target = value;
                return true;
            } else {
                const auto* end = value.data() + value.size();
                const auto [ptr, ec] = std::from_chars(value.data(), end, target);
                return ec == std::errc{} && ptr == end;
            }
        }, member);
    }
};

// 每个 Row 对应一张表。Create 读取整行，Load 只读取主键，Save 只读取主键与指定成员。
template<class Row>
class TableStore {
public:
    using Member = typename RowField<Row>::Member;

    explicit TableStore(DBProxy& db) : db_(db) {}

    static const std::vector<SnapshotColumn>& Columns() {
        static const auto columns = [] {
            std::vector<SnapshotColumn> result;
            result.reserve(Row::kColumns.size());
            for (const auto& col : Row::kColumns) result.push_back(col.Describe());
            return result;
        }();
        return columns;
    }

    static const SnapshotTable& Snapshot() {
        static const SnapshotTable table = [] {
            SnapshotTable spec{Row::kTable, {}, {}, std::string(Row::kColumns[Row::kShard].name), false};
            for (auto index : Row::kKeys) spec.keys.push_back(Columns()[index]);
            for (auto index : Row::kWritable) spec.fields.push_back(Columns()[index]);
            for (const auto& col : Row::kColumns) {
                if (col.name == "updated_at") spec.touch_updated_at = true;
            }
            return spec;
        }();
        return table;
    }

    static std::optional<Row> Decode(const QueryResult& data) {
        if (data.rows.size() != 1) return std::nullopt;
        return DecodeAt(data, 0);
    }

    static std::optional<Row> DecodeAt(const QueryResult& data, size_t index) {
        if (index >= data.rows.size() || data.columns.size() != Row::kColumns.size() ||
            data.rows[index].size() != data.columns.size()) return std::nullopt;
        Row row{};
        for (size_t i = 0; i < data.columns.size(); ++i) {
            const auto& col = Row::kColumns[i];
            if (col.name != data.columns[i] || !col.Assign(row, data.rows[index][i])) return std::nullopt;
        }
        return row;
    }

    static SqlStatement Insert(const Row& row) {
        SqlParams params;
        params.reserve(Row::kColumns.size());
        for (const auto& col : Row::kColumns) params.push_back(col.Read(row));
        return {Row::kInsert, std::move(params)};
    }

    [[nodiscard]] SubmitStatus Create(const Row& row, DBCallback done) {
        const auto shard = Shard(row);
        if (shard < 0) return SubmitStatus::kInvalidArgument;
        auto insert = Insert(row);
        return db_.AsyncExecute(shard, std::move(insert.sql), std::move(insert.params), std::move(done));
    }

    [[nodiscard]] SubmitStatus Load(const Row& key, DBCallback done) {
        const auto shard = Shard(key);
        if (shard < 0) return SubmitStatus::kInvalidArgument;
        SqlParams params;
        AppendKeys(key, params);
        return db_.AsyncQuery(shard, Row::kSelect, std::move(params), std::move(done));
    }

    [[nodiscard]] SubmitStatus Save(const Row& row, std::initializer_list<Member> fields, DBCallback done) {
        const auto shard = Shard(row);
        if (shard < 0 || fields.size() == 0 || fields.size() > Row::kWritable.size())
            return SubmitStatus::kInvalidArgument;

        // 只允许 DDL 中标记 @save 的成员，按登记顺序生成 SET 和对应参数。
        static const auto plan = SnapshotPlan::Compile(Snapshot());
        if (!plan) return SubmitStatus::kInvalidArgument;
        std::vector<size_t> selected;
        SqlParams params;
        for (size_t i = 0; i < Row::kWritable.size(); ++i) {
            const auto& col = Row::kColumns[Row::kWritable[i]];
            if (std::find(fields.begin(), fields.end(), col.member) == fields.end()) continue;
            selected.push_back(i);
            params.push_back(col.Read(row));
        }
        if (selected.size() != fields.size()) return SubmitStatus::kInvalidArgument;
        auto sql = plan->Update(selected);
        if (!sql) return SubmitStatus::kInvalidArgument;
        if (Snapshot().touch_updated_at) params.emplace_back(game::core::TimeUtil::NowSec());
        AppendKeys(row, params);
        return db_.AsyncExecute(shard, std::move(*sql), std::move(params), std::move(done));
    }

private:
    static int64_t Shard(const Row& row) {
        const auto& col = Row::kColumns[Row::kShard];
        const auto id = col.Read(row).IntVal();
        return (col.name == "user_id" || col.name == "server_id") && id == 0 ? -1 : id;
    }

    static void AppendKeys(const Row& row, SqlParams& params) {
        for (auto index : Row::kKeys) params.push_back(Row::kColumns[index].Read(row));
    }

    DBProxy& db_;
};

}  // namespace game::db
