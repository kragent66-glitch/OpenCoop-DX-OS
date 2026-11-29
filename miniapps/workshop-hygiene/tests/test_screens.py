# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Screens 1, 3, 4 and 5: dashboard, hygiene form defaults, the calibration book, the archive metrics and book filter."""
import re
from datetime import date, datetime, timezone
from urllib.parse import urlsplit

from conftest import add_calibration, add_equipment, add_log, add_maintenance, all_ok
from test_exports import rows_of
from test_exports import seed as seed_archive
from test_pages import FARMER, MANAGER, OFFICER, SIGNER, client, fixed_world, log_form, path_of, scale_form  # noqa: F401  (fixtures)

from workshop_hygiene import clock, store


def seed_book(db):
    """A red scale (overdue), a yellow one (due in 10 days), a green one, a machine due in 3 days and a machine overdue."""
    ids = {
        "red": add_equipment(db, code="CAN-01", name="Cân thu mua 1"),
        "yellow": add_equipment(db, code="CAN-02", name="Cân thu mua 2"),
        "green": add_equipment(db, code="CAN-03", name="Cân đóng gói", kind="can_dong_goi"),
        "sao": add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30),
        "vo": add_equipment(db, code="VO-1", name="Máy vò 1", kind="may_vo", maintenance_days=30),
    }
    add_calibration(db, ids["red"], done_on="2029-05-01", next_due="2030-05-10")
    values = {"method": "kiem_dinh_ngoai", "provider": "Trung tâm Đo lường", "certificate_no": "BB-7", "stamp_no": "T-99",
              "result": "dat", "note": "", "done_on": date(2030, 5, 1), "next_due": date(2030, 5, 25)}
    store.add_calibration(db, "TC", ids["yellow"], values, SIGNER)
    add_calibration(db, ids["green"], done_on="2030-05-01", next_due="2031-05-01")
    add_maintenance(db, ids["sao"], done_on="2030-04-18")  # due 18/05
    add_maintenance(db, ids["vo"], done_on="2030-04-01")   # due 01/05: overdue
    store.add_check(db, "TC", ids["yellow"], date(2030, 5, 14), 5000, 5035, "Chỉnh chân cân", SIGNER)
    store.add_check(db, "TC", ids["green"], date(2030, 5, 9), 1000, 1005, "", SIGNER)
    return ids


def test_calibration_page_lists_everything_by_urgency(client, db):
    ids = seed_book(db)
    html = client.get("/calibration", headers=OFFICER).text
    for text in ("Sổ hiệu chuẩn cân và bảo dưỡng máy", "<h2>Lịch nhắc</h2>", "Kiểm tra nhanh bằng quả cân chuẩn", "<h2>Bản ghi gần đây</h2>",
                 "Xanh</span> còn hạn hơn 30 ngày", "Xem tất cả trong Kho sổ", 'aria-current="page">Hiệu chuẩn và bảo dưỡng'):
        assert text in html, text
    reminders = html[html.index("<h2>Lịch nhắc</h2>"):html.index("<h2>Kiểm tra nhanh")]
    order = [m for m in re.findall(r'/equipment/([0-9a-f-]{36})', reminders)]
    assert [i for n, i in enumerate(order) if i not in order[:n]] == [str(ids[k]) for k in ("vo", "red", "sao", "yellow", "green")]
    assert "Quá 14 ngày" in reminders and "Quá 5 ngày" in reminders and "Còn 3 ngày" in reminders and "Còn 10 ngày" in reminders
    assert reminders.count("Ghi hiệu chuẩn") == 3 and reminders.count("Ghi bảo dưỡng") == 2
    assert f"/equipment/{ids['red']}/calibration?back=calibration" in reminders and f"/equipment/{ids['sao']}/maintenance?back=calibration" in reminders
    assert "Đỏ</span> Quá hạn 5 ngày" in reminders and "Đến kỳ trong tuần" in reminders


def test_quick_check_section_follows_the_setting(client, db):
    ids = seed_book(db)
    def section():
        html = client.get("/calibration", headers=OFFICER).text
        return html[html.index("Kiểm tra nhanh bằng quả cân chuẩn</h2>"):html.index("<h2>Bản ghi gần đây")]

    weekly = section()
    assert "sai lệch ±35 g (cho phép 20 g)" in weekly and ">Lệch<" in weekly and "sai lệch ±5 g" in weekly
    assert weekly.count("Chưa đến kỳ") == 1 and weekly.count("Cần kiểm tra tuần này") == 1  # CAN-01 never checked
    assert weekly.count("Cần kiểm tra lại") == 1  # the ±35 g reading needs a re-check
    assert f"/equipment/{ids['yellow']}/check?back=calibration" in weekly and weekly.count("Kiểm tra nhanh</a>") == 3
    client.post("/manage/settings", headers=MANAGER, data={"quick_check_days": "1"})
    daily = section()
    assert daily.count("Cần kiểm tra hôm nay") == 2 and daily.count("Cần kiểm tra lại") == 1 and "Chưa đến kỳ" not in daily  # 14/05 is already a day old
    client.post(f"/equipment/{ids['green']}/check", headers=OFFICER, data=scale_form())
    assert section().count("Chưa đến kỳ") == 1


