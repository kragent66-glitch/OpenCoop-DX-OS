# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from datetime import datetime, timezone

import pytest

from dxos_dataops.ingest import handle_message
from dxos_dataops.payload import Rejected, parse_message

NOW = datetime(2026, 11, 28, 9, 0, tzinfo=timezone.utc)
BODY = b'{"ts":"2026-11-28T08:00:00Z","value":265.0}'


class Cur:
    def __init__(self, rowcount=0, row=None):
        self.rowcount, self._row = rowcount, row

    def fetchone(self):
        return self._row


class Db:
    def __init__(self, batches=(("TC", "TC-MS-20261128-01"),)):
        self.batches, self.store, self.rejects = set(batches), {}, []

    def execute(self, sql, params=()):
        if "FROM public.processing_batches" in sql:
            return Cur(row=(1,) if (params[1], params[0]) in self.batches else None)
        if "INSERT INTO telemetry.batch_readings" in sql:
            if params[:4] in self.store:
                return Cur(0)
            self.store[params[:4]] = params[4]
            return Cur(1)
        if "INSERT INTO telemetry.ingest_rejects" in sql:
            self.rejects.append(params)
            return Cur(1)
        raise AssertionError(sql)


def test_stores_valid_batch_reading_and_rejects_unknown_batch():
    db = Db()
    assert handle_message(db, "htx/TC/batch/TC-MS-20261128-01/roast_temp", BODY, NOW) == "stored"
    assert handle_message(db, "htx/TC/batch/TC-MS-20261128-01/roast_temp", BODY, NOW) == "duplicate"
    assert handle_message(db, "htx/TC/batch/NO-SUCH-BATCH/roast_temp", BODY, NOW) == "unknown_batch"
    assert db.rejects[0][2:] == ("unknown_batch", "TC")


def test_batch_of_another_htx_is_unknown():
    db = Db(batches=(("LB", "LB-MS-20261128-01"),))
    assert handle_message(db, "htx/TC/batch/LB-MS-20261128-01/roast_temp", BODY, NOW) == "unknown_batch"


@pytest.mark.parametrize(
    "sensor,value,reason",
    [("roast_temp", 401, "out_of_range"), ("dry_temp", 201, "out_of_range"), ("dry_humidity", -1, "out_of_range"), ("soil_moisture", 20, "unknown_sensor")],
)
def test_batch_sensor_ranges(sensor, value, reason):
    body = b'{"ts":"2026-11-28T08:00:00Z","value":%d}' % value
    with pytest.raises(Rejected) as exc:
        parse_message(f"htx/TC/batch/B1/{sensor}", body, NOW)
    assert exc.value.reason == reason


def test_plot_sensor_names_are_not_batch_sensors_and_vice_versa():
    with pytest.raises(Rejected) as exc:
        parse_message("htx/TC/plot/P1/roast_temp", BODY, NOW)
    assert exc.value.reason == "unknown_sensor"
