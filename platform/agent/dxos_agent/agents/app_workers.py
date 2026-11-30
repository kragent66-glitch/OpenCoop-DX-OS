# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""agent.workers: named background routes of a mini-app, answering in the shape of suggestions.

A worker runs on its own interval (`every_minutes`), for an outbox event it listens to (`on`), or both. It only produces
proposals; they go through the same approval path as suggestions, so nothing runs without a person.
"""
from datetime import datetime, timedelta
import logging
import re
from typing import Any, Mapping, Sequence

from ..client import WORKER_EVENT_TIMEOUT_SECONDS, CoreGatewayClient  # noqa: F401  (the timeout is part of this module's contract)
from ..evidence import canonical_json, sha256_hex
from ..schedule import IntervalSchedule
from .app_suggestions import AGENT_PREFIX, declared_actions, fetch_proposals, proposals_from
from .common import RULES_MODEL, RULES_PROMPT_VERSION, RULES_PROVIDER, RuleRun, submit_rule_run

log = logging.getLogger("dxos_agent")

THRESHOLD_TOPIC = "telemetry.reading.threshold_crossed"
MAX_WORKER_CALLS_PER_PAGE = 20  # a page of events makes at most this many worker calls; the rest are skipped, not retried


def allowed_on(pattern: str, app_id: str) -> bool:
    """The rule of the CLI (`dxos_cli.manifest`): the threshold topic, or this app's own `app.<id>.*` / `app.<id>.<name>[.<name>]`."""
    return pattern == THRESHOLD_TOPIC or re.fullmatch(rf"app\.{re.escape(app_id)}\.(\*|[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)?)", pattern) is not None


def _listens(pattern: Any, app_id: str, topic: str) -> bool:
    if not isinstance(pattern, str) or not allowed_on(pattern, app_id):
        return False
    return topic.startswith(pattern[:-1]) if pattern.endswith(".*") else topic == pattern


def _reaches_app(app: Mapping[str, Any], event: Mapping[str, Any]) -> bool:
    """A threshold event goes only to an app that declares the asset type in its subject (`<asset_type>:<asset_code>`)."""
    if event.get("topic") != THRESHOLD_TOPIC:
        return True  # an `app.<id>.*` event: the pattern already pins the app
    kind = str(event.get("subject") or "").partition(":")[0]
    telemetry = (app.get("manifest") or {}).get("telemetry")
    types = telemetry.get("asset_types") if isinstance(telemetry, Mapping) else None
    return bool(kind) and isinstance(types, list) and any(isinstance(t, Mapping) and t.get("kind") == kind for t in types)


def is_dispatchable(event: Mapping[str, Any]) -> bool:
    """Whether some app's worker could listen to this event, so the app list is worth reading."""
    topic = str(event.get("topic") or "")
    return topic == THRESHOLD_TOPIC or topic.startswith("app.")


def run_app_workers(
    gateway: CoreGatewayClient, now: datetime, schedules: dict[tuple[str, str], IntervalSchedule]
) -> list[RuleRun]:
    """Call every due worker of every enabled app; one run per worker that produced proposals.

    `schedules` is kept by the caller across cycles, one entry per (app id, worker name); a worker that left the manifests
    is dropped. A worker whose call fails is not recorded, so the next cycle retries it, and never stops the others.
    A worker with `on` and no `every_minutes` is event-only: it has no schedule.
    """
    runs: list[RuleRun] = []
    current: set[tuple[str, str]] = set()
    for app in gateway.get_enabled_apps():
        app_id, agent = app.get("id"), (app.get("manifest") or {}).get("agent")
        workers = agent.get("workers") if isinstance(agent, Mapping) else None
        for worker in workers if isinstance(workers, list) else []:
            try:
                key, path = (app_id, worker["name"]), worker["path"]
                if "every_minutes" not in worker and worker.get("on"):
                    continue
                interval = timedelta(minutes=worker["every_minutes"])
            except (KeyError, TypeError):
                log.warning("%s: malformed worker skipped: %r", app_id, worker)
                continue
            current.add(key)
            schedule = schedules.setdefault(key, IntervalSchedule(interval))
            schedule.interval = interval  # an upgrade may change it
            if not schedule.is_due(now):
                continue
            try:
                proposals = fetch_proposals(gateway, app_id, declared_actions(agent), path)
                run = submit_rule_run(gateway, AGENT_PREFIX + app_id, proposals, skip_statuses=(400,))
            except Exception:
                log.exception("%s: worker %s failed", app_id, worker["name"])
                continue
            schedule.record(now)
            if run is not None:
                runs.append(run)
    for key in set(schedules) - current:
        del schedules[key]
    return runs


