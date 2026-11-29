# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from datetime import date, timedelta
from decimal import Decimal

import pytest

from ocop_dossier import criteria, scoring
from ocop_dossier.core_client import CoreNumbers
from ocop_dossier.scoring import Context, Document

TODAY = date(2030, 6, 1)


def doc(key, has=True, expires=None):
    return Document(key, has_doc=has, expires_on=expires)


def ctx(docs=(), story="", numbers=None):
    return Context({d.doc_key: d for d in docs}, story, numbers, TODAY)


def numbers(**kw):
    return CoreNumbers(**{"households": 12, "parcels": 30, "area_ha": Decimal("5.00"), "lots": 10,
                          "lots_with_qr": 8, "lots_with_parcels": 8, **kw})


@pytest.mark.parametrize("total,expected", [(0, None), (49, None), (50, 3), (69, 3), (70, 4), (89, 4), (90, 5), (100, 5)])
def test_star(total, expected):
    assert scoring.star(total) == expected
    assert scoring.star_text(total) == ("Chưa đủ ngưỡng" if expected is None else f"{expected} sao")


def test_totals_count_unscored_as_zero():
    total, parts = scoring.totals({"A1": 8, "B1": 5, "C2": 9})
    assert (total, parts) == (22, {"A": 8, "B": 5, "C": 9})


@pytest.mark.parametrize("today,expected", [
    (date(2026, 11, 29), [date(2027, 4, 30), date(2027, 10, 30)]),
    (date(2026, 4, 30), [date(2026, 4, 30), date(2026, 10, 30)]),
    (date(2026, 5, 1), [date(2026, 10, 30), date(2027, 4, 30)]),
    (date(2026, 10, 31), [date(2027, 4, 30), date(2027, 10, 30)]),
])
def test_next_deadlines(today, expected):
    assert scoring.next_deadlines(today) == expected


def test_days_left_and_countdown():
    assert scoring.days_left(date(2030, 6, 11), TODAY) == 10
    assert scoring.countdown(date(2030, 6, 11), TODAY) == "còn 10 ngày"
    assert scoring.countdown(TODAY, TODAY) == "đến hạn hôm nay"
    assert scoring.countdown(date(2030, 5, 30), TODAY) == "quá hạn 2 ngày"


def test_document_states():
    soon = TODAY + timedelta(days=60)
    assert scoring.doc_status(doc("x", expires=soon), TODAY) == "Sắp hết hạn"
    assert scoring.doc_status(doc("x", expires=soon + timedelta(days=1)), TODAY) == "Còn hạn"
    assert scoring.doc_status(doc("x", expires=TODAY), TODAY) == "Sắp hết hạn"
    assert scoring.doc_status(doc("x", expires=TODAY - timedelta(days=1)), TODAY) == "Hết hạn"
    assert scoring.doc_status(doc("x"), TODAY) == "Còn hạn"
    assert scoring.doc_status(doc("x", has=False), TODAY) == "Chưa có"
    assert scoring.doc_status(None, TODAY) == "Chưa có"
    assert not scoring.is_valid(doc("x", has=False, expires=TODAY + timedelta(days=400)), TODAY)


def test_coverage_and_missing():
    docs = {d.key: doc(d.key) for d in criteria.DOCUMENTS if d.required}
    assert scoring.coverage(docs, "chuyện", TODAY) == (8, 8)
    docs["vietgap"] = doc("vietgap", expires=TODAY - timedelta(days=1))
    del docs["attp"]
    assert scoring.coverage(docs, "  ", TODAY) == (5, 8)
    assert scoring.missing_required(docs, TODAY) == 2


def test_evidence_status():
    c2 = criteria.BY_CODE["C2"]
    ok = {k: doc(k, expires=TODAY + timedelta(days=300)) for k in c2.docs}
    assert scoring.evidence_status(c2, ok, TODAY) == "Đủ"
    soon = {**ok, "attp": doc("attp", expires=TODAY + timedelta(days=10))}
    assert scoring.evidence_status(c2, soon, TODAY) == "Sắp hết hạn"
    assert scoring.evidence_status(c2, {**ok, "attp": doc("attp", has=False)}, TODAY) == "Thiếu minh chứng"
    assert scoring.evidence_status(c2, {**ok, "attp": doc("attp", expires=TODAY - timedelta(days=1))}, TODAY) \
        == "Thiếu minh chứng"
    assert scoring.evidence_status(c2, {}, TODAY) == "Thiếu minh chứng"
    assert scoring.evidence_status(criteria.BY_CODE["A4"], {}, TODAY) == "—"


