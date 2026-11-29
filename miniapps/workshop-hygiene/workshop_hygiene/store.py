# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Sổ vệ sinh, thiết bị, khu vực và việc cần làm trong schema app_workshop_hygiene. Mọi truy vấn lọc theo htx_code của token.

Bốn bảng sổ (và hygiene_items, remediations) chỉ thêm, không sửa: sửa sai là thêm một dòng mới có corrects_id.
"Bản hiện hành" của một dòng là dòng không có dòng nào khác trỏ corrects_id tới nó.
"""
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from uuid import UUID

import psycopg
from psycopg.errors import UniqueViolation
from psycopg.rows import class_row, dict_row

from workshop_hygiene import checklist
from workshop_hygiene.status import CalRec, CheckRec

RECORD_TABLES = {"check": "scale_checks", "calibration": "calibrations", "maintenance": "maintenance"}
DAY_COLUMN = {"scale_checks": "checked_on", "calibrations": "done_on", "maintenance": "done_on"}
CURRENT = "NOT EXISTS (SELECT 1 FROM {t} c WHERE c.corrects_id = {a}.id)"


class Refusal(Enum):
    NOT_FOUND = "Không tìm thấy bản ghi."
    SUPERSEDED = "Bản ghi này đã được sửa, hãy sửa bản mới nhất."
    DUPLICATE_LOG = "Ca này đã có nhật ký, hãy mở nhật ký đó để ghi bản sửa."
    ALREADY_REMEDIATED = "Mục này đã được xác nhận khắc phục."
    DUPLICATE_CODE = "Mã thiết bị này đã có."
    BAD_AREA = "Khu vực không hợp lệ."
    EQUIPMENT_MISSING = "Không tìm thấy thiết bị."
    FOLLOWUP_DUPLICATE = "Việc này đã được giao."
    FOLLOWUP_CLOSED = "Việc này đã được đóng."

    @property
    def message(self) -> str:
        return self.value


@dataclass(frozen=True)
class Equipment:
    id: UUID
    code: str
    name: str
    kind: str
    area_id: UUID | None
    area_name: str
    scale_type: str | None
    max_kg: Decimal | None
    tolerance_g: int | None
    calibration_months: int | None
    maintenance_days: int | None
    note: str
    active: bool

    @property
    def is_scale(self) -> bool:
        return self.kind in checklist.SCALE_KINDS

    @property
    def is_machine(self) -> bool:
        return self.kind in checklist.MACHINE_KINDS


EQUIPMENT_SELECT = ("SELECT e.id, e.code, e.name, e.kind, e.area_id, coalesce(a.name, '') AS area_name, e.scale_type, e.max_kg, "
                    "e.tolerance_g, e.calibration_months, e.maintenance_days, e.note, e.active FROM equipment e "
                    "LEFT JOIN areas a ON a.id = e.area_id AND a.htx_code = e.htx_code WHERE e.htx_code = %s")
EQUIPMENT_FIELDS = ("code", "name", "kind", "area_id", "scale_type", "max_kg", "tolerance_g", "calibration_months",
                    "maintenance_days", "note")


def connect(url: str) -> psycopg.Connection:
    # Autocommit: each `with conn.transaction()` below is the whole transaction, and reads take no lock.
    return psycopg.connect(url, autocommit=True, options="-c search_path=app_workshop_hygiene")


def rows(conn, sql: str, params=()) -> list[dict]:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(sql, params).fetchall()


def row(conn, sql: str, params=()) -> dict | None:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(sql, params).fetchone()


# ---------- Settings and areas ----------

def ensure_htx(conn, htx: str) -> None:
    """The first time an HTX opens the app: its settings and the default areas."""
    if conn.execute("SELECT 1 FROM settings WHERE htx_code = %s", (htx,)).fetchone():
        return
    with conn.transaction():
        made = conn.execute("INSERT INTO settings (htx_code) VALUES (%s) ON CONFLICT DO NOTHING RETURNING htx_code",
                            (htx,)).fetchone()
        if made:
            for sort, name in enumerate(checklist.DEFAULT_AREAS):
                conn.execute("INSERT INTO areas (htx_code, name, sort) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                             (htx, name, sort))


def get_settings(conn, htx: str) -> dict:
    ensure_htx(conn, htx)
    return row(conn, "SELECT quick_check_days, farmer_scale_view FROM settings WHERE htx_code = %s", (htx,))


def update_settings(conn, htx: str, quick_check_days: int, farmer_scale_view: bool, by: str) -> None:
    ensure_htx(conn, htx)
    conn.execute("UPDATE settings SET quick_check_days = %s, farmer_scale_view = %s, updated_by = %s, updated_at = now() "
                 "WHERE htx_code = %s", (quick_check_days, farmer_scale_view, by, htx))


def list_areas(conn, htx: str, active_only: bool = True) -> list[dict]:
    ensure_htx(conn, htx)
    return rows(conn, "SELECT id, name, active FROM areas WHERE htx_code = %s" + (" AND active" if active_only else "")
                + " ORDER BY sort, name", (htx,))


def add_area(conn, htx: str, name: str) -> bool:
    ensure_htx(conn, htx)
    return conn.execute("INSERT INTO areas (htx_code, name, sort) VALUES (%s, %s, "
                        "(SELECT coalesce(max(sort), 0) + 1 FROM areas WHERE htx_code = %s)) ON CONFLICT DO NOTHING "
                        "RETURNING id", (htx, name, htx)).fetchone() is not None


def archive_area(conn, htx: str, area_id: UUID) -> bool:
    return conn.execute("UPDATE areas SET active = false WHERE id = %s AND htx_code = %s RETURNING id",
                        (area_id, htx)).fetchone() is not None


# ---------- Equipment ----------

def list_equipment(conn, htx: str, active: bool = True, area_id: UUID | None = None) -> list[Equipment]:
    with conn.cursor(row_factory=class_row(Equipment)) as cur:
        return cur.execute(EQUIPMENT_SELECT + " AND e.active = %s" + (" AND e.area_id = %s" if area_id else "")
                           + " ORDER BY coalesce((SELECT sort FROM areas WHERE id = e.area_id), 9999), e.name, e.code",
                           (htx, active, *([area_id] if area_id else []))).fetchall()


def get_equipment(conn, htx: str, equipment_id: UUID, active_only: bool = False) -> Equipment | None:
    with conn.cursor(row_factory=class_row(Equipment)) as cur:
        return cur.execute(EQUIPMENT_SELECT + " AND e.id = %s" + (" AND e.active" if active_only else ""),
                           (htx, equipment_id)).fetchone()


def _area_ok(conn, htx: str, area_id: UUID | None) -> bool:
    return area_id is None or conn.execute("SELECT 1 FROM areas WHERE id = %s AND htx_code = %s AND active",
                                           (area_id, htx)).fetchone() is not None


def add_equipment(conn, htx: str, values: dict, by: str) -> UUID | Refusal:
    if not _area_ok(conn, htx, values["area_id"]):
        return Refusal.BAD_AREA
    try:
        return conn.execute(f"INSERT INTO equipment (htx_code, created_by, {', '.join(EQUIPMENT_FIELDS)}) "
                            f"VALUES (%s, %s, {', '.join(['%s'] * len(EQUIPMENT_FIELDS))}) RETURNING id",
                            (htx, by, *(values[f] for f in EQUIPMENT_FIELDS))).fetchone()[0]
    except UniqueViolation:
        return Refusal.DUPLICATE_CODE


def update_equipment(conn, htx: str, equipment_id: UUID, values: dict) -> None | Refusal:
    if not _area_ok(conn, htx, values["area_id"]):
        return Refusal.BAD_AREA
    try:
        done = conn.execute(f"UPDATE equipment SET {', '.join(f + ' = %s' for f in EQUIPMENT_FIELDS)} "
                            "WHERE id = %s AND htx_code = %s RETURNING id",
                            (*(values[f] for f in EQUIPMENT_FIELDS), equipment_id, htx)).fetchone()
    except UniqueViolation:
        return Refusal.DUPLICATE_CODE
    return None if done else Refusal.NOT_FOUND


def archive_equipment(conn, htx: str, equipment_id: UUID) -> bool:
    return conn.execute("UPDATE equipment SET active = false WHERE id = %s AND htx_code = %s RETURNING id",
                        (equipment_id, htx)).fetchone() is not None


# ---------- Hygiene logs ----------

LOG_SELECT = ("SELECT l.id, l.work_date, l.shift, l.phase, l.batch_code, l.checklist_version, l.corrects_id, "
              "l.correction_reason, l.signed_by, l.signed_name, l.signed_at, c.id AS corrected_by, "
              "coalesce(c.correction_reason, '') AS corrected_reason FROM hygiene_logs l "
              "LEFT JOIN hygiene_logs c ON c.corrects_id = l.id")
OPEN_ITEMS = ("(SELECT count(*) FROM hygiene_items i WHERE i.log_id = l.id AND i.result = 'khong_dat' AND NOT EXISTS "
              "(SELECT 1 FROM remediations r WHERE r.log_id = i.log_id AND r.item_key = i.item_key))")


def get_log(conn, htx: str, log_id: UUID) -> dict | None:
    return row(conn, LOG_SELECT + " WHERE l.htx_code = %s AND l.id = %s", (htx, log_id))


def log_items(conn, htx: str, log_id: UUID) -> list[dict]:
    """The five items in checklist order, each with its remediation (remedy_* are None until confirmed)."""
    found = {r["item_key"]: r for r in rows(
        conn, "SELECT i.item_key, i.result, i.corrective_action, r.note AS remedy_note, r.signed_name AS remedy_name, "
              "r.signed_at AS remedy_at FROM hygiene_items i LEFT JOIN remediations r "
              "ON r.log_id = i.log_id AND r.item_key = i.item_key WHERE i.htx_code = %s AND i.log_id = %s", (htx, log_id))}
    return [found[key] for key in checklist.ITEM_KEYS if key in found]


def log_chain(conn, htx: str, log_id: UUID) -> list[dict]:
    """Every version of one log, oldest first, whichever version the id points at."""
    log = get_log(conn, htx, log_id)
    chain = [log] if log else []
    while chain and chain[0]["corrects_id"]:
        chain.insert(0, get_log(conn, htx, chain[0]["corrects_id"]))
    while chain and chain[-1]["corrected_by"]:
        chain.append(get_log(conn, htx, chain[-1]["corrected_by"]))
    return chain


def current_logs(conn, htx: str, start: date, end: date) -> list[dict]:
    """Current logs between two days (inclusive), each with its count of items not ok and not yet remediated."""
    return rows(conn, f"SELECT l.id, l.work_date, l.shift, l.phase, l.batch_code, l.signed_name, l.signed_at, "
                      f"{OPEN_ITEMS} AS open_items FROM hygiene_logs l WHERE l.htx_code = %s AND l.work_date BETWEEN %s AND %s "
                      f"AND {CURRENT.format(t='hygiene_logs', a='l')} ORDER BY l.work_date, l.shift, l.phase",
                (htx, start, end))


def open_remediations(conn, htx: str) -> list[dict]:
    return rows(conn, "SELECT l.id AS log_id, l.work_date, l.shift, l.phase, i.item_key, i.corrective_action "
                      "FROM hygiene_logs l JOIN hygiene_items i ON i.log_id = l.id WHERE l.htx_code = %s "
                      f"AND i.result = 'khong_dat' AND {CURRENT.format(t='hygiene_logs', a='l')} AND NOT EXISTS "
                      "(SELECT 1 FROM remediations r WHERE r.log_id = i.log_id AND r.item_key = i.item_key) "
                      "ORDER BY l.work_date DESC, l.shift, i.item_key", (htx,))


def _insert_log(conn, htx, work_date, shift, phase, batch_code, items, signer, corrects, reason) -> UUID:
    by, name, at = signer
    log_id = conn.execute(
        "INSERT INTO hygiene_logs (htx_code, work_date, shift, phase, batch_code, checklist_version, corrects_id, "
        "correction_reason, signed_by, signed_name, signed_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
        (htx, work_date, shift, phase, batch_code, checklist.CHECKLIST_VERSION, corrects, reason, by, name, at)).fetchone()[0]
    for key in checklist.ITEM_KEYS:
        result, action = items[key]
        conn.execute("INSERT INTO hygiene_items (htx_code, log_id, item_key, result, corrective_action) "
                     "VALUES (%s, %s, %s, %s, %s)", (htx, log_id, key, result, action))
    return log_id


def add_log(conn, htx: str, work_date: date, shift: str, phase: str, batch_code: str,
            items: dict[str, tuple[str, str]], signer: tuple[str, str, datetime]) -> UUID | Refusal:
    try:
        with conn.transaction():
            return _insert_log(conn, htx, work_date, shift, phase, batch_code, items, signer, None, "")
    except UniqueViolation:
        return Refusal.DUPLICATE_LOG


def correct_log(conn, htx: str, old_id: UUID, batch_code: str, items: dict[str, tuple[str, str]], reason: str,
                signer: tuple[str, str, datetime]) -> UUID | Refusal:
    """A new version of the log (same day, shift and phase); a confirmed remediation carries over only for an item that stays not ok with the same corrective action."""
    old = get_log(conn, htx, old_id)
    if old is None:
        return Refusal.NOT_FOUND
    if old["corrected_by"]:
        return Refusal.SUPERSEDED
    try:
        with conn.transaction():
            new_id = _insert_log(conn, htx, old["work_date"], old["shift"], old["phase"], batch_code, items, signer,
                                 old_id, reason)
            conn.execute("INSERT INTO remediations (htx_code, log_id, item_key, note, signed_by, signed_name, signed_at) "
                         "SELECT r.htx_code, %s, r.item_key, r.note, r.signed_by, r.signed_name, r.signed_at "
                         "FROM remediations r JOIN hygiene_items o ON o.log_id = r.log_id AND o.item_key = r.item_key "
                         "JOIN hygiene_items n ON n.log_id = %s AND n.item_key = r.item_key AND n.result = 'khong_dat' "
                         "AND n.corrective_action = o.corrective_action WHERE r.log_id = %s", (new_id, new_id, old_id))
            return new_id
    except UniqueViolation:
        return Refusal.SUPERSEDED


def remediate(conn, htx: str, log_id: UUID, item_key: str, note: str, signer: tuple[str, str, datetime]) -> None | Refusal:
    log = get_log(conn, htx, log_id)
    item = next((i for i in log_items(conn, htx, log_id) if i["item_key"] == item_key), None) if log else None
    if item is None or item["result"] != "khong_dat":
        return Refusal.NOT_FOUND
    if log["corrected_by"]:
        return Refusal.SUPERSEDED
    if item["remedy_at"]:
        return Refusal.ALREADY_REMEDIATED
    by, name, at = signer
    try:
        # Conditional in SQL: a correction that lands between the read above and this insert wins, and nothing is written.
        done = conn.execute(
            "INSERT INTO remediations (htx_code, log_id, item_key, note, signed_by, signed_name, signed_at) "
            "SELECT %s::text, %s::uuid, %s::text, %s::text, %s::text, %s::text, %s::timestamptz "
            "WHERE NOT EXISTS (SELECT 1 FROM hygiene_logs c WHERE c.htx_code = %s AND c.corrects_id = %s::uuid) "
            "AND EXISTS (SELECT 1 FROM hygiene_items i WHERE i.htx_code = %s AND i.log_id = %s::uuid AND i.item_key = %s::text "
            "AND i.result = 'khong_dat') RETURNING id",
            (htx, log_id, item_key, note, by, name, at, htx, log_id, htx, log_id, item_key)).fetchone()
    except UniqueViolation:
        return Refusal.ALREADY_REMEDIATED
    return None if done else Refusal.SUPERSEDED


# ---------- Scale checks, calibrations, maintenance ----------

def _record_select(table: str) -> str:
    return (f"SELECT r.*, e.code AS equipment_code, e.name AS equipment_name, e.active AS equipment_active, "
            f"c.id AS corrected_by, coalesce(c.correction_reason, '') AS corrected_reason FROM {table} r "
            f"JOIN equipment e ON e.id = r.equipment_id AND e.htx_code = r.htx_code "
            f"LEFT JOIN {table} c ON c.corrects_id = r.id")


def get_record(conn, htx: str, table: str, record_id: UUID) -> dict | None:
    return row(conn, _record_select(table) + " WHERE r.htx_code = %s AND r.id = %s", (htx, record_id))


def list_records(conn, htx: str, table: str, equipment_id: UUID) -> list[dict]:
    """Every version of the equipment's records, newest day first."""
    return rows(conn, _record_select(table) + f" WHERE r.htx_code = %s AND r.equipment_id = %s "
                                              f"ORDER BY r.{DAY_COLUMN[table]} DESC, r.signed_at DESC", (htx, equipment_id))


