# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from datetime import date, datetime, timezone
from urllib.parse import urlsplit

import pytest
from conftest import add_calibration, add_equipment, add_log, all_ok, bearer
from fastapi.testclient import TestClient

from workshop_hygiene import checklist, clock, core_client, main, store

OFFICER = bearer(sub="kc-officer-1", roles=("officer",), name="Cán bộ Một")
MANAGER = bearer(sub="kc-manager-tc", roles=("manager",), name="Quản trị TC")
FARMER = bearer(sub="kc-farmer-1", roles=("farmer",), name="Nông hộ Một")
OTHER = bearer(sub="kc-manager-lb", htx="LB", roles=("manager",), name="Quản trị LB")
NOW = datetime(2030, 5, 15, 3, 0, tzinfo=timezone.utc)  # 10:00 on 15/05/2030 in Vietnam
TODAY, YESTERDAY = "2030-05-15", "2030-05-14"
SIGNER = ("kc-officer-1", "Cán bộ Một", NOW)


@pytest.fixture(autouse=True)
def fixed_world(monkeypatch):
    """A fixed clock and a core that answers with no lots (a test overrides what it needs)."""
    monkeypatch.setattr(clock, "now", lambda: NOW)
    monkeypatch.setattr(core_client, "read_htx_name", lambda authorization, role: "HTX Tân Cương")
    monkeypatch.setattr(core_client, "read_lots_since", lambda authorization, role, since: [])
    monkeypatch.setattr(core_client, "read_production_today", lambda authorization, since, day: (0, 0, 0))


@pytest.fixture
def client(db):
    with TestClient(main.app, root_path=main.PREFIX, raise_server_exceptions=False, follow_redirects=False) as test_client:
        yield test_client


def log_form(**changes):
    form = {"work_date": TODAY, "shift": "sang", "phase": "dau_ca", "batch_code": "",
            **{f"result_{key}": "dat" for key in checklist.ITEM_KEYS}}
    form.update(changes)
    return form


def path_of(response) -> str:
    return urlsplit(response.headers["location"]).path.removeprefix(main.PREFIX)


def last_id(db, table="hygiene_logs"):
    return db.execute(f"SELECT id FROM {table} ORDER BY signed_at DESC LIMIT 1").fetchone()[0]


def test_officer_writes_a_log_and_sees_it_on_the_day(client, db):
    response = client.post("/hygiene/new", headers=OFFICER, data=log_form(batch_code="M-01"))
    assert response.status_code == 303 and path_of(response) == f"/hygiene/{last_id(db)}"
    assert "notice=saved" in response.headers["location"]
    assert db.execute("SELECT signed_by, signed_name, batch_code, checklist_version FROM hygiene_logs").fetchone() == (
        "kc-officer-1", "Cán bộ Một", "M-01", "v1")
    day = client.get(f"/hygiene?date={TODAY}", headers=OFFICER).text
    assert "Ca sáng" in day and "Đã ghi" in day and "Cán bộ Một" in day
    html = client.get(path_of(response), headers=OFFICER).text
    assert "Sàn, tường, khu héo chè sạch" in html and "Đã ghi sổ." not in html  # the notice rides on the redirect only
    assert "Đạt" in client.get("/", headers=OFFICER).text


def test_a_failed_item_without_action_keeps_what_was_typed(client, db):
    form = log_form(batch_code="M-77", result_ban_can="khong_dat", action_ban_can="  ", action_con_trung="ghi chú còn lại")
    response = client.post("/hygiene/new", headers=OFFICER, data=form)
    assert response.status_code == 400
    assert "Mục không đạt cần ghi hành động khắc phục." in response.text
    assert 'value="M-77"' in response.text and 'value="ghi chú còn lại"' in response.text
    assert db.execute("SELECT count(*) FROM hygiene_logs").fetchone()[0] == 0
    missing = client.post("/hygiene/new", headers=OFFICER, data={"work_date": TODAY, "shift": "sang", "phase": "dau_ca"})
    assert missing.status_code == 400 and missing.text.count("Hãy chọn kết quả.") == 5


