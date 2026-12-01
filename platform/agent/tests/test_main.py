# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Unit tests for the dxos-agent M0 skeleton entrypoint and configuration."""
from datetime import datetime, timedelta, timezone
import email.message
import io
import logging
import threading
import urllib.error

import pytest

from dxos_agent import __main__ as agent_main
from dxos_agent.agents.journal_review import JournalReviewOutcome
from dxos_agent.config import Config
from dxos_agent.providers import OllamaProvider


class FakeStop:
    """Stands in for threading.Event: records waits and stops after `rounds` waits."""

    def __init__(self, rounds: int) -> None:
        self.rounds = rounds
        self.waits: list[float] = []
        self._set = False

    def is_set(self) -> bool:
        return self._set

    def set(self) -> None:
        self._set = True

    def wait(self, timeout: float) -> None:
        self.waits.append(timeout)
        if len(self.waits) >= self.rounds:
            self._set = True


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("DXOS_AGENT_INTERVAL_SECONDS", "5")
    monkeypatch.setenv("DXOS_HEARTBEAT_PATH", str(tmp_path / "hb"))
    monkeypatch.setattr(agent_main.signal, "signal", lambda *a: None)
    return tmp_path / "hb"



def _join_bulletins(runtimes: dict) -> None:
    for runtime in runtimes.values():
        if runtime.bulletin_thread is not None:
            runtime.bulletin_thread.join(5)

def test_waits_interval_between_rounds_and_touches_heartbeat(env):
    stop = FakeStop(rounds=3)
    agent_main.main(stop)
    assert stop.waits == [5.0, 5.0, 5.0]
    assert env.exists()


def test_sigterm_exits_cleanly(monkeypatch, tmp_path):
    handlers = []
    monkeypatch.setenv("DXOS_AGENT_INTERVAL_SECONDS", "5")
    monkeypatch.setenv("DXOS_HEARTBEAT_PATH", str(tmp_path / "hb"))
    monkeypatch.setattr(agent_main.signal, "signal", lambda sig, h: handlers.append(h))

    done = threading.Event()
    t = threading.Thread(target=lambda: (agent_main.main(), done.set()))
    t.start()
    while not handlers:
        pass
    handlers[0](15, None)
    assert done.wait(5), "main did not exit after SIGTERM"
    t.join()


def test_config_defaults_when_env_unset(monkeypatch):
    monkeypatch.delenv("DXOS_AGENT_INTERVAL_SECONDS", raising=False)
    monkeypatch.delenv("DXOS_HEARTBEAT_PATH", raising=False)
    cfg = Config.from_env()
    assert cfg.interval_seconds == 30.0
    assert cfg.heartbeat_path == "/tmp/dxos-agent.heartbeat"


CREDS_ENV = "DXOS_AGENT_HTX=TC01\nDXOS_AGENT_CLIENT_ID=agent-tc01\nDXOS_AGENT_CLIENT_SECRET=s3cret\n"


def _clean_entry(entry_id: str) -> dict:
    return {
        "id": entry_id,
        "parcel_id": "pc_t",
        "entry_date": "2026-11-15T01:30:00",
        "activity_type": "FERTILIZING",
        "status": "PENDING_APPROVAL",
        "notes": None,
        "updated_at": "2026-11-15T02:00:00",
        "weather_precipitation": 0.0,
        "parcel": {"id": "pc_t", "parcel_code": "TC-T", "crop_cycles": []},
        "activities": [
            {"id": f"{entry_id}_a", "activity_detail": "Bón", "product_name": "NPK", "dosage": "10 kg",
             "withdrawal_days": None, "safe_harvest_date": None}
        ],
    }


def _flagged_entry(entry_id: str) -> dict:
    """A fertilizing entry with an implausible dosage: the rules flag it, so the LLM is consulted."""
    entry = _clean_entry(entry_id)
    entry["activities"][0]["dosage"] = "1200 kg"
    return entry


