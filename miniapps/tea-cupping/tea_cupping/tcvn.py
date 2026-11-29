# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Quy tắc chấm điểm cảm quan chè theo định hướng TCVN 3218: hệ số, tổng điểm, xếp loại, bảng hội đồng, thẻ mô tả.

Thuần Python, chỉ dùng Decimal. Điểm thô được lưu dạng nửa điểm nguyên (2..10 là 1,0..5,0); tổng điểm giữ nguyên
giá trị đúng khi tính và chỉ làm tròn half-up một chữ số thập phân khi hiển thị hoặc xếp loại.
"""
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Mapping, Sequence

from tea_cupping.appkit import number

MAU_NOTE = ("Thang phân loại và hệ số theo định hướng sản phẩm, cần đối chiếu văn bản TCVN 3218 hiện hành "
            "trước khi dùng cho hồ sơ chính thức.")
WARNING_NOTE = ("Ứng dụng chỉ cảnh báo. Việc giữ, phân loại lại hay huỷ lô do trưởng HTX quyết định "
                "trong hệ thống lõi.")
DISCUSS_SPREAD = Decimal("1.0")  # a spread above this needs a talk before the session is locked
MAX_TAGS = 12
DROP_PREVIOUS = 3
DROP_LIMIT = Decimal("1.0")
TOTAL_MAX = Decimal("20.0")


@dataclass(frozen=True)
class Criterion:
    key: str
    label: str
    k: Decimal
    tags: tuple[tuple[str, str], ...]  # (key, label)
    levels: tuple[str, str, str, str, str]  # what 1..5 points mean (index 0 is 1 điểm); a sample, see MAU_NOTE

    @property
    def max_weighted(self) -> Decimal:
        return Decimal(5) * self.k


CRITERIA: tuple[Criterion, ...] = (
    Criterion("appearance", "Ngoại hình", Decimal("1.0"), (
        ("xoan_chat", "Cánh xoăn chặt"), ("deu_canh", "Đều cánh"), ("moc_trang", "Có mốc trắng nhẹ"),
        ("nhieu_cang", "Nhiều cẫng"), ("vun", "Nhiều vụn")), (
        "Rời rạc, lẫn tạp chất hoặc có dấu hiệu mốc", "Xoăn lỏng, không đều, nhiều cẫng vụn",
        "Xoăn vừa, chưa đều, có cẫng và vụn", "Xoăn tương đối chặt, khá đều, ít cẫng",
        "Cánh xoăn chặt, đều, màu đặc trưng, có tuyết, không lẫn tạp")),
    Criterion("liquor", "Màu nước", Decimal("0.6"), (
        ("xanh_anh_vang", "Xanh ánh vàng"), ("trong_sang", "Trong sáng"), ("sanh_mat", "Sánh mật"),
        ("hoi_duc", "Hơi đục"), ("nga_do", "Ngả đỏ")), (
        "Đỏ sẫm, đục, có cặn", "Vàng đậm hoặc hơi đục", "Vàng, hơi kém sáng", "Vàng xanh, trong sáng",
        "Xanh vàng sáng, trong, sánh")),
    Criterion("aroma", "Mùi", Decimal("1.2"), (
        ("com_non", "Hương cốm non"), ("hoa_buoi", "Hương hoa bưởi"), ("hoa_nhai", "Hương hoa nhài"),
        ("thom_thanh", "Thơm thanh"), ("am_khoi", "Ám khói"), ("hoi_nong", "Hơi nồng")), (
        "Mùi lạ rõ (ôi, mốc, khét)", "Thơm yếu, thoáng mùi lạ (khói, nồng)", "Thơm vừa, kém bền",
        "Thơm rõ, dễ chịu", "Thơm mạnh, đặc trưng, bền (cốm non, hoa)")),
    Criterion("taste", "Vị", Decimal("1.2"), (
        ("chat_diu", "Chát dịu"), ("tien_chat_hau_ngot", "Tiền chát hậu ngọt"), ("ngot_sau", "Ngọt sâu"),
        ("dam_day", "Vị đậm dày"), ("chat_gat", "Chát gắt"), ("lo", "Vị lợ")), (
        "Vị lạ rõ (lợ, đắng gắt, ôi)", "Chát gắt hoặc nhạt, hậu kém", "Chát vừa, hậu ngắn",
        "Chát dịu, có hậu ngọt", "Chát dịu, đậm, hậu ngọt sâu")),
)
KEYS = tuple(c.key for c in CRITERIA)
BY_KEY = {c.key: c for c in CRITERIA}
TAG_LABELS = {key: label for c in CRITERIA for key, label in c.tags}
TAG_CRITERION = {key: c.key for c in CRITERIA for key, _ in c.tags}

HALF_VALUES = tuple(range(2, 11))  # stored values
RAW_VALUES = tuple(Decimal(h) / 2 for h in HALF_VALUES)  # 1.0 .. 5.0

CHECK_TYPES = {"dau_me": "Kiểm tra đầu mẻ sao", "truoc_dong_tui": "Kiểm tra trước đóng túi xuất lô",
               "dinh_ky": "Kiểm tra định kỳ lưu kho"}


@dataclass(frozen=True)
class Grade:
    key: str
    label: str
    note: str
    minimum: Decimal
    warn: bool  # Kém, Hỏng: red box


GRADES = (
    Grade("tot", "Tốt", "Đạt ngưỡng hàng biếu cao cấp, chào mẫu siêu thị và xuất khẩu", Decimal("18.2"), False),
    Grade("kha", "Khá", "Hàng thương phẩm chủ lực", Decimal("15.2"), False),
    Grade("dat", "Đạt", "Tiêu chuẩn thương mại phổ thông", Decimal("11.3"), False),
    Grade("kem", "Kém", "Nên giữ lại phân loại lại, không đóng túi cao cấp", Decimal("7.3"), True),
    Grade("hong", "Hỏng", "Khuyến cáo không xuất bán thành phẩm", Decimal("0"), True),
)
GRADE_BY_KEY = {g.key: g for g in GRADES}
PASSING = ("tot", "kha", "dat")  # "Đạt yêu cầu" for a farmer


def half_up(value: Decimal, digits: int = 1) -> Decimal:
    return Decimal(value).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)


def raw(half: int) -> Decimal:
    """A stored half-point integer as the score it stands for: 7 -> 3.5."""
    return Decimal(half) / 2


def remark_level(score: Decimal) -> int:
    """A raw 1,0..5,0 score rounded half-up to the whole point it is closest to, kept within 1..5."""
    return min(5, max(1, int(Decimal(score).quantize(Decimal(1), rounding=ROUND_HALF_UP))))


def remark(key: str, score: Decimal) -> str:
    """The level text of the criterion for a card's score or a panel mean."""
    return BY_KEY[key].levels[remark_level(score) - 1]


