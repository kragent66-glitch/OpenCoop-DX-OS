# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Hồ sơ, giấy tờ và điểm trong schema app_ocop_dossier. Mọi truy vấn lọc theo htx_code lấy từ token."""
from dataclasses import dataclass
from datetime import date, datetime
from enum import Enum

import psycopg
from psycopg.rows import class_row
from psycopg.types.json import Jsonb

from ocop_dossier import criteria
from ocop_dossier.scoring import Document


@dataclass(frozen=True)
class Dossier:
    id: int
    product_name: str
    dossier_type: str
    deadline: date
    criteria_version: str
    story: str
    snapshot: dict | None
    snapshot_at: datetime | None
    snapshot_by: str | None
    score_locked_at: datetime | None
    score_locked_by: str | None
    finalised_at: datetime | None
    finalised_by: str | None
    created_by: str
    created_at: datetime

    @property
    def locked(self) -> bool:
        return self.score_locked_at is not None

    @property
    def finalised(self) -> bool:
        return self.finalised_at is not None

    @property
    def status(self) -> str:
        return "Đã hoàn tất" if self.finalised else "Đã chốt điểm" if self.locked else "Nháp"


@dataclass(frozen=True)
class Score:
    criterion_code: str
    points: int
    note: str


class Refusal(Enum):
    NOT_FOUND = "Không tìm thấy hồ sơ."
    FINALISED = "Hồ sơ đã hoàn tất, chỉ xem."
    LOCKED = "Bảng điểm đã chốt."
    NOT_LOCKED = "Cần chốt bảng tự chấm trước."

    @property
    def message(self) -> str:
        return self.value


DOSSIER_COLUMNS = ("id, product_name, dossier_type, deadline, criteria_version, story, snapshot, snapshot_at, "
                   "snapshot_by, score_locked_at, score_locked_by, finalised_at, finalised_by, created_by, created_at")


def connect(url: str) -> psycopg.Connection:
    # Autocommit: each `with conn.transaction()` below is the whole transaction, and reads take no lock.
    return psycopg.connect(url, autocommit=True, options="-c search_path=app_ocop_dossier")


# ---------- Reads ----------

def get_dossier(conn, htx_code: str, dossier_id: int) -> Dossier | None:
    with conn.cursor(row_factory=class_row(Dossier)) as cur:
        return cur.execute(f"SELECT {DOSSIER_COLUMNS} FROM dossiers WHERE htx_code = %s AND id = %s",
                           (htx_code, dossier_id)).fetchone()


def list_dossiers(conn, htx_code: str) -> list[Dossier]:
    with conn.cursor(row_factory=class_row(Dossier)) as cur:
        return cur.execute(f"SELECT {DOSSIER_COLUMNS} FROM dossiers WHERE htx_code = %s ORDER BY created_at DESC, id DESC",
                           (htx_code,)).fetchall()


def list_documents(conn, htx_code: str, dossier_id: int | None = None) -> dict[int, dict[str, Document]]:
    """Documents by dossier id and key, for one dossier or for all of the HTX's."""
    rows = conn.execute(
        "SELECT dossier_id, doc_key, has_doc, number, issued_on, expires_on, note FROM documents "
        "WHERE htx_code = %s AND (%s::bigint IS NULL OR dossier_id = %s)", (htx_code, dossier_id, dossier_id)).fetchall()
    out: dict[int, dict[str, Document]] = {}
    for did, *values in rows:
        out.setdefault(did, {})[values[0]] = Document(*values)
    return out


def list_scores(conn, htx_code: str, dossier_id: int | None = None) -> dict[int, dict[str, Score]]:
    rows = conn.execute(
        "SELECT dossier_id, criterion_code, points, note FROM scores "
        "WHERE htx_code = %s AND (%s::bigint IS NULL OR dossier_id = %s)", (htx_code, dossier_id, dossier_id)).fetchall()
    out: dict[int, dict[str, Score]] = {}
    for did, *values in rows:
        out.setdefault(did, {})[values[0]] = Score(*values)
    return out


# ---------- Writes ----------

def create_dossier(conn, htx_code: str, product_name: str, dossier_type: str, deadline: date, created_by: str) -> int:
    with conn.transaction():
        dossier_id = conn.execute(
            "INSERT INTO dossiers (htx_code, product_name, dossier_type, deadline, criteria_version, created_by) "
            "VALUES (%s, %s, %s, %s, %s, %s) RETURNING id",
            (htx_code, product_name, dossier_type, deadline, criteria.VERSION, created_by)).fetchone()[0]
        for doc in criteria.DOCUMENTS:
            conn.execute("INSERT INTO documents (htx_code, dossier_id, doc_key) VALUES (%s, %s, %s)",
                         (htx_code, dossier_id, doc.key))
    return dossier_id


