-- ============================================================================
-- 游戏服务端 MySQL 初始化脚本
-- 强制规范：
--   1. 动态业务库 (game_svr_db)：表名统一以 d_ 开头
--   2. 静态配置库 (game_cfg_db)：表名统一以 s_ 开头（后续按需添加）
--   3. 所有表字段严格限制只使用 VARCHAR / INT / BIGINT，禁止使用其他类型
--      （所有时间字段统一用 BIGINT 存储 Unix 时间戳）
--   4. CMake 按建表语句生成 C++ 行结构。列尾的 @save 标明允许自动存盘的字段。
--   5. 列默认值只允许数值 DEFAULT 0，也可以省略。业务初值由创建记录的代码显式提供。
-- ============================================================================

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
    `name`             VARCHAR(64)   NOT NULL COMMENT '角色名',
    `species_id`       INT           NOT NULL DEFAULT 0 COMMENT '动物物种ID(1~6)',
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

-- 3. 钱包在登录时加载，下线存盘确认后释放。
CREATE TABLE IF NOT EXISTS `d_user_wallet` (
    `user_id`    BIGINT NOT NULL COMMENT '与 d_user 共用玩家ID',
    `gold`       BIGINT NOT NULL DEFAULT 0 COMMENT '金币', -- @save
    `updated_at` BIGINT NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(UTC秒)',
    PRIMARY KEY (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家钱包';

-- 4. 玩家大乐斗养成档案，登录时加载，下线存盘确认后释放。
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

-- 5. 玩家永久武器库与技能库（新增领悟直接 INSERT，不走延迟快照更新）
CREATE TABLE IF NOT EXISTS `d_user_arsenal` (
    `user_id`     BIGINT NOT NULL COMMENT '玩家ID(分片键)',
    `entry_id`    INT    NOT NULL COMMENT '条目ID(1001~1999武器, 2001~2999技能)',
    `entry_type`  INT    NOT NULL DEFAULT 0 COMMENT '类型: 1=武器 2=技能',
    `obtained_at` BIGINT NOT NULL DEFAULT 0 COMMENT '领悟时间戳(UTC秒)',
    PRIMARY KEY (`user_id`, `entry_id`),
    KEY `idx_user_type` (`user_id`, `entry_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家永久武器库与技能库';

-- 6. 玩家异步 PvP 防守快照（启服分页常驻内存，角色属性/武库变更时 UPSERT）
CREATE TABLE IF NOT EXISTS `d_defense_snapshot` (
    `user_id`      BIGINT       NOT NULL COMMENT '玩家ID',
    `server_id`    INT          NOT NULL COMMENT '所属逻辑区服ID',
    `name`         VARCHAR(64)  NOT NULL COMMENT '角色名',
    `species_id`   INT          NOT NULL DEFAULT 0 COMMENT '猫猫皮肤ID',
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

-- 7. PVE 与异步 PvP 战报摘要表（每人按需拉取最近 30 条）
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

-- 8. PVE 与异步 PvP 完整战报回放表（按 replay_id 按需拉取，存 Protobuf Hex 编码）
CREATE TABLE IF NOT EXISTS `d_battle_replay` (
    `replay_id`   BIGINT         NOT NULL COMMENT '唯一战报ID',
    `created_at`  BIGINT         NOT NULL DEFAULT 0 COMMENT '生成时间戳(UTC秒)',
    `payload_hex` VARCHAR(14000) NOT NULL COMMENT 'BattleReplay Protobuf 二进制 Hex 编码',
    PRIMARY KEY (`replay_id`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='完整战报回放表';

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
    `boss_species_id` INT          NOT NULL DEFAULT 0 COMMENT 'Boss动物形象(1~6)',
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
