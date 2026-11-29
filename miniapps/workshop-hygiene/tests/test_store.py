# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The database: append-only ledger, one original per shift, equipment CHECKs, corrections, and the HTX boundary."""
from datetime import date, datetime, timezone
from uuid import uuid4

import psycopg
import pytest
from conftest import add_calibration, add_equipment, add_log, add_maintenance, all_ok

from workshop_hygiene import checklist, store

SIGNER = ("kc-officer-1", "Cán bộ Một", datetime(2030, 5, 15, 3, 0, tzinfo=timezone.utc))
LEDGER = ("hygiene_logs", "hygiene_items", "remediations", "scale_checks", "calibrations", "maintenance")


def failing(**changes):
    return all_ok(**{"ban_can": ("khong_dat", "Lau lại mặt cân"), **changes})


def test_first_open_creates_settings_and_the_six_default_areas(db):
    assert store.get_settings(db, "TC") == {"quick_check_days": 7, "farmer_scale_view": False}
    assert [a["name"] for a in store.list_areas(db, "TC")] == list(checklist.DEFAULT_AREAS)
    store.get_settings(db, "TC")  # a second open adds nothing
    assert len(store.list_areas(db, "TC")) == 6 and store.list_areas(db, "LB", active_only=False)[0]["name"] == checklist.DEFAULT_AREAS[0]


def test_ledger_rows_cannot_be_updated_or_deleted(db):
    equipment, machine = add_equipment(db), add_equipment(db, code="SAO-1", kind="may_sao", maintenance_days=30)
    log_id = add_log(db, "2030-05-15", items=failing())
    store.remediate(db, "TC", log_id, "ban_can", "Đã lau", SIGNER)
    store.add_check(db, "TC", equipment, date(2030, 5, 15), 5000, 5010, "", SIGNER)
    add_calibration(db, equipment)
    add_maintenance(db, machine)
    for table in LEDGER:
        for sql in (f"UPDATE {table} SET htx_code = htx_code", f"DELETE FROM {table}"):
            with pytest.raises(psycopg.errors.RaiseException, match="append-only"):
                db.execute(sql)
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] >= 1


def test_only_one_original_per_day_shift_and_phase(db):
    assert isinstance(add_log(db, "2030-05-15", "sang", "dau_ca"), type(uuid4()))
    assert add_log(db, "2030-05-15", "sang", "dau_ca") is store.Refusal.DUPLICATE_LOG
    assert isinstance(add_log(db, "2030-05-15", "sang", "cuoi_ca"), type(uuid4()))
    assert isinstance(add_log(db, "2030-05-15", "chieu", "dau_ca"), type(uuid4()))
    assert isinstance(add_log(db, "2030-05-15", "sang", "dau_ca", htx="LB"), type(uuid4()))  # another HTX
    assert db.execute("SELECT count(*) FROM hygiene_items").fetchone()[0] == 20  # the failed duplicate left no items


def test_a_log_is_corrected_once_and_only_its_newest_version_can_be_corrected(db):
    first = add_log(db, "2030-05-15")
    second = store.correct_log(db, "TC", first, "", failing(), "Nhập nhầm", SIGNER)
    assert isinstance(second, type(first))
    assert store.get_log(db, "TC", first)["corrected_by"] == second
    assert store.correct_log(db, "TC", first, "", all_ok(), "Sửa lại", SIGNER) is store.Refusal.SUPERSEDED
    third = store.correct_log(db, "TC", second, "", all_ok(), "Sửa tiếp", SIGNER)
    assert [v["id"] for v in store.log_chain(db, "TC", first)] == [first, second, third]
    assert [v["id"] for v in store.log_chain(db, "TC", third)] == [first, second, third]
    assert [(r["id"]) for r in store.current_logs(db, "TC", date(2030, 5, 15), date(2030, 5, 15))] == [third]
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute("INSERT INTO hygiene_logs (htx_code, work_date, shift, phase, corrects_id, correction_reason, signed_by, signed_name) "
                   "VALUES ('TC', '2030-05-15', 'sang', 'dau_ca', %s, 'x', 'a', 'b')", (first,))


def test_a_correction_needs_a_reason_and_a_failed_item_needs_its_action(db):
    first = add_log(db, "2030-05-15")
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("INSERT INTO hygiene_logs (htx_code, work_date, shift, phase, corrects_id, signed_by, signed_name) "
                   "VALUES ('TC', '2030-05-15', 'sang', 'dau_ca', %s, 'a', 'b')", (first,))
    with pytest.raises(psycopg.errors.CheckViolation):
        add_log(db, "2030-05-16", items=all_ok(ban_can=("khong_dat", "")))


