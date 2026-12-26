-- GameSvr 内部事件。参数中的 now 为本次业务结算的秒级时间戳。
---@enum GameEvent
local GameEvent = {
    PLAYER_LOGIN = "player.login",             -- uid, is_new, now
    ITEMS_CHANGED = "player.items_changed",    -- uid, ItemReason, changes[{item_id, before, after}], counter_id
    BEHAVIOR_CHANGED = "player.behavior_changed", -- uid, BehaviorType, changes[{rule_id, before, after, period_id, crossed}]
    PLAYER_LOGOUT = "player.logout",           -- uid, conn_id, reason, now
    LEVEL_CHANGE = "player.level_change",      -- uid, level_before, level, now
    NAME_CHANGED = "player.name_changed",      -- uid, old_name, new_name, now
    UPGRADE_CHOSEN = "player.upgrade_chosen",  -- uid, chosen_id, now
    PVE_SETTLED = "battle.pve_settled",        -- uid, stage_id, replay_id, won, first_clear, now
    PVP_SETTLED = "battle.pvp_settled",        -- uid, target_uid (机器人为 0), replay_id, won, is_revenge, now
}
return require("common.enum").readonly("GameEvent", GameEvent)
