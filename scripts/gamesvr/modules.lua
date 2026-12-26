-- GameSvr 模块清单。依赖表示初始化顺序，运行期间的相互调用不形成启动依赖。
-- 保护跨模块调用（包括协程恢复后的调用）。运行时双向调用只校验接口，不引入启动依赖环。
local PlayerModule = require("config.enums").PlayerModule
local function exports(...)
    local names = {...}
    return function(mod)
        for _, name in ipairs(names) do
            assert(type(rawget(mod, name)) == "function", "missing required function " .. name)
        end
        return true
    end
end

local function valid_config(mod)
    for _, name in ipairs({"CONST", "FALLBACK_BOOSTS", "SPECIES", "LEVEL_EXP", "WEAPONS", "SKILLS", "PVE_STAGES",
                           "ITEMS", "REWARDS", "SHOW_ZERO", "ENUMS", "ItemID", "BehaviorType", "CounterID",
                           "RankBoardID", "COUNTERS", "BEHAVIOR_TYPES", "BEHAVIOR_RULES",
                           "SERVER_CONFIG", "RANK_TIERS", "RANK_BOARDS", "RANK_PERIODS",
                           "QUESTS", "QUEST_LIST"}) do
        assert(type(rawget(mod, name)) == "table", "missing configuration " .. name)
    end
    return type(rawget(mod, "reload")) == "function"
end

-- 快照只由事件驱动。遗漏任一订阅都会让离线对手继续使用旧数据。
local EVENT = require("gamesvr.events")
local pvp_exports = exports("register_snapshot", "target_list", "pvp_challenge",
    "battle_record_list", "get_battle_replay")
local function valid_pvp(mod)
    pvp_exports(mod)
    for _, name in ipairs({EVENT.PLAYER_LOGIN, EVENT.LEVEL_CHANGE, EVENT.UPGRADE_CHOSEN}) do
        assert(mod.events and mod.events[name], "missing defense snapshot listener " .. name)
    end
    return true
end

local behavior_exports = exports("on_player_load", "get", "list", "record")
local function valid_behavior(mod)
    behavior_exports(mod)
    for _, name in ipairs({EVENT.PLAYER_LOGIN, EVENT.LEVEL_CHANGE, EVENT.UPGRADE_CHOSEN,
                           EVENT.PVE_SETTLED, EVENT.PVP_SETTLED, EVENT.ITEMS_CHANGED}) do
        assert(mod.events and mod.events[name], "missing behavior listener " .. name)
    end
    return true
end

local rank_exports = exports("register_entry", "register_pvp_win", "register_reward",
    "submit_history", "record_pvp_win", "check_due_settlements", "flush_pending",
    "periods", "rank_list")
local function valid_rank(mod)
    rank_exports(mod)
    for _, name in ipairs({EVENT.PLAYER_LOGIN, EVENT.LEVEL_CHANGE, EVENT.UPGRADE_CHOSEN,
                           EVENT.PVE_SETTLED, EVENT.PVP_SETTLED}) do
        assert(mod.events and mod.events[name], "missing rank listener " .. name)
    end
    return true
end

local function valid_handlers(mod)
    for _, name in ipairs({"on_connect", "on_close"}) do
        if type(rawget(mod, name)) ~= "function" then
            cpp.log_error("[Protocol] Missing callback " .. name)
            return false
        end
    end
    for name in pairs(cpp.MessageId) do
        if name:sub(1, 4) == "C2S_" and type(rawget(mod, name)) ~= "function" then
            cpp.log_error("[Protocol] Missing handler " .. name)
            return false
        end
    end
    for name in next, mod do
        if type(name) == "string" and name:sub(1, 4) == "C2S_" and not cpp.MessageId[name] then
            cpp.log_error("[Protocol] Unknown handler " .. name)
            return false
        end
    end
    return true
end

