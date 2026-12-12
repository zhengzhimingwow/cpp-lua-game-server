-- 已部署 M2 的旧库执行一次。正文表已有同名时间索引。
USE game_svr_db;
ALTER TABLE d_battle_record
    ADD INDEX idx_created_at (created_at),
    MODIFY battle_type INT NOT NULL DEFAULT 0 COMMENT '1=PVE 2=异步PvP 3=复仇',
    MODIFY opponent_uid BIGINT NOT NULL DEFAULT 0 COMMENT '对手UID(关主或机器人为0)',
    COMMENT = 'PVE与异步PvP战报摘要表';
