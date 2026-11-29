# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from datetime import date

from conftest import add_card, add_session, bearer
from test_pages import FARMER, MANAGER, OFFICER, client, core  # noqa: F401  (fixtures)

from tea_cupping import store


def published(db, client, scores=(8, 8, 8, 8), note="Ghi chú riêng của người chấm", name="Cán bộ Kín Tên", **kw):
    sid = add_session(db, **kw)
    add_card(db, sid, scores=scores, name=name, note=note, tags=["com_non", "chat_diu"])
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={"summary": "Lô thơm, đồng đều"}).status_code == 303
    assert client.post(f"/sessions/{sid}/publish", headers=MANAGER).status_code == 303
    return sid, store.get_session(db, "TC", sid).public_code


def test_public_sheet_shows_the_result_and_nothing_private(client, db, core):
    sid, code = published(db, client, scores=(10, 10, 10, 8))
    response = client.get(f"/public/TC/phieu/{code}")  # no token at all
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    html = response.text
    assert "Phiếu kết quả cảm quan đã được HTX xác nhận" in html and "HTX TC" in html
    assert "TC-CHE-001" in html and "Chè Tân Cương" in html and "02/05/2030" in html
    assert "18,8/20" in html and "Xếp loại Tốt" in html  # 5,0 + 3,0 + 6,0 + 4,8
    assert "Lô thơm, đồng đều" in html and "Hương cốm non" in html and "Chát dịu" in html
    assert "Cán bộ Kín Tên" not in html and "Ghi chú riêng" not in html and "kc-officer" not in html
    assert "<form" not in html and "<script" not in html
    assert "Thang phân loại và hệ số theo định hướng sản phẩm" in html


def test_public_404s(client, db, core):
    sid, code = published(db, client)
    assert client.get(f"/public/TC/phieu/{code}").status_code == 200
    assert client.get(f"/public/LB/phieu/{code}").status_code == 404  # wrong htx in the URL
    assert client.get(f"/public/T%20C/phieu/{code}").status_code == 404
    for bad in ("short", code.lower(), code + "A", "0123456789", "IIIIIIIIII", "ABCDEFGHJK"):
        assert client.get(f"/public/TC/phieu/{bad}").status_code == 404, bad
    assert client.post(f"/public/TC/phieu/{code}").status_code == 405


def test_unpublish_recalls_and_republish_keeps_the_code(client, db, core):
    sid, code = published(db, client)
    assert client.post(f"/sessions/{sid}/unpublish", headers=MANAGER).status_code == 303
    assert client.get(f"/public/TC/phieu/{code}").status_code == 404
    assert client.post(f"/sessions/{sid}/publish", headers=MANAGER).status_code == 303
    assert store.get_session(db, "TC", sid).public_code == code
    assert client.get(f"/public/TC/phieu/{code}").status_code == 200


def test_an_unpublished_sheet_is_a_404_like_an_unknown_one(client, db, core):
    sid = add_session(db)
    add_card(db, sid)
    client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={})
    assert db.execute("SELECT public_code FROM sessions").fetchone()[0] is None
    db.execute("UPDATE sessions SET public_code = 'ABCDEFGHJK'")
    unknown = client.get("/public/TC/phieu/ZZZZZZZZZZ")
    unpublished = client.get("/public/TC/phieu/ABCDEFGHJK")
    assert unknown.status_code == unpublished.status_code == 404 and unknown.text == unpublished.text


def test_public_sheet_does_not_load_the_protected_stylesheet(client, db, core):
    sid, code = published(db, client)
    html = client.get(f"/public/TC/phieu/{code}").text
    assert "/assets/" not in html and 'href="/dxos-app.css"' in html


