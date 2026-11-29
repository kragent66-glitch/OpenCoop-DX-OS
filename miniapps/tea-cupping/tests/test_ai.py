# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import json
import urllib.request
from datetime import timedelta

import pytest
from conftest import acting, add_card, add_session, bearer
from test_pages import LOTS, MANAGER, OFFICER, client, core  # noqa: F401  (fixtures)

from tea_cupping import core_client, llm, main, store, tcvn
from tea_cupping.core_client import AgentLot, CoreError

AGENT = bearer(sub="kc-agent", roles=("agent",), name="")
GOOD = "Cánh trà xoăn chặt, đồng đều. Nước xanh ánh vàng, trong sáng. Hương cốm non dịu, vị chát dịu và hậu ngọt sâu."


# ---------- The guard and the template ----------

@pytest.mark.parametrize("text, ok", [
    (GOOD, True),
    (GOOD + " Đánh giá chung rất tốt.", True),
    (GOOD + " Điểm 18,5.", False),
    (GOOD + " Giá bán hợp lý.", False),
    (GOOD + " Giúp chữa bệnh dạ dày.", False),
    (GOOD + " Hỗ trợ phòng ung thư.", False),
    ("Chè ngon.", False),
    ("x" * 801, False),
])
def test_guard(text, ok):
    assert llm.acceptable(text) is ok


def test_clean_drops_think_blocks():
    assert llm.clean("<think>tính điểm 4,5</think>\n " + GOOD) == GOOD


def test_prompt_has_words_not_numbers():
    prompt = llm.build_prompt("Chè móc câu", "Tốt", [("Mùi", llm.grade_word(4.6), ["Hương cốm non"]), ("Vị", llm.grade_word(2.0), [])])
    assert "rất tốt" in prompt and "kém" in prompt and "Hương cốm non" in prompt
    assert not any(ch.isdigit() for ch in prompt)


def test_template_from_tags():
    assert tcvn.flavor_template([["com_non", "chat_diu"], ["com_non"]]) == "Mùi: hương cốm non. Vị: chát dịu."
    assert tcvn.flavor_template([]) == "Chưa có thẻ mô tả cảm quan."


def test_ask_calls_the_gateway_with_the_users_token(monkeypatch):
    seen = {}

    class Reply:
        def __init__(self, body):
            self.body = body

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return json.dumps(self.body).encode()

    def answer(request, timeout):
        seen.update(url=request.full_url, auth=request.headers["Authorization"], timeout=timeout,
                    body=json.loads(request.data))
        return Reply({"choices": [{"message": {"content": "<think>…</think> " + GOOD}}]})

    monkeypatch.setattr(urllib.request, "urlopen", answer)
    assert llm.ask("Bearer user", "prompt") == GOOD
    assert (seen["url"], seen["auth"], seen["timeout"]) == (llm.LLM_URL, "Bearer user", llm.TIMEOUT_S)
    assert seen["body"]["stream"] is False and seen["body"]["messages"][1]["content"] == "prompt"
    monkeypatch.setattr(urllib.request, "urlopen", lambda r, timeout: Reply({"choices": [{"message": {"content": "Giá 500 nghìn"}}]}))
    with pytest.raises(llm.LlmError):
        llm.ask("Bearer user", "prompt")
    monkeypatch.setattr(urllib.request, "urlopen", lambda r, timeout: (_ for _ in ()).throw(OSError("down")))
    with pytest.raises(llm.LlmError):
        llm.ask("Bearer user", "prompt")


# ---------- Flavour text on the sheet ----------

def locked(db, tags=("xoan_chat", "com_non", "chat_diu")):
    sid = add_session(db)
    add_card(db, sid, tags=list(tags))
    store.lock(db, "TC", sid, "kc-manager-tc", "")
    return sid


