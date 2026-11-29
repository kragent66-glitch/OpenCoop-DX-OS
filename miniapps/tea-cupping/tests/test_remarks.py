# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The scale guide on the card and the remark each score gets, on every page that shows a score."""
import re
from datetime import date

from conftest import add_card, add_session
from test_pages import FARMER, MANAGER, OFFICER, SCORES, card_form, client, core  # noqa: F401  (fixtures)
from test_public import published

from tea_cupping import tcvn

# SCORES are 4,0 3,5 4,5 5,0 and published() below uses 5,0 5,0 5,0 4,0.
SAVED = ("Xoăn tương đối chặt, khá đều, ít cẫng", "Vàng xanh, trong sáng", "Thơm mạnh, đặc trưng, bền", "Chát dịu, đậm, hậu ngọt sâu")
PUBLISHED = ("Cánh xoăn chặt, đều, màu đặc trưng", "Xanh vàng sáng, trong, sánh", "Thơm mạnh, đặc trưng, bền", "Chát dịu, có hậu ngọt")


def test_card_page_has_a_closed_scale_guide_per_criterion_and_the_sample_note(client, db, core):
    sid = add_session(db)
    html = client.get(f"/sessions/{sid}", headers=OFFICER).text
    assert html.count('<details class="scale-guide">') == 4 and "<details open" not in html
    for c in tcvn.CRITERIA:
        assert f"Thang điểm {c.label}</summary>" in html
        for n, text in enumerate(c.levels, start=1):
            assert f"<strong>{n}</strong> — {text}" in html
    assert "Nhận xét:" not in html  # nothing saved yet
    assert "Mẫu" in html and "cần đối chiếu văn bản TCVN 3218" in html


def test_saved_card_shows_its_remarks_on_the_card_and_the_session_list(client, db, core):
    sid = add_session(db)
    assert client.post(f"/sessions/{sid}/card", headers=OFFICER, data=card_form()).status_code == 303
    html = client.get(f"/sessions/{sid}", headers=OFFICER).text
    for text in SAVED:
        assert f"Nhận xét: {text}" in html  # under the score buttons
        assert f'<span class="note-small">{text}' in html  # in the list of cards
    assert ">4 · <" in html and ">4,5 · <" in html and ">5 · <" in html


def test_panel_and_sheet_have_a_remark_column(client, db, core):
    sid, _ = published(db, client, scores=(10, 10, 10, 8))
    panel = client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    assert "Nhận xét</th>" in panel and "Cần thảo luận</th>" in panel and ">Ghi chú<" not in panel
    sheet = client.get(f"/sessions/{sid}/sheet", headers=MANAGER).text
    assert "Nhận xét</th>" in sheet
    printed = client.get(f"/sessions/{sid}/print", headers=OFFICER).text
    public = client.get("/public/TC/phieu/" + re.search(r"/phieu/(\w+)", sheet).group(1)).text
    for html in (panel, sheet, printed, public):
        for text in PUBLISHED:
            assert text in html
    for html in (printed, public):
        assert "Nhận xét</th>" in html and "<style" not in html and "<script" not in html
        assert not re.search(r"<[^>]+\sstyle=", html)


def test_a_mean_between_two_points_rounds_half_up(client, db, core):
    sid = add_session(db)
    add_card(db, sid, sub="a", scores=(6, 6, 6, 6))  # 3,0
    add_card(db, sid, sub="b", scores=(8, 8, 8, 8))  # 4,0 -> mean 3,5 -> 4 điểm
    html = client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    body = html.split("<tbody")[1].split("</tbody>")[0]
    assert tcvn.BY_KEY["aroma"].levels[3] in body and tcvn.BY_KEY["aroma"].levels[2] not in body


def test_farmer_never_sees_remarks(client, db, core):
    """The spec keeps a farmer to "Đạt yêu cầu" / "Chưa đạt": a per-criterion remark would show the score level."""
    sid, _ = published(db, client, scores=(10, 10, 10, 8), lot_id="lot-1")
    client.post(f"/sessions/{sid}/share", headers=MANAGER, data={"share": "1"})
    html = client.get("/mine", headers=FARMER).text
    assert "Đạt yêu cầu" in html
    assert not any(text in html for text in PUBLISHED) and "Ngoại hình:" not in html