def _insert_record(conn, table: str, htx: str, equipment_id: UUID, values: dict, signer, corrects, reason) -> UUID | Refusal:
    by, name, at = signer
    columns = {"htx_code": htx, "equipment_id": equipment_id, **values, "corrects_id": corrects,
               "correction_reason": reason, "signed_by": by, "signed_name": name, "signed_at": at}
    try:
        return conn.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join(['%s'] * len(columns))}) "
                            "RETURNING id", tuple(columns.values())).fetchone()[0]
    except UniqueViolation:
        return Refusal.SUPERSEDED


def add_check(conn, htx: str, equipment_id: UUID, checked_on: date, reference_g: int, reading_g: int, action_note: str,
              signer, tolerance_g: int | None = None, corrects: UUID | None = None, reason: str = "") -> UUID | Refusal:
    """The tolerance is copied from the equipment when the check is written (a correction keeps the old one)."""
    if tolerance_g is None:
        equipment = get_equipment(conn, htx, equipment_id, active_only=True)
        if equipment is None or not equipment.is_scale:
            return Refusal.EQUIPMENT_MISSING
        tolerance_g = equipment.tolerance_g
    return _insert_record(conn, "scale_checks", htx, equipment_id,
                          {"checked_on": checked_on, "reference_g": reference_g, "reading_g": reading_g,
                           "tolerance_g": tolerance_g, "within_tolerance": abs(reading_g - reference_g) <= tolerance_g,
                           "action_note": action_note}, signer, corrects, reason)


