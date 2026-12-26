# 静态配置表管理

**每张静态表使用一个 `ConfigTable<Row>` 实例。** [DDL 生成器](../../tools/codegen/generate_tables.py)从 [sql/init.sql](../../sql/init.sql) 的 `s_*` 表生成行类型、主键、列绑定、按主键排序的只读查询和容器清单。[配置管理器](../../src/db/config_manager.cpp)按这份清单加载所有表。动态业务表仍走原有 `TableStore` 与自动存盘。

## 1. 从哪里读

| 运行方式 | 数据源 | 失败处理 |
| --- | --- | --- |
| 已设置非空 `GAME_DB_PASSWORD` | DBProxy 使用游戏账号读取同一 MySQL 实例的 `game_cfg_db`。`GAME_DB_NAME` 只影响业务库 | 任一查询、解码或玩法校验失败，启动时拒绝监听，热更时继续使用旧版 |
| 未设置 `GAME_DB_PASSWORD` | 编译时由 [cfg_seed.sql](../../sql/cfg_seed.sql) 生成的离线数据，走相同的 C++ 模板与 Lua 校验 | 适用于协议联调与离线测试。开发登录仍需要 MySQL。修改种子后要重新编译 |

新库先由维护账号执行 `sql/init.sql`，再导入 `sql/cfg_seed.sql`。游戏账号只需对配置库有 SELECT 权限。已有数据的库先核对实际内容，种子使用 REPLACE，重导会覆盖同主键的调整。构建和运行游戏都不会自动向配置库写入。

当前十二张表共 105 条种子记录。Lua 入口保留 [brawl_cfg.lua](../../scripts/config/brawl_cfg.lua) 作为玩法校验与转换模块，业务代码按原来的字段取值。

| MySQL | C++ 行类型 | 主键 | Lua 访问示例 |
| --- | --- | --- | --- |
| s_species | SSpecies | species_id | `cfg.SPECIES[cfg.CONST.TUANTUAN_ID].init_hp` |
| s_level_exp | SLevelExp | level | `cfg.LEVEL_EXP[1].need_exp` |
| s_weapon | SWeapon | weapon_id | `cfg.WEAPONS[1001].base_dmg` |
| s_skill | SSkill | skill_id | `cfg.SKILLS[2001].cooldown` |
| s_pve_stage | SPveStage | stage_id | `cfg.PVE_STAGES[5].weapons` |
| s_item | SItem | item_id | `cfg.ITEMS[cfg.ItemID.GOLD].show_zero` |
| s_counter | SCounter | counter_id | `cfg.COUNTERS[cfg.CounterID.PVE].free_limit`，见[玩法次数与周期重置](../systems/COUNTERS.md) |
| s_counter_period | SCounterPeriod | counter_id, period_id | `cfg.COUNTERS[cfg.CounterID.EVENT_DRAW].periods` 按开始时间排序 |
| s_reward | SReward | reward_id, item_id | `cfg.REWARDS[1]` 返回[奖励包](../systems/ITEMS.md)明细 |
| s_behavior_type | SBehaviorType | type_id | `cfg.BEHAVIOR_TYPES[cfg.BehaviorType.PVE]` 提供字段声明和已启用的[行为规则](../systems/BEHAVIOR.md) |
| s_behavior_rule | SBehaviorRule | rule_id | `cfg.BEHAVIOR_RULES[101]` 提供条件、聚合方式、目标和周期 |
| s_behavior_period | SBehaviorPeriod | schedule_id, period_id | `cfg.BEHAVIOR_RULES[104].periods` 按开始时间排序，多个目标可以共用排期 |

## 2. 怎么用

[ConfigTable](../../src/db/config_table.h) 将每行保存一次，`std::vector<Row>` 用于顺序遍历，主键索引 `std::map` 保存行下标。单键、复合键沿用同一模板。查找为 O(log N)，按主键顺序传入参数，找不到返回空指针。

```cpp
#include "db/config_manager.h"
#include "script/lua_engine.h"

// 在主线程、LuaEngine 初始化成功后读取。
const auto snapshot = lua_engine.Config();
const auto& weapons = snapshot->Get<game::db::generated::SWeapon>();
const auto* weapon = weapons.Find(1001);
const auto& rows = weapons.Rows();
```

调用方持有 `snapshot` 期间，旧版行指针和引用在热更后仍有效。新请求重新取得当前快照。静态表只有读接口，不生成 INSERT、UPDATE 或自动存盘登记。

```lua
local cfg = require("config.brawl_cfg")
local function need_exp(level)
    return cfg.LEVEL_EXP[level].need_exp
end
```

[Lua 绑定](../../src/script/lua_config.cpp)的 `cpp.config_tables()` 返回当前整批配置的独立副本。第一层按数据库表名查找，第二层是从 1 开始的行数组，数组下标与主键无关。只在初始化或检查原始数据时取整批。玩法缓存 `cfg` 根表，在使用时获取行，避免跨版本保留旧的子表。查询和战斗不需要临时访问 MySQL。

### Lua 枚举

`s_item`、`s_counter`、`s_behavior_type` 各用唯一的 `code` 作为枚举成员名，对应 `ItemID`、`CounterID`、`BehaviorType`。名称使用大写字母开头，后接大写字母、数字或下划线，最长 48 个字符。编号用表内正整数主键。`CounterID.NONE` 保留为 0，表示物品变化与购买次数无关。显示名可以修改。

```lua
local cfg = require("config.brawl_cfg")
local ItemID, CounterID, BehaviorType = cfg.ItemID, cfg.CounterID, cfg.BehaviorType
local enums = require("config.enums")
local Items = require("gamesvr.player_items")

local function give_gold(uid, amount)
    return Items.grant(uid, {{item_id = ItemID.GOLD, quantity = amount}}, enums.ItemReason.QUEST)
end
```

