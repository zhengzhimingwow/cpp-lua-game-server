"""Lua 批量热更进程测试：python3 -B tests/test_hot_reload.py <game_server> <protoc>。"""
import os
from pathlib import Path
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


# 分别观察加载时、候选钩子中和发布后看到的依赖。后续单独更新依赖时，旧引用也要生效。
HANDLER = '''
local loaded = require("gamesvr.brawl").revision
local reloaded = "-"
function M.on_reload()
    reloaded = require("gamesvr.brawl").revision
end
function M.C2S_Echo(sess, req)
    local Event = require("common.event")
    local received = {}
    local ok, failed = Event.emit("test.ping", received)
    assert(failed == 0 and ok == #received and ok <= 1)
    local data = table.concat({M.revision, loaded, reloaded, brawl.revision,
                               require("gamesvr.brawl").revision, pvp.revision,
                               received[1] or "-", req.data}, "/")
    return "S2C_Echo", {data = data, count = sess.msg_count}
end
'''

# 闭包捕获发布时的版本。即使模块根表已更新，也能识别旧监听是否仍被调用。
LISTENER = '''
local revision = M.revision
M.events = M.events or {}
M.events["test.ping"] = function(received)
    received[#received + 1] = revision
end
'''


def stage(scripts, name, revision, extra=""):
    path = Path("gamesvr") / f"{name}.lua"
    source, tail, rest = (ROOT / "scripts" / path).read_text(encoding="utf-8").rpartition("\nreturn M")
    assert tail and not rest.strip(), path
    code = f'\nM.revision = "{revision}"\n' + (HANDLER if name == "handler" else "")
    (scripts / path).write_text(source + code + extra + tail + rest, encoding="utf-8")


