# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""agent.workers: the agent calls each worker of an enabled app on its own interval and posts what it answers as proposals."""
from datetime import timedelta

import pytest

from dxos_agent.agents.app_suggestions import run_app_suggestions
from dxos_agent.agents.app_workers import MAX_WORKER_CALLS_PER_PAGE, allowed_on, dispatch_event_workers, run_app_workers
from dxos_agent.schedule import IntervalSchedule
from dxos_agent.client import GatewayHTTPError
from test_app_suggestions import NOW, SUGGESTION, AppGateway

WORKER = {"name": "tank-watch", "path": "/agent/tank-watch", "every_minutes": 30}
ACTIONS = [{"name": "promotion.create"}]


def app(app_id, workers=(WORKER,), suggestions=None):
    agent = {"actions": ACTIONS, "workers": list(workers), **({"suggestions": suggestions} if suggestions else {})}
    return {"id": app_id, "manifest": {"agent": agent}}


def gateway_of(apps, answers):
    return AppGateway(apps, answers)


def test_a_worker_runs_on_the_first_cycle_not_again_at_29_minutes_and_again_at_30():
    gateway, schedules = gateway_of([app("tea-shop")], {"tea-shop": []}), {}

    run_app_workers(gateway, NOW, schedules)
    run_app_workers(gateway, NOW + timedelta(minutes=29), schedules)
    assert len(gateway.fetched) == 1
    run_app_workers(gateway, NOW + timedelta(minutes=30), schedules)

    assert gateway.fetched == [("tea-shop", "/agent/tank-watch")] * 2
    assert isinstance(schedules[("tea-shop", "tank-watch")], IntervalSchedule)


def test_each_worker_follows_its_own_interval():
    slow = {"name": "slow", "path": "/agent/slow", "every_minutes": 120}
    gateway, schedules = gateway_of([app("tea-shop", [WORKER, slow])], {"tea-shop": []}), {}

    run_app_workers(gateway, NOW, schedules)
    run_app_workers(gateway, NOW + timedelta(minutes=30), schedules)

    assert gateway.fetched == [("tea-shop", "/agent/tank-watch"), ("tea-shop", "/agent/slow"), ("tea-shop", "/agent/tank-watch")]


def test_its_suggestions_become_app_proposals_under_the_apps_agent_name():
    gateway = gateway_of([app("tea-shop")], {"tea-shop": [SUGGESTION]})

    [run] = run_app_workers(gateway, NOW, {})

    [sent] = gateway.posted
    assert sent["agent"] == "app:tea-shop" and sent["kind"] == "app.tea-shop.promotion.create"
    assert sent["payload"] == {**SUGGESTION["payload"], "_labels": SUGGESTION["labels"]}
    assert gateway.runs[0]["agent"] == "app:tea-shop" and gateway.finished[0]["status"] == "ok" and run is not None


def test_at_most_ten_suggestions_are_submitted():
    items = [{**SUGGESTION, "payload": {**SUGGESTION["payload"], "product_id": f"p{n}"}, "subjects": [f"p{n}"]} for n in range(15)]
    gateway = gateway_of([app("tea-shop")], {"tea-shop": items})

    run_app_workers(gateway, NOW, {})

    assert len(gateway.posted) == 10


def test_an_unknown_action_or_a_malformed_item_is_skipped_and_the_rest_submitted():
    items = [{**SUGGESTION, "action": "money.send"}, "not an object", {**SUGGESTION, "payload": None}, SUGGESTION]
    gateway = gateway_of([app("tea-shop")], {"tea-shop": items})

    run_app_workers(gateway, NOW, {})

    assert [p["kind"] for p in gateway.posted] == ["app.tea-shop.promotion.create"]


