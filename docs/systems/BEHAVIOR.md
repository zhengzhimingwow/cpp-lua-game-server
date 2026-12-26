# 玩家行为计数

任务、活动和成就按 `rule_id` 读取进度。玩法只在成功结算时上报一次行为，同一次行为可更新多条规则。例如一次第三关胜利能同时增加每日踢馆次数、本周胜场、活动胜场和永久总场次，还能刷新最高关卡。控制能否进入和扣费请用[玩法次数](COUNTERS.md)。

## 接入一个新行为

以抽奖为例，下面是可在配置库执行的示例，未写入默认种子。先声明行为和字段，再给不同目标各配一行。

```sql
INSERT INTO `s_behavior_type` (type_id, code, fields)
VALUES (7, 'DRAW', 'pool:int,amount:int,is_trial:bool');

INSERT INTO `s_behavior_rule`
    (rule_id, name, type_id, mode, value_field, filters, target,
     reset_type, reset_sec, weekday, schedule_id, enabled)
VALUES
    (701, '每日二号池非试抽抽数', 7, 'sum', 'amount', 'pool=2,is_trial=false', 20, 1, 0, 0, 0, 1),
    (702, '本周单次至少十抽的次数', 7, 'count', '', 'amount>=10', 3, 2, 18000, 1, 0, 1),
    (703, '二三号池单次最多抽数', 7, 'max', 'amount', 'pool>1,pool<=3', 0, 0, 0, 0, 0, 1);
```

