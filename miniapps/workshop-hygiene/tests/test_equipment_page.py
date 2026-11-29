# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Screen 2: scales, machines and areas on one page, read-only for officers."""
from datetime import date

from conftest import add_equipment, add_maintenance
from test_pages import MANAGER, OFFICER, OTHER, SIGNER, client, fixed_world  # noqa: F401  (fixtures)

from workshop_hygiene import store


def seed(db):
    store.ensure_htx(db, "TC")
    first, second = [r["id"] for r in store.list_areas(db, "TC")][:2]
    red = add_equipment(db, code="CAN-01", name="Cân thu mua 1")
    green = add_equipment(db, code="CAN-02", name="Cân thu mua 2")
    pack = add_equipment(db, code="CAN-03", name="Cân đóng gói", kind="can_dong_goi")
    sao = add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30)
    add_equipment(db, code="K-1", name="Máy khác", kind="khac")
    db.execute("UPDATE equipment SET area_id = %s WHERE id = ANY(%s)", (first, [red, green, sao]))
    db.execute("UPDATE equipment SET area_id = %s WHERE id = %s", (second, pack))
    values = {"method": "kiem_dinh_ngoai", "provider": "Trung tâm Đo lường", "certificate_no": "BB-1", "stamp_no": "T-99", "result": "dat",
              "note": "", "done_on": date(2030, 1, 10), "next_due": date(2030, 5, 10)}
    store.add_calibration(db, "TC", red, values, SIGNER)  # overdue: Đỏ
    store.add_calibration(db, "TC", green, {**values, "method": "noi_bo", "provider": "", "stamp_no": "", "next_due": date(2031, 1, 10)}, SIGNER)
    store.add_check(db, "TC", red, date(2030, 5, 14), 5000, 5035, "Chỉnh chân cân", SIGNER)
    add_maintenance(db, sao, done_on="2030-05-10")
    db.execute("UPDATE equipment SET note = 'Dầu bôi trơn loại dùng cho thực phẩm' WHERE id = %s", (sao,))
    return {"red": red, "pack": pack}


def test_manager_sees_the_three_sections_with_their_columns(client, db):
    seed(db)
    html = client.get("/equipment", headers=MANAGER).text
    for text in ("Khu vực xưởng và thiết bị", "Danh mục bàn cân, máy sao vò sấy và khu vực xưởng của HTX", "Thêm thiết bị",
                 "<h2>Bàn cân</h2>", "<h2>Máy sao, vò, sấy và đóng túi</h2>", "<h2>Khu vực xưởng</h2>"):
        assert text in html, text
    for column in ("Tải tối đa · sai số", "Hiệu chuẩn gần nhất", "Hạn kế tiếp", "Kiểm tra nhanh gần nhất",
                   "Chu kỳ bảo dưỡng", "Lần gần nhất", "Ghi chú vật tư an toàn thực phẩm", "Số thiết bị đang dùng"):
        assert column in html, column
    # scale: loại, tải, sai số, calibration with provider and stamp, cycle, due, quick check result, red status
    assert "Cân thu mua búp tươi" in html and "Cân điện tử" in html and "Cân đóng gói" in html
    assert "10/01/2030" in html and "Kiểm định: Trung tâm Đo lường · Tem T-99" in html and "12 tháng" in html and "10/05/2030" in html
    assert "Nội bộ bằng quả cân chuẩn" in html and "10/01/2031" in html
    assert "14/05/2030 · Lệch ±35 g" in html and "Quá hạn 5 ngày" in html and "Đỏ" in html
    assert "60" in html and "Chưa có hiệu chuẩn" in html  # the packing scale was never calibrated
    # machines
    assert "Máy sao 1" in html and "30 ngày" in html and "10/05/2030" in html and "Bảo dưỡng định kỳ" in html
    assert "09/06/2030" in html and "Dầu bôi trơn loại dùng cho thực phẩm" in html and "Máy khác" in html
    # areas: counts, and the manager's controls
    assert "Khu tiếp nhận và cân búp tươi" in html and html.count("Ngừng dùng") == 6 and "Thêm khu vực" in html
    assert "Chưa gắn khu vực" in html


def test_area_counts_and_the_unassigned_row(client, db):
    seed(db)
    html = client.get("/equipment", headers=MANAGER).text
    row = lambda name: html[html.index(f'data-label="Tên khu vực">{name}'):].split("</tr>")[0]  # noqa: E731
    assert 'data-label="Số thiết bị đang dùng">3<' in row("Khu tiếp nhận và cân búp tươi")
    assert 'data-label="Số thiết bị đang dùng">1<' in row("Sân, máng làm héo")
    assert 'data-label="Số thiết bị đang dùng">1<' in row("Chưa gắn khu vực")  # the `khac` machine has no area
    db.execute("UPDATE equipment SET active = false WHERE code = 'CAN-03'")
    html = client.get("/equipment", headers=MANAGER).text
    assert 'data-label="Số thiết bị đang dùng">0<' in html[html.index("Sân, máng làm héo"):] and "Đã ngừng dùng (1)" in html


def test_only_current_versions_show(client, db):
    ids = seed(db)
    old = db.execute("SELECT id FROM scale_checks WHERE equipment_id = %s", (ids["red"],)).fetchone()[0]
    store.add_check(db, "TC", ids["red"], date(2030, 5, 14), 5000, 5005, "", SIGNER, tolerance_g=20, corrects=old, reason="Đọc nhầm")
    html = client.get("/equipment", headers=MANAGER).text
    assert "14/05/2030 · Đạt" in html and "Lệch ±35 g" not in html


def test_officer_sees_everything_but_no_controls(client, db):
    seed(db)
    html = client.get("/equipment", headers=OFFICER).text
    assert "Cân thu mua 1" in html and "Khu tiếp nhận và cân búp tươi" in html and "Kiểm định: Trung tâm Đo lường" in html
    for hidden in ("Thêm thiết bị", "Thêm khu vực", "Ngừng dùng</button>", "/manage/areas", 'name="name"', "Thao tác"):
        assert hidden not in html, hidden
    assert client.post("/manage/areas", headers=OFFICER, data={"name": "x"}).status_code == 403
    assert "Khu vực và thiết bị" in html  # the tab


def test_empty_states(client, db):
    html = client.get("/equipment", headers=MANAGER).text
    for text in ("Chưa có bàn cân nào.", "Chưa có máy nào.", "Khu chứa vật tư, bao bì"):
        assert text in html, text
    db.execute("UPDATE areas SET active = false")
    assert "Chưa có khu vực nào." in client.get("/equipment", headers=MANAGER).text


def test_another_htx_sees_only_its_own_rows(client, db):
    seed(db)
    add_equipment(db, htx="LB", code="LB-1", name="Cân của HTX khác")
    mine = client.get("/equipment", headers=MANAGER).text
    theirs = client.get("/equipment", headers=OTHER).text
    assert "Cân của HTX khác" not in mine and "Cân thu mua 1" not in theirs and "Trung tâm Đo lường" not in theirs
    assert "Cân của HTX khác" in theirs and "Chưa có máy nào." in theirs
    assert 'data-label="Số thiết bị đang dùng">3<' not in theirs