return {
    {name = "config.brawl_cfg", validate = valid_config},
    {name = "common.async", validate = exports("run", "await", "session", "sleep",
        "cancel_session", "shutdown", "pending")},
    {name = "common.autosave", validate = exports("track", "update", "release", "flush",
        "flush_owner", "wait_clean", "sync_baseline", "begin_shutdown", "flush_all")},
    {name = "gamesvr.player_base", player_key = PlayerModule.BASE, deps = {"common.autosave", "config.brawl_cfg"},
        validate = exports("new_row", "register", "find_by_account", "exists", "get", "on_player_load", "update")},
    {name = "gamesvr.player_fighter", player_key = PlayerModule.FIGHTER, deps = {"common.async", "common.autosave", "config.brawl_cfg"},
        validate = exports("new_row", "on_player_load", "row", "get", "update")},
    {name = "gamesvr.player_arsenal", player_key = PlayerModule.ARSENAL, deps = {"common.async", "config.brawl_cfg"},
        validate = exports("new_init_rows", "on_player_load", "get", "has", "add")},
    {name = "gamesvr.player_items", player_key = PlayerModule.ITEMS,
        deps = {"common.async", "common.autosave", "config.brawl_cfg"},
        validate = exports("on_player_load", "get", "list", "check", "can_grant", "grant", "spend", "exchange",
            "reward", "battle", "is_claim_busy", "defer_release", "begin_claim", "end_claim")},
    {name = "gamesvr.player_counters", player_key = PlayerModule.COUNTERS,
        deps = {"gamesvr.player_items", "common.async", "common.autosave", "config.brawl_cfg"},
        validate = exports("on_player_load", "on_player_day", "get", "list", "check", "use")},
    {name = "gamesvr.player_behavior", player_key = PlayerModule.BEHAVIOR,
        deps = {"common.async", "common.autosave", "config.brawl_cfg"},
        validate = valid_behavior},
    {name = "gamesvr.quest", player_key = PlayerModule.QUEST,
        deps = {"common.async", "common.autosave", "config.brawl_cfg",
            "gamesvr.player_base", "gamesvr.player_fighter", "gamesvr.player_items", "gamesvr.player_behavior"},
        validate = exports("on_player_load", "list", "claim", "claim_all")},
    {name = "gamesvr.mail", player_key = PlayerModule.MAIL,
        deps = {"common.async", "config.brawl_cfg", "gamesvr.player_base", "gamesvr.player_items"},
        validate = exports("on_player_load", "on_player_login", "send_batch", "send_one", "send_rank_rewards",
            "refresh_online", "list", "read", "claim", "claim_all", "delete")},
    {name = "gamesvr.player", validate = exports("create", "load", "get", "flush", "logout", "on_day"), deps = {
        "gamesvr.player_base", "gamesvr.player_fighter", "gamesvr.player_arsenal", "gamesvr.player_items",
        "gamesvr.player_counters", "gamesvr.player_behavior", "gamesvr.quest", "gamesvr.mail",
    }},
    {name = "gamesvr.brawl_engine", deps = {"config.brawl_cfg"},
        validate = exports("new_rng", "calc_stats", "roll_upgrade_options", "roll_stat_growth", "simulate")},
    {name = "gamesvr.brawl", player_key = PlayerModule.BRAWL, deps = {"gamesvr.player", "gamesvr.brawl_engine"},
        validate = exports("build_profile", "fighter_info", "pve_challenge", "choose_upgrade",
            "sync_stamina", "make_rng_seed", "settle_battle_exp", "history_ids", "on_second")},
    {name = "gamesvr.auth", deps = {"common.async", "gamesvr.player", "gamesvr.player_base",
            "gamesvr.player_items", "gamesvr.brawl"},
        validate = exports("register", "login", "token_login", "logout")},
    {name = "gamesvr.pvp", player_key = PlayerModule.PVP,
        deps = {"gamesvr.player_base", "gamesvr.player_fighter", "gamesvr.player_arsenal", "gamesvr.brawl_engine",
            "gamesvr.player_items", "gamesvr.player_counters"},
        validate = valid_pvp},
    {name = "gamesvr.rank", player_key = PlayerModule.RANK,
        deps = {"common.async", "config.brawl_cfg", "gamesvr.player_base", "gamesvr.player_fighter", "gamesvr.mail"},
        validate = valid_rank},
    {name = "gamesvr.handler", deps = {"gamesvr.auth", "gamesvr.brawl", "gamesvr.pvp", "gamesvr.rank",
            "gamesvr.quest", "gamesvr.mail"},
        validate = valid_handlers},
    {name = "gamesvr.monitor", deps = {"gamesvr.player"},
        validate = exports("on_start", "snapshot", "dump", "on_minute", "on_shutdown")},
}
