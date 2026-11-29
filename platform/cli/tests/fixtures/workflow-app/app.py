# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Smoke fixture: GET answers 200 (health); POST /hooks/ping counts the call in the app's own table."""
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg


class Handler(BaseHTTPRequestHandler):
    def _reply(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._reply(200)

    def do_POST(self):
        if self.path.rstrip("/") != "/hooks/ping":
            return self._reply(404)
        with psycopg.connect(os.environ["DXOS_APP_DB_URL"], autocommit=True) as conn:
            conn.execute("INSERT INTO hook_calls DEFAULT VALUES")
        self._reply(200)


HTTPServer(("", 8080), Handler).serve_forever()
