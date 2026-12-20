#!/usr/bin/env python3
"""正式账号系统端到端集成测试（真实临时 MySQL + 真实 game_server + 二进制 WebSocket）。

覆盖：
1. C2S_Register 注册创角 + MySQL d_account 仅存加盐 PBKDF2 哈希与 SHA-256 令牌哈希（无明文）
2. 重复注册拒绝 (ERROR_ACCOUNT_EXISTS)
3. 错密码拒绝 (ERROR_INVALID_CREDENTIALS) + 5次失败限频锁定 (ERROR_AUTH_RATE_LIMITED) 且不踢在线连接
4. 同账号异地顶号互踢：旧连接收到 S2C_Kicked(KICK_DUPLICATE_LOGIN) 并关闭，旧连接未刷盘金币/进度完整落盘给新连接
5. C2S_TokenLogin 自动免密重连 + 单次令牌轮换（旧令牌立即失效 ERROR_TOKEN_EXPIRED）
6. C2S_Logout(revoke_token=true) 作废服务端令牌且不断开 WebSocket，同连接立即切换账号注册登录
7. 重启后历史遗留 d_user 角色（无 d_account 记录）可通过 C2S_Register 无缝认领，等级与进度零丢失
"""
from pathlib import Path
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_client_protocol import BINARY, CLOSE, HOST, ROOT, frame, message, read_message, server_logs, websocket
from test_game_config import amounts, child, number, private_mysql, request


def proto(protoc, mode, msg_name, data):
    return subprocess.run(
        [protoc, "-I", ROOT / "proto", f"--{mode}=game.client.{msg_name}", "client/messages.proto"],
        input=data, stdout=subprocess.PIPE, check=True, timeout=5,
    ).stdout


def free_port():
    with socket.socket() as s:
        s.bind((HOST, 0))
        return s.getsockname()[1]


def request_error(conn, protoc, msg_id, name, fields=""):
    sock, reader = conn
    body = proto(protoc, "encode", f"C2S_{name}", fields.encode()) if fields else b""
    sock.sendall(frame(message(msg_id, body)))
    opcode, payload = read_message(reader)
    assert opcode == BINARY, (opcode, payload)
    got_id = struct.unpack(">H", payload[:2])[0]
    assert got_id == 1, f"expected S2C_Error(1), got msg_id={got_id}"
    return proto(protoc, "decode", "S2C_Error", payload[2:]).decode()


