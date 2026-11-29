# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import psycopg
import pytest

from dxos_cli.steps import InstallError
from dxos_cli.telemetry import deactivate_kinds, delete_kinds, register_kinds

TANK = {"kind": "sample_tank", "label_vi": "Bể mẫu", "ngsi_type": "Tank",
        "sensors": [{"name": "level", "unit": "cm", "min": 0, "max": 300}]}


@pytest.fixture
def conn(pg_url):
    with psycopg.connect(pg_url, autocommit=True) as c:
        for table in ("assets", "asset_readings", "asset_kinds"):
            c.execute(f"TRUNCATE telemetry.{table}")
        yield c
        for table in ("assets", "asset_readings", "asset_kinds"):
            c.execute(f"TRUNCATE telemetry.{table}")


def registered(conn):
    return set(conn.execute("SELECT tenant_code, asset_kind, asset_code FROM telemetry.registered_assets").fetchall())


def count(conn, table):
    return conn.execute(f"SELECT count(*) FROM telemetry.{table}").fetchone()[0]


def add_asset(conn, kind="sample_tank", **cols):
    conn.execute("INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code, owner_app) VALUES ('TC', %s, 'T1', 'hello-node')",
                 (kind,))
    for name, value in cols.items():
        conn.execute(f"UPDATE telemetry.assets SET {name} = %s WHERE asset_code = 'T1'", (value,))


def test_register_creates_then_is_idempotent(conn):
    assert register_kinds(conn, "hello-node", [TANK]) == ["sample_tank"]
    assert register_kinds(conn, "hello-node", [TANK]) == []


def test_register_stores_the_declaration(conn):
    register_kinds(conn, "hello-node", [TANK])
    row = conn.execute("SELECT owner_app, label_vi, ngsi_type, sensors, active FROM telemetry.asset_kinds").fetchone()
    assert row == ("hello-node", "Bể mẫu", "Tank", TANK["sensors"], True)


def test_register_updates_a_changed_declaration(conn):
    register_kinds(conn, "hello-node", [TANK])
    wider = {**TANK, "sensors": [{"name": "level", "unit": "cm", "min": 0, "max": 500}]}
    assert register_kinds(conn, "hello-node", [wider]) == []
    assert conn.execute("SELECT sensors FROM telemetry.asset_kinds").fetchone()[0][0]["max"] == 500


def test_a_kind_of_another_app_is_refused(conn):
    register_kinds(conn, "app-a", [TANK])
    with pytest.raises(InstallError):
        register_kinds(conn, "app-b", [TANK])
    assert conn.execute("SELECT owner_app FROM telemetry.asset_kinds").fetchone() == ("app-a",)


def test_deactivate_hides_assets_but_keeps_rows(conn):
    register_kinds(conn, "hello-node", [TANK])
    add_asset(conn)
    conn.execute("INSERT INTO telemetry.asset_readings (htx_code, asset_kind, asset_code, sensor, ts, value)"
                 " VALUES ('TC', 'sample_tank', 'T1', 'level', now(), 12)")
    assert ("TC", "sample_tank", "T1") in registered(conn)
    deactivate_kinds(conn, "hello-node")
    assert ("TC", "sample_tank", "T1") not in registered(conn)
    assert (count(conn, "assets"), count(conn, "asset_readings")) == (1, 1)
    assert register_kinds(conn, "hello-node", [TANK]) == []  # it existed, so this call created nothing
    assert ("TC", "sample_tank", "T1") in registered(conn)


def test_deactivate_keeps_the_kinds_asked_for(conn):
    register_kinds(conn, "hello-node", [TANK, {**TANK, "kind": "sample_pump"}])
    deactivate_kinds(conn, "hello-node", frozenset({"sample_tank"}))
    assert dict(conn.execute("SELECT kind, active FROM telemetry.asset_kinds").fetchall()) == {"sample_tank": True, "sample_pump": False}


def test_deactivate_touches_only_the_apps_own_kinds(conn):
    register_kinds(conn, "app-a", [TANK])
    deactivate_kinds(conn, "app-b")
    assert conn.execute("SELECT active FROM telemetry.asset_kinds").fetchone() == (True,)


def test_legacy_plot_and_batch_rows_stay_registered(conn):
    conn.execute("INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code) VALUES ('X1', 'plot', 'P1'), ('X1', 'batch', 'B1')")
    assert {("X1", "plot", "P1"), ("X1", "batch", "B1")} <= registered(conn)


def test_inactive_asset_is_not_registered(conn):
    register_kinds(conn, "hello-node", [TANK])
    add_asset(conn, active=False)
    assert ("TC", "sample_tank", "T1") not in registered(conn)


def test_asset_of_an_unknown_kind_is_not_registered(conn):
    add_asset(conn, kind="never_declared")
    assert ("TC", "never_declared", "T1") not in registered(conn)


def test_delete_kinds_removes_only_kinds_without_assets(conn):
    register_kinds(conn, "hello-node", [TANK, {**TANK, "kind": "sample_pump"}])
    add_asset(conn)
    delete_kinds(conn, ["sample_tank", "sample_pump"])
    assert conn.execute("SELECT kind FROM telemetry.asset_kinds").fetchall() == [("sample_tank",)]
    assert count(conn, "assets") == 1


def test_the_view_keeps_its_three_columns(conn):
    cols = conn.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'telemetry'"
                        " AND table_name = 'registered_assets' ORDER BY ordinal_position").fetchall()
    assert cols == [("tenant_code",), ("asset_kind",), ("asset_code",)]
