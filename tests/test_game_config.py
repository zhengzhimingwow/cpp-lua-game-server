"""配置库联调：python3 tests/test_game_config.py <game_server> <protoc>。

需要 PATH 中有 mysqld 和 mysql。只使用本次创建的临时 MySQL，不连接现有实例。
"""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

from test_client_protocol import (
    BINARY, HOST, MSG_ID, ROOT, frame, message, read_message, server_logs, websocket,
)


@contextmanager
def child(command, **kwargs):
    with subprocess.Popen(command, **kwargs) as process:
        try:
            yield process
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    raise


@contextmanager
def private_mysql(work):
    data, sock = work / "data", work / "mysql.sock"
    env = {k: v for k, v in os.environ.items() if not k.startswith(("GAME_", "MYSQL_"))}
    env.update(HOME=str(work), MYSQL_UNIX_PORT=str(sock))
    daemon = [
        "mysqld", "--no-defaults", f"--datadir={data}", f"--socket={sock}",
        f"--pid-file={work / 'mysql.pid'}", f"--tmpdir={work}", "--skip-networking",
        "--mysqlx=0", "--skip-log-bin", "--secure-file-priv=NULL",
    ]
    cli = [
        "mysql", "--no-defaults", "--no-login-paths", "--protocol=SOCKET", f"--socket={sock}",
        "--user=root", "--default-character-set=utf8mb4", "--batch", "--skip-column-names",
    ]

    def sql(statement, *, check=True):
        result = subprocess.run(cli, input=statement, text=True, capture_output=True,
                                cwd=work, env=env, timeout=10)
        if check and result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout.strip()

    subprocess.run([*daemon, "--initialize-insecure"], cwd=work, env=env, check=True, timeout=60)
    with child(daemon, cwd=work, env=env) as mysql:
        deadline = time.monotonic() + 30
        while mysql.poll() is None and time.monotonic() < deadline:
            directory = sql("SELECT @@datadir", check=False) if sock.is_socket() else ""
            if directory:
                if Path(directory).resolve() != data.resolve():
                    raise RuntimeError("Refusing to use a non-test MySQL instance")
                break
            time.sleep(0.05)
        else:
            raise RuntimeError(f"Private MySQL did not start, exit code {mysql.poll()}")

        for script in ("init.sql", "cfg_seed.sql"):
            sql((ROOT / "sql" / script).read_text(encoding="utf-8"))
        # 即使客户端库忽略 MYSQL_UNIX_PORT，测试账号也只能登录这个实例。
        password = secrets.token_hex(20)
        sql(f"ALTER USER 'game_svr'@'localhost' IDENTIFIED BY '{password}'")
        env.update(GAME_DB_HOST="localhost", GAME_DB_USER="game_svr", GAME_DB_PASSWORD=password,
                   GAME_DB_NAME="game_svr_db", GAME_LISTEN_HOST=HOST, GAME_SERVER_IDS="1")
        yield sql, env


def request(connection, protoc, msg_id, name, fields=""):
    sock, reader = connection

    def codec(mode, msg, data):
        return subprocess.run(
            [protoc, "-I", ROOT / "proto", f"--{mode}=game.client.{msg}", "client/messages.proto"],
            input=data, stdout=subprocess.PIPE, check=True, timeout=5,
        ).stdout

    payload = codec("encode", "C2S_" + name, fields.encode())
    sock.sendall(frame(message(msg_id, payload)))
    opcode, body = read_message(reader)
    assert opcode == BINARY and len(body) >= MSG_ID.size, (opcode, len(body))
    reply_id, = MSG_ID.unpack_from(body)
    data = body[MSG_ID.size:]
    if reply_id == 1:
        raise AssertionError(codec("decode", "S2C_Error", data).decode())
    assert reply_id == msg_id + 1, (name, reply_id)
    return codec("decode", "S2C_" + name, data).decode()


def number(reply, field):
    # 只读取所检查回包中唯一的数值字段，避免误取战报里另一名角色的属性。
    values = re.findall(rf"^ *{field}: (\d+)$", reply, re.MULTILINE)
    assert len(values) == 1, (field, reply)
    return int(values[0])