def test_a_failing_worker_stops_neither_the_next_worker_nor_the_next_app_and_is_retried():
    second = {"name": "second", "path": "/agent/second", "every_minutes": 30}
    gateway = gateway_of([app("a", [WORKER, second]), app("b")], {"a": [SUGGESTION], "b": [SUGGESTION]})
    calls = []

    def fetch(app_id, path):
        calls.append((app_id, path))
        if (app_id, path) == ("a", "/agent/tank-watch"):
            raise RuntimeError("app down")
        return [SUGGESTION]

    gateway.get_app_suggestions = fetch
    schedules = {}

    run_app_workers(gateway, NOW, schedules)

    assert calls == [("a", "/agent/tank-watch"), ("a", "/agent/second"), ("b", "/agent/tank-watch")]
    assert len(gateway.posted) == 2
    assert schedules[("a", "tank-watch")].is_due(NOW + timedelta(seconds=30))  # not recorded, so retried
    assert not schedules[("a", "second")].is_due(NOW + timedelta(seconds=30))


def test_a_worker_that_leaves_the_manifest_drops_out_of_the_schedules():
    gateway, schedules = gateway_of([app("tea-shop")], {"tea-shop": []}), {}
    run_app_workers(gateway, NOW, schedules)
    gateway.apps = [app("tea-shop", [{**WORKER, "name": "other", "path": "/agent/other"}])]

    run_app_workers(gateway, NOW + timedelta(minutes=1), schedules)

    assert set(schedules) == {("tea-shop", "other")}


def test_suggestions_only_apps_are_not_called_by_workers_and_workers_only_apps_not_by_suggestions():
    only_suggestions = {"id": "s", "manifest": {"agent": {"suggestions": "/agent/suggestions", "actions": ACTIONS}}}
    gateway = gateway_of([only_suggestions, app("w")], {"s": [SUGGESTION], "w": [SUGGESTION]})

    run_app_workers(gateway, NOW, {})
    assert gateway.fetched == [("w", "/agent/tank-watch")]

    gateway.fetched.clear()
    run_app_suggestions(gateway, NOW)  # an app with workers and no suggestions must not raise or be called
    assert gateway.fetched == [("s", "/agent/suggestions")]


def test_an_app_with_both_is_called_on_both_paths():
    gateway = gateway_of([app("tea-shop", suggestions="/agent/suggestions")], {"tea-shop": []})

    run_app_workers(gateway, NOW, {})
    run_app_suggestions(gateway, NOW)

    assert gateway.fetched == [("tea-shop", "/agent/tank-watch"), ("tea-shop", "/agent/suggestions")]


def test_a_changed_interval_is_picked_up_on_the_next_cycle():
    gateway, schedules = gateway_of([app("tea-shop")], {"tea-shop": []}), {}
    run_app_workers(gateway, NOW, schedules)
    gateway.apps = [app("tea-shop", [{**WORKER, "every_minutes": 60}])]

    run_app_workers(gateway, NOW + timedelta(minutes=30), schedules)

    assert len(gateway.fetched) == 1


def test_a_malformed_worker_entry_is_skipped_and_the_rest_still_run(caplog):
    broken = app("a", ["not a dict", {"name": "no-path", "every_minutes": 30}, WORKER])
    gateway = gateway_of([broken, app("b")], {"a": [], "b": []})

    run_app_workers(gateway, NOW, {})

    assert gateway.fetched == [("a", "/agent/tank-watch"), ("b", "/agent/tank-watch")]
    assert "malformed worker" in caplog.text


# --- workers that listen to events (spec 4.4) ----------------------------------------------------------------------

THRESHOLD = "telemetry.reading.threshold_crossed"
EVENT_WORKER = {"name": "pond-watch", "path": "/agent/pond-watch", "on": [THRESHOLD]}


def pond_app(app_id="shrimp-farm", workers=(EVENT_WORKER,), kind="pond"):
    return {"id": app_id, "manifest": {"agent": {"actions": ACTIONS, "workers": list(workers)},
                                       "telemetry": {"asset_types": [{"kind": kind}]}}}


def threshold_event(event_id=1, subject="pond:A1", topic=THRESHOLD):
    return {"id": event_id, "topic": topic, "subject": subject, "payload": {}}


class EventGateway(AppGateway):
    def __init__(self, apps, answers):
        super().__init__(apps, answers)
        self.worker_calls: list = []

    def get_app_worker(self, app_id, path, params):
        self.worker_calls.append((app_id, path, params))
        result = self.suggestions[app_id]
        if isinstance(result, Exception):
            raise result
        return result