def test_recent_records_show_stamp_checks_and_corrections(client, db):
    ids = seed_book(db)
    old = db.execute("SELECT id FROM scale_checks WHERE equipment_id = %s", (ids["yellow"],)).fetchone()[0]
    store.add_check(db, "TC", ids["yellow"], date(2030, 5, 14), 5000, 5005, "", SIGNER, tolerance_g=20, corrects=old, reason="Đọc nhầm")
    html = client.get("/calibration", headers=OFFICER).text
    recent = html[html.index("<h2>Bản ghi gần đây</h2>"):]
    assert "Đạt · tem T-99 · biên bản BB-7" in recent and "Bảo dưỡng định kỳ · 4/4 mục" in recent
    assert "(đã được sửa)" in recent and "Bản sửa: Đọc nhầm" in recent and f"/equipment/{ids['yellow']}" in recent
    assert "Lệch ±35 g" in recent
    for n in range(25):  # only the newest 20 show
        add_maintenance(db, ids["sao"], done_on=f"2030-03-{n + 1:02d}")
    assert client.get("/calibration", headers=OFFICER).text.count('data-label="Sổ"') == 20
    assert client.get("/calibration", headers=FARMER).status_code == 403


def test_forms_return_to_the_page_they_were_opened_from(client, db):
    ids = seed_book(db)
    check = f"/equipment/{ids['red']}/check"
    page = client.get(check + "?back=calibration&theme=dark", headers=OFFICER).text
    assert "back=calibration" in page and "theme=dark" in page
    assert "back=" not in client.get(check, headers=OFFICER).text
    done = client.post(check + "?back=calibration", headers=OFFICER, data=scale_form())
    assert done.status_code == 303 and path_of(done) == "/calibration"
    for back in ("equipment", "", "evil", "https://example.com", "//evil.test", "../manager"):
        done = client.post(check + f"?back={back}", headers=OFFICER, data=scale_form())
        assert done.status_code == 303 and path_of(done) == f"/equipment/{ids['red']}", back
    assert urlsplit(client.post(check + "?back=calibration&theme=dark", headers=OFFICER, data=scale_form()).headers["location"]).query.count("theme=dark") == 1
    bad = client.post(check + "?back=calibration", headers=OFFICER, data=scale_form(reference_g="0"))
    assert bad.status_code == 400 and "back=calibration" in bad.text  # the error page keeps the way back
    calibration = {"done_on": "15/05/2030", "next_due": "", "method": "noi_bo", "provider": "", "result": "dat"}
    assert path_of(client.post(f"/equipment/{ids['green']}/calibration?back=calibration", headers=OFFICER, data=calibration)) == "/calibration"
    maintenance = {"done_on": "2030-05-15", "kind": "bao_duong"}
    assert path_of(client.post(f"/equipment/{ids['sao']}/maintenance?back=calibration", headers=OFFICER, data=maintenance)) == "/calibration"
    assert path_of(client.post(f"/equipment/{ids['sao']}/maintenance", headers=OFFICER, data=maintenance)) == f"/equipment/{ids['sao']}"


def test_dashboard_lights_link_and_show_todays_grid(client, db):
    seed_book(db)
    add_log(db, "2030-05-15", "sang", "dau_ca")
    add_log(db, "2030-05-15", "sang", "cuoi_ca", items=all_ok(ban_can=("khong_dat", "Lau")))
    html = client.get("/", headers=OFFICER).text
    for target in ("/apps/workshop-hygiene/hygiene", "/apps/workshop-hygiene/calibration", "/apps/workshop-hygiene/followups"):
        assert f'<span class="stat-label"><a href="{target}">' in html, target
    assert html.count('href="/apps/workshop-hygiene/calibration"') >= 2
    grid = html[html.index("Ca hôm nay</th>"):html.index("Việc khắc phục còn mở")]
    assert "Đã ký: Cán bộ Một 10:00" in grid and grid.count("Đã ký:") == 2 and grid.count("Chưa ghi") == 4
    assert grid.count("Có mục cần khắc phục") == 1
    assert "Việc cần làm đang mở</a></span>\n    <span class=\"stat-value\">0<" in html
    store.create_followup(db, "TC", "ve_sinh", None, date(2030, 5, 15), "Ghi sổ", "kc", "manager")
    assert "Việc cần làm đang mở</a></span>\n    <span class=\"stat-value\">1<" in client.get("/", headers=OFFICER).text


def selected(html: str, name: str) -> str:
    return re.search(rf'<select name="{name}">.*?<option value="([a-z_]+)" selected', html, re.S)[1]


def test_new_log_form_defaults_the_shift_by_vietnam_hour(client, db, monkeypatch):
    for hour_utc, shift in ((0, "sang"), (3, "sang"), (3.9, "sang"), (4, "chieu"), (9, "chieu"), (9.9, "chieu"), (10, "toi"), (16, "toi")):
        monkeypatch.setattr(clock, "now", lambda h=hour_utc: datetime(2030, 5, 15, int(h), int((h % 1) * 60 + 0.5) % 60, tzinfo=timezone.utc))
        html = client.get("/hygiene/new", headers=OFFICER).text
        assert selected(html, "shift") == shift, hour_utc
        assert selected(html, "phase") == "dau_ca"
    assert selected(client.get("/hygiene/new?shift=toi&phase=cuoi_ca", headers=OFFICER).text, "phase") == "cuoi_ca"  # explicit wins


