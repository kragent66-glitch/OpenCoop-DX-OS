# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Run from this directory: python -m unittest -v. Standard library only, like the app."""
import base64
import http.client
import json
import os
import threading
import unittest
from http.server import ThreadingHTTPServer

import app

SECRET = "test-gateway-secret"


def bearer(claims) -> str:
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"Bearer h.{payload}.s"


class AppTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["DXOS_APP_GATEWAY_SECRET"] = SECRET
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def request(self, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        headers = {"X-Dxos-App-Gateway": SECRET, **(headers or {})}
        conn.request("GET", path, headers={k: v for k, v in headers.items() if v is not None})
        resp = conn.getresponse()
        return resp.status, resp.read().decode()

    def test_healthz_is_open(self):
        self.assertEqual(self.request("/healthz", {"X-Dxos-App-Gateway": None})[0], 200)

    def test_refuses_a_request_without_the_gateway_key(self):
        auth = {"Authorization": bearer({"sub": "x"})}
        for gateway in (None, "wrong", ""):
            self.assertEqual(self.request("/", {**auth, "X-Dxos-App-Gateway": gateway})[0], 403, gateway)

    def test_without_a_token_it_is_401(self):
        self.assertEqual(self.request("/")[0], 401)

    def test_greets_name_htx_and_role_escaping_the_name(self):
        auth = bearer({"name": "An & <b>", "htx_code": "TC", "realm_access": {"roles": ["manager", "x"]}})
        status, body = self.request("/", {"Authorization": auth})
        self.assertEqual(status, 200)
        self.assertIn("Xin chào An &amp; &lt;b&gt;, HTX TC, vai trò manager", body)

    def test_an_odd_realm_access_means_no_roles(self):
        for realm_access in (["manager"], "manager", {"roles": "manager"}):
            status, body = self.request("/", {"Authorization": bearer({"realm_access": realm_access})})
            self.assertEqual(status, 200, realm_access)
            self.assertIn("vai trò </h1>", body)

    def test_an_unknown_theme_is_ignored(self):
        status, body = self.request("/?theme=%22%3E%3Cb%3E", {"Authorization": bearer({"sub": "x"})})
        self.assertEqual(status, 200)
        self.assertNotIn("data-theme", body)


if __name__ == "__main__":
    unittest.main()