def test_ai_draft_is_reviewed_before_it_reaches_the_sheet(client, db, core, monkeypatch):
    sid = locked(db)
    asked = {}
    monkeypatch.setattr(llm, "ask", lambda auth, prompt: asked.setdefault("prompt", prompt) and GOOD)
    response = client.post(f"/sessions/{sid}/describe", headers=MANAGER)
    assert response.status_code == 303 and "notice=draft_ai" in response.headers["location"]
    assert "Hương cốm non" in asked["prompt"] and not any(ch.isdigit() for ch in asked["prompt"])
    s = store.get_session(db, "TC", sid)
    assert (s.flavor_draft, s.flavor_draft_source, s.flavor_text) == (GOOD, "ai", "")
    sheet = client.get(f"/sessions/{sid}/sheet", headers=MANAGER).text
    assert "AI gợi ý — cần đọc lại trước khi lưu" in sheet and GOOD in sheet
    store.publish(db, "TC", sid, "kc-manager-tc")
    code = store.get_session(db, "TC", sid).public_code
    assert GOOD not in client.get(f"/public/TC/phieu/{code}").text  # a draft never goes out
    assert client.post(f"/sessions/{sid}/flavor", headers=MANAGER, data={"flavor_text": "Đã sửa: " + GOOD}).status_code == 303
    s = store.get_session(db, "TC", sid)
    assert (s.flavor_text, s.flavor_draft) == ("Đã sửa: " + GOOD, "")
    assert "Đã sửa: " + GOOD in client.get(f"/public/TC/phieu/{code}").text
    assert "Đã sửa: " + GOOD in client.get(f"/sessions/{sid}/print", headers=OFFICER).text


def test_model_down_gives_the_template(client, db, core, monkeypatch):
    sid = locked(db)

    def down(auth, prompt):
        raise llm.LlmError("down")

    monkeypatch.setattr(llm, "ask", down)
    response = client.post(f"/sessions/{sid}/describe", headers=MANAGER)
    assert response.status_code == 303 and "notice=draft_mau" in response.headers["location"]
    s = store.get_session(db, "TC", sid)
    assert s.flavor_draft_source == "mau" and s.flavor_draft == "Ngoại hình: cánh xoăn chặt. Mùi: hương cốm non. Vị: chát dịu."
    assert "Soạn tự động từ thẻ mô tả" in client.get(f"/sessions/{sid}/sheet", headers=MANAGER).text


def test_flavour_rules(client, db, core, monkeypatch):
    monkeypatch.setattr(llm, "ask", lambda auth, prompt: GOOD)
    open_sid = add_session(db)
    add_card(db, open_sid)
    assert client.post(f"/sessions/{open_sid}/describe", headers=MANAGER).status_code == 409
    assert client.post(f"/sessions/{open_sid}/flavor", headers=MANAGER, data={"flavor_text": "x"}).status_code == 409
    sid = locked(db)
    assert client.post(f"/sessions/{sid}/describe", headers=OFFICER).status_code == 403
    assert client.post(f"/sessions/{sid}/flavor", headers=OFFICER, data={"flavor_text": "x"}).status_code == 403
    assert client.post(f"/sessions/{sid}/flavor", headers=MANAGER, data={"flavor_text": "x" * 801}).status_code == 400
    other = bearer(sub="kc-manager-lb", htx="LB")
    assert client.post(f"/sessions/{sid}/describe", headers=other).status_code == 404
    officer_sheet = client.get(f"/sessions/{sid}/sheet", headers=OFFICER).text
    assert "Gợi ý bằng AI" not in officer_sheet


# ---------- Agent suggestions ----------

@pytest.fixture
def agent_lots(monkeypatch):
    rows = []
    monkeypatch.setattr(core_client, "agent_lots", lambda auth: rows)
    return rows


def test_suggestions_need_the_agent_role(client, db, agent_lots):
    assert client.get("/agent/suggestions").status_code == 401
    refused = client.get("/agent/suggestions", headers=MANAGER)
    assert refused.status_code == 403 and refused.json() == {"message_vi": main.ERRORS[403]}
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}


