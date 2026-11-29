# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import re
from datetime import date
from decimal import Decimal
from urllib.parse import urlsplit

import pytest
from conftest import add_card, add_session, bearer
from fastapi.testclient import TestClient

from tea_cupping import core_client, main
from tea_cupping.core_client import CoreError, Lot

OFFICER = bearer(sub="kc-officer-1", roles=("officer",), name="Cán bộ Một")
OFFICER2 = bearer(sub="kc-officer-2", roles=("officer",), name="Cán bộ Hai")
MANAGER = bearer()
FARMER = bearer(sub="kc-farmer-1", roles=("farmer",), name="Nông hộ Một")
OTHER_MANAGER = bearer(sub="kc-manager-lb", htx="LB", name="Quản trị LB")
LOTS = [Lot("lot-1", "TC-CHE-001", "Chè Tân Cương", "Grade 1", date(2030, 4, 20), Decimal("120.5"), "READY"),
        Lot("lot-2", "TC-CHE-002", "Chè Tân Cương", "Grade 2", date(2030, 4, 22), Decimal("80"), "DRAFT")]
SCORES = {"appearance": "8", "liquor": "7", "aroma": "9", "taste": "10"}  # half points: 4,0 3,5 4,5 5,0


@pytest.fixture
def client(db):
    with TestClient(main.app, root_path=main.PREFIX, raise_server_exceptions=False, follow_redirects=False) as test_client:
        yield test_client


@pytest.fixture
def core(monkeypatch):
    calls = []

    def lots(authorization, role):
        calls.append(role)
        return LOTS

    monkeypatch.setattr(core_client, "list_lots", lots)
    monkeypatch.setattr(core_client, "htx_name", lambda a, r: "HTX Tân Cương Thử")
    monkeypatch.setattr(core_client, "farmer_lots", lambda a: LOTS[:1])
    return calls


def new_form(**fields):
    return {"lot": "lot-1", "batch_code": "M-01", "check_type": "dau_me", "cupped_on": "2030-05-02", "tea_grams": "3",
            "water_ml": "150", "water_temp_c": "85", "steep_minutes": "5", "water_source": "Nước suối", **fields}


def card_form(**fields):
    return {**SCORES, "note": "Hương đậm", "tags": ["com_non", "chat_diu"], **fields}


def test_home_lists_uncupped_lots_and_hides_a_lot_with_a_session(client, db, core):
    html = client.get("/", headers=OFFICER).text
    assert "TC-CHE-001" in html and "TC-CHE-002" in html and "Lô chưa có phiếu thử nếm" in html
    assert core == ["officer"] and "/sessions/new?lot=lot-1" in html
    add_session(db, lot_id="lot-1", lot_code="TC-CHE-001")
    html = client.get("/", headers=MANAGER).text
    assert core == ["officer", "manager"]
    assert "/sessions/new?lot=lot-1" not in html and "/sessions/new?lot=lot-2" in html
    assert "Các phiên thử nếm" in html and "Chờ chấm" in html


def test_home_survives_a_core_failure(client, db, monkeypatch):
    add_session(db)
    monkeypatch.setattr(core_client, "list_lots", lambda a, r: (_ for _ in ()).throw(CoreError("down")))
    response = client.get("/", headers=OFFICER)
    assert response.status_code == 200
    assert "Chưa đọc được danh sách lô từ lõi." in response.text and "TC-CHE-001" in response.text


def test_create_session(client, db, core):
    assert "Lõi chưa mở quyền đọc mẻ sao sấy" in client.get("/sessions/new?lot=lot-2", headers=OFFICER).text
    response = client.post("/sessions/new", headers=OFFICER, data=new_form(steep_minutes="3,5", blind="1"))
    assert response.status_code == 303
    location = urlsplit(response.headers["location"])
    assert re.fullmatch(r"/apps/tea-cupping/sessions/[0-9]+", location.path)
    row = db.execute("SELECT htx_code, lot_id, lot_code, product, batch_code, steep_seconds, blind, created_by, created_by_name,"
                     " tea_grams, cupped_on FROM sessions").fetchone()
    assert row == ("TC", "lot-1", "TC-CHE-001", "Chè Tân Cương", "M-01", 210, True, "kc-officer-1", "Cán bộ Một",
                   Decimal("3.0"), date(2030, 5, 2))
    html = client.get(location.path.removeprefix("/apps/tea-cupping"), headers=OFFICER).text
    assert "3 g / 150 ml, 85 °C, hãm 3 phút 30 giây, nước Nước suối" in html and "Chấm mù" in html and "Mẫu" in html


