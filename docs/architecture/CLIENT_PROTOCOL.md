# 客户端消息开发指南

客户端通过 WebSocket 发送 Protobuf 二进制消息。服务端与客户端共用 [messages.proto](../../proto/client/messages.proto) 和 [errors.proto](../../proto/client/errors.proto)，包名为 `game.client`。项目处于开发期，协议调整时同步更新客户端、服务端和测试，保持一套实现。

[ECS 私有试玩](../ops/ECS.md)使用同站点 `/ws` 代理。H5 根据页面地址选择 `ws` 或 `wss`，本机 `http://127.0.0.1:8080/` 预览仍直连 `9001`。

## 1. 本机联调

项目使用 C++20、内置 Lua 5.4、MySQL 客户端开发库、Boost.Beast 和 Protobuf。CMake 通过配置包查找 Boost 头文件、Protobuf C++ 库及配套的 `protoc`。本机使用 Boost 1.92 和 Protobuf 36.2。在已有项目依赖的 macOS 环境，可用 `brew install boost protobuf` 补齐网络与协议依赖。

在项目根目录运行以下命令。未设置 `GAME_DB_PASSWORD` 时，可独立验证消息收发。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
GAME_LISTEN_HOST=127.0.0.1 ./build/game_server gamesvr 9001 scripts
```

如果终端已经在 `build/`，执行 `GAME_LISTEN_HOST=127.0.0.1 ./game_server`。CMake 配置后该目录默认通过 `scripts` 链接使用项目脚本。若入口找不到，可显式指定 `./game_server gamesvr 9001 ../scripts`。角色登录还需设置 [MySQL 环境变量](../SERVER_DESIGN.md#45-dbproxy-启动配置和队列行为)。启动时确认日志出现 `source=game_cfg_db`。若为 `source=embedded_seed`，说明仅加载离线配置，WebSocket 和心跳仍然可用。

连接地址为 `ws://127.0.0.1:9001/`。进程直接提供明文 WS，部署需要 WSS 时由入口代理处理 TLS 和 WebSocket 升级。默认监听 IPv4 地址 `0.0.0.0`。正式账号注册、密码/令牌鉴权与角色加载需要启用 MySQL。

**客户端生成代码**　以 `proto/` 为导入根目录，只分发 `client/` 下的协议。客户端可按语言选择生成器，例如 C# 客户端在项目根目录执行以下命令。

```sh
mkdir -p build/client-csharp
protoc -I proto --csharp_out=build/client-csharp proto/client/*.proto
```

服务端构建会生成 `build/generated/client_proto/client/*.pb.{h,cc}` 和 `build/generated/client_proto/client_proto.desc`。客户端协议的编译目标只允许从 `client/` 导入。[共享道具 gRPC 协议](../../proto/internal/shared_item.proto)供 World 与 GameSvr 内部调用。

## 2. 消息格式与错误处理

每条 WebSocket **二进制消息**承载一个请求或响应。前两个字节为大端无符号消息号，后面紧跟对应消息的 Protobuf 序列化结果。消息总长为 2 到 1,048,576 字节。WebSocket 自身标识消息边界，业务层无需长度字段。客户端库负责握手、掩码和分帧。

