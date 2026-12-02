# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Agent A8 (staff-tasks): rules in, `staff.task.create` proposals out, with a suggested assignee (contract C4)."""
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping

from dxos_agent.agents import staff_tasks
from dxos_agent.client import CoreGatewayClient, GatewayHTTPError

NOW = datetime(2026, 11, 27, 22, 50, tzinfo=timezone.utc)  # 05:50 on 28 November in Vietnam
TODAY = "2026-11-28"


def _source(proposal_id, kind, codes, template=None):
    return {
        "id": proposal_id,
        "kind": kind,
        "template": template,
        "parcels": [{"id": f"pc-{code}", "code": code} for code in codes],
        "evidence_row": {"table": "agent_proposals", "id": proposal_id, "sha256": "a" * 64},
    }


def _staff(ref, name, department=None):
    return {"staff_ref": ref, "name": name, "department": department}


class FakeGateway:
    def __init__(self, inputs: Mapping[str, Any]) -> None:
        self._inputs = inputs
        self.proposals: list[dict[str, Any]] = []
        self.runs: list[dict[str, Any]] = []

    def get_staff_inputs(self) -> Mapping[str, Any]:
        return self._inputs

    def start_run(self, **kwargs):
        self.runs.append(kwargs)
        return "run-1"

    def finish_run(self, run_id, status, **kwargs):
        self.runs.append({"id": run_id, "status": status})

    def submit_proposal(self, proposal):
        self.proposals.append(dict(proposal))
        return {"id": f"p-{len(self.proposals)}", "deduped": False}


def _run(inputs):
    gateway = FakeGateway(inputs)
    result = staff_tasks.run_staff_tasks(gateway, NOW)
    return gateway, result


def test_a_harvest_a_dry_soil_warning_and_an_inspection_each_make_a_task_due_today():
    gateway, run = _run({
        "proposals": [
            _source("h1", "harvest.approve", ["TC-01"]),
            _source("d1", "disease.inspection", ["TC-02"]),
            _source("w1", "notification.households", ["TC-03"], template="dry_soil"),
        ],
        "roster": [_staff("s1", "An")],
        "attendance": None,
    })

    assert run.submitted == 3
    by_title = {p["payload"]["title_vi"]: p for p in gateway.proposals}
    assert set(by_title) == {"Hái chè thửa TC-01", "Kiểm tra bệnh quanh thửa TC-02", "Tưới thửa TC-03"}
    harvest = by_title["Hái chè thửa TC-01"]
    assert harvest["kind"] == "staff.task.create"
    assert harvest["agent"] == "staff-tasks"
    assert harvest["payload"] == {
        "title_vi": "Hái chè thửa TC-01",
        "parcel_id": "pc-TC-01",
        "due_date": TODAY,
        "assignee_ref": "s1",
        "assignee_name": "An",
        "source": {"kind": "harvest.approve", "proposal_id": "h1"},
    }
    assert harvest["evidence"]["rows"][0]["id"] == "h1"
    assert harvest["reason_vi"]


def test_other_notification_templates_and_kinds_make_no_task():
    gateway, run = _run({
        "proposals": [
            _source("n1", "notification.households", ["TC-01"], template="rain_after_spray"),
            _source("b1", "bulletin.publish", []),
        ],
        "roster": [_staff("s1", "An")],
    })
    assert run is None and gateway.proposals == [] and gateway.runs == []


def test_at_most_ten_tasks_and_harvests_come_first():
    sources = [_source(f"w{i}", "notification.households", [f"TC-{i:02d}"], template="dry_soil") for i in range(9)]
    sources += [_source(f"h{i}", "harvest.approve", [f"HV-{i:02d}"]) for i in range(4)]
    gateway, run = _run({"proposals": sources, "roster": [_staff("s1", "An")]})

    assert run.submitted == 10
    titles = [p["payload"]["title_vi"] for p in gateway.proposals]
    assert sum(t.startswith("Hái chè") for t in titles) == 4