def test_the_sheet_page_offers_link_qr_and_sharing(client, db, core, monkeypatch):
    monkeypatch.delenv("PUBLIC_BASE_URL", raising=False)
    sid, code = published(db, client)
    html = client.get(f"/sessions/{sid}/sheet", headers=MANAGER).text
    assert f"/apps/tea-cupping/public/TC/phieu/{code}" in html
    assert "Cần cấu hình PUBLIC_BASE_URL để in mã QR" in html and "<svg" not in html.split("Gửi khách mua")[1]
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://hub.example.vn/")
    html = client.get(f"/sessions/{sid}/sheet", headers=MANAGER).text
    assert f"https://hub.example.vn/apps/tea-cupping/public/TC/phieu/{code}" in html
    qr = html.split('class="qr"')[1].split("</div>")[0]
    assert "<svg" in qr and "<script" not in qr and "style=" not in qr
    assert "Thu hồi phiếu" in html and "Cho xã viên có thửa trong lô xem xếp loại" in html
    officer = client.get(f"/sessions/{sid}/sheet", headers=OFFICER).text
    assert "Thu hồi phiếu" not in officer and "Lưu chia sẻ" not in officer


def test_share_checkbox_toggles(client, db, core):
    sid, _ = published(db, client)
    assert client.post(f"/sessions/{sid}/share", headers=MANAGER, data={"share": "1"}).status_code == 303
    assert store.get_session(db, "TC", sid).share_with_farmers is True
    assert client.post(f"/sessions/{sid}/share", headers=MANAGER, data={}).status_code == 303
    assert store.get_session(db, "TC", sid).share_with_farmers is False
    open_sid = add_session(db, lot_id="lot-2")
    assert client.post(f"/sessions/{open_sid}/share", headers=MANAGER, data={"share": "1"}).status_code == 409


def test_sheet_before_the_lock_is_a_message(client, db, core):
    sid = add_session(db)
    response = client.get(f"/sessions/{sid}/sheet", headers=OFFICER)
    assert response.status_code == 200 and "Phiếu kết quả có sau khi chốt phiên." in response.text
    assert client.get(f"/sessions/{sid}/print", headers=OFFICER).status_code == 409


def test_farmer_sees_only_pass_or_fail_of_a_shared_lot(client, db, core, monkeypatch):
    sid, _ = published(db, client, scores=(10, 10, 10, 10), lot_id="lot-1")  # D = 20
    html = client.get("/mine", headers=FARMER).text
    assert "Chưa có kết quả chia sẻ" in html and "Đạt yêu cầu" not in html  # not shared yet
    client.post(f"/sessions/{sid}/share", headers=MANAGER, data={"share": "1"})
    html = client.get("/mine", headers=FARMER).text
    assert "Đạt yêu cầu" in html and "TC-CHE-001" in html and "Chè Tân Cương" in html
    for hidden in ("20", "Cán bộ Kín Tên", "Ghi chú riêng", "Lô thơm", "Hương cốm", "Tốt", "/20"):
        assert hidden not in html.replace("2030", "").replace("02/05/", ""), hidden
    assert "Lưu ý hái đúng chuẩn" not in html
    # a failing lot: Chưa đạt with the advice
    bad = add_session(db, lot_id="lot-1", lot_code="TC-CHE-001", cupped_on=date(2030, 6, 1))
    add_card(db, bad, scores=(2, 2, 2, 2))
    client.post(f"/sessions/{bad}/lock", headers=MANAGER, data={})
    client.post(f"/sessions/{bad}/share", headers=MANAGER, data={"share": "1"})
    html = client.get("/mine", headers=FARMER).text
    assert "Chưa đạt" in html and "Lưu ý hái đúng chuẩn 1 tôm 2 lá và giao búp trong ngày." in html
    assert client.get("/mine", headers=bearer(sub="kc-farmer-9", htx="LB", roles=("farmer",))).text.count("Đạt yêu cầu") == 0


def test_farmer_page_survives_a_core_failure(client, db, monkeypatch):
    from tea_cupping import core_client
    monkeypatch.setattr(core_client, "farmer_lots", lambda a: (_ for _ in ()).throw(core_client.CoreError("down")))
    response = client.get("/mine", headers=FARMER)
    assert response.status_code == 200 and "Chưa đọc được danh sách lô từ lõi." in response.text
