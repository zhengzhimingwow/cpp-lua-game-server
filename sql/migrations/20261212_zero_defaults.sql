-- 仅调整旧库的列默认值，保留已有角色等级、名称和发号步长。
ALTER TABLE game_svr_db.d_id_alloc ALTER COLUMN step SET DEFAULT 0;
ALTER TABLE game_svr_db.d_user
    ALTER COLUMN level SET DEFAULT 0,
    ALTER COLUMN name DROP DEFAULT;
