// 本机静态预览直连 GameSvr，云端由站点在同一目录代理 ws；支持 ?ws=... 调试覆盖。
export function gameEndpoint(page) {
  const url = new URL(page);
  const override = url.searchParams.get("ws");
  if (override && /^wss?:\/\//.test(override)) return override;
  if (url.protocol === "file:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port === "8080")) {
    return "ws://127.0.0.1:9001/";
  }
  const socket = new URL("ws", url);
  socket.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return socket.href;
}

// 玩家输入的名字和战报摘要在 HTML 模板中只按文本展示。
export function escapeHtml(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