def test_equipment_checks(db):
    with pytest.raises(psycopg.errors.CheckViolation):  # a scale without its tolerance
        db.execute("INSERT INTO equipment (htx_code, code, name, kind, scale_type, max_kg, calibration_months, created_by) "
                   "VALUES ('TC', 'X', 'x', 'can_dong_goi', 'co', 5, 12, 'm')")
    with pytest.raises(psycopg.errors.CheckViolation):  # a machine without its maintenance cycle
        db.execute("INSERT INTO equipment (htx_code, code, name, kind, created_by) VALUES ('TC', 'Y', 'y', 'may_sao', 'm')")
    with pytest.raises(psycopg.errors.CheckViolation):  # a machine with the full set of scale columns
        db.execute("INSERT INTO equipment (htx_code, code, name, kind, maintenance_days, scale_type, max_kg, tolerance_g, "
                   "calibration_months, created_by) VALUES ('TC', 'Z', 'z', 'may_vo', 30, 'co', 5, 5, 12, 'm')")
    add_equipment(db, code="OK", kind="khac")  # `khac` needs neither
    with pytest.raises(psycopg.errors.UniqueViolation):
        add_equipment(db, code="OK")


def test_calibration_and_check_checks(db):
    scale = add_equipment(db)
    with pytest.raises(psycopg.errors.CheckViolation):
        add_calibration(db, scale, done_on="2030-05-01", next_due="2030-05-01")
    with pytest.raises(psycopg.errors.CheckViolation):  # an outside inspection names its inspector
        db.execute("INSERT INTO calibrations (htx_code, equipment_id, done_on, next_due, method, result, signed_by, signed_name) "
                   "VALUES ('TC', %s, '2030-05-01', '2031-05-01', 'kiem_dinh_ngoai', 'dat', 'a', 'b')", (scale,))
    with pytest.raises(psycopg.errors.CheckViolation):  # out of tolerance without a note
        db.execute("INSERT INTO scale_checks (htx_code, equipment_id, checked_on, reference_g, reading_g, tolerance_g, "
                   "within_tolerance, signed_by, signed_name) VALUES ('TC', %s, '2030-05-01', 1000, 1100, 20, false, 'a', 'b')", (scale,))


def test_check_copies_the_tolerance_and_judges_the_reading(db):
    scale = add_equipment(db, tolerance_g=20)
    ok = store.add_check(db, "TC", scale, date(2030, 5, 15), 5000, 5020, "", SIGNER)
    off = store.add_check(db, "TC", scale, date(2030, 5, 15), 5000, 5021, "Chỉnh lại chân cân", SIGNER)
    rows = {r["id"]: r for r in store.list_records(db, "TC", "scale_checks", scale)}
    assert (rows[ok]["within_tolerance"], rows[ok]["tolerance_g"]) == (True, 20)
    assert (rows[off]["within_tolerance"], rows[off]["tolerance_g"]) == (False, 20)
    db.execute("UPDATE equipment SET tolerance_g = 5")  # a new tolerance leaves the old checks alone
    assert store.list_records(db, "TC", "scale_checks", scale)[0]["tolerance_g"] == 20


def test_remediation_is_once_and_follows_a_correction_only_when_the_action_is_unchanged(db):
    first = add_log(db, "2030-05-15", items=failing(con_trung=("khong_dat", "Đặt bẫy")))
    assert store.remediate(db, "TC", first, "ban_can", "Đã lau", SIGNER) is None
    assert store.remediate(db, "TC", first, "con_trung", "Đã đặt bẫy", SIGNER) is None
    assert store.remediate(db, "TC", first, "ban_can", "Lại", SIGNER) is store.Refusal.ALREADY_REMEDIATED
    assert store.remediate(db, "TC", first, "san_khu_heo", "x", SIGNER) is store.Refusal.NOT_FOUND  # it was ok
    assert store.open_remediations(db, "TC") == []
    # ban_can: same action -> carried over; con_trung: a different action -> open again; san_khu_heo: newly failed -> open
    second = store.correct_log(db, "TC", first, "", all_ok(ban_can=("khong_dat", "Lau lại mặt cân"),
                                                           con_trung=("khong_dat", "Đặt bẫy và bịt lỗ"),
                                                           san_khu_heo=("khong_dat", "Quét sàn")), "Sửa", SIGNER)
    assert store.remediate(db, "TC", first, "con_trung", "x", SIGNER) is store.Refusal.SUPERSEDED
    items = {i["item_key"]: i for i in store.log_items(db, "TC", second)}
    assert items["ban_can"]["remedy_note"] == "Đã lau" and items["con_trung"]["remedy_at"] is None
    assert sorted(r["item_key"] for r in store.open_remediations(db, "TC")) == ["con_trung", "san_khu_heo"]
    assert store.remediate(db, "TC", second, "con_trung", "Đã bịt", SIGNER) is None


