"""真实进程的 Lua 模块生命周期测试：python3 -B tests/test_module_lifecycle.py <game_server>。"""
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

from test_client_protocol import HOST, ROOT, server_logs, websocket


# 在两个真实业务模块上记录顺序，保留各自原有的钩子及返回值。
HOOKS = r'''
local module = "@MODULE@"
local function mark(event)
    local file <close> = assert(io.open("lifecycle.trace", "a"))
    file:write(module, ".", event, "\n")
end

local function watch(event)
    local key = "on_" .. event
    local original = M[key]
    M[key] = function(...)
        if event == "second" then
            local dt = ...
            assert(math.type(dt.second) == "integer" and dt.second >= 0 and dt.second < 60)
        end
        mark(event)
        if module == "handler" and os.getenv("FAIL_HOOK") == event then
            if event == "start" then return false end
            error("test shutdown failure")
        end
        if original then return original(...) end
        return true
    end
end
watch("init")
watch("start")
watch("shutdown")
if module == "handler" then
    watch("second")
    watch("reload")
end
'''


def check_default_entry(game_server):
    # CTest 的工作目录是构建目录。省略脚本参数，不向临时目录复制脚本。
    env = {k: v for k, v in os.environ.items() if not k.startswith("GAME_")}
    env["GAME_LISTEN_HOST"] = HOST
    with socket.socket() as probe:
        probe.bind((HOST, 0))
        address = probe.getsockname()
    with subprocess.Popen([game_server, "startup_test", str(address[1])], env=env) as server:
        try:
            with websocket(server, address):
                pass
        finally:
            if server.poll() is None:
                server.terminate()
            try:
                code = server.wait(timeout=4)
            except subprocess.TimeoutExpired:
                server.kill()
                raise
        assert code == 0, code


def run_case(game_server, fail_hook):
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        scripts = shutil.copytree(ROOT / "scripts", work / "scripts")
        for name in ("player", "handler"):
            path = scripts / "gamesvr" / f"{name}.lua"
            source, tail, rest = path.read_text(encoding="utf-8").rpartition("\nreturn M")
            assert tail and not rest.strip(), path
            path.write_text(source + HOOKS.replace("@MODULE@", name) + tail + rest, encoding="utf-8")

        trace = work / "lifecycle.trace"
        env = {k: v for k, v in os.environ.items() if not k.startswith("GAME_")}
        env.update(GAME_LISTEN_HOST=HOST, FAIL_HOOK=fail_hook)
        with socket.socket() as probe:
            probe.bind((HOST, 0))
            address = probe.getsockname()
        command = [Path(game_server).resolve(), "gamesvr", str(address[1])]

        def wait_for(event):
            deadline = time.monotonic() + 4
            while server.poll() is None and time.monotonic() < deadline:
                if trace.exists() and event in trace.read_text().splitlines():
                    return
                time.sleep(0.01)
            raise AssertionError(f"Missing {event}\n{server_logs(work)}")

        with subprocess.Popen(command, cwd=work, env=env) as server:
            try:
                if fail_hook != "start":
                    # 完成真实握手，确保主循环已接收连接再发送信号。
                    with websocket(server, address):
                        if not fail_hook:
                            wait_for("handler.second")
                            server.send_signal(signal.SIGHUP)
                            wait_for("handler.reload")
                    server.terminate()
                code = server.wait(timeout=4)
            finally:
                if server.poll() is None:
                    server.kill()

        logs = server_logs(work)
        assert code == (1 if fail_hook else 0), logs
        assert ("[WS] Listening" in logs) == (fail_hook != "start"), logs
        events = trace.read_text().splitlines()
        startup = ["player.init", "handler.init", "player.start", "handler.start"]
        shutdown = ["handler.shutdown", "player.shutdown"]
        # 即使最后一个模块启动失败，已初始化的模块也必须各清理一次。
        if fail_hook == "start":
            assert events == startup + shutdown, events
        else:
            assert events[:4] == startup and events[-2:] == shutdown, events
            middle = [e for e in events[4:-2] if e != "handler.second"]
            assert middle == ([] if fail_hook else ["handler.reload"]), events


if __name__ == "__main__":
    check_default_entry(sys.argv[1])
    for failure in ("", "start", "shutdown"):
        run_case(sys.argv[1], failure)
    print("=== ALL MODULE LIFECYCLE TESTS PASSED ===")
