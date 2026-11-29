# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import io
import shutil
import subprocess
from contextlib import nullcontext
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from PIL import Image
from test_assistant import acting
from test_pages import MANAGER, OFFICER, OTHER_MANAGER, TODAY, client, core, create, fixed_today  # noqa: F401  (fixtures)
from test_scans import picture, scan_ids, upload

from ocop_dossier import main, reading, scans, store

VIETGAP = """CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
GIẤY CHỨNG NHẬN VIETGAP
Số: VietGAP-TT-12-04-19-0087
Địa chỉ: xã Tân Cương
Mã số thuế: 4601234567    Điện thoại: 0208 3846 123
Giấy chứng nhận có hiệu lực từ ngày 02/03/2026 đến ngày 01/03/2029
Thái Nguyên, ngày 02 tháng 3 năm 2026
"""
FOUND = reading.Fields("VG-2026-0187", date(2026, 3, 2), date(2029, 3, 1))


# ---------- Rules ----------

def test_fields_of_a_certificate():
    assert reading.extract(VIETGAP) == reading.Fields("VietGAP-TT-12-04-19-0087", date(2026, 3, 2), date(2029, 3, 1))


def test_signature_date_and_validity_in_years():
    text = "Số: 215/2026/ATTP-CNĐK\nThái Nguyên, ngày 15 tháng 6 năm 2026\nGiấy này có hiệu lực 03 năm kể từ ngày ký"
    assert reading.extract(text) == reading.Fields("215/2026/ATTP-CNĐK", date(2026, 6, 15), date(2029, 6, 15))


def test_words_without_marks_still_work():
    text = "So giay chung nhan: AB-12\nNgay cap: 05-01-2026\nHet han: 04.01.2028"
    assert reading.extract(text) == reading.Fields("AB-12", date(2026, 1, 5), date(2028, 1, 4))


@pytest.mark.parametrize("text", [
    "Mã số thuế: 4601234567", "Số điện thoại: 0912345678", "Số tài khoản: 1234567",
    "Diện tích 36,4 ha, sinh ngày 01/01/1980", "Số: không rõ", "ngày 31/02/2026", "",
])
def test_nothing_is_guessed(text):
    assert reading.extract(text) == reading.Fields()


def test_an_expiry_before_the_issue_date_is_dropped():
    fields = reading.extract("Ngày cấp: 02/03/2026. Có giá trị đến ngày 01/03/2025")
    assert (fields.issued_on, fields.expires_on) == (date(2026, 3, 2), None)


def test_fold_keeps_positions():
    text = "Đến ngày 01/03/2029 — Số: Ư-1"
    assert len(reading.fold(text)) == len(text) and reading.fold(text).startswith("den ngay")


def test_missing_tool_is_a_read_error(monkeypatch):
    def gone(*a, **k):
        raise FileNotFoundError("tesseract")

    monkeypatch.setattr(subprocess, "run", gone)
    with pytest.raises(reading.ReadError):
        reading.text_of("jpeg", b"x")
    assert scans.HEAVY_JOB.acquire(timeout=0)  # the slot was released
    scans.HEAVY_JOB.release()


@pytest.mark.skipif(not shutil.which("tesseract") or "vie" not in subprocess.run(
    ["tesseract", "--list-langs"], capture_output=True, text=True).stdout.split(),
    reason="Tesseract with Vietnamese data is not installed here (the app image has it)")
def test_a_blank_picture_reads_as_nothing():
    assert reading.read_fields("jpeg", scans.process(picture(size=(600, 400))).data) == reading.Fields()


def test_large_png_is_refused_but_a_phone_jpeg_is_not():
    out = io.BytesIO()
    Image.new("RGB", (4500, 3200)).save(out, "PNG")
    with pytest.raises(scans.ScanError, match="kích thước quá lớn"):
        scans.process(out.getvalue())
    assert scans.process(picture(size=(4500, 3200))).file_type == "jpeg"


# ---------- Pages ----------

def form_value(html, key, field):
    block = html.split(f'/documents/{key}"', 1)[1].split("</form>", 1)[0]
    return block.split(f'name="{field}"', 1)[1].split(">", 1)[0]