def exercise(server, address, work, protoc, sql):
    def wait_reload(expected, sig=signal.SIGHUP):
        before = server_logs(work).count(expected)
        server.send_signal(sig)
        deadline = time.monotonic() + 5
        while server.poll() is None and time.monotonic() < deadline:
            if server_logs(work).count(expected) > before:
                return
            time.sleep(0.02)
        raise AssertionError(f"Missing {expected}\n{server_logs(work)}")

    def login(conn, account, hp, threshold):
        profile = request(conn, protoc, 2001, "DevLogin",
                          f'server_id: 1 account: "{account}" name: "{account}" species_id: 3')
        assert "is_new_user: true" in profile, profile
        assert number(profile, "hp_max") == hp, profile
        assert number(profile, "next_level_exp") == threshold, profile
        return number(profile, "user_id")

    with websocket(server, address) as online:
        uid = login(online, "online", 117, 36)
        wait_reload("[Monitor][Event] scope=total name=player.login count=1 errors=0 ", signal.SIGUSR2)
        summary = next(line for line in server_logs(work).splitlines() if "[Monitor] scope=total " in line)
        assert "sessions=1 online=1 loading=0 closing=0" in summary and "db_enabled=1 " in summary, summary
        saved = {}

        def check(account, hp, threshold, reward):
            # 新角色采用当前创角配置。原连接的角色保留已存基础血量，实时使用最新成长和关卡表。
            with websocket(server, address) as fresh:
                login(fresh, account, hp, threshold)
            profile = request(online, protoc, 2101, "FighterInfo")
            assert number(profile, "user_id") == uid and number(profile, "hp_max") == 117, profile
            assert number(profile, "next_level_exp") == threshold, profile
            result = request(online, protoc, 2103, "PveChallenge", "stage_id: 1")
            assert number(result, "exp_gained") == reward, result
            replay_id = number(result, "replay_id")
            assert replay_id not in saved and "events {" in result
            saved[replay_id] = result.split("reward {", 1)[0]
            # 不等写库回调，立即从另一条协议读取。分片保序应保证完整回放已可见。
            replay = request(online, protoc, 2207, "GetBattleReplay", f"replay_id: {replay_id}")
            assert replay == saved[replay_id], replay

        # 全量 Lua 更新不得顺带加载尚未发布的配置，保留玩家、会话和当前配置快照。
        sql(config_values(120, 37, 8))
        (work / "scripts/reload.list").write_text("*\n", encoding="utf-8")
        wait_reload("[HotReload] SIGUSR1 ok=1", signal.SIGUSR1)
        check("startup", 117, 36, 2)
        # 引用不存在的 ID。整批拒绝，其他表中已修改的合法值也不能生效。
        sql(config_values(123, 39, 3) + "UPDATE s_pve_stage SET weapon_csv='1999' WHERE stage_id=1;")
        wait_reload("[Config] Reload rejected")
        check("invalid_reference", 117, 36, 2)
        sql("UPDATE game_cfg_db.s_pve_stage SET weapon_csv='1001' WHERE stage_id=1;")
        wait_reload("[Config] Published version=2")
        check("repaired", 123, 39, 3)

        # 保持玩家库可用，单独制造配置表查询失败。
        sql(config_values(129, 42, 4) + "RENAME TABLE s_skill TO unavailable_skill;")
        wait_reload("[Config] Reload rejected")
        check("query_failure", 123, 39, 3)
        sql("RENAME TABLE game_cfg_db.unavailable_skill TO game_cfg_db.s_skill;")
        wait_reload("[Config] Published version=3")
        check("restored", 129, 42, 4)
        records = request(online, protoc, 2205, "BattleRecordList")
        assert records.count("battle_type: BATTLE_TYPE_PVE") == 5 and "can_revenge: true" not in records, records
        assert list(map(int, re.findall(r"replay_id: (\d+)", records))) == list(reversed(saved)), records
        return saved


def check_history(conn, protoc, sql, saved):
    # 重启后读取每个事件和快照。留一场接近过期的战斗，另一场恰好到达边界。
    for rid, original in saved.items():
        assert request(conn, protoc, 2207, "GetBattleReplay", f"replay_id: {rid}") == original
    expired, keep = list(saved)[:2]
    sql(f"""
        USE game_svr_db;
        SET @cutoff = UNIX_TIMESTAMP() - 7 * 86400;
        UPDATE d_battle_record SET created_at=IF(replay_id={expired}, @cutoff, @cutoff+3600)
            WHERE replay_id IN ({expired}, {keep});
        UPDATE d_battle_replay SET created_at=IF(replay_id={expired}, @cutoff, @cutoff+3600)
            WHERE replay_id IN ({expired}, {keep});
    """)
    records = request(conn, protoc, 2205, "BattleRecordList")
    assert set(map(int, re.findall(r"replay_id: (\d+)", records))) == set(saved) - {expired}
    try:
        request(conn, protoc, 2207, "GetBattleReplay", f"replay_id: {expired}")
    except AssertionError as err:
        assert "ERROR_REPLAY_NOT_FOUND" in str(err), err
    else:
        raise AssertionError("expired replay still readable")
    assert request(conn, protoc, 2207, "GetBattleReplay", f"replay_id: {keep}") == saved[keep]

    # 重启后 PvP 与 PVE 使用同一套持久化号段，列表按时间混排。
    duel = request(conn, protoc, 2203, "PvpChallenge", "bot_seed: 42")
    duel_id = number(duel, "replay_id")
    assert duel_id not in saved and "battle_type: BATTLE_TYPE_PVP" in duel, duel
    assert request(conn, protoc, 2207, "GetBattleReplay", f"replay_id: {duel_id}") == duel.split("reward {", 1)[0]
    records = request(conn, protoc, 2205, "BattleRecordList")
    assert records.count("battle_type: BATTLE_TYPE_PVE") == 4 and "battle_type: BATTLE_TYPE_PVP" in records, records
    return (set(saved) - {expired}) | {duel_id}


