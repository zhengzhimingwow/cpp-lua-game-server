-- 启服和创角共用常驻基础行。在线时只为这份数据分配存盘句柄。
local autosave = require("common.autosave")
local M = {}

G.State.player_base = G.State.player_base or {}
local bases = G.State.player_base

function M.new_row(server_id, account, name, now)
    return {
        server_id = server_id, account = account, name = name,
        level = 1, create_time = now, updated_at = now,
    }
end

function M.register(row)
    assert(not bases[row.user_id], "duplicate resident user")
    bases[row.user_id] = row
end

function M.exists(user_id)
    return bases[user_id] ~= nil
end

function M.get(user_id, field)
    local row = bases[user_id]
    if not row then return nil, "not_found" end
    return row[field]
end

function M.attach(p)
    local row = bases[p.user_id]
    if not row then return false, "not_found" end
    local record, why = autosave.track("d_user", row, p)
    if not record then return false, why end
    p.base_record = record
    return true
end

function M.update(user_id, changes)
    local p = G.State.players[user_id]
    if not p or not p.conn_id then return false, "offline" end
    return autosave.update(p.base_record, changes)
end

return M
