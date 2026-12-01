# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""`dxos dev`: giả lập gateway và đăng nhập trên máy dev. CHỈ DÙNG KHI PHÁT TRIỂN; chỉ nghe ở 127.0.0.1."""
import base64
import collections
import html
import http.client
import json
import os
import re
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from dxos_cli.manifest import SDK_DATA, covers

LOOPBACK = "127.0.0.1"
MAX_BODY = 11 * 1024 * 1024
DRAIN_CAP = 64 * 1024  # a refused request's body is read up to this, so the client sees the answer and not a reset
HTX_RE = re.compile(r"^[A-Z0-9_-]{1,20}$")
ROLES = ("farmer", "officer", "accountant", "manager")
CORE_PREFIX = "/api/internal/apps/core/"
CORE_NOT_SIMULATED = {"error": {"code": "CORE_NOT_SIMULATED", "message": "dxos dev chưa giả lập dịch vụ lõi"}}
BANNER = "CHỈ DÙNG KHI PHÁT TRIỂN: giả lập gateway và đăng nhập bằng token không ký. Mở http://127.0.0.1:{port}/"
HOP_BY_HOP = frozenset({"connection", "keep-alive", "transfer-encoding", "content-length", "upgrade", "proxy-connection", "te", "trailer"})
FORWARDED_HEADERS = ("content-type", "accept")  # the gateway lets nothing else of the browser through


@dataclass
class DevConfig:
    app_dir: Path
    manifest: dict
    app_port: int
    role: str
    htx: str
    secret: str
    display_name: str | None = None  # a test seam: the name claim of the token


def _b64(data: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()).decode().rstrip("=")


def mint_token(role: str, htx: str, now: float, display_name: str | None = None) -> str:
    """An unsigned JWT with exactly the claims the plugins read (appkit read_claims, the Go readClaims). The real gateway never accepts it."""
    claims = {"sub": f"dev-{role}", "name": display_name or f"Người thử ({role})", "preferred_username": f"dev_{role}", "htx_code": htx,
              "azp": "nextjs-web", "aud": "dx-os-core", "realm_access": {"roles": [role]}, "exp": int(now) + 3600}
    return f"{_b64({'alg': 'none', 'typ': 'JWT'})}.{_b64(claims)}."


def _match_route(manifest: dict, path: str) -> tuple[bool, list[str] | None] | None:
    """(is_public, roles) of the longest prefix of the manifest that covers path, or None."""
    routes = manifest.get("routes") or {}
    found: tuple[int, bool, list[str] | None] | None = None
    for prefix in routes.get("public") or []:
        if covers(prefix, path) and (found is None or len(prefix) > found[0]):
            found = (len(prefix), True, None)
    for prefix, roles in (routes.get("protected") or {}).items():
        if covers(prefix, path) and (found is None or len(prefix) > found[0]):
            found = (len(prefix), False, roles)
    return None if found is None else (found[1], found[2])