def test_create_session_rejects_bad_input(client, db, core, monkeypatch):
    for bad in (new_form(lot="lot-999"), new_form(lot=""), new_form(check_type="x"), new_form(cupped_on="2030-13-40"),
                new_form(tea_grams="0"), new_form(tea_grams="51"), new_form(water_ml="49"), new_form(water_temp_c="101"),
                new_form(steep_minutes="0,2"), new_form(steep_minutes="31"), new_form(batch_code="x" * 65)):
        assert client.post("/sessions/new", headers=OFFICER, data=bad).status_code == 400, bad
    response = client.post("/sessions/new", headers=OFFICER, data=new_form(lot="lot-999", water_source="Giếng khơi"))
    assert "Lô không thuộc HTX hoặc không đọc được" in response.text and "Giếng khơi" in response.text  # typed values stay
    monkeypatch.setattr(core_client, "list_lots", lambda a, r: (_ for _ in ()).throw(CoreError("down")))
    assert client.post("/sessions/new", headers=OFFICER, data=new_form()).status_code == 400
    assert db.execute("SELECT count(*) FROM sessions").fetchone()[0] == 0


def test_card_save_then_update_keeps_one_row(client, db, core):
    sid = add_session(db)
    assert "Phiếu chấm của tôi" in client.get(f"/sessions/{sid}", headers=OFFICER).text
    response = client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form())
    assert response.status_code == 303 and urlsplit(response.headers["location"]).path == f"/apps/tea-cupping/sessions/{sid}"
    assert db.execute("SELECT appearance, liquor, aroma, taste, tags, note, judge_name FROM cards").fetchall() == [
        (8, 7, 9, 10, ["com_non", "chat_diu"], "Hương đậm", "Cán bộ Một")]
    assert client.post(f"/sessions/{sid}/card", headers=OFFICER,
                       data=card_form(appearance="10", note="Sửa lại", tags=["deu_canh"])).status_code == 303
    assert db.execute("SELECT appearance, tags, note FROM cards").fetchall() == [(10, ["deu_canh"], "Sửa lại")]
    html = client.get(f"/sessions/{sid}", headers=OFFICER).text
    assert 'value="10" required checked' in html and "Sửa lại" in html


def test_card_validation_keeps_the_other_values(client, db, core):
    sid = add_session(db)
    response = client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form(taste="", note="Ghi chú còn nguyên"))
    assert response.status_code == 400
    assert "Chưa chọn điểm cho Vị." in response.text and "Ghi chú còn nguyên" in response.text
    assert 'value="8" required checked' in response.text and 'value="com_non" checked' in response.text
    for bad in ("11", "1", "0", "abc", "3.5", "4,5"):
        assert client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form(aroma=bad)).status_code == 400, bad
    assert client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form(tags=["bad_tag"])).status_code == 400
    assert client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form(note="x" * 1001)).status_code == 400
    assert db.execute("SELECT count(*) FROM cards").fetchone()[0] == 0


def test_delete_own_card_only(client, db, core):
    sid = add_session(db)
    add_card(db, sid, sub="kc-officer-1")
    add_card(db, sid, sub="kc-officer-2", name="Cán bộ Hai")
    assert client.post(f"/sessions/{sid}/card/delete", headers=OFFICER).status_code == 303
    assert db.execute("SELECT judge_sub FROM cards").fetchall() == [("kc-officer-2",)]


def test_blind_session_hides_other_judges_until_the_lock(client, db, core):
    sid = add_session(db, blind=True)
    add_card(db, sid, sub="kc-officer-2", name="Cán bộ Hai", scores=(2, 2, 2, 2), note="Bí mật của hai")
    for path in (f"/sessions/{sid}", f"/sessions/{sid}/panel"):
        html = client.get(path, headers=OFFICER).text
        assert "Bí mật của hai" not in html and "Cán bộ Hai" not in html
        assert "Chế độ chấm mù" in html and "Đã có 1 phiếu" in html
    panel = client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    assert "Cán bộ Hai" in panel and "Chỉ trưởng HTX xem được bảng này khi chấm mù" in panel
    assert "Bí mật của hai" not in client.get(f"/sessions/{sid}", headers=MANAGER).text  # the list stays closed
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={"summary": ""}).status_code == 303
    for who in (OFFICER, MANAGER):
        html = client.get(f"/sessions/{sid}", headers=who).text
        assert "Cán bộ Hai" in html and "Bí mật của hai" in html
        assert "Cán bộ Hai" in client.get(f"/sessions/{sid}/panel", headers=who).text


