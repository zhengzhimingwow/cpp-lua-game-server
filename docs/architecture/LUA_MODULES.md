# Lua 模块注册与生命周期

GameSvr 通过[模块清单](../../scripts/gamesvr/modules.lua)声明启动依赖。[管理器](../../scripts/common/module_manager.lua)负责排序、校验、生命周期、时钟派发和批量热更。[入口](../../scripts/main.lua)保留连接、消息、常驻数据预载和停服存盘等与 C++ 直接交互的接口。

## 1. 接入一个新模块

下面用 `scripts/gamesvr/session_stats.lua` 演示在开服时建立计数器，每个自然分钟记录一次连接数。项目已由[监控模块](../ops/MONITORING.md)统一记录连接数，使用时无需重复注册示例。

```lua
local M = {}

function M.on_init()
    G.State.session_stats = {samples = 0}
end

function M.on_minute(dt)
    local state = G.State.session_stats
    local count = 0
    for _ in pairs(G.State.sessions) do count = count + 1 end
    state.samples = state.samples + 1
    cpp.log_info(string.format("samples=%d minute=%02d connections=%d",
        state.samples, dt.minute, count))
end

return M
```

在清单的返回数组中加入一项即可。若希望在连接处理器之后初始化，写成以下形式。

```lua
{name = "gamesvr.session_stats", deps = {"gamesvr.handler"}},
```