def test_days_outside_the_last_three_are_refused(client, db):
    for day in ("2030-05-12", "2030-05-16", "2031-01-01", "nonsense", ""):
        response = client.post("/hygiene/new", headers=OFFICER, data=log_form(work_date=day))
        assert response.status_code == 400 and "hôm nay, hôm qua hoặc hôm kia" in response.text, day
    assert client.post("/hygiene/new", headers=OFFICER, data=log_form(work_date="2030-05-13")).status_code == 303
    assert client.post("/hygiene/new", headers=OFFICER, data=log_form(work_date="13/05/2030", shift="chieu")).status_code == 303


def test_the_same_shift_twice_is_refused_with_a_pointer_to_the_correction(client, db):
    assert client.post("/hygiene/new", headers=OFFICER, data=log_form()).status_code == 303
    again = client.post("/hygiene/new", headers=OFFICER, data=log_form())
    assert again.status_code == 400 and "Ca này đã có nhật ký, hãy mở nhật ký đó để ghi bản sửa." in again.text
    assert client.post("/hygiene/new", headers=OFFICER, data=log_form(phase="cuoi_ca")).status_code == 303


def test_remediation_turns_the_day_from_red_to_ok(client, db):
    form = log_form(result_ban_can="khong_dat", action_ban_can="Lau lại mặt cân")
    log_id = path_of(client.post("/hygiene/new", headers=OFFICER, data=form)).split("/")[-1]
    assert "Có mục không đạt cần khắc phục" in client.get("/", headers=OFFICER).text
    detail = client.get(f"/hygiene/{log_id}", headers=OFFICER).text
    assert "Lau lại mặt cân" in detail and "Xác nhận đã khắc phục" in detail
    url = f"/hygiene/{log_id}/items/ban_can/remediate"
    empty = client.post(url, headers=OFFICER, data={"note": " "})
    assert empty.status_code == 400 and "Cần ghi nội dung đã khắc phục" in empty.text
    assert client.post(url, headers=OFFICER, data={"note": "Đã lau, cân lại"}).status_code == 303
    assert "Có mục không đạt" not in client.get("/", headers=OFFICER).text
    assert "Đã khắc phục: Đã lau, cân lại (Cán bộ Một" in client.get(f"/hygiene/{log_id}", headers=OFFICER).text
    again = client.post(url, headers=OFFICER, data={"note": "Lại"})
    assert again.status_code == 409 and "đã được xác nhận khắc phục" in again.text
    assert client.post(f"/hygiene/{log_id}/items/san_khu_heo/remediate", headers=OFFICER, data={"note": "x"}).status_code == 404
    assert client.post(f"/hygiene/{log_id}/items/khong_co/remediate", headers=OFFICER, data={"note": "x"}).status_code == 404


def test_a_correction_keeps_the_old_entry_and_only_the_newest_can_be_corrected(client, db):
    old = path_of(client.post("/hygiene/new", headers=OFFICER, data=log_form())).split("/")[-1]
    page = client.get(f"/hygiene/{old}/correct", headers=OFFICER).text
    assert "Lý do sửa" in page and 'name="work_date"' not in page and "Ca sáng" in page
    no_reason = client.post(f"/hygiene/{old}/correct", headers=OFFICER, data=log_form(result_con_trung="khong_dat",
                                                                                     action_con_trung="Đặt bẫy"))
    assert no_reason.status_code == 400 and "Cần ghi lý do sửa" in no_reason.text
    done = client.post(f"/hygiene/{old}/correct", headers=OFFICER,
                       data=log_form(result_con_trung="khong_dat", action_con_trung="Đặt bẫy", reason="Quên ghi chuột"))
    assert done.status_code == 303 and "notice=corrected" in done.headers["location"]
    new = path_of(done).split("/")[-1]
    assert new != old
    assert "(đã được sửa)" in client.get(f"/hygiene/{old}", headers=OFFICER).text
    new_page = client.get(f"/hygiene/{new}", headers=OFFICER).text
    assert "Quên ghi chuột" in new_page and "Đặt bẫy" in new_page
    for method in (client.get, client.post):
        stale = method(f"/hygiene/{old}/correct", headers=OFFICER, **({"data": log_form(reason="x")} if method == client.post else {}))
        assert stale.status_code == 409 and "hãy sửa bản mới nhất" in stale.text
    assert client.post(f"/hygiene/{old}/items/con_trung/remediate", headers=OFFICER, data={"note": "x"}).status_code == 404  # it was ok then
    assert db.execute("SELECT count(*) FROM hygiene_logs").fetchone()[0] == 2  # nothing was overwritten