def _guard(conn, htx_code: str, dossier_id: int, scoring: bool = False) -> Refusal | None:
    """Lock the dossier row for the rest of the transaction and say whether it may still be written."""
    row = conn.execute("SELECT score_locked_at, finalised_at FROM dossiers WHERE htx_code = %s AND id = %s FOR UPDATE",
                       (htx_code, dossier_id)).fetchone()
    if row is None:
        return Refusal.NOT_FOUND
    if row[1] is not None:
        return Refusal.FINALISED
    if scoring and row[0] is not None:
        return Refusal.LOCKED
    return None


def save_document(conn, htx_code: str, dossier_id: int, key: str, has_doc: bool, number: str, issued_on: date | None,
                  expires_on: date | None, note: str, updated_by: str) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        conn.execute(
            "UPDATE documents SET has_doc = %s, number = %s, issued_on = %s, expires_on = %s, note = %s, "
            "updated_by = %s, updated_at = now() WHERE htx_code = %s AND dossier_id = %s AND doc_key = %s",
            (has_doc, number, issued_on, expires_on, note, updated_by, htx_code, dossier_id, key))
        _touch(conn, htx_code, dossier_id)
    return None


def _touch(conn, htx_code: str, dossier_id: int) -> None:
    conn.execute("UPDATE dossiers SET updated_at = now() WHERE htx_code = %s AND id = %s", (htx_code, dossier_id))


def save_story(conn, htx_code: str, dossier_id: int, story: str) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        conn.execute("UPDATE dossiers SET story = %s, updated_at = now() WHERE htx_code = %s AND id = %s",
                     (story, htx_code, dossier_id))
    return None


def save_snapshot(conn, htx_code: str, dossier_id: int, snapshot: dict, taken_by: str) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        conn.execute("UPDATE dossiers SET snapshot = %s, snapshot_at = now(), snapshot_by = %s, updated_at = now() "
                     "WHERE htx_code = %s AND id = %s", (Jsonb(snapshot), taken_by, htx_code, dossier_id))
    return None


def save_part_scores(conn, htx_code: str, dossier_id: int, rows: list[tuple[str, int | None, str]],
                     updated_by: str) -> Refusal | None:
    """All rows of one part in one transaction; points None ("Chưa chấm") deletes the row."""
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id, scoring=True)
        if refusal:
            return refusal
        for code, points, note in rows:
            if points is None:
                conn.execute("DELETE FROM scores WHERE htx_code = %s AND dossier_id = %s AND criterion_code = %s",
                             (htx_code, dossier_id, code))
            else:
                conn.execute(
                    "INSERT INTO scores (htx_code, dossier_id, criterion_code, points, note, updated_by) "
                    "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (htx_code, dossier_id, criterion_code) "
                    "DO UPDATE SET points = EXCLUDED.points, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, "
                    "updated_at = now()", (htx_code, dossier_id, code, points, note, updated_by))
        _touch(conn, htx_code, dossier_id)
    return None


def lock_scores(conn, htx_code: str, dossier_id: int, locked_by: str) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        conn.execute("UPDATE dossiers SET score_locked_at = COALESCE(score_locked_at, now()), "
                     "score_locked_by = COALESCE(score_locked_by, %s), updated_at = now() "
                     "WHERE htx_code = %s AND id = %s", (locked_by, htx_code, dossier_id))
    return None


def unlock_scores(conn, htx_code: str, dossier_id: int) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        conn.execute("UPDATE dossiers SET score_locked_at = NULL, score_locked_by = NULL, updated_at = now() "
                     "WHERE htx_code = %s AND id = %s", (htx_code, dossier_id))
    return None


def finalise(conn, htx_code: str, dossier_id: int, finalised_by: str) -> Refusal | None:
    with conn.transaction():
        row = conn.execute("SELECT score_locked_at, finalised_at FROM dossiers WHERE htx_code = %s AND id = %s "
                           "FOR UPDATE", (htx_code, dossier_id)).fetchone()
        if row is None:
            return Refusal.NOT_FOUND
        if row[0] is None:
            return Refusal.NOT_LOCKED
        conn.execute("UPDATE dossiers SET finalised_at = COALESCE(finalised_at, now()), "
                     "finalised_by = COALESCE(finalised_by, %s), updated_at = now() WHERE htx_code = %s AND id = %s",
                     (finalised_by, htx_code, dossier_id))
    return None
