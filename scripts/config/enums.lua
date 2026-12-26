-- 固定的业务约定。随配置扩展的 ItemID、CounterID、BehaviorType 由 brawl_cfg 发布。
local Enum = require("common.enum")

---@enum PlayerModule
local PlayerModule = {
    BASE = "base",
    FIGHTER = "fighter",
    ARSENAL = "arsenal",
    ITEMS = "items",
    COUNTERS = "counters",
    BEHAVIOR = "behavior",
    BRAWL = "brawl",
    PVP = "pvp",
    RANK = "rank",
    QUEST = "quest",
    MAIL = "mail",
}

---@enum ItemReason
local ItemReason = {
    PVE = 1,
    PVP = 2,
    REVENGE = 3,
    COUNTER = 4,
    QUEST = 5,
    CRAFT = 6,
    RANK = 7,
    MAIL = 8,
}

---@enum ItemDirection
local ItemDirection = { GAIN = 1, SPEND = 2 }

---@enum RewardID
local RewardID = { WIN = 1, LOSS = 2, FIRST_CLEAR = 3 }

---@enum ResetType
local ResetType = { PERMANENT = 0, DAILY = 1, WEEKLY = 2, PERIOD = 3 }

---@enum BehaviorMode
local BehaviorMode = { COUNT = "count", SUM = "sum", MAX = "max" }

---@enum RankScoreType
local RankScoreType = { POWER = 1, LEVEL = 2, PVE = 3, PVP_WIN = 4 }

---@enum RankScheduleType
local RankScheduleType = { FIXED = 1, WEEKLY = 2 }

---@enum RankPeriodStatus
local RankPeriodStatus = { ACTIVE = 1, SETTLING = 2, SETTLED = 3, UPCOMING = 4 }

---@enum QuestCategory
local QuestCategory = { DAILY = 1, WEEKLY = 2, ACHIEVEMENT = 3, MAIN = 4 }

---@enum MailType
local MailType = { SYSTEM = 1, RANK_REWARD = 2 }

return {
    PlayerModule = Enum.readonly("PlayerModule", PlayerModule),
    ItemReason = Enum.readonly("ItemReason", ItemReason),
    ItemDirection = Enum.readonly("ItemDirection", ItemDirection),
    RewardID = Enum.readonly("RewardID", RewardID),
    ResetType = Enum.readonly("ResetType", ResetType),
    BehaviorMode = Enum.readonly("BehaviorMode", BehaviorMode),
    RankScoreType = Enum.readonly("RankScoreType", RankScoreType),
    RankScheduleType = Enum.readonly("RankScheduleType", RankScheduleType),
    RankPeriodStatus = Enum.readonly("RankPeriodStatus", RankPeriodStatus),
    QuestCategory = Enum.readonly("QuestCategory", QuestCategory),
    MailType = Enum.readonly("MailType", MailType),
}
