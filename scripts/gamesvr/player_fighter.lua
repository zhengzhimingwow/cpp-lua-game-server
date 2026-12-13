-- 斗士养成档案只在本次登录期间有效，下线后由 autosave 确认最后一次写入。
local PlayerModule = require("config.enums").PlayerModule
local autosave = require("common.autosave")
local cfg = require("config.brawl_cfg")
local PlayerModules = require("common.player_modules")
local M = {}

function M.new_row(now)
    local sp = cfg.SPECIES[cfg.CONST.TUANTUAN_ID]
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

function M.on_player_load(p, data, timeout_ms)
    return PlayerModules.load_record(p, data, "d_user_fighter", "fighter_missing", timeout_ms)
end

function M.get(user_id, field)
    local data = PlayerModules.get(user_id, PlayerModule.FIGHTER)
    if not data then return nil, "offline" end
    return data.record.row[field]
end

function M.row(user_id)
    local data = PlayerModules.get(user_id, PlayerModule.FIGHTER)
    if not data then return nil, "offline" end
    return data.record.row
end

function M.update(user_id, changes)
    local data = PlayerModules.get(user_id, PlayerModule.FIGHTER)
    if not data then return false, "offline" end
    return autosave.update(data.record, changes)
end

return M