def weighted(key: str, score: Decimal) -> Decimal:
    return Decimal(score) * BY_KEY[key].k


def total(scores: Mapping[str, Decimal]) -> Decimal:
    """D: the exact weighted sum of one score (or one mean) per criterion."""
    return sum((weighted(key, scores[key]) for key in KEYS), Decimal(0))


def grade(d: Decimal) -> Grade:
    shown = half_up(d)
    return next(g for g in GRADES if shown >= g.minimum)


def parse_score(text: str) -> int | None:
    """The half-point integer a score button posts ("7" stands for 3,5), or None when it is not one of the nine."""
    text = text.strip()
    if not (text.isascii() and text.isdigit() and len(text) <= 2):
        return None
    return int(text) if int(text) in HALF_VALUES else None


def score_text(half: int) -> str:
    return number(raw(half), 1)


def valid_tags(keys: Sequence[str]) -> bool:
    return len(set(keys)) <= MAX_TAGS and all(k in TAG_LABELS for k in keys)


@dataclass(frozen=True)
class Panel:
    count: int
    means: dict[str, Decimal]
    spreads: dict[str, Decimal]
    flags: tuple[str, ...]  # criteria that need a discussion (spread above 1,0)
    total: Decimal
    grade: Grade

    @property
    def shown(self) -> Decimal:
        return half_up(self.total)

    @property
    def weighted_means(self) -> dict[str, Decimal]:
        return {key: weighted(key, self.means[key]) for key in KEYS}


def panel(cards: Sequence[Mapping[str, int]]) -> Panel | None:
    """Mean, spread and flag per criterion over the cards' half-point scores; None without a card."""
    if not cards:
        return None
    means, spreads = {}, {}
    for key in KEYS:
        scores = [raw(card[key]) for card in cards]
        means[key] = sum(scores, Decimal(0)) / len(scores)
        spreads[key] = max(scores) - min(scores)
    d = total(means)
    return Panel(len(cards), means, spreads, tuple(k for k in KEYS if spreads[k] > DISCUSS_SPREAD), d, grade(d))


def tag_summary(tag_lists: Sequence[Sequence[str]]) -> list[tuple[Criterion, list[tuple[str, int]]]]:
    """The union of the judges' tags by criterion, the most chosen first (ties keep the fixed order)."""
    out = []
    for c in CRITERIA:
        counts = [(label, sum(1 for tags in tag_lists if key in tags)) for key, label in c.tags]
        chosen = sorted((item for item in counts if item[1] > 0), key=lambda item: -item[1])  # sort is stable
        if chosen:
            out.append((c, chosen))
    return out


def drop_alert(current: Mapping[str, Decimal], previous: Sequence[Mapping[str, Decimal]]) -> str | None:
    """A fixed rule, not AI: Mùi or Vị at least 1,0 below the average of exactly three earlier sessions of the product."""
    if len(previous) != DROP_PREVIOUS:
        return None
    parts = []
    for key in ("aroma", "taste"):
        average = sum((p[key] for p in previous), Decimal(0)) / DROP_PREVIOUS
        drop = average - current[key]
        if drop >= DROP_LIMIT:
            parts.append(f"Điểm {BY_KEY[key].label} thấp hơn trung bình {DROP_PREVIOUS} phiên trước {number(drop, 1)} điểm.")
    if not parts:
        return None
    return " ".join(parts) + " Nên kiểm tra lại nhiệt độ sao sấy hoặc độ ẩm bảo quản."


STATUS = {"cho": "Chờ chấm", "dang": "Đang chấm", "chot": "Đã chốt"}


def status(cards: int, locked: bool) -> str:
    if locked:
        return "chot"
    return "dang" if cards else "cho"


def flavor_template(tag_lists: Sequence[Sequence[str]]) -> str:
    """The plain flavour text made from the judges' tags, used when the model does not answer or is refused."""
    parts = [f"{c.label}: {', '.join(label[0].lower() + label[1:] for label, _ in items)}."
             for c, items in tag_summary(tag_lists)]
    return " ".join(parts) if parts else "Chưa có thẻ mô tả cảm quan."