def test_remediation_insert_is_refused_by_sql_once_the_log_is_corrected(db, monkeypatch):
    first = add_log(db, "2030-05-15", items=failing())
    real = store.get_log
    store.correct_log(db, "TC", first, "", failing(), "Sửa", SIGNER)
    # a stale read that still sees the log as current, as in a race: the conditional insert must still write nothing
    monkeypatch.setattr(store, "get_log", lambda conn, htx, log_id: {**real(conn, htx, log_id), "corrected_by": None})
    assert store.remediate(db, "TC", first, "ban_can", "Muộn", SIGNER) is store.Refusal.SUPERSEDED
    assert db.execute("SELECT count(*) FROM remediations").fetchone()[0] == 0


def test_status_data_uses_only_current_versions(db):
    scale = add_equipment(db)
    store.add_calibration(db, "TC", scale, {"done_on": date(2030, 1, 1), "next_due": date(2031, 1, 1), "method": "noi_bo",
                                            "provider": "", "certificate_no": "", "stamp_no": "", "result": "dat", "note": ""}, SIGNER)
    older = add_calibration(db, scale, done_on="2029-01-01", next_due="2030-01-01")
    wrong = add_calibration(db, scale, done_on="2030-03-01", next_due="2031-03-01")
    store.add_calibration(db, "TC", scale, {"done_on": date(2030, 3, 1), "next_due": date(2031, 3, 2), "method": "noi_bo", "provider": "",
                                            "certificate_no": "", "stamp_no": "", "result": "dat", "note": ""}, SIGNER, corrects=wrong, reason="Sai hạn")
    assert older and store.status_data(db, "TC").calibrations[scale].next_due == date(2031, 3, 2)
    assert store.status_data(db, "LB").calibrations == {}


def test_everything_is_scoped_to_the_htx(db):
    mine, theirs = add_equipment(db, htx="TC"), add_equipment(db, htx="LB", code="CAN-01")
    log_a, log_b = add_log(db, "2030-05-15", htx="TC"), add_log(db, "2030-05-15", htx="LB")
    assert store.get_equipment(db, "TC", theirs) is None and store.get_equipment(db, "LB", theirs).code == "CAN-01"
    assert store.get_log(db, "TC", log_b) is None
    assert store.correct_log(db, "TC", log_b, "", all_ok(), "x", SIGNER) is store.Refusal.NOT_FOUND
    assert store.remediate(db, "TC", log_b, "ban_can", "x", SIGNER) is store.Refusal.NOT_FOUND
    assert store.add_check(db, "TC", theirs, date(2030, 5, 15), 1000, 1000, "", SIGNER) is store.Refusal.EQUIPMENT_MISSING
    assert [r["id"] for r in store.current_logs(db, "TC", date(2030, 5, 1), date(2030, 5, 31))] == [log_a]
    assert store.archive(db, "LB", date(2030, 5, 1), date(2030, 5, 31))["logs"][0]["id"] == log_b
    with pytest.raises(psycopg.errors.ForeignKeyViolation):  # the database itself refuses a foreign equipment row
        db.execute("INSERT INTO calibrations (htx_code, equipment_id, done_on, next_due, method, provider, result, signed_by, signed_name) "
                   "VALUES ('TC', %s, '2030-05-01', '2031-05-01', 'noi_bo', '', 'dat', 'a', 'b')", (theirs,))
    assert mine


def test_followups_are_unique_while_open_and_close_once(db):
    scale = add_equipment(db)
    due = date(2030, 5, 20)
    first = store.create_followup(db, "TC", "hieu_chuan", scale, due, "Hiệu chuẩn cân", "kc-approver", "manager")
    assert store.create_followup(db, "TC", "hieu_chuan", scale, due, "Hiệu chuẩn cân", "kc-approver", "manager") is store.Refusal.FOLLOWUP_DUPLICATE
    assert store.create_followup(db, "TC", "ve_sinh", None, due, "Ghi sổ", "kc-approver", "officer") != first
    assert store.create_followup(db, "TC", "ve_sinh", None, due, "Ghi sổ", "kc-approver", "officer") is store.Refusal.FOLLOWUP_DUPLICATE
    assert ("hieu_chuan", str(scale), "2030-05-20") in store.open_followup_keys(db, "TC") and store.open_followup_keys(db, "LB") == set()
    assert store.close_followup(db, "TC", first, "Đã hiệu chuẩn", "kc-officer-1", "Cán bộ Một", SIGNER[2]) is None
    assert store.close_followup(db, "TC", first, "Lại", "kc-officer-1", "Cán bộ Một", SIGNER[2]) is store.Refusal.FOLLOWUP_CLOSED
    assert store.close_followup(db, "LB", first, "x", "a", "b", SIGNER[2]) is store.Refusal.NOT_FOUND
    assert isinstance(store.create_followup(db, "TC", "hieu_chuan", scale, due, "Hiệu chuẩn cân", "kc-approver", "manager"), type(first))
