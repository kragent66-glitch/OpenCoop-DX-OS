# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import base64
import http.client
import importlib.util
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from dxos_cli import devserver, scaffold, sdk

CLI_DIR = Path(__file__).resolve().parents[1]
REPO = CLI_DIR.parents[1]
GO = os.environ.get("DXOS_TEST_GO") or shutil.which("go")
NOW = 1_700_000_000
MANIFEST = {"id": "rec", "name": "Rec", "routes": {"public": ["/hooks"], "protected": {"/": ["farmer", "manager"], "/office": ["officer"], "/office/deep": ["manager"]}},
            "menu": [{"label": "Trang chủ", "path": "/", "roles": ["manager"]}, {"label": "Văn phòng", "path": "/office", "roles": ["officer"]}]}


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Recorder(BaseHTTPRequestHandler):
    """A plugin that answers with what it received."""

    def handle_any(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode() if length else ""
        if self.path == "/healthz":
            data = b"ok"
        else:
            data = json.dumps({"method": self.command, "path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body}).encode()
        self.send_response(200 if self.path != "/redirect" else 302)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Plugin", "yes")
        if self.path == "/redirect":
            self.send_header("Location", "/elsewhere")
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_PUT = do_DELETE = handle_any

    def log_message(self, *args):
        pass


@pytest.fixture
def plugin():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Recorder)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def start(plugin, role="manager", manifest=None, display_name=None):
    cfg = devserver.DevConfig(app_dir=Path("."), manifest=manifest or MANIFEST, app_port=plugin.server_port, role=role, htx="DEV",
                              secret="s3cret-for-tests", display_name=display_name)
    server = devserver.create_server("127.0.0.1", 0, cfg)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.fixture
def dev(plugin):
    server = start(plugin)
    yield server
    server.shutdown()
    server.server_close()


def call(server, method, path, headers=None, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
    conn.request(method, path, body=body, headers=headers or {})
    resp = conn.getresponse()
    data = resp.read()
    conn.close()
    return resp.status, data.decode(), resp


def seen(server, path, headers=None, method="GET", body=None):
    status, text, _ = call(server, method, path, headers, body)
    assert status == 200, (status, text)
    return json.loads(text)


def decode(token: str) -> tuple[dict, dict, str]:
    head, payload, sig = token.split(".")
    pad = lambda s: s + "=" * (-len(s) % 4)  # noqa: E731
    return json.loads(base64.urlsafe_b64decode(pad(head))), json.loads(base64.urlsafe_b64decode(pad(payload))), sig


# ---- loopback only ----
@pytest.mark.parametrize("host", ["0.0.0.0", "::1", "localhost", "", "192.168.1.5"])
def test_serve_refuses_any_host_but_loopback_ipv4(host, plugin):
    cfg = devserver.DevConfig(Path("."), MANIFEST, plugin.server_port, "manager", "DEV", "x")
    with pytest.raises(ValueError):
        devserver.serve(host, 0, cfg)
    with pytest.raises(ValueError):
        devserver.create_server(host, 0, cfg)


# ---- the token ----
def test_the_token_claims_are_the_ones_the_plugins_read():
    head, claims, sig = decode(devserver.mint_token("officer", "HTX1", NOW))
    assert head == {"alg": "none", "typ": "JWT"} and sig == ""
    assert claims == {"sub": "dev-officer", "name": "Người thử (officer)", "preferred_username": "dev_officer", "htx_code": "HTX1",
                      "azp": "nextjs-web", "aud": "dx-os-core", "realm_access": {"roles": ["officer"]}, "exp": NOW + 3600}


def test_the_appkit_accepts_the_token():
    pytest.importorskip("starlette")  # the kit needs starlette, which the CLI test environment does not install
    sys.path.insert(0, str(REPO / "platform" / "appkit"))
    try:
        import appkit
    finally:
        sys.path.pop(0)
    token = "Bearer " + devserver.mint_token("manager", "DEV", NOW)
    claims = appkit.read_claims(token)
    assert claims is not None and claims.htx_code == "DEV" and "manager" in claims.roles and claims.sub == "dev-manager"


def test_the_python_template_accepts_the_token(tmp_path):
    token = "Bearer " + devserver.mint_token("manager", "DEV", NOW)
    dest = tmp_path / "t"
    scaffold.init("tmpl", "python", dest, "T", "P", 2026)
    spec = importlib.util.spec_from_file_location("tmpl_app", dest / "app.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.claims(token)["htx_code"] == "DEV"


# ---- the request gate ----
def test_a_foreign_host_is_refused(dev):
    for host in ("evil.example", "evil.example:%d" % dev.server_port, "127.0.0.1", "127.0.0.1:1", ""):
        assert call(dev, "GET", "/", {"Host": host})[0] == 403, host
    assert call(dev, "GET", "/", {"Host": f"localhost:{dev.server_port}"})[0] == 200


def test_cross_site_fetch_is_refused_on_every_method(dev):
    for method in ("GET", "HEAD", "POST"):
        assert call(dev, method, "/", {"Sec-Fetch-Site": "cross-site"}, body="x" if method == "POST" else None)[0] == 403
    assert call(dev, "GET", "/", {"Sec-Fetch-Site": "same-origin"})[0] == 200


def test_a_write_needs_the_loopback_origin_or_none(dev):
    base = {"Content-Type": "text/plain"}
    for origin in ("http://evil.example", "null", f"http://127.0.0.1:{dev.server_port + 1}", f"https://127.0.0.1:{dev.server_port}"):
        assert call(dev, "POST", "/apps/rec/x", {**base, "Origin": origin}, "a")[0] == 403, origin
    for origin in (f"http://127.0.0.1:{dev.server_port}", f"http://localhost:{dev.server_port}"):
        assert call(dev, "POST", "/apps/rec/x", {**base, "Origin": origin}, "a")[0] == 200, origin
    assert call(dev, "GET", "/", {"Origin": "http://evil.example"})[0] == 200  # a read carries no state change


# ---- routing ----
def test_a_public_route_passes_without_a_token_but_with_the_gateway_key(dev):
    got = seen(dev, "/apps/rec/hooks/ping?x=1")
    assert got["path"] == "/hooks/ping?x=1" and "authorization" not in got["headers"]
    assert got["headers"]["x-dxos-app-gateway"] == "s3cret-for-tests"


def test_a_protected_route_carries_the_token_and_checks_the_role(plugin):
    server = start(plugin, role="manager")
    try:
        got = seen(server, "/apps/rec/")
        _, claims, _ = decode(got["headers"]["authorization"].removeprefix("Bearer "))
        assert claims["realm_access"]["roles"] == ["manager"] and claims["htx_code"] == "DEV"
        assert call(server, "GET", "/apps/rec/office")[0] == 403  # officer only
        assert call(server, "GET", "/apps/rec/office/deep/x")[0] == 200  # the longest prefix lists manager
        assert call(server, "GET", "/apps/rec/officex")[0] == 200  # covers(): "/officex" is under "/" only
    finally:
        server.shutdown()
        server.server_close()


def test_a_path_outside_every_prefix_is_404(plugin):
    manifest = {**MANIFEST, "routes": {"protected": {"/only": ["manager"]}}}
    server = start(plugin, manifest=manifest)
    try:
        assert call(server, "GET", "/apps/rec/other")[0] == 404
        assert call(server, "GET", "/apps/other/only")[0] == 404
        assert call(server, "GET", "/apps/rec/only/../only")[0] == 404
        assert call(server, "GET", "/apps/rec/only")[0] == 200
    finally:
        server.shutdown()
        server.server_close()


def test_what_the_browser_sends_never_reaches_the_plugin(dev):
    forged = {"Authorization": "Bearer evil", "X-Dxos-App-Gateway": "evil", "X-DXOS-Acting-Sub": "a", "X-DXOS-Acting-Role": "manager",
              "x-dxos-requested-at": "2026-01-01T00:00:00Z", "X-DXOS-Requested-By-Sub": "b", "Accept": "text/html", "Cookie": "c=1"}
    got = seen(dev, "/apps/rec/", forged)
    headers = got["headers"]
    assert headers["authorization"] != "Bearer evil" and headers["x-dxos-app-gateway"] == "s3cret-for-tests"
    assert not [k for k in headers if k.startswith(("x-dxos-acting", "x-dxos-requested"))]
    assert "cookie" not in headers and headers["accept"] == "text/html"


def test_a_body_and_status_and_headers_pass_through_without_following_a_redirect(dev):
    got = seen(dev, "/apps/rec/form", {"Content-Type": "application/x-www-form-urlencoded"}, "POST", "a=1&b=2")
    assert got["method"] == "POST" and got["body"] == "a=1&b=2" and got["headers"]["content-type"] == "application/x-www-form-urlencoded"
    status, _, resp = call(dev, "GET", "/apps/rec/redirect")
    assert status == 302 and resp.getheader("Location") == "/elsewhere" and resp.getheader("X-Plugin") == "yes"


def test_a_body_over_11_mb_is_refused(dev):
    conn = http.client.HTTPConnection("127.0.0.1", dev.server_port, timeout=5)
    conn.putrequest("POST", "/apps/rec/x")
    conn.putheader("Content-Length", str(11 * 1024 * 1024 + 1))
    conn.endheaders()
    try:
        assert conn.getresponse().status == 413
    finally:
        conn.close()


def test_the_core_path_answers_501_with_the_pinned_body(dev):
    for method in ("GET", "POST"):
        status, text, _ = call(dev, method, "/api/internal/apps/core/audit/events", {"Content-Type": "application/json"}, "{}" if method == "POST" else None)
        assert status == 501
        assert json.loads(text) == {"error": {"code": "CORE_NOT_SIMULATED", "message": "dxos dev chưa giả lập dịch vụ lõi"}}


def test_unknown_paths_are_404_and_the_index_lists_the_menu_of_the_role(dev):
    assert call(dev, "GET", "/nope")[0] == 404
    status, text, _ = call(dev, "GET", "/")
    assert status == 200 and "/apps/rec/" in text and "Trang chủ" in text and "Văn phòng" not in text and "DEV" in text


def test_css_and_health(dev):
    status, text, _ = call(dev, "GET", "/dxos-app.css")
    assert status == 200 and text == (CLI_DIR / "dxos_cli" / "sdk_data" / "dxos-app.css").read_text(encoding="utf-8")
    assert call(dev, "GET", "/_dxos/health")[0] == 200


def test_health_is_503_when_the_plugin_is_down():
    cfg = devserver.DevConfig(Path("."), MANIFEST, free_port(), "manager", "DEV", "x")
    server = devserver.create_server("127.0.0.1", 0, cfg)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        assert call(server, "GET", "/_dxos/health")[0] == 503
        assert call(server, "GET", "/apps/rec/")[0] == 502
    finally:
        server.shutdown()
        server.server_close()


# ---- Review Focus 2: reserved characters and Vietnamese text ----
def test_the_python_template_shows_a_vietnamese_name_with_html_escaped(tmp_path):
    dest = tmp_path / "t"
    scaffold.init("tmpl", "python", dest, "T", "P", 2026)
    app_port = free_port()
    env = {**os.environ, "DXOS_APP_LISTEN": f"127.0.0.1:{app_port}", "DXOS_APP_GATEWAY_SECRET": "s3cret-for-tests"}
    child = devserver.start_process([sys.executable, "app.py"], dest, env)
    server = None
    try:
        wait_http(app_port, "/healthz")
        cfg = devserver.DevConfig(dest, {**MANIFEST, "id": "tmpl"}, app_port, "manager", "DEV", "s3cret-for-tests", display_name="Nguyễn Thị Hoa & <b>Co</b>")
        server = devserver.create_server("127.0.0.1", 0, cfg)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        status, text, _ = call(server, "GET", "/apps/tmpl/")
        assert status == 200 and "Xin chào Nguyễn Thị Hoa &amp; &lt;b&gt;Co&lt;/b&gt;, HTX DEV, vai trò manager" in text
    finally:
        if server:
            server.shutdown()
            server.server_close()
        devserver.stop_process(child)


def wait_http(port: int, path: str, timeout: float = 30) -> None:
    end = time.time() + timeout
    while time.time() < end:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            conn.request("GET", path)
            if conn.getresponse().status == 200:
                return
        except OSError:
            pass
        finally:
            conn.close()
        time.sleep(0.1)
    raise AssertionError(f"port {port} {path} never answered")


# ---- the process group ----
def port_is_free(port: int) -> bool:
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # a finished connection (TIME_WAIT) is not "busy"
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
        return True


def test_stopping_kills_the_whole_process_group_so_the_port_is_free():
    port = free_port()
    grandchild = f"import socket,time; s=socket.socket(); s.bind(('127.0.0.1',{port})); s.listen(); time.sleep(600)"
    parent = f"import subprocess,sys,time; subprocess.Popen([sys.executable,'-c',{grandchild!r}]); time.sleep(600)"
    proc = devserver.start_process([sys.executable, "-c", parent], Path("."), dict(os.environ))
    end = time.time() + 10
    while port_is_free(port) and time.time() < end:
        time.sleep(0.05)
    assert not port_is_free(port), "the grandchild never took the port"
    devserver.stop_process(proc)
    end = time.time() + 10
    while not port_is_free(port) and time.time() < end:
        time.sleep(0.05)
    assert port_is_free(port)


# ---- end to end through the command ----
def run_command(args: list[str], cwd: Path) -> subprocess.Popen:
    env = {**os.environ, "PYTHONPATH": str(CLI_DIR)}
    return subprocess.Popen([sys.executable, "-m", "dxos_cli.sdk", *args], cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


@pytest.mark.parametrize("template", ["python", "node", "go"])
def test_dev_end_to_end(tmp_path, template):
    if template == "node" and shutil.which("node") is None:
        pytest.skip("node is not installed")
    if template == "go" and GO is None:
        pytest.skip("go is not installed")
    dest = tmp_path / f"e-{template}"
    scaffold.init(f"e-{template}", template, dest, "E", "P", 2026)
    port, app_port = free_port(), free_port()
    args = ["dev", str(dest), "--port", str(port), "--app-port", str(app_port), "--wait", "120"]
    if template == "go":
        args += ["--", GO, "run", "."]
    proc = run_command(args, tmp_path)
    try:
        first = proc.stdout.readline()
        assert first.startswith("CHỈ DÙNG KHI PHÁT TRIỂN: giả lập gateway và đăng nhập bằng token không ký. Mở http://127.0.0.1:%d/" % port)
        wait_http(port, "/_dxos/health", 150)
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", f"/apps/e-{template}/")
        resp = conn.getresponse()
        assert resp.status == 200 and "HTX DEV" in resp.read().decode()
        conn.close()
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
            raise
        finally:
            proc.stdout.close()
    end = time.time() + 10
    while not (port_is_free(port) and port_is_free(app_port)) and time.time() < end:
        time.sleep(0.1)
    assert port_is_free(port) and port_is_free(app_port)


def test_a_busy_port_exits_1_with_a_clear_line(tmp_path):
    dest = tmp_path / "busy"
    scaffold.init("busy", "python", dest, "B", "P", 2026)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        taken = sock.getsockname()[1]
        proc = run_command(["dev", str(dest), "--port", str(taken), "--app-port", str(free_port())], tmp_path)
        out, _ = proc.communicate(timeout=30)  # closes the pipe
    assert proc.returncode == 1 and f"Cổng {taken} đang bận; dùng --port/--app-port" in out


def test_a_plugin_that_exits_early_fails_with_its_log(tmp_path):
    dest = tmp_path / "early"
    scaffold.init("early", "python", dest, "B", "P", 2026)
    proc = run_command(["dev", str(dest), "--port", str(free_port()), "--app-port", str(free_port()), "--", sys.executable, "-c", "print('boom line'); raise SystemExit(3)"], tmp_path)
    out, _ = proc.communicate(timeout=30)  # closes the pipe
    assert proc.returncode == 1 and "boom line" in out


def test_a_plugin_that_never_gets_healthy_fails_after_wait(tmp_path):
    dest = tmp_path / "slow"
    scaffold.init("slow", "python", dest, "B", "P", 2026)
    proc = run_command(["dev", str(dest), "--port", str(free_port()), "--app-port", str(free_port()), "--wait", "2", "--", sys.executable, "-c", "print('quiet'); import time; time.sleep(60)"], tmp_path)
    out, _ = proc.communicate(timeout=30)  # closes the pipe
    assert proc.returncode == 1 and "quiet" in out


def test_no_marker_file_needs_a_command(tmp_path):
    dest = tmp_path / "nomark"
    scaffold.init("nomark", "python", dest, "B", "P", 2026)
    (dest / "app.py").unlink()
    assert sdk.main(["dev", str(dest)]) == 1


def test_a_bad_htx_or_role_is_a_syntax_error(tmp_path):
    assert sdk.main(["dev", str(tmp_path), "--htx", "bad code"]) == 2
    assert sdk.main(["dev", str(tmp_path), "--role", "admin"]) == 2


# ---- review round: SIGHUP, drained refusals, port rules ----
def test_sighup_stops_the_whole_group_like_sigterm(tmp_path):
    dest = tmp_path / "hup"
    scaffold.init("hup", "python", dest, "H", "P", 2026)
    port, app_port = free_port(), free_port()
    proc = run_command(["dev", str(dest), "--port", str(port), "--app-port", str(app_port)], tmp_path)
    try:
        proc.stdout.readline()
        wait_http(port, "/_dxos/health", 60)
        proc.send_signal(signal.SIGHUP)
        assert proc.wait(timeout=20) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()
    end = time.time() + 10
    while not (port_is_free(port) and port_is_free(app_port)) and time.time() < end:
        time.sleep(0.1)
    assert port_is_free(port) and port_is_free(app_port)


@pytest.mark.parametrize("method,path,extra", [("POST", "/apps/rec/office", {}), ("POST", "/apps/other/x", {}), ("POST", "/nope", {}),
                                               ("POST", "/", {"Host": "evil.example"})])
def test_a_refusal_drains_the_body_and_closes_the_connection(dev, method, path, extra):
    body = b"x" * 5000
    with socket.create_connection(("127.0.0.1", dev.server_port), timeout=5) as sock:
        head = {"Host": f"127.0.0.1:{dev.server_port}", "Content-Length": str(len(body)), **extra}
        sock.sendall((f"{method} {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in head.items()) + "\r\n").encode() + body)
        data = b""
        while chunk := sock.recv(4096):  # EOF, not a reset: the body was read and the server closed
            data += chunk
    text = data.decode(errors="replace").lower()
    assert text.startswith("http/1.1 40") and "connection: close" in text


@pytest.mark.parametrize("flags", [["--port", "0"], ["--port", "70000"], ["--app-port", "0"], ["--app-port", "65536"], ["--port", "x"]])
def test_ports_must_be_in_range(tmp_path, flags):
    assert sdk.main(["dev", str(tmp_path), *flags]) == 2


def test_the_two_ports_must_differ(tmp_path, capsys):
    assert sdk.main(["dev", str(tmp_path), "--port", "9100", "--app-port", "9100"]) == 2
    assert "--port và --app-port phải khác nhau" in capsys.readouterr().err


def test_a_wildcard_listener_counts_as_busy(tmp_path):
    dest = tmp_path / "wild"
    scaffold.init("wild", "python", dest, "W", "P", 2026)
    with socket.socket() as sock:
        sock.bind(("0.0.0.0", 0))
        sock.listen()
        taken = sock.getsockname()[1]
        assert devserver._port_busy(taken)
        proc = run_command(["dev", str(dest), "--port", str(taken), "--app-port", str(free_port())], tmp_path)
        out, _ = proc.communicate(timeout=30)
    assert proc.returncode == 1 and f"Cổng {taken} đang bận" in out
