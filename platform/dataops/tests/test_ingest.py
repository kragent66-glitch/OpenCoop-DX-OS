# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from dxos_dataops.config import Config
from dxos_dataops.ingest import Worker, handle_message

NOW = datetime(2026, 11, 9, 8, 0, tzinfo=timezone.utc)
TOPIC = "htx/TC/plot/P-TC-001/soil_moisture"
BODY = b'{"ts":"2026-11-09T07:59:00Z","value":23.4}'


class FakeCursor:
    def __init__(self, rowcount=0, row=None):
        self.rowcount = rowcount
        self._row = row

    def fetchone(self):
        return self._row


class FakeDb:
    """Autocommit psycopg stand-in. `store` and `rejects` outlive connections, like the real tables."""

    def __init__(self, log, store, rejects, parcels=(("TC", "plot", "P-TC-001"),)):
        self.log = log
        self.store = store
        self.rejects = rejects
        self.parcels = set(parcels)
        self.fail = False
        self.closed = False

    def execute(self, sql, params=()):
        if self.fail:
            raise RuntimeError("db down")
        if "FROM telemetry.registered_assets" in sql:
            return FakeCursor(row=(1,) if (params[2], params[0], params[1]) in self.parcels else None)
        if "INSERT INTO telemetry.sensor_readings" in sql:
            key = params[:4]
            self.log.append(("insert", key))
            if key in self.store:
                return FakeCursor(0)
            self.store[key] = params[4]
            return FakeCursor(1)
        if "INSERT INTO telemetry.ingest_rejects" in sql:
            self.log.append(("reject", params))
            self.rejects.append(params)
            return FakeCursor(1)
        raise AssertionError(sql)

    @contextmanager
    def transaction(self):
        yield

    def close(self):
        self.closed = True


class FakeClient:
    def __init__(self, log):
        self.log = log
        self.disconnected = False

    def ack(self, mid, qos):
        self.log.append(("ack", mid, qos))

    def disconnect(self):
        self.disconnected = True


