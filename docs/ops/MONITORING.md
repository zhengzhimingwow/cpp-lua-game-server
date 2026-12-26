# GameSvr 监控统计

[监控模块](../../scripts/gamesvr/monitor.lua)按进程统计。每个自然分钟写一行 `[Monitor]` 汇总，再按消息号和事件名输出本轮有调用的明细。无需启用 MySQL 或开放额外端口。

## 查看一次累计统计

首次部署需要配套更新程序和 Lua 脚本并重启。**只向已启动并开始监听的新版进程发送信号**，旧版未注册 `SIGUSR2`，收到后可能退出。将 `PID` 设为目标 GameSvr 进程号，在服务工作目录执行。

```sh
kill -USR2 "$PID"
grep -hF '[Monitor]' logs/gamesvr_*.log | tail -30
```

信号处理器只设标记，主线程在下一轮处理请求并刷新日志。连续信号可能合并。以下节选来自临时 MySQL 实例上一次开发登录。

```text
[Monitor] scope=total elapsed_ms=144 sessions=1 online=1 loading=0 closing=0 lua_bytes=389259 async_pending=0 dirty=0 db_enabled=1 db_pending=0 db_peak=5 db_workers=4 busiest_worker=-1 busiest_pending=0 messages=1 message_errors=0 events=1 event_errors=0
[Monitor][Message] scope=total id=2001 name=C2S_DevLogin count=1 errors=0 total_us=220 avg_us=220.00 max_us=220
[Monitor][Event] scope=total name=player.login count=1 errors=0 total_us=37 avg_us=37.00 max_us=37 listeners=1 listener_errors=0
```

| scope | 计数和耗时的统计范围 |
| --- | --- |
| `minute` | 从模块启动或上次分钟采样至今。输出后重新统计，包括重新计算最大值 |
| `total` | 本次运行以来的累计值。查看不影响分钟统计，Lua 模块热更保留计数 |
| `shutdown` | 停服时输出最后一个未满的窗口。此时已取消协程，尚未关闭所有连接、排空 DB 任务 |

`elapsed_ms` 使用单调时钟。首个窗口可能不足一分钟，需要每秒消息数时用 `messages * 1000 / elapsed_ms`，跳过时长为零的窗口。

## 读懂汇总

下列字段是采样时的值，只有 `db_peak` 记录历史峰值。采样遍历会话、加载中和活动的玩家、脏记录及分片，不遍历全部离线角色。

| 字段 | 含义 |
| --- | --- |
| `sessions` / `online` | WebSocket 会话总数（含未登录）和已完成加载且仍绑定连接的玩家数 |
| `loading` / `closing` | 已占用加载名额的玩家和已解绑、尚未完成释放的玩家。两者均不计入在线人数 |
| `lua_bytes` | Lua 虚拟机当前分配的字节数，包含待回收对象。采样不会强制 GC，进程 RSS 需另行查看 |
| `async_pending` / `dirty` | 运行或等待中的协程任务数、自动存盘尚未确认干净的记录行数。一个玩家可能有多行 |
| `db_enabled` / `db_workers` | 是否启用 DBProxy、工作线程数。禁用时积压和峰值均为 0 |
| `db_pending` / `db_peak` | DBProxy 已接收、尚未派发回调的任务数及本次 DBProxy 启动以来的峰值，包含排队、执行中和等待主线程取回的结果 |
| `busiest_worker` / `busiest_pending` | 当前积压最多的分片编号（从 0 开始）及其任务数。全部空闲时为 -1 和 0 |

例如样例里的 `db_peak=5 db_pending=0` 表示曾有 5 个任务未派发，采样时已处理完。若积压持续增长，可对比分片间的分布，并结合慢帧日志检查主线程是否来得及处理回调。

## 读懂耗时与错误

- `messages` 和 `message_errors` 统计进入 [C++ 消息分发](../../src/script/lua_protocol.cpp)的次数及同步返回非 `ERROR_OK` 的次数。包含协议解析错误，未知消息号合并到 `id=0`。耗时覆盖同步处理，排除异步等待、协程恢复后的处理和网络往返。
- `events` 包含有效的 [Event.emit](../architecture/LUA_EVENTS.md)，没有监听的派发也计一次。`event_errors` 按至少有一个监听失败的派发次数计算。明细中的 `listeners` 和 `listener_errors` 分别按实际调用和失败的监听次数计算。
- 两类明细都有 `count`、`errors`、`total_us`、`avg_us`、`max_us`。耗时单位为微秒，单次达到 50 毫秒会另写慢消息或慢事件警告。嵌套调用的耗时也计入外层，不能将消息和事件耗时相加估算主线程忙碌时间。
- 每个 VM 单独保留前 64 个符合条件的事件名，每个最长 64 字节，只含字母、数字、点、下划线或连字符。其余归入 `*`。使用固定事件名，把 UID 等变化值作为参数传递。

## Lua 读取

```lua
local monitor = require("gamesvr.monitor")
local s = monitor.snapshot()
local login = s.messages[cpp.MessageId.C2S_DevLogin]
local event = s.events["player.login"]
local worker0 = s.db.workers[1]
```

`snapshot()` 返回独立的累计快照，未出现的消息和事件为 `nil`。汇总次数对应 `message_count`、`message_errors`、`event_count`、`event_errors`。数据库字段在 `s.db` 中，含布尔值 `enabled`、`pending`、`peak_pending` 和按分片顺序排列的 `workers` 数组。只需查看数据库时可调用 `cpp.db_stats()`。业务代码不要调用内部的 `cpp.take_message_window()` 或 `Event._take_window()`，它们会取走当前分钟的明细。

## 验证

`ctest --test-dir build --output-on-failure -R 'monitor|player_modules|client_protocol'` 覆盖窗口切换、错误计数、热更、玩家上下线、无数据库启动和信号采样。临时 MySQL 下的 [DBProxy 测试](../../tests/cpp/test_db_proxy.cpp)、[持久化测试](../../tests/cpp/test_persistence.cpp)和[登录联调](../../tests/e2e/test_game_config.py)分别验证分片峰值、积压排空和登录后按需查看。验证结果见[开发日志](../SERVER_DESIGN.md#单服监控统计)。