def test_an_entry_written_after_its_working_day_is_marked_late(client, db):
    on_time = path_of(client.post("/hygiene/new", headers=OFFICER, data=log_form())).split("/")[-1]
    behind = path_of(client.post("/hygiene/new", headers=OFFICER, data=log_form(work_date=YESTERDAY))).split("/")[-1]
    assert "ghi muộn" not in client.get(f"/hygiene/{on_time}", headers=OFFICER).text
    assert "ghi muộn" in client.get(f"/hygiene/{behind}", headers=OFFICER).text


def test_late_boundary_is_the_vietnamese_midnight(client, db, monkeypatch):
    """17:00 UTC is midnight in Vietnam: a 14/05 log signed at 17:30 UTC on 14/05 is already the 15th there."""
    for name, instant, late in (("late", datetime(2030, 5, 14, 17, 30, tzinfo=timezone.utc), True),
                                ("on time", datetime(2030, 5, 14, 16, 30, tzinfo=timezone.utc), False)):
        monkeypatch.setattr(clock, "now", lambda instant=instant: instant)
        response = client.post("/hygiene/new", headers=OFFICER, data=log_form(work_date="2030-05-14", shift="chieu" if late else "sang"))
        assert response.status_code == 303, name
        assert ("ghi muộn" in client.get(path_of(response), headers=OFFICER).text) is late, name


def test_overview_without_the_core_still_answers(client, db, monkeypatch):
    monkeypatch.setattr(core_client, "read_lots_since", lambda *args: None)
    response = client.get("/", headers=OFFICER)
    assert response.status_code == 200 and "Chưa đọc được lô hàng từ lõi" in response.text
    for text in ("Sẵn sàng kiểm tra", "Vệ sinh ca hôm nay", "Chưa thực hiện", "Bàn cân", "Máy sao, vò, sấy", "Ghi sổ vệ sinh ca"):
        assert text in response.text


def test_new_lots_alert_until_the_start_of_shift_log_is_written(client, db, monkeypatch):
    lots = [core_client.Lot(f"TC-CHE-2030051{n}", datetime(2030, 5, 15, 1, 0)) for n in range(7)]
    monkeypatch.setattr(core_client, "read_lots_since", lambda authorization, role, since: lots)
    html = client.get("/", headers=OFFICER).text
    assert "TC-CHE-20300510" in html and "TC-CHE-20300514" in html and "TC-CHE-20300515" not in html  # five codes at most
    assert "chưa có nhật ký vệ sinh đầu ca" in html
    client.post("/hygiene/new", headers=OFFICER, data=log_form(phase="cuoi_ca"))
    assert "TC-CHE-20300510" in client.get("/", headers=OFFICER).text  # an end-of-shift log is not a start
    client.post("/hygiene/new", headers=OFFICER, data=log_form())
    assert "TC-CHE-20300510" not in client.get("/", headers=OFFICER).text


def scale_form(**changes):
    return {"checked_on": TODAY, "reference_g": "5000", "reading_g": "5010", "action_note": "", **changes}