class FakeHasuraGateway:
    """Gateway stand-in: serves the queue and records runs and proposals."""

    def __init__(self, entries: list[dict]) -> None:
        self.entries = entries
        self.runs_started = 0
        self.proposals: list[dict] = []
        self.heartbeats: list[str] = []

    def graphql(self, query, variables=None):
        del query, variables
        return {"journal_entries": self.entries}

    def get_settings(self):
        return {}

    def get_enabled_packs(self):
        return set(getattr(self, "packs", {"tea-core"}))

    def get_enabled_apps(self):
        self.app_polls = getattr(self, "app_polls", 0) + 1
        return getattr(self, "apps", [])

    def get_app_worker(self, app_id, path, params):
        self.worker_calls = getattr(self, "worker_calls", []) + [(app_id, path, params)]
        return []

    def heartbeat(self, version, providers):
        self.heartbeat_providers = list(providers)
        self.heartbeats.append(version)

    def get_campaign_candidates(self, day):
        del day
        return {"proposals": [], "rain_parcel_codes": [], "withdrawal_parcel_codes": [], "people_available": None}

    def post_campaign(self, campaign):
        del campaign
        return {"id": "campaign-1"}

    def get_events(self, limit):
        self.event_reads = getattr(self, "event_reads", 0) + 1
        pending = [e for e in getattr(self, "events", []) if e["id"] > getattr(self, "event_cursor", 0)]
        return {"events": pending[:limit], "cursor": getattr(self, "event_cursor", 0)}

    def ack_events(self, last_id):
        self.acked = getattr(self, "acked", []) + [last_id]
        self.event_cursor = max(getattr(self, "event_cursor", 0), last_id)
        return self.event_cursor

    def post_autopilot_tick(self):
        self.ticks = getattr(self, "ticks", 0) + 1
        return {"ran": 0, "failed": 0, "returned": 0, "stopped": None}

    def start_run(self, **kwargs):
        del kwargs
        self.runs_started += 1
        return f"run-{self.runs_started}"

    def finish_run(self, run_id, status, **kwargs):
        del run_id, status, kwargs

    def submit_proposal(self, proposal):
        self.proposals.append(proposal)
        return {"deduped": False}


class FakeTokenClient:
    constructed = 0

    def __init__(self, keycloak_url, creds, **kwargs):
        del keycloak_url, creds, kwargs
        FakeTokenClient.constructed += 1

    def get_token(self):
        return "token"


@pytest.fixture
def cooperative(monkeypatch, tmp_path):
    env_dir = tmp_path / "env"
    env_dir.mkdir()
    (env_dir / "tc01.env").write_text(CREDS_ENV, encoding="utf-8")
    FakeTokenClient.constructed = 0
    gateway = FakeHasuraGateway([])
    monkeypatch.setattr(agent_main, "KeycloakTokenClient", FakeTokenClient)
    monkeypatch.setattr(agent_main, "CoreGatewayClient", lambda *a, **k: gateway)
    cfg = Config(interval_seconds=5.0, heartbeat_path=str(tmp_path / "hb"), env_dir=env_dir)
    return cfg, gateway


def test_heartbeat_is_sent_at_most_every_five_minutes(cooperative):
    cfg, gateway = cooperative
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=4))
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=5))

    assert gateway.heartbeats == [agent_main.__version__, agent_main.__version__]


def test_empty_queue_creates_no_run_and_the_token_client_is_reused(cooperative):
    cfg, gateway = cooperative
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=1))

    assert gateway.runs_started == 0
    assert FakeTokenClient.constructed == 1


def test_run_happens_on_first_cycle_when_queue_changes_and_hourly_in_working_hours(cooperative):
    cfg, gateway = cooperative
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)  # 10:00 Vietnam time
    gateway.entries = [_clean_entry("je_1")]

    agent_main.run_once(cfg, runtimes, now=t0)  # first cycle
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=1))  # unchanged
    assert gateway.runs_started == 1

    gateway.entries.append(_clean_entry("je_2"))
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=2))  # queue changed
    assert gateway.runs_started == 2

    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=62))  # unchanged, an hour later, daytime
    assert gateway.runs_started == 3