def check_cleanup(command, work, env, sql, live):
    # 插入超过一个批次的过期摘要和正文，包含共用一份正文的攻守双方以及孤立正文。
    sql("""
        USE game_svr_db;
        INSERT INTO d_battle_replay (replay_id, created_at, payload_hex)
        WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<501)
        SELECT n, 1, '' FROM ids;
        INSERT INTO d_battle_record (record_id, owner_uid, replay_id, battle_type, opponent_name, summary_text, created_at)
        SELECT replay_id, 1, IF(replay_id=501, 1, replay_id), 2+MOD(replay_id,2), 'bot', 'expired', 1
        FROM d_battle_replay WHERE replay_id<=501;
    """)
    counts = """SELECT (SELECT COUNT(*) FROM game_svr_db.d_battle_record),
                       (SELECT COUNT(*) FROM game_svr_db.d_battle_replay)"""
    with child(command, cwd=work, env=env) as server:
        deadline = time.monotonic() + 10
        while server.poll() is None and time.monotonic() < deadline:
            if sql(counts) == f"{len(live)}\t{len(live)}":
                break
            time.sleep(0.1)
        else:
            raise AssertionError((sql(counts), server_logs(work)))
    assert server.returncode == 0, server_logs(work)
    for table in ("d_battle_record", "d_battle_replay"):
        assert set(map(int, sql(f"SELECT replay_id FROM game_svr_db.{table}").splitlines())) == live


def config_values(hp, threshold, reward):
    # 固定胜负所得经验且取消首通加成，五场累积经验小于一级门槛，不受随机战斗和选卡影响。
    return f"""
        USE game_cfg_db;
        UPDATE s_species SET init_hp={hp} WHERE species_id=3;
        UPDATE s_level_exp SET need_exp={threshold} WHERE level=1;
        UPDATE s_pve_stage SET win_exp={reward}, lose_exp={reward}, first_clear_exp=0 WHERE stage_id=1;
    """


def main(game_server, protoc):
    # 保持 socket 路径足够短，避免 macOS 的 Unix socket 路径长度限制。
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="game-cfg-") as tmp:
        work = Path(tmp)
        shutil.copytree(ROOT / "scripts", work / "scripts")
        with socket.socket() as probe:
            probe.bind((HOST, 0))
            address = probe.getsockname()
        command = [Path(game_server).resolve(), "gamesvr", str(address[1])]
        with private_mysql(work) as (sql, env):
            # 模拟已有 M2 库并验证增量索引迁移。
            sql("ALTER TABLE game_svr_db.d_battle_record DROP INDEX idx_created_at")
            sql((ROOT / "sql/migrations/20261213_battle_history.sql").read_text(encoding="utf-8"))
            sql("UPDATE game_cfg_db.s_species SET init_hp=0 WHERE species_id=3;")
            with child(command, cwd=work, env=env) as invalid:
                exit_code = invalid.wait(timeout=10)
            logs = server_logs(work)
            assert exit_code == 1, (exit_code, logs)
            assert "[Config] Startup rejected" in logs and "[WS] Listening" not in logs, logs

            sql(config_values(117, 36, 2))
            with child(command, cwd=work, env=env) as server:
                saved = exercise(server, address, work, protoc, sql)
            assert server.returncode == 0, server_logs(work)
            logs = server_logs(work)
            assert re.findall(r"\[Config\] Published version=(\d+)", logs) == ["1", "2", "3"], logs
            # 6 次登录各写一次防守快照。全量热更、未升级的 PVE 和下线都不重复发布。
            assert sql("SELECT COUNT(*), SUM(snapshot_ver) FROM game_svr_db.d_defense_snapshot") == "6\t6"

            # 重启后仅一人上线。其余五人的防守信息来自所属角色的常驻快照。
            offline = sql("SELECT user_id FROM game_svr_db.d_user WHERE account <> 'online'").splitlines()
            with child(command, cwd=work, env=env) as server:
                with websocket(server, address) as conn:
                    profile = request(conn, protoc, 2001, "DevLogin", 'server_id: 1 account: "online"')
                    assert "is_new_user: true" not in profile and number(profile, "hp_max") == 117, profile
                    targets = request(conn, protoc, 2201, "PvpTargetList")
                    assert len(offline) == 5 and set(re.findall(r"target_uid: (\d+)", targets)) == set(offline), targets
                    live = check_history(conn, protoc, sql, saved)
            assert server.returncode == 0, server_logs(work)
            check_cleanup(command, work, env, sql, live)
    print("=== ALL GAME CONFIG TESTS PASSED ===")


if __name__ == "__main__":
    main(*sys.argv[1:])
