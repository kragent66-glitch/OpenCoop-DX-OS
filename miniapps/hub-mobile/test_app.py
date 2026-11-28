# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Run from this directory: python -m unittest. Standard library only, like the app."""
import http.client
import os
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest import mock

import app

SECRET = "s3cr3t-gateway"


class HubMobileTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        # Every page but /healthz needs the gateway's header; the tests send it unless they test it.
        patcher = mock.patch.dict(os.environ, {"DXOS_APP_GATEWAY_SECRET": SECRET})
        patcher.start()
        self.addCleanup(patcher.stop)

    def get(self, path, gateway=SECRET):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request("GET", path, headers={} if gateway is None else {"X-Dxos-App-Gateway": gateway})
        resp = conn.getresponse()
        return resp.status, resp.read().decode()

    def test_only_requests_from_the_gateway_are_served(self):
        self.assertEqual(self.get("/healthz", gateway=None), (200, "ok"))
        for path in ("/", "/public/TC", "/nope"):
            self.assertEqual(self.get(path, gateway=None)[0], 403, path)
            self.assertEqual(self.get(path, gateway="wrong")[0], 403, path)
        self.assertEqual(self.get("/public/TC")[0], 200)

    def test_without_the_secret_every_page_but_healthz_is_refused(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(self.get("/healthz", gateway=None)[0], 200)
            self.assertEqual(self.get("/", gateway="")[0], 403)
            self.assertEqual(self.get("/")[0], 403)

    def test_health_and_unknown_pages(self):
        self.assertEqual(self.get("/healthz"), (200, "ok"))
        self.assertEqual(self.get("/nope")[0], 404)
        self.assertEqual(self.get("/public/")[0], 404)
        self.assertEqual(self.get("/public/a%20b")[0], 404)
        self.assertEqual(self.get("/public/TC/extra")[0], 404)

    def test_public_and_signed_in_pages_show_the_default_apk_link(self):
        with mock.patch.dict(os.environ, {"DXOS_APP_GATEWAY_SECRET": SECRET}, clear=True):
            for path in ("/", "/public/TC"):
                status, body = self.get(path)
                self.assertEqual(status, 200)
                self.assertIn(f'href="{app.DEFAULT_APK}"', body)
                self.assertIn("Bản cho iPhone chưa sẵn sàng", body)

    def test_configured_links_are_used_and_escaped(self):
        env = {"HUB_APK_URL": 'https://x.test/a.apk?q="1"', "HUB_WEB_URL": "https://web.test/app", "DXOS_APP_GATEWAY_SECRET": SECRET}
        with mock.patch.dict(os.environ, env, clear=True):
            _, body = self.get("/")
        self.assertIn("https://x.test/a.apk?q=&quot;1&quot;", body)
        self.assertIn('href="https://web.test/app"', body)
        self.assertIn("Thêm vào Màn hình chính", body)

    def test_non_http_links_are_ignored(self):
        env = {"HUB_APK_URL": "javascript:alert(1)", "HUB_WEB_URL": "ftp://x", "DXOS_APP_GATEWAY_SECRET": SECRET}
        with mock.patch.dict(os.environ, env, clear=True):
            _, body = self.get("/")
        self.assertIn(f'href="{app.DEFAULT_APK}"', body)
        self.assertNotIn("javascript:", body)
        self.assertIn("Bản cho iPhone chưa sẵn sàng", body)

    def test_theme_is_only_light_or_dark(self):
        self.assertIn('<html lang="vi" data-theme="dark">', self.get("/?theme=dark")[1])
        self.assertNotIn("data-theme", self.get("/?theme=evil")[1])


if __name__ == "__main__":
    unittest.main()