def _make_handler(cfg: DevConfig):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            pass

        @property
        def own_port(self) -> int:
            return self.server.server_address[1]

        def send(self, code: int, body: bytes = b"", headers: list[tuple[str, str]] | None = None, content_type: str = "text/plain; charset=utf-8") -> None:
            if code in (403, 404):
                self.drain()
                self.close_connection = True
                headers = [*(headers or []), ("Connection", "close")]
            self.send_response(code)
            names = {k.lower() for k, _ in headers or []}
            if "content-type" not in names:
                self.send_header("Content-Type", content_type)
            for key, value in headers or []:
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def drain(self) -> None:
            length = self.headers.get("Content-Length") or "0"
            if length.isascii() and length.isdigit() and 0 < int(length) <= DRAIN_CAP and not self.body_read:
                self.rfile.read(int(length))
            self.body_read = True

        body_read = False

        def refused(self) -> bool:
            port = self.own_port
            if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
                self.send(403, "Host không hợp lệ".encode())
                return True
            if self.headers.get("Sec-Fetch-Site") == "cross-site":
                self.send(403, "Yêu cầu từ trang khác bị từ chối".encode())
                return True
            origin = self.headers.get("Origin")
            if self.command not in ("GET", "HEAD") and origin is not None and origin not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
                self.send(403, "Origin không hợp lệ".encode())
                return True
            return False

        def handle_any(self) -> None:
            if self.refused():
                self.close_connection = True
                return
            url = urlsplit(self.path)
            path = url.path
            if self.command in ("GET", "HEAD") and path == "/":
                return self.index()
            if self.command in ("GET", "HEAD") and path == "/_dxos/health":
                return self.health()
            if self.command in ("GET", "HEAD") and path == "/dxos-app.css":
                return self.send(200, (SDK_DATA / "dxos-app.css").read_bytes(), content_type="text/css; charset=utf-8")
            if path.startswith(CORE_PREFIX):
                print(f"dxos dev: {self.command} {path} không được giả lập (501)", file=sys.stderr)
                return self.send(501, json.dumps(CORE_NOT_SIMULATED, ensure_ascii=False).encode(), content_type="application/json")
            base = f"/apps/{cfg.manifest['id']}"
            if path == base or path.startswith(base + "/"):
                return self.proxy(path[len(base):] or "/", url.query)
            self.send(404, "Không có trang này".encode())
            self.close_connection = True

        do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = handle_any

        def index(self) -> None:
            items = "".join(f'<li><a href="/apps/{html.escape(cfg.manifest["id"])}{html.escape(item["path"])}">{html.escape(item["label"])}</a></li>'
                            for item in cfg.manifest.get("menu") or [] if cfg.role in item.get("roles", []))
            page = (f'<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>dxos dev</title><link rel="stylesheet" href="/dxos-app.css"></head>'
                    f"<body><main><h1>{html.escape(str(cfg.manifest.get('name', cfg.manifest['id'])))}</h1>"
                    f'<p class="notice">CHỈ DÙNG KHI PHÁT TRIỂN. Vai {html.escape(cfg.role)}, HTX {html.escape(cfg.htx)}.</p><ul>{items}</ul></main></body></html>')
            self.send(200, page.encode(), content_type="text/html; charset=utf-8")

        def health(self) -> None:
            ok = _healthy(cfg.app_port)
            self.send(200 if ok else 503, b"ok" if ok else "plugin chưa lên".encode())

        def proxy(self, inner: str, query: str) -> None:
            if any(part == ".." for part in inner.split("/")):
                return self.send(404, "Không có trang này".encode())
            route = _match_route(cfg.manifest, inner)
            if route is None:
                return self.send(404, "Không có trang này".encode())
            public, roles = route
            if not public and cfg.role not in (roles or []):
                return self.send(403, "Vai trò của bạn không dùng được trang này".encode())
            length = self.headers.get("Content-Length") or "0"
            if not (length.isascii() and length.isdigit()):
                return self.send(400, "Content-Length không hợp lệ".encode())
            if int(length) > MAX_BODY:
                self.close_connection = True
                return self.send(413, "Dữ liệu quá lớn".encode())
            body = self.rfile.read(int(length)) if int(length) else None
            self.body_read = True
            headers = {name: self.headers[name] for name in FORWARDED_HEADERS if self.headers.get(name)}
            headers["X-Dxos-App-Gateway"] = cfg.secret
            if not public:
                headers["Authorization"] = "Bearer " + mint_token(cfg.role, cfg.htx, time.time(), cfg.display_name)
            if body is not None:
                headers["Content-Length"] = str(len(body))
            conn = http.client.HTTPConnection(LOOPBACK, cfg.app_port, timeout=30)  # http.client never follows a redirect
            try:
                conn.request(self.command, inner + (f"?{query}" if query else ""), body=body, headers=headers)
                resp = conn.getresponse()
                data = resp.read()
                out = [(k, v) for k, v in resp.getheaders() if k.lower() not in HOP_BY_HOP]
            except (OSError, http.client.HTTPException):
                return self.send(502, "Plugin chưa trả lời; xem log của plugin".encode())
            finally:
                conn.close()
            self.send_response(resp.status)
            for key, value in out:
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

    return Handler


def create_server(host: str, port: int, cfg: DevConfig) -> ThreadingHTTPServer:
    if host != LOOPBACK:
        raise ValueError("dxos dev chỉ nghe ở 127.0.0.1")
    server = ThreadingHTTPServer((host, port), _make_handler(cfg))
    server.daemon_threads = True
    return server


def serve(host: str, port: int, cfg: DevConfig) -> None:
    server = create_server(host, port, cfg)
    try:
        server.serve_forever()
    finally:
        server.server_close()


# ---- the plugin process ----
class PluginProcess(subprocess.Popen):
    log: collections.deque
    pump: threading.Thread


