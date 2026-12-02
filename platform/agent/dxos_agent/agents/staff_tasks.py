# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Agent A8 (staff-tasks): work for the staff from the proposals approved in the last day (contract C4). Rules only, no LLM."""
from datetime import datetime, timedelta
import logging
from typing import Any, Mapping, Sequence

from ..client import CoreGatewayClient
from ..evidence import build_evidence
from .common import Proposal, RuleRun, parse_utc, submit_rule_run, vn_day

log = logging.getLogger("dxos_agent")

AGENT_NAME = "staff-tasks"
TASK_KIND = "staff.task.create"
MAX_TASKS = 10
TITLE_MAX = 120
TECHNICAL_DEPARTMENT = "Kỹ thuật"
HARVEST = "harvest.approve"
INSPECTION = "disease.inspection"
HOUSEHOLDS = "notification.households"
# Harvests come first, then inspections, then watering, so the daily cap drops the least urgent work.
TITLES = {HARVEST: "Hái chè thửa", INSPECTION: "Kiểm tra bệnh quanh thửa", HOUSEHOLDS: "Tưới thửa"}
ORDER = {HARVEST: 0, INSPECTION: 1, HOUSEHOLDS: 2}
REASONS = {
    HARVEST: "Đề xuất duyệt thu hoạch đã được duyệt trong 24 giờ qua, cần người hái chè.",
    INSPECTION: "Đề xuất kiểm tra bệnh đã được duyệt trong 24 giờ qua, cần người đi kiểm tra.",
    HOUSEHOLDS: "Cảnh báo đất khô đã được duyệt trong 24 giờ qua, cần người tưới.",
}
CARE_COMPLAINT = "care.complaint"
CARE_HANDOFF = "care.handoff"
CARE_WAIT = timedelta(minutes=30)
CHANNELS = {"telegram": "Telegram", "zalo": "Zalo", "web": "Web"}


def _task_kind(source: Mapping[str, Any]) -> str | None:
    """The source kind that gets a task: a dry-soil notice, a harvest or an inspection; nothing else does."""
    kind = source.get("kind")
    if kind == HOUSEHOLDS:
        return kind if source.get("template") == "dry_soil" else None
    return kind if kind in (HARVEST, INSPECTION) else None


