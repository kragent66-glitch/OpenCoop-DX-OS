# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Throwaway Postgres and the install's database step, reused from platform/cli (run with its requirements too)."""
import base64
import importlib.util
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

APP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_DIR))

# The CLI's pg_url fixture (and its sys.path entry for dxos_cli), loaded under another name than "conftest".
_spec = importlib.util.spec_from_file_location("cli_conftest", APP_DIR.parents[1] / "platform/cli/tests/conftest.py")
_cli_conftest = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_cli_conftest)
pg_url = _cli_conftest.pg_url

from dxos_cli.database import drop_app_database, ensure_app_database  # noqa: E402

from workshop_hygiene import checklist, store  # noqa: E402


@pytest.fixture(scope="session")
def app_db_url(pg_url):
    """Schema and role app_workshop_hygiene with migrations/ applied as that role, exactly as ./dxos install does."""
    with psycopg.connect(pg_url, autocommit=True) as admin:
        drop_app_database(admin, "workshop-hygiene")
        password = ensure_app_database(admin, "workshop-hygiene", APP_DIR / "migrations")
    return make_conninfo(pg_url, user="app_workshop_hygiene", password=password)


@pytest.fixture
def db(app_db_url, monkeypatch):
    """Empty tables and DXOS_APP_DB_URL set; yields a connection as the app role."""
    monkeypatch.setenv("DXOS_APP_DB_URL", app_db_url)
    with store.connect(app_db_url) as conn:
        conn.execute("TRUNCATE followups, remediations, hygiene_items, hygiene_logs, scale_checks, calibrations, maintenance, "
                     "equipment, areas, settings")
        yield conn


def add_equipment(conn, htx="TC", code="CAN-01", name="Cân thu mua 1", kind="can_thu_mua", tolerance_g=20, calibration_months=12,
                  maintenance_days=None, active=True):
    """A scale (the default) or a machine; the CHECK constraints decide which columns it needs."""
    scale = kind in ("can_thu_mua", "can_dong_goi")
    return conn.execute(
        """INSERT INTO equipment (htx_code, code, name, kind, scale_type, max_kg, tolerance_g, calibration_months,
                                  maintenance_days, created_by, active)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'kc-manager-tc', %s) RETURNING id""",
        (htx, code, name, kind, "dien_tu" if scale else None, 60 if scale else None, tolerance_g if scale else None,
         calibration_months if scale else None, None if scale else maintenance_days, active)).fetchone()[0]


def add_calibration(conn, equipment, done_on="2030-05-01", next_due="2031-05-01", htx="TC", result="dat"):
    return conn.execute(
        """INSERT INTO calibrations (htx_code, equipment_id, done_on, next_due, method, provider, result, signed_by, signed_name)
           VALUES (%s, %s, %s, %s, 'kiem_dinh_ngoai', 'Trung tâm Đo lường', %s, 'kc-officer-1', 'Cán bộ Một') RETURNING id""",
        (htx, equipment, done_on, next_due, result)).fetchone()[0]


def add_maintenance(conn, equipment, done_on="2030-05-10", htx="TC"):
    return conn.execute(
        """INSERT INTO maintenance (htx_code, equipment_id, done_on, kind, cleaned, belts_bearings_ok, guards_ok,
                                    food_grade_lube, signed_by, signed_name)
           VALUES (%s, %s, %s, 'bao_duong', true, true, true, true, 'kc-officer-1', 'Cán bộ Một') RETURNING id""",
        (htx, equipment, done_on)).fetchone()[0]


def all_ok(**changes):
    """The five checklist items as store.add_log wants them."""
    items = {key: ("dat", "") for key in checklist.ITEM_KEYS}
    items.update(changes)
    return items


def add_log(conn, work_date, shift="sang", phase="dau_ca", htx="TC", items=None):
    from datetime import date

    signer = ("kc-officer-1", "Cán bộ Một", datetime(2030, 5, 15, 3, 0, tzinfo=timezone.utc))
    return store.add_log(conn, htx, date.fromisoformat(work_date), shift, phase, "", items or all_ok(), signer)


def acting(sub="kc-approver", htx="TC", role="manager") -> dict:
    """What the web's executor sends: the apps actor's token plus the three acting headers."""
    claims = {"sub": "service-account-dxos-apps-actor", "azp": "dxos-apps-actor"}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return {"Authorization": f"Bearer h.{payload}.s", "X-DXOS-Acting-Sub": sub, "X-DXOS-Acting-Role": role,
            "X-DXOS-Acting-Htx": htx}


def bearer(sub="kc-manager-tc", htx="TC", roles=("manager",), name="Quản trị TC") -> dict:
    claims = {"sub": sub, "name": name, "htx_code": htx, "realm_access": {"roles": list(roles)}}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return {"Authorization": f"Bearer h.{payload}.s"}


GATEWAY_SECRET = "test-gateway-secret"


@pytest.fixture(autouse=True)
def through_the_gateway(monkeypatch):
    """The tests act as APISIX: the app gets its secret, and every TestClient sends it (a test may drop it)."""
    from fastapi.testclient import TestClient

    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", GATEWAY_SECRET)
    original = TestClient.__init__

    def init(self, *args, **kwargs):
        original(self, *args, **kwargs)
        self.headers["X-Dxos-App-Gateway"] = GATEWAY_SECRET

    monkeypatch.setattr(TestClient, "__init__", init)
