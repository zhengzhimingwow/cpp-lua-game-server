local handler = require("gamesvr.handler")
local auth = require("gamesvr.auth")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local autosave = require("common.autosave")
local E = cpp.ErrorCode

-- 1. 真实 C++ OpenSSL 密码哈希、令牌生成与常量时间比对验证
do
    local salt1, hash1 = cpp.auth_hash_password("P@ssw0rd123")
    local salt2, hash2 = cpp.auth_hash_password("P@ssw0rd123")
    assert(#salt1 == 32 and #hash1 == 64)
    assert(#salt2 == 32 and #hash2 == 64)
    assert(salt1 ~= salt2 and hash1 ~= hash2, "same password must use unique random salt")
    assert(cpp.auth_verify_password("P@ssw0rd123", salt1, hash1))
    assert(cpp.auth_verify_password("P@ssw0rd123", salt2, hash2))
    assert(not cpp.auth_verify_password("wrong_pass", salt1, hash1))
    assert(not cpp.auth_verify_password("P@ssw0rd123", salt2, hash1))
    assert(not cpp.auth_verify_password("P@ssw0rd123", "bad", hash1))

    local tok1, tok_hash1 = cpp.auth_new_token()
    local tok2, tok_hash2 = cpp.auth_new_token()
    assert(#tok1 == 64 and #tok_hash1 == 64 and tok1 ~= tok2 and tok_hash1 ~= tok_hash2)
    assert(cpp.auth_hash_token(tok1) == tok_hash1)
    assert(cpp.auth_const_eq(tok_hash1, cpp.auth_hash_token(tok1)))
    assert(not cpp.auth_const_eq(tok_hash1, tok_hash2))
    assert(not cpp.auth_const_eq("abc", "abcd"))
end

-- 2. 内存桩环境（保留真实 C++ crypto 导出 + 可控时钟/定时器/异步存盘队列）
local fake_now = 1766000000
local fake_ms = 1000
local next_uid = 10000
local next_timer = 1
local timers = {}
local sent_packets = {}
local closed_conns = {}
local save_callbacks = {}
local mem_accounts = {}
local mem_users = {}
local mem_fighters = {}
local mem_arsenals = {}

cpp.now_sec = function() return fake_now end
cpp.now_ms = function() return fake_now * 1000 end
cpp.steady_ms = function() return fake_ms end
cpp.add_timer_once = function(ms, fn)
    local id = next_timer
    next_timer = next_timer + 1
    timers[id] = { at = fake_ms + ms, fn = fn }
    return id
end
cpp.cancel_timer = function(id) timers[id] = nil end
local function advance_ms(delta)
    fake_ms = fake_ms + delta
    local due = {}
    for id, t in pairs(timers) do
        if t.at <= fake_ms then
            due[#due + 1] = { id = id, fn = t.fn }
        end
    end
    for _, item in ipairs(due) do
        if timers[item.id] then
            timers[item.id] = nil
            item.fn()
        end
    end
end
local function drain_saves()
    local batch = save_callbacks
    save_callbacks = {}
    for _, cb in ipairs(batch) do cb(true, 1, 0) end
end
local function last_pkt(conn_id)
    for i = #sent_packets, 1, -1 do
        if not conn_id or sent_packets[i].conn_id == conn_id then
            return sent_packets[i]
        end
    end
    return nil
end

cpp.send_proto = function(conn_id, name, fields)
    sent_packets[#sent_packets + 1] = { conn_id = conn_id, name = name, data = fields }
    return true
end
cpp.close = function(conn_id, reason)
    closed_conns[#closed_conns + 1] = { conn_id = conn_id, reason = reason }
end
cpp.prepare_ids = function() return true end
cpp.next_id = function() next_uid = next_uid + 1; return next_uid end
cpp.db_auth_load = function(account, cb)
    cb(true, mem_accounts[account], 0)
    return true
end
cpp.db_auth_create = function(row, cb)
    if mem_accounts[row.account] then
        cb(false, 0, 1062)
        return true
    end
    mem_accounts[row.account] = {
        account = row.account,
        password_salt = row.password_salt,
        password_hash = row.password_hash,
        token_hash = row.token_hash,
        token_expire_at = row.token_expire_at,
        status = 0,
        last_login_at = row.now,
        created_at = row.now,
    }
    cb(true, 1, 0)
    return true
end
cpp.db_auth_update_token = function(account, token_hash, expire_at, last_login, cb)
    local row = mem_accounts[account]
    if not row then cb(true, 0, 0); return true end
    row.token_hash = token_hash
    row.token_expire_at = expire_at
    if last_login > 0 then row.last_login_at = last_login end
    cb(true, 1, 0)
    return true
end
cpp.db_auth_update_password = function(account, salt, hash, token_hash, expire_at, cb)
    local row = mem_accounts[account]
    if not row then cb(true, 0, 0); return true end
    row.password_salt = salt
    row.password_hash = hash
    row.token_hash = token_hash
    row.token_expire_at = expire_at
    cb(true, 1, 0)
    return true
end
cpp.db_insert_user = function(base, fighter, arsenal, cb)
    local uid = next_uid
    next_uid = next_uid + 1
    base.user_id = uid
    fighter.user_id = uid
    mem_users[uid] = base
    mem_fighters[uid] = fighter
    mem_arsenals[uid] = arsenal
    PlayerBase.register(base)
    cb(true, uid, 0)
    return true
end
cpp.db_load_record = function(tbl, key, cb)
    assert(tbl == "d_user_fighter")
    local src = mem_fighters[key.user_id]
    local copy = {}
    for k, v in pairs(src) do copy[k] = v end
    cb(true, copy, 0)
    return true
end
cpp.db_save_record = function(tbl, key, fields, cb)
    if tbl == "d_user_fighter" and mem_fighters[key.user_id] then
        for k, v in pairs(fields) do mem_fighters[key.user_id][k] = v end
    elseif tbl == "d_user" and mem_users[key.user_id] then
        for k, v in pairs(fields) do mem_users[key.user_id][k] = v end
    end
    save_callbacks[#save_callbacks + 1] = cb
    return true
end
cpp.db_load_arsenal = function(uid, cb) cb(true, mem_arsenals[uid] or {}, 0); return true end
cpp.db_load_items = function(_, cb) cb(true, {}, 0); return true end
cpp.db_load_counters = function(_, cb) cb(true, {}, 0); return true end
cpp.db_load_behaviors = function(_, cb) cb(true, {}, 0); return true end
cpp.db_load_quests = function(_, cb) cb(true, {}, 0); return true end
cpp.db_mail_load = function(_, _, _, cb) cb(true, {}, 0); return true end
cpp.db_upsert_defense_snapshot = function(_, cb) cb(true, 1, 0); return true end
cpp.db_rank_upsert_entry = function(_, cb) cb(true, 1, 0); return true end
cpp.db_rank_insert_pvp_win = function(_, cb) cb(true, 1, 0); return true end

-- 3. 禁用 DB 与参数合法性校验
OnConnect(1, "127.0.0.1:50001")
local sess1 = assert(G.State.sessions[1])

cpp.db_enabled = false
assert(handler.C2S_Register(sess1, { server_id = 1, account = "alice", password = "password1", name = "爱丽丝" }, 1) == E.ERROR_DB_DISABLED)
assert(handler.C2S_Login(sess1, { server_id = 1, account = "alice", password = "password1" }, 1) == E.ERROR_DB_DISABLED)
assert(handler.C2S_Logout(sess1, { revoke_token = true }, 1) == E.ERROR_NOT_LOGGED_IN)

cpp.db_enabled = true
assert(handler.C2S_Register(sess1, { server_id = 0, account = "alice", password = "password1", name = "爱丽丝" }, 1) == E.ERROR_INVALID_ARGUMENT)
assert(handler.C2S_Register(sess1, { server_id = 1, account = "ab", password = "password1", name = "爱丽丝" }, 1) == E.ERROR_INVALID_ACCOUNT)
assert(handler.C2S_Register(sess1, { server_id = 1, account = "bad-name", password = "password1", name = "爱丽丝" }, 1) == E.ERROR_INVALID_ACCOUNT)
assert(handler.C2S_Register(sess1, { server_id = 1, account = "alice", password = "12345", name = "爱丽丝" }, 1) == E.ERROR_INVALID_PASSWORD)
assert(handler.C2S_Register(sess1, { server_id = 1, account = "alice", password = "password1", name = "" }, 1) == E.ERROR_INVALID_NAME)

-- 4. 正常注册与重复注册拦截
assert(handler.C2S_Register(sess1, { server_id = 1, account = "alice", password = "password1", name = "爱丽丝" }, 1) == E.ERROR_OK)
local reg_pkt = last_pkt(1)
assert(reg_pkt and reg_pkt.name == "S2C_Register" and reg_pkt.data.is_new_user == true)
assert(#reg_pkt.data.session_token == 64 and reg_pkt.data.account == "alice")
assert(reg_pkt.data.token_expire_at == fake_now + 7 * 86400)
local token1 = reg_pkt.data.session_token
local uid_alice = sess1.user_id
assert(uid_alice and mem_accounts["alice"].password_hash ~= "password1")
assert(mem_accounts["alice"].token_hash == cpp.auth_hash_token(token1))

-- 同账号重复注册 -> ERROR_ACCOUNT_EXISTS
OnConnect(2, "127.0.0.1:50002")
local sess2 = assert(G.State.sessions[2])
assert(handler.C2S_Register(sess2, { server_id = 1, account = "alice", password = "password2", name = "冒牌" }, 2) == E.ERROR_OK)
local dup_pkt = last_pkt(2)
assert(dup_pkt and dup_pkt.name == "S2C_Error" and dup_pkt.data.code == E.ERROR_ACCOUNT_EXISTS)

-- 5. 错误密码不踢在线连接 + 5次失败触发限频锁定 + 30秒后自动解除
for i = 1, 5 do
    assert(handler.C2S_Login(sess2, { server_id = 1, account = "alice", password = "wrongpass" }, 2) == E.ERROR_OK)
    local ep = last_pkt(2)
    assert(ep and ep.name == "S2C_Error" and ep.data.code == E.ERROR_INVALID_CREDENTIALS)
end
-- 在线连接 conn 1 丝毫不受错误密码尝试影响
assert(G.State.players[uid_alice] and G.State.players[uid_alice].conn_id == 1 and #closed_conns == 0)

-- 第 6 次被立即限频拦截（连 DB 都不碰）
assert(handler.C2S_Login(sess2, { server_id = 1, account = "alice", password = "password1" }, 2) == E.ERROR_AUTH_RATE_LIMITED)

-- 热更 gamesvr.auth 必须保留限频状态！
assert(G.reload("gamesvr.auth"))
assert(handler.C2S_Login(sess2, { server_id = 1, account = "alice", password = "password1" }, 2) == E.ERROR_AUTH_RATE_LIMITED)

-- 推进 30 秒，限频解锁
fake_now = fake_now + 30

-- 6. 账号封禁拦截
mem_accounts["alice"].status = 1
assert(handler.C2S_Login(sess2, { server_id = 1, account = "alice", password = "password1" }, 2) == E.ERROR_OK)
assert(last_pkt(2).name == "S2C_Error" and last_pkt(2).data.code == E.ERROR_ACCOUNT_BANNED)
assert(handler.C2S_TokenLogin(sess2, { server_id = 1, account = "alice", session_token = token1 }, 2) == E.ERROR_OK)
assert(last_pkt(2).name == "S2C_Error" and last_pkt(2).data.code == E.ERROR_ACCOUNT_BANNED)
mem_accounts["alice"].status = 0

-- 7. 同账号异地顶号互踢：旧连接存在未刷盘脏数据时，先发 S2C_Kicked 并等待落盘，新连接读到最新脏数据！
PlayerFighter.update(uid_alice, { pve_max_cleared = 3 })
assert(#save_callbacks == 0) -- 仍在 autosave 周期缓冲中，尚未落盘

assert(handler.C2S_Login(sess2, { server_id = 1, account = "alice", password = "password1" }, 2) == E.ERROR_OK)
-- 旧连接 1 应已收到 S2C_Kicked 且触发 close，脏记录已入队，新连接 2 正在等待旧角色落盘释放
local kick_pkt = last_pkt(1)
assert(kick_pkt and kick_pkt.name == "S2C_Kicked" and kick_pkt.data.reason == 1)
assert(#closed_conns == 1 and closed_conns[1].conn_id == 1 and closed_conns[1].reason == "duplicate_login")
assert(#save_callbacks >= 1)
assert(sess2.user_id == nil, "new conn must wait until old player autosave completes")

-- 模拟旧连接关闭回调，同时完成异步存盘并推进 25ms 定时器
OnClose(1, "duplicate_login")
drain_saves()
advance_ms(25)

local login2_pkt = last_pkt(2)
assert(login2_pkt and login2_pkt.name == "S2C_Login" and login2_pkt.data.is_new_user == false)
assert(sess2.user_id == uid_alice)
assert(login2_pkt.data.profile.pve_max_cleared == 3, "dirty state must survive duplicate-login kick")
local token2 = login2_pkt.data.session_token
assert(#token2 == 64 and token2 ~= token1)

-- 8. Token 自动免密重连 + 单次轮换防重放 + 过期拒绝
OnConnect(3, "127.0.0.1:50003")
local sess3 = assert(G.State.sessions[3])
-- 旧令牌 token1 已被轮换作废
assert(handler.C2S_TokenLogin(sess3, { server_id = 1, account = "alice", session_token = token1 }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Error" and last_pkt(3).data.code == E.ERROR_TOKEN_EXPIRED)

-- 使用新令牌 token2 免密重连（也会安全顶掉 conn 2 并轮换出 token3）
assert(handler.C2S_TokenLogin(sess3, { server_id = 1, account = "alice", session_token = token2 }, 3) == E.ERROR_OK)
assert(last_pkt(2).name == "S2C_Kicked" and last_pkt(2).data.reason == 1)
OnClose(2, "duplicate_login")
drain_saves()
advance_ms(25)
local tok_login_pkt = last_pkt(3)
assert(tok_login_pkt and tok_login_pkt.name == "S2C_TokenLogin" and sess3.user_id == uid_alice)
local token3 = tok_login_pkt.data.session_token
assert(#token3 == 64 and token3 ~= token2)

-- 9. 安全退出（revoke_token=true 作废令牌）且不断开 WebSocket，同连接立刻切换注册新账号 bob！
assert(handler.C2S_Logout(sess3, { revoke_token = true }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Logout")
assert(sess3.user_id == nil and not sess3.closing)
assert(mem_accounts["alice"].token_hash == "" and mem_accounts["alice"].token_expire_at == 0)
drain_saves()

-- 退出后原连接未登录，业务接口被拒且旧 token3 失效
assert(handler.C2S_FighterInfo(sess3) == E.ERROR_NOT_LOGGED_IN)
assert(handler.C2S_TokenLogin(sess3, { server_id = 1, account = "alice", session_token = token3 }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Error" and last_pkt(3).data.code == E.ERROR_TOKEN_EXPIRED)

-- 同连接直接切号注册 bob
assert(handler.C2S_Register(sess3, { server_id = 1, account = "bob_01", password = "bobpassword", name = "大象鲍勃" }, 3) == E.ERROR_OK)
local bob_pkt = last_pkt(3)
assert(bob_pkt and bob_pkt.name == "S2C_Register" and bob_pkt.data.account == "bob_01" and sess3.user_id ~= uid_alice)

-- 验证 token 过期校验
local bob_tok = bob_pkt.data.session_token
assert(handler.C2S_Logout(sess3, { revoke_token = false }, 3) == "S2C_Logout")
drain_saves()
fake_now = fake_now + 7 * 86400 + 1
assert(handler.C2S_TokenLogin(sess3, { server_id = 1, account = "bob_01", session_token = bob_tok }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Error" and last_pkt(3).data.code == E.ERROR_TOKEN_EXPIRED)

-- 10. 历史旧角色认领：d_user 已有角色但无 d_account，注册同名账号直接认领原角色且不重置等级
local legacy_uid = 88888
local legacy_base = {
    user_id = legacy_uid, server_id = 1, account = "legacy_01", name = "老玩家团团",
    species_id = 7, level = 5, exp = 20, combat_power = 666, power_ver = 1,
    create_time = fake_now - 999, updated_at = fake_now - 999,
}
mem_users[legacy_uid] = legacy_base
mem_fighters[legacy_uid] = {
    user_id = legacy_uid, stamina = 80, stamina_updated_at = fake_now,
    pve_max_cleared = 4, base_hp_max = 180, base_str = 18, base_agi = 16, base_spd = 15,
    pending_pick_cnt = 0, pick_opt_1 = 0, pick_opt_2 = 0, pick_opt_3 = 0,
    updated_at = fake_now - 999,
}
mem_arsenals[legacy_uid] = { { entry_id = 1001, entry_type = 1, obtained_at = fake_now - 999 } }
PlayerBase.register(legacy_base)

assert(handler.C2S_Register(sess3, { server_id = 1, account = "legacy_01", password = "newpassword", name = "" }, 3) == E.ERROR_OK)
local claim_pkt = last_pkt(3)
assert(claim_pkt and claim_pkt.name == "S2C_Register" and claim_pkt.data.is_new_user == false)
assert(claim_pkt.data.profile.user_id == legacy_uid and claim_pkt.data.profile.level == 5 and claim_pkt.data.profile.pve_max_cleared == 4)

-- 11. 修改密码：错旧密码拦截 + 成功改密轮换盐值哈希与会话令牌 + 新密码可登旧密码失效
local old_claim_tok = claim_pkt.data.session_token
assert(handler.C2S_ChangePassword(sess3, { old_password = "newpassword", new_password = "123" }, 3) == E.ERROR_INVALID_PASSWORD)
assert(handler.C2S_ChangePassword(sess3, { old_password = "wrong_old_pw", new_password = "updated_pw_99" }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Error" and last_pkt(3).data.code == E.ERROR_WRONG_OLD_PASSWORD)

assert(handler.C2S_ChangePassword(sess3, { old_password = "newpassword", new_password = "updated_pw_99" }, 3) == E.ERROR_OK)
local chg_pkt = last_pkt(3)
assert(chg_pkt and chg_pkt.name == "S2C_ChangePassword" and #chg_pkt.data.session_token == 64 and chg_pkt.data.session_token ~= old_claim_tok)
local rotated_tok = chg_pkt.data.session_token

assert(handler.C2S_Logout(sess3, { revoke_token = false }, 3) == "S2C_Logout")
drain_saves()
assert(handler.C2S_TokenLogin(sess3, { server_id = 1, account = "legacy_01", session_token = old_claim_tok }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Error" and last_pkt(3).data.code == E.ERROR_TOKEN_EXPIRED)
assert(handler.C2S_Login(sess3, { server_id = 1, account = "legacy_01", password = "newpassword" }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Error" and last_pkt(3).data.code == E.ERROR_INVALID_CREDENTIALS)
assert(handler.C2S_Login(sess3, { server_id = 1, account = "legacy_01", password = "updated_pw_99" }, 3) == E.ERROR_OK)
assert(last_pkt(3).name == "S2C_Login" and sess3.user_id == legacy_uid)
-- 验证未登录调用改密被拒
assert(handler.C2S_Logout(sess3, { revoke_token = true }, 3) == E.ERROR_OK)
drain_saves()
assert(handler.C2S_ChangePassword(sess3, { old_password = "updated_pw_99", new_password = "another_pw" }, 3) == E.ERROR_NOT_LOGGED_IN)
assert(rotated_tok ~= nil)

-- 清理会话确保优雅停服
OnClose(3, "done")
drain_saves()
auth.on_minute()
