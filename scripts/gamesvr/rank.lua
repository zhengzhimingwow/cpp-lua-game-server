-- ============================================================================
-- 单服排行榜与周期发奖业务模块
-- - C++ Boost.MultiIndex 维护 O(log N) 实时排名与分页，热更保留内存榜与序号
-- - 严格个人破纪录才更新分数、达成时间与单调顺序号；同分先到者在前
-- - 支持同类榜多期/重叠期次、到期结算围栏、单条多行 INSERT 奖单与原子领奖
-- ============================================================================

local async = require("common.async")
local cfg = require("config.brawl_cfg")
local enums = require("config.enums")
local EVENT = require("gamesvr.events")
local PlayerBase = require("gamesvr.player_base")
local PlayerFighter = require("gamesvr.player_fighter")
local PlayerItems = require("gamesvr.player_items")

local RankScoreType = enums.RankScoreType
local RankScheduleType = enums.RankScheduleType
local RankPeriodStatus = enums.RankPeriodStatus

local M = {}

local PAGE_SIZE = 20
local REWARD_PAGE_DEFAULT = 20
local REWARD_PAGE_MAX = 50
local WRITE_RETRY_LIMIT = 3

local function ensure_state()
    if not G.State.rank then
        G.State.rank = {
            servers = {},       -- [server_id] = true
            history = {},       -- [server_id][score_type] = { records, max_at, max_seq, in_flight, settling, deferred, deferred_best, flush_waiters }
            pvp = {},           -- [server_id][board_id][period_id] = { days, scores, max_at, max_seq, in_flight, flush_waiters }
            settled = {},       -- [server_id][board_id][period_id] = { settled, settling, paused, rows, by_uid }
            user_rewards = {},  -- [uid][key] = row
            pending_db = {},    -- [write_id] = job
            next_write_id = 0,
            last_check_sec = 0,
        }
    end
    return G.State.rank
end

local function history_key(sid, stype)
    return string.format("H:%d:%d", sid, stype)
end

local function pvp_key(sid, bid, pid)
    return string.format("P:%d:%d:%d", sid, bid, pid)
end

local function reward_key(bid, pid)
    return string.format("%d:%d", bid, pid)
end

local function note_server(sid)
    if sid and sid > 0 then
        ensure_state().servers[sid] = true
    end
end

local function get_history(sid, stype)
    note_server(sid)
    local st = ensure_state()
    st.history[sid] = st.history[sid] or {}
    local h = st.history[sid][stype]
    if not h then
        h = {
            records = {},
            max_at = 0,
            max_seq = 0,
            in_flight = 0,
            settling = 0,
            deferred = {},
            deferred_best = {},
            flush_waiters = {},
        }
        st.history[sid][stype] = h
    end
    return h
end

local function get_pvp(sid, bid, pid)
    note_server(sid)
    local st = ensure_state()
    st.pvp[sid] = st.pvp[sid] or {}
    st.pvp[sid][bid] = st.pvp[sid][bid] or {}
    local p = st.pvp[sid][bid][pid]
    if not p then
        p = {
            days = {},
            scores = {},
            max_at = 0,
            max_seq = 0,
            in_flight = 0,
            flush_waiters = {},
        }
        st.pvp[sid][bid][pid] = p
    end
    return p
end

local function get_settled(sid, bid, pid, create)
    local st = ensure_state()
    local sb = st.settled[sid] and st.settled[sid][bid]
    local entry = sb and sb[pid]
    if entry or not create then return entry end
    note_server(sid)
    st.settled[sid] = st.settled[sid] or {}
    st.settled[sid][bid] = st.settled[sid][bid] or {}
    entry = { settled = false, settling = false, paused = false, rows = {}, by_uid = {} }
    st.settled[sid][bid][pid] = entry
    return entry
end

-- ==================== 日历与期次调度 ====================

local function server_open_at(sid)
    local env_open = os.getenv("GAME_SERVER_OPEN_AT")
    if env_open then
        local v = math.tointeger(env_open)
        if v and v > 0 then return v end
    end
    local sc = cfg.SERVER_CONFIG[sid] or cfg.SERVER_CONFIG[0]
    return sc and sc.open_at or 1
end

local function local_day_start(ts, delta_days)
    local dt = cpp.get_datetime(ts)
    return os.time({
        year = dt.year,
        month = dt.month,
        day = dt.day + (delta_days or 0),
        hour = 0,
        min = 0,
        sec = 0,
    })
end

local function week_monday_start(ts)
    local dt = cpp.get_datetime(ts)
    local back = (dt.weekday - 1) % 7
    return local_day_start(ts, -back)
end

local function week_period_id(monday_ts)
    local dt = cpp.get_datetime(monday_ts)
    return dt.year * 10000 + dt.month * 100 + dt.day
end

local function tier_gold(tier_id, rank_no)
    if not tier_id or rank_no <= 0 then return 0 end
    local list = cfg.RANK_TIERS[tier_id]
    if not list then return 0 end
    for _, t in ipairs(list) do
        if rank_no >= t.rank_from and rank_no <= t.rank_to then
            return t.gold
        end
    end
    return 0
end

