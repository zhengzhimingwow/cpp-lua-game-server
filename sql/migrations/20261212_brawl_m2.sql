-- 停服、备份后用迁移账号执行。为已有库新增 M2 异步 PvP 防守快照与战报回放表。
USE game_svr_db;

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

CREATE TABLE IF NOT EXISTS `d_battle_record` (
    `record_id`           BIGINT       NOT NULL COMMENT '战报记录ID',
    `owner_uid`           BIGINT       NOT NULL COMMENT '该条记录所属玩家ID(分片键)',
    `replay_id`           BIGINT       NOT NULL DEFAULT 0 COMMENT '关联完整战报ID',
    `battle_type`         INT          NOT NULL DEFAULT 0 COMMENT '2=异步PvP 3=复仇',
    `is_attacker`         INT          NOT NULL DEFAULT 0 COMMENT '1=攻方 0=守方',
    `opponent_uid`        BIGINT       NOT NULL DEFAULT 0 COMMENT '对手UID(机器人为0)',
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
    KEY `idx_owner_time` (`owner_uid`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='异步PvP战报摘要表';

CREATE TABLE IF NOT EXISTS `d_battle_replay` (
    `replay_id`   BIGINT         NOT NULL COMMENT '唯一战报ID',
    `created_at`  BIGINT         NOT NULL DEFAULT 0 COMMENT '生成时间戳(UTC秒)',
    `payload_hex` VARCHAR(14000) NOT NULL COMMENT 'BattleReplay Protobuf 二进制 Hex 编码',
    PRIMARY KEY (`replay_id`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='完整战报回放表';