def test_new_log_form_moves_to_the_end_of_shift_and_lists_what_is_logged(client, db):
    assert "Hôm nay chưa ghi ca nào." in client.get("/hygiene/new", headers=OFFICER).text
    add_log(db, "2030-05-15", "sang", "dau_ca")
    html = client.get("/hygiene/new", headers=OFFICER).text
    assert (selected(html, "shift"), selected(html, "phase")) == ("sang", "cuoi_ca")
    assert "Hôm nay đã ghi: Ca sáng · Đầu ca." in html
    add_log(db, "2030-05-15", "sang", "cuoi_ca")
    assert "Hôm nay đã ghi: Ca sáng · Đầu ca; Ca sáng · Cuối ca." in client.get("/hygiene/new", headers=OFFICER).text
    assert selected(client.get("/hygiene/new?date=2030-05-14", headers=OFFICER).text, "phase") == "dau_ca"  # another day: the slot is free


def test_no_result_is_preselected_and_a_missing_one_is_marked(client, db):
    html = client.get("/hygiene/new", headers=OFFICER).text
    assert " checked" not in html and html.count('type="radio"') == 15
    bad = client.post("/hygiene/new", headers=OFFICER, data={**log_form(), "result_ban_can": ""}).text
    assert bad.count('<fieldset aria-invalid="true">') == 1 and bad.count('<input type="radio" name="result_ban_can"') == 3
    assert len(re.findall(r'name="result_ban_can" value="[a-z_]+" aria-invalid="true"', bad)) == 3
    assert "Hãy chọn kết quả." in bad and bad.count("checked") == 4
    assert client.post("/hygiene/new", headers=OFFICER, data={"work_date": "2030-05-15", "shift": "sang", "phase": "dau_ca"}).text.count(
        '<fieldset aria-invalid="true">') == 5


def test_archive_shows_the_ocop_numbers_and_the_retention_note(client, db):
    seed_archive(db)
    html = client.get("/archive", headers=OFFICER).text
    assert "Tỷ lệ ngày sản xuất có sổ vệ sinh đủ: 1/2 ngày (50%)" in html
    assert "Bàn cân còn hạn hiệu chuẩn: 1/2" in html
    assert ("Sổ đã ký không xoá được; dữ liệu được giữ tối thiểu 24 tháng (VietGAP mục 13), "
            "chỉ mất khi gỡ ứng dụng kèm xoá dữ liệu.") in html
    assert "Chưa đọc được lô hàng từ lõi" not in html
    empty = client.get("/archive", headers=MANAGER)
    assert empty.status_code == 200


def test_archive_metrics_without_data_or_core(client, db, monkeypatch):
    from workshop_hygiene import core_client

    monkeypatch.setattr(core_client, "read_lots_since", lambda *args: None)
    html = client.get("/archive", headers=OFFICER).text
    assert "0/0 ngày" in html and "Chưa đọc được lô hàng từ lõi" in html and "(%)" not in html


def test_book_filter_applies_to_page_csv_and_print(client, db):
    seed_archive(db)
    kinds = lambda book: sorted({r[0] for r in rows_of(client.get(f"/archive/export.csv?book={book}", headers=OFFICER))[1:]})  # noqa: E731
    assert kinds("hygiene") == ["Vệ sinh ca"] and kinds("check") == ["Kiểm tra nhanh cân"]
    assert kinds("calibration") == ["Hiệu chuẩn cân"] and kinds("maintenance") == ["Bảo dưỡng máy"]
    assert len(kinds("all")) == 4 and len(kinds("bogus")) == 4
    assert len(rows_of(client.get("/archive/export.csv?book=hygiene", headers=OFFICER))) == 5  # header + 4 versions
    page = client.get("/archive?book=calibration", headers=OFFICER).text
    assert 'value="calibration" selected' in page and "Hiệu chuẩn cân" in page and "Kiểm tra nhanh cân" not in page and "Vệ sinh ca</td>" not in page
    assert "book=calibration" in client.get("/archive?book=calibration&page=1", headers=OFFICER).text
    assert "Loại sổ" in page and 'name="book"' in page
    printed = client.get("/archive/print?book=calibration", headers=OFFICER).text
    assert "3. Hiệu chuẩn, kiểm định bàn cân" in printed
    for gone in ("1. Nhật ký vệ sinh", "2. Kiểm tra nhanh", "4. Bảo dưỡng máy"):
        assert gone not in printed, gone
    assert "5. Thiết bị và trạng thái" in printed and "Quản đốc xưởng" in printed
    full = client.get("/archive/print", headers=OFFICER).text
    assert all(t in full for t in ("1. Nhật ký vệ sinh", "2. Kiểm tra nhanh", "3. Hiệu chuẩn", "4. Bảo dưỡng máy"))