def start_process(cmd: list[str], cwd: Path, env: dict) -> "PluginProcess":
    """Run the plugin in its own process group, echoing and remembering its last 50 lines."""
    proc = PluginProcess(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", start_new_session=True)
    proc.log = collections.deque(maxlen=50)

    def pump() -> None:
        for line in proc.stdout:
            proc.log.append(line.rstrip("\n"))
            print(f"[plugin] {line}", end="", file=sys.stderr, flush=True)

    proc.pump = threading.Thread(target=pump, daemon=True)
    proc.pump.start()
    return proc


def stop_process(proc: subprocess.Popen) -> None:
    """SIGTERM the whole group (a `go run` leaves a child binary holding the port), SIGKILL after 5 seconds."""
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(proc.pid, signal.SIGKILL)  # a grandchild may outlive the leader
    except ProcessLookupError:
        pass
    proc.wait()
    proc.pump.join(timeout=5)  # the pipe ends once the whole group is gone
    proc.stdout.close()


DEFAULT_COMMANDS = (("go.mod", ["go", "run", "."]), ("app.js", ["node", "app.js"]), ("app.py", [sys.executable, "app.py"]))


def default_command(app_dir: Path) -> list[str] | None:
    for marker, cmd in DEFAULT_COMMANDS:
        if (app_dir / marker).is_file():
            return cmd
    return None


def _port_busy(port: int) -> bool:
    with socket.socket() as probe:  # a listener on 0.0.0.0 does not stop a bind to 127.0.0.1 with SO_REUSEADDR, but it answers
        probe.settimeout(0.5)
        if probe.connect_ex((LOOPBACK, port)) == 0:
            return True
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # a port in TIME_WAIT after the last run is not busy
        try:
            sock.bind((LOOPBACK, port))
        except OSError:
            return True
    return False


def _healthy(port: int) -> bool:
    conn = http.client.HTTPConnection(LOOPBACK, port, timeout=2)
    try:
        conn.request("GET", "/healthz")
        return conn.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def run(app_dir: Path, manifest: dict, port: int, app_port: int, role: str, htx: str, wait: int, command: list[str]) -> int:
    print(BANNER.format(port=port), flush=True)
    for busy in (port, app_port):
        if _port_busy(busy):
            print(f"Cổng {busy} đang bận; dùng --port/--app-port", file=sys.stderr)
            return 1
    secret = secrets.token_urlsafe(32)  # new every run, never printed
    base = f"http://{LOOPBACK}:{port}"
    env = {**os.environ, "PYTHONUNBUFFERED": "1", "DXOS_APP_LISTEN": f"{LOOPBACK}:{app_port}", "DXOS_APP_GATEWAY_SECRET": secret,
           "DXOS_CORE_INTERNAL_URL": base, "DXOS_PUBLIC_BASE_URL": base}
    if manifest.get("database"):
        if os.environ.get("DXOS_DEV_DB_URL"):
            env["DXOS_APP_DB_URL"] = os.environ["DXOS_DEV_DB_URL"]
        else:
            print("Cảnh báo: plugin có database; đặt DXOS_DEV_DB_URL, dxos dev không tạo schema hay chạy migration", file=sys.stderr)
    cfg = DevConfig(app_dir, manifest, app_port, role, htx, secret)
    server = create_server(LOOPBACK, port, cfg)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stop = threading.Event()
    for name in (signal.SIGTERM, signal.SIGHUP):  # before the child exists: a signal in between must still stop the group
        signal.signal(name, lambda *_: stop.set())
    try:
        proc = start_process(command, app_dir, env)
    except OSError as exc:
        print(f"Không chạy được plugin ({command[0]}): {exc.strerror}", file=sys.stderr)
        server.shutdown()
        server.server_close()
        return 1
    code = 0
    try:
        deadline = time.time() + wait
        while not _healthy(app_port):
            if proc.poll() is not None or stop.is_set() or time.time() > deadline:
                if not stop.is_set():
                    why = "thoát sớm" if proc.poll() is not None else f"chưa lên sau {wait} giây"
                    print(f"Plugin {why}. 50 dòng log cuối:", file=sys.stderr)
                    time.sleep(0.2)  # let the reader drain the last lines
                    print("\n".join(proc.log), file=sys.stderr)
                    code = 1
                return code
            time.sleep(0.2)
        print(f"Plugin đã lên. Mở {base}/ (vai {role}, HTX {htx}); Ctrl-C để dừng", flush=True)
        while not stop.is_set():
            if proc.poll() is not None:
                print(f"Plugin đã thoát (mã {proc.returncode}). 50 dòng log cuối:\n" + "\n".join(proc.log), file=sys.stderr)
                code = 1
                break
            stop.wait(0.3)
    except KeyboardInterrupt:
        pass
    finally:
        stop_process(proc)
        server.shutdown()
        server.server_close()
    return code