def test_the_assignee_is_the_active_member_with_the_fewest_tasks_suggested_today():
    gateway, _ = _run({
        "proposals": [_source(f"h{i}", "harvest.approve", [f"TC-0{i}"]) for i in range(1, 5)],
        "roster": [_staff("s2", "Bình"), _staff("s1", "An")],
    })
    assignees = [p["payload"]["assignee_ref"] for p in gateway.proposals]
    assert assignees == ["s1", "s2", "s1", "s2"]  # ties go to the lower staff_ref


def test_an_inactive_member_is_never_suggested():
    gateway, _ = _run({
        "proposals": [_source("h1", "harvest.approve", ["TC-01"])],
        "roster": [{**_staff("s1", "An"), "active": False}, _staff("s2", "Bình")],
    })
    assert gateway.proposals[0]["payload"]["assignee_ref"] == "s2"


def test_an_inspection_prefers_the_technical_department():
    gateway, _ = _run({
        "proposals": [_source("d1", "disease.inspection", ["TC-01"]), _source("h1", "harvest.approve", ["TC-02"])],
        "roster": [_staff("s1", "An", "Sản xuất"), _staff("s2", "Bình", "Kỹ thuật")],
    })
    by_kind = {p["payload"]["source"]["kind"]: p["payload"]["assignee_ref"] for p in gateway.proposals}
    assert by_kind["disease.inspection"] == "s2"
    assert by_kind["harvest.approve"] == "s1"  # s2 already has a task today


def test_an_inspection_without_technical_staff_goes_to_anyone_active():
    gateway, _ = _run({
        "proposals": [_source("d1", "disease.inspection", ["TC-01"])],
        "roster": [_staff("s1", "An", "Sản xuất")],
    })
    assert gateway.proposals[0]["payload"]["assignee_ref"] == "s1"


def test_no_active_staff_means_no_proposal_and_an_info_log(caplog):
    caplog.set_level("INFO", logger="dxos_agent")
    for roster in ([], [{**_staff("s1", "An"), "active": False}]):
        gateway, run = _run({"proposals": [_source("h1", "harvest.approve", ["TC-01"])], "roster": roster})
        assert run is None and gateway.proposals == [] and gateway.runs == []
    assert "no active staff member" in caplog.text


def test_a_source_with_several_parcels_is_one_task_without_a_parcel_id():
    gateway, _ = _run({
        "proposals": [_source("w1", "notification.households", ["TC-01", "TC-02"], template="dry_soil")],
        "roster": [_staff("s1", "An")],
    })
    payload = gateway.proposals[0]["payload"]
    assert payload["title_vi"] == "Tưới thửa TC-01, TC-02" and "parcel_id" not in payload


def test_a_source_without_a_parcel_is_skipped_and_a_missing_evidence_row_gives_empty_evidence():
    gateway, run = _run({
        "proposals": [
            _source("h0", "harvest.approve", []),
            {**_source("h1", "harvest.approve", ["TC-01"]), "evidence_row": None},
        ],
        "roster": [_staff("s1", "An")],
    })
    assert run.submitted == 1
    assert gateway.proposals[0]["evidence"]["rows"] == []


def test_the_title_stays_within_120_characters():
    codes = [f"PARCEL-{i:03d}" for i in range(30)]
    gateway, _ = _run({"proposals": [_source("w1", "notification.households", codes, template="dry_soil")], "roster": [_staff("s1", "An")]})
    assert len(gateway.proposals[0]["payload"]["title_vi"]) <= 120


def test_the_client_reads_the_staff_inputs_from_the_agent_route():
    calls = []

    def urlopen(req, timeout):
        del timeout
        calls.append((req.get_method(), req.full_url))
        import io, json
        return io.BytesIO(json.dumps({"data": {"proposals": [], "roster": [], "attendance": None}}).encode())

    gateway = CoreGatewayClient("http://gateway", lambda: "token", urlopen_fn=urlopen)
    assert gateway.get_staff_inputs() == {"proposals": [], "roster": [], "attendance": None}
    assert calls == [("GET", "http://gateway/api/internal/agent/staff/inputs")]


