# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import sys
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import appkit  # noqa: E402


def test_page_of_clamps():
    assert appkit.page_of(None, 100).number == 1
    assert appkit.page_of("0", 100).number == 1
    assert appkit.page_of("-3", 100).number == 1
    assert appkit.page_of("abc", 100).number == 1
    assert appkit.page_of("999999", 100).number == 4
    empty = appkit.page_of("5", 0)
    assert (empty.number, empty.pages, empty.offset, empty.has_prev, empty.has_next) == (1, 1, 0, False, False)
    mid = appkit.page_of("2", 87)
    assert (mid.pages, mid.offset, mid.has_prev, mid.has_next, mid.size) == (4, 25, True, True, 25)
    assert appkit.page_of("4", 87).has_next is False
    assert appkit.page_of("2", 30, size=10).offset == 10


def test_parse_date_and_int():
    assert appkit.parse_date("2026-11-13") == date(2026, 11, 13)
    for bad in (None, "", "2026-13-01", "13/11/2026", "2026-1-1", " 2026-11-13", "2026-11-13x", "２０２６-11-13"):
        assert appkit.parse_date(bad) is None
    assert appkit.parse_int("5", 1, 10) == 5
    for bad in (None, "", "x", "0", "11", "1.5", "-1"):
        assert appkit.parse_int(bad, 1, 10) is None


def test_like_pattern_escapes_wildcards():
    assert appkit.like_pattern("abc") == "%abc%"
    assert appkit.like_pattern("50%_\\x") == "%50\\%\\_\\\\x%"
    assert appkit.like_pattern("a'b;") == "%a'b;%"


def test_formats():
    assert appkit.money(9000) == "9.000 ₫"
    assert appkit.money(0) == "0 ₫"
    assert appkit.money(1234567) == "1.234.567 ₫"
    assert appkit.number(Decimal("12.50")) == "12,5"
    assert appkit.number(8) == "8"
    assert appkit.number(Decimal("8.00")) == "8"
    assert appkit.number(Decimal("1234.567"), 2) == "1.234,57"
    assert appkit.vn_date(date(2026, 11, 13)) == "13/11/2026"
    assert appkit.vn_date(datetime(2026, 11, 13, 20, 0, tzinfo=timezone.utc)) == "14/11/2026"
    assert appkit.vn_datetime(datetime(2026, 11, 13, 1, 11, tzinfo=timezone.utc)) == "13/11/2026 08:11"


def test_chart_rows():
    rows = appkit.chart_rows([("A", Decimal("10")), ("B", Decimal("2.5")), ("C", 0)])
    assert [(r.label, r.value, r.percent) for r in rows] == [("A", "10", 100), ("B", "2,5", 25), ("C", "0", 0)]
    assert [r.percent for r in appkit.chart_rows([("A", 0), ("B", 0)])] == [0, 0]
    assert appkit.chart_rows([]) == []
    assert appkit.chart_rows([("A", 3)], fmt=appkit.money)[0].value == "3 ₫"


def test_csv_filename_is_ascii():
    name = appkit.csv_filename("tea-shop", "TC", "đơn hàng", date(2026, 11, 13))
    assert name == "tea-shop-TC-don-hang-2026-11-13.csv"
    assert name.isascii()
    assert appkit.csv_filename("a", "H/../X", "!!", date(2026, 1, 2)).isascii()


def test_csv_response():
    res = appkit.csv_response("a.csv", ["Mã", "Tên"], [("1", "Chè"), (2, None)])
    body = res.body
    assert body.startswith(b"\xef\xbb\xbf")
    assert body.decode("utf-8-sig") == "Mã,Tên\r\n1,Chè\r\n2,\r\n"
    assert res.media_type.startswith("text/csv")
    assert res.headers["content-disposition"] == 'attachment; filename="a.csv"'


def test_csv_response_escapes_formula_cells():
    res = appkit.csv_response("a.csv", ["x"], [("=1+1",), ("+x",), ("-x",), ("@x",), ("\tx",), ("\rx",), (-5,), (Decimal("-2.5"),), ("ok",), ("a,b",)])
    lines = res.body.decode("utf-8-sig").split("\r\n")
    assert lines[1:] == ["'=1+1", "'+x", "'-x", "'@x", "'\tx", "\"'\rx\"", "-5", "-2.5", "ok", '"a,b"', ""]


