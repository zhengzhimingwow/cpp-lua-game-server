-- ============================================================================
-- 通用邮件系统（d_mail）
-- - 排行榜结算奖励、系统通知、补偿与离线兜底统一经本模块投递
-- - 按 (user_id, source_key) 唯一键幂等防重发，支持离线发件与在线实时红点推送
-- - 附件领取先原子写库再走 PlayerItems.grant 入包，断线自动延迟释放防丢物品
-- ============================================================================

local async = require("common.async")
local players = require("common.player_modules")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local PlayerBase = require("gamesvr.player_base")
local PlayerItems = require("gamesvr.player_items")

local PlayerModule = enums.PlayerModule
local ItemReason = enums.ItemReason
local MailType = enums.MailType

local M = {}

local MAX_MAILS = 100
local DEFAULT_TTL_SEC = 30 * 86400
local BATCH_MAX = 100

local function ensure_state()
    if not G.State.mail then
        G.State.mail = {
            mem_box = {},       -- 无库测试模式：[uid] = { [mail_id] = row }
            mem_sources = {},   -- 无库测试模式：[uid][source_key] = true
            next_mem_id = 10000,
            pruning = false,
            last_prune_sec = 0,
        }
    end
    return G.State.mail
end

-- ==================== 附件编解码与红点统计 ====================