-- 计算指定区服在 now 时刻所有已知期次（含历史已结算、进行中、未开始）。
local function resolve_board_periods(sid, board, now)
    local open_at = server_open_at(sid)
    local list = {}
    if board.schedule_type == RankScheduleType.FIXED then
        for _, p in ipairs(cfg.RANK_PERIODS[board.board_id] or {}) do
            local start_at, end_at
            if p.start_day > 0 then
                start_at = local_day_start(open_at, p.start_day - 1)
                end_at = local_day_start(open_at, p.end_day)
            else
                start_at, end_at = p.start_at, p.end_at
            end
            list[#list + 1] = {
                board_id = board.board_id,
                period_id = p.period_id,
                board_name = board.name,
                score_type = board.score_type,
                schedule_type = board.schedule_type,
                min_score = p.min_score,
                reward_tier_id = p.reward_tier_id,
                top_n = board.top_n,
                start_at = start_at,
                end_at = end_at,
            }
        end
    elseif board.schedule_type == RankScheduleType.WEEKLY then
        -- 首期从开服时刻开始至下周一 00:00，之后每周一 00:00 切新周。
        local first_mon = week_monday_start(open_at)
        local cur_mon = week_monday_start(math.max(now, open_at))
        local mon = first_mon
        local guard = 0
        while mon <= cur_mon and guard < 520 do
            guard = guard + 1
            local next_mon = local_day_start(mon, 7)
            local start_at = (mon == first_mon) and open_at or mon
            list[#list + 1] = {
                board_id = board.board_id,
                period_id = week_period_id(mon),
                board_name = board.name,
                score_type = board.score_type,
                schedule_type = board.schedule_type,
                min_score = board.min_score,
                reward_tier_id = board.reward_tier_id,
                top_n = board.top_n,
                start_at = start_at,
                end_at = next_mon,
            }
            mon = next_mon
        end
    end
    -- 保留已预载的历史奖单期次，防止开服配置微调后看不到旧期次获奖名单。
    local st = ensure_state()
    local settled_map = st.settled[sid] and st.settled[sid][board.board_id]
    if settled_map then
        local seen = {}
        for _, p in ipairs(list) do seen[p.period_id] = true end
        for pid in pairs(settled_map) do
            if not seen[pid] then
                list[#list + 1] = {
                    board_id = board.board_id,
                    period_id = pid,
                    board_name = board.name,
                    score_type = board.score_type,
                    schedule_type = board.schedule_type,
                    min_score = board.min_score,
                    reward_tier_id = board.reward_tier_id,
                    top_n = board.top_n,
                    start_at = 0,
                    end_at = 0,
                }
            end
        end
    end
    table.sort(list, function(a, b)
        if a.end_at ~= b.end_at then return a.end_at < b.end_at end
        return a.period_id < b.period_id
    end)
    return list
end

local function find_period(sid, bid, pid, now)
    local board = cfg.RANK_BOARDS[bid]
    if not board then return nil, nil end
    local periods = resolve_board_periods(sid, board, now)
    if pid and pid > 0 then
        for _, p in ipairs(periods) do
            if p.period_id == pid then return board, p end
        end
        return board, nil
    end
    -- period_id == 0：优先当前进行中的期次，否则取最近一期（历史常驻榜无期次时返回 nil 表示常驻实时视图）
    local best_active, best_latest
    for _, p in ipairs(periods) do
        if p.start_at <= now and now < p.end_at then
            if not best_active or p.end_at < best_active.end_at then
                best_active = p
            end
        end
        if not best_latest or p.end_at > best_latest.end_at then
            best_latest = p
        end
    end
    return board, best_active or best_latest
end

local function period_status(sid, p, now)
    local s = get_settled(sid, p.board_id, p.period_id, false)
    if s and s.settled then return RankPeriodStatus.SETTLED end
    if s and s.settling then return RankPeriodStatus.SETTLING end
    if now < p.start_at then return RankPeriodStatus.UPCOMING end
    if now < p.end_at then return RankPeriodStatus.ACTIVE end
    return RankPeriodStatus.SETTLING
end

-- ==================== 写入队列与重试管理 ====================

local function notify_flush_waiters(bucket)
    if bucket.in_flight > 0 then return end
    local waiters = bucket.flush_waiters
    if not waiters or #waiters == 0 then return end
    bucket.flush_waiters = {}
    for _, cb in ipairs(waiters) do cb(true) end
end