def test_new_lots_without_a_session_are_suggested(client, db, agent_lots):
    today = main.today()
    agent_lots += [AgentLot("lot-new", "READY", today - timedelta(days=2)),
                   AgentLot("lot-draft", "DRAFT", today),
                   AgentLot("lot-old", "READY", today - timedelta(days=15)),
                   AgentLot("lot-done", "READY", today)]
    add_session(db, lot_id="lot-done")
    body = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert [(s["payload"]["lot_id"], s["payload"]["check_type"]) for s in body] == [
        ("lot-new", "truoc_dong_tui"), ("lot-draft", "dau_me")]
    first = body[0]
    assert first["action"] == "session.create" and first["subjects"] == ["lot-new"]
    assert first["labels"]["lot_label"].startswith("lô tạo ngày ")
    assert "chưa có phiếu thử nếm" in first["reason_vi"] and "sẵn sàng" in first["reason_vi"]


def test_core_failure_still_returns_drop_suggestions(client, db, monkeypatch):
    monkeypatch.setattr(core_client, "agent_lots", lambda auth: (_ for _ in ()).throw(CoreError("down")))
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}


def drop_history(db, latest_aroma=4):
    """Three locked sessions with aroma 4,5 then one with a lower aroma, all of the same product."""
    today = main.today()
    for n in range(3):
        sid = add_session(db, lot_id=f"lot-{n}", lot_code=f"TC-{n}", cupped_on=today - timedelta(days=10 - n))
        add_card(db, sid, scores=(8, 8, 9, 8))
        store.lock(db, "TC", sid, "m", "")
    sid = add_session(db, lot_id="lot-x", lot_code="TC-X", cupped_on=today - timedelta(days=1))
    add_card(db, sid, scores=(8, 8, latest_aroma, 8))
    store.lock(db, "TC", sid, "m", "")
    return sid


def test_a_drop_suggests_a_recheck_until_a_newer_session_exists(client, db, agent_lots):
    sid = drop_history(db)
    [s] = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert s["action"] == "session.recheck" and s["payload"] == {"session_id": sid}
    assert s["labels"] == {"lot_label": "TC-X"} and s["subjects"] == [f"session-{sid}"]
    assert "Điểm Mùi thấp hơn trung bình 3 phiên trước" in s["reason_vi"]
    add_session(db, lot_id="lot-x", lot_code="TC-X", cupped_on=main.today())
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}


def test_no_drop_no_suggestion(client, db, agent_lots):
    drop_history(db, latest_aroma=8)  # 4,0 against 4,5: half a point is not a drop
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}


def test_at_most_ten_suggestions(client, db, agent_lots):
    agent_lots += [AgentLot(f"lot-{n}", "DRAFT", main.today()) for n in range(15)]
    assert len(client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]) == 10


# ---------- Approved actions ----------

CREATE = "/agent/actions/session-create"
RECHECK = "/agent/actions/session-recheck"


def test_create_runs_as_the_approver_and_staff_pages_fill_the_lot_code(client, db, core):
    response = client.post(CREATE, headers=acting(sub="kc-officer-9", role="officer"),
                           json={"lot_id": "lot-1", "check_type": "truoc_dong_tui"})
    assert response.status_code == 200
    s = store.get_session(db, "TC", response.json()["session_id"])
    assert (s.lot_id, s.lot_code, s.created_by, s.created_by_name, s.check_type) == (
        "lot-1", "", "kc-officer-9", "Trợ lý AI (đã duyệt)", "truoc_dong_tui")
    again = client.post(CREATE, headers=acting(), json={"lot_id": "lot-1", "check_type": "dau_me"})
    assert (again.status_code, again.json()) == (409, {"message_vi": "Lô này đã có phiên thử nếm."})
    client.get("/", headers=OFFICER)  # the home page reads the core lots and fills in the code
    s = store.get_session(db, "TC", s.id)
    assert (s.lot_code, s.product) == ("TC-CHE-001", "Chè Tân Cương")


@pytest.mark.parametrize("body", [
    {}, {"lot_id": "lot-1"}, {"lot_id": "", "check_type": "dau_me"}, {"lot_id": 5, "check_type": "dau_me"},
    {"lot_id": "x" * 65, "check_type": "dau_me"}, {"lot_id": "lot-1", "check_type": "khac"},
    {"lot_id": "lot-1", "check_type": "dau_me", "extra": 1}, [], "text",
])
def test_create_refuses_bad_payloads(client, db, body):
    response = client.post(CREATE, headers=acting(), json=body)
    assert response.status_code == 400 and response.json()["message_vi"]
    assert db.execute("SELECT count(*) FROM sessions").fetchone()[0] == 0


