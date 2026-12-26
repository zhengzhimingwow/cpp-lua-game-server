# 阿里云 ECS 私有试玩

H5 由云端 Nginx 提供静态网页，浏览器使用同一入口的 `/ws` 请求游戏服。本机无需另外运行游戏服或静态服务器。当前开发登录直接按账号名读档，游戏和网页入口仅供私有试玩。MySQL 有单独的公网连接配置。

## 访问

已开启公网 HTTP 80 端口直连（无需 SSH 端口转发），在浏览器直接打开：

- **公网直连入口**：`http://47.102.44.119/`（页面与同源 WebSocket `/ws` 均走 80 端口代理到本机 `127.0.0.1:19901`）
- **保留回环入口**：ECS 本机 `http://127.0.0.1:19080/` 继续保留用于健康检查与按需 SSH 转发

如需改回仅 SSH 转发访问，移除 `/opt/cpp-lua-game/nginx.conf` 中的 `listen 0.0.0.0:80;` 并重建 `web` 容器，或在阿里云安全组收紧 TCP 80 来源 IP。`8080` 仍为本机独立开发环境。云端使用独立新库，不会同步本机角色。

| 组件 | 云主机端口 | 运行位置 |
| --- | --- | --- |
| H5 和 WebSocket 代理 | 80（公网直连） / 19080（本机回环） | [Nginx](../../deploy/ecs/nginx.conf)，网页目录 `/opt/cpp-lua-game/web` |
| GameSvr | 19901（仅本机回环） | [systemd](../../deploy/ecs/cpp-lua-game.service)，程序和 Lua 在 `/opt/cpp-lua-game`，日志在 `/var/lib/cpp-lua-game/logs` |
| MySQL 8.4 | 19306（当前为公网 IPv4） | [Compose](../../deploy/ecs/compose.yaml) 独立卷 `cpp-lua-game_data`，包含 `game_svr_db` 和 `game_cfg_db` |

