-- 由 sql/cfg_seed.sql 自动生成，禁止手动修改。

---@enum ItemID
local ItemID = {
    GOLD = 1,
    BANANA = 3001,
    STAR_BADGE = 3002,
}

---@enum CounterID
local CounterID = {
    NONE = 0,  -- 物品变更与玩法次数无关
    PVE = 1,
    PVP_TARGET = 2,
    DRAW = 3,
    WEEKLY_DUNGEON = 4,
    EVENT_DRAW = 5,
}

---@enum BehaviorType
local BehaviorType = {
    PVE = 1,
    PVP = 2,
    ITEM = 3,
    LEVEL = 4,
    LOGIN = 5,
    UPGRADE = 6,
}

---@enum RankBoardID
local RankBoardID = {
    POWER = 1,
    LEVEL = 2,
    PVE = 3,
    PVP_WEEKLY = 4,
}

return {
    ItemID = ItemID,
    CounterID = CounterID,
    BehaviorType = BehaviorType,
    RankBoardID = RankBoardID,
}
