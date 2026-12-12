#pragma once

#include "db/tables.gen.h"

#include <vector>

namespace game::db {

using UserStore = TableStore<generated::DUser>;
using WalletStore = TableStore<generated::DUserWallet>;
using FighterStore = TableStore<generated::DUserFighter>;

inline constexpr SqlTemplate kSelectArsenalSql =
    "SELECT `entry_id`, `entry_type`, `obtained_at` FROM `d_user_arsenal` WHERE `user_id` = ? ORDER BY `entry_id`";
inline constexpr SqlTemplate kInsertArsenalSql =
    "INSERT INTO `d_user_arsenal` (`user_id`, `entry_id`, `entry_type`, `obtained_at`) VALUES (?, ?, ?, ?)";

// 角色、钱包、斗士档案与初始武库在同一个 DBProxy 任务中按序自动提交，任一失败即中止后续写入。
[[nodiscard]] inline SubmitStatus CreatePlayer(DBProxy& db,
                                                const generated::DUser& user,
                                                const generated::DUserWallet& wallet,
                                                const generated::DUserFighter& fighter,
                                                const std::vector<generated::DUserArsenal>& arsenal,
                                                DBCallback done) {
    if (user.user_id <= 0 || user.user_id != wallet.user_id || user.user_id != fighter.user_id) {
        return SubmitStatus::kInvalidArgument;
    }
    std::vector<SqlStatement> inserts;
    inserts.reserve(3 + arsenal.size());
    inserts.push_back(UserStore::Insert(user));
    inserts.push_back(WalletStore::Insert(wallet));
    inserts.push_back(FighterStore::Insert(fighter));
    for (const auto& item : arsenal) {
        if (item.user_id != user.user_id || item.entry_id <= 0 ||
            (item.entry_type != 1 && item.entry_type != 2) || item.obtained_at < 0) {
            return SubmitStatus::kInvalidArgument;
        }
        inserts.push_back({kInsertArsenalSql, {item.user_id, item.entry_id, item.entry_type, item.obtained_at}});
    }
    return db.AsyncInsertRows(user.user_id, std::move(inserts), std::move(done));
}

}  // namespace game::db
