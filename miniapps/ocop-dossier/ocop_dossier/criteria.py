# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Dữ liệu cố định của bộ tiêu chí OCOP mẫu (phiên bản qd-26-2026): giấy tờ minh chứng và tiêu chí A, B, C."""
from dataclasses import dataclass

VERSION = "qd-26-2026"
SAMPLE_NOTE = "Bộ tiêu chí con là mẫu, cần đối chiếu văn bản gốc QĐ 26/2026/QĐ-TTg trước khi nộp."
DISCLAIMER = ("Điểm và hạng sao trong ứng dụng này là bảng tự đánh giá nội bộ giúp HTX chuẩn bị minh chứng, "
              "không phải giấy chứng nhận hay kết quả thẩm định chính thức của Hội đồng đánh giá, "
              "phân hạng sản phẩm OCOP các cấp.")


@dataclass(frozen=True)
class DocType:
    key: str
    label: str
    required: bool
    has_expiry: bool


@dataclass(frozen=True)
class Criterion:
    code: str
    part: str
    title: str
    max: int
    levels: tuple[int, ...]
    docs: tuple[str, ...] = ()


DOCUMENTS = (
    DocType("vietgap", "Giấy chứng nhận VietGAP (TCVN 11892-1:2026)", True, True),
    DocType("attp", "Giấy chứng nhận cơ sở đủ điều kiện ATTP", True, True),
    DocType("kiem_nghiem", "Phiếu kết quả kiểm nghiệm mẫu trà", True, True),
    DocType("tu_cong_bo", "Bản tự công bố chất lượng sản phẩm", True, False),
    DocType("dang_ky_htx", "Giấy đăng ký HTX và Điều lệ", True, False),
    DocType("hop_dong_lien_ket", "Hợp đồng liên kết với hộ xã viên", True, False),
    DocType("anh_bao_bi", "Ảnh bao bì các mặt và nhãn phụ", True, False),
    DocType("nhan_hieu", "Giấy chứng nhận nhãn hiệu / SHTT", False, True),
    DocType("hop_dong_tieu_thu", "Hợp đồng tiêu thụ / phân phối", False, False),
)
DOC_BY_KEY = {d.key: d for d in DOCUMENTS}

PARTS = (
    ("A", "Phần A — Sản phẩm và sức mạnh cộng đồng", 40),
    ("B", "Phần B — Khả năng tiếp thị", 25),
    ("C", "Phần C — Chất lượng sản phẩm", 35),
)
PART_MAX = {code: top for code, _, top in PARTS}
PART_TITLE = {code: title for code, title, _ in PARTS}

CRITERIA = (
    Criterion("A1", "A", "Nguồn nguyên liệu tại địa phương", 8, (0, 2, 4, 6, 8)),
    Criterion("A2", "A", "Liên kết sản xuất với hộ xã viên", 8, (0, 2, 4, 6, 8), ("hop_dong_lien_ket",)),
    Criterion("A3", "A", "Tổ chức sản xuất có tư cách pháp nhân", 6, (0, 3, 6), ("dang_ky_htx",)),
    Criterion("A4", "A", "Tạo việc làm và thu nhập cho cộng đồng", 6, (0, 2, 4, 6)),
    Criterion("A5", "A", "Bảo vệ môi trường trong sơ chế, chế biến", 6, (0, 2, 4, 6)),
    Criterion("A6", "A", "Kế hoạch kinh doanh và quản lý tài chính", 6, (0, 2, 4, 6)),
    Criterion("B1", "B", "Câu chuyện sản phẩm", 5, (0, 2, 3, 5)),
    Criterion("B2", "B", "Bao bì, nhãn hàng hoá", 6, (0, 2, 4, 6), ("anh_bao_bi",)),
    Criterion("B3", "B", "Tem truy xuất, mã QR trên sản phẩm", 5, (0, 3, 5)),
    Criterion("B4", "B", "Kênh phân phối, hợp đồng tiêu thụ", 5, (0, 2, 3, 5), ("hop_dong_tieu_thu",)),
    Criterion("B5", "B", "Quảng bá và bán hàng trên kênh số", 4, (0, 2, 4)),
    Criterion("C1", "C", "Chỉ tiêu cảm quan (TCVN 3218)", 8, (0, 2, 4, 6, 8)),
    Criterion("C2", "C", "An toàn thực phẩm và chứng nhận", 9, (0, 3, 6, 9), ("vietgap", "attp", "kiem_nghiem")),
    Criterion("C3", "C", "Tự công bố chất lượng", 4, (0, 2, 4), ("tu_cong_bo",)),
    Criterion("C4", "C", "Truy xuất nguồn gốc lô hàng", 6, (0, 2, 4, 6)),
    Criterion("C5", "C", "Nhãn hiệu, sở hữu trí tuệ", 4, (0, 2, 4), ("nhan_hieu",)),
    Criterion("C6", "C", "Tiềm năng xuất khẩu", 4, (0, 2, 4)),
)
BY_CODE = {c.code: c for c in CRITERIA}

DOSSIER_TYPES = {"lan_dau": "Đánh giá lần đầu", "danh_gia_lai": "Đánh giá lại sau 36 tháng",
                 "nang_hang": "Nâng hạng sao"}


def in_part(part: str) -> list[Criterion]:
    return [c for c in CRITERIA if c.part == part]
