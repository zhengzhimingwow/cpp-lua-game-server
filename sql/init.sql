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
    `level`            INT           NOT NULL DEFAULT 0 COMMENT '等级', -- @save
    `exp`              BIGINT        NOT NULL DEFAULT 0 COMMENT '经验值', -- @save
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
