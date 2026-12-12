-- 玩家永久武器库与技能库：登录时按 UID 批量读取，新增领悟先落库确认再更新内存。
local async = require("common.async")
local cfg = require("config.brawl_cfg")
local M = {}

function M.new_init_rows(now)
    return {
        {
            entry_id = cfg.CONST.INIT_WEAPON_ID,
            entry_type = 1,
            obtained_at = now,
        },
    }
end

function M.load(user_id, callback)
    return cpp.db_load_arsenal(user_id, callback)
end

function M.attach(p, rows)
    if type(rows) ~= "table" then return false, "arsenal_invalid" end
    local weapons, weapon_set = {}, {}
    local skills, skill_set = {}, {}
    for _, item in ipairs(rows) do
        local id = item.entry_id
        if item.entry_type == 1 then
            if not weapon_set[id] then
                weapon_set[id] = true
                weapons[#weapons + 1] = id
            end
        elseif item.entry_type == 2 then
            if not skill_set[id] then
                skill_set[id] = true
                skills[#skills + 1] = id
            end
        end
    end
    table.sort(weapons)
    table.sort(skills)
    p.arsenal = {
        weapons = weapons,
        weapon_set = weapon_set,
        skills = skills,
        skill_set = skill_set,
    }
    return true
end

function M.get(user_id)
    local p = G.State.players[user_id]
    if not p or not p.conn_id or not p.arsenal then return nil, "offline" end
    return p.arsenal
end

function M.has(user_id, entry_id)
    local a = M.get(user_id)
    if not a then return false end
    return a.weapon_set[entry_id] == true or a.skill_set[entry_id] == true
end

-- 新增领悟条目：持久化成功（或主键已存在）后再写入在线内存，避免掉档。
function M.add(user_id, entry_id, entry_type, now, timeout_ms)
    local p = G.State.players[user_id]
    if not p or not p.conn_id or not p.arsenal then return false, "offline", 0 end
    if entry_type ~= 1 and entry_type ~= 2 then return false, "invalid_argument", 0 end
    local set = entry_type == 1 and p.arsenal.weapon_set or p.arsenal.skill_set
    if set[entry_id] then return true, "exists", 0 end

    local ok, _, errno = async.await(function(done)
        return cpp.db_insert_arsenal(user_id, entry_id, entry_type, now, done)
    end, timeout_ms)
    if not ok and errno ~= 1062 then
        return false, "db_error", errno or 0
    end
    -- 协程挂起期间角色可能已下线或重登，必须核对仍是同一个在线对象。
    if G.State.players[user_id] ~= p or not p.conn_id then
        return false, "offline", 0
    end
    if not set[entry_id] then
        set[entry_id] = true
        local list = entry_type == 1 and p.arsenal.weapons or p.arsenal.skills
        list[#list + 1] = entry_id
        table.sort(list)
    end
    return true, "ok", 0
end

return M
