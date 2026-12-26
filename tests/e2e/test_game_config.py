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
            # 模拟 ECS 容器首次初始化时的连接编码。每个文件使用独立的连接。
            sql("SET NAMES latin1;\n" + (ROOT / "sql" / script).read_text(encoding="utf-8"))
        assert sql("SELECT name FROM game_cfg_db.s_item WHERE item_id=1") == "金币"
        assert sql("SELECT COLUMN_COMMENT FROM information_schema.COLUMNS "
                   "WHERE TABLE_SCHEMA='game_svr_db' AND TABLE_NAME='d_user' "
                   "AND COLUMN_NAME='species_id'") == "角色形象ID"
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


def amounts(reply):
    result = {}
    for row in re.findall(r"items \{([^{}]+)\}", reply):
        item = number(row, "item_id")
        assert item not in result and "name:" in row, row
        result[item] = number(row, "quantity") if "quantity:" in row else 0
    return result


def progress(conn, protoc, rule_id):
    reply = request(conn, protoc, 2305, "BehaviorList", f"rule_ids: {rule_id}")
    assert number(reply, "rule_id") == rule_id and "active: true" in reply, reply
    return number(reply, "progress") if "progress:" in reply else 0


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
        profile = request(conn, protoc, 2001, "Register",
                          f'server_id: 1 account: "{account}" password: "pass123456" name: "{account}"')
        assert "is_new_user: true" in profile, profile
        assert number(profile, "species_id") == 7, profile
        assert number(profile, "hp_max") == hp, profile
        assert number(profile, "next_level_exp") == threshold, profile
        return number(profile, "user_id")

    with websocket(server, address) as online:
        uid = login(online, "online", 117, 36)
        balances = amounts(request(online, protoc, 2301, "ItemList"))
        assert balances == {1: 0}
        assert progress(online, protoc, 501) == 1 and progress(online, protoc, 105) == 0
        weekly = request(online, protoc, 2303, "CounterList", "counter_id: 4 scope_ids: 8 scope_ids: 9")
        assert number(weekly, "reset_type") == 2 and weekly.count("free_left: 3") == 2, weekly
        event = request(online, protoc, 2303, "CounterList", "counter_id: 5")
        assert number(event, "period_id") == 8765 and number(event, "free_left") == 3, event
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
            fields = "stage_id: 1"
            quota = request(online, protoc, 2303, "CounterList", "counter_id: 1 scope_ids: 1")
            if len(saved) == 4:
                assert number(quota, "free_used") == 4 and number(quota, "paid_left") == 1, quota
                for extra in ("", " confirmed_cost {item_id:1 quantity:1}"):
                    try:
                        request(online, protoc, 2103, "PveChallenge", fields + extra)
                    except AssertionError as err:
                        assert "ERROR_COUNTER_CONFIRM" in str(err), err
                    else:
                        raise AssertionError("unconfirmed cost accepted")
                assert amounts(request(online, protoc, 2301, "ItemList")) == balances
                unchanged = request(online, protoc, 2303, "CounterList", "counter_id: 1 scope_ids: 1")
                assert unchanged.split("server_time:")[0] == quota.split("server_time:")[0]
                fields += " confirmed_cost {item_id:1 quantity:10}"
                balances[1] -= 10
            else:
                assert number(quota, "free_left") == 4 - len(saved), quota
            result = request(online, protoc, 2103, "PveChallenge", fields)
            assert number(result, "exp_gained") == reward, result
            gains = amounts(result)
            assert gains[3001] == reward and gains[1] in (5, 20, 50), result
            for item, value in gains.items():
                balances[item] = balances.get(item, 0) + value
            replay_id = number(result, "replay_id")
            assert replay_id not in saved and "events {" in result
            saved[replay_id] = result.split("reward {", 1)[0]
            # 不等写库回调，立即从另一条协议读取。分片保序应保证完整回放已可见。
            replay = request(online, protoc, 2207, "GetBattleReplay", f"replay_id: {replay_id}")
            assert replay == saved[replay_id], replay
            assert progress(online, protoc, 105) == len(saved)
            assert progress(online, protoc, 101) == len(saved)
            assert amounts(request(online, protoc, 2301, "ItemList")) == balances

        # 全量 Lua 更新不得顺带加载尚未发布的配置，保留玩家、会话和当前配置快照。
        sql(config_values(120, 37, 8))
        (work / "scripts/reload.list").write_text("*\n", encoding="utf-8")
        wait_reload("[HotReload] SIGUSR1 ok=1", signal.SIGUSR1)
        check("startup", 117, 36, 2)
        # 引用不存在的 ID。整批拒绝，其他表中已修改的合法值也不能生效。
        sql(config_values(123, 39, 3) + "UPDATE s_pve_stage SET weapon_csv='1999' WHERE stage_id=1;")
        wait_reload("[Config] Reload rejected")
        check("invalid_reference", 117, 36, 2)
        sql("""
            USE game_cfg_db;
            UPDATE s_pve_stage SET weapon_csv='1006' WHERE stage_id=1;
            UPDATE s_item SET code='COIN' WHERE item_id=1;
        """)
        wait_reload("[Config] Reload rejected")
        assert progress(online, protoc, 105) == len(saved)
        sql("""
            USE game_cfg_db;
            UPDATE s_item SET code='GOLD' WHERE item_id=1;
            INSERT INTO s_behavior_rule
                (rule_id,name,type_id,mode,value_field,filters,target,reset_type,reset_sec,weekday,schedule_id,enabled)
                VALUES (999,'测试活动',1,'count','','stage_id=1',3,3,0,0,99,1);
            INSERT INTO s_behavior_period VALUES (99,7654,UNIX_TIMESTAMP()-60,UNIX_TIMESTAMP()+3600);
        """)
        wait_reload("[Config] Published version=2")
        assert progress(online, protoc, 999) == 0
        check("repaired", 123, 39, 3)
        assert progress(online, protoc, 999) == 1

        # 保持玩家库可用，单独制造配置表查询失败。
        sql(config_values(129, 42, 4) + "RENAME TABLE s_skill TO unavailable_skill;")
        wait_reload("[Config] Reload rejected")
        check("query_failure", 123, 39, 3)
        sql("RENAME TABLE game_cfg_db.unavailable_skill TO game_cfg_db.s_skill;")
        wait_reload("[Config] Published version=3")
        check("restored", 129, 42, 4)
        assert progress(online, protoc, 301) == balances[1] + 10
        assert progress(online, protoc, 302) == 10
        assert "reached: true" in request(online, protoc, 2305, "BehaviorList", "rule_ids: 101")
        records = request(online, protoc, 2205, "BattleRecordList")
        assert records.count("battle_type: BATTLE_TYPE_PVE") == 5 and "can_revenge: true" not in records, records
        assert list(map(int, re.findall(r"replay_id: (\d+)", records))) == list(reversed(saved)), records
        # 再创一个角色，验证热更后的初始血量与攻守双方形象都进入战报。
        with websocket(server, address) as elephant:
            login(elephant, "tuantuan", 129, 42)
            result = request(elephant, protoc, 2103, "PveChallenge", "stage_id: 1")
            replay = result.split("reward {", 1)[0]
            assert re.findall(r"species_id: (\d+)", replay) == ["7", "7"], replay
            assert re.findall(r"hp_max: (\d+)", replay) == ["129", "65"], replay
        return saved, balances, replay