def test_panel_flags_a_spread_above_one_point_and_warns_on_poor_grades(client, db, core):
    sid = add_session(db)
    add_card(db, sid, sub="kc-officer-1", scores=(10, 4, 4, 4))
    add_card(db, sid, sub="kc-officer-2", name="Cán bộ Hai", scores=(6, 4, 4, 4))
    one = add_session(db, lot_id="lot-2", lot_code="TC-CHE-002")
    add_card(db, one, sub="kc-officer-1", scores=(10, 4, 4, 4))
    add_card(db, one, sub="kc-officer-2", name="Cán bộ Hai", scores=(8, 4, 4, 4))  # spread exactly 1,0: no flag
    assert "Cần thảo luận lại" not in client.get(f"/sessions/{one}/panel", headers=MANAGER).text
    html = client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    assert "Cần thảo luận lại" in html  # appearance: 5,0 against 3,0
    assert html.count("Cần thảo luận lại") == 1
    assert "Có chỉ tiêu lệch hơn 1 điểm giữa các người chấm. Vẫn chốt?" in html


def test_lock_unlock_publish_flow_and_warning_box(client, db, core):
    sid = add_session(db)
    add_card(db, sid, scores=(2, 2, 2, 2))
    html = client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    assert "Hỏng" in html and "Ứng dụng chỉ cảnh báo" in html and "Chốt phiên" in html
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={"summary": "Không đạt"}).status_code == 303
    assert "Không đạt" in client.get(f"/sessions/{sid}/panel", headers=OFFICER).text
    assert "Mở lại phiên" in client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    assert client.post(f"/sessions/{sid}/unlock", headers=MANAGER).status_code == 303
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={"summary": "x" * 2001}).status_code == 400
    assert db.execute("SELECT locked_at FROM sessions").fetchone()[0] is None


def test_permissions(client, db, core):
    sid = add_session(db)
    for action in ("lock", "unlock", "publish", "unpublish", "share"):
        assert client.post(f"/sessions/{sid}/{action}", headers=OFFICER, data={}).status_code == 403, action
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={}).status_code == 409  # no card
    add_card(db, sid)
    assert client.post(f"/sessions/{sid}/publish", headers=MANAGER).status_code == 409  # not locked
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={}).status_code == 303
    assert client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form()).status_code == 409
    assert client.post(f"/sessions/{sid}/card/delete", headers=OFFICER).status_code == 409
    assert client.post(f"/sessions/{sid}/publish", headers=MANAGER).status_code == 303
    assert client.post(f"/sessions/{sid}/unlock", headers=MANAGER).status_code == 409
    assert client.get("/", headers=FARMER).status_code == 403
    assert client.get("/trend", headers=FARMER).status_code == 403
    assert client.get("/mine", headers=OFFICER).status_code == 403
    assert client.get("/mine", headers=MANAGER).status_code == 403
    assert client.get("/").status_code == 401


def test_every_route_is_closed_to_another_htx(client, db, core):
    sid = add_session(db)
    add_card(db, sid)
    for path in ("", "/panel", "/sheet", "/print"):
        assert client.get(f"/sessions/{sid}{path}", headers=OTHER_MANAGER).status_code == 404, path
    for action in ("lock", "unlock", "publish", "unpublish", "share", "card/delete"):
        assert client.post(f"/sessions/{sid}/{action}", headers=OTHER_MANAGER, data={}).status_code == 404, action
    assert client.post(f"/sessions/{sid}/card", headers=OTHER_MANAGER, data=card_form()).status_code == 404
    assert client.get("/sessions/999999", headers=MANAGER).status_code == 404
    assert client.get("/sessions/abc", headers=MANAGER).status_code == 404
    html = client.get("/", headers=OTHER_MANAGER).text
    assert "TC-CHE-001" in html and "Chưa có phiên thử nếm nào" in html  # the lot list is core's; no session is shared
    assert db.execute("SELECT count(*) FROM cards").fetchone()[0] == 1


