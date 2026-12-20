#pragma once

#include <boost/multi_index/hashed_index.hpp>
#include <boost/multi_index/identity.hpp>
#include <boost/multi_index/member.hpp>
#include <boost/multi_index/ranked_index.hpp>
#include <boost/multi_index_container.hpp>

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace game::core {

struct RankEntryItem {
    int64_t user_id = 0;
    int64_t score = 0;
    int64_t reached_at = 0;
    int64_t reach_seq = 0;
};

// 严格排序键：score DESC, reached_at ASC, reach_seq ASC, user_id ASC
struct RankEntryOrder {
    bool operator()(const RankEntryItem& a, const RankEntryItem& b) const noexcept {
        if (a.score != b.score) return a.score > b.score;
        if (a.reached_at != b.reached_at) return a.reached_at < b.reached_at;
        if (a.reach_seq != b.reach_seq) return a.reach_seq < b.reach_seq;
        return a.user_id < b.user_id;
    }
};

struct RankedEntryView {
    int32_t rank_no = 0;
    int64_t user_id = 0;
    int64_t score = 0;
    int64_t reached_at = 0;
    int64_t reach_seq = 0;
    int64_t version = 0;
};

struct RankPageView {
    std::vector<RankedEntryView> entries;
    size_t total_qualified = 0;
    int64_t version = 0;
};

struct RankBoardStats {
    size_t size = 0;
    int64_t version = 0;
    int64_t max_reached_at = 0;
    int64_t max_reach_seq = 0;
};

struct RankUpsertResult {
    bool updated = false;
    int64_t version = 0;
};

// GameSvr 主线程单服排行榜内存索引：
// - ByUid: hashed_unique O(1) 定位玩家
// - ByRank: ranked_unique O(log N) 查名次/nth 分页，O(log N + K) 范围取榜
class RankBoardStore {
public:
    struct ByUid {};
    struct ByRank {};

    using Container = boost::multi_index_container<
        RankEntryItem,
        boost::multi_index::indexed_by<
            boost::multi_index::hashed_unique<
                boost::multi_index::tag<ByUid>,
                boost::multi_index::member<RankEntryItem, int64_t, &RankEntryItem::user_id>>,
            boost::multi_index::ranked_unique<
                boost::multi_index::tag<ByRank>,
                boost::multi_index::identity<RankEntryItem>,
                RankEntryOrder>>>;

    RankUpsertResult Upsert(const std::string& key, int64_t user_id, int64_t score,
                            int64_t reached_at, int64_t reach_seq, bool strict_improve = true);

    std::optional<RankedEntryView> Find(const std::string& key, int64_t user_id) const;

    RankPageView Page(const std::string& key, int64_t min_score, size_t offset, size_t limit) const;

    // 结算专用：max_reached_at_exclusive > 0 时仅纳入 reached_at < end_at 的达标纪录
    std::vector<RankedEntryView> TopBefore(const std::string& key, int64_t min_score, size_t limit,
                                           int64_t max_reached_at_exclusive = 0) const;

    RankBoardStats Stats(const std::string& key) const;
    void Clear(const std::string& key);
    void ClearAll();

private:
    struct Board {
        Container entries;
        int64_t version = 0;
        int64_t max_reached_at = 0;
        int64_t max_reach_seq = 0;
    };

    static size_t CountQualified(const Container& entries, int64_t min_score);

    std::unordered_map<std::string, Board> boards_;
};

}  // namespace game::core
