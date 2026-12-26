"""WebSocket 端到端测试：python3 tests/test_client_protocol.py <game_server> <protoc>。无需数据库。"""
import ast
import base64
from contextlib import contextmanager
import hashlib
from http.client import parse_headers
import os
from pathlib import Path
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
HOST = "127.0.0.1"
MSG_ID = struct.Struct(">H")
MAX_MESSAGE = 1024 * 1024
CONTINUATION, TEXT, BINARY, CLOSE, PING, PONG = 0, 1, 2, 8, 9, 10
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def message(msg_id, payload=b""):
    return MSG_ID.pack(msg_id) + payload


def frame(payload, opcode=BINARY, *, final=True, masked=True):
    size = len(payload)
    header = bytearray([opcode | (0x80 if final else 0), 0x80 if masked else 0])
    if size < 126:
        header[1] |= size
    else:
        header[1] |= 126 if size <= 65535 else 127
        header += struct.pack(">H" if size <= 65535 else ">Q", size)
    if masked:
        key = os.urandom(4)
        header += key
        payload = bytes(b ^ key[i % 4] for i, b in enumerate(payload))
    return bytes(header) + payload


def read_message(reader):
    # 服务端不加掩码。大回包可以分帧，控制帧必须独立且长度不超过 125 字节。
    opcode = None
    body = bytearray()
    while True:
        header = reader.read(2)
        if not header:
            raise EOFError("WebSocket closed")
        flags, size = header
        assert not flags & 0x70 and not size & 0x80, header
        if opcode is None:
            opcode = flags & 0x0F
            assert opcode in (BINARY, CLOSE, PONG), opcode
        else:
            assert flags & 0x0F == CONTINUATION
        if opcode in (CLOSE, PONG):
            assert flags & 0x80 and size <= 125
        if size in (126, 127):
            size = int.from_bytes(reader.read(2 if size == 126 else 8), "big")
        assert len(body) + size <= MAX_MESSAGE
        chunk = reader.read(size)
        assert len(chunk) == size
        body += chunk
        if flags & 0x80:
            return opcode, bytes(body)


def connect(server, address):
    deadline = time.monotonic() + 5
    while server.poll() is None and time.monotonic() < deadline:
        try:
            return socket.create_connection(address, timeout=3)
        except ConnectionRefusedError:
            time.sleep(0.02)
    raise RuntimeError(f"server did not start, exit code {server.poll()}")


