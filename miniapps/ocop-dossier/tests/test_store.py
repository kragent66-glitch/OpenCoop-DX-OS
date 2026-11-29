# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import psycopg
import pytest
from datetime import date

from ocop_dossier import criteria, store
from ocop_dossier.store import Refusal

DEADLINE = date(2030, 10, 30)


def make(conn, htx="TC", name="Trà Móc Câu"):
    return store.create_dossier(conn, htx, name, "lan_dau", DEADLINE, "kc-officer")


def test_create_adds_nine_document_rows(db):
    dossier_id = make(db)
    docs = store.list_documents(db, "TC", dossier_id)[dossier_id]
    assert sorted(docs) == sorted(d.key for d in criteria.DOCUMENTS) and not any(d.has_doc for d in docs.values())
    dossier = store.get_dossier(db, "TC", dossier_id)
    assert dossier.criteria_version == "qd-26-2026" and dossier.status == "Nháp" and dossier.story == ""


def test_other_htx_sees_nothing(db):
    dossier_id = make(db)
    assert store.get_dossier(db, "LB", dossier_id) is None
    assert store.list_dossiers(db, "LB") == []
    assert store.list_documents(db, "LB") == {} and store.list_scores(db, "LB") == {}
    assert store.save_story(db, "LB", dossier_id, "x") is Refusal.NOT_FOUND
    assert store.save_part_scores(db, "LB", dossier_id, [("A1", 8, "")], "u") is Refusal.NOT_FOUND
    assert store.lock_scores(db, "LB", dossier_id, "u") is Refusal.NOT_FOUND
    assert store.get_dossier(db, "TC", dossier_id).story == ""


def test_score_upsert_and_delete(db):
    dossier_id = make(db)
    assert store.save_part_scores(db, "TC", dossier_id, [("A1", 4, "ghi chú")], "u1") is None
    assert store.save_part_scores(db, "TC", dossier_id, [("A1", 8, "")], "u2") is None
    assert store.list_scores(db, "TC", dossier_id)[dossier_id]["A1"].points == 8
    assert store.save_part_scores(db, "TC", dossier_id, [("A1", None, "")], "u2") is None
    assert store.list_scores(db, "TC", dossier_id) == {}


def test_lock_unlock_finalise_rules(db):
    dossier_id = make(db)
    assert store.finalise(db, "TC", dossier_id, "m") is Refusal.NOT_LOCKED
    assert store.lock_scores(db, "TC", dossier_id, "m") is None
    assert store.save_part_scores(db, "TC", dossier_id, [("A1", 8, "")], "u") is Refusal.LOCKED
    assert store.save_story(db, "TC", dossier_id, "vẫn sửa được") is None  # only the scores are frozen
    assert store.unlock_scores(db, "TC", dossier_id) is None
    assert store.lock_scores(db, "TC", dossier_id, "m") is None
    assert store.finalise(db, "TC", dossier_id, "m") is None
    for refusal in (store.save_story(db, "TC", dossier_id, "x"), store.unlock_scores(db, "TC", dossier_id),
                    store.save_part_scores(db, "TC", dossier_id, [("A1", 8, "")], "u"),
                    store.save_document(db, "TC", dossier_id, "vietgap", True, "", None, None, "", "u"),
                    store.save_snapshot(db, "TC", dossier_id, {}, "u")):
        assert refusal is Refusal.FINALISED
    assert store.get_dossier(db, "TC", dossier_id).status == "Đã hoàn tất"


def test_database_checks(db):
    dossier_id = make(db)
    with pytest.raises(psycopg.errors.CheckViolation):
        store.save_document(db, "TC", dossier_id, "vietgap", True, "", date(2030, 5, 2), date(2030, 5, 1), "", "u")
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("UPDATE dossiers SET finalised_at = now() WHERE id = %s", (dossier_id,))
    with pytest.raises(psycopg.errors.CheckViolation):
        store.save_part_scores(db, "TC", dossier_id, [("A1", -1, "")], "u")