def live_body(minutes_ago=1):
    # Worker.on_message uses the real clock, so its messages must be timestamped relative to it.
    ts = (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat()
    return f'{{"ts":"{ts}","value":1}}'.encode()


def msg(topic=TOPIC, payload=None, mid=7):
    payload = payload or live_body()
    return SimpleNamespace(topic=topic, payload=payload, mid=mid, qos=1)


@pytest.fixture
def env(tmp_path):
    log, store, rejects = [], {}, []
    cfg = Config(
        db_url="x", s3_endpoint="", s3_access_key="", s3_secret_key="", mqtt_host="h", mqtt_port=1883,
        mqtt_ingest_password="p", devices={}, lake_bucket="b", hot_retention_days=30, interval_seconds=1,
        heartbeat_path=str(tmp_path / "hb"),
    )
    dbs = []

    def connect_db():
        dbs.append(FakeDb(log, store, rejects))
        return dbs[-1]

    return SimpleNamespace(log=log, store=store, rejects=rejects, cfg=cfg, dbs=dbs, connect_db=connect_db,
                           db=FakeDb(log, store, rejects), hb=tmp_path / "hb")


def test_valid_message_stored(env):
    assert handle_message(env.db, TOPIC, BODY, NOW) == "stored"
    assert len(env.store) == 1 and env.log[0][0] == "insert"


def test_conflict_is_duplicate(env):
    handle_message(env.db, TOPIC, BODY, NOW)
    assert handle_message(env.db, TOPIC, BODY, NOW) == "duplicate"
    assert len(env.store) == 1 and not env.rejects


def test_parcel_of_other_htx_rejected(env):
    topic = "htx/LB/plot/P-TC-001/soil_moisture"
    assert handle_message(env.db, topic, BODY, NOW) == "unknown_parcel"
    assert not env.store
    assert env.rejects[0][2:] == ("unknown_parcel", "LB")


def test_parse_failure_recorded_with_htx_when_known(env):
    assert handle_message(env.db, TOPIC, b"nope", NOW) == "bad_json"
    assert env.rejects[0][2:] == ("bad_json", "TC")
    assert handle_message(env.db, "bad/topic", b"{}", NOW) == "bad_topic"
    assert env.rejects[1][2:] == ("bad_topic", None)


def test_payload_truncated_to_256_bytes(env):
    handle_message(env.db, TOPIC, b"x" * 1000, NOW)
    assert len(env.rejects[0][1]) == 256


def make_worker(env):
    client = FakeClient(env.log)
    return Worker(env.cfg, lambda: client, env.connect_db), client


def test_ack_after_store(env):
    worker, client = make_worker(env)
    worker.on_message(client, None, msg())
    assert [e[0] for e in env.log] == ["insert", "ack"]
    assert env.log.count(("ack", 7, 1)) == 1
    assert env.hb.exists()


def test_rejected_message_is_acked(env):
    worker, client = make_worker(env)
    worker.on_message(client, None, msg(payload=b"nope"))
    assert [e[0] for e in env.log] == ["reject", "ack"]


def test_db_error_does_not_ack(env):
    worker, client = make_worker(env)
    worker.on_message(client, None, msg())  # opens the connection
    env.log.clear()
    env.dbs[0].fail = True
    worker.on_message(client, None, msg(mid=8))
    assert not any(e[0] == "ack" for e in env.log)
    assert client.disconnected and env.dbs[0].closed


def test_redelivery_after_db_error_stores_once(env):
    worker, client = make_worker(env)
    worker.on_message(client, None, msg())
    body = live_body(2)  # one body, so the redelivery has the same key
    env.dbs[0].fail = True
    worker.on_message(client, None, msg(mid=8, payload=body))
    assert len(env.store) == 1  # the failed message left nothing behind
    worker.on_message(client, None, msg(mid=8, payload=body))  # broker redelivery on a fresh connection
    worker.on_message(client, None, msg(mid=8, payload=body))  # and a second redelivery
    assert len(env.dbs) == 2 and len(env.store) == 2
    assert env.log.count(("ack", 8, 1)) == 2  # acked after each success, never after the failure


def test_simulated_values_pass_validation():
    from dxos_dataops.payload import SENSORS, parse_message
    from dxos_dataops.simulate import reading_value

    for hour in range(24):
        ts = datetime(2026, 11, 8, hour, 30, tzinfo=timezone.utc)
        for sensor in SENSORS:
            body = f'{{"ts":"{ts.isoformat()}","value":{reading_value(sensor, ts)}}}'.encode()
            assert parse_message(f"htx/TC/plot/P-TC-001/{sensor}", body, NOW).sensor == sensor


class FakePublishInfo:
    def __init__(self, published):
        self.published = published

    def wait_for_publish(self, timeout=None):  # paho returns normally on timeout
        pass

    def is_published(self):
        return self.published


class FakePublisher:
    def __init__(self, published):
        self.published = published
        self.sent = []

    def publish(self, topic, body, qos=0):
        self.sent.append((topic, qos))
        return FakePublishInfo(self.published)


def test_publish_timeout_raises():
    from dxos_dataops.simulate import publish_all

    with pytest.raises(RuntimeError, match="not completed"):
        publish_all({"TC": FakePublisher(False)}, [("TC", "P-TC-001")], NOW)


def test_completed_publish_does_not_raise():
    from dxos_dataops.payload import SENSORS
    from dxos_dataops.simulate import publish_all

    client = FakePublisher(True)
    publish_all({"TC": client}, [("TC", "P-TC-001")], NOW)
    assert len(client.sent) == len(SENSORS) and all(qos == 1 for _, qos in client.sent)


# --- generic kinds a plugin declared ------------------------------------------------------------------------------

from dxos_dataops.ingest import KindCache, TOPIC_FILTERS  # noqa: E402

GENERIC = "htx/TC/sample_tank/T1/level"
GENERIC_BODY = b'{"ts":"2026-11-09T07:59:00Z","value":120}'
KINDS = {"sample_tank": {"level": (0, 300)}}


class Rows:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return self._rows


class GenericDb(FakeDb):
    """FakeDb plus the tables of spec 4.4: asset_kinds and asset_readings."""

    def __init__(self, *args, kinds=(("sample_tank", [{"name": "level", "unit": "cm", "min": 0, "max": 300}]),), **kw):
        super().__init__(*args, **kw)
        self.kinds = list(kinds)
        self.kind_loads = 0
        self.readings = {}

    def execute(self, sql, params=()):
        if "FROM telemetry.asset_kinds" in sql:
            self.kind_loads += 1
            return Rows(self.kinds)
        if "INSERT INTO telemetry.asset_readings" in sql:
            key = params[:5]
            self.log.append(("insert_asset", key))
            if key in self.readings:
                return FakeCursor(0)
            self.readings[key] = params[5]
            return FakeCursor(1)
        return super().execute(sql, params)


@pytest.fixture
def gdb():
    return GenericDb([], {}, [], parcels=(("TC", "plot", "P-TC-001"), ("TC", "sample_tank", "T1")))


def test_the_worker_listens_to_one_general_filter():
    assert TOPIC_FILTERS == ("htx/+/+/+/+",)


def test_a_declared_kind_is_stored_then_duplicate(gdb):
    assert handle_message(gdb, GENERIC, GENERIC_BODY, NOW, KINDS) == "stored"
    assert handle_message(gdb, GENERIC, GENERIC_BODY, NOW, KINDS) == "duplicate"
    assert list(gdb.readings.values()) == [120.0] and not gdb.rejects


@pytest.mark.parametrize("topic, body, reason, htx", [
    ("htx/TC/unknown_kind/T1/level", GENERIC_BODY, "unknown_kind", "TC"),
    ("htx/TC/sample_tank/T1/ph", GENERIC_BODY, "unknown_sensor", "TC"),
    (GENERIC, b'{"ts":"2026-11-09T07:59:00Z","value":301}', "out_of_range", "TC"),
    ("htx/TC/sample_tank/T9/level", GENERIC_BODY, "unknown_asset", "TC"),
    ("htx/LB/sample_tank/T1/level", GENERIC_BODY, "unknown_asset", "LB"),  # an asset of another HTX is not this one's
    ("htx/TC/sample_tank//level", GENERIC_BODY, "bad_topic", None),
])
def test_generic_rejects_are_recorded(gdb, topic, body, reason, htx):
    assert handle_message(gdb, topic, body, NOW, KINDS) == reason
    assert gdb.rejects[-1][2:] == (reason, htx) and not gdb.readings


def test_an_unregistered_plot_is_still_unknown_parcel(gdb):
    assert handle_message(gdb, "htx/TC/plot/NOPE/soil_moisture", BODY, NOW, KINDS) == "unknown_parcel"
    assert gdb.rejects[-1][2:] == ("unknown_parcel", "TC")


def test_plot_messages_never_load_the_kinds(gdb):
    assert handle_message(gdb, TOPIC, BODY, NOW, lambda: pytest.fail("kinds loaded for a plot")) == "stored"
    assert gdb.kind_loads == 0 and len(gdb.store) == 1


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_the_kind_cache_reloads_after_30_seconds(gdb):
    clock = Clock()
    cache = KindCache(lambda: gdb, clock)
    assert cache() == KINDS and gdb.kind_loads == 1
    clock.now += 29
    cache()
    assert gdb.kind_loads == 1  # still fresh
    gdb.kinds.clear()  # the plugin was removed
    assert handle_message(gdb, GENERIC, GENERIC_BODY, NOW, cache) == "stored"  # the old map still holds for 30 s
    clock.now += 2
    assert handle_message(gdb, GENERIC, GENERIC_BODY, NOW, cache) == "unknown_kind"
    assert gdb.kind_loads == 2


def test_the_worker_stores_a_declared_kind(env):
    env.cfg_db = GenericDb(env.log, env.store, env.rejects, parcels=(("TC", "sample_tank", "T1"),))
    worker = Worker(env.cfg, lambda: FakeClient(env.log), lambda: env.cfg_db)
    client = FakeClient(env.log)
    worker.on_message(client, None, msg(topic=GENERIC, payload=live_body()))
    assert [e[0] for e in env.log] == ["insert_asset", "ack"]


def test_a_malformed_kind_row_is_skipped_with_a_warning_and_never_stalls_ingest(gdb, caplog):
    gdb.kinds = [("broken", [{"name": "level", "min": 0}]), ("not_a_list", {"x": 1}), ("sample_tank", gdb.kinds[0][1])]
    cache = KindCache(lambda: gdb, Clock())
    with caplog.at_level("WARNING"):
        assert cache() == KINDS
    assert [r.getMessage() for r in caplog.records].count("skipping malformed asset kind 'broken'") == 1
    assert any("'not_a_list'" in r.getMessage() for r in caplog.records)


def test_a_plot_message_is_stored_while_a_malformed_kind_row_exists(env):
    db = GenericDb(env.log, env.store, env.rejects, kinds=(("broken", [{"name": "level"}]),))
    worker = Worker(env.cfg, lambda: FakeClient(env.log), lambda: db)
    worker.on_message(FakeClient(env.log), None, msg())  # a plot message
    worker.on_message(FakeClient(env.log), None, msg(topic="htx/TC/broken/T1/level", mid=8))
    assert len(env.store) == 1
    assert [e[0] for e in env.log].count("ack") == 2 and env.rejects[-1][2] == "unknown_kind"


# --- threshold events (spec 4.4) ------------------------------------------------------------------------------------

POND = "htx/ST/pond/A1/dissolved_oxygen"
POND_KINDS = {"pond": {"dissolved_oxygen": (0, 20, {"below": 4}), "water_level": (0, 5, {"above": 4.5, "below": 0.5})}}


def pond_body(value, at=NOW):
    return f'{{"ts":"{at.isoformat()}","value":{value}}}'.encode()


class AlertDb(GenericDb):
    """GenericDb plus telemetry.alert_state and core.emit_event, with savepoints that undo what they wrapped."""

    def __init__(self, *args, **kw):
        super().__init__(*args, parcels=(("ST", "pond", "A1"),), **kw)
        self.alerts, self.events, self.emit_fails = {}, [], False

    @contextmanager
    def transaction(self):
        saved = (dict(self.alerts), list(self.events), dict(self.readings))
        try:
            yield
        except Exception:
            self.alerts, self.events, self.readings = saved
            raise

    def execute(self, sql, params=()):
        if "INSERT INTO telemetry.alert_state" in sql:
            key, stamp, now = params[:5], params[5], params[6]
            last = self.alerts.get(key)
            if last is not None and last > now - timedelta(minutes=15):
                return FakeCursor(0)
            self.alerts[key] = stamp
            return FakeCursor(1, row=(1,))
        if "core.emit_event" in sql:
            assert "'telemetry.reading.threshold_crossed'" in sql
            if self.emit_fails:
                raise RuntimeError("emit down")
            self.events.append(params)
            return FakeCursor(1, row=(1,))
        return super().execute(sql, params)


def test_a_reading_below_its_alert_emits_one_event_with_the_payload_of_the_spec():
    db = AlertDb([], {}, [])
    assert handle_message(db, POND, pond_body(3.2), NOW, POND_KINDS) == "stored"
    [(htx, subject, payload)] = db.events
    assert (htx, subject) == ("ST", "pond:A1")
    assert payload.obj == {"asset_type": "pond", "asset_code": "A1", "sensor": "dissolved_oxygen", "value": 3.2,
                           "bound": 4.0, "direction": "below", "reading_at": NOW.isoformat()}


def test_a_reading_at_the_bound_or_inside_emits_nothing():
    db = AlertDb([], {}, [])
    handle_message(db, POND, pond_body(4), NOW, POND_KINDS)
    handle_message(db, POND, pond_body(9), NOW + timedelta(seconds=1), POND_KINDS)
    assert db.events == []


def test_a_sensor_without_an_alert_never_emits():
    db = AlertDb([], {}, [])
    kinds = {"pond": {"dissolved_oxygen": (0, 20)}}
    handle_message(db, POND, pond_body(0.1), NOW, kinds)
    assert db.events == [] and db.alerts == {}


def test_a_second_low_reading_5_minutes_later_emits_nothing_and_one_16_minutes_later_emits_again():
    db = AlertDb([], {}, [])
    handle_message(db, POND, pond_body(3.2), NOW, POND_KINDS)
    later = NOW + timedelta(minutes=5)
    assert handle_message(db, POND, pond_body(3.1, later), later, POND_KINDS) == "stored"
    assert len(db.events) == 1
    later = NOW + timedelta(minutes=16)
    handle_message(db, POND, pond_body(3.0, later), later, POND_KINDS)
    assert len(db.events) == 2


def test_above_and_below_debounce_separately():
    db = AlertDb([], {}, [])
    topic = "htx/ST/pond/A1/water_level"
    handle_message(db, topic, pond_body(0.2), NOW, POND_KINDS)
    at = NOW + timedelta(minutes=1)
    handle_message(db, topic, pond_body(4.9, at), at, POND_KINDS)
    assert [e[2].obj["direction"] for e in db.events] == ["below", "above"]


def test_a_failing_emit_keeps_the_reading_and_writes_event_failed_and_the_debounce_is_not_spent():
    db = AlertDb([], {}, [])
    db.emit_fails = True
    assert handle_message(db, POND, pond_body(3.2), NOW, POND_KINDS) == "stored"
    assert list(db.readings.values()) == [3.2]
    assert db.rejects[-1][2:] == ("event_failed", "ST") and db.alerts == {}  # the savepoint undid the alert_state row
    db.emit_fails = False
    later = NOW + timedelta(minutes=1)
    handle_message(db, POND, pond_body(3.1, later), later, POND_KINDS)
    assert len(db.events) == 1


def test_a_duplicate_reading_emits_nothing():
    db = AlertDb([], {}, [])
    handle_message(db, POND, pond_body(3.2), NOW, POND_KINDS)
    db.alerts.clear()  # even with a free debounce slot
    assert handle_message(db, POND, pond_body(3.2), NOW, POND_KINDS) == "duplicate"
    assert len(db.events) == 1


def test_the_kind_cache_carries_the_alert_and_keeps_two_value_bounds_without_one():
    rows = (("pond", [{"name": "dissolved_oxygen", "unit": "mg/L", "min": 0, "max": 20, "alert": {"below": 4}},
                      {"name": "ph", "unit": "pH", "min": 0, "max": 14}]),)
    cache = KindCache(lambda: AlertDb([], {}, [], kinds=rows), Clock())
    assert cache() == {"pond": {"dissolved_oxygen": (0.0, 20.0, {"below": 4.0}), "ph": (0.0, 14.0)}}


def test_a_malformed_alert_drops_only_that_sensor_and_logs_it(caplog):
    good = {"name": "ph", "unit": "pH", "min": 0, "max": 14}
    rows = (("pond", [good, {"name": "x", "unit": "u", "min": 0, "max": 1, "alert": {"below": "low"}},
                      {"name": "y", "unit": "u", "min": 0, "max": 1, "alert": [1]}]),)
    with caplog.at_level("WARNING"):
        assert KindCache(lambda: AlertDb([], {}, [], kinds=rows), Clock())() == {"pond": {"ph": (0.0, 14.0)}}
    messages = [r.getMessage() for r in caplog.records]
    assert any("'x'" in m and "'pond'" in m for m in messages) and any("'y'" in m for m in messages)