def exercise(server, work, scripts, sock, reader, protoc):
    def codec(option, data):
        return subprocess.run(
            [protoc, "-I", ROOT / "proto", option, "client/messages.proto"],
            input=data, stdout=subprocess.PIPE, check=True, timeout=5,
        ).stdout

    echo = message(1101, codec("--encode=game.client.C2S_Echo", b'data: "ping"'))
    count = 0

    def check(expected):
        nonlocal count
        count += 1
        sock.sendall(frame(echo))
        opcode, body = read_message(reader)
        assert opcode == BINARY and MSG_ID.unpack_from(body) == (1102,), body
        reply = codec("--decode=game.client.S2C_Echo", body[MSG_ID.size:]).decode()
        assert reply.splitlines() == [f'data: "{expected}/ping"', f"count: {count}"], reply

    def reload_list(names, expected, ok=True):
        if names is None:
            sig, marker = signal.SIGHUP, "[HotReload] SIGHUP gamesvr.handler ok="
        else:
            (scripts / "reload.list").write_text(names, encoding="utf-8")
            sig, marker = signal.SIGUSR1, "[HotReload] SIGUSR1 ok="
        previous = server_logs(work).count(marker)
        server.send_signal(sig)
        deadline = time.monotonic() + 3
        while server.poll() is None and time.monotonic() < deadline:
            logs = server_logs(work)
            if logs.count(marker) > previous:
                assert logs.rsplit(marker, 1)[1].splitlines()[0] == str(int(ok)), logs
                check(expected)
                return
            time.sleep(0.01)
        raise AssertionError(f"{sig.name} did not complete, code={server.poll()}\n{server_logs(work)}")

    check("h0/b0/-/b0/b0/p0/-")
    stage(scripts, "handler", "h1")
    stage(scripts, "pvp", "p1")
    stage(scripts, "brawl", "b1", LISTENER)
    reload_list("# only brawl\r\n\r\n gamesvr.brawl  # 更新依赖\r\n", "h0/b0/-/b1/b1/p0/b1")

    # 清单顺序与依赖关系相反。候选 handler 在两个阶段都应看到 b2。
    stage(scripts, "brawl", "b2", LISTENER)
    batch = "gamesvr.handler\ngamesvr.brawl\n"
    reload_list(batch, "h1/b2/b2/b2/b2/p0/b2")
    stage(scripts, "brawl", "b3", LISTENER)
    stable = "h1/b2/b2/b3/b3/p0/b3"
    reload_list("gamesvr.brawl", stable)
    stage(scripts, "brawl", "bad", 'M.events = {["test.ping"] = 1}')
    reload_list("gamesvr.brawl", stable, ok=False)
    # 不能在热更时漏掉快照监听，也不能通过其他模块的钩子删掉它。
    stage(scripts, "pvp", "bad", 'M.events[EVENT.LEVEL_CHANGE] = nil')
    reload_list("gamesvr.pvp", stable, ok=False)
    stage(scripts, "pvp", "bad", 'M.on_player_login = 42')
    reload_list("gamesvr.pvp", stable, ok=False)
    stage(scripts, "player_items", "bad", 'M.on_player_load = nil')
    reload_list("gamesvr.player_items", stable, ok=False)
    stage(scripts, "player_items", "fixed")
    stage(scripts, "player_behavior", "bad", 'M.events[EVENT.PVE_SETTLED] = nil')
    reload_list("gamesvr.player_behavior", stable, ok=False)
    stage(scripts, "player_behavior", "fixed")
    stage(scripts, "pvp", "p1")
    stage(scripts, "handler", "bad", '''
function M.on_reload()
    pvp.events[require("gamesvr.events").PLAYER_LOGIN] = nil
end
''')
    reload_list("gamesvr.handler", stable, ok=False)
    stage(scripts, "handler", "bad", 'setmetatable(pvp.events, {__metatable = "locked"})')
    reload_list("gamesvr.handler", stable, ok=False)
    # 后续只重载 brawl 也要能通过 pvp 的全局复核，证明旧表已经恢复。
    stage(scripts, "brawl", "b3", LISTENER)
    reload_list("gamesvr.brawl", stable)

    # 最后一个模块执行、校验或钩子失败，依赖和事件订阅都要保留 b3。
    stage(scripts, "brawl", "b4", LISTENER)
    for broken in ("return {", 'error("load failed")', "M.C2S_Ping = nil",
                   "G.State.sessions = {}",
                   'package.loaded["gamesvr.brawl"] = {}',
                   'function M.on_reload() return false, "hook failed" end'):
        stage(scripts, "handler", "h2", broken)
        reload_list(batch, stable, ok=False)
    stage(scripts, "handler", "h2")
    for invalid in ("", "# empty\n", "gamesvr.brawl\ngamesvr.unknown\n", "*\ngamesvr.handler\n",
                    "gamesvr.brawl\ngamesvr.brawl", "gamesvr.brawl\x00", "../main.lua",
                    "gamesvr.brawl\n#" + "x" * 16384):
        reload_list(invalid, stable, ok=False)
    # 新增未声明的顶层依赖或删除现有调用接口都要拒绝。
    for broken in ('require("gamesvr.pvp")', "M.fighter_info = nil"):
        stage(scripts, "brawl", "b4", broken)
        reload_list(batch, stable, ok=False)
    # 成功发布时移除订阅，再用全量热更恢复。
    stage(scripts, "brawl", "b4")
    reload_list(batch, "h2/b4/b4/b4/b4/p0/-")
    stage(scripts, "handler", "h3")
    stage(scripts, "brawl", "b5", LISTENER)
    reload_list("*\n", "h3/b5/b5/b5/b5/p1/b5")

    # 通配清单留在原处，SIGHUP 仍只替换 handler。
    stage(scripts, "handler", "h4")
    stage(scripts, "brawl", "b6")
    reload_list(None, "h4/b5/b5/b5/b5/p1/b5")


def main(game_server, protoc):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GAME_")}
    env["GAME_LISTEN_HOST"] = HOST
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        # 使用非默认脚本目录，避免误读工作目录或仓库里的清单。
        scripts = shutil.copytree(ROOT / "scripts", work / "lua")
        for name, revision in (("brawl", "b0"), ("pvp", "p0"), ("handler", "h0")):
            stage(scripts, name, revision)
        with socket.socket() as probe:
            probe.bind((HOST, 0))
            address = probe.getsockname()
        with subprocess.Popen([Path(game_server).resolve(), "gamesvr", str(address[1]), scripts],
                              cwd=work, env=env) as server:
            try:
                with websocket(server, address) as (sock, reader):
                    exercise(server, work, scripts, sock, reader, protoc)
            finally:
                if server.poll() is None:
                    server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    raise
        assert server.returncode == 0, server_logs(work)
    print("=== ALL HOT RELOAD TESTS PASSED ===")


if __name__ == "__main__":
    main(*sys.argv[1:])
