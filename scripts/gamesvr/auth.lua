-- ============================================================================
-- 正式账号鉴权、Token 自动免密重连、安全顶号互踢与退出切换模块
-- 职责：
--   1. C2S_Register   (2001/2002): 账号密码注册（支持无缝认领历史角色）并登录
--   2. C2S_Login      (2003/2004): 账号密码登录 + 失败限频 + 令牌轮换 + 顶号存盘
--   3. C2S_TokenLogin (2005/2006): 本地会话令牌免密自动重连 + 令牌轮换
--   4. C2S_Logout     (2007/2008): 可选作废令牌 + 角色存盘解绑（不断开连接，便于切号）
--   5. S2C_Kicked     (2009)     : 同账号异地登录时主动通知旧连接下线
-- ============================================================================

local async = require("common.async")
local Event = require("common.event")
local EVENT = require("gamesvr.events")
local player = require("gamesvr.player")
local PlayerBase = require("gamesvr.player_base")
local PlayerItems = require("gamesvr.player_items")
local brawl = require("gamesvr.brawl")

local M = {}

local TOKEN_TTL_SEC = 7 * 86400
local FAIL_LIMIT = 5
local LOCK_SEC = 30
local FAIL_EXPIRE_SEC = 600
local KICK_WAIT_MS = 5000
local KICK_POLL_MS = 25
local KICK_DUPLICATE_LOGIN = 1
local MYSQL_DUP_ENTRY = 1062

local function auth_state()
    if not G.State.auth then
        G.State.auth = { fail_limits = {}, pending_accounts = {} }
    end
    return G.State.auth
end

function M.on_init()
    auth_state()
end

function M.on_minute()
    local st = auth_state()
    local now = cpp.now_sec()
    for account, entry in pairs(st.fail_limits) do
        if now >= (entry.locked_until or 0) and (now - (entry.updated_at or 0)) >= FAIL_EXPIRE_SEC then
            st.fail_limits[account] = nil
        end
    end
end

local function valid_server_id(sid)
    return math.type(sid) == "integer" and sid > 0 and sid <= 9000000
end

local function valid_account(s)
    return type(s) == "string" and #s >= 3 and #s <= 32 and s:match("^[A-Za-z0-9_]+$") ~= nil
end

local function valid_password(s)
    return type(s) == "string" and #s >= 6 and #s <= 64
end

local function valid_name(s)
    if type(s) ~= "string" or #s == 0 then return false end
    local len = utf8.len(s)
    return len ~= nil and len >= 1 and len <= 64
end

local function valid_token(s)
    return type(s) == "string" and #s == 64 and s:match("^[0-9a-fA-F]+$") ~= nil
end

local function send_error(conn_id, msg_id, code)
    cpp.send_proto(conn_id, "S2C_Error", { request_id = msg_id, code = code })
end

local function is_rate_limited(account, now)
    local st = auth_state()
    local entry = st.fail_limits[account]
    if not entry then return false end
    if entry.locked_until and entry.locked_until > 0 then
        if now < entry.locked_until then
            return true
        end
        st.fail_limits[account] = nil
        return false
    end
    if now - (entry.updated_at or 0) >= FAIL_EXPIRE_SEC then
        st.fail_limits[account] = nil
        return false
    end
    return false
end

local function record_login_failure(account, now)
    local st = auth_state()
    local entry = st.fail_limits[account]
    if not entry or (entry.locked_until and entry.locked_until > 0 and now >= entry.locked_until) or
        (now - (entry.updated_at or 0)) >= FAIL_EXPIRE_SEC then
        entry = { fails = 0, locked_until = 0, updated_at = now }
        st.fail_limits[account] = entry
    end
    entry.fails = entry.fails + 1
    entry.updated_at = now
    if entry.fails >= FAIL_LIMIT then
        entry.locked_until = now + LOCK_SEC
        return true
    end
    return false
end

local function clear_login_failure(account)
    auth_state().fail_limits[account] = nil
end