def test_quick_check_judges_the_reading_against_the_tolerance(client, db):
    scale = add_equipment(db, tolerance_g=20)
    url = f"/equipment/{scale}/check"
    assert "sai số cho phép 20 g" in client.get(url, headers=OFFICER).text
    off = client.post(url, headers=OFFICER, data=scale_form(reading_g="5030"))
    assert off.status_code == 400 and "hãy ghi cách xử lý" in off.text and 'value="5030"' in off.text
    assert client.post(url, headers=OFFICER, data=scale_form(reading_g="5030", action_note="Chỉnh chân cân")).status_code == 303
    assert client.post(url, headers=OFFICER, data=scale_form(reading_g="5020")).status_code == 303  # exactly the tolerance
    assert client.post(url, headers=OFFICER, data=scale_form(reference_g="0")).status_code == 400
    assert client.post(url, headers=OFFICER, data=scale_form(checked_on="2030-05-01")).status_code == 400
    assert [r[0] for r in db.execute("SELECT within_tolerance FROM scale_checks ORDER BY reading_g DESC")] == [False, True]
    detail = client.get(f"/equipment/{scale}", headers=OFFICER).text
    assert "Lệch 30 g (cho phép 20 g)" in detail


def calibration_form(**changes):
    return {"done_on": "15/05/2030", "next_due": "", "method": "kiem_dinh_ngoai", "provider": "Trung tâm Đo lường",
            "certificate_no": "BB-123", "stamp_no": "T-9", "result": "dat", "note": "", **changes}


def test_calibration_defaults_the_due_date_to_the_cycle(client, db):
    scale = add_equipment(db, calibration_months=6)
    url = f"/equipment/{scale}/calibration"
    assert 'value="15/11/2030"' in client.get(url, headers=OFFICER).text
    assert client.post(url, headers=OFFICER, data=calibration_form()).status_code == 303
    assert db.execute("SELECT next_due, certificate_no, stamp_no FROM calibrations").fetchone() == (date(2030, 11, 15), "BB-123", "T-9")
    assert client.post(url, headers=OFFICER, data=calibration_form(done_on="01/01/2030", next_due="01/06/2030")).status_code == 303
    for bad in ({"next_due": "15/05/2030"}, {"next_due": "01/01/2030"}, {"next_due": "ngày mai"}, {"done_on": "16/05/2030"},
                {"done_on": "x"}, {"provider": ""}, {"method": "khac"}, {"result": "?"}):
        assert client.post(url, headers=OFFICER, data=calibration_form(**bad)).status_code == 400, bad
    assert client.post(url, headers=OFFICER, data=calibration_form(method="noi_bo", provider="")).status_code == 303
    assert "Hạn kế tiếp phải sau ngày thực hiện." in client.post(url, headers=OFFICER, data=calibration_form(next_due="15/05/2030")).text


def test_maintenance_is_for_machines_and_checks_are_for_scales(client, db):
    scale, machine = add_equipment(db), add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30)
    maintenance = {"done_on": TODAY, "kind": "bao_duong", "cleaned": "1", "guards_ok": "1", "note": "Thay dầu"}
    assert client.get(f"/equipment/{scale}/maintenance", headers=OFFICER).status_code == 404
    assert client.post(f"/equipment/{scale}/maintenance", headers=OFFICER, data=maintenance).status_code == 404
    assert client.get(f"/equipment/{machine}/check", headers=OFFICER).status_code == 404
    assert client.get(f"/equipment/{machine}/calibration", headers=OFFICER).status_code == 404
    assert client.get(f"/equipment/{machine}/nope", headers=OFFICER).status_code == 404
    assert client.post(f"/equipment/{machine}/maintenance", headers=OFFICER, data=maintenance).status_code == 303
    assert db.execute("SELECT cleaned, belts_bearings_ok, guards_ok, food_grade_lube FROM maintenance").fetchone() == (True, False, True, False)
    assert client.post(f"/equipment/{machine}/maintenance", headers=OFFICER, data={**maintenance, "kind": "x"}).status_code == 400
    assert "Còn hạn đến 14/06/2030" in client.get(f"/equipment/{machine}", headers=OFFICER).text


