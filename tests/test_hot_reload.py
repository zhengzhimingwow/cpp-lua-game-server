"""Lua 热更新端到端测试：v1 -> 热更 v2（状态保留） -> 语法错误回滚。
用法：先启动 ./build/game_server gamesvr 19002，再运行 python3 tests/test_hot_reload.py
"""
import socket
import struct

PORT = 19002


def pack(msg_id, payload: bytes) -> bytes:
    body = struct.pack(">H", msg_id) + payload
    return struct.pack(">I", len(body)) + body


def recv_exact(sock, n: int) -> bytes:
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("closed")
        buf += chunk
    return buf


def recv_frame(sock):
    (body_len,) = struct.unpack(">I", recv_exact(sock, 4))
    body = recv_exact(sock, body_len)
    (msg_id,) = struct.unpack(">H", body[:2])
    return msg_id, body[2:]


handler_path = "scripts/gamesvr/handler.lua"
orig_code = open(handler_path, "r").read()

try:
    s = socket.create_connection(("127.0.0.1", PORT), timeout=3)

    s.sendall(pack(1001, b"hello"))
    r = recv_frame(s)
    print("Step 1 (v1):", r)
    assert r == (1001, b"v1:count=1:hello")

    open(handler_path, "w").write(orig_code.replace("v1:count=%d:%s", "v2_HOTFIX:count=%d:%s"))
    s.sendall(pack(9999, b"gamesvr.handler"))
    r = recv_frame(s)
    print("Step 2 (reload v2):", r)
    assert r == (9999, b"reload_ok")

    s.sendall(pack(1001, b"after_reload"))
    r = recv_frame(s)
    print("Step 3 (v2 active, state preserved):", r)
    assert r == (1001, b"v2_HOTFIX:count=3:after_reload")

    open(handler_path, "w").write("local M = {} function broken( end return M")
    s.sendall(pack(9999, b"gamesvr.handler"))
    r = recv_frame(s)
    print("Step 4 (syntax error rollback):", r)
    assert r == (9999, b"reload_fail:syntax_error")

    s.sendall(pack(1001, b"still_v2"))
    r = recv_frame(s)
    print("Step 5 (still v2 after failed reload):", r)
    assert r == (1001, b"v2_HOTFIX:count=5:still_v2")

    s.close()
    print("=== ALL LUA & HOT-RELOAD TESTS PASSED ===")
finally:
    open(handler_path, "w").write(orig_code)
