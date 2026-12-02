# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import json
import os
import re
import shutil
from pathlib import Path

import psycopg
import pytest
import yaml
from psycopg.types.json import Jsonb

from dxos_cli import commands
from dxos_cli.__main__ import main
from dxos_cli.compose import render_app_compose


def runtime_files(root):
    runtime = root / "docker" / "runtime"
    return {str(p.relative_to(runtime)): p.read_text(encoding="utf-8") for p in sorted(runtime.rglob("*")) if p.is_file()}


def gateway_text(root):
    return (root / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")


def base_text(root):
    return (root / "platform" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")


def app_dir(root):
    return str(root / "miniapps" / "tea-tour")


def root_db_url():
    return os.environ["DXOS_DB_URL"]


def test_prepare_twice_is_idempotent(root):
    assert main(["prepare", app_dir(root)]) == 0
    first = runtime_files(root)
    assert main(["prepare", app_dir(root)]) == 0
    assert runtime_files(root) == first
    assert set(first) == {"apps/tea-tour.pending.json", "apps/tea-tour.env", "apps/tea-tour.compose.yml",
                          "gateway/apps/tea-tour.yaml", "gateway/apisix.yaml"}
    journal = json.loads(first["apps/tea-tour.pending.json"])
    assert journal["completed"] == ["validate", "database", "telemetry", "gateway", "compose", "workflows"]
    # Recorded before the first run created anything, and kept by the re-run that sees the new schema.
    assert journal["database"] == {"schema_existed": False, "role_existed": False}
    assert journal["manifest"]["id"] == "tea-tour"
    assert "app-tea-tour-public-1" in first["gateway/apisix.yaml"]
    manifest = journal["manifest"]
    assert yaml.safe_load(first["apps/tea-tour.compose.yml"]) == render_app_compose(manifest, Path("miniapps/tea-tour"))


def test_list_shows_installed_apps(root, capsys):
    assert main(["list"]) == 0
    assert "tea-tour" not in capsys.readouterr().out
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    assert not (root / "docker" / "runtime" / "apps" / "tea-tour.pending.json").exists()
    capsys.readouterr()
    assert main(["list"]) == 0
    app_id, version, installed_at = capsys.readouterr().out.strip().split("\t")
    assert (app_id, version) == ("tea-tour", "0.1.0")
    assert installed_at.startswith("20")


def test_prepare_refuses_installed_app(root, capsys):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    capsys.readouterr()
    assert main(["prepare", app_dir(root)]) == 1
    assert "đã được cài" in capsys.readouterr().err


def test_prepare_refuses_a_reserved_schema_before_anything_is_prepared(root, capsys):
    shutil.copytree(root / "miniapps" / "tea-tour", root / "miniapps" / "tea")
    manifest = root / "miniapps" / "tea" / "app.yaml"
    manifest.write_text(manifest.read_text(encoding="utf-8").replace("id: tea-tour", "id: tea"), encoding="utf-8")
    assert main(["prepare", str(root / "miniapps" / "tea")]) == 1
    assert "app_tea" in capsys.readouterr().err
    assert runtime_files(root) == {}


def test_failed_gateway_step_leaves_no_trace(root, capsys):
    # A foreign fragment makes sync_gateway refuse, so the gateway step fails after writing its own fragment.
    other = root / "docker" / "runtime" / "gateway" / "apps" / "other.yaml"
    other.parent.mkdir(parents=True)
    other.write_text("- {id: app-other-public-1, uri: /api/data/graphql}\n", encoding="utf-8")
    assert main(["prepare", app_dir(root)]) == 1
    assert "gateway" in capsys.readouterr().err
    assert set(runtime_files(root)) == {"gateway/apps/other.yaml"}


def test_abort_restores_the_gateway_file(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["abort", "tea-tour"]) == 0
    assert runtime_files(root) == {"gateway/apisix.yaml": base_text(root)}
    assert main(["commit", "tea-tour"]) == 1


class FakeDatabaseStep:
    purged = []

    def __init__(self, root, app_id, manifest=None, app_dir=None):
        self.app_id = app_id
        self.name = "database"

    def apply(self):
        pass

    def undo(self):
        pass

    def purge(self):
        FakeDatabaseStep.purged.append(self.app_id)


def test_remove_keeps_schema_without_purge(root, monkeypatch, capsys):
    monkeypatch.setattr(commands, "DatabaseStep", FakeDatabaseStep)
    monkeypatch.setattr(FakeDatabaseStep, "purged", [])
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    assert main(["remove", "tea-tour"]) == 0
    assert FakeDatabaseStep.purged == []
    assert gateway_text(root) == base_text(root)
    # The env file (gateway secret) stays like the data does; --purge below removes it with the schema.
    assert set(runtime_files(root)) == {"gateway/apisix.yaml", "apps/tea-tour.env"}
    assert runtime_files(root)["gateway/apisix.yaml"] == base_text(root)
    capsys.readouterr()
    assert main(["list"]) == 0
    assert capsys.readouterr().out.strip() == "Chưa cài app nào"
    # Everything is already gone; --purge still succeeds and drops the data.
    assert main(["remove", "tea-tour", "--purge"]) == 0
    assert FakeDatabaseStep.purged == ["tea-tour"]


def test_remove_expires_the_open_proposals_of_the_app_only(root, monkeypatch):
    # Test 16: an action of a removed app can no longer run, so its open proposals expire; others stay as they are.
    monkeypatch.setattr(commands, "DatabaseStep", FakeDatabaseStep)
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    rows = [("app.tea-tour.promotion.create", "proposed", "a"), ("app.tea-tour.promotion.create", "executed", "b"),
            ("app.tea-tour-x.other", "proposed", "c"), ("journal.approve", "proposed", "d")]
    with psycopg.connect(root_db_url()) as conn:
        for kind, status, key in rows:
            conn.execute("INSERT INTO platform.agent_proposals (htx_code, agent, kind, payload, reason_vi, evidence, risk, status,"
                         " dedupe_key, expires_at) VALUES ('TC', 'app:tea-tour', %s, '{}', 'x', '{}', 'low', %s, %s,"
                         " now() + interval '1 day')", (kind, status, key))
    assert main(["remove", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        got = dict(conn.execute("SELECT dedupe_key, status FROM platform.agent_proposals WHERE htx_code = 'TC'").fetchall())
        conn.execute("DELETE FROM platform.agent_proposals WHERE htx_code = 'TC'")
    assert got == {"a": "expired", "b": "executed", "c": "proposed", "d": "proposed"}


def test_commands_refuse_an_id_that_is_a_path(root, capsys):
    assert main(["abort", "../../etc"]) == 1
    assert "không hợp lệ" in capsys.readouterr().err


def test_abort_refuses_a_registered_app(root, capsys):
    assert main(["prepare", app_dir(root)]) == 0
    journal = root / "docker" / "runtime" / "apps" / "tea-tour.pending.json"
    saved = journal.read_text(encoding="utf-8")
    assert main(["commit", "tea-tour"]) == 0
    journal.write_text(saved, encoding="utf-8")  # as if commit wrote the row, then failed to delete the journal
    capsys.readouterr()
    assert main(["abort", "tea-tour"]) == 1
    assert "đã được đăng ký" in capsys.readouterr().err
    assert journal.exists()
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM pg_namespace WHERE nspname = 'app_tea_tour'").fetchone() == (1,)
    assert main(["remove", "tea-tour"]) == 0
    assert not journal.exists()


def test_remove_undoes_an_uncommitted_install(root):
    assert main(["prepare", app_dir(root)]) == 0
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'app_tea_tour'").fetchone() == (1,)
    assert main(["remove", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM pg_namespace WHERE nspname = 'app_tea_tour'").fetchone() == (0,)
        assert conn.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'app_tea_tour'").fetchone() == (0,)
    assert runtime_files(root) == {"gateway/apisix.yaml": base_text(root)}


def test_remove_with_a_corrupt_journal(root, capsys):
    assert main(["prepare", app_dir(root)]) == 0
    (root / "docker" / "runtime" / "apps" / "tea-tour.pending.json").write_text("{torn", encoding="utf-8")
    capsys.readouterr()
    # Without the journal the CLI cannot tell what this install created, so the data stays and the error says why.
    assert main(["remove", "tea-tour"]) == 1
    assert "Nhật ký" in capsys.readouterr().err
    assert gateway_text(root) == base_text(root)
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'app_tea_tour'").fetchone() == (1,)
    assert main(["remove", "tea-tour", "--purge"]) == 0  # --purge needs no journal
    assert runtime_files(root) == {"gateway/apisix.yaml": base_text(root)}
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'app_tea_tour'").fetchone() == (0,)


def test_abort_undoes_a_crash_inside_the_database_step(root, monkeypatch):
    def crash(*args):
        raise KeyboardInterrupt  # not an Exception: no in-process undo runs, as with a killed process

    # The schema and role exist, the journal has the "database" entry, but the step is not recorded as completed.
    real = commands.database.write_env_file
    monkeypatch.setattr(commands.database, "write_env_file", crash)
    try:
        main(["prepare", app_dir(root)])
    except KeyboardInterrupt:
        pass
    monkeypatch.setattr(commands.database, "write_env_file", real)
    journal = json.loads((root / "docker" / "runtime" / "apps" / "tea-tour.pending.json").read_text(encoding="utf-8"))
    assert journal["completed"] == ["validate"] and "database" in journal
    assert main(["abort", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM pg_namespace WHERE nspname = 'app_tea_tour'").fetchone() == (0,)
        assert conn.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'app_tea_tour'").fetchone() == (0,)
    assert runtime_files(root) == {}  # the crash came before the gateway step, and abort removed the journal


def install_tea_tour(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO platform.app_enablements (app_id, htx_code, enabled_by) VALUES ('tea-tour', 'htx-a', 't')"
                     " ON CONFLICT DO NOTHING")


def new_version(root):
    """tea-tour 0.2.0: a new protected route, a new menu entry and a second migration."""
    path = root / "miniapps" / "tea-tour"
    text = (path / "app.yaml").read_text(encoding="utf-8")
    text = text.replace("version: 0.1.0", "version: 0.2.0").replace(
        "    /: [manager, officer, farmer]\n", "    /: [manager, officer, farmer]\n    /reports: [manager]\n")
    text += "  - { label: Báo cáo, path: /reports, roles: [manager] }\n"
    (path / "app.yaml").write_text(text, encoding="utf-8")
    (path / "migrations" / "002_extra.sql").write_text("CREATE TABLE extra (id int, htx_code text NOT NULL);\n", encoding="utf-8")
    return str(path)


def enablements(root):
    with psycopg.connect(root_db_url()) as conn:
        return conn.execute("SELECT htx_code FROM platform.app_enablements WHERE app_id = 'tea-tour' ORDER BY 1").fetchall()


def test_upgrade_keeps_enablements(root):
    install_tea_tour(root)
    before = enablements(root)
    assert before == [("*",), ("htx-a",)]
    assert main(["upgrade-prepare", new_version(root)]) == 0
    assert main(["upgrade-commit", "tea-tour"]) == 0
    assert enablements(root) == before


def test_upgrade_of_an_unregistered_app_is_refused(root, capsys):
    assert main(["upgrade-prepare", app_dir(root)]) == 1
    assert "App 'tea-tour' chưa được cài; dùng install" in capsys.readouterr().err
    assert runtime_files(root) == {}


def test_upgrade_registers_the_new_version_and_menu(root):
    install_tea_tour(root)
    assert main(["upgrade-prepare", new_version(root)]) == 0
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT version FROM platform.installed_apps").fetchone() == ("0.1.0",)  # not before commit
    assert main(["upgrade-commit", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        version, menu, manifest = conn.execute("SELECT version, menu, manifest FROM platform.installed_apps").fetchone()
        assert conn.execute("SELECT count(*) FROM app_tea_tour.extra").fetchone() == (0,)  # the pending migration ran
    assert version == "0.2.0" and manifest["version"] == "0.2.0"
    assert [m["path"] for m in menu] == ["/", "/guide", "/reports"]
    assert not (root / "docker" / "runtime" / "apps" / "tea-tour.pending.json").exists()


def test_upgrade_writes_the_new_route(root):
    install_tea_tour(root)
    assert "/reports" not in gateway_text(root)
    assert main(["upgrade-prepare", new_version(root)]) == 0
    assert "/reports" in gateway_text(root)


def test_second_upgrade_to_the_same_version_is_a_no_op(root):
    install_tea_tour(root)
    path = new_version(root)
    for _ in range(2):
        assert main(["upgrade-prepare", path]) == 0
        assert main(["upgrade-commit", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT version FROM platform.installed_apps").fetchone() == ("0.2.0",)
    assert enablements(root) == [("*",), ("htx-a",)]


def test_failed_upgrade_step_keeps_the_live_route_and_version(root, monkeypatch):
    install_tea_tour(root)
    live = gateway_text(root)
    path = new_version(root)

    def fail(self):
        raise commands.InstallError("compose hỏng")

    monkeypatch.setattr(commands.UpgradeComposeStep, "apply", fail)
    assert main(["upgrade-prepare", path]) == 1
    assert gateway_text(root) == live and "/reports" not in live
    assert (root / "docker" / "runtime" / "apps" / "tea-tour.compose.yml").exists()
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT version FROM platform.installed_apps").fetchone() == ("0.1.0",)


def test_install_without_a_database_still_gets_a_secret_env_file_and_matching_routes(root):
    manifest_file = root / "miniapps" / "tea-tour" / "app.yaml"
    manifest = yaml.safe_load(manifest_file.read_text(encoding="utf-8"))
    del manifest["database"]
    manifest_file.write_text(yaml.safe_dump(manifest), encoding="utf-8")
    assert main(["prepare", app_dir(root)]) == 0
    env = root / "docker" / "runtime" / "apps" / "tea-tour.env"
    assert (env.stat().st_mode & 0o777) == 0o600
    key, secret = env.read_text(encoding="utf-8").strip().split("=", 1)
    assert key == "DXOS_APP_GATEWAY_SECRET"
    routes = yaml.safe_load((root / "docker" / "runtime" / "gateway" / "apps" / "tea-tour.yaml").read_text(encoding="utf-8"))
    assert routes and all(r["plugins"]["proxy-rewrite"]["headers"]["set"] == {"X-Dxos-App-Gateway": secret} for r in routes)
    compose = yaml.safe_load((root / "docker" / "runtime" / "apps" / "tea-tour.compose.yml").read_text(encoding="utf-8"))
    assert compose["services"]["app-tea-tour"]["env_file"] == [f"runtime/{os.environ.get('DXOS_RUNTIME_SUBDIR', 'docker')}/apps/tea-tour.env"]
    assert not (root / "docker" / "runtime" / "apps" / "tea-tour.recreate").exists()  # a fresh install needs no recreate
    assert main(["prepare", app_dir(root)]) == 0  # a re-run keeps the secret
    assert env.read_text(encoding="utf-8").strip() == f"{key}={secret}"
    assert main(["remove", "tea-tour", "--purge"]) == 0
    assert not env.exists()


def _without_database(root):
    manifest_file = root / "miniapps" / "tea-tour" / "app.yaml"
    manifest = yaml.safe_load(manifest_file.read_text(encoding="utf-8"))
    del manifest["database"]
    manifest_file.write_text(yaml.safe_dump(manifest), encoding="utf-8")


def test_a_failed_install_of_an_app_without_a_database_leaves_no_env_file(root, monkeypatch):
    # The gateway step makes the app's secret; when a later step fails, the app was never installed, so the secret goes too.
    _without_database(root)

    def fail(self):
        raise commands.InstallError("compose hỏng")

    monkeypatch.setattr(commands.ComposeStep, "apply", fail)
    assert main(["prepare", app_dir(root)]) == 1
    assert not (root / "docker" / "runtime" / "apps" / "tea-tour.env").exists()
    assert not any("tea-tour" in name for name in runtime_files(root))


def test_abort_of_an_app_without_a_database_leaves_no_env_file(root):
    # The smoke's broken-health case: prepare succeeds, the health wait fails, and abort runs in a new process with fresh
    # steps, so what this install made must come from the journal, not from memory.
    _without_database(root)
    assert main(["prepare", app_dir(root)]) == 0
    assert (root / "docker" / "runtime" / "apps" / "tea-tour.env").exists()
    assert main(["abort", "tea-tour"]) == 0
    assert runtime_files(root) == {"gateway/apisix.yaml": base_text(root)}


def test_abort_keeps_a_secret_that_existed_before_the_install(root):
    _without_database(root)
    env = root / "docker" / "runtime" / "apps" / "tea-tour.env"
    env.parent.mkdir(parents=True, exist_ok=True)
    env.write_text("DXOS_APP_GATEWAY_SECRET=kept\n", encoding="utf-8")
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["abort", "tea-tour"]) == 0
    assert "DXOS_APP_GATEWAY_SECRET=kept" in env.read_text(encoding="utf-8")


def test_a_failed_gateway_step_of_an_app_without_a_database_leaves_no_trace(root, capsys):
    _without_database(root)
    other = root / "docker" / "runtime" / "gateway" / "apps" / "other.yaml"
    other.parent.mkdir(parents=True)
    other.write_text("- {id: app-other-public-1, uri: /api/data/graphql}\n", encoding="utf-8")
    assert main(["prepare", app_dir(root)]) == 1
    assert set(runtime_files(root)) == {"gateway/apps/other.yaml"}


# --- telemetry step (spec 4.4, 4.8): kinds a plugin declares -------------------------------------------------------

TANK = {"kind": "sample_tank", "label_vi": "Bể mẫu", "ngsi_type": "Tank",
        "sensors": [{"name": "level", "unit": "cm", "min": 0, "max": 300}]}
PUMP = {**TANK, "kind": "sample_pump", "label_vi": "Bơm mẫu", "ngsi_type": "Pump"}


@pytest.fixture(autouse=True)
def clean_telemetry(pg_url):
    def wipe():
        with psycopg.connect(pg_url, autocommit=True) as conn:
            conn.execute("TRUNCATE telemetry.assets, telemetry.asset_readings, telemetry.asset_kinds")
    wipe()
    yield
    wipe()


def declare(root, *types):
    manifest_file = root / "miniapps" / "tea-tour" / "app.yaml"
    manifest = yaml.safe_load(manifest_file.read_text(encoding="utf-8"))
    manifest["requires"] = {"core": ">=1.27.0"}
    manifest["telemetry"] = {"asset_types": list(types)}
    manifest_file.write_text(yaml.safe_dump(manifest, allow_unicode=True), encoding="utf-8")


def bump_to_0_2_0(root, *types):
    declare(root, *types)
    manifest_file = root / "miniapps" / "tea-tour" / "app.yaml"
    manifest = yaml.safe_load(manifest_file.read_text(encoding="utf-8"))
    manifest["version"] = "0.2.0"
    manifest_file.write_text(yaml.safe_dump(manifest, allow_unicode=True), encoding="utf-8")
    return app_dir(root)


def kinds_state():
    with psycopg.connect(root_db_url()) as conn:
        return conn.execute("SELECT kind, owner_app, active, sensors FROM telemetry.asset_kinds ORDER BY kind").fetchall()


def journal_of(root):
    return json.loads((root / "docker" / "runtime" / "apps" / "tea-tour.pending.json").read_text(encoding="utf-8"))


def test_steps_run_in_the_documented_order(root):
    assert [s.name for s in commands._steps(root, "tea-tour")] == ["validate", "database", "telemetry", "gateway", "compose", "workflows"]


def test_prepare_registers_the_kinds_and_journals_them(root):
    declare(root, TANK, PUMP)
    assert main(["prepare", app_dir(root)]) == 0
    assert kinds_state() == [("sample_pump", "tea-tour", True, PUMP["sensors"]), ("sample_tank", "tea-tour", True, TANK["sensors"])]
    journal = journal_of(root)
    assert journal["completed"] == ["validate", "database", "telemetry", "gateway", "compose", "workflows"]
    assert journal["telemetry_created"] == ["sample_tank", "sample_pump"]


def test_an_app_without_telemetry_registers_nothing(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert kinds_state() == [] and journal_of(root)["telemetry_created"] == []


def test_abort_deletes_the_kinds_the_install_created(root):
    declare(root, TANK)
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["abort", "tea-tour"]) == 0
    assert kinds_state() == []


def test_telemetry_undo_is_safe_twice_and_needs_no_manifest(root):
    declare(root, TANK)
    assert main(["prepare", app_dir(root)]) == 0
    step = commands.TelemetryStep(root, "tea-tour")
    step.undo()
    step.undo()
    assert kinds_state() == []


def test_undo_keeps_a_created_kind_that_has_assets(root):
    declare(root, TANK)
    assert main(["prepare", app_dir(root)]) == 0
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code) VALUES ('TC', 'sample_tank', 'T1')")
    assert main(["abort", "tea-tour"]) == 0
    assert [row[0] for row in kinds_state()] == ["sample_tank"]


def test_a_failed_install_leaves_an_existing_kind_exactly_as_it_was(root, monkeypatch):
    # Reinstall of a removed app: the kind exists, inactive, with the old declaration.
    old = [{"name": "level", "unit": "cm", "min": 0, "max": 100}]
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, ngsi_type, sensors, active)"
                     " VALUES ('sample_tank', 'tea-tour', 'Cũ', NULL, %s, false)", (Jsonb(old),))
    before = kinds_state()
    declare(root, TANK)

    def fail(self):
        raise commands.InstallError("compose hỏng")

    monkeypatch.setattr(commands.ComposeStep, "apply", fail)
    assert main(["prepare", app_dir(root)]) == 1
    assert kinds_state() == before
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT label_vi, ngsi_type FROM telemetry.asset_kinds").fetchone() == ("Cũ", None)


def test_a_kind_of_another_app_stops_the_install_and_stays_untouched(root, capsys):
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, sensors) VALUES ('sample_tank', 'other', 'x', '[]')")
    declare(root, TANK)
    assert main(["prepare", app_dir(root)]) == 1
    assert "'other'" in capsys.readouterr().err
    assert kinds_state() == [("sample_tank", "other", True, [])]
    assert runtime_files(root) == {}


def test_remove_deactivates_the_kinds_and_deletes_nothing(root):
    declare(root, TANK)
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code) VALUES ('TC', 'sample_tank', 'T1')")
        conn.execute("INSERT INTO telemetry.asset_readings (htx_code, asset_kind, asset_code, sensor, ts, value)"
                     " VALUES ('TC', 'sample_tank', 'T1', 'level', now(), 5)")
    assert main(["remove", "tea-tour", "--purge"]) == 0
    assert [(k, active) for k, _, active, _ in kinds_state()] == [("sample_tank", False)]
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM telemetry.assets").fetchone() == (1,)
        assert conn.execute("SELECT count(*) FROM telemetry.asset_readings").fetchone() == (1,)
        assert conn.execute("SELECT count(*) FROM telemetry.registered_assets WHERE asset_kind = 'sample_tank'").fetchone() == (0,)


def test_reinstall_after_remove_activates_the_kind_again(root):
    declare(root, TANK)
    install_tea_tour(root)
    assert main(["remove", "tea-tour"]) == 0
    assert main(["prepare", app_dir(root)]) == 0
    assert [(k, active) for k, _, active, _ in kinds_state()] == [("sample_tank", True)]
    assert journal_of(root)["telemetry_created"] == []  # it existed, so a failed reinstall would not delete it


def test_upgrade_deactivates_a_kind_dropped_from_the_manifest(root):
    declare(root, TANK, PUMP)
    install_tea_tour(root)
    path = bump_to_0_2_0(root, TANK)
    assert main(["upgrade-prepare", path]) == 0
    assert main(["upgrade-commit", "tea-tour"]) == 0
    assert [(k, active) for k, _, active, _ in kinds_state()] == [("sample_pump", False), ("sample_tank", True)]


def test_a_failed_upgrade_restores_the_kinds(root, monkeypatch):
    declare(root, TANK, PUMP)
    install_tea_tour(root)
    before = kinds_state()
    path = bump_to_0_2_0(root, TANK)

    def fail(self):
        raise commands.InstallError("compose hỏng")

    monkeypatch.setattr(commands.UpgradeComposeStep, "apply", fail)
    assert main(["upgrade-prepare", path]) == 1
    assert kinds_state() == before


def test_a_malformed_telemetry_block_is_reported_by_validate_not_by_prepare(root, capsys):
    manifest_file = root / "miniapps" / "tea-tour" / "app.yaml"
    manifest = yaml.safe_load(manifest_file.read_text(encoding="utf-8"))
    manifest["requires"] = {"core": ">=1.27.0"}
    manifest["telemetry"] = {"asset_types": [{"label_vi": "thiếu kind"}, "x"]}
    manifest_file.write_text(yaml.safe_dump(manifest, allow_unicode=True), encoding="utf-8")
    assert main(["prepare", app_dir(root)]) == 1
    assert "telemetry" in capsys.readouterr().err
    assert kinds_state() == []


def test_a_conflict_on_the_second_kind_leaves_a_fresh_install_untouched(root, capsys):
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, sensors) VALUES ('sample_pump', 'other', 'x', '[]')")
    declare(root, TANK, PUMP)
    assert main(["prepare", app_dir(root)]) == 1
    assert "'other'" in capsys.readouterr().err
    assert kinds_state() == [("sample_pump", "other", True, [])]  # sample_tank was not left behind


def test_a_conflict_on_the_second_kind_leaves_a_reinstall_exactly_as_it_was(root):
    old = [{"name": "level", "unit": "cm", "min": 0, "max": 100}]
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, sensors, active)"
                     " VALUES ('sample_tank', 'tea-tour', 'Cũ', %s, false)", (Jsonb(old),))
        conn.execute("INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, sensors) VALUES ('sample_pump', 'other', 'x', '[]')")
    before = kinds_state()
    declare(root, TANK, PUMP)
    assert main(["prepare", app_dir(root)]) == 1
    assert kinds_state() == before


def test_a_failed_install_restores_updated_at_too(root, monkeypatch):
    with psycopg.connect(root_db_url()) as conn:
        conn.execute("INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, sensors, active, updated_at)"
                     " VALUES ('sample_tank', 'tea-tour', 'Cũ', '[]', false, '2026-01-02T03:04:05+00:00')")
        before = conn.execute("SELECT updated_at FROM telemetry.asset_kinds").fetchone()
    declare(root, TANK)

    def fail(self):
        raise commands.InstallError("compose hỏng")

    monkeypatch.setattr(commands.ComposeStep, "apply", fail)
    assert main(["prepare", app_dir(root)]) == 1
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT updated_at FROM telemetry.asset_kinds").fetchone() == before


def test_a_second_prepare_with_an_added_kind_records_it_for_abort(root):
    declare(root, TANK)
    assert main(["prepare", app_dir(root)]) == 0
    declare(root, TANK, PUMP)
    assert main(["prepare", app_dir(root)]) == 0
    assert journal_of(root)["telemetry_created"] == ["sample_tank", "sample_pump"]
    assert main(["abort", "tea-tour"]) == 0
    assert kinds_state() == []

# --- workflows step (spec 4.5, 4.8): n8n workflows staged for ./dxos -------------------------------------------------

def stage_of(root, app_id="workflow-app"):
    stage = root / "docker" / "runtime" / "n8n" / "apps" / app_id
    return {p.name: p.read_text(encoding="utf-8") for p in sorted(stage.glob("*")) if p.is_file()} if stage.exists() else {}


@pytest.fixture
def workflow_app(root):
    path = root / "miniapps" / "workflow-app"
    shutil.copytree(Path(__file__).parent / "fixtures" / "workflow-app", path)
    return str(path)


def test_prepare_stages_the_workflows_as_the_last_step(root, workflow_app):
    assert main(["prepare", workflow_app]) == 0
    journal = json.loads((root / "docker" / "runtime" / "apps" / "workflow-app.pending.json").read_text(encoding="utf-8"))
    assert journal["completed"] == ["validate", "database", "telemetry", "gateway", "compose", "workflows"]
    staged = stage_of(root)
    assert list(staged) == ["ping.json"] and json.loads(staged["ping.json"])["id"] == "app-workflow-app-ping"
    assert main(["commit", "workflow-app"]) == 0


def test_prepare_refuses_a_bad_workflow_and_leaves_nothing(root, workflow_app, capsys):
    ping = Path(workflow_app) / "workflows" / "ping.json"
    ping.write_text(ping.read_text(encoding="utf-8").replace("n8n-nodes-base.noOp", "x").replace("n8n-nodes-base.httpRequest", "n8n-nodes-base.code"), encoding="utf-8")
    assert main(["prepare", workflow_app]) == 1
    assert "n8n-nodes-base.code" in capsys.readouterr().err
    assert stage_of(root) == {} and runtime_files(root) == {}


def test_abort_turns_the_staged_workflows_into_stubs(root, workflow_app):
    assert main(["prepare", workflow_app]) == 0
    assert main(["abort", "workflow-app"]) == 0
    staged = stage_of(root)
    assert list(staged) == ["ping.archived.json"] and json.loads(staged["ping.archived.json"])["isArchived"] is True
    assert main(["abort", "workflow-app"]) == 0  # nothing to undo any more, and no failure
    assert list(stage_of(root)) == ["ping.archived.json"]


def test_abort_after_a_crash_inside_the_workflows_step_leaves_only_stubs(root, workflow_app, monkeypatch):
    original = commands.WorkflowStep.apply

    def crash_after_writing(self):
        original(self)
        raise SystemExit("crash")  # not an Exception: run_steps does not undo, like a killed process

    monkeypatch.setattr(commands.WorkflowStep, "apply", crash_after_writing)
    with pytest.raises(SystemExit):
        main(["prepare", workflow_app])
    assert list(stage_of(root)) == ["ping.json"]
    assert main(["abort", "workflow-app"]) == 0
    assert list(stage_of(root)) == ["ping.archived.json"]


def test_upgrade_stages_new_and_archives_dropped_workflows(root, workflow_app):
    assert main(["prepare", workflow_app]) == 0 and main(["commit", "workflow-app"]) == 0
    app = Path(workflow_app)
    (app / "workflows" / "pong.json").write_text(
        (app / "workflows" / "ping.json").read_text(encoding="utf-8").replace("app-workflow-app/ping", "app-workflow-app/pong"), encoding="utf-8")
    text = (app / "app.yaml").read_text(encoding="utf-8").replace("version: 0.1.0", "version: 0.2.0").replace(
        "{ name: ping, file: workflows/ping.json }", "{ name: pong, file: workflows/pong.json }")
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["upgrade-prepare", workflow_app]) == 0
    assert sorted(stage_of(root)) == ["ping.archived.json", "pong.json"]
    assert main(["upgrade-commit", "workflow-app"]) == 0


def test_a_failed_upgrade_keeps_the_staged_workflows_of_the_live_version(root, workflow_app, monkeypatch):
    assert main(["prepare", workflow_app]) == 0 and main(["commit", "workflow-app"]) == 0
    before = stage_of(root)
    app = Path(workflow_app)
    (app / "app.yaml").write_text((app / "app.yaml").read_text(encoding="utf-8").replace("version: 0.1.0", "version: 0.2.0")
                                  .replace("  - { name: ping, file: workflows/ping.json }\n", ""), encoding="utf-8")

    def fail(self):
        raise commands.InstallError("lỗi sau bước workflows")

    monkeypatch.setattr(commands.UpgradeWorkflowStep, "apply", lambda self: (commands.WorkflowStep.apply(self), fail(self)))
    assert main(["upgrade-prepare", workflow_app]) == 1
    assert stage_of(root) == before


def test_a_failed_upgrade_after_n8n_is_rolled_back_from_the_journal(root, workflow_app):
    assert main(["prepare", workflow_app]) == 0 and main(["commit", "workflow-app"]) == 0
    app = Path(workflow_app)
    (app / "workflows" / "pong.json").write_text(
        (app / "workflows" / "ping.json").read_text(encoding="utf-8").replace("app-workflow-app/ping", "app-workflow-app/pong"), encoding="utf-8")
    before = stage_of(root)
    (app / "app.yaml").write_text((app / "app.yaml").read_text(encoding="utf-8").replace("version: 0.1.0", "version: 0.2.0").replace(
        "{ name: ping, file: workflows/ping.json }", "{ name: pong, file: workflows/pong.json }"), encoding="utf-8")
    assert main(["upgrade-prepare", workflow_app]) == 0  # the shell now applies; say it fails after that
    journal = json.loads((root / "docker" / "runtime" / "apps" / "workflow-app.pending.json").read_text(encoding="utf-8"))
    assert journal["workflows_previous"] == ["ping"]
    assert sorted(stage_of(root)) == ["ping.archived.json", "pong.json"]
    for _ in range(2):
        assert main(["workflows-rollback", "workflow-app"]) == 0
        files = stage_of(root)
        assert files["ping.json"] == before["ping.json"] and sorted(files) == ["ping.json", "pong.archived.json"]
    assert not (root / "docker" / "runtime" / "n8n" / "apps" / "workflow-app" / "previous").exists()


def test_upgrade_commit_forgets_previous(root, workflow_app):
    assert main(["prepare", workflow_app]) == 0 and main(["commit", "workflow-app"]) == 0
    assert main(["upgrade-prepare", workflow_app]) == 0
    assert (root / "docker" / "runtime" / "n8n" / "apps" / "workflow-app" / "previous" / "ping.json").exists()
    assert main(["upgrade-commit", "workflow-app"]) == 0
    assert not (root / "docker" / "runtime" / "n8n" / "apps" / "workflow-app" / "previous").exists()


def test_rollback_without_a_journal_does_nothing(root, workflow_app):
    assert main(["workflows-rollback", "workflow-app"]) == 0
    assert runtime_files(root) == {}  # nothing written, no stage directory made
    assert main(["prepare", workflow_app]) == 0 and main(["commit", "workflow-app"]) == 0
    before = stage_of(root)
    assert main(["workflows-rollback", "workflow-app"]) == 0  # the journal is gone after commit
    assert stage_of(root) == before and sorted(before) == ["ping.json"]


def all_enablements(root):
    with psycopg.connect(root_db_url()) as conn:
        return [row[0] for row in conn.execute("SELECT htx_code FROM platform.app_enablements WHERE app_id = 'tea-tour' ORDER BY 1")]


def test_commit_enable_for_one_cooperative_enables_only_it(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--enable-for", "ST"]) == 0
    assert all_enablements(root) == ["ST"]


def test_commit_enable_for_two_cooperatives_enables_both_and_not_every_cooperative(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--enable-for", "ST,TC"]) == 0
    assert all_enablements(root) == ["ST", "TC"]


def test_commit_without_enable_for_still_enables_every_cooperative(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    assert all_enablements(root) == ["*"]


def test_commit_no_enable_all_still_enables_nobody(root):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--no-enable-all"]) == 0
    assert all_enablements(root) == []


@pytest.mark.parametrize("codes", ["st", "ST,", ",ST", "S T", "ST;DROP", "A" * 21, "", "ST,*"])
def test_commit_enable_for_refuses_a_bad_code_and_registers_nothing(root, capsys, codes):
    assert main(["prepare", app_dir(root)]) == 0
    capsys.readouterr()
    assert main(["commit", "tea-tour", "--enable-for", codes]) == 1
    assert "Mã HTX" in capsys.readouterr().err
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM platform.installed_apps").fetchone() == (0,)
    assert all_enablements(root) == []
    assert main(["commit", "tea-tour", "--enable-for", "ST"]) == 0  # the prepared install is still there to commit


def test_commit_refuses_enable_for_together_with_no_enable_all(root):
    assert main(["prepare", app_dir(root)]) == 0
    with pytest.raises(SystemExit):
        main(["commit", "tea-tour", "--enable-for", "ST", "--no-enable-all"])


def test_enable_on_an_installed_app_adds_the_cooperatives_and_twice_changes_nothing(root, capsys):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--no-enable-all"]) == 0
    capsys.readouterr()
    assert main(["enable", "tea-tour", "ST,TC"]) == 0
    assert "Đã bật tea-tour cho: ST, TC" in capsys.readouterr().out
    assert all_enablements(root) == ["ST", "TC"]
    assert main(["enable", "tea-tour", "ST"]) == 0
    assert "đã bật sẵn cho ST; không đổi gì" in capsys.readouterr().out
    assert main(["enable", "tea-tour", "ST,LB"]) == 0
    assert "Đã bật tea-tour cho: LB" in capsys.readouterr().out
    assert all_enablements(root) == ["LB", "ST", "TC"]


def test_enable_when_the_app_is_already_enabled_for_every_cooperative_changes_nothing(root, capsys):
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour"]) == 0
    capsys.readouterr()
    assert main(["enable", "tea-tour", "ST"]) == 0
    assert "đã bật cho mọi HTX; không đổi gì" in capsys.readouterr().out
    assert all_enablements(root) == ["*"]


def test_enable_refuses_an_app_that_is_not_installed_and_a_bad_code(root, capsys):
    assert main(["enable", "tea-tour", "ST"]) == 1
    assert "chưa được cài" in capsys.readouterr().err
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--no-enable-all"]) == 0
    capsys.readouterr()
    assert main(["enable", "tea-tour", "st"]) == 1
    assert "Mã HTX" in capsys.readouterr().err
    assert all_enablements(root) == []


def make_cooperatives(*codes):
    with psycopg.connect(root_db_url(), autocommit=True) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS htx_profiles (htx_code text PRIMARY KEY)")
        conn.execute("TRUNCATE htx_profiles")
        for code in codes:
            conn.execute("INSERT INTO htx_profiles (htx_code) VALUES (%s)", (code,))


@pytest.fixture
def cooperatives():
    yield make_cooperatives
    with psycopg.connect(root_db_url(), autocommit=True) as conn:
        conn.execute("DROP TABLE IF EXISTS htx_profiles")


def test_commit_enable_for_existing_cooperatives_works(root, cooperatives):
    cooperatives("ST", "TC")
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--enable-for", "ST,TC"]) == 0
    assert all_enablements(root) == ["ST", "TC"]


def test_commit_enable_for_a_missing_cooperative_among_valid_ones_registers_and_enables_nothing(root, cooperatives, capsys):
    cooperatives("ST")
    assert main(["prepare", app_dir(root)]) == 0
    capsys.readouterr()
    assert main(["commit", "tea-tour", "--enable-for", "ST,XX"]) == 1
    assert "Không có HTX XX trong bảng htx_profiles" in capsys.readouterr().err
    with psycopg.connect(root_db_url()) as conn:
        assert conn.execute("SELECT count(*) FROM platform.installed_apps").fetchone() == (0,)
    assert all_enablements(root) == []
    assert main(["commit", "tea-tour", "--enable-for", "ST"]) == 0  # still prepared


def test_enable_a_missing_cooperative_enables_none_of_the_list(root, cooperatives, capsys):
    cooperatives("ST")
    assert main(["prepare", app_dir(root)]) == 0
    assert main(["commit", "tea-tour", "--no-enable-all"]) == 0
    capsys.readouterr()
    assert main(["enable", "tea-tour", "ST,XX"]) == 1
    assert "Không có HTX XX" in capsys.readouterr().err
    assert all_enablements(root) == []


def test_without_the_htx_profiles_table_the_existence_check_is_skipped_and_says_so(root, capsys):
    with psycopg.connect(root_db_url(), autocommit=True) as conn:
        conn.execute("DROP TABLE IF EXISTS htx_profiles")
    assert main(["prepare", app_dir(root)]) == 0
    capsys.readouterr()
    assert main(["commit", "tea-tour", "--enable-for", "ZZ"]) == 0
    assert "Không có bảng htx_profiles: bỏ qua" in capsys.readouterr().err
    assert all_enablements(root) == ["ZZ"]


# --- workflows[].on subscribes the workflow to the event box (v2.5 batch 2, spec 2.5) -----------------------------------------

@pytest.fixture
def event_box(pg_url):
    """The event box tables and no subscription."""
    from conftest import INIT_DIR
    with psycopg.connect(pg_url, autocommit=True) as c:
        script = (INIT_DIR / "15-core-outbox.sql").read_text(encoding="utf-8")
        c.execute(script.split("\\if :migrated\n", 1)[1].rsplit("\\endif", 1)[0])
        c.execute("DELETE FROM core.outbox_subscriptions")
        c.execute("DELETE FROM core.outbox_cursors")


@pytest.fixture
def care_app(root, workflow_app, event_box):
    """The workflow fixture with `on` and `ops` (core 1.43.0)."""
    package = root / "apps" / "web" / "package.json"  # the core of this repo copy is 1.43.0, the first with workflows[].on
    package.write_text(re.sub(r'"version": "[^"]+"', '"version": "1.43.0"', package.read_text(encoding="utf-8"), count=1), encoding="utf-8")
    app_yaml = Path(workflow_app) / "app.yaml"
    app_yaml.write_text(app_yaml.read_text(encoding="utf-8").replace(">=1.27.0", ">=1.43.0").replace(
        "{ name: ping, file: workflows/ping.json }",
        "{ name: ping, file: workflows/ping.json, on: chat.session.idle, ops: [care.nudge_staff] }"), encoding="utf-8")
    return workflow_app


def subscriptions(pg_url):
    with psycopg.connect(pg_url) as c:
        return c.execute("SELECT name, topic_pattern, target_url FROM core.outbox_subscriptions ORDER BY name").fetchall()


def test_install_subscribes_the_workflow_to_its_topic(root, care_app, pg_url):
    assert main(["prepare", care_app]) == 0
    assert subscriptions(pg_url) == []  # nothing before commit: the app is not installed yet
    assert main(["commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == [("app-workflow-app-ping", "chat.session.idle", "http://n8n:5678/webhook/app-workflow-app/ping")]


def test_a_workflow_without_on_is_not_subscribed(root, workflow_app, event_box, pg_url):
    assert main(["prepare", workflow_app]) == 0 and main(["commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == []


def test_remove_unsubscribes_the_workflow(root, care_app, pg_url):
    assert main(["prepare", care_app]) == 0 and main(["commit", "workflow-app"]) == 0
    assert main(["remove", "workflow-app"]) == 0
    assert subscriptions(pg_url) == []
    assert main(["remove", "workflow-app"]) == 0  # again: nothing to unsubscribe, no failure


def test_upgrade_moves_the_subscription_and_drops_the_one_that_went_away(root, care_app, pg_url):
    assert main(["prepare", care_app]) == 0 and main(["commit", "workflow-app"]) == 0
    app = Path(care_app)
    text = (app / "app.yaml").read_text(encoding="utf-8").replace("version: 0.1.0", "version: 0.2.0").replace("on: chat.session.idle", "on: chat.session.handed_off")
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["upgrade-prepare", care_app]) == 0 and main(["upgrade-commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == [("app-workflow-app-ping", "chat.session.handed_off", "http://n8n:5678/webhook/app-workflow-app/ping")]
    (app / "app.yaml").write_text(text.replace("version: 0.2.0", "version: 0.3.0").replace(", on: chat.session.handed_off", ""), encoding="utf-8")
    assert main(["upgrade-prepare", care_app]) == 0 and main(["upgrade-commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == []


def test_a_subscription_that_fails_leaves_the_app_unregistered(root, care_app, pg_url, monkeypatch, capsys):
    monkeypatch.setenv("DXOS_OUTBOX_ALLOWED_HOSTS", "web")  # n8n is no allowed target any more
    assert main(["prepare", care_app]) == 0
    assert main(["commit", "workflow-app"]) == 1
    assert "n8n" in capsys.readouterr().err
    with psycopg.connect(pg_url) as c:
        assert c.execute("SELECT count(*) FROM platform.installed_apps").fetchone()[0] == 0


# --- events.receive subscribes the app to the web relay (v2.5 batch 3, spec 4.2) ----------------------------------------------

@pytest.fixture
def recv_app(root, workflow_app, event_box):
    """The workflow fixture, with one receiver (two topics, one subscription) and core 1.44.0."""
    package = root / "apps" / "web" / "package.json"
    package.write_text(re.sub(r'"version": "[^"]+"', '"version": "1.44.0"', package.read_text(encoding="utf-8"), count=1), encoding="utf-8")
    app_yaml = Path(workflow_app) / "app.yaml"
    app_yaml.write_text(app_yaml.read_text(encoding="utf-8").replace('requires: { core: ">=1.27.0" }', 'requires: { core: ">=1.44.0", services: [events] }')
                        + "events:\n  receive:\n    - name: intake\n      on: [app.dragon-fruit.intake.confirmed, app.dragon-fruit.intake.voided]\n"
                          "      path: /events/intake\n", encoding="utf-8")
    return workflow_app


RECEIVER = ("app-workflow-app-recv-intake", "app.dragon-fruit.intake.*", "http://web:3000/api/internal/app-events/workflow-app/intake")


def test_install_subscribes_each_receiver_to_the_web(root, recv_app, pg_url):
    assert main(["prepare", recv_app]) == 0
    assert subscriptions(pg_url) == []
    assert main(["commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == [RECEIVER]


def test_a_receiver_and_a_workflow_subscription_live_together(root, recv_app, pg_url):
    app_yaml = Path(recv_app) / "app.yaml"
    app_yaml.write_text(app_yaml.read_text(encoding="utf-8").replace("file: workflows/ping.json }", "file: workflows/ping.json, on: chat.session.idle }"), encoding="utf-8")
    assert main(["prepare", recv_app]) == 0 and main(["commit", "workflow-app"]) == 0
    assert [row[0] for row in subscriptions(pg_url)] == ["app-workflow-app-ping", "app-workflow-app-recv-intake"]


def test_upgrade_moves_and_drops_receiver_subscriptions(root, recv_app, pg_url):
    assert main(["prepare", recv_app]) == 0 and main(["commit", "workflow-app"]) == 0
    app = Path(recv_app)
    text = (app / "app.yaml").read_text(encoding="utf-8").replace("version: 0.1.0", "version: 0.2.0").replace(
        "on: [app.dragon-fruit.intake.confirmed, app.dragon-fruit.intake.voided]", "on: [app.dragon-fruit.intake.confirmed]")
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["upgrade-prepare", recv_app]) == 0 and main(["upgrade-commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == [(RECEIVER[0], "app.dragon-fruit.intake.confirmed", RECEIVER[2])]
    text = text.replace("version: 0.2.0", "version: 0.3.0").split("events:\n")[0].replace(', services: [events]', "").replace(">=1.44.0", ">=1.27.0")
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["upgrade-prepare", recv_app]) == 0 and main(["upgrade-commit", "workflow-app"]) == 0
    assert subscriptions(pg_url) == []


def test_remove_unsubscribes_the_receivers_and_may_run_twice(root, recv_app, pg_url):
    assert main(["prepare", recv_app]) == 0 and main(["commit", "workflow-app"]) == 0
    assert main(["remove", "workflow-app"]) == 0
    assert subscriptions(pg_url) == []
    assert main(["remove", "workflow-app"]) == 0


def test_a_receiver_does_not_widen_the_allow_list(root, recv_app, pg_url, monkeypatch, capsys):
    monkeypatch.setenv("DXOS_OUTBOX_ALLOWED_HOSTS", "n8n")  # web is no allowed target: the receiver cannot be subscribed
    assert main(["prepare", recv_app]) == 0
    assert main(["commit", "workflow-app"]) == 1
    assert "web" in capsys.readouterr().err
    assert subscriptions(pg_url) == []


def test_a_failing_subscribe_during_an_upgrade_leaves_the_old_rows(root, recv_app, pg_url, monkeypatch, capsys):
    assert main(["prepare", recv_app]) == 0 and main(["commit", "workflow-app"]) == 0
    app = Path(recv_app)
    text = (app / "app.yaml").read_text(encoding="utf-8").replace("version: 0.1.0", "version: 0.2.0").replace(
        "- name: intake", "- name: other")
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["upgrade-prepare", recv_app]) == 0
    monkeypatch.setenv("DXOS_OUTBOX_ALLOWED_HOSTS", "n8n")  # the new receiver cannot be subscribed
    assert main(["upgrade-commit", "workflow-app"]) == 1
    assert subscriptions(pg_url) == [RECEIVER]  # the old subscription and its cursor are intact
    with psycopg.connect(pg_url) as c:
        assert c.execute("SELECT count(*) FROM core.outbox_cursors WHERE consumer = %s", (RECEIVER[0],)).fetchone()[0] == 1


def test_an_upgrade_that_removes_one_of_two_receivers_and_keeps_the_workflow(root, recv_app, pg_url):
    app = Path(recv_app)
    text = (app / "app.yaml").read_text(encoding="utf-8").replace("file: workflows/ping.json }", "file: workflows/ping.json, on: chat.session.idle }")
    text += "    - name: second\n      on: [app.dragon-fruit.lighting.advanced]\n      path: /events/second\n"
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["prepare", recv_app]) == 0 and main(["commit", "workflow-app"]) == 0
    assert len(subscriptions(pg_url)) == 3
    text = text.replace("version: 0.1.0", "version: 0.2.0").split("    - name: second")[0]
    (app / "app.yaml").write_text(text, encoding="utf-8")
    assert main(["upgrade-prepare", recv_app]) == 0 and main(["upgrade-commit", "workflow-app"]) == 0
    assert [r[0] for r in subscriptions(pg_url)] == ["app-workflow-app-ping", RECEIVER[0]]
