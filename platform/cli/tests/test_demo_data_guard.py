# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The guards of `demo-data` (no database): where it may run, what it refuses, and that one cooperative's failure does not stop the others."""
from datetime import date
from pathlib import Path

import psycopg
import pytest

from dxos_cli import demo_data
from dxos_cli.demo_data import common
from dxos_cli.demo_data.common import GeneratorError

ROOT = Path(__file__).resolve().parents[3]
ANCHOR = date(2026, 12, 1)


class Cur:
    def __init__(self, others):
        self.others = others

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, query, params=None):
        self.query = query

    def fetchall(self):
        return [(code,) for code in self.others]


class Conn:
    def __init__(self, others=()):
        self.others = others

    def cursor(self):
        return Cur(self.others)


def test_it_refuses_without_the_dev_opt_in_and_on_a_database_with_other_cooperatives():
    with pytest.raises(GeneratorError, match="DXOS_ALLOW_DEMO_DATA=1"):
        demo_data.guard_dev_database(Conn(), {})
    with pytest.raises(GeneratorError, match="DXOS_ALLOW_DEMO_DATA=1"):
        demo_data.guard_dev_database(Conn(), {"DXOS_ALLOW_DEMO_DATA": "0"})
    demo_data.guard_dev_database(Conn(), {"DXOS_ALLOW_DEMO_DATA": "1"})
    with pytest.raises(GeneratorError, match="HTX ngoài sáu HTX mẫu \\(HTXTHAT\\)"):
        demo_data.guard_dev_database(Conn(["HTXTHAT"]), {"DXOS_ALLOW_DEMO_DATA": "1"})
    demo_data.guard_dev_database(Conn(["HTXTHAT"]), {"DXOS_ALLOW_DEMO_DATA": "1"}, allow_other_htx=True)


def test_the_command_refuses_before_connecting_when_the_opt_in_is_missing_or_the_anchor_is_ahead(monkeypatch, capsys):
    from dxos_cli.__main__ import main

    monkeypatch.setenv("DXOS_DB_URL", "postgresql://nobody@127.0.0.1:1/none")
    monkeypatch.delenv("DXOS_ALLOW_DEMO_DATA", raising=False)
    assert main(["demo-data", "--anchor", "2999-01-01"]) == 1
    assert "ở tương lai" in capsys.readouterr().err
    assert main(["demo-data", "TC"]) == 1  # no database to connect to either: it fails, it never writes
    assert "demo-data:" in capsys.readouterr().err


def test_the_opt_in_is_given_per_run_never_by_a_compose_file():
    # ./dxos uses only docker/docker-compose.yml (dxos:24), so a value written in a compose file would hold on a release stack too.
    # The compose file passes the caller's value through with 0 as default; make demo-data and the CI smoke set it on their own line.
    dev = (ROOT / "docker" / "docker-compose.yml").read_text(encoding="utf-8")
    cli = dev.split("\n  dxos-cli:\n", 1)[1].split("\n\n", 1)[0]
    assert "DXOS_ALLOW_DEMO_DATA: ${DXOS_ALLOW_DEMO_DATA:-0}" in cli
    assert "DXOS_ALLOW_DEMO_DATA" not in (ROOT / "docker" / "docker-compose.release.yml").read_text(encoding="utf-8")
    assert "DXOS_ALLOW_DEMO_DATA" not in (ROOT / "dxos").read_text(encoding="utf-8")
    make = (ROOT / "Makefile").read_text(encoding="utf-8").split("\ndemo-data:", 1)[1].split("\n\n", 1)[0]
    assert "DXOS_ALLOW_DEMO_DATA=1 ./dxos demo data" in make
    smoke = (ROOT / "platform" / "tests" / "smoke-demo-data.sh").read_text(encoding="utf-8")
    assert "DXOS_ALLOW_DEMO_DATA=1" in smoke


class Module:
    SECTOR, PLUGIN, TABLES = "tea", None, ()

    def __init__(self, error=None):
        self.error = error

    def build(self, htx, rng, anchor, ref, defaults):
        if self.error and htx == "TC":
            raise self.error
        return type("P", (), {"htx": htx})()


@pytest.fixture
def runner(monkeypatch):
    calls = []
    state = {"generated": set(), "enabled": True, "error": None}
    monkeypatch.setattr(demo_data, "htx_exists", lambda cur, htx: True)
    monkeypatch.setattr(demo_data, "already_generated", lambda cur, htx: htx in state["generated"])
    monkeypatch.setattr(demo_data, "plugin_enabled", lambda cur, plugin, htx: state["enabled"])
    monkeypatch.setattr(demo_data, "load_reference", lambda sector: ({}, {}, None))
    monkeypatch.setattr(demo_data, "write_plan", lambda conn, plan: calls.append(("write", plan.htx)) or {"core.households": 1})

    def reset(conn, htx, tables, skipped=None):
        calls.append(("reset", htx))
        if skipped is not None and state["enabled"] is False:
            skipped.append("app_x.things")
        return {"core.households": 2}

    monkeypatch.setattr(demo_data, "reset_plan", reset)
    monkeypatch.setattr(demo_data, "HTX_SECTOR", {"TC": "tea", "LB": "tea"})
    holder = {}
    monkeypatch.setattr(demo_data, "SECTORS", {"tea": type("M", (Module,), {"PLUGIN": "plug"})()})
    return calls, state, holder


class Conn2:
    def cursor(self):
        return Cur(())


def run_lines(**kwargs):
    lines = []
    code = demo_data.run(Conn2(), anchor=ANCHOR, say=lines.append, **kwargs)
    return code, "\n".join(lines)


def test_an_error_in_one_cooperative_is_reported_for_it_and_the_others_go_on(runner):
    calls, state, _ = runner
    demo_data.SECTORS["tea"].error = psycopg.errors.UniqueViolation("duplicate key value violates unique constraint\nDETAIL: x")
    code, text = run_lines(htxs=[])
    assert code == 1 and calls == [("write", "LB")]
    assert "TC: lỗi cơ sở dữ liệu, giao dịch của HTX này đã huỷ: duplicate key" in text and "LB: đã thêm 1 dòng" in text
    demo_data.SECTORS["tea"].error = GeneratorError("hỏng")
    code, text = run_lines(htxs=[])
    assert code == 1 and "TC: hỏng" in text and "LB: đã thêm" in text


def test_reset_needs_a_generated_cooperative_unless_forced_and_names_a_missing_plugin(runner):
    calls, state, _ = runner
    code, text = run_lines(htxs=["TC"], reset=True)
    assert code == 0 and calls == [] and "chưa sinh dữ liệu nào" in text and "--force-reset" in text
    code, text = run_lines(htxs=["TC"], reset=True, force_reset=True)
    assert calls == [("reset", "TC")] and "đã xoá 2 dòng" in text
    state["generated"].add("LB")
    state["enabled"] = False  # the plugin was removed: the generated households are still deleted, and the rest is said
    calls.clear()
    code, text = run_lines(htxs=["LB"], reset=True)
    assert calls == [("reset", "LB")] and "không còn bảng" in text and "things" in text
    code, text = run_lines(htxs=["LB"])  # a plain run says why it skips, and how to clean up
    assert "chưa bật" in text and "--reset để xoá" in text and ("write", "LB") not in calls
