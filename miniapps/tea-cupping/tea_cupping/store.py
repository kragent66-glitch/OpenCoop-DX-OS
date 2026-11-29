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
FORBIDDEN = "forbidden"
REFUSALS = (NOT_FOUND, LOCKED, PUBLISHED, NO_CARDS, NOT_LOCKED, FORBIDDEN)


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
    flavor_text: str = ""
    flavor_draft: str = ""
    flavor_draft_source: str = ""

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
           "public_code, share_with_farmers, created_by, created_by_name, created_at, flavor_text, flavor_draft, "
           "flavor_draft_source")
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
        # The flavour text described the old result: scores may change before the next lock.
        conn.execute("UPDATE sessions SET locked_at = NULL, locked_by = NULL, flavor_text = '', flavor_draft = '', "
                     "flavor_draft_source = '' WHERE htx_code = %s AND id = %s", (htx, session_id))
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


# ---------- Lot info for sessions made from an AI proposal ----------

def fill_lot_info(conn, htx: str, lots) -> int:
    """Sets lot code and product on sessions that were created without them (core lots: objects with id, lot_code, commodity).

    Costs one cheap SELECT when nothing is missing, else one UPDATE for all lots.
    """
    if not lots or not sessions_missing_lot_info(conn, htx):
        return 0
    return conn.execute(
        """UPDATE sessions s SET lot_code = l.code, product = l.product
           FROM unnest(%s::text[], %s::text[], %s::text[]) AS l(id, code, product)
           WHERE s.htx_code = %s AND s.lot_id = l.id AND s.lot_code = ''""",
        ([lot.id for lot in lots], [lot.lot_code[:64] for lot in lots], [lot.commodity[:120] for lot in lots], htx)).rowcount


def sessions_missing_lot_info(conn, htx: str) -> bool:
    return conn.execute("SELECT 1 FROM sessions WHERE htx_code = %s AND lot_code = '' LIMIT 1", (htx,)).fetchone() is not None


# ---------- AI: suggestions and approved actions ----------

def recheck_candidates(conn, htx: str, since: date) -> list[tuple[Session, str]]:
    """Locked sessions cupped since `since` whose aroma or taste fell (tcvn.drop_alert) and whose lot has no newer session.

    Three queries whatever the number of sessions (it runs on every home page).
    """
    locked = _rows(conn, htx, _sessions(conn, "htx_code = %s AND locked_at IS NOT NULL", (htx,),
                                        f"ORDER BY cupped_on DESC, id DESC LIMIT {MAX_ROWS}"))
    newest_of_lot = dict(conn.execute("SELECT lot_id, max(id) FROM sessions WHERE htx_code = %s GROUP BY lot_id",
                                      (htx,)).fetchall())
    found = []
    for index, row in enumerate(locked):
        s = row.session
        if s.cupped_on < since or newest_of_lot.get(s.lot_id) != s.id or not row.panel:
            continue  # a session created after it means the lot is being rechecked
        earlier = [r for r in locked[index + 1:] if r.session.product == s.product][:tcvn.DROP_PREVIOUS]
        alert = tcvn.drop_alert(row.panel.means, [r.panel.means for r in earlier if r.panel])
        if alert:
            found.append((s, alert))
    return found


DUPLICATE = "duplicate"


def _lock_lot(conn, htx: str, lot_id: str) -> None:
    """Serialises the approved AI actions of one lot until the transaction ends (two approvals at once make one session)."""
    conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"tea-cupping:{htx}:{lot_id}",))


def create_session_for_new_lot(conn, htx: str, lot_id: str, **values) -> int | str:
    """The approved 'session.create': only when the lot still has no session."""
    with conn.transaction():
        _lock_lot(conn, htx, lot_id)
        if conn.execute("SELECT 1 FROM sessions WHERE htx_code = %s AND lot_id = %s LIMIT 1", (htx, lot_id)).fetchone():
            return DUPLICATE
        return create_session(conn, htx, lot_id=lot_id, **values)


def recheck_session(conn, htx: str, session_id: int, cupped_on: date, created_by: str, created_by_name: str) -> int | str:
    """A new 'dinh_ky' session for the lot of a locked session, with the same brewing conditions; refused when the lot
    already has a newer session (an old proposal approved late)."""
    with conn.transaction():
        old = get_session(conn, htx, session_id)
        if old is None:
            return NOT_FOUND
        _lock_lot(conn, htx, old.lot_id)
        # Read again under a row lock: the manager may have reopened it meanwhile.
        conn.execute("SELECT 1 FROM sessions WHERE htx_code = %s AND id = %s FOR SHARE", (htx, session_id))
        old = get_session(conn, htx, session_id)
        if not old.locked:
            return NOT_LOCKED
        if conn.execute("SELECT 1 FROM sessions WHERE htx_code = %s AND lot_id = %s AND id > %s LIMIT 1",
                        (htx, old.lot_id, old.id)).fetchone():  # created after it: an old proposal approved late
            return DUPLICATE
        return _recheck_insert(conn, htx, old, cupped_on, created_by, created_by_name)


