"""每日任务、每周任务与成长成就端到端实库联调：python3 tests/test_quest_e2e.py <game_server> <protoc>。

使用独立临时 MySQL + 真实 WebSocket 二进制 Protobuf（2501~2506），覆盖：
1. 新角色登录后每日打卡任务(1001)自动可领，单条领奖后重复领取被拒绝
2. 踢馆通关第 1 关后每日任务(1002)与首通成就(3001)自动达标，一键领奖到账背包
3. 优雅停服 -> 核对 d_user_quest 持久化落库 -> 重启重登 -> 已领状态保持且禁止重复领奖
"""
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time

from test_client_protocol import BINARY, HOST, MSG_ID, ROOT, frame, message, read_message, server_logs, websocket
from test_game_config import amounts, child, number, private_mysql, request


def free_port():
    with socket.socket() as s:
        s.bind((HOST, 0))
        return s.getsockname()[1]


def request_error(connection, protoc, msg_id, name, fields=""):
    sock, reader = connection
    payload = subprocess.run(
        [protoc, "-I", ROOT / "proto", f"--encode=game.client.C2S_{name}", "client/messages.proto"],
        input=fields.encode(), stdout=subprocess.PIPE, check=True, timeout=5,
    ).stdout
    sock.sendall(frame(message(msg_id, payload)))
    opcode, body = read_message(reader)
    assert opcode == BINARY and len(body) >= MSG_ID.size
    reply_id, = MSG_ID.unpack_from(body)
    assert reply_id == 1, f"expected S2C_Error for {name}, got {reply_id}"
    return subprocess.run(
        [protoc, "-I", ROOT / "proto", "--decode=game.client.S2C_Error", "client/messages.proto"],
        input=body[MSG_ID.size:], stdout=subprocess.PIPE, check=True, timeout=5,
    ).stdout.decode()


def wait_server_ready(port, server, work):
    deadline = time.monotonic() + 10
    while server.poll() is None and time.monotonic() < deadline:
        try:
            with socket.create_connection((HOST, port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.05)
    raise RuntimeError(f"game_server did not listen on {port}:\n{server_logs(work)}")


def main():
    binary = str(Path(sys.argv[1]).resolve())
    protoc = str(Path(sys.argv[2]).resolve())

    with tempfile.TemporaryDirectory(prefix="quest-e2e-") as tmp:
        work = Path(tmp)
        with private_mysql(work) as (sql, base_env):
            port1 = free_port()
            with child([binary, "gamesvr", str(port1), str(ROOT / "scripts")], cwd=work, env=base_env) as srv1:
                wait_server_ready(port1, srv1, work)
                with websocket(srv1, (HOST, port1)) as conn:
                    login = request(conn, protoc, 2001, "Register", 'server_id: 1 account: "quest_hero" password: "pass123456" name: "任务小象"')
                    uid = number(login, "user_id")

                    # 1) 登录后每日打卡(1001)立即可领
                    qlist = request(conn, protoc, 2501, "QuestList", "")
                    assert "claimable_count: 1" in qlist and "daily_claimable: 1" in qlist, qlist

                    # 2) 单条领奖 1001 并核对背包金币+30、香蕉+2，且重复领奖被拒
                    c1 = request(conn, protoc, 2503, "ClaimQuest", "quest_id: 1001")
                    assert "quest_id: 1001" in c1 and "claimed: true" in c1, c1
                    bag1 = amounts(request(conn, protoc, 2301, "ItemList", ""))
                    assert bag1.get(1) == 30 and bag1.get(3001) == 2, bag1

                    dup_err = request_error(conn, protoc, 2503, "ClaimQuest", "quest_id: 1001")
                    assert "ERROR_QUEST_ALREADY_CLAIMED" in dup_err, dup_err

                    # 3) 踢馆通关第 1 关（若有升级盲盒则自动领悟）
                    pve_won = False
                    for _ in range(5):
                        pve = request(conn, protoc, 2103, "PveChallenge", "stage_id: 1")
                        for opt in re.findall(r"option_ids: (\d+)", pve)[:1]:
                            request(conn, protoc, 2105, "ChooseUpgrade", f"chosen_id: {opt}")
                        if "winner_side: 1" in pve:
                            pve_won = True
                            break
                    assert pve_won, "failed to clear stage 1 within 5 attempts"

                    # 4) 查询任务列表，应至少可领 1002(闯关热身) 与 3001(初出茅庐)
                    qlist2 = request(conn, protoc, 2501, "QuestList", "")
                    assert number(qlist2, "claimable_count") >= 2, qlist2

                    gold_before = amounts(request(conn, protoc, 2301, "ItemList", "")).get(1, 0)
                    claim_all = request(conn, protoc, 2505, "ClaimAllQuests", "category: 0")
                    assert "claimed_quest_ids: 1002" in claim_all and "claimed_quest_ids: 3001" in claim_all, claim_all
                    assert "claimable_count:" not in claim_all or number(claim_all, "claimable_count") == 0, claim_all

                    gold_after = amounts(request(conn, protoc, 2301, "ItemList", "")).get(1, 0)
                    assert gold_after >= gold_before + 150, f"before={gold_before} after={gold_after}"

                srv1.terminate()
                srv1.wait(timeout=15)

            # 5) 核对 d_user_quest 已落库
            cnt = int(sql(f"SELECT COUNT(*) FROM game_svr_db.d_user_quest WHERE user_id={uid} AND claimed_at > 0"))
            assert cnt >= 3, f"expected >= 3 persisted quest claim rows, got {cnt}"

            # 6) 重启重登后，已领状态保持且禁止重领
            port2 = free_port()
            with child([binary, "gamesvr", str(port2), str(ROOT / "scripts")], cwd=work, env=base_env) as srv2:
                wait_server_ready(port2, srv2, work)
                with websocket(srv2, (HOST, port2)) as conn2:
                    request(conn2, protoc, 2003, "Login", 'server_id: 1 account: "quest_hero" password: "pass123456"')
                    qlist3 = request(conn2, protoc, 2501, "QuestList", "")
                    assert "claimable_count:" not in qlist3 or number(qlist3, "claimable_count") == 0, qlist3
                    err_ach = request_error(conn2, protoc, 2503, "ClaimQuest", "quest_id: 3001")
                    assert "ERROR_QUEST_ALREADY_CLAIMED" in err_ach, err_ach
                    err_daily = request_error(conn2, protoc, 2503, "ClaimQuest", "quest_id: 1001")
                    assert "ERROR_QUEST_ALREADY_CLAIMED" in err_daily, err_daily
                    bag_final = amounts(request(conn2, protoc, 2301, "ItemList", ""))
                    assert bag_final.get(1) == gold_after, bag_final

                srv2.terminate()
                srv2.wait(timeout=15)

    print("=== ALL QUEST E2E TESTS PASSED ===")


if __name__ == "__main__":
    main()