def test_rule_a1():
    assert scoring.suggest("A1", ctx(numbers=numbers())) == (8, "12 hộ, 30 thửa")
    assert scoring.suggest("A1", ctx(numbers=numbers(households=9)))[0] == 4
    assert scoring.suggest("A1", ctx(numbers=numbers(households=0, parcels=0)))[0] == 0
    assert scoring.suggest("A1", ctx(numbers=CoreNumbers())) == (None, "Chưa đọc được số liệu từ lõi")
    assert scoring.suggest("A1", ctx())[0] is None


def test_rule_a2():
    contract = [doc("hop_dong_lien_ket")]
    assert scoring.suggest("A2", ctx(contract, numbers=numbers()))[0] == 6
    assert scoring.suggest("A2", ctx(contract, numbers=numbers(households=3)))[0] == 4
    assert scoring.suggest("A2", ctx(numbers=numbers()))[0] == 0
    assert scoring.suggest("A2", ctx(contract, numbers=CoreNumbers()))[0] is None
    expired = [doc("hop_dong_lien_ket", expires=TODAY - timedelta(days=1))]
    assert scoring.suggest("A2", ctx(expired, numbers=numbers()))[0] == 0


def test_document_rules():
    for code, key, points in (("A3", "dang_ky_htx", 6), ("B2", "anh_bao_bi", 4), ("B4", "hop_dong_tieu_thu", 3),
                              ("C3", "tu_cong_bo", 4), ("C5", "nhan_hieu", 4)):
        assert scoring.suggest(code, ctx([doc(key)]))[0] == points, code
        assert scoring.suggest(code, ctx([doc(key, has=False)]))[0] == 0, code
        assert scoring.suggest(code, ctx([doc(key, expires=TODAY - timedelta(days=1))]))[0] == 0, code


def test_rule_b1():
    assert scoring.suggest("B1", ctx(story="x" * 300))[0] == 3
    assert scoring.suggest("B1", ctx(story="x" * 299))[0] == 2
    assert scoring.suggest("B1", ctx(story="  "))[0] == 0


def test_rule_b3():
    assert scoring.suggest("B3", ctx(numbers=numbers(lots=10, lots_with_qr=8)))[0] == 5
    assert scoring.suggest("B3", ctx(numbers=numbers(lots=10, lots_with_qr=1)))[0] == 3
    assert scoring.suggest("B3", ctx(numbers=numbers(lots=10, lots_with_qr=0)))[0] == 0
    assert scoring.suggest("B3", ctx(numbers=numbers(lots=0, lots_with_qr=0)))[0] == 0
    assert scoring.suggest("B3", ctx(numbers=numbers(lots=None)))[0] is None
    assert scoring.suggest("B3", ctx(numbers=numbers(lots_with_qr=3)))[1] == "3/10 lô có mã QR"


def test_rule_c2():
    def count(n):
        return scoring.suggest("C2", ctx([doc(k) for k in ("vietgap", "attp", "kiem_nghiem")[:n]]))
    assert [count(n)[0] for n in range(4)] == [0, 3, 6, 9]
    assert count(3)[1] == "3/3 chứng nhận còn hạn"


def test_rule_c4():
    assert scoring.suggest("C4", ctx(numbers=numbers(lots=10, lots_with_parcels=8)))[0] == 6
    assert scoring.suggest("C4", ctx(numbers=numbers(lots=10, lots_with_parcels=5)))[0] == 4
    assert scoring.suggest("C4", ctx(numbers=numbers(lots=10, lots_with_parcels=1)))[0] == 2
    assert scoring.suggest("C4", ctx(numbers=numbers(lots=10, lots_with_parcels=0)))[0] == 0
    assert scoring.suggest("C4", ctx(numbers=numbers(lots=0, lots_with_parcels=0)))[0] == 0
    assert scoring.suggest("C4", ctx(numbers=numbers(lots_with_parcels=None)))[0] is None
    assert scoring.suggest("C4", ctx(numbers=numbers(lots_with_parcels=8)))[1] == "8/10 lô có thửa nguồn"


