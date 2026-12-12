-- 只在已用 sql/init.sql 初始化的独立测试库中执行。正式服务不登记这张表。
CREATE TABLE IF NOT EXISTS game_svr_db.d_test_state (
    server_id INT NOT NULL,
    entity_id BIGINT NOT NULL, -- @shard
    slot VARCHAR(16) NOT NULL,
    score BIGINT NOT NULL, -- @save
    label VARCHAR(32) NOT NULL, -- @save
    PRIMARY KEY (server_id, entity_id, slot)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