def test_a_worker_with_on_and_no_interval_is_not_scheduled_and_not_malformed(caplog):
    gateway, schedules = gateway_of([pond_app()], {"shrimp-farm": []}), {}

    assert run_app_workers(gateway, NOW, schedules) == []

    assert gateway.fetched == [] and schedules == {} and "malformed" not in caplog.text


def test_a_worker_with_both_keys_keeps_its_schedule():
    gateway, schedules = gateway_of([pond_app(workers=[{**EVENT_WORKER, "every_minutes": 30}])], {"shrimp-farm": []}), {}

    run_app_workers(gateway, NOW, schedules)

    assert gateway.fetched == [("shrimp-farm", "/agent/pond-watch")] and set(schedules) == {("shrimp-farm", "pond-watch")}


def test_a_worker_with_neither_key_is_still_malformed(caplog):
    run_app_workers(gateway_of([pond_app(workers=[{"name": "w", "path": "/agent/w"}])], {"shrimp-farm": []}), NOW, {})

    assert "malformed worker" in caplog.text


def test_an_event_calls_the_worker_with_its_event_and_posts_a_run_with_trigger_event():
    gateway = EventGateway([pond_app()], {"shrimp-farm": [SUGGESTION]})

    [run] = dispatch_event_workers(gateway, [threshold_event(9)], gateway.apps)

    assert gateway.worker_calls == [("shrimp-farm", "/agent/pond-watch", {"event_id": 9, "topic": THRESHOLD, "subject": "pond:A1"})]
    assert gateway.runs[0]["trigger"] == "event" and gateway.runs[0]["agent"] == "app:shrimp-farm" and run is not None
    assert gateway.finished[0]["status"] == "ok" and len(gateway.posted) == 1


def test_a_threshold_event_goes_only_to_the_app_that_declares_the_asset_kind():
    gateway = EventGateway([pond_app("shrimp-farm"), pond_app("other", kind="tank")], {"shrimp-farm": [], "other": []})

    dispatch_event_workers(gateway, [threshold_event(subject="pond:A1")], gateway.apps)

    assert [c[0] for c in gateway.worker_calls] == ["shrimp-farm"]


def test_a_subject_without_a_kind_prefix_goes_nowhere():
    gateway = EventGateway([pond_app()], {"shrimp-farm": []})

    dispatch_event_workers(gateway, [threshold_event(subject=None), threshold_event(subject="A1")], gateway.apps)

    assert gateway.worker_calls == []


def test_an_event_of_an_app_goes_only_to_its_own_workers():
    mine = {"name": "mine", "path": "/agent/mine", "on": ["app.shrimp-farm.*"]}
    theirs = {"name": "theirs", "path": "/agent/theirs", "on": ["app.other.*"]}
    gateway = EventGateway([pond_app("shrimp-farm", [mine, theirs]), pond_app("other", [{**theirs, "path": "/agent/o"}])], {"shrimp-farm": [], "other": []})

    dispatch_event_workers(gateway, [threshold_event(topic="app.shrimp-farm.fed", subject=None),
                                     threshold_event(2, topic="app.other.fed", subject=None)], gateway.apps)

    assert [(c[0], c[1], c[2]["event_id"]) for c in gateway.worker_calls] == [("shrimp-farm", "/agent/mine", 1), ("other", "/agent/o", 2)]


def test_a_hand_edited_manifest_cannot_subscribe_to_core_events_or_another_apps_events():
    core = {"name": "core", "path": "/agent/core", "on": ["core.*", "core.proposal.created"]}
    other = {"name": "other", "path": "/agent/other", "on": ["app.other.*"]}
    gateway = EventGateway([pond_app("shrimp-farm", [core, other])], {"shrimp-farm": []})

    dispatch_event_workers(gateway, [threshold_event(topic="core.proposal.created", subject=None),
                                     threshold_event(2, topic="app.other.fed", subject=None)], gateway.apps)

    assert gateway.worker_calls == []


