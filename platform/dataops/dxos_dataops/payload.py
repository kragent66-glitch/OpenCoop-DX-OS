# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import json
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Mapping

# Inclusive valid ranges per sensor (spec section 4.2).
SENSORS: dict[str, tuple[float, float]] = {
    "soil_moisture": (0, 100),
    "soil_temperature": (-10, 60),
    "air_temperature": (-10, 55),
    "air_humidity": (0, 100),
    "rainfall": (0, 500),
}

# Workshop sensors on htx/<HTX>/batch/<batch_code>/<sensor> (roasting pan, drying room).
BATCH_SENSORS: dict[str, tuple[float, float]] = {
    "roast_temp": (0, 400),
    "dry_temp": (0, 200),
    "dry_humidity": (0, 100),
}

MAX_FUTURE = timedelta(minutes=5)


class Rejected(Exception):
    def __init__(self, reason: str, htx_code: str | None = None):
        super().__init__(reason)
        self.reason = reason
        self.htx_code = htx_code


@dataclass(frozen=True)
class Reading:
    htx_code: str
    parcel_code: str
    sensor: str
    ts: datetime
    value: float
    kind: str = "plot"  # "batch": parcel_code holds the processing batch code; any other kind: the plugin asset code
    alert: Mapping[str, float] | None = None  # the sensor's declared {below?, above?}; only plugin kinds can have one


# kind -> sensor -> (min, max), or (min, max, alert) when the sensor declares an alert: the declarations of
# telemetry.asset_kinds (spec 4.4, 4.4 of Phase 3). Readers of the range use indexes 0 and 1 only.
Kinds = dict[str, dict[str, tuple]]


def parse_message(topic: str, payload: bytes, now: datetime, kinds: Kinds | None = None) -> Reading:
    """Validate one MQTT message in spec 4.3 order; raise Rejected on the first failure.

    plot and batch use the ranges above. Any other kind needs `kinds`; without it the topic is bad, as before.
    """
    parts = topic.split("/")
    if len(parts) != 5 or parts[0] != "htx" or not (parts[1] and parts[2] and parts[3] and parts[4]):
        raise Rejected("bad_topic")
    if parts[2] not in ("plot", "batch") and kinds is None:
        raise Rejected("bad_topic")
    _, htx, kind, parcel, sensor = parts

    try:
        body = json.loads(payload)
    except (ValueError, RecursionError):  # ValueError includes UnicodeDecodeError; RecursionError is deeply nested input
        raise Rejected("bad_json", htx) from None
    value = body.get("value") if isinstance(body, dict) else None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise Rejected("bad_json", htx)

    raw_ts = body.get("ts")
    try:
        ts = datetime.fromisoformat(raw_ts)
        if ts.tzinfo is None:
            raise ValueError("naive timestamp")
        ts = ts.astimezone(timezone.utc)
    except (TypeError, ValueError, OverflowError):  # OverflowError: UTC result outside datetime range
        raise Rejected("bad_ts", htx) from None
    if ts - now > MAX_FUTURE:
        raise Rejected("future_ts", htx)

    if kind in ("plot", "batch"):
        bounds = (BATCH_SENSORS if kind == "batch" else SENSORS).get(sensor)
    elif kind in kinds:
        bounds = kinds[kind].get(sensor)
    else:
        raise Rejected("unknown_kind", htx)
    if bounds is None:
        raise Rejected("unknown_sensor", htx)
    if not bounds[0] <= value <= bounds[1]:  # false for NaN
        raise Rejected("out_of_range", htx)
    return Reading(htx, parcel, sensor, ts, float(value), kind, bounds[2] if len(bounds) > 2 else None)
