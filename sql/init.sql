-- ============================================================================
-- 游戏服务端 MySQL 初始化脚本
-- 开发期直接修改这里的定义。已有开发库直接增删对应表、字段或索引。
-- CREATE TABLE IF NOT EXISTS 只创建缺失的表，重复执行不会修改现有表。
-- 强制规范：
--   1. 动态业务库 (game_svr_db)：表名统一以 d_ 开头
--   2. 静态配置库 (game_cfg_db)：表名统一以 s_ 开头（后续按需添加）
--   3. 所有表字段严格限制只使用 VARCHAR / INT / BIGINT，禁止使用其他类型
--      （所有时间字段统一用 BIGINT 存储 Unix 时间戳）
--   4. CMake 按建表语句生成 C++ 行结构。列尾的 @save 标明允许自动存盘的字段。
--   5. 列默认值只允许数值 DEFAULT 0，也可以省略。业务初值由创建记录的代码显式提供。
-- ============================================================================

-- Docker 初始化可能以 latin1 连接，先声明本文件的编码。
SET NAMES utf8mb4;

CREATE DATABASE IF NOT EXISTS `game_svr_db`
    DEFAULT CHARACTER SET utf8mb4
    DEFAULT COLLATE utf8mb4_0900_ai_ci;

CREATE DATABASE IF NOT EXISTS `game_cfg_db`
    DEFAULT CHARACTER SET utf8mb4
    DEFAULT COLLATE utf8mb4_0900_ai_ci;

USE `game_svr_db`;

