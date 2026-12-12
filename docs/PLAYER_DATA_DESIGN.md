# 玩家数据管理重设计

**2026-12-12**　第 4 节的 DDL 生成与通用存储模板已经接入主程序。玩法模块和玩家引用仍为设计草案。现行接口见 [开发文档第 4 章](SERVER_DESIGN.md#4-数据持久化与分时落盘架构)。

## 1. 先看玩法代码

建议让 GameSvr 管理玩家的一次在线生命周期。玩法取得当前玩家的引用，调用对应模块完成变更。模块负责校验规则，通用存盘负责跟踪记录和确认写入。

```lua
-- 拟议接口。uid 由已验证的会话提供。
local ref, why = Players.online(uid)
if not ref then return false, why end

local ok, reason = Progress.add_exp(ref, 120, "quest")
if not ok then return false, reason end

local level, exp = Progress.read(ref)
return true, {level = level, exp = exp}
```

任务模块只知道“给这个玩家加 120 点经验”。升级公式、溢出检查和等级上限由进度模块处理。将最终的等级和经验一次提交给 `autosave.update`，一条记录只递增一次版本。没有升级时仅标记经验，升级时可将两列合并写入。这里的成功表示内存变更生效，数据库确认由存盘模块处理。

## 2. 现有实现与边界

| 位置 | 当前行为 | 具体影响 |
| --- | --- | --- |
| [user_store.h](../src/db/user_store.h) 和 [table_store.h](../src/db/table_store.h) | 一张表生成一个行结构体，统一用 `TableStore<Row>` 读写 | 增加字段时修改 DDL，构建自动更新字段类型、列顺序、绑定和快照注册 |
| [lua_db.cpp](../src/script/lua_db.cpp) | `cpp.db_save_user` 和 `cpp.db_save_record` 共用按列提交的实现 | 直接调用会绕过自动存盘的字段版本管理 |
| [player.lua](../scripts/gamesvr/player.lua) | 查询得到的 `user` 同时用作在线玩家、数据库行和存盘分组对象，还挂上了 `conn_id`、`progress` | 直接修改 `p.gold` 不会触发脏标记，可能造成内存与数据库不一致 |
| [autosave.lua](../scripts/common/autosave.lua) | 已支持按字段标脏、按行保存和按对象分组释放 | 可以直接复用。只需把分组对象换成稳定的玩家引用，并限制业务层接触原始行 |

## 3. 三种可选方案

| 方案 | 玩法怎么写 | 新增背包时的工作 | 主要取舍 |
| --- | --- | --- | --- |
| A　收窄现有接口 | `player.update(uid, {exp = new_exp})` | 登记表，继续在玩家模块管理物品行 | 改动最小，调用者仍要自己算最终值，玩家模块会持续增长 |
| **B　玩家引用与 Lua 业务模块** | `Progress.add_exp(ref, amount, reason)` | 增加背包模块、DDL 及必要的查询，复用记录管理 | **推荐**。规则可以热更，每类数据有明确的修改入口。需要定义好加载和释放顺序 |
| C　C++ 持有玩家对象 | Lua 调用绑定的玩家方法 | 添加 C++ 组件、读写和 Lua 绑定 | 类型约束较强，修改玩家结构及绑定需要重新编译，也要管理 Lua 引用失效 |

选择 B 的依据是现有项目已把游戏规则、热更新和通用存盘放在 Lua 层。新增玩家玩法时，C++ 主要承担受控的数据库操作。

## 4. 推荐的边界

### 一张表对应一个 C++ 行类型（已接入）

[建表脚本](../sql/init.sql) 是唯一的表结构来源。CMake 在构建时运行 [生成器](../tools/generate_tables.py)，输出 `build/generated/db/tables.gen.h`。每个 `d_` 表对应一个结构体，字段、类型、字符串长度和主键顺序由 DDL 决定。生成文件随构建目录重建。没有额外的 JSON 字段清单或手写的逐表 SQL 文件。

以 `d_user` 为例，创角、加载、保存共用 `generated::DUser`。类型别名 `UserStore` 等同于 `TableStore<generated::DUser>`。下例适用于独立的底层读写。在线玩家统一从 `player.update` 提交变更，避免绕过自动存盘的版本管理。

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

* `Create(row, done)` 按 DDL 顺序绑定完整行。所有业务初值都由调用方设置。`player.create` 初始化等级和时间，C++ 负责分配 UID。直接构造 `DUser{}` 时数值为 0，字符串为空。
* `Load(row, done)` 只取行中的主键。回调先检查 `result.ok` 和 `result.data.rows.empty()`。需要 C++ 行对象时，调用 `UserStore::Decode(result.data)`。Lua 使用同一份列描述解码，字符串与整数由列类型决定。
* `Save(row, fields, done)` 只接受列尾标有 `-- @save` 的成员指针。未指定的成员即使为零值也不会写入。自动存盘由 Lua 逐字段跟踪变更，C++ 按同一组可写列生成参数化更新。两条路径都只按完整主键定位，`d_user` 只使用 `user_id`。
* 发号表 `d_id_alloc` 生成 `DIdAlloc` 行结构，发号逻辑继续使用专用的条件更新，不参加延时存盘。

**增加体力字段**　先在 `sql/init.sql` 的 `d_user` 定义中加入下面一行，同时为已有库准备对应迁移。

```sql
    stamina INT NOT NULL DEFAULT 0, -- @save
```

如果新角色的体力应为 88，在 [player.create](../scripts/gamesvr/player.lua) 创建的 Lua 表中设置 `stamina = 88`。已有角色的体力另按业务规则迁移。重新构建后，完整角色查询、字段解码、存盘白名单和更新参数都会包含新列。未标记 `-- @save` 的字段仍可在创建时赋值和完整加载时读取，普通存盘拒绝修改它。

### Lua 分开管理玩家、会话和记录（拟议）

| 模块 | 持有的数据 | 对外提供的能力 |
| --- | --- | --- |
| `Players` | 角色键、本次登录的引用、加载阶段、当前会话关联 | 登录加载、查找在线玩家、下线、拒绝过期回调 |
| `Session` | 连接 ID、已验证账号、玩家引用 | 连接建立和断开，校验请求来自当前会话 |
| `PlayerData` | 每个玩家名下的单行及多行记录句柄 | 给业务模块读取标量、校验并提交变更、加载和释放记录组 |
| `Progress`、`Wallet`、后续的 `Bag` | 各自的业务规则 | 加经验、扣款、增减物品等具体操作 |
| `common.autosave` | 可写记录、脏字段及版本、定时器、待确认快照与重试次数 | 按行合并更新、逐字段确认，按所属对象释放，停服分批确认 |

每次加载创建一个新的 Lua 表作为 `ref`，只用它的对象身份。运行时状态放在 `G.State`，热更新后模块仍能找到同一批玩家。以下是内部关系示意。

```text
sessions[conn_id]                 → 账号、ref
players[user_id]                  → ref
runtime[ref]                      → 角色键、会话、阶段、只读资料
records[ref].base                 → d_user 的记录句柄
records[ref].items[item_id]       → 对应物品的记录句柄（后续接入）
```

所有记录通过 `autosave.track(table_name, row, ref)` 加入同一组。等级、经验等可变值只有一份，存放在被跟踪的行内。玩法只读标量或拿到独立的展示结果，拿不到原始行和保存句柄。一个模块对应哪些列由业务代码明确指定。即使进度和钱包暂时共用 `d_user`，也只跟踪这行一次。

以进度模块为例，`PlayerData` 内部将 `progress` 映射到 `base` 记录的 `level`、`exp` 两列。模块名由服务端代码指定。读取和更新都要校验引用仍处于在线阶段。以下计算过程不挂起协程，避免读到旧值后再覆盖新值。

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

`PlayerData.update` 检查整个变更集是否属于该模块，再调用一次 `autosave.update`。例如向 `progress` 同时传入 `exp` 和 `gold`，整次拒绝，经验不变。业务字段权限与数据库可写列分别检查。Lua 模块间的访问约定不能代替客户端鉴权。

### 字段归属与保存时机

| 数据 | 修改入口 | 写入规则 |
| --- | --- | --- |
| 区服、角色 ID、账号 | 鉴权与创角 | 普通进度更新不允许修改这三列 |
| 角色名、登录和登出时间 | 角色资料与会话流程 | 由专用操作维护，进度快照不会覆盖 |
| 等级、经验 | `Progress.add_exp` | 一起校验，只给实际变化的列标脏，沿用 180 至 240 秒错峰保存 |
| 金币 | `Wallet` | 第一阶段保留当前普通金币的延时保存语义。若用于充值、交易或跨服支付，先完成下文的资产迁移 |
| 已有物品数量 | 后续的 `Bag` | 每行独立跟踪。新增、删除另走专用操作，删除前冻结该行并等旧快照确认 |

**跨服扣款的关键约束**　仅保存经验的快照不会覆盖金币。同一列仍存在并发写入风险。若数据库先把 100 金币扣到 80，随后含金币的旧快照把 100 写回，按玩家排队也无法纠正这个顺序。启用即时扣款前，先冻结金币变更，排空和确认旧快照，移除普通快照对 `gold` 的写权限，再切换到钱包专用写入。切换期间须避免旧进程继续写该列。

届时 World 只发送带 `tx_id` 的业务请求，所属 GameSvr 校验并执行。余额变更和去重流水在同一事务内提交，确认后同步在线余额。结果未知时按 `tx_id` 对账。当前 DBProxy 的多条排队请求没有事务保证，该能力需单独实现。

## 5. 登录、下线与重新登录

1. **加载中**　鉴权后为角色 UID 占位并生成 `ref`。加载必要数据，先校验账号与字段，再统一挂接记录。遇到断线或部分失败，撤销占位并释放已经挂接的干净记录。
2. **在线**　全部必要模块就绪后才允许玩法请求。异步回调同时检查角色键、当前引用和阶段。旧回调不得按 UID 重新查找后直接修改新会话。
3. **下线保存中**　解除连接关联并拒绝新变更。调用 `autosave.release(ref, done)`，保留角色占位。保存回调仍可确认旧引用名下的快照。队列满或写失败时继续保留脏数据。
4. **已释放**　全部关联记录确认后移除索引。下次登录创建新的 `ref`。停服时共用全局脏记录集合，独立的区服数据仍由通用存盘负责。

后续增加背包时，先用固定查询按玩家 UID 批量读取已有物品，再按物品 ID 建索引。新增物品表、查询和 `Bag` 模块即可，`UserStore` 不增加背包方法。

## 6. 分步迁移与验收

| 顺序 | 变更范围 | 验收场景 |
| --- | --- | --- |
| 0 | 已接入 DDL 自动生成与通用存储模板 | 同一输入重复生成结果一致。新增普通列不会扩大自动存盘的可写范围。非零列默认值会阻止构建 |
| 1 | 分离会话、玩家引用和数据库行，先沿用现有表结构 | 加载中断线、旧会话回包、同一玩家重复上线、热更后继续保存 |
| 2 | 将进度改为业务入口，通过通用记录管理更新，迁移旧接口的调用方与测试 | 加经验跨级只增一次版本，非法变更无副作用。保存中再次修改、下线多表补存、停服队列满仍通过 |
| 3 | 由业务层接入会话与已验证账号，统一玩家进度写入入口 | 按 UID 加载，账号不符无法绑定，只有受管字段进入快照，Quote 转义和 DBProxy 保序测试继续通过 |
| 4 | 真正需要跨服支付时，再引入钱包事务和去重流水 | 同一流水重复到达只扣一次，结果未知能核对，旧快照无法覆盖已确认余额 |

步骤 0 至 3 可以保留现有 `d_user` 表结构。背包和跨服支付在对应玩法接入时再落地。