绑定域名前需确定主机名、访问人群及站点访问控制。当前 Nginx 校验 WebSocket Origin 与入口协议、主机和端口一致。若后续在外层终止 TLS，须按最终 HTTPS 域名单独校验 Origin，保持页面与 WebSocket 共用访问限制和对应的路径，并转发 [WebSocket 升级头](https://nginx.org/en/docs/http/websocket.html)。网页支持同目录 `wss` 路径。本次未设置公网 DNS 或证书。

## MySQL 公网直连

[Compose](../../deploy/ecs/compose.yaml) 默认绑定 `127.0.0.1`。当前实例在 `/opt/cpp-lua-game/.env` 单独设置 `GAME_MYSQL_BIND=0.0.0.0`，将主机 TCP 19306 映射到容器 3306。GameSvr 继续连接 `127.0.0.1:19306`。建议在阿里云安全组中仅允许管理电脑的公网 IP 访问 TCP 19306，参见[安全组规则](https://www.alibabacloud.com/help/en/ecs/user-guide/add-a-security-group-rule)。

Navicat 连接类型选 MySQL，主机填 ECS 公网 IPv4，端口填 `19306`，用户名填 `game_svr`，关闭 SSH 隧道并启用 SSL，选择校验 CA。该账号可读写业务库、只读配置库。MySQL 启用 `require_secure_transport=ON`，[TCP 连接需要 TLS](https://dev.mysql.com/doc/refman/8.4/en/using-encrypted-connections.html)。以下命令通过已核对指纹的 SSH 连接取回 CA 公共证书，验证连接时提示输入游戏账号密码。

```sh
ssh -i "$ECS_KEY" "admin@$ECS_HOST" 'sudo docker exec cpp-lua-game-mysql-1 cat /var/lib/mysql/ca.pem' > mysql-ca.pem
mysql --protocol=TCP -h "$ECS_HOST" -P 19306 -u game_svr -p \
  --ssl-mode=VERIFY_CA --ssl-ca=mysql-ca.pem \
  -e "SHOW SESSION STATUS LIKE 'Ssl_cipher'; SELECT COUNT(*) FROM game_svr_db.d_user; SELECT COUNT(*) FROM game_cfg_db.s_behavior_rule;"
```

要恢复仅本机访问，在安全组撤掉 19306 的外部入站规则，修改 `/opt/cpp-lua-game/.env` 中的 `GAME_MYSQL_BIND=127.0.0.1`。确认无在线玩家且有备份后，在 `/opt/cpp-lua-game` 执行以下操作。保留已有数据卷，MySQL 健康后再启动游戏服。

```sh
sudo systemctl stop cpp-lua-game &&
sudo docker compose up -d --no-deps --pull never --wait --wait-timeout 100 mysql &&
sudo systemctl start cpp-lua-game
```

## 首次安装

本次验证环境为 Ubuntu 24.04 x86-64、GCC 13、CMake 3.28、Protobuf 3.21、Boost 1.83、MySQL 客户端开发库 8.0、Docker Compose v2。确保 Docker 有 `mysql:8.4` 和 `nginx:1.28-alpine` 两个镜像。在 ECS 的源码根目录运行以下命令，编译目录位于源码目录旁边。双核小内存实例使用单任务编译。

```sh
cmake -S . -B ../build -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
  -DCMAKE_CXX_FLAGS_RELEASE="-O2 -DNDEBUG"
cmake --build ../build --target game_server --parallel 1
sudo bash deploy/ecs/bootstrap.sh
sudo install -m 0755 ../build/game_server /opt/cpp-lua-game/bin/game_server
sudo cp -R scripts /opt/cpp-lua-game/
sudo chmod -R a+rX /opt/cpp-lua-game/scripts
sudo install -m 0644 deploy/ecs/cpp-lua-game.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cpp-lua-game.service
sudo docker compose -f /opt/cpp-lua-game/compose.yaml up -d --pull never web
```

[初始化脚本](../../deploy/ecs/bootstrap.sh) 仅适用于新环境，遇到同名目录、卷或占用端口会停止。它使用 `sql/init.sql` 的结构部分和 `sql/cfg_seed.sql` 的种子，在云主机单独生成数据库密码。服务器从 `/etc/cpp-lua-game/server.env` 读取业务凭据，H5 不存放数据库密码。现有部署更新时保留数据卷和凭据，按项目约定直接同步变更的表结构及配置，不能重跑初始化。

## 检查与更新

先将发布提交推到 GitHub，在 ECS 上用独立源码目录拉取并核对提交，再按上面的 Release 参数编译。拉取超时可以在 ECS 上从 GitHub 官方 `codeload.github.com` 按完整提交号下载 tar.gz。解压到新目录，在目录内执行 `git init -q`、`git add -f .` 和 `git write-tree`，与推送端的 `git rev-parse '<提交号>^{tree}'` 比对。只有内容和文件模式一致才继续。编译和打包 H5 时保持现有服务运行，备好新程序、脚本和完整网页后再切换。

结构与种子脚本分别声明 `SET NAMES utf8mb4`。部分 MySQL 容器的初始化客户端默认使用 latin1，库表指定 utf8mb4 仍可能把中文读错。可检查 `SELECT HEX(name) FROM game_cfg_db.s_item WHERE item_id=1`，金币应为 `E98791E5B881`。已导入的内容需要单独修复。先备份，逐表比对原种子和实例配置，保留实例定制项，禁止直接覆盖玩家数据。

```sh
sudo systemctl status cpp-lua-game --no-pager
sudo docker compose -f /opt/cpp-lua-game/compose.yaml ps
sudo journalctl -u cpp-lua-game -n 30 --no-pager
sudo sh -c 'tail -n 20 /var/lib/cpp-lua-game/logs/gamesvr_$(date +%F).log'
curl -fsS http://127.0.0.1:19080/ | grep '<title>'
```

确认数据库为 `healthy`、游戏服为 `active`，启动日志有 `source=game_cfg_db`。重启单个游戏服用 `sudo systemctl restart cpp-lua-game`。仅更新网页时同步 `client/` 的完整内容到 `/opt/cpp-lua-game/web/`（含 `styles/`、`js/` 与 `battle2d/assets/`）并刷新浏览器。检查 `/battle2d/assets/manifest.json` 实际返回 2D 精灵清单。正在运行的程序和脚本来自安装目录，修改源码副本不会自动上线。

更新玩法配置时需同步服务端程序、脚本与配置。先备份两库，停服后按当前 `sql/init.sql` 与 `sql/cfg_seed.sql` 同步结构与配置初值，检查[配置校验](../architecture/CONFIG_DESIGN.md)通过后再开放登录。

ECS 的源码仓库在 `~/cpp-lua-game-server/repo`。后续在干净的 `main` 上执行 `git pull --ff-only origin main` 后，核对 `git rev-parse HEAD` 与发布提交一致。使用独立的构建目录，避免复用绑定其他源码路径的 CMake 缓存。安装目录下的 `REVISION` 标记运行版本，`SHA256SUMS` 记录程序、Lua 和静态文件的校验值。替换整个网页目录时需让 Nginx 容器重新挂载该目录。在 `/opt/cpp-lua-game` 下执行以下检查。

```sh
cat REVISION
sha256sum -c --quiet SHA256SUMS
curl -fsS http://127.0.0.1:19080/battle2d/assets/manifest.json | cmp - web/battle2d/assets/manifest.json
```

## 验证记录

2026-12-13，云端 Release 构建通过。独立 MySQL 含 10 张业务表、12 张配置表。云端协议和热更测试通过。Chrome 经 SSH 隧道加载当时的登录页，同源 WebSocket 通过 Nginx 完成测试区 99991 的创角、踢馆、战报回放、物品与次数查询及重登。二次登录保留 50 金币和 1 场记录，回放未重复计数。非同源请求返回 403。本机 Debug 构建和 15 项 CTest 通过。

2026-12-13，变更端口前备份两库并核对 22 张表。公网 TCP 19306 经 CA 校验后读到 1 个角色及 11 条行为规则，游戏服重启恢复 1 个角色和 1 份防守快照，网页入口返回 HTTP 200。

2026-12-13，ECS 从 GitHub 按提交 `de82135` 下载源码并校验 Git 树，完成 Release 构建、协议和热更测试。随后正常克隆的仓库也核对到相同提交与目录树。切换前将旧程序、网页、Lua 和两库备份到仅 root 可读的 `/var/backups/cpp-lua-game/` 时间戳目录，验证压缩包、22 张表及 SHA-256。原有 105 条静态配置与旧种子逐条一致，修复中文编码和注释后，新配置 100 条与当前种子逐条一致。10 张业务表除角色和防守快照形象 ID 外均保持原值。

同日，通过 SSH 转发逐字节核对全部 29 个 H5 文件。Chrome 中 15 件道具逐一试招通过。测试区 99991 的旧号成功播放原战报，新号免费踢馆一次，回放日志和双方血量与实战一致。重登后再回放仍为 50 金币、免费使用 1 次、付费 0 次和 1 场战报。未替玩家选择待领悟选项。非同源 WebSocket 请求返回 403，旧版动画文件返回 404。

2026-12-19，在 Nginx 新增 `0.0.0.0:80` 监听实现公网直连（无需 SSH 转发），保留 `127.0.0.1:19080` 本机健康检查入口。直接通过公网 `http://47.102.44.119/` 验证 Chrome 页面与双 3D 团团加载无报错、`ws://47.102.44.119/ws` 握手成功、非同源 `/ws` 返回 `403`。

2026-12-26，发布提交 `0e2bcff`（经典 2D 企鹅武馆美术与双兵器、主线任务、通用邮件系统及战斗美术首轮优化）。停服前备份旧库至 `/var/backups/cpp-lua-game/pre-0e2bcff-20261226-182017/db-backup.sql`，随后全清并按最新 `sql/init.sql`（16 张业务表）与 `sql/cfg_seed.sql`（17 张配置表，含 28 条任务与双兵器）重建 `game_svr_db` 与 `game_cfg_db`，核对 `s_item(1)` 中文编码为 `E98791E5B881` 及 `game_svr` 账号权限。在独立目录 `build-0e2bcff` 完成 GCC 13 Release 构建，替换 `/opt/cpp-lua-game/{bin,scripts,web}` 并通过 63 个文件 `SHA256SUMS` 校验，重建 `web` 容器并启动 `cpp-lua-game`。启动日志确认 `source=game_cfg_db`、`ws://127.0.0.1:19901/` 监听正常；公网验证 `http://47.102.44.119/` 新版 2D 网页与 WebP 资源与本地逐字节一致、旧 3D 路径返回 `404`、同源 `/ws` 完成 Protobuf `C2S_Ping -> S2C_Pong` 往返、非同源 `/ws` 返回 `403`。
