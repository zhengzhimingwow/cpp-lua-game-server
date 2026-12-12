# 《都市搞笑动物大乱斗》MVP 玩法策划与 M1 落地规范

**2026-12-12 · M1 + M2 服务端与 H5 试玩端全链路已完成并验证。** 本作是受《Q宠大乐斗》启发的轻社交、强随机、看戏式自动格斗联网手游，采用**统一 7 关节分层国潮猫猫骨骼 + 6 套都市猫换装皮肤**，升级采用**随机三选一盲盒（且强制先选完再打下一局）**。

相关落地文件：
- 客户端协议：[errors.proto](../proto/client/errors.proto) · [messages.proto](../proto/client/messages.proto) · [brawl.proto](../proto/client/brawl.proto)
- 数据库结构与迁移：[init.sql](../sql/init.sql) · [20261212_brawl_m1.sql](../sql/migrations/20261212_brawl_m1.sql) · [20261212_brawl_m2.sql](../sql/migrations/20261212_brawl_m2.sql) · [cfg_seed.sql](../sql/cfg_seed.sql)
- 服务端实现：[user_store.h](../src/db/user_store.h) · [lua_db.cpp](../src/script/lua_db.cpp) · [brawl_cfg.lua](../scripts/config/brawl_cfg.lua) · [player_fighter.lua](../scripts/gamesvr/player_fighter.lua) · [player_arsenal.lua](../scripts/gamesvr/player_arsenal.lua) · [brawl_engine.lua](../scripts/gamesvr/brawl_engine.lua) · [brawl.lua](../scripts/gamesvr/brawl.lua) · [pvp.lua](../scripts/gamesvr/pvp.lua) · [handler.lua](../scripts/gamesvr/handler.lua)
- H5 试玩端：[tools/web_client/](../tools/web_client/index.html)
- 自动化测试：[test_brawl.cpp](../tests/test_brawl.cpp) · [test_brawl.lua](../tests/test_brawl.lua) · [test_persistence.cpp](../tests/test_persistence.cpp)

## 1. 阶段排期（M1 → M2 → M3）

| 阶段 | 核心目标 | 必做功能 | 说明 |
| --- | --- | --- | --- |
| **M1（当前落地）** | 跑通单机体验与自动战斗闭环 | 角色 4 维属性、体力懒恢复、升级三选一盲盒、服务端全自动回合战斗引擎、PVE 都市街头踢馆（10 关） | 先做 PVE 踢馆，不依赖离线匹配池与战报存储，便于端到端联调并验证战斗手感与数值曲线 |
| **M2（下一步）** | 补齐异步 PvP 与复仇闭环 | 玩家防守快照、同等级对手推荐池（+ 机器人补位）、战报落库回放、一键复仇 | 复用 M1 战斗引擎与 `BattleReplay`，对接 [属性与战力计算设计](ATTRIBUTE_DESIGN.md) 的防守快照 |
| **M3（留存扩展）** | 拉长留存与社交裂变 | 定时淘汰赛（武林大会）、好友切磋/师徒、共享货币商店、图鉴收集 | 商店接入 [共享道具扣减和恢复](SHARED_ITEM_DESIGN.md) |

M1/M2 不引入帮派、实时 PvP、武器强化升星、魂珠心法等重度数值坑，守住“机制 > 数值、保留以弱胜强喜剧感”的核心体验。

## 2. 角色成长、属性与规则约束

- **都市猫皮肤（创角 6 选 1，共用同一套猫猫武打骨骼）**：`1` 摸鱼三花猫、`2` 暴躁大橘猫、`3` 社畜狸花猫、`4` 拆家奶牛猫、`5` 广场舞白猫、`6` 扛把子黑猫；初始裸属性略有偏科，创角即赠送新手武器 `1001`（卷起来的招聘传单）。
- **属性约定（万分比整数，适配 C++ 属性引擎）**：
  - 一级属性：`HP_MAX`、`STR`、`AGI`、`SPD`。
  - 二级属性：`ATK_BASE = 10 + STR * 2`，基础命中 `9000`，闪避 `500 + AGI * 40`（上限 `5500`），暴击 `500 + AGI * 30`（上限 `6500`），暴伤 `15000`，连击率 `500`（上限 `5000`），反击率 `500`（上限 `4500`）。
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

## 4. M1 协议与表结构对齐

### 客户端消息（`proto/client/`）

| 消息号 | 请求 / 响应 | 用途 |
| --- | --- | --- |
| `2001` / `2002` | `C2S_DevLogin` / `S2C_DevLogin` | 开发期免鉴权登录与自动创角（正式鉴权接入后替换） |
| `2101` / `2102` | `C2S_FighterInfo` / `S2C_FighterInfo` | 拉取角色档案、实时体力、武库、技能与待选三选一 |
| `2103` / `2104` | `C2S_PveChallenge` / `S2C_PveChallenge` | 挑战指定都市街头踢馆关卡，返回 `BattleReplay`、奖励与最新档案 |
| `2105` / `2106` | `C2S_ChooseUpgrade` / `S2C_ChooseUpgrade` | 确认升级三选一领悟，重算属性并返回下一组候选（如有） |
| `2201` / `2202` | `C2S_PvpTargetList` / `S2C_PvpTargetList` | 拉取/刷新同等级段异步 PvP 对手（6 人，含机器人补位，刷新冷却 10s） |
| `2203` / `2204` | `C2S_PvpChallenge` / `S2C_PvpChallenge` | 发起异步 PvP 挑战（-10 体力，单目标每日限 3 次）或一键复仇（-5 体力，胜额外 +15 EXP） |
| `2205` / `2206` | `C2S_BattleRecordList` / `S2C_BattleRecordList` | 拉取最近 30 条攻守战报摘要与待复仇红点数量 |
| `2207` / `2208` | `C2S_GetBattleReplay` / `S2C_GetBattleReplay` | 按 `replay_id` 从 `d_battle_replay` 拉取完整战报用于动画回放 |

### 数据表归属（`sql/init.sql`）

- **`d_user`**（启服常驻）：新增 `species_id`、`combat_power -- @save`、`power_ver -- @save`。
- **`d_user_fighter`**（登录加载、下线释放、走单行 `autosave`）：保存体力与时间戳、裸 4 维属性、PVE 最高通关、待选计数与 `pick_opt_1..3` 平铺候选项。
- **`d_user_arsenal`**（登录按 UID 批量加载、领悟即 `INSERT`）：复合主键 `(user_id, entry_id)`，统一存武器（`1001..1999`）与技能（`2001..2999`）。
- **`game_cfg_db` 静态表**：`s_species`（6 种动物）、`s_level_exp`（1~30 级）、`s_weapon`（15 把都市搞笑武器）、`s_skill`（10 个动物技能）、`s_pve_stage`（10 关街头霸主），种子数据见 [cfg_seed.sql](../sql/cfg_seed.sql)，Lua 镜像见 [brawl_cfg.lua](../scripts/config/brawl_cfg.lua)。

## 5. 服务端实施顺序

1. 扩展创角流程，逐条自动提交 `d_user_fighter` 与初始武器 `1001`，并实现 `player_fighter.lua` / `player_arsenal.lua`。
2. 落地 `C2S_DevLogin` 与 `C2S_FighterInfo`（含体力懒计算与重登恢复）。
3. 实现纯函数战斗引擎 `brawl_engine.lua` 与升级三选一逻辑，接入 `C2S_PveChallenge` 和 `C2S_ChooseUpgrade`（严格校验 `ERROR_PENDING_PICK_FIRST`）。
4. 补齐 WebSocket 端到端回归测试与存盘回归测试。
