# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import re
from datetime import date
from decimal import Decimal
from urllib.parse import urlsplit

import pytest
from conftest import bearer, score_form
from fastapi.testclient import TestClient

from ocop_dossier import core_client, criteria, main, store
from ocop_dossier.core_client import CoreNumbers

TODAY = date(2030, 6, 1)
OFFICER = bearer(sub="kc-officer-1", roles=("officer",), name="Cán bộ Một")
MANAGER = bearer()
FARMER = bearer(sub="kc-farmer-1", roles=("farmer",), name="Nông hộ Một")
OTHER_MANAGER = bearer(sub="kc-manager-lb", htx="LB")
NUMBERS = CoreNumbers(htx_name="HTX Tân Cương", households=12, parcels=30, area_ha=Decimal("12.50"), lots=10,
                      lots_with_qr=8, lots_with_parcels=9)


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(main, "today", lambda: TODAY)


@pytest.fixture
def client(db):
    with TestClient(main.app, root_path=main.PREFIX, raise_server_exceptions=False, follow_redirects=False) as c:
        yield c


@pytest.fixture
def core(monkeypatch):
    """The numbers read_core returns (a one-item list so a test can swap them); records the roles asked with."""
    state = {"numbers": NUMBERS, "roles": []}

    def fake(authorization, role):
        state["roles"].append(role)
        return state["numbers"]

    monkeypatch.setattr(core_client, "read_core", fake)
    return state


def create(client, headers=MANAGER, name="Trà Móc Câu", dossier_type="lan_dau", deadline="2030-10-30"):
    response = client.post("/dossiers/new", headers=headers,
                           data={"product_name": name, "dossier_type": dossier_type, "deadline": deadline})
    assert response.status_code == 303, response.text
    return int(re.search(r"/dossiers/(\d+)/evidence", response.headers["location"]).group(1))


def put_part(client, dossier_id, part, headers=OFFICER, **fields):
    return client.post(f"/dossiers/{dossier_id}/score/part/{part}", headers=headers, data=score_form(part, **fields))


def doc_form(**fields):
    return {"has_doc": "1", "number": "GCN-01", "issued_on": "2030-01-01", "expires_on": "2031-01-01", "note": "", **fields}


def test_create_dossier(client, db, core):
    response = client.post("/dossiers/new?theme=dark", headers=OFFICER, data={
        "product_name": " Trà Móc Câu ", "dossier_type": "lan_dau", "deadline": "2030-10-30"})
    assert response.status_code == 303
    location = urlsplit(response.headers["location"])
    assert location.path.startswith("/apps/ocop-dossier/dossiers/") and "theme=dark" in location.query
    assert db.execute("SELECT product_name, deadline, created_by FROM dossiers").fetchone() == (
        "Trà Móc Câu", date(2030, 10, 30), "kc-officer-1")
    assert db.execute("SELECT count(*), count(*) FILTER (WHERE has_doc) FROM documents").fetchone() == (9, 0)


def test_new_form_and_validation(client, db, core):
    html = client.get("/dossiers/new", headers=OFFICER).text
    assert "30/10/2030" in html and "30/04/2031" in html and "Đánh giá lại sau 36 tháng" in html
    bad = client.post("/dossiers/new", headers=OFFICER, data={"product_name": " ", "dossier_type": "x",
                                                              "deadline": "2030-06-01"})
    assert bad.status_code == 400
    for text in ("Tên sản phẩm cần từ 1 đến 120 ký tự.", "Hãy chọn loại hồ sơ.", "Hãy chọn một trong hai hạn nộp."):
        assert text in bad.text
    kept = client.post("/dossiers/new", headers=OFFICER, data={"product_name": "A" * 121, "dossier_type": "lan_dau",
                                                               "deadline": "2030-10-30"})
    assert kept.status_code == 400 and "A" * 121 in kept.text
    assert db.execute("SELECT count(*) FROM dossiers").fetchone()[0] == 0