# --- care pass (every 15 minutes) and assignees ---
def _care(session_id, reason="complaint", channel="zalo", assigned_to=None, waited_min=45, replied=False, topic="Giao hàng trễ"):
    handed = datetime(2026, 11, 27, 22, 50, tzinfo=timezone.utc) - timedelta(minutes=waited_min)
    return {"session_id": session_id, "reason": reason, "channel": channel, "assigned_to": assigned_to,
            "handed_off_at": handed.isoformat().replace("+00:00", "Z"), "staff_replied": replied, "topic_vi": topic}


def _user(uid, role, open_tasks=0):
    return {"kind": "user", "ref": f"user:{uid}", "name": f"U{uid}", "role": role, "open_tasks": open_tasks}


def _roster(ref, department=None, open_tasks=0):
    return {"kind": "roster", "ref": ref, "name": ref.upper(), "department": department, "open_tasks": open_tasks}


def _care_payloads(care, assignees):
    return [p.payload for p in staff_tasks.care_task_proposals({"care": care, "assignees": assignees}, NOW)]


def test_a_complaint_is_proposed_at_once_and_a_waiting_chat_after_thirty_minutes():
    out = _care_payloads([_care("11111111-1111-4111-8111-111111111111", waited_min=1),
                          _care("22222222-2222-4222-8222-222222222222", "needs_human", "telegram", waited_min=30)],
                         [_user("a", "officer")])
    assert [(p["title_vi"], p["source"]["kind"], p["due_date"]) for p in out] == [
        ("Xử lý khiếu nại của khách (Zalo)", "care.complaint", TODAY),
        ("Trả lời khách đang chờ (Telegram)", "care.handoff", TODAY)]
    assert out[0]["source"]["session_id"] == "11111111-1111-4111-8111-111111111111"
    assert out[0]["note_vi"] == "Giao hàng trễ" and out[0]["assignee_name"] == "Ua"


def test_non_complaints_are_skipped_when_young_assigned_replied_or_taken_over_and_legacy_null_reason_is_not_a_complaint():
    cases = [_care("s1", "timeout", waited_min=29), _care("s2", "timeout", assigned_to="user:a"),
             _care("s3", "timeout", replied=True), _care("s4", "staff_takeover"), _care("s5", None, waited_min=5)]
    assert _care_payloads(cases, [_user("a", "officer")]) == []


def test_channel_labels_and_missing_topic():
    out = _care_payloads([_care("s1", channel="web", topic=""), _care("s2", channel="telegram")], [_user("a", "officer")])
    assert "(Web)" in out[0]["title_vi"] and "note_vi" not in out[0]
    assert "(Telegram)" in out[1]["title_vi"]


def test_care_assignee_order_session_assignee_then_officer_then_manager_then_roster():
    people = [_user("m", "manager"), _user("o1", "officer", 3), _user("o2", "officer", 1), _roster("r1")]
    assert _care_payloads([_care("s1", assigned_to="user:m")], people)[0]["assignee_ref"] == "user:m"
    assert _care_payloads([_care("s1", assigned_to="user:gone")], people)[0]["assignee_ref"] == "user:o2"
    assert _care_payloads([_care("s1")], [_user("m", "manager"), _roster("r1")])[0]["assignee_ref"] == "user:m"
    assert _care_payloads([_care("s1")], [_roster("r2", open_tasks=2), _roster("r1", open_tasks=1)])[0]["assignee_ref"] == "r1"