def wait_server_ready(port, server, work):
    deadline = time.monotonic() + 15
    while server.poll() is None and time.monotonic() < deadline:
        try:
            with socket.create_connection((HOST, port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.05)
    raise RuntimeError(f"game_server did not listen on {port}:\n{server_logs(work)}")


def extract_str(text, field):
    m = re.search(rf'{field}: "([^"]*)"', text)
    assert m, f"missing string field {field} in:\n{text}"
    return m.group(1)


def main():
    binary = str(Path(sys.argv[1]).resolve())
    protoc = str(Path(sys.argv[2]).resolve())
    root = Path(__file__).resolve().parent.parent

    with tempfile.TemporaryDirectory(prefix="auth-e2e-") as tmp:
        work = Path(tmp)
        with private_mysql(work) as (sql, base_env):
            port1 = free_port()
            with child([binary, "gamesvr", str(port1), str(root / "scripts")], cwd=work, env=base_env) as srv1:
                wait_server_ready(port1, srv1, work)

                # 1) 注册 alice + 校验 MySQL d_account 存储形态（无明文密码/令牌）
                with websocket(srv1, (HOST, port1)) as conn_a:
                    reg = request(
                        conn_a, protoc, 2001, "Register",
                        'server_id: 1 account: "alice_e2e" password: "MySecretPassword!" name: "爱丽丝"'
                    )
                    assert "is_new_user: true" in reg, reg
                    tok_a = extract_str(reg, "session_token")
                    assert len(tok_a) == 64, tok_a

                    db_row = sql(
                        "SELECT LENGTH(password_salt), LENGTH(password_hash), LENGTH(token_hash), "
                        "password_hash, token_hash, status FROM game_svr_db.d_account WHERE account='alice_e2e'"
                    ).split("\t")
                    assert db_row[0] == "32" and db_row[1] == "64" and db_row[2] == "64", db_row
                    assert "MySecretPassword!" not in db_row[3] and tok_a != db_row[4], db_row
                    assert db_row[5] == "0", db_row

                    # 2) 重复注册被拒，错密码 5 次后第 6 次触发限频，同时 conn_a 保持在线
                    with websocket(srv1, (HOST, port1)) as probe:
                        dup = request_error(
                            probe, protoc, 2001, "Register",
                            'server_id: 1 account: "alice_e2e" password: "OtherPassword1" name: "重复"'
                        )
                        assert "ERROR_ACCOUNT_EXISTS" in dup, dup

                        for _ in range(5):
                            bad = request_error(
                                probe, protoc, 2003, "Login",
                                'server_id: 1 account: "alice_e2e" password: "WrongPassword!"'
                            )
                            assert "ERROR_INVALID_CREDENTIALS" in bad, bad

                        rl = request_error(
                            probe, protoc, 2003, "Login",
                            'server_id: 1 account: "alice_e2e" password: "MySecretPassword!"'
                        )
                        assert "ERROR_AUTH_RATE_LIMITED" in rl, rl

                    # conn_a 仍可正常业务交互
                    info = request(conn_a, protoc, 2101, "FighterInfo", "")
                    assert number(info, "user_id") == number(reg, "user_id"), info

                # 3) 同账号异地顶号互踢 + 脏数据零回档验证
                with websocket(srv1, (HOST, port1)) as conn_k1:
                    rk = request(
                        conn_k1, protoc, 2001, "Register",
                        'server_id: 1 account: "kick_hero" password: "KickPassword1" name: "顶号测试象"'
                    )
                    tok1 = extract_str(rk, "session_token")
                    # 在旧连接打一局 PVE 赢取金币（此刻尚在 autosave 缓冲，未到定时刷盘）
                    request(conn_k1, protoc, 2103, "PveChallenge", "stage_id: 1")
                    gold_k1 = amounts(request(conn_k1, protoc, 2301, "ItemList", "")).get(1, 0)
                    assert gold_k1 > 0, gold_k1

                    with websocket(srv1, (HOST, port1)) as conn_k2:
                        lg2 = request(
                            conn_k2, protoc, 2003, "Login",
                            'server_id: 1 account: "kick_hero" password: "KickPassword1"'
                        )
                        assert "is_new_user: true" not in lg2, lg2
                        tok2 = extract_str(lg2, "session_token")
                        assert len(tok2) == 64 and tok2 != tok1

                        # 校验旧连接 conn_k1 先收到 S2C_Kicked(2009) 再收到 WebSocket CLOSE
                        opcode, payload = read_message(conn_k1[1])
                        assert opcode == 2 and struct.unpack(">H", payload[:2])[0] == 2009, (opcode, payload[:2])
                        kicked_txt = proto(protoc, "decode", "S2C_Kicked", payload[2:]).decode()
                        assert "KICK_DUPLICATE_LOGIN" in kicked_txt, kicked_txt
                        close_op, _ = read_message(conn_k1[1])
                        assert close_op == CLOSE, close_op

                        # 校验新连接 conn_k2 完整继承旧连接刚赢到的金币（零回档）
                        gold_k2 = amounts(request(conn_k2, protoc, 2301, "ItemList", "")).get(1, 0)
                        assert gold_k2 == gold_k1, (gold_k2, gold_k1)

                # 4) Token 免密重连 + 旧令牌立即失效 + 单次轮换
                with websocket(srv1, (HOST, port1)) as conn_k3:
                    # 旧令牌 tok1 已失效
                    err_old = request_error(
                        conn_k3, protoc, 2005, "TokenLogin",
                        f'server_id: 1 account: "kick_hero" session_token: "{tok1}"'
                    )
                    assert "ERROR_TOKEN_EXPIRED" in err_old, err_old

                    # 当前令牌 tok2 免密登录成功并轮换出 tok3
                    tl = request(
                        conn_k3, protoc, 2005, "TokenLogin",
                        f'server_id: 1 account: "kick_hero" session_token: "{tok2}"'
                    )
                    tok3 = extract_str(tl, "session_token")
                    assert len(tok3) == 64 and tok3 != tok2

                    # 5) C2S_Logout(revoke_token=true) 作废服务端令牌且不断开连接，同连接立刻切号注册新账号
                    lo = request(conn_k3, protoc, 2007, "Logout", "revoke_token: true")
                    assert number(lo, "server_time") > 0, lo

                    db_tok = sql(
                        "SELECT LENGTH(token_hash), token_expire_at FROM game_svr_db.d_account WHERE account='kick_hero'"
                    )
                    assert db_tok == "0\t0", repr(db_tok)

                    # 退出后未登录，查询角色被拒；被作废的 tok3 也无法重连
                    err_unauth = request_error(conn_k3, protoc, 2101, "FighterInfo", "")
                    assert "ERROR_NOT_LOGGED_IN" in err_unauth, err_unauth

                    err_revoked = request_error(
                        conn_k3, protoc, 2005, "TokenLogin",
                        f'server_id: 1 account: "kick_hero" session_token: "{tok3}"'
                    )
                    assert "ERROR_TOKEN_EXPIRED" in err_revoked, err_revoked

                    # 同一条 WebSocket 连接立即切号注册 bob_switch
                    sw = request(
                        conn_k3, protoc, 2001, "Register",
                        'server_id: 1 account: "bob_switch" password: "SwitchPass1" name: "切号小象"'
                    )
                    assert 'account: "bob_switch"' in sw and "is_new_user: true" in sw, sw

                srv1.terminate()
                srv1.wait(timeout=15)

            # 6) 模拟停服前已存在的历史 DevLogin 角色（有 d_user 但无 d_account），重启后注册同名账号无缝认领
            now_ts = int(time.time())
            sql(f"""
                USE game_svr_db;
                INSERT INTO d_user (user_id, server_id, account, name, species_id, level, exp, combat_power, power_ver, create_time, updated_at)
                VALUES (990001, 1, 'legacy_ecs_01', '元老团团', 7, 4, 15, 520, 1, {now_ts}, {now_ts});
                INSERT INTO d_user_fighter (user_id, stamina, stamina_updated_at, pve_max_cleared, base_hp_max, base_str, base_agi, base_spd, updated_at)
                VALUES (990001, 90, {now_ts}, 2, 160, 16, 15, 14, {now_ts});
                INSERT INTO d_user_arsenal (user_id, entry_id, entry_type, obtained_at)
                VALUES (990001, 1001, 1, {now_ts});
            """)

            port2 = free_port()
            with child([binary, "gamesvr", str(port2), str(root / "scripts")], cwd=work, env=base_env) as srv2:
                wait_server_ready(port2, srv2, work)
                with websocket(srv2, (HOST, port2)) as conn_leg:
                    claimed = request(
                        conn_leg, protoc, 2001, "Register",
                        'server_id: 1 account: "legacy_ecs_01" password: "ClaimPassword1" name: ""'
                    )
                    assert "is_new_user: true" not in claimed, claimed
                    assert number(claimed, "user_id") == 990001, claimed
                    assert number(claimed, "level") == 4, claimed
                    assert number(claimed, "pve_max_cleared") == 2, claimed

                srv2.terminate()
                srv2.wait(timeout=15)

    print("=== ALL AUTH E2E TESTS PASSED ===")


if __name__ == "__main__":
    main()
