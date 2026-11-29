# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Archive page, print page, CSV and the OCOP numbers."""
import csv
import io
import json
import re
from datetime import date, datetime

from conftest import add_calibration, add_equipment, add_log, add_maintenance, all_ok
from test_pages import FARMER, MANAGER, OFFICER, OTHER, SIGNER, client, fixed_world  # noqa: F401  (fixtures)

from workshop_hygiene import core_client, store


def seed(db):
    """A busy week: a failed and corrected log, a late log, checks, a calibration, a maintenance, and another HTX's rows."""
    scale = add_equipment(db, name="Cân thu mua 1")
    add_equipment(db, code="CAN-02", name="Cân chưa hiệu chuẩn")
    machine = add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30)
    add_calibration(db, scale, done_on="2030-05-01", next_due="2031-05-01")
    store.add_check(db, "TC", scale, date(2030, 5, 14), 5000, 5030, "Chỉnh chân cân", SIGNER)
    add_maintenance(db, machine, done_on="2030-05-10")
    add_log(db, "2030-05-10", "sang", "dau_ca")
    add_log(db, "2030-05-10", "sang", "cuoi_ca")  # a day with both ends and nothing failed
    failed = add_log(db, "2030-05-15", "sang", "dau_ca", items=all_ok(ban_can=("khong_dat", "Lau lại mặt cân")))
    store.correct_log(db, "TC", failed, "M-1", all_ok(ban_can=("khong_dat", "Lau kỹ mặt cân")), "Ghi thiếu chi tiết", SIGNER)
    foreign = add_equipment(db, htx="LB", code="CAN-01", name="Cân của HTX khác")
    add_calibration(db, foreign, htx="LB")
    add_log(db, "2030-05-14", htx="LB", items=all_ok(con_trung=("khong_dat", "Việc riêng của LB")))
    return scale


def rows_of(response):
    assert response.content.startswith(b"\xef\xbb\xbf")  # UTF-8 BOM for Excel
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))


def test_csv_is_one_file_with_every_version_and_only_our_rows(client, db):
    seed(db)
    response = client.get("/archive/export.csv", headers=OFFICER)
    assert response.status_code == 200 and response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == 'attachment; filename="workshop-hygiene-TC-so-2030-05-15.csv"'
    rows = rows_of(response)
    assert rows[0][0] == "Loại sổ" and len(rows[0]) == 11
    kinds = [r[0] for r in rows[1:]]
    assert sorted(kinds) == sorted(["Vệ sinh ca"] * 4 + ["Kiểm tra nhanh cân", "Hiệu chuẩn cân", "Bảo dưỡng máy"])
    text = response.text
    assert "Lau lại mặt cân" in text and "Lau kỹ mặt cân" in text and "Ghi thiếu chi tiết" in text  # the old and the new version
    assert "Việc riêng của LB" not in text and "Cân của HTX khác" not in text
    versions = {r[9] for r in rows[1:] if r[0] == "Vệ sinh ca"}
    assert versions == {"Bản gốc", "Đã được sửa", "Bản sửa"}
    late = [r for r in rows[1:] if r[0] == "Vệ sinh ca" and r[1] == "10/05/2030"]
    assert late and all(r[8] == "Có" for r in late)  # written on the 15th for the 10th
    assert next(r for r in rows[1:] if r[0] == "Kiểm tra nhanh cân")[4] == "Lệch 30 g"


def test_archive_filters_by_period_equipment_and_area(client, db):
    scale = seed(db)
    add_log(db, "2029-10-01", "toi", "dau_ca")
    six = rows_of(client.get("/archive/export.csv?months=6", headers=OFFICER))
    twelve = rows_of(client.get("/archive/export.csv?months=12", headers=OFFICER))
    assert len(twelve) == len(six) + 1 and not any(r[1] == "01/10/2029" for r in six)
    assert len(rows_of(client.get("/archive/export.csv?months=bogus", headers=OFFICER))) == len(six)  # a bad value falls back
    only = rows_of(client.get(f"/archive/export.csv?equipment={scale}", headers=OFFICER))[1:]
    assert {r[0] for r in only} == {"Kiểm tra nhanh cân", "Hiệu chuẩn cân"}  # the logs cover the whole workshop
    store.ensure_htx(db, "TC")
    area = db.execute("SELECT id FROM areas ORDER BY sort LIMIT 1").fetchone()[0]
    db.execute("UPDATE equipment SET area_id = %s WHERE id = %s", (area, scale))
    in_area = rows_of(client.get(f"/archive/export.csv?area={area}", headers=OFFICER))[1:]
    assert {r[2] for r in in_area} == {"Cân thu mua 1 (CAN-01)"}
    assert len(rows_of(client.get("/archive/export.csv?equipment=zzz&area=zzz", headers=OFFICER))) == len(six)