local function wait_bucket_drained(bucket, done)
    if bucket.in_flight <= 0 then
        done(true)
        return true
    end
    bucket.flush_waiters[#bucket.flush_waiters + 1] = done
    return true
end

local function track_db_write(bucket, submit_fn, label, ignore_dup)
    if not cpp.db_enabled then return end
    local st = ensure_state()
    st.next_write_id = st.next_write_id + 1
    local wid = st.next_write_id
    local job = {
        id = wid,
        bucket = bucket,
        submit = submit_fn,
        label = label,
        ignore_dup = ignore_dup,
        failures = 0,
        in_flight = false,
        timer = nil,
    }
    st.pending_db[wid] = job
    bucket.in_flight = bucket.in_flight + 1

    local function dispatch()
        if job.in_flight then return end
        if G.State.stopping and job.failures >= WRITE_RETRY_LIMIT then
            st.pending_db[wid] = nil
            bucket.in_flight = math.max(0, bucket.in_flight - 1)
            notify_flush_waiters(bucket)
            return
        end
        job.in_flight = true
        local accepted, reason = job.submit(function(ok, _, errno)
            job.in_flight = false
            if ok or (job.ignore_dup and errno == 1062) then
                st.pending_db[wid] = nil
                bucket.in_flight = math.max(0, bucket.in_flight - 1)
                notify_flush_waiters(bucket)
                return
            end
            job.failures = job.failures + 1
            cpp.log_warn(string.format("[Rank] DB write failed %s errno=%s failures=%d",
                job.label, tostring(errno), job.failures))
            if not G.State.stopping then
                local delay = math.min(10000, 500 * (1 << math.min(job.failures, 4)))
                job.timer = cpp.add_timer_once(delay, function()
                    job.timer = nil
                    dispatch()
                end)
            end
        end)
        if not accepted then
            job.in_flight = false
            job.failures = job.failures + 1
            cpp.log_warn(string.format("[Rank] DB write rejected %s reason=%s", job.label, tostring(reason)))
            if not G.State.stopping then
                job.timer = cpp.add_timer_once(1000, function()
                    job.timer = nil
                    dispatch()
                end)
            end
        end
    end

    job.dispatch = dispatch
    dispatch()
end

-- ==================== 奖单内存索引 ====================

local function index_reward_row(row)
    local st = ensure_state()
    local umap = st.user_rewards[row.user_id]
    if not umap then
        umap = {}
        st.user_rewards[row.user_id] = umap
    end
    umap[reward_key(row.board_id, row.period_id)] = row
end

local function store_settled_rows(sid, bid, pid, rows)
    local entry = get_settled(sid, bid, pid, true)
    entry.rows = {}
    entry.by_uid = {}
    for i, row in ipairs(rows) do
        local copy = {
            server_id = row.server_id,
            board_id = row.board_id,
            period_id = row.period_id,
            user_id = row.user_id,
            rank_no = row.rank_no,
            score = row.score,
            reached_at = row.reached_at,
            reach_seq = row.reach_seq,
            gold = row.gold,
            claimed_at = row.claimed_at or 0,
        }
        entry.rows[i] = copy
        entry.by_uid[copy.user_id] = copy
        index_reward_row(copy)
    end
    entry.settled = true
    entry.settling = false
    entry.paused = false
    return entry
end

-- ==================== 成绩更新与结算围栏 ====================

local function apply_history_record(sid, stype, uid, score, reached_at, reach_seq)
    local h = get_history(sid, stype)
    local cur = h.records[uid]
    if cur and score <= cur.score then return false end
    h.records[uid] = { score = score, reached_at = reached_at, reach_seq = reach_seq }
    cpp.rank_upsert(history_key(sid, stype), uid, score, reached_at, reach_seq, true)
    track_db_write(h, function(done)
        return cpp.db_rank_upsert_entry(sid, stype, uid, score, reached_at, reach_seq, done)
    end, string.format("entry(%d,%d,%d=%d)", sid, stype, uid, score), false)
    return true
end

local function drain_deferred_history(sid, stype)
    local h = get_history(sid, stype)
    if h.settling > 0 or #h.deferred == 0 then return end
    local pending = h.deferred
    h.deferred = {}
    h.deferred_best = {}
    for _, item in ipairs(pending) do
        apply_history_record(sid, stype, item.uid, item.score, item.reached_at, item.reach_seq)
    end
end

function M.submit_history(sid, stype, uid, new_score, now, opts)
    if not sid or sid <= 0 or not uid or uid <= 0 then return false end
    if math.type(new_score) ~= "integer" or new_score <= 0 then return false end
    now = now or cpp.now_sec()
    if not (opts and opts.skip_settlement_check) then
        M.check_due_settlements(sid, now)
    end

    local h = get_history(sid, stype)
    local best = h.records[uid] and h.records[uid].score or 0
    local def_best = h.deferred_best[uid] or 0
    if def_best > best then best = def_best end
    if new_score <= best then return false end

    local reached_at = math.max(now, h.max_at)
    local reach_seq
    if opts and opts.baseline_zero_seq then
        reach_seq = 0
    else
        h.max_seq = h.max_seq + 1
        reach_seq = h.max_seq
    end
    h.max_at = reached_at

    if h.settling > 0 then
        -- 结算期间暂存严格破纪录的新成绩及原始顺序，待当前到期的所有奖单落库后再覆盖持久化峰值。
        h.deferred_best[uid] = new_score
        h.deferred[#h.deferred + 1] = {
            uid = uid, score = new_score, reached_at = reached_at, reach_seq = reach_seq,
        }
        return true
    end
    return apply_history_record(sid, stype, uid, new_score, reached_at, reach_seq)
end

-- 记录一次 PvP 主动对本服真人的有效首胜
function M.record_pvp_win(uid, target_uid, won, is_revenge, now)
    if not won or is_revenge then return 0 end
    if not uid or uid <= 0 or not target_uid or target_uid <= 0 or uid == target_uid then return 0 end
    local sid = PlayerBase.get(uid, "server_id")
    local tgt_sid = PlayerBase.get(target_uid, "server_id")
    if not sid or sid <= 0 or sid ~= tgt_sid then return 0 end

    now = now or cpp.now_sec()
    M.check_due_settlements(sid, now)
    local day_key = cpp.get_date_int(now)
    local added = 0

    for _, board in pairs(cfg.RANK_BOARDS) do
        if board.enabled == 1 and board.score_type == RankScoreType.PVP_WIN then
            local periods = resolve_board_periods(sid, board, now)
            for _, p in ipairs(periods) do
                if p.start_at <= now and now < p.end_at then
                    local st_p = get_pvp(sid, board.board_id, p.period_id)
                    st_p.days[uid] = st_p.days[uid] or {}
                    st_p.days[uid][day_key] = st_p.days[uid][day_key] or {}
                    if not st_p.days[uid][day_key][target_uid] then
                        st_p.days[uid][day_key][target_uid] = true
                        local prev = st_p.scores[uid]
                        local new_score = (prev and prev.score or 0) + 1
                        local reached_at = math.max(now, st_p.max_at)
                        st_p.max_seq = st_p.max_seq + 1
                        local reach_seq = st_p.max_seq
                        st_p.max_at = reached_at

                        st_p.scores[uid] = {
                            score = new_score, reached_at = reached_at, reach_seq = reach_seq,
                        }
                        cpp.rank_upsert(pvp_key(sid, board.board_id, p.period_id),
                            uid, new_score, reached_at, reach_seq, true)
                        track_db_write(st_p, function(done)
                            return cpp.db_rank_insert_pvp_win(
                                sid, board.board_id, p.period_id, uid, day_key, target_uid, reached_at, reach_seq, done)
                        end, string.format("pvp_win(%d,%d,%d,%d,%d,%d)",
                            sid, board.board_id, p.period_id, uid, day_key, target_uid), true)
                        added = added + 1
                    end
                end
            end
        end
    end
    return added
end

-- ==================== 到期结算与补结 ====================

local function rows_equal(a, b)
    if #a ~= #b then return false end
    for i = 1, #a do
        local x, y = a[i], b[i]
        if x.user_id ~= y.user_id or x.rank_no ~= y.rank_no or x.score ~= y.score or
            x.reached_at ~= y.reached_at or x.reach_seq ~= y.reach_seq or x.gold ~= y.gold then
            return false
        end
    end
    return true
end

local function build_reward_rows(sid, p)
    local is_pvp = p.score_type == RankScoreType.PVP_WIN
    local key = is_pvp and pvp_key(sid, p.board_id, p.period_id) or history_key(sid, p.score_type)
    -- 仅纳入 reached_at < end_at 的达标纪录，防止跨截止补结或边界写入污染旧期次。
    local top = cpp.rank_top(key, p.min_score, p.top_n, p.end_at)
    local rows = {}
    for _, item in ipairs(top) do
        local gold = tier_gold(p.reward_tier_id, item.rank_no)
        if gold > 0 then
            rows[#rows + 1] = {
                server_id = sid,
                board_id = p.board_id,
                period_id = p.period_id,
                user_id = item.user_id,
                rank_no = item.rank_no,
                score = item.score,
                reached_at = item.reached_at,
                reach_seq = item.reach_seq,
                gold = gold,
                claimed_at = 0,
            }
        end
    end
    return rows
end

local function settle_period(sid, p)
    local entry = get_settled(sid, p.board_id, p.period_id, true)
    if entry.settled or entry.settling or entry.paused then return false end
    entry.settling = true

    local is_history = p.score_type ~= RankScoreType.PVP_WIN
    local bucket = is_history and get_history(sid, p.score_type) or get_pvp(sid, p.board_id, p.period_id)
    if is_history then
        bucket.settling = bucket.settling + 1
    end

    local function finish_fence()
        if is_history then
            bucket.settling = math.max(0, bucket.settling - 1)
            if bucket.settling == 0 then
                drain_deferred_history(sid, p.score_type)
            end
        end
    end

    -- 无数据库测试模式或纯内存模式：同步直接完成结算
    if not cpp.db_enabled then
        local rows = build_reward_rows(sid, p)
        store_settled_rows(sid, p.board_id, p.period_id, rows)
        finish_fence()
        return true
    end

    local started, why = async.run(nil, function()
        local fence_guard <close> = setmetatable({}, {
            __close = function()
                if entry.settling then entry.settling = false end
                finish_fence()
            end,
        })

        -- 1. 等截止前已受理的写入确认落库
        if bucket.in_flight > 0 then
            local ok_wait = async.await(function(done)
                return wait_bucket_drained(bucket, done)
            end, 10000)
            if not ok_wait then
                cpp.log_warn(string.format("[Rank] Settle wait_drained timeout server=%d board=%d period=%d",
                    sid, p.board_id, p.period_id))
                return
            end
        end

        -- 2. 生成达标前 100 名固定奖单
        local rows = build_reward_rows(sid, p)
        if #rows == 0 then
            -- 空榜不写占位行，标记按 0 人结算。
            store_settled_rows(sid, p.board_id, p.period_id, {})
            cpp.log_info(string.format("[Rank] Settled empty server=%d board=%d period=%d",
                sid, p.board_id, p.period_id))
            return
        end

        -- 3. 单条多行 INSERT 原子提交整期奖单
        local ok_ins, affected, errno = async.await(function(done)
            return cpp.db_rank_insert_rewards(sid, rows, done)
        end, 8000)
        if ok_ins and affected == #rows then
            store_settled_rows(sid, p.board_id, p.period_id, rows)
            cpp.log_info(string.format("[Rank] Settled server=%d board=%d period=%d winners=%d",
                sid, p.board_id, p.period_id, #rows))
            return
        end

        -- 4. 结果不明或唯一键冲突时，按原期读回核对
        cpp.log_warn(string.format("[Rank] Settle insert uncertain/conflict server=%d board=%d period=%d errno=%s, verifying",
            sid, p.board_id, p.period_id, tostring(errno)))
        local ok_load, existing = async.await(function(done)
            return cpp.db_rank_load_period_rewards(sid, p.board_id, p.period_id, done)
        end, 8000)
        if not ok_load or type(existing) ~= "table" then
            entry.paused = true
            cpp.log_error(string.format("[Rank] Settle verify query failed, paused server=%d board=%d period=%d",
                sid, p.board_id, p.period_id))
            return
        end
        if #existing == 0 then
            -- 实际未写入，保留未结算状态供下一次检查重试
            cpp.log_warn(string.format("[Rank] Settle not persisted, will retry server=%d board=%d period=%d",
                sid, p.board_id, p.period_id))
            return
        end
        if rows_equal(existing, rows) then
            store_settled_rows(sid, p.board_id, p.period_id, existing)
            cpp.log_info(string.format("[Rank] Settle verified existing server=%d board=%d period=%d winners=%d",
                sid, p.board_id, p.period_id, #existing))
        else
            entry.paused = true
            cpp.log_error(string.format("[Rank] Settle content mismatch! paused server=%d board=%d period=%d",
                sid, p.board_id, p.period_id))
        end
    end)

    if not started then
        entry.settling = false
        finish_fence()
        cpp.log_warn(string.format("[Rank] Settle task start failed: %s", tostring(why)))
        return false
    end
    return true
end

function M.check_due_settlements(server_id, now)
    if G.State.stopping then return end
    now = now or cpp.now_sec()
    local st = ensure_state()
    local sids = {}
    if server_id then
        note_server(server_id)
        sids[1] = server_id
    else
        for sid in pairs(st.servers) do sids[#sids + 1] = sid end
        table.sort(sids)
    end

    for _, sid in ipairs(sids) do
        local due = {}
        for _, board in pairs(cfg.RANK_BOARDS) do
            if board.enabled == 1 then
                local periods = resolve_board_periods(sid, board, now)
                for _, p in ipairs(periods) do
                    if p.end_at <= now then
                        local s = get_settled(sid, p.board_id, p.period_id, false)
                        if not s or (not s.settled and not s.settling and not s.paused) then
                            due[#due + 1] = p
                        end
                    end
                end
            end
        end
        table.sort(due, function(a, b)
            if a.end_at ~= b.end_at then return a.end_at < b.end_at end
            if a.board_id ~= b.board_id then return a.board_id < b.board_id end
            return a.period_id < b.period_id
        end)
        for _, p in ipairs(due) do
            settle_period(sid, p)
        end
    end
end

-- ==================== 启服预载回调与生命周期 ====================

function M.on_init()
    ensure_state()
end

function M.register_entry(row)
    local h = get_history(row.server_id, row.score_type)
    h.records[row.user_id] = {
        score = row.score,
        reached_at = row.reached_at,
        reach_seq = row.reach_seq,
    }
    if row.reached_at > h.max_at then h.max_at = row.reached_at end
    if row.reach_seq > h.max_seq then h.max_seq = row.reach_seq end
    cpp.rank_upsert(history_key(row.server_id, row.score_type),
        row.user_id, row.score, row.reached_at, row.reach_seq, false)
end

function M.register_pvp_win(row)
    local p = get_pvp(row.server_id, row.board_id, row.period_id)
    p.days[row.user_id] = p.days[row.user_id] or {}
    p.days[row.user_id][row.day_key] = p.days[row.user_id][row.day_key] or {}
    if p.days[row.user_id][row.day_key][row.target_uid] then return end
    p.days[row.user_id][row.day_key][row.target_uid] = true

    local cur = p.scores[row.user_id] or { score = 0, reached_at = 0, reach_seq = 0 }
    cur.score = cur.score + 1
    if row.reached_at > cur.reached_at or
        (row.reached_at == cur.reached_at and row.reach_seq > cur.reach_seq) then
        cur.reached_at = row.reached_at
        cur.reach_seq = row.reach_seq
    end
    p.scores[row.user_id] = cur
    if row.reached_at > p.max_at then p.max_at = row.reached_at end
    if row.reach_seq > p.max_seq then p.max_seq = row.reach_seq end
    cpp.rank_upsert(pvp_key(row.server_id, row.board_id, row.period_id),
        row.user_id, cur.score, cur.reached_at, cur.reach_seq, false)
end

function M.register_reward(row)
    local entry = get_settled(row.server_id, row.board_id, row.period_id, true)
    local copy = {
        server_id = row.server_id,
        board_id = row.board_id,
        period_id = row.period_id,
        user_id = row.user_id,
        rank_no = row.rank_no,
        score = row.score,
        reached_at = row.reached_at,
        reach_seq = row.reach_seq,
        gold = row.gold,
        claimed_at = row.claimed_at or 0,
    }
    entry.rows[#entry.rows + 1] = copy
    entry.by_uid[copy.user_id] = copy
    entry.settled = true
    index_reward_row(copy)
end

-- 老服首次接入：按启用时刻把已校准战力与等级作为初始起点（同批序号为 0），仅在到期补结后执行。
local function seed_existing_residents(now)
    local uids = {}
    for uid in pairs(G.State.residents or {}) do uids[#uids + 1] = uid end
    table.sort(uids)
    for _, uid in ipairs(uids) do
        local base = G.State.residents[uid].base
        local sid = base.server_id
        if sid and sid > 0 then
            note_server(sid)
            if (base.power_ver or 0) > 0 and (base.combat_power or 0) > 0 then
                local h = get_history(sid, RankScoreType.POWER)
                if not h.records[uid] then
                    M.submit_history(sid, RankScoreType.POWER, uid, base.combat_power, now,
                        { baseline_zero_seq = true, skip_settlement_check = true })
                end
            end
            if (base.level or 0) > 0 then
                local h = get_history(sid, RankScoreType.LEVEL)
                if not h.records[uid] then
                    M.submit_history(sid, RankScoreType.LEVEL, uid, base.level, now,
                        { baseline_zero_seq = true, skip_settlement_check = true })
                end
            end
        end
    end
end

function M.on_start()
    local st = ensure_state()
    for _, resident in pairs(G.State.residents or {}) do
        if resident.base and resident.base.server_id then
            note_server(resident.base.server_id)
        end
    end
    for sid in pairs(cfg.SERVER_CONFIG) do
        if sid > 0 then note_server(sid) end
    end
    -- 确保预载奖单按名次升序排列
    for _, by_board in pairs(st.settled) do
        for _, by_period in pairs(by_board) do
            for _, entry in pairs(by_period) do
                table.sort(entry.rows, function(a, b) return a.rank_no < b.rank_no end)
            end
        end
    end
    local now = cpp.now_sec()
    M.check_due_settlements(nil, now)
    seed_existing_residents(now)
end

function M.on_second()
    local now = cpp.now_sec()
    local st = ensure_state()
    if now ~= st.last_check_sec then
        st.last_check_sec = now
        M.check_due_settlements(nil, now)
    end
end

function M.on_day()
    M.check_due_settlements(nil, cpp.now_sec())
end

function M.on_week()
    M.check_due_settlements(nil, cpp.now_sec())
end

function M.flush_pending()
    local st = ensure_state()
    local remaining = 0
    for _, job in pairs(st.pending_db) do
        remaining = remaining + 1
        if job.timer then
            cpp.cancel_timer(job.timer)
            job.timer = nil
        end
        if not job.in_flight then
            job.dispatch()
        end
    end
    return remaining
end

-- ==================== 业务事件监听 ====================

local function sync_player_history(uid, now, include_pve)
    local sid = PlayerBase.get(uid, "server_id")
    if not sid or sid <= 0 then return end
    local level = PlayerBase.get(uid, "level") or 0
    local power = PlayerBase.get(uid, "combat_power") or 0
    local power_ver = PlayerBase.get(uid, "power_ver") or 0
    if power_ver > 0 and power > 0 then
        M.submit_history(sid, RankScoreType.POWER, uid, power, now)
    end
    if level > 0 then
        M.submit_history(sid, RankScoreType.LEVEL, uid, level, now)
    end
    if include_pve then
        local f = PlayerFighter.row(uid)
        if f and (f.pve_max_cleared or 0) > 0 then
            M.submit_history(sid, RankScoreType.PVE, uid, f.pve_max_cleared, now)
        end
    end
end

M.events = {
    [EVENT.PLAYER_LOGIN] = function(uid, _, now)
        sync_player_history(uid, now, true)
    end,
    [EVENT.LEVEL_CHANGE] = function(uid, _, _, now)
        sync_player_history(uid, now, false)
    end,
    [EVENT.UPGRADE_CHOSEN] = function(uid, _, now)
        sync_player_history(uid, now, false)
    end,
    [EVENT.PVE_SETTLED] = function(uid, stage_id, _, won, first_clear, now)
        if won and first_clear and stage_id > 0 then
            local sid = PlayerBase.get(uid, "server_id")
            if sid and sid > 0 then
                M.submit_history(sid, RankScoreType.PVE, uid, stage_id, now)
            end
        end
    end,
    [EVENT.PVP_SETTLED] = function(uid, target_uid, _, won, is_revenge, now)
        M.record_pvp_win(uid, target_uid, won, is_revenge, now)
    end,
}

-- ==================== 客户端协议接口（2401~2408） ====================

local function count_unclaimed(uid)
    local st = ensure_state()
    local umap = st.user_rewards[uid]
    if not umap then return 0 end
    local n = 0
    for _, row in pairs(umap) do
        if (row.claimed_at or 0) == 0 then n = n + 1 end
    end
    return n
end

local function has_unclaimed_for(uid, bid, pid)
    local st = ensure_state()
    local umap = st.user_rewards[uid]
    local row = umap and umap[reward_key(bid, pid)]
    return row ~= nil and (row.claimed_at or 0) == 0
end

local function decorate_entry(item, gold)
    local resident = G.State.residents and G.State.residents[item.user_id]
    local base = resident and resident.base
    return {
        rank_no = item.rank_no,
        user_id = item.user_id,
        name = base and base.name or ("玩家#" .. tostring(item.user_id)),
        species_id = base and base.species_id or cfg.CONST.TUANTUAN_ID,
        level = base and base.level or 1,
        score = item.score,
        reached_at = item.reached_at,
        gold = gold or 0,
    }
end

local function copy_tiers(tier_id)
    local out = {}
    for i, t in ipairs(cfg.RANK_TIERS[tier_id] or {}) do
        out[i] = { rank_from = t.rank_from, rank_to = t.rank_to, gold = t.gold }
    end
    return out
end

-- 2401: C2S_RankPeriods
function M.periods(sess)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local sid = PlayerBase.get(uid, "server_id")
    if not sid or sid <= 0 then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    M.check_due_settlements(sid, now)

    local board_ids = {}
    for bid in pairs(cfg.RANK_BOARDS) do board_ids[#board_ids + 1] = bid end
    table.sort(board_ids)

    local out = {}
    for _, bid in ipairs(board_ids) do
        local board = cfg.RANK_BOARDS[bid]
        local plist = resolve_board_periods(sid, board, now)
        if #plist > 0 then
            -- 同类多期按期号倒序展示，优先展示最新/当前期
            for i = #plist, 1, -1 do
                local p = plist[i]
                local st_code = period_status(sid, p, now)
                if board.enabled == 1 or st_code == RankPeriodStatus.SETTLED then
                    out[#out + 1] = {
                        board_id = p.board_id,
                        period_id = p.period_id,
                        board_name = p.board_name,
                        score_type = p.score_type,
                        min_score = p.min_score,
                        start_at = p.start_at,
                        end_at = p.end_at,
                        status = st_code,
                        top_n = p.top_n,
                        has_unclaimed_reward = has_unclaimed_for(uid, p.board_id, p.period_id),
                    }
                end
            end
        elseif board.enabled == 1 and board.score_type ~= RankScoreType.PVP_WIN then
            -- 没有活动期时，常驻历史榜仍允许查看实时纪录
            out[#out + 1] = {
                board_id = board.board_id,
                period_id = 0,
                board_name = board.name,
                score_type = board.score_type,
                min_score = board.min_score,
                start_at = 0,
                end_at = 0,
                status = RankPeriodStatus.ACTIVE,
                top_n = board.top_n,
                has_unclaimed_reward = false,
            }
        end
    end

    return "S2C_RankPeriods", {
        periods = out,
        unclaimed_count = count_unclaimed(uid),
        server_time = now,
    }
end

-- 2403: C2S_RankList
function M.rank_list(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local sid = PlayerBase.get(uid, "server_id")
    if not sid or sid <= 0 then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local bid = req.board_id or 0
    local req_pid = req.period_id or 0
    if bid <= 0 then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end

    local now = cpp.now_sec()
    M.check_due_settlements(sid, now)

    local board, p = find_period(sid, bid, req_pid, now)
    if not board then return cpp.ErrorCode.ERROR_RANK_NOT_FOUND end
    if req_pid > 0 and not p then return cpp.ErrorCode.ERROR_RANK_NOT_FOUND end
    if board.score_type == RankScoreType.PVP_WIN and not p then
        return cpp.ErrorCode.ERROR_RANK_NOT_FOUND
    end

    local page = req.page or 1
    if page < 1 then page = 1 end
    local settled_view = req.settled_view == true

    local min_score = p and p.min_score or board.min_score
    local tier_id = p and p.reward_tier_id or board.reward_tier_id
    local top_n = board.top_n
    local pid = p and p.period_id or 0
    local start_at = p and p.start_at or 0
    local end_at = p and p.end_at or 0
    local st_code = p and period_status(sid, p, now) or RankPeriodStatus.ACTIVE

    if settled_view then
        if not p then return cpp.ErrorCode.ERROR_RANK_NOT_SETTLED end
        local settled = get_settled(sid, bid, pid, false)
        if not settled or not settled.settled then
            if st_code == RankPeriodStatus.SETTLING then
                return cpp.ErrorCode.ERROR_RANK_SETTLING
            end
            return cpp.ErrorCode.ERROR_RANK_NOT_SETTLED
        end
        local total = #settled.rows
        local max_page = math.max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
        if page > max_page then page = max_page end
        local first = (page - 1) * PAGE_SIZE + 1
        local last = math.min(total, first + PAGE_SIZE - 1)
        local entries = {}
        for i = first, last do
            local r = settled.rows[i]
            entries[#entries + 1] = decorate_entry(r, r.gold)
        end
        local mine = settled.by_uid[uid]
        local my_status = {
            ranked = mine ~= nil,
            rank_no = mine and mine.rank_no or 0,
            score = mine and mine.score or 0,
            reached_at = mine and mine.reached_at or 0,
            reward_gold = mine and mine.gold or 0,
            claimed_at = mine and mine.claimed_at or 0,
        }
        return "S2C_RankList", {
            board_id = bid,
            period_id = pid,
            settled_view = true,
            board_name = board.name,
            score_type = board.score_type,
            min_score = min_score,
            start_at = start_at,
            end_at = end_at,
            status = RankPeriodStatus.SETTLED,
            board_ver = 0,
            page = page,
            page_size = PAGE_SIZE,
            total_entries = total,
            entries = entries,
            my_status = my_status,
            tiers = copy_tiers(tier_id),
            server_time = now,
        }
    end

    -- 实时榜：从 C++ Boost.MultiIndex O(log N + K) 读取
    local idx_key = (board.score_type == RankScoreType.PVP_WIN)
        and pvp_key(sid, bid, pid)
        or history_key(sid, board.score_type)
    local stats = cpp.rank_stats(idx_key)
    local cur_ver = stats and stats.version or 0
    -- 实时榜版本变化时自动回到第 1 页，避免翻页重复或漏人。
    if (req.board_ver or 0) > 0 and req.board_ver ~= cur_ver then
        page = 1
    end

    local offset = (page - 1) * PAGE_SIZE
    local limit = PAGE_SIZE
    if offset >= top_n then
        offset = 0
        page = 1
    end
    if offset + limit > top_n then
        limit = top_n - offset
    end

    local page_data = cpp.rank_page(idx_key, min_score, offset, limit)
    local total_visible = math.min(top_n, page_data.total_qualified)
    local has_active_prize = p ~= nil and st_code == RankPeriodStatus.ACTIVE
    local entries = {}
    for i, item in ipairs(page_data.entries) do
        local est_gold = has_active_prize and tier_gold(tier_id, item.rank_no) or 0
        entries[i] = decorate_entry(item, est_gold)
    end

    -- 本人状态：第 101 名以外仍返回准确名次，未达门槛显示未上榜与个人纪录。
    local mine = cpp.rank_get(idx_key, uid)
    local my_ranked = mine ~= nil and mine.score >= min_score
    local my_rank_no = my_ranked and mine.rank_no or 0
    local my_gold = (my_ranked and has_active_prize and my_rank_no <= top_n)
        and tier_gold(tier_id, my_rank_no) or 0
    local my_status = {
        ranked = my_ranked,
        rank_no = my_rank_no,
        score = mine and mine.score or 0,
        reached_at = mine and mine.reached_at or 0,
        reward_gold = my_gold,
        claimed_at = 0,
    }

    return "S2C_RankList", {
        board_id = bid,
        period_id = pid,
        settled_view = false,
        board_name = board.name,
        score_type = board.score_type,
        min_score = min_score,
        start_at = start_at,
        end_at = end_at,
        status = st_code,
        board_ver = page_data.version,
        page = page,
        page_size = PAGE_SIZE,
        total_entries = total_visible,
        entries = entries,
        my_status = my_status,
        tiers = copy_tiers(tier_id),
        server_time = now,
    }
end

local function make_reward_record(sid, row, now)
    local board, p = find_period(sid, row.board_id, row.period_id, now)
    return {
        board_id = row.board_id,
        period_id = row.period_id,
        board_name = board and board.name or ("榜单#" .. tostring(row.board_id)),
        score_type = board and board.score_type or 0,
        rank_no = row.rank_no,
        score = row.score,
        reached_at = row.reached_at,
        gold = row.gold,
        claimed_at = row.claimed_at or 0,
        end_at = p and p.end_at or 0,
    }
end

-- 2405: C2S_RankRewards
function M.rewards(sess, req)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local sid = PlayerBase.get(uid, "server_id")
    if not sid or sid <= 0 then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local now = cpp.now_sec()
    M.check_due_settlements(sid, now)

    local st = ensure_state()
    local all = {}
    local unclaimed = 0
    for _, row in pairs(st.user_rewards[uid] or {}) do
        if row.server_id == sid then
            if (row.claimed_at or 0) == 0 then unclaimed = unclaimed + 1 end
            all[#all + 1] = row
        end
    end
    table.sort(all, function(a, b)
        local ua = (a.claimed_at or 0) == 0
        local ub = (b.claimed_at or 0) == 0
        if ua ~= ub then return ua end
        if a.period_id ~= b.period_id then return a.period_id > b.period_id end
        return a.board_id < b.board_id
    end)

    local page = math.max(1, req.page or 1)
    local psize = req.page_size or REWARD_PAGE_DEFAULT
    if psize < 1 then psize = REWARD_PAGE_DEFAULT end
    if psize > REWARD_PAGE_MAX then psize = REWARD_PAGE_MAX end

    local first = (page - 1) * psize + 1
    local last = math.min(#all, first + psize - 1)
    local records = {}
    for i = first, last do
        records[#records + 1] = make_reward_record(sid, all[i], now)
    end

    return "S2C_RankRewards", {
        records = records,
        total = #all,
        unclaimed_count = unclaimed,
        page = page,
        page_size = psize,
    }
end

local function send_error(conn_id, msg_id, code)
    cpp.send_proto(conn_id, "S2C_Error", { request_id = msg_id, code = code })
end

-- 2407: C2S_ClaimRankReward
function M.claim_reward(sess, req, conn_id)
    local uid = sess.user_id
    if not uid then return cpp.ErrorCode.ERROR_NOT_LOGGED_IN end
    local sid = PlayerBase.get(uid, "server_id")
    if not sid or sid <= 0 then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    local bid = req.board_id or 0
    local pid = req.period_id or 0
    if bid <= 0 or pid <= 0 then return cpp.ErrorCode.ERROR_INVALID_ARGUMENT end

    local now = cpp.now_sec()
    M.check_due_settlements(sid, now)

    local settled = get_settled(sid, bid, pid, false)
    if not settled or not settled.settled then
        local _, p = find_period(sid, bid, pid, now)
        if not p then return cpp.ErrorCode.ERROR_RANK_NOT_FOUND end
        if period_status(sid, p, now) == RankPeriodStatus.SETTLING then
            return cpp.ErrorCode.ERROR_RANK_SETTLING
        end
        return cpp.ErrorCode.ERROR_RANK_NOT_SETTLED
    end

    local row = settled.by_uid[uid]
    if not row then return cpp.ErrorCode.ERROR_RANK_REWARD_NOT_FOUND end
    if (row.claimed_at or 0) > 0 then return cpp.ErrorCode.ERROR_RANK_REWARD_CLAIMED end
    if PlayerItems.is_claim_busy(uid) then return cpp.ErrorCode.ERROR_PLAYER_BUSY end

    -- 无数据库测试模式：直接走在线物品发放并更新内存状态
    if not cpp.db_enabled then
        local ok_g, _, why_id = PlayerItems.grant(uid, {{ item_id = cfg.ItemID.GOLD, quantity = row.gold }}, enums.ItemReason.RANK)
        if not ok_g then
            if why_id == cfg.ItemID.GOLD then return cpp.ErrorCode.ERROR_RANK_GOLD_OVERFLOW end
            return cpp.ErrorCode.ERROR_RANK_GOLD_OVERFLOW
        end
        row.claimed_at = now
        local bal = PlayerItems.get(uid, cfg.ItemID.GOLD) or 0
        return "S2C_ClaimRankReward", {
            record = make_reward_record(sid, row, now),
            gold_balance = bal,
        }
    end

    local started, why = PlayerItems.claim_rank_gold(uid, sid, bid, pid, now, function(ok, status, verified)
        if verified and (verified.claimed_at or 0) > 0 then
            row.claimed_at = verified.claimed_at
        end
        -- 断线仅取消回包；核对与同步基线已在 PlayerItems 独立协程内完成。
        if G.State.sessions[conn_id] ~= sess or sess.closing then return end
        if ok and status == "claimed" then
            cpp.send_proto(conn_id, "S2C_ClaimRankReward", {
                record = make_reward_record(sid, row, now),
                gold_balance = verified.gold_balance,
            })
        elseif status == "already_claimed" then
            send_error(conn_id, cpp.MessageId.C2S_ClaimRankReward, cpp.ErrorCode.ERROR_RANK_REWARD_CLAIMED)
        elseif status == "overflow" then
            send_error(conn_id, cpp.MessageId.C2S_ClaimRankReward, cpp.ErrorCode.ERROR_RANK_GOLD_OVERFLOW)
        elseif status == "not_found" then
            send_error(conn_id, cpp.MessageId.C2S_ClaimRankReward, cpp.ErrorCode.ERROR_RANK_REWARD_NOT_FOUND)
        else
            send_error(conn_id, cpp.MessageId.C2S_ClaimRankReward, cpp.ErrorCode.ERROR_INTERNAL)
        end
    end)

    if not started then
        return why == "busy" and cpp.ErrorCode.ERROR_PLAYER_BUSY or cpp.ErrorCode.ERROR_INTERNAL
    end
    return cpp.ErrorCode.ERROR_OK
end

return M