def check_history(conn, protoc, sql, saved, balances):
    # 重启后读取每个事件和快照。留一场接近过期的战斗，另一场恰好到达边界。
    for rid, original in saved.items():
        assert request(conn, protoc, 2207, "GetBattleReplay", f"replay_id: {rid}") == original
    assert amounts(request(conn, protoc, 2301, "ItemList")) == balances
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
    assert re.findall(r"species_id: (\d+)", duel.split("reward {", 1)[0]) == ["7", "7"], duel
    for item, value in amounts(duel).items():
        balances[item] = balances.get(item, 0) + value
    assert amounts(request(conn, protoc, 2301, "ItemList")) == balances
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
        UPDATE s_species SET init_hp={hp} WHERE species_id=7;
        UPDATE s_counter SET free_limit=4, paid_limit=1 WHERE counter_id=1;
        UPDATE s_level_exp SET need_exp={threshold} WHERE level=1;
        UPDATE s_pve_stage SET win_exp={reward}, lose_exp={reward}, first_clear_exp=0 WHERE stage_id=1;
        REPLACE INTO s_reward (reward_id, item_id, quantity) VALUES (1,3001,{reward}), (2,3001,{reward});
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
            # 初始化脚本直接建齐两张战报表的过期清理索引。
            indexes = sql("""
                SELECT TABLE_NAME FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA='game_svr_db' AND TABLE_NAME IN ('d_battle_record', 'd_battle_replay')
                  AND INDEX_NAME='idx_created_at' AND COLUMN_NAME='created_at' AND SEQ_IN_INDEX=1
                ORDER BY TABLE_NAME
            """)
            assert indexes.splitlines() == ["d_battle_record", "d_battle_replay"], indexes
            sql("UPDATE game_cfg_db.s_species SET init_hp=0 WHERE species_id=7;")
            with child(command, cwd=work, env=env) as invalid:
                exit_code = invalid.wait(timeout=10)
            logs = server_logs(work)
            assert exit_code == 1, (exit_code, logs)
            assert "[Config] Startup rejected" in logs and "[WS] Listening" not in logs, logs

            # 期次测试相对当前时刻设定，不依赖开发种子的示例日期。
            sql("""
                USE game_cfg_db;
                DELETE FROM s_counter_period;
                INSERT INTO s_counter_period VALUES (5,8765,UNIX_TIMESTAMP()-3600,UNIX_TIMESTAMP()+3600);
            """)
            sql(config_values(117, 36, 2))
            with child(command, cwd=work, env=env) as server:
                saved, balances, elephant_replay = exercise(server, address, work, protoc, sql)
            assert server.returncode == 0, server_logs(work)
            logs = server_logs(work)
            assert re.findall(r"\[Config\] Published version=(\d+)", logs) == ["1", "2", "3"], logs
            assert sql("SELECT DISTINCT species_id FROM game_svr_db.d_user") == "7"
            assert sql("SELECT DISTINCT species_id FROM game_svr_db.d_defense_snapshot") == "7"
            assert sql("SELECT DISTINCT opponent_species_id FROM game_svr_db.d_battle_record") == "7"
            # 7 次登录各写一次防守快照。全量热更、未升级的 PVE 和下线都不重复发布。
            assert sql("SELECT COUNT(*), SUM(snapshot_ver) FROM game_svr_db.d_defense_snapshot") == "7\t7"

            # 离线期间周副本已过期，限时抽奖仍在同一期。
            sql("""
                USE game_svr_db;
                INSERT INTO d_user_counter (user_id,counter_id,scope_id,period_id,reset_at,free_used,paid_used)
                  SELECT user_id,4,8,1,UNIX_TIMESTAMP()-1,3,2 FROM d_user WHERE account='online';
                INSERT INTO d_user_counter (user_id,counter_id,scope_id,period_id,reset_at,free_used,paid_used)
                  SELECT user_id,5,0,8765,end_at,2,0 FROM d_user CROSS JOIN game_cfg_db.s_counter_period
                  WHERE account='online';
            """)
            # 重启后先只登录原玩家。六名对手均来自离线快照。
            offline = sql("SELECT user_id FROM game_svr_db.d_user WHERE account <> 'online'").splitlines()
            with child(command, cwd=work, env=env) as server:
                with websocket(server, address) as conn:
                    profile = request(conn, protoc, 2003, "Login", 'server_id: 1 account: "online" password: "pass123456"')
                    assert "is_new_user: true" not in profile and number(profile, "hp_max") == 117, profile
                    weekly = request(conn, protoc, 2303, "CounterList", "counter_id: 4 scope_ids: 8")
                    assert number(weekly, "free_left") == 3 and number(weekly, "paid_left") == 2, weekly
                    event = request(conn, protoc, 2303, "CounterList", "counter_id: 5")
                    assert number(event, "period_id") == 8765 and number(event, "free_left") == 1, event
                    quota = request(conn, protoc, 2303, "CounterList", "counter_id: 1 scope_ids: 1")
                    assert number(quota, "free_used") == 4 and number(quota, "paid_used") == 1, quota
                    try:
                        request(conn, protoc, 2103, "PveChallenge", "stage_id: 1 confirmed_cost {item_id:1 quantity:10}")
                    except AssertionError as err:
                        assert "ERROR_COUNTER_LIMIT" in str(err), err
                    else:
                        raise AssertionError("daily quota lost on restart")
                    targets = request(conn, protoc, 2201, "PvpTargetList")
                    assert len(offline) == 6 and set(re.findall(r"target_uid: (\d+)", targets)) == set(offline), targets
                    assert targets.count("species_id: 7") == len(offline), targets
                    assert progress(conn, protoc, 105) == 5 and progress(conn, protoc, 501) == 2
                    assert progress(conn, protoc, 302) == 10 and progress(conn, protoc, 999) == 3
                    live = check_history(conn, protoc, sql, saved, balances)
                    assert progress(conn, protoc, 105) == 5 and progress(conn, protoc, 201) == 0
                with websocket(server, address) as elephant:
                    restored = request(elephant, protoc, 2003, "Login", 'server_id: 1 account: "tuantuan" password: "pass123456"')
                    assert number(restored, "species_id") == 7 and "is_new_user: true" not in restored, restored
                    rid = number(elephant_replay, "replay_id")
                    assert request(elephant, protoc, 2207, "GetBattleReplay", f"replay_id: {rid}") == elephant_replay
                    live.add(rid)
            assert server.returncode == 0, server_logs(work)
            uid = number(profile, "user_id")
            rows = sql(f"SELECT item_id, quantity FROM game_svr_db.d_user_item WHERE user_id={uid}")
            actual = dict(tuple(map(int, row.split())) for row in rows.splitlines())
            assert actual == balances, (actual, balances)
            assert sql(f"SELECT counter_id, scope_id, free_used, paid_used FROM game_svr_db.d_user_counter "
                       f"WHERE user_id={uid} AND counter_id=1") == "1\t1\t4\t1"
            assert sql(f"SELECT progress FROM game_svr_db.d_user_behavior WHERE user_id={uid} AND rule_id=501") == "2"
            check_cleanup(command, work, env, sql, live)
    print("=== ALL GAME CONFIG TESTS PASSED ===")


if __name__ == "__main__":
    main(*sys.argv[1:])