- `name` 是唯一的 Lua 模块名。文件返回普通表。只实现用到的函数，不用修改 `main.lua` 或额外注册定时器。
- `deps` 可以省略。列出需要先初始化的模块。普通工具库可以直接 `require`。两个模块在运行中相互调用时，可在函数中按需 `require`，避免把双方都列为对方的启动依赖。
- `validate` 是可选校验函数，接受模块表，通过时返回 `true`。清单提供 `exports(...)` 检查必需接口。消息处理器另行检查连接回调和全部 `C2S_` 函数。
- `player_key` 取自 [PlayerModule](../../scripts/config/enums.lua)，为每次登录分配独立的 `p.modules[key]`，键在清单中唯一。按依赖顺序加载、跨天、登录，逆序下线、释放。示例和失败处理见[玩家模块管理器](PLAYER_DATA_DESIGN.md#玩家模块管理器)。
- `M.events` 声明常驻业务监听，键为事件名，值为同步函数。启动和热更完成前都会复核监听表。监听返回值被忽略，异常只影响当前监听。参数和示例见 [Lua 业务事件](LUA_EVENTS.md)。
- 管理器先检查整个依赖图，再按清单及依赖数组的顺序进行深度优先加载。依赖先于使用方，共享依赖只加载和初始化一次。清单有空洞、重名、缺少依赖或出现环会终止启动。模块表及回调类型全部验证通过后才执行初始化。
- 依赖图只管理清单中显式声明的关系。清单、依赖或模块名称变化需要重启。接口调用直接使用 `require("模块名")` 返回的表。

## 2. 回调约定

全部回调在游戏主线程同步执行，采用 `function M.on_init()` 形式，无隐式 `self`。正常结束可以不返回值。返回 `false, "原因"` 或抛出异常表示失败。

| 回调 | 时机 | 失败处理 |
| --- | --- | --- |
| `on_init()` | 静态配置就绪、常驻行预载之前。创建本模块状态 | 拒绝启动，只清理此前已初始化成功的模块。失败模块自行释放本次尚未交付的资源 |
| `on_start()` | 预载完成、WebSocket 监听之前。可使用已载入的资料和索引 | 拒绝启动，逆序清理所有初始化成功的模块，包括尚未启动的模块 |
| `on_second(dt)`、`on_minute(dt)`、`on_hour(dt)`、`on_day(dt)`、`on_week(dt)` | C++ 自然时钟跨过相应边界，按依赖顺序派发 | 记录模块名、回调名和错误，继续通知其余模块 |
| `on_reload()` | 所有候选模块载入后按依赖顺序调用，发布前检查现有状态是否可用 | 保留旧表、原时钟与业务事件监听列表 |
| `on_shutdown()` | 停服或启动中断时，按初始化逆序执行一次 | 继续清理其余模块。正常停服仍会断连和存盘，进程退出码为 1 |

`dt` 是服务端本地日历表，含 `year`、`month`、`day`、`hour`、`minute`、`second`、`weekday`、`yday`。同一事件的监听者共享该表，请按只读使用。沿用 [TimerManager](../../src/core/timer.cpp) 的自然时钟。首次 tick 只设置基准，跨过多个同类边界时只派发当前时刻一次。多个边界同时到达时依次触发秒、分、时、日、周。启动和热更时建立监听列表，运行中只访问对应回调的模块。

启用 MySQL 时，[LuaEngine](../../src/script/lua_engine.cpp) 在两个启动阶段之间调用 [PreloadUsers](../../src/script/lua_db.cpp)。离线启动跳过数据库预载，仍执行两个阶段。开始停服时入口先冻结自动存盘变更，取消挂起的协程，再执行模块清理。此后 WebSocket 断连回调和数据库回包仍会访问会话、玩家对象和存盘句柄，请保留它们直至存盘确认。

## 3. 指定模块与批量热更

### 从运行中的服务更新

先部署本次全部 Lua 文件。默认脚本目录为 `scripts`，如果启动时指定了其他目录，就在该目录放置 `reload.list`。清单可以参考[示例文件](../../scripts/reload.list.example)。向已完成启动并支持本功能的 `game_server` 发送 `SIGUSR1`。以下命令假设 `PID` 已设为目标进程号。

```sh
printf '%s\n' gamesvr.brawl gamesvr.pvp > scripts/reload.list.new &&
mv scripts/reload.list.new scripts/reload.list &&
kill -USR1 "$PID"
```

| 需要更新的范围 | 清单内容或信号 |
| --- | --- |
| 单模块 | 只写一行，如 `gamesvr.brawl_engine` |
| 多模块 | 每行一个模块名。无需按依赖关系手工排序 |
| 全部已登记模块 | 只写一行 `*`。当前包括配置转换、通用协程、自动存盘、玩法和监控等 15 个模块 |
| 处理器及数据库配置 | 发送 `SIGHUP`，忽略清单。更新 `gamesvr.handler`，启用 MySQL 时另行[重读配置表](CONFIG_DESIGN.md#3-数据发布)，两项独立判断结果 |

清单必须是 1 到 16,384 字节的普通文件，不能是符号链接。支持空行、行首行尾的空白和 `#` 注释。空清单、路径、重复名称、未知模块、混用 `*` 和模块名都会拒绝整批。运行时清单由本地维护，已加入 Git 忽略规则。多个进程共享脚本目录时也共享该文件，只有收到信号的进程执行更新。

信号处理器只设置标记。主线程下一轮读取清单和脚本，同一种信号在处理前会合并。日志 `[HotReload] Published ...` 列出实际更新顺序，`[HotReload] SIGUSR1 ok=1` 确认成功，`ok=0` 表示失败。先等待本次结果再改写清单或脚本。失败时按日志定位模块、修复文件并重发信号。已经成功发布的版本需要退回时，恢复相应文件后重新发布。

`SIGUSR1` 不发起配置库查询。即使全量热更，`config.brawl_cfg` 也是用当前 C++ 快照重新生成 Lua 配置。更改 `scripts/main.lua`、模块管理器、注册清单、启动依赖或 C++ 绑定时需重启。

### 程序接口

```lua
-- 在主线程调用，返回 true 或 false 和失败原因。
local ok, reason = G.reload({"gamesvr.handler", "gamesvr.brawl"})
```

`G.reload("gamesvr.handler")` 可单独更新，`G.reload("*")` 可更新全部。C++ 通过 `LuaEngine::ReloadModule` 和 `ReloadModules` 走相同流程。只允许服务运行时在主线程发起，挂起协程和热更钩子不能嵌套发起另一批更新。客户端没有热更指令。

### 依赖与回退

1. 按启动依赖顺序筛选清单，只更新选中的模块。未选中的依赖保持已发布版本。若模块在加载时缓存了依赖的某个值或函数，需要把使用方一并列入清单。推荐保存 `require` 返回的根表，调用时再查找函数。
2. 先编译整批 Lua 源文件，再依次载入。新代码顶层 `require` 的已登记模块必须是直接或间接启动依赖。函数内部可继续按需引用其他已登记模块。每个文件返回新的普通表，管理器原地更新原表字段，让同批后续模块看到新依赖，并保持已有引用有效。
3. 全批初检通过后，按依赖顺序执行各候选模块的 `on_reload()`。复核所有已登记模块的必需接口、模块缓存和原有状态表引用，全部通过才一起切换时钟与常驻业务监听列表。临时订阅继续持有原回调。不会重新执行 `on_init` 或 `on_start`。已挂起的协程仍从原来的等待点恢复。
4. 主线程在同一次调用中完成上述步骤。任一文件加载、接口检查或钩子失败，恢复模块导出、模块缓存、全局表及 `G.State` 第一层字段，保留原监听列表。替换已有的会话表、玩家表或存盘状态表也会被拒绝。

**回退边界。** 框架只保留根表的浅快照。模块顶层和 `on_reload` 应仅构造和检查候选接口。直接改写玩家对象内部字段、注册定时器、发送网络消息、写文件或写数据库等副作用无法自动撤销。更新需迁移已有数据结构时，先安排数据迁移和重启。

## 4. 回归

```sh
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure -R 'module_manager|player_modules|player_items|player_counters|player_behavior|module_lifecycle|lua_event|lua_hot_reload'
```

[管理器测试](../../tests/lua/test_module_manager.lua)覆盖无效依赖、菱形依赖、部分初始化失败、时钟异常、热更回退和逆序清理。[宿主测试](../../tests/cpp/test_module_manager.cpp)检查失败后重建 VM 和重复停服。[进程测试](../../tests/e2e/test_module_lifecycle.py)在临时副本中启动服务，验证真实握手、秒回调、SIGHUP、SIGTERM 和故障退出码。

[批量热更进程测试](../../tests/e2e/test_hot_reload.py)使用同一 WebSocket 会话切换模块，覆盖逆序清单、后续单独更新依赖、整批失败恢复、修复重试和全量更新。[实库联调](../../tests/e2e/test_game_config.py)验证 Lua 热更不会发布尚未加载的数据库配置。[存盘测试](../../tests/cpp/test_persistence.cpp)验证异步存盘期间同时更新自动存盘与玩家模块。
