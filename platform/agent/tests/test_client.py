# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Credential loading: one malformed file skips only its own cooperative and never logs values."""
import json
import logging

import pytest

from dxos_agent.client import load_all_agent_credentials

GOOD_ENV = "DXOS_AGENT_HTX=TC01\nDXOS_AGENT_CLIENT_ID=agent-tc01\nDXOS_AGENT_CLIENT_SECRET=good-secret\n"


def test_malformed_credential_file_is_skipped_and_only_its_name_is_logged(tmp_path, caplog):
    (tmp_path / "a_good.env").write_text(GOOD_ENV, encoding="utf-8")
    (tmp_path / "b_broken.env").write_text(
        "DXOS_AGENT_HTX=TC02\nDXOS_AGENT_CLIENT_SECRET=leaky-value\n", encoding="utf-8"
    )
    (tmp_path / "c_binary.env").write_bytes(b"\xff\xfe\x00leaky-binary")
    (tmp_path / "d_good.env").write_text(
        GOOD_ENV.replace("TC01", "TC03").replace("agent-tc01", "agent-tc03"), encoding="utf-8"
    )

    with caplog.at_level(logging.WARNING, logger="dxos_agent"):
        creds = load_all_agent_credentials(tmp_path)

    assert [c.htx_code for c in creds] == ["TC01", "TC03"]
    assert "b_broken.env" in caplog.text
    assert "c_binary.env" in caplog.text
    assert "leaky" not in caplog.text
    assert "good-secret" not in caplog.text


def _gateway_with(reply, status=None, calls=None):
    """A CoreGatewayClient whose HTTP layer answers `reply`, or fails with HTTP `status`, and records each request."""
    import io
    import urllib.error

    from dxos_agent.client import CoreGatewayClient

    def urlopen(req, timeout):
        del timeout
        body = json.loads(req.data.decode("utf-8")) if req.data else None
        if calls is not None:
            calls.append((req.get_method(), req.full_url, body))
        if status is not None:
            raise urllib.error.HTTPError(req.full_url, status, "failed", {}, io.BytesIO(b'{"error": "x"}'))
        return io.BytesIO(json.dumps(reply).encode("utf-8"))

    return CoreGatewayClient("http://gateway", lambda: "token", urlopen_fn=urlopen)


def test_claim_posts_limit_and_returns_the_requests():
    calls: list = []
    gateway = _gateway_with({"requests": [{"id": "r1", "text": "thoi tiet"}]}, calls=calls)

    assert gateway.claim_assistant_requests(2) == [{"id": "r1", "text": "thoi tiet"}]
    assert calls == [("POST", "http://gateway/api/internal/agent/assistant/claim", {"limit": 2})]


def test_post_result_sends_intent_and_run_id_and_reports_accepted():
    calls: list = []
    gateway = _gateway_with({"ok": True}, calls=calls)

    assert gateway.post_assistant_result("r1", {"type": "unknown"}, None) is True
    assert calls == [
        (
            "POST",
            "http://gateway/api/internal/agent/assistant/requests/r1/result",
            {"intent": {"type": "unknown"}, "run_id": None},
        )
    ]


def test_post_result_409_is_not_raised():
    gateway = _gateway_with({}, status=409)

    assert gateway.post_assistant_result("r1", {"type": "unknown"}, "run-1") is False


def test_post_result_other_http_errors_still_raise():
    gateway = _gateway_with({}, status=500)

    with pytest.raises(RuntimeError, match="failed \\(500\\)"):
        gateway.post_assistant_result("r1", {"type": "unknown"}, "run-1")


def test_campaign_candidates_gets_the_day_and_returns_the_answer():
    calls: list = []
    answer = {"day": "2026-11-27", "proposals": [], "rain_parcel_codes": [], "withdrawal_parcel_codes": [], "people_available": None}
    gateway = _gateway_with(answer, calls=calls)

    assert gateway.get_campaign_candidates("2026-11-27") == answer
    assert calls == [("GET", "http://gateway/api/internal/agent/campaigns/candidates?day=2026-11-27", None)]


def test_post_campaign_sends_the_body_and_returns_the_answer():
    calls: list = []
    body = {
        "day": "2026-11-27",
        "items": [{"proposal_id": "p1", "position": 1}],
        "dropped": [{"proposal_id": "p2", "rule": "withdrawal"}],
        "summary_vi": "Hôm nay có 1 việc.",
        "run_id": "run-1",
    }
    gateway = _gateway_with({"id": "c1"}, calls=calls)

    assert gateway.post_campaign(body) == {"id": "c1"}
    assert calls == [("POST", "http://gateway/api/internal/agent/campaigns", body)]


