# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Quy tắc trạng thái màu và chỉ số cho ocop-dossier. Hàm thuần: nhận dữ liệu và ngày hôm nay, không đọc CSDL."""
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Iterable, NamedTuple

GREEN, YELLOW, RED, NONE = "green", "yellow", "red", "none"
LEVEL_LABEL = {GREEN: "Xanh", YELLOW: "Vàng", RED: "Đỏ", NONE: "—"}
RANK = {NONE: 0, GREEN: 1, YELLOW: 2, RED: 3}
CALIBRATION_WARN_DAYS = 30
MAINTENANCE_WARN_DAYS = 7
WINDOW_DAYS = 365


@dataclass(frozen=True)
class Light:
    level: str
    text: str

    @property
    def label(self) -> str:
        return LEVEL_LABEL[self.level]


class CalRec(NamedTuple):
    done_on: date
    next_due: date
    result: str  # dat | khong_dat


class CheckRec(NamedTuple):
    checked_on: date
    within: bool
    reference_g: int
    reading_g: int
    tolerance_g: int


def vn(day: date) -> str:
    return day.strftime("%d/%m/%Y")


def worse(a: Light, b: Light) -> Light:
    return b if RANK[b.level] > RANK[a.level] else a


def calibration_light(latest: CalRec | None, today: date) -> Light:
    if latest is None:
        return Light(RED, "Chưa có hiệu chuẩn")
    if latest.result == "khong_dat":
        return Light(RED, "Lần hiệu chuẩn gần nhất không đạt")
    left = (latest.next_due - today).days
    if left < 0:
        return Light(RED, f"Quá hạn {-left} ngày")
    if left <= CALIBRATION_WARN_DAYS:
        return Light(YELLOW, f"Còn {left} ngày (hạn {vn(latest.next_due)})")
    return Light(GREEN, f"Còn hạn đến {vn(latest.next_due)}")


def quick_check_light(latest: CheckRec | None, today: date, quick_check_days: int) -> Light:
    if latest is None or (today - latest.checked_on).days >= quick_check_days:
        return Light(YELLOW, "Chưa kiểm tra nhanh")
    if not latest.within:
        return Light(RED, f"Lệch {abs(latest.reading_g - latest.reference_g)} g (cho phép {latest.tolerance_g} g)")
    return Light(GREEN, f"Kiểm tra nhanh ngày {vn(latest.checked_on)} đạt")


def scale_light(cal: CalRec | None, check: CheckRec | None, today: date, quick_check_days: int) -> Light:
    """The worse of the calibration light and the quick-check light."""
    return worse(calibration_light(cal, today), quick_check_light(check, today, quick_check_days))


def maintenance_due(last_done: date | None, every_days: int | None) -> date | None:
    return last_done + timedelta(days=every_days) if last_done and every_days else None


def maintenance_light(last_done: date | None, every_days: int | None, today: date) -> Light:
    if not every_days:
        return Light(NONE, "—")
    due = maintenance_due(last_done, every_days)
    if due is None:
        return Light(YELLOW, "Chưa ghi lần bảo dưỡng nào")
    left = (due - today).days
    if left < 0:
        return Light(RED, f"Quá hạn {-left} ngày")
    if left <= MAINTENANCE_WARN_DAYS:
        return Light(YELLOW, f"Đến kỳ trong tuần (hạn {vn(due)})")
    return Light(GREEN, f"Còn hạn đến {vn(due)}")


def hygiene_today(logs: Iterable[tuple[str, int]]) -> Light:
    """`logs` are today's current entries as (phase, items not ok and not yet remediated)."""
    logs = list(logs)
    if not any(phase == "dau_ca" for phase, _ in logs):
        return Light(YELLOW, "Chưa thực hiện")
    if any(open_items for _, open_items in logs):
        return Light(RED, "Có mục không đạt cần khắc phục")
    return Light(GREEN, "Đạt")


def ocop_metrics(entries: Iterable[tuple[date, str, int]], lot_days: set[date] | None,
                 scale_levels: Iterable[str]) -> dict:
    """entries: current hygiene logs of the last 365 days as (work_date, phase, items not ok and not remediated).
    lot_days: Vietnamese days with a new lot, or None when the core could not be read. scale_levels: the calibration
    light level of every scale in use."""
    by_day: dict[date, list[tuple[str, int]]] = {}
    for day, phase, open_items in entries:
        by_day.setdefault(day, []).append((phase, open_items))
    production = set(by_day) | (lot_days or set())
    full = {day for day, logs in by_day.items()
            if {"dau_ca", "cuoi_ca"} <= {phase for phase, _ in logs} and not any(open_items for _, open_items in logs)}
    levels = list(scale_levels)
    in_date = sum(1 for level in levels if level in (GREEN, YELLOW))
    return {"window_days": WINDOW_DAYS, "production_days": len(production), "full_days": len(full & production),
            "hygiene_ratio": round(len(full & production) / len(production), 4) if production else None,
            "scales_active": len(levels), "scales_in_date": in_date,
            "scales_in_date_ratio": round(in_date / len(levels), 4) if levels else None,
            "lots_source": "core" if lot_days is not None else "unavailable"}
