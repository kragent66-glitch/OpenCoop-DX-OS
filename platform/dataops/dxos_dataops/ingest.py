# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import logging
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import paho.mqtt.client as mqtt
from psycopg.types.json import Jsonb

from .config import Config
from .payload import Kinds, Rejected, parse_message

log = logging.getLogger("dxos_ingest")

TOPIC_FILTERS = ("htx/+/+/+/+",)  # plot, batch and the kinds plugins declare (the broker ACL limits who may publish)
HEARTBEAT_SECONDS = 30
KINDS_TTL_SECONDS = 30
MAX_REJECT_PAYLOAD = 256

# One platform view; tea tables are an implementation detail of the view (platform/postgres/init/13-registered-assets.sql).
ASSET_SQL = """
SELECT 1 FROM telemetry.registered_assets
WHERE asset_kind = %s AND asset_code = %s AND tenant_code = %s
LIMIT 1"""
INSERT_SQL = """
INSERT INTO telemetry.sensor_readings (htx_code, parcel_code, sensor, ts, value)
VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING"""
INSERT_BATCH_SQL = """
INSERT INTO telemetry.batch_readings (htx_code, batch_code, sensor, ts, value)
VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING"""
INSERT_ASSET_SQL = """
INSERT INTO telemetry.asset_readings (htx_code, asset_kind, asset_code, sensor, ts, value)
VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING"""
# One event per (asset, sensor, direction) in 15 minutes: the upsert changes a row only when the last one is old enough.
ALERT_SQL = """
INSERT INTO telemetry.alert_state (htx_code, asset_type, asset_code, sensor, direction, last_emitted_at)
VALUES (%s, %s, %s, %s, %s, %s)
ON CONFLICT (htx_code, asset_type, asset_code, sensor, direction) DO UPDATE SET last_emitted_at = EXCLUDED.last_emitted_at
WHERE telemetry.alert_state.last_emitted_at <= %s - interval '15 minutes'
RETURNING 1"""
EMIT_SQL = "SELECT core.emit_event('telemetry.reading.threshold_crossed', %s, %s, %s)"
KINDS_SQL = "SELECT kind, sensors FROM telemetry.asset_kinds WHERE active"
REJECT_SQL = """
INSERT INTO telemetry.ingest_rejects (topic, payload, reason, htx_code)
VALUES (%s, %s, %s, %s)"""


def _bounds(kind: str, sensor: dict) -> tuple | None:
    """(min, max), plus the alert as a third item only when the sensor declares one.

    A malformed alert drops this sensor only (None, logged): its readings are rejected, the other sensors of the kind stay.
    """
    bounds = (float(sensor["min"]), float(sensor["max"]))
    if "alert" not in sensor:
        return bounds
    try:
        alert = {side: float(value) for side, value in sensor["alert"].items()}
    except (AttributeError, TypeError, ValueError):
        log.warning("skipping sensor '%s' of asset kind '%s': malformed alert", sensor["name"], kind)
        return None
    return bounds + (alert,) if alert else bounds


class KindCache:
    """The declared kinds, reloaded when older than 30 s so a plugin installed now gets readings without a restart."""

    def __init__(self, get_db, clock=time.monotonic):
        self.get_db, self.clock = get_db, clock
        self.kinds: Kinds = {}
        self.loaded_at: float | None = None

    def __call__(self) -> Kinds:
        if self.loaded_at is None or self.clock() - self.loaded_at > KINDS_TTL_SECONDS:
            kinds: Kinds = {}
            for kind, sensors in self.get_db().execute(KINDS_SQL).fetchall():
                try:
                    kinds[kind] = {s["name"]: b for s in sensors if (b := _bounds(kind, s)) is not None}
                except (AttributeError, KeyError, TypeError, ValueError):
                    # Hand-written SQL only; raising here would look like a database error and stall every message.
                    log.warning("skipping malformed asset kind '%s'", kind)
            self.kinds = kinds
            self.loaded_at = self.clock()
        return self.kinds


def handle_message(db, topic: str, payload: bytes, now: datetime, kinds=None) -> str:
    """Store or reject one message on an autocommit connection. Returns "stored", "duplicate" or the reject reason.

    `kinds` is the declared-kinds map or a callable returning it; plot and batch messages never call it.
    """
    try:
        parts = topic.split("/")
        generic = len(parts) == 5 and parts[2] not in ("plot", "batch")
        reading = parse_message(topic, payload, now, (kinds() if callable(kinds) else kinds) if generic else None)
        is_batch = reading.kind == "batch"
        if db.execute(ASSET_SQL, (reading.kind, reading.parcel_code, reading.htx_code)).fetchone() is None:
            raise Rejected("unknown_batch" if is_batch else "unknown_parcel" if reading.kind == "plot" else "unknown_asset", reading.htx_code)
    except Rejected as rej:
        db.execute(REJECT_SQL, (topic, payload[:MAX_REJECT_PAYLOAD], rej.reason, rej.htx_code))
        return rej.reason
    if reading.kind in ("plot", "batch"):
        cur = db.execute(INSERT_BATCH_SQL if is_batch else INSERT_SQL, (reading.htx_code, reading.parcel_code, reading.sensor, reading.ts, reading.value))
        return "stored" if cur.rowcount == 1 else "duplicate"
    with db.transaction():  # the reading and its event commit together, or neither does
        cur = db.execute(INSERT_ASSET_SQL, (reading.htx_code, reading.kind, reading.parcel_code, reading.sensor, reading.ts, reading.value))
        if cur.rowcount != 1:
            return "duplicate"
        crossed = _crossed(reading)
        if crossed is not None:
            try:
                with db.transaction():  # a savepoint: a failed event leaves the reading
                    _emit_threshold(db, reading, now, *crossed)
            except Exception:
                log.exception("threshold event failed for %s", topic)
                db.execute(REJECT_SQL, (topic, payload[:MAX_REJECT_PAYLOAD], "event_failed", reading.htx_code))
    return "stored"


