-- 会话和角色归属由业务层校验。多表存盘交给共用模块。
local autosave = require("common.autosave")
local async = require("common.async")
local PlayerBase = require("gamesvr.player_base")
local PlayerWallet = require("gamesvr.player_wallet")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerArsenal = require("gamesvr.player_arsenal")
local cfg = require("config.brawl_cfg")
local M = {}

local function initial_combat_power(fighter, arsenal)
    local weapon_cnt = #arsenal
    return fighter.base_hp_max + (fighter.base_str + fighter.base_agi + fighter.base_spd) * 12 + weapon_cnt * 40
end

-- species_id 可选，默认 3（社畜狸花猫）。
function M.create(server_id, account, name, species_id, timeout_ms)
    local sid = species_id or 3
    if not cfg.SPECIES[sid] then return false, "invalid_species", 0 end
    local now = cpp.now_sec()
    local wallet = PlayerWallet.new_row(now)
    local fighter = PlayerFighter.new_row(sid, now)
    local arsenal = PlayerArsenal.new_init_rows(now)
    local base = PlayerBase.new_row(server_id, account, name, now, sid, initial_combat_power(fighter, arsenal))
    local ok, id, errno = async.await(function(done)
        return cpp.db_insert_user(base, wallet, fighter, arsenal, done)
    end, timeout_ms)
    if not ok then return false, id or "db_error", errno or 0 end
    return true, id, 0
end

local function bind(user_id, conn_id, wallet, fighter, arsenal)
    local p = {user_id = user_id, conn_id = conn_id}
    local ok, why = PlayerBase.attach(p)
    if not ok then return nil, why end
    ok, why = PlayerWallet.attach(p, wallet)
    if not ok then
        autosave.release(p)
        return nil, why
    end
    ok, why = PlayerFighter.attach(p, fighter)
    if not ok then
        autosave.release(p)
        return nil, why
    end
    ok, why = PlayerArsenal.attach(p, arsenal)
    if not ok then
        autosave.release(p)
        return nil, why
    end
    return p
end

-- 正常返回、异常、超时、断线关闭协程都要归还本次登录的占位。
local loading_guard = {
    __close = function(guard)
        local uid, sess = guard.uid, guard.sess
        if G.State.loading[uid] == sess then G.State.loading[uid] = nil end
        if sess.loading == uid then sess.loading = nil end
    end,
}

-- 连接由调度器绑定，调用方只传已校验归属的 UID。
function M.load(user_id, timeout_ms)
    local state = G.State
    local sess, conn_id = async.session()
    if state.stopping then return false, "stopping" end
    if not sess then return false, "no_session" end
    if math.type(user_id) ~= "integer" or user_id <= 0 then
        return false, "invalid_argument"
    end
    if sess.user_id or sess.loading or state.players[user_id] or state.loading[user_id] then
        return false, "player_busy"
    end
    if not cpp.db_enabled then return false, "db_disabled" end
    if not PlayerBase.exists(user_id) then return false, "not_found" end
    local guard <close> = setmetatable({uid = user_id, sess = sess}, loading_guard)
    sess.loading, state.loading[user_id] = user_id, sess

    local ok, wallet, errno = async.await(function(done)
        return PlayerWallet.load(user_id, done)
    end, timeout_ms)
    if not ok then return false, wallet or "db_error", errno or 0 end
    if not wallet then return false, "wallet_missing", 0 end

    local ok_f, fighter, errno_f = async.await(function(done)
        return PlayerFighter.load(user_id, done)
    end, timeout_ms)
    if not ok_f then return false, fighter or "db_error", errno_f or 0 end
    if not fighter then return false, "fighter_missing", 0 end

    local ok_a, arsenal, errno_a = async.await(function(done)
        return PlayerArsenal.load(user_id, done)
    end, timeout_ms)
    if not ok_a then return false, arsenal or "db_error", errno_a or 0 end

    if state.loading[user_id] ~= sess or state.sessions[conn_id] ~= sess then
        return false, "no_session"
    end
    local p, why = bind(user_id, conn_id, wallet, fighter, arsenal)
    if not p then return false, why == "record_busy" and "player_busy" or why, 0 end
    state.players[user_id] = p
    sess.user_id = user_id
    return true, user_id, 0
end

function M.flush(user_id)
    return autosave.flush_owner(G.State.players[user_id])
end

function M.logout(conn_id)
    local sess = G.State.sessions[conn_id]
    if not sess then return end
    async.cancel_session(sess)
    local p = G.State.players[sess.user_id]
    if not p or p.conn_id ~= conn_id then return end
    p.conn_id, sess.user_id = nil, nil
    autosave.release(p, function()
        if G.State.players[p.user_id] == p then G.State.players[p.user_id] = nil end
    end)
end

return M