def test_a_check_or_maintenance_correction_keeps_the_old_rows_and_the_old_tolerance(client, db):
    scale = add_equipment(db, tolerance_g=20)
    client.post(f"/equipment/{scale}/check", headers=OFFICER, data=scale_form(reading_g="5010"))
    old = last_id(db, "scale_checks")
    db.execute("UPDATE equipment SET tolerance_g = 5")
    url = f"/records/check/{old}/correct"
    assert 'value="5010"' in client.get(url, headers=OFFICER).text
    assert client.post(url, headers=OFFICER, data=scale_form(reading_g="5015")).status_code == 400  # no reason
    assert client.post(url, headers=OFFICER, data=scale_form(reading_g="5015", reason="Đọc nhầm")).status_code == 303
    assert db.execute("SELECT reading_g, tolerance_g, within_tolerance FROM scale_checks WHERE corrects_id = %s", (old,)).fetchone() == (5015, 20, True)
    for method, kwargs in ((client.get, {}), (client.post, {"data": scale_form(reason="x")})):
        assert method(url, headers=OFFICER, **kwargs).status_code == 409
    assert client.get(f"/records/check/{old}/nope", headers=OFFICER).status_code == 404
    assert client.get(f"/records/bogus/{old}/correct", headers=OFFICER).status_code == 404
    assert "(đã được sửa)" in client.get(f"/equipment/{scale}", headers=OFFICER).text


def test_manager_adds_edits_and_retires_equipment(client, db):
    scale = {"code": "CAN-09", "name": "Cân bàn 60 kg", "kind": "can_thu_mua", "scale_type": "dien_tu", "max_kg": "60,5",
             "tolerance_g": "20", "calibration_months": "12", "maintenance_days": "99", "note": ""}
    made = client.post("/manage/equipment/new", headers=MANAGER, data=scale)
    assert made.status_code == 303
    assert db.execute("SELECT max_kg, maintenance_days, created_by FROM equipment").fetchone() == (60.5, None, "kc-manager-tc")  # the extra field is dropped
    equipment_id = path_of(made).split("/")[-1]
    assert client.post("/manage/equipment/new", headers=MANAGER, data=scale).status_code == 400  # same code
    for bad in ({"tolerance_g": ""}, {"max_kg": "0"}, {"calibration_months": "37"}, {"kind": "x"}, {"code": ""}, {"scale_type": ""}):
        assert client.post("/manage/equipment/new", headers=MANAGER, data={**scale, "code": "N1", **bad}).status_code == 400, bad
    machine = {"code": "SAO-9", "name": "Máy sao", "kind": "may_sao", "tolerance_g": "20", "maintenance_days": "30"}
    assert client.post("/manage/equipment/new", headers=MANAGER, data={**machine, "maintenance_days": ""}).status_code == 400
    assert client.post("/manage/equipment/new", headers=MANAGER, data=machine).status_code == 303
    assert db.execute("SELECT tolerance_g FROM equipment WHERE code = 'SAO-9'").fetchone()[0] is None
    assert client.get(f"/manage/equipment/{equipment_id}/edit", headers=MANAGER).status_code == 200
    assert client.post(f"/manage/equipment/{equipment_id}/edit", headers=MANAGER, data={**scale, "tolerance_g": "30"}).status_code == 303
    assert client.post(f"/manage/equipment/{equipment_id}/edit", headers=MANAGER, data={**machine, "code": "CAN-09"}).status_code == 400  # scale to machine
    assert client.post(f"/manage/equipment/{equipment_id}/archive", headers=MANAGER).status_code == 303
    for url in (f"/equipment/{equipment_id}/check", f"/equipment/{equipment_id}/calibration", f"/manage/equipment/{equipment_id}/edit"):
        assert client.get(url, headers=MANAGER).status_code == 404, url
    assert client.post(f"/equipment/{equipment_id}/check", headers=OFFICER, data=scale_form()).status_code == 404
    listing = client.get("/equipment", headers=OFFICER).text
    assert "Đã ngừng dùng (1)" in listing and "Cân bàn 60 kg" in listing  # kept, folded away
    assert client.get(f"/equipment/{equipment_id}", headers=OFFICER).status_code == 200  # the history stays readable