def test_hourly_run_is_skipped_at_night(cooperative):
    cfg, gateway = cooperative
    runtimes: dict = {}
    night = datetime(2026, 11, 24, 15, 0, tzinfo=timezone.utc)  # 22:00 Vietnam time
    gateway.entries = [_clean_entry("je_1")]

    agent_main.run_once(cfg, runtimes, now=night)
    agent_main.run_once(cfg, runtimes, now=night + timedelta(hours=2))

    assert gateway.runs_started == 1


def test_rate_limited_cooperative_keeps_rule_proposals_never_sleeps_and_heartbeat_keeps_touching(
    monkeypatch, cooperative, tmp_path
):
    cfg, gateway = cooperative
    gateway.entries = [_flagged_entry("je_1")]
    urlopen_calls = []
    sleeps = []

    def always_429(req, timeout):
        del timeout
        urlopen_calls.append(req.full_url)
        raise urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", email.message.Message(), io.BytesIO(b""))

    def build_providers(_cfg, token_client):
        del token_client
        return {
            "ollama": OllamaProvider(
                gateway_url=cfg.gateway_url,
                token_provider=lambda: "token",
                sleep_fn=sleeps.append,
                urlopen_fn=always_429,
            )
        }

    monkeypatch.setattr(agent_main, "_build_providers", build_providers)
    stop = _RoundsStop(rounds=2, on_wait=lambda: gateway.entries.append(_flagged_entry("je_2")))
    monkeypatch.setattr(agent_main.signal, "signal", lambda *a: None)
    monkeypatch.setenv("DXOS_AGENT_ENV_DIR", str(cfg.env_dir))
    monkeypatch.setenv("DXOS_HEARTBEAT_PATH", cfg.heartbeat_path)
    monkeypatch.setenv("DXOS_AGENT_INTERVAL_SECONDS", "5")

    agent_main.main(stop)

    assert sleeps == []
    assert len(urlopen_calls) == 1  # the second cycle is blocked by the cool-down, no HTTP request
    assert [p["kind"] for p in gateway.proposals] == ["journal.reject"] * 3  # rule-only reasons throughout
    assert all("bất thường" in p["reason_vi"] for p in gateway.proposals)
    assert (tmp_path / "hb").exists()


def test_one_failing_m4_agent_does_not_stop_the_others_or_a1(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.entries = [_clean_entry("je_1")]
    harvest_runs = []

    def failing_field_watch(*args, **kwargs):
        del args, kwargs
        raise RuntimeError("field watch broke")

    monkeypatch.setattr(agent_main.field_watch, "run_field_watch", failing_field_watch)
    monkeypatch.setattr(agent_main.harvest_ready, "run_harvest_ready", lambda *a, **k: harvest_runs.append(a))

    agent_main.run_once(cfg, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))

    assert len(harvest_runs) == 1
    assert [p["kind"] for p in gateway.proposals] == ["journal.approve"]


def test_while_a_bulletin_is_written_on_the_local_model_a1_uses_its_rule_reasons(monkeypatch, cooperative):
    # CI 2026-11-25: the CPU Ollama serves one request at a time; A1 waited behind the bulletin and held the loop.
    cfg, gateway = cooperative
    release = threading.Event()
    seen = []

    def slow_bulletin(*args, **kwargs):
        del args, kwargs
        release.wait(5)

    def capture_review(**kwargs):
        seen.append((kwargs["provider"].name, type(kwargs["provider"]).__name__))
        return JournalReviewOutcome("run", "ok", 1, 0, 0, 0, 0, False)

    monkeypatch.setattr(agent_main.bulletin, "run_bulletin", slow_bulletin)
    monkeypatch.setattr(agent_main, "run_journal_review", capture_review)
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    gateway.entries = [_clean_entry("je_1")]
    agent_main.run_once(cfg, runtimes, now=t0)  # A1 first, then the bulletin starts on the local model
    gateway.entries = [_clean_entry("je_2")]
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=30))  # the bulletin is still being written
    release.set()
    _join_bulletins(runtimes)
    gateway.entries = [_clean_entry("je_3")]
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=60))  # the local model is free again
    _join_bulletins(runtimes)

    assert seen[0] == ("ollama", "OllamaProvider")
    assert seen[1] == ("ollama", "_LocalModelBusy")
    assert seen[2] == ("ollama", "OllamaProvider")