def dispatch_event_workers(
    gateway: CoreGatewayClient, events: Sequence[Mapping[str, Any]], apps: Sequence[Mapping[str, Any]]
) -> list[RuleRun]:
    """Call the workers whose `on` matches each event of one page; one run (trigger `event`) per call that produced proposals.

    At most 20 calls per page: the others are logged as skipped and not retried (the interval schedule is the safety net).
    A failing call records a failed run and the page goes on, so the caller still acknowledges it. The interval schedules
    are not touched: a call without parameters is the scheduled run.
    """
    runs: list[RuleRun] = []
    calls = 0
    for event in events:
        topic = str(event.get("topic") or "")
        for app in apps:
            app_id, agent = app.get("id"), (app.get("manifest") or {}).get("agent")
            workers = agent.get("workers") if isinstance(agent, Mapping) else None
            for worker in workers if isinstance(workers, list) else []:
                try:
                    name, path, on = worker["name"], worker["path"], worker.get("on")
                except (KeyError, TypeError):
                    continue
                if not isinstance(on, list) or not any(_listens(p, app_id, topic) for p in on) or not _reaches_app(app, event):
                    continue
                if calls >= MAX_WORKER_CALLS_PER_PAGE:
                    log.warning("%s: worker %s skipped for event %s: more than %d calls in one page", app_id, name, event.get("id"), MAX_WORKER_CALLS_PER_PAGE)
                    continue
                calls += 1
                run = _call_for_event(gateway, app_id, agent, name, path, event)
                if run is not None:
                    runs.append(run)
    return runs


def _call_for_event(gateway, app_id: str, agent: Mapping[str, Any], name: str, path: str, event: Mapping[str, Any]) -> RuleRun | None:
    params = {"event_id": event.get("id"), "topic": event.get("topic"), "subject": event.get("subject") or ""}
    try:
        proposals = proposals_from(app_id, declared_actions(agent), gateway.get_app_worker(app_id, path, params))
    except Exception as exc:
        log.exception("%s: worker %s failed for event %s", app_id, name, event.get("id"))
        _record_failed_run(gateway, AGENT_PREFIX + app_id, name, event, exc)
        return None
    try:
        return submit_rule_run(gateway, AGENT_PREFIX + app_id, proposals, skip_statuses=(400,), trigger="event")
    except Exception:
        log.exception("%s: worker %s: submitting for event %s failed", app_id, name, event.get("id"))  # submit_rule_run already recorded its failed run
        return None


def _record_failed_run(gateway, agent_name: str, worker: str, event: Mapping[str, Any], exc: Exception) -> None:
    """A run row with status failed, so a manager sees that the call did not work; never raises."""
    try:
        run_id = gateway.start_run(
            agent=agent_name, trigger="event", provider=RULES_PROVIDER, model=RULES_MODEL, prompt_version=RULES_PROMPT_VERSION,
            input_hash=sha256_hex(canonical_json({"event_id": event.get("id"), "worker": worker})),
        )
        gateway.finish_run(run_id, status="failed", provider=RULES_PROVIDER, model=RULES_MODEL, error=str(exc)[:1000])
    except Exception:
        log.exception("%s: could not record the failed run of worker %s", agent_name, worker)
