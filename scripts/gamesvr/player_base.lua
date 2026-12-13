-- 启服和创角共用常驻基础行。在线时只为这份数据分配存盘句柄。
local PlayerModule = require("config.enums").PlayerModule
local cfg = require("config.brawl_cfg")
local autosave = require("common.autosave")
local PlayerModules = require("common.player_modules")
local M = {}

G.State.residents = G.State.residents or {}
G.State.account_index = G.State.account_index or {}
local residents = G.State.residents
local account_index = G.State.account_index

local function account_key(server_id, account)
    return tostring(server_id) .. "\0" .. account
end

function M.new_row(server_id, account, name, now, combat_power)
    return {
        server_id = server_id,
        account = account,
        name = name,
        species_id = cfg.CONST.TUANTUAN_ID,
        level = 1,
        exp = 0,
        combat_power = combat_power or 0,
        power_ver = combat_power and combat_power > 0 and 1 or 0,
        create_time = now,
        updated_at = now,
    }
end

function M.register(row)
    assert(not residents[row.user_id], "duplicate resident user")
    residents[row.user_id] = {base = row}
    if row.server_id and row.account then
        account_index[account_key(row.server_id, row.account)] = row.user_id
    end
end

function M.find_by_account(server_id, account)
    return account_index[account_key(server_id, account)]
end

function M.exists(user_id)
    return residents[user_id] ~= nil
end

function M.get(user_id, field)
    local resident = residents[user_id]
    if not resident then return nil, "not_found" end
    return resident.base[field]
end

function M.on_player_load(p, data)
    local record, why = autosave.track("d_user", p.resident.base, p)
    if not record then return false, why end
    data.record = record
    return true
end

function M.update(user_id, changes)
    local data = PlayerModules.get(user_id, PlayerModule.BASE)
    if not data then return false, "offline" end
    return autosave.update(data.record, changes)
end

return M
