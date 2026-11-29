# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The agent block: GET /agent/suggestions (agent token) and POST /agent/actions/followup-create (the approver)."""
from datetime import datetime, timezone

import pytest
from conftest import acting, add_calibration, add_equipment, add_log, add_maintenance, bearer
from test_pages import MANAGER, OFFICER, TODAY, client, fixed_world  # noqa: F401  (fixtures)

from workshop_hygiene import clock, core_client

AGENT = bearer(sub="kc-agent", roles=("agent",), name="")
CREATE = "/agent/actions/followup-create"


def seed(db):
    """One scale per calibration window, an overdue machine and a soon-due machine."""
    return {
        "far": add_equipment(db, code="C15", name="Cân 15 ngày"),
        "near": add_equipment(db, code="C03", name="Cân 3 ngày"),
        "late": add_equipment(db, code="C-1", name="Cân quá hạn"),
        "fine": add_equipment(db, code="C99", name="Cân còn lâu"),
        "none": add_equipment(db, code="C00", name="Cân chưa hiệu chuẩn"),
        "old": add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30),
        "soon": add_equipment(db, code="VO-1", name="Máy vò 1", kind="may_vo", maintenance_days=30),
        "calm": add_equipment(db, code="SAY-1", name="Máy sấy 1", kind="may_say", maintenance_days=30),
    }


def calibrate(db, ids):
    for key, due in (("far", "2030-05-30"), ("near", "2030-05-17"), ("late", "2030-05-12"), ("fine", "2031-05-15")):
        add_calibration(db, ids[key], done_on="2029-05-10", next_due=due)
    add_maintenance(db, ids["old"], done_on="2030-04-10")   # due 10/05: overdue
    add_maintenance(db, ids["soon"], done_on="2030-04-18")  # due 18/05: 3 days
    add_maintenance(db, ids["calm"], done_on="2030-05-10")  # due 09/06


def test_suggestions_need_the_agent_role(client, db):
    assert client.get("/agent/suggestions").status_code == 401
    assert client.get("/agent/suggestions", headers=MANAGER).status_code == 403
    assert client.get("/agent/suggestions", headers=OFFICER).status_code == 403
    assert client.get("/agent/suggestions", headers=acting()).status_code == 403
    assert client.get("/agent/suggestions", headers=bearer(htx="", roles=("agent",))).status_code == 403
    denied = client.get("/agent/suggestions", headers=MANAGER)
    assert denied.headers["content-type"].startswith("application/json") and denied.json()["message_vi"]


def test_suggestions_cover_the_situations_overdue_first(client, db):
    ids = seed(db)
    calibrate(db, ids)
    body = client.get("/agent/suggestions", headers=AGENT).json()
    found = body["suggestions"]
    assert [s["subjects"][0] for s in found] == [
        f"mnt:{ids['old']}:2030-05-10:qua_han", f"cal:{ids['late']}:2030-05-12:qua_han", f"cal:{ids['none']}:none:qua_han",
        f"cal:{ids['near']}:2030-05-17:3", f"mnt:{ids['soon']}:2030-05-18:3", f"cal:{ids['far']}:2030-05-30:15"]
    assert [s["payload"]["due_on"] for s in found] == ["2030-05-15"] * 3 + ["2030-05-17", "2030-05-18", "2030-05-30"]
    near = next(s for s in found if s["subjects"][0].endswith(":2030-05-17:3"))
    assert near == {"action": "followup.create", "labels": {"equipment_name": "Cân 3 ngày"},
                    "payload": {"kind": "hieu_chuan", "equipment_id": str(ids["near"]), "due_on": "2030-05-17",
                                "title_vi": "Hiệu chuẩn Cân 3 ngày (C03)"},
                    "reason_vi": "Bàn cân Cân 3 ngày hết hạn hiệu chuẩn ngày 17/05/2030 (còn 2 ngày).",
                    "subjects": [f"cal:{ids['near']}:2030-05-17:3"]}
    assert all(s["action"] == "followup.create" and s["reason_vi"] and s["labels"] for s in found)
    assert client.get("/agent/suggestions", headers=bearer(htx="LB", roles=("agent",))).json() == {"suggestions": []}