def test_the_local_model_busy_stand_in_fails_at_once_so_a1_falls_back_to_rules():
    with pytest.raises(agent_main.ProviderError):
        agent_main._LocalModelBusy("qwen2.5:0.5b").complete_json([], {"type": "object"})


def test_a_slow_bulletin_runs_in_the_background_and_never_holds_the_loop(monkeypatch, cooperative):
    # CI 2026-11-25: the bulletin's Ollama call took minutes on a CPU runner and held every agent of the loop.
    cfg, gateway = cooperative
    release = threading.Event()
    started = []

    def slow_bulletin(*args, **kwargs):
        del args, kwargs
        started.append(1)
        release.wait(5)

    monkeypatch.setattr(agent_main.bulletin, "run_bulletin", slow_bulletin)
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)
    gateway.entries = [_clean_entry("je_1")]

    agent_main.run_once(cfg, runtimes, now=t0)  # returns while the bulletin is still being written
    gateway.entries = [_clean_entry("je_2")]
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=30))  # A1 runs again; no second bulletin
    assert started == [1]
    assert [p["kind"] for p in gateway.proposals].count("journal.approve") == 2

    release.set()
    _join_bulletins(runtimes)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=60))  # done for today
    _join_bulletins(runtimes)
    assert started == [1]


def test_a1_runs_before_the_m4_agents_so_a_slow_bulletin_llm_cannot_delay_it(monkeypatch, cooperative):
    # CI 2026-11-25: the bulletin's Ollama call took minutes and A1 did not run for the whole smoke.
    cfg, gateway = cooperative
    gateway.entries = [_clean_entry("je_1")]
    order = []
    start_run = gateway.start_run

    def recording_start_run(*args, **kwargs):
        order.append(kwargs.get("agent"))
        return start_run(*args, **kwargs)

    gateway.start_run = recording_start_run
    monkeypatch.setattr(agent_main.bulletin, "run_bulletin", lambda *a, **k: order.append("bulletin"))
    monkeypatch.setattr(agent_main.field_watch, "run_field_watch", lambda *a, **k: order.append("field-watch"))

    runtimes: dict = {}
    agent_main.run_once(cfg, runtimes, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    _join_bulletins(runtimes)

    assert order.index("journal-review") < order.index("field-watch") < order.index("bulletin")


def test_an_m4_run_that_fails_keeps_its_turn_for_the_next_cycle(monkeypatch, cooperative):
    # The web can be down when the agent starts (503 on run start): a daily agent must not lose its day to that.
    cfg, gateway = cooperative
    attempts = {"harvest": 0, "bulletin": 0, "field": 0}
    web_up = {"value": False}

    def counted(name):
        def run(*args, **kwargs):
            del args, kwargs
            attempts[name] += 1
            if not web_up["value"]:
                raise RuntimeError("Gateway POST /api/internal/agent/runs failed (503)")
        return run

    monkeypatch.setattr(agent_main.harvest_ready, "run_harvest_ready", counted("harvest"))
    monkeypatch.setattr(agent_main.bulletin, "run_bulletin", counted("bulletin"))
    monkeypatch.setattr(agent_main.field_watch, "run_field_watch", counted("field"))
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)  # web down: every run fails
    _join_bulletins(runtimes)
    web_up["value"] = True
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=30))  # retried, now they succeed
    _join_bulletins(runtimes)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=60))  # done for now
    _join_bulletins(runtimes)
    assert attempts == {"harvest": 2, "bulletin": 2, "field": 2}