def test_areas_are_managed_on_the_equipment_page_and_settings_hold_the_rest(client, db):
    assert "Khu sao, vò, sấy" in client.get("/equipment", headers=MANAGER).text
    assert "Khu sao, vò, sấy" not in client.get("/manage/settings", headers=MANAGER).text
    added = client.post("/manage/areas", headers=MANAGER, data={"name": "Kho mới"})
    assert added.status_code == 303 and path_of(added) == "/equipment"
    dup = client.post("/manage/areas", headers=MANAGER, data={"name": "Kho mới"})
    assert dup.status_code == 400 and "HTX đã có khu vực tên này." in dup.text and 'value="Kho mới"' in dup.text
    assert "Thêm khu vực" in dup.text and "Danh mục bàn cân" in dup.text  # the equipment page, not settings
    empty = client.post("/manage/areas", headers=MANAGER, data={"name": " "})
    assert empty.status_code == 400 and "Tên khu vực từ 1 đến 80 ký tự." in empty.text
    area = db.execute("SELECT id FROM areas WHERE name = 'Kho mới'").fetchone()[0]
    archived = client.post(f"/manage/areas/{area}/archive", headers=MANAGER)
    assert archived.status_code == 303 and path_of(archived) == "/equipment"
    assert "Kho mới" not in client.get("/equipment", headers=MANAGER).text
    assert client.post(f"/manage/areas/{area}/archive", headers=OTHER).status_code == 404
    assert client.post("/manage/settings", headers=MANAGER, data={"quick_check_days": "1", "farmer_scale_view": "1"}).status_code == 303
    assert store.get_settings(db, "TC") == {"quick_check_days": 1, "farmer_scale_view": True}
    assert client.post("/manage/settings", headers=MANAGER, data={"quick_check_days": "3"}).status_code == 400
    assert client.post("/manage/settings", headers=MANAGER, data={"quick_check_days": "7"}).status_code == 303
    assert store.get_settings(db, "TC") == {"quick_check_days": 7, "farmer_scale_view": False}


def test_roles(client, db):
    scale = add_equipment(db)
    for url in ("/manage/settings", "/manage/equipment/new", f"/manage/equipment/{scale}/edit"):
        assert client.get(url, headers=OFFICER).status_code == 403, url
        assert client.get(url, headers=FARMER).status_code == 403, url
    assert client.post("/manage/areas", headers=OFFICER, data={"name": "x"}).status_code == 403
    assert client.post("/manage/settings", headers=OFFICER, data={"quick_check_days": "1"}).status_code == 403
    assert client.post(f"/manage/equipment/{scale}/archive", headers=OFFICER).status_code == 403
    for url in ("/", "/hygiene", "/hygiene/new", "/equipment", f"/equipment/{scale}", "/followups", "/archive", "/archive/print",
                "/archive/export.csv", "/archive/metrics.json", f"/equipment/{scale}/check"):
        assert client.get(url, headers=FARMER).status_code == 403, url
        assert client.get(url).status_code == 401, url
    assert client.post("/hygiene/new", headers=FARMER, data=log_form()).status_code == 403
    assert client.get("/agent/suggestions", headers=OFFICER).status_code == 403
    assert client.get("/", headers=MANAGER).status_code == 200 and client.get("/manage/settings", headers=MANAGER).status_code == 200
    assert client.get("/", headers=bearer(htx="", roles=("manager",))).status_code == 403  # no HTX in the token