def test_suggestions_hold_no_floats_and_at_most_ten(client, db):
    for n in range(14):
        add_equipment(db, code=f"C{n:02d}", name=f"Cân {n}")  # none of them calibrated: 14 overdue
    found = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert len(found) == 10

    def walk(value):
        assert not isinstance(value, float)
        for child in value.values() if isinstance(value, dict) else value if isinstance(value, list) else ():
            walk(child)
    walk(found)


def test_suggestions_skip_what_already_has_an_open_task(client, db):
    ids = seed(db)
    calibrate(db, ids)
    before = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    near = next(s for s in before if s["payload"].get("equipment_id") == str(ids["near"]))
    assert client.post(CREATE, headers=acting(), json=near["payload"]).status_code == 200
    after = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert len(after) == len(before) - 1 and near not in after


def test_the_hygiene_line_needs_lots_tickets_or_batches_and_no_start_of_shift_log(client, db, monkeypatch):
    monkeypatch.setattr(core_client, "read_production_today", lambda authorization, since, day: (2, 15, 1))
    found = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert [s["subjects"] for s in found] == [["hyg:2030-05-15"]]
    assert found[0]["reason_vi"] == "Hôm nay HTX có 2 lô mới, 15 phiếu cân búp tươi, 1 mẻ sao nhưng chưa ghi nhật ký vệ sinh đầu ca."
    assert found[0]["payload"] == {"kind": "ve_sinh", "due_on": "2030-05-15", "title_vi": "Ghi sổ vệ sinh đầu ca ngày 15/05/2030"}
    add_log(db, TODAY, phase="cuoi_ca")
    assert len(client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]) == 1  # an end-of-shift log is not a start
    add_log(db, TODAY, phase="dau_ca")
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}


def test_an_unreadable_core_only_costs_the_hygiene_line(client, db, monkeypatch):
    ids = seed(db)
    calibrate(db, ids)
    monkeypatch.setattr(core_client, "read_production_today", lambda authorization, since, day: (1, 0, 0))
    with_core = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    monkeypatch.setattr(core_client, "read_production_today", lambda authorization, since, day: None)
    without = client.get("/agent/suggestions", headers=AGENT)
    assert without.status_code == 200
    assert without.json()["suggestions"] == [s for s in with_core if s["subjects"] != ["hyg:2030-05-15"]]
    assert len(with_core) == len(without.json()["suggestions"]) + 1


def test_the_core_is_asked_with_the_agents_own_token(client, db, monkeypatch):
    calls = []
    monkeypatch.setattr(core_client, "read_production_today", lambda authorization, since, day: calls.append((authorization, since, day)) or None)
    client.get("/agent/suggestions", headers=AGENT)
    assert calls[0][0] == AGENT["Authorization"] and calls[0][2].isoformat() == "2030-05-15"
    assert calls[0][1].isoformat() == "2030-05-14T17:00:00"  # midnight in Vietnam, in UTC


def test_the_action_creates_a_task_shown_on_the_pages(client, db):
    scale = add_equipment(db, name="Cân thu mua 1")
    payload = {"kind": "hieu_chuan", "equipment_id": str(scale), "due_on": "2030-05-20", "title_vi": "Hiệu chuẩn Cân thu mua 1 (CAN-01)"}
    response = client.post(CREATE, headers=acting(sub="kc-approver", role="officer"), json=payload)
    assert response.status_code == 200
    row = db.execute("SELECT id, approved_by, approved_role, kind, due_on FROM followups").fetchone()
    assert (str(row[0]), row[1], row[2], row[3]) == (response.json()["followup_id"], "kc-approver", "officer", "hieu_chuan")
    assert response.json()["due_on"] == "2030-05-20"
    assert "Hiệu chuẩn Cân thu mua 1 (CAN-01)" in client.get("/followups", headers=OFFICER).text
    assert "Hiệu chuẩn Cân thu mua 1 (CAN-01)" in client.get("/", headers=MANAGER).text
    again = client.post(CREATE, headers=acting(), json=payload)
    assert (again.status_code, again.json()) == (409, {"message_vi": "Việc này đã được giao."})
    assert db.execute("SELECT count(*) FROM followups").fetchone()[0] == 1
    # the agent never writes a ledger row
    for table in ("hygiene_logs", "scale_checks", "calibrations", "maintenance"):
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0