def test_home_lists_own_dossiers_only(client, db, core):
    assert "chưa có hồ sơ OCOP nào" in client.get("/", headers=OFFICER).text
    one = create(client, name="Trà Móc Câu")
    create(client, headers=OTHER_MANAGER, name="Trà của HTX khác")
    html = client.get("/", headers=OFFICER).text
    assert "Trà Móc Câu" in html and "Trà của HTX khác" not in html
    assert "0/100" in html and "Chưa đủ ngưỡng" in html and "0/8" in html and "Nháp" in html and "còn 151 ngày" in html
    assert f"/apps/ocop-dossier/dossiers/{one}/evidence" in html
    assert "Trà của HTX khác" in client.get("/", headers=OTHER_MANAGER).text


def test_root_redirects_to_evidence(client, db, core):
    dossier_id = create(client)
    response = client.get(f"/dossiers/{dossier_id}", headers=OFFICER)
    assert response.status_code == 303 and response.headers["location"].endswith(f"/dossiers/{dossier_id}/evidence")


def test_evidence_shows_live_numbers(client, db, core):
    dossier_id = create(client)
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert core["roles"] == ["officer"]
    for text in ("HTX Tân Cương", "12,50 ha", ">30<", ">12<", "Chốt ảnh số liệu", "processing_batches", "tea-cupping",
                 "workshop-hygiene", "Tổng điểm tự chấm", "Lỗ hổng và xuất hồ sơ"):
        assert text in html, text
    assert html.count('name="has_doc"') == 9 and html.count('name="expires_on"') == 4
    assert "Ảnh đã chốt" not in html


def test_core_failure_keeps_the_page(client, db, core):
    core["numbers"] = CoreNumbers(households=12, parcels=30, area_ha=Decimal("1.00"))  # lots and profile unreadable
    dossier_id = create(client)
    response = client.get(f"/dossiers/{dossier_id}/evidence", headers=MANAGER)
    assert response.status_code == 200
    assert response.text.count("Chưa đọc được từ lõi") == 4  # name, lots, with QR, with parcels
    core["numbers"] = CoreNumbers()
    assert client.get(f"/dossiers/{dossier_id}/score", headers=MANAGER).status_code == 200
    assert "Chưa đọc được số liệu từ lõi" in client.get(f"/dossiers/{dossier_id}/score", headers=MANAGER).text


def test_snapshot_freezes_the_numbers(client, db, core):
    dossier_id = create(client)
    assert client.post(f"/dossiers/{dossier_id}/snapshot", headers=OFFICER).status_code == 303
    row = db.execute("SELECT snapshot, snapshot_by, snapshot_at IS NOT NULL FROM dossiers").fetchone()
    assert row[0]["households"] == 12 and row[0]["area_ha"] == "12.50" and "taken_at" in row[0]
    assert row[1:] == ("kc-officer-1", True)
    core["numbers"] = CoreNumbers(htx_name="HTX Tân Cương", households=99, parcels=1, area_ha=Decimal("0.50"), lots=1,
                                  lots_with_qr=0, lots_with_parcels=0)
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert "Ảnh đã chốt" in html and ">99<" in html and ">12<" in html and "12,50 ha" in html and "0,50 ha" in html
    # Suggestions use the frozen numbers (12 households, 30 parcels -> 8), not the live ones.
    assert "<strong>8</strong> điểm · 12 hộ, 30 thửa" in client.get(f"/dossiers/{dossier_id}/score", headers=OFFICER).text


def test_snapshot_refused_when_the_core_is_unreadable(client, db, core):
    core["numbers"] = CoreNumbers()
    dossier_id = create(client)
    response = client.post(f"/dossiers/{dossier_id}/snapshot", headers=OFFICER)
    assert response.status_code == 400 and "Chưa đọc được số liệu từ lõi" in response.text
    assert db.execute("SELECT snapshot FROM dossiers").fetchone()[0] is None