def add_calibration(conn, htx: str, equipment_id: UUID, values: dict, signer, corrects: UUID | None = None,
                    reason: str = "") -> UUID | Refusal:
    if corrects is None:
        equipment = get_equipment(conn, htx, equipment_id, active_only=True)
        if equipment is None or not equipment.is_scale:
            return Refusal.EQUIPMENT_MISSING
    return _insert_record(conn, "calibrations", htx, equipment_id, values, signer, corrects, reason)


def add_maintenance(conn, htx: str, equipment_id: UUID, values: dict, signer, corrects: UUID | None = None,
                    reason: str = "") -> UUID | Refusal:
    if corrects is None:
        equipment = get_equipment(conn, htx, equipment_id, active_only=True)
        if equipment is None or equipment.is_scale:
            return Refusal.EQUIPMENT_MISSING
    return _insert_record(conn, "maintenance", htx, equipment_id, values, signer, corrects, reason)


@dataclass(frozen=True)
class StatusData:
    """The current record of each kind per equipment, by equipment id (one query per ledger table)."""
    calibrations: dict[UUID, CalRec]
    checks: dict[UUID, CheckRec]
    maintenance: dict[UUID, date]
    calibration_info: dict[UUID, dict]  # method, provider, stamp_no of the current calibration
    maintenance_kind: dict[UUID, str]


