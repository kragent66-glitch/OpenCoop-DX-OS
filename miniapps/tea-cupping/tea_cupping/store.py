# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Phiên thử nếm và phiếu chấm trong schema app_tea_cupping. Mọi truy vấn lọc theo htx_code lấy từ token (hoặc từ URL công khai)."""
import secrets
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Sequence

import psycopg
from psycopg.errors import UniqueViolation
from psycopg.rows import class_row

from tea_cupping import tcvn

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0, 1, I, O: matches the CHECK in the migration
CODE_LENGTH = 10
MAX_ROWS = 500

# Results of a write that is refused (a string, so a handler can test it with `in REFUSALS`).
NOT_FOUND, LOCKED, PUBLISHED, NO_CARDS, NOT_LOCKED = "notfound", "locked", "published", "nocards", "notlocked"
REFUSALS = (NOT_FOUND, LOCKED, PUBLISHED, NO_CARDS, NOT_LOCKED)


@dataclass(frozen=True)
class Session:
    htx_code: str
    id: int
    lot_id: str
    lot_code: str
    product: str
    batch_code: str
    check_type: str
    tea_grams: Decimal
    water_ml: int
    water_temp_c: int
    steep_seconds: int
    water_source: str
    blind: bool
    cupped_on: date
    locked_at: datetime | None
    locked_by: str | None
    summary: str
    published_at: datetime | None
    published_by: str | None
    public_code: str | None
    share_with_farmers: bool
    created_by: str
    created_by_name: str
    created_at: datetime

    @property
    def locked(self) -> bool:
        return self.locked_at is not None

    @property
    def published(self) -> bool:
        return self.published_at is not None


@dataclass(frozen=True)
class Card:
    judge_sub: str
    judge_name: str
    appearance: int
    liquor: int
    aroma: int
    taste: int
    tags: list[str]
    note: str
    updated_at: datetime

    @property
    def scores(self) -> dict[str, int]:
        return {key: getattr(self, key) for key in tcvn.KEYS}

    @property
    def total(self) -> Decimal:
        return tcvn.total({key: tcvn.raw(half) for key, half in self.scores.items()})


@dataclass(frozen=True)
class Row:
    """A session with its cards and, when there is at least one card, its panel."""
    session: Session
    cards: list[Card]
    panel: tcvn.Panel | None

    @property
    def status(self) -> str:
        return tcvn.status(len(self.cards), self.session.locked)


@dataclass(frozen=True)
class Filter:
    status: str = ""
    grade: str = ""
    product: str = ""
    date_from: date | None = None
    date_to: date | None = None


COLUMNS = ("htx_code, id, lot_id, lot_code, product, batch_code, check_type, tea_grams, water_ml, water_temp_c, "
           "steep_seconds, water_source, blind, cupped_on, locked_at, locked_by, summary, published_at, published_by, "
           "public_code, share_with_farmers, created_by, created_by_name, created_at")
CARD_COLUMNS = "judge_sub, judge_name, appearance, liquor, aroma, taste, tags, note, updated_at"


def connect(url: str) -> psycopg.Connection:
    # Autocommit: each `with conn.transaction()` below is the whole transaction, and reads take no lock.
    return psycopg.connect(url, autocommit=True, options="-c search_path=app_tea_cupping")


def _sessions(conn, where: str, params: Sequence, tail: str = "") -> list[Session]:
    with conn.cursor(row_factory=class_row(Session)) as cur:
        return cur.execute(f"SELECT {COLUMNS} FROM sessions WHERE {where} {tail}", params).fetchall()


def _cards_by_session(conn, htx: str, ids: Sequence[int]) -> dict[int, list[Card]]:
    out: dict[int, list[Card]] = {i: [] for i in ids}
    if not ids:
        return out
    with conn.cursor() as cur:
        rows = cur.execute(f"SELECT session_id, {CARD_COLUMNS} FROM cards WHERE htx_code = %s AND session_id = ANY(%s) "
                           "ORDER BY updated_at, judge_sub", (htx, list(ids))).fetchall()
    for session_id, *values in rows:
        out[session_id].append(Card(*values))
    return out


def _rows(conn, htx: str, sessions: Sequence[Session]) -> list[Row]:
    by = _cards_by_session(conn, htx, [s.id for s in sessions])
    return [Row(s, by[s.id], tcvn.panel([c.scores for c in by[s.id]])) for s in sessions]


# ---------- Sessions ----------