def test_actor_headers_count_only_with_the_actor_token(client, db):
    forged = {**OFFICER, "X-DXOS-Acting-Sub": "x", "X-DXOS-Acting-Role": "manager", "X-DXOS-Acting-Htx": "LB"}
    response = client.post(CREATE, headers=forged, json={"lot_id": "lot-1", "check_type": "dau_me"})
    assert response.status_code == 200
    assert db.execute("SELECT htx_code, created_by FROM sessions").fetchone() == ("TC", "kc-officer-1")
    bad = acting(role="farmer")
    assert client.post(CREATE, headers=bad, json={"lot_id": "lot-2", "check_type": "dau_me"}).status_code == 401


def test_recheck(client, db):
    old = add_session(db, batch_code="ME-7", blind=True)
    add_card(db, old)
    assert client.post(RECHECK, headers=acting(), json={"session_id": old}).status_code == 409  # not locked yet
    store.lock(db, "TC", old, "m", "")
    assert client.post(RECHECK, headers=acting(role="officer"), json={"session_id": old}).status_code == 403
    assert client.post(RECHECK, headers=acting(htx="LB"), json={"session_id": old}).status_code == 404
    for body in ({"session_id": "1"}, {"session_id": 0}, {"session_id": True}, {}):
        assert client.post(RECHECK, headers=acting(), json=body).status_code == 400
    response = client.post(RECHECK, headers=acting(), json={"session_id": old})
    assert response.status_code == 200
    new = store.get_session(db, "TC", response.json()["session_id"])
    assert (new.lot_id, new.lot_code, new.batch_code, new.blind, new.check_type, new.cupped_on) == (
        "lot-1", "TC-CHE-001", "ME-7", True, "dinh_ky", main.today())


# ---------- Review fixes ----------

@pytest.mark.parametrize("text, ok", [
    (GOOD + " Chè đồng đều, đồng màu, được cộng đồng đánh giá giá trị.", True),
    (GOOD + " Tốt cho sức khỏe, giải độc.", False),
    ("Cánh trà xoăn chặt và đồng đều. Nước xanh ánh vàng, hương cốm non, vị chát dịu hậu ngọt.", True),
    (GOOD + " Chỉ năm mươi nghìn đồng một cân.", False),
])
def test_guard_on_spelled_out_prices(text, ok):
    assert llm.acceptable(text) is ok


@pytest.mark.parametrize("body", [{"lot_id": "lot-1", "check_type": []}, {"lot_id": "lot-1", "check_type": {}}])
def test_create_unhashable_check_type_is_a_json_400(client, db, body):
    response = client.post(CREATE, headers=acting(), json=body)
    assert response.status_code == 400 and response.json() == {"message_vi": "Loại kiểm tra không hợp lệ."}


def test_recheck_refuses_when_the_lot_already_has_a_newer_session(client, db):
    old = add_session(db)
    add_card(db, old)
    store.lock(db, "TC", old, "m", "")
    assert client.post(RECHECK, headers=acting(), json={"session_id": old}).status_code == 200
    again = client.post(RECHECK, headers=acting(), json={"session_id": old})
    assert (again.status_code, again.json()) == (409, {"message_vi": "Lô này đã có phiên thử nếm mới hơn."})
    assert client.post(RECHECK, headers=acting(), json={"session_id": 2 ** 63}).status_code == 400


def test_session_without_lot_code_is_labelled_and_cannot_be_published(client, db, monkeypatch):
    monkeypatch.setattr(core_client, "list_lots", lambda a, r: [])  # the lot is not in the core list: no backfill
    sid = client.post(CREATE, headers=acting(), json={"lot_id": "lot-gone", "check_type": "dau_me"}).json()["session_id"]
    assert main.NO_LOT_CODE in client.get("/", headers=OFFICER).text
    assert main.NO_LOT_CODE in client.get(f"/sessions/{sid}", headers=OFFICER).text
    add_card(db, sid)
    store.lock(db, "TC", sid, "m", "")
    refused = client.post(f"/sessions/{sid}/publish", headers=MANAGER)
    assert refused.status_code == 409 and "chưa có mã lô" in refused.text
    assert "lot-gone" in client.get(f"/sessions/{sid}/print", headers=MANAGER).text  # the print falls back to the id


