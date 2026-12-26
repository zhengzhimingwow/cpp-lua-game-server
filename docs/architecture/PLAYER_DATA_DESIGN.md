# 玩家数据设计与维护

**2026-12-13 · 当前实现**　每个 UID 有一个常驻对象，持有基础资料和离线防守快照。每次登录创建一个在线对象 `p`，通过 `p.resident` 引用常驻对象，通过 `p.modules` 持有本次登录的模块数据。模块代码由全服共享。断线后先关闭访问，所有脏记录确认后再释放本次登录的数据。

| 维护任务 | 先读这里 | 代码入口 |
| --- | --- | --- |
| 决定一个字段放在哪张表 | [设计过程](#1-设计过程) | [建表脚本](../../sql/init.sql) |
| 查询副本和抽奖次数、处理日周和活动重置 | [玩法次数与周期重置](../systems/COUNTERS.md) | [玩家计数器](../../scripts/gamesvr/player_counters.lua) |
| 为任务、活动和成就统计玩家行为 | [玩家行为计数](../systems/BEHAVIOR.md) | [进度模块](../../scripts/gamesvr/player_behavior.lua) |
| 查询背包、验资、扣除或发奖 | [通用物品与奖励](../systems/ITEMS.md) | [玩家物品模块](../../scripts/gamesvr/player_items.lua) |
| 查玩家、改等级或金币 | [模块接口](#2-模块接口) | [基础资料](../../scripts/gamesvr/player_base.lua) · [玩家物品](../../scripts/gamesvr/player_items.lua) |
| 接入养成、战力和离线防守 | [属性与战力计算设计](ATTRIBUTE_DESIGN.md) | 方案已定，尚未实现 |
| 多个玩法消耗同一余额 | [共享道具扣减和恢复](SHARED_ITEM_DESIGN.md) | 需新增专用事务，不能沿用普通延迟存盘 |
| 增加玩家模块、注册回调 | [玩家模块管理器](#玩家模块管理器) | [模块清单](../../scripts/gamesvr/modules.lua) · [派发实现](../../scripts/common/player_modules.lua) |
| 修改登录、重登或停服逻辑 | [玩家生命周期](#3-玩家生命周期) | [玩家管理](../../scripts/gamesvr/player.lua) · [进程入口](../../src/main.cpp) |
| 追查进度回退、存盘失败 | [一致性与故障处理](#4-一致性与故障处理) | [自动存盘](../../scripts/common/autosave.lua) · [异步队列](../../src/db/db_proxy.cpp) |
| 增加字段、接入新表 | [扩展步骤](#5-扩展步骤) | [表结构生成器](../../tools/codegen/generate_tables.py) · [存储模板](../../src/db/table_store.h) |
| 核对开发库、验证改动 | [建表与回归](#6-建表与回归) | [建表脚本](../../sql/init.sql) · [集成测试](../../tests/cpp/test_persistence.cpp) |

## 1. 设计过程

### 为什么分三种加载时机

这里有三种读取场景。其他玩家需要随时查看离线角色、挑战防守阵容。本人登录时，主界面要立即判断哪些奖励可领、哪些英雄可升级。历史战报正文通常只在点开详情后使用。

最初的 `d_user` 同时存储等级、经验和金币，登录时整行加载，查询结果还承担在线对象和存盘分组的职责。把这条路径直接扩展到所有玩法，会碰到以下问题。

| 评估过的做法 | 能解决什么 | 代价与选择 |
| --- | --- | --- |
| 启服加载所有玩家的全部数据 | 离线查询可以直接读内存 | 背包、养成明细和历史记录都随注册量增长，拖长启服时间。只常驻离线玩法需要的数据 |
| 所有数据随登录加载、下线释放 | 内存主要取决于在线人数 | 查离线对手要额外读库。基础资料和防守快照需要独立于连接存在 |
| 按实际使用时机加载 | 兼顾离线查询、首屏红点和详情成本 | 需要明确每张表的所有者、加载完成条件和释放时机。当前采用此方案 |

### 按数据生命周期拆表

新增字段时从上到下判断。第一项符合的条件决定了数据最晚必须何时可用。

| 判断 | 如何处理 | 现状 |
| --- | --- | --- |
| 玩家离线时，其他玩家或系统仍要读取吗？ | 启服加载并常驻。分页限制单次回包大小，最终内存仍随总人数增长 | `d_user` 已实现。展示战力与防守快照见[数据归属](ATTRIBUTE_DESIGN.md#1-数据归属) |
| 本人登录时需要它来结算、判断红点或参与其他计算吗？ | 完成登录前加载必要字段，下线保存确认后释放 | 已接入斗士、武库、物品、玩法次数和行为进度 |
| 只有打开页面才使用吗？ | 首次访问时读取，必要时分页 | 历史战报按需读取，邮件正文属于规划 |

**同一功能内也可以分开处理。** 例如，邮件红点需要未读数或待领附件数。只要摘要能随收信、领取和过期同步更新，登录时读取摘要就足够。如果还没有可靠的摘要，就先加载足以准确判断红点的记录。服务器完成计算和向客户端下发详情是两个独立时机。

### 为什么拆表后还要拆接口

1. **先解决重复数据。** 如果启服和登录各保存一份等级，在线玩家从 50 级升到 51 级时，其他人可能仍看到 50 级。现在登录直接引用常驻行，重登也不会重新读库覆盖这份数据。
2. **再解决不同的释放时机。** 曾考虑在同一行里分两次查询不同列。现有 `autosave.track` 按“表名和完整主键”去重，同一行只能跟踪一次。分列加载还需自行合并字段、保留未确认版本、下线时只释放部分数据。金币与其他物品按物品 ID 分行，各行独立跟踪，共用一个下线分组。
3. **最后明确写入入口。** 拆表初期曾保留 `player.update`，根据字段名把一次调用分发到两张表。将来两张表都有 `level` 时，字段名无法表明意图，而且一次调用容易让调用者误以为两次存盘会同时成功。开发阶段已移除这一入口，由调用方明确选择模块。
4. **由业务判断创角是否完成。** 创角的 INSERT 共用一个队列任务，先写基础行以检查区服内账号唯一性，再写斗士和初始武库。每条语句独立提交，全部确认成功才向业务返回 UID。任一步失败都停止后续写入，之前已提交的行保留。

## 2. 模块接口

[玩家管理模块](../../scripts/gamesvr/player.lua) 负责创角、登录、主动存盘和下线。读取接口返回单个字段，调用方无需持有数据库行或存盘句柄。当前使用开发登录。接入正式鉴权后，先验证账号与角色归属，在 `async.run(conn_id, fn)` 绑定的任务内调用 `player.load(uid)`。连接身份由[协程调度器](../../scripts/common/async.lua)提供。

| 调用 | 何时可用 | 失败时的行为 |
| --- | --- | --- |
| `player.create(sid, account, name, timeout_ms)` | 协程内创建小象团团，等待全部创角行按顺序写入 | 失败返回 `false, reason, errno`，超时后先核对结果 |
| `player.load(uid, timeout_ms)` | 连接任务内加载玩家模块并绑定当前会话 | 返回 `false, reason`，数据库错误另附错误号。断线时关闭等待中的协程 |
| `player.get(uid)` | 仅已完成加载且连接仍绑定时返回在线对象 | 加载中、下线存盘中或离线返回 `nil, "offline"` |
| `PlayerBase.exists(uid)`、`PlayerBase.get(uid, "level")` | 基础行已发布即可查询，离线仍可读 | 未找到角色时分别返回 `false`、`nil, "not_found"` |
| `Items.get(uid, ItemID.GOLD)` | 登录完成到连接解绑之间 | 离线或仍在加载时返回 `nil, "offline"` |
| `PlayerBase.update(uid, changes)` | 在线，可改等级、经验、展示战力和版本 | 传入金币、只读字段或类型错误时返回 `false, "invalid_fields"` |
| `Items.grant(uid, gains, reason)`、`Items.spend(uid, costs, reason)` | 在线，按物品 ID 增减数量 | 数量非法、余额不足或超限时整批拒绝 |
| `player.flush(uid)` | 主动提交玩家分组中所有脏记录 | `clean` 表示无待写数据。`in_flight` 表示有行正在保存，同组其他脏行仍会尝试入队 |

```lua
local PlayerBase = require("gamesvr.player_base")
local Items = require("gamesvr.player_items")
local ItemID = require("config.brawl_cfg").ItemID
local ItemReason = require("config.enums").ItemReason

-- 进度设为目标值，金币按本次奖励数量增加。
local function set_progress(uid, level, exp)
    return PlayerBase.update(uid, {level = level, exp = exp})
end

local function grant_gold(uid, n)
    return Items.grant(uid, {{item_id = ItemID.GOLD, quantity = n}}, ItemReason.QUEST)
end
```

这两个示例函数 在离线时都返回 `false, "offline"`。在线时先校验本次调用的全部字段，通过后才更新内存。基础资料传相同值不会增加版本，重复调用 `grant` 会重复发放。普通发奖和消耗统一使用[玩家物品模块](../systems/ITEMS.md#lua-调用)检查余额及持有上限。切勿直接给行赋值，否则会跳过脏标记。

## 3. 玩家生命周期

以新角色为例，创角写入 1 级的基础行、斗士档案和初始武库，物品首次获得后才建行。首次登录复用这份基础资料，从数据库读取斗士、武库、物品、玩法次数和行为进度。升到 2 级时，离线查询使用的那份基础行也已经是 2 级。此时断线，服务端先完成存盘，再释放在线对象。之后仍能查到等级，金币要等下一次登录读回。整个过程没有第二份需要同步的等级。

### 玩家模块管理器

[模块清单](../../scripts/gamesvr/modules.lua)中声明唯一的 `player_key` 即可接入[玩家模块管理器](../../scripts/common/player_modules.lua)。沿用全局模块依赖顺序，清单未登记键的模块不会分配玩家数据。当前有 `base`、`fighter`、`arsenal`、`items`、`counters`、`behavior`、`brawl`、`pvp` 八项。每次登录分别为每一项分配普通表，传给回调的 `data` 就是 `p.modules[player_key]`。

| 回调 | 时机与约束 |
| --- | --- |
| `on_player_load(p, data, timeout_ms)` | 依赖正序，允许通过 `async.await` 等待。加载前已占用 UID，此时在线查询不可见。只读取、校验和挂接数据。返回 `false, reason, errno` 或异常终止登录 |
| `on_player_day(p, data, today, previous)` | 绑定后、登录通知前检查本地日期，在线时由自然日时钟触发。日期为 YYYYMMDD 整数。进程内首次登录的 `previous` 为 `nil`，同日重登不重发，离线跨多天只通知当前日期一次 |
| `on_player_login(p, data)` | 全部模块加载成功且已绑定，依赖正序。随后开发登录流程生成面板并发送 `PLAYER_LOGIN` 业务事件 |
| `on_player_logout(p, data, reason)` | 取消会话任务并解绑后、存盘释放前逆序执行。用参数清理本次登录的资源，在线查询已不可用 |
| `on_player_release(p, data)` | 分组存盘确认后逆序执行，每个回调结束移除对应数据。加载失败、超时或取消也会清理已进入的模块，包括失败项 |

只有加载回调允许等待和拒绝登录。其他回调同步执行，返回值忽略，异常单独记录并继续。停服期间全局模块可能已执行 `on_shutdown`，玩家清理回调仍须能运行。热更沿用原模块根表和在线数据，后续通知查找新函数。清单、键名或数据布局改变需重启。

**数据归属。** `p.modules.base.record.row` 直接引用 `p.resident.base`。防守快照放在 `p.resident.defense`，匹配索引只按区服引用有快照的常驻对象。`p.modules.counters` 按玩法和对象保存当前周期已用次数，PvP 对手次数由该模块管理。下线存入 `d_user_counter`，重登或重启按周期恢复。`p.modules.behavior.records` 按规则号跟踪 `d_user_behavior` 的永久及当期进度，首次变更才建行，跨期查询不会触发写库。对手列表、刷新冷却、选卡和战斗锁随本次登录对象释放。

例如新增一个仅在线期间使用的模块。先在 [PlayerModule](../../scripts/config/enums.lua) 添加 `PREVIEW = "preview"`，再在清单中加入 `{name = "gamesvr.preview", player_key = PlayerModule.PREVIEW, deps = {"gamesvr.player_base"}}`，然后提供 `scripts/gamesvr/preview.lua`。

```lua
local M = {}

function M.on_player_load(p, data)
    data.level_at_login = p.resident.base.level
    data.items = {}
end

function M.on_player_logout(p, data, reason)
    cpp.log_info(("preview uid=%d items=%d"):format(p.user_id, #data.items))
end

return M
```

模块内存放代码，按 UID 访问时用 `require("common.player_modules").get(uid, PlayerModule.PREVIEW)` 获取当前数据。跨等待点复用引用前，重新查询并核对仍是同一个对象。需要存盘的单主键必需行可参考[斗士档案](../../scripts/gamesvr/player_fighter.lua)的 `load_record`，多行数据按[扩展步骤](#接入新的玩家表)逐条挂接。新增持久化表需同步更新建表定义、创角流程和读写逻辑。

### 启服与创角如何共用一份基础行

- **启服**　[LuaEngine::PreloadUsers](../../src/script/lua_db.cpp) 在默认入口启用数据库后检查物品表是否可读，从游标 0 开始按 `user_id > 上一页末尾 UID` 升序读取，每页 512 行。逐行解码并发布，全部成功后才开始监听 WebSocket 连接。`GAME_SERVER_IDS` 只预热号段，当前不会按区服过滤常驻行。
- **创角**　基础行固定写入 `species_id = 7`。斗士档案从 `s_species` 读取团团的初始属性，重登沿用已保存的属性。Lua 调用 `cpp.db_insert_user(base, fighter, arsenal, callback)`，C++ 分配同一个 UID，经 [CreatePlayer](../../src/db/user_store.h) 和 [MysqlConn::InsertRows](../../src/db/mysql_conn.cpp) 逐条自动提交。只有全部写入成功才发布常驻资料，随后回调业务。
- **部分写入**　斗士档案写入失败时，基础行已经占用区服内的账号，本次不会把该行加入常驻索引。下次启服仍会加载它，若斗士档案缺失则登录返回 `fighter_missing`。遇到 `[Player] Create unconfirmed` 时按日志中的 UID 核对全部创角表。若只有超时信息，先按区服和账号查 UID。不要盲目重试创角或用默认值覆盖已有档案。
- **共同入口**　两条路径都通过 [OnUserBase](../../scripts/main.lua) 调用 `PlayerBase.register`。遇到重复 UID 会报错，防止新行覆盖正在使用的常驻行。此时没有为离线玩家创建物品对象、自动存盘句柄或定时器。

### 为什么断线后不能立即释放 UID

```mermaid
stateDiagram-v2
    state "仅常驻对象" as Resident
    state "加载玩家模块" as Loading
    state "在线" as Online
    state "下线保存中" as Closing
    [*] --> Resident : 启服加载或创角提交
    Resident --> Loading : 占用 UID，依序加载
    Loading --> Resident : 断线、超时、查询失败或挂接失败
    Loading --> Online : 会话仍有效，全部模块就绪
    Online --> Closing : 解绑连接，冻结更新
    Closing --> Closing : 等待写入、读回核对或重试
    Closing --> Resident : 全部确认，释放在线对象
```

| 阶段 | 主线程维护的关系 | 为何需要这一步 |
| --- | --- | --- |
| 加载中 | `G.State.loading[uid] == sess`，`sess.loading == uid` | 读库回调同时核对占位和连接对应的会话对象。旧连接断开后，迟到回包不能绑定到新会话 |
| 挂接 | 新建本次登录对象 `p`。依次挂接基础行、斗士和非零物品，`track` 的 owner 都是 `p` | 斗士缺行返回 `fighter_missing`，已挂接的干净记录随组释放。武库加载及其余模块初始化也成功后才写入 `G.State.players[uid]` |
| 在线 | `p.resident == G.State.residents[uid]`，`p.modules.items.records` 只属于本次登录 | 各存盘表使用同一个 UID 分片，各自持有脏字段、定时器和待确认快照 |
| 下线保存中 | 清空 `p.conn_id` 和 `sess.user_id`，保留 `G.State.players[uid] == p` | 解绑后立即拒绝读取物品及写操作。若此时允许重登，新会话可能读到还没保存的旧余额 |
| 释放完成 | `autosave.release` 的回调核对对象身份，再移除在线索引 | 所有脏记录确认后才解除 `player_busy`。下一次登录复用常驻基础行，重新查询物品 |

**区分任务启动和加载完成。** `async.run` 返回成功表示任务已启动。`player.load` 返回成功时，物品已经读取并绑定。加载期间保留 UID 和会话占位。拒绝入队、正常返回、异常、超时和断线都会执行 `<close>` 清理，释放本次占位。默认等待 5 秒。即使旧请求还在排队或等待派发，超时后也能立即提交新查询。旧回包不能绑定会话或释放新请求的占位。

**断线与停服。** 下线先取消会话任务，再释放自动存盘分组。停服时关闭等待中的协程，DBProxy 仍派发已接单的回调。存盘的提交、核对和重试独立运行，仍需按原流程确认。创角等已入队的写请求可能在等待结束后提交，重试前按区服和账号核对。

## 4. 一致性与故障处理

**什么时候信内存，什么时候信数据库？** 启服从 MySQL 恢复基础行。运行中由所属 GameSvr 修改常驻资料，登录加载斗士、武库、物品、玩法次数和行为进度，在线读写以对应内存记录为准。下线等物品写入确认，下一次登录再从库恢复物品。进程异常退出后只能恢复已提交的数据。存盘版本仅在本进程生效，外部直接改库和多个进程同时写同一列都会破坏这个前提。

**发现差异先看字段。** 对等级、经验、金币等业务字段，有脏标记或待确认快照时，数据库暂时落后是正常现象。另有一类差异来自存储层。保存时 [C++ 会给 SQL 填入当前时间](../../src/script/lua_db.cpp)，不会把新的 `updated_at` 回填到 Lua 基础行。不要用这个时间戳判断哪个版本已确认。

业务字段没有待写记录仍有差异时，先确认连接的是同一个实例和库，再查外部改库、绕过模块直接赋值、重复启动 GameSvr 等情况。保留两边的值和日志，暂停相关写入，核清变更来源后再决定修复哪一边。重登不能刷新常驻字段，盲目重启可能丢掉尚未提交的变更。

例如 [TestPlayers](../../tests/cpp/test_persistence.cpp) 故意绕过业务把库中等级改成 7。此时内存中等级为 2，角色重登仍是 2，重新初始化 Lua 引擎并从库预载后才读到 7。这个用例验证加载边界，运行期间直接改库没有自动同步机制。

### 改回原值为什么还要再存一次

下面的顺序来自 [test_player.lua](../../tests/lua/test_player.lua) 的 `save_two_then_change` 和 `save_remaining_fields`。每一行只允许一份正在保存的快照，确认回包只处理该快照包含的列。

| 时刻 | 内存里的等级 / 经验 | 已提交或待确认的值 | 应当发生什么 |
| --- | --- | --- | --- |
| 初始 | 1 / 250 | 已确认 1 / 250 | 没有脏字段 |
| 同时升级和加经验 | 2 / 260 | 2 / 260 已入队 | 两列同一版本，冻结快照 |
| 回包前又改动 | 等级 2 → 3 → 2，经验 260 → 250 | 原快照仍是 2 / 260 | 经验虽回到最初值，但库里可能马上变成 260 |
| 收到成功回包 | 2 / 250 | 已确认 2 / 260 | 等级与确认值一致，可以清除。经验保留脏标记，下一次只补写经验 |
| 补写成功 | 2 / 250 | 已确认 2 / 250 | 两列都干净 |

如果经验在**首次入队前**就从 250 改到 260 再改回 250，数据库没有收到中间值，可以撤销这列的脏标记。删除最后一个脏字段时也要取消定时器。实现见 [autosave.update、flush 和 confirmed](../../scripts/common/autosave.lua)。

### 排查顺序

先用 UID 确认当前处于加载、在线还是下线保存阶段，再查日志中的 `[Save]`。玩家各表的 `shard_key` 都是 UID，用 `table` 区分记录。结合时间戳查看失败时的 `version`、`reason`、`failures`。版本号属于本次挂接的单条记录，不能跨表或跨登录比较。

| 现象 | 先检查 | 处理原则 |
| --- | --- | --- |
| 启服提示 `Cannot read d_user_item` | 目标实例、当前库、查询权限和物品表的列定义 | 按[建表与回归](#6-建表与回归)核对实际列定义，直接修正开发库。构建不会改表 |
| `not_found` / `fighter_missing` | 前者是常驻索引没有 UID，后者是已有基础行但斗士档案查询无结果 | 核对启服日志和创角写入结果。空背包不影响登录 |
| `player_busy` / `record_busy` | 查看 `G.State` 下的 `loading[uid]`、`players[uid]` 和 `autosave.records` | 查重入、重复跟踪或旧会话未确认的写入。直接删索引会让新会话读到旧数据 |
| `invalid_fields` | 确认目标模块、列尾 `@save`、生成文件及 Lua 值类型 | 检查是否混入其他表字段，是否把整数传成浮点数或字符串 |
| `Backlog` | 通过日志中的 `worker` 和 `pending` 定位分片 | 请求已入队，无需重复提交。持续增长时检查数据库执行、主线程回调和进程内存，详见[队列行为](../SERVER_DESIGN.md#45-dbproxy-启动配置和队列行为) |
| `in_flight` | 对每张表分别查 `dirty_fields`、`saving`、`timer` | 同组某行可能已入队，保留脏数据等待确认或重试。不要重做发奖、扣费等业务动作 |
| 更新影响零行或写入时报 2013 | 看 `verify` 是否待核对，再查 `missing_record`、`snapshot_mismatch` | 先按完整主键读回，只核对本次提交列。读失败时继续优先核对。持续不一致时排查其他写入方 |
| `Record snapshots unconfirmed` | 查看退出码、失败表、UID 及最后确认版本 | 停服时提交所有可写脏记录，回包后按需补交新版本。单行连续失败 3 次停止重试。保留日志，核对数据库后再恢复服务 |

首次变更后通常等待 180 至 240 秒再提交，失败后按 2、4、8、16、30 秒退避，之后每 30 秒重试。该间隔不能保证最大回档时长。停服顺序见 [main.cpp 的 FlushRecords](../../src/main.cpp)，先停 DBProxy 会导致尚未入队的记录无法补交。

## 5. 扩展步骤

### 给现有表加字段

假设离线展示也需要角色的体力上限 `stamina_cap`，且允许延迟保存。先按[加载时机](#按数据生命周期拆表)确认它属于常驻基础资料。若只在登录后使用，应重新判断存储归属。

1. 在 [sql/init.sql](../../sql/init.sql) 的 `d_user` 列定义中增加 `stamina_cap INT NOT NULL DEFAULT 0, -- @save`，在开发库直接为 `d_user` 添加对应列。只读字段省略 `@save`。
2. 在 [PlayerBase.new_row](../../scripts/gamesvr/player_base.lua) 设置新角色初值。改变新角色构造函数不会修改旧行。
3. 重新构建，检查 `build/generated/db/tables.gen.h` 中的行成员、查询列和 `kWritable`。生成文件由 [CMake](../../CMakeLists.txt) 调用 [generate_tables.py](../../tools/codegen/generate_tables.py) 重建，勿手改。
4. 在对应模块校验业务范围，通过 `PlayerBase.update(uid, {stamina_cap = value})` 提交。验证创角、重启加载、非法值拒绝和只写变化列。DDL 或绑定变化要同时更新数据库、服务端程序和脚本。

**注意读取范围。** 启服分页取 `d_user` 完整行，`cpp.db_load_record` 只取主键和可写列。给斗士档案增加只读列时，还需扩展读取路径。给只读列加 `@save` 会扩大写权限。

### 接入新的玩家表

参考[已接入的背包](../systems/ITEMS.md)，登录按 UID 一次读取非零持有量，按复合主键挂接各行。当前通用快照接口一次只读一条完整主键对应的记录。

- **表和分片。** 每个物品按完整主键区分，例如 `(user_id, item_id)`。玩家关联表使用 `user_id` 分片。它不是主键首列时，在该整数主键列尾加 `-- @shard`。可参考[复合主键测试表](../../tests/fixtures/autosave_fixture.sql)。
- **创建记录。** 确定缺行是合法空集合还是数据异常。若每个角色必须有一行，扩展创角写入顺序，用新建角色验证。普通快照更新已有行。背包按需建行，`d_user_item` 在首次存盘时插入，后续按完整主键覆盖数量。
- **加载和挂接。** 增加按 UID 批量读取的固定查询，逐行用 `autosave.track(table_name, row, p)` 加入当前在线对象的分组。全部必要数据就绪后才允许玩法访问。加载中断线或部分失败时释放已挂接记录。
- **写入和释放。** 新建业务模块提供读取和更新入口。新行先确认插入，删除前冻结变更并等旧快照确认。所有者保持为同一个 `p`，这样下线会等待整个分组。
- **验收。** 为同一个玩家挂两行，再为另一个玩家挂一行。验证重复挂接同一主键会被拒绝、更新只影响目标行、过期回调被忽略、同组多行可同时入队、全部确认后才能重登。参考 [test_autosave.lua](../../tests/lua/test_autosave.lua)。

### C++ 底层读写

每个 `d_` 表生成一个行类型。带可写列的表还生成 SQL 模板和快照登记信息。发号表 `d_id_alloc` 使用专用条件更新。以下代码只展示独立的底层调用，在线玩家从 Lua 模块更新，避免绕开版本管理。

```cpp
#include "db/user_store.h"

using game::db::generated::DUser;
using game::db::UserStore;

auto LoadPlayer(UserStore& users, std::int64_t uid, game::db::DBCallback done) {
    return users.Load(DUser{.user_id = uid}, std::move(done));
}

auto SaveExp(UserStore& users, std::int64_t uid, std::int64_t exp, game::db::DBCallback done) {
    DUser row{.user_id = uid};
    row.exp = exp;
    return users.Save(row, {&DUser::exp}, std::move(done));
}
```

* `Create(row, done)` 只写单表。业务创角使用 `player.create`，由 Lua 初始化等级、斗士属性和时间，C++ 分配 UID 并通过 `CreatePlayer` 在同一任务中依次写入三张表。直接构造 `DUser{}` 时数值为 0，字符串为空。
* `Load(row, done)` 只取行中的主键。回调先检查 `result.ok` 和 `result.data.rows.empty()`。需要 C++ 行对象时，调用 `UserStore::Decode(result.data)`。Lua 使用同一份列描述解码，字符串与整数由列类型决定。
* `Save(row, fields, done)` 只接受列尾标有 `-- @save` 的成员指针。未指定的成员即使为零值也不会写入。自动存盘由 Lua 逐字段跟踪变更，C++ 按同一组可写列生成参数化更新。两条路径都只按完整主键定位，`d_user` 只使用 `user_id`。

## 6. 建表与回归

### 核对实际数据库

[sql/init.sql](../../sql/init.sql) 定义当前表结构，构建时据此生成 C++ 类型。已有开发库直接增删对应表、字段或索引。初始化步骤见[服务端文档第 4.5 节](../SERVER_DESIGN.md#45-dbproxy-启动配置和队列行为)。

在业务进程指向的连接上运行以下只读查询。先比对实例和库，再检查表结构。

```sql
SELECT @@server_uuid AS instance_id, @@port AS port, DATABASE() AS db_name;
SELECT table_name, column_name, column_type, column_default, column_key
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND table_name IN ('d_user', 'd_user_item', 'd_id_alloc')
  AND column_name IN ('user_id', 'level', 'name', 'item_id', 'quantity', 'step')
ORDER BY table_name, ordinal_position;
```

`d_user_item` 使用 `(user_id, item_id)` 复合主键，金币对应 `item_id = 1`。`level` 和 `step` 的列默认值均为 0，`name` 没有默认值。以下查询检查缺失的必需档案及孤立物品，预期两个计数都为 0。玩家没有物品行时所有数量默认为零。

```sql
SELECT COUNT(*) AS missing_fighter
FROM d_user u LEFT JOIN d_user_fighter f ON f.user_id = u.user_id
WHERE f.user_id IS NULL;

SELECT COUNT(*) AS orphan_items
FROM d_user_item i LEFT JOIN d_user u ON u.user_id = i.user_id
WHERE u.user_id IS NULL;
```

### 如何复现测试

在项目根目录编译、检查生成规则并运行客户端协议测试。这几步无需连接数据库。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --parallel 4
python3 tests/test_generate_tables.py
ctest --test-dir build --output-on-failure -R '^(player_modules|brawl_m1|lua_protobuf|client_protocol)$'
```

数据库测试会写入测试记录，使用**独立的 MySQL 测试实例**。先在该实例执行 [sql/init.sql](../../sql/init.sql)、[sql/cfg_seed.sql](../../sql/cfg_seed.sql) 和 [tests/autosave_fixture.sql](../../tests/fixtures/autosave_fixture.sql)。三个测试程序读取 `MYSQL_UNIX_PORT`，未设置时会连接默认本机实例。以下命令要求已指定测试套接字，在子 shell 里执行。

```sh
(
    set -eu
    : "${MYSQL_UNIX_PORT:?请先指定独立测试实例的套接字}"
    test -S "$MYSQL_UNIX_PORT"
    export MYSQL_UNIX_PORT
    ./build/test_mysql_conn
    ./build/test_db_proxy
    ./build/test_persistence --multi-table
)
```

| 要保护的行为 | 回归入口与预期 |
| --- | --- |
| 连接与分片 | [test_mysql_conn.cpp](../../tests/cpp/test_mysql_conn.cpp) 检查转义和重连，[test_db_proxy.cpp](../../tests/cpp/test_db_proxy.cpp) 检查同一分片连续提交 2,048 项、按序在主线程回调和停服排空 |
| 创角自动提交 | [TestCreateAutocommit](../../tests/cpp/test_persistence.cpp) 覆盖正常写入、基础行冲突后跳过斗士档案、斗士档案冲突后保留基础行和已有体力，并检查只回调一次 |
| 玩家生命周期 | [test_player_modules.lua](../../tests/lua/test_player_modules.lua) 验证两人隔离、加载取消、失败释放、同日重登、跨天和停服 |
| 模块隔离 | [change_progress](../../tests/lua/test_player.lua) 拒绝向基础模块写入金币和向物品模块提交非法数量，不产生脏记录 |
| 热更新与重登 | [TestPlayers](../../tests/cpp/test_persistence.cpp) 在保存期间热更模块，验证同一进程重登复用常驻行、重启重新读库、金币扣完重登后重新入账、缺少斗士时释放已挂接的记录 |
| 多表与停服 | [TestDynamicTables](../../tests/cpp/test_persistence.cpp) 验证下线时金币和两条附属记录同时入队，最后一行确认后才允许重登。停服时验证在途旧余额确认后补写最新余额 |

[客户端协议测试](../../tests/e2e/test_client_protocol.py)在临时目录复制脚本并自动启动服务，通过 WebSocket 收发 Protobuf 消息，向测试进程发送 `SIGHUP`，核对热更后同一连接保留会话、无效脚本保留旧逻辑。跨页预载等手工验证记录见[开发日志](../SERVER_DESIGN.md#玩家基础资料与钱包拆分)。

## 7. 后续设计

属性与战力的架构已经确定，其他内容仍为扩展方向。当前战斗、自动升级和快照已接入 Lua，通用 C++ 属性引擎、红点服务和跨服支付接口待实现。

**属性与战力。** Lua 管理原始养成数据，向 C++ 批量提交变更。C++ 缓存各来源的贡献，计算最终属性和战力。展示战力将随 `d_user` 常驻，在线属性组件按需建立。重登可以复用有效战力，重启后若无法确认各表数据一致，准确读取前需要重建。详见[缓存复用条件](ATTRIBUTE_DESIGN.md#3-登录和战斗何时可以复用)和[下线与停服顺序](ATTRIBUTE_DESIGN.md#4-存盘与恢复)。

**战斗数据。** 防守快照保存出战阵容、最终属性和技能，独立于在线组件。战斗开始后固定本场使用的版本。血量、冷却等临时状态只属于本场战斗。战斗快照可从养成数据重建，自动存盘的快照则记录某次待确认写入的字段和值。

**玩法规则。** 当前按表更新，调用者负责计算最终值。若经验来源增多，可将升级、上限和溢出校验集中到 Lua 业务模块。曾考虑让 C++ 持有完整玩家对象，优点是静态类型约束更强，代价是玩法变更需要重新编译和维护绑定。现阶段保留 C++ 的行类型与 Lua 的业务规则分工。

**跨异步操作的玩家身份。** 当前用会话对象和在线对象 `p` 判断回调归属。若将来需要跨会话保存引用，可为每次登录生成独立的 `ref`。让 `players[uid]` 指向本次引用，按引用维护会话、阶段和记录组。恢复协程时同时校验引用身份及在线阶段，避免旧回调操作同一 UID 的新会话。下面是设计示意，`PlayerData`、`Rules` 尚未实现。

```lua
-- 拟议的 Progress.add_exp 实现。Rules 根据项目配置处理升级、上限与溢出。
function Progress.add_exp(ref, amount, source)
    if math.type(amount) ~= "integer" or amount <= 0 then
        return false, "invalid_amount"
    end
    local level, exp = PlayerData.read(ref, "progress")
    if not level then return false, exp end  -- 读取失败时第二个返回值为原因
    local next_level, next_exp = Rules.gain_exp(level, exp, amount, source)
    if not next_level then return false, next_exp end
    return PlayerData.update(ref, "progress", {level = next_level, exp = next_exp})
end
```

**即时资产变更。** 当前金币按普通进度延迟保存。假设在线快照仍准备写入 100，另一条即时扣款已把余额改成 80，排在后面的旧快照仍可能把余额写回 100。接入即时扣款前需冻结该物品行、排空旧写入、移除普通快照对该行的写权限，再启用专用事务。余额变更和唯一流水一起提交，结果未知时按流水号核对。创角的逐条自动提交不提供扣款与流水共同提交的保证。详见[跨服资产设计](../SERVER_DESIGN.md#6-svr-与-world-跨服通信及资产一致性规范规避痛点-2)。