local auth_guard_mt = {
    __close = function(g)
        local st = auth_state()
        if st.pending_accounts[g.account] == g.conn_id then
            st.pending_accounts[g.account] = nil
        end
        if g.sess.auth_pending == g.account then
            g.sess.auth_pending = nil
        end
    end,
}

local logout_guard_mt = {
    __close = function(g)
        if g.sess.logging_out then
            g.sess.logging_out = nil
        end
    end,
}

local function find_conn_by_session(target_sess)
    for cid, s in pairs(G.State.sessions) do
        if s == target_sess then return cid end
    end
    return nil
end

-- 同账号已在其他连接在线或正在读库时：先发顶号通知、解绑并触发存盘，等待旧角色彻底落盘后再加载。
local function kick_and_wait_release(uid, new_conn_id, new_sess, account)
    local kicked = false
    local old_p = G.State.players[uid]
    if old_p and old_p.conn_id and old_p.conn_id ~= new_conn_id then
        local old_conn = old_p.conn_id
        cpp.send_proto(old_conn, "S2C_Kicked", {
            reason = KICK_DUPLICATE_LOGIN,
            message = "您的账号已在其他设备登录，当前连接已下线",
        })
        player.logout(old_conn, "kicked_duplicate_login")
        cpp.close(old_conn, "duplicate_login")
        kicked = true
        cpp.log_audit(PlayerBase.get(uid, "server_id") or 0, uid, "auth_kicked",
            string.format("account=%s old_conn=%d new_conn=%d", account, old_conn, new_conn_id))
    else
        local loading_sess = G.State.loading[uid]
        if loading_sess and loading_sess ~= new_sess then
            local loading_conn = find_conn_by_session(loading_sess)
            if loading_conn and loading_conn ~= new_conn_id then
                cpp.send_proto(loading_conn, "S2C_Kicked", {
                    reason = KICK_DUPLICATE_LOGIN,
                    message = "您的账号已在其他设备登录，当前连接已下线",
                })
                async.cancel_session(loading_sess)
                cpp.close(loading_conn, "duplicate_login")
                kicked = true
            end
        end
    end

    local deadline = cpp.steady_ms() + KICK_WAIT_MS
    while G.State.players[uid] ~= nil or G.State.loading[uid] ~= nil or PlayerItems.is_claim_busy(uid) do
        if cpp.steady_ms() >= deadline then
            return false, "player_busy", kicked
        end
        if not async.sleep(KICK_POLL_MS) then
            return false, "cancelled", kicked
        end
        if G.State.sessions[new_conn_id] ~= new_sess or new_sess.closing or G.State.stopping then
            return false, "cancelled", kicked
        end
    end

    return true, nil, kicked
end

