# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Test-only receiver of events for the outbox smoke (standard library only).

POST /hook records the event (the X-Dxos-Event-Id header, the cooperative and the topic of the body) and answers the status
the smoke chose: `status` for everyone, `reject_status` for the cooperative named in `reject_htx`. GET /control/records lists
what it recorded, POST /control sets the answers, POST /control/reset forgets the records. It never keeps a payload.
"""
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_RECORDED = 500

_lock = threading.Lock()
_records: list[dict] = []
_control = {"status": 200, "reject_htx": None, "reject_status": 422}


class Handler(BaseHTTPRequestHandler):
    server_version = "dxos-outbox-stub"

    def log_message(self, fmt, *args):
        return

    def _send(self, status, payload):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/control/records":
            with _lock:
                return self._send(200, {"records": list(_records)})
        self._send(200, {"status": "ok"})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/control/reset":
            with _lock:
                _records.clear()
            return self._send(200, {"ok": True})
        if self.path == "/control":
            update = json.loads(raw or b"{}")
            with _lock:
                _control.update({k: update[k] for k in _control if k in update})
            return self._send(200, dict(_control))
        if self.path != "/hook":
            return self._send(404, {"error": "not found"})
        try:
            body = json.loads(raw)
        except ValueError:
            body = {}
        with _lock:
            _records.append({
                "event_id": self.headers.get("X-Dxos-Event-Id"),
                "htx_code": body.get("htx_code"),
                "topic": body.get("topic"),
                "subject": body.get("subject"),
            })
            del _records[:-MAX_RECORDED]
            reject = _control["reject_htx"] is not None and body.get("htx_code") == _control["reject_htx"]
            status = _control["reject_status"] if reject else _control["status"]
        self._send(status, {"ok": status < 300})


def make_server(port, host="0.0.0.0"):
    return ThreadingHTTPServer((host, port), Handler)


if __name__ == "__main__":
    make_server(int(os.environ.get("DXOS_OUTBOX_STUB_PORT", "8080"))).serve_forever()
