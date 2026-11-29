# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import base64
import json
from datetime import timedelta

import pytest
from conftest import bearer
from test_pages import MANAGER, OFFICER, OTHER_MANAGER, TODAY, client, core, create, fixed_today  # noqa: F401  (fixtures)

from ocop_dossier import assistant, scoring, store
from ocop_dossier.core_client import CoreNumbers

AGENT = bearer(sub="kc-agent", roles=("agent",), name="")
REMIND = "/agent/actions/dossier-remind"
STORY = ("Vùng chè của hợp tác xã nằm trên đồi thoải, sáng có sương. Bà con hái búp bằng tay từ sớm và sao ngay trong ngày "
         "trên chảo gang.\n\nHợp tác xã có 42 hộ xã viên cùng chăm sóc nương chè, chia sẻ kinh nghiệm sao chè qua nhiều năm.")


def acting(sub="kc-approver", htx="TC", role="manager") -> dict:
    claims = {"sub": "service-account-dxos-apps-actor", "azp": "dxos-apps-actor"}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return {"Authorization": f"Bearer h.{payload}.s", "X-DXOS-Acting-Sub": sub, "X-DXOS-Acting-Role": role,
            "X-DXOS-Acting-Htx": htx}


def doc(key, expires):
    return scoring.Document(key, has_doc=True, expires_on=expires)


# ---------- Rules ----------

def test_deadline_steps():
    day = TODAY
    assert assistant.deadline_kind(day + timedelta(days=46), day) is None
    assert assistant.deadline_kind(day + timedelta(days=45), day) == "deadline_45"
    assert assistant.deadline_kind(day + timedelta(days=16), day) == "deadline_45"
    assert assistant.deadline_kind(day + timedelta(days=15), day) == "deadline_15"
    assert assistant.deadline_kind(day - timedelta(days=1), day) is None


def test_reminders_due_covers_deadline_and_documents():
    docs = {"vietgap": doc("vietgap", TODAY - timedelta(days=1)), "attp": doc("attp", TODAY + timedelta(days=30))}
    tips = assistant.reminders_due(product="Trà", deadline=TODAY + timedelta(days=10), docs=docs, today=TODAY, locked=False)
    assert [(t.kind, t.doc_key) for t in tips] == [("deadline_15", ""), ("doc_expired", "vietgap"), ("doc_expiring", "attp")]
    assert "còn 10 ngày" in tips[0].text and "Còn thiếu" in tips[0].text
    locked = assistant.reminders_due(product="Trà", deadline=TODAY + timedelta(days=10), docs=docs, today=TODAY, locked=True)
    assert [t.kind for t in locked] == ["doc_expired", "doc_expiring"]


@pytest.mark.parametrize("text, ok", [
    (STORY, True),
    (STORY.replace("42", "99"), False),
    (STORY + " Giá cả phải chăng.", False),
    (STORY + " Sản phẩm hướng tới bốn sao.", False),
    (STORY + " Uống chè chữa bệnh.", False),
    (STORY + " Đạt OCOP.", False),
    ("Ngắn quá.", False),
])
def test_guard(text, ok):
    assert assistant.acceptable(text, {"42"}) is ok


def test_facts_and_template_use_only_core_numbers():
    numbers = CoreNumbers(htx_name="HTX Tân Cương", households=42, parcels=118, area_ha=__import__("decimal").Decimal("36.40"))
    prompt, allowed = assistant.story_facts("Trà Móc Câu", numbers)
    assert "36,4 ha" in prompt and {"42", "118", "36,4"} <= allowed
    template = assistant.story_template("Trà Móc Câu", numbers)
    assert "HTX Tân Cương" in template and "42 hộ xã viên" in template and "[Vùng trà" in template
    assert "[Vùng trà" in assistant.story_template("Trà", None)


# ---------- Pages ----------

def test_tips_show_on_evidence_and_gaps(client, db, core):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/documents/vietgap", headers=OFFICER,
                data={"has_doc": "1", "expires_on": (TODAY + timedelta(days=20)).isoformat()})
    for tab in ("evidence", "gaps"):
        html = client.get(f"/dossiers/{dossier_id}/{tab}", headers=OFFICER).text
        assert "Trợ lý AI gợi ý" in html and "hết hạn ngày" in html and "chưa tải bản scan" in html
    assert "Soạn nháp bằng AI" in client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text


def test_ai_story_is_a_draft_until_saved(client, db, core, monkeypatch):
    dossier_id = create(client)
    seen = {}
    monkeypatch.setattr(assistant, "ask", lambda auth, prompt, allowed: seen.update(prompt=prompt) or STORY)
    response = client.post(f"/dossiers/{dossier_id}/story/draft", headers=OFFICER)
    assert response.status_code == 303 and "notice=draft_ai" in response.headers["location"]
    d = store.get_dossier(db, "TC", dossier_id)
    assert (d.story, d.story_draft, d.story_draft_source) == ("", STORY, "ai") and "Sản phẩm: Trà Móc Câu." in seen["prompt"]
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert "AI soạn nháp — cần đọc lại trước khi lưu" in html and "sương" in html
    assert "sương" not in client.get(f"/dossiers/{dossier_id}/print", headers=OFFICER).text
    client.post(f"/dossiers/{dossier_id}/story", headers=OFFICER, data={"story": "Đã sửa."})
    d = store.get_dossier(db, "TC", dossier_id)
    assert (d.story, d.story_draft, d.story_draft_source) == ("Đã sửa.", "", "")