@pytest.mark.parametrize("pattern, app_id, ok", [
    (THRESHOLD, "shrimp-farm", True), ("app.shrimp-farm.*", "shrimp-farm", True), ("app.shrimp-farm.fed", "shrimp-farm", True),
    ("app.shrimp-farm.fed.done", "shrimp-farm", True), ("app.shrimp-farm.a.b.c", "shrimp-farm", False),
    ("app.other.*", "shrimp-farm", False), ("app.shrimp-farm-x.*", "shrimp-farm", False), ("core.*", "shrimp-farm", False),
    ("*", "shrimp-farm", False), ("telemetry.*", "shrimp-farm", False), ("app.shrimp-farm.", "shrimp-farm", False),
])
def test_allowed_on_is_the_rule_of_the_cli(pattern, app_id, ok):
    assert allowed_on(pattern, app_id) is ok


def test_25_matching_calls_make_20_calls_and_log_5_as_skipped(caplog):
    gateway = EventGateway([pond_app()], {"shrimp-farm": []})
    events = [threshold_event(n, subject=f"pond:P{n}") for n in range(1, 26)]

    with caplog.at_level("WARNING"):
        dispatch_event_workers(gateway, events, gateway.apps)

    assert MAX_WORKER_CALLS_PER_PAGE == 20 and len(gateway.worker_calls) == 20
    assert [c[2]["event_id"] for c in gateway.worker_calls] == list(range(1, 21))
    assert [r.getMessage() for r in caplog.records].count("shrimp-farm: worker pond-watch skipped for event 21: more than 20 calls in one page") == 1
    assert sum("skipped for event" in r.getMessage() for r in caplog.records) == 5


def test_a_failing_worker_records_a_failed_run_and_the_next_call_still_goes():
    gateway = EventGateway([pond_app()], {"shrimp-farm": RuntimeError("app down")})

    assert dispatch_event_workers(gateway, [threshold_event(1), threshold_event(2)], gateway.apps) == []

    assert len(gateway.worker_calls) == 2
    assert [(r["trigger"], r["agent"]) for r in gateway.runs] == [("event", "app:shrimp-farm")] * 2
    assert [f["status"] for f in gateway.finished] == ["failed", "failed"] and "app down" in gateway.finished[0]["error"]


def test_an_event_run_leaves_the_interval_schedule_alone():
    both = pond_app(workers=[{**EVENT_WORKER, "every_minutes": 30}])
    gateway, schedules = EventGateway([both], {"shrimp-farm": []}), {}
    run_app_workers(gateway, NOW, schedules)
    gateway.worker_calls.clear()

    dispatch_event_workers(gateway, [threshold_event()], gateway.apps)
    run_app_workers(gateway, NOW + timedelta(minutes=10), schedules)  # an event ran at +10: the schedule is not moved

    assert len(gateway.worker_calls) == 1 and len(gateway.fetched) == 1  # no scheduled call at +10
    run_app_workers(gateway, NOW + timedelta(minutes=30), schedules)
    assert len(gateway.fetched) == 2  # and still due at +30 as if the event never happened


def test_an_app_without_workers_or_with_bad_entries_is_skipped_quietly():
    odd = [{"id": "a", "manifest": {}}, {"id": "b", "manifest": {"agent": {"workers": "x"}}},
           pond_app("c", ["not a dict", {"name": "n", "path": "/agent/n", "on": "bad"}, {"name": "m", "on": [THRESHOLD]}])]
    gateway = EventGateway(odd, {})

    assert dispatch_event_workers(gateway, [threshold_event()], odd) == [] and gateway.worker_calls == []


def test_a_failure_while_submitting_leaves_exactly_one_failed_run():
    gateway = EventGateway([pond_app()], {"shrimp-farm": [SUGGESTION]})

    def boom(proposal):
        raise GatewayHTTPError("web down", 500)

    gateway.submit_proposal = boom

    assert dispatch_event_workers(gateway, [threshold_event()], gateway.apps) == []

    assert [f["status"] for f in gateway.finished] == ["failed"] and len(gateway.runs) == 1


def test_a_failure_before_any_run_started_leaves_one_failed_run():
    gateway = EventGateway([pond_app()], {"shrimp-farm": RuntimeError("app down")})

    dispatch_event_workers(gateway, [threshold_event()], gateway.apps)

    assert len(gateway.runs) == 1 and [f["status"] for f in gateway.finished] == ["failed"]
