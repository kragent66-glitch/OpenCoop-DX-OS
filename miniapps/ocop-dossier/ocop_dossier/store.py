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
    story_draft: str = ""
    story_draft_source: str = ""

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
                   "snapshot_by, score_locked_at, score_locked_by, finalised_at, finalised_by, created_by, created_at, "
                   "story_draft, story_draft_source")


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
        conn.execute("UPDATE dossiers SET story = %s, story_draft = '', story_draft_source = '', updated_at = now() "
                     "WHERE htx_code = %s AND id = %s", (story, htx_code, dossier_id))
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


# ---------- Scans of Block B documents ----------

@dataclass(frozen=True)
class Scan:
    id: int
    doc_key: str
    file_type: str
    filename: str
    width: int | None
    height: int | None
    size: int
    uploaded_by: str
    created_at: datetime
    read_status: str = ""
    read_number: str = ""
    read_issued: date | None = None
    read_expires: date | None = None


TOO_MANY_SCANS = "toomany"


def list_scans(conn, htx_code: str, dossier_id: int) -> dict[str, list[Scan]]:
    """The scans of a dossier by document key, oldest first."""
    with conn.cursor(row_factory=class_row(Scan)) as cur:
        rows = cur.execute(
            "SELECT id, doc_key, file_type, filename, width, height, octet_length(data) AS size, uploaded_by, created_at, "
            "read_status, read_number, read_issued, read_expires "
            "FROM scans WHERE htx_code = %s AND dossier_id = %s ORDER BY created_at, id", (htx_code, dossier_id)).fetchall()
    out: dict[str, list[Scan]] = {}
    for scan in rows:
        out.setdefault(scan.doc_key, []).append(scan)
    return out


def add_scan(conn, htx_code: str, dossier_id: int, doc_key: str, file_type: str, filename: str, data: bytes,
             width: int | None, height: int | None, uploaded_by: str, limit: int) -> int | Refusal | str:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        count = conn.execute("SELECT count(*) FROM scans WHERE htx_code = %s AND dossier_id = %s AND doc_key = %s",
                             (htx_code, dossier_id, doc_key)).fetchone()[0]
        if count >= limit:
            return TOO_MANY_SCANS
        # A document key added to criteria after this dossier was made has no row yet: create it, never a 500.
        conn.execute("INSERT INTO documents (htx_code, dossier_id, doc_key) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                     (htx_code, dossier_id, doc_key))
        scan_id = conn.execute(
            """INSERT INTO scans (htx_code, dossier_id, doc_key, file_type, filename, data, width, height, uploaded_by)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
            (htx_code, dossier_id, doc_key, file_type, filename, data, width, height, uploaded_by)).fetchone()[0]
        _touch(conn, htx_code, dossier_id)
    return scan_id


def scan_data(conn, htx_code: str, dossier_id: int, scan_id: int) -> tuple[bytes, str, str, str] | None:
    """(bytes, file type, filename, document key) of one scan of the caller's HTX."""
    row = conn.execute("SELECT data, file_type, filename, doc_key FROM scans WHERE htx_code = %s AND dossier_id = %s AND id = %s",
                       (htx_code, dossier_id, scan_id)).fetchone()
    return (bytes(row[0]), row[1], row[2], row[3]) if row else None


def delete_scan(conn, htx_code: str, dossier_id: int, scan_id: int) -> Refusal | str:
    """The document key of the deleted scan, or the refusal."""
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        gone = conn.execute("DELETE FROM scans WHERE htx_code = %s AND dossier_id = %s AND id = %s RETURNING doc_key",
                            (htx_code, dossier_id, scan_id)).fetchone()
        if gone is None:
            return Refusal.NOT_FOUND
        _touch(conn, htx_code, dossier_id)
    return gone[0]


# ---------- Assistant: story draft and accepted reminders ----------

def save_story_draft(conn, htx_code: str, dossier_id: int, text: str, source: str) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        conn.execute("UPDATE dossiers SET story_draft = %s, story_draft_source = %s WHERE htx_code = %s AND id = %s",
                     (text[:5000], source, htx_code, dossier_id))
    return None


@dataclass(frozen=True)
class Reminder:
    id: int
    dossier_id: int
    kind: str
    doc_key: str
    text: str
    approved_by: str
    created_at: datetime
    done_at: datetime | None


REMINDER_EXISTS = "exists"


def list_reminders(conn, htx_code: str, dossier_id: int | None = None) -> list[Reminder]:
    where, params = "htx_code = %s", [htx_code]
    if dossier_id is not None:
        where += " AND dossier_id = %s"
        params.append(dossier_id)
    with conn.cursor(row_factory=class_row(Reminder)) as cur:
        return cur.execute("SELECT id, dossier_id, kind, doc_key, text, approved_by, created_at, done_at FROM reminders "
                           f"WHERE {where} ORDER BY done_at IS NOT NULL, created_at, id", params).fetchall()


def add_reminder(conn, htx_code: str, dossier_id: int, kind: str, doc_key: str, text: str,
                 approved_by: str) -> int | Refusal | str:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        row = conn.execute(
            "INSERT INTO reminders (htx_code, dossier_id, kind, doc_key, text, approved_by) VALUES (%s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (htx_code, dossier_id, kind, doc_key) WHERE done_at IS NULL DO NOTHING RETURNING id",
            (htx_code, dossier_id, kind, doc_key, text, approved_by)).fetchone()
    return row[0] if row else REMINDER_EXISTS


def finish_reminder(conn, htx_code: str, dossier_id: int, reminder_id: int, done_by: str) -> Refusal | None:
    gone = conn.execute("UPDATE reminders SET done_at = now(), done_by = %s WHERE htx_code = %s AND dossier_id = %s "
                        "AND id = %s AND done_at IS NULL", (done_by, htx_code, dossier_id, reminder_id)).rowcount
    return None if gone else Refusal.NOT_FOUND


def save_reading(conn, htx_code: str, dossier_id: int, scan_id: int, status: str, number: str = "",
                 issued_on: date | None = None, expires_on: date | None = None) -> Refusal | None:
    with conn.transaction():
        refusal = _guard(conn, htx_code, dossier_id)
        if refusal:
            return refusal
        done = conn.execute(
            "UPDATE scans SET read_status = %s, read_number = %s, read_issued = %s, read_expires = %s "
            "WHERE htx_code = %s AND dossier_id = %s AND id = %s",
            (status, number[:80], issued_on, expires_on, htx_code, dossier_id, scan_id)).rowcount
    return None if done else Refusal.NOT_FOUND
