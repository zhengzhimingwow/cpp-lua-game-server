-- 枚举严格区分缺失的成员和零值。配置枚举每次从已发布版本取值，允许缓存枚举引用。
local M = {}

---@generic T: table
---@param name string
---@param values T | fun(): T
---@return T
function M.readonly(name, values)
    local function current()
        if type(values) == "function" then return values() end
        return values
    end
    return setmetatable({}, {
        __index = function(_, key)
            local value = current()[key]
            if value == nil then error(("unknown %s.%s"):format(name, tostring(key)), 2) end
            return value
        end,
        __newindex = function() error("read-only enum " .. name, 2) end,
        __pairs = function()
            local entries = current()
            return function(_, key) return next(entries, key) end
        end,
        __metatable = false,
    })
end

function M.reverse(values)
    local names = {}
    for key, value in pairs(values) do
        assert(not names[value], "duplicate enum value " .. tostring(value))
        names[value] = key
    end
    return names
end

return M