1. 在 `sql/cfg_seed.sql` 和开发配置库填入相同的主键和 `code`。编译会自动生成 [enum_seed.lua](../../scripts/config/enum_seed.lua)，也可单独运行 `cmake --build build --target lua_enums`。该文件随源码提交，用于编辑器提示和启动校验。业务代码从 `cfg` 取运行时枚举。
2. 数据库通过下节流程热加成员时，已经缓存的枚举表可直接读取新成员。校验失败时保留上个版本。已发布成员不能改名、换号或删除，启动时也会核对种子成员。读取拼错的成员或赋值会立即报错。
3. 资源变更原因、变化方向、玩家模块、战斗奖励包、重置周期和聚合方式在 [enums.lua](../../scripts/config/enums.lua) 定义，事件名在 [events.lua](../../scripts/gamesvr/events.lua) 定义。修改这些固定定义需重启。玩家模块和事件保留字符串值，业务引用枚举成员。

[行为过滤条件](../systems/BEHAVIOR.md)中，枚举字段用成员名匹配。例如 `item_id=GOLD,direction=SPEND,reason=COUNTER,counter_id=PVE`。发布时转换成整数并验证引用，运行时按数值匹配。

## 3. 数据发布

仅更新 Lua 代码时可使用 [SIGUSR1](LUA_MODULES.md#3-指定模块与批量热更)。更新 `config.brawl_cfg` 会从当前 C++ 快照生成配置，保持数据库配置版本号不变。要发布库内新数据，请按以下流程操作。

1. 先完成本次全部配置修改。对目标进程执行 `kill -HUP <PID>`。信号会分别触发已有的 `gamesvr.handler` 热更和数据库配置重载，两者独立记录结果。
2. [DBProxy](../../src/db/db_proxy.cpp) 在同一分片异步读取所有配置表，主线程继续处理连接。正在加载时收到的额外请求合并为后续一批。各表分别执行 SELECT，发布期间应暂停继续改表，避免读到两个批次的数据。
3. C++ 在候选容器中检查列序、整数范围、UTF-8、字符长度和重复主键。Lua 在候选数据中检查等级连续性、满级经验、概率、技能机制、关卡引用、物品上限、零数量展示标记、奖励明细、计数器费用与活动时间区间，按配置顺序转换武器与技能 CSV。任一环节失败都保留整批旧配置。
4. 校验成功后，Lua 在原模块中更换各子表，C++ 在同一次主线程调用中切换快照。日志 `[Config] Published version=N` 和 `cpp.config_version()` 表示本进程的发布序号，启动从 1 开始，成功发布才递增。该值不跨进程持久化。
5. 若出现 `[Config] Reload rejected`，检查前面的表名、行号或字段错误，修复后再次发送信号。已经成功发布的数值需要回退时，在配置库恢复上一批数据再重载。若启动出现 `[Config] Startup rejected`，先修复配置再启动。

创角属性只影响后续新角色。原角色的存档保持原值，下一次读档案或战斗时使用当前等级、技能及关卡规则。已经发出的战报和已保存的防守快照不会批量重写。运行中禁止直接删除已发布的物品、武器和技能 ID，已有武库和待选项仍可能引用它们。将 `drop_weight` 设为 0 可以退出升级抽取池，PvP 机器人仍可使用已登记的技能。重启前删除旧 ID 仍需另行核对历史存档。

当前玩法要求 30 级和 10 个关卡。`s_species` 仅允许一行小象团团（`species_id = 7`）。所有关卡的 `boss_species_id` 均为 7。创角与机器人读取团团的初始属性，关主使用各关卡配置的属性。为限制主线程循环次数，单级随机属性点上限为 10,000，单次连击上限取战斗回合上限 30。修改这些玩法上限时同步检查 [战斗引擎](../../scripts/gamesvr/brawl_engine.lua) 和对应的客户端显示。

## 4. 新增一张表

1. 在 `sql/init.sql` 的配置库区段增加 `s_*` 表和表级主键。列沿用非空 INT、BIGINT、VARCHAR(n)，不用 `@save` 或 `@shard`。在开发库直接建表，并在 `sql/cfg_seed.sql` 补齐初值。
2. 按需补充 `sql/cfg_seed.sql`。离线生成器支持显式列名的 INSERT 或 REPLACE 多行 VALUES，字符串中的单引号写成两个单引号。构建使用 Python 标准库 sqlite3 在内存中整理种子，不产生运行时 SQLite 依赖。
3. 重新编译后，生成的 `ConfigTables<ConfigTable>` 自动包含新容器。只需为新玩法补充业务校验、转换和读取逻辑。允许空表与否由具体玩法决定，必需的表要在启动和重载时都验证。
4. 表结构变化要同步部署程序、Lua 脚本和数据库结构。只改线上表内的数值可直接走热更。

## 5. 验证

默认 CTest 覆盖生成、主键索引、异常输入、十二表校验和现有玩法。启用以下选项还会用本机 PATH 中的 mysqld 与 mysql 在临时目录创建独立实例，仅监听私有 Unix 套接字。

```sh
cmake -S . -B build-config -DCMAKE_BUILD_TYPE=Debug -DGAME_TEST_MYSQL_CONFIG=ON
cmake --build build-config --parallel 4
ctest --test-dir build-config --output-on-failure
```

[实库联调测试](../../tests/e2e/test_game_config.py)覆盖启动时拒绝非法属性、在线配置变更、跨表引用错误、整表查询失败与修复重载。核对的是新角色初始 HP、已有角色的升级要求和实际 PVE 经验回包。
