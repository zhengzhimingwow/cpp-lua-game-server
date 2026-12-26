# 高性能 C++ / Lua 分布式游戏服务端架构设计文档

> C++ 负责主循环、网络、DBProxy、动态表登记和号段发号器，Lua 负责业务状态、通用自动存盘与热更新。第 4.4 至 4.8 节介绍数据库和存盘接口，第 5 章介绍分段 ID。账号鉴权、客户端登录和分布式组网进度见第 9 章。

## 维护入口

当前运行的是单进程 `game_server`。第 1、2、6、7 章描述目标架构，第 9 章标出实现进度，第 10 章保留各阶段的决策和验证记录。查看历史示例时，请先核对相应章节的现行接口。

| 遇到的问题 | 从哪里开始 |
| --- | --- |
| 哪些逻辑使用协程，超时和断线由谁处理？ | [按需协程调度](#32-单线程主循环--lua-协程调度模型)和[玩家生命周期](architecture/PLAYER_DATA_DESIGN.md#3-玩家生命周期) |
| 客户端如何通过 WebSocket 接入，新增 Protobuf 消息和错误码要改哪里？ | [客户端消息开发指南](architecture/CLIENT_PROTOCOL.md) |
| 如何注册 Lua 模块、声明启动依赖和订阅自然时钟？ | [Lua 模块注册与生命周期](architecture/LUA_MODULES.md) |
| 如何订阅登录、下线、升级、选卡和战斗结果？ | [Lua 业务事件](architecture/LUA_EVENTS.md) |
| 如何配置物品和奖励包，批量发奖或扣除资源？ | [通用物品与奖励](systems/ITEMS.md) |
| 如何查询 PVE 和 PvP 历史回放？战报保留多久？ | [历史回放与过期清理](systems/BRAWL_MVP_DESIGN.md#历史回放与过期清理) |
| 副本、抽奖如何使用免费和付费次数，如何跨日、跨周、换期？ | [玩法次数与周期重置](systems/COUNTERS.md) |
| Lua 业务标识在哪里定义、如何新增枚举？ | [Lua 枚举](architecture/CONFIG_DESIGN.md#lua-枚举) |
| 如何用一个埋点同时更新任务、活动和成就？ | [玩家行为计数](systems/BEHAVIOR.md) |
| 每日任务、每周任务和成长成就如何配置、重置、防重领与一键领奖？ | [行为计数与任务接入](systems/BEHAVIOR.md#下游业务接入每日每周任务与成长成就)和[协议说明](architecture/CLIENT_PROTOCOL.md#2-消息格式与错误处理) |
| 如何连接和维护阿里云私有试玩服？ | [ECS 部署与验证](ops/ECS.md) |
| 如何查看在线人数、Lua 内存、DB 积压和消息、事件耗时？ | [GameSvr 监控统计](ops/MONITORING.md) |
| 怎么指定模块或批量热更，并验证现有连接？ | [热更操作](architecture/LUA_MODULES.md#3-指定模块与批量热更)、[热更新机制](#33-不停机热更新机制规避痛点-1)和[客户端协议测试](../tests/e2e/test_client_protocol.py) |
| 玩家离线后还要查哪些数据？首屏红点需要加载多少数据？ | [加载时机与拆表取舍](architecture/PLAYER_DATA_DESIGN.md#1-设计过程) |
| 如何注册玩家模块？断线后为什么还会拒绝重登？ | [玩家生命周期](architecture/PLAYER_DATA_DESIGN.md#3-玩家生命周期) |
| 客户端进入跨服玩法后，消息还要经过 GameSvr 吗？ | [客户端直连 World](#客户端直连-world) |
| 竞技场和公会同时消耗玩家的荣誉币，谁来扣？ | [多玩法共享道具](architecture/SHARED_ITEM_DESIGN.md) |
| 养成变更后哪些属性要重算？重登能否直接用上次战力？ | [属性与战力计算设计](architecture/ATTRIBUTE_DESIGN.md) |
| 怎么读静态表、添加新表和热更新玩法数值？ | [静态配置表管理](architecture/CONFIG_DESIGN.md) |
| 同分怎么排、跨周怎么结算、离线后怎么领排名奖励？ | [单服排行榜与排名奖励](systems/RANK_DESIGN.md) |
| 内存和数据库不同，如何判断是否漏存？ | [版本确认示例与故障排查](architecture/PLAYER_DATA_DESIGN.md#4-一致性与故障处理) |
| 新增字段或表时要改哪些地方？ | [扩展步骤](architecture/PLAYER_DATA_DESIGN.md#5-扩展步骤)和第 4.8 节 |
| 怎么更新开发库并核对实际表结构？ | 第 4.5 节和[建表与回归](architecture/PLAYER_DATA_DESIGN.md#6-建表与回归) |
| 旧版的整行加载和混合更新为什么移除了？ | [本次拆分记录](#玩家基础资料与钱包拆分) |

---

## 1. 设计目标与历史痛点规避清单

以下目标来自传统 `纯 C++ 单线程 Svr + World` 架构在长线运营中遇到的问题。静态配置已支持热重载，跨服 RPC 和交易流水仍在规划中。

| 传统痛点 | 根因分析 | 本框架规避方案 |
| :--- | :--- | :--- |
| **1. 无法热更新，修小 Bug 必须停服重启** | 业务逻辑全部编译在 C++ 二进制中 | **C++ 底层 + Lua 5.4 业务层**分离；支持 Lua 逻辑模块不停机热重载 + 配置表热重载 + 玩法熔断开关 |
| **2. World 扣道具/发奖与 Svr 同步繁琐，易出现连点刷漏洞** | 异步回调碎片化；资产权威不统一；缺乏操作锁与幂等号 | **Lua 协程化 RPC** 消除回调地狱；严格**单一权威 + 交易锁（防连点）+ 唯一流水号幂等 + 离线邮件兜底**；高频玩法支持资产临时托管 |
| **3. 无合服设计，老服变鬼服空转，运营成本高** | 早期使用单服自增 ID 导致合服冲突；一服一机强绑定 | **区服分段 + 持久化号段发号**（天然全局唯一且对 InnoDB 友好）；网关按 `server_id` 路由支持**多服混布 / 单进程多逻辑服**；从建表起贯彻合服友好铁律 |
| **4. 异步落盘乱序覆盖 / 宕机大面积回档** | 多线程写库无序，仅靠关服写库 | **内存修改 + 字段级脏标记 + 分时错峰异步写库 + 按分片键保序 + 关键资产逻辑同步 + 下线/关服兜底** |

---

## 2. 整体系统拓扑与进程模型

下图展示目标拓扑。当前客户端直接通过 WebSocket 连接单进程 `game_server`，DBProxy 在进程内运行。Gateway 和独立 World 尚未接入。

```mermaid
flowchart TB
    Client["游戏客户端 (WebSocket + Protobuf)"]
    
    subgraph AccessLayer["接入层 (Stateless / 轻量长连接)"]
        GW1["Gateway 1 (路由 / 加解密 / 限流)"]
        GW2["Gateway 2 (支持多逻辑服接入)"]
    end

    subgraph LogicLayer["本服逻辑层 (Stateful, C++框架 + Lua业务)"]
        SvrA["GameSvr 节点 A<br/>(支持承载单服 或 混布多个鬼服 server_id)"]
        SvrB["GameSvr 节点 B"]
    end

    subgraph CrossLayer["跨服玩法层 (按玩法垂直拆分)"]
        W_Arena["子 World: 跨服竞技场"]
        W_Guild["子 World: 跨服公会战"]
        W_Map["子 World: 跨服大世界/活动"]
    end

    subgraph DataLayer["数据持久层"]
        DBProxy["DBProxy (按业务键分片，读写共用 FIFO 队列)"]
        MySQL[("MySQL (业务表、配置表和发号表)")]
        Redis[("Redis (按需可选: 排行榜 / 跨服共享 / 分布式锁)")]
    end

    Client <-->|"本服主连接"| GW1 & GW2
    GW1 & GW2 <--> SvrA & SvrB
    Client <-->|"按需直连目标 World"| W_Arena & W_Guild & W_Map
    GW1 & GW2 -. "可选网关接入" .-> W_Arena & W_Guild & W_Map
    SvrA & SvrB <-->|"内部 RPC（共享道具用 gRPC）"| W_Arena & W_Guild & W_Map
    SvrA & SvrB <--> DBProxy
    W_Arena & W_Guild & W_Map -. "战绩/全局状态" .-> DBProxy
    DBProxy <--> MySQL
    SvrA & SvrB & W_Arena -. "可选" .-> Redis
```

### 各节点职责定义

1. **Gateway（网关服，纯 C++）**
   * 维护客户端 WebSocket 长连接，负责握手、消息收发、加解密、心跳检测和限流。
   * 维护 `session_id -> (server_id, game_svr_node)` 路由表，使**多个低活跃区服可透明混布在同一个 GameSvr 进程或同一台宿主机上**。
2. **GameSvr（本服逻辑服，C++ 框架 + Lua 业务）**
   * 由所属 GameSvr 统一修改玩家数据。基础资料和离线防守快照常驻。斗士、武库、物品、玩法次数和行为进度随玩家登录加载，下线保存确认后释放。
   * 主线程驱动 Lua 业务，DBProxy 工作线程执行数据库请求。
3. **World / 子 World（跨服玩法服，C++ 框架 + Lua 业务）**
   * 复用与 GameSvr 相同的 C++ 底层底座，仅加载对应的跨服玩法 Lua 脚本。
   * 按玩法拆分为独立进程（如 `world_arena`、`world_boss`），故障隔离，高负载玩法可独立扩容。
   * 对外接收 WebSocket 玩法连接，负责入场校验、心跳和限流。客户端入口与内部 RPC 分开监听、分开注册协议，客户端连接只能调用获准的玩法接口。
4. **DBProxy（进程内 C++ 工作线程）**
   * 每个工作线程独占一条 MySQL 连接，主循环通过队列提交请求和派发回调。
   * 同一实例、同一 `user_id` 的读写按提交顺序执行。多个进程之间的资产一致性仍由所属 GameSvr 负责。

---

## 3. 核心架构：C++ 底层框架 + Lua 业务层

### 3.1 职责边界划分

| 执行位置 | 当前职责 | 为什么这样分工 |
| --- | --- | --- |
| C++ 主线程 | WebSocket 异步收发、Protobuf 编解码、主循环、最小堆定时器、发号、Lua VM 和数据库回调派发 | 网络事件、超时和数据库回包依次进入 Lua，避免多个线程同时修改一份玩家状态 |
| C++ DBProxy 工作线程 | 每个线程独占连接，按分片顺序执行 SQL，返回结果 | 隔离数据库等待时间。同一玩家的写入按 UID 分片，创角和进度保存都按语句自动提交 |
| 主线程内的 Lua 5.4 | 会话、创角初值、玩家数据加载和释放、字段变更、存盘调度与确认 | 玩法可独立迭代。耗时计算会拖慢网络和其他回调，大批量工作需要分批执行 |

**已定方案，待实现。** 通用属性引擎放在 GameSvr 的 C++ 主线程。Lua 负责养成规则、原始数据和存盘，按操作批量提交变化。C++ 持有属性来源缓存，合并变更并增量计算最终属性和战力。登录、开战和热更新时的缓存校验见[属性与战力计算设计](architecture/ATTRIBUTE_DESIGN.md)。

[Lua 模块管理器](../scripts/common/module_manager.lua)按 [GameSvr 清单](../scripts/gamesvr/modules.lua)检查依赖并初始化模块。启用 MySQL 时，C++ 在 `OnInit` 与 `OnStart` 之间预载常驻数据。全部模块启动成功后才监听 WebSocket。秒、分、时、日、周事件由 C++ 自然时钟统一驱动，Lua 只派发给实现对应回调的模块。停服按初始化逆序清理。接入示例及失败处理见 [Lua 模块注册与生命周期](architecture/LUA_MODULES.md)。

[业务事件](architecture/LUA_EVENTS.md)在同一个 GameSvr 内同步派发。业务完成状态变更后按事件名通知常驻模块和临时订阅者。C++ 通过 `cpp.call_sync` 隔离监听异常和挂起操作。PvP 防守快照随登录、升级和选卡刷新，战斗结果在内存结算后通知，不等待战报落库。

### 3.2 单线程主循环 + Lua 协程调度模型

当前 [App::Run](../src/core/app.cpp) 在主线程检查热更新请求、派发 DB 回调、推进定时器、刷新日志并统计帧耗，再由 [WsServer::Poll](../src/net/ws_server.cpp) 等待网络事件，驱动握手、异步读写和连接关闭。WebSocket 消息处理和 Lua 回调都在该线程执行。DB 工作线程只访问自己的连接和任务数据。

[监控模块](ops/MONITORING.md)在每个自然分钟输出本轮消息和事件耗时，同时采样连接、玩家、Lua 内存、协程、脏记录和 DBProxy 积压。`SIGUSR2` 只设置请求标记，由主线程输出累计快照并刷新日志。模块热更和查看累计快照均保留当前分钟的计数。

[通用协程模块](../scripts/common/async.lua)在单个 Lua VM 内按需创建任务。普通消息、装备强化一类的内存操作和自动存盘继续走各自的直接调用或回调路径。只有需要按步骤等待结果的流程才进入协程。目前创角和读取斗士档案已接入。每个玩家没有常驻协程，也没有 Actor 消息队列。

| 接口 | 约定 |
| --- | --- |
| `async.run(conn_id, fn, ...)` | 立即执行到第一次等待或结束，传给 `fn` 的是后续参数。返回 `true` 表示成功启动，业务结果由任务内部处理。无效连接返回 `false, "no_session"`，停服期间返回 `false, "stopping"`。服务级任务显式传 `nil` |
| `async.session()` | 在尚有效的连接任务内返回会话对象和连接 ID。服务级任务不绑定玩家 |
| `async.await(submit, timeout_ms)` | `submit(done)` 调用现有异步接口并返回入队结果。拒绝时直接返回 `false, reason`。接单后只挂起该任务，回调的所有参数原样成为返回值，包括中间和末尾的 `nil`。同步完成也可用 |
| `async.sleep(ms)` | 通过单次定时器唤醒，返回 `true`。等待和休眠时长均为正整数毫秒 |
| `async.pending()` | 当前执行或等待中的任务数，含服务级任务 |

例如在连接任务中顺序读取一条已登记的动态记录。查询成功但缺行时 `row` 仍为 `nil`，由业务决定如何处理。

```lua
local async = require("common.async")
local ok, row, errno = async.await(function(done)
    return cpp.db_load_record("d_user_fighter", {user_id = uid}, done)
end, 3000)
```

**恢复和超时**　主线程在 DB 回调或单次定时器中恢复协程。每次等待都有独立标识，恢复前先解除关联，重复回调和迟到结果无法唤醒下一次等待。默认等待 5000 毫秒，可逐次指定。即使 DB 回包先于同帧的定时器派发，达到单调时钟截止时间仍返回 `false, "timeout"`。已入队的工作会继续执行，写入超时后应先核对结果。提交函数只负责发起异步工作，禁止在其中嵌套等待。主栈直接调用等待接口返回 `not_in_task`。

**会话失效**　挂起时保留原会话引用，恢复前检查连接 ID 仍指向该对象。下线时关闭当前会话的挂起任务，停服时停止接单并关闭所有挂起任务。取消会运行 Lua 5.4 的 `<close>` 清理逻辑，等待点后面的业务代码不会继续执行。模块热更后已挂起的调用保留原闭包，调度状态由 `G.State.async` 持有。

**并发边界**　同一连接可有多项等待，普通消息可先完成。需要排他的业务自行保留占位，如登录期间的 `G.State.loading[uid]`。协程只在显式等待时让出执行权，CPU 密集计算仍会占用主线程。未来 gRPC 回包也应先派发回主线程，再完成等待。

### 3.3 不停机热更新机制（规避痛点 1）

[主线程](../src/main.cpp)按信号区分两种更新方式。信号处理器只设置标记，主线程统一进入 `LuaEngine::ReloadModules`，经 `OnReload` 调用 `G.reload`。客户端协议不提供热更新指令。

| 发送给目标进程的信号 | Lua 更新范围 | 数据库配置 |
| --- | --- | --- |
| `SIGUSR1` | 读取脚本目录下的 `reload.list`，每行一个已登记模块名，单独的 `*` 表示全部。结果见 `[HotReload] SIGUSR1 ok=1` 或 `ok=0` | 使用当前配置快照 |
| `SIGHUP` | 仅更新 [gamesvr.handler](../scripts/gamesvr/handler.lua)，忽略清单。结果见 `[HotReload] SIGHUP gamesvr.handler ok=1` 或 `ok=0` | 启用 MySQL 时独立异步重载[静态配置表](architecture/CONFIG_DESIGN.md#3-数据发布) |

[管理器](../scripts/common/module_manager.lua)先按启动依赖排序并编译整批文件，随后原地更新模块根表，执行候选 `on_reload` 并复核接口。成功后一起切换自然时钟回调和常驻业务监听。失败时恢复整批导出、监听声明、模块缓存与状态根表字段。保留原表引用可使已有连接、挂起协程和存盘回包继续使用原对象。临时订阅和已保存的函数引用仍可能执行旧代码。

模块顶层与热更钩子不得依赖框架撤销嵌套对象的修改或外部写入。新增模块、修改启动依赖或改变持久状态结构需要另行部署。清单格式、命令、回退边界和测试见[指定模块与批量热更](architecture/LUA_MODULES.md#3-指定模块与批量热更)。

### 3.4 客户端消息与共享错误码

本机联调连接 `ws://127.0.0.1:9001/`。每条 WebSocket 二进制消息承载一个请求或响应，前 2 字节为大端无符号消息号，其余为 [Protobuf 消息体](../proto/client/messages.proto)。整条消息含消息号最多 1 MiB，无需额外长度前缀。客户端和服务端使用同一份消息定义与[错误码](../proto/client/errors.proto)。

C++ 启动时建立消息号与类型的映射，向 Lua 导出 `cpp.MessageId` 和 `cpp.ErrorCode`。收到完整消息后，[分发层](../src/script/lua_protocol.cpp)检查方向、解析消息并将字段表传给 [OnClientMessage](../scripts/main.lua)。Lua 按请求名调用处理器，收到响应名和字段表时通过 `cpp.send_proto` 回包。处理器也可以自行发送响应并返回 `ERROR_OK`，非零错误码由 C++ 统一回复 `S2C_Error`。

当前已接入二进制回显、应用层心跳、开发登录、战斗、战报和背包查询。WebSocket 的 Ping/Pong 控制帧由网络层处理，不进入 Lua。通过 `cpp.message_stats()` 可以查看各消息号的调用次数、错误数和耗时。详见[客户端消息开发指南](architecture/CLIENT_PROTOCOL.md)。内部共享道具的 gRPC 协议单独管理，实施进度见第 9 章。

---

## 4. 数据持久化与分时落盘架构

遵循**“分级持久化 + 内存脏标记 + 分时错峰异步写库 + 关键资产逻辑同步”**原则。

### 4.1 数据落盘分级策略

下表是规划。当前创角依次写基础行、斗士和初始武库，各语句分别自动提交。在线等级、经验和普通金币按行延迟保存。充值、交易等必须同步确认的场景尚未接入。创角按顺序执行仍可能只成功一部分，具体风险见[玩家数据设计](architecture/PLAYER_DATA_DESIGN.md#为什么拆表后还要拆接口)。

| 数据类别 | 典型场景 | 落盘策略 |
| :--- | :--- | :--- |
| **强一致核心资产** | 充值发货、玩家间交易、拍卖行成交、创角/建公会唯一校验 | **实时 + 逻辑同步**（挂起当前玩家协程并加锁，等待 DBProxy 返回落盘成功后再回包客户端，同步写审计流水） |
| **重要新增对象** | 抽卡获得极品角色/装备、系统发奖邮件 | **内存号段生成 UID + 实时高优异步队列**（尽快落盘降低崩溃回档风险） |
| **高频可变状态** | 经验、等级、普通背包变更、任务进度、体力、坐标 | **内存修改 + 字段级脏标记 + 按行合并、错峰异步落盘** + 下线/切跨服/关服强制兜底 |
| **审计与运营流水** | 货币变动、道具产销、战斗日志 | **异步批量写本地滚动日志文件**，由外部采集器异步入库/数仓（绝不阻塞主业务和主 DB） |

### 4.2 MySQL 建表规范、字段级脏标记与分时错峰

0. **数据库强制规范**：
   * **分库与表前缀**：动态业务库 `game_svr_db` 表名统一以 **`d_`** 开头；静态配置库 `game_cfg_db` 表名统一以 **`s_`** 开头。
   * **DDL 禁止非零默认值。所有业务初值由业务代码显式设置。** 建表时，整数列只能省略默认值或使用 `DEFAULT 0`，字符串列省略 `DEFAULT`。生成的 C++ 行结构只做零值初始化。禁止把初始等级、金币、步长等业务规则写入 DDL、生成器或通用存储模板。
     * 新角色初始等级 1 由 [PlayerBase.new_row](../scripts/gamesvr/player_base.lua) 设置。发号器在首次分配号段时由 [IdAllocator](../src/idgen/id_allocator.cpp) 写入步长 10000。调整新记录初值时修改对应业务代码，已有记录不会自动改变。
   * **一张动态表只对应一个 C++ 行结构体。** [sql/init.sql](../sql/init.sql) 是构建时唯一的列定义来源。禁止在 C++、Lua 或额外配置里手工复制完整列清单。生成、存盘和加列流程见第 4.8 节。
   * **更新已有记录时，只按表的完整主键定位。** 所有现有和新增业务表的手写 SQL、生成代码及自动存盘都遵循此规则。
     * 单列主键只传该 ID。更新 `d_user` 只用 `WHERE user_id = ?`。若公会表以 `guild_id` 为主键，则只用 `WHERE guild_id = ?`。不得追加区服、账号或所属玩家等非主键字段来校验归属。
     * 复合主键必须传齐全部主键列。只有 `server_id` 本身属于主键时，才用它定位记录。
     * 业务层负责归属和权限。DBProxy 按分片键选择队列，SQL 按主键定位记录。第 5.2 节发号时比较旧上限和步长是为了控制并发，记录键仍为 `(server_id, biz_type)`。
   * **字段类型白名单**：所有表字段**严格只允许使用 `VARCHAR`、`INT`、`BIGINT`**，禁止使用 `DATETIME`、`TIMESTAMP`、`BLOB`、`TEXT`、`FLOAT/DECIMAL` 等其他类型（所有时间统一用 `BIGINT` 存储 **UTC Unix 时间戳**）。
   * **全球化多区域部署时间规范（国服 / 韩服等独立机房部署）**：
     * 数据库与协议层统一存储和传输 **Unix 时间戳（`BIGINT`，秒/毫秒）**，避免数据库 `DATETIME/TIMESTAMP` 时区转换问题。
     * 同一套服务端代码按发行地区独立部署（如国服机房 `TZ=Asia/Shanghai`，韩服机房 `TZ=Asia/Seoul`），不混服；业务层的跨天/跨周/活动定时与日志时间直接使用所在机房的系统本地时区（线程安全 `localtime_r`），运维层面统一保障机房/容器 `TZ` 配置一致。
1. **模块拆分与存储**：
   * 玩家基础数据和进度存 `d_user`，金币和其他堆叠物品统一存 `d_user_item`，玩法已用次数存 `d_user_counter`，任务、成就和活动的行为进度存 `d_user_behavior`。按[数据生命周期](architecture/PLAYER_DATA_DESIGN.md#按数据生命周期拆表)决定启服、登录或按需加载。
2. **动态表快照与错峰存盘（已实现）**
   * 每条已登记记录首次变化时，注册 180 至 240 秒随机延时的一次性定时器。重复变更共用同一个期限，干净的记录无需定时器。
   * 每条记录通过 `dirty_fields` 只跟踪变化字段的版本与原值。同一行的多个脏字段合并成一次写入。定时器、写入中的快照和失败次数按记录管理，回包逐字段确认。
3. **DBProxy 保序（已实现）**
   * 读写统一按 `shard_key % worker_count` 分片。玩家关联的各表都使用该玩家的 ID，公会或区服独立数据可选用公会 ID 或区服 ID。各分片串行执行，单个快照只更新一行。
4. **优雅关服**
   * 先冻结所有已跟踪记录的变更，再提交所有尚未在写的脏记录。等待回包期间保留 Lua VM，确认结果后再关闭队列。详见第 4.8 节。

### 4.3 关于 Redis 的克制原则

* **默认架构（两层最简）**：核心持久化直接采用 **`GameSvr 进程内存 ↔ DBProxy ↔ MySQL`**，不引入 Redis 作为玩家数据中间缓存层，避免维护三层状态一致性带来的隐蔽回档 Bug 和高昂内存成本。
* [单服排行榜](systems/RANK_DESIGN.md)由 GameSvr 主线程基于 C++ `Boost.MultiIndex` 维护单服内存名次，MySQL 持久化历史达成顺序、周榜有效首胜与固定奖单。跨服排行、分布式锁和跨服在线路由表可按需使用 Redis。共享道具的跨进程请求统一使用 gRPC，Redis Streams 仅可选用于提交后的变更通知。交易结果以所属 GameSvr 持久化的流水为准。
* **异常退出风险**包括等待定时器、排队和重试期间尚未确认的进度。180 至 240 秒是正常情况下的首次存盘延时，故障时等待时间可能更长。不能接受回档的操作需单独设计持久化与恢复流程。

### 4.4 GameSvr 与 World 的数据库访问约定

GameSvr 和 World 可分别创建 `game::db::DBProxy`。World 负责战绩和跨服玩法数据，玩家常驻资料与本服资产由所属 GameSvr 管理。客户端直连 World 后，这一分工保持不变。主线程提交请求，工作线程通过 `MysqlConn` 调用 MySQL。SQL 模板在 C++ 中定义，Lua 和跨服 RPC 只传业务操作与参数。

```cpp
// user_id 同时用于选择队列和定位玩家。
auto status = db.AsyncQuery(user_id,
    "SELECT name FROM d_user WHERE user_id = ?",
    {user_id}, [user_id](game::db::DBResult result) {
        // 主线程根据 result.ok、result.error_code 和 result.data 处理结果。
        // 回调时重新核对 user_id 对应的会话是否还有效。
    });
if (status != game::db::SubmitStatus::kAccepted) {
    // 请求没有入队，调用方当场处理，不会收到回调。
}
```

* **SQL 结构**由 C++ 控制。普通查询和写入使用编译期字面量模板。动态表由 `SnapshotPlan` 从已校验的表描述生成参数化 SQL。Lua 字段名只用于查找登记的列序号，禁止将 Lua 或 RPC 输入直接拼进 SQL。
* **Quote 转义**在 DB 工作线程的执行连接上完成。调用方只传原始的 `SqlParams`，不要预先加引号或转义。整数由 `std::to_chars` 生成十进制文本。字符串由 [`mysql_real_escape_string_quote`](https://dev.mysql.com/doc/c-api/26.10/en/mysql-real-escape-string-quote.html) 按实际字节数和单引号上下文转义，外层单引号由 `MysqlConn` 添加。业务账号沿用 `sql/init.sql` 中的最小权限。
* **模板检查**先于发包。每个 `?` 只能代表一个独立的值，数量必须与参数一致。模板禁止字符串字面量、反斜杠、注释和分号。反引号内只接受字母、数字和下划线。参数中的问号和其他特殊字符只作为数据处理。表名、列名和排序方向必须来自服务端确定的选项。
* **文本协议**通过 [`mysql_real_query`](https://dev.mysql.com/doc/c-api/26.10/en/mysql-real-query.html) 一次发送完整语句。结果按行读取，用 [`mysql_fetch_lengths`](https://dev.mysql.com/doc/c-api/26.10/en/mysql-fetch-lengths.html) 取得每列字节数。长字符串和内嵌 NUL 都按原长度返回，`NULL` 沿用原接口的空字符串约定。游戏日志只记模板、错误码、行数和耗时，不打印展开后的 SQL 或可能含参数的数据库错误详情。
* **动态表存盘**继续按列定义顺序生成部分更新模板。金币和其他堆叠物品使用按完整主键写入绝对数量的 UPSERT，新获得的物品在首次存盘时创建记录。计数器开启 `full_snapshot`，UPSERT 同时提交期号、到期时间和两类已用量。
* **读写和重试**在发送前按语句类型区分。幂等读取走 `Query`，增删改走 `Execute`。模板首个关键字须在 [`TemplateError`](../src/db/mysql_conn.cpp) 的对应列表内。查询断线最多重试一次，在新连接上用原始参数重新转义。执行写入时若返回 `2013`，保留原始错误并重连，禁止自动重放，由业务对账。
* **玩家读写**统一用全服唯一的主键 `user_id`。单个角色的主键查询、进度更新和存盘读回核对都只用 `WHERE user_id = ?`。启服批量加载基础资料时使用 `WHERE user_id > ? ORDER BY user_id LIMIT ?` 分页。业务层处理会话、路由和账号权限，存储层不校验区服归属，也不从 UID 反推当前区服。
* **区服信息**在创角时写入，完整加载时随角色资料返回。发号及按区服和账号查角色仍需 `server_id`。跨服资产操作见第 6 章。

### 4.5 DBProxy 启动配置和队列行为

开发阶段只维护 [sql/init.sql](../sql/init.sql) 中的当前表结构和 [sql/cfg_seed.sql](../sql/cfg_seed.sql) 中的配置初值。

- 新库先执行 `sql/init.sql`，再导入 `sql/cfg_seed.sql`。重复导入种子会覆盖同主键的配置。
- 已有开发库直接增删所涉及的表、字段和索引，同步修改 `sql/init.sql`。需要重建时只删除要重建的表，再执行对应建表语句。删表会清空该表数据。构建只生成代码，重复执行 `CREATE TABLE IF NOT EXISTS` 也不会改变已有表的结构。
- 更新影响运行中读写的结构时，先停服，改表后重新编译并配套更新 Lua 脚本。启用数据库时，默认入口检查 `d_user_item` 是否可读，按 UID 分页加载当前库全部 `d_user` 行，成功后才开始监听 WebSocket 连接。`GAME_SERVER_IDS` 只影响发号预热。

从项目根目录运行以下命令，`GAME_DB_PASSWORD` 由本地环境或部署系统提供。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --parallel 4
GAME_DB_WORKERS=4 ./build/game_server gamesvr 9001 scripts
```

也可以在 `build/` 里运行 `GAME_LISTEN_HOST=127.0.0.1 ./game_server`。CMake 配置时会创建 `build/scripts` 到项目 `scripts/` 的相对符号链接，保留已有目录或链接。两个目录共用脚本和 `reload.list`，日志写入启动目录下的 `logs/`。从其他目录启动时可用第三个参数显式指定脚本目录，例如在 `build/` 下执行 `./game_server gamesvr 9001 ../scripts`。出现 `cannot open scripts/main.lua` 时检查当前工作目录和脚本路径。

| 环境变量 | 默认值 | 行为 |
| --- | --- | --- |
| `GAME_LISTEN_HOST` | `0.0.0.0` | WebSocket 服务监听地址，仅供本机联调时设为 `127.0.0.1` |
| `GAME_DB_PASSWORD` | 未设置 | 未设置时关闭数据库，保留心跳、回显和热更新，角色登录返回 `ERROR_DB_DISABLED`（105）。设置非空密码后启用，显式空值会导致启动失败 |
| `GAME_DB_HOST`、`GAME_DB_PORT` | `127.0.0.1`、`3306` | TCP 地址。若使用本地套接字，设 `GAME_DB_HOST=localhost` 并通过 `MYSQL_UNIX_PORT` 指定套接字路径 |
| `GAME_DB_USER`、`GAME_DB_NAME` | `game_svr`、`game_svr_db` | 游戏进程使用业务账号，拒绝 `root` |
| `GAME_DB_WORKERS` | `4` | 正整数，决定线程数、连接数和分片数 |
| `GAME_DB_KEEPALIVE_SEC` | `30` | DBProxy 空闲探活间隔上限，单位为秒。设为 `0` 关闭主动探活，保留业务请求的断线处理 |
| `GAME_SERVER_IDS` | 未设置 | 可选的逻辑服列表，例如 `1001,1002`。启用数据库后，默认 Lua 入口会异步预热这些区服的 `user` 号段。未配置时首次申请触发预热 |

启用数据库后，所有连接就绪才会加载 Lua 并监听端口。任一连接初始化失败会回收已经启动的线程并退出。每条连接的建立、使用和关闭都在同一个工作线程完成，参见 [MySQL 多线程客户端说明](https://dev.mysql.com/doc/c-api/26.10/en/c-api-threaded-clients.html)。

```text
主线程提交 → 分片键 % N → 对应分片的 FIFO 队列 → 独占连接执行 SQL
工作线程返回结果 → 回包队列 → 主线程 DBProxy::Poll → Lua / C++ 回调
```

* 在创建 DBProxy 的主线程提交任务、调用 `Poll`、读取 `Pending` 和停服。每帧默认派发最多 128 个回调。回调不占用队列锁，可继续提交新任务。
* 同一玩家先写后读时，查询会在前面的写操作结束后执行。写操作失败也会回调，后续请求继续执行。不同分片可以并行，跨分片没有全局执行顺序。多条队列请求不构成数据库事务。
* DBProxy 的请求队列和回包队列均不设任务数上限。同一分片的请求始终按提交顺序排队。`Pending()` 计入排队中、正在执行和已完成但尚未派发回调的任务，在调用回调前扣减。
* 新请求入队后，若该分片待派发的任务达到 1,024 个，记录 `Backlog` 告警，每个分片每 5 秒最多一次。超过阈值仍继续接单。若提交速度长期超过数据库执行或主线程派发速度，内存占用、等待时间和停服耗时都会增长。排查时同时查看分片积压、慢 SQL、回调耗时和进程内存，大结果集仍需分页。
* C++ 提交返回 `kAccepted` 后，每个请求派发一次 `DBResult`。检查 `ok` 后再读查询结果 `data` 或写入影响行数 `affected_rows`。失败可读取 `error_code`，`error` 可能含参数，仅供内部诊断。其他提交结果有 `kNotRunning`、`kInvalidArgument`、`kWrongThread`。

#### 连接字符集与空闲保活

* 建连及重连时设置客户端字符集，默认 `utf8mb4`。执行一次 `SELECT @@SESSION.wait_timeout, @@SESSION.character_set_client, @@SESSION.character_set_connection`，核对客户端与服务端的字符集。如果查询失败或字符集不一致，连接初始化失败。禁止业务代码使用 `SET NAMES`、`SET CHARACTER SET` 等语句单独改变服务端字符集。
* 实际探活间隔取配置值和 [MySQL 会话空闲超时](https://dev.mysql.com/doc/refman/26.10/en/server-system-variables.html#sysvar_wait_timeout)一半中的较小值。无法解析超时数字时使用配置间隔。若链路上的代理会提前关闭空闲连接，应将配置间隔调到代理超时以内并留出余量。
* 队列连续空闲达到间隔后，工作线程释放队列锁并调用 [`mysql_ping`](https://dev.mysql.com/doc/c-api/26.10/en/mysql-ping.html)。新任务和停服信号均可唤醒等待线程。业务请求执行前不额外探活。心跳由工作线程直接执行，不计入 `Pending()`，无需主线程调用 `Poll`。探活失败立即重连一次，仍失败则等下个空闲周期或下一笔业务请求。
* 连接成功日志包含 `protocol=quote`。构建要求 MySQL 头文件和客户端库提供 `mysql_real_escape_string_quote`，CMake 会检查该接口。连接测试通过 `SHOW SESSION STATUS` 验证 `Com_stmt_prepare`、`Com_stmt_execute`、`Com_stmt_close` 均为 0。

### 4.6 Lua 底层读写接口

`cpp.db_load_record` 和 `cpp.db_save_record` 按表名和完整主键操作一条记录。读取只返回主键和标记为 `@save` 的列。业务逻辑通过第 4.7 节的基础资料和物品模块读写，直接写库不会同步常驻数据。

```lua
-- uid 来自已验证的会话
local accepted, reason = cpp.db_load_record("d_user", {user_id = uid}, function(ok, user, errno)
    if not ok then
        cpp.log_error("角色读取失败，错误码 " .. errno)
        return
    end
    if not user then return end  -- 找不到该 UID
    cpp.log_info(string.format("已读取角色 uid=%d level=%d", user.user_id, user.level))
end)
if not accepted then cpp.log_warn("角色读取未入队 " .. reason) end

-- 独立写入示例。不要用它修改已经由 autosave 跟踪的玩家。
local function save_exp(uid, exp)
    return cpp.db_save_record("d_user", {user_id = uid}, {exp = exp}, function(ok, rows, errno)
        if not ok then
            cpp.log_error("角色保存失败，错误码 " .. errno)
        elseif rows == 0 then
            cpp.log_warn("角色保存未改变记录，请核对 UID 和经验值")
        end
    end)
end
```

调用方需分别处理**提交结果**和**数据库结果**。

| 阶段 | 返回值 | 处理方式 |
| --- | --- | --- |
| 提交被拒绝 | `false, reason` | 不会回调。可能为 `db_disabled`、`not_running`、`invalid_argument` 或 `invalid_fields`。保存失败时保留最新快照，避免循环重试。Lua 参数类型错误可能抛出脚本错误 |
| 提交成功 | `true` | 等待主线程回调。提交成功仅表示进入队列 |
| 读取成功 | `true, row, 0` | 无匹配行时 `row == nil`。数值字段使用 Lua 整数 |
| 保存成功 | `true, rows, 0` | 只更新本次传入的列，由 C++ 填充 `updated_at`。不创建角色。零行可能表示数据未变化或角色未匹配 |
| 执行失败 | `false, nil, errno` | 错误码为 0 时也要检查 `ok`。写入执行期间断线返回 2013 时，先核对实际结果，避免重复执行资产变更 |

`cpp.db_save_record` 写入调用方指定的所有列。在线角色的变更由 `common.autosave` 按记录跟踪。

### 4.7 玩家模块接入自动存盘

> 以下是当前调用方式。拆表和拆接口的原因见[设计过程](architecture/PLAYER_DATA_DESIGN.md#1-设计过程)，断线、回包和重登顺序见[玩家生命周期](architecture/PLAYER_DATA_DESIGN.md#3-玩家生命周期)。

[player.lua](../scripts/gamesvr/player.lua) 负责创角、会话绑定、主动保存和下线释放。[player_base.lua](../scripts/gamesvr/player_base.lua) 管理基础资料和进度。[玩家物品模块](systems/ITEMS.md)统一处理金币与堆叠物品。登录按 UID 读取非零物品，每行按 `(user_id, item_id)` 挂接到玩家存盘分组。账号注册、密码/令牌校验与异地顶号释放统一由 [auth.lua](../scripts/gamesvr/auth.lua) 完成，再调用 `player.load(uid)` 绑定会话。WebSocket 握手成功后会创建会话，收发回显和心跳不会自动关联玩家。

```lua
local player = require("gamesvr.player")
local PlayerBase = require("gamesvr.player_base")
local Items = require("gamesvr.player_items")
local ItemID = require("config.brawl_cfg").ItemID
local ItemReason = require("config.enums").ItemReason
local async = require("common.async")
local started, why = async.run(conn_id, function()
    local ok, id, errno = player.load(uid)
    if not ok then
        cpp.log_warn(string.format("加载失败 %s errno=%d", id, errno or 0))
        return
    end
    -- 业务校验通过后修改内存，由自动存盘负责后续写入。
    local updated, reason = PlayerBase.update(id, {exp = 120})
    if not updated then cpp.log_warn(reason) end
    local gold = Items.get(id, ItemID.GOLD)
end)
if not started then cpp.log_warn("任务启动失败 " .. why) end
```

* **会话绑定**时，`player.load(uid, timeout_ms)` 取当前协程绑定的会话。先查常驻表，未知 UID 返回 `false, "not_found"`。[玩家模块管理器](architecture/PLAYER_DATA_DESIGN.md#玩家模块管理器)按依赖加载各模块，复用常驻基础行，异步读取斗士、武库、物品和当前周期次数。缺少斗士档案时拒绝登录，物品缺行视为数量为零。重复加载、已在线或仍在下线存盘的角色返回 `player_busy`。全部成功才绑定会话，返回 `true, uid, 0`。此时 `player.get(uid)` 可取得本次登录对象，`p.modules` 持有各模块独立数据。
* **读取**时用 `PlayerBase.get(uid, "level")` 查询常驻等级，玩家离线后仍可读取。`Items.get(uid, ItemID.GOLD)` 查询在线玩家的金币，离线时返回 `nil, "offline"`。
* **修改**时分别调用 `PlayerBase.update(uid, {level = 2, exp = 120})` 和 `Items.grant(uid, {{item_id = ItemID.GOLD, quantity = 50}}, ItemReason.QUEST)`。前者设置进度，后者增加 50 金币。两次调用独立生效，普通存盘不保证跨表原子性。
* **主动保存**调用 `player.flush(uid)`，遍历该玩家名下所有表的脏记录。各行独立入队，若部分未能入队，返回第一个拒绝原因。已入队的记录继续执行。
* **下线处理**由 `OnClose` 调用 `player.logout`，关闭该玩家的记录组并尽快保存。若旧版本仍在写入，等回包后再补交最新版本。名下各表全部确认后才释放在线对象、物品和存盘句柄。基础行和防守快照由 `G.State.residents[uid]` 继续持有。

当前快照版本只在进程内生效。强制终止进程可能丢失尚未提交的变更。充值和跨服交易仍需第 6 章的独立流水和幂等处理。

### 4.8 动态表通用自动存盘

`scripts/common/autosave.lua` 对已经加载的动态业务记录提供统一的延时更新。玩家、区服和其他业务对象都可以使用。可保存的列在 DDL 中标注，由构建过程生成注册代码。

| 数据 | 落库方式 |
| --- | --- |
| 已有记录中允许延时覆盖的普通状态 | 通过 `SnapshotTable` 登记，按字段标脏，同一行只写变化的列和可选时间戳 |
| `d_user` 的等级、经验 | 按 `user_id` 更新有 `-- @save` 标记的脏列 |
| `d_user_item` 的物品数量 | 按 `(user_id, item_id)` 写入绝对数量，以 `user_id` 分片。每行单独确认 |
| `d_user_counter` 的免费与付费次数 | 按 `(user_id, counter_id, scope_id)` 保存整个周期的使用量。查询不创建记录 |
| `d_user_behavior` 的行为进度 | 按 `(user_id, rule_id)` 保存期号、重置时间和当前进度。过期读零，首次变更时覆盖 |
| `d_id_alloc` | 发号前原子预留并确认上限。禁止登记为延时快照表，防止重启后重发 |
| 创角、新增、删除、扣款、交易与审计流水 | 由业务执行专用写入，按业务要求检查唯一性、事务或幂等。自动存盘不补建已缺失的记录 |
| `s_*` 静态配置 | 每表一个只读 [ConfigTable<Row>](architecture/CONFIG_DESIGN.md)，不参与自动存盘 |

#### 1. 从 DDL 自动生成行结构

CMake 调用 [generate_tables.py](../tools/codegen/generate_tables.py) 读取项目的建表语句，输出 `build/generated/db/tables.gen.h`。修改 DDL 或生成器后执行 `cmake --build build --parallel 4` 即会重新生成。构建无需连接 MySQL。不要手改生成文件。

以下示例来自 [复合主键测试表](../tests/fixtures/autosave_fixture.sql)，只编入测试程序。正式动态表写入 `sql/init.sql`。使用小写表名和列名，每行定义一列，主键单独用一行 `PRIMARY KEY (...)` 声明。当前支持非空有符号 `INT`、`BIGINT` 和 `VARCHAR(n)`。

```sql
CREATE TABLE d_test_state (
    server_id INT NOT NULL,
    entity_id BIGINT NOT NULL, -- @shard
    slot VARCHAR(16) NOT NULL,
    score BIGINT NOT NULL, -- @save
    label VARCHAR(32) NOT NULL, -- @save
    PRIMARY KEY (server_id, entity_id, slot)
) ENGINE=InnoDB;
```

* 列尾的 `-- @save` 允许延时写入。未标记的列仍在完整行中，但不能通过普通存盘更新。包含可写列的动态表自动接入 [TableStore<Row>](../src/db/table_store.h) 和 Lua 快照注册。没有可写列的动态表只生成行结构。静态表按主键生成只读查询和容器清单。发号表保留专用并发控制。
* 默认按主键第一列分片。需要其他分片键时，在对应整数主键列尾标注 `-- @shard`。这两个注释只供构建工具读取，无需给数据库新增列。
* 按第 4.2 节的更新规范，`SnapshotTable::keys` 只登记表的完整主键。例如 `d_test_state` 在不同区服可以有相同的实体和槽位，必须传齐 `server_id`、`entity_id` 和 `slot`。分片键选记录键中的非负整数列。同一玩家的多张表使用相同的玩家 ID 分片。
* 例如 `d_user` 生成 `game::db::generated::DUser`。[UserStore](../src/db/user_store.h) 是 `TableStore<generated::DUser>` 的别名。创建、完整读取、解码和按列保存共用同一个行类型。快照查询只返回键和可写列。示例见 [C++ 底层读写](architecture/PLAYER_DATA_DESIGN.md#c-底层读写)。
* `cpp.snapshot_tables()` 提供表信息。`cpp.db_save_record(name, key, values, callback)` 要求完整的键和非空的可写列子集。未知表返回 `unknown_table`，键不完整或多传键返回 `invalid_key`，空值表、未登记字段或值类型错误返回 `invalid_fields`。整数保持 64 位精度，`VARCHAR` 按登记的字符数限制。
* C++ 按 DDL 顺序合并脏列，生成一条 `UPDATE`，依次绑定列值、可选的 `updated_at` 秒级时间戳和完整主键。表中存在 `updated_at` 时自动维护它。无需枚举所有字段组合。

仅经验和金币改变时，两张表分别提交以下模板，等级不在 `SET` 中。

```sql
UPDATE `d_user` SET `exp` = ?, `updated_at` = ? WHERE `user_id` = ?;
INSERT INTO d_user_item (quantity, updated_at, user_id, item_id) VALUES (?, ?, ?, ?) AS incoming
ON DUPLICATE KEY UPDATE quantity = incoming.quantity, updated_at = incoming.updated_at;
```

#### 2. 在 Lua 跟踪记录

可以将已加载的行交给 `autosave.track`，也可以先用 `cpp.db_load_record` 读取。例子中的 `p` 是已经完成鉴权的玩家。相同的对象引用会把多张表、多条记录归在一起。

```lua
local autosave = require("common.autosave")
local PlayerBase = require("gamesvr.player_base")
local key = {server_id = PlayerBase.get(p.user_id, "server_id"), entity_id = p.user_id, slot = "daily"}
local accepted, reason = cpp.db_load_record("d_test_state", key, function(ok, row, errno)
    if G.State.players[p.user_id] ~= p or not p.conn_id then return end
    if not ok then cpp.log_error("读取失败 errno=" .. errno) return end
    if not row then return end
    local record, why = autosave.track("d_test_state", row, p)
    if not record then cpp.log_warn(why) return end
    p.daily = record
    -- 业务校验通过后提交变更后的值。未变化的字段可以省略。
    local updated, err = autosave.update(record, {score = row.score + 1})
    if not updated then cpp.log_warn(err) end
end)
if not accepted then cpp.log_warn(reason) end
```

* `track(name, row, owner)` 返回记录句柄。使用从数据库读取的完整键和可写字段。重复跟踪相同表和键会返回 `record_busy`。省略 `owner` 时使用 `row` 自身，适合独立的区服记录。异步加载回调中应再次检查对象是否仍然有效。
* 通过 `record.row` 读取数据，通过 `autosave.update(record, changes)` 修改。传入最终值，先校验所有字段，全部合法才修改。直接给行字段赋值会绕过脏标记。禁止同时从其他接口写入同一行的受管列。
* `autosave.flush(record)` 提前提交单条快照，`autosave.flush_owner(owner)` 提交对象名下所有脏记录。`clean` 表示无需写入，`in_flight` 表示已有快照在处理。返回成功只表示入队，各行独立确认，跨表操作没有事务保证。
* `autosave.release(owner, done)` 冻结该对象的变更，立即尝试保存并在全部确认后调用可选的 `done`。没有脏记录时可能同步完成。独立记录用 `autosave.release(row)` 释放，玩家下线由 `player.logout` 统一处理。

#### 3. 确认、重试与停服

* 一次有效变更将记录版本递增一次，只给实际变化的列记下这个版本。相同值不加版本。字段在首次入队前改回原值，撤销该字段的脏标记。最后一个脏字段撤销后取消定时器。
* 每条记录最多有一份正在保存的快照。入队后即使改回原值也保留变更。成功回包只检查本次提交的字段，期间未再修改或当前值已等于确认值的列可以清除。其余列继续标脏。比如经验从 10 改为 20 并入队，随后又改回 10，确认 20 后还要再保存 10。热更同版本模块时状态保留在 `G.State.autosave`。
* 更新零行或执行中断线返回 2013 时，按完整键读回，只核对键和本次提交的列。其他列的变化不影响确认。读取失败会继续优先核对。记录缺失、内容不符、提交或执行失败均保留脏标记，正常运行时按 2、4、8、16、30 秒退避，之后每 30 秒重试。
* 停服依次执行 `OnShutdown`、`WsServer::Stop`、多轮 `OnFlushRecords` 与 `DBProxy::Poll`、`DBProxy::Stop`，最后关闭 Lua 和日志。所有对象共用脏记录集合，包含未绑定玩家的区服数据。首轮提交所有当前可写的脏记录。同一行已有快照在途时，先等回包，再按需核对、补存新版本或重试失败的操作。停服期间每条记录连续失败 3 次后停止重试，其他记录继续保存。未确认记录数写入 `Record snapshots unconfirmed`，进程以状态码 1 退出。

---

## 5. 全局唯一 ID 生成方案（InnoDB 友好 + 合服无冲突）

当前实现位于 `src/idgen/id_allocator.{h,cpp}`。发号器按区服分段，在 MySQL 持久化已分配上限，通过 DBProxy 异步申请号段。

### 5.1 64 位 BIGINT 编码规范

采用有符号 64 位十进制编码 `ID = server_id * 10^12 + local_seq`。区服 ID 范围为 1 至 9,000,000，序号范围为 1 至 999,999,999,999。1001 区第 520 个角色的 ID 为 `1001000000000520`。C++、Lua 和数据库全程使用整数。

**唯一性以业务类型为范围**。同一 `biz_type` 跨区服、跨进程分配不重复，各进程只使用自己成功预留的号段。不同业务类型独立计数，可能有相同数字。需要共用唯一性范围的业务应使用相同的 `biz_type`。多进程实际发出的 ID 没有全局时间顺序。

### 5.2 号段预分配与防重启撞号机制

在 MySQL `game_svr_db` 中建立极简发号表 `d_id_alloc`：

```sql
CREATE TABLE d_id_alloc (
    server_id   INT         NOT NULL,
    biz_type    VARCHAR(32) NOT NULL COMMENT 'user / item / mail / guild / tx',
    max_seq     BIGINT      NOT NULL DEFAULT 0,
    step        INT         NOT NULL DEFAULT 0,
    updated_at  BIGINT      NOT NULL DEFAULT 0,
    PRIMARY KEY (server_id, biz_type)
) ENGINE=InnoDB;
```

1. 首次申请读取 `max_seq` 和 `step`。新号段由发号器显式写入 `kDefaultStep`，当前为 10000。已有号段的步长必须为正数。按主键、旧上限和步长执行条件更新，只有确认修改一行后才能启用号段。并发插入冲突或上限变化时，重新读取并尝试分配，最多额外尝试 3 次。连接使用 [MySQL 自动提交](https://dev.mysql.com/doc/refman/8.4/en/innodb-autocommit-commit-rollback.html)。
2. 当前号段消耗到 80% 时异步申请备用段。若达到阈值时已发完最后一号，则下次用号时再申请。每个键同时最多一个申请。当前号段用完后自动切换到备用段，仍在申请时返回 `pending`。最后一段按剩余容量缩短，用尽后返回 `exhausted`。
3. 进程重启直接申请新段，未使用的旧号和写入结果未知的号段都不再使用。允许产生空号。禁止手工回退已分配上限，恢复数据库或迁移区服时须保留历史最高预留值。
4. 如果某区服已有对应号段的角色，却缺少 `user` 发号记录，自动初始化会返回 `seed_required`。先从可信的历史记录恢复上限，再恢复发号。

### 5.3 Lua 发号和创角

业务类型由代码指定，允许 1 至 32 个小写英文字母、数字或下划线。可在加载配置时调用 `cpp.prepare_ids(sid, "user")` 预热，已有可用号段时返回 `true`，否则返回 `false, reason`。按需发号使用 `local id, reason = cpp.next_id(sid, "mail")`，未成功时 `id` 为 `nil`。遇到 `pending` 时在后续帧重试，申请失败后发号器会等待 1 秒再接受新的申请。主线程不能循环等待。

```lua
-- account 取自已验证的账号。创角接口内部申请 user ID，无需调用 next_id。
local player = require("gamesvr.player")
local async = require("common.async")
local started, reason = async.run(conn_id, function()
    local ok, uid, errno = player.create(sid, account, name)
    if not ok then
        cpp.log_warn(string.format("创角未确认 reason=%s errno=%d", uid, errno))
        return
    end
    local loaded, id = player.load(uid)
    if not loaded then cpp.log_warn("绑定失败 " .. id) end
end)
if not started then cpp.log_warn("任务启动失败 " .. reason) end
```

`player.create(sid, account, name, species_id, timeout_ms)` 通过 `async.await` 等待 `cpp.db_insert_user(base, fighter, arsenal, done)`。C++ 按各自表结构校验字段并分配 UID，拒绝由 Lua 指定主键。[CreatePlayer](../src/db/user_store.h) 把全部创角 INSERT 放进同一 UID 分片的一个任务。[InsertRows](../src/db/mysql_conn.cpp) 先校验整组模板，再按顺序写入 `d_user`、`d_user_fighter` 和 `d_user_arsenal`，每条独立自动提交。全部成功后才发布常驻资料，整组只回调一次。

成功返回 `true, uid, 0`，失败返回 `false, reason, errno`。号段准备中时立即返回 `pending`，可以在后续帧重试。基础行写入失败时跳过后续写入。斗士档案写入失败时保留已提交的基础行，本次创角返回失败。区服内账号重复、斗士档案主键冲突都可能返回 1062。超时或断线只会结束等待，已入队的写入仍可能完成。按[玩家数据设计](architecture/PLAYER_DATA_DESIGN.md#启服与创角如何共用一份基础行)核对后再决定是否重试。

---

## 6. Svr 与 World 跨服通信及资产一致性规范（规避痛点 2）

### 客户端直连 World

**目标架构，尚未实现。** 客户端保留经 Gateway 到 GameSvr 的本服 WebSocket 主连接，进入玩法时按需建立到指定 World 的独立 WebSocket 连接。移动、战斗指令、场景同步和玩法回包在客户端与 World 之间双向传输，均不经过 GameSvr。若部署需要统一入口，也可选择 `Client ↔ Gateway ↔ World`。同一玩法会话只使用一条接入路径。

以下以进入跨服地图为例。入场采用短期一次性凭证，具体协议字段和有效期在实现时确定。

```mermaid
sequenceDiagram
    participant C as Client
    participant G as Gateway
    participant S as GameSvr
    participant W as 目标 World
    C->>G: 申请进入跨服地图
    G->>S: 携带已登录的本服会话
    S->>W: 内部 RPC 校验资格并预留位置
    W-->>S: 对外地址和入场凭证
    S-->>G: 返回入场信息
    G-->>C: 返回入场信息
    C->>W: 新建直连并提交凭证
    W-->>C: 校验并核销凭证，返回场景初始状态
    C->>W: 移动或战斗指令
    W-->>C: 场景同步和玩法结果
```

- **入场。** GameSvr 根据已认证的角色和当前区服申请入场。World 将凭证绑定至 UID、所属区服、本次登录、目标节点和玩法实例。只接受未过期、未使用且登录仍有效的凭证，核销后绑定玩法连接。区服与角色身份取自服务端记录。
- **断线。** 退出玩法或 World 连接中断只解绑该玩法连接，本服角色保持在线。重连时重新申请凭证，恢复原玩法实例时使旧连接失效。本服会话注销或被顶替时，GameSvr 通知 World 撤销旧授权。已提交的交易按原流水继续核对。
- **资产。** World 处理玩法状态，调用所属 GameSvr 的内部 RPC 扣除本服道具或发奖。客户端只提交玩法意图，交易内容由服务端计算。入场和重连都不能重复扣费或发奖。高频消耗的预先托管见第 6.3 节。

### 6.1 资产跨服消耗：单一权威 + 交易锁（防连点刷漏洞）

**多个玩法消耗同一份玩家道具时，统一由所属 GameSvr 校验并扣除。** World 通过异步一元 gRPC 调用 [SharedItemService](../proto/internal/shared_item.proto)，本服商城直接调用相同业务逻辑。展示数量可批量查询，实际消费只需一次 `CostItem`，成功路径无需先查余额。各进程的 `in_flight` 只减少本地连点，跨进程并发由余额行和唯一流水控制。详见[接口和回包规则](architecture/SHARED_ITEM_DESIGN.md#2-哪些操作需要通信)。

```mermaid
sequenceDiagram
    participant C as Client
    participant W as 子 World (玩法服)
    participant S as GameSvr (资产权威)

    C->>W: 申请兑换
    W->>W: 校验玩法条件，保存订单或取回原单
    W->>S: gRPC CostItem（原订单）
    S->>S: 同一事务核对流水、锁定余额并记录扣款结果
    alt 确认已扣款
        S-->>W: 已扣款、扣后数量及版本
        W->>W: 按原单交付一次并持久化结果
        W-->>C: 兑换成功
    else 明确拒绝
        S-->>W: 余额不足等拒绝原因
        W-->>C: 兑换失败
    else 回包丢失或提交结果未知
        W-->>C: 处理中
        W->>S: gRPC QueryTx（原订单）
    end
```

每笔业务只分配一次 `tx_id`。超时或暂时查无记录时保留订单，按原号核对。只有 World 已持久化取消决定、阻止后续交付，GameSvr 才能按原流水取消或退款。详见[异常恢复](architecture/SHARED_ITEM_DESIGN.md#4-已扣款但玩法没有收到结果)。

### 6.2 跨服发奖：幂等去重 + 离线邮件兜底

共享道具使用 [SharedItemService.GrantReward](../proto/internal/shared_item.proto)，按原 `reward_id` 直接计入共享余额，允许离线入账。普通背包奖励另按以下流程处理。
1. World 生成全局唯一 `reward_id`，发送 `GrantReward(reward_id, player_id, items, reason)` 给目标 `server_id` 对应的 Svr。
2. Svr 收到后首先校验 `reward_id` 是否已处理过（内存 LRU + DB 流水去重），防止网络重传导致双倍发奖。
3. **玩家在线**时将奖励入包，**玩家已下线或背包已满**时写入带附件的系统邮件。以 GameSvr 的登录状态判断玩家是否在线，World 连接断开不代表本服角色下线。
4. GameSvr 在同一事务中提交发奖流水和入包或邮件记录，确认后回复 `ACK`。World 重连后按原 `reward_id` 核对结果。

### 6.3 高频消耗玩法的“资产托管（租约）”模式

预先托管仅适用于能明确划出独立额度的场景。多个玩法随时可用的共享余额仍按第 6.1 节处理。以跨服地图的高频补给为例。
* 玩家进入玩法前，向 Svr 发起一次 `LockAndTransfer(items)`，将定量道具从 Svr 背包划出并暂存到 World；
* 玩法进行期间，**World 成为该批临时道具的权威**，所有连点消耗在 World 本地单线程瞬间完成，零跨服通信；
* 玩法结束或异常退出时，World 将剩余数量通过带唯一 `settle_id` 的结算包退还给 Svr（若 World 崩溃，重启后读取托管日志兜底退还）。

---

## 7. 合服友好与鬼服降本设计（规避痛点 3）

### 7.1 鬼服降本：支持多逻辑服混布

* **架构层面解耦物理进程与逻辑区服**：代码里禁止使用全局单例硬编码 `g_server_id`，所有玩家、公会、排行榜、发号器上下文均显式携带 `server_id`。
* **部署策略**：
  * **新服/爆服**：1 个 `server_id` 独占 1 个 GameSvr 进程与独立硬件资源。
  * **老服/鬼服**：运维可将 10~20 个低活跃区服的进程容器混部到同一台宿主机（甚至同一 GameSvr 进程内同时挂载多个 `server_id` 的逻辑上下文），共享同一高配 MySQL 实例，硬件成本直接下降 70%~90%。

### 7.2 从第一天贯彻的“合服友好四条铁律”

1. **ID 全局唯一**：所有主键强制使用第 5 章的区服分段号段生成，合服时直接导入数据零主键冲突。
2. **名称允许冲突处理**：角色名、公会名等全局唯一字段，程序提前支持改名逻辑；合服工具遇到重名时自动追加区服后缀（如 `张三.S1002`）并自动发放免费改名卡。
3. **数据按玩家强归属**：除极少数全服表（公会、榜单）外，95% 业务数据按 `player_id` 独立存储，合服时只需简单迁移合并。
4. **僵尸号清理机制**：明确定义死号规则（如连续 30 天未登录、0 充值、等级低于阈值），合服前自动归档清理，防止冷数据无限膨胀拖垮合服后数据库。

---

## 8. 工程目录结构与技术栈选型

### 8.1 实际技术栈（兼顾 macOS 本地开发与 Linux 线上部署）

* **语言**：C++20（Apple Clang 21 / GCC）+ Lua 5.4.7（内置于 `third_party/lua` 静态编译 `liblua54.a`）
* **构建与调试**：CMake 4.5 + Python 3.9 及以上（生成表结构，仅使用标准库）+ VS Code（`clangd` + `sumneko.lua` + `CodeLLDB`，支持一键 Debug 编译与断点调试）
* **核心组件**：
  * 日志系统：自研零三方依赖双通道 `Logger`（按天滚动运行日志 + 结构化玩家数据审计日志 `audit_YYYY-MM-DD.log`，支持线程安全与 `WARN` 以上即时落盘）
  * [WsServer](../src/net/ws_server.h) 使用 Boost.Beast 和 Asio 在主线程异步处理 WebSocket 连接和二进制消息。构建需要 Boost 1.74 及以上的头文件，本机使用 1.92。
  * C++ ↔ Lua 绑定：手写轻量 C API 绑定（零模板编译膨胀）
  * 数据库：MySQL `26.10.0` + `libmysqlclient`（封装进 DBProxy 异步保序线程池）
  * 客户端消息使用 proto3。构建需要 Protobuf C++ 开发库及配套的 `protoc`，内部 gRPC 协议独立管理。

### 8.2 项目目录规划（按功能划分）

```text
cpp-lua-game-server/
├── CMakeLists.txt               # C++20 构建、Lua、MySQL 探测、Protobuf 与代码生成
├── AGENTS.md                    # 项目开发约定
├── assets/                      # [美术源文件] 企鹅角色素体、兵器原图与参考动图
│   └── art/                     #   characters/ | weapons/ | references/ | README.md
├── client/                      # [H5 游戏客户端] 正式 2D 大乐斗前端
│   ├── index.html               #   正式游戏入口
│   ├── styles/                  #   样式分层（base.css / panels.css / stage.css）
│   ├── js/                      #   前端核心（app.js / net / data / ui）
│   └── battle2d/                #   经典 2D 企鹅战斗渲染引擎、演武场与构建产物 assets/
├── src/                         # [C++20 服务端引擎底座]
│   ├── main.cpp                 #   进程入口与优雅停服
│   ├── core/                    #   主循环、定时器、日志、OpenSSL 密码学、排行榜索引
│   ├── net/                     #   单线程异步 WebSocket 服务
│   ├── db/                      #   MySQL 连接、DBProxy 分片队列、快照与静态表加载
│   ├── idgen/                   #   区服分段号段发号器
│   └── script/                  #   Lua 5.4 VM 与 C++↔Lua 协议/DB/配置绑定
├── scripts/                     # [Lua 5.4 服务端业务逻辑]
│   ├── main.lua                 #   C++ 回调入口、全局状态表 G.State
│   ├── reload.list.example      #   SIGUSR1 批量热更清单示例
│   ├── common/                  #   基础框架（协程、自动存盘、事件、模块、周期、玩家模块）
│   ├── config/                  #   静态配置校验与枚举（brawl_cfg / enums / enum_seed）
│   └── gamesvr/                 #   GameSvr 业务（auth / player* / brawl* / pvp / rank / quest / monitor / handler）
├── proto/                       # [网络通信协议]
│   ├── client/                  #   客户端↔服务端 Protobuf（auth / brawl / quest / rank / messages / errors）
│   └── internal/                #   服务间内部 gRPC 协议
├── sql/                         # [数据库结构与静态配置]
│   ├── init.sql                 #   game_svr_db 与 game_cfg_db 完整建表 DDL
│   └── cfg_seed.sql             #   静态配置表初值种子
├── tools/                       # [构建与资源管线脚本]
│   ├── codegen/                 #   DDL/种子代码生成（generate_tables.py / generate_config_seed.py）
│   └── art/                     #   2D 美术构建（build_2d_assets.py）
├── tests/                       # [自动化测试]
│   ├── cpp/                     #   C++ 单元测试与 DB 集成测试
│   ├── lua/                     #   Lua 业务单元测试
│   ├── e2e/                     #   Python 端到端实库与协议集成测试
│   ├── fixtures/                #   测试专用表结构与 Protobuf 夹具
│   └── web/                     #   H5 浏览器 Playwright 回归测试（test_web_e2e.mjs）
├── deploy/                      # [云端部署配置]
│   └── ecs/                     #   bootstrap.sh / compose.yaml / nginx.conf / systemd
├── docs/                        # [设计文档]
│   ├── SERVER_DESIGN.md         #   总架构、实施路线与开发日志
│   ├── architecture/            #   底层架构专题（属性、协议、配置、Lua 模块/事件、玩家数据、共享道具）
│   ├── systems/                 #   玩法业务专题（大乐斗、物品、计数器、行为计数、排行榜）
│   └── ops/                     #   运维与监控专题（ECS 部署、监控统计）
├── third_party/lua/             # 官方 Lua 5.4.7 源码
└── logs/                        # [运行生成] 按天切分运行日志与审计日志
```

---

## 9. 分阶段实施路线图（Milestones）

战斗美术首轮优化已落地，越王勾践剑已出待审稿，后续复核武器材质与动作关键帧，见[战斗美术验收](systems/BRAWL_MVP_DESIGN.md#战斗美术验收)。


* **Milestone 1：C++ 极简高性能底座 + Lua 虚拟机跑通**
  * [x] Step 1：环境搭建（Homebrew / CMake / MySQL / Navicat / VS Code）、建表脚本 `sql/init.sql`、`CMakeLists.txt` 编通 Lua 5.4.7 静态库
  * [x] Step 2：C++ 单线程主循环底座（`time_util`、`logger` 双通道完备日志、`timer` 最小堆定时器、`app` 主循环与优雅停服）
  * [x] Step 3 完成网络接入，当前由 `WsServer` 在主线程异步收发 WebSocket 二进制消息
  * [x] Step 4 接入 Lua 5.4 虚拟机，支持通过 `SIGHUP` 热更新 `gamesvr.handler` 并保留会话
  * [x] [云数据库公网直连](ops/ECS.md#mysql-公网直连)，按实例配置 MySQL 监听地址，TCP 强制 TLS，游戏与网页继续使用私有入口
  * [x] [阿里云私有试玩](ops/ECS.md)，Ubuntu Release 构建、独立 MySQL、systemd 游戏服和 Nginx H5 同源入口
  * [x] [云端初始化编码](ops/ECS.md#检查与更新)，结构和种子在各自的 MySQL 会话中声明 utf8mb4，验证中文列注释与配置文本
  * [x] [团团云端发布](ops/ECS.md#验证记录)，按 GitHub 提交在 ECS 编译服务端、打包 H5 并核对玩家存档和回放
  * [x] [构建目录启动](#45-dbproxy-启动配置和队列行为)，默认加载项目脚本，回归验证省略脚本目录时的 WebSocket 握手
  * [x] Step 5：[Lua 模块管理](architecture/LUA_MODULES.md)，清单注册、依赖排序、预载前后两个启动阶段、按需时钟回调、热更校验和逆序清理
  * [x] Step 6：[Lua 批量热更新](architecture/LUA_MODULES.md#3-指定模块与批量热更)，指定模块、全量更新、依赖与接口校验、整批失败回退
  * [x] Step 7 [Lua 业务事件](architecture/LUA_EVENTS.md)，常驻与临时订阅、同步派发、异常隔离、热更回退，接入角色与战斗结算
* **Milestone 2：Lua 协程框架 + DBProxy 保序落盘 + 分段发号器**
  * [x] MySQL 连接封装 `src/db/mysql_conn`（编译期 SQL 模板、客户端 Quote 转义、文本协议、防注入、空闲保活、断线重连、慢 SQL / 错误日志）
  * [x] 实现 `d_id_alloc` 持久化号段发号器（区服分段 + 异步预取）
  * [x] [开发登录错误提示](architecture/CLIENT_PROTOCOL.md)，未启用数据库时给出专用错误码，H5 提示检查服务端启动环境
  * [x] 进程内 DBProxy 按业务键分片，队列不设任务数上限，保留积压告警、同分片保序、主线程回调和停服排空
  * [x] DDL 自动生成 C++ 行结构、参数化 SQL 模板、类型绑定和快照注册，业务代码设置初值
  * [x] [开发库建表与修改](#45-dbproxy-启动配置和队列行为)，只维护当前表结构，直接增删开发库中的表、字段和索引
  * [x] [静态配置表管理](architecture/CONFIG_DESIGN.md)，每表一个 C++ 模板容器，十二表启动加载、Lua 业务校验、异步热更和整批失败回退
  * [x] 启服分页加载 `d_user`，登录加载 `d_user_item`，等级、经验与金币按表保存
  * [x] 服务端按区服创角，基础行、斗士和初始武库在同一分片顺序写入、逐条自动提交，异步加载角色并绑定已有会话
  * [x] 动态表通用自动存盘，支持复合键、字段级脏标记、按行合并更新、按对象下线补存和停服时逐行确认。玩家进度已接入
  * [x] [客户端 Protobuf 消息框架](architecture/CLIENT_PROTOCOL.md)，共用消息号与错误码，按请求名分发、校验参数和统计耗时
  * [x] 按需启动 Lua 协程，封装异步等待、超时和会话失效处理，接入创角和玩家数据加载
  * [x] [玩家模块管理器](architecture/PLAYER_DATA_DESIGN.md#玩家模块管理器)，每次登录独立分配模块数据，按依赖加载、跨天通知、逆序下线和保存确认后释放
  * [x] [通用物品与奖励](systems/ITEMS.md)，配置物品与奖励包，统一金币与背包的发放、扣除和兑换，接入战斗结算、存盘与 H5 展示
  * [x] [统一物品表](#统一物品表)，金币和其他堆叠物品共用加载、存盘和数量校验，配置决定零值展示
  * [x] [通用计数器与周期重置](systems/COUNTERS.md)，支持每日、每周、按活动期次刷新，免费优先、确认扣费、批量使用和重登恢复，接入踢馆、PvP 与 H5
  * [x] [Lua 枚举](architecture/CONFIG_DESIGN.md#lua-枚举)，从配置生成行为、物品和玩法次数的枚举，校验热更、数字埋点与枚举过滤条件
  * [x] [玩家行为计数](systems/BEHAVIOR.md)，一个埋点按配置匹配多条规则，支持累计次数、求和、最大值、目标通知、永久、每日、每周和活动期次进度查询
  * [x] [战报历史与清理](systems/BRAWL_MVP_DESIGN.md#历史回放与过期清理)，PVE 与 PvP 共用列表和回放协议，查询过滤过期数据，两张表按时间索引分批清理
  * [x] 早期 3D 小象团团原型与战报演出（已于 2026-12-26 切换至经典 2D 企鹅武馆体系并归档移除）
  * [x] 经典 2D 企鹅武馆美术体系与双武器精简实装（[assets/art](../assets/art/README.md) 规范化源目录 + [build_2d_assets.py](../tools/art/build_2d_assets.py) 轻量 WebP 构建管线 + 原生 Canvas 2D 战报引擎接入正式 H5 入口 `client/`，精简配置仅保留 `1006 开山金锤` 与 `1008 金月弯镰`、移除旧技能）
  * [x] 归档冰银祥云倚天剑、玄铁屠龙刀、碧玉打狗棍、五郎八卦棍等二十种武器原图，待分配武器编号。
  * [x] 增加武器原图直线度检查和对称性目检规范。
  * [x] 试绘金箍棒、方天画戟和倚天剑三件 SVG 样品，保留原图库。
  * [x] 制作金箍棒精绘版并检查三档缩略图。
  * [x] 接入客户端登录协议和账号鉴权，串联创角与角色归属校验
* **养成系统基础能力（与组网分开推进）**
  * [x] 确定 [C++ 属性引擎和 Lua 业务分工](architecture/ATTRIBUTE_DESIGN.md)，完成计算与跨语言调用的本机对比
  * [ ] 首个养成玩法接入前，完成全量计算、来源缓存、增量刷新、Lua 批量接口和一致性测试
  * [ ] 接入展示战力存盘、重登复用、重启校准、配置版本切换和防守快照
* **单服排行榜与通用邮件系统**
  * [x] 完成[四种榜单与奖励设计](systems/RANK_DESIGN.md)，单独验证同分排序与名次查询
  * [x] 确定历史最高值和同类多期规则，独立验证只在创新高时写榜与跨期独立结算
  * [x] 实现单服索引与三张榜单表，接入历史最高战力、等级、踢馆进度和每周 PvP 首胜计分
  * [x] 实现通用邮件系统（`d_mail` + `mail.proto` `2601~2611` + `gamesvr.mail`），排行榜结算奖励统一经邮件幂等投递，支持在线红点推送、单领/一键领取、背包上限保护与已读清理，移除排行榜「奖单」与手动领奖入口
* **Milestone 3：多进程组网（Gateway + GameSvr + 子 World）与协程化 RPC**
  * [x] 定义 World 向 GameSvr 查询和变更共享道具的 gRPC 协议
  * [ ] 生成 C++ gRPC 代码，接入异步服务端、客户端、主线程派发与超时处理
  * [ ] 实现 Gateway 路由转发（支持多 `server_id` 混布）
  * [ ] 实现 `GameSvr ↔ World` 内部 RPC 及 Lua 协程化 `rpc.call_svr / rpc.call_world`
  * [ ] 支持客户端直连目标 World，验证玩法消息不经 GameSvr、凭证不可重用、玩法断线不触发本服下线、重连后旧连接失效
* **Milestone 4：核心一致性闭环实战（避开痛点 2）**
  * [ ] 实现共享道具专用事务、World 持久化订单和按原流水核对，验证[并发、超时、取消与重启](architecture/SHARED_ITEM_DESIGN.md#5-验收用例)
  * [ ] 实现 World 掉落发奖回 Svr，按 `reward_id` 去重并支持离线邮件
* **Milestone 5：压测、监控与工程完善**
  * [x] [单服监控统计](ops/MONITORING.md)，按分钟汇总消息和事件耗时，采样 Lua 内存、DB 积压、在线人数，支持按需查看累计值
  * [ ] 机器人压测、异常强杀容灾演练与合服脚本验证

---

## 10. 开发进度与变更日志（Dev Log）

本章按变更顺序保留历史。早期记录中的分片容量和满队列重试已由[取消 DBProxy 队列容量上限](#取消-dbproxy-队列容量上限)取代。接口与运行行为以正文为准。后续修改设计时，建议同步更新相应章节，并在本章末尾记录触发场景、考虑过的方案、选择理由和代价、必须保持的行为、升级与回退办法、验证结果及未覆盖的风险。若旧结论已失效，在原记录旁链接到新决策，方便追溯。

### 2026-12-12 | Milestone 1 - Step 1 & Step 2 完成

1. **数据库与规范定型**（`sql/init.sql`）
   * 确立分库前缀规范：动态业务库 `game_svr_db` 表统一 `d_` 开头；静态配置库 `game_cfg_db` 表统一 `s_` 开头。
   * 确立字段类型白名单：严格只允许 `INT`、`BIGINT`、`VARCHAR`，所有时间统一存 `BIGINT` UTC Unix 时间戳。
   * 确立多区域时间规范：按地区分机房独立部署（国服/韩服不混服），数据库存 Unix 时间戳，业务逻辑直接使用部署机房系统时区（`localtime_r`）。
   * 首批落地 2 张核心表：`d_id_alloc`（区服分段发号表）、`d_user`（精简玩家表，去掉预留大字段，单服单角色约束 `uk_server_account`，普通索引 `idx_server_name` 兼顾合服）。
2. **本地开发环境与构建打通**
   * 安装并验证 `CMake 4.5.1`、`MySQL 26.10.0`、`Protobuf 36.2`、`Navicat Premium Lite`、`VS Code`（含 `clangd`、`sumneko.lua`、`CodeLLDB`）。
   * 内置官方 `Lua 5.4.7` 源码至 `third_party/lua`，通过 `CMakeLists.txt` 编译为静态库 `liblua54.a`。
   * 配置 `.vscode/{settings,tasks,launch}.json`，支持 VS Code 一键 Debug 编译与断点调试。
3. **C++ 单线程主循环底座落地**（`src/core/`，0 警告编译通过）
   * `time_util.{h,cpp}`：Unix UTC 秒/毫秒时间戳、单调时钟 `SteadyMs()`、线程安全 `localtime_r` 完整日历接口（`DateTime`、`GetWeekday` 周一=1~周日=7、`GetDayOfMonth`、`GetDateInt`、`MakeTimestamp`、`GetDayStartSec`、`GetWeekStartSec`、`GetMonthStartSec`、`IsSameDay`/`IsSameWeek`/`IsSameMonth`）。
   * `logger.{h,cpp}`：双通道按天滚动日志（`gamesvr_YYYY-MM-DD.log` 带毫秒与 `[文件:行号]`，`WARN+` 即时落盘；`audit_YYYY-MM-DD.log` 固定 `svr= | uid= | action= | ...` 格式即时落盘，便于快速检索玩家数据变动）。
   * `timer.{h,cpp}`：双模单线程定时器——支持相对间隔（`AddOnce` / `AddRepeat`）与自然时钟整点回调（`OnSecond` / `OnMinute` / `OnHour` / `OnDay` / `OnWeek`，均支持 `Cancel` 与跨时/跨天/跨周自动日志）。
   * `app.{h,cpp}` & `main.cpp`：单线程主循环、慢帧告警监控、`SIGINT`/`SIGTERM` 捕获与 `ShutdownHook` 优雅停服，实测退出码 `0`。

### 2026-12-12 | Milestone 1 - Step 3 完成（客户端网络接入）

当时完成了跨平台单线程网络收发，将连接、收包和关闭事件接入主循环，验证了消息边界和优雅停服。当前由 [WsServer](../src/net/ws_server.cpp) 处理 WebSocket 连接，消息格式和联调方法见[客户端消息开发指南](architecture/CLIENT_PROTOCOL.md)。

### 2026-12-12 | Milestone 1 - Step 4 完成（Lua 5.4 集成与不停机热更新）

[LuaEngine](../src/script/lua_engine.cpp) 封装 Lua VM，通过 `lua_pcall` 捕获脚本错误并记录调用栈。Lua 通过 `cpp` 模块使用日志、网络、时间和定时器接口。[业务入口](../scripts/main.lua) 用 `G.State` 保留会话和玩家状态，通过 `G.reload` 原地替换逻辑。该阶段验证了同一连接上的模块替换和语法错误回退。现行操作与测试见[第 3.3 节](#33-不停机热更新机制规避痛点-1)。

### 2026-12-12 | Milestone 2 - MySQL 连接封装完成

1. **`src/db/mysql_conn.{h,cpp}`**（基于 `libmysqlclient`，0 警告编译）
   * 写入使用 `Execute(sql, params)`，返回影响行数，失败返回 -1。读取使用 `Query(sql, params, result)`，返回是否成功。两者都只接受 `SqlTemplate` 或字符串字面量，已移除原始 SQL 执行入口。
   * 查询结果统一以字符串返回（配合字段白名单 `INT / BIGINT / VARCHAR`），支持 `ColumnIndex("name")` 按列名取值。
   * 支持连接、读写超时与 `utf8mb4`。当前用 C++ 局部静态对象管理客户端库生命周期。
   * 每个 DBProxy 工作线程独占一条连接。
2. **断线重连策略（防重复写入）**
   * `Query`（幂等）：断线后自动重连并重试一次。
   * 重连后使用新连接重新转义原始参数。写操作执行中遇到 `2013` 时，执行结果未知，**只重连不重试**，保留原始错误码并返回 -1，由上层按业务流水对账。
3. **日志**
   * 连接成功/失败（地址、库名、用户、服务端版本、线程 ID、耗时，**不记密码**）。
   * SQL 日志记录模板（最多 512 字节）、耗时及行数，达到 `slow_sql_ms`（默认 100ms）时打 `WARN`。失败记录阶段与错误码，日志省略参数值和可能回显参数的数据库错误详情。
4. **构建调整**：底座代码打成静态库 `game_base`，`game_server` 与测试程序共用；未找到 `libmysqlclient` 时 CMake 直接报错并提示安装命令。
5. **测试 `tests/test_mysql_conn.cpp` 全部通过**（`./build/test_mysql_conn`）
   * 验证跨区同名账号查询、按 UID 更新只影响指定角色、同服重复账号返回 `1062`，以及低权限账号建表被拒绝。
   * 验证特殊字符、内嵌 NUL、长字符串和有符号 BIGINT 原样读回，覆盖 `NO_BACKSLASH_ESCAPES` 模式、参数数量错误和多语句拒绝。
   * 通过另一条测试连接断开当前连接，确认查询重连后重新转义参数，未提交的测试数据自动回滚。可用 `MYSQL_UNIX_PORT` 指定独立测试实例的套接字。

### 2026-12-12 | Milestone 2 - DBProxy 异步队列与玩家快照读写

* `src/db/db_proxy.{h,cpp}` 实现按玩家分片的读写队列、连接隔离、容量保护和主线程回调。主程序在 `App::SetTickHook` 派发结果，在关闭 Lua 前排空队列。
* `src/db/user_store.h` 与 `src/script/lua_db.cpp` 提供按玩家 ID 读取已有角色、保存进度快照的接口。客户端回显和心跳不访问玩家数据库。
* 队列配置和底层快照接口见第 4.5、4.6 节。在线角色通过第 4.7 节的玩家模块管理进度。

**回归测试**使用执行过 `sql/init.sql` 的独立开发库。以下两个程序使用脚本中的开发账号，默认连接本机测试库。使用套接字时先设置 `MYSQL_UNIX_PORT`。测试会主动触发权限拒绝、重复主键、断线、积压告警和回调异常，预期日志包含 WARN 和 ERROR，请同时检查退出码与最终的 PASSED 标记。

```sh
./build/test_mysql_conn
./build/test_db_proxy
```

本次在 macOS、MySQL 26.10.0 的临时实例上验证通过。

| 检查项 | 实测结果 |
| --- | --- |
| 分片独立性 | 用 MySQL 命名锁阻塞一个分片，另一分片先完成。相同玩家的两个请求使用同一连接，不同分片的连接 ID 不同 |
| 顺序和错误 | 连续 10 轮写后读均命中对应快照。重复主键返回 1062，后续任务继续执行 |
| 回调和容量 | 两个任务占满分片后，新请求立即被拒绝。回调在主线程执行，可再次提交，单个回调异常未中断后续派发 |
| Lua 与停服 | Lua 入队后修改原表不改变快照。进程级测试在 `SIGTERM` 后依次完成 8 次保存，独立连接读到最后一份快照，超过 2⁵³ 的整数精确保留 |
| 兼容性 | 数据库启用及关闭时均通过热更新测试。DBProxy 集成测试分别通过 ThreadSanitizer 和 AddressSanitizer + UndefinedBehaviorSanitizer 检查 |

### 2026-12-12 | Milestone 2 - 号段发号与玩家进度自动存盘

* `IdAllocator` 通过 DBProxy 申请并预取号段，创角使用参数化 SQL 模板写入角色。预热配置和接入方法见第 4.5 节、第 5 章。
* `gamesvr.player` 负责加载角色。进度与金币的修改入口见第 4.7 节。快照确认已提取到第 4.8 节的共用模块。主程序停服时继续派发回调，分批提交超过队列容量的快照。

**复现集成测试**时，使用已执行 `sql/init.sql` 的独立测试实例和脚本中的开发账号。默认连接本机，可用 `MYSQL_UNIX_PORT` 指定测试套接字。程序检查测试区服 `8765432` 的发号表和玩家表均为空，成功完成后删除本次测试记录。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --parallel 4
./build/test_persistence
```

| 验证方式 | 本次实测结果 |
| --- | --- |
| `test_persistence` 发号 | 两个独立发号器竞争同一业务的号段，共发出 200 个无重复 ID。验证了 80% 预取、重启跳过旧段、末段截断、耗尽、非法步长和老服发号记录缺失保护 |
| `test_persistence` 玩家进度 | 推进测试时钟触发自动存盘，验证保存中再修改、模块热更新、队列满重试、下线补存和重新加载。真实写入后模拟 2013 回包丢失，读回核对后清除脏标记。超过 2⁵³ 的角色 ID 精确读回 |
| 额外进程测试 | 启用和关闭数据库均通过热更新测试。队列容量为 1 时发送 `SIGTERM`，9 名玩家全部保存。另一次预先删除其中 1 名玩家的测试记录，其余 8 名仍保存成功，缺失记录核对 3 次后日志报告 1 名未确认，进程退出码为 1 |
| 内存与线程检查 | `test_persistence` 分别通过 ThreadSanitizer 和 AddressSanitizer + UndefinedBehaviorSanitizer 检查 |

### 2026-12-12 | Milestone 2 - 动态表通用自动存盘

* C++ 通过 `SnapshotTable` 登记完整记录键、分片键和可写字段。Lua 通过 `common.autosave` 管理多表、多行、玩家和独立对象的保存。接入示例见第 4.8 节。
* 这次同时修改了 C++ 绑定和 Lua 入口。部署时重新编译并配套更新脚本。正式库无需变更表结构，`d_id_alloc` 继续使用第 5 章的即时预留机制。
* 多表回归在已执行 `sql/init.sql` 的独立测试库上运行。用有建表权限的测试账号执行 `tests/autosave_fixture.sql`，游戏账号权限保持不变。测试使用区服 `8765432`、`8765433` 与独立测试记录，结束后清理本次写入的行。

```sh
cmake --build build --parallel 4
./build/test_persistence --multi-table
```

本次在独立 MySQL 实例上通过以下检查。

| 检查项 | 实测结果 |
| --- | --- |
| 表和字段限制 | 未登记的表、发号表、静态配置表、缺失的键、多余字段、超出范围的整数和超长字符串被拒绝 |
| 多表与多行 | 玩家基础表和附属表按记录保存，同一实体不同槽位、不同区服的相同槽位相互隔离。包含引号、中文、内嵌 NUL 的字符串和超过 2⁵³ 的整数原样读回 |
| 版本与生命周期 | 热更新、保存中再次修改、更新零行读回均通过。附属表的两条记录全部确认后才允许玩家重新上线 |
| 停服与回归 | 容量为 1 时，独立区服记录和玩家进度分批写入。原有连接、DBProxy、热更新、停服失败处理检查通过。多表测试通过 ThreadSanitizer 及 AddressSanitizer + UndefinedBehaviorSanitizer 检查 |

### 2026-12-12 | Milestone 2 - 字段级脏标记和按列存盘

* `common.autosave` 按字段记录变更，按行合并提交。所有登记表使用 `SnapshotPlan` 生成参数化 SQL 模板。部署时先正常停服并确认旧进程的存盘结果，再配套更新 C++ 程序和 Lua 脚本并重启。旧内存记录没有 `dirty_fields`，无法仅靠脚本热更升级。数据库无需迁移。
* 独立 MySQL 实测中，另一连接将金币改为 900 后，玩家只保存经验，金币仍为 900。
* `test_persistence --multi-table` 连续 10 轮通过，覆盖入队前撤销、保存期间再次修改、零行读回、失败重试和下线补存。另通过 100 列表描述的列顺序检查、连接与队列回归、停服检查、ThreadSanitizer 及 AddressSanitizer + UndefinedBehaviorSanitizer 检查。

### 2026-12-12 | Milestone 2 - 玩家读写统一按 UID 定位

* `UserStore::Load`、`UserStore::Save` 和 `player.load` 移除区服参数。调用方按第 4.6、4.7 节更新。通用记录接口操作 `d_user` 时只传 `{user_id = uid}`，多传键会返回 `invalid_key`。
* 当时在独立 MySQL 实例中修改在线玩家的区服，原会话仍能保存，模拟丢失写入回包后按 UID 读回确认。**重登返回数据库中的新区服仅适用于拆表前。** [玩家基础资料与钱包拆分](#玩家基础资料与钱包拆分)后，重登复用常驻基础行，重启进程才重新读取该行。复合主键测试表仍按完整主键读写。
* 表结构无需迁移。旧进程正常停服后，重新编译服务端并配套更新脚本，重启后使用新接口。

### 2026-12-12 | Milestone 2 - DDL 生成与业务初值

* 正式构建使用 `tools/generate_tables.py` 和 `TableStore<Row>`。旧的手写玩家 SQL、进度结构体和独立样例配置已移除。C++ 调用方式见 [玩家数据设计](architecture/PLAYER_DATA_DESIGN.md)。Lua 调用方式见第 4.7 节。
* `sql/init.sql` 中的 `level`、`step` 默认值为 0，`name` 不设默认值。写入方显式提供角色名和业务初值。
* 在单独的测试库和项目副本中，增加体力、字符串和只读字段后，只修改 DDL 及 Lua 业务初值即可完成创角、加载和按列存盘。
* 运行 `python3 tests/test_generate_tables.py` 检查生成规则。数据库回归仍使用上述三个 C++ 测试程序。更新服务时配套部署重新编译的服务端和 Lua 脚本。

### 2026-12-12 | Milestone 2 - 预处理缓存试验与连接保活（历史记录）

* 初版曾使用每连接 64 条预处理语句，后续测试了 3,072 条上限和分段 LRU。相同模板反复执行可以节省重新准备语句的时间，缓存规模受全库预处理语句上限约束。当前版本已移除该缓存。
* 旧版单模板测试在 1 万行 `d_user` 中随机按 UID 加载 11 列。两条连接分别关闭和开启缓存，各预热 1,000 次后交替计时 30,000 次。含预热的预处理次数由 31,000 次降到 1 次，计时阶段平均耗时由 61.6 微秒降到 35.1 微秒。
* 旧版多表测试按固定顺序轮换 3,000 种模板。缓存容量为 64 或 2,048 时，4 轮共 12,000 次操作均需重新准备。容量为 3,072 时只在首轮准备。分段 LRU 在两轮读取 500 张表后，插入 4,000 个各执行一次的更新模板，随后再次读取这 500 张表仍能全部命中。
* [队列测试](../tests/cpp/test_db_proxy.cpp) 把会话空闲超时设为 3 秒，空闲 4 秒后检查连接 ID 和会话设置均未改变。Quote 版本继续使用相同的空闲保活机制。

### 2026-12-12 | Milestone 2 - MySQL 客户端 Quote

* `MysqlConn` 全部读写改用客户端转义和 MySQL 文本协议，现行规范见第 4.4 和 4.5 节。原有 SQL 模板、DBProxy 分片、Lua 调用、字段级存盘和 DDL 均保持不变。部署时正常停服，更新编译后的服务端并重启。原环境变量 `GAME_DB_STMT_CACHE_CAPACITY` 和 `GAME_DB_STMT_TOTAL_CONNECTIONS` 已停止读取，可从部署配置中移除。
* [连接测试](../tests/cpp/test_mysql_conn.cpp) 覆盖默认模式与 `NO_BACKSLASH_ESCAPES,ANSI_QUOTES` 下的引号、反斜杠、中文、问号、控制字符、内嵌 NUL、空串、长字符串和有符号 BIGINT 边界。测试还检查模板拒绝、断线后重新转义和预处理协议计数。独立实例验证写入执行中断线后返回 `2013`，未重放写入。
* 在本机 MySQL 26.10.0 独立实例和 Release 构建上，通过 Unix 套接字对比旧缓存与 Quote。单连接访问 500 张测试表，每表 1 种读取、5 种不同字段组合的更新，每组 4 轮共 12,000 次操作，使用手动提交并在断开时回滚。两个版本交替运行 6 组。旧版缓存上限为 3,072 条，首轮准备 3,000 次，随后均命中。Quote 全程预处理次数为 0，在 `max_prepared_stmt_count=0` 的测试实例也能完成全部操作。

| 本机耗时中位数 | 旧版预处理缓存 | Quote |
| --- | ---: | ---: |
| 首轮 3,000 次 | 244.6 ms | 170.0 ms |
| 后续单轮 3,000 次 | 156.8 ms | 162.3 ms |
| 每组 12,000 次 | 715.8 ms | 657.1 ms |

表中每项独立取中位数。首轮包含各语句首次使用的成本。线上耗时还会受到网络、事务提交频率、字段组合和并发量的影响。

### 玩家基础资料与钱包拆分

> 以下为历史实现。2026-12-13 已移除独立钱包，当前读写路径见[统一物品表](#统一物品表)。

**2026-12-12 · Milestone 2**

**为什么改。** 离线角色仍要被查询，本人登录时又要准备主界面判断红点所需的信息。原来登录读取整行 `d_user`，下线释放整行。若再加一份常驻副本，升级时就有两份等级要同步。若所有字段都常驻，每个离线角色都会长期占用钱包和后续玩法明细的空间。

**怎么选。** 先把基础行改为全进程每个 UID 一份，在线对象引用原行。再按释放时机拆出 `d_user_wallet`，避免在同一个主键的存盘记录里管理部分加载、部分释放。最后移除按字段名分发的 `player.update`，调用方分别选择基础或钱包模块。代价是启服要读完全部基础资料，跨表操作也要明确是否需要事务。详见[设计过程](architecture/PLAYER_DATA_DESIGN.md#1-设计过程)。

**当时的约定。** 拆表时创角要求同时提交两行，现已改为[创角逐条自动提交](#创角逐条自动提交)。在线修改按行确认，不能据此承诺跨表原子性。断线后先禁止继续修改，等整组写入确认后才能重登。重登只读钱包，常驻基础行始终由同一 GameSvr 管理。当前没有接入红点计算或离线战斗，后续方案见[玩家数据规划](architecture/PLAYER_DATA_DESIGN.md#7-后续设计)。

**开发库结构。** 基础行和物品行的当前定义见 [sql/init.sql](../sql/init.sql)。直接在开发库更新相应表和字段，核对步骤见第 4.5 节。

**本次验证。** [回归入口与核对 SQL](architecture/PLAYER_DATA_DESIGN.md#6-建表与回归)可用于后续复查。

| 验证环境 | 做了什么 | 观察结果 |
| --- | --- | --- |
| 独立 MySQL 旧库 | 迁移余额为 0 和 9007199254740993 的记录，另行制造同 UID 余额冲突 | 金额原样保留。冲突时中止并保留旧列，修复后可重跑 |
| 独立 MySQL 启服 | 分别使用未拆分的表和含 523 条基础资料的新表 | 旧结构在监听前被拒绝。新结构跨过 512 行分页边界，加载 523 条 |
| 独立 MySQL 集成测试 | 第二条 INSERT 主键冲突、写入中热更新、重登、缺钱包、单分片队列满 | 创角回滚且已有钱包不变。重登复用常驻基础行，钱包缺失时拒绝绑定，拥塞后能补交脏记录 |
| 本地开发库 | 执行迁移后比对 `d_id_alloc`、`d_user`、`d_user_wallet` 的建表结果 | 与新建库结构一致。迁移时没有玩家记录，存量余额验证来自独立实例 |

### 属性与战力计算分工

**2026-12-12 · 架构决策**　登录和连续强化都可能重复计算一批未变的属性。决定让 Lua 合并一次操作中的来源变化，由 C++ 保留计算数据并刷新受影响的结果。这样既能保留 Lua 玩法热更，也能减少跨语言传值。代价是需要管理组件寿命和缓存失效，修改 C++ 布局或绑定需重新部署。详见[实施和验收](architecture/ATTRIBUTE_DESIGN.md#5-实施和验收)。

**本机计算测试。** 在 macOS arm64 上用 Apple Clang 21 编译 C++20 和内置 Lua 5.4.7，均使用 `-O3 -DNDEBUG`。每批 100 个英雄，每个英雄 32 项属性，按固定值、加成、万分比和权重计算整数战力。两组输入均逐英雄核对结果。每轮重复 300 批，预热 2 轮后交错运行 11 轮。下表为每批耗时的中位数，单位为微秒。

| 计算路径 | 输入一 | 输入二 |
| --- | ---: | ---: |
| Lua 直接计算 | 70.07 | 69.01 |
| Lua 每项属性调用一次 C++ | 99.63 | 99.95 |
| Lua 每个英雄调用一次 C++，由 C++ 读取 Lua 表 | 73.24 | 73.85 |
| Lua 每个英雄调用一次 C++，由 C++ 读取已有数组 | 5.40 | 5.48 |
| C++ 直接访问数组并计算 | 2.70 | 2.72 |

测试使用预先准备好的数据，未计入建立和同步缓存、加载养成数据、存盘或网络开销。结果支持将高频属性留在 C++ 一侧，实际登录耗时与内存成本仍需在玩法接入后测量。本次只确定方案，现有程序、脚本和数据库结构均沿用原实现。

### 跨服玩法接入路径

**2026-12-12 · Milestone 3 设计**　补充[客户端直连 World](#客户端直连-world)。本服主连接负责登录和申请入场，玩法连接直接收发场景消息，GameSvr 与 World 继续通过内部 RPC 协作。直连减少了高频消息的转发，也要求 World 独立管理客户端接入和断线恢复。当前仍为单进程，联调和验收待实施。

### 共享道具扣减和恢复

**2026-12-12 · Milestone 4 设计**　各 World 的本地锁无法协调多处同时消费。共享道具由所属 GameSvr 统一管理，扣款与流水一起提交，World 负责按原单交付或取消。代价是每次共享消费需要确认，超时后要保留订单继续核对。已补充[设计与验收场景](architecture/SHARED_ITEM_DESIGN.md)，专用事务和跨进程联调待实施。

### 共享道具采用 gRPC

**2026-12-12 · Milestone 3 协议**　兑换需要尽快确认结果。World 直接调用所属 GameSvr 的[五个一元接口](../proto/internal/shared_item.proto)，省去两条 Redis 请求、响应队列。目标节点不可用时保留原单，恢复后核对。已检查 Protobuf 生成的 C++ 消息，并用临时 Python gRPC 服务在本机验证五个接口的收发。当前 `game_server` 尚未接入 gRPC，真实数据库事务和端到端延迟待验证。

### 客户端消息框架

**2026-12-12 · 协议与构建**　[消息定义](../proto/client/messages.proto)集中声明消息号，[错误码](../proto/client/errors.proto)供客户端和服务端直接共用。每条 WebSocket 二进制消息携带 2 字节大端无符号消息号和 Protobuf 消息体。CMake 的 `client_proto` 目标已在独立 Debug 构建中生成并编译 C++ 消息，描述文件只包含客户端协议。

**2026-12-12 · 编解码与分发**　启动时从 Protobuf 描述符建立消息号与类型的映射，导出 `cpp.MessageId` 和 `cpp.ErrorCode`。C++ 校验方向、解析消息、转换 Lua 表，Lua 按请求名分发并校验业务参数。新增二进制回显和应用层心跳，提供耗时统计和慢消息告警。主线程响应 `SIGHUP` 后重载 `gamesvr.handler`，替换前核对请求处理器和生命周期回调。

**2026-12-12 · WebSocket 接入**　开发期统一使用 WebSocket 二进制消息。移除原始字节入口及客户端热更命令，相关测试并入 [WebSocket 端到端测试](../tests/e2e/test_client_protocol.py)。[WsServer](../src/net/ws_server.cpp) 使用 Boost.Beast，在握手成功后建立 Lua 会话，按连接串行发送。一次关闭只通知一次业务下线，停服给全部连接合计 100 毫秒处理关闭握手。进程直接提供明文 WS，WSS 需由入口代理终止 TLS。详见[客户端消息开发指南](architecture/CLIENT_PROTOCOL.md)。

| 本机验证 | 结果 |
| --- | --- |
| Debug 构建与共享协议 | `build` 和 `build-protocol` 均编译通过。从相同协议生成 C++ 和 C# 代码。临时副本中的重复消息号、重复错误码及对内部协议的导入均被拒绝 |
| `ctest --test-dir build --output-on-failure --repeat until-fail:3` | 两项测试连续通过三轮。覆盖 Lua 字段转换、握手、分片中穿插 Ping、二进制回显、非法消息、错误回包、热更成功与回退、慢消息告警，以及客户端未应答 Close 时的停服 |
| Node.js 24 内置 WebSocket | 8 个连接均完成应用心跳和停服关闭。另在一个连接上逐字节核对 90,000 字节回显，使用客户端描述文件解码心跳响应 |
| 数据库回归 | DDL 生成器 4 项测试通过。独立 MySQL 临时实例中 `test_persistence --multi-table`、`test_db_proxy` 和 `test_mysql_conn` 均通过。测试结束后关闭临时实例并清理数据 |

本轮验证范围为 macOS 本机联调。Linux、WSS 代理、账号鉴权及并发容量仍需单独验收。

### Lua 按需协程

**2026-12-12 · 调度与业务接入**　增加 [common.async](../scripts/common/async.lua)，沿用单逻辑线程、单 Lua VM 和 DBProxy。普通消息直接调用处理器，异步任务通过 `run` 启动，按调用实例等待回调或单次定时器。默认等待 5 秒，按单调时钟判断截止时间。断线清理当前会话，停服清理所有等待。创角与钱包加载改用顺序写法，登录占位在任务退出时释放。自动存盘仍通过原有回调确认写入。业务调用方式见第 3.2、4.7、5.3 节和[玩家生命周期](architecture/PLAYER_DATA_DESIGN.md#3-玩家生命周期)。

**2026-12-12 · 回归与修正**　修复协程调用 `cpp.get_datetime` 时结果压入主栈的问题。读取钱包成功后，已取消的超时定时器曾被计入下一次唤醒时间。现已在计算前清理失效堆顶，保留原有自动存盘时间断言。首次部署需配套更新 C++ 程序与脚本并重启，数据库和客户端协议无需改动。

| 本机验证 | 结果 |
| --- | --- |
| `ctest --test-dir build --output-on-failure --repeat until-fail:3` | 协程、Protobuf 和 WebSocket 三项均连续通过三轮。覆盖重复及迟到回调、同帧超时、异常清理、会话复用、热更和停服。延迟回显等待期间，同一连接的普通心跳先响应 |
| 临时 MySQL 实例 | 创角、钱包查询、断线取消、超时后立即重试遇到满队列、迟到结果丢弃、挂起期间热更新及多表存盘通过。DBProxy、MySQL 连接回归通过，临时实例已关闭并清理 |
| `python3 tests/test_generate_tables.py` | 4 项离线测试通过 |

客户端账号鉴权、角色归属校验和跨进程 gRPC 仍按第 9 章单独实施。

### 取消 DBProxy 队列容量上限

**2026-12-12 · Milestone 2**　停服时，大量记录可能同时提交到同一分片。原实现每次遇到队列已满都要保留记录，下一轮再次遍历并生成快照。现在[分片队列](../src/db/db_proxy.cpp)按需增长，保留 FIFO 顺序和积压告警。[自动存盘](../scripts/common/autosave.lua)继续限制同一行只能有一份在途快照。容量配置和 `queue_full` 返回值已移除，部署时配套更新程序和脚本，删除环境变量 `GAME_DB_QUEUE_CAPACITY` 即可。数据库表和客户端协议无需调整。

**运行影响。** 持续积压会消耗更多内存，告警阈值与排查方法见第 4.5 节。每帧默认仍派发最多 128 个回调。恢复旧版时同时回退程序和脚本，并恢复原有部署配置。

**本机验证。** macOS Debug 构建通过，CTest 三项连续通过三轮，DDL 生成器四项通过。独立 MySQL 26.10.0 实例通过连接、DBProxy 和多表存盘测试。

| 场景 | 结果 |
| --- | --- |
| [同分片连续入队](../tests/cpp/test_db_proxy.cpp) | 不调用 `Poll` 连续提交 2,048 项，达到 1,024 项时记录积压告警，全部请求按顺序在主线程各回调一次，最终 `Pending() == 0` |
| [登录和多表存盘](../tests/cpp/test_persistence.cpp) | 登录超时可立即重试，旧回包未释放新占位。两表同时入队，模拟写入失败后按时重试。下线等待所有行确认，停服先确认在途余额 55，再补存到 60 |
| 临时脚本驱动 `game_server` | 单分片预载 2,048 行并修改经验，保留旧环境变量且值为 1。发送 `SIGTERM` 后首轮提交 2,048 次，下一轮未确认数归零，进程正常退出，独立连接核对全部 2,048 行已更新 |

### 首个玩法 M1 协议、表结构与服务端业务实现

**2026-12-12 · M1 闭环完成**　完成首个玩法《都市搞笑动物大乱斗》M1 阶段的全链路落地（开发期创角/登录、体力懒恢复、15 武器 + 10 技能确定性回合战斗引擎、10 关 PVE 都市街头踢馆、升级随机三选一且强制先选完再开启下一局），详见 [BRAWL_MVP_DESIGN.md](systems/BRAWL_MVP_DESIGN.md)。

- **协议与数据库**：新增 [brawl.proto](../proto/client/brawl.proto)（`2001~2106`）与业务错误码（含 `ERROR_PENDING_PICK_FIRST = 204`）；[sql/init.sql](../sql/init.sql) 扩展 `d_user`（`species_id`、`combat_power`、`power_ver`），新增 `d_user_fighter`、`d_user_arsenal` 及 `game_cfg_db` 5 张静态配置表，配套 [cfg_seed.sql](../sql/cfg_seed.sql) 与 [brawl_cfg.lua](../scripts/config/brawl_cfg.lua)。
- **C++ 与 Lua 实现**：[user_store.h](../src/db/user_store.h) 和 [lua_db.cpp](../src/script/lua_db.cpp) 扩展 4 表创角写入（沿用单任务逐条自动提交）及 `cpp.db_load_arsenal` / `cpp.db_insert_arsenal`；Lua 新增 [player_fighter.lua](../scripts/gamesvr/player_fighter.lua)、[player_arsenal.lua](../scripts/gamesvr/player_arsenal.lua)、[brawl_engine.lua](../scripts/gamesvr/brawl_engine.lua)、[brawl.lua](../scripts/gamesvr/brawl.lua)，并接入 [player.lua](../scripts/gamesvr/player.lua) 与 [handler.lua](../scripts/gamesvr/handler.lua)。武器/技能领悟先异步落库 `d_user_arsenal` 确认后再扣减待选次数，避免并发连点与崩溃掉档。

| 本机验证 | 结果 |
| --- | --- |
| `python3 tests/test_generate_tables.py` | 4 项离线 DDL 测试通过 |
| `cmake --build build --parallel 4` | `client_proto`、`tables.gen.h`、`game_server` 及全部测试目标零告警编译通过 |
| `ctest --test-dir build --output-on-failure --repeat until-fail:3` | `lua_async`、`brawl_m1`、`lua_protobuf`、`client_protocol` 4 项连续 3 轮全过。`brawl_m1` 覆盖全部 15 把武器、10 个技能、同种子确定性、30 回合超时、三选一与池空保底强化、强制选卡拦截、体力懒恢复、热更新及真实 Protobuf 往返校验 |
| 临时 MySQL 26.10.0 回归 | 成功导入 `sql/init.sql` 与 `sql/cfg_seed.sql`（6 物种/30 等级/15 武器/10 技能/10 关卡）；`test_persistence --multi-table` 通过 |
| 真实 WebSocket + MySQL 端到端 | 启动 `game_server` 完成 `C2S_DevLogin` 创角 → `C2S_PveChallenge` 第 1 关升级 → 复打触发 `ERROR_PENDING_PICK_FIRST` → `C2S_ChooseUpgrade` 领悟入库 → `SIGTERM` 正常存盘退出 → 重启服务重登验证等级与新武库完整落库无回档 |

下一步进入 M2：落地 C++ 属性引擎/防守快照、同等级异步 PvP 推荐池以及战报落库回放与复仇闭环。

### 创角逐条自动提交

**2026-12-12 · Milestone 2**　创角沿用普通写入的自动提交和断线处理，移除显式开启事务、提交与回滚。两条 INSERT 仍在一个 DBProxy 任务里执行，先通过基础行的账号唯一性检查，再写钱包。首个错误结束本次任务，已提交的行保留。接受部分写入的代价，业务只在全部写入确认后发布角色。第 5.3 节说明失败处理。

**部署与回退。** 更新服务端程序并重启。表结构、Lua 调用和客户端协议均不变。回退程序也不会撤销已提交的单行写入，发生创角异常时可按日志中的 UID 核对两表。

**本机验证。** macOS Debug 构建、CTest 三项、DDL 生成器四项、独立 MySQL 26.10.0 的连接与 DBProxy 回归通过。

| 场景 | 结果 |
| --- | --- |
| [创角回归](../tests/cpp/test_persistence.cpp) | 正常创角及两条 INSERT 分别发生主键冲突时，每次只回调一次。独立连接核对写入结果，工作连接的 `Com_begin`、`Com_commit`、`Com_rollback` 计数均未增长 |
| 临时脚本驱动服务进程 | 钱包冲突返回 1062，本次未发布常驻行，基础行已写入，原钱包余额 77 未被覆盖，日志记录本次分配的 UID |
| 默认 `NO_CHAIN` 和非默认 `CHAIN` | 两种配置下 `test_persistence --multi-table` 均通过。服务进程创角、修改钱包、申请另一区服号段后正常停服，独立连接均读到余额 123 和预留上限 10000 |

### 首个玩法 M2 异步 PvP、防守快照与战报复仇闭环

**2026-12-12 · M2 闭环完成**　完成异步 PvP 全链路功能：玩家防守快照启服分页预载与实时 UPSERT、同等级段对手推荐池（优先真人镜像，不足 6 人自动生成确定性陪练机器人补位，刷新冷却 10 秒，单真人每日主动挑战上限 3 次）、完整 `BattleReplay` Protobuf 落库回放以及 24 小时 5 体力一键复仇（含并发防重复仇与胜场 +15 EXP 加成）。详见 [BRAWL_MVP_DESIGN.md](systems/BRAWL_MVP_DESIGN.md)。

- **协议与表结构**：[brawl.proto](../proto/client/brawl.proto)、[messages.proto](../proto/client/messages.proto) 与 [errors.proto](../proto/client/errors.proto) 扩展 `2201~2208` 四组消息及 `205~209` 业务错误码；[sql/init.sql](../sql/init.sql) 新增 `d_defense_snapshot`、`d_battle_record`、`d_battle_replay`（均满足 `VARCHAR/INT/BIGINT` 与 `DEFAULT 0` 约束）。
- **C++ 与 Lua 实现**：[lua_db.cpp](../src/script/lua_db.cpp) 新增启服分页预载防守快照及 6 个异步 DB 接口（战报直接复用 `ReadProto`/`PushProto` 编解码为 Hex 落库）；Lua 新增 [pvp.lua](../scripts/gamesvr/pvp.lua)，复用了 [brawl.lua](../scripts/gamesvr/brawl.lua) 统一经验升级与强制三选一结算；H5 试玩端 [tools/web_client/](../client/index.html) 同步新增【异步乐斗】与带红点/回放/复仇按钮的【战报与复仇】页签。

| 本机验证 | 结果 |
| --- | --- |
| `python3 tests/test_generate_tables.py` | 4/4 通过，覆盖 M2 三张新表 |
| `ctest --test-dir build --output-on-failure --repeat until-fail:3` | `lua_async`、`brawl_m1`（含 M1+M2）、`lua_protobuf`、`client_protocol` 4 项连续 3 轮全绿，含 `gamesvr.pvp` 热更校验 |
| 临时 MySQL + 前端 `proto_codec.js` 双人端到端 | 真人 A 与 B 创角发布防守快照 → A 刷出 B 并发起异步乐斗 → B 拉取战报红点 → 按 `replay_id` 从 MySQL 拉回完整 Protobuf 战报 → 5 体力一键复仇成功 → 重复复仇返回 `ERROR_REVENGE_UNAVAILABLE(206)` → 重启服务启服日志确认 `Loaded 2 resident defense snapshots` |
| 本地开发库 | 已建好 M2 三张表并为存量测试角色补齐防守快照 |

下一步可进入 **M3（定时自动淘汰赛“武林大会”、好友/师徒、共享荣誉币商店接入 `SharedItemService`）** 或将 C++ 属性引擎正式接入斗士面板计算。

### 单服排行榜与排名奖励设计

**2026-12-12 · 初稿。** 初稿按实时战力、等级和踢馆进度各结算一次开服奖励，乐斗每周清零。达成时刻和主线程顺序随分数保存，避免同秒达分由回包快慢决定。战力计分及期次管理以后续[历史最高成绩与同类多期](#历史最高成绩与同类多期)为准。

首版建议只发钱包金币。截止时固定前 100 名和各档金额，离线保留领取资格。每份奖单有独立唯一键，单条自动提交语句同时更新余额和领取标记。正式接入时需要等旧钱包存盘完成并同步新余额。

| 独立验证 | 结果 |
| --- | --- |
| C++20、Boost 1.92 临时程序 | 1,000 人、20,000 次随机更新、20 次乱序重建。221 轮全量核对与独立排序一致，覆盖同秒同分、同值重报、降后重达、前 100 名和第 877 名自查 |
| 隔离 MySQL 26.10、InnoDB 临时表 | 16 个连接同时领取同一份 3,000 金币，余额从 10 变为 3,010，只有一个请求改动两行。重复领取、跨榜跨期、未结算、区服不符、余额溢出和首胜唯一键用例通过 |

本阶段只更新设计文档，无部署或数据库迁移。上述验证未经过游戏进程、在线钱包或客户端。后续接入按专题验收清单补齐跨截止重启和断线重登测试。上线后若暂停活动，保留原期次和奖单用于核对及补领。

### 历史最高成绩与同类多期

**2026-12-12 · 设计修订。** [同分规则与多期配置](systems/RANK_DESIGN.md#2-何时更新成绩和达成时间)改为只在首次取得成绩或严格超过个人纪录时写榜。角色面板保留当前战力。战力榜保留历史最高战力及其首次达成时间和顺序，下降、追平和开新期均不重写。战力、等级和踢馆榜按成绩类型共享常驻纪录。胜场按期累计。奖励期允许重叠，各自冻结名次与奖单。

拟新增 `d_rank_entry`、`d_rank_pvp_win`、`d_rank_reward`。期次由固定配置标识，保留历史版本。单期最多 100 份奖单用一条多行 INSERT 写完，领取只关联本期奖单和钱包，省去独立期次表。共用历史纪录的活动须先补结到期奖单，再允许新高覆盖原纪录。

| 独立验证 | 结果 |
| --- | --- |
| Boost 1.92 临时模型 | 1,000 人、20,000 次上报，仅 3,446 次首次取得成绩或创新高。下降再追平保留原时间与顺序。20 次乱序重建、20 期前 100 名和 200 轮全量排序均与独立排序一致 |
| 隔离 MySQL 26.10 | 无独立期次表。空榜截止后达标未补发。100 份奖单的最后一行冲突，整批新增 0 行，修正重试后共 100 行。16 个并发请求只领取一次，同一角色两期分别入账 3,000 和 2,000 金币。重启临时 MySQL 后两期名次、领取状态和余额 5,010 均保留 |

本次没有改动游戏代码、协议或建表脚本。临时模型与 SQL 测试未覆盖 GameSvr 截止时强制退出、跨期补结和在线钱包并发存盘，正式接入时按[验收清单](systems/RANK_DESIGN.md#5-验收清单)验证。

### 静态配置表加载与热更新

**2026-12-12 · 单服框架。** [静态配置表管理](architecture/CONFIG_DESIGN.md)已接入角色、等级、武器、技能和 PVE 关卡五张表。此前维护 SQL 与 Lua 两份数值。现在从同一份 DDL 生成行结构和只读查询，每张表使用一个 [ConfigTable<Row>](../src/db/config_table.h) 实例，提供主键查询和整表遍历。启用 MySQL 时读 `game_cfg_db`，离线模式只使用构建时从种子 SQL 生成的配置。

`SIGHUP` 触发 [ConfigManager](../src/db/config_manager.cpp) 异步读库，主线程在全部数据解码及 [Lua 玩法校验](../scripts/config/brawl_cfg.lua) 通过后切换版本。热更失败保留前一版，首次启动校验失败拒绝监听。热更期间新旧两份数据会短暂共存。版本号只在进程内有效，数据库各表分开查询，需在本批改动全部写完后再触发加载。

| 验证 | 结果 |
| --- | --- |
| 默认 Debug 构建和 CTest | 6/6 通过，包含 7 个 Python 生成器用例、C++ 单键和复合键容器、Lua 五表校验、玩法与协议回归 |
| [实库配置联调](../tests/e2e/test_game_config.py) | 启用 `GAME_TEST_MYSQL_CONFIG` 后 7/7 连续两轮通过。验证非法创角属性拒启、配置引用错误和查询失败保留旧版、修复后发布，已有连接继续完成 PVE |
| 独立 MySQL 26.10 | `test_mysql_conn`、`test_db_proxy`、`test_persistence --multi-table` 通过。连续重载请求合并为两批，旧快照仍可读取，Lua 与 C++ 版本一致 |

部署前核对配置库五表及种子数据，再同步更新程序与脚本。此阶段无需修改已有表结构或客户端协议。数值回退可恢复前一批配置并再次加载。回退程序时须同时恢复配套 Lua 脚本。

### Lua 模块管理与生命周期

**2026-12-12 · 单服框架。** 原先的入口逐个加载模块并直接调用分钟和停服回调。新增[模块管理器](../scripts/common/module_manager.lua)，通过[清单](../scripts/gamesvr/modules.lua)登记 12 个模块。依赖排序在执行模块文件前完成，重名、缺失依赖或依赖环会拒绝启动。玩家状态、发号预热和防守快照容器在初始化阶段准备，常驻行预载后才启动模块。自然时钟补齐 Lua 秒回调，沿用已有的分、时、日、周边界。

停服先冻结变更和关闭挂起协程，再逆序清理已初始化模块。单个回调失败仍执行后续清理，保留失败退出码。热更校验候选模块及入口所需的停服接口，成功后更新原表和时钟监听列表。模块顶层与 `on_reload` 对共享状态或外部系统的写入无法自动撤销。清单变化需重启。部署及回退时一同切换程序和脚本，无需改表或更新客户端协议。

| 验证 | 结果 |
| --- | --- |
| [管理器](../tests/lua/test_module_manager.lua)和[真实进程](../tests/e2e/test_module_lifecycle.py) | 菱形依赖、启动中断、回调异常隔离、热更增删时钟、逆序清理、重复停服、VM 重建和退出码均通过 |
| Debug 构建与 CTest | 默认 8/8 通过。独立构建启用 `GAME_TEST_MYSQL_CONFIG` 后 9/9 连续两轮通过 |
| 临时 MySQL 26.10 | `test_mysql_conn`、`test_db_proxy`、`test_persistence --multi-table` 通过。另用临时脚本验证玩家和防守快照在两个启动阶段之间加载，预载失败、监听失败都只清理一次 |

### Lua 指定模块与批量热更新

**2026-12-12 · 单服框架。** 过去从进程外只能更新处理器。现在 [SIGUSR1](../src/main.cpp) 在主线程读取[清单](../scripts/reload.list.example)，一次更新指定模块或全部已登记模块。只使用当前配置快照，原 `SIGHUP` 继续更新处理器并独立触发数据库配置重载。更新指令只由服务端接收。

[模块管理器](../scripts/common/module_manager.lua)先编译整批文件，按启动依赖顺序在原表上更新字段，等初检通过再执行候选钩子并复核全部接口。这样同批模块既能看到新依赖，后续单独更新依赖时也能沿用原引用。失败恢复整批模块导出、缓存和状态根表，并保留旧时钟监听列表。回退只覆盖浅快照，已执行的嵌套对象修改、I/O 和定时器注册无法撤销。操作步骤和回退范围见[模块开发文档](architecture/LUA_MODULES.md#3-指定模块与批量热更)。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | 默认 9/9 通过。全新构建启用 `GAME_TEST_MYSQL_CONFIG` 后 10/10 连续两轮通过 |
| [同一连接热更](../tests/e2e/test_hot_reload.py) | 指定、逆序批量、全量、后续单改依赖均通过。非法清单、依赖或接口缺失、覆盖会话表、替换缓存及候选钩子失败均保留旧行为，修复后可再次发布 |
| 临时 MySQL | 验证全量更新 Lua 时尚未发布的数据库配置不生效。连接、DBProxy、`test_persistence --multi-table` 通过，存盘期间批量更新玩家与存盘模块后仍能正常确认 |

首次部署或回退时一同切换程序和脚本并重启。仅向已完成启动且支持该信号的版本发送 `SIGUSR1`。本轮无需修改数据库结构和客户端协议。

### Lua 业务事件与玩法接入

**2026-12-12 · Milestone 1 Step 7**　[事件总线](../scripts/common/event.lua)按模块初始化顺序派发常驻监听，再按注册顺序派发临时监听。一次性监听在调用前注销。监听异常单独记录，派发期间禁止挂起和热更。启动和批量热更都会复核订阅声明，热更失败保留旧监听。停服取消协程时停止派发，模块清理结束释放临时闭包。

[六种业务事件](architecture/LUA_EVENTS.md#3-业务事件清单)覆盖登录、下线、升级、选卡、PVE 与 PvP。PvP 模块订阅登录、升级和选卡，刷新防守快照时复用面板已计算的战力。战斗先通知等级变化，再通知结算结果。复仇取资格确认后的结算时刻。业务事件只在本进程生效，不能保证异步存盘成功。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | 默认 10/10 通过。全新构建启用 `GAME_TEST_MYSQL_CONFIG` 后 11/11 连续两轮通过 |
| [事件](../tests/lua/test_event.lua)与[热更](../tests/e2e/test_hot_reload.py) | 常驻与临时顺序、递归上限、批量注销、协程、停服释放通过。遗漏快照订阅、破坏其他模块监听表均拒绝更新，修复后可重新发布 |
| [玩法回归](../tests/lua/test_brawl.lua) | 连升、选卡写入失败与重试、首通、机器人、真人、延迟复仇确认、战报写入期间断线和重登通过 |
| 临时 MySQL 26.10 | 全量热更前后 6 次登录各写一份初始快照。未升级的战斗和下线未重复写入。加载测试专用表后 `test_persistence --multi-table` 通过 |

首次部署或回退时一同切换程序和 Lua 脚本并重启。客户端协议和数据库表结构保持不变。

### 玩家模块管理器与数据归属

**2026-12-13 · 单服框架。** 登录原先逐一调用钱包、斗士和武库的加载与挂接函数。现在[模块清单](../scripts/gamesvr/modules.lua)用 `player_key` 登记玩家模块，[玩家模块管理器](../scripts/common/player_modules.lua)复用全局依赖顺序，每次登录分别建立六份模块数据。全部加载成功才绑定连接。超时、断线、加载异常或停服取消时逆序清理已进入的模块。正常下线先解绑，最后一条存盘确认后再释放对象。

[常驻对象与在线对象](architecture/PLAYER_DATA_DESIGN.md#玩家模块管理器)通过同一 UID 关联。防守快照随常驻资料保留，按区服索引，缺少所属角色的快照跳过并记录警告。每日 PvP 次数随角色保留到跨天检查，同日重登不清零。此时次数只保存在内存，后续已改为[持久化计数器](#通用计数器与周期重置)。业务模块热更保留对象，首次部署和回退需成套切换 Lua 脚本并重启，无需迁移表或修改客户端协议。

| 验证 | 结果 |
| --- | --- |
| Debug 构建、默认 CTest | 11/11 连续两轮通过。包含[双玩家生命周期](../tests/lua/test_player_modules.lua)、必需加载接口及回调类型校验、玩法和批量热更 |
| 临时 MySQL 26.10 | `test_persistence --multi-table` 通过，验证读库超时重试、存盘中热更、下线补写、停服排空和重登 |
| [真实进程与 WebSocket](../tests/e2e/test_game_config.py) | 6 人登录后重启服务，只重登 1 人，推荐列表中其余 5 个真人 UID 与离线角色完全一致 |

### 单服监控统计

**2026-12-13 · Milestone 5**　连接数包含未登录会话，累计最大耗时也无法反映最近一分钟的变化。[监控模块](../scripts/gamesvr/monitor.lua)区分会话、登录、加载和下线释放状态，采样 Lua 内存、协程、脏记录和各分片积压。消息和事件分别保留累计值与当前分钟的计数、错误、总耗时和最大耗时，停服时输出最后一段。按需发送 `SIGUSR2` 会把累计快照写入现有日志，详见[使用说明](ops/MONITORING.md)。

统计在主线程完成，采样不扫描离线玩家。单次消息耗时限于同步派发，事件明细最多区分 64 个固定名称，其他归入 `*`。大规模在线时采样和日志开销仍需压测。首次部署或回退时同时切换程序和脚本并重启，回退前停止发送 `SIGUSR2`。客户端协议与数据库表结构不变。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与默认 CTest | 12/12 连续两轮通过。[监控测试](../tests/lua/test_monitor.lua)覆盖窗口切换、累计快照隔离、热更、嵌套与异常、标签上限和停服。玩家测试覆盖加载、在线、下线存盘和释放 |
| [无数据库进程](../tests/e2e/test_client_protocol.py) | 同一连接 9 次 Echo 含 4 次错误，信号输出与 Lua 累计快照一致，后续心跳成功 |
| 临时 MySQL | `test_db_proxy`、`test_persistence --multi-table` 和 `test_game_config.py` 通过。验证双分片积压、峰值与重启清零、回调排空，以及真实登录后信号输出在线 1 人、登录事件 1 次 |

### PVE 历史回放与战报过期清理

**2026-12-13 · 单服战斗。** [PVE 结算](../scripts/gamesvr/brawl.lua)保留即时响应，另把完整回放与玩家摘要交给同一个 DBProxy 任务。先写正文，成功后写摘要。玩家紧接着通过 `2205` 查列表或通过 `2207` 读回放时，读写按 UID 在同一分片保序。PVE 和 PvP 共用持久化发号器，登录时预热 `battle` 和 `record` 号段。号段未就绪时拒绝本次挑战，避免本地序号在重启后与已有回放冲突。

[存储接口](../src/script/lua_db.cpp)对摘要和正文统一采用 7 天保留期，读取时过滤已到期的数据，后台按时间索引每表每批最多删除 500 行。两表独立清理，未关联摘要的过期正文也可回收。单场写入沿用逐条自动提交，写入失败可能缺失历史战报，已结算进度不回滚。列表合计展示最近 30 场，PVE 摘要不参与复仇。

新库按 [init.sql](../sql/init.sql) 建表，已有开发库直接给缺少时间索引的战报表加上 `idx_created_at (created_at)`。客户端消息字段与消息号保持不变。回退程序和脚本可保留新增索引，已清理的数据需从备份恢复。详见[使用说明](systems/BRAWL_MVP_DESIGN.md#历史回放与过期清理)。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与默认 CTest | 12/12 连续两轮通过。[玩法测试](../tests/lua/test_brawl.lua)覆盖号段未就绪、PVE 摘要和回放、清理在途防重、热更、满批续删和失败重试 |
| [临时 MySQL 26.10 与 WebSocket](../tests/e2e/test_game_config.py) | 5 场 PVE 在结算后和重启后逐场比对完整回放一致。到期记录从列表消失，按 ID 请求返回 `ERROR_REPLAY_NOT_FOUND`。新增 PvP 后两类战报混排正常 |
| 清理与存盘回归 | 两表各 502 条过期数据分两批清理，保留相同的 5 个有效回放 ID。临时库 `test_db_proxy` 和 `test_persistence --multi-table` 通过 |

### 开发库直接维护当前表结构

**2026-12-13 · Milestone 2**　开发阶段只维护 [init.sql](../sql/init.sql) 和 [cfg_seed.sql](../sql/cfg_seed.sql)。移除五份历史迁移脚本。以后直接修改建表定义，在本机开发库增删对应的表、字段或索引。启动时仍会检查金币列位置，异常日志指向当前建表定义。操作步骤见[第 4.5 节](#45-dbproxy-启动配置和队列行为)。

本次直接为本机开发库的 `d_battle_record` 增加 `idx_created_at (created_at)`，更新表和字段注释，未删除数据。构建和启动均不会自动修改表结构。

| 验证 | 结果 |
| --- | --- |
| Debug 构建和 CTest | 构建成功，12/12 通过 |
| 本机开发库与临时 MySQL 26.10 | 仅用初始化 SQL 和配置种子建库。逐表比对 `SHOW CREATE TABLE`，8 张业务表、5 张配置表全部一致 |
| 临时库联调 | `test_db_proxy`、`test_persistence --multi-table`、`test_game_config.py` 通过，覆盖存盘、战报索引、重启回放和分批清理 |

### 通用物品与奖励

**2026-12-13 · 单服框架。** [玩家物品模块](../scripts/gamesvr/player_items.lua)统一查询、验资、扣除、发放和兑换。首版金币复用钱包，随后改为[统一物品表](#统一物品表)。批量操作先合并重复项，完成余额、上限及整数范围校验后再更新，最后发一次变更通知。PVE、异步 PvP 和复仇按配置发放物品，首通额外奖励与胜利包合并，客户端展示实际到账量。经验、体力、武库仍按各自规则处理。

[配置与持有量](systems/ITEMS.md)新增 `s_item`、`s_reward`、`d_user_item`。本机开发库已直接建表，只导入三种物品和五行奖励明细。其他开发库按当前定义建表并导入新增配置，再配套更新程序、脚本和客户端。空背包无需预建记录。普通资源按行异步存盘，跨行提交没有事务保证，重复发放也不会自动去重。回退时同步恢复程序、脚本和客户端，保留新表中的物品数据。

| 验证 | 结果 |
| --- | --- |
| Debug 构建及 CTest | 13/13 连续两轮通过。覆盖重复项、溢出、整批拒绝、热更、上限、事件和下线补写 |
| 临时 MySQL 26.10 | DBProxy、多表存盘与 WebSocket 实库联调通过。逐场核对奖励与背包，重启后读回余额，验证首次插入和更新原有物品 |
| H5 | Chrome 连接临时 GameSvr，首通结算和背包均显示 50 金币、物品 3001 × 2、物品 3002 × 1。背包与奖励的 64 位编解码和 `protoc` 一致 |

### 统一物品表

**2026-12-13 · 单服框架。** 金币是 `s_item` 中编号为 1 的物品。移除独立钱包、创角写入和登录查询，所有数量由 [player_items.lua](../scripts/gamesvr/player_items.lua) 管理。创角无需预建物品行，首次存盘按 `(user_id, item_id)` 插入或更新。扣完保存 0，重登跳过零值行。`s_item.show_zero` 控制零数量展示，默认仅金币开启。客户端协议不变。

本机开发库中 4 个角色的原余额均为 0，物品表无金币行。已直接删除 `d_user_wallet`，更新 `s_item` 的定义及金币展示配置。8 张业务表、7 张配置表的建表结果与全新初始化库一致，物品配置逐行一致。其他开发库更新前先核对非零余额，确保物品表中已有对应数量。玩家模块清单和创角接口发生变化，程序与脚本需一起更新并重启。

| 验证 | 结果 |
| --- | --- |
| 构建和 CTest | 13 项连续两轮通过，覆盖空背包、零数量展示热更、复合键存盘和玩家隔离 |
| 临时 MySQL | 连接、DBProxy、多表存盘和 WebSocket 集成通过。重启读回 55 金币，扣完下线保存 0，重登再发 7 金币，库内为 7 |
| H5 | Chrome 实测新角色显示 0 金币，首通结算与背包均为 50 金币、物品 3001 × 2、物品 3002 × 1 |

### 通用计数器与周期重置

**2026-12-13 · 单服框架。** [玩家计数器](../scripts/gamesvr/player_counters.lua)按玩法和对象区分免费、付费已用量，支持整批校验与扣除。日、周使用服务器本地日历，可指定秒级重置时刻及每周重置日。活动按配置的开始、结束时间和期号切换。每次访问核对当前周期，离线跨越多个周期也不需要逐日补算。重置不集中写库。

[玩法配置](systems/COUNTERS.md)默认踢馆每关每天免费 10 次，另有 5 次可确认花费 10 金币挑战。真人 PvP 按对手每天 3 次，保留机器人和复仇豁免。H5 展示剩余次数并确认付费。抽奖单抽和十连共用额度，周副本、限时抽奖提供示例配置。新增 `2303/2304` 次数查询，更新 PVE 消费确认及 PvP 周期字段，程序、脚本与客户端需配套更新。计数与扣款在内存中同步完成，普通异步存盘不提供跨行事务。

本机开发库直接新增 `d_user_counter`、`s_counter` 和 `s_counter_period`，只导入 5 条规则、2 条期次。共 9 张业务表和 9 张配置表，结构与全新初始化库一致。其余环境同步建表、导入新增配置后重启。已有 PvP 内存次数不会写入新表。

| 验证 | 结果 |
| --- | --- |
| 构建、CTest | 14 项连续两轮通过。含十连混合扣次、额度不足、热更、日周非零时刻、跨年、活动空档、连续换期及跨期在途补写 |
| 临时 MySQL、WebSocket | 连接、DBProxy、多表存盘和真实协议联调通过。4 次免费及 1 次付费后重启仍限次，未确认和错误价格均被拒绝。过期周副本恢复额度，同期抽奖保留已用次数 |
| H5 | Chrome 临时库设每关免费 1 次、付费 1 次、每次 5 金币。取消确认后再次确认，余额从 50 扣 5 加 20 至 65，次数耗尽后按钮禁用 |

### 玩家行为计数

**2026-12-13 · 单服框架。** [行为模块](systems/BEHAVIOR.md)订阅踢馆、PvP、物品变化、升级、登录和领悟。新行为在配置库声明字段后，玩法成功结算时调用一次 `record`。同一行为按多条规则分别过滤、累计或取最大值，整批更新后派发 `BEHAVIOR_CHANGED`。任务、活动、成就可以复用同一进度。客户端通过 2305、2306 查询本人进度。

本机开发库直接新增 `d_user_behavior`、`s_behavior_type`、`s_behavior_rule` 和 `s_behavior_period`，导入 6 种行为、11 条规则和 2 个期次。10 张业务表、12 张配置表结构与全新初始化库一致。其他环境首次部署需同步表结构、新配置、程序和脚本并重启。后续可热加规则，已有角色从发布后开始计数。

| 验证 | 结果 |
| --- | --- |
| Debug 构建、CTest | 15 项各连续通过两次。覆盖新行为一次上报匹配三条规则、字段校验、条件过滤、达标、数值上限、跨期、角色隔离、存盘在途补写和热更拒绝 |
| 临时 MySQL、WebSocket | 连接、DBProxy、多表存盘和配置联调通过。在线新增活动从零计数，回放不重复计数，重启后读回活动、物品和战斗进度 |
| H5 编解码 | 2305 请求与 `protoc` 编码逐字节一致，2306 响应中的 `9007199254740993` 经 `BigInt` 解码后保持精确 |

### Lua 业务枚举

**2026-12-13 · 单服框架。** [配置生成器](../tools/codegen/generate_config_seed.py)从 `s_behavior_type`、`s_item` 和 `s_counter` 的 `code` 生成 `BehaviorType`、`ItemID`、`CounterID`。启动校验种子编号，发布配置时同步更新枚举。业务可缓存只读枚举，未知成员及写操作会报错。固定的资源变更原因、方向、奖励包、重置周期、统计方式和玩家模块统一在 [enums.lua](../scripts/config/enums.lua) 声明。

行为上报和进度通知使用数字类型号。购买次数单独传入 `ItemReason.COUNTER` 和玩法编号，配置按成员名过滤。本机开发库直接更新三张配置表的字段、索引和相关行为规则，未改玩家存档和客户端协议。其他环境首次部署需同步配置结构、种子、服务端及脚本并重启。

Debug 构建通过，15 项 CTest 各通过两次。新增覆盖生成结果一致性、重复和非法名称、只读校验、拒绝旧字符串参数、热加成员与失败回退。临时 MySQL 的连接、DBProxy、多表存盘、WebSocket 热更及重启恢复通过。实库改名 `GOLD` 被拒绝，修复后恢复发布。本机 10 张业务表和 12 张配置表结构与新建库一致，物品、次数、行为及其排期配置一致。

### 从构建目录启动 GameSvr

**2026-12-13 · 启动修复。** 从 `build/` 直接运行时，默认入口 `scripts/main.lua` 曾因相对路径不存在而加载失败。CMake 配置阶段为构建目录创建脚本链接，沿用原有启动参数和热更逻辑。[生命周期测试](../tests/e2e/test_module_lifecycle.py) 增加从 CTest 工作目录直接启动的用例。

本机分别从项目根目录、构建目录启动，另在构建目录启用本机 MySQL，均通过 `127.0.0.1:9001` 的 WebSocket 握手和 Ping/Pong，正常停服。连库加载 4 个角色和 4 份防守快照。CTest 15 项全部通过。

### 区分未启用数据库与内部错误

**2026-12-13 · 开发登录。** 未设置 `GAME_DB_PASSWORD` 时，进程启动日志提示角色登录不可用，`C2S_DevLogin` 返回 `ERROR_DB_DISABLED`（105）。H5 提示设置数据库密码环境变量并重启服务端。处理器异常继续使用 `ERROR_INTERNAL`。更新程序、脚本和 H5 后重新启动服务端并刷新页面。

CTest 15 项通过。WebSocket 测试覆盖离线模式的心跳、登录错误码和真正的内部错误。临时 MySQL 联调通过，覆盖创角、登录、配置热更及重启恢复。本机开发服启用 MySQL 后读回 4 个角色与 4 份防守快照。

### 阿里云 ECS 私有试玩部署

**2026-12-13 · 单服与 H5。** [云端部署](ops/ECS.md)采用独立 MySQL 数据卷和新凭据，服务只监听回环地址，通过 SSH 转发访问。H5 统一使用站点路径代理 WebSocket，移除页面中的开发凭据，按文本展示玩家昵称和战报摘要。公网域名、访问策略与证书待配置。

Linux 构建支持 CMake 模块查找 Protobuf，复用 3.21 的 UTF-8 校验，修正 GCC 13 对常量 SQL 模板和快照初始值的编译问题。Ubuntu 24.04 上 Release 构建、客户端协议和 Lua 热更测试通过。Chrome 加载当时的登录页，代理后端完成创角、踢馆、回放和重登存盘验证。本机 Debug 15 项 CTest 通过。未同步本机玩家数据。

### ECS 数据库公网连接

**2026-12-13 · 云数据库。** [MySQL 端口映射](ops/ECS.md#mysql-公网直连)支持按实例配置 IPv4 绑定地址，默认仅本机。本次在 ECS 上启用 TCP 19306 公网访问及 TLS，保留原数据卷、数据库账号和游戏服回环连接。先备份两库，确认无玩家在线后停游戏服，仅重建 MySQL 容器，数据库健康后恢复游戏服。未调整阿里云安全组。

本机通过公网地址和 CA 验证成功读取业务库及配置库，角色数和规则数与变更前一致。云端 MySQL 健康，游戏进程恢复角色和防守快照，H5 返回 HTTP 200。

### 小象团团与战报演出

**2026-12-13 · 单角色与动画。** 新角色、玩家防守快照、PvP 陪练和 10 个关主统一使用小象团团。移除选角界面、旧立绘及旧骨架。[开发登录](architecture/CLIENT_PROTOCOL.md)只传区服、账号与创角名，保留原字段号 4 和错误码 104，防止复用。档案与快照保留形象 ID。配置只接受 ID 7。保留战斗数值、物品 ID、武库、升级选择和历史回放。技能 2002 更名为旋风连拳，物品 3001 和 3002 现为香蕉与星星徽章。

模型与动作由 Blender 生成可编辑工程和 GLB，H5 对 33 根骨骼、11 段动作采样，并叠加眨眼、鼻尖及耳尖运动。首页可点击打招呼，免登录友谊赛和正式比赛共用战报播放器。左侧橙领巾，右侧青领巾。本机选择的性格只改变演出，服务端继续决定命中、扣血和胜负。

本机开发库在保留原值副本后更新 4 个角色、4 份防守快照和配置，核对等级、经验、战力、防守属性、武库、技能与背包一致。其他环境更新时须同时同步种子中的形象、关卡和道具配置、现有角色与快照的形象 ID、服务端程序、Lua 和完整 H5 目录。旧形象配置会被启动校验拒绝。此次未更新 ECS。需回退时将同一版本的配置、角色形象 ID 与程序、脚本、页面一起恢复。

| 验证 | 结果 |
| --- | --- |
| 构建与回归 | 15 项 CTest 通过。临时 MySQL 的多表存盘、WebSocket 创角、配置热更、PvP 和重启回放通过 |
| 真实 H5 联调 | Chrome 连接临时 GameSvr 首通第 1 关，升至 2 级，获得 50 金币、2 根香蕉、1 枚星星徽章。完成升级三选一，回放日志、剩余生命与首场一致，无重复发奖 |
| 模型与离线试玩 | 从源网格和已保存工程重导出 GLB 一致。Chrome 验证动作预览、慢放与拖动、性格选择、2 倍播放、跳过、重播、关闭和移动端布局。友谊赛未创建 WebSocket |


### 团团的立体道具与试招

**2026-12-13 · H5 战报。** 原来贴在手上的平面图标无法随团团转身，也不方便对齐鼻尖。新增 4 段 Blender 关键帧动作，沿用原 33 根骨骼。H5 按需创建 15 件立体道具，从手掌和鼻尖采样位置。近身动作按接触帧决定移动距离，投掷在离手时保留姿态并绕道具中心旋转。命中时同步播放图案、音效与战报反馈。首页可选完整友谊赛或单件道具试招，动作预览可换道具、旋转、慢放和试听。

这次只调整客户端演出。真实伤害、触发次数和胜负继续由原战报决定，未改动协议、数据库、种子或游戏服。单件试招只使用本地示例数值。发布与回退须整套替换 H5 文件及其 `tuantuan/` 子目录，避免旧 GLB 缺少新动作。未部署到 ECS。

Chrome 已验证全部 15 件道具试招、手掌与鼻尖挂点、双扇开合、投掷过程跳过、2 倍回放、窄屏布局、音效静音和模型加载失败降级。临时 MySQL 和 GameSvr 验证创角、首关、升级、历史回放及结算一致，15 项 CTest 通过。两个来源重导出的角色 GLB 字节一致，道具包已用 Blender 导入并核对全部 15 个网格及顶点色。

### 云端初始化编码

**2026-12-13 · MySQL。** 检查 ECS 初始化文件与库内字节，发现客户端连接默认使用 latin1，导致中文配置和注释乱码。两个 SQL 文件各自声明 utf8mb4，离线配置生成器允许这条固定指令。临时 MySQL 测试逐个以 latin1 会话执行脚本，核对金币名称和角色形象字段注释。本机重新编译，15 项 CTest 通过。

### 团团服务端和 H5 发布到 ECS

**2026-12-13 · 云端发布。** 将代码推送 GitHub，ECS 获取提交 `de82135`，核对源码后在云主机上构建并打包。备份旧版本和两库，修复中文配置、表和字段注释，2 个角色及 2 份防守快照切换为团团。逐表核对其他业务数据保持一致。停用同机空闲的其他应用及其独立数据库，保留数据卷和项目原有网络设置。

本机 15 项 CTest、独立临时 MySQL 集成测试与团团浏览器测试通过。云端协议与热更测试通过，56 个安装文件校验一致。经私有试玩入口验证以往战报、15 件道具、创角、踢馆和重登。实战与回放一致，重播未重复扣次或发奖，详见 [ECS 验证记录](ops/ECS.md#验证记录)。

### 团团领巾配色

**2026-12-18 · H5 美术。** 领巾采用 Y05 明黄和 G03 青柠绿。更新模型、着色器、试玩名称及两侧立绘。对比 GLB，只有领巾、结和飘带的 4,458 个顶点变色，奶油饰边、骨骼和动作保持原样。Chrome 验证两侧待机帧配色、损坏模型时的双立绘、15 件道具、窄屏跳过及战报重播。协议、游戏服和数据库无改动。

### 横版商业街机界面重塑

**2026-12-18 · H5 界面。** 替换原纯文本网页表单式大厅与弹窗，全面改为全屏横版日落天台街机视觉（`#cabinet` 横屏锁容器，竖屏手机自动旋转 90°，页面零滚动）。统一采用 [title.webp](../client/battle2d/arena.js) 与 [rooftop.webp](../client/battle2d/arena.js) 暖色街头漫画视觉与 SVG 图标体系：标题页由明黄与青柠双 3D 团团在天台对峙，登录与道场试招收束为浮层；大厅改为顶部资源条 + 左侧实时 3D 团团展台与紧凑属性板 + 右侧四页签可视化卡片（街头踢馆、异步乐斗、战报复仇、武库图鉴）；战斗采用全屏格斗斜切血条 HUD、可折叠战报抽屉与不遮挡胜者欢呼的结算横幅；升级三选一改为三张并排发光领悟卡。同步更新 [bootstrap.sh](../deploy/ecs/bootstrap.sh) 安装 `*.css` 和 `*.webp`。协议、游戏服和数据库均无改动。

Chrome Playwright 回归（`npm test --prefix tools/tuantuan`）通过，覆盖 `1280×720`、`660×320` 与 `320×660` 竖屏旋转下的布局、双团团互动、15 件道具试招、折叠战报、跳过重播与模型损坏双立绘降级，并对标题页、道场试招、登录浮层、战斗、大厅四页签和三选一弹窗完成桌面与移动端截图视觉核对。

### 团团受击与战斗情绪表情系统

**2026-12-18 · H5 角色演出。** 原面部着色器在受击时只做普通眨眼且受击白闪过强，导致表情变化几乎不可见。现扩展 [ink.js](../client/battle2d/arena.js) 增加 `emotion(pain, tear, sad, angry)` 与时间驱动通道，配合 [actor.js](../client/battle2d/arena.js) 眉骨/双耳/头颈/长鼻骨骼联动、[bursts.js](../client/battle2d/arena.js) 漫画泪滴与怒气粒子、[fighter.js](../client/battle2d/arena.js) 和 [battle_director.js](../client/js/ui/battle_director.js) 情绪弧线：受击瞬间呈现 `> <` 痛苦痛呼与飞溅泪滴（同步柔和白闪避免遮盖五官），击退后依据血量、重击/暴击、缴械/中毒与连挨状态自然留存为**悲伤落泪**或**气鼓鼓发怒**（倒八怒目、红颊、咬牙怒吼与额角 `💢`），反击与狂扔触发怒打或含泪怒打，倒地保持痛苦落泪，眩晕显示螺旋眼；待机与胜利表情保持不变。协议、游戏服与数据库无改动。

Chrome Playwright 回归（`npm test --prefix tools/tuantuan`）通过，新增断言验证战斗期间 `pain / tear / sad / angry` 四通道均真实触发（`> 0.7`），并通过 6 格高清面部特写与实战截图核对视觉效果，随后已同步发布至阿里云 ECS 并通过全量 SHA-256 与线上 Chrome 校验。

### 团团胜利转鼻子庆祝演出

**2026-12-18 · H5 角色演出。** 在 [actor.js](../client/battle2d/arena.js) 为 `Victory` 动作加入 360° 象鼻挥转与逐节弹性甩尾、节拍摇耳效果，同步作用于战斗胜利、动作预览和主页点击打招呼；[fighter.js](../client/battle2d/arena.js) 在胜利结算展示期间持续循环转鼻（不再定格），[bursts.js](../client/battle2d/arena.js) 与 [battle_director.js](../client/js/ui/battle_director.js) 从旋转鼻尖释放金色星星彩光。Chrome Playwright 回归新增鼻尖圆周轨迹断言并通过，同步发布至 ECS 并核对线上全部 33 个 H5 文件一致。

### 单一主界面常驻战区与边打边管架构

**2026-12-19 · H5 主界面重构。** 移除会阻断全屏操作并锁死底层的战斗弹窗，将 [index.html](../client/index.html)、[style.css](../client/styles/base.css)、[lobby.css](../client/styles/panels.css)、[stage.css](../client/battle2d/arena.js) 与 [app.js](../client/js/app.js) 整合为单一横版主界面并进一步升级为**王者荣耀 / 率土之滨式全屏战斗主界面 + 覆盖式子界面浮窗**：

* **100% 全屏主世界舞台**：日落天台战斗舞台始终铺满全屏（无笨重顶栏与分栏边框），待机双 3D 团团与实时战斗无缝原位衔接，战斗双血条与紧凑结算条自动避开顶角悬浮铭牌与底部导航栏。
* **四周悬浮商业 HUD**：左上角为描金圆形头像铭牌（等级、战力、经验条）与限时活动浮标（升级三选一提醒）；右上角为悬浮体力、金币与系统状态胶囊；底部左侧为圆形发光功能图标列（背包、武库、战报、试招、图鉴），底部右侧为王者风格斜切金属主战按钮（游客「友谊试玩 / 开始冒险」，登录后「异步乐斗 / 闯关踢馆」）。
* **覆盖式子界面浮窗（边打边管）**：点击背包、武库、战报、踢馆、乐斗、试招或登录均在全屏战斗舞台上方弹出居中描金半透子浮窗（`#sub-overlay` / `#sub-window`），采用双列卡牌/格子排版并在标题栏提示「⚔️ 天台战斗实时进行中」，背景战斗全程不中断，且顶部资源条与底部主导航栏随时可点击切换、点空白遮罩或按 `Esc` 一键收起；在子浮窗内点击开打、复仇、回放或试招后自动收起浮窗展示全屏激战。协议、游戏服和数据库均无改动。

tests/test_tuantuan.mjs 验证 100% 全屏主舞台尺寸、登录与试招浮窗交互、战斗进行中弹出并切换多个覆盖式子界面且背景对战顺利完赛、`1280×720` / `660×320` / `320×660` 竖屏旋转无遮挡、领巾配色、四通道受击表情与胜利转鼻轨迹，Chrome 回归全绿；完成桌面 `1280×720` 与移动端 `660×320` 共 9 张实机多状态截图视觉核对并同步发布至阿里云 ECS。

### ECS 公网 80 端口直连访问

**2026-12-19 · 云端入口。** 在 [deploy/ecs/nginx.conf](../deploy/ecs/nginx.conf) 新增 `0.0.0.0:80` 监听（保留 `127.0.0.1:19080` 用于本机健康检查，GameSvr 仍仅监听 `127.0.0.1:19901`），无需本机 SSH 端口转发即可通过公网 `http://47.102.44.119/` 直接游玩并经同源 `ws://47.102.44.119/ws` 连接游戏服。Chrome 直连实测页面加载、双 3D 团团渲染与 WebSocket 握手均正常，非同源 `/ws` 请求继续返回 `403`。详见 [ECS 访问说明](ops/ECS.md#访问)。

### 清理前端「街头」文案与重制标题 Logo

**2026-12-20 · H5 文案与美术。** 移除 [tools/web_client/](../client/) 下全部「街头」文案（页面标题与品牌统一为《小象大乐斗》，主按钮改为「开始冒险 / 闯关踢馆」，同步更新浮窗标题、提示语、错误文案与关主标签），并重制透明通道 [title.webp](../client/battle2d/arena.js) 标题图（`小象大乐斗`）。Chrome 回归测试、实机截图与 ECS 公网直连核对全部通过。

### 单服排行榜与周期发奖落地

**2026-12-20 · 全栈（SQL + C++ + Proto + Lua + H5）。** 按 [单服排行榜与排名奖励](systems/RANK_DESIGN.md) 完整实现四类榜单（战力榜、等级榜、踢馆榜历史最高值，乐斗周榜按自然日单对手首胜累计）、同类多期重叠发奖与离线金币领奖闭环：

* **数据库与静态配置**：在 [sql/init.sql](../sql/init.sql) 新增 `d_rank_entry`、`d_rank_pvp_win`、`d_rank_reward`（`game_svr_db`）与 `s_server_config`、`s_rank_board`、`s_rank_period`、`s_rank_reward_tier`（`game_cfg_db`），在 [sql/cfg_seed.sql](../sql/cfg_seed.sql) 写入开服 1~7/1~3/1~5 天期次与两套 1~100 名连续奖励档，并在 [generate_config_seed.py](../tools/codegen/generate_config_seed.py) 导出 `RankBoardID` 枚举；本机开发库已直接同步建表与配置初值（13 张业务表、16 张配置表）。
* **C++ 内存索引与原子 SQL**：新增 [rank_index.{h,cpp}](../src/core/rank_index.h)（`boost::multi_index_container` 维护 `hashed_unique(user_id)` 与 `ranked_unique(score DESC, reached_at ASC, reach_seq ASC, user_id ASC)`，O(log N) 查本人名次与门槛计数、O(log N + K) 分页，`TopBefore(end_at)` 支持重启补结），所有权归 `LuaEngine`（热更不丢榜）。[lua_db.cpp](../src/script/lua_db.cpp) 实现启动分页预载、`RankSqlBuilder::BatchInsertRewards(1..100)` 单语句多行参数化整期发奖，以及单条自动提交多表 `UPDATE d_user_item JOIN d_rank_reward` 原子加金币与回读核对。
* **协议与 Lua 业务**：新增 [proto/client/rank.proto](../proto/client/rank.proto)，在 [messages.proto](../proto/client/messages.proto) 登记 `2401~2408`、在 [errors.proto](../proto/client/errors.proto) 新增 `230~235`。[rank.lua](../scripts/gamesvr/rank.lua) 实现单调时钟/顺序号保护、结算围栏与延迟高分队列、空榜处理、重登红点与热更保留；[autosave.lua](../scripts/common/autosave.lua) 新增 `wait_clean / sync_baseline`，[player_items.lua](../scripts/gamesvr/player_items.lua) 与 [player.lua](../scripts/gamesvr/player.lua) 实现按 UID 串行的独立领奖协程（断线仅取消回包，核对完成前阻止释放和重登、暂缓金币变更并同步内存基线）。
* **H5 商业排行榜浮窗**：在 [proto_codec.js](../client/js/net/proto_codec.js)、[index.html](../client/index.html)、[lobby.css](../client/styles/panels.css) 与 [app.js](../client/js/app.js) 新增底部「🏆 排行」图标与未领红点、全屏覆盖式排行榜子浮窗（四类榜 +「🎁 我的奖单」、期次切换、实时/获奖名单切换、倒计时、奖励档位预览、分页、固定本人名次条含第 101 名及一键领币，保留 64 位精度并串行查榜，支持战斗/领悟期间实时增量刷新）。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | 17/17 通过（新增 `rank_index` Boost.MultiIndex 单测与 `rank_system` 覆盖同秒先到、降战力保纪录、3/4·10/11·50/51·100/101 边界同分、同类多期重叠结算、PvP 首胜全边界、空榜、热更、余额溢出及配置热更拒绝） |
| 临时 MySQL + 真 WebSocket E2E | `test_rank_e2e.py` 与 `test_game_config.py` 全通过，验证真实创角/踢馆/PvP 上榜、跨截止重启补结、`d_rank_reward` 入库、红点、原子领币、重复领币拒收、零金币账号自动补行领币与战后 `autosave` 增量不覆盖 |
| H5 回归与视觉验收 | `npm test --prefix tools/tuantuan` 通过；Chrome 实机完成 `1280×720`（底栏红点、实时榜、已结算一键领币、我的奖单与领币即时反馈）及 `660×320` 移动端横屏截图验收，零报错零遮挡 |

### Blender 4.3 团团 3D 模型精修与多材质烘焙升级

**2026-12-20 · Blender 4.3 + H5 着色器。** 使用无头 Blender 4.3（`bpy==4.3.0`）对小象团团做手办级建模、穿搭、AO 烘焙与多材质渲染升级，完全保持既有 33 根骨骼、15 段动作、15 件道具挂点与四通道受击表情兼容：

* **造型与乐斗穿搭**（mesh.mjs）：升级为 58 个部件 / 57,815 个顶点，新增 5 缕渐变层次刘海、加厚耳廓卷边与暖粉绒感耳窝、高细分身躯与奶油浅腹斑、珍珠芯金星发夹、领巾金属环扣、带金星徽章的冠军腰带、紧贴手腕的运动护腕、脚踝护带与三簇尾刷；主角采用 Y05 明黄饰条、对手自动映射为 G03 青柠绿饰条。
* **Blender 4.3 真实 64 射线 AO 烘焙与 5 材质分区**（rig.py）：在 Blender 中通过 `BVHTree` 对整身模型执行 64 射线半球环境光遮蔽烘焙并做 2 轮拓扑平滑，写入 `COLOR_0.a`（不增加贴图开销）；按 `Skin / Face / Cloth / Hair / Gloss` 拆为 5 个材质槽并同步保存可编辑的 `tuantuan.blend`（从工程二次导出与源构建逐字节一致）。
* **多材质 NPR-PBR 卡通着色与日落融景**（[actor.js](../client/battle2d/arena.js)、[ink.js](../client/battle2d/arena.js)）：接入实时烘焙 AO（暖紫莓色缝隙影）、皮肤次表面散射与柔光高光、织物微纹理与棉边绒光、头发天使环各向异性高光、金属/釉面清漆高光，配合日落天台暖金轮廓光与无噪点 12 采样色相自适应彩墨描边；同步重渲 450×450 透明立绘 [portrait.png](../client/battle2d/arena.js) 与 [rival.png](../client/battle2d/arena.js)。

`npm test --prefix tools/tuantuan` 全通过（33 骨骼、15 动作、15 道具、Y05/G03 配色、四通道表情、胜利转鼻、双立绘降级及全屏/移动端布局零报错），并完成主舞台、侧视图、出拳与双立绘升级前后对比验收，随后同步发布至阿里云 ECS（http://47.102.44.119/）。

### 官方 NICI 阿马杜毛绒基础素体与皮肤槽架构定型

**2026-12-20 · Blender 4.3 Voxel Remesh + 毛绒着色器。** 确定 amadou_master_ref.jpg（NICI 阿马杜圆润毛绒版）为《小象大乐斗》官方基础素体及后续所有皮肤的统一底座，彻底消除旧版多球拼装感：

* **Blender 4.3 Voxel Remesh 一体化建模与皮肤槽**（amadou_build.py）：头、鼻、奶油耳窝大耳通过 `VOXEL REMESH + Smooth` 融为一块无缝暖灰丝绒网格，梨形胖身躯、手臂、大腿与尾巴融为一体并施加 3D 顺毛长绒雕刻位移，配圆润米白肉垫小爪与三趾胖脚；顶部冰蓝毛球冬帽（`Headwear`）与双层垂尾冰蓝毛绒围巾（`Neckwear`）作为独立皮肤槽绑定在既有 33 骨骼上，采用真实 3D 手臂胶囊距离权重 + 4 骨骼上限归一化与 64 射线 BVH AO 烘焙，从 `amadou.blend` 二次导出逐字节一致（4,200,800 字节）。
* **毛绒/丝绒/摇粒绒渲染与零内缝描边**（[ink.js](../client/battle2d/arena.js)、[actor.js](../client/battle2d/arena.js)）：新增顺垂长毛丝微肌理 + 绒毛柔光晕（`Fur`）、摇粒绒卷粒微肌理（`Accessory`）、暖灰丝绒光泽（`Velour`），轮廓通道改为仅对外缘剪影做极柔收边（彻底消除内部拼装黑线）；五官 1:1 还原阿马杜紧挨椭圆白底黑瞳与细短弯眉，并保留全部痛苦/落泪/悲伤/发怒/眩晕/胜利转鼻动态表情；主角为经典冰蓝配饰（`ICE`），对手镜像自动切换为薄荷绒绿（`MINT`）。同步更新 450×450 双立绘与 test_tuantuan.mjs。

`npm test --prefix tools/tuantuan` 全通过（33 骨骼、15 动作、15 道具、ICE/MINT 配饰、四通道表情、胜利转鼻与双立绘降级零报错），完成 560×560 原图对照、五姿态表情总览与日落天台双象实机核对，并同步上线至阿里云 ECS（http://47.102.44.119/）。

### 每日任务、每周任务与成长成就领奖系统落地

**2026-12-20 · 全栈（SQL + C++ + Proto + Lua + H5）。** 复用既有 [玩家行为计数](systems/BEHAVIOR.md)（`player_behavior`）与 [通用物品与奖励](systems/ITEMS.md)（`player_items`、`ItemReason.QUEST`），完整实现每日任务（5 项）、每周任务（3 项）与成长成就（10 项）闭环：

* **数据库与静态配置**：在 [sql/init.sql](../sql/init.sql) 新增 `d_user_quest`（`game_svr_db`，`period_id / reset_at / claimed_at` 标 `@save`，按 `(user_id, quest_id)` 全量快照 UPSERT）与 `s_quest`（`game_cfg_db`）；在 [sql/cfg_seed.sql](../sql/cfg_seed.sql) 新增 `s_behavior_rule` `202`（每日参与乐斗）与 `203`（本周乐斗胜利）、`s_reward` `11~18` 奖励包及 18 条 `s_quest` 配置。本机开发库已直接同步建表与种子（14 张业务表、17 张配置表）。
* **C++ 绑定与协议**：在 [lua_db.cpp](../src/script/lua_db.cpp) 暴露 `cpp.db_load_quests`（复用 `LoadProgressRows<DUserQuest>` 过滤过期日/周记录并始终加载永久成就）并接入 `d_user_quest` 全量快照 UPSERT；新增 [proto/client/quest.proto](../proto/client/quest.proto)，在 [messages.proto](../proto/client/messages.proto) 注册 `2501~2506`、在 [errors.proto](../proto/client/errors.proto) 注册 `240~244`（共 41 条客户端消息、36 个错误码）。
* **Lua 配置与业务**：[brawl_cfg.lua](../scripts/config/brawl_cfg.lua) 强校验 `s_quest` 的 `category ↔ behavior.reset_type` 一致性、`rule_id` / `reward_id` 存在性及热更防删/防改类；[quest.lua](../scripts/gamesvr/quest.lua) 实现登录加载、跨日/跨周重置判定、老角色最高等级/最高通关永久成就保底补齐、排行榜领币互斥锁检查、单条领奖、分类/全量一键领奖及物品上限部分可领回退保护。
* **H5 商业浮窗与红点**：在 [proto_codec.js](../client/js/net/proto_codec.js)、[index.html](../client/index.html)、[style.css](../client/styles/base.css)、[lobby.css](../client/styles/panels.css) 与 [app.js](../client/js/app.js) 新增底栏翡翠绿「📋 任务」图标与实时红点 `#quest-dot`，覆盖式子窗含三分类页签与独立红点、重置倒计时、可领置顶排序、进度条、多物品奖励胶囊、未完成快捷「前往」跳转、单条领奖与「🎁 一键领取」，登录/战后/领悟后自动刷新并同步顶栏金币与背包。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | 18/18 通过（新增 `quest_system` 覆盖打卡领奖、防重领、多档同规则、跨日/跨周/永久重置、老角色保底、分类与全量一键领、物品上限部分领与回滚、排行榜锁互斥及全模块热更；`test_config.lua` 新增 `s_quest` 非法热更拒绝） |
| 临时 MySQL + 真 WebSocket E2E | `test_quest_e2e.py`、`test_rank_e2e.py` 与 `test_game_config.py` 全通过，验证登录打卡、踢馆首通、一键领奖、`d_user_quest` 落库与重启防重领 |
| H5 回归与视觉验收 | `npm test --prefix tools/tuantuan` 通过；Chrome 连接本机真实 `game_server` + MySQL 完成 `1280×720`（红点、每日/每周/成就三页签、一键领奖后金币 `0 -> 30` 与红点清零）及 `660×320` 移动端横屏截图验收，零报错零遮挡 |

### 正式账号体系（注册/登录、Token 免密重连、异地顶号互踢与安全切号）

**2026-12-20 · 全栈（SQL + C++ OpenSSL + Proto + Lua + H5）。** 移除开发期无密码 `C2S_DevLogin`，完整上线正式账号鉴权与会话生命周期体系：

* **数据库表（`sql/init.sql`）**：新增全局账号凭证表 `d_account`（主键 `account`，存 16 字节随机盐 `password_salt`、PBKDF2-HMAC-SHA256 哈希 `password_hash`、单次轮换会话令牌 SHA-256 哈希 `token_hash`、`token_expire_at`、`status`、`last_login_at`），不落明文密码与明文令牌；本机开发库已直接同步建表（15 张业务表）。
* **C++ OpenSSL 密码学与分片 DB 接口**：新增 [crypto.{h,cpp}](../src/core/crypto.h)（OpenSSL `PKCS5_PBKDF2_HMAC` 20,000 次迭代 + `RAND_bytes` + `CRYPTO_memcmp` 常量时间比对 + FNV-1a 账号分片键）并在 `CMakeLists.txt` 链接 `OpenSSL::Crypto`；在 [lua_db.cpp](../src/script/lua_db.cpp) 注册 `cpp.auth_hash_password / auth_verify_password / auth_new_token / auth_hash_token / auth_const_eq` 与按账号分片串行的 `cpp.db_auth_load / db_auth_create / db_auth_update_token`。
* **协议与 Lua 鉴权模块**：新增 [proto/client/auth.proto](../proto/client/auth.proto)，在 [messages.proto](../proto/client/messages.proto) 将 `2001~2009` 升级为 `C2S/S2C_Register`、`C2S/S2C_Login`、`C2S/S2C_TokenLogin`、`C2S/S2C_Logout` 与服务端下推 `S2C_Kicked`，在 [errors.proto](../proto/client/errors.proto) 注册 `106~112`（共 48 条客户端消息、43 个错误码）。[auth.lua](../scripts/gamesvr/auth.lua) 实现账号/密码校验、按账号连续失败 5 次锁 30 秒限频（热更保留状态）、每次登录/自动重连单次令牌轮换、同账号异地顶号（先鉴权→下推 `S2C_Kicked`→解绑触发 `autosave.release` 并关闭旧连接→轮询等待旧角色脏数据全部落盘释放后再 `player.load`，彻底杜绝回档与双端互踢死循环）、历史 `d_user` 老角色注册同名账号无缝认领、以及 `C2S_Logout` 不断链安全退号与结构化审计日志；[player.lua](../scripts/gamesvr/player.lua) 扩展 `logout(..., keep_session)` 支持同连接直接切号。
* **H5 通行证浮窗与切号**：在 [proto_codec.js](../client/js/net/proto_codec.js)、[index.html](../client/index.html)、[style.css](../client/styles/base.css)、[lobby.css](../client/styles/panels.css) 与 [app.js](../client/js/app.js) 升级「🔑 密码登录 / ✨ 注册新号」双页签浮窗（折叠高级 WS 地址）、`localStorage` 会话令牌自动免密重连（无令牌游客保持零建链）、`S2C_Kicked` 被顶下线提示与自动清令牌回游客态、以及右上角「切号」一键安全退出按钮。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | 19/19 通过（新增 `auth_system` 覆盖真实 OpenSSL 哈希/验密/常量比对、格式拦截、重复注册、错密不踢在线、5 次限频与热更保留、封禁拦截、带未刷盘脏数据的异地顶号零回档、Token 单次轮换防重放与过期、安全退号同连接切号及历史老角色认领；同步更新 `brawl_m1`、`client_protocol`、`lua_hot_reload` 与 `generate_tables`） |
| 临时 MySQL + 真 WebSocket E2E | `test_auth_e2e.py`、`test_quest_e2e.py`、`test_rank_e2e.py` 与 `test_game_config.py` 全通过，验证 `d_account` 无明文存储、限频、真实顶号 `S2C_Kicked` + CLOSE 与战后金币零回档、令牌轮换与 `Logout` 作废、同连接切号及重启认领历史老角色 |
| H5 回归与实机双端验收 | `npm test --prefix tools/tuantuan` 通过（保持游客无 WebSocket 建链）；Chrome 双上下文实机连接本机 `game_server` + MySQL 验证注册存令牌→刷新免密自动重连并轮换→`660×320` 异地登录顶下 `1280×720` 旧端弹红条提示→一键「切号」安全退号，全部零报错零遮挡 |

### 经典 2D 企鹅武馆美术体系统一与双武器精简上线

**2026-12-26 · 美术管线 + 配置/Lua + 正式 H5 2D 引擎。** 将全端美术与核心战斗演出从旧版 3D 小象（~5.9 MB）正式切换为**经典 2D 红巾企鹅武馆风格**，同步按确定命名归档美术源文件、裁剪旧武器/旧技能仅保留双主力兵器，并完成正式 H5 客户端全量切换：

* **规范化美术源目录与自动构建管线**：新建 [assets/art/](../assets/art/README.md) 统一管理原始角色图（`characters/char_penguin_red.png`）、兵器原图（`weapons/wpn_1006_kaishan_hammer.png`、`weapons/wpn_1008_jinyue_sickle.png`）与动作参考素材（`references/`）。新增 [tools/art/build_2d_assets.py](../tools/art/build_2d_assets.py) 自动裁边压缩为 384px WebP、分离企鹅躯干素体（红巾主角 / 蓝巾对手 / 金巾擂主）与 128px 头像、精准识别武器红布缠柄中心握点 `(gripX, gripY)` 并生成 [manifest.json](../client/battle2d/assets/manifest.json)，全套运行时精灵仅 **64.7 KB**（含头像总计 ~77 KB）。
* **全栈裁剪为双兵器 / 零技能**：更新 [sql/cfg_seed.sql](../sql/cfg_seed.sql) 与本机开发库 `game_cfg_db` / `game_svr_db`：`s_species` `7` 统一为「红巾企鹅」，`s_weapon` 精简为仅保留 `1006 开山金锤`（重锤撼地）与 `1008 金月弯镰`（弯镰连斩），清空 `s_skill`（0 行），同步更新 10 关企鹅武馆 Boss、任务文案及老玩家武库/防守快照；[brawl_cfg.lua](../scripts/config/brawl_cfg.lua) 将 `CONST.INIT_WEAPON_ID` 设为 `1006` 并移除了对已删武器/技能的强检，[pvp.lua](../scripts/gamesvr/pvp.lua) 兼容空技能池；同步更新 [test_config.lua](../tests/lua/test_config.lua)、[test_brawl.lua](../tests/lua/test_brawl.lua)、[test_game_config.py](../tests/e2e/test_game_config.py) 与 [test_auth_e2e.py](../tests/e2e/test_auth_e2e.py)。
* **原生 Canvas 2D 战报引擎与正式 H5 入口切换**：新增 [client/battle2d/](../client/battle2d/replay_engine.js)（离线烘焙 1280×720 中式武馆擂台、关节摆动翅手实握缠柄、恒速实跑与脚印烟尘绝不闪现、挥击刀光/跳砸裂地/受击白闪/飘字与 Web Audio 音效，完整对接 `BattleReplay` 并修复跳过时的等待队列清理）；[battle_director.js](../client/js/ui/battle_director.js)、[index.html](../client/index.html)、[app.js](../client/js/app.js)、[game_data.js](../client/js/data/game_data.js)、[practice.js](../client/js/data/practice.js)、[svg_art.js](../client/js/ui/svg_art.js) 与样式文件全量切至原生 2D 画布（零 Three.js/GLB 请求），移除旧游客试玩模式、底栏「异步乐斗」入口、所有界面手动刷新按钮与顶栏连接状态/「已满」字样，改为首屏直出标准「登录 / 注册」卡片、右上角「系统设置」弹窗（音效开关 + 修改密码 + 退出登录）、背包与角色属性拆离、副本仅显示当前已解锁可打关卡、点击战力展示权威构成公式弹窗，并新增全栈角色改名（`sql/init.sql` `d_user.name` 标 `@save`、`2107/2108 C2S/S2C_Rename`、`brawl.lua` / `pvp.lua` 自动存盘与防守快照/榜单同步）与全栈修改密码（`2010/2011 C2S/S2C_ChangePassword`、错误码 `113`、`lua_db.cpp` `db_auth_update_password`、`auth.lua` 校验原密码并轮换随机盐值/哈希与会话令牌）；同步更新 [deploy/ecs/bootstrap.sh](../deploy/ecs/bootstrap.sh) 打包目录。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | `cmake --build build --parallel 4` 重新生成协议、表结构与离线种子并编通，CTest **19/19** 全通过（`brawl_m1` 新增 `C2S_Rename` 校验，`auth_system` 新增 `C2S_ChangePassword` 错旧密拦截、盐值与令牌轮换及旧密失效校验） |
| 临时 MySQL + 真 WebSocket E2E | `test_game_config.py`、`test_auth_e2e.py` 与 `test_quest_e2e.py` 全通过，确认 `s_weapon=2`、`s_skill=0` 下创角、踢馆、升级三选一、任务与鉴权闭环正常 |
| 本机真服 + Chrome 全链路实机验收 | 启动本机 `game_server`（`ws://127.0.0.1:9001/` 连本机 MySQL）与正式 H5（`http://127.0.0.1:8080/`），Chrome 实测标准登录/注册入口、背包/属性拆离、头像内改名及刷新持久化、战力公式弹窗、副本仅显示当前可打关卡、武库全部兵器展示与未解锁灰显、系统设置音效开关/修改密码（错旧密报错→改密成功→退出后旧密失效/新密登录）、战斗文字战报抬升置顶防遮挡、主线任务主屏追踪卡与任务主线页签串联领奖推进（第1章通关领奖→自动解锁第2章）与 `660×320` 移动端紧凑布局，零控制台/网络错误、零旧 3D 资源请求 |

### 主线任务线性解锁链与前端细节打磨

**2026-12-26 · 全栈（SQL + Proto + Lua + H5）。** 在既有任务与行为计数底座上扩展**主线任务（`QuestCategory.MAIN = 4`）**，通过配置驱动线性串联推进，首批接入踢馆进度并预留任意后续玩法类型扩展：

* **配置与表结构（`sql/init.sql` / `sql/cfg_seed.sql`）**：在 `s_quest` 新增 `prev_quest_id`（前置任务 ID，0 为首章）与 `jump_type`（数据驱动的前端快捷跳转目标，如 `pve / pvp / arsenal / bag / upgrade / stats`），写入 `4001~4010` 十章踢馆主线任务（关联永久行为规则 `103` 最高通关关卡）；后续新增升级、收集、养成等任意主线只需配置对应 `rule_id + target + prev_quest_id + jump_type`，无需改动业务代码；本机开发库已直接重建 `s_quest` 并导入种子。
* **协议与服务端校验（`proto/client/quest.proto` / `errors.proto` / `brawl_cfg.lua` / `quest.lua`）**：新增 `QUEST_CATEGORY_MAIN = 4`、`QuestEntry.{prev_quest_id, unlocked, jump_type}`、`main_claimable` 与 `ERROR_QUEST_LOCKED = 245`。`brawl_cfg.lua` 启动/热更强检前置任务存在性、同分类与无环（DAG）；`quest.lua` 强制校验前置已领奖才解锁，未解锁不计入红点与单领，`C2S_ClaimAllQuests` 按排序级联领取已达标主线并遵守物品上限保护。
* **H5 主屏主线追踪卡、武库全显、闯关单关战书与战报遮挡修复**：主屏左上角新增常驻「主线任务追踪卡」（战斗态或打开子浮窗时自动隐藏，未达标一键「前往」，达标高亮「🎁 领奖」并自动推进至下一章），任务浮窗新增「🧭 主线任务」默认首签（仅展示已解锁与已完成章节）；闯关踢馆改为紧凑自适应的「单关焦点战书」布局（左侧展示关主金色圆徽、特点与兵器，右侧展示四维属性、通关/首通奖励与体力额度，单关时零大块空底，解锁多关后顶部自动出现胶囊切关栏）；武库改为展示全部兵器并将未解锁兵器灰显；修复战斗结束结算条遮挡文字战报的问题（结算条可见时自动将 `.battle-log` 抬升至结算条正上方且 `z-index: 24`）。CTest **19/19**、`test_quest_e2e.py` 与 Chrome 全链路实测均全部通过。

### 全项目按功能目录结构重整

**2026-12-26 · 工程结构整理。** 全面按职责梳理仓库目录并移除已淘汰的旧 3D 小象资源与脚本：

* **前端提升为独立顶层 `client/`**：将 `tools/web_client/` 迁至顶层 `client/`，拆分为 `styles/`（`base.css / panels.css / stage.css`）、`js/`（`app.js`、`net/`、`data/`、`ui/`）与 `battle2d/`，移除废弃的 `tuantuan/` 3D 资源与脚本。
* **构建工具按职能拆分为 `tools/codegen/` 与 `tools/art/`**：`generate_tables.py` 与 `generate_config_seed.py` 归入 `tools/codegen/`，`build_2d_assets.py` 归入 `tools/art/`，移除废弃的 `tools/tuantuan/`。
* **测试与文档分类归档**：`tests/` 拆分为 `cpp/`、`lua/`、`e2e/`、`fixtures/` 与 `web/`（沉淀正式 H5 Playwright 回归 `tests/web/test_web_e2e.mjs`）；`docs/` 保留 `docs/SERVER_DESIGN.md` 于根目录，专题文档归类至 `architecture/`、`systems/` 与 `ops/`；同步更新 [CMakeLists.txt](../CMakeLists.txt)、[deploy/ecs/bootstrap.sh](../deploy/ecs/bootstrap.sh) 与 [assets/art/README.md](../assets/art/README.md)。
* **回归验证**：`python3 tools/art/build_2d_assets.py`、CMake 重新配置与构建、CTest **19/19**、`tests/e2e/test_auth_e2e.py`、`tests/e2e/test_quest_e2e.py` 及 `npm test --prefix tests/web`（本机真实 `game_server` + `client/` H5 入口）全部通过。

### 通用邮件系统上线、排行榜发奖迁移至邮件与全界面文案精简

**2026-12-26 · 全栈（SQL + C++ + Proto + Lua + H5）。** 新增通用邮件系统作为全服奖励、排行榜结算发奖及后续系统补偿的统一投递入口，彻底移除排行榜中的「奖单」页签和手动领奖协议，并同步做全界面去冗精简：

* **数据库与 C++ 存储绑定（`sql/init.sql` / `lua_db.cpp`）**：在 `game_svr_db` 新增第 16 张业务表 `d_mail`（发号器 `mail` 段分配全局 `mail_id`，唯一键 `uk_user_source (user_id, source_key)` 保证幂等防重发，支持附件 CSV、已读/已领、30 天过期清理）；精简 `d_rank_reward` 为纯历史获奖榜单快照（移除 `claimed_at` 与 `idx_user_claim`），本机开发库已直接同步 DDL。在 [lua_db.cpp](../src/script/lua_db.cpp) 新增 `MailSqlBuilder` 与 `db_mail_load / db_mail_insert_batch / db_mail_mark_read / db_mail_claim / db_mail_delete / db_mail_prune` 六个参数化异步接口，移除旧 `db_rank_ensure_gold_row / db_rank_claim_reward / db_rank_verify_claim`。
* **协议与 Lua 业务（`mail.proto` / `rank.proto` / `mail.lua` / `rank.lua`）**：新增 [proto/client/mail.proto](../proto/client/mail.proto)（`2601~2611`：`MailList / MailRead / MailClaim / MailClaimAll / MailDelete / MailNotify`）与错误码 `250~256`；在 [rank.proto](../proto/client/rank.proto) 移除废弃的 `2405~2408` 领奖协议与 `RankRewardRecord`（`errors.proto` 保留原编号 `232~234`）。新增 [scripts/gamesvr/mail.lua](../scripts/gamesvr/mail.lua)，实现离线发件、在线实时推送 `S2C_MailNotify` 红点、先获取 `PlayerItems.begin_claim` 领奖锁再原子 `UPDATE d_mail` 后 `PlayerItems.grant(..., ItemReason.MAIL)` 入包（断线延迟释放防丢物品、背包上限拦截、未领附件禁删）与过期邮件批量清理；[rank.lua](../scripts/gamesvr/rank.lua) 结算到期榜单时通过 `rank:<sid>:<board_id>:<period_id>` 幂等批量投递奖励邮件。
* **H5 极简大厅邮件与全界面文案精简（`client/`）**：移除排行榜「奖单」页签与红点，大厅底栏新增「✉️ 邮件」入口及实时红点，弹窗采用极简左右分栏（支持查看、单领、一键领取、单删与清理已读）；同步删除全界面多余副标、说明横条与弹窗右上角冗余字样（含大厅顶部「当前目标」条、踢馆「可挑战 X 关」字样等）。

| 验证 | 结果 |
| --- | --- |
| Debug 构建与 CTest | 重新生成表结构与协议并全量编译通过，CTest **19/19** 全通过（`rank_system` 覆盖排行榜自动发邮件、幂等去重、在线推送、未领防删、单领/一键领、超上限拦截与热更保留） |
| 临时 MySQL + 真 WebSocket E2E | `test_rank_e2e.py`、`test_auth_e2e.py` 与 `test_quest_e2e.py` 全通过，验证跨截止补结落 `d_rank_reward` + `d_mail`、单领/一键领、防重领、战后自动存盘不覆盖及删邮重启不重复补发 |
| 本机真服 + Chrome 回归与实机截图 | `npm test --prefix tests/web` 通过；实机验证清爽排行榜（4 页签无奖单）、大厅邮件红点、收信展示、领取金币入账、删除邮件与极简界面布局，零报错零遮挡 |

### 2D 武器原图归档

冰银祥云倚天剑和玄铁屠龙刀已放入 `assets/art/weapons/pending/`。两张 1254 × 1254 透明 PNG 均通过 Pillow 完整性检查，当前构建脚本不会扫描该子目录。

新增碧玉打狗棍原图 `assets/art/weapons/pending/dagou_staff.png`，已验证 PNG 完整性和透明通道。

新增五郎八卦棍原图 `assets/art/weapons/pending/wulang_bagua_staff.png`，已验证 PNG 完整性和透明通道。

新增如意金箍棒、方天画戟、丈八蛇矛、青龙偃月刀、雌雄双股剑、七星刀，双剑合图。六张 1254 × 1254 PNG 均通过完整性和透明通道检查。

丈八蛇矛已加长并校直杆身，保留蛇形刃。复核六件长柄武器的轴线，方天画戟握柄处仍有轻微偏移。全部 12 张武器 PNG 通过完整性和透明通道检查。

新增板砖、折凳、小李飞刀、煤气罐、意大利炮、电棍、警棍、甩棍、水枪。九张 PNG 均通过完整性及透明通道检查，尚未配置武器编号。

新增高尔夫球杆原图，重新生成方天画戟、青龙偃月刀和如意金箍棒。沿杆身采样中心点，三图相对拟合直线的均方根偏差均下降。四张 1254 × 1254 PNG 通过完整性和透明通道检查。

### 武器原图对称性复查

22 张原图完成目检。方天画戟、雌雄双股剑、电棍、警棍、小李飞刀换为竖版。运行 `python3 tools/art/check_weapon_axes.py` 检查 18 张图的 19 条轴线，按 384 像素图宽折算，最大均方根偏差为 0.60 像素。其余四张按结构目检。未变更已实装武器。

### SVG 武器试绘

使用 tools/art/vector 生成三套 SVG、透明 PNG 和 WebP，输出握点及新旧对照图。三张 PNG 的透明度镜像绝对差总和均低于透明度总和的 0.03%。样品独立存放，未接入战斗。

### 金箍棒精绘试验

新增祥云浮雕、分层金箍、红漆高光和金边交叉缠柄。矢量样品构建通过，透明轮廓镜像差异小于 0.001%，已检查 384、192、96 像素预览。保留初版，未替换游戏资源。

### 2026-12-26 战斗美术首轮优化

共用场景加入分层山雾、石台光照与接触阴影，补充握柄遮挡。放大双方信息，演示页性能数据改为按需显示。Edge 检查 850×480 金锤和 667×375 弯镰，控制栏均无横向溢出。正式服登录后的战斗界面尚未复测。

### 越王勾践剑待审稿

新增透明原图及轴线检查，384 像素基准偏差 0.21 像素。尚未配置武器或接入战斗。
