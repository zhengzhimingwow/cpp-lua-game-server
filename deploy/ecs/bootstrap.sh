#!/usr/bin/env bash
# 在 ECS 上的项目源码根目录执行一次。业务库和配置库仅在独立空卷初始化。
set -euo pipefail
app=/opt/cpp-lua-game
conf=/etc/cpp-lua-game
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
if [[ -e "$app" || -e "$conf" ]] || docker volume inspect cpp-lua-game_data >/dev/null 2>&1; then
    echo "Existing installation or data volume found. Refusing to reinitialize." >&2
    exit 1
fi
for port in 19306 19901 19080; do
    if [[ -n $(ss -H -ltn "sport = :$port") ]]; then
        echo "Port $port already in use" >&2
        exit 1
    fi
done
install -d -m 0755 "$app" "$app/bin" "$app/web"
install -m 0644 deploy/ecs/compose.yaml deploy/ecs/nginx.conf "$app/"
install -m 0644 client/index.html "$app/web/"
install -d -m 0755 "$app/web/styles" "$app/web/js" "$app/web/js/net" "$app/web/js/data" "$app/web/js/ui" "$app/web/battle2d" "$app/web/battle2d/assets"
install -m 0644 client/styles/*.css "$app/web/styles/"
install -m 0644 client/js/*.js "$app/web/js/"
install -m 0644 client/js/net/*.js "$app/web/js/net/"
install -m 0644 client/js/data/*.js "$app/web/js/data/"
install -m 0644 client/js/ui/*.js "$app/web/js/ui/"
install -m 0644 client/battle2d/*.{js,html,css} "$app/web/battle2d/"
install -m 0644 client/battle2d/assets/*.{webp,json} "$app/web/battle2d/assets/"
install -d -m 0700 "$conf"
install -d -m 0755 "$conf/init"
umask 077
openssl rand -hex 32 >"$conf/mysql-root"
password=$(openssl rand -hex 32)
printf 'GAME_DB_PASSWORD=%s\n' "$password" >"$conf/server.env"
sed '/^CREATE USER /,$d' sql/init.sql >"$conf/init/01-schema.sql"
cp sql/cfg_seed.sql "$conf/init/02-seed.sql"
cat >"$conf/init/03-account.sql" <<SQL
CREATE USER 'game_svr'@'%' IDENTIFIED BY '$password';
GRANT SELECT, INSERT, UPDATE, DELETE ON game_svr_db.* TO 'game_svr'@'%';
GRANT SELECT ON game_cfg_db.* TO 'game_svr'@'%';
SQL
unset password
# 顶层目录仅 root 可访问，容器中的 mysql 用户以只读挂载读取初始化文件。
chmod 0444 "$conf/mysql-root" "$conf/init/"*.sql
cd "$app"
docker compose config --quiet
docker compose up --pull never -d --wait --wait-timeout 150 mysql