正式接入时把类型和规则同步写入种子，按[枚举生成说明](../architecture/CONFIG_DESIGN.md#lua-枚举)生成 `BehaviorType.DRAW`，再按[配置发布流程](../architecture/CONFIG_DESIGN.md#3-数据发布)重载。抽奖成功后调用一次，参数取本次服务端实际结算值。

```lua
local BehaviorType = require("config.brawl_cfg").BehaviorType
local Behavior = require("gamesvr.player_behavior")

-- 示例为二号池一次十连
local ok, result = Behavior.record(uid, BehaviorType.DRAW, {pool = 2, amount = 10, is_trial = false})
```

从零开始时，701 累加 10，702 增加 1，703 更新到 10。返回 `true, 3`，第二个值表示实际改变的规则数。再抽一次同样的十连，703 不变，返回 `true, 2`。新增同一行为的统计目标只需加规则行。无需新增 Lua 分支、玩家字段、数据库表或消息号。

`record` 在停服、玩家离线、行为未配置或字段不匹配时返回 `false, 原因`。调用方应记录失败，避免重跑已经完成的业务结算。计数模块不保存原始流水，不按请求号去重，重复调用会重复累计。重试、回放和未成功的请求不应触发埋点。

## 已有埋点

[玩家行为模块](../../scripts/gamesvr/player_behavior.lua)已订阅以下[游戏事件](../architecture/LUA_EVENTS.md)，对应玩法无需再调 `record`。具体目标见[种子配置](../../sql/cfg_seed.sql)。

| 行为 | 参数 | 默认规则 |
| --- | --- | --- |
| `BehaviorType.PVE` | `stage_id:int,won:bool,first_clear:bool` | 101 日场次、102 周胜场、103 最高通关、104 活动期第三关及以上胜场、105 总场次 |
| `BehaviorType.PVP` | `target_uid:int,won:bool,revenge:bool` | 201 主动挑战真人胜场、202 每日参与乐斗、203 本周乐斗胜利。机器人 UID 为 0 |
| `BehaviorType.ITEM` | `item_id:ItemID,direction:ItemDirection,quantity:int,reason:ItemReason,counter_id:CounterID` | 301 每日踢馆获得金币、302 踢馆购买次数消耗金币。每种物品按实际净变化各报一次，方向为 `GAIN` 或 `SPEND` |
| `BehaviorType.LEVEL` | `level:int,delta:int` | 401 升级后的最高等级。连升多级只上报一次 |
| `BehaviorType.LOGIN` | `is_new:bool` | 501 当日成功登录次数。重登也计入 |
| `BehaviorType.UPGRADE` | `chosen_id:int` | 601 累计领悟次数 |

## 配置规则

- `s_behavior_type` 用正整数 `type_id` 关联规则。`code` 对应 `BehaviorType` 的成员名。上报使用枚举编号，字符串类型名会被拒绝。`fields` 用逗号分隔，支持非负整数 `int`、布尔 `bool` 和字符串 `str`，上报字段和类型必须完全匹配。空声明可以省略第三个参数。
- `s_behavior_rule.filters` 为空则全部命中，多条件用逗号连接且须同时满足。各类型支持 `=` 和 `!=`，整数还支持 `> >= < <=`。布尔写 `true` 或 `false`，字符串直接写值，不加引号，不含逗号。枚举字段支持 `ItemID`、`ItemDirection`、`ItemReason`、`CounterID`，上报传数字，过滤填成员名，例如 `item_id=GOLD,reason=PVE`。配置加载时校验字段、解析条件，运行时只遍历该行为已启用的规则。
- `count` 每次命中加一，`value_field` 留空。`sum` 累加指定整数字段，`max` 保留该字段最大值。进度上限为有符号 64 位整数最大值。`target` 为 0 时只统计，正数表示达标线，达标后继续累计。
- 允许热加行为和规则，从发布后的下一次上报开始统计，不追溯历史。已有行为的类型号和字段声明保持不变。已有规则可以改名、调目标或用 `enabled=0` 停用。停用期间不计数，重新启用仍保留当期进度。修改行为、过滤条件、聚合方式、取值字段或周期配置须另用新规则号，热更会拒绝直接删除旧规则或改变其含义。

| `reset_type` | 周期 | 参数及边界 |
| --- | --- | --- |
| 0 | 永久 | `period_id` 和 `reset_at` 均为 0 |
| 1 | 每日 | `reset_sec` 是服务器本地零点起的秒数，范围 0 到 86399 |
| 2 | 每周 | `weekday` 为周一到周日的 1 到 7，`reset_sec` 同上。例如 1、18000 表示周一 05:00 |
| 3 | 活动每期 | `schedule_id` 引用 `s_behavior_period`，多条规则可共享同一排期 |

未使用的周期参数填 0。日周以本周期开始的 Unix 秒为期号。活动的每一期用独立正整数 `period_id`，区间为 `[start_at, end_at)`，单位为 Unix 秒，同一排期内不能重叠。空档期不计数，查询返回 `active=false` 和零进度。按服务端处理行为的时间判定周期。

## 查询和通知

```lua
local state = Behavior.get(uid, 701)
local entries = Behavior.list(uid, {701, 702, 703})
```

返回快照包含 `rule_id, name, progress, target, reached, active, period_id, reset_at`。批量查询保持传入顺序，限 1 到 100 个互不重复的启用规则。客户端只能用[行为进度查询](../architecture/CLIENT_PROTOCOL.md)读取本人进度。

发生变化时，一次上报的所有进度先更新，再派发一次 `BEHAVIOR_CHANGED(uid, type_id, changes)`。每项包含 `rule_id, period_id, before, after, crossed`，按规则号升序排列。`crossed` 只在本次更新满足 `before < target <= after` 时为真。配置调低目标和周期切换不会补发通知，任务打开时应查询当前进度。任务或活动自行记录领取状态、校验重复领取并发奖。

`d_user_behavior` 每个角色、每条规则只存一行当前快照。登录加载永久和未过期进度，跨周期读取为零，首次变化时才创建或覆盖旧行。沿用[自动存盘](../architecture/PLAYER_DATA_DESIGN.md)，进程异常退出只能恢复已提交数据。

## 下游业务接入：每日/每周任务与成长成就

[任务与成就模块](../../scripts/gamesvr/quest.lua)直接复用 `s_behavior_rule`（按 `s_quest.rule_id` 关联）与 `s_reward`（按 `s_quest.reward_id` 发奖），仅在 `d_user_quest` 记录每个 `(user_id, quest_id)` 的已领期号、失效时间与领取时间戳（全量快照 UPSERT）：

- 分类与重置周期强绑定：`每日任务(1) ↔ DAILY`、`每周任务(2) ↔ WEEKLY`、`成长成就(3) ↔ PERMANENT`，配置热更校验防止跨类混用。
- 老角色对于永久 `MAX` 成就（最高通关关卡、最高等级）在读取进度时自动与当前角色档案取最大值，确保已有老账号升级后无需重打即可领奖。
- 领奖走 `PlayerItems.grant(..., ItemReason.QUEST)`，与排行榜原子领币锁互斥，物品触及上限时不误标已领（一键领取按序发放可容纳的任务并保留超限项待领）。

## 验证

`ctest --test-dir build --output-on-failure -R 'player_behavior|lua_hot_reload|client_protocol'` 覆盖配置扩展、计数、周期、模块热更和协议。实库用例 [test_game_config.py](../../tests/e2e/test_game_config.py) 另验证在线新增活动、回放不重复计数和重启恢复。
