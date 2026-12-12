-- 启服和创角共用常驻基础行。在线时只为这份数据分配存盘句柄。
local autosave = require("common.autosave")
local M = {}

G.State.player_base = G.State.player_base or {}
G.State.account_index = G.State.account_index or {}
local bases = G.State.player_base
local account_index = G.State.account_index

local function account_key(server_id, account)
    return tostring(server_id) .. "\0" .. account
end

function M.new_row(server_id, account, name, now, species_id, combat_power)
    return {
        server_id = server_id,
        account = account,
        name = name,
        species_id = species_id or 3,
        level = 1,
        exp = 0,
        combat_power = combat_power or 0,
        power_ver = combat_power and combat_power > 0 and 1 or 0,
        create_time = now,
        updated_at = now,
    }
end

function M.register(row)
    assert(not bases[row.user_id], "duplicate resident user")
    bases[row.user_id] = row
    if row.server_id and row.account then
        account_index[account_key(row.server_id, row.account)] = row.user_id
    end
end

function M.find_by_account(server_id, account)
    return account_index[account_key(server_id, account)]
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
