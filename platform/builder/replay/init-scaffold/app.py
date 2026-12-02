# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Plugin DX-OS tối thiểu: chào người dùng bằng claim trong access token. Chỉ dùng thư viện chuẩn."""
import base64
import hmac
import html
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ROLES = ("farmer", "officer", "accountant", "manager")
THEMES = ("light", "dark")  # the shell passes ?theme=; without it /dxos-app.css follows the system setting
PAGE = """<!doctype html><html lang="vi"{theme_attr}><head><meta charset="utf-8"><title>Xin chào</title>
<link rel="stylesheet" href="/dxos-app.css"></head><body><main>
<h1>Xin chào {name}, HTX {htx}, vai trò {role}</h1></main></body></html>"""


def claims(header: str) -> dict | None:
    # No signature check: only the gateway reaches this app, after it verified the token.
    if not header.startswith("Bearer "):
        return None
    try:
        payload = header.removeprefix("Bearer ").split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def from_gateway(header: str | None) -> bool:
    """Only the gateway knows DXOS_APP_GATEWAY_SECRET and sets it in X-Dxos-App-Gateway; without the secret nothing passes."""
    secret = os.environ.get("DXOS_APP_GATEWAY_SECRET", "")
    return bool(secret) and hmac.compare_digest((header or "").encode(), secret.encode())


def listen_address() -> tuple[str, int]:
    host, _, port = os.environ.get("DXOS_APP_LISTEN", ":8080").rpartition(":")
    return host, int(port)


class Handler(BaseHTTPRequestHandler):
    def reply(self, code: int, body: str = "", content_type: str = "text/html; charset=utf-8") -> None:
        data = body.encode()
        self.send_response(code)
        for key, value in {"Content-Type": content_type, "Content-Length": str(len(data)),
                           "Content-Security-Policy": "script-src 'none'"}.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/healthz":  # the health check, the only open path
            return self.reply(200, "ok", "text/plain; charset=utf-8")
        if not from_gateway(self.headers.get("X-Dxos-App-Gateway")):
            return self.reply(403, "Forbidden", "text/plain; charset=utf-8")
        if url.path != "/":
            return self.reply(404, "Không có trang này", "text/plain; charset=utf-8")
        if (user := claims(self.headers.get("Authorization", ""))) is None:
            return self.reply(401, "Cần đăng nhập", "text/plain; charset=utf-8")
        access = user.get("realm_access")
        roles = access.get("roles") if isinstance(access, dict) else None
        roles = roles if isinstance(roles, list) else []  # an odd claim means no roles, never a crash
        theme = parse_qs(url.query).get("theme", [""])[0]
        self.reply(200, PAGE.format(
            name=html.escape(str(user.get("name") or user.get("preferred_username") or "")),
            htx=html.escape(str(user.get("htx_code") or "")),
            role=html.escape(", ".join(r for r in ROLES if r in roles)),
            theme_attr=f' data-theme="{theme}"' if theme in THEMES else ""))


if __name__ == "__main__":
    if not os.environ.get("DXOS_APP_GATEWAY_SECRET"):
        print("DXOS_APP_GATEWAY_SECRET is not set: refusing every request except /healthz", file=sys.stderr)
    ThreadingHTTPServer(listen_address(), Handler).serve_forever()
