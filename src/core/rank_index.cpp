#include "core/rank_index.h"

#include <algorithm>
#include <limits>

namespace game::core {

size_t RankBoardStore::CountQualified(const Container& entries, int64_t min_score) {
    const auto& by_rank = entries.get<ByRank>();
    if (by_rank.empty()) return 0;
    if (min_score <= std::numeric_limits<int64_t>::min()) return by_rank.size();
    // 任意 score >= min_score 的记录均排在 probe 之前；score < min_score 均排在 probe 之后。
    const RankEntryItem probe{
        std::numeric_limits<int64_t>::min(),
        min_score - 1,
        std::numeric_limits<int64_t>::min(),
        std::numeric_limits<int64_t>::min(),
    };
    const auto it = by_rank.lower_bound(probe);
    return it == by_rank.end() ? by_rank.size() : by_rank.rank(it);
}

RankUpsertResult RankBoardStore::Upsert(const std::string& key, int64_t user_id, int64_t score,
                                        int64_t reached_at, int64_t reach_seq,
                                        bool strict_improve) {
    auto& board = boards_[key];
    if (reached_at > board.max_reached_at) board.max_reached_at = reached_at;
    if (reach_seq > board.max_reach_seq) board.max_reach_seq = reach_seq;

    auto& by_uid = board.entries.get<ByUid>();
    const auto it = by_uid.find(user_id);
    if (it != by_uid.end()) {
        if (strict_improve && score <= it->score) {
            return {false, board.version};
        }
        if (it->score == score && it->reached_at == reached_at && it->reach_seq == reach_seq) {
            return {false, board.version};
        }
        const RankEntryItem next{user_id, score, reached_at, reach_seq};
        by_uid.replace(it, next);
    } else {
        by_uid.insert(RankEntryItem{user_id, score, reached_at, reach_seq});
    }
    ++board.version;
    return {true, board.version};
}

std::optional<RankedEntryView> RankBoardStore::Find(const std::string& key, int64_t user_id) const {
    const auto bit = boards_.find(key);
    if (bit == boards_.end()) return std::nullopt;
    const auto& board = bit->second;
    const auto& by_uid = board.entries.get<ByUid>();
    const auto it = by_uid.find(user_id);
    if (it == by_uid.end()) return std::nullopt;
    const auto& by_rank = board.entries.get<ByRank>();
    const auto rit = board.entries.project<ByRank>(it);
    const size_t pos = by_rank.rank(rit);
    return RankedEntryView{
        static_cast<int32_t>(pos + 1),
        it->user_id,
        it->score,
        it->reached_at,
        it->reach_seq,
        board.version,
    };
}

RankPageView RankBoardStore::Page(const std::string& key, int64_t min_score, size_t offset,
                                  size_t limit) const {
    RankPageView out;
    const auto bit = boards_.find(key);
    if (bit == boards_.end()) return out;
    const auto& board = bit->second;
    out.version = board.version;
    out.total_qualified = CountQualified(board.entries, min_score);
    if (offset >= out.total_qualified || limit == 0) return out;

    const auto& by_rank = board.entries.get<ByRank>();
    const size_t count = std::min(limit, out.total_qualified - offset);
    out.entries.reserve(count);
    auto it = by_rank.nth(offset);
    for (size_t i = 0; i < count && it != by_rank.end(); ++i, ++it) {
        out.entries.push_back(RankedEntryView{
            static_cast<int32_t>(offset + i + 1),
            it->user_id,
            it->score,
            it->reached_at,
            it->reach_seq,
            board.version,
        });
    }
    return out;
}

std::vector<RankedEntryView> RankBoardStore::TopBefore(const std::string& key, int64_t min_score,
                                                       size_t limit,
                                                       int64_t max_reached_at_exclusive) const {
    std::vector<RankedEntryView> out;
    if (limit == 0) return out;
    const auto bit = boards_.find(key);
    if (bit == boards_.end()) return out;
    const auto& board = bit->second;
    if (max_reached_at_exclusive <= 0) {
        return Page(key, min_score, 0, limit).entries;
    }

    const auto& by_rank = board.entries.get<ByRank>();
    out.reserve(limit);
    int32_t rank_no = 0;
    for (auto it = by_rank.begin(); it != by_rank.end(); ++it) {
        if (it->score < min_score) break;
        if (it->reached_at >= max_reached_at_exclusive) continue;
        ++rank_no;
        out.push_back(RankedEntryView{
            rank_no,
            it->user_id,
            it->score,
            it->reached_at,
            it->reach_seq,
            board.version,
        });
        if (out.size() >= limit) break;
    }
    return out;
}

RankBoardStats RankBoardStore::Stats(const std::string& key) const {
    const auto bit = boards_.find(key);
    if (bit == boards_.end()) return {};
    const auto& board = bit->second;
    return RankBoardStats{
        board.entries.size(),
        board.version,
        board.max_reached_at,
        board.max_reach_seq,
    };
}

void RankBoardStore::Clear(const std::string& key) {
    boards_.erase(key);
}

void RankBoardStore::ClearAll() {
    boards_.clear();
}

}  // namespace game::core
