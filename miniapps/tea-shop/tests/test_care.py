# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Customer care entry points of the shop: the public catalogue, the care reference of an order, the delivered event."""
import base64
import json
import re
import urllib.request
import uuid

import pytest
from conftest import add_product, bearer
from fastapi.testclient import TestClient
from test_core_lots import FakeCore
from test_pages import place

from tea_shop import core, main

MANAGER = bearer()
SESSION = "3f2b1c2e-8a5d-4c1b-9d57-0c8e8b0a1f11"
LINK = "https://t.me/OpenCoopBot?start=shop_TC"


@pytest.fixture
def fake(monkeypatch):
    fake_core = FakeCore()
    monkeypatch.setattr(urllib.request, "urlopen", fake_core)
    return fake_core


@pytest.fixture(autouse=True)
def no_care_link(monkeypatch):
    """By default care is off: the page's lookup of the link answers nothing."""
    monkeypatch.setattr(core, "care_link", lambda htx: None)


@pytest.fixture
def client(db):
    with TestClient(main.app, root_path=main.PREFIX, raise_server_exceptions=False, follow_redirects=False) as test_client:
        yield test_client


def test_catalog_lists_what_the_public_page_shows_and_never_the_exact_stock(client, db):
    shown = add_product(db, name="Chè Shan tuyết", pack="Gói 200g", price_vnd=150000, stock=37, lot_code="TC-CHE-20261110-001")
    sold_out = add_product(db, name="Chè Ô long", pack="Gói 100g", price_vnd=90000, stock=0)
    add_product(db, name="Chè ngừng bán", stock=5, active=False)
    add_product(db, htx="LB", name="Chè của HTX khác", stock=5)
    db.execute("INSERT INTO promotions (htx_code, product_id, discount_pct, starts_on, ends_on, created_by) "
               "VALUES ('TC', %s, 10, current_date - 1, current_date + 5, 'kc-1')", (shown,))
    res = client.get("/public/TC/catalog.json")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("application/json")
    body = res.json()
    assert set(body) <= {"shop_url", "products"}
    by_code = {p["code"]: p for p in body["products"]}
    assert set(by_code) == {str(shown), str(sold_out)}  # the product id is the code; inactive and other HTX left out
    assert by_code[str(shown)] == {"code": str(shown), "name": "Chè Shan tuyết", "pack": "Gói 200g", "price_vnd": 135000,
                                   "in_stock": True, "url": None}  # the price the page shows: promotion applied
    assert by_code[str(sold_out)]["in_stock"] is False
    assert all(isinstance(p["price_vnd"], int) and isinstance(p["in_stock"], bool) for p in body["products"])
    # No exact stock anywhere; the product ids are random uuids, so they are taken out before looking for the stock figure.
    without_ids = res.text.replace(str(shown), "").replace(str(sold_out), "")
    assert not re.search(r"stock\"\s*:\s*\d", res.text) and "37" not in without_ids
    assert body["shop_url"] == "/apps/tea-shop/public/TC"


def test_catalog_needs_no_token_and_refuses_a_malformed_cooperative(client, db):
    assert client.get("/public/TC/catalog.json").json()["products"] == []
    assert client.get("/public/bad code!/catalog.json").status_code == 404


def test_public_page_shows_the_care_button_only_when_care_is_enabled(client, db, monkeypatch):
    add_product(db)
    assert "Hỏi HTX qua Telegram" not in client.get("/public/TC").text
    monkeypatch.setattr(core, "care_link", lambda htx: LINK if htx == "TC" else None)
    page = client.get("/public/TC").text
    assert "Hỏi HTX qua Telegram" in page and f'href="{LINK}"' in page
    assert "Hỏi HTX qua Telegram" not in client.get("/public/LB").text


def test_care_link_lookup_asks_the_core_in_app_mode_and_never_fails_the_page(fake, monkeypatch):
    monkeypatch.undo()  # use the real core.care_link
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3")
    monkeypatch.setattr(urllib.request, "urlopen", fake)
    core.CARE_LINKS.clear()
    fake.answers.append((200, {"url": LINK}))
    assert core.care_link("TC") == LINK
    assert core.care_link("TC") == LINK  # cached: one call
    assert len(fake.calls) == 1 and fake.calls[0]["url"].endswith("/api/internal/apps/core/care-link")
    core.CARE_LINKS.clear()
    fake.answers.append(OSError("down"))
    assert core.care_link("LB") is None


def test_the_order_form_keeps_the_care_reference_as_a_hidden_field(client, db):
    add_product(db)
    page = client.get(f"/public/TC?care={SESSION}").text
    assert f'<input type="hidden" name="care" value="{SESSION}">' in page
    assert 'name="care"' not in client.get("/public/TC").text
    assert 'name="care"' not in client.get("/public/TC?care=not-a-uuid").text


def test_an_order_stores_a_valid_care_reference_and_ignores_the_rest(client, db):
    product = add_product(db, stock=20)
    place(client, [(product, 1)], care=SESSION, customer_name="Có tham chiếu")
    place(client, [(product, 1)], care="not-a-uuid", customer_name="Sai tham chiếu")
    place(client, [(product, 1)], customer_name="Không tham chiếu")
    got = dict(db.execute("SELECT customer_name, care_session_id FROM orders").fetchall())
    assert got == {"Có tham chiếu": uuid.UUID(SESSION), "Sai tham chiếu": None, "Không tham chiếu": None}
    assert SESSION not in client.get("/", headers=MANAGER).text  # never shown to anyone