def test_model_down_gives_the_template(client, db, core, monkeypatch):
    dossier_id = create(client)

    def down(*a):
        raise assistant.LlmError("down")

    monkeypatch.setattr(assistant, "ask", down)
    response = client.post(f"/dossiers/{dossier_id}/story/draft", headers=OFFICER)
    assert "notice=draft_mau" in response.headers["location"]
    d = store.get_dossier(db, "TC", dossier_id)
    assert d.story_draft_source == "mau" and "[Vùng trà" in d.story_draft


def test_story_draft_isolation_and_finalised(client, db, core, monkeypatch):
    monkeypatch.setattr(assistant, "ask", lambda *a: STORY)
    dossier_id = create(client)
    assert client.post(f"/dossiers/{dossier_id}/story/draft", headers=OTHER_MANAGER).status_code == 404
    db.execute("UPDATE dossiers SET score_locked_at = now(), finalised_at = now()")
    assert client.post(f"/dossiers/{dossier_id}/story/draft", headers=OFFICER).status_code == 409


# ---------- Agent ----------

def expiring_dossier(client):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/documents/attp", headers=OFFICER,
                data={"has_doc": "1", "expires_on": (TODAY + timedelta(days=20)).isoformat()})
    return dossier_id


def test_suggestions_need_the_agent_role_and_skip_accepted_ones(client, db, core):
    assert client.get("/agent/suggestions").status_code == 401
    assert client.get("/agent/suggestions", headers=MANAGER).status_code == 403
    dossier_id = expiring_dossier(client)
    [s] = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert s["action"] == "dossier.remind"
    assert s["payload"] == {"dossier_id": dossier_id, "kind": "doc_expiring", "doc_key": "attp"}
    assert s["labels"] == {"product_name": "Trà Móc Câu"} and "hết hạn ngày" in s["reason_vi"]
    done = client.post(REMIND, headers=acting(), json=s["payload"])
    assert done.status_code == 200 and done.json()["reminder_id"]
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}
    again = client.post(REMIND, headers=acting(), json=s["payload"])
    assert (again.status_code, again.json()) == (409, {"message_vi": "Việc này đã có trong danh sách của hồ sơ."})
    assert client.get("/agent/suggestions", headers=bearer(htx="LB", roles=("agent",))).json() == {"suggestions": []}


def test_accepted_reminder_is_a_to_do_that_can_be_finished(client, db, core):
    dossier_id = expiring_dossier(client)
    client.post(REMIND, headers=acting(sub="kc-officer-7", role="officer"),
                json={"dossier_id": dossier_id, "kind": "doc_expiring", "doc_key": "attp"})
    html = client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text
    assert "Việc đã duyệt cần làm" in html and "Đã làm xong" in html
    [r] = store.list_reminders(db, "TC", dossier_id)
    assert r.approved_by == "kc-officer-7"
    assert client.post(f"/dossiers/{dossier_id}/reminders/{r.id}/done", headers=OTHER_MANAGER).status_code == 404
    assert client.post(f"/dossiers/{dossier_id}/reminders/{r.id}/done", headers=OFFICER).status_code == 303
    assert client.post(f"/dossiers/{dossier_id}/reminders/{r.id}/done", headers=OFFICER).status_code == 404
    assert "Đã xong" in client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text


@pytest.mark.parametrize("change", [
    {"dossier_id": "1"}, {"dossier_id": True}, {"dossier_id": 2 ** 63}, {"kind": []}, {"kind": "other"}, {"doc_key": 5},
    {"doc_key": ""}, {"extra": 1},
])
def test_action_refuses_bad_payloads(client, db, core, change):
    dossier_id = expiring_dossier(client)
    body = {"dossier_id": dossier_id, "kind": "doc_expiring", "doc_key": "attp", **change}
    response = client.post(REMIND, headers=acting(), json=body)
    assert response.status_code == 400 and response.json()["message_vi"]
    assert store.list_reminders(db, "TC") == []


def test_action_rechecks_the_rule_and_the_htx(client, db, core):
    dossier_id = expiring_dossier(client)
    body = {"dossier_id": dossier_id, "kind": "doc_expired", "doc_key": "attp"}  # not expired
    assert client.post(REMIND, headers=acting(), json=body).status_code == 409
    other = client.post(REMIND, headers=acting(htx="LB"), json={**body, "kind": "doc_expiring"})
    assert other.status_code == 404 and other.json()["message_vi"]
    db.execute("UPDATE dossiers SET score_locked_at = now()")
    locked = client.post(REMIND, headers=acting(), json={**body, "kind": "doc_expiring"})
    assert locked.status_code == 409