def test_a_hygiene_task_has_no_equipment(client, db):
    ok = client.post(CREATE, headers=acting(), json={"kind": "ve_sinh", "due_on": "2030-05-15", "title_vi": "Ghi sổ vệ sinh"})
    assert ok.status_code == 200 and db.execute("SELECT equipment_id FROM followups").fetchone()[0] is None
    assert client.post(CREATE, headers=acting(), json={"kind": "ve_sinh", "due_on": "2030-05-15", "title_vi": "Ghi sổ vệ sinh"}).status_code == 409
    scale = add_equipment(db)
    with_equipment = client.post(CREATE, headers=acting(), json={"kind": "ve_sinh", "due_on": "2030-05-16", "title_vi": "x", "equipment_id": str(scale)})
    assert with_equipment.status_code == 400


def test_the_agent_token_cannot_run_the_action(client, db):
    scale = add_equipment(db)
    payload = {"kind": "hieu_chuan", "equipment_id": str(scale), "due_on": "2030-05-20", "title_vi": "x"}
    response = client.post(CREATE, headers=AGENT, json=payload)
    assert response.status_code == 403 and response.json()["message_vi"]
    assert client.post(CREATE, json=payload).status_code == 401
    assert client.post(CREATE, headers=acting(role="farmer"), json=payload).status_code == 401  # not an approver role
    assert db.execute("SELECT count(*) FROM followups").fetchone()[0] == 0


@pytest.mark.parametrize("body", [
    {"kind": "hieu_chuan", "due_on": "2030-05-20", "title_vi": "x", "extra": "1"},
    {"kind": "ve_sinh", "due_on": "2030-05-20"},
    {"due_on": "2030-05-20", "title_vi": "x"},
    {"kind": "khac", "due_on": "2030-05-20", "title_vi": "x"},
    {"kind": "ve_sinh", "due_on": "20/05/2030", "title_vi": "x"},
    {"kind": "ve_sinh", "due_on": "2030-02-31", "title_vi": "x"},
    {"kind": "ve_sinh", "due_on": "2030-05-20", "title_vi": "  "},
    {"kind": "ve_sinh", "due_on": "2030-05-20", "title_vi": "x" * 201},
    {"kind": "ve_sinh", "due_on": "2030-05-20", "title_vi": 5},
    {"kind": "hieu_chuan", "due_on": "2030-05-20", "title_vi": "thiếu thiết bị"},
])
def test_the_action_refuses_bad_payloads(client, db, body):
    response = client.post(CREATE, headers=acting(), json=body)
    assert response.status_code == 400 and response.json()["message_vi"]
    assert db.execute("SELECT count(*) FROM followups").fetchone()[0] == 0


def test_the_action_checks_the_equipment_like_a_click(client, db):
    scale = add_equipment(db)
    machine = add_equipment(db, code="SAO-1", kind="may_sao", maintenance_days=30)
    retired = add_equipment(db, code="OLD", active=False)
    foreign = add_equipment(db, htx="LB", code="X")
    for kind, equipment in (("hieu_chuan", machine), ("bao_duong", scale), ("hieu_chuan", retired), ("hieu_chuan", foreign),
                            ("hieu_chuan", "khong-phai-uuid"), ("bao_duong", "00000000-0000-0000-0000-000000000000")):
        response = client.post(CREATE, headers=acting(htx="TC"), json={"kind": kind, "equipment_id": str(equipment), "due_on": "2030-05-20", "title_vi": "x"})
        assert (response.status_code, response.json()) == (404, {"message_vi": "Không tìm thấy thiết bị."}), (kind, equipment)
    assert client.post(CREATE, headers=acting(), json={"kind": "bao_duong", "equipment_id": str(machine), "due_on": "2030-05-20", "title_vi": "Bảo dưỡng"}).status_code == 200


def test_errors_on_agent_paths_are_json(client, db):
    assert client.post(CREATE, headers=acting(), content=b"not json").json()["message_vi"]
    bad = client.post(CREATE, headers={**acting(), "content-type": "application/json"}, content=b"[1]")
    assert bad.status_code == 400 and bad.json()["message_vi"]
    assert client.get("/agent/nothing", headers=AGENT).json() == {"message_vi": "Không có trang này."}


