# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""agent.workers: named background routes of a mini-app, each on its own interval, answering in the shape of suggestions.

A worker only produces proposals; they go through the same approval path as suggestions, so nothing runs without a person.
"""
from datetime import datetime, timedelta
import logging
from typing import Mapping

from ..client import CoreGatewayClient
from ..schedule import IntervalSchedule
from .app_suggestions import AGENT_PREFIX, declared_actions, fetch_proposals
from .common import RuleRun, submit_rule_run

log = logging.getLogger("dxos_agent")


def run_app_workers(
    gateway: CoreGatewayClient, now: datetime, schedules: dict[tuple[str, str], IntervalSchedule]
) -> list[RuleRun]:
    """Call every due worker of every enabled app; one run per worker that produced proposals.

    `schedules` is kept by the caller across cycles, one entry per (app id, worker name); a worker that left the manifests
    is dropped. A worker whose call fails is not recorded, so the next cycle retries it, and never stops the others.
    """
    runs: list[RuleRun] = []
    current: set[tuple[str, str]] = set()
    for app in gateway.get_enabled_apps():
        app_id, agent = app.get("id"), (app.get("manifest") or {}).get("agent")
        workers = agent.get("workers") if isinstance(agent, Mapping) else None
        for worker in workers if isinstance(workers, list) else []:
            try:
                key, path, interval = (app_id, worker["name"]), worker["path"], timedelta(minutes=worker["every_minutes"])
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
