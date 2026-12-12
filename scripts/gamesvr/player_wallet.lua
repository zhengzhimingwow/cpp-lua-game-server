-- 钱包只在本次登录期间有效，下线后由 autosave 确认最后一次写入。
local autosave = require("common.autosave")
local M = {}

function M.new_row(now)
    return {gold = 0, updated_at = now}
end

function M.load(user_id, callback)
    return cpp.db_load_record("d_user_wallet", {user_id = user_id}, callback)
end

function M.attach(p, row)
    if not row then return false, "wallet_missing" end
    if row.user_id ~= p.user_id then return false, "invalid_key" end
    local record, why = autosave.track("d_user_wallet", row, p)
    if not record then return false, why end
    p.wallet_record = record
    return true
end

function M.get(user_id, field)
    local p = G.State.players[user_id]
    if not p or not p.conn_id then return nil, "offline" end
    return p.wallet_record.row[field]
end

function M.update(user_id, changes)
    local p = G.State.players[user_id]
    if not p or not p.conn_id then return false, "offline" end
    return autosave.update(p.wallet_record, changes)
end

return M
