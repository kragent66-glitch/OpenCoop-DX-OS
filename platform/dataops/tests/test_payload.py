# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from datetime import datetime, timedelta, timezone

import pytest

from dxos_dataops.payload import Rejected, parse_message

NOW = datetime(2026, 11, 9, 8, 0, tzinfo=timezone.utc)
T = "htx/TC/plot/P-TC-001/soil_moisture"


def rejected(topic, body):
    with pytest.raises(Rejected) as exc:
        parse_message(topic, body, NOW)
    return exc.value


def reason(topic, body):
    return rejected(topic, body).reason


def test_valid_reading():
    r = parse_message(T, b'{"ts":"2026-11-09T06:30:00+07:00","value":23.4}', NOW)
    assert (r.htx_code, r.parcel_code, r.sensor, r.value) == ("TC", "P-TC-001", "soil_moisture", 23.4)
    assert r.ts == datetime(2026, 11, 8, 23, 30, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    "topic",
    ["htx/TC/plot/P1", "x/TC/plot/P1/soil_moisture", "htx//plot/P1/soil_moisture", "htx/TC/plot/P1/a/b"],
)
def test_bad_topic(topic):
    err = rejected(topic, b"{}")
    assert err.reason == "bad_topic"
    assert err.htx_code is None


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"[]",
        b"\xff\xfe",
        b'{"ts":"2026-11-09T08:00:00Z","value":"1"}',
        b'{"ts":"2026-11-09T08:00:00Z","value":true}',
        b'{"ts":"2026-11-09T08:00:00Z"}',
    ],
)
def test_bad_json(body):
    err = rejected(T, body)
    assert err.reason == "bad_json"
    assert err.htx_code == "TC"


@pytest.mark.parametrize(
    "body",
    [
        b'{"value":1}',
        b'{"ts":123,"value":1}',
        b'{"ts":"2026-11-09T08:00:00","value":1}',
        b'{"ts":"garbage","value":1}',
        b'{"ts":"0001-01-01T00:00:00+05:00","value":1}',
        b'{"ts":"9999-12-31T23:59:59-05:00","value":1}',
    ],
)
def test_bad_ts(body):
    assert reason(T, body) == "bad_ts"


def test_future_ts_boundary():
    ok = (NOW + timedelta(minutes=5)).isoformat()
    assert parse_message(T, f'{{"ts":"{ok}","value":1}}'.encode(), NOW).value == 1
    late = (NOW + timedelta(minutes=5, seconds=1)).isoformat()
    assert reason(T, f'{{"ts":"{late}","value":1}}'.encode()) == "future_ts"


def test_old_ts_accepted():
    assert parse_message(T, b'{"ts":"2020-01-01T00:00:00Z","value":1}', NOW).value == 1


def test_unknown_sensor():
    err = rejected("htx/TC/plot/P1/ph", b'{"ts":"2026-11-09T08:00:00Z","value":1}')
    assert (err.reason, err.htx_code) == ("unknown_sensor", "TC")


@pytest.mark.parametrize("value", ["100.1", "-0.1", "NaN", "Infinity", "-Infinity"])
def test_out_of_range(value):
    err = rejected(T, f'{{"ts":"2026-11-09T08:00:00Z","value":{value}}}'.encode())
    assert (err.reason, err.htx_code) == ("out_of_range", "TC")


@pytest.mark.parametrize("value", ["-10", "55"])
def test_inclusive_bounds(value):
    body = f'{{"ts":"2026-11-09T08:00:00Z","value":{value}}}'.encode()
    assert parse_message("htx/TC/plot/P1/air_temperature", body, NOW).value == float(value)


def test_check_order_ts_before_sensor():
    assert reason("htx/TC/plot/P1/ph", b'{"value":1}') == "bad_ts"


def test_deeply_nested_json_is_bad_json():
    # The broker's 1 KiB limit still allows ~1000 nested brackets, which exhaust json's recursion limit.
    assert reason(T, b"[" * 1024) == "bad_json"


# --- generic kinds a plugin declared: htx/<htx>/<kind>/<code>/<sensor> (spec 4.4) ---------------------------------

KINDS = {"sample_tank": {"level": (0, 300)}}
G = "htx/TC/sample_tank/T1/level"
GOOD = b'{"ts":"2026-11-09T07:59:00Z","value":120}'


def generic_reason(topic, body, kinds=KINDS):
    with pytest.raises(Rejected) as exc:
        parse_message(topic, body, NOW, kinds)
    return exc.value.reason, exc.value.htx_code


def test_a_declared_kind_is_parsed():
    r = parse_message(G, GOOD, NOW, KINDS)
    assert (r.htx_code, r.kind, r.parcel_code, r.sensor, r.value) == ("TC", "sample_tank", "T1", "level", 120.0)


def test_unknown_kind():
    assert generic_reason("htx/TC/unknown_kind/T1/level", GOOD) == ("unknown_kind", "TC")


def test_a_kind_is_unknown_without_a_kinds_map():
    assert generic_reason(G, GOOD, kinds=None) == ("bad_topic", None)


def test_unknown_sensor_of_a_declared_kind():
    assert generic_reason("htx/TC/sample_tank/T1/ph", GOOD) == ("unknown_sensor", "TC")


@pytest.mark.parametrize("value", ["301", "-0.1", "NaN"])
def test_out_of_range_of_a_declared_kind(value):
    assert generic_reason(G, f'{{"ts":"2026-11-09T07:59:00Z","value":{value}}}'.encode()) == ("out_of_range", "TC")


def test_declared_bounds_are_inclusive():
    for value in (0, 300):
        assert parse_message(G, f'{{"ts":"2026-11-09T07:59:00Z","value":{value}}}'.encode(), NOW, KINDS).value == value


@pytest.mark.parametrize("topic", ["htx/TC/sample_tank//level", "htx/TC/sample_tank/T1", "htx/TC//T1/level", "htx/TC/sample_tank/T1/level/x"])
def test_bad_topic_of_a_declared_kind(topic):
    assert generic_reason(topic, GOOD) == ("bad_topic", None)


def test_generic_checks_run_in_the_documented_order():
    assert generic_reason("htx/TC/unknown_kind/T1/level", b'{"value":1}')[0] == "bad_ts"
    assert generic_reason("htx/TC/unknown_kind/T1/level", b"nope")[0] == "bad_json"
    assert generic_reason("htx/TC/unknown_kind/T1/level", b'{"ts":"2026-11-09T09:00:00Z","value":1}')[0] == "future_ts"


def test_plot_and_batch_keep_their_ranges_when_kinds_are_given():
    assert parse_message(T, b'{"ts":"2026-11-09T08:00:00Z","value":100}', NOW, KINDS).kind == "plot"
    assert parse_message("htx/TC/batch/B1/roast_temp", b'{"ts":"2026-11-09T08:00:00Z","value":400}', NOW, KINDS).kind == "batch"
    assert generic_reason(T, b'{"ts":"2026-11-09T08:00:00Z","value":100.1}')[0] == "out_of_range"