def create_session(conn, htx: str, *, lot_id: str, lot_code: str, product: str, batch_code: str, check_type: str,
                   tea_grams: Decimal, water_ml: int, water_temp_c: int, steep_seconds: int, water_source: str,
                   blind: bool, cupped_on: date, created_by: str, created_by_name: str) -> int:
    return conn.execute(
        """INSERT INTO sessions (htx_code, lot_id, lot_code, product, batch_code, check_type, tea_grams, water_ml,
                                 water_temp_c, steep_seconds, water_source, blind, cupped_on, created_by, created_by_name)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
        (htx, lot_id, lot_code, product, batch_code, check_type, tea_grams, water_ml, water_temp_c, steep_seconds,
         water_source, blind, cupped_on, created_by, created_by_name)).fetchone()[0]


def get_session(conn, htx: str, session_id: int) -> Session | None:
    found = _sessions(conn, "htx_code = %s AND id = %s", (htx, session_id))
    return found[0] if found else None


def get_row(conn, htx: str, session_id: int) -> Row | None:
    session = get_session(conn, htx, session_id)
    return _rows(conn, htx, [session])[0] if session else None


def lot_ids_with_session(conn, htx: str) -> set[str]:
    return {r[0] for r in conn.execute("SELECT DISTINCT lot_id FROM sessions WHERE htx_code = %s", (htx,)).fetchall()}


def products(conn, htx: str, locked_only: bool = False) -> list[str]:
    extra = " AND locked_at IS NOT NULL" if locked_only else ""
    return [r[0] for r in conn.execute(
        f"SELECT DISTINCT product FROM sessions WHERE htx_code = %s AND product <> ''{extra} ORDER BY product", (htx,)).fetchall()]


def list_rows(conn, htx: str, f: Filter) -> list[Row]:
    where, params = ["htx_code = %s"], [htx]
    if f.product:
        where.append("product = %s")
        params.append(f.product)
    if f.date_from:
        where.append("cupped_on >= %s")
        params.append(f.date_from)
    if f.date_to:
        where.append("cupped_on <= %s")
        params.append(f.date_to)
    rows = _rows(conn, htx, _sessions(conn, " AND ".join(where), params, f"ORDER BY cupped_on DESC, id DESC LIMIT {MAX_ROWS}"))
    if f.status:
        rows = [r for r in rows if r.status == f.status]
    if f.grade:  # only a locked session has a grade
        rows = [r for r in rows if r.session.locked and r.panel and r.panel.grade.key == f.grade]
    return rows


# ---------- Cards ----------

def upsert_card(conn, htx: str, session_id: int, sub: str, name: str, scores: dict[str, int], tags: Sequence[str],
                note: str) -> str:
    with conn.transaction():
        found = conn.execute("SELECT locked_at FROM sessions WHERE htx_code = %s AND id = %s FOR SHARE",
                             (htx, session_id)).fetchone()
        if found is None:
            return NOT_FOUND
        if found[0] is not None:
            return LOCKED
        conn.execute(
            """INSERT INTO cards (htx_code, session_id, judge_sub, judge_name, appearance, liquor, aroma, taste, tags, note)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (htx_code, session_id, judge_sub) DO UPDATE SET judge_name = EXCLUDED.judge_name,
                 appearance = EXCLUDED.appearance, liquor = EXCLUDED.liquor, aroma = EXCLUDED.aroma,
                 taste = EXCLUDED.taste, tags = EXCLUDED.tags, note = EXCLUDED.note, updated_at = now()""",
            (htx, session_id, sub, name, scores["appearance"], scores["liquor"], scores["aroma"], scores["taste"],
             list(tags), note))
    return "ok"


def delete_card(conn, htx: str, session_id: int, sub: str) -> str:
    with conn.transaction():
        found = conn.execute("SELECT locked_at FROM sessions WHERE htx_code = %s AND id = %s FOR SHARE",
                             (htx, session_id)).fetchone()
        if found is None:
            return NOT_FOUND
        if found[0] is not None:
            return LOCKED
        conn.execute("DELETE FROM cards WHERE htx_code = %s AND session_id = %s AND judge_sub = %s", (htx, session_id, sub))
    return "ok"


# ---------- Lock, publish ----------

def _locked_row(conn, htx: str, session_id: int):
    return conn.execute("SELECT locked_at, published_at, public_code FROM sessions WHERE htx_code = %s AND id = %s FOR UPDATE",
                        (htx, session_id)).fetchone()


def lock(conn, htx: str, session_id: int, sub: str, summary: str) -> str:
    with conn.transaction():
        found = _locked_row(conn, htx, session_id)
        if found is None:
            return NOT_FOUND
        if found[0] is not None:
            return LOCKED
        if not conn.execute("SELECT 1 FROM cards WHERE htx_code = %s AND session_id = %s LIMIT 1", (htx, session_id)).fetchone():
            return NO_CARDS
        conn.execute("UPDATE sessions SET locked_at = now(), locked_by = %s, summary = %s WHERE htx_code = %s AND id = %s",
                     (sub, summary, htx, session_id))
    return "ok"


def unlock(conn, htx: str, session_id: int) -> str:
    with conn.transaction():
        found = _locked_row(conn, htx, session_id)
        if found is None:
            return NOT_FOUND
        if found[1] is not None:
            return PUBLISHED
        if found[0] is None:
            return NOT_LOCKED
        conn.execute("UPDATE sessions SET locked_at = NULL, locked_by = NULL WHERE htx_code = %s AND id = %s", (htx, session_id))
    return "ok"


def new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))


def publish(conn, htx: str, session_id: int, sub: str) -> str:
    for _ in range(5):  # a clash on the unique code is astronomically unlikely, but retry rather than fail
        try:
            with conn.transaction():
                found = _locked_row(conn, htx, session_id)
                if found is None:
                    return NOT_FOUND
                if found[0] is None:
                    return NOT_LOCKED
                conn.execute(
                    "UPDATE sessions SET published_at = now(), published_by = %s, public_code = COALESCE(public_code, %s) "
                    "WHERE htx_code = %s AND id = %s", (sub, new_code(), htx, session_id))
            return "ok"
        except UniqueViolation:
            continue
    raise RuntimeError("could not generate a public code")


def unpublish(conn, htx: str, session_id: int) -> str:
    with conn.transaction():
        found = _locked_row(conn, htx, session_id)
        if found is None:
            return NOT_FOUND
        conn.execute("UPDATE sessions SET published_at = NULL, published_by = NULL WHERE htx_code = %s AND id = %s",
                     (htx, session_id))
    return "ok"


def set_share(conn, htx: str, session_id: int, share: bool) -> str:
    with conn.transaction():
        found = _locked_row(conn, htx, session_id)
        if found is None:
            return NOT_FOUND
        if found[0] is None:
            return NOT_LOCKED
        conn.execute("UPDATE sessions SET share_with_farmers = %s WHERE htx_code = %s AND id = %s", (share, htx, session_id))
    return "ok"


# ---------- Trend, public, farmer ----------

def trend_rows(conn, htx: str, product: str, limit: int = 10) -> list[Row]:
    """The last `limit` locked sessions of a product, oldest first."""
    sessions = _sessions(conn, "htx_code = %s AND product = %s AND locked_at IS NOT NULL", (htx, product),
                         f"ORDER BY cupped_on DESC, id DESC LIMIT {int(limit)}")
    return _rows(conn, htx, sessions[::-1])


def previous_means(conn, htx: str, session: Session, count: int = tcvn.DROP_PREVIOUS) -> list[dict[str, Decimal]]:
    """Panel means of the last `count` locked sessions of the same product before this one (cupped_on, then id)."""
    before = _sessions(conn, "htx_code = %s AND product = %s AND locked_at IS NOT NULL AND (cupped_on, id) < (%s, %s)",
                       (htx, session.product, session.cupped_on, session.id), f"ORDER BY cupped_on DESC, id DESC LIMIT {int(count)}")
    return [r.panel.means for r in _rows(conn, htx, before) if r.panel]


def public_row(conn, htx: str, code: str) -> Row | None:
    found = _sessions(conn, "htx_code = %s AND public_code = %s AND published_at IS NOT NULL", (htx, code))
    return _rows(conn, htx, found)[0] if found else None


def shared_results(conn, htx: str, lot_ids: Sequence[str]) -> dict[str, Row]:
    """For each lot, its newest locked session that the HTX shares with farmers."""
    if not lot_ids:
        return {}
    sessions = _sessions(conn, "htx_code = %s AND lot_id = ANY(%s) AND locked_at IS NOT NULL AND share_with_farmers",
                         (htx, list(lot_ids)), "ORDER BY cupped_on DESC, id DESC")
    newest: dict[str, Session] = {}
    for s in sessions:
        newest.setdefault(s.lot_id, s)
    rows = _rows(conn, htx, list(newest.values()))
    return {r.session.lot_id: r for r in rows}
