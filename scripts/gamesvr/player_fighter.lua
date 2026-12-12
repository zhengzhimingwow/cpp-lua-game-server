-- 斗士养成档案只在本次登录期间有效，下线后由 autosave 确认最后一次写入。
local autosave = require("common.autosave")
local cfg = require("config.brawl_cfg")
local M = {}

function M.new_row(species_id, now)
    local sp = assert(cfg.SPECIES[species_id or 3], "invalid species_id")
    return {
        stamina = cfg.CONST.STAMINA_MAX,
        stamina_updated_at = now,
        base_hp_max = sp.init_hp,
        base_str = sp.init_str,
        base_agi = sp.init_agi,
        base_spd = sp.init_spd,
        pve_max_cleared = 0,
        pending_pick_cnt = 0,
        pick_opt_1 = 0,
        pick_opt_2 = 0,
        pick_opt_3 = 0,
        updated_at = now,
    }
end

function M.load(user_id, callback)
    return cpp.db_load_record("d_user_fighter", {user_id = user_id}, callback)
end

function M.attach(p, row)
    if not row then return false, "fighter_missing" end
    if row.user_id ~= p.user_id then return false, "invalid_key" end
    local record, why = autosave.track("d_user_fighter", row, p)
    if not record then return false, why end
    p.fighter_record = record
    return true
end

function M.get(user_id, field)
    local p = G.State.players[user_id]
    if not p or not p.conn_id or not p.fighter_record then return nil, "offline" end
    return p.fighter_record.row[field]
end

function M.row(user_id)
    local p = G.State.players[user_id]
    if not p or not p.conn_id or not p.fighter_record then return nil, "offline" end
    return p.fighter_record.row
end

function M.update(user_id, changes)
    local p = G.State.players[user_id]
    if not p or not p.conn_id or not p.fighter_record then return false, "offline" end
    return autosave.update(p.fighter_record, changes)
end

return M
