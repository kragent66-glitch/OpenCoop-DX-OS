# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Hàm thuần: gợi ý điểm, tổng điểm, hạng sao, hạn nộp, trạng thái minh chứng và lỗ hổng hồ sơ."""
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Mapping

from ocop_dossier import criteria

EXPIRY_WINDOW_DAYS = 60
DEADLINE_WINDOW_DAYS = 45
STAR_MIN = 50
UNAVAILABLE = "Chưa đọc được số liệu từ lõi"
EVIDENCE_OK, EVIDENCE_SOON, EVIDENCE_MISSING, EVIDENCE_NONE = "Đủ", "Sắp hết hạn", "Thiếu minh chứng", "—"


@dataclass(frozen=True)
class Document:
    doc_key: str
    has_doc: bool = False
    number: str = ""
    issued_on: date | None = None
    expires_on: date | None = None
    note: str = ""


def vn(day: date) -> str:
    return day.strftime("%d/%m/%Y")


# ---------- Documents ----------

def is_expired(doc: Document | None, today: date) -> bool:
    return bool(doc and doc.has_doc and doc.expires_on is not None and doc.expires_on < today)


def is_valid(doc: Document | None, today: date) -> bool:
    return bool(doc and doc.has_doc and (doc.expires_on is None or doc.expires_on >= today))


def is_expiring(doc: Document | None, today: date) -> bool:
    return is_valid(doc, today) and doc.expires_on is not None and doc.expires_on <= today + timedelta(days=EXPIRY_WINDOW_DAYS)


def doc_status(doc: Document | None, today: date) -> str:
    """Còn hạn / Sắp hết hạn / Hết hạn / Chưa có."""
    if is_expired(doc, today):
        return "Hết hạn"
    if is_expiring(doc, today):
        return "Sắp hết hạn"
    return "Còn hạn" if is_valid(doc, today) else "Chưa có"


def evidence_status(criterion: criteria.Criterion, docs: Mapping[str, Document], today: date) -> str:
    if not criterion.docs:
        return EVIDENCE_NONE
    linked = [docs.get(key) for key in criterion.docs]
    if not all(is_valid(d, today) for d in linked):
        return EVIDENCE_MISSING
    return EVIDENCE_SOON if any(is_expiring(d, today) for d in linked) else EVIDENCE_OK


def coverage(docs: Mapping[str, Document], story: str, today: date) -> tuple[int, int]:
    required = [d for d in criteria.DOCUMENTS if d.required]
    done = sum(1 for d in required if is_valid(docs.get(d.key), today)) + (1 if story.strip() else 0)
    return done, len(required) + 1


def missing_required(docs: Mapping[str, Document], today: date) -> int:
    return sum(1 for d in criteria.DOCUMENTS if d.required and not is_valid(docs.get(d.key), today))


# ---------- Suggestions ----------

def _plural_docs(count: int, total: int) -> str:
    return f"{count}/{total} chứng nhận còn hạn"


def _doc_rule(key: str, points: int, label: str):
    def rule(ctx):
        valid = is_valid(ctx.docs.get(key), ctx.today)
        return (points if valid else 0), (f"{label} còn hạn" if valid else f"Chưa có {label} còn hạn")
    return rule


def _a1(ctx):
    n = ctx.numbers
    if n is None or n.households is None or n.parcels is None:
        return None, UNAVAILABLE
    reason = f"{n.households} hộ, {n.parcels} thửa"
    if n.households >= 10 and n.parcels >= 10:
        return 8, reason
    return (4 if n.households >= 1 and n.parcels >= 1 else 0), reason


def _a2(ctx):
    if not is_valid(ctx.docs.get("hop_dong_lien_ket"), ctx.today):
        return 0, "Chưa có hợp đồng liên kết còn hạn"
    n = ctx.numbers
    if n is None or n.households is None:
        return None, UNAVAILABLE
    return (6 if n.households >= 10 else 4), f"Có hợp đồng liên kết, {n.households} hộ"


def _b1(ctx):
    size = len(ctx.story.strip())
    return (3 if size >= 300 else 2 if size >= 1 else 0), f"Câu chuyện dài {size} ký tự"


def _b3(ctx):
    n = ctx.numbers
    if n is None or n.lots is None or n.lots_with_qr is None:
        return None, UNAVAILABLE
    reason = f"{n.lots_with_qr}/{n.lots} lô có mã QR"
    if n.lots > 0 and n.lots_with_qr / n.lots >= 0.8:
        return 5, reason
    return (3 if n.lots_with_qr >= 1 else 0), reason


def _c1(ctx):
    return None, "Cần phiếu thử nếm hoặc app tea-cupping (chưa cài)"


def _c2(ctx):
    count = sum(1 for key in ("vietgap", "attp", "kiem_nghiem") if is_valid(ctx.docs.get(key), ctx.today))
    return {3: 9, 2: 6, 1: 3, 0: 0}[count], _plural_docs(count, 3)


def _c4(ctx):
    n = ctx.numbers
    if n is None or n.lots is None or n.lots_with_parcels is None:
        return None, UNAVAILABLE
    reason = f"{n.lots_with_parcels}/{n.lots} lô có thửa nguồn"
    ratio = n.lots_with_parcels / n.lots if n.lots else 0
    return (6 if ratio >= 0.8 else 4 if ratio >= 0.5 else 2 if n.lots_with_parcels > 0 else 0), reason


