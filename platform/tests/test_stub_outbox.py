# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The test-only outbox receiver records events and answers the status the smoke chose, per cooperative."""
import importlib.util
import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest


@pytest.fixture
def stub():
    spec = importlib.util.spec_from_file_location("stub_outbox", Path(__file__).resolve().parent / "stub_outbox.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    server = module.make_server(0, "127.0.0.1")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()
    thread.join()


def post(base, path, payload, headers=None):
    request = urllib.request.Request(base + path, data=json.dumps(payload).encode(), method="POST", headers=headers or {})
    try:
        return urllib.request.urlopen(request, timeout=5).status
    except urllib.error.HTTPError as err:
        return err.code


def records(base):
    return json.loads(urllib.request.urlopen(base + "/control/records", timeout=5).read())["records"]


def test_records_events_in_arrival_order_and_answers_200_by_default(stub):
    assert post(stub, "/hook", {"htx_code": "TC", "topic": "tea.leaf_ticket.created", "subject": "t1", "payload": {"secret": "x"}}, {"X-Dxos-Event-Id": "7"}) == 200
    assert post(stub, "/hook", {"htx_code": "LB", "topic": "tea.leaf_ticket.created", "subject": "t2"}, {"X-Dxos-Event-Id": "8"}) == 200
    assert records(stub) == [
        {"event_id": "7", "htx_code": "TC", "topic": "tea.leaf_ticket.created", "subject": "t1"},
        {"event_id": "8", "htx_code": "LB", "topic": "tea.leaf_ticket.created", "subject": "t2"},
    ]
    assert "secret" not in json.dumps(records(stub))  # the payload is never kept


def test_rejects_only_the_named_cooperative_and_reset_forgets(stub):
    assert post(stub, "/control", {"reject_htx": "TC", "reject_status": 422})
    assert post(stub, "/hook", {"htx_code": "TC"}) == 422
    assert post(stub, "/hook", {"htx_code": "LB"}) == 200
    assert post(stub, "/control", {"status": 503, "reject_htx": None}) == 200
    assert post(stub, "/hook", {"htx_code": "TC"}) == 503
    assert len(records(stub)) == 3
    assert post(stub, "/control/reset", {}) == 200 and records(stub) == []
    assert post(stub, "/nowhere", {}) == 404