def test_disease_watch_runs_on_first_cycle_on_a_changed_window_and_once_a_day(monkeypatch, cooperative):
    cfg, gateway = cooperative
    reports = [
        {"id": "dr-1", "parcel_id": "pc_1", "status": "PENDING", "detection_date": "2026-11-24T00:00:00+00:00",
         "ai_disease_name": "helopeltis", "confirmed_diagnosis": None, "updated_at": "2026-11-24T00:00:00+00:00"}
    ]
    gateway.graphql = lambda query, variables=None: {"disease_reports": reports, "parcels": []}
    calls = []
    monkeypatch.setattr(agent_main.disease_watch, "run_disease_watch", lambda *a, **k: calls.append(a[1]))
    runtimes: dict = {}  # one runtime across cycles, as the loop keeps it
    t0 = datetime(2026, 11, 24, 0, 30, tzinfo=timezone.utc)  # 07:30 Vietnam time

    agent_main.run_once(cfg, runtimes, now=t0)  # first cycle
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=1))  # unchanged, same day
    assert len(calls) == 1

    reports.append({"id": "dr-2", "parcel_id": "pc_2", "status": "PENDING", "detection_date": "2026-11-24T00:50:00+00:00",
                    "ai_disease_name": "helopeltis", "confirmed_diagnosis": None, "updated_at": "2026-11-24T00:50:00+00:00"})
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=2))  # the window changed
    assert len(calls) == 2

    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(days=1, minutes=10))  # next day, 07:40, unchanged
    assert len(calls) == 3


class _RoundsStop:
    """Stop event that runs a hook between cycles and stops after `rounds` waits."""

    def __init__(self, rounds: int, on_wait) -> None:
        self.rounds = rounds
        self.on_wait = on_wait
        self.waits = 0
        self._set = False

    def is_set(self) -> bool:
        return self._set

    def set(self) -> None:
        self._set = True

    def wait(self, timeout: float) -> None:
        del timeout
        self.waits += 1
        self.on_wait()
        if self.waits >= self.rounds:
            self._set = True


def test_a9_logs_no_error_when_the_queue_is_quiet(cooperative, caplog):
    cfg, _gateway = cooperative
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    with caplog.at_level(logging.ERROR, logger="dxos_agent"):
        agent_main.run_once(cfg, runtimes, now=t0)

    assert "A9 daily-campaign failed" not in caplog.text


def test_autopilot_tick_is_posted_once_per_cycle_after_the_m4_agents(monkeypatch, cooperative):
    monkeypatch.setenv("DXOS_LABS", "1")  # frozen feature (ADR 0005): runs only with the labs switch on
    cfg, gateway = cooperative
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)
    assert gateway.ticks == 1
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=30))
    assert gateway.ticks == 2


def test_a_failed_autopilot_tick_is_logged_and_the_loop_goes_on(monkeypatch, cooperative, caplog):
    monkeypatch.setenv("DXOS_LABS", "1")  # frozen feature (ADR 0005): runs only with the labs switch on
    cfg, gateway = cooperative

    def failing_tick():
        gateway.ticks = getattr(gateway, "ticks", 0) + 1
        raise urllib.error.URLError("down")

    gateway.post_autopilot_tick = failing_tick
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    with caplog.at_level(logging.ERROR, logger="dxos_agent"):
        agent_main.run_once(cfg, runtimes, now=t0)
        agent_main.run_once(cfg, runtimes, now=t0 + timedelta(seconds=30))

    assert gateway.ticks == 2
    assert "autopilot tick failed" in caplog.text


def test_app_suggestions_run_on_the_first_cycle_then_every_half_hour(cooperative):
    cfg, gateway = cooperative
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=29))
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=30))

    assert gateway.app_polls == 4  # the suggestions and the workers each list the apps, on the first and the 30-minute cycle