def _recheck_insert(conn, htx: str, old: Session, cupped_on: date, created_by: str, created_by_name: str) -> int:
    return create_session(conn, htx, lot_id=old.lot_id, lot_code=old.lot_code, product=old.product,
                          batch_code=old.batch_code, check_type="dinh_ky", tea_grams=old.tea_grams, water_ml=old.water_ml,
                          water_temp_c=old.water_temp_c, steep_seconds=old.steep_seconds, water_source=old.water_source,
                          blind=old.blind, cupped_on=cupped_on, created_by=created_by, created_by_name=created_by_name)


# ---------- Flavour text ----------

def set_flavor_draft(conn, htx: str, session_id: int, text: str, source: str) -> str:
    with conn.transaction():
        found = _locked_row(conn, htx, session_id)
        if found is None:
            return NOT_FOUND
        if found[0] is None:
            return NOT_LOCKED
        conn.execute("UPDATE sessions SET flavor_draft = %s, flavor_draft_source = %s WHERE htx_code = %s AND id = %s",
                     (text[:800], source, htx, session_id))
    return "ok"


def save_flavor(conn, htx: str, session_id: int, text: str) -> str:
    with conn.transaction():
        found = _locked_row(conn, htx, session_id)
        if found is None:
            return NOT_FOUND
        if found[0] is None:
            return NOT_LOCKED
        conn.execute("UPDATE sessions SET flavor_text = %s, flavor_draft = '', flavor_draft_source = '' "
                     "WHERE htx_code = %s AND id = %s", (text, htx, session_id))
    return "ok"


# ---------- Photos ----------

@dataclass(frozen=True)
class Photo:
    id: int
    session_id: int
    kind: str
    caption: str
    width: int
    height: int
    uploaded_by: str
    uploaded_by_name: str
    created_at: datetime


PHOTO_COLUMNS = "id, session_id, kind, caption, width, height, uploaded_by, uploaded_by_name, created_at"
TOO_MANY = "toomany"


def list_photos(conn, htx: str, session_id: int, kinds: Sequence[str] | None = None) -> list[Photo]:
    where, params = "htx_code = %s AND session_id = %s", [htx, session_id]
    if kinds is not None:
        where += " AND kind = ANY(%s)"
        params.append(list(kinds))
    with conn.cursor(row_factory=class_row(Photo)) as cur:
        return cur.execute(f"SELECT {PHOTO_COLUMNS} FROM photos WHERE {where} ORDER BY created_at, id", params).fetchall()


def add_photo(conn, htx: str, session_id: int, kind: str, caption: str, data: bytes, width: int, height: int,
              sub: str, name: str, limit: int) -> int | str:
    with conn.transaction():
        found = conn.execute("SELECT locked_at FROM sessions WHERE htx_code = %s AND id = %s FOR UPDATE",
                             (htx, session_id)).fetchone()
        if found is None:
            return NOT_FOUND
        if found[0] is not None:
            return LOCKED
        count = conn.execute("SELECT count(*) FROM photos WHERE htx_code = %s AND session_id = %s", (htx, session_id)).fetchone()[0]
        if count >= limit:
            return TOO_MANY
        return conn.execute(
            """INSERT INTO photos (htx_code, session_id, kind, caption, data, width, height, uploaded_by, uploaded_by_name)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
            (htx, session_id, kind, caption, data, width, height, sub, name)).fetchone()[0]


def photo_data(conn, htx: str, session_id: int, photo_id: int) -> tuple[bytes, str, str] | None:
    """(the JPEG, its kind, who uploaded it), so the caller can apply the blind-cupping rule."""
    found = conn.execute("SELECT data, kind, uploaded_by FROM photos WHERE htx_code = %s AND session_id = %s AND id = %s",
                         (htx, session_id, photo_id)).fetchone()
    return (bytes(found[0]), found[1], found[2]) if found else None


def delete_photo(conn, htx: str, session_id: int, photo_id: int, sub: str, any_owner: bool) -> str:
    """The uploader, or a manager (any_owner), deletes a photo while the session is open."""
    with conn.transaction():
        found = conn.execute("SELECT locked_at FROM sessions WHERE htx_code = %s AND id = %s FOR UPDATE",
                             (htx, session_id)).fetchone()
        if found is None:
            return NOT_FOUND
        photo = conn.execute("SELECT uploaded_by FROM photos WHERE htx_code = %s AND session_id = %s AND id = %s",
                             (htx, session_id, photo_id)).fetchone()
        if photo is None:
            return NOT_FOUND
        if found[0] is not None:
            return LOCKED
        if not any_owner and photo[0] != sub:
            return FORBIDDEN
        conn.execute("DELETE FROM photos WHERE htx_code = %s AND id = %s", (htx, photo_id))
    return "ok"


def public_photo(conn, htx: str, code: str, photo_id: int, kinds: Sequence[str]) -> bytes | None:
    """A sample photo of a published sheet, found by the sheet's public code."""
    found = conn.execute(
        """SELECT p.data FROM photos p JOIN sessions s ON s.htx_code = p.htx_code AND s.id = p.session_id
           WHERE p.htx_code = %s AND s.public_code = %s AND s.published_at IS NOT NULL AND p.id = %s AND p.kind = ANY(%s)""",
        (htx, code, photo_id, list(kinds))).fetchone()
    return bytes(found[0]) if found else None