def _latest(conn, htx: str, table: str, columns: str) -> list[tuple]:
    day = DAY_COLUMN[table]
    return conn.execute(f"SELECT DISTINCT ON (r.equipment_id) r.equipment_id, {columns} FROM {table} r WHERE r.htx_code = %s "
                        f"AND {CURRENT.format(t=table, a='r')} ORDER BY r.equipment_id, r.{day} DESC, r.signed_at DESC",
                        (htx,)).fetchall()


def status_data(conn, htx: str) -> StatusData:
    cals = _latest(conn, htx, "calibrations", "r.done_on, r.next_due, r.result, r.method, r.provider, r.stamp_no")
    maintenance = _latest(conn, htx, "maintenance", "r.done_on, r.kind")
    return StatusData(
        {r[0]: CalRec(r[1], r[2], r[3]) for r in cals},
        {r[0]: CheckRec(*r[1:]) for r in _latest(conn, htx, "scale_checks",
                                                 "r.checked_on, r.within_tolerance, r.reference_g, r.reading_g, r.tolerance_g")},
        {r[0]: r[1] for r in maintenance},
        {r[0]: {"method": r[4], "provider": r[5], "stamp_no": r[6]} for r in cals},
        {r[0]: r[2] for r in maintenance})


# ---------- Follow-ups (tasks from the agent) ----------

