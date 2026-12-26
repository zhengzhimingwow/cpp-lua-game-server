"""单服排行榜与周期发奖端到端实库联调：python3 tests/test_rank_e2e.py <game_server> <protoc>。

使用独立临时 MySQL + 真实 WebSocket 二进制 Protobuf（2401~2408），覆盖：
1. 创角/踢馆/升级/PvP 首胜实时上榜与查询（含同日同对手去重、版本校验）
2. 跨截止时间重启补结（单条多行 INSERT 写入 d_rank_reward、离线获奖红点）
3. 手动原子领奖（UPDATE d_user_item JOIN d_rank_reward）、重复领奖拒绝、
   领奖后继续战斗获取金币自动存盘不覆盖、重登后金币与已领状态持久化核对
"""
import os
from pathlib import Path
import re
import socket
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
    import subprocess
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
    err = subprocess.run(
        [protoc, "-I", ROOT / "proto", "--decode=game.client.S2C_Error", "client/messages.proto"],
        input=body[MSG_ID.size:], stdout=subprocess.PIPE, check=True, timeout=5,
    ).stdout.decode()
    return err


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

    with tempfile.TemporaryDirectory(prefix="rank-e2e-") as tmp:
        work = Path(tmp)
        with private_mysql(work) as (sql, base_env):
            now = int(time.time())
            # 1) 首次启动：开服时间设为当前时刻（所有开服期均在进行中）
            port1 = free_port()
            env1 = dict(base_env, GAME_SERVER_OPEN_AT=str(now - 60))
            with child([binary, "gamesvr", str(port1), str(ROOT / "scripts")], cwd=work, env=env1) as srv1:
                wait_server_ready(port1, srv1, work)
                with websocket(srv1, (HOST, port1)) as conn_a, websocket(srv1, (HOST, port1)) as conn_b:
                    # 注册并登录两名玩家：alpha 与 beta
                    pa = request(conn_a, protoc, 2001, "Register", 'server_id: 1 account: "alpha" password: "pass123456" name: "阿青"')
                    pb = request(conn_b, protoc, 2001, "Register", 'server_id: 1 account: "beta" password: "pass123456" name: "小橙"')
                    uid_a = number(pa, "user_id")
                    uid_b = number(pb, "user_id")

                    # alpha 打通第 1 关（重试直到首通，保证进入踢馆榜）
                    pve_won = False
                    for _ in range(5):
                        pve = request(conn_a, protoc, 2103, "PveChallenge", "stage_id: 1")
                        assert "replay {" in pve
                        m_opt = re.findall(r"option_ids: (\d+)", pve)
                        for opt in m_opt[:1]:
                            request(conn_a, protoc, 2105, "ChooseUpgrade", f"chosen_id: {opt}")
                        if "winner_side: 1" in pve:
                            pve_won = True
                            break
                    assert pve_won, "alpha failed to clear stage 1 within 5 attempts"

                    # alpha 主动挑战真人 beta（重复挑战多次，验证同日同对手乐斗周榜最多记 1 分）
                    pvp_won = False
                    for _ in range(3):
                        r_pvp = request(conn_a, protoc, 2203, "PvpChallenge", f"target_uid: {uid_b}")
                        if "winner_side: 1" in r_pvp:
                            pvp_won = True
                        m_opt2 = re.findall(r"option_ids: (\d+)", r_pvp)
                        for opt in m_opt2[:1]:
                            request(conn_a, protoc, 2105, "ChooseUpgrade", f"chosen_id: {opt}")
                    # 查询排行榜期次与踢馆实时榜
                    periods = request(conn_a, protoc, 2401, "RankPeriods", "")
                    assert "board_id: 1" in periods and "board_id: 3" in periods and "board_id: 4" in periods
                    pve_live = request(conn_a, protoc, 2403, "RankList", "board_id: 3 period_id: 1 page: 1")
                    assert "ranked: true" in pve_live and "rank_no: 1" in pve_live
                    if pvp_won:
                        pvp_live = request(conn_a, protoc, 2403, "RankList", "board_id: 4 page: 1")
                        assert "score: 1" in pvp_live

                srv1.terminate()
                srv1.wait(timeout=15)

            # 核对 d_rank_entry 已持久化落库
            cnt_entry = int(sql("SELECT COUNT(*) FROM game_svr_db.d_rank_entry WHERE server_id=1 AND score_type=3"))
            assert cnt_entry >= 1, f"expected persisted PVE rank entry, got {cnt_entry}"

            # 2) 跨截止时间重启：模拟 10 天后重启（开服时间与历史达成时间同向前移 10 天，使第 1 期全部到期），触发启服自动补结！
            # 同时把零金币账号 beta 的战力门槛调至 650，以便在 srv2 验证无金币行账号首次领奖自动补建零行 + 原子入账
            sql("UPDATE game_svr_db.d_rank_entry SET reached_at = reached_at - 864000")
            sql(f"UPDATE game_svr_db.d_rank_entry SET score = 650 WHERE server_id=1 AND score_type=1 AND user_id={uid_b}")
            port2 = free_port()
            env2 = dict(base_env, GAME_SERVER_OPEN_AT=str(now - 10 * 86400))
            with child([binary, "gamesvr", str(port2), str(ROOT / "scripts")], cwd=work, env=env2) as srv2:
                wait_server_ready(port2, srv2, work)
                # 等待异步补结与奖励邮件落库（一般 < 200ms）
                deadline = time.monotonic() + 8
                while time.monotonic() < deadline:
                    rw_cnt = int(sql("SELECT COUNT(*) FROM game_svr_db.d_rank_reward WHERE server_id=1 AND board_id=3 AND period_id=1"))
                    mail_cnt = int(sql(f"SELECT COUNT(*) FROM game_svr_db.d_mail WHERE user_id={uid_a} AND source_key='rank:1:3:1'"))
                    if rw_cnt > 0 and mail_cnt > 0:
                        break
                    time.sleep(0.05)
                assert rw_cnt == 1, f"expected 1 settled PVE reward row, got {rw_cnt}"
                assert mail_cnt == 1, f"expected 1 settled PVE reward mail, got {mail_cnt}"
                # 验证 d_rank_reward 写入名次与金额，d_mail 写入 3000 金币附件且未领
                gold_row = sql("SELECT rank_no, gold FROM game_svr_db.d_rank_reward WHERE server_id=1 AND board_id=3 AND period_id=1")
                assert gold_row == "1\t3000", f"unexpected reward row: {gold_row}"
                mail_row = sql(f"SELECT mail_type, attachments_csv, is_read, claimed_at FROM game_svr_db.d_mail WHERE user_id={uid_a} AND source_key='rank:1:3:1'")
                assert mail_row == "2\t1:3000\t0\t0", f"unexpected mail row: {mail_row}"

                # 重登 alpha：邮箱红点、未领防删、单封领奖、防重领、战后存盘不覆盖、删邮清理！
                with websocket(srv2, (HOST, port2)) as conn_a:
                    request(conn_a, protoc, 2003, "Login", 'server_id: 1 account: "alpha" password: "pass123456"')
                    items_before = amounts(request(conn_a, protoc, 2301, "ItemList", ""))
                    gold_before = items_before[1]

                    mlist = request(conn_a, protoc, 2601, "MailList", "")
                    assert number(mlist, "claimable_count") >= 1
                    assert number(mlist, "red_count") >= 1
                    m_pve_id = int(sql(f"SELECT mail_id FROM game_svr_db.d_mail WHERE user_id={uid_a} AND source_key='rank:1:3:1'"))

                    # 未领附件不允许删除
                    err_del = request_error(conn_a, protoc, 2609, "MailDelete", f"mail_id: {m_pve_id}")
                    assert "ERROR_MAIL_HAS_ATTACHMENT" in err_del, err_del

                    # 领取踢馆榜第 1 期 3000 金币邮件
                    claimed = request(conn_a, protoc, 2605, "MailClaim", f"mail_id: {m_pve_id}")
                    assert "quantity: 3000" in claimed, claimed

                    # 重复领取必须返回 ERROR_MAIL_ALREADY_CLAIMED (253)
                    err_dup = request_error(conn_a, protoc, 2605, "MailClaim", f"mail_id: {m_pve_id}")
                    assert "ERROR_MAIL_ALREADY_CLAIMED" in err_dup, err_dup

                    items_after = amounts(request(conn_a, protoc, 2301, "ItemList", ""))
                    assert items_after[1] == gold_before + 3000

                    # 领奖后再打一局 PVE 获得战斗金币，确认 autosave 增量建立在已领 3000 金币基线之上
                    request(conn_a, protoc, 2103, "PveChallenge", "stage_id: 1")
                    items_post_battle = amounts(request(conn_a, protoc, 2301, "ItemList", ""))
                    assert items_post_battle[1] > gold_before + 3000
                    expected_final_gold = items_post_battle[1]

                    # 已领邮件可正常删除
                    del_res = request(conn_a, protoc, 2609, "MailDelete", f"mail_id: {m_pve_id}")
                    assert f"deleted_mail_ids: {m_pve_id}" in del_res, del_res

                # 验证零金币账号（beta 从未打过架，d_user_item 尚无金币行）通过邮箱一键领奖正常建行入账
                beta_rows_before = int(sql(f"SELECT COUNT(*) FROM game_svr_db.d_user_item WHERE user_id={uid_b} AND item_id=1"))
                assert beta_rows_before == 0, f"expected beta to have no gold row yet, got {beta_rows_before}"
                with websocket(srv2, (HOST, port2)) as conn_b:
                    request(conn_b, protoc, 2003, "Login", 'server_id: 1 account: "beta" password: "pass123456"')
                    b_mails = request(conn_b, protoc, 2601, "MailList", "")
                    assert number(b_mails, "claimable_count") >= 1, b_mails
                    b_claimed = request(conn_b, protoc, 2607, "MailClaimAll", "")
                    assert "claimed_mail_ids:" in b_claimed, b_claimed
                    b_items = amounts(request(conn_b, protoc, 2301, "ItemList", ""))
                    beta_expected_gold = b_items[1]
                    assert beta_expected_gold >= 2000, beta_expected_gold

                srv2.terminate()
                srv2.wait(timeout=15)

            # 3) 再次重启，验证已删除的踢馆榜奖励邮件不会在启服时重复补发
            port3 = free_port()
            with child([binary, "gamesvr", str(port3), str(ROOT / "scripts")], cwd=work, env=env2) as srv3:
                wait_server_ready(port3, srv3, work)
                time.sleep(0.3)
                srv3.terminate()
                srv3.wait(timeout=15)

            # 4) 停服落盘后直接核对 MySQL 最终金币与邮件状态
            db_gold = int(sql(f"SELECT quantity FROM game_svr_db.d_user_item WHERE user_id={uid_a} AND item_id=1"))
            assert db_gold == expected_final_gold, (db_gold, expected_final_gold)
            db_alpha_pve_mail = int(sql(f"SELECT COUNT(*) FROM game_svr_db.d_mail WHERE user_id={uid_a} AND source_key='rank:1:3:1'"))
            assert db_alpha_pve_mail == 0, f"deleted mail must not resurrect on restart: {db_alpha_pve_mail}"
            db_gold_b = int(sql(f"SELECT quantity FROM game_svr_db.d_user_item WHERE user_id={uid_b} AND item_id=1"))
            assert db_gold_b == beta_expected_gold, (db_gold_b, beta_expected_gold)

    print("=== ALL RANK + MAIL E2E MYSQL + WEBSOCKET TESTS PASSED ===")


if __name__ == "__main__":
    main()