local function normalize_attachments(list)
    if type(list) ~= "table" or #list == 0 then return {} end
    local totals = {}
    for _, item in ipairs(list) do
        local id = math.tointeger(item.item_id)
        local qty = math.tointeger(item.quantity)
        if id and cfg.ITEMS[id] and qty and qty > 0 then
            totals[id] = (totals[id] or 0) + qty
        end
    end
    local ids = {}
    for id in pairs(totals) do ids[#ids + 1] = id end
    table.sort(ids)
    local out = {}
    for i, id in ipairs(ids) do
        out[i] = { item_id = id, quantity = totals[id], name = cfg.ITEMS[id].name }
    end
    return out
end

local function encode_attachments(list)
    local norm = normalize_attachments(list)
    if #norm == 0 then return "", norm end
    local parts = {}
    for i, item in ipairs(norm) do
        parts[i] = string.format("%d:%d", item.item_id, item.quantity)
    end
    return table.concat(parts, ","), norm
end

local function decode_attachments(csv)
    if type(csv) ~= "string" or csv == "" then return {} end
    local raw = {}
    for token in (csv .. ","):gmatch("([^,]*),") do
        local id_s, qty_s = token:match("^(%d+):(%d+)$")
        if id_s and qty_s then
            raw[#raw + 1] = { item_id = tonumber(id_s), quantity = tonumber(qty_s) }
        end
    end
    return normalize_attachments(raw)
end

local function clone_attachments(list)
    local out = {}
    for i, item in ipairs(list or {}) do
        out[i] = { item_id = item.item_id, quantity = item.quantity, name = item.name or cfg.ITEMS[item.item_id].name }
    end
    return out
end

local function merge_attachment_lists(lists)
    local flat = {}
    for _, list in ipairs(lists) do
        for _, item in ipairs(list or {}) do
            flat[#flat + 1] = item
        end
    end
    return normalize_attachments(flat)
end

local function hydrate_row(row)
    local atts = row.attachments or decode_attachments(row.attachments_csv)
    return {
        mail_id = row.mail_id,
        user_id = row.user_id,
        mail_type = row.mail_type,
        title = row.title,
        content = row.content,
        attachments_csv = row.attachments_csv or "",
        attachments = atts,
        source_key = row.source_key or "",
        is_read = (row.is_read == true or row.is_read == 1) and 1 or 0,
        claimed_at = row.claimed_at or 0,
        created_at = row.created_at or 0,
        expire_at = row.expire_at or 0,
    }
end

local function has_unclaimed_attachment(m)
    return #m.attachments > 0 and (m.claimed_at or 0) == 0
end

local function compute_counts(mails, now)
    local unread, claimable, red = 0, 0, 0
    for _, m in pairs(mails) do
        if m.expire_at > now then
            local is_u = m.is_read == 0
            local is_c = has_unclaimed_attachment(m)
            if is_u then unread = unread + 1 end
            if is_c then claimable = claimable + 1 end
            if is_u or is_c then red = red + 1 end
        end
    end
    return unread, claimable, red
end

local function to_proto_entry(m)
    return {
        mail_id = m.mail_id,
        mail_type = m.mail_type,
        title = m.title,
        content = m.content,
        attachments = clone_attachments(m.attachments),
        is_read = m.is_read ~= 0,
        claimed_at = m.claimed_at or 0,
        created_at = m.created_at or 0,
        expire_at = m.expire_at or 0,
    }
end

local function push_notify(uid)
    local p = G.State.players and G.State.players[uid]
    if not p or not p.conn_id then return end
    local data = p.modules and p.modules[PlayerModule.MAIL]
    if not data then return end
    local now = cpp.now_sec()
    local unread, claimable, red = compute_counts(data.mails, now)
    cpp.send_proto(p.conn_id, "S2C_MailNotify", {
        unread_count = unread,
        claimable_count = claimable,
        red_count = red,
    })
end

local function store_rows_into_player(p, rows, now)
    local data = p.modules and p.modules[PlayerModule.MAIL]
    if not data then return end
    local next_map = {}
    for _, r in ipairs(rows or {}) do
        local m = hydrate_row(r)
        if m.expire_at > now then
            next_map[m.mail_id] = m
        end
    end
    data.mails = next_map
end

-- ==================== 发号与批量发件 ====================

local function alloc_mail_ids(server_id, count)
    local st = ensure_state()
    if not cpp.db_enabled then
        local ids = {}
        for i = 1, count do
            st.next_mem_id = st.next_mem_id + 1
            ids[i] = st.next_mem_id
        end
        return ids
    end
    local ids = {}
    local retries = 0
    while #ids < count do
        local id, reason = cpp.next_id(server_id, "mail")
        if id then
            ids[#ids + 1] = id
        elseif reason == "pending" and retries < 60 then
            retries = retries + 1
            cpp.prepare_ids(server_id, "mail")
            local ok_sleep = async.sleep(30)
            if not ok_sleep then return nil, "cancelled" end
        else
            return nil, reason or "id_alloc_failed"
        end
    end
    return ids
end

function M.refresh_online(uid)
    local p = G.State.players and G.State.players[uid]
    if not p then return end
    local now = cpp.now_sec()
    if not cpp.db_enabled then
        local st = ensure_state()
        local box = st.mem_box[uid] or {}
        local rows = {}
        for _, r in pairs(box) do
            if r.expire_at > now then rows[#rows + 1] = r end
        end
        store_rows_into_player(p, rows, now)
        push_notify(uid)
        return
    end
    async.run(nil, function()
        local ok, rows = async.await(function(done)
            return cpp.db_mail_load(uid, MAX_MAILS, now, done)
        end, 5000)
        if not ok or type(rows) ~= "table" then return end
        if G.State.players[uid] ~= p then return end
        store_rows_into_player(p, rows, cpp.now_sec())
        push_notify(uid)
    end)
end

-- 通用批量发邮件接口（可在协程内同步等待落库；支持按 source_key 幂等去重与在线实时红点推送）。
function M.send_batch(server_id, specs)
    if type(specs) ~= "table" or #specs == 0 then return true, 0 end
    if not server_id or server_id <= 0 then return false, "invalid_server" end
    local now = cpp.now_sec()
    local total_sent = 0
    local notify_uids = {}

    local offset = 1
    while offset <= #specs do
        local last = math.min(#specs, offset + BATCH_MAX - 1)
        local chunk_len = last - offset + 1
        local ids, id_err = alloc_mail_ids(server_id, chunk_len)
        if not ids then
            cpp.log_error(string.format("[Mail] alloc_mail_ids failed server=%d err=%s",
                server_id, tostring(id_err)))
            return false, id_err
        end

        local db_rows = {}
        for i = 1, chunk_len do
            local sp = specs[offset + i - 1]
            local mid = ids[i]
            local created = sp.created_at or now
            local expire = sp.expire_at or (created + DEFAULT_TTL_SEC)
            if expire <= created then expire = created + DEFAULT_TTL_SEC end
            local att_csv, norm_atts = encode_attachments(sp.attachments)
            local src = (type(sp.source_key) == "string" and sp.source_key ~= "")
                and sp.source_key or ("mail:" .. tostring(mid))
            db_rows[i] = {
                mail_id = mid,
                user_id = sp.user_id,
                mail_type = sp.mail_type or MailType.SYSTEM,
                title = sp.title,
                content = sp.content or "",
                attachments_csv = att_csv,
                attachments = norm_atts,
                source_key = src,
                is_read = 0,
                claimed_at = 0,
                created_at = created,
                expire_at = expire,
            }
        end

        if not cpp.db_enabled then
            local st = ensure_state()
            for _, row in ipairs(db_rows) do
                st.mem_box[row.user_id] = st.mem_box[row.user_id] or {}
                st.mem_sources[row.user_id] = st.mem_sources[row.user_id] or {}
                if not st.mem_sources[row.user_id][row.source_key] then
                    st.mem_sources[row.user_id][row.source_key] = true
                    st.mem_box[row.user_id][row.mail_id] = hydrate_row(row)
                    total_sent = total_sent + 1
                    notify_uids[row.user_id] = true
                end
            end
        else
            local ok, affected, errno = async.await(function(done)
                return cpp.db_mail_insert_batch(server_id, db_rows, done)
            end, 8000)
            if not ok then
                cpp.log_error(string.format("[Mail] db_mail_insert_batch failed server=%d errno=%s",
                    server_id, tostring(errno)))
                return false, "db_error"
            end
            total_sent = total_sent + (affected or 0)
            if (affected or 0) > 0 then
                for _, row in ipairs(db_rows) do
                    notify_uids[row.user_id] = true
                end
            end
        end

        offset = last + 1
    end

    for uid in pairs(notify_uids) do
        if G.State.players and G.State.players[uid] then
            M.refresh_online(uid)
        end
    end
    return true, total_sent
end

function M.send_one(server_id, spec)
    return M.send_batch(server_id, { spec })
end

-- 排行榜结算专用发奖邮件（每名获奖者按 rank:<sid>:<board_id>:<period_id> 幂等投递）。
function M.send_rank_rewards(server_id, period_info, rows, now)
    if type(rows) ~= "table" or #rows == 0 then return true, 0 end
    now = now or cpp.now_sec()
    local bname = period_info.board_name or ("榜单#" .. tostring(period_info.board_id))
    local pid = period_info.period_id
    local src_key = string.format("rank:%d:%d:%d", server_id, period_info.board_id, pid)
    local specs = {}
    for i, r in ipairs(rows) do
        specs[i] = {
            user_id = r.user_id,
            mail_type = MailType.RANK_REWARD,
            title = string.format("%s奖励", bname),
            content = string.format("恭喜在「%s」第%d期获得第%d名，附上排名金币奖励。",
                bname, pid, r.rank_no),
            attachments = { { item_id = cfg.ItemID.GOLD, quantity = r.gold } },
            source_key = src_key,
            created_at = now,
            expire_at = now + DEFAULT_TTL_SEC,
        }
    end
    return M.send_batch(server_id, specs)
end

-- ==================== 生命周期与定期过期清理 ====================

function M.on_init()
    ensure_state()
    if cpp.db_enabled then
        local server_ids = os.getenv("GAME_SERVER_IDS")
        if server_ids then
            for value in (server_ids .. ","):gmatch("([^,]*),") do
                local sid = math.tointeger(value)
                if sid and sid > 0 and sid <= 9000000 then
                    cpp.prepare_ids(sid, "mail")
                end
            end
        end
    end
end

function M.on_player_load(p, data, timeout_ms)
    data.mails = {}
    local now = cpp.now_sec()
    if not cpp.db_enabled then
        local st = ensure_state()
        local box = st.mem_box[p.user_id] or {}
        for mid, row in pairs(box) do
            if row.expire_at > now then
                data.mails[mid] = hydrate_row(row)
            end
        end
        return true
    end
    local ok, rows, errno = async.await(function(done)
        return cpp.db_mail_load(p.user_id, MAX_MAILS, now, done)
    end, timeout_ms)
    if not ok then return false, rows or "db_error", errno end
    if type(rows) ~= "table" then return false, "invalid_mails" end
    store_rows_into_player(p, rows, now)
    return true
end

function M.on_player_login(p)
    if cpp.db_enabled then
        local sid = PlayerBase.get(p.user_id, "server_id")
        if sid and sid > 0 then cpp.prepare_ids(sid, "mail") end
    end
end

local function prune_expired()
    if not cpp.db_enabled or G.State.stopping then return end
    local st = ensure_state()
    if st.pruning then return end
    local now = cpp.now_sec()
    if now - st.last_prune_sec < 300 then return end
    st.pruning = true
    st.last_prune_sec = now
    local function step()
        if G.State.stopping then st.pruning = false; return end
        local accepted = cpp.db_mail_prune(cpp.now_sec(), function(ok, count, more)
            if not ok then
                cpp.log_warn("[Mail] Prune expired failed errno=" .. tostring(count))
                st.pruning = false
                return
            end
            if more and not G.State.stopping then
                step()
            else
                st.pruning = false
            end
        end)
        if not accepted then st.pruning = false end
    end
    step()
end

function M.on_hour() prune_expired() end
function M.on_day() prune_expired() end

-- ==================== 客户端协议接口（2601~2610） ====================

local function send_error(conn_id, msg_id, code)
    cpp.send_proto(conn_id, "S2C_Error", { request_id = msg_id, code = code })
end

-- 2601: C2S_MailList
function M.list(sess)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local data = players.get(uid, PlayerModule.MAIL)
    if not data then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local list = {}
    for mid, m in pairs(data.mails) do
        if m.expire_at <= now then
            data.mails[mid] = nil
        else
            list[#list + 1] = m
        end
    end
    table.sort(list, function(a, b)
        if a.created_at ~= b.created_at then return a.created_at > b.created_at end
        return a.mail_id > b.mail_id
    end)

    local entries = {}
    for i, m in ipairs(list) do entries[i] = to_proto_entry(m) end
    local unread, claimable, red = compute_counts(data.mails, now)
    return "S2C_MailList", {
        mails = entries,
        unread_count = unread,
        claimable_count = claimable,
        red_count = red,
        server_time = now,
    }
end

-- 2603: C2S_MailRead
function M.read(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local mid = req.mail_id or 0
    if mid <= 0 then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end
    local data = players.get(uid, PlayerModule.MAIL)
    if not data then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local m = data.mails[mid]
    if not m then return cpp.ErrorCode.ERROR_MAIL_NOT_FOUND end
    if m.expire_at <= now then
        data.mails[mid] = nil
        return cpp.ErrorCode.ERROR_MAIL_EXPIRED
    end

    if m.is_read == 0 then
        m.is_read = 1
        if not cpp.db_enabled then
            local box = ensure_state().mem_box[uid]
            if box and box[mid] then box[mid].is_read = 1 end
        else
            cpp.db_mail_mark_read(uid, mid, function() end)
        end
    end
    local _, _, red = compute_counts(data.mails, now)
    return "S2C_MailRead", { mail_id = mid, red_count = red }
end

-- 2605: C2S_MailClaim
function M.claim(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local mid = req.mail_id or 0
    if mid <= 0 then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end
    local data = players.get(uid, PlayerModule.MAIL)
    if not data then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if PlayerItems.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local m = data.mails[mid]
    if not m then return cpp.ErrorCode.ERROR_MAIL_NOT_FOUND end
    if m.expire_at <= now then
        data.mails[mid] = nil
        return cpp.ErrorCode.ERROR_MAIL_EXPIRED
    end
    if #m.attachments == 0 then return cpp.ErrorCode.ERROR_MAIL_NO_ATTACHMENT end
    if (m.claimed_at or 0) > 0 then return cpp.ErrorCode.ERROR_MAIL_ALREADY_CLAIMED end

    local ok_check, why_check = PlayerItems.can_grant(uid, m.attachments)
    if not ok_check then
        return why_check == "limit" and cpp.ErrorCode.ERROR_MAIL_ITEM_LIMIT or cpp.ErrorCode.ERROR_INTERNAL
    end

    if not cpp.db_enabled then
        local ok_g, credited, why_g = PlayerItems.grant(uid, m.attachments, ItemReason.MAIL)
        if not ok_g then
            return why_g == "limit" and cpp.ErrorCode.ERROR_MAIL_ITEM_LIMIT or cpp.ErrorCode.ERROR_INTERNAL
        end
        m.is_read = 1
        m.claimed_at = now
        local box = ensure_state().mem_box[uid]
        if box and box[mid] then
            box[mid].is_read = 1
            box[mid].claimed_at = now
        end
        local _, _, red = compute_counts(data.mails, now)
        return "S2C_MailClaim", {
            mail_id = mid,
            claimed_at = now,
            granted = clone_attachments(credited),
            red_count = red,
        }
    end

    local claim_lock, lock_why = PlayerItems.begin_claim(uid)
    if not claim_lock then
        return lock_why == "busy" and cpp.ErrorCode.ERROR_PLAYER_BUSY or cpp.ErrorCode.ERROR_INTERNAL
    end

    local p = G.State.players[uid]
    local started = async.run(nil, function()
        local _guard <close> = setmetatable({}, {
            __close = function() PlayerItems.end_claim(claim_lock) end,
        })
        local ok_db, affected = async.await(function(done)
            return cpp.db_mail_claim(uid, { mid }, now, done)
        end, 5000)

        if not ok_db then
            if G.State.sessions[conn_id] == sess and not sess.closing then
                send_error(conn_id, cpp.MessageId.C2S_MailClaim, cpp.ErrorCode.ERROR_INTERNAL)
            end
            return
        end
        if affected ~= 1 then
            M.refresh_online(uid)
            if G.State.sessions[conn_id] == sess and not sess.closing then
                send_error(conn_id, cpp.MessageId.C2S_MailClaim, cpp.ErrorCode.ERROR_MAIL_ALREADY_CLAIMED)
            end
            return
        end

        m.is_read = 1
        m.claimed_at = now
        local ok_g, credited = PlayerItems.grant(uid, m.attachments, ItemReason.MAIL, true)
        if not ok_g then
            cpp.log_error(string.format("[Mail] Post-DB grant failed uid=%d mail_id=%d why=%s",
                uid, mid, tostring(credited)))
            if G.State.sessions[conn_id] == sess and not sess.closing then
                send_error(conn_id, cpp.MessageId.C2S_MailClaim, cpp.ErrorCode.ERROR_INTERNAL)
            end
            return
        end
        if G.State.players[uid] == p and G.State.sessions[conn_id] == sess and not sess.closing then
            local _, _, red = compute_counts(data.mails, cpp.now_sec())
            cpp.send_proto(conn_id, "S2C_MailClaim", {
                mail_id = mid,
                claimed_at = now,
                granted = clone_attachments(credited),
                red_count = red,
            })
        end
    end)

    if not started then
        PlayerItems.end_claim(claim_lock)
        return cpp.ErrorCode.ERROR_INTERNAL
    end
    return cpp.ErrorCode.ERROR_OK
end

-- 2607: C2S_MailClaimAll
function M.claim_all(sess, _, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local data = players.get(uid, PlayerModule.MAIL)
    if not data then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    if PlayerItems.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local candidates = {}
    for mid, m in pairs(data.mails) do
        if m.expire_at <= now then
            data.mails[mid] = nil
        elseif has_unclaimed_attachment(m) then
            candidates[#candidates + 1] = m
        end
    end
    if #candidates == 0 then return cpp.ErrorCode.ERROR_MAIL_NONE_CLAIMABLE end
    table.sort(candidates, function(a, b) return a.mail_id < b.mail_id end)

    -- 逐封校验背包上限：装得下的整封纳入批量，装不下的留待下次领
    local sim_bal = {}
    local batch_mails, batch_ids, att_lists = {}, {}, {}
    local partial_limit = false
    for _, m in ipairs(candidates) do
        local fits = true
        for _, a in ipairs(m.attachments) do
            local cur = sim_bal[a.item_id]
            if cur == nil then
                cur = PlayerItems.get(uid, a.item_id) or 0
                sim_bal[a.item_id] = cur
            end
            local max_c = cfg.ITEMS[a.item_id].max_count
            if a.quantity > math.max(0, max_c - cur) then
                fits = false
                break
            end
        end
        if fits and #batch_ids < BATCH_MAX then
            for _, a in ipairs(m.attachments) do
                sim_bal[a.item_id] = sim_bal[a.item_id] + a.quantity
            end
            batch_mails[#batch_mails + 1] = m
            batch_ids[#batch_ids + 1] = m.mail_id
            att_lists[#att_lists + 1] = m.attachments
        else
            partial_limit = true
        end
    end
    if #batch_mails == 0 then return cpp.ErrorCode.ERROR_MAIL_ITEM_LIMIT end

    local merged_gains = merge_attachment_lists(att_lists)
    if not cpp.db_enabled then
        local ok_g, credited = PlayerItems.grant(uid, merged_gains, ItemReason.MAIL)
        if not ok_g then return cpp.ErrorCode.ERROR_MAIL_ITEM_LIMIT end
        local box = ensure_state().mem_box[uid]
        for _, m in ipairs(batch_mails) do
            m.is_read = 1
            m.claimed_at = now
            if box and box[m.mail_id] then
                box[m.mail_id].is_read = 1
                box[m.mail_id].claimed_at = now
            end
        end
        local _, _, red = compute_counts(data.mails, now)
        return "S2C_MailClaimAll", {
            claimed_mail_ids = batch_ids,
            granted = clone_attachments(credited),
            partial_limit = partial_limit,
            red_count = red,
        }
    end

    local claim_lock, lock_why = PlayerItems.begin_claim(uid)
    if not claim_lock then
        return lock_why == "busy" and cpp.ErrorCode.ERROR_PLAYER_BUSY or cpp.ErrorCode.ERROR_INTERNAL
    end

    local p = G.State.players[uid]
    local started = async.run(nil, function()
        local _guard <close> = setmetatable({}, {
            __close = function() PlayerItems.end_claim(claim_lock) end,
        })
        local ok_db, affected = async.await(function(done)
            return cpp.db_mail_claim(uid, batch_ids, now, done)
        end, 5000)
        if not ok_db then
            if G.State.sessions[conn_id] == sess and not sess.closing then
                send_error(conn_id, cpp.MessageId.C2S_MailClaimAll, cpp.ErrorCode.ERROR_INTERNAL)
            end
            return
        end

        local final_ids, final_gains = batch_ids, merged_gains
        if affected ~= #batch_ids then
            -- 少数边界并发：回查库中本批次实际被本次 claimed_at == now 标记的邮件
            local ok_re, rows = async.await(function(done)
                return cpp.db_mail_load(uid, MAX_MAILS, now, done)
            end, 5000)
            if not ok_re or type(rows) ~= "table" then
                if G.State.sessions[conn_id] == sess and not sess.closing then
                    send_error(conn_id, cpp.MessageId.C2S_MailClaimAll, cpp.ErrorCode.ERROR_INTERNAL)
                end
                return
            end
            local want = {}
            for _, id in ipairs(batch_ids) do want[id] = true end
            store_rows_into_player(p, rows, now)
            final_ids = {}
            local actual_lists = {}
            for _, m in pairs(data.mails) do
                if want[m.mail_id] and m.claimed_at == now then
                    final_ids[#final_ids + 1] = m.mail_id
                    actual_lists[#actual_lists + 1] = m.attachments
                end
            end
            table.sort(final_ids)
            if #final_ids == 0 then
                if G.State.sessions[conn_id] == sess and not sess.closing then
                    send_error(conn_id, cpp.MessageId.C2S_MailClaimAll, cpp.ErrorCode.ERROR_MAIL_NONE_CLAIMABLE)
                end
                return
            end
            final_gains = merge_attachment_lists(actual_lists)
        else
            for _, m in ipairs(batch_mails) do
                m.is_read = 1
                m.claimed_at = now
            end
        end

        local ok_g, credited = PlayerItems.grant(uid, final_gains, ItemReason.MAIL, true)
        if not ok_g then
            cpp.log_error(string.format("[Mail] Post-DB claim_all grant failed uid=%d why=%s",
                uid, tostring(credited)))
            if G.State.sessions[conn_id] == sess and not sess.closing then
                send_error(conn_id, cpp.MessageId.C2S_MailClaimAll, cpp.ErrorCode.ERROR_INTERNAL)
            end
            return
        end
        if G.State.players[uid] == p and G.State.sessions[conn_id] == sess and not sess.closing then
            local _, _, red = compute_counts(data.mails, cpp.now_sec())
            cpp.send_proto(conn_id, "S2C_MailClaimAll", {
                claimed_mail_ids = final_ids,
                granted = clone_attachments(credited),
                partial_limit = partial_limit,
                red_count = red,
            })
        end
    end)

    if not started then
        PlayerItems.end_claim(claim_lock)
        return cpp.ErrorCode.ERROR_INTERNAL
    end
    return cpp.ErrorCode.ERROR_OK
end

-- 2609: C2S_MailDelete（mail_id > 0 删单封；mail_id == 0 一键删除全部已读且无未领附件邮件）
function M.delete(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    if PlayerItems.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end
    local data = players.get(uid, PlayerModule.MAIL)
    if not data then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    local mid = req.mail_id or 0
    if mid < 0 then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end

    local del_ids = {}
    if mid > 0 then
        local m = data.mails[mid]
        if not m then return cpp.ErrorCode.ERROR_MAIL_NOT_FOUND end
        if has_unclaimed_attachment(m) and m.expire_at > now then
            return cpp.ErrorCode.ERROR_MAIL_HAS_ATTACHMENT
        end
        del_ids[1] = mid
    else
        for id, m in pairs(data.mails) do
            if m.expire_at <= now or (m.is_read ~= 0 and not has_unclaimed_attachment(m)) then
                del_ids[#del_ids + 1] = id
            end
        end
        table.sort(del_ids)
    end

    if #del_ids > 0 then
        local box = not cpp.db_enabled and ensure_state().mem_box[uid] or nil
        for _, id in ipairs(del_ids) do
            data.mails[id] = nil
            if box then box[id] = nil end
        end
        if cpp.db_enabled then
            local offset = 1
            while offset <= #del_ids do
                local chunk = {}
                local last = math.min(#del_ids, offset + BATCH_MAX - 1)
                for i = offset, last do chunk[#chunk + 1] = del_ids[i] end
                cpp.db_mail_delete(uid, chunk, function() end)
                offset = last + 1
            end
        end
    end

    local _, _, red = compute_counts(data.mails, now)
    return "S2C_MailDelete", { deleted_mail_ids = del_ids, red_count = red }
end

return M
