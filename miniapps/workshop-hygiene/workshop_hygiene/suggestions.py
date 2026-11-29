# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Chọn gợi ý "Giao việc" cho agent. Hàm thuần: nhận trạng thái thiết bị và việc đang mở, trả danh sách gợi ý."""
from dataclasses import dataclass
from datetime import date

from workshop_hygiene.status import CalRec, maintenance_due, vn

MAX_SUGGESTIONS = 10
CAL_FAR_DAYS, CAL_NEAR_DAYS, MAINTENANCE_NEAR_DAYS = 15, 3, 3


@dataclass(frozen=True)
class ScaleFacts:
    id: str
    code: str
    name: str
    latest: CalRec | None


@dataclass(frozen=True)
class MachineFacts:
    id: str
    code: str
    name: str
    maintenance_days: int
    last_done: date | None


@dataclass(frozen=True)
class Production:
    lots: int
    tickets: int
    batches: int


def _item(rank: int, sort_due: date, kind: str, equipment_id: str | None, due_on: date, title: str, reason: str,
          subject: str, labels: dict) -> tuple:
    payload = {"kind": kind, "due_on": due_on.isoformat(), "title_vi": title}
    if equipment_id:
        payload["equipment_id"] = equipment_id
    key = (kind, equipment_id, due_on.isoformat())
    return (rank, sort_due, key, {"action": "followup.create", "payload": payload, "labels": labels,
                                  "reason_vi": reason, "subjects": [subject]})


def _scale_items(s: ScaleFacts, today: date) -> list[tuple]:
    title = f"Hiệu chuẩn {s.name} ({s.code})"
    labels = {"equipment_name": s.name}
    due = s.latest.next_due if s.latest else None
    tag = due.isoformat() if due else "none"
    if s.latest is None:
        return [_item(0, today, "hieu_chuan", s.id, today, title,
                      f"Bàn cân {s.name} chưa có hiệu chuẩn.", f"cal:{s.id}:none:qua_han", labels)]
    if s.latest.result == "khong_dat":
        return [_item(0, due, "hieu_chuan", s.id, today, title,
                      f"Bàn cân {s.name} lần hiệu chuẩn gần nhất không đạt.", f"cal:{s.id}:{tag}:qua_han", labels)]
    left = (due - today).days
    if left < 0:
        return [_item(0, due, "hieu_chuan", s.id, today, title,
                      f"Bàn cân {s.name} đã quá hạn hiệu chuẩn {-left} ngày.", f"cal:{s.id}:{tag}:qua_han", labels)]
    if left <= CAL_NEAR_DAYS:
        window = CAL_NEAR_DAYS
    elif left <= CAL_FAR_DAYS:
        window = CAL_FAR_DAYS
    else:
        return []
    reason = f"Bàn cân {s.name} hết hạn hiệu chuẩn ngày {vn(due)} (còn {left} ngày)."
    if window == CAL_FAR_DAYS:
        reason += " Nên đặt lịch kiểm tra trước vụ thu mua."
    return [_item(1, due, "hieu_chuan", s.id, due, title, reason, f"cal:{s.id}:{tag}:{window}", labels)]


def _machine_items(m: MachineFacts, today: date) -> list[tuple]:
    due = maintenance_due(m.last_done, m.maintenance_days)
    if due is None:
        return []
    left = (due - today).days
    if left > MAINTENANCE_NEAR_DAYS:
        return []
    overdue = left < 0
    return [_item(0 if overdue else 1, due, "bao_duong", m.id, today if overdue else due, f"Bảo dưỡng {m.name} ({m.code})",
                  f"Máy {m.name} đến hạn bảo dưỡng ngày {vn(due)}.",
                  f"mnt:{m.id}:{due.isoformat()}:{'qua_han' if overdue else MAINTENANCE_NEAR_DAYS}",
                  {"equipment_name": m.name})]


def _hygiene_items(production: Production | None, started: bool, today: date) -> list[tuple]:
    if production is None or started or not (production.lots or production.tickets or production.batches):
        return []
    parts = [f"{n} {what}" for n, what in ((production.lots, "lô mới"), (production.tickets, "phiếu cân búp tươi"),
                                           (production.batches, "mẻ sao")) if n]
    return [_item(1, today, "ve_sinh", None, today, f"Ghi sổ vệ sinh đầu ca ngày {vn(today)}",
                  f"Hôm nay HTX có {', '.join(parts)} nhưng chưa ghi nhật ký vệ sinh đầu ca.",
                  f"hyg:{today.isoformat()}", {"work_date": vn(today)})]


def pick(today: date, scales: list[ScaleFacts], machines: list[MachineFacts], open_followups: set[tuple],
         production: Production | None, started_today: bool) -> list[dict]:
    """Overdue first, then by nearest due date; at most 10; nothing already open as a task.
    open_followups holds (kind, equipment_id or None, due_on as YYYY-MM-DD) of the open tasks."""
    items = [i for s in scales for i in _scale_items(s, today)] + [i for m in machines for i in _machine_items(m, today)]
    items += _hygiene_items(production, started_today, today)
    # An overdue task is proposed again every day with a new due date, so any open task of the same kind and equipment
    # silences it; the 15 and 3 day stages and the hygiene line match the exact due date.
    open_any = {(kind, equipment_id) for kind, equipment_id, _ in open_followups}
    items = [i for i in items if i[2] not in open_followups and not (i[0] == 0 and i[2][:2] in open_any)]
    items.sort(key=lambda i: (i[0], i[1], i[3]["subjects"][0]))
    return [i[3] for i in items[:MAX_SUGGESTIONS]]