def test_save_document(client, db, core):
    dossier_id = create(client)
    response = client.post(f"/dossiers/{dossier_id}/documents/vietgap", headers=OFFICER, data=doc_form(note="bản sao"))
    assert response.status_code == 303
    assert db.execute("SELECT has_doc, number, issued_on, expires_on, note, updated_by FROM documents "
                      "WHERE doc_key = 'vietgap'").fetchone() == (True, "GCN-01", date(2030, 1, 1), date(2031, 1, 1),
                                                                  "bản sao", "kc-officer-1")
    assert "Còn hạn" in client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    # A document without expiry ignores a posted expiry date.
    client.post(f"/dossiers/{dossier_id}/documents/tu_cong_bo", headers=OFFICER, data=doc_form())
    assert db.execute("SELECT expires_on FROM documents WHERE doc_key = 'tu_cong_bo'").fetchone()[0] is None
    assert client.post(f"/dossiers/{dossier_id}/documents/khong_co", headers=OFFICER, data=doc_form()).status_code == 404


def test_document_validation_keeps_values(client, db, core):
    dossier_id = create(client)
    bad_date = client.post(f"/dossiers/{dossier_id}/documents/vietgap", headers=OFFICER,
                           data=doc_form(issued_on="01/01/2030", number="GCN-77"))
    assert bad_date.status_code == 400 and "Ngày cấp không hợp lệ." in bad_date.text and 'value="GCN-77"' in bad_date.text
    backwards = client.post(f"/dossiers/{dossier_id}/documents/attp", headers=OFFICER,
                            data=doc_form(issued_on="2030-05-02", expires_on="2030-05-01", number="GCN-88"))
    assert backwards.status_code == 400 and "Ngày hết hạn phải sau hoặc bằng ngày cấp." in backwards.text
    assert 'value="2030-05-02"' in backwards.text and 'value="GCN-88"' in backwards.text
    long = client.post(f"/dossiers/{dossier_id}/documents/attp", headers=OFFICER, data=doc_form(number="x" * 81))
    assert long.status_code == 400 and "Số giấy tối đa 80 ký tự." in long.text
    assert db.execute("SELECT count(*) FROM documents WHERE has_doc").fetchone()[0] == 0


def test_expiry_badges(client, db, core):
    dossier_id = create(client)
    for key, expires in (("vietgap", "2030-06-30"), ("attp", "2030-05-31"), ("kiem_nghiem", "2031-06-30")):
        client.post(f"/dossiers/{dossier_id}/documents/{key}", headers=OFFICER, data=doc_form(expires_on=expires))
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert "Sắp hết hạn (30/06/2030)" in html and "Hết hạn</span>" in html and "Còn hạn</span>" in html
    gaps = client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text
    assert "đã hết hạn từ 31/05/2030" in gaps and "sắp hết hạn ngày 30/06/2030" in gaps


def test_story(client, db, core):
    dossier_id = create(client)
    assert client.post(f"/dossiers/{dossier_id}/story", headers=OFFICER, data={"story": "Chè Tân Cương"}).status_code == 303
    assert "Chè Tân Cương" in client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    long = client.post(f"/dossiers/{dossier_id}/story", headers=OFFICER, data={"story": "x" * 5001})
    assert long.status_code == 400 and "Câu chuyện tối đa 5000 ký tự." in long.text
    assert db.execute("SELECT story FROM dossiers").fetchone()[0] == "Chè Tân Cương"


def test_scoring_flow(client, db, core):
    dossier_id = create(client)
    html = client.get(f"/dossiers/{dossier_id}/score", headers=OFFICER).text
    assert "Mẫu" in html and criteria.SAMPLE_NOTE in html and criteria.DISCLAIMER in html
    assert "Phần A — Sản phẩm và sức mạnh cộng đồng: 0/40" in html and "<strong>8</strong> điểm · 12 hộ, 30 thửa" in html
    assert "Chỉ trưởng HTX chốt được bảng điểm." in html and "Chốt bảng tự chấm" not in html
    assert "Cần phiếu thử nếm hoặc app tea-cupping (chưa cài)" in html
    assert html.count("<form") == 3 and html.count("<select") == 17 and 'id="part-B"' in html and "Lưu phần C" in html
    response = put_part(client, dossier_id, "A", A1="8", note_A1="đủ")
    assert response.status_code == 303 and response.headers["location"].endswith("/score?notice=score#part-A")
    put_part(client, dossier_id, "C", C2="9")
    html = client.get(f"/dossiers/{dossier_id}/score", headers=MANAGER).text
    assert "Phần A — Sản phẩm và sức mạnh cộng đồng: 8/40" in html and "Tổng điểm: 17/100 · Chưa đủ ngưỡng" in html
    assert "Chốt bảng tự chấm" in html and 'value="đủ"' in html
    assert db.execute("SELECT points, note, updated_by FROM scores WHERE criterion_code = 'A1'").fetchone() == (
        8, "đủ", "kc-officer-1")