def test_theme_is_kept_on_links_forms_and_redirects(client, db, core):
    sid = add_session(db)
    html = client.get(f"/sessions/{sid}?theme=dark", headers=OFFICER).text
    assert 'data-theme="dark"' in html and f"/sessions/{sid}/card?theme=dark" in html and "/panel?theme=dark" in html
    response = client.post(f"/sessions/{sid}/card?theme=dark", headers=OFFICER, data=card_form())
    assert "theme=dark" in response.headers["location"]
    home = client.get("/?theme=light", headers=OFFICER).text
    assert "/sessions/new?lot=lot-2&amp;theme=light" in home or "theme=light" in home


def test_gateway_assets_and_health(client, db, core):
    assert client.get("/healthz").text == "ok"
    css = client.get(f"/assets/{main.CSS_NAME}", headers=OFFICER)
    assert css.status_code == 200 and css.headers["content-type"].startswith("text/css")
    assert client.get("/assets/other.css", headers=OFFICER).status_code == 404
    assert client.get(f"/assets/{main.CSS_NAME}", headers=FARMER).status_code == 403


def test_home_filters(client, db, core):
    a = add_session(db, lot_id="a", lot_code="LOT-A", product="Chè A", blind=True)
    add_card(db, a)
    b = add_session(db, lot_id="b", lot_code="LOT-B", product="Chè B")
    add_card(db, b, scores=(10, 10, 10, 10))
    client.post(f"/sessions/{b}/lock", headers=MANAGER, data={})
    html = client.get("/", headers=OFFICER).text
    assert "LOT-A" in html and "LOT-B" in html and "20/20" in html and "Tốt" in html
    assert html.count("/20</td>") == 1  # the open blind session shows no score
    only = client.get("/?grade=tot", headers=OFFICER).text
    assert "LOT-B" in only and "LOT-A" not in only.split("Các phiên thử nếm")[1].split("<table")[1]
    assert "LOT-A" in client.get("/?status=dang&product=Ch%C3%A8+A", headers=OFFICER).text
    assert "Không có phiên nào khớp bộ lọc" in client.get("/?status=cho", headers=OFFICER).text
    assert "LOT-B" in client.get("/?status=bogus&grade=bogus&from=bad", headers=OFFICER).text  # bad filters are ignored


def test_core_client_reads_lots_and_turns_every_failure_into_core_error(monkeypatch):
    import io
    import json
    import urllib.request

    class Reply(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    seen = {}

    def answer(body):
        def urlopen(request, timeout):
            seen.update(url=request.full_url, role=request.headers["X-hasura-role"], auth=request.headers["Authorization"],
                        timeout=timeout)
            return Reply(json.dumps(body).encode())
        return urlopen

    row = {"id": "x1", "lot_code": "TC-1", "commodity": "Chè", "quality_grade": None, "harvest_date": "2030-04-20T00:00:00",
           "total_weight_kg": 50.5, "actual_weight_kg": None, "status": "READY", "created_at": "2030-04-21T00:00:00"}
    monkeypatch.setattr(urllib.request, "urlopen", answer({"data": {"lots": [row]}}))
    [lot] = core_client.list_lots("Bearer t", "officer")
    assert (lot.id, lot.harvest_date, lot.weight_kg, lot.quality_grade) == ("x1", date(2030, 4, 20), Decimal("50.5"), "")
    assert seen == {"url": core_client.GRAPHQL_URL, "role": "officer", "auth": "Bearer t", "timeout": 5}
    monkeypatch.setattr(urllib.request, "urlopen", answer({"data": {"htx_profiles": [{"name": "HTX A"}]}}))
    assert core_client.htx_name("Bearer t", "manager") == "HTX A"
    for body in ({"errors": [{"message": "no"}]}, {"data": None}, {}, {"data": {"lots": [{"id": 1}]}}):
        monkeypatch.setattr(urllib.request, "urlopen", answer(body))
        with pytest.raises(CoreError):
            core_client.list_lots("Bearer t", "officer")

    def boom(request, timeout):
        raise TimeoutError("slow")

    monkeypatch.setattr(urllib.request, "urlopen", boom)
    with pytest.raises(CoreError):
        core_client.farmer_lots("Bearer t")
    with pytest.raises(CoreError):
        core_client.htx_name("Bearer t", "officer")