def test_app_workers_run_from_the_app_cycle_on_their_own_interval(monkeypatch, cooperative):
    cfg, gateway = cooperative
    manifest = {"agent": {"actions": [{"name": "promotion.create"}],
                          "workers": [{"name": "tank-watch", "path": "/agent/tank-watch", "every_minutes": 60}]}}
    calls = []
    monkeypatch.setattr(gateway, "get_enabled_apps", lambda: [{"id": "tea-shop", "manifest": manifest}])
    monkeypatch.setattr(gateway, "get_app_suggestions", lambda app_id, path: calls.append((app_id, path)) or [], raising=False)
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    for minutes in (0, 30, 60):
        agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=minutes))

    assert calls == [("tea-shop", "/agent/tank-watch")] * 2  # at +0 and +60, not at +30
    assert set(runtimes["TC01"].app_workers) == {("tea-shop", "tank-watch")}


def test_a_failing_app_list_is_logged_retried_and_stops_nothing_else(monkeypatch, cooperative, caplog):
    cfg, gateway = cooperative
    harvest_runs = []
    monkeypatch.setattr(gateway, "get_enabled_apps", lambda: (_ for _ in ()).throw(RuntimeError("hasura down")))
    monkeypatch.setattr(agent_main.harvest_ready, "run_harvest_ready", lambda *a, **k: harvest_runs.append(a))
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)

    assert len(harvest_runs) == 1 and "app suggestions failed" in caplog.text
    assert runtimes["TC01"].app_suggestions.is_due(t0 + timedelta(seconds=30))  # not recorded, so the next cycle retries


def test_replay_mode_still_reports_the_providers_whose_keys_are_set(cooperative, tmp_path):
    """Replay answers every model call, but the keys are still on the machine: the web offers the code tools from this list."""
    from dataclasses import replace

    cfg, gateway = cooperative
    replayed = replace(cfg, provider_name="replay", replay_dir=tmp_path, openai_api_key="sk-test")
    agent_main.run_once(replayed, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert gateway.heartbeat_providers == ["ollama", "openai"]

    plain = replace(cfg, provider_name="replay", replay_dir=tmp_path)
    agent_main.run_once(plain, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert gateway.heartbeat_providers == ["ollama"]


def test_cross_check_runs_once_a_day_with_its_thresholds_and_its_failure_stops_nobody(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.entries = [_clean_entry("je_1")]
    calls = []
    harvest_runs = []
    monkeypatch.setattr(agent_main.harvest_ready, "run_harvest_ready", lambda *a, **k: harvest_runs.append(a))
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: calls.append(a[1]))
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=5))  # the same Vietnam day
    assert calls == [t0]

    def failing(*args, **kwargs):
        del args, kwargs
        raise RuntimeError("cross-check broke")

    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", failing)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(days=1))
    assert len(harvest_runs) == 2


def _ticket_event(event_id: int) -> dict:
    return {"id": event_id, "occurred_at": "2026-11-24T03:00:00.000Z", "topic": "tea.leaf_ticket.created", "subject": f"t{event_id}", "payload": {}}


def test_a_leaf_ticket_event_runs_cross_check_at_once_and_is_acknowledged_after_it(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.events = [{"id": 3, "topic": "core.proposal.created", "payload": {}}, _ticket_event(4), _ticket_event(5)]
    calls = []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: calls.append(a[1]))
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)

    agent_main.run_once(cfg, runtimes, now=t0)  # first cycle: the daily run is due too
    assert len(calls) == 1  # one for the events (not one per ticket); the daily run waits for the next cycle
    assert gateway.acked == [5]
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=1))
    assert len(calls) == 2  # the daily run, now that no event asked for A13 in this cycle
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=5))
    assert len(calls) == 2 and gateway.acked == [5]  # nothing new: no run, nothing to acknowledge

    gateway.events.append(_ticket_event(6))
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=10))  # not the daily time: the event alone triggers it
    assert len(calls) == 3 and gateway.acked == [5, 6]


def test_other_events_are_acknowledged_without_a_cross_check(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.events = [{"id": 9, "topic": "core.notification.created", "payload": {}}]
    calls = []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: calls.append(a[1]))
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)
    agent_main.run_once(cfg, runtimes, now=t0)
    assert len(calls) == 1  # the daily run only
    assert gateway.acked == [9]


