# 玩法次数与周期重置

[玩家计数模块](../../scripts/gamesvr/player_counters.lua)按角色、玩法和对象分别记录免费与付费已用量。玩法先检查条件，在可结算时调用 `use`。客户端只能查询本人额度和确认消费，不能直接修改次数。

副本每日剩余次数由本模块管理。统计每日通关、每周赢几场、累计获得多少金币等任务目标请使用[玩家行为计数](BEHAVIOR.md)。

## 配置

[规则表](../../sql/init.sql) `s_counter` 用 `counter_id` 标识玩法。`scoped = 0` 时全角色共享一个额度，传 `scope_id = 0`。`scoped = 1` 时传入正整数对象 ID，关卡、对手、奖池可以各自计次。对象 ID 由玩法校验，计数器只校验取值范围。查询未用过的对象不建行。

| ID | [默认配置](../../sql/cfg_seed.sql) | 作用范围 | 重置 | 免费 | 付费上限 | 单次价格 |
| --- | --- | --- | --- | ---: | ---: | ---: |
| 1 | 踢馆 | 每关 | 每天 00:00 | 10 | 5 | 10 金币 |
| 2 | PvP 主动挑战 | 每名真人对手 | 每天 00:00 | 3 | 0 | 无 |
| 3 | 每日抽奖示例 | 角色共享 | 每天 05:00 | 1 | 99 | 20 金币 |
| 4 | 周副本示例 | 每个副本 | 周一 05:00 | 3 | 2 | 30 金币 |
| 5 | 限时抽奖示例 | 角色共享 | 每个活动期次 | 3 | 99 | 20 金币 |

踢馆和 PvP 已接入真实结算。每场踢馆仍消耗 10 体力，胜负都计次。机器人和复仇不消耗真人挑战次数。抽奖和周副本提供次数规则与调用示例，尚无对应的奖池、掉落或副本入口。

### 时间规则

- `reset_type = 1` 每天重置。`reset_sec` 是服务器本地零点起的秒数，范围 0 到 86399。`weekday` 填 0。
- `reset_type = 2` 每周重置。`weekday` 从 1（周一）到 7（周日）。例如周日 12:02:03 设 `weekday = 7`、`reset_sec = 43323`。日、周的 `period_id` 为周期开始的 Unix 秒。使用本地日历计算相邻边界，部署机器的时区需一致。
- `reset_type = 3` 按期重置。`weekday` 和 `reset_sec` 填 0。在 `s_counter_period` 给同一个 `counter_id` 配置多个独立的 `period_id`，起止时间均为 Unix 秒。`start_at <= now < end_at` 时开放。相邻两期可以首尾相接，也可以留空档，区间重叠、引用错误或期号重复时拒绝整批配置。空档期查询和使用均返回 `inactive`。示例安排了北京时间 2026 年 12 月、2027 年 1 月两期。

每次查询、预检和使用均按服务端时钟核对周期。切换周期时两类已用量一起归零，未用次数不结转。无需等待零点通知，也无需全服扫描或定时清表。热更上限时保留已用量，余量最低为零。修改重置时间可能改变当前周期，建议在边界调整。活动期号不要复用，新一期应新增配置。

## 玩法调用

`free_limit` 和 `paid_limit` 是两个独立上限，先免费后付费。付费上限为 0 时 `cost_item` 和 `cost_qty` 均为 0，否则填写[物品](ITEMS.md) ID 与单次价格。支付走游戏内物品扣除，变更原因使用 `ItemReason.COUNTER` 并单独传入 `CounterID`。

```lua
local counters = require("gamesvr.player_counters")
local CounterID = require("config.brawl_cfg").CounterID

-- 单个副本的剩余次数
local state, why = counters.get(uid, CounterID.WEEKLY_DUNGEON, dungeon_id)
if not state then return false, why end

-- 抽奖示例。十连还剩 1 次免费时，需玩家确认 9 次合计 180 金币。
local ok, result, quote = counters.check(uid, CounterID.DRAW, 0, 10, confirmed_cost)
if not ok then return false, result, quote end
-- 完成其他玩法校验后再扣次，成功后再交付结果。
return counters.use(uid, CounterID.DRAW, 0, 10, confirmed_cost)
```

- `get(uid, id, scope)` 返回 `period_id`、`reset_at`、`free_used`、`paid_used`、`free_left`、`paid_left` 和 `scope_id`。`list(uid, id, scopes)` 按请求顺序批量查询，并给出配置上限、单价和周期信息。
- `check` 只预检，不预留次数。`use` 重新校验整批请求。成功返回 `true, {free, paid, cost}`。计数器先检查余额，再同步记次、扣物品，物品变化通知发出时次数已更新。
- 需要确认时返回 `false, "confirm_cost", {item_id, quantity}`。玩家确认的总价必须与当前价格完全一致。`limit` 表示超额，`insufficient` 表示余额不足，`overflow` 表示计算超过整数上限。任一校验失败均不扣次、不扣物品。免费够用时即使带了确认也不会扣物品。

## 存盘与验证

`d_user_counter` 的主键为 `(user_id, counter_id, scope_id)`。登录只查 `reset_at` 大于当前时刻的行。首次使用由玩家分组登记快照。存盘同时覆盖期号、结束时间和两类已用量，新周期复用原行。旧快照在途时保留新变更，下线等待确认。历史过期行不加载，同一个对象不会按天增加记录。

计数与物品分别异步落库。异常断电时可能只写入一部分，不能直接承担真实支付或需要严格幂等的领奖业务。实际抽奖发奖也需由玩法处理重复请求和交付。

[单测](../../tests/lua/test_player_counters.lua)覆盖十连、跨日跨周、活动空档、期次边界和在途补写。[实库联调](../../tests/e2e/test_game_config.py)覆盖登录、价格确认、停服重启、过期行过滤与同一期读回。协议见[客户端文档](../architecture/CLIENT_PROTOCOL.md)，验证记录见[开发日志](../SERVER_DESIGN.md#通用计数器与周期重置)。