| 请求 | 正常响应 | 语义 |
| --- | --- | --- |
| `C2S_Echo`（1101） | `S2C_Echo`（1102） | `data` 支持任意二进制，长度为 1 到 1,048,544 字节。响应的 `count` 为该连接已进入 Lua 的请求数，含本次 |
| `C2S_Ping`（1103） | `S2C_Pong`（1104） | 原样返回 `nonce` 和服务器 Unix 毫秒时间。WebSocket 控制帧 Ping/Pong 由网络层处理，不计入业务请求 |
| `C2S_ItemList`（2301） | `S2C_ItemList`（2302） | 空请求，按登录会话查询金币和背包数量。战斗回包的 `reward.items` 为本次实际到账量，见[通用物品与奖励](../systems/ITEMS.md) |
| `C2S_BehaviorList`（2305） | `S2C_BehaviorList`（2306） | 查询本人的[行为进度](../systems/BEHAVIOR.md)。`rule_ids` 传 1 到 100 个互异且已启用的规则号，否则返回 `ERROR_INVALID_ARGUMENT`。`entries` 按请求顺序返回规则号、名称、进度、目标、达标状态、开放状态、期号及重置时间。客户端无上报入口 |
| `C2S_CounterList`（2303） | `S2C_CounterList`（2304） | 查询本人的 `counter_id`。共享额度可省略 `scope_ids`，独立额度传 1 到 100 个不重复的正整数 ID。返回周期类型、期号、服务器时间、重置时间、免费与付费上限、单价和各对象已用及剩余次数 |
| `C2S_Register`（2001） | `S2C_Register`（2002） | 定义在 [auth.proto](../../proto/client/auth.proto)。传入正整数 `server_id`、`account`（3~32 位字母/数字/下划线）、`password`（6~64 位）和首次创角昵称 `name`（1~64 UTF-8 字符）。写入加盐 PBKDF2-HMAC-SHA256 哈希后自动创角（若本区已有同名历史角色则无缝认领）并返回 `is_new_user`、`profile` 与 64 位 Hex `session_token` |
| `C2S_Login`（2003） | `S2C_Login`（2004） | 校验 `d_account` 密码哈希与账号状态（同账号连续失败 5 次锁定 30 秒，返回 `ERROR_AUTH_RATE_LIMITED`），轮换签发新 `session_token`。若同账号已在其他连接在线，先推送 `S2C_Kicked` 并等待旧角色脏数据落盘释放后再登录 |
| `C2S_TokenLogin`（2005） | `S2C_TokenLogin`（2006） | 使用客户端本地保存的 `session_token` 免密自动重连（服务端仅存 SHA-256 哈希）。成功后立即轮换新令牌并作废旧令牌；失效、已退出或过期返回 `ERROR_TOKEN_EXPIRED` |
| `C2S_Logout`（2007） | `S2C_Logout`（2008） | 安全退出当前角色：触发角色存盘解绑会话且**不断开 WebSocket**，便于客户端直接切号重登；`revoke_token=true` 时同步清空服务端令牌哈希 |
| 服务端主动下推 | `S2C_Kicked`（2009） | 同账号在其他设备通过鉴权登录时下发（`reason=KICK_DUPLICATE_LOGIN`），随后安全关闭旧 WebSocket 连接；客户端误发 `2009` 返回 `ERROR_WRONG_DIRECTION` |
| 角色与战斗请求（2101~2207） | 对应 `S2C_*`（2102~2208） | 定义在 [brawl.proto](../../proto/client/brawl.proto)。PVE、异步 PvP 和复仇共用 `2205` 查询最近 30 条战报，`2207` 按 `replay_id` 取完整回放，满 7 天返回 `ERROR_REPLAY_NOT_FOUND`。详见[历史回放与过期清理](../systems/BRAWL_MVP_DESIGN.md#历史回放与过期清理) |
| 单服排行榜（2401~2404） | 对应 `S2C_*`（2402~2404） | 定义在 [rank.proto](../../proto/client/rank.proto)。`2401` 查可看榜单与期次、`2403` 分页查实时/获奖榜与本人名次（支持 `board_ver` 去重）。业务错误码为 `230 / 231 / 235`，结算奖励统一经邮件系统发放，详见[单服排行榜与排名奖励](../systems/RANK_DESIGN.md) |
| 主线/每日/每周任务与成就（2501~2505） | 对应 `S2C_*`（2502~2506） | 定义在 [quest.proto](../../proto/client/quest.proto)。`2501` 拉取全部启用任务/成就进度与各分类可领红点、`2503` 领取单条达标奖励、`2505` 按分类（0=全部 1=每日 2=每周 3=成就 4=主线）一键领取全部达标奖励。业务错误码为 `240~245`，进度复用[玩家行为计数](../systems/BEHAVIOR.md) |
| 通用邮件系统（2601~2611） | 对应 `S2C_*`（2602~2611） | 定义在 [mail.proto](../../proto/client/mail.proto)。`2601` 拉取未过期邮件与红点、`2603` 标记已读、`2605` 领取单封附件、`2607` 一键领取全部附件（超背包上限部分暂留邮箱）、`2609` 删除单封或一键清理已读且无未领附件邮件，`2611` (`S2C_MailNotify`) 服务端主动推送在线新邮件红点。业务错误码为 `250~256` |
| 任意请求失败 | `S2C_Error`（1） | `request_id` 是触发错误的消息号，`code` 使用共享枚举。当前没有请求流水号，无法区分同号并发请求 |

[玩法次数](../systems/COUNTERS.md)由服务器核算。`C2S_PveChallenge.confirmed_cost` 仅用于确认付费物品 ID 和数量。额度不足、未确认或价格变化、物品不足和活动未开放分别返回 220、221、222、223。`PvpTarget.period_attacked` 与 `period_limit` 表示当前周期已挑战次数与上限。所有时间戳字段 `reset_at`、`server_time` 均为 Unix 秒。

例如发送 `C2S_Ping { nonce: 7 }` 的完整二进制消息是 `04 4F 08 07`。下面的浏览器控制台示例可在允许明文 WS 的本地页面验证连接。正式客户端应通过生成的枚举和消息类进行编解码，64 位整数需使用能保留完整精度的类型。

```js
const socket = new WebSocket("ws://127.0.0.1:9001/")
socket.binaryType = "arraybuffer"
socket.onopen = () => socket.send(Uint8Array.of(0x04, 0x4f, 0x08, 0x07))
socket.onmessage = ({ data }) => {
  const id = new DataView(data).getUint16(0, false)
  console.log(id, new Uint8Array(data, 2)) // 1104 和 S2C_Pong 的序列化内容
  socket.close()
}
```

**错误分层**

- 文本消息、缺少消息号、超出长度上限或违反 WebSocket 帧格式时关闭连接。握手失败不会创建 Lua 会话。
- 未注册消息号回 `ERROR_UNKNOWN_MESSAGE`，客户端发送下行消息回 `ERROR_WRONG_DIRECTION`。Protobuf 解析或入站字段转换失败回 `ERROR_INVALID_PAYLOAD`。
- Lua 处理业务约束。例如空回显可以解码，随后由处理器返回 `ERROR_INVALID_ARGUMENT`。
- 正式账号 `account` 须为 3~32 位字母、数字或下划线（非法返回 `ERROR_INVALID_ACCOUNT` 108），`password` 须为 6~64 位（非法返回 `ERROR_INVALID_PASSWORD` 109），首次创角 `name` 须为 1~64 个 UTF-8 字符（非法返回 `ERROR_INVALID_NAME` 103）。重复注册、账号或密码错误、令牌失效、封禁与限频分别返回 `106 / 107 / 110 / 111 / 112`。登录请求无需指定形象，角色档案、新战报和对手列表中的 `species_id` 固定为 `7`。
- 账号注册、密码/令牌登录在服务端未启用数据库时返回 `ERROR_DB_DISABLED`（105）。设置游戏账号的 `GAME_DB_PASSWORD` 后重启服务端，连接即可正常鉴权与加载角色。
- 处理器异常、返回未定义的错误码、响应字段不合法等情况统一回 `ERROR_INTERNAL`。Lua 堆栈只写服务端日志。连接已关闭或发送队列溢出时，客户端可能收不到回包。

## 3. 新增消息与错误码

1. 在 [messages.proto](../../proto/client/messages.proto) 中定义顶层请求和响应。使用 `C2S_`、`S2C_` 前缀，结构体名用大驼峰。例如 `C2S_HeroLevelUp` 对应 `MessageId` 的 `MSG_C2S_HERO_LEVEL_UP`。选择 1 到 65535 范围内未用的编号，0 留作未指定。普通嵌套数据结构无需注册。拆到同目录的独立文件时，在入口文件中用 `import public "client/hero.proto";` 引入，并保持包名一致。
2. 需增加业务错误时，直接在 [errors.proto](../../proto/client/errors.proto) 的 `ErrorCode` 中新增枚举项。0 表示成功，错误使用唯一正整数。C++、Lua 和客户端共用该定义，无需手写第二份数字映射。
3. 在 [handler.lua](../../scripts/gamesvr/handler.lua) 中实现与请求同名的函数。参数依次为会话、请求字段表和连接 ID。返回响应名与字段表，或返回一个共享错误码。以下代码展示回显的处理方式。

```lua
function M.C2S_Echo(sess, req)
    if #req.data == 0 or #req.data > 1024 * 1024 - 32 then
        return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end
    return "S2C_Echo", { data = req.data, count = sess.msg_count }
end
```

4. 更新测试并重新编译。重复编号由 `protoc` 检查。[C++ 注册逻辑](../../src/script/lua_protocol.cpp)在启动时校验编号范围和消息对应关系，[Lua 入口](../../scripts/main.lua)检查处理器是否齐全、名称是否正确。修改协议要重新生成客户端代码，配套部署服务端程序和脚本。

主动推送可调用 `local ok, reason = cpp.send_proto(conn_id, "S2C_...", fields)`。只允许发送已注册的下行消息。成功表示已进入本机发送队列。若处理器已经自行回复，应显式返回 `cpp.ErrorCode.ERROR_OK`，框架不会再次回复。用 `cpp.MessageId.C2S_Echo` 等名字可在 Lua 中取得消息号。

### 需要异步等待的处理器

普通请求直接执行。确实要等待 DB 或计时器时，可在处理器中显式启动[连接协程](../../scripts/common/async.lua)。下面是端到端测试中延迟回显的示意，正式回显仍然立即返回。

```lua
local async = require("common.async")
function M.C2S_Echo(sess, req, conn_id)
    if #req.data == 0 or #req.data > 1024 * 1024 - 32 then
        return cpp.ErrorCode.ERROR_INVALID_ARGUMENT
    end
    local started = async.run(conn_id, function()
        local count = sess.msg_count
        if not async.sleep(50) then
            cpp.send_proto(conn_id, "S2C_Error", {
                request_id = cpp.MessageId.C2S_Echo, code = cpp.ErrorCode.ERROR_INTERNAL
            })
            return
        end
        local sent, why = cpp.send_proto(conn_id, "S2C_Echo", {data = req.data, count = count})
        if not sent then cpp.log_warn(why) end
    end)
    return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
end
```

处理器返回 `ERROR_OK` 后，协程负责后续业务回包。等待期间同一连接的其他请求仍可先返回。连接关闭时等待任务会被取消，重连后也不会恢复旧任务。挂起后的未捕获异常记录在服务端日志，业务应显式处理等待失败和超时。消息耗时统计仅覆盖本次同步派发，异步等待和恢复后的工作不计入其中。

### 字段转换规则

[Lua 与 Protobuf 转换](../../src/script/lua_protobuf.cpp)按 proto 原字段名读取。入站未识别的线格式字段会被忽略。出站字段拼错、类型不符或数值越界时拒绝发送。

| proto 类型 | Lua 表达 |
| --- | --- |
| 整数 | Lua 整数。无符号值必须非负，`uint64` 上限为 `2^63 - 1` |
| `float`、`double`、`bool`、枚举 | 有限数值、布尔值、枚举中已声明的整数值 |
| `string`、`bytes` | UTF-8 字符串、任意二进制 Lua 字符串 |
| 子消息、`optional`、`oneof` | 子表或对应的标量。未设置的显式可选字段为 `nil`。同一 `oneof` 只能设置一项 |
| `repeated` | 从 1 开始的连续数组，空列表为空表。当前转换层不支持 `map` |

普通 proto3 标量使用默认值。一次转换最多 32 层，字段与数组元素总预算为 65,536 项，字符串和二进制数据合计最多 1 MiB。

## 4. 热更新和排查

只更新 Lua 时，按[热更清单](LUA_MODULES.md#3-指定模块与批量热更)填入 `gamesvr.handler`，发送 `SIGUSR1`。需要同时触发数据库配置重载时，向目标服务进程发送 `kill -HUP <PID>`。主线程重载 `gamesvr.handler`，日志中 `[HotReload] SIGHUP gamesvr.handler ok=1` 表示成功。若语法、加载或处理器校验失败，`ok=0`，继续使用原处理器。会话保存在 `G.State` 中。模块顶层应避免直接修改业务状态。

- `cpp.message_stats()[cpp.MessageId.C2S_Echo]` 返回已完成同步派发的累计快照，含 `count`、`errors`、`total_us`、`max_us`。尚无请求的项为 `nil`。所有未知消息号归入索引 0。[监控统计](../ops/MONITORING.md)每分钟输出分消息明细和平均耗时，支持用 `SIGUSR2` 查看累计值。
- 计时覆盖解码、同步 Lua 逻辑和响应入队，不含异步网络传输。单次达到 50 毫秒会记录 `[Protocol] Slow message`。
- [WsServer](../../src/net/ws_server.cpp)在主线程驱动异步读写。握手和关闭超时为 10 秒，空闲超时为 90 秒，启用 WebSocket 保活。每条连接待发送的业务数据上限为 4 MiB 或 4096 条，超限断开。停服给所有连接合计 100 毫秒完成关闭，再处理剩余存盘。
- [转换单测](../../tests/cpp/test_lua_protobuf.cpp)覆盖类型、范围和 Lua 栈恢复。[协程测试](../../tests/lua/test_async.lua)覆盖超时、取消和迟到回调。[端到端测试](../../tests/e2e/test_client_protocol.py)在临时目录、随机回环端口运行，覆盖 WebSocket 握手、控制帧、分片、协议错误、热更新、统计和挂起回显时的心跳。三项都可直接通过 CTest 运行。
