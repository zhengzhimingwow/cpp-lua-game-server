# 通用物品与奖励

[玩家物品模块](../../scripts/gamesvr/player_items.lua)负责单服在线角色的金币和可堆叠物品。服务端决定发什么、扣什么，客户端仅查询本人的背包和查看结算。经验、体力、已领悟的武器与技能继续使用各自的成长和解锁规则。

## 配置与归属

| 表 | 主键 | 用途 |
| --- | --- | --- |
| `game_cfg_db.s_item` | `item_id` | 名称、持有上限 `max_count`、数量为零时是否展示 `show_zero` |
| `game_cfg_db.s_reward` | `reward_id, item_id` | 奖励包内每个物品的正整数数量 `quantity` |
| `game_svr_db.d_user_item` | `user_id, item_id` | 物品数量 `quantity`，包括金币（`item_id = 1`），每种一行，按 UID 分片 |

直接在 [init.sql](../../sql/init.sql) 维护表结构，在 [cfg_seed.sql](../../sql/cfg_seed.sql) 维护默认配置。创角不创建物品行。金币、香蕉、星星徽章的 ID 分别为 1、3001、3002，读写流程相同。`show_zero` 只接受 0 或 1，默认仅金币设为 1。变更该配置只影响列表展示，不会创建记录或修改余额。

物品和奖励随[静态配置](../architecture/CONFIG_DESIGN.md)整批发布。新增物品配置新 ID、[枚举名](../architecture/CONFIG_DESIGN.md#lua-枚举) `code`、名称和上限，再按需加入奖励包。奖励明细必须引用有效物品，单包数量不能超过持有上限。热更禁止删除已发布的物品 ID。调低上限不会扣除已有余额，消耗仍然有效，增加时按新上限校验。

## Lua 调用

数量使用正整数，列表必须连续。业务必须检查操作结果，成功后才交付对应权益。

```lua
local items = require("gamesvr.player_items")
local ItemID = require("config.brawl_cfg").ItemID
local ItemReason = require("config.enums").ItemReason
local gold = items.get(uid, ItemID.GOLD)
local inventory = items.list(uid)

-- 例如合成消耗 10 金币和 2 根香蕉，获得 1 枚星星徽章
local costs = {{item_id = ItemID.GOLD, quantity = 10}, {item_id = ItemID.BANANA, quantity = 2}}
local gains = {{item_id = ItemID.STAR_BADGE, quantity = 1}}
local ok, credited, item_id = items.exchange(uid, costs, gains, ItemReason.CRAFT)
if not ok then return false, credited, item_id end
return true, credited
```

| 接口 | 行为 |
| --- | --- |
| `get(uid, item_id)` | 返回当前数量。已配置但尚未持有时为 0。未知物品或离线返回 `nil, reason` |
| `list(uid)` | 按 ID 升序返回独立快照，包含数量大于零或配置 `show_zero = 1` 的物品 |
| `check(uid, costs)` | 预查消耗是否足够，不扣除、不预留，实际扣除时再次检查 |
| `grant(uid, gains, reason)` | 发放一批物品 |
| `spend(uid, costs, reason, counter_id)` | 一次扣除所有消耗 |
| `exchange(uid, costs, gains, reason)` | 按原余额验资，再按扣除后的剩余空间检查收入 |
| `reward(uid, reward_id, reason)` | 按配置发放整个奖励包 |

变更原因 `reason` 使用 `ItemReason` 数字枚举。仅 `spend` 使用 `ItemReason.COUNTER` 时必须传有效的 `counter_id`，其他原因省略此参数。相同物品先合并，先校验整批再改内存，中间不挂起。发放、扣除和兑换成功时返回 `true, credited, false`，其中 `credited` 为本次收入列表。失败返回 `false, reason`，余额不足 `insufficient` 或超出上限 `limit` 时第三项为物品 ID。非法列表、物品、数量、奖励包、原因及整数溢出都会拒绝整批操作。余额发生变化后发一次 [ITEMS_CHANGED](../architecture/LUA_EVENTS.md#3-业务事件清单)，按物品 ID 提供变更前后数量。

## 战斗接入

| 奖励包 | 时机 | 默认发放 |
| --- | --- | --- |
| 1 | PVE、PvP 或复仇胜利 | 20 金币和 2 根香蕉 |
| 2 | 战败 | 5 金币 |
| 3 | PVE 首通额外奖励 | 30 金币和 1 枚星星徽章 |

`items.battle` 将首通与胜利包合并，一次到账。战斗已完成时，某个物品空间不足只发能放下的数量，其他物品正常发放。`BattleReward.items` 返回实际到账量，`items_capped` 标记是否发生截断。普通 `grant`、`reward`、`exchange` 仍严格拒绝超限。战报回放只读历史，不会再次发奖。

[客户端协议](../../proto/client/brawl.proto)用 `2301 / 2302` 查询背包。请求为空，角色由连接确定。响应和战斗奖励共用 `ItemAmount`，字段为 `item_id`、`name` 和 64 位 `quantity`。H5 以 BigInt 读取数量。

## 存盘与验证

登录按 UID 一次读取非零物品，挂在 `p.modules.items.records`。首次获得时按需登记快照，保存绝对数量，首次插入和后续覆盖共用一条 UPSERT。扣完保存 0，下一次登录跳过。所有记录沿用玩家分组存盘、失败重试和下线确认。内存中整批校验，数据库按行异步提交，崩溃时可能只有部分行落库。没有跨表事务或重复领取判重，跨服支付和有唯一领奖凭据的玩法仍需专用流程。

[物品单测](../../tests/lua/test_player_items.lua)覆盖重复项、余额不足、整数边界、上限、热更、事件及在途补写。[玩法回归](../../tests/lua/test_brawl.lua)核对首通、PvP、复仇与断线。[临时 MySQL 联调](../../tests/e2e/test_game_config.py)逐场核对实际奖励、背包、配置更新和重启读回。[存盘测试](../../tests/cpp/test_persistence.cpp)覆盖金币扣完、重登跳过零值行和再次获得。验证结果见[开发日志](../SERVER_DESIGN.md#统一物品表)。