def test_a_whole_part_is_saved_at_once(client, db, core):
    dossier_id = create(client)
    assert put_part(client, dossier_id, "B", B1="3", B2="6", B3="0", B4="5", B5="4", note_B2="đẹp").status_code == 303
    rows = db.execute("SELECT criterion_code, points, note FROM scores ORDER BY criterion_code").fetchall()
    assert rows == [("B1", 3, ""), ("B2", 6, "đẹp"), ("B3", 0, ""), ("B4", 5, ""), ("B5", 4, "")]
    put_part(client, dossier_id, "A", A1="8")  # another part leaves B alone
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 6
    put_part(client, dossier_id, "B", B1="2", B2="", B3="", B4="", B5="")  # empty points delete the rows
    assert db.execute("SELECT criterion_code, points FROM scores WHERE criterion_code LIKE 'B%'").fetchall() == [("B1", 2)]


def test_score_validation(client, db, core):
    dossier_id = create(client)
    bad = put_part(client, dossier_id, "A", A1="8", A2="2", A3="4", note_A3="nhập tay", note_A1="giữ lại")
    assert bad.status_code == 400 and "Điểm phải là một trong các bậc: 0, 3, 6." in bad.text
    assert 'value="nhập tay"' in bad.text and 'value="giữ lại"' in bad.text  # typed values of the whole part are kept
    assert re.search(r'<option value="8" selected>', bad.text) and bad.text.count("field-error") == 1
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 0  # one bad level: nothing saved
    assert put_part(client, dossier_id, "A", A3="abc").status_code == 400
    assert put_part(client, dossier_id, "A", A3="6", note_A3="x" * 1001).status_code == 400
    assert put_part(client, dossier_id, "Z").status_code == 404
    assert client.post(f"/dossiers/{dossier_id}/score/part/D", headers=OFFICER, data={}).status_code == 404
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 0


def test_not_scored_deletes_the_row(client, db, core):
    dossier_id = create(client)
    put_part(client, dossier_id, "A", A1="8")
    put_part(client, dossier_id, "A", A1="0")
    assert db.execute("SELECT points FROM scores").fetchone()[0] == 0
    assert put_part(client, dossier_id, "A", A1="").status_code == 303
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 0


def test_lock_unlock_and_finalise_permissions(client, db, core):
    dossier_id = create(client)
    for action in ("lock", "unlock", "finalise"):
        assert client.post(f"/dossiers/{dossier_id}/{action}", headers=OFFICER).status_code == 403, action
        assert client.post(f"/dossiers/{dossier_id}/{action}", headers=FARMER).status_code == 403, action
    assert db.execute("SELECT score_locked_at, finalised_at FROM dossiers").fetchone() == (None, None)
    gaps = client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text
    assert "Đánh dấu hồ sơ đã hoàn tất" not in gaps and "Chỉ trưởng HTX đánh dấu được hồ sơ hoàn tất." in gaps


def test_locked_scores_and_finalise(client, db, core):
    dossier_id = create(client)
    early = client.post(f"/dossiers/{dossier_id}/finalise", headers=MANAGER)
    assert early.status_code == 409 and "Cần chốt bảng tự chấm trước" in early.text
    gaps = client.get(f"/dossiers/{dossier_id}/gaps", headers=MANAGER).text
    assert "Đánh dấu hồ sơ đã hoàn tất" not in gaps and "Cần chốt bảng tự chấm trước" in gaps
    assert client.post(f"/dossiers/{dossier_id}/lock", headers=MANAGER).status_code == 303
    locked = client.get(f"/dossiers/{dossier_id}/score", headers=MANAGER).text
    assert "Mở lại để sửa" in locked and "Đã chốt điểm" in locked and "<select" not in locked
    refused = put_part(client, dossier_id, "A", A1="8")
    assert refused.status_code == 409 and "Bảng điểm đã chốt" in refused.text
    assert put_part(client, dossier_id, "A", A1="5").status_code == 409
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 0
    assert "Đánh dấu hồ sơ đã hoàn tất" in client.get(f"/dossiers/{dossier_id}/gaps", headers=MANAGER).text
    assert client.post(f"/dossiers/{dossier_id}/unlock", headers=MANAGER).status_code == 303
    assert put_part(client, dossier_id, "A", A1="8").status_code == 303  # an officer saves while unlocked


