# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""agent.workers: the agent calls each worker of an enabled app on its own interval and posts what it answers as proposals."""
from datetime import timedelta

from dxos_agent.agents.app_suggestions import run_app_suggestions
from dxos_agent.agents.app_workers import run_app_workers
from dxos_agent.schedule import IntervalSchedule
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