def test_shell_url():
    assert appkit.shell_url("manager", "tea-shop", "/orders") == "/manager/apps/tea-shop/orders"
    assert appkit.shell_url("farmer", "tea-tour") == "/farmer/apps/tea-tour/"


def _bearer(**claims):
    import base64
    import json

    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"Bearer h.{payload}.s"


USER = {"sub": "kc-user", "name": "Tên", "htx_code": "TC", "realm_access": {"roles": ["manager"]}}
ACTING = {"x-dxos-acting-sub": "kc-approver", "x-dxos-acting-role": "manager", "x-dxos-acting-htx": "LB"}


def test_read_claims_plain_token():
    claims = appkit.read_claims(_bearer(**USER), ACTING)  # forged headers next to a user token are ignored
    assert (claims.sub, claims.htx_code, claims.roles, claims.name) == ("kc-user", "TC", ("manager",), "Tên")
    assert appkit.read_claims(None, {}) is None
    assert appkit.read_claims("Bearer nope", {}) is None
    assert appkit.read_claims(_bearer(sub=""), {}) is None


def test_read_claims_keeps_the_accountant_role():
    claims = appkit.read_claims(_bearer(**{**USER, "realm_access": {"roles": ["accountant", "x"]}}), {})
    assert claims.roles == ("accountant",)


def test_read_claims_acting_person():
    actor = _bearer(sub="service-account-dxos-apps-actor", azp="dxos-apps-actor", realm_access={"roles": ["manager", "agent"]})
    claims = appkit.read_claims(actor, ACTING)
    assert (claims.sub, claims.htx_code, claims.roles) == ("kc-approver", "LB", ("manager",))
    officer = appkit.read_claims(actor, {**ACTING, "X-DXOS-Acting-Role": "officer"})  # header names are case-insensitive
    assert officer.roles == ("officer",)


def test_read_claims_acting_headers_must_be_valid():
    actor = _bearer(sub="svc", azp="dxos-apps-actor")
    for bad in ({"x-dxos-acting-role": "agent"}, {"x-dxos-acting-role": "farmer"}, {"x-dxos-acting-role": ""},
                {"x-dxos-acting-sub": ""}, {"x-dxos-acting-htx": "bad htx!"}, {"x-dxos-acting-htx": ""}):
        assert appkit.read_claims(actor, {**ACTING, **bad}) is None
    assert appkit.read_claims(actor, {}) is None  # the service account alone is nobody
    other = _bearer(**USER, azp="dxos-web")
    assert appkit.read_claims(other, ACTING).sub == "kc-user"


REQUESTED = {"x-dxos-requested-by-sub": "kc-farmer", "x-dxos-requested-by-name": "Nguy%E1%BB%85n%20Th%E1%BB%8B%20Hoa%20%26%20Co",
             "x-dxos-requested-by-role": "farmer", "x-dxos-requested-at": "2026-12-01T03:04:05.000Z"}
ACTOR = _bearer(sub="svc", azp="dxos-apps-actor")


def test_requested_by_is_read_next_to_the_actor_token_with_the_name_decoded():
    claims = appkit.read_claims(ACTOR, {**ACTING, **REQUESTED})
    assert claims.requested_by == appkit.RequestedBy("kc-farmer", "Nguyễn Thị Hoa & Co", "farmer", "2026-12-01T03:04:05.000Z")
    assert claims.sub == "kc-approver"  # the approver stays the caller


def test_requested_by_round_trips_what_the_web_encodes():
    from urllib.parse import quote

    for name in ("Thức ăn số 2 & 3/4 — Hoa", "100% + 50%", "a+b c%d"):
        encoded = quote(name, safe="!~*'()")  # what encodeURIComponent produces
        claims = appkit.read_claims(ACTOR, {**ACTING, **REQUESTED, "x-dxos-requested-by-name": encoded})
        assert claims.requested_by.name == name


def test_requested_by_is_none_without_headers_and_is_never_a_refusal():
    assert appkit.read_claims(ACTOR, ACTING).requested_by is None
    assert appkit.read_claims(_bearer(**USER), {}).requested_by is None