def test_finalised_dossier_is_read_only(client, db, core):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/lock", headers=MANAGER)
    assert client.post(f"/dossiers/{dossier_id}/finalise", headers=MANAGER).status_code == 303
    writes = [("documents/vietgap", doc_form()), ("documents/vietgap", doc_form(issued_on="bad")), ("story", {"story": "x"}),
              ("story", {"story": "x" * 5001}), ("snapshot", {}), ("score/part/A", score_form("A", A1="8")),
              ("score/part/A", score_form("A", A1="5"))]
    for path, data in writes:
        for headers in (OFFICER, MANAGER):
            response = client.post(f"/dossiers/{dossier_id}/{path}", headers=headers, data=data)
            assert response.status_code == 409 and "Hồ sơ đã hoàn tất, chỉ xem" in response.text, path
    unlock = client.post(f"/dossiers/{dossier_id}/unlock", headers=MANAGER)
    assert unlock.status_code == 409 and "Hồ sơ đã hoàn tất, chỉ xem" in unlock.text
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 0
    for page in ("evidence", "score", "gaps"):
        html = client.get(f"/dossiers/{dossier_id}/{page}", headers=MANAGER).text
        assert "<textarea" not in html and 'name="points"' not in html and "Đã hoàn tất" in html, page
    assert "Đã hoàn tất" in client.get("/", headers=OFFICER).text


def test_other_htx_gets_404_everywhere(client, db, core):
    dossier_id = create(client)
    for headers in (OTHER_MANAGER,):
        for path in ("", "/evidence", "/score", "/gaps", "/print", "/export.csv", "/export.json"):
            assert client.get(f"/dossiers/{dossier_id}{path}", headers=headers).status_code == 404, path
        for path, data in (("/snapshot", {}), ("/documents/vietgap", doc_form()), ("/documents/vietgap", doc_form(issued_on="x")),
                           ("/story", {"story": "x"}), ("/score/part/A", score_form("A", A1="8")), ("/score/part/A", score_form("A", A1="5")),
                           ("/lock", {}), ("/unlock", {}), ("/finalise", {})):
            assert client.post(f"/dossiers/{dossier_id}{path}", headers=headers, data=data).status_code == 404, path
    assert db.execute("SELECT story, score_locked_at FROM dossiers").fetchone() == ("", None)
    assert db.execute("SELECT count(*) FROM scores").fetchone()[0] == 0


def test_roles_and_login(client, db, core):
    dossier_id = create(client)
    for path in ("/", "/dossiers/new", f"/dossiers/{dossier_id}/evidence", f"/dossiers/{dossier_id}/score"):
        assert client.get(path, headers=FARMER).status_code == 403, path
        assert client.get(path).status_code == 401, path
    assert client.post("/dossiers/new", headers=FARMER, data={}).status_code == 403
    assert client.get("/dossiers/999999", headers=OFFICER).status_code == 404
    assert client.get("/dossiers/abc", headers=OFFICER).status_code == 404
    assert client.get("/healthz").text == "ok"


def test_theme_follows_every_link(client, db, core):
    dossier_id = create(client)
    html = client.get(f"/dossiers/{dossier_id}/evidence?theme=dark", headers=OFFICER).text
    assert 'data-theme="dark"' in html
    hrefs = re.findall(r'(?:href|action)="(/apps/ocop-dossier[^"]*)"', html)
    assert hrefs and all("theme=dark" in h for h in hrefs if "export" not in h), hrefs
    assert client.get("/?theme=%22%3E%3Cscript%3E", headers=OFFICER).text.count("<script") == 0
