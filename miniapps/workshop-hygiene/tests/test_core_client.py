# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The core reads: the typed GraphQL variables, the Vietnam-time conversions, the role header and every failure as None."""
import io
import json
import urllib.error
import urllib.request
from datetime import date, datetime

import pytest

from workshop_hygiene import clock, core_client

AUTH = "Bearer h.p.s"


class FakeCore:
    """Replaces urlopen: one queued answer per call; every request is recorded."""

    def __init__(self):
        self.calls, self.answers = [], []

    def __call__(self, request, timeout=None):
        self.calls.append({"url": request.full_url, "timeout": timeout, "auth": request.get_header("Authorization"),
                           "role": request.get_header("X-hasura-role"), "body": json.loads(request.data)})
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, bytes):
            return io.BytesIO(answer)
        return io.BytesIO(json.dumps(answer).encode())


@pytest.fixture
def fake(monkeypatch):
    core = FakeCore()
    monkeypatch.setattr(urllib.request, "urlopen", core)
    return core


def test_lots_are_asked_with_a_timestamp_variable_at_vietnam_midnight_in_utc(fake):
    fake.answers.append({"data": {"lots": [{"lot_code": "TC-1", "created_at": "2030-05-14T17:30:00.123"},
                                           {"lot_code": "TC-2", "created_at": "2030-05-15T03:00:00"}]}})
    since = clock.day_start_utc(date(2030, 5, 15))
    lots = core_client.read_lots_since(AUTH, "officer", since)
    call = fake.calls[0]
    assert call["url"] == "http://apisix:9081/api/data/graphql" and call["timeout"] == 5
    assert (call["auth"], call["role"]) == (AUTH, "officer")
    assert "$since: timestamp!" in call["body"]["query"] and "timestamptz" not in call["body"]["query"]
    assert call["body"]["variables"] == {"since": "2030-05-14T17:00:00"}  # YYYY-MM-DDTHH:MM:SS, no suffix
    assert [lot.lot_code for lot in lots] == ["TC-1", "TC-2"]
    assert [clock.vn_date_of(lot.created_at) for lot in lots] == [date(2030, 5, 15), date(2030, 5, 15)]  # the core's UTC, as VN days
    assert lots[0].created_at == datetime(2030, 5, 14, 17, 30, 0, 123000)


def test_production_uses_the_agent_role_and_the_vietnam_day(fake):
    fake.answers.append({"data": {"lots": [{"id": "1"}, {"id": "2"}], "fresh_leaf_tickets": [{"id": "a"}],
                                  "processing_batches": []}})
    found = core_client.read_production_today(AUTH, clock.day_start_utc(date(2030, 5, 15)), date(2030, 5, 15))
    call = fake.calls[0]
    assert found == (2, 1, 0) and call["role"] == "agent" and call["auth"] == AUTH
    query = call["body"]["query"]
    assert "$s: timestamp!" in query and "$d: date!" in query and "timestamptz" not in query
    assert "weighed_at: {_gte: $s}" in query and "processed_on: {_eq: $d}" in query and "created_at: {_gte: $s}" in query
    assert call["body"]["variables"] == {"s": "2030-05-14T17:00:00", "d": "2030-05-15"}


def test_htx_name(fake):
    fake.answers.append({"data": {"htx_profiles": [{"name": "HTX Chè Tân Cương"}]}})
    assert core_client.read_htx_name(AUTH, "manager") == "HTX Chè Tân Cương"
    assert fake.calls[0]["role"] == "manager"
    fake.answers.append({"data": {"htx_profiles": []}})
    assert core_client.read_htx_name(AUTH, "manager") is None


FAILURES = [
    urllib.error.HTTPError("http://apisix", 500, "err", {}, io.BytesIO(b"{}")),
    urllib.error.HTTPError("http://apisix", 401, "err", {}, io.BytesIO(b"{}")),
    urllib.error.URLError("down"),
    TimeoutError("slow"),
    b"not json",
    b"",
    {"errors": [{"message": "field not found"}]},
    {"data": None},
    {"data": {"lots": None, "htx_profiles": None, "fresh_leaf_tickets": None}},
    {"data": {"lots": [{"lot_code": "X", "created_at": "yesterday"}]}},
    {"data": {"lots": [{"nope": 1}]}},
    ["a list"],
]


@pytest.mark.parametrize("answer", FAILURES, ids=range(len(FAILURES)))
def test_every_failure_is_none(fake, answer):
    for call in (lambda: core_client.read_htx_name(AUTH, "officer"),
                 lambda: core_client.read_lots_since(AUTH, "officer", datetime(2030, 5, 14, 17)),
                 lambda: core_client.read_production_today(AUTH, datetime(2030, 5, 14, 17), date(2030, 5, 15))):
        fake.answers.append(answer)
        assert call() is None