def test_requested_by_needs_all_four_valid_headers():
    long_name = "x" * 201
    for bad in ({"x-dxos-requested-by-sub": ""}, {"x-dxos-requested-by-sub": "s" * 129}, {"x-dxos-requested-by-name": ""},
                {"x-dxos-requested-by-name": long_name}, {"x-dxos-requested-by-name": "%FF%FE"}, {"x-dxos-requested-by-name": "%zz"}, {"x-dxos-requested-by-name": "50%"}, {"x-dxos-requested-by-name": "a%2"}, {"x-dxos-requested-by-role": "agent"},
                {"x-dxos-requested-by-role": ""}, {"x-dxos-requested-at": "2026-12-01 03:04:05"}, {"x-dxos-requested-at": "2026-12-01T03:04:05+07:00"},
                {"x-dxos-requested-at": "not a date"}, {"x-dxos-requested-at": "2026-13-45T03:04:05Z"}):
        claims = appkit.read_claims(ACTOR, {**ACTING, **REQUESTED, **bad})
        assert claims is not None and claims.requested_by is None, bad
    for missing in REQUESTED:
        claims = appkit.read_claims(ACTOR, {**ACTING, **{k: v for k, v in REQUESTED.items() if k != missing}})
        assert claims.requested_by is None, missing
    ok = appkit.read_claims(ACTOR, {**ACTING, **REQUESTED, "x-dxos-requested-by-name": "x" * 200, "x-dxos-requested-by-sub": "s" * 128})
    assert ok.requested_by is not None and len(ok.requested_by.name) == 200


def test_requested_by_is_ignored_next_to_a_user_or_agent_token():
    agent = _bearer(sub="a", azp="dxos-agent-ST", htx_code="ST", realm_access={"roles": ["agent"]})
    for token in (_bearer(**USER), _bearer(**USER, azp="dxos-web"), agent):
        claims = appkit.read_claims(token, {**ACTING, **REQUESTED})
        assert claims is not None and claims.requested_by is None


def test_a_farmer_may_act_only_on_a_check_route():
    farmer = {**ACTING, "x-dxos-acting-role": "farmer"}
    assert appkit.read_claims(ACTOR, farmer) is None
    assert appkit.read_claims(ACTOR, farmer, check=False) is None
    claims = appkit.read_claims(ACTOR, farmer, check=True)
    assert claims.roles == ("farmer",) and claims.sub == "kc-approver"
    for role in ("accountant", "officer", "manager"):
        assert appkit.read_claims(ACTOR, {**ACTING, "x-dxos-acting-role": role}, check=True).roles == (role,)
    assert appkit.read_claims(ACTOR, {**ACTING, "x-dxos-acting-role": "agent"}, check=True) is None  # not a manifest role
    assert appkit.read_claims(ACTOR, {**ACTING, "x-dxos-acting-role": ""}, check=True) is None
    assert appkit.read_claims(ACTOR, {}, check=True) is None


def test_check_changes_nothing_for_a_user_token():
    assert appkit.read_claims(_bearer(**USER), {}, check=True).roles == ("manager",)


def _guarded_app():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    appkit.require_gateway(app)

    @app.get("/healthz")
    def healthz():
        return "ok"

    @app.get("/secret")
    def secret():
        return "data"

    @app.post("/public/order")
    def order():
        return "made"

    return TestClient(app, raise_server_exceptions=False)


def test_gateway_guard_refuses_a_missing_or_wrong_header(monkeypatch):
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3cret")
    client = _guarded_app()
    assert client.get("/secret").status_code == 403
    assert client.post("/public/order").status_code == 403
    assert client.get("/secret", headers={"X-Dxos-App-Gateway": "wrong"}).status_code == 403
    assert client.get("/secret", headers={"X-Dxos-App-Gateway": ""}).status_code == 403
    assert client.get("/nope").status_code == 403  # an unknown path leaks nothing either


def test_gateway_guard_passes_the_right_header_on_every_method(monkeypatch):
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3cret")
    client = _guarded_app()
    ok = {"x-dxos-app-gateway": "s3cret"}
    assert client.get("/secret", headers=ok).text == '"data"'
    assert client.post("/public/order", headers=ok).status_code == 200


