#pragma once

#include "db/table_store.h"

#include <utf8_validity.h>

#include <algorithm>
#include <map>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

namespace game::db {

// DDL 生成的只读配置表。完整校验后一次替换，失败时保留已加载的行和索引。
template<class Row>
class ConfigTable {
public:
    using RowType = Row;

    [[nodiscard]] bool Load(const QueryResult& data, std::string& error) {
        error.clear();
        auto fail = [&](const std::string& reason) {
            error = std::string(Row::kTable) + " " + reason;
            return false;
        };
        // 空表也必须检查结果列，是否允许无记录由对应玩法决定。
        if (data.columns.size() != Row::kColumns.size()) return fail("unexpected column count");
        for (std::size_t i = 0; i < data.columns.size(); ++i) {
            if (data.columns[i] != Row::kColumns[i].name)
                return fail("expected column " + std::string(Row::kColumns[i].name));
        }

        ConfigTable next;
        next.rows_.reserve(data.rows.size());
        for (std::size_t i = 0; i < data.rows.size(); ++i) {
            const auto& values = data.rows[i];
            auto row_error = [&](const std::string& reason) {
                return fail("row " + std::to_string(i + 1) + " " + reason);
            };
            if (values.size() != data.columns.size()) return row_error("unexpected field count");
            auto& row = next.rows_.emplace_back();
            for (std::size_t j = 0; j < values.size(); ++j) {
                const auto& col = Row::kColumns[j];
                const auto& value = values[j];
                if (col.max_chars && !ValidText(value, col.max_chars))
                    return row_error("invalid VARCHAR in " + std::string(col.name));
                if (!col.Assign(row, value))
                    return row_error("invalid integer in " + std::string(col.name));
            }
            if (!next.index_.emplace(row.PrimaryKey(), i).second) return row_error("duplicate primary key");
        }
        *this = std::move(next);
        return true;
    }

    const std::vector<Row>& Rows() const { return rows_; }

    // 参数按 PRIMARY KEY 的列序传入。返回的行在下次成功加载前有效。
    template<class... Keys>
        requires (sizeof...(Keys) == Row::kKeys.size())
    const Row* Find(const Keys&... keys) const {
        const auto it = index_.find(std::tie(keys...));
        return it == index_.end() ? nullptr : &rows_[it->second];
    }

private:
    static bool ValidText(const std::string& text, int max_chars) {
        if (!utf8_range::IsStructurallyValid({text.data(), text.size()})) return false;
        return std::count_if(text.begin(), text.end(), [](unsigned char byte) {
            return (byte & 0xc0) != 0x80;
        }) <= max_chars;
    }

    using Key = decltype(std::declval<const Row&>().PrimaryKey());
    std::vector<Row> rows_;
    std::map<Key, std::size_t, std::less<>> index_;
};

}  // namespace game::db