def test_rules_without_suggestion():
    for code in ("A4", "A5", "A6", "B5", "C6"):
        assert scoring.suggest(code, ctx())[0] is None
    assert scoring.suggest("C1", ctx()) == (None, "Cần phiếu thử nếm hoặc app tea-cupping (chưa cài)")


def test_every_suggestion_is_an_allowed_level():
    samples = [ctx([doc(d.key) for d in criteria.DOCUMENTS], "x" * 400, numbers()), ctx(), ctx(numbers=numbers(lots_with_qr=1,
               lots_with_parcels=5, households=5))]
    for sample in samples:
        for c in criteria.CRITERIA:
            points, reason = scoring.suggest(c.code, sample)
            assert reason and (points is None or points in c.levels), c.code


FULL = {c.code: c.max for c in criteria.CRITERIA}


def gaps(**kw):
    base = dict(docs={}, story="", has_snapshot=False, points={}, locked=False, deadline=TODAY + timedelta(days=200),
                today=TODAY)
    return scoring.gaps(**{**base, **kw})


def test_gaps_for_documents_and_story():
    complete = {d.key: doc(d.key, expires=TODAY + timedelta(days=300) if d.has_expiry else None) for d in criteria.DOCUMENTS}
    found = gaps(docs=complete, story="x", has_snapshot=True, points=FULL)
    assert found == []
    missing = {k: v for k, v in complete.items() if k != "attp"}
    assert ("cao", "Thiếu Giấy chứng nhận cơ sở đủ điều kiện ATTP") in gaps(docs=missing, story="x", has_snapshot=True,
                                                                            points=FULL)
    # An optional document that is missing is not a gap.
    assert not any("nhãn hiệu" in t for _, t in gaps(docs={k: v for k, v in complete.items() if k != "nhan_hieu"}))
    expired = {**complete, "vietgap": doc("vietgap", expires=date(2030, 5, 1))}
    assert ("cao", "Giấy chứng nhận VietGAP (TCVN 11892-1:2026) đã hết hạn từ 01/05/2030") in gaps(docs=expired)
    expiring = {**complete, "vietgap": doc("vietgap", expires=date(2030, 7, 15))}
    assert ("vừa", "Giấy chứng nhận VietGAP (TCVN 11892-1:2026) sắp hết hạn ngày 15/07/2030") in gaps(docs=expiring)
    assert ("cao", "Chưa có câu chuyện sản phẩm") in gaps()
    assert ("vừa", "Chưa chốt ảnh số liệu từ lõi") in gaps()
    assert ("vừa", "Chưa chốt ảnh số liệu từ lõi") not in gaps(has_snapshot=True)


def test_gaps_for_scores():
    found = gaps(points={"A1": 0, "A2": 8})
    assert any(s == "vừa" and t.startswith("Chưa chấm điểm: A3, A4") and "A1" not in t.split(": ")[1] for s, t in found)
    assert ("vừa", "Đang chấm 0 điểm: A1") in found
    low = gaps(points={"A1": 8, "B1": 2, "C2": 3})
    assert ("cao", "Tổng điểm 13/100, chưa đủ ngưỡng 50 điểm để nộp") in low
    assert ("cao", "Phần C đang mất 32 điểm (3/35)") in low
    assert ("cao", "Phần A đang mất 32 điểm (8/40)") in low
    assert not any("Phần B" in t for _, t in low)  # only the two parts that lose most
    enough = gaps(points={c.code: c.max for c in criteria.CRITERIA})
    assert not any("ngưỡng" in t for _, t in enough)


def test_gaps_for_the_deadline():
    near = gaps(deadline=TODAY + timedelta(days=45))
    assert ("cao", "Hạn nộp 16/07/2030 còn 45 ngày mà bảng điểm chưa chốt") in near
    assert not any("Hạn nộp" in t for _, t in gaps(deadline=TODAY + timedelta(days=46)))
    assert not any("Hạn nộp" in t for _, t in gaps(deadline=TODAY + timedelta(days=5), locked=True))
    assert any("đã quá hạn 2 ngày" in t for _, t in gaps(deadline=TODAY - timedelta(days=2)))