def _manual(ctx):
    return None, "Chưa có dữ liệu tự động, HTX tự đánh giá"


RULES = {
    "A1": _a1, "A2": _a2, "A3": _doc_rule("dang_ky_htx", 6, "giấy đăng ký HTX"), "A4": _manual, "A5": _manual,
    "A6": _manual, "B1": _b1, "B2": _doc_rule("anh_bao_bi", 4, "ảnh bao bì"), "B3": _b3,
    "B4": _doc_rule("hop_dong_tieu_thu", 3, "hợp đồng tiêu thụ"), "B5": _manual, "C1": _c1, "C2": _c2,
    "C3": _doc_rule("tu_cong_bo", 4, "bản tự công bố"), "C4": _c4, "C5": _doc_rule("nhan_hieu", 4, "nhãn hiệu"),
    "C6": _manual,
}


@dataclass(frozen=True)
class Context:
    docs: Mapping[str, Document]
    story: str
    numbers: object | None  # core_client.CoreNumbers (live or from the snapshot)
    today: date


def suggest(code: str, ctx: Context) -> tuple[int | None, str]:
    """(điểm gợi ý hoặc None, lý do bằng tiếng Việt)."""
    return RULES[code](ctx)


# ---------- Totals and stars ----------

def totals(points: Mapping[str, int]) -> tuple[int, dict[str, int]]:
    """Tổng điểm và điểm từng phần; tiêu chí chưa chấm tính 0."""
    parts = {code: sum(points.get(c.code, 0) for c in criteria.in_part(code)) for code, _, _ in criteria.PARTS}
    return sum(parts.values()), parts


def star(total: int) -> int | None:
    if total < STAR_MIN:
        return None
    return 3 if total < 70 else 4 if total < 90 else 5


def star_text(total: int) -> str:
    stars = star(total)
    return "Chưa đủ ngưỡng" if stars is None else f"{stars} sao"


# ---------- Deadlines ----------

def next_deadlines(today: date) -> list[date]:
    found = []
    for year in (today.year, today.year + 1):
        for month, day in ((4, 30), (10, 30)):
            if date(year, month, day) >= today:
                found.append(date(year, month, day))
    return found[:2]


def days_left(deadline: date, today: date) -> int:
    return (deadline - today).days


def countdown(deadline: date, today: date) -> str:
    n = days_left(deadline, today)
    return f"còn {n} ngày" if n > 0 else "đến hạn hôm nay" if n == 0 else f"quá hạn {-n} ngày"


# ---------- Gaps ----------

def gaps(*, docs: Mapping[str, Document], story: str, has_snapshot: bool, points: Mapping[str, int], locked: bool,
         deadline: date, today: date, scanned: set[str] | None = None) -> list[tuple[str, str]]:
    """`scanned`: the document keys with at least one scan; None skips the scan check."""
    out: list[tuple[str, str]] = []
    for doc_type in criteria.DOCUMENTS:
        doc = docs.get(doc_type.key)
        if is_expired(doc, today):
            out.append(("cao", f"{doc_type.label} đã hết hạn từ {vn(doc.expires_on)}"))
        elif doc_type.required and not (doc and doc.has_doc):
            out.append(("cao", f"Thiếu {doc_type.label}"))
        elif is_expiring(doc, today):
            out.append(("vừa", f"{doc_type.label} sắp hết hạn ngày {vn(doc.expires_on)}"))
        if scanned is not None and doc and doc.has_doc and doc_type.key not in scanned:
            out.append(("vừa", f"{doc_type.label}: đã đánh dấu có nhưng chưa tải bản scan"))
    if not story.strip():
        out.append(("cao", "Chưa có câu chuyện sản phẩm"))
    if not has_snapshot:
        out.append(("vừa", "Chưa chốt ảnh số liệu từ lõi"))
    unscored = [c.code for c in criteria.CRITERIA if c.code not in points]
    if unscored:
        out.append(("vừa", "Chưa chấm điểm: " + ", ".join(unscored)))
    zero = [c.code for c in criteria.CRITERIA if points.get(c.code) == 0]
    if zero:
        out.append(("vừa", "Đang chấm 0 điểm: " + ", ".join(zero)))
    total, parts = totals(points)
    if total < STAR_MIN:
        out.append(("cao", f"Tổng điểm {total}/100, chưa đủ ngưỡng {STAR_MIN} điểm để nộp"))
        lost = sorted(((criteria.PART_MAX[p] - parts[p], p) for p in parts), reverse=True)
        for missing, part in lost[:2]:
            out.append(("cao", f"Phần {part} đang mất {missing} điểm ({parts[part]}/{criteria.PART_MAX[part]})"))
    left = days_left(deadline, today)
    if left <= DEADLINE_WINDOW_DAYS and not locked:
        when = f"còn {left} ngày" if left >= 0 else f"đã quá hạn {-left} ngày"
        out.append(("cao", f"Hạn nộp {vn(deadline)} {when} mà bảng điểm chưa chốt"))
    return out
