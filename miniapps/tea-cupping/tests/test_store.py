# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from datetime import date

import psycopg
import pytest
from conftest import add_card, add_session

from tea_cupping import store, tcvn


def test_one_card_per_judge_and_upsert(db):
    sid = add_session(db)
    add_card(db, sid, scores=(8, 8, 8, 8), note="đầu")
    add_card(db, sid, scores=(10, 10, 10, 10), note="sau")
    add_card(db, sid, sub="kc-2", name="Hai", scores=(6, 6, 6, 6))
    row = store.get_row(db, "TC", sid)
    assert len(row.cards) == 2 and row.cards[0].note == "sau" and row.cards[0].appearance == 10
    assert row.panel.means["appearance"] == 4 and row.status == "dang"


def test_db_rejects_out_of_range_scores_and_bad_codes(db):
    sid = add_session(db)
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("INSERT INTO cards (htx_code, session_id, judge_sub, appearance, liquor, aroma, taste) "
                   "VALUES ('TC', %s, 'x', 11, 2, 2, 2)", (sid,))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("UPDATE sessions SET public_code = 'abc' WHERE id = %s", (sid,))
    with pytest.raises(psycopg.errors.CheckViolation):  # published without being locked
        db.execute("UPDATE sessions SET published_at = now(), public_code = 'ABCDEFGHJK' WHERE id = %s", (sid,))


def test_lock_unlock_publish_cycle(db):
    sid = add_session(db)
    assert store.lock(db, "TC", sid, "m", "ok") == store.NO_CARDS
    add_card(db, sid)
    assert store.lock(db, "TC", sid, "m", "Lô đẹp") == "ok"
    assert store.lock(db, "TC", sid, "m", "") == store.LOCKED
    assert store.upsert_card(db, "TC", sid, "kc-3", "Ba", dict.fromkeys(tcvn.KEYS, 6), [], "") == store.LOCKED
    assert store.delete_card(db, "TC", sid, "kc-officer-1") == store.LOCKED
    assert store.publish(db, "TC", sid, "m") == "ok"
    code = store.get_session(db, "TC", sid).public_code
    assert len(code) == 10 and set(code) <= set(store.CODE_ALPHABET)
    assert store.unlock(db, "TC", sid) == store.PUBLISHED
    assert store.unpublish(db, "TC", sid) == "ok"
    assert store.public_row(db, "TC", code) is None
    assert store.publish(db, "TC", sid, "m") == "ok" and store.get_session(db, "TC", sid).public_code == code
    assert store.unpublish(db, "TC", sid) == "ok" and store.unlock(db, "TC", sid) == "ok"
    assert store.publish(db, "TC", sid, "m") == store.NOT_LOCKED
    assert store.set_share(db, "TC", sid, True) == store.NOT_LOCKED


def test_everything_is_scoped_to_the_htx(db):
    sid = add_session(db)
    add_card(db, sid)
    assert store.get_session(db, "LB", sid) is None
    assert store.lock(db, "LB", sid, "m", "") == store.NOT_FOUND
    assert store.upsert_card(db, "LB", sid, "x", "x", dict.fromkeys(tcvn.KEYS, 6), [], "") == store.NOT_FOUND
    assert store.list_rows(db, "LB", store.Filter()) == []
    assert store.lot_ids_with_session(db, "LB") == set()


def test_list_filters(db):
    a = add_session(db, lot_id="a", product="Chè A", cupped_on=date(2030, 5, 1))
    b = add_session(db, lot_id="b", product="Chè B", cupped_on=date(2030, 5, 3))
    c = add_session(db, lot_id="c", product="Chè A", cupped_on=date(2030, 5, 5))
    add_card(db, b, scores=(10, 10, 10, 10))
    add_card(db, c, scores=(2, 2, 2, 2))
    store.lock(db, "TC", b, "m", "")
    store.lock(db, "TC", c, "m", "")
    ids = lambda **kw: [r.session.id for r in store.list_rows(db, "TC", store.Filter(**kw))]  # noqa: E731
    assert ids() == [c, b, a]
    assert ids(status="cho") == [a] and ids(status="chot") == [c, b] and ids(status="dang") == []
    assert ids(grade="tot") == [b] and ids(grade="hong") == [c]
    assert ids(product="Chè A") == [c, a]
    assert ids(date_from=date(2030, 5, 2), date_to=date(2030, 5, 4)) == [b]
    assert store.products(db, "TC") == ["Chè A", "Chè B"]


def test_trend_previous_and_shared(db):
    ids = []
    for day in range(1, 6):
        sid = add_session(db, lot_id=f"l{day}", cupped_on=date(2030, 5, day))
        add_card(db, sid, scores=(8, 8, 2 * day, 8))
        store.lock(db, "TC", sid, "m", "")
        ids.append(sid)
    other = add_session(db, lot_id="x", product="Chè khác")
    add_card(db, other)
    store.lock(db, "TC", other, "m", "")
    rows = store.trend_rows(db, "TC", "Chè Tân Cương", limit=4)
    assert [r.session.id for r in rows] == ids[1:]  # oldest first
    prev = store.previous_means(db, "TC", store.get_session(db, "TC", ids[4]))
    assert [m["aroma"] for m in prev] == [4, 3, 2]
    assert store.previous_means(db, "TC", store.get_session(db, "TC", ids[1])) != [] and len(
        store.previous_means(db, "TC", store.get_session(db, "TC", ids[1]))) == 1
    store.set_share(db, "TC", ids[2], True)
    assert list(store.shared_results(db, "TC", ["l3", "l4", "zz"])) == ["l3"]
    assert store.shared_results(db, "LB", ["l3"]) == {}