def test_a_chat_with_nobody_to_assign_is_skipped_and_at_most_ten_are_proposed(caplog):
    assert _care_payloads([_care("s1")], []) == []
    assert "no one to assign" in caplog.text
    assert len(_care_payloads([_care(f"s{i}") for i in range(15)], [_user("a", "officer")])) == 10


def test_run_staff_care_posts_one_run():
    gateway = FakeGateway({"care": [_care("33333333-3333-4333-8333-333333333333")], "assignees": [_user("a", "officer")]})
    assert staff_tasks.run_staff_care(gateway, NOW).submitted == 1
    assert gateway.proposals[0]["kind"] == "staff.task.create"


def test_the_daily_tea_sources_pick_from_assignees_technical_department_then_roster_then_users():
    src = [_source("p1", staff_tasks.INSPECTION, ["P1"])]
    pick = lambda assignees: staff_tasks.staff_task_proposals({"proposals": src, "assignees": assignees}, NOW)[0].payload["assignee_ref"]  # noqa: E731
    assert pick([_roster("r1"), _roster("r2", "Kỹ thuật", 5), _user("a", "officer")]) == "r2"
    assert pick([_roster("r1", open_tasks=2), _roster("r0", open_tasks=3), _user("a", "officer")]) == "r1"
    assert pick([_user("a", "officer")]) == "user:a"


def test_complaints_come_first_before_the_cap_of_ten():
    care = [_care(f"s{i}", "timeout") for i in range(11)] + [_care("c1")]
    out = _care_payloads(care, [_user("a", "officer")])
    assert len(out) == 10 and out[0]["source"]["kind"] == "care.complaint"


def test_a_malformed_care_item_is_skipped_with_a_warning_and_the_pass_goes_on(caplog):
    bad = [{**_care("s1"), "handed_off_at": None}, {**_care("s2"), "handed_off_at": "nope"}, {"reason": "complaint"},
           {**_care("s3"), "channel": None}]
    out = _care_payloads(bad + [_care("s4")], [_user("a", "officer")])
    assert [p["source"]["session_id"] for p in out] == ["s4"] and "malformed" in caplog.text


def test_the_daily_payload_carries_the_assignee_name():
    src = [_source("p1", staff_tasks.HARVEST, ["P1"])]
    out = staff_tasks.staff_task_proposals({"proposals": src, "assignees": [_roster("r1")]}, NOW)[0].payload
    assert out["assignee_ref"] == "r1" and out["assignee_name"] == "R1"


class _RefusingGateway(FakeGateway):
    """Refuses (422) the proposals whose session id is in `refuse`; dedupes those in `dedupe`."""

    def __init__(self, inputs, refuse=(), dedupe=()):
        super().__init__(inputs)
        self._refuse, self._dedupe = set(refuse), set(dedupe)

    def submit_proposal(self, proposal):
        sid = proposal["payload"]["source"]["session_id"]
        if sid in self._refuse:
            raise GatewayHTTPError("refused", 422)
        self.proposals.append(dict(proposal))
        return {"id": f"p-{len(self.proposals)}", "deduped": sid in self._dedupe}


def test_one_refused_care_item_does_not_abort_the_rest():
    gateway = _RefusingGateway({"care": [_care("s1"), _care("s2"), _care("s3")], "assignees": [_user("a", "officer")]}, refuse={"s2"})
    run = staff_tasks.run_staff_care(gateway, NOW)
    assert [p["payload"]["source"]["session_id"] for p in gateway.proposals] == ["s1", "s3"]
    assert run.submitted == 2 and run.refused == 1 and gateway.runs[0] and "failed" not in str(gateway.runs)


def test_only_proposals_the_web_created_count_toward_the_cap():
    care = [_care(f"s{i}") for i in range(14)]
    gateway = _RefusingGateway({"care": care, "assignees": [_user("a", "officer")]}, dedupe={f"s{i}" for i in range(4)})
    run = staff_tasks.run_staff_care(gateway, NOW)
    assert run.submitted == 10 and run.deduped == 4
