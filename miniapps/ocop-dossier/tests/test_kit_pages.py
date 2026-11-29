# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Print page, CSV and JSON exports, the gaps page, table labels and HTML escaping."""
import json
import re

from conftest import score_form
from test_pages import FARMER, MANAGER, OFFICER, OTHER_MANAGER, client, core, create, doc_form, fixed_today  # noqa: F401

from ocop_dossier import criteria


def fill(client, dossier_id):
    for key in ("vietgap", "attp", "kiem_nghiem"):
        client.post(f"/dossiers/{dossier_id}/documents/{key}", headers=OFFICER, data=doc_form(number=f"S-{key}"))
    client.post(f"/dossiers/{dossier_id}/story", headers=OFFICER, data={"story": "Chè Tân Cương"})
    client.post(f"/dossiers/{dossier_id}/snapshot", headers=OFFICER)
    for part, code, points in (("A", "A1", "8"), ("C", "C2", "9"), ("B", "B1", "3")):
        client.post(f"/dossiers/{dossier_id}/score/part/{part}", headers=OFFICER,
                    data=score_form(part, **{code: points, f"note_{code}": f"ghi {code}"}))


def test_gaps_page(client, db, core):
    dossier_id = create(client)
    html = client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text
    for text in (criteria.DISCLAIMER, "Mẫu", "Mức cao", "Mức vừa", "Thiếu Giấy chứng nhận VietGAP", "Chưa có câu chuyện sản phẩm",
                 "Chưa chốt ảnh số liệu từ lõi", "Chưa chấm điểm: A1", "chưa đủ ngưỡng 50 điểm",
                 "In bản tóm tắt", "Tải CSV", "Tải JSON"):
        assert text in html, text
    assert 'target="_top"' in html and f"/apps/ocop-dossier/dossiers/{dossier_id}/export.csv" in html
    fill(client, dossier_id)
    after = client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text
    assert "Chưa có câu chuyện sản phẩm" not in after and "Thiếu Giấy chứng nhận VietGAP" not in after


def test_csv_export(client, db, core):
    dossier_id = create(client)
    fill(client, dossier_id)
    response = client.get(f"/dossiers/{dossier_id}/export.csv", headers=OFFICER)
    assert response.status_code == 200
    assert response.headers["content-disposition"] == f'attachment; filename="ho-so-ocop-{dossier_id}.csv"'
    assert response.content.startswith("﻿".encode())
    text = response.content.decode("utf-8-sig")
    lines = text.split("\r\n")
    assert lines[0] == "Phần,Mã,Tiêu chí,Điểm tối đa,Điểm tự chấm,Ghi chú,Minh chứng"
    assert "A,A1,Nguồn nguyên liệu tại địa phương,8,8,ghi A1,—" in lines
    assert any(l.startswith("C,C2,") and ",9,9,ghi C2,Đủ" in l for l in lines)
    assert "" in lines and any(l.startswith("vietgap,Giấy chứng nhận VietGAP") and "S-vietgap" in l for l in lines)
    assert len([l for l in lines if re.match(r"^[ABC],[ABC]\d,", l)]) == 17


def test_json_export(client, db, core):
    dossier_id = create(client)
    fill(client, dossier_id)
    response = client.get(f"/dossiers/{dossier_id}/export.json", headers=MANAGER)
    assert response.headers["content-disposition"] == f'attachment; filename="ho-so-ocop-{dossier_id}.json"'
    data = json.loads(response.content)
    assert data["total"] == 20 and data["star"] is None and data["criteria_version"] == "qd-26-2026"
    assert data["part_totals"] == {"A": 8, "B": 3, "C": 9}
    assert {s["code"]: s["points"] for s in data["scores"]} == {"A1": 8, "B1": 3, "C2": 9}
    assert len(data["documents"]) == 9 and data["snapshot"]["households"] == 12
    assert data["product_name"] == "Trà Móc Câu" and data["deadline"] == "2030-10-30"


def test_print_page(client, db, core):
    dossier_id = create(client)
    fill(client, dossier_id)
    html = client.get(f"/dossiers/{dossier_id}/print?theme=light", headers=OFFICER).text
    for text in (criteria.DISCLAIMER, "Mẫu", criteria.SAMPLE_NOTE, "HTX Tân Cương", "Trà Móc Câu", "30/10/2030",
                 "In ngày 01/06/2030", "Tổng điểm: 20/100", "Chưa đủ ngưỡng", "Người lập", "Chủ nhiệm HTX",
                 "S-vietgap", "12,50 ha", 'class="print-sheet"', "Phần C — Chất lượng sản phẩm: 9/35"):
        assert text in html, text
    # The web proxy's CSP is style-src 'self' and script-src 'none': inline styles and scripts would be dropped.
    assert "<style" not in html and "<script" not in html and "style=" not in html
    assert "Nguồn nguyên liệu tại địa phương" in html and "ghi A1" in html
    assert 'class="tabs"' not in html and "/apps/web" not in html
    assert f"/officer/apps/ocop-dossier/dossiers/{dossier_id}/gaps" in html
    assert client.get(f"/dossiers/{dossier_id}/print", headers=FARMER).status_code == 403
    assert client.get(f"/dossiers/{dossier_id}/print", headers=OTHER_MANAGER).status_code == 404


def test_print_without_a_snapshot(client, db, core):
    dossier_id = create(client)
    html = client.get(f"/dossiers/{dossier_id}/print", headers=MANAGER).text
    assert "Chưa chốt ảnh số liệu." in html and "HTX <strong>TC</strong>" in html


def test_table_cells_carry_their_column_label(client, db, core):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/snapshot", headers=OFFICER)
    for path in ("/", f"/dossiers/{dossier_id}/evidence", f"/dossiers/{dossier_id}/score", f"/dossiers/{dossier_id}/print"):
        html = client.get(path, headers=OFFICER).text
        for table in re.findall(r"<table.*?</table>", html, re.S):
            heads = re.findall(r'<th role="columnheader">(.*?)</th>', table)
            first_row = re.findall(r'<td role="cell"[^>]*data-label="(.*?)">', table)[:len(heads)]
            assert heads and [h.split(" (")[0] for h in first_row] == [h.split(" (")[0] for h in heads], (path, heads)
        assert "<td>" not in html


def test_pages_escape_html(client, db, core):
    evil = "<b>x</b>"
    dossier_id = create(client, name=evil)
    client.post(f"/dossiers/{dossier_id}/story", headers=OFFICER, data={"story": evil})
    client.post(f"/dossiers/{dossier_id}/documents/vietgap", headers=OFFICER, data=doc_form(number=evil, note=evil))
    client.post(f"/dossiers/{dossier_id}/score/part/A", headers=OFFICER, data=score_form("A", A1="8", note_A1=evil))
    for path in ("/", f"/dossiers/{dossier_id}/evidence", f"/dossiers/{dossier_id}/score", f"/dossiers/{dossier_id}/gaps",
                 f"/dossiers/{dossier_id}/print"):
        html = client.get(path, headers=OFFICER).text
        assert "<b>x</b>" not in html, path
    assert "&lt;b&gt;x&lt;/b&gt;" in client.get("/", headers=OFFICER).text


def test_csv_cells_that_look_like_formulas_are_neutralised(client, db, core):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/score/part/A", headers=OFFICER, data=score_form("A", A1="8", note_A1="=1+1"))
    assert "'=1+1" in client.get(f"/dossiers/{dossier_id}/export.csv", headers=OFFICER).content.decode("utf-8-sig")