def test_autopilot_tick_waits_longer_than_the_default_for_the_web():
    import io

    from dxos_agent.client import CoreGatewayClient

    seen: list[float] = []

    def urlopen(req, timeout):
        del req
        seen.append(timeout)
        return io.BytesIO(b'{"data": {}}')

    gateway = CoreGatewayClient("http://gateway", lambda: "token", urlopen_fn=urlopen)
    gateway.post_autopilot_tick()
    gateway.get_events(1)
    # The web stops starting items after 8 s but finishes the one it began (plugin checks and the actor call), so the
    # agent must outlast that; other calls keep the 15 s default.
    assert seen[0] == 30.0 and seen[1] == 15.0


def test_autopilot_tick_posts_an_empty_body_and_returns_the_data_object():
    calls: list = []
    gateway = _gateway_with({"data": {"ran": 1, "failed": 0, "returned": 0, "stopped": None}}, calls=calls)

    assert gateway.post_autopilot_tick() == {"ran": 1, "failed": 0, "returned": 0, "stopped": None}
    assert calls == [("POST", "http://gateway/api/internal/agent/autopilot/tick", {})]


def test_every_internal_path_the_agent_calls_is_under_the_gateway_agent_prefix():
    """The gateway routes agent tokens only for /api/internal/agent/* on 9081 (internal-agent in apisix.yaml); a path
    elsewhere answers 404 at the gateway and the call fails on every cycle (the M12 tick did)."""
    import re
    from pathlib import Path

    source = (Path(__file__).resolve().parents[1] / "dxos_agent" / "client.py").read_text(encoding="utf-8")
    paths = re.findall(r'"(/api/internal/[^"?{]*)', source)
    assert paths, "no internal paths found in client.py"
    assert [p for p in paths if not p.startswith("/api/internal/agent/")] == []


def test_get_events_reads_one_page_and_ack_moves_the_cursor():
    calls: list = []
    reply = {"data": {"events": [{"id": 7, "topic": "tea.leaf_ticket.created"}], "cursor": 6}}
    gateway = _gateway_with(reply, calls=calls)
    assert gateway.get_events(25) == {"events": [{"id": 7, "topic": "tea.leaf_ticket.created"}], "cursor": 6}
    assert calls == [("GET", "http://gateway/api/internal/agent/events?limit=25", None)]

    calls.clear()
    gateway = _gateway_with({"data": {"cursor": 7}}, calls=calls)
    assert gateway.ack_events(7) == 7
    assert calls == [("POST", "http://gateway/api/internal/agent/events/ack", {"last_id": 7})]


def test_a_worker_call_for_an_event_passes_the_event_in_the_query_and_waits_10_seconds():
    import io

    from dxos_agent.client import CoreGatewayClient

    seen: list = []

    def urlopen(req, timeout):
        seen.append((req.get_method(), req.full_url, timeout))
        return io.BytesIO(b'{"suggestions": [{"action": "a"}]}')

    gateway = CoreGatewayClient("http://gateway", lambda: "token", urlopen_fn=urlopen)
    params = {"event_id": 7, "topic": "telemetry.reading.threshold_crossed", "subject": "pond:A 1"}
    assert gateway.get_app_worker("shrimp-farm", "/agent/pond-watch", params) == [{"action": "a"}]
    assert seen == [("GET", "http://gateway/apps/shrimp-farm/agent/pond-watch?event_id=7&topic=telemetry.reading.threshold_crossed&subject=pond%3AA+1", 10.0)]


def test_post_session_summary_sends_the_four_parts_only_when_given():
    calls: list = []
    gateway = _gateway_with({"ok": True}, calls=calls)
    parts = {"chu_de": "a", "yeu_cau": "b", "trang_thai": "c", "viec_can_lam": "d"}

    assert gateway.post_session_summary("s1", "text", 8, run_id="r1", summary_parts=parts) is True
    assert gateway.post_session_summary("s1", "text", 9) is True
    assert calls[0][2] == {"session_id": "s1", "summary": "text", "summarized_turn": 8, "run_id": "r1", "summary_parts": parts}
    assert "summary_parts" not in calls[1][2]