def _crossed(reading) -> tuple[str, float] | None:
    """(direction, bound) when the value is outside the sensor's declared alert, else None."""
    alert = reading.alert or {}
    if "below" in alert and reading.value < alert["below"]:
        return "below", alert["below"]
    if "above" in alert and reading.value > alert["above"]:
        return "above", alert["above"]
    return None


def _emit_threshold(db, reading, now: datetime, direction: str, bound: float) -> None:
    key = (reading.htx_code, reading.kind, reading.parcel_code, reading.sensor, direction)
    if db.execute(ALERT_SQL, key + (now, now)).fetchone() is None:
        return  # an event for this asset, sensor and direction went out in the last 15 minutes
    body = {"asset_type": reading.kind, "asset_code": reading.parcel_code, "sensor": reading.sensor, "value": reading.value,
            "bound": bound, "direction": direction, "reading_at": reading.ts.isoformat()}
    db.execute(EMIT_SQL, (reading.htx_code, f"{reading.kind}:{reading.parcel_code}", Jsonb(body)))


class Worker:
    def __init__(self, cfg: Config, client_factory, connect_db):
        self.cfg = cfg
        self.client_factory = client_factory
        self.connect_db = connect_db
        self.db = None
        self.connected = threading.Event()
        self.rebuild = threading.Event()  # set after a database error: the client was disconnected on purpose
        self.heartbeat = Path(cfg.heartbeat_path)
        self.kinds = KindCache(lambda: self.db)

    def _drop_db(self) -> None:
        if self.db is not None:
            try:
                self.db.close()
            except Exception:
                pass
            self.db = None

    def on_message(self, client, userdata, msg) -> None:
        self.heartbeat.touch()
        try:
            if self.db is None or self.db.closed:
                self.db = self.connect_db()
            result = handle_message(self.db, msg.topic, msg.payload, datetime.now(timezone.utc), self.kinds)
        except Exception:
            # No ack: the broker redelivers once the session reconnects.
            log.exception("database error, dropping connection so the broker redelivers")
            self._drop_db()
            self.rebuild.set()
            client.disconnect()
            return
        if result not in ("stored", "duplicate"):
            log.warning("rejected %s: %s", msg.topic, result)
        client.ack(msg.mid, msg.qos)

    def _on_connect(self, client, userdata, flags, reason_code, properties):
        if reason_code == 0:
            client.subscribe([(topic, 1) for topic in TOPIC_FILTERS])
            self.connected.set()
        else:
            log.error("broker refused connection: %s", reason_code)

    def _on_disconnect(self, client, userdata, flags, reason_code, properties):
        self.connected.clear()

    def _start_client(self):
        if self.db is None or self.db.closed:
            self.db = self.connect_db()
        client = self.client_factory()
        client.on_connect = self._on_connect
        client.on_disconnect = self._on_disconnect
        client.on_message = self.on_message
        client.connect(self.cfg.mqtt_host, self.cfg.mqtt_port, keepalive=30)
        client.loop_start()
        return client

    def run(self, stop: threading.Event) -> None:
        client = None
        last_beat = float("-inf")
        while not stop.is_set():
            if client is None or self.rebuild.is_set():
                if client is not None:
                    client.loop_stop()
                    client = None
                self.rebuild.clear()
                try:
                    client = self._start_client()
                except Exception:
                    log.exception("startup failed (database or broker unavailable), retrying")
                    self._drop_db()
                    stop.wait(5)
                    continue
            if self.connected.is_set() and time.monotonic() - last_beat >= HEARTBEAT_SECONDS:  # only a connected worker is healthy
                self.heartbeat.touch()
                last_beat = time.monotonic()
            stop.wait(1)  # short tick so a database-error rebuild is noticed quickly
        if client is not None:
            client.disconnect()
            client.loop_stop()
        self._drop_db()


def make_client(cfg: Config) -> mqtt.Client:
    client = mqtt.Client(
        mqtt.CallbackAPIVersion.VERSION2, client_id="dxos-ingest", clean_session=False,
        protocol=mqtt.MQTTv311, manual_ack=True,
    )
    client.username_pw_set("dxos-ingest", cfg.mqtt_ingest_password)
    return client