def shipping_order(client, db, care=None):
    product = add_product(db, stock=20)
    place(client, [(product, 1)], **({"care": care} if care else {}))
    order_id = db.execute("SELECT id FROM orders").fetchone()[0]
    db.execute("UPDATE orders SET status = 'SHIPPING' WHERE id = %s", (order_id,))
    return order_id


def test_delivering_an_order_emits_order_delivered_with_ids_only(client, db, fake):
    order_id = shipping_order(client, db, care=SESSION)
    fake.answers.append((201, {"id": 1, "topic": "app.tea-shop.order.delivered"}))
    res = client.post(f"/orders/{order_id}/advance", headers=MANAGER)
    assert res.status_code == 303
    assert db.execute("SELECT status FROM orders").fetchone()[0] == "DONE"
    call = fake.calls[0]
    assert call["method"] == "POST" and call["url"].endswith("/api/internal/apps/core/events")
    # Always app mode: the app's gateway key and the order's cooperative, never the user's token.
    assert call["auth"] is None and "authorization" not in call["headers"]
    assert call["headers"]["x-dxos-htx"] == "TC" and call["headers"]["x-dxos-app-gateway"] == "test-gateway-secret"
    assert call["body"]["topic"] == "order.delivered" and call["body"]["subject"] == str(order_id)
    payload = call["body"]["payload"]
    assert set(payload) == {"order_id", "delivered_at", "session_id"}
    assert payload["order_id"] == str(order_id) and payload["session_id"] == SESSION
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T[\d:.]+(\+00:00|Z)", payload["delivered_at"])
    text = json.dumps(call["body"], ensure_ascii=False)
    assert "Nguyễn Văn Khách" not in text and "0912" not in text and "Đường Chè" not in text  # no name, phone or address


def test_the_event_never_carries_a_token_whatever_client_the_manager_used(client, db, fake):
    claims = {"sub": "kc-manager-tc", "azp": "some-mobile-client", "htx_code": "TC", "realm_access": {"roles": ["manager"]}}
    token = "Bearer h." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=") + ".s"
    order_id = shipping_order(client, db)
    fake.answers.append((201, {"id": 1}))
    assert client.post(f"/orders/{order_id}/advance", headers={"Authorization": token}).status_code == 303
    assert fake.calls[0]["auth"] is None and fake.calls[0]["headers"]["x-dxos-htx"] == "TC"


def test_a_failed_emit_is_logged_as_a_warning_with_the_order(client, db, fake, caplog):
    order_id = shipping_order(client, db)
    fake.answers.append((403, {"error": {"code": "SERVICE_NOT_DECLARED"}}))
    with caplog.at_level("WARNING", logger="tea_shop"):
        assert client.post(f"/orders/{order_id}/advance", headers=MANAGER).status_code == 303
    assert db.execute("SELECT status FROM orders").fetchone()[0] == "DONE"
    assert any("order.delivered" in r.getMessage() and str(order_id) in r.getMessage() for r in caplog.records)


def test_an_order_without_a_care_reference_carries_a_null_session(client, db, fake):
    order_id = shipping_order(client, db)
    fake.answers.append((201, {"id": 1}))
    client.post(f"/orders/{order_id}/advance", headers=MANAGER)
    assert fake.calls[0]["body"]["payload"]["session_id"] is None


def test_other_steps_and_cancel_emit_nothing_and_a_failed_emit_never_blocks_delivery(client, db, fake):
    product = add_product(db, stock=20)
    place(client, [(product, 1)])
    order_id = db.execute("SELECT id FROM orders").fetchone()[0]
    client.post(f"/orders/{order_id}/advance", headers=MANAGER)  # NEW -> CONFIRMED
    client.post(f"/orders/{order_id}/advance", headers=MANAGER)  # -> SHIPPING
    assert fake.calls == []
    fake.answers.append(OSError("core down"))
    assert client.post(f"/orders/{order_id}/advance", headers=MANAGER).status_code == 303
    assert db.execute("SELECT status FROM orders").fetchone()[0] == "DONE"
    assert len(fake.calls) == 1
    assert client.post(f"/orders/{order_id}/advance", headers=MANAGER).status_code == 303  # DONE does not move: no second event
    assert len(fake.calls) == 1


def test_the_care_link_cache_is_bounded_and_only_holds_valid_cooperative_codes(fake, monkeypatch):
    monkeypatch.undo()
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3")
    monkeypatch.setattr(urllib.request, "urlopen", fake)
    core.CARE_LINKS.clear()
    assert core.care_link("bad code!") is None and core.care_link("x" * 21) is None and core.care_link("") is None
    assert fake.calls == [] and len(core.CARE_LINKS) == 0  # no call and no cache entry for a code that cannot be a cooperative
    for i in range(300):
        fake.answers.append((200, {"url": None}))
        core.care_link(f"H{i}")
    assert len(core.CARE_LINKS) == core.CARE_LINKS_MAX == 256
    assert "H299" in core.CARE_LINKS and "H0" not in core.CARE_LINKS  # the least recently used went first
    assert "H44" in core.CARE_LINKS and "H43" not in core.CARE_LINKS  # H44 is now the oldest
    core.care_link("H44")  # a hit renews it
    fake.answers.append((200, {"url": None}))
    core.care_link("NEW")
    assert "H44" in core.CARE_LINKS and "H45" not in core.CARE_LINKS and len(core.CARE_LINKS) == 256
