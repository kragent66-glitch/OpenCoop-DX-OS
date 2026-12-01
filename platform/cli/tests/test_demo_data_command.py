# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""`demo-data` is reachable: the CLI subcommand, `./dxos demo data` and `make demo-data` (no database)."""


def test_cli_command_reports_a_bad_anchor_without_touching_the_database(capsys, monkeypatch):
    from dxos_cli.__main__ import main

    monkeypatch.delenv("DXOS_DB_URL", raising=False)
    assert main(["demo-data", "TC", "--anchor", "1/12/2026"]) == 1
    assert "demo-data: Ngày neo" in capsys.readouterr().err


def test_dxos_script_and_make_reach_the_command():
    from pathlib import Path

    root = Path(__file__).resolve().parents[3]
    script, makefile = (root / "dxos").read_text(encoding="utf-8"), (root / "Makefile").read_text(encoding="utf-8")
    assert "demo data [HTX...] [--reset] [--seed" in script and 'data) shift; cd "$ROOT"; cli demo-data "$@"' in script
    assert 'accounts) shift; cd "$ROOT"; demo_accounts "$@"' in script
    assert ".PHONY: demo-data" in makefile and "./dxos demo data $(DEMO_DATA_ARGS)" in makefile
