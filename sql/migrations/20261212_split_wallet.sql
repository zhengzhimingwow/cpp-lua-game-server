-- 停服、备份后用迁移账号执行。MySQL DDL 隐式提交，请勿与游戏进程并行写入。
-- 先补齐缺行，再核对每个 UID 的余额。已有钱包绝不覆盖，冲突时保留原列并报错。
USE game_svr_db;

CREATE TABLE IF NOT EXISTS `d_user_wallet` (
    `user_id`    BIGINT NOT NULL COMMENT '与 d_user 共用玩家ID',
    `gold`       BIGINT NOT NULL DEFAULT 0 COMMENT '金币', -- @save
    `updated_at` BIGINT NOT NULL DEFAULT 0 COMMENT '最后更新时间戳(UTC秒)',
    PRIMARY KEY (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='玩家钱包';

DROP PROCEDURE IF EXISTS migrate_20261212_split_wallet;
DELIMITER $$
CREATE PROCEDURE migrate_20261212_split_wallet()
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = DATABASE() AND table_name = 'd_user' AND column_name = 'gold') THEN
        INSERT INTO d_user_wallet (user_id, gold, updated_at)
            SELECT u.user_id, u.gold, u.updated_at FROM d_user AS u
            LEFT JOIN d_user_wallet AS w ON w.user_id = u.user_id
            WHERE w.user_id IS NULL;

        IF EXISTS (SELECT 1 FROM d_user AS u
                   LEFT JOIN d_user_wallet AS w ON w.user_id = u.user_id
                   WHERE w.user_id IS NULL OR w.gold <> u.gold) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Wallet mismatch. Original d_user.gold retained';
        END IF;
        ALTER TABLE d_user DROP COLUMN gold;
    ELSEIF EXISTS (SELECT 1 FROM d_user AS u
                   LEFT JOIN d_user_wallet AS w ON w.user_id = u.user_id
                   WHERE w.user_id IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing wallet. Recover balance from backup';
    END IF;
END$$
DELIMITER ;
CALL migrate_20261212_split_wallet();
DROP PROCEDURE migrate_20261212_split_wallet;
