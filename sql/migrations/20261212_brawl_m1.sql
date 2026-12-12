-- 停服、备份后用迁移账号执行。为已有库补充《都市搞笑动物大乱斗》M1 表与字段。
USE game_svr_db;

DROP PROCEDURE IF EXISTS migrate_20261212_brawl_m1;
DELIMITER $$
CREATE PROCEDURE migrate_20261212_brawl_m1()
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = DATABASE() AND table_name = 'd_user' AND column_name = 'species_id') THEN
        ALTER TABLE `d_user` ADD COLUMN `species_id` INT NOT NULL DEFAULT 0 COMMENT '动物物种ID(1~6)' AFTER `name`;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = DATABASE() AND table_name = 'd_user' AND column_name = 'combat_power') THEN
        ALTER TABLE `d_user` ADD COLUMN `combat_power` BIGINT NOT NULL DEFAULT 0 COMMENT '展示战力' AFTER `exp`;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = DATABASE() AND table_name = 'd_user' AND column_name = 'power_ver') THEN
        ALTER TABLE `d_user` ADD COLUMN `power_ver` INT NOT NULL DEFAULT 0 COMMENT '战力计算版本(0=待校准)' AFTER `combat_power`;
    END IF;
END$$
DELIMITER ;
CALL migrate_20261212_brawl_m1();
DROP PROCEDURE migrate_20261212_brawl_m1;

CREATE TABLE IF NOT EXISTS `d_user_fighter` (
    `user_id`            BIGINT NOT NULL COMMENT '与 d_user 共用玩家ID',
    `stamina`            INT    NOT NULL DEFAULT 0 COMMENT '上次结算时的体力值',
    `stamina_updated_at` BIGINT NOT NULL DEFAULT 0 COMMENT '上次体力结算时间戳(UTC秒)',
    `base_hp_max`        INT    NOT NULL DEFAULT 0 COMMENT '裸生命上限',
    `base_str`           INT    NOT NULL DEFAULT 0 COMMENT '裸力量',
    `base_agi`           INT    NOT NULL DEFAULT 0 COMMENT '裸敏捷',
    `base_spd`           INT    NOT NULL DEFAULT 0 COMMENT '裸速度',
    `pve_max_cleared`    INT    NOT NULL DEFAULT 0 COMMENT 'PVE已通关最高关卡ID',
    `pending_pick_cnt`   INT    NOT NULL DEFAULT 0 COMMENT '剩余待领悟次数(含当前三选一)',
    `pick_opt_1`         INT    NOT NULL DEFAULT 0 COMMENT '三选一候选项1(0=空)',
    `pick_opt_2`         INT    NOT NULL DEFAULT 0 COMMENT '三选一候选项2(0=空)',
    `pick_opt_3`         INT    NOT NULL DEFAULT 0 COMMENT '三选一候选项3(0=空)',
    `updated_at`         BIGINT NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(UTC秒)',
    PRIMARY KEY (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家大乐斗养成档案';

CREATE TABLE IF NOT EXISTS `d_user_arsenal` (
    `user_id`     BIGINT NOT NULL COMMENT '玩家ID(分片键)',
    `entry_id`    INT    NOT NULL COMMENT '条目ID(1001~1999武器, 2001~2999技能)',
    `entry_type`  INT    NOT NULL DEFAULT 0 COMMENT '类型: 1=武器 2=技能',
    `obtained_at` BIGINT NOT NULL DEFAULT 0 COMMENT '领悟时间戳(UTC秒)',
    PRIMARY KEY (`user_id`, `entry_id`),
    KEY `idx_user_type` (`user_id`, `entry_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家永久武器库与技能库';

-- 静态配置表（无表则创建，数据通过 sql/cfg_seed.sql 幂等导入）
USE game_cfg_db;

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