def test_backfill_is_one_query_and_only_when_needed(db):
    assert store.fill_lot_info(db, "TC", LOTS) == 0
    add_session(db, lot_id="lot-1", lot_code="")
    add_session(db, lot_id="lot-2", lot_code="")
    add_session(db, lot_id="lot-2", lot_code="TC-KEEP")
    assert store.fill_lot_info(db, "TC", LOTS) == 2
    codes = sorted(r[0] for r in db.execute("SELECT lot_code FROM sessions").fetchall())
    assert codes == ["TC-CHE-001", "TC-CHE-002", "TC-KEEP"]
    assert store.fill_lot_info(db, "LB", LOTS) == 0


def test_unlock_clears_the_flavour_text(client, db, core):
    sid = locked(db)
    store.save_flavor(db, "TC", sid, GOOD)
    store.set_flavor_draft(db, "TC", sid, "nháp", "mau")
    assert client.post(f"/sessions/{sid}/unlock", headers=MANAGER).status_code == 303
    s = store.get_session(db, "TC", sid)
    assert (s.flavor_text, s.flavor_draft, s.flavor_draft_source) == ("", "", "")


def test_agent_route_errors_stay_json(client, db, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("bug")

    monkeypatch.setattr(store, "create_session_for_new_lot", boom)
    response = client.post(CREATE, headers=acting(), json={"lot_id": "lot-1", "check_type": "dau_me"})
    assert response.status_code == 500 and response.json()["message_vi"]


# ---------- Assistant tips on the home page ----------

def test_home_shows_the_assistant_tips_and_the_manager_can_act(client, db, core, agent_lots):
    sid = drop_history(db)
    html = client.get("/", headers=MANAGER).text
    assert "Trợ lý AI gợi ý" in html and "Điểm Mùi thấp hơn trung bình 3 phiên trước" in html
    assert f'action="/apps/tea-cupping/sessions/{sid}/recheck"' in html and "Tạo phiên chấm lại" in html
    assert "chưa có mô tả hương vị" in html
    officer_html = client.get("/", headers=OFFICER).text
    assert "Điểm Mùi thấp hơn" in officer_html and "Tạo phiên chấm lại" not in officer_html
    response = client.post(f"/sessions/{sid}/recheck", headers=MANAGER)
    assert response.status_code == 303
    assert client.post(f"/sessions/{sid}/recheck", headers=MANAGER).status_code == 409  # already rechecked
    assert client.post(f"/sessions/{sid}/recheck", headers=OFFICER).status_code == 403
    assert "Điểm Mùi thấp hơn" not in client.get("/", headers=MANAGER).text


def test_tips_flag_a_spread_but_never_leak_a_blind_session(client, db, core):
    open_sid = add_session(db)
    add_card(db, open_sid, sub="a", scores=(4, 8, 8, 8))
    add_card(db, open_sid, sub="b", scores=(8, 8, 8, 8))
    assert "lệch nhau hơn 1 điểm ở Ngoại hình" in client.get("/", headers=OFFICER).text
    blind = add_session(db, lot_id="lot-2", blind=True)
    add_card(db, blind, sub="a", scores=(8, 2, 8, 8))
    add_card(db, blind, sub="b", scores=(8, 8, 8, 8))
    assert "lệch nhau hơn 1 điểm ở Màu nước" not in client.get("/", headers=OFFICER).text
    assert "lệch nhau hơn 1 điểm ở Màu nước" in client.get("/", headers=MANAGER).text


def test_tips_point_to_lots_without_a_session(client, db, core):
    html = client.get("/", headers=OFFICER).text
    assert "2 lô chưa có phiếu thử nếm" in html and "Tạo phiên cho lô TC-CHE-001" in html
