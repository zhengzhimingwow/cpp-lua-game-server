# GameSvr Lua 业务事件

[事件总线](../../scripts/common/event.lua)在当前 GameSvr 的 Lua VM 内同步通知订阅者。适合在状态变更后刷新防守快照、采集统计等。需要判断成功才能继续的校验、扣费、入库仍由请求处理器直接调用。事件没有持久化、重试或跨进程投递，监听失败不会回滚已经完成的结算。

`Event.stats()[name]` 返回该事件的累计派发次数、耗时和监听调用统计。一次派发中两个监听失败，`errors` 增加 1，`listener_errors` 增加 2。分钟明细、嵌套耗时和事件名上限见[监控统计](../ops/MONITORING.md#读懂耗时与错误)。

## 1. 订阅一个事件

常驻监听写在[已登记模块](LUA_MODULES.md#1-接入一个新模块)的 `M.events` 普通表里。每个模块对同一事件提供一个函数，参数按[事件名清单](../../scripts/gamesvr/events.lua)传入。下面的模块只记录 PVE 首通。

```lua
local EVENT = require("gamesvr.events")
local M = {}

M.events = {
    [EVENT.PVE_SETTLED] = function(uid, stage_id, replay_id, won, first_clear, now)
        if first_clear then
            cpp.log_info(("PVE first clear uid=%d stage=%d replay=%d time=%d")
                :format(uid, stage_id, replay_id, now))
        end
    end,
}

return M
```

临时监听可在运行期间注册。调用方保存返回的整数句柄，在等待结束、取消或所属会话失效时注销。即使同一个函数注册两次，两个句柄也独立生效。

```lua
local Event = require("common.event")
local EVENT = require("gamesvr.events")

local function watch_logout(uid, callback)
    local id
    id = assert(Event.on(EVENT.PLAYER_LOGOUT, function(player_id, conn_id, reason, now)
        if player_id ~= uid then return end
        Event.off(id)
        callback(conn_id, reason, now)
    end))
    return id
end
```

`Event.once` 在该事件下一次触发时就会消耗句柄，即使参数不匹配、监听抛错或嵌套触发也不会再次调用。按 UID 筛选时使用上例的 `on` 和 `off`。同名监听共享一次遍历，高频的逐玩家处理建议用一个常驻监听按 UID 查表。

## 2. 发布与执行顺序

状态更新完成后调用 `local passed, failed = Event.emit(name, ...)`。参数原样传递，保留整数精度、空值和表引用。多个监听共享的表应当只读。现有业务事件只传标量。

1. 先按初始化顺序执行常驻监听，再按注册顺序执行临时监听。每次派发只查该事件的列表。进入时确定本轮范围，途中新增的监听从下次派发生效，期间注销的监听立即跳过。
2. 嵌套调用立即执行，返回后外层继续。最多同时派发 32 层，再次递归会令发起递归的监听报错。嵌套的计数单独返回。
3. [cpp.call_sync](../../src/script/lua_engine.cpp) 在调用方栈上保护每个监听。监听不能挂起，直接 `coroutine.yield` 会报错，在业务协程中调用 `async.await` 或 `async.sleep` 返回 `false, "not_yieldable"`。需要等待的工作可另行提交，异步结果自行处理。
4. 正常返回均计成功，包括返回 `false`。异常计失败并记录 `[Event]`、事件名、模块名或句柄和调用栈，后续监听继续执行。无人订阅返回 `0, 0`。

事件名必须是非空字符串。非法名称、非函数回调、非运行阶段的 `on`、`once` 或 `emit` 分别返回 `nil` 和 `invalid_event`、`invalid_callback` 或 `not_running`。`off(id)` 成功返回 `true`，句柄无效、已注销或正在热更返回 `false`。

## 3. 业务事件清单

`now` 是服务端 Unix 秒。战斗结算采用战报时间，`won` 表示攻方获胜。每场先处理等级变化，再通知战斗结果。请求校验失败或尚未完成结算时不发战斗结果。

| 常量 | 按顺序传入的参数 | 时机 |
| --- | --- | --- |
| `ITEMS_CHANGED` | `uid, reason, changes, counter_id` | `reason` 使用 `ItemReason`，购买次数附 `CounterID`，其他来源为 `CounterID.NONE`。[资源变更](../systems/ITEMS.md)整批完成后派发一次。每项为 `item_id, before, after`，按物品 ID 升序。战斗中先处理等级变化，再通知物品变化和结算 |
| `BEHAVIOR_CHANGED` | `uid, type_id, changes` | `type_id` 使用 `BehaviorType`。[行为进度](../systems/BEHAVIOR.md)实际变化时，所有命中规则更新后派发一次。按规则号升序返回 `rule_id, period_id, before, after, crossed`，`crossed` 表示本次由未达标变为达标 |
| `PLAYER_LOGIN` | `uid, is_new, now` | 开发登录完成绑定并生成面板后，回包前。重登的 `is_new` 为假 |
| `PLAYER_LOGOUT` | `uid, conn_id, reason, now` | 运行中取消会话任务、解绑在线角色并发起释放后。此时可能仍在存盘。未绑定或重复断连不发 |
| `LEVEL_CHANGE` | `uid, level_before, level, now` | PVE 或 PvP 升级并更新面板后。连升多级只发一次最终等级 |
| `UPGRADE_CHOSEN` | `uid, chosen_id, now` | 武器或技能写库确认、扣减待选次数并更新面板后。保底强化同步完成 |
| `PVE_SETTLED` | `uid, stage_id, replay_id, won, first_clear, now` | 体力、经验和通关进度已更新，异步提交回放正文和摘要前。监听中尚不能查询本场历史回放 |
| `PVP_SETTLED` | `uid, target_uid, replay_id, won, is_revenge, now` | 体力和经验已结算，异步写战报前。机器人对手为 0，复仇对手取自原战报。此时无法保证已能查询回放 |

[防守快照](../../scripts/gamesvr/pvp.lua)订阅登录、升级和选卡。监听读取最新战力、斗士与武库，先更新内存快照，再提交异步 UPSERT。提交被拒或数据库回包失败时记录警告，后续登录、升级或选卡会再次发布。快照写入成功与否不计入同步监听的返回值。

## 4. 生命周期与热更

- 所有模块启动完成并通过最终校验后开放派发。开始停服后停止接收新事件和订阅，取消协程和断开连接时也不会触发业务监听。模块逆序清理后释放临时监听。
- [热更](LUA_MODULES.md#3-指定模块与批量热更)时，管理器一起重建时钟和常驻事件列表。候选模块不得通过运行时 API 增删订阅或派发。派发中调用 `G.reload` 返回 `false, "event_in_progress"`。订阅表格式错误或缺少防守快照或行为计数的必需监听会拒绝启动或整批更新。
- 热更成功后常驻监听随新版本增删或替换。失败保留旧监听。临时句柄和原闭包跨热更保留，应避免长期捕获旧函数。修改 `common.event`、`gamesvr.events`、模块清单或 C++ 绑定需配套重启。

## 5. 验证

```sh
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure -R 'lua_event|module_manager|lua_hot_reload|brawl_m1'
```

[事件测试](../../tests/lua/test_event.lua)覆盖派发顺序、增删、嵌套、异常、协程和停服释放。[进程热更](../../tests/e2e/test_hot_reload.py)验证同一连接上切换和回退监听。[玩法测试](../../tests/lua/test_brawl.lua)按 Protobuf 回包核对事件参数、顺序与快照次数，并模拟战报写入中断线。[临时 MySQL 联调](../../tests/e2e/test_game_config.py)检查实际落库的快照数量和版本。