def _pool(inputs: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Everyone who can take a task, from `assignees`; an old web without it gives the active roster only."""
    people = []
    if inputs.get("assignees") is not None:
        for a in inputs["assignees"]:
            if isinstance(a, Mapping) and a.get("ref"):
                people.append({"ref": str(a["ref"]), "name": a.get("name"), "kind": a.get("kind"), "role": a.get("role"),
                               "department": a.get("department"), "open": int(a.get("open_tasks") or 0)})
        return people
    for m in inputs.get("roster") or []:
        if isinstance(m, Mapping) and m.get("staff_ref") and m.get("active") is not False:
            people.append({"ref": str(m["staff_ref"]), "name": m.get("name"), "kind": "roster", "role": None,
                           "department": m.get("department"), "open": 0})
    return people


def _least_loaded(people: Sequence[dict[str, Any]], load: dict[str, int]) -> dict[str, Any] | None:
    return min(people, key=lambda p: (p["open"] + load.get(p["ref"], 0), p["ref"]), default=None)


def _pick_assignee(pool: Sequence[dict[str, Any]], load: dict[str, int], kind: str) -> dict[str, Any] | None:
    """Roster staff first (inspections prefer the technical department), then web users; the least loaded of the group."""
    roster = [p for p in pool if p["kind"] == "roster"]
    if kind == INSPECTION:
        roster = [p for p in roster if p["department"] == TECHNICAL_DEPARTMENT] or roster
    return _least_loaded(roster, load) or _least_loaded([p for p in pool if p["kind"] == "user"], load)


def staff_task_proposals(inputs: Mapping[str, Any], now: datetime) -> list[Proposal]:
    today = vn_day(now).isoformat()
    pool = _pool(inputs)
    candidates = []
    for source in inputs.get("proposals") or []:
        kind = _task_kind(source)
        codes = [str(p["code"]) for p in source.get("parcels") or [] if p.get("code")]
        if kind is not None and codes:
            candidates.append((ORDER[kind], codes[0], kind, source, codes))
    candidates.sort(key=lambda item: item[:2] + (str(item[3]["id"]),))

    load: dict[str, int] = {}
    proposals: list[Proposal] = []
    for _, _, kind, source, codes in candidates:
        if len(proposals) >= MAX_TASKS:
            break
        # The staff app cannot create a task without an assignee, so a task with nobody to give it to is skipped.
        assignee = _pick_assignee(pool, load, kind)
        if assignee is None:
            log.info("A8 staff-tasks skipped source %s: no active staff member to assign", source["id"])
            continue
        parcels = source["parcels"]
        payload: dict[str, Any] = {
            "title_vi": f"{TITLES[kind]} {', '.join(codes)}"[:TITLE_MAX],
            "due_date": today,
            "source": {"kind": kind, "proposal_id": str(source["id"])},
        }
        if len(parcels) == 1 and parcels[0].get("id"):
            payload["parcel_id"] = str(parcels[0]["id"])
        ref = assignee["ref"]
        load[ref] = load.get(ref, 0) + 1
        payload["assignee_ref"] = ref
        if assignee.get("name"):
            payload["assignee_name"] = str(assignee["name"])[:80]
        reason = REASONS[kind] + f" Gợi ý giao cho {assignee.get('name') or ref}."
        row = source.get("evidence_row")
        proposals.append(Proposal(TASK_KIND, payload, reason, build_evidence([row] if row else [])))
    return proposals


def run_staff_tasks(gateway: CoreGatewayClient, now: datetime) -> RuleRun | None:
    return submit_rule_run(gateway, AGENT_NAME, staff_task_proposals(gateway.get_staff_inputs(), now))


def _care_assignee(pool: Sequence[dict[str, Any]], load: dict[str, int], assigned_to: Any) -> dict[str, Any] | None:
    """The session's own assignee, then the officer, then the manager, then the roster member with the fewest open tasks."""
    own = next((p for p in pool if assigned_to and p["ref"] == assigned_to), None)
    if own:
        return own
    for role in ("officer", "manager"):
        found = _least_loaded([p for p in pool if p["kind"] == "user" and p["role"] == role], load)
        if found:
            return found
    return _least_loaded([p for p in pool if p["kind"] == "roster"], load)


def care_task_proposals(inputs: Mapping[str, Any], now: datetime, limit: int | None = MAX_TASKS) -> list[Proposal]:
    """A handed-off chat becomes a task at once for a complaint, or after 30 minutes unanswered for any other reason."""
    today = vn_day(now).isoformat()
    pool = _pool(inputs)
    load: dict[str, int] = {}
    proposals: list[Proposal] = []
    items = []
    for item in inputs.get("care") or []:
        try:
            handed_off = parse_utc(item["handed_off_at"])
            if not item["session_id"] or not item["channel"]:
                raise ValueError("empty id or channel")
        except (KeyError, TypeError, ValueError, AttributeError):
            log.warning("A8 care skipped a malformed item: %r", item)
            continue
        items.append((item.get("reason") != "complaint", handed_off, item))
    items.sort(key=lambda entry: entry[:2])  # complaints first, then the longest wait, before the cap
    for _, handed_off, item in items:
        if limit is not None and len(proposals) >= limit:
            break
        complaint = item.get("reason") == "complaint"
        if not complaint:
            if item.get("assigned_to") or item.get("staff_replied") or item.get("reason") == "staff_takeover":
                continue
            if now - handed_off < CARE_WAIT:
                continue
        assignee = _care_assignee(pool, load, item.get("assigned_to"))
        if assignee is None:
            log.warning("A8 care skipped session %s: no one to assign", item["session_id"])
            continue
        channel = CHANNELS.get(str(item.get("channel")), str(item.get("channel")))
        kind = CARE_COMPLAINT if complaint else CARE_HANDOFF
        title = f"Xử lý khiếu nại của khách ({channel})" if complaint else f"Trả lời khách đang chờ ({channel})"
        payload: dict[str, Any] = {"title_vi": title, "due_date": today, "assignee_ref": assignee["ref"],
                                   "source": {"kind": kind, "session_id": str(item["session_id"])}}
        if assignee.get("name"):
            payload["assignee_name"] = str(assignee["name"])[:80]
        if item.get("topic_vi"):
            payload["note_vi"] = str(item["topic_vi"])[:80]
        load[assignee["ref"]] = load.get(assignee["ref"], 0) + 1
        why = "Khách đang cần được xử lý khiếu nại." if complaint else "Khách đã chờ người trả lời từ 30 phút."
        # No evidence row: the source is a live chat, and the web re-checks that it is still handed off.
        proposals.append(Proposal(TASK_KIND, payload, why + f" Gợi ý giao cho {assignee.get('name') or assignee['ref']}.", build_evidence([])))
    return proposals


def run_staff_care(gateway: CoreGatewayClient, now: datetime) -> RuleRun | None:
    # The cap counts proposals the web created, so answered chats do not use it up; one refused item (400/422) does not stop the rest.
    proposals = care_task_proposals(gateway.get_staff_inputs(), now, limit=None)
    return submit_rule_run(gateway, AGENT_NAME, proposals, skip_statuses=(400, 422), max_new=MAX_TASKS)