@contextmanager
def websocket(server, address):
    with connect(server, address) as sock, sock.makefile("rb") as reader:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        sock.sendall((
            f"GET / HTTP/1.1\r\nHost: {address[0]}:{address[1]}\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        ).encode("ascii"))
        status = reader.readline(1024)
        assert status.split()[:2] == [b"HTTP/1.1", b"101"], status
        headers = parse_headers(reader)
        digest = hashlib.sha1((key + WS_GUID).encode("ascii")).digest()
        assert headers["Sec-WebSocket-Accept"] == base64.b64encode(digest).decode("ascii")
        assert headers["Upgrade"].lower() == "websocket"
        assert "upgrade" in [s.strip().lower() for s in headers["Connection"].split(",")]
        yield sock, reader


def check_rejections(server, address):
    # 普通 HTTP 请求没有完成 WS 升级，不能创建 Lua 会话。
    with connect(server, address) as sock, sock.makefile("rb") as reader:
        sock.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        assert reader.readline(1024).startswith(b"HTTP/1.1 4")

    # 拒绝后连接不可复用，每个用例独立握手。允许 Close 帧或直接断开，不允许超时。
    for invalid in (
        frame(b"text", TEXT),
        frame(b"\x01"),
        frame(message(1103), masked=False),
        frame(message(1101, bytes(MAX_MESSAGE + 1 - MSG_ID.size))),
    ):
        with websocket(server, address) as (sock, reader):
            try:
                sock.sendall(invalid)
                opcode, _ = read_message(reader)
                assert opcode == CLOSE, opcode
            except (EOFError, ConnectionError):
                pass


def server_logs(work):
    paths = sorted((work / "logs").glob("gamesvr_*.log"))
    return "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in paths)


def exercise(sock, reader, protoc, server, work):
    # 客户端只认识公开协议，编解码交给 protoc，不共享服务端绑定。
    def codec(mode, name, payload):
        return subprocess.run(
            [protoc, "-I", ROOT / "proto", f"--{mode}=game.client.{name}", "client/messages.proto"],
            input=payload, stdout=subprocess.PIPE, check=True, timeout=5,
        ).stdout

    def receive(expected_id, name):
        opcode, body = read_message(reader)
        assert opcode == BINARY and len(body) >= MSG_ID.size, (opcode, len(body))
        msg_id, = MSG_ID.unpack_from(body)
        assert msg_id == expected_id, (msg_id, expected_id)
        text = codec("decode", name, body[MSG_ID.size:]).decode()
        return dict(line.split(": ", 1) for line in text.splitlines())

    def check_echo(data, count):
        reply = receive(1102, "S2C_Echo")
        assert ast.literal_eval("b" + reply["data"]) == data and int(reply["count"]) == count, reply

    def check_pong(sent_ms):
        reply = receive(1104, "S2C_Pong")
        assert int(reply["nonce"]) == nonce, reply
        assert sent_ms <= int(reply["server_time_ms"]) <= time.time_ns() // 1_000_000, reply

    def check_error(request_id, code):
        reply = receive(1, "S2C_Error")
        assert reply == {"request_id": str(request_id), "code": code}, reply

    echo = message(1101, codec("encode", "C2S_Echo", br'data: "hi\000\377"'))
    nonce = 2**53 + 1
    ping = message(1103, codec("encode", "C2S_Ping", f"nonce: {nonce}".encode()))

    # 消息号本身横跨两个分片。控制帧 Ping 必须立即收到 Pong，不能进入 Lua 计数。
    first = frame(echo[:1], final=False)
    sock.sendall(first[:-1])
    assert not select.select([sock], [], [], 0.05)[0]
    sock.sendall(first[-1:] + frame(b"mid\x00", PING))
    control = read_message(reader)
    assert control == (PONG, b"mid\x00"), control
    sent_ms = time.time_ns() // 1_000_000
    sock.sendall(frame(echo[1:], CONTINUATION) + frame(ping))
    check_echo(b"hi\x00\xff", 1)
    check_pong(sent_ms)

    handler = work / "scripts/gamesvr/handler.lua"
    original = handler.read_text(encoding="utf-8")

    def reload_handler(changed, expected=True, request=echo):
        assert changed != original, "Echo handler changed, update the hot-reload fixture"
        handler.write_text(changed, encoding="utf-8")
        # 仅向本次测试启动的进程发信号，等主线程完成本次热更才继续请求。
        marker = "[HotReload] SIGHUP gamesvr.handler ok="
        previous = server_logs(work).count(marker)
        server.send_signal(signal.SIGHUP)
        deadline = time.monotonic() + 3
        while server.poll() is None and time.monotonic() < deadline:
            logs = server_logs(work)
            if logs.count(marker) > previous:
                result = logs.rsplit(marker, 1)[1].splitlines()[0]
                assert result == str(int(expected)), logs
                if request is not None:
                    sock.sendall(frame(request))
                return
            time.sleep(0.01)
        raise RuntimeError(f"SIGHUP did not complete, exit code {server.poll()}\n{server_logs(work)}")

    def reload_echo(expression):
        reload_handler(original.replace("data = req.data", "data = " + expression, 1))

    reload_echo('"new:" .. req.data')
    check_echo(b"new:hi\x00\xff", 3)

    # 缺失处理器及语法错误都必须保留上次成功注册的处理器和会话。
    reload_handler(original.replace("C2S_Echo", "C2S_Ehco"), expected=False)
    check_echo(b"new:hi\x00\xff", 4)
    reload_handler("return {", expected=False)
    check_echo(b"new:hi\x00\xff", 5)
    reload_handler(original.replace("M.on_close", "M.old_close"), expected=False)
    check_echo(b"new:hi\x00\xff", 6)

    for msg_id, payload, code in [
        (65535, b"", "ERROR_UNKNOWN_MESSAGE"),
        (1101, echo[MSG_ID.size:-1], "ERROR_INVALID_PAYLOAD"),
        (1101, b"", "ERROR_INVALID_ARGUMENT"),
        (1104, codec("encode", "S2C_Pong", b"nonce: 7"), "ERROR_WRONG_DIRECTION"),
    ]:
        sock.sendall(frame(message(msg_id, payload)))
        check_error(msg_id, code)

    for expression in ("123", 'error("test handler failure")'):
        reload_echo(expression)
        check_error(1101, "ERROR_INTERNAL")

    server.send_signal(signal.SIGUSR2)
    deadline = time.monotonic() + 3
    detail = "[Monitor][Message] scope=total id=1101 name=C2S_Echo count=9 errors=4 "
    while time.monotonic() < deadline and detail not in server_logs(work):
        time.sleep(0.01)
    logs = server_logs(work)
    assert detail in logs, logs
    summary = next(line for line in logs.splitlines() if "[Monitor] scope=total " in line)
    assert "sessions=1 online=0" in summary and "db_enabled=0 db_pending=0" in summary, summary

    # 在下一次模块加载时检查前 5 次成功和 4 次失败，不让统计检查本身计入 Echo。
    inspect_stats = """
    do
        assert(cpp.MessageId.C2S_Echo == 1101 and cpp.MessageId.S2C_Error == 1)
        assert(not cpp.send_proto(1, "C2S_Ping", {}))
        assert(not cpp.send_proto(1, "game.internal.shared_item.v1.CostOrder", {}))
        local stats = cpp.message_stats()
        local e = assert(stats[1101])
        assert(e.count == 9 and e.errors == 4)
        assert(e.total_us >= e.max_us and e.max_us >= 0)
        assert(stats[0].count == 1 and stats[0].errors == 1 and stats[65535] == nil)
        e.count = -1
        assert(cpp.message_stats()[1101].count == 9)
    end
    """
    sent_ms = time.time_ns() // 1_000_000
    reload_handler(inspect_stats + original, request=ping)
    check_pong(sent_ms)

    # 未定义的错误码不能直接发给客户端。下一次热更恢复为普通处理函数。
    reload_handler(original.replace('return "S2C_Echo",', 'return -1,', 1))
    check_error(1101, "ERROR_INTERNAL")
    slow = """
        local deadline = os.clock() + 0.06
        while os.clock() < deadline do end
    """
    sent_ms = time.time_ns() // 1_000_000
    reload_handler(original.replace('return "S2C_Pong",', slow + 'return "S2C_Pong",', 1),
                   request=ping)
    check_pong(sent_ms)

    # 跨越 WS 的 16 位长度边界，并验证服务端分片后的完整内容。
    data = b"x" * 90000
    sock.sendall(frame(message(1101, codec("encode", "C2S_Echo", b'data: "' + data + b'"'))))
    check_echo(data, 13)

    # 仅在临时脚本里让 Echo 挂起，验证同一连接的普通心跳仍直接分发。
    delayed = """
    local async = require("common.async")
    local ping = M.C2S_Ping
    function M.C2S_Ping(...)
        local _, main = coroutine.running()
        assert(main and async.pending() == 1)
        return ping(...)
    end
    function M.C2S_Echo(sess, req, conn_id)
        local started = async.run(conn_id, function()
            local count = sess.msg_count
            assert(async.sleep(50))
            assert(async.session() == sess)
            assert(cpp.send_proto(conn_id, "S2C_Echo", {data=req.data, count=count}))
        end)
        return started and cpp.ErrorCode.ERROR_OK or cpp.ErrorCode.ERROR_INTERNAL
    end
    return M
    """
    sent_ms = time.time_ns() // 1_000_000
    reload_handler(original.replace("return M\n", delayed), request=None)
    sock.sendall(frame(echo) + frame(ping))
    check_pong(sent_ms)
    check_echo(b"hi\x00\xff", 14)

    # 未启用数据库时连接和心跳仍然可用，注册/登录需返回可区分的错误；客户端发下行顶号消息被拒。
    register = codec("encode", "C2S_Register", b'server_id: 1 account: "offline" password: "secret123" name: "tuantuan"')
    sock.sendall(frame(message(2001, register)))
    check_error(2001, "ERROR_DB_DISABLED")
    sock.sendall(frame(message(2009, b"")))
    check_error(2009, "ERROR_WRONG_DIRECTION")

    sock.sendall(frame(struct.pack(">H", 1000), CLOSE))
    opcode, payload = read_message(reader)
    assert opcode == CLOSE and len(payload) != 1, (opcode, payload)


def check_shutdown(server, address):
    # 一个客户端完成关闭握手，另一个不应答。停服仍须限时完成并各触发一次下线。
    with websocket(server, address) as (sock, reader), websocket(server, address) as (_, stalled):
        server.terminate()
        for stream in (reader, stalled):
            opcode, payload = read_message(stream)
            assert opcode == CLOSE and payload[:2] == struct.pack(">H", 1001)
        sock.sendall(frame(struct.pack(">H", 1000), CLOSE))
        assert server.wait(timeout=3) == 0


def main(game_server, protoc):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GAME_")}
    env["GAME_LISTEN_HOST"] = HOST
    with tempfile.TemporaryDirectory() as work:
        work = Path(work)
        shutil.copytree(ROOT / "scripts", work / "scripts")
        with socket.socket() as probe:
            probe.bind((HOST, 0))
            address = probe.getsockname()
        command = [Path(game_server).resolve(), "gamesvr", str(address[1])]
        with subprocess.Popen(command, cwd=work, env=env) as server:
            try:
                with websocket(server, address) as (sock, reader):
                    exercise(sock, reader, protoc, server, work)
                check_rejections(server, address)
                check_shutdown(server, address)
            finally:
                if server.poll() is None:
                    server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    raise
            assert server.returncode == 0, server.returncode
        logs = server_logs(work)
        assert "[Protocol] Slow message" in logs and "id=1103 elapsed_us=" in logs
        assert logs.count("Session created conn_id=") == logs.count("Session closed conn_id=") == 7
    print("=== ALL CLIENT PROTOCOL TESTS PASSED ===")


if __name__ == "__main__":
    main(*sys.argv[1:])