def test_a_failed_cross_check_keeps_the_event_unacknowledged_for_the_next_cycle(monkeypatch, cooperative):
    cfg, gateway = cooperative
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: None)
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)
    agent_main.run_once(cfg, runtimes, now=t0)  # the daily run happens, so only the event can trigger the next one
    gateway.events = [_ticket_event(2)]
    calls = []

    def failing(*args, **kwargs):
        del args, kwargs
        calls.append(1)
        raise RuntimeError("cross-check broke")

    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", failing)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=5))
    assert calls == [1] and getattr(gateway, "acked", []) == []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: calls.append(2))
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=10))
    assert calls == [1, 2] and gateway.acked == [2]


def test_a_failing_events_api_stops_nothing_else(monkeypatch, cooperative, caplog):
    cfg, gateway = cooperative
    gateway.entries = [_clean_entry("je_1")]

    def broken(limit):
        del limit
        raise RuntimeError("events api down")

    gateway.get_events = broken
    harvest_runs = []
    monkeypatch.setattr(agent_main.harvest_ready, "run_harvest_ready", lambda *a, **k: harvest_runs.append(a))
    cross_runs = []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: cross_runs.append(a))
    agent_main.run_once(cfg, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert len(harvest_runs) == 1 and len(cross_runs) == 1  # the other agents and the daily cross-check still ran
    assert "events api down" in caplog.text


def test_the_page_is_acknowledged_at_its_last_event_which_is_not_always_the_highest_id(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.events = [_ticket_event(9), _ticket_event(7)]  # commit-safe order: a lower id can come after a higher one
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: None)
    agent_main.run_once(cfg, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert gateway.acked == [7]


def test_a_backlog_is_read_page_by_page_until_it_is_empty(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.events = [_ticket_event(i) for i in range(1, 251)]
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: None)
    calls = []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: calls.append(a[1]))
    agent_main.run_once(cfg, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert gateway.acked == [100, 200, 250]
    assert len(calls) == 1  # three pages with tickets, one run


def test_once_cross_check_runs_a13_through_the_scheduled_call_without_the_schedule(monkeypatch, cooperative):
    cfg, gateway = cooperative
    calls = []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda gw, now, thresholds: calls.append((gw, now, thresholds)))
    monkeypatch.setattr(agent_main.Config, "from_env", classmethod(lambda cls: cfg))
    agent_main.main(argv=["--once", "cross-check", "--htx", "TC01"])
    agent_main.main(argv=["--once", "cross-check", "--htx", "TC01"])  # no daily schedule: it runs again
    assert [c[0] for c in calls] == [gateway, gateway]
    assert calls[0][2] == agent_main.fetch_settings(gateway).thresholds_for(agent_main.cross_check.AGENT_NAME)


def test_once_cross_check_refuses_a_cooperative_without_credentials_and_an_unknown_agent(monkeypatch, cooperative, capsys):
    cfg, _ = cooperative
    monkeypatch.setattr(agent_main.Config, "from_env", classmethod(lambda cls: cfg))
    with pytest.raises(SystemExit, match="agent enable XX"):
        agent_main.main(argv=["--once", "cross-check", "--htx", "XX"])
    with pytest.raises(SystemExit):
        agent_main.main(argv=["--once", "harvest-ready", "--htx", "TC01"])


def test_improvement_time_reads_the_environment_and_refuses_a_bad_value():
    # The smoke starts the agent with 00:00: on a Monday before 06:30 (Vietnam) the default is not due yet.
    from datetime import time

    from dxos_agent.__main__ import _time_env

    assert _time_env({}, "DXOS_AGENT_IMPROVEMENT_AT", time(6, 30)) == time(6, 30)
    assert _time_env({"DXOS_AGENT_IMPROVEMENT_AT": " "}, "DXOS_AGENT_IMPROVEMENT_AT", time(6, 30)) == time(6, 30)
    assert _time_env({"DXOS_AGENT_IMPROVEMENT_AT": "00:00"}, "DXOS_AGENT_IMPROVEMENT_AT", time(6, 30)) == time(0, 0)
    with pytest.raises(ValueError):
        _time_env({"DXOS_AGENT_IMPROVEMENT_AT": "25:00"}, "DXOS_AGENT_IMPROVEMENT_AT", time(6, 30))


def _threshold_event(event_id: int, subject: str = "pond:A1") -> dict:
    return {"id": event_id, "occurred_at": "2026-11-24T03:00:00.000Z", "topic": "telemetry.reading.threshold_crossed", "subject": subject, "payload": {}}


_POND_APP = {"id": "shrimp-farm", "manifest": {"agent": {"actions": [{"name": "notify_low_oxygen"}], "workers": [
    {"name": "pond-watch", "path": "/agent/pond-watch", "every_minutes": 30, "on": ["telemetry.reading.threshold_crossed"]}]},
    "telemetry": {"asset_types": [{"kind": "pond"}]}}}


def test_the_event_dispatch_runs_before_a1_and_a_blocked_a1_cannot_delay_it(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.apps, gateway.events = [_POND_APP], [_threshold_event(5)]
    order = []
    monkeypatch.setattr(agent_main, "_journal_review_cycle", lambda *a, **k: order.append(("a1", list(getattr(gateway, "acked", [])))))
    monkeypatch.setattr(agent_main, "_digest_and_heartbeat", lambda *a, **k: order.append(("digest", None)))
    agent_main.run_once(cfg, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert gateway.worker_calls == [("shrimp-farm", "/agent/pond-watch", {"event_id": 5, "topic": "telemetry.reading.threshold_crossed", "subject": "pond:A1"})]
    assert order[0][0] == "digest" and ("a1", [5]) in order  # the page was acknowledged before A1 began


def test_run_event_dispatch_does_not_need_settings_or_the_llm_and_runs_for_a_cooperative_without_tea_core(cooperative):
    cfg, gateway = cooperative
    gateway.packs, gateway.apps = {"shrimp-core"}, [_POND_APP]
    gateway.events = [_threshold_event(5), _ticket_event(6)]
    gateway.get_settings = lambda: (_ for _ in ()).throw(RuntimeError("settings down"))
    agent_main.run_event_dispatch(cfg, {}, datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert len(gateway.worker_calls) == 1 and gateway.acked == [6]


def test_an_event_run_of_a13_passes_trigger_event_and_the_daily_run_does_not(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.events = [_ticket_event(4)]
    seen = []
    monkeypatch.setattr(agent_main.cross_check, "run_cross_check", lambda *a, **k: seen.append(k))
    runtimes: dict = {}
    t0 = datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc)
    agent_main.run_once(cfg, runtimes, now=t0)
    agent_main.run_once(cfg, runtimes, now=t0 + timedelta(minutes=1))
    assert seen == [{"trigger": "event"}, {}]


def test_a_failing_worker_page_lookup_keeps_the_page_unacknowledged(monkeypatch, cooperative):
    cfg, gateway = cooperative
    gateway.events = [_threshold_event(5)]
    monkeypatch.setattr(gateway, "get_enabled_apps", lambda: (_ for _ in ()).throw(RuntimeError("hasura down")))
    agent_main.run_once(cfg, {}, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    assert getattr(gateway, "acked", []) == []


def test_the_events_of_a_cycle_are_dispatched_once_per_cycle_and_a_second_cycle_has_nothing_to_do(cooperative):
    cfg, gateway = cooperative
    gateway.apps, gateway.events = [_POND_APP], [_threshold_event(5)]
    runtimes: dict = {}
    agent_main.run_once(cfg, runtimes, now=datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))
    agent_main.run_once(cfg, runtimes, now=datetime(2026, 11, 24, 3, 1, tzinfo=timezone.utc))
    assert len(gateway.worker_calls) == 1
