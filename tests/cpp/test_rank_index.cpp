// 验证 Boost.MultiIndex 单服排行榜内存索引的排序、去重、门槛计数与分页。
#include "core/rank_index.h"

#include <cstdio>
#include <cstdlib>

#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "CHECK FAILED: %s (%s:%d)\n", #expr, __FILE__, __LINE__); \
    std::exit(1); \
} } while (false)

int main() {
    game::core::RankBoardStore store;

    // 1. 同分先到者在前（含高 UID 先到、同秒按 seq 排序）
    auto r1 = store.Upsert("H:1:1", 2002, 1200, 1000, 1, true);
    CHECK(r1.updated && r1.version == 1);
    auto r2 = store.Upsert("H:1:1", 1001, 1200, 1000, 2, true);
    CHECK(r2.updated && r2.version == 2);

    auto f2002 = store.Find("H:1:1", 2002);
    auto f1001 = store.Find("H:1:1", 1001);
    CHECK(f2002 && f2002->rank_no == 1);
    CHECK(f1001 && f1001->rank_no == 2);

    // 2. 1200 -> 1100 -> 1200 不刷新时间、序号和版本；1201 才更新并反超
    auto drop = store.Upsert("H:1:1", 2002, 1100, 1060, 3, true);
    CHECK(!drop.updated && drop.version == 2);
    auto tie = store.Upsert("H:1:1", 2002, 1200, 1120, 4, true);
    CHECK(!tie.updated && tie.version == 2);
    f2002 = store.Find("H:1:1", 2002);
    CHECK(f2002 && f2002->rank_no == 1 && f2002->reached_at == 1000 && f2002->reach_seq == 1);

    auto pass = store.Upsert("H:1:1", 1001, 1201, 1180, 5, true);
    CHECK(pass.updated && pass.version == 3);
    auto catchup = store.Upsert("H:1:1", 2002, 1201, 1240, 6, true);
    CHECK(catchup.updated && catchup.version == 4);
    CHECK(store.Find("H:1:1", 1001)->rank_no == 1);
    CHECK(store.Find("H:1:1", 2002)->rank_no == 2);

    // 3. 多服隔离
    CHECK(store.Upsert("H:2:1", 3001, 9999, 1000, 1, true).updated);
    CHECK(store.Find("H:1:1", 3001) == std::nullopt);
    CHECK(store.Find("H:2:1", 3001)->rank_no == 1);

    // 4. 超过 100 名仍能查准本人名次；门槛过滤精确统计达标人数；分页 O(log N + K)
    store.Clear("H:1:1");
    for (int i = 1; i <= 125; ++i) {
        // 1..105 分数 >= 600；106..125 低于 600
        int64_t score = (i <= 105) ? (2000 - i) : (599 - (i - 106));
        CHECK(store.Upsert("H:1:1", 10000 + i, score, 1000 + i, i, true).updated);
    }
    auto p1 = store.Page("H:1:1", 600, 0, 20);
    CHECK(p1.total_qualified == 105 && p1.entries.size() == 20);
    CHECK(p1.entries.front().rank_no == 1 && p1.entries.front().user_id == 10001);
    CHECK(p1.entries.back().rank_no == 20 && p1.entries.back().user_id == 10020);

    auto p5 = store.Page("H:1:1", 600, 80, 20);
    CHECK(p5.entries.size() == 20 && p5.entries.front().rank_no == 81 && p5.entries.back().rank_no == 100);

    auto rank103 = store.Find("H:1:1", 10103);
    CHECK(rank103 && rank103->rank_no == 103 && rank103->score == 1897);

    // 5. TopBefore 仅纳入 reached_at < end_at 的达标纪录
    auto settled = store.TopBefore("H:1:1", 600, 100, 1051);
    CHECK(settled.size() == 50);
    CHECK(settled.front().user_id == 10001 && settled.front().rank_no == 1);
    CHECK(settled.back().user_id == 10050 && settled.back().rank_no == 50);

    std::puts("=== ALL RANK INDEX TESTS PASSED ===");
    return 0;
}
