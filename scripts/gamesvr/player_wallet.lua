-- 钱包只在本次登录期间有效，下线后由 autosave 确认最后一次写入。
local autosave = require("common.autosave")
local PlayerModules = require("common.player_modules")
local M = {}

function M.new_row(now)
    return {gold = 0, updated_at = now}
end

function M.on_player_load(p, data, timeout_ms)
    return PlayerModules.load_record(p, data, "d_user_wallet", "wallet_missing", timeout_ms)
end

function M.get(user_id, field)
    local data = PlayerModules.get(user_id, "wallet")
    if not data then return nil, "offline" end
    return data.record.row[field]
end

function M.update(user_id, changes)
    local data = PlayerModules.get(user_id, "wallet")
    if not data then return false, "offline" end
    return autosave.update(data.record, changes)
end

return M