def next_day(monkeypatch, days=1):
    from datetime import timedelta

    monkeypatch.setattr(clock, "now", lambda: datetime(2030, 5, 15, 3, 0, tzinfo=timezone.utc) + timedelta(days=days))


def test_an_overdue_task_silences_the_suggestion_the_next_day_too(client, db, monkeypatch):
    ids = seed(db)
    calibrate(db, ids)
    overdue = [s for s in client.get("/agent/suggestions", headers=AGENT).json()["suggestions"] if s["subjects"][0].endswith("qua_han")]
    assert len(overdue) == 3
    for suggestion in overdue:
        assert client.post(CREATE, headers=acting(), json=suggestion["payload"]).status_code == 200
    left = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert not any(s["subjects"][0].endswith("qua_han") for s in left)
    next_day(monkeypatch)  # the due date the agent would now propose is a new one: the open task must still silence it
    tomorrow = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert not any(s["subjects"][0].endswith("qua_han") for s in tomorrow)
    for suggestion in overdue:  # and the action refuses a second open task for the same equipment
        again = client.post(CREATE, headers=acting(), json={**suggestion["payload"], "due_on": "2030-05-16"})
        assert (again.status_code, again.json()) == (409, {"message_vi": "Việc này đã được giao."})
    assert db.execute("SELECT count(*) FROM followups").fetchone()[0] == 3
    db.execute("UPDATE followups SET closed_at = now(), close_note = 'xong' WHERE equipment_id = %s", (ids["late"],))
    assert any(s["subjects"][0].startswith(f"cal:{ids['late']}") for s in client.get("/agent/suggestions", headers=AGENT).json()["suggestions"])


def test_a_hygiene_task_for_today_silences_only_today(client, db, monkeypatch):
    monkeypatch.setattr(core_client, "read_production_today", lambda authorization, since, day: (1, 0, 0))
    first = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"][0]
    assert client.post(CREATE, headers=acting(), json=first["payload"]).status_code == 200
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}
    next_day(monkeypatch)
    assert [s["subjects"] for s in client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]] == [["hyg:2030-05-16"]]


def test_maintenance_is_for_machines_only_and_a_retired_item_drops_out(client, db):
    scale = add_equipment(db, code="C1", name="Cân 1")
    other = add_equipment(db, code="K1", name="Thiết bị khác", kind="khac", maintenance_days=10)
    machine = add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30)
    add_calibration(db, scale, next_due="2031-05-15")
    add_maintenance(db, other, done_on="2030-04-01")   # long overdue, but not a machine kind
    add_maintenance(db, machine, done_on="2030-04-01")
    found = client.get("/agent/suggestions", headers=AGENT).json()["suggestions"]
    assert [s["payload"]["equipment_id"] for s in found] == [str(machine)]
    for target in (other, scale):
        response = client.post(CREATE, headers=acting(), json={"kind": "bao_duong", "equipment_id": str(target), "due_on": "2030-05-20", "title_vi": "x"})
        assert (response.status_code, response.json()) == (404, {"message_vi": "Không tìm thấy thiết bị."})
    db.execute("UPDATE equipment SET active = false WHERE id = %s", (machine,))
    assert client.get("/agent/suggestions", headers=AGENT).json() == {"suggestions": []}


def test_the_task_records_the_acting_role(client, db):
    scale = add_equipment(db)
    for role, due in (("officer", "2030-05-20"), ("manager", "2030-05-21")):
        payload = {"kind": "hieu_chuan", "equipment_id": str(scale), "due_on": due, "title_vi": "x"}
        assert client.post(CREATE, headers=acting(role=role), json=payload).status_code == 200
        db.execute("UPDATE followups SET closed_at = now(), close_note = 'xong'")
    assert [r[0] for r in db.execute("SELECT approved_role FROM followups ORDER BY due_on")] == ["officer", "manager"]


def test_web_pages_ignore_the_acting_headers(client, db):
    assert client.get("/", headers=acting()).status_code == 401
    assert client.get("/followups", headers=acting(role="manager")).status_code == 401
