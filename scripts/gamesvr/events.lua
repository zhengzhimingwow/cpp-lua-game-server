-- GameSvr 内部事件。参数中的 now 为本次业务结算的秒级时间戳。
return {
    PLAYER_LOGIN = "player.login",             -- uid, is_new, now
    PLAYER_LOGOUT = "player.logout",           -- uid, conn_id, reason, now
    LEVEL_CHANGE = "player.level_change",      -- uid, level_before, level, now
    UPGRADE_CHOSEN = "player.upgrade_chosen",  -- uid, chosen_id, now
    PVE_SETTLED = "battle.pve_settled",        -- uid, stage_id, replay_id, won, first_clear, now
    PVP_SETTLED = "battle.pvp_settled",        -- uid, target_uid (机器人为 0), replay_id, won, is_revenge, now
}
