# 《都市搞笑动物大乱斗》MVP 玩法策划与 M1 落地规范

玩家培养**红巾企鹅**（早期原型为小象团团），挑战 10 个关主。战斗由服务端自动演算，H5 根据战报播放[原生 2D 战斗动画](../../client/battle2d/arena.js)。每次升级从随机选项中选一个，完成全部选择后才能继续挑战。

相关落地文件：
- 客户端协议：[errors.proto](../../proto/client/errors.proto) · [messages.proto](../../proto/client/messages.proto) · [brawl.proto](../../proto/client/brawl.proto)
- [数据库结构](../../sql/init.sql) · [配置初值](../../sql/cfg_seed.sql)
- 服务端实现：[user_store.h](../../src/db/user_store.h) · [lua_db.cpp](../../src/script/lua_db.cpp) · [brawl_cfg.lua](../../scripts/config/brawl_cfg.lua) · [player_fighter.lua](../../scripts/gamesvr/player_fighter.lua) · [player_arsenal.lua](../../scripts/gamesvr/player_arsenal.lua) · [brawl_engine.lua](../../scripts/gamesvr/brawl_engine.lua) · [brawl.lua](../../scripts/gamesvr/brawl.lua) · [pvp.lua](../../scripts/gamesvr/pvp.lua) · [handler.lua](../../scripts/gamesvr/handler.lua)
- H5 正式客户端：[client/](../../client/index.html)
- 自动化测试：[test_brawl.cpp](../../tests/cpp/test_brawl.cpp) · [test_brawl.lua](../../tests/lua/test_brawl.lua) · [test_persistence.cpp](../../tests/cpp/test_persistence.cpp)

## 1. 阶段排期（M1 → M2 → M3）

| 阶段 | 核心目标 | 必做功能 | 说明 |
| --- | --- | --- | --- |
| **M1（当前落地）** | 跑通单机体验与自动战斗闭环 | 角色 4 维属性、体力懒恢复、升级三选一盲盒、服务端全自动回合战斗引擎、PVE 都市街头踢馆（10 关） | PVE 结算立即返回回放，另存战报供历史查看 |
| **M2（已落地）** | 补齐异步 PvP 与复仇闭环 | 玩家防守快照、同等级对手推荐池（+ 机器人补位）、战报落库回放、一键复仇 | 复用 M1 战斗引擎与 `BattleReplay`，对接 [属性与战力计算设计](../architecture/ATTRIBUTE_DESIGN.md) 的防守快照 |
| **单服排行榜** | 同类榜可开多期，每期独立领奖 | 战力、等级、踢馆记录历史最高值，只在破纪录时更新达成时间。乐斗按本周对不同真人对手的每日首胜计分 | 同分先到者优先，按截止名次领取金币，详见[榜单与奖励设计](RANK_DESIGN.md) |
| **M3（留存扩展）** | 拉长留存与社交裂变 | 定时淘汰赛（武林大会）、好友切磋/师徒、共享货币商店、图鉴收集 | 商店接入 [共享道具扣减和恢复](../architecture/SHARED_ITEM_DESIGN.md) |

M1/M2 不引入帮派、实时 PvP、武器强化升星、魂珠心法等重度数值坑，守住“机制 > 数值、保留以弱胜强喜剧感”的核心体验。

## 2. 角色成长、属性与规则约束

- **小象团团**是唯一角色，形象 ID 固定为 `7`。新账号登录时取名，默认生命上限 100，力量、敏捷、速度各 10，获得新手武器 `1001`（卷起来的招聘传单）。
- **对手**也使用团团。关主有各自的名字、属性、武器和技能。真人对手使用防守快照，补位机器人按种子和参考等级生成。
- **属性约定（万分比整数，适配 C++ 属性引擎）**：
  - 一级属性：`HP_MAX`、`STR`、`AGI`、`SPD`。
  - 二级属性：`ATK_BASE = 10 + STR * 2`，基础命中 `9000`，闪避 `500 + AGI * 40`（上限 `5500`），暴击 `500 + AGI * 30`（上限 `6500`），暴伤 `15000`，连击率 `5000`（面板上限 `8000`，含武器加成上限 `10000`），反击率 `500`（上限 `4500`）。
  - 展示战力（同步至 `d_user.combat_power`）：`HP_MAX + (STR + AGI + SPD) * 12 + 武器数 * 40 + 技能数 * 60`。
