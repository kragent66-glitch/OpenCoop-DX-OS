# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Throwaway Postgres and the install's database step, reused from platform/cli (run with its requirements too)."""
import base64
import importlib.util
import json
import sys
from datetime import date
from decimal import Decimal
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

from tea_cupping import store  # noqa: E402


@pytest.fixture(scope="session")
def app_db_url(pg_url):
    """Schema and role app_tea_cupping with migrations/ applied as that role, exactly as ./dxos install does."""
    with psycopg.connect(pg_url, autocommit=True) as admin:
        drop_app_database(admin, "tea-cupping")
        password = ensure_app_database(admin, "tea-cupping", APP_DIR / "migrations")
    return make_conninfo(pg_url, user="app_tea_cupping", password=password)


@pytest.fixture
def db(app_db_url, monkeypatch):
    """Empty tables and DXOS_APP_DB_URL set; yields a connection as the app role."""
    monkeypatch.setenv("DXOS_APP_DB_URL", app_db_url)
    with store.connect(app_db_url) as conn:
        conn.execute("TRUNCATE photos, cards, sessions")
        yield conn


def add_session(conn, htx="TC", lot_id="lot-1", lot_code="TC-CHE-001", product="Chè Tân Cương", cupped_on=date(2030, 5, 2),
                blind=False, check_type="dau_me", batch_code="", **extra) -> int:
    return store.create_session(
        conn, htx, lot_id=lot_id, lot_code=lot_code, product=product, batch_code=batch_code, check_type=check_type,
        tea_grams=Decimal("3.0"), water_ml=150, water_temp_c=85, steep_seconds=300, water_source="Nước suối",
        blind=blind, cupped_on=cupped_on, created_by="kc-officer-1", created_by_name="Cán bộ Một", **extra)


def add_card(conn, session_id, sub="kc-officer-1", name="Cán bộ Một", scores=(8, 8, 8, 8), tags=(), note="", htx="TC"):
    keys = ("appearance", "liquor", "aroma", "taste")
    assert store.upsert_card(conn, htx, session_id, sub, name, dict(zip(keys, scores)), list(tags), note) == "ok"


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


def acting(sub="kc-approver", htx="TC", role="manager") -> dict:
    """What the web's executor sends for an approved AI proposal: the apps actor's token plus the three acting headers."""
    claims = {"sub": "service-account-dxos-apps-actor", "azp": "dxos-apps-actor"}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return {"Authorization": f"Bearer h.{payload}.s", "X-DXOS-Acting-Sub": sub, "X-DXOS-Acting-Role": role,
            "X-DXOS-Acting-Htx": htx}