def test_archive_page_pages_and_keeps_the_filters_and_theme(client, db):
    machine = add_equipment(db, code="SAO-1", kind="may_sao", maintenance_days=30)
    for n in range(30):
        add_maintenance(db, machine, done_on=f"2030-04-{n + 1:02d}")
    first = client.get(f"/archive?months=6&equipment={machine}&theme=dark", headers=OFFICER).text
    assert first.count("<tr") == 26 and "Trang 1/2 · 30 dòng" in first  # header + 25
    assert f"equipment={machine}" in first and "page=2" in first and "theme=dark" in first
    assert client.get(f"/archive?months=6&equipment={machine}&page=2", headers=OFFICER).text.count("<tr") == 6
    assert "Kho sổ" in first and "In sổ" in first and 'target="_top"' in first and "Tải CSV" in first and "Chỉ số OCOP" in first


def test_metrics_json_counts_production_days_and_scales(client, db, monkeypatch):
    seed(db)
    lots = [core_client.Lot("TC-CHE-1", datetime(2030, 5, 12, 3, 0)), core_client.Lot("TC-CHE-2", datetime(2030, 5, 12, 18, 0))]
    monkeypatch.setattr(core_client, "read_lots_since", lambda authorization, role, since: lots)
    response = client.get("/archive/metrics.json", headers=MANAGER)
    assert response.status_code == 200 and response.headers["content-disposition"].startswith("attachment; filename=")
    body = json.loads(response.text)
    assert set(body) == {"htx_code", "window_days", "production_days", "full_days", "hygiene_ratio", "scales_active",
                         "scales_in_date", "scales_in_date_ratio", "lots_source", "generated_at"}
    # days with a log: 10/05 (full), 15/05 (a failed item left open); lots add 12/05 and 13/05 (18:00 UTC is already the 13th)
    assert (body["htx_code"], body["window_days"], body["production_days"], body["full_days"]) == ("TC", 365, 4, 1)
    assert body["hygiene_ratio"] == 0.25 and body["lots_source"] == "core"
    assert (body["scales_active"], body["scales_in_date"], body["scales_in_date_ratio"]) == (2, 1, 0.5)  # one scale was never calibrated
    assert body["generated_at"].startswith("2030-05-15T10:00:00")
    monkeypatch.setattr(core_client, "read_lots_since", lambda *args: None)
    without = client.get("/archive/metrics.json", headers=OFFICER).json()
    assert (without["lots_source"], without["production_days"]) == ("unavailable", 2)
    other = client.get("/archive/metrics.json", headers=OTHER).json()
    assert (other["htx_code"], other["full_days"], other["production_days"], other["scales_active"]) == ("LB", 0, 1, 1)


def test_metrics_with_nothing_recorded_have_null_ratios(client, db):
    body = client.get("/archive/metrics.json", headers=OFFICER).json()
    assert (body["production_days"], body["hygiene_ratio"], body["scales_active"], body["scales_in_date_ratio"]) == (0, None, 0, None)


def test_print_page_is_a_standalone_a4_sheet(client, db):
    seed(db)
    response = client.get("/archive/print?months=6", headers=OFFICER)
    html = response.text
    assert response.status_code == 200
    assert "<style" not in html and 'class="print-sheet"' in html and 'class="tabs"' not in html  # the CSP forbids inline CSS
    sheet = re.search(r'href="(/apps/workshop-hygiene/assets/print\.[0-9a-f]+\.css)"', html)
    assert sheet
    css = client.get(sheet[1].removeprefix("/apps/workshop-hygiene"), headers=OFFICER)
    assert css.status_code == 200 and css.headers["content-type"].startswith("text/css") and "size: A4" in css.text
    assert client.get("/assets/print.css", headers=OFFICER).status_code == 404
    assert client.get(sheet[1].removeprefix("/apps/workshop-hygiene"), headers=FARMER).status_code == 403
    assert client.get(sheet[1].removeprefix("/apps/workshop-hygiene")).status_code == 401
    for text in ("HTX Tân Cương", "Quản đốc xưởng", "Chủ nhiệm HTX", "(đã được sửa: Ghi thiếu chi tiết)", "ghi muộn",
                 "Bản sửa: Ghi thiếu chi tiết", "Lau lại mặt cân", "Lau kỹ mặt cân", "chưa khắc phục", "Trung tâm Đo lường",
                 "Cân thu mua 1", "Máy sao 1", "Chỉnh chân cân", "Chỉ số trong 365 ngày gần nhất", "In ngày 15/05/2030",
                 "Từ 15/11/2029 đến 15/05/2030", "/officer/apps/workshop-hygiene/archive"):
        assert text in html, text
    assert "Việc riêng của LB" not in html and "Cân của HTX khác" not in html


def test_print_page_falls_back_to_the_htx_code_when_the_core_is_silent(client, db, monkeypatch):
    seed(db)
    monkeypatch.setattr(core_client, "read_htx_name", lambda authorization, role: None)
    monkeypatch.setattr(core_client, "read_lots_since", lambda *args: None)
    html = client.get("/archive/print", headers=MANAGER).text
    assert "<p>TC · Từ" in html and "Chưa đọc được lô hàng từ lõi" in html and "/manager/apps/workshop-hygiene/archive" in html