def create_followup(conn, htx: str, kind: str, equipment_id: UUID | None, due_on: date, title: str, approved_by: str,
                    approved_role: str) -> UUID | Refusal:
    try:
        return conn.execute("INSERT INTO followups (htx_code, kind, equipment_id, due_on, title, approved_by, approved_role) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id",
                            (htx, kind, equipment_id, due_on, title, approved_by, approved_role)).fetchone()[0]
    except UniqueViolation:
        return Refusal.FOLLOWUP_DUPLICATE


def has_open_followup(conn, htx: str, kind: str, equipment_id: UUID, due_on_or_before: date) -> bool:
    """An open task of the same kind for the same equipment that is already due (the overdue duplicate)."""
    return conn.execute("SELECT 1 FROM followups WHERE htx_code = %s AND kind = %s AND equipment_id = %s AND closed_at IS NULL "
                        "AND due_on <= %s", (htx, kind, equipment_id, due_on_or_before)).fetchone() is not None


def open_followup_keys(conn, htx: str) -> set[tuple[str, str | None, str]]:
    return {(kind, str(eid) if eid else None, due.isoformat()) for kind, eid, due in conn.execute(
        "SELECT kind, equipment_id, due_on FROM followups WHERE htx_code = %s AND closed_at IS NULL", (htx,))}


