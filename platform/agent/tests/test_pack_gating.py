# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The tea agents (A1 to A5 and A13) run only for a cooperative with the `tea-core` pack; A6, A7, A9 and A10 run for all."""
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from dxos_agent import __main__ as agent_main
from tests.test_main import _clean_entry, _join_bulletins, cooperative  # noqa: F401  (fixture)

# A Monday, 10:00 in Vietnam: every daily schedule is past its time, and A10 (Mondays after 06:30) is due.
NOW = datetime(2026, 11, 23, 3, 0, tzinfo=timezone.utc)
TEA_AGENTS = {"A1", "A2", "A3", "A4", "A5", "A13"}
ALL_AGENTS = {"A6", "A9", "A10"}


@pytest.fixture
def calls(monkeypatch):
    seen: list[str] = []

    def record(name, result=None):
        return lambda *a, **k: seen.append(name) or result

    outcome = SimpleNamespace(run_id="r", status="ok", entries_scanned=1, proposals_submitted=0, proposals_deduped=0)
    monkeypatch.setattr(agent_main, "run_journal_review", record("A1", outcome))
    monkeypatch.setattr(agent_main.field_watch, "run_field_watch", record("A2"))
    monkeypatch.setattr(agent_main.disease_watch, "fetch_window", lambda *a, **k: ([], {}))
    monkeypatch.setattr(agent_main.disease_watch, "window_fingerprint", lambda *a, **k: "fp")
    monkeypatch.setattr(agent_main.disease_watch, "run_disease_watch", record("A3"))
    monkeypatch.setattr(agent_main.harvest_ready, "run_harvest_ready", record("A4"))
    monkeypatch.setattr(agent_main.bulletin, "run_bulletin", record("A5"))
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", record("A13"))
    monkeypatch.setattr(agent_main, "run_digest", record("A6"))
    monkeypatch.setattr(agent_main.daily_campaign, "run_daily_campaign", record("A9"))
    monkeypatch.setattr(agent_main.improvement, "run_improvement", record("A10"))
    monkeypatch.setattr(agent_main, "run_assistant_once", record("A7", 0))
    return seen


def _cycle(cfg, gateway, packs):
    gateway.packs = packs
    gateway.entries = [_clean_entry("je_1")]
    runtimes: dict = {}
    agent_main.run_once(cfg, runtimes, now=NOW)
    _join_bulletins(runtimes)
    agent_main.run_assistant_cycle(cfg, {}, NOW)


def test_a_cooperative_with_tea_core_runs_every_agent(cooperative, calls):  # noqa: F811
    cfg, gateway = cooperative
    _cycle(cfg, gateway, {"tea-core"})
    assert set(calls) == TEA_AGENTS | ALL_AGENTS | {"A7"}


@pytest.mark.parametrize("packs", [set(), {"shrimp-core"}])
def test_a_cooperative_without_tea_core_runs_no_tea_agent_but_still_a6_a7_a9_a10(cooperative, calls, packs):  # noqa: F811
    cfg, gateway = cooperative
    _cycle(cfg, gateway, packs)
    assert set(calls) == ALL_AGENTS | {"A7"}


def test_a_leaf_ticket_event_is_acknowledged_but_runs_no_cross_check_without_tea_core(cooperative, calls):  # noqa: F811
    cfg, gateway = cooperative
    gateway.events = [{"id": 7, "topic": "tea.leaf_ticket.created"}]
    _cycle(cfg, gateway, set())
    assert gateway.acked == [7]
    assert "A13" not in calls


def test_an_unreadable_pack_list_fails_closed_and_the_other_agents_still_run(cooperative, calls, monkeypatch):  # noqa: F811
    cfg, gateway = cooperative

    def broken():
        raise RuntimeError("hasura down")

    monkeypatch.setattr(gateway, "get_enabled_packs", broken, raising=False)
    gateway.entries = [_clean_entry("je_1")]
    gateway.events = [{"id": 7, "topic": "tea.leaf_ticket.created"}]
    agent_main.run_once(cfg, {}, now=NOW)
    assert not (set(calls) & TEA_AGENTS)
    assert ALL_AGENTS <= set(calls)
    # Not handled, so not consumed: the page stays for the next cycle, as after an events API failure.
    assert getattr(gateway, "acked", []) == []
    assert getattr(gateway, "event_reads", 0) == 0


def test_after_an_unreadable_pack_list_the_next_cycle_handles_the_same_event(cooperative, calls, monkeypatch):  # noqa: F811
    cfg, gateway = cooperative
    gateway.events = [{"id": 7, "topic": "tea.leaf_ticket.created"}]
    real = gateway.get_enabled_packs
    state = {"fail": True}

    def flaky():
        if state["fail"]:
            raise RuntimeError("hasura down")
        return real()

    monkeypatch.setattr(gateway, "get_enabled_packs", flaky, raising=False)
    runtimes: dict = {}
    agent_main.run_once(cfg, runtimes, now=NOW)
    assert getattr(gateway, "acked", []) == []
    state["fail"] = False
    agent_main.run_once(cfg, runtimes, now=NOW)
    assert gateway.acked == [7] and "A13" in calls


def test_the_autopilot_tick_is_called_without_labs(cooperative, calls, monkeypatch):  # noqa: F811
    monkeypatch.delenv("DXOS_LABS", raising=False)
    cfg, gateway = cooperative
    _cycle(cfg, gateway, set())
    assert gateway.ticks == 1