- **体力懒计算**：上限 `100`，每 `360` 秒恢复 `1` 点；PVE 每次扣 `10` 点；每次升级回满体力。
- **升级三选一（强制先选完再打下一局）**：
  - 每次升级固定 `HP_MAX +15`，并在 `STR / AGI / SPD` 中随机分配 `6` 点，同时 `pending_pick_cnt +1`。
  - 若 `pending_pick_cnt > 0`，调用 `C2S_PveChallenge` 必须直接返回 `ERROR_PENDING_PICK_FIRST`（204）。
  - 玩家通过 `C2S_ChooseUpgrade` 选定 1 项后领悟并重算属性/战力；若连升多级仍有剩余次数，服务端立即生成下一组 3 个不重复候选项并在回包中带出。
  - 若武器与技能池抽空，缺额以保底属性强化 ID（`9001..9004`）补齐。

## 3. 自动回合制战斗规则

- **服务端全权演算**：客户端不写战斗规则，服务端按回合生成 `BattleReplay`（`BattleEvent` 序列），最大 `30` 回合，超时按剩余生命百分比高者胜（同百分比攻方胜）。
- **单回合流转**：先手判定（`SPD` 高者优先）→ 回合前状态（中毒扣血/眩晕跳过）→ AI 决策（`25%` 触发非冷却主动技 / 否则 `70%` 从本场可用武库随机掏武器 / 否则徒手）→ 命中与闪避（保底 `3000`、上限 `9800`）→ 暴击与 `9000~11000` 随机浮动伤害 → 武器/技能特效（拍晕、中毒、缴械、偷武器、怒扔武器、护盾、自伤）→ 致死时判【现场躺平】免死回血 → 防守方【反击】→ 攻击方【连击】→ 速度压制额外回合（上限 1 次，最高 `2500` 概率）。
- **本场武库隔离**：投掷耗尽、被缴械或【掀桌狂扔】移除的武器仅在当前战斗失效，不修改 `d_user_arsenal`。

### 结算通知与防守快照

