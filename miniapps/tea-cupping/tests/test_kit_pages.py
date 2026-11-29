# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Trend, print, CSV and the kit rules every page must keep: no script, no style attribute, both themes."""
import re
from datetime import date

from conftest import add_card, add_session
from test_pages import MANAGER, OFFICER, client, core  # noqa: F401  (fixtures)
from test_public import published

from tea_cupping import main


def locked(db, client, day, scores, **kw):
    sid = add_session(db, cupped_on=date(2030, 5, day), lot_id=f"l{day}", lot_code=f"TC-{day:03d}", **kw)
    add_card(db, sid, scores=scores)
    assert client.post(f"/sessions/{sid}/lock", headers=MANAGER, data={}).status_code == 303
    return sid


def test_trend_has_chart_table_summary_and_leaves_open_sessions_out(client, db, core):
    locked(db, client, 1, (8, 8, 8, 8))  # D 16,0 Khá
    locked(db, client, 2, (10, 10, 10, 10))  # D 20,0 Tốt
    locked(db, client, 3, (4, 4, 4, 4))  # D 8,0 Kém
    open_sid = add_session(db, cupped_on=date(2030, 5, 4), lot_id="open", lot_code="TC-OPEN")
    add_card(db, open_sid, scores=(10, 10, 10, 10))
    html = client.get("/trend", headers=OFFICER).text
    assert "<svg" in html and html.count('class="dot"') == 3 and "TC-OPEN" not in html
    assert "3 phiên, trung bình D = 14,7, thấp nhất 8, cao nhất 20, 2/3 phiên đạt Tốt hoặc Khá" in html
    assert "Tốt" in html and "Kém" in html and "01/05" in html and "03/05" in html
    assert "/trend.csv?product=Ch%C3%A8+T%C3%A2n+C%C6%B0%C6%A1ng" in html


def test_trend_empty_and_other_product(client, db, core):
    assert "Chưa có phiên nào đã chốt" in client.get("/trend", headers=OFFICER).text
    locked(db, client, 1, (8, 8, 8, 8), product="Chè A")
    locked(db, client, 2, (6, 6, 6, 6), product="Chè B")
    html = client.get("/trend?product=Ch%C3%A8+B", headers=OFFICER).text
    assert html.count('class="dot"') == 1 and "TC-002" in html and "TC-001" not in html


def test_trend_csv(client, db, core):
    locked(db, client, 1, (8, 8, 8, 8))
    response = client.get("/trend.csv?product=Ch%C3%A8+T%C3%A2n+C%C6%B0%C6%A1ng", headers=OFFICER)
    assert response.status_code == 200 and response.content.startswith(b"\xef\xbb\xbf")
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment; filename=") and "xu-huong-cam-quan" in disposition and disposition.endswith('.csv"')
    lines = response.content.decode("utf-8-sig").split("\r\n")
    assert lines[0] == "Ngày thử nếm,Mã lô,Sản phẩm,Ngoại hình,Màu nước,Mùi,Vị,Tổng điểm D,Xếp loại"
    assert lines[1] == "01/05/2030,TC-001,Chè Tân Cương,4,4,4,4,16,Khá"
    assert client.get("/trend.csv", headers=OFFICER).content.decode("utf-8-sig").count("\r\n") == 2  # default product
    assert client.get("/trend.csv", headers=bearer_farmer()).status_code == 403


def bearer_farmer():
    from conftest import bearer
    return bearer(sub="f", roles=("farmer",))


def test_drop_alert_shows_on_a_locked_panel(client, db, core):
    ids = [locked(db, client, day, (8, 8, 8, 8)) for day in (1, 2, 3)]
    sid = locked(db, client, 4, (8, 8, 6, 8))  # aroma 3,0 against 4,0
    html = client.get(f"/sessions/{sid}/panel", headers=OFFICER).text
    assert "Điểm Mùi thấp hơn trung bình 3 phiên trước 1 điểm." in html and "nhiệt độ sao sấy" in html
    assert "Điểm Mùi thấp hơn" not in client.get(f"/sessions/{ids[2]}/panel", headers=OFFICER).text  # only 2 before it


def test_print_sheet(client, db, core, monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://hub.example.vn")
    sid, code = published(db, client, name="Cán bộ Kín Tên")
    response = client.get(f"/sessions/{sid}/print", headers=OFFICER)
    html = response.text
    assert response.status_code == 200
    assert "PHIẾU KẾT QUẢ ĐÁNH GIÁ CẢM QUAN CHÈ" in html and "HTX Tân Cương Thử" in html
    assert "Thang phân loại và hệ số theo định hướng sản phẩm" in html
    assert "Cán bộ Kín Tên" not in html and "Ghi chú riêng" not in html
    assert "Chủ nhiệm HTX" in html and "Người chấm" in html and "Số người chấm" in html
    assert f"https://hub.example.vn/apps/tea-cupping/public/TC/phieu/{code}" in html and "<svg" in html
    assert "Lô thơm, đồng đều" in html and "Hương cốm non" in html
    assert 'class="print-sheet a4"' in html and f"{main.PREFIX}/assets/{main.CSS_NAME}" in html


def test_print_falls_back_to_the_htx_code_when_the_core_is_down(client, db, core, monkeypatch):
    from tea_cupping import core_client
    sid = locked(db, client, 1, (8, 8, 8, 8))
    monkeypatch.setattr(core_client, "htx_name", lambda a, r: (_ for _ in ()).throw(core_client.CoreError("down")))
    html = client.get(f"/sessions/{sid}/print", headers=OFFICER).text
    assert "<h2>TC</h2>" in html


def test_every_page_renders_in_the_dark_theme_without_script_or_style_attributes(client, db, core, monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://hub.example.vn")
    sid, code = published(db, client, blind=True)
    open_sid = add_session(db, lot_id="lot-2", lot_code="TC-CHE-002")
    paths = [(OFFICER, "/"), (OFFICER, "/sessions/new?lot=lot-2"), (OFFICER, f"/sessions/{open_sid}"),
             (OFFICER, f"/sessions/{open_sid}/panel"), (OFFICER, f"/sessions/{open_sid}/sheet"),
             (MANAGER, f"/sessions/{sid}"), (MANAGER, f"/sessions/{sid}/panel"), (MANAGER, f"/sessions/{sid}/sheet"),
             (OFFICER, f"/sessions/{sid}/print"), (OFFICER, "/trend"), (None, f"/public/TC/phieu/{code}"),
             (bearer_farmer(), "/mine"), (OFFICER, "/sessions/999999")]
    for headers, path in paths:
        response = client.get(path + ("&" if "?" in path else "?") + "theme=dark", headers=headers or {})
        html = response.text
        assert response.status_code in (200, 404), path
        assert 'data-theme="dark"' in html and 'lang="vi"' in html, path
        assert "<script" not in html and not re.search(r"<[^>]+\sstyle=", html), path
        assert "<style" not in html and "javascript:" not in html, path
    css = main.CSS.decode()
    assert "<script" not in css and "@import" not in css and "url(" not in css


def test_the_card_form_has_nine_large_choices_per_criterion(client, db, core):
    sid = add_session(db)
    html = client.get(f"/sessions/{sid}", headers=OFFICER).text
    assert html.count('type="radio"') == 36 and html.count('class="scale-option"') == 36
    for text in (">1<", ">1,5<", ">3,5<", ">5<"):
        assert text in html
    assert "hệ số ×1" in html and "hệ số ×0,6" in html and "hệ số ×1,2" in html