def test_upload_reads_and_fills_the_form_without_saving(client, db, core, monkeypatch):
    monkeypatch.setattr(reading, "read_fields", lambda file_type, data: FOUND)
    dossier_id = create(client)
    response = upload(client, dossier_id)
    assert "notice=read_found" in response.headers["location"]
    html = client.get(response.headers["location"].split("ocop-dossier", 1)[1].split("#")[0], headers=OFFICER).text
    assert 'id="doc-vietgap" open' in html and "Đọc từ bản scan — kiểm tra rồi bấm Lưu giấy tờ" in html
    assert 'value="VG-2026-0187"' in form_value(html, "vietgap", "number")
    assert 'value="2029-03-01"' in form_value(html, "vietgap", "expires_on")
    assert "checked" in form_value(html, "vietgap", "has_doc")
    saved = store.list_documents(db, "TC", dossier_id)[dossier_id]["vietgap"]
    assert (saved.has_doc, saved.number, saved.issued_on) == (False, "", None)  # nothing saved until a person does


def test_a_saved_value_is_never_replaced(client, db, core, monkeypatch):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/documents/vietgap", headers=OFFICER, data={"has_doc": "1", "number": "CU-1"})
    monkeypatch.setattr(reading, "read_fields", lambda *a: FOUND)
    upload(client, dossier_id)
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert 'value="CU-1"' in form_value(html, "vietgap", "number") and "Số giấy: bản scan ghi VG-2026-0187" in html
    assert 'value="2026-03-02"' in form_value(html, "vietgap", "issued_on")  # an empty field is still filled


def test_a_failed_reading_keeps_the_scan_and_can_be_retried(client, db, core, monkeypatch):
    def broken(*a):
        raise reading.ReadError("busy")

    monkeypatch.setattr(reading, "read_fields", broken)
    dossier_id = create(client)
    assert "notice=read_failed" in upload(client, dossier_id).headers["location"]
    [scan_id] = scan_ids(db, dossier_id)
    assert "Chưa đọc được" in client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    monkeypatch.setattr(reading, "read_fields", lambda *a: reading.Fields())
    again = client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/read", headers=OFFICER)
    assert "notice=read_none" in again.headers["location"]
    assert client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/read", headers=OTHER_MANAGER).status_code == 404
    db.execute("UPDATE dossiers SET score_locked_at = now(), finalised_at = now()")
    assert client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/read", headers=MANAGER).status_code == 409


# ---------- Review fixes ----------

def test_a_request_from_elsewhere_is_403_whatever_its_size(client, db, core):
    response = client.post("/dossiers/new", content=b"x",
                           headers={"X-Dxos-App-Gateway": "wrong", "content-length": str(main.UPLOAD_BODY_LIMIT + 1)})
    assert response.status_code == 403


def test_actor_token_counts_only_on_action_routes(client, db, core):
    dossier_id = create(client)
    assert client.get(f"/dossiers/{dossier_id}/evidence", headers=acting()).status_code == 401
    too_big = client.post("/agent/actions/dossier-remind", content=b"x",
                          headers={**acting(), "content-length": str(main.UPLOAD_BODY_LIMIT + 1)})
    assert too_big.status_code == 413 and too_big.json()["message_vi"]


def test_discard_a_story_draft(client, db, core):
    dossier_id = create(client)
    store.save_story_draft(db, "TC", dossier_id, "nháp", "mau")
    assert client.post(f"/dossiers/{dossier_id}/story/discard", headers=OFFICER).status_code == 303
    assert store.get_dossier(db, "TC", dossier_id).story_draft == ""


def test_a_finished_document_reminder_comes_back_for_a_new_date(db, client, core):
    dossier_id = create(client)
    first = store.add_reminder(db, "TC", dossier_id, "doc_expiring", "attp", "hết hạn ngày A", "u")
    assert store.add_reminder(db, "TC", dossier_id, "doc_expiring", "attp", "khác", "u") == store.REMINDER_EXISTS
    store.finish_reminder(db, "TC", dossier_id, first, "u")
    assert isinstance(store.add_reminder(db, "TC", dossier_id, "doc_expiring", "attp", "hết hạn ngày B", "u"), int)