def list_followups(conn, htx: str, closed_limit: int = 30) -> tuple[list[dict], list[dict]]:
    select = ("SELECT f.id, f.kind, f.due_on, f.title, f.created_at, f.closed_at, f.closed_name, f.close_note, "
              "e.name AS equipment_name FROM followups f LEFT JOIN equipment e ON e.id = f.equipment_id "
              "AND e.htx_code = f.htx_code WHERE f.htx_code = %s AND ")
    return (rows(conn, select + "f.closed_at IS NULL ORDER BY f.due_on, f.created_at", (htx,)),
            rows(conn, select + "f.closed_at IS NOT NULL ORDER BY f.closed_at DESC LIMIT %s", (htx, closed_limit)))


def close_followup(conn, htx: str, followup_id: UUID, note: str, by: str, name: str, at: datetime) -> None | Refusal:
    if conn.execute("UPDATE followups SET closed_at = %s, closed_by = %s, closed_name = %s, close_note = %s "
                    "WHERE id = %s AND htx_code = %s AND closed_at IS NULL RETURNING id",
                    (at, by, name, note, followup_id, htx)).fetchone():
        return None
    exists = conn.execute("SELECT 1 FROM followups WHERE id = %s AND htx_code = %s", (followup_id, htx)).fetchone()
    return Refusal.FOLLOWUP_CLOSED if exists else Refusal.NOT_FOUND


# ---------- Archive ----------

BOOK_TABLES = {"check": ("checks", "scale_checks"), "calibration": ("calibrations", "calibrations"),
               "maintenance": ("maintenance", "maintenance")}


def recent_records(conn, htx: str, limit: int = 20) -> dict:
    """The newest `limit` rows (every version) of each equipment book, for the calibration page."""
    result = {"logs": [], "checks": [], "calibrations": [], "maintenance": []}
    for key, table in (v for v in BOOK_TABLES.values()):
        result[key] = rows(conn, _record_select(table) + f" WHERE r.htx_code = %s ORDER BY r.{DAY_COLUMN[table]} DESC, "
                                                         "r.signed_at DESC LIMIT %s", (htx, limit))
    return result


def archive(conn, htx: str, start: date, end: date, equipment_id: UUID | None = None, area_id: UUID | None = None,
            book: str = "all") -> dict:
    """Every version of every ledger row between two days. A filter on equipment or area leaves the hygiene logs out
    (those cover the whole workshop); `book` keeps one book only (hygiene, check, calibration, maintenance)."""
    scoped = equipment_id is not None or area_id is not None
    where = " AND r.equipment_id = %s" if equipment_id else ""
    if area_id:
        where += " AND e.area_id = %s"
    extra = tuple(p for p in (equipment_id, area_id) if p)
    result = {"logs": [], "checks": [], "calibrations": [], "maintenance": []}
    for name, (key, table) in BOOK_TABLES.items():
        if book in ("all", name):
            result[key] = rows(conn, _record_select(table) + f" WHERE r.htx_code = %s AND r.{DAY_COLUMN[table]} BETWEEN %s AND %s"
                               + where + f" ORDER BY r.{DAY_COLUMN[table]}, r.signed_at", (htx, start, end, *extra))
    if not scoped and book in ("all", "hygiene"):
        result["logs"] = rows(conn, LOG_SELECT + " WHERE l.htx_code = %s AND l.work_date BETWEEN %s AND %s "
                                                 "ORDER BY l.work_date, l.shift, l.phase, l.signed_at", (htx, start, end))
        items: dict[UUID, list[dict]] = {}
        for log in result["logs"]:
            items[log["id"]] = []
        for item in rows(conn, "SELECT i.log_id, i.item_key, i.result, i.corrective_action, r.note AS remedy_note, "
                               "r.signed_name AS remedy_name, r.signed_at AS remedy_at FROM hygiene_items i "
                               "LEFT JOIN remediations r ON r.log_id = i.log_id AND r.item_key = i.item_key "
                               "WHERE i.htx_code = %s AND i.log_id = ANY(%s)", (htx, list(items))):
            items[item["log_id"]].append(item)
        for log in result["logs"]:
            by_key = {i["item_key"]: i for i in items[log["id"]]}
            log["items"] = [by_key[k] for k in checklist.ITEM_KEYS if k in by_key]
    return result
