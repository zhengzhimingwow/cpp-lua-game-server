#pragma once

#include "db/tables.gen.h"

namespace game::db {

using UserStore = TableStore<generated::DUser>;
using WalletStore = TableStore<generated::DUserWallet>;

// 角色和钱包共用一个队列名额。即使分片容量为 1，也只会同时提交或同时回滚。
[[nodiscard]] inline SubmitStatus CreatePlayer(DBProxy& db, const generated::DUser& user,
                                                const generated::DUserWallet& wallet, DBCallback done) {
    if (user.user_id <= 0 || user.user_id != wallet.user_id) return SubmitStatus::kInvalidArgument;
    std::vector<SqlStatement> inserts;
    inserts.push_back(UserStore::Insert(user));
    inserts.push_back(WalletStore::Insert(wallet));
    return db.AsyncInsertRows(user.user_id, std::move(inserts), std::move(done));
}

}  // namespace game::db
