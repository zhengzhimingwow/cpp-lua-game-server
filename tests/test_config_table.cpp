// 使用离线结果集验证生成的配置表和主键索引，无需连接 MySQL。
#include "db/config_table.h"
#include "db/tables.gen.h"

#include <cstdio>
#include <cstdlib>
#include <limits>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (0)

namespace {
using namespace game::db;

void TestGeneratedTables() {
    generated::ConfigTables<ConfigTable> tables;
    std::string error;
    auto load_empty = [&]<class Row>(ConfigTable<Row>& table) {
        static_assert(std::is_same_v<typename ConfigTable<Row>::RowType, Row>);
        CHECK(Row::kSelectAll.Text().find("FROM `game_cfg_db`.`s_") != std::string_view::npos);
        QueryResult data;
        for (const auto& col : Row::kColumns) data.columns.emplace_back(col.name);
        CHECK(table.Load(data, error) && table.Rows().empty());
        data.columns.pop_back();
        CHECK(!table.Load(data, error) && !error.empty());
    };
    std::apply([&](auto&... table) { (load_empty(table), ...); }, tables);

    auto& levels = std::get<ConfigTable<generated::SLevelExp>>(tables);
    QueryResult data{{"level", "need_exp", "hp_gain", "stat_points", "pick_count"},
                     {{"1", "9007199254740993", "0", "0", "0"}, {"2", "50", "15", "6", "1"}}};
    CHECK(levels.Load(data, error) && error.empty());
    CHECK(levels.Rows().size() == 2 && levels.Find(1) == &levels.Rows()[0]);
    CHECK(levels.Find(1)->need_exp == 9007199254740993LL);
    CHECK(levels.Find(2)->hp_gain == 15 && levels.Find(3) == nullptr);

    // 任一行出错时，保留上一版行对象及整个索引。
    const auto* original = levels.Find(1);
    auto reject = [&](QueryResult bad, std::string_view reason) {
        CHECK(!levels.Load(bad, error));
        CHECK(error.find("s_level_exp") != std::string::npos && error.find(reason) != std::string::npos);
        CHECK(levels.Rows().size() == 2 && levels.Find(1) == original && levels.Find(2));
    };
    auto bad = data;
    std::swap(bad.columns[0], bad.columns[1]);
    reject(bad, "level");
    bad = data;
    bad.rows[1].pop_back();
    reject(bad, "row 2");
    bad = data;
    bad.rows[1][0] = "01";
    reject(bad, "duplicate");
    for (const auto* value : {"", "1.0", "2x", " 2", "2147483648", "-2147483649"}) {
        bad.rows[1][0] = value;
        reject(bad, "invalid integer");
    }
    bad = data;
    bad.rows[1][1] = "9223372036854775808";
    reject(bad, "need_exp");
    data.rows.erase(data.rows.begin());
    CHECK(levels.Load(data, error) && error.empty());
    CHECK(levels.Rows().size() == 1 && !levels.Find(1) && levels.Find(2) == &levels.Rows()[0]);
    data.rows.clear();
    CHECK(levels.Load(data, error) && levels.Rows().empty() && !levels.Find(2));
}

// 生产配置暂时均为单列主键，单独覆盖 VARCHAR 与 BIGINT 混合主键及非列序主键。
struct SLabel {
    std::string label;
    std::int64_t id{};
    static constexpr auto kTable = "s_label";
    static constexpr std::array<RowField<SLabel>, 2> kColumns{{
        {"label", &SLabel::label, 2}, {"id", &SLabel::id}
    }};
    static constexpr std::array<std::size_t, 2> kKeys{1, 0};
    auto PrimaryKey() const { return std::make_tuple(id, label); }
};

void TestCompositeKey() {
    ConfigTable<SLabel> table;
    QueryResult data{{"label", "id"}, {{"象🐘", "1"}, {"象", "1"}, {"象", "9223372036854775807"}}};
    std::string error;
    CHECK(table.Load(data, error));
    CHECK(table.Find(1, "象🐘") == &table.Rows()[0]);
    CHECK(table.Find(1, std::string_view("象")) == &table.Rows()[1]);
    CHECK(table.Find(std::numeric_limits<std::int64_t>::max(), "象") == &table.Rows()[2]);
    CHECK(!table.Find(2, "象"));
    data.rows.push_back({"象", "1"});
    CHECK(!table.Load(data, error) && error.find("duplicate") != std::string::npos);
    for (const auto* value : {"象象象", "\x80", "\xc0\x80", "\xed\xa0\x80"}) {
        data.rows.back()[0] = value;
        CHECK(!table.Load(data, error) && error.find("VARCHAR") != std::string::npos);
    }
    CHECK(table.Rows().size() == 3 && table.Find(1, "象"));
}
}  // namespace

int main() {
    TestGeneratedTables();
    TestCompositeKey();
    std::puts("=== ALL CONFIG TABLE TESTS PASSED ===");
}
