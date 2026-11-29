# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Dữ liệu cố định của sổ: bảng kiểm vệ sinh v1 và các nhãn tiếng Việt."""
from datetime import date, timedelta

CHECKLIST_VERSION = "v1"
ITEMS = (
    ("san_khu_heo", "Sàn, tường, khu héo chè sạch, khô, không đọng nước; chè tươi và chè khô để tách riêng."),
    ("dung_cu_may", "Máng sao, thùng vò, sọt, bao bì đựng chè đã vệ sinh trước và sau ca."),
    ("ban_can", "Bề mặt bàn cân thu mua sạch, cân đặt trên nền phẳng, vững."),
    ("con_trung", "Không có dấu hiệu côn trùng, chuột, vật nuôi trong khu chế biến và kho chè."),
    ("bao_ho_hoa_chat", "Công nhân đủ bao tay, tạp dề, khẩu trang; hoá chất, nhiên liệu để khu riêng."),
)
ITEM_SHORT = {"san_khu_heo": "Sàn, khu héo", "dung_cu_may": "Dụng cụ, máy", "ban_can": "Bàn cân", "con_trung": "Côn trùng",
              "bao_ho_hoa_chat": "Bảo hộ, hoá chất"}
ITEM_KEYS = tuple(key for key, _ in ITEMS)
ITEM_LABEL = dict(ITEMS)

SHIFTS = (("sang", "Ca sáng"), ("chieu", "Ca chiều"), ("toi", "Ca tối"))
PHASES = (("dau_ca", "Đầu ca"), ("cuoi_ca", "Cuối ca"))
RESULTS = (("dat", "Đạt"), ("khong_dat", "Không đạt"), ("khong_ap_dung", "Không áp dụng"))
KINDS = (("can_thu_mua", "Cân thu mua búp tươi"), ("can_dong_goi", "Cân đóng gói"), ("may_sao", "Máy sao"),
         ("may_vo", "Máy vò"), ("may_say", "Máy sấy"), ("may_dong_tui", "Máy đóng túi"), ("khac", "Khác"))
SCALE_KINDS = ("can_thu_mua", "can_dong_goi")
MACHINE_KINDS = ("may_sao", "may_vo", "may_say", "may_dong_tui")
SCALE_TYPES = (("co", "Cân cơ"), ("dien_tu", "Cân điện tử"))
METHODS = (("kiem_dinh_ngoai", "Kiểm định bởi đơn vị bên ngoài"), ("noi_bo", "Kiểm tra nội bộ bằng quả cân chuẩn"))
CAL_RESULTS = (("dat", "Đạt"), ("khong_dat", "Không đạt"))
MAINTENANCE_KINDS = (("ve_sinh_sau", "Vệ sinh sâu"), ("bao_duong", "Bảo dưỡng định kỳ"), ("sua_chua", "Sửa chữa"))
MAINTENANCE_BOXES = (("cleaned", "Đã vệ sinh lồng sao, khoang máy"), ("belts_bearings_ok", "Bạc đạn, dây curoa ổn"),
                     ("guards_ok", "Che chắn ổ trục, không rơi tạp chất vào chè"),
                     ("food_grade_lube", "Dùng dầu mỡ bôi trơn loại dùng cho thực phẩm"))
FOLLOWUP_KINDS = (("hieu_chuan", "Hiệu chuẩn cân"), ("bao_duong", "Bảo dưỡng máy"), ("ve_sinh", "Vệ sinh xưởng"))
QUICK_CHECK_CHOICES = ((1, "Hằng ngày"), (7, "Hằng tuần"))
DEFAULT_AREAS = ("Khu tiếp nhận và cân búp tươi", "Sân, máng làm héo", "Khu sao, vò, sấy", "Kho bảo quản thành phẩm",
                 "Khu đóng gói, dán tem", "Khu chứa vật tư, bao bì (tách hoá chất)")

# `bao_duong` is both a follow-up kind and a maintenance kind: the later group wins, so it reads "Bảo dưỡng định kỳ".
LABELS = {key: label for group in (SHIFTS, PHASES, RESULTS, KINDS, SCALE_TYPES, METHODS, FOLLOWUP_KINDS,
                                   MAINTENANCE_KINDS) for key, label in group}
BACKDAYS = 2  # a ledger entry may be written for today, yesterday or the day before


def label(key: str) -> str:
    return LABELS.get(key, key)


def allowed_days(today: date) -> list[date]:
    return [today - timedelta(days=n) for n in range(BACKDAYS + 1)]