def test_gateway_guard_keeps_healthz_open_and_nothing_else(monkeypatch):
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3cret")
    client = _guarded_app()
    assert client.get("/healthz").status_code == 200
    assert client.get("/healthz/x").status_code == 403
    assert client.post("/healthz").status_code == 403  # open for the Docker check (GET) only


def test_gateway_guard_fails_closed_without_the_secret_and_logs_once(monkeypatch, caplog):
    monkeypatch.delenv("DXOS_APP_GATEWAY_SECRET", raising=False)
    monkeypatch.setattr(appkit, "_missing_logged", False)
    client = _guarded_app()
    with caplog.at_level("ERROR"):
        assert client.get("/secret").status_code == 403
        assert client.get("/secret", headers={"X-Dxos-App-Gateway": ""}).status_code == 403
        assert client.get("/healthz").status_code == 200
    assert [r.getMessage().count("DXOS_APP_GATEWAY_SECRET") for r in caplog.records] == [1]
    assert "s3cret" not in caplog.text


def test_gateway_guard_sees_the_health_path_under_a_root_path(monkeypatch):
    # uvicorn --root-path puts the prefix in front of path; the Docker check still asks for plain /healthz.
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3cret")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    appkit.require_gateway(app)
    app.get("/healthz")(lambda: "ok")
    client = TestClient(app, root_path="/apps/x")
    assert client.get("/healthz").status_code == 200
    assert client.get("/").status_code == 403


def _internal_app(monkeypatch):
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3cret")
    from fastapi import FastAPI

    seen = []
    app = FastAPI()
    appkit.require_gateway(app)

    def on_event(request, htx_code, event_id):
        seen.append((htx_code, event_id))
        return {"ok": True}

    async def on_read(request, htx_code):
        return {"htx": htx_code, "q": request.query_params.get("q")}

    app.post("/events/x")(appkit.receive_event(on_event))
    app.get("/internal/reads/y")(appkit.serve_read(on_read))
    return app, seen


GATE = {"X-Dxos-App-Gateway": "s3cret"}


def test_receive_event_checks_the_caller_and_passes_htx_and_event_id(monkeypatch):
    from fastapi.testclient import TestClient

    app, seen = _internal_app(monkeypatch)
    client = TestClient(app)
    actor = {"Authorization": _bearer(sub="svc", azp="dxos-apps-actor"), "X-Dxos-Htx": "TC", "X-Dxos-Event-Id": "ev-1", **GATE}
    ok = client.post("/events/x", headers=actor, json={})
    assert (ok.status_code, ok.json()) == (200, {"ok": True})
    assert seen == [("TC", "ev-1")]
    user = {**actor, "Authorization": _bearer(**USER)}
    assert client.post("/events/x", headers=user).status_code == 403  # a person's token is not the actor's
    assert client.post("/events/x", headers={**actor, "Authorization": _bearer(sub="s", azp="other")}).status_code == 403
    for missing in ("X-Dxos-Htx", "X-Dxos-Event-Id", "Authorization"):
        assert client.post("/events/x", headers={k: v for k, v in actor.items() if k != missing}).status_code == 401
    assert client.post("/events/x", headers={**actor, "X-Dxos-Htx": "a b"}).status_code == 401
    assert client.post("/events/x", headers={k: v for k, v in actor.items() if k != "X-Dxos-App-Gateway"}).status_code == 403
    assert seen == [("TC", "ev-1")]


def test_serve_read_needs_no_event_id(monkeypatch):
    from fastapi.testclient import TestClient

    app, _ = _internal_app(monkeypatch)
    client = TestClient(app)
    actor = {"Authorization": _bearer(sub="svc", azp="dxos-apps-actor"), "X-Dxos-Htx": "LB", **GATE}
    assert client.get("/internal/reads/y?q=1", headers=actor).json() == {"htx": "LB", "q": "1"}
    assert client.get("/internal/reads/y", headers={**actor, "Authorization": _bearer(**USER)}).status_code == 403
    assert client.get("/internal/reads/y", headers={k: v for k, v in actor.items() if k != "X-Dxos-Htx"}).status_code == 401