-- 1. 区服分段持久化号段发号表
--    64位 BIGINT ID 规则：server_id * 10^12 + local_seq（同一 biz_type 内唯一）
--    对 InnoDB 聚簇索引 B+ 树顺序写友好，且天然支持合服无主键冲突
CREATE TABLE IF NOT EXISTS `d_id_alloc` (
    `server_id`   INT         NOT NULL COMMENT '逻辑区服ID',
    `biz_type`    VARCHAR(32) NOT NULL COMMENT '业务类型: user / item / mail / tx 等',
    `max_seq`     BIGINT      NOT NULL DEFAULT 0 COMMENT '当前已分配的最大序号',
    `step`        INT         NOT NULL DEFAULT 0 COMMENT '每次向内存预分配的号段步长',
    `updated_at`  BIGINT      NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(秒)',
    PRIMARY KEY (`server_id`, `biz_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='区服分段持久化号段发号表';

-- 2. 玩家基础表，启服后常驻内存
CREATE TABLE IF NOT EXISTS `d_user` (
    `user_id`          BIGINT        NOT NULL COMMENT '全局唯一玩家ID (由 d_id_alloc 结合 server_id 生成)',
    `server_id`        INT           NOT NULL COMMENT '所属逻辑区服ID',
    `account`          VARCHAR(64)   NOT NULL COMMENT '账号标识',
    `name`             VARCHAR(64)   NOT NULL COMMENT '角色名', -- @save
    `species_id`       INT           NOT NULL DEFAULT 0 COMMENT '角色形象ID',
    `level`            INT           NOT NULL DEFAULT 0 COMMENT '等级', -- @save
    `exp`              BIGINT        NOT NULL DEFAULT 0 COMMENT '经验值', -- @save
    `combat_power`     BIGINT        NOT NULL DEFAULT 0 COMMENT '展示战力', -- @save
    `power_ver`        INT           NOT NULL DEFAULT 0 COMMENT '战力计算版本(0=待校准)', -- @save
    `create_time`      BIGINT        NOT NULL DEFAULT 0 COMMENT '创角时间戳(UTC秒)',
    `last_login_time`  BIGINT        NOT NULL DEFAULT 0 COMMENT '最近登录时间戳(UTC秒)',
    `last_logout_time` BIGINT        NOT NULL DEFAULT 0 COMMENT '最近登出时间戳(UTC秒)',
    `updated_at`       BIGINT        NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(UTC秒)',
    PRIMARY KEY (`user_id`),
    UNIQUE KEY `uk_server_account` (`server_id`, `account`),
    KEY `idx_server_name` (`server_id`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家表';

-- 3. 玩家大乐斗养成档案，登录时加载，下线存盘确认后释放。
CREATE TABLE IF NOT EXISTS `d_user_fighter` (
    `user_id`            BIGINT NOT NULL COMMENT '与 d_user 共用玩家ID',
    `stamina`            INT    NOT NULL DEFAULT 0 COMMENT '上次结算时的体力值', -- @save
    `stamina_updated_at` BIGINT NOT NULL DEFAULT 0 COMMENT '上次体力结算时间戳(UTC秒)', -- @save
    `base_hp_max`        INT    NOT NULL DEFAULT 0 COMMENT '裸生命上限', -- @save
    `base_str`           INT    NOT NULL DEFAULT 0 COMMENT '裸力量', -- @save
    `base_agi`           INT    NOT NULL DEFAULT 0 COMMENT '裸敏捷', -- @save
    `base_spd`           INT    NOT NULL DEFAULT 0 COMMENT '裸速度', -- @save
    `pve_max_cleared`    INT    NOT NULL DEFAULT 0 COMMENT 'PVE已通关最高关卡ID', -- @save
    `pending_pick_cnt`   INT    NOT NULL DEFAULT 0 COMMENT '剩余待领悟次数(含当前三选一)', -- @save
    `pick_opt_1`         INT    NOT NULL DEFAULT 0 COMMENT '三选一候选项1(0=空)', -- @save
    `pick_opt_2`         INT    NOT NULL DEFAULT 0 COMMENT '三选一候选项2(0=空)', -- @save
    `pick_opt_3`         INT    NOT NULL DEFAULT 0 COMMENT '三选一候选项3(0=空)', -- @save
    `updated_at`         BIGINT NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(UTC秒)',
    PRIMARY KEY (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家大乐斗养成档案';

-- 4. 玩家永久武器库与技能库（新增领悟直接 INSERT，不走延迟快照更新）
CREATE TABLE IF NOT EXISTS `d_user_arsenal` (
    `user_id`     BIGINT NOT NULL COMMENT '玩家ID(分片键)',
    `entry_id`    INT    NOT NULL COMMENT '条目ID(1001~1999武器, 2001~2999技能)',
    `entry_type`  INT    NOT NULL DEFAULT 0 COMMENT '类型: 1=武器 2=技能',
    `obtained_at` BIGINT NOT NULL DEFAULT 0 COMMENT '领悟时间戳(UTC秒)',
    PRIMARY KEY (`user_id`, `entry_id`),
    KEY `idx_user_type` (`user_id`, `entry_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家永久武器库与技能库';

-- 5. 玩家异步 PvP 防守快照（启服分页常驻内存，角色属性/武库变更时 UPSERT）
CREATE TABLE IF NOT EXISTS `d_defense_snapshot` (
    `user_id`      BIGINT       NOT NULL COMMENT '玩家ID',
    `server_id`    INT          NOT NULL COMMENT '所属逻辑区服ID',
    `name`         VARCHAR(64)  NOT NULL COMMENT '角色名',
    `species_id`   INT          NOT NULL DEFAULT 0 COMMENT '角色形象ID',
    `level`        INT          NOT NULL DEFAULT 0 COMMENT '等级',
    `combat_power` BIGINT       NOT NULL DEFAULT 0 COMMENT '展示战力',
    `base_hp_max`  INT          NOT NULL DEFAULT 0 COMMENT '裸生命上限',
    `base_str`     INT          NOT NULL DEFAULT 0 COMMENT '裸力量',
    `base_agi`     INT          NOT NULL DEFAULT 0 COMMENT '裸敏捷',
    `base_spd`     INT          NOT NULL DEFAULT 0 COMMENT '裸速度',
    `weapon_csv`   VARCHAR(256) NOT NULL COMMENT '逗号分隔的武器ID列表',
    `skill_csv`    VARCHAR(256) NOT NULL COMMENT '逗号分隔的技能ID列表',
    `snapshot_ver` INT          NOT NULL DEFAULT 0 COMMENT '快照版本号',
    `updated_at`   BIGINT       NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(UTC秒)',
    PRIMARY KEY (`user_id`),
    KEY `idx_server_level` (`server_id`, `level`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='异步PvP防守快照表';

-- 6. PVE 与异步 PvP 战报摘要表（每人按需拉取最近 30 条）
CREATE TABLE IF NOT EXISTS `d_battle_record` (
    `record_id`           BIGINT       NOT NULL COMMENT '战报记录ID',
    `owner_uid`           BIGINT       NOT NULL COMMENT '该条记录所属玩家ID(分片键)',
    `replay_id`           BIGINT       NOT NULL DEFAULT 0 COMMENT '关联完整战报ID',
    `battle_type`         INT          NOT NULL DEFAULT 0 COMMENT '1=PVE 2=异步PvP 3=复仇',
    `is_attacker`         INT          NOT NULL DEFAULT 0 COMMENT '1=攻方 0=守方',
    `opponent_uid`        BIGINT       NOT NULL DEFAULT 0 COMMENT '对手UID(关主或机器人为0)',
    `opponent_name`       VARCHAR(64)  NOT NULL COMMENT '对手名',
    `opponent_species_id` INT          NOT NULL DEFAULT 0 COMMENT '对手皮肤ID',
    `opponent_level`      INT          NOT NULL DEFAULT 0 COMMENT '对手等级',
    `opponent_power`      BIGINT       NOT NULL DEFAULT 0 COMMENT '对手战力',
    `is_win`              INT          NOT NULL DEFAULT 0 COMMENT '1=胜 0=负',
    `can_revenge`         INT          NOT NULL DEFAULT 0 COMMENT '1=可复仇 0=不可',
    `revenge_expire_at`   BIGINT       NOT NULL DEFAULT 0 COMMENT '复仇截止时间戳(UTC秒)',
    `created_at`          BIGINT       NOT NULL DEFAULT 0 COMMENT '战斗发生时间戳(UTC秒)',
    `summary_text`        VARCHAR(160) NOT NULL COMMENT '搞笑战报摘要文案',
    PRIMARY KEY (`record_id`),
    KEY `idx_owner_time` (`owner_uid`, `created_at`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='PVE与异步PvP战报摘要表';

-- 7. PVE 与异步 PvP 完整战报回放表（按 replay_id 按需拉取，存 Protobuf Hex 编码）
CREATE TABLE IF NOT EXISTS `d_battle_replay` (
    `replay_id`   BIGINT         NOT NULL COMMENT '唯一战报ID',
    `created_at`  BIGINT         NOT NULL DEFAULT 0 COMMENT '生成时间戳(UTC秒)',
    `payload_hex` VARCHAR(14000) NOT NULL COMMENT 'BattleReplay Protobuf 二进制 Hex 编码',
    PRIMARY KEY (`replay_id`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='完整战报回放表';

-- 8. 金币和其他可堆叠物品按需建行，缺行表示数量为零。
CREATE TABLE IF NOT EXISTS `d_user_item` (
    `user_id`    BIGINT NOT NULL,
    `item_id`    INT    NOT NULL,
    `quantity`   BIGINT NOT NULL DEFAULT 0, -- @save
    `updated_at` BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`user_id`, `item_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家堆叠物品';

-- 9. 每个角色按玩法和对象复用同一行，新周期首次使用覆盖旧值。
CREATE TABLE IF NOT EXISTS `d_user_counter` (
    `user_id`    BIGINT NOT NULL,
    `counter_id` INT    NOT NULL,
    `scope_id`   BIGINT NOT NULL COMMENT '0=角色共享，其他为关卡、对手或奖池ID',
    `period_id`  BIGINT NOT NULL DEFAULT 0, -- @save
    `reset_at`   BIGINT NOT NULL DEFAULT 0, -- @save
    `free_used`  INT    NOT NULL DEFAULT 0, -- @save
    `paid_used`  INT    NOT NULL DEFAULT 0, -- @save
    `updated_at` BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`user_id`, `counter_id`, `scope_id`),
    KEY `idx_user_reset` (`user_id`, `reset_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家周期玩法次数';

-- 10. 玩家行为进度。每个规则一行，生命周期与角色一致。
CREATE TABLE IF NOT EXISTS `d_user_behavior` (
    `user_id`   BIGINT NOT NULL,
    `rule_id`   INT    NOT NULL,
    `period_id` BIGINT NOT NULL DEFAULT 0, -- @save
    `reset_at`  BIGINT NOT NULL DEFAULT 0, -- @save
    `progress`  BIGINT NOT NULL DEFAULT 0, -- @save
    `updated_at` BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`user_id`, `rule_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家行为计数';

-- 11. 单服历史最高分榜单记录（战力/等级/踢馆，严格破纪录才更新，不走延迟快照）
CREATE TABLE IF NOT EXISTS `d_rank_entry` (
    `server_id`  INT    NOT NULL COMMENT '所属逻辑区服ID',
    `score_type` INT    NOT NULL COMMENT '成绩类型: 1=历史最高战力 2=历史最高等级 3=历史最高通关',
    `user_id`    BIGINT NOT NULL COMMENT '玩家ID',
    `score`      BIGINT NOT NULL DEFAULT 0 COMMENT '历史最高分',
    `reached_at` BIGINT NOT NULL DEFAULT 0 COMMENT '首次达成该分数时间戳(秒)',
    `reach_seq`  BIGINT NOT NULL DEFAULT 0 COMMENT '本服本成绩类型单调顺序号',
    PRIMARY KEY (`server_id`, `score_type`, `user_id`),
    KEY `idx_server_type_rank` (`server_id`, `score_type`, `score`, `reached_at`, `reach_seq`, `user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单服历史最高分榜单记录';

-- 12. 单服乐斗周榜有效首胜记录（每个对手每天只计首胜，重启按本期聚合）
CREATE TABLE IF NOT EXISTS `d_rank_pvp_win` (
    `server_id`  INT    NOT NULL COMMENT '所属逻辑区服ID',
    `board_id`   INT    NOT NULL COMMENT '榜单ID',
    `period_id`  BIGINT NOT NULL COMMENT '期号',
    `user_id`    BIGINT NOT NULL COMMENT '攻方玩家ID',
    `day_key`    INT    NOT NULL COMMENT '本地日期YYYYMMDD',
    `target_uid` BIGINT NOT NULL COMMENT '守方真人玩家ID',
    `reached_at` BIGINT NOT NULL DEFAULT 0 COMMENT '首胜达成时间戳(秒)',
    `reach_seq`  BIGINT NOT NULL DEFAULT 0 COMMENT '本服本榜本期单调顺序号',
    PRIMARY KEY (`server_id`, `board_id`, `period_id`, `user_id`, `day_key`, `target_uid`),
    KEY `idx_board_period` (`server_id`, `board_id`, `period_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单服乐斗周榜有效首胜记录';

-- 13. 单服排行榜结算获奖名单快照（前 100 名单条批量写入，奖励同步经 d_mail 邮件发放）
CREATE TABLE IF NOT EXISTS `d_rank_reward` (
    `server_id`  INT    NOT NULL COMMENT '所属逻辑区服ID',
    `board_id`   INT    NOT NULL COMMENT '榜单ID',
    `period_id`  BIGINT NOT NULL COMMENT '期号',
    `user_id`    BIGINT NOT NULL COMMENT '获奖玩家ID',
    `rank_no`    INT    NOT NULL DEFAULT 0 COMMENT '最终名次(1~100)',
    `score`      BIGINT NOT NULL DEFAULT 0 COMMENT '结算分数',
    `reached_at` BIGINT NOT NULL DEFAULT 0 COMMENT '达成时间戳(秒)',
    `reach_seq`  BIGINT NOT NULL DEFAULT 0 COMMENT '达成顺序号',
    `gold`       BIGINT NOT NULL DEFAULT 0 COMMENT '奖励金币数',
    PRIMARY KEY (`server_id`, `board_id`, `period_id`, `user_id`),
    UNIQUE KEY `uk_board_period_rank` (`server_id`, `board_id`, `period_id`, `rank_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单服排行榜结算获奖名单快照';

-- 14. 玩家任务与成就领奖记录（按需建行，周期任务跨期覆盖，永久成就终身仅领一次）
CREATE TABLE IF NOT EXISTS `d_user_quest` (
    `user_id`    BIGINT NOT NULL COMMENT '玩家ID(分片键)',
    `quest_id`   INT    NOT NULL COMMENT '任务/成就ID',
    `period_id`  BIGINT NOT NULL DEFAULT 0 COMMENT '已领取期号(0=永久成就)', -- @save
    `reset_at`   BIGINT NOT NULL DEFAULT 0 COMMENT '该期失效时间戳(0=永久)', -- @save
    `claimed_at` BIGINT NOT NULL DEFAULT 0 COMMENT '领取时间戳(秒)', -- @save
    `updated_at` BIGINT NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(秒)',
    PRIMARY KEY (`user_id`, `quest_id`),
    KEY `idx_user_reset` (`user_id`, `reset_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家任务与成就领奖记录';

-- 15. 正式账号凭证与会话令牌表（按账号全局唯一，仅存加盐哈希与令牌摘要，不走延迟快照）
CREATE TABLE IF NOT EXISTS `d_account` (
    `account`         VARCHAR(64) NOT NULL COMMENT '登录账号名(3~32位字母数字下划线)',
    `password_salt`   VARCHAR(32) NOT NULL COMMENT '16字节CSPRNG盐值Hex',
    `password_hash`   VARCHAR(64) NOT NULL COMMENT 'PBKDF2-HMAC-SHA256派生哈希Hex',
    `token_hash`      VARCHAR(64) NOT NULL COMMENT '当前有效会话令牌SHA-256 Hex(空=已失效)',
    `token_expire_at` BIGINT      NOT NULL DEFAULT 0 COMMENT '会话令牌过期时间戳(秒)',
    `status`          INT         NOT NULL DEFAULT 0 COMMENT '账号状态: 0=正常 1=封禁',
    `last_login_at`   BIGINT      NOT NULL DEFAULT 0 COMMENT '最近登录时间戳(秒)',
    `created_at`      BIGINT      NOT NULL DEFAULT 0 COMMENT '注册时间戳(秒)',
    `updated_at`      BIGINT      NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(秒)',
    PRIMARY KEY (`account`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='正式账号凭证与会话令牌表';

-- 16. 玩家邮件表（排行榜发奖、系统补偿与离线兜底统一入口；按 user_id+source_key 幂等防重发）
CREATE TABLE IF NOT EXISTS `d_mail` (
    `mail_id`         BIGINT       NOT NULL COMMENT '全局唯一邮件ID(发号器 mail 业务段)',
    `user_id`         BIGINT       NOT NULL COMMENT '收件玩家ID(分片键)',
    `mail_type`       INT          NOT NULL DEFAULT 0 COMMENT '邮件类型: 1=系统 2=排行榜奖励',
    `title`           VARCHAR(64)  NOT NULL COMMENT '邮件标题',
    `content`         VARCHAR(512) NOT NULL COMMENT '邮件正文',
    `attachments_csv` VARCHAR(256) NOT NULL COMMENT '附件列表 item_id:qty,item_id:qty(空串无附件)',
    `source_key`      VARCHAR(96)  NOT NULL COMMENT '幂等来源键(无去重需求填 mail:<mail_id>)',
    `is_read`         INT          NOT NULL DEFAULT 0 COMMENT '是否已读: 0=未读 1=已读',
    `claimed_at`      BIGINT       NOT NULL DEFAULT 0 COMMENT '附件领取时间戳(0=未领)',
    `created_at`      BIGINT       NOT NULL DEFAULT 0 COMMENT '发送时间戳(秒)',
    `expire_at`       BIGINT       NOT NULL DEFAULT 0 COMMENT '过期时间戳(秒，默认30天)',
    PRIMARY KEY (`mail_id`),
    UNIQUE KEY `uk_user_source` (`user_id`, `source_key`),
    KEY `idx_user_expire` (`user_id`, `expire_at`, `mail_id`),
    KEY `idx_expire` (`expire_at`, `mail_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家邮件表';

-- ============================================================================
-- 静态配置库表结构 (game_cfg_db)
-- ============================================================================
USE `game_cfg_db`;

CREATE TABLE IF NOT EXISTS `s_species` (
    `species_id` INT          NOT NULL COMMENT '物种ID',
    `name`       VARCHAR(32)  NOT NULL COMMENT '物种名称',
    `slogan`     VARCHAR(128) NOT NULL COMMENT '角色口头禅与简介',
    `init_hp`    INT          NOT NULL DEFAULT 0 COMMENT '创角初始HP',
    `init_str`   INT          NOT NULL DEFAULT 0 COMMENT '创角初始力量',
    `init_agi`   INT          NOT NULL DEFAULT 0 COMMENT '创角初始敏捷',
    `init_spd`   INT          NOT NULL DEFAULT 0 COMMENT '创角初始速度',
    PRIMARY KEY (`species_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='都市动物物种配置表';

CREATE TABLE IF NOT EXISTS `s_level_exp` (
    `level`       INT    NOT NULL COMMENT '当前等级',
    `need_exp`    BIGINT NOT NULL DEFAULT 0 COMMENT '升至下一级所需经验(满级填0)',
    `hp_gain`     INT    NOT NULL DEFAULT 0 COMMENT '升到本级固定增加HP',
    `stat_points` INT    NOT NULL DEFAULT 0 COMMENT '升到本级随机分配给力敏速的总点数',
    `pick_count`  INT    NOT NULL DEFAULT 0 COMMENT '升到本级触发三选一盲盒次数',
    PRIMARY KEY (`level`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='等级成长配置表';

CREATE TABLE IF NOT EXISTS `s_weapon` (
    `weapon_id`      INT          NOT NULL COMMENT '武器ID(1001~1999)',
    `name`           VARCHAR(32)  NOT NULL COMMENT '武器名',
    `category`       INT          NOT NULL DEFAULT 0 COMMENT '1=重型 2=中型 3=小型 4=投掷',
    `base_dmg`       INT          NOT NULL DEFAULT 0 COMMENT '基础伤害',
    `attr_scale_bp`  INT          NOT NULL DEFAULT 0 COMMENT '主属性缩放万分比',
    `hit_mod_bp`     INT          NOT NULL DEFAULT 0 COMMENT '命中修正万分比',
    `max_uses`       INT          NOT NULL DEFAULT 0 COMMENT '单场使用上限(0=不限)',
    `effect_type`    INT          NOT NULL DEFAULT 0 COMMENT '特效类型枚举',
    `effect_prob_bp` INT          NOT NULL DEFAULT 0 COMMENT '特效触发概率万分比',
    `effect_val`     INT          NOT NULL DEFAULT 0 COMMENT '特效主参数',
    `effect_val2`    INT          NOT NULL DEFAULT 0 COMMENT '特效副参数',
    `drop_weight`    INT          NOT NULL DEFAULT 0 COMMENT '升级盲盒抽取权重(0=仅初始赠送)',
    `flavor_text`    VARCHAR(128) NOT NULL COMMENT '搞笑战报文案模板',
    PRIMARY KEY (`weapon_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='武器配置表';

CREATE TABLE IF NOT EXISTS `s_skill` (
    `skill_id`        INT          NOT NULL COMMENT '技能ID(2001~2999)',
    `name`            VARCHAR(32)  NOT NULL COMMENT '技能名',
    `skill_type`      INT          NOT NULL DEFAULT 0 COMMENT '1=主动技能 2=战中触发被动 3=常驻属性被动',
    `cooldown`        INT          NOT NULL DEFAULT 0 COMMENT '主动技冷却回合',
    `max_triggers`    INT          NOT NULL DEFAULT 0 COMMENT '单场触发上限(0=不限)',
    `trigger_prob_bp` INT          NOT NULL DEFAULT 0 COMMENT '触发或释放概率万分比',
    `effect_type`     INT          NOT NULL DEFAULT 0 COMMENT '技能机制枚举',
    `param1`          INT          NOT NULL DEFAULT 0 COMMENT '参数1',
    `param2`          INT          NOT NULL DEFAULT 0 COMMENT '参数2',
    `drop_weight`     INT          NOT NULL DEFAULT 0 COMMENT '升级盲盒抽取权重',
    `flavor_text`     VARCHAR(128) NOT NULL COMMENT '技能描述与播报文案',
    PRIMARY KEY (`skill_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='技能配置表';

CREATE TABLE IF NOT EXISTS `s_pve_stage` (
    `stage_id`        INT          NOT NULL COMMENT '关卡ID(1~10)',
    `boss_name`       VARCHAR(32)  NOT NULL COMMENT '街头霸主名称',
    `boss_species_id` INT          NOT NULL DEFAULT 0 COMMENT 'Boss角色形象ID',
    `boss_level`      INT          NOT NULL DEFAULT 0 COMMENT 'Boss展示等级',
    `boss_hp`         INT          NOT NULL DEFAULT 0 COMMENT 'Boss血量',
    `boss_str`        INT          NOT NULL DEFAULT 0 COMMENT 'Boss力量',
    `boss_agi`        INT          NOT NULL DEFAULT 0 COMMENT 'Boss敏捷',
    `boss_spd`        INT          NOT NULL DEFAULT 0 COMMENT 'Boss速度',
    `weapon_csv`      VARCHAR(128) NOT NULL COMMENT '逗号分隔的武器ID列表',
    `skill_csv`       VARCHAR(128) NOT NULL COMMENT '逗号分隔的技能ID列表',
    `win_exp`         INT          NOT NULL DEFAULT 0 COMMENT '胜利基础经验',
    `first_clear_exp` INT          NOT NULL DEFAULT 0 COMMENT '首通额外经验',
    `lose_exp`        INT          NOT NULL DEFAULT 0 COMMENT '战败安慰经验',
    PRIMARY KEY (`stage_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='PVE都市街头踢馆配置表';

CREATE TABLE IF NOT EXISTS `s_item` (
    `item_id`   INT         NOT NULL COMMENT '物品编号，1=金币',
    `code`      VARCHAR(48) NOT NULL COMMENT 'Lua 枚举名',
    `name`      VARCHAR(32) NOT NULL,
    `max_count` BIGINT      NOT NULL DEFAULT 0 COMMENT '单个角色持有上限',
    `show_zero` INT         NOT NULL DEFAULT 0 COMMENT '数量为零时仍展示',
    PRIMARY KEY (`item_id`),
    UNIQUE KEY `uk_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='物品定义';

CREATE TABLE IF NOT EXISTS `s_counter` (
    `counter_id` INT         NOT NULL,
    `code`       VARCHAR(48) NOT NULL COMMENT 'Lua 枚举名',
    `name`       VARCHAR(32) NOT NULL,
    `scoped`     INT         NOT NULL DEFAULT 0 COMMENT '0=角色共享，1=每个对象独立',
    `reset_type` INT         NOT NULL DEFAULT 0 COMMENT '1=每日，2=每周，3=每期',
    `reset_sec`  INT         NOT NULL DEFAULT 0 COMMENT '当地零点起的秒数',
    `weekday`    INT         NOT NULL DEFAULT 0 COMMENT '每周重置日，1=周一，7=周日',
    `free_limit` INT         NOT NULL DEFAULT 0 COMMENT '每周期免费次数',
    `paid_limit` INT         NOT NULL DEFAULT 0 COMMENT '每周期付费次数',
    `cost_item`  INT         NOT NULL DEFAULT 0 COMMENT '付费消耗物品ID',
    `cost_qty`   BIGINT      NOT NULL DEFAULT 0 COMMENT '每次消耗数量',
    PRIMARY KEY (`counter_id`),
    UNIQUE KEY `uk_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩法次数配置';

CREATE TABLE IF NOT EXISTS `s_counter_period` (
    `counter_id` INT    NOT NULL,
    `period_id`  BIGINT NOT NULL COMMENT '玩法内不复用的期号',
    `start_at`   BIGINT NOT NULL COMMENT '开始时间戳，包含',
    `end_at`     BIGINT NOT NULL COMMENT '结束时间戳，不包含',
    PRIMARY KEY (`counter_id`, `period_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩法次数期次安排';

CREATE TABLE IF NOT EXISTS `s_reward` (
    `reward_id` INT    NOT NULL,
    `item_id`   INT    NOT NULL,
    `quantity`  BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`reward_id`, `item_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='固定奖励包明细';

CREATE TABLE IF NOT EXISTS `s_behavior_type` (
    `type_id` INT          NOT NULL,
    `code`    VARCHAR(48)  NOT NULL COMMENT 'Lua 枚举名',
    `fields`  VARCHAR(256) NOT NULL COMMENT '字段名和类型，逗号分隔',
    PRIMARY KEY (`type_id`),
    UNIQUE KEY `uk_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家行为类型';

CREATE TABLE IF NOT EXISTS `s_behavior_rule` (
    `rule_id`     INT          NOT NULL,
    `name`        VARCHAR(64)  NOT NULL,
    `type_id`     INT          NOT NULL,
    `mode`        VARCHAR(8)   NOT NULL COMMENT 'count, sum, max',
    `value_field` VARCHAR(32)  NOT NULL COMMENT 'count 留空',
    `filters`     VARCHAR(256) NOT NULL COMMENT '逗号分隔的条件，全部匹配',
    `target`      BIGINT       NOT NULL DEFAULT 0 COMMENT '达标值，0 仅统计',
    `reset_type`  INT          NOT NULL DEFAULT 0 COMMENT '0=永久，1=每日，2=每周，3=每期',
    `reset_sec`   INT          NOT NULL DEFAULT 0,
    `weekday`     INT          NOT NULL DEFAULT 0,
    `schedule_id` INT          NOT NULL DEFAULT 0,
    `enabled`     INT          NOT NULL DEFAULT 0,
    PRIMARY KEY (`rule_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='行为计数规则';

CREATE TABLE IF NOT EXISTS `s_behavior_period` (
    `schedule_id` INT    NOT NULL,
    `period_id`   BIGINT NOT NULL,
    `start_at`    BIGINT NOT NULL,
    `end_at`      BIGINT NOT NULL,
    PRIMARY KEY (`schedule_id`, `period_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='行为计数活动排期';

CREATE TABLE IF NOT EXISTS `s_server_config` (
    `server_id` INT    NOT NULL COMMENT '逻辑区服ID(0=默认开服时间)',
    `open_at`   BIGINT NOT NULL DEFAULT 0 COMMENT '开服时间戳(秒)',
    PRIMARY KEY (`server_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='逻辑区服基础配置';

CREATE TABLE IF NOT EXISTS `s_rank_board` (
    `board_id`       INT         NOT NULL COMMENT '榜单ID(1=战力 2=等级 3=踢馆 4=乐斗周榜)',
    `code`           VARCHAR(48) NOT NULL COMMENT 'Lua 枚举名',
    `name`           VARCHAR(32) NOT NULL COMMENT '榜单显示名',
    `score_type`     INT         NOT NULL DEFAULT 0 COMMENT '1=历史最高战力 2=历史最高等级 3=历史最高通关 4=乐斗周榜有效胜场',
    `min_score`      BIGINT      NOT NULL DEFAULT 0 COMMENT '上榜与获奖门槛',
    `schedule_type`  INT         NOT NULL DEFAULT 0 COMMENT '1=固定活动期 2=每周一零点循环',
    `reward_tier_id` INT         NOT NULL DEFAULT 0 COMMENT '默认奖励档位方案ID',
    `top_n`          INT         NOT NULL DEFAULT 0 COMMENT '发奖前N名(默认100)',
    `enabled`        INT         NOT NULL DEFAULT 0 COMMENT '1=启用 0=停用',
    PRIMARY KEY (`board_id`),
    UNIQUE KEY `uk_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单服排行榜定义';

CREATE TABLE IF NOT EXISTS `s_rank_period` (
    `board_id`       INT    NOT NULL COMMENT '榜单ID',
    `period_id`      BIGINT NOT NULL COMMENT '期号(开启后不得改号或复用)',
    `start_day`      INT    NOT NULL DEFAULT 0 COMMENT '相对开服第N天开始(1=开服当天;0=绝对时间)',
    `end_day`        INT    NOT NULL DEFAULT 0 COMMENT '相对开服第N天结束(含当天;0=绝对时间)',
    `start_at`       BIGINT NOT NULL DEFAULT 0 COMMENT '绝对开始时间戳(秒,含)',
    `end_at`         BIGINT NOT NULL DEFAULT 0 COMMENT '绝对结束时间戳(秒,不含)',
    `min_score`      BIGINT NOT NULL DEFAULT 0 COMMENT '本期门槛(0=沿用榜单默认)',
    `reward_tier_id` INT    NOT NULL DEFAULT 0 COMMENT '本期奖励档方案(0=沿用榜单默认)',
    PRIMARY KEY (`board_id`, `period_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单服排行榜固定期次配置';

CREATE TABLE IF NOT EXISTS `s_rank_reward_tier` (
    `tier_id`   INT    NOT NULL COMMENT '奖励方案ID(1=开服单榜 2=每周胜场榜)',
    `rank_from` INT    NOT NULL COMMENT '起始名次(含)',
    `rank_to`   INT    NOT NULL COMMENT '截止名次(含)',
    `gold`      BIGINT NOT NULL DEFAULT 0 COMMENT '奖励金币数量',
    PRIMARY KEY (`tier_id`, `rank_from`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单服排行榜奖励档位配置';

CREATE TABLE IF NOT EXISTS `s_quest` (
    `quest_id`      INT          NOT NULL COMMENT '任务/成就ID(1001~每日 2001~每周 3001~成就 4001~主线)',
    `category`      INT          NOT NULL DEFAULT 0 COMMENT '分类: 1=每日任务 2=每周任务 3=成长成就 4=主线任务',
    `sort_order`    INT          NOT NULL DEFAULT 0 COMMENT '同分类内排序权重',
    `prev_quest_id` INT          NOT NULL DEFAULT 0 COMMENT '前置任务ID(0=无前置，用于主线线性解锁)',
    `title`         VARCHAR(48)  NOT NULL COMMENT '任务标题',
    `desc_text`     VARCHAR(128) NOT NULL COMMENT '任务描述文案',
    `rule_id`       INT          NOT NULL DEFAULT 0 COMMENT '关联 s_behavior_rule.rule_id',
    `target`        BIGINT       NOT NULL DEFAULT 0 COMMENT '领奖所需目标进度(>0)',
    `reward_id`     INT          NOT NULL DEFAULT 0 COMMENT '关联 s_reward.reward_id',
    `jump_type`     VARCHAR(24)  NOT NULL COMMENT '快捷跳转目标(pve/pvp/arsenal/bag/upgrade/stats,空表示无)',
    `enabled`       INT          NOT NULL DEFAULT 0 COMMENT '1=启用 0=停用',
    PRIMARY KEY (`quest_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='主线任务、每日任务、每周任务与成长成就配置表';

USE `game_svr_db`;

-- ============================================================================
-- 4. 游戏进程专用低权限账号（禁止游戏进程使用 root）
--    只允许对业务库增删改查、对配置库只读；没有 DROP / ALTER / CREATE 等权限
--    注意：此处为本地开发密码，生产环境必须改为独立强密码，并通过配置文件下发
-- ============================================================================
CREATE USER IF NOT EXISTS 'game_svr'@'localhost' IDENTIFIED BY 'game_svr_dev_pwd';
CREATE USER IF NOT EXISTS 'game_svr'@'127.0.0.1' IDENTIFIED BY 'game_svr_dev_pwd';

GRANT SELECT, INSERT, UPDATE, DELETE ON `game_svr_db`.* TO 'game_svr'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON `game_svr_db`.* TO 'game_svr'@'127.0.0.1';
GRANT SELECT ON `game_cfg_db`.* TO 'game_svr'@'localhost';
GRANT SELECT ON `game_cfg_db`.* TO 'game_svr'@'127.0.0.1';