@pytest.mark.parametrize("text, expected", [
    ("Căn cứ Thông tư số 38/2018/TT-BNNPTNT ngày 25/12/2018 của Bộ trưởng\nThái Nguyên, ngày 15 tháng 3 năm 2026",
     (date(2026, 3, 15), None)),
    ("Cơ sở do Sở Kế hoạch và Đầu tư cấp ngày 10/01/2015\nGiấy này có giá trị 03 năm\nThái Nguyên, ngày 15 tháng 3 năm 2026",
     (date(2026, 3, 15), date(2029, 3, 15))),
    ("Đại diện: ông A. Số CCCD: 019000000000\nNgày cấp: 10/02/2021 Có giá trị đến: 12/05/2041", (None, None)),
    ("Căn cứ Nghị định số 15/2018/NĐ-CP ngày 02 tháng 02 năm 2018 của Chính phủ\nCó giá trị 03 năm", (None, None)),
    ("Doanh nghiệp tư nhân thành lập ngày 05/06/2024", (None, None)),
    ("Ngày cấp: 01/03/2020\nĐiều chỉnh lần 1 đến ngày 05/06/2025", (date(2020, 3, 1), None)),
    ("Thái Nguyên, ngày 2 tháng 3 năm 2026\nBản tự công bố sản phẩm. Thời hạn sử dụng sản phẩm: 2 năm", (date(2026, 3, 2), None)),
    ("Giấy chứng nhận vệ sinh an toàn thực phẩm\nCó hiệu lực từ ngày 01/04/2026 đến hết ngày 31/03/2029",
     (date(2026, 4, 1), date(2029, 3, 31))),
])
def test_dates_that_belong_to_something_else(text, expected):
    fields = reading.extract(text)
    assert (fields.issued_on, fields.expires_on) == expected


@pytest.mark.parametrize("text, number", [
    ("Cơ sở: 15 Hoàng Văn Thụ\nSố: 99/GCN", "99/GCN"),
    ("Hồ sơ số. 2 bộ", ""),
    ("Căn cứ Nghị định số 15/2018/NĐ-CP", ""),
    ("GIẤY CHỨNG NHẬN số: AB-7", "AB-7"),
    ("Số CCCD: 019000000000", ""),
])
def test_only_the_papers_own_number(text, number):
    assert reading.extract(text).number == number


def test_the_form_is_filled_from_one_scan_only(client, db, core, monkeypatch):
    dossier_id = create(client)
    monkeypatch.setattr(reading, "read_fields", lambda *a: reading.Fields("VG-1", None, None))
    upload(client, dossier_id)
    monkeypatch.setattr(reading, "read_fields", lambda *a: reading.Fields("", date(2021, 2, 10), date(2041, 5, 12)))
    upload(client, dossier_id)
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert "VG-1" not in form_value(html, "vietgap", "number")
    assert 'value="2021-02-10"' in form_value(html, "vietgap", "issued_on")


def test_a_slow_reading_finishes_in_the_background(client, db, core, monkeypatch):
    import threading
    import time
    release = threading.Event()

    def slow(*a):
        release.wait(5)
        return FOUND

    monkeypatch.setattr(reading, "read_fields", slow)
    monkeypatch.setattr(main, "READ_WAIT_S", 0.05)
    dossier_id = create(client)
    assert "notice=read_pending" in upload(client, dossier_id).headers["location"]
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert "Đang đọc chữ" in html and "Tải lại trang" in html
    release.set()
    for _ in range(100):
        [scan] = store.list_scans(db, "TC", dossier_id)["vietgap"]
        if scan.read_status != "pending":
            break
        time.sleep(0.05)
    assert (scan.read_status, scan.read_number) == ("found", "VG-2026-0187")


@pytest.mark.parametrize("slot_available", [True, False])
def test_scan_worker_waits_longer_to_save_its_result(monkeypatch, slot_available):
    slots = Mock()
    # The request can mark the scan pending. A slot for the result only frees up after the HTTP deadline.
    slots.acquire.side_effect = lambda *, timeout: slots.acquire.call_count == 1 or (slot_available and timeout > 2)
    save = Mock()
    conn = object()
    monkeypatch.setenv("DXOS_APP_DB_URL", "test")
    monkeypatch.setattr(main, "DB_SLOTS", slots)
    monkeypatch.setattr(store, "connect", lambda _: nullcontext(conn))
    monkeypatch.setattr(store, "save_reading", save)
    monkeypatch.setattr(reading, "read_fields", lambda *_: FOUND)

    claims = SimpleNamespace(htx_code="TC")
    state = main.read_scan(claims, 1, 2, "image/jpeg", b"scan")
    assert [call.kwargs["timeout"] for call in slots.acquire.call_args_list] == [2, 15]
    save.assert_any_call(conn, "TC", 1, 2, "pending")
    if slot_available:
        assert state == "found"
        save.assert_called_with(conn, "TC", 1, 2, "found", FOUND.number, FOUND.issued_on, FOUND.expires_on)
    else:
        assert state == "pending"
        assert save.call_count == 1