local function complete_login(conn_id, sess, req_msg_id, reply_name, audit_action,
                              server_id, account, create_name, token, expire_at)
    cpp.prepare_ids(server_id, "battle")
    cpp.prepare_ids(server_id, "record")
    cpp.prepare_ids(server_id, "mail")

    local uid = PlayerBase.find_by_account(server_id, account)
    local is_new = false
    if not uid then
        local ready, why = cpp.prepare_ids(server_id, "user")
        if not ready and why == "pending" then
            if not async.sleep(100) then return end
        end
        local name = valid_name(create_name) and create_name or account
        local ok, created_uid = player.create(server_id, account, name)
        if not ok then
            send_error(conn_id, req_msg_id, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end
        uid = created_uid
        is_new = true
    end

    local ok_wait, wait_why, kicked = kick_and_wait_release(uid, conn_id, sess, account)
    if not ok_wait then
        if wait_why ~= "cancelled" then
            send_error(conn_id, req_msg_id, cpp.ErrorCode.ERROR_PLAYER_BUSY)
        end
        return
    end

    local ok, reason = player.load(uid)
    if not ok then
        local code = reason == "player_busy" and cpp.ErrorCode.ERROR_PLAYER_BUSY
            or cpp.ErrorCode.ERROR_INTERNAL
        send_error(conn_id, req_msg_id, code)
        return
    end

    sess.account = account
    local now = cpp.now_sec()
    local profile = brawl.build_profile(uid, now)
    Event.emit(EVENT.PLAYER_LOGIN, uid, is_new, now)
    cpp.log_audit(server_id, uid, audit_action,
        string.format("account=%s is_new=%s kicked=%s peer=%s",
            account, tostring(is_new), tostring(kicked), tostring(sess.peer or "")))
    cpp.send_proto(conn_id, reply_name, {
        is_new_user = is_new,
        profile = profile,
        session_token = token,
        token_expire_at = expire_at,
        account = account,
    })
end

local function precheck_unauthed(sess, server_id, account)
    if sess.user_id then return cpp.ErrorCode.ERROR_ALREADY_LOGGED_IN end
    if sess.loading or sess.auth_pending or sess.logging_out then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if not cpp.db_enabled then return cpp.ErrorCode.ERROR_DB_DISABLED end
    if not valid_server_id(server_id) then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end
    if not valid_account(account) then return cpp.ErrorCode.ERROR_INVALID_ACCOUNT end
    if auth_state().pending_accounts[account] then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    return nil
end

-- 2001 / 2002：账号密码注册并自动登录（若本区已有历史角色则自动认领绑定）
function M.register(sess, req, conn_id)
    local err = precheck_unauthed(sess, req.server_id, req.account)
    if err then return err end
    if not valid_password(req.password) then return cpp.ErrorCode.ERROR_INVALID_PASSWORD end

    local existing_uid = PlayerBase.find_by_account(req.server_id, req.account)
    if not existing_uid and not valid_name(req.name) then
        return cpp.ErrorCode.ERROR_INVALID_NAME
    end

    local account = req.account
    local server_id = req.server_id
    local password = req.password
    local name = req.name

    local started = async.run(conn_id, function()
        local st = auth_state()
        st.pending_accounts[account] = conn_id
        sess.auth_pending = account
        local _guard <close> = setmetatable({ account = account, conn_id = conn_id, sess = sess }, auth_guard_mt)

        local salt, hash = cpp.auth_hash_password(password)
        local token, token_hash = cpp.auth_new_token()
        if not salt or not hash or not token or not token_hash then
            send_error(conn_id, cpp.MessageId.C2S_Register, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        local now = cpp.now_sec()
        local expire_at = now + TOKEN_TTL_SEC
        local ok, _, errno = async.await(function(done)
            return cpp.db_auth_create({
                account = account,
                password_salt = salt,
                password_hash = hash,
                token_hash = token_hash,
                token_expire_at = expire_at,
                now = now,
            }, done)
        end)
        if not ok then
            local code = errno == MYSQL_DUP_ENTRY and cpp.ErrorCode.ERROR_ACCOUNT_EXISTS
                or cpp.ErrorCode.ERROR_INTERNAL
            send_error(conn_id, cpp.MessageId.C2S_Register, code)
            return
        end

        clear_login_failure(account)
        complete_login(conn_id, sess, cpp.MessageId.C2S_Register, "S2C_Register", "auth_register",
            server_id, account, name, token, expire_at)
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

-- 2003 / 2004：账号密码登录（令牌轮换 + 异地顶号互踢）
function M.login(sess, req, conn_id)
    local err = precheck_unauthed(sess, req.server_id, req.account)
    if err then return err end
    if not valid_password(req.password) then return cpp.ErrorCode.ERROR_INVALID_PASSWORD end
    if is_rate_limited(req.account, cpp.now_sec()) then
        return cpp.ErrorCode.ERROR_AUTH_RATE_LIMITED
    end

    local account = req.account
    local server_id = req.server_id
    local password = req.password
    local name = req.name

    local started = async.run(conn_id, function()
        local st = auth_state()
        st.pending_accounts[account] = conn_id
        sess.auth_pending = account
        local _guard <close> = setmetatable({ account = account, conn_id = conn_id, sess = sess }, auth_guard_mt)

        local ok, row = async.await(function(done)
            return cpp.db_auth_load(account, done)
        end)
        if not ok then
            send_error(conn_id, cpp.MessageId.C2S_Login, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        local now = cpp.now_sec()
        if not row or not cpp.auth_verify_password(password, row.password_salt, row.password_hash) then
            record_login_failure(account, now)
            send_error(conn_id, cpp.MessageId.C2S_Login, cpp.ErrorCode.ERROR_INVALID_CREDENTIALS)
            return
        end

        if row.status ~= 0 then
            send_error(conn_id, cpp.MessageId.C2S_Login, cpp.ErrorCode.ERROR_ACCOUNT_BANNED)
            return
        end

        local token, token_hash = cpp.auth_new_token()
        if not token or not token_hash then
            send_error(conn_id, cpp.MessageId.C2S_Login, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        local expire_at = now + TOKEN_TTL_SEC
        local ok_upd = async.await(function(done)
            return cpp.db_auth_update_token(account, token_hash, expire_at, now, done)
        end)
        if not ok_upd then
            send_error(conn_id, cpp.MessageId.C2S_Login, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        clear_login_failure(account)
        complete_login(conn_id, sess, cpp.MessageId.C2S_Login, "S2C_Login", "auth_login",
            server_id, account, name, token, expire_at)
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

-- 2005 / 2006：使用本地会话令牌免密自动重连（成功即轮换新令牌，防重放与双端互踢死循环）
function M.token_login(sess, req, conn_id)
    local err = precheck_unauthed(sess, req.server_id, req.account)
    if err then return err end
    if not valid_token(req.session_token) then return cpp.ErrorCode.ERROR_TOKEN_EXPIRED end

    local account = req.account
    local server_id = req.server_id
    local submitted_token = req.session_token

    local started = async.run(conn_id, function()
        local st = auth_state()
        st.pending_accounts[account] = conn_id
        sess.auth_pending = account
        local _guard <close> = setmetatable({ account = account, conn_id = conn_id, sess = sess }, auth_guard_mt)

        local ok, row = async.await(function(done)
            return cpp.db_auth_load(account, done)
        end)
        if not ok then
            send_error(conn_id, cpp.MessageId.C2S_TokenLogin, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        local now = cpp.now_sec()
        if not row then
            send_error(conn_id, cpp.MessageId.C2S_TokenLogin, cpp.ErrorCode.ERROR_TOKEN_EXPIRED)
            return
        end
        if row.status ~= 0 then
            send_error(conn_id, cpp.MessageId.C2S_TokenLogin, cpp.ErrorCode.ERROR_ACCOUNT_BANNED)
            return
        end

        local submitted_hash = cpp.auth_hash_token(submitted_token)
        if not submitted_hash or not row.token_hash or #row.token_hash ~= 64 or
            now >= (row.token_expire_at or 0) or
            not cpp.auth_const_eq(submitted_hash, row.token_hash) then
            send_error(conn_id, cpp.MessageId.C2S_TokenLogin, cpp.ErrorCode.ERROR_TOKEN_EXPIRED)
            return
        end

        local next_token, next_token_hash = cpp.auth_new_token()
        if not next_token or not next_token_hash then
            send_error(conn_id, cpp.MessageId.C2S_TokenLogin, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        local expire_at = now + TOKEN_TTL_SEC
        local ok_upd = async.await(function(done)
            return cpp.db_auth_update_token(account, next_token_hash, expire_at, now, done)
        end)
        if not ok_upd then
            send_error(conn_id, cpp.MessageId.C2S_TokenLogin, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        complete_login(conn_id, sess, cpp.MessageId.C2S_TokenLogin, "S2C_TokenLogin", "auth_token_login",
            server_id, account, account, next_token, expire_at)
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

-- 2007 / 2008：安全退出当前角色（存盘解绑但不断开 WebSocket，便于立刻切换账号）
function M.logout(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if sess.loading or sess.logging_out then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local account = sess.account or PlayerBase.get(uid, "account")
    local server_id = PlayerBase.get(uid, "server_id") or 0
    local revoke = req.revoke_token == true

    if revoke and account and cpp.db_enabled then
        local started = async.run(conn_id, function()
            sess.logging_out = true
            local _guard <close> = setmetatable({ sess = sess }, logout_guard_mt)

            local ok = async.await(function(done)
                return cpp.db_auth_update_token(account, "", 0, 0, done)
            end)
            if not ok then
                send_error(conn_id, cpp.MessageId.C2S_Logout, cpp.ErrorCode.ERROR_INTERNAL)
                return
            end
            if G.State.sessions[conn_id] ~= sess or sess.closing or sess.user_id ~= uid then
                return
            end

            cpp.log_audit(server_id, uid, "auth_logout",
                string.format("account=%s revoke=true peer=%s", tostring(account), tostring(sess.peer or "")))
            player.logout(conn_id, "client_logout", true)
            cpp.send_proto(conn_id, "S2C_Logout", { server_time = cpp.now_sec() })
        end)
        return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
    end

    cpp.log_audit(server_id, uid, "auth_logout",
        string.format("account=%s revoke=false peer=%s", tostring(account or ""), tostring(sess.peer or "")))
    player.logout(conn_id, "client_logout", true)
    return "S2C_Logout", { server_time = cpp.now_sec() }
end

-- 2010 / 2011：已登录玩家修改密码（校验原密码，成功后重算盐值哈希并轮换会话令牌）
function M.change_password(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if sess.loading or sess.logging_out or sess.auth_pending then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if not cpp.db_enabled then return cpp.ErrorCode.ERROR_DB_DISABLED end

    local old_password = req.old_password
    local new_password = req.new_password
    if not valid_password(new_password) then return cpp.ErrorCode.ERROR_INVALID_PASSWORD end
    if not valid_password(old_password) then return cpp.ErrorCode.ERROR_WRONG_OLD_PASSWORD end

    local account = sess.account or PlayerBase.get(uid, "account")
    if type(account) ~= "string" or #account == 0 then return cpp.ErrorCode.ERROR_INTERNAL end
    local server_id = PlayerBase.get(uid, "server_id") or 0

    local st = auth_state()
    if st.pending_accounts[account] then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local started = async.run(conn_id, function()
        st.pending_accounts[account] = conn_id
        sess.auth_pending = account
        local _guard <close> = setmetatable({ account = account, conn_id = conn_id, sess = sess }, auth_guard_mt)

        local ok, row = async.await(function(done)
            return cpp.db_auth_load(account, done)
        end)
        if not ok or not row then
            send_error(conn_id, cpp.MessageId.C2S_ChangePassword,
                ok and cpp.ErrorCode.ERROR_WRONG_OLD_PASSWORD or cpp.ErrorCode.ERROR_INTERNAL)
            return
        end
        if row.status ~= 0 then
            send_error(conn_id, cpp.MessageId.C2S_ChangePassword, cpp.ErrorCode.ERROR_ACCOUNT_BANNED)
            return
        end
        if not cpp.auth_verify_password(old_password, row.password_salt, row.password_hash) then
            send_error(conn_id, cpp.MessageId.C2S_ChangePassword, cpp.ErrorCode.ERROR_WRONG_OLD_PASSWORD)
            return
        end

        local salt, hash = cpp.auth_hash_password(new_password)
        local token, token_hash = cpp.auth_new_token()
        if not salt or not hash or not token or not token_hash then
            send_error(conn_id, cpp.MessageId.C2S_ChangePassword, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end

        local now = cpp.now_sec()
        local expire_at = now + TOKEN_TTL_SEC
        local ok_upd = async.await(function(done)
            return cpp.db_auth_update_password(account, salt, hash, token_hash, expire_at, done)
        end)
        if not ok_upd then
            send_error(conn_id, cpp.MessageId.C2S_ChangePassword, cpp.ErrorCode.ERROR_INTERNAL)
            return
        end
        if G.State.sessions[conn_id] ~= sess or sess.closing or sess.user_id ~= uid then
            return
        end

        cpp.log_audit(server_id, uid, "auth_change_password",
            string.format("account=%s peer=%s", account, tostring(sess.peer or "")))
        cpp.send_proto(conn_id, "S2C_ChangePassword", {
            session_token = token,
            token_expire_at = expire_at,
        })
    end)

    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end

return M