登录、升级和选卡完成后，[PvP 模块](../../scripts/gamesvr/pvp.lua)通过[业务事件](../architecture/LUA_EVENTS.md#3-业务事件清单)读取已更新的战力和武库，每次只刷新一份防守快照。连升多级只发布最终等级。武器或技能写库失败时保留待选项，不刷新快照。

战斗先结算进度和等级，再通知 `PVE_SETTLED` 或 `PVP_SETTLED`。未升级也会通知。复仇以原战报中的对手和资格确认后的结算时刻为准。PvP 在写战报前通知，断线取消后续等待不会撤销已结算的结果。战报里的 `BattleEvent` 仅用于回放。

### 战斗物品奖励

PVE 和 PvP（含复仇）胜利发奖励包 1，战败发包 2。PVE 首通额外合并包 3。金额、材料和上限由[通用物品与奖励](ITEMS.md)管理。已有经验、升级和体力规则独立结算。背包与结算面板以服务端实际到账数量为准。

### 历史回放与过期清理

- PVE 胜负都写入一条攻方摘要和一份完整回放。摘要使用 `BATTLE_TYPE_PVE`，对手是关主，`opponent_uid=0`，不提供复仇。摘要文案标出关卡，完整关卡编号在 `replay.defender.npc_stage_id`。
- 挑战结算直接返回 `BattleReplay`。查看历史时，先请求 `2205` 取摘要，再用其中的 `replay_id` 请求 `2207`。服务端直接读取原始快照和事件，配置变更不会改变历史战斗，也不会重复发奖。
- 列表按战斗时间和记录 ID 降序混排 PVE、异步 PvP 和复仇，合计最多 30 条。列表以外的记录在保留期内仍可按回放 ID 读取。复仇红点只计入列表内仍有效的可复仇记录，复仇时限仍为 24 小时。
- 战报从战斗发生起保留 **7 × 24 小时**。到期的摘要在查询时即被过滤，按 ID 读取到期正文返回 `ERROR_REPLAY_NOT_FOUND`。查询与清理共用 [BattleCutoff](../../src/script/lua_db.cpp)。
- [战斗模块](../../scripts/gamesvr/brawl.lua)在启用数据库后的首次秒回调触发清理。两张表独立按时间从旧到新删除，每表每批最多 500 行，每表最多一批在途。满批在下一秒继续，未满或失败时等待一分钟。查看 `[History]` 日志可确认删除行数或失败原因。按时间单独清理正文也会清除无摘要的过期回放。

PVE 使用同一玩家分片依次写入正文和摘要，后续列表和回放请求在该分片排队。两条写入各自自动提交，正文写入失败就停止，摘要写入失败可能留下孤立正文。写入失败会记录日志，已结算的战斗照常返回。历史数据仅覆盖上线后成功保存的场次。

开发库直接按 [sql/init.sql](../../sql/init.sql) 增删表、字段和索引。两张战报表都应包含 `idx_created_at (created_at)`。清理任务会删除已有的过期战报，回退程序无法恢复已删除的数据。

## 4. M1 协议与表结构对齐

### 客户端消息（`proto/client/`）

| 消息号 | 请求 / 响应 | 用途 |
| --- | --- | --- |
| `2001` / `2002` | `C2S_DevLogin` / `S2C_DevLogin` | 开发期免鉴权登录与自动创角（正式鉴权接入后替换） |
| `2101` / `2102` | `C2S_FighterInfo` / `S2C_FighterInfo` | 拉取角色档案、实时体力、武库、技能与待选三选一 |
| `2303` / `2304` | `C2S_CounterList` / `S2C_CounterList` | 查询[玩法次数](COUNTERS.md)、单价、期号和下次重置时间 |
| `2103` / `2104` | `C2S_PveChallenge` / `S2C_PveChallenge` | 按关卡计次，默认每天免费 10 次，额外 5 次每次确认扣除 10 金币，仍需体力。返回 `BattleReplay`、奖励与最新档案 |
| `2105` / `2106` | `C2S_ChooseUpgrade` / `S2C_ChooseUpgrade` | 确认升级三选一领悟，重算属性并返回下一组候选（如有） |
| `2201` / `2202` | `C2S_PvpTargetList` / `S2C_PvpTargetList` | 拉取/刷新同等级段异步 PvP 对手（6 人，含机器人补位，刷新冷却 10s） |
| `2203` / `2204` | `C2S_PvpChallenge` / `S2C_PvpChallenge` | 发起异步 PvP 挑战（-10 体力，默认每名真人对手每日限 3 次，重启保留）或一键复仇（-5 体力，胜额外 +15 EXP） |
| `2205` / `2206` | `C2S_BattleRecordList` / `S2C_BattleRecordList` | 拉取保留期内最近 30 条 PVE、异步 PvP 和复仇摘要与待复仇红点数量 |
| `2207` / `2208` | `C2S_GetBattleReplay` / `S2C_GetBattleReplay` | 按 `replay_id` 从 `d_battle_replay` 拉取完整战报用于动画回放 |
| `2301` / `2302` | `C2S_ItemList` / `S2C_ItemList` | 查询本人金币与堆叠物品 |

### 数据表归属（`sql/init.sql`）

- **`d_battle_record` / `d_battle_replay`** 保存玩家视角的摘要与按战斗共享的完整 Protobuf 回放。两表均有 `created_at` 时间索引，使用 `record`、`battle` 两个持久化号段。
- **`d_user`**（启服常驻）：新增 `species_id`、`combat_power -- @save`、`power_ver -- @save`。
- **`d_user_fighter`**（登录加载、下线释放、走单行 `autosave`）：保存体力与时间戳、裸 4 维属性、PVE 最高通关、待选计数与 `pick_opt_1..3` 平铺候选项。
- **`d_user_arsenal`**（登录按 UID 批量加载、领悟即 `INSERT`）：复合主键 `(user_id, entry_id)`，统一存武器（`1001..1999`）与技能（`2001..2999`）。
- **`game_cfg_db` 静态表**包括 `s_species`（团团的初始属性）、`s_level_exp`（1~30 级）、`s_weapon`（15 把武器）、`s_skill`（10 个技能）、`s_pve_stage`（10 关）、`s_item` 和 `s_reward`。[配置管理器](../architecture/CONFIG_DESIGN.md)按表加载，交给 [brawl_cfg.lua](../../scripts/config/brawl_cfg.lua) 校验和转换。新库与离线联调共用 [cfg_seed.sql](../../sql/cfg_seed.sql)，连库运行时以实际配置库为准。

## 5. 服务端实施顺序

1. 扩展创角流程，逐条自动提交 `d_user_fighter` 与初始武器 `1001`，并实现 `player_fighter.lua` / `player_arsenal.lua`。
2. 落地 `C2S_DevLogin` 与 `C2S_FighterInfo`（含体力懒计算与重登恢复）。
3. 实现纯函数战斗引擎 `brawl_engine.lua` 与升级三选一逻辑，接入 `C2S_PveChallenge` 和 `C2S_ChooseUpgrade`（严格校验 `ERROR_PENDING_PICK_FIRST`）。
4. 补齐 WebSocket 端到端回归测试与存盘回归测试。

## 战斗美术验收

- 远山和塔楼降低对比，朱柱框景，石台外圈保留菱纹，中心留给攻击与伤害数字。
- 金锤和弯镰沿用现有贴图与握点。检查蓄力、命中、收招时翅尖能遮住缠柄，起跳时接触影消退，落地时恢复。
- 正式页使用 DOM 血条，演示页使用 Canvas 血条。演示页在 850×480、667×375 下检查双方名称、血量、字幕与控制栏，性能信息默认收起。