def test_scales_page_for_farmers_is_off_until_the_manager_turns_it_on(client, db):
    scale = add_equipment(db, name="Cân thu mua 1")
    add_equipment(db, code="CAN-02", name="Cân đóng gói", kind="can_dong_goi")
    add_calibration(db, scale, done_on="2030-05-01", next_due="2031-05-01")
    for headers in (FARMER, OFFICER, MANAGER):
        off = client.get("/scales", headers=headers)
        assert off.status_code == 200 and "HTX chưa công khai trạng thái bàn cân." in off.text and "Cân thu mua 1" not in off.text
    client.post("/manage/settings", headers=MANAGER, data={"quick_check_days": "7", "farmer_scale_view": "1"})
    on = client.get("/scales", headers=FARMER).text
    assert "Cân thu mua 1" in on and "01/05/2030" in on and "01/05/2031" in on and "Xanh" in on
    assert "Cân đóng gói" not in on  # only the purchasing scales
    assert "Chưa có" in on  # no quick check yet


def test_followups_page_closes_a_task_with_a_note(client, db):
    scale = add_equipment(db)
    task = store.create_followup(db, "TC", "hieu_chuan", scale, date(2030, 5, 10), "Hiệu chuẩn Cân thu mua 1", "kc-approver", "manager")
    html = client.get("/followups", headers=OFFICER).text
    assert "Hiệu chuẩn Cân thu mua 1" in html and "10/05/2030" in html and "Quá hạn" in html
    assert "Hiệu chuẩn Cân thu mua 1" in client.get("/", headers=OFFICER).text
    empty = client.post(f"/followups/{task}/close", headers=OFFICER, data={"note": ""})
    assert empty.status_code == 400 and "Cần ghi kết quả khi đóng việc" in empty.text
    assert client.post(f"/followups/{task}/close", headers=OFFICER, data={"note": "Đã kiểm định xong"}).status_code == 303
    assert "Đã kiểm định xong" in client.get("/followups", headers=OFFICER).text
    assert client.post(f"/followups/{task}/close", headers=OFFICER, data={"note": "Lại"}).status_code == 409
    assert client.post(f"/followups/{uuid_of(0)}/close", headers=OFFICER, data={"note": "x"}).status_code == 404


def uuid_of(n: int) -> str:
    return f"00000000-0000-0000-0000-{n:012d}"


def test_another_htx_sees_and_changes_nothing_of_ours(client, db):
    scale = add_equipment(db)
    log_id = add_log(db, TODAY, items=all_ok(ban_can=("khong_dat", "Lau")))
    check = store.add_check(db, "TC", scale, date(2030, 5, 15), 5000, 5000, "", SIGNER)
    task = store.create_followup(db, "TC", "hieu_chuan", scale, date(2030, 5, 20), "Việc của TC", "kc", "manager")
    for url in (f"/hygiene/{log_id}", f"/hygiene/{log_id}/correct", f"/equipment/{scale}", f"/equipment/{scale}/check",
                f"/manage/equipment/{scale}/edit", f"/records/check/{check}/correct"):
        assert client.get(url, headers=OTHER).status_code == 404, url
    assert client.post(f"/hygiene/{log_id}/items/ban_can/remediate", headers=OTHER, data={"note": "x"}).status_code == 404
    assert client.post(f"/hygiene/{log_id}/correct", headers=OTHER, data=log_form(reason="x")).status_code == 404
    assert client.post(f"/equipment/{scale}/check", headers=OTHER, data=scale_form()).status_code == 404
    assert client.post(f"/records/check/{check}/correct", headers=OTHER, data=scale_form(reason="x")).status_code == 404
    assert client.post(f"/manage/equipment/{scale}/archive", headers=OTHER).status_code == 404
    assert client.post(f"/followups/{task}/close", headers=OTHER, data={"note": "x"}).status_code == 404
    other_home = client.get("/", headers=OTHER).text
    assert "Việc của TC" not in other_home and "Lau" not in other_home and "Cân thu mua 1" not in other_home
    assert "Việc của TC" not in client.get("/followups", headers=OTHER).text
    assert "Cân thu mua 1" not in client.get("/equipment", headers=OTHER).text
    assert db.execute("SELECT count(*) FROM remediations").fetchone()[0] == 0
    assert "Cán bộ Một" not in client.get(f"/hygiene?date={TODAY}", headers=OTHER).text
