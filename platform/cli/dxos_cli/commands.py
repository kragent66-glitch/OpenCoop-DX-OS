# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Cài và gỡ mini-app trong container dxos-cli: prepare, commit, abort, remove, list (spec §5).

./dxos runs prepare, starts the container, then commit, or abort when the container step fails.
"""
import json
import os
import re
import shutil
import sys
from pathlib import Path

import psycopg
import yaml

from dxos_cli import appenv, database, outbox, registry, telemetry, workflows
from dxos_cli.compose import render_app_compose
from dxos_cli.gateway import app_routes, sync_gateway
from dxos_cli.manifest import load_manifest, read_core_version, receiver_pattern, validate_manifest
from dxos_cli.steps import InstallError, read_journal, run_steps, undo_from_journal, write_journal

# Same pattern as "id" in manifest.schema.json; checked before an id becomes part of a file path.
APP_ID_RE = re.compile(r"[a-z][a-z0-9-]{1,30}")


def apps_dir(root: Path) -> Path:
    return root / "docker" / "runtime" / "apps"


def journal_path(root: Path, app_id: str) -> Path:
    return apps_dir(root) / f"{app_id}.pending.json"


def compose_path(root: Path, app_id: str) -> Path:
    return apps_dir(root) / f"{app_id}.compose.yml"


def env_path(root: Path, app_id: str) -> Path:
    return apps_dir(root) / f"{app_id}.env"


def fragment_path(root: Path, app_id: str) -> Path:
    return root / "docker" / "runtime" / "gateway" / "apps" / f"{app_id}.yaml"


class ValidateStep:
    name = "validate"

    def __init__(self, root: Path, manifest: dict | None, installed: set[str], app_dir: Path | None = None):
        self.root, self.manifest, self.installed, self.app_dir = root, manifest, installed, app_dir

    def apply(self) -> None:
        errors = validate_manifest(self.manifest, read_core_version(self.root), self.installed)
        if not errors and self.app_dir is not None:
            errors = workflows.check_files(self.root / self.app_dir, self.manifest)
        if errors:
            raise InstallError("; ".join(errors))

    def undo(self) -> None:
        pass


class DatabaseStep:
    """Spec §5 step 2: schema, role, migrations and the env file, written before the compose step needs it.

    Undo reads what existed before this install from the journal ("database"), which prepare writes before any step
    runs, so a replay after a crash drops only the schema and role this install created.
    """
    name = "database"

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None, app_dir: Path | None = None):
        self.root, self.app_id, self.manifest, self.app_dir = root, app_id, manifest, app_dir

    def apply(self) -> None:
        if "database" not in self.manifest:
            return
        env = env_path(self.root, self.app_id)
        migrations = self.root / self.app_dir / self.manifest["database"]["migrations"]
        try:
            with _connect(autocommit=True) as conn:
                password = database.ensure_app_database(conn, self.app_id, migrations, database.read_env_password(env))
            database.write_env_file(env, self.app_id, password)
        except Exception:
            # This step is not journaled yet, so clean it here, like GatewayStep.
            self.undo()
            raise

    def undo(self) -> None:
        existed = read_journal(journal_path(self.root, self.app_id)).get("database")
        if not existed:
            return
        with _connect(autocommit=True) as conn:
            database.drop_app_database(conn, self.app_id, schema=not existed["schema_existed"],
                                       role=not existed["role_existed"])
        if not existed["role_existed"]:
            env_path(self.root, self.app_id).unlink(missing_ok=True)  # its password belongs to the dropped role

    def purge(self) -> None:
        with _connect(autocommit=True) as conn:
            database.drop_app_database(conn, self.app_id)
        env_path(self.root, self.app_id).unlink(missing_ok=True)


class TelemetryStep:
    """Spec §4.4: the asset kinds the manifest declares, active; the app's other kinds go inactive (an upgrade that dropped one).

    Prepare journals what undo needs before any step runs: "telemetry_created" (declared kinds no app has yet, undo
    deletes them if no asset uses them) and "telemetry_before" (the app's kinds as they were, undo puts them back).
    Nothing here deletes an asset or a reading; remove only deactivates.
    """
    name = "telemetry"

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None):
        self.root, self.app_id, self.manifest = root, app_id, manifest

    def apply(self) -> None:
        types = (self.manifest.get("telemetry") or {}).get("asset_types", [])
        try:
            with _connect() as conn:  # one transaction: a conflict on a later kind leaves no earlier kind behind
                telemetry.register_kinds(conn, self.app_id, types)
                telemetry.deactivate_kinds(conn, self.app_id, frozenset(t["kind"] for t in types))
        except Exception:
            # This step is not journaled yet, so clean it here, like DatabaseStep and GatewayStep.
            self.undo()
            raise

    def undo(self) -> None:
        state = read_journal(journal_path(self.root, self.app_id))
        created, before = state.get("telemetry_created", []), state.get("telemetry_before", [])
        if not created and not before:
            return
        with _connect(autocommit=True) as conn:
            telemetry.restore_kinds(conn, self.app_id, before)
            telemetry.delete_kinds(conn, created, self.app_id)

    def deactivate(self) -> None:
        with _connect(autocommit=True) as conn:
            telemetry.deactivate_kinds(conn, self.app_id)


class GatewayStep:
    name = "gateway"

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None):
        self.root, self.app_id, self.manifest = root, app_id, manifest

    def apply(self) -> None:
        path = fragment_path(self.root, self.app_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        secret, _ = appenv.ensure_gateway_secret(env_path(self.root, self.app_id))
        path.write_text(yaml.safe_dump(app_routes(self.manifest, secret), sort_keys=False, allow_unicode=True),
                        encoding="utf-8")
        try:
            sync_gateway(self.root)
        except Exception:
            # This step is not journaled yet, so clean it here: a stray fragment would break every later sync.
            self.undo()
            raise

    def undo(self) -> None:
        fragment_path(self.root, self.app_id).unlink(missing_ok=True)
        try:
            existed = read_journal(journal_path(self.root, self.app_id)).get("gateway_secret_existed")
        except InstallError:
            existed = None  # a torn journal: nothing is known, so the secret stays (the route is gone either way)
        if existed is False:
            # This install made the secret for an app that never ran, so it goes with the route. Prepare records the
            # answer in the journal because abort runs in a new process. Without that entry (a remove of an installed
            # app, an upgrade) the secret stays like the data, and --purge removes it; a database URL in the file stays.
            appenv.remove_key(env_path(self.root, self.app_id), appenv.GATEWAY_SECRET_KEY)
        sync_gateway(self.root)


class ComposeStep:
    name = "compose"

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None, app_dir: Path | None = None):
        self.root, self.app_id, self.manifest, self.app_dir = root, app_id, manifest, app_dir

    def apply(self) -> None:
        path = compose_path(self.root, self.app_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("# Generated by dxos prepare; do not edit.\n"
                        + yaml.safe_dump(render_app_compose(self.manifest, self.app_dir), sort_keys=False),
                        encoding="utf-8")

    def undo(self) -> None:
        compose_path(self.root, self.app_id).unlink(missing_ok=True)


class WorkflowStep:
    """Spec §4.5, §4.8: stage the app's n8n workflows for ./dxos, which imports and publishes them once the app is healthy.

    The directory docker/runtime/n8n/apps/<id>/ is the contract with the shell: `<name>.json` is a workflow to import and
    publish, `<name>.archived.json` a stub to unpublish and import, `.imported` (the shell's) says n8n got something.
    Undo turns every staged workflow into a stub, so it needs no manifest and is safe to run twice.
    """
    name = "workflows"

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None, app_dir: Path | None = None):
        self.root, self.app_id, self.manifest, self.app_dir = root, app_id, manifest, app_dir
        self.stage = workflows.stage_dir(root, app_id)

    def _staged(self) -> list[str]:
        """Names of the staged workflows. A stub ("ping.archived") and a stray file fail the name pattern."""
        if not self.stage.exists():
            return []
        return sorted(p.stem for p in self.stage.glob("*.json") if workflows.NAME_RE.fullmatch(p.stem))

    def _write(self, filename: str, data: dict) -> None:
        tmp = self.stage / (filename + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.stage / filename)  # the shell never sees a torn file

    def _archive(self, name: str) -> None:
        self._write(f"{name}.archived.json", workflows.archived_stub(self.app_id, name))
        (self.stage / f"{name}.json").unlink(missing_ok=True)

    def apply(self) -> None:
        items = (self.manifest or {}).get("workflows") or []
        if not items and not self._staged():
            return
        errors, texts = workflows.checked(self.root / self.app_dir, self.manifest)  # all checked before the first write
        if errors:
            raise InstallError("; ".join(errors))
        prepared = {name: workflows.normalize(self.app_id, name, workflows.parse(text)) for name, text in texts.items()}
        self.stage.mkdir(parents=True, exist_ok=True)
        for name in set(self._staged()) - set(prepared):
            self._archive(name)  # no longer in the manifest: the shell unpublishes it and archives it
        for name, data in prepared.items():
            self._write(f"{name}.json", data)
            (self.stage / f"{name}.archived.json").unlink(missing_ok=True)

    def undo(self) -> None:
        for name in self._staged():
            self._archive(name)

    def staged_names(self) -> list[str]:
        return self._staged()

    def forget_previous(self) -> None:
        shutil.rmtree(self.stage / "previous", ignore_errors=True)

    def rollback(self, previous: list[str]) -> None:
        """A failed upgrade: put the staged set back to `previous` (copies in previous/), archive what the upgrade added.
        The shell then imports and publishes the set and applies the stubs. Safe to run twice."""
        for name in set(self._staged()) - set(previous):
            self._archive(name)
        for name in previous:
            saved = self.stage / "previous" / f"{name}.json"
            if saved.exists():
                self._write(f"{name}.json", json.loads(saved.read_text(encoding="utf-8")))
                (self.stage / f"{name}.archived.json").unlink(missing_ok=True)
        self.forget_previous()


class UpgradeWorkflowStep(WorkflowStep):
    """Undo puts the live app's previous staging back instead of archiving it."""

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None, app_dir: Path | None = None):
        super().__init__(root, app_id, manifest, app_dir)
        self.previous = ({p.name: p.read_bytes() for p in self.stage.glob("*.json")} if self.stage.exists() else None)

    def apply(self) -> None:
        # The shell puts this set back if the upgrade fails after n8n was touched; the names are in the journal.
        self.forget_previous()
        saved = {n: c for n, c in (self.previous or {}).items() if workflows.NAME_RE.fullmatch(n[:-len(".json")])}
        if saved:
            (self.stage / "previous").mkdir()
            for filename, content in saved.items():
                (self.stage / "previous" / filename).write_bytes(content)
        super().apply()

    def undo(self) -> None:
        self.forget_previous()
        if self.previous is None:
            for path in self.stage.glob("*.json") if self.stage.exists() else []:
                path.unlink()
            try:
                self.stage.rmdir()
            except OSError:
                pass  # absent, or the shell's marker is in it
            return
        for path in self.stage.glob("*.json"):
            path.unlink()
        for filename, content in self.previous.items():
            (self.stage / filename).write_bytes(content)


class UpgradeGatewayStep(GatewayStep):
    """Undo puts the live app's previous route back instead of removing it."""

    def __init__(self, root: Path, app_id: str, manifest: dict | None = None):
        super().__init__(root, app_id, manifest)
        path = fragment_path(root, app_id)
        self.previous = path.read_text(encoding="utf-8") if path.exists() else None

    def undo(self) -> None:
        if self.previous is None:
            return super().undo()
        fragment_path(self.root, self.app_id).write_text(self.previous, encoding="utf-8")
        sync_gateway(self.root)


class UpgradeComposeStep(ComposeStep):
    def __init__(self, root: Path, app_id: str, manifest: dict | None = None, app_dir: Path | None = None):
        super().__init__(root, app_id, manifest, app_dir)
        path = compose_path(root, app_id)
        self.previous = path.read_text(encoding="utf-8") if path.exists() else None

    def undo(self) -> None:
        if self.previous is None:
            return super().undo()
        compose_path(self.root, self.app_id).write_text(self.previous, encoding="utf-8")


def _steps(root: Path, app_id: str, manifest: dict | None = None, app_dir: Path | None = None,
           installed: set[str] = frozenset()) -> list:
    # Undo needs only the id, so abort and remove build the same steps without a manifest.
    return [ValidateStep(root, manifest, installed, app_dir), DatabaseStep(root, app_id, manifest, app_dir),
            TelemetryStep(root, app_id, manifest), GatewayStep(root, app_id, manifest), ComposeStep(root, app_id, manifest, app_dir),
            WorkflowStep(root, app_id, manifest, app_dir)]


def _check_id(app_id) -> str:
    if not isinstance(app_id, str) or not APP_ID_RE.fullmatch(app_id):
        raise InstallError(f"'id': '{app_id}' không hợp lệ (cần khớp {APP_ID_RE.pattern})")
    return app_id


def _connect(autocommit: bool = False) -> psycopg.Connection:
    url = os.environ.get("DXOS_DB_URL")
    if not url:
        raise InstallError("Thiếu biến môi trường DXOS_DB_URL")
    return psycopg.connect(url, autocommit=autocommit)


def _journal_telemetry(conn: psycopg.Connection, state: dict, manifest: dict, app_id: str) -> None:
    """Durable before the telemetry step, like "database". The snapshot is the first run's (a re-run sees its own
    writes); the created list grows with every run, so a kind added by an edited manifest is undone too."""
    state.setdefault("telemetry_before", telemetry.snapshot_kinds(conn, app_id))
    declared = telemetry.declared_kinds(manifest)
    existing = {row[0] for row in conn.execute("SELECT kind FROM telemetry.asset_kinds WHERE kind = ANY(%s)", (declared,))}
    created = state.get("telemetry_created", [])
    state["telemetry_created"] = created + [kind for kind in declared if kind not in existing and kind not in created]


def prepare(root: Path, app_dir: Path) -> str:
    manifest = load_manifest(app_dir)
    app_id = _check_id(manifest.get("id"))
    try:
        # The compose file names the build context relative to the repo, the only tree the host and container share.
        rel_dir = app_dir.resolve().relative_to(root.resolve())
    except ValueError:
        raise InstallError(f"Thư mục app {app_dir} phải nằm trong repo {root}") from None
    journal = journal_path(root, app_id)
    state = {**read_journal(journal), "manifest": manifest}
    with _connect() as conn:
        installed = registry.installed_ids(conn)
        if "database" in manifest and "database" not in state:
            # Durable before anything is created; a re-run keeps the first run's answer (it now sees its own schema).
            state["database"] = database.database_state(conn, app_id)
        _journal_telemetry(conn, state, manifest, app_id)
    if "gateway_secret_existed" not in state:
        # Durable before the gateway step, like "database": undo removes only a secret this install made.
        state["gateway_secret_existed"] = bool(appenv.read_env(env_path(root, app_id)).get(appenv.GATEWAY_SECRET_KEY))
    write_journal(journal, state)
    run_steps(_steps(root, app_id, manifest, rel_dir, installed), journal)
    return app_id


def upgrade_prepare(root: Path, app_dir: Path) -> str:
    """Like prepare for an app that is already registered: pending migrations only, the live route and compose file
    come back if a step fails. The database step has no "database" journal entry, so its undo drops nothing."""
    manifest = load_manifest(app_dir)
    app_id = _check_id(manifest.get("id"))
    try:
        rel_dir = app_dir.resolve().relative_to(root.resolve())
    except ValueError:
        raise InstallError(f"Thư mục app {app_dir} phải nằm trong repo {root}") from None
    state = {"manifest": manifest}  # a stale install journal would make the steps undo an install
    with _connect() as conn:
        installed = registry.installed_ids(conn)
        if app_id in installed:
            _journal_telemetry(conn, state, manifest, app_id)
    if app_id not in installed:
        raise InstallError(f"App '{app_id}' chưa được cài; dùng install")
    state["workflows_previous"] = WorkflowStep(root, app_id).staged_names()  # for workflows_rollback
    journal = journal_path(root, app_id)
    write_journal(journal, state)
    steps = [ValidateStep(root, manifest, installed - {app_id}, rel_dir), DatabaseStep(root, app_id, manifest, rel_dir),
             TelemetryStep(root, app_id, manifest), UpgradeGatewayStep(root, app_id, manifest), UpgradeComposeStep(root, app_id, manifest, rel_dir),
             UpgradeWorkflowStep(root, app_id, manifest, rel_dir)]
    run_steps(steps, journal)
    return app_id


N8N_WEBHOOK = "http://n8n:5678/webhook/app-{app_id}/{name}"
# Plugins receive events through the web (the outbox only reaches n8n and web); the web re-reads the event and calls the app.
WEB_RECEIVER = "http://web:3000/api/internal/app-events/{app_id}/{name}"


def _subscriptions(manifest: dict | None) -> dict[str, tuple[str, str]]:
    """Event box subscriptions of the manifest: the workflows that declared `on` (n8n webhook) and each `events.receive` (web relay).

    {subscription name: (topic pattern, url)}.
    """
    app_id = (manifest or {}).get("id")
    out = {workflows.workflow_id(app_id, w["name"]): (w["on"], N8N_WEBHOOK.format(app_id=app_id, name=w["name"]))
           for w in ((manifest or {}).get("workflows") or []) if w.get("on")}
    for r in ((manifest or {}).get("events") or {}).get("receive", []):
        out[f"app-{app_id}-recv-{r['name']}"] = (receiver_pattern(r["on"]), WEB_RECEIVER.format(app_id=app_id, name=r["name"]))
    return out


def _sync_subscriptions(conn: psycopg.Connection, old: dict | None, new: dict | None) -> None:
    """Make the event box match the manifest: subscribe what `new` declares, drop what only `old` had. Reuses ./dxos events."""
    wanted, had = _subscriptions(new), _subscriptions(old)
    try:
        # Subscribe first: a failure here leaves every old subscription and cursor in place.
        for name, (pattern, url) in wanted.items():
            outbox.subscribe(conn, name, pattern, url)
        for name in had.keys() - wanted.keys():
            try:
                outbox.unsubscribe(conn, name)
            except outbox.OutboxError:
                pass  # already gone: remove and upgrade must be safe to run again
    except (outbox.OutboxError, psycopg.Error) as exc:
        raise InstallError(f"Không đăng ký được workflow hay bên nhận với hộp sự kiện: {exc}") from exc


def upgrade_commit(root: Path, app_id: str) -> None:
    journal = journal_path(root, _check_id(app_id))
    state = read_journal(journal)
    if state.get("completed") != [step.name for step in _steps(root, app_id)]:
        raise InstallError(f"App '{app_id}' chưa có bản nâng cấp đã chuẩn bị xong (chạy upgrade-prepare trước)")
    with _connect() as conn:
        _sync_subscriptions(conn, registry.manifest_of(conn, app_id), state["manifest"])
        registry.update(conn, state["manifest"])
    WorkflowStep(root, app_id).forget_previous()
    journal.unlink()


HTX_CODE_RE = re.compile(r"[A-Z0-9_-]{1,20}")  # same as HTX_RE in ./dxos


def parse_htx_codes(raw: str) -> list[str]:
    """A comma-separated list of cooperative codes, in order and without repeats; any bad code refuses the whole list."""
    codes = raw.split(",")
    for code in codes:
        if not HTX_CODE_RE.fullmatch(code):
            raise InstallError(f"Mã HTX '{code}' không hợp lệ (chỉ gồm A-Z, 0-9, _ và -, tối đa 20 ký tự)")
    return list(dict.fromkeys(codes))


def check_cooperatives_exist(conn: psycopg.Connection, codes: list[str]) -> None:
    """Every code must be a row of htx_profiles, as `./dxos agent enable` requires; nothing is enabled otherwise.
    Without the table (a headless install, no web migrations) the check is skipped and says so."""
    if conn.execute("SELECT to_regclass('htx_profiles')").fetchone()[0] is None:
        print("Không có bảng htx_profiles: bỏ qua việc kiểm HTX có tồn tại", file=sys.stderr)
        return
    found = {row[0] for row in conn.execute("SELECT htx_code FROM htx_profiles WHERE htx_code = ANY(%s)", (codes,))}
    for code in codes:
        if code not in found:
            raise InstallError(f"Không có HTX {code} trong bảng htx_profiles; hãy tạo HTX trước khi bật app cho HTX đó")


def commit(root: Path, app_id: str, enable_all: bool = True, enable_for: str | None = None) -> None:
    """Registers a prepared app. Enabled for every cooperative ('*'), or only for the codes in enable_for, or for nobody."""
    codes = parse_htx_codes(enable_for) if enable_for is not None else []  # before anything is written
    journal = journal_path(root, _check_id(app_id))
    state = read_journal(journal)
    if state.get("completed") != [step.name for step in _steps(root, app_id)]:
        raise InstallError(f"App '{app_id}' chưa có bản cài đã chuẩn bị xong (chạy prepare trước)")
    with _connect() as conn:
        check_cooperatives_exist(conn, codes)  # nothing registered when a code is missing
        registry.register(conn, state["manifest"])
        _sync_subscriptions(conn, None, state["manifest"])
        if enable_all and enable_for is None:
            registry.enable(conn, app_id, "*", "dxos-cli")
        for code in codes:
            registry.enable(conn, app_id, code, "dxos-cli")
    journal.unlink()


def enable_for(app_id: str, raw_codes: str) -> str:
    """Enables an installed app for the named cooperatives; what is already enabled stays as it is. Returns the message."""
    codes = parse_htx_codes(raw_codes)
    with _connect() as conn:
        if _check_id(app_id) not in registry.installed_ids(conn):
            raise InstallError(f"App '{app_id}' chưa được cài; dùng install")
        if registry.is_enabled_for_all(conn, app_id):
            return f"{app_id} đã bật cho mọi HTX; không đổi gì"
        check_cooperatives_exist(conn, codes)
        added = [code for code in codes if registry.enable(conn, app_id, code, "dxos-cli")]
    if not added:
        return f"{app_id} đã bật sẵn cho {', '.join(codes)}; không đổi gì"
    return f"Đã bật {app_id} cho: {', '.join(added)}"


def abort(root: Path, app_id: str) -> None:
    with _connect() as conn:
        registered = _check_id(app_id) in registry.installed_ids(conn)
    if registered:
        # Commit wrote the row but may have failed to delete the journal: undoing now would drop a live app's data.
        raise InstallError(f"App '{app_id}' đã được đăng ký, không hoàn tác được; dùng remove để gỡ")
    journal = journal_path(root, app_id)
    steps = {s.name: s for s in _steps(root, app_id)}
    state = read_journal(journal)
    if "database" in state and "database" not in state.get("completed", []):
        steps["database"].undo()  # a crash inside the database step; undo is idempotent and keeps what existed
    if "telemetry_before" in state and "telemetry" not in state.get("completed", []):
        steps["telemetry"].undo()  # a crash inside the telemetry step; also idempotent
    if "workflows" not in state.get("completed", []):
        steps["workflows"].undo()  # a crash inside the workflows step may leave staged files; idempotent too
    undo_from_journal(journal, steps)


def workflows_archive(root: Path, app_id: str) -> None:
    """For ./dxos remove: every staged workflow becomes a stub, which the shell then unpublishes and imports."""
    WorkflowStep(root, _check_id(app_id)).undo()


def workflows_rollback(root: Path, app_id: str) -> None:
    """For ./dxos when an upgrade failed after n8n was touched: stage the previous set again (names from the journal)."""
    previous = read_journal(journal_path(root, _check_id(app_id))).get("workflows_previous")
    if isinstance(previous, list):
        WorkflowStep(root, app_id).rollback(previous)


def remove(root: Path, app_id: str, purge: bool) -> None:
    _check_id(app_id)
    with _connect() as conn:
        registered = app_id in registry.installed_ids(conn)
        _sync_subscriptions(conn, registry.manifest_of(conn, app_id), None)
        registry.unregister(conn, app_id)
        registry.disable_all(conn, app_id)
    steps = {s.name: s for s in _steps(root, app_id)}
    steps["gateway"].undo()
    steps["compose"].undo()
    steps["telemetry"].deactivate()  # kinds go inactive, assets and readings stay (spec R2)
    if not registered and not purge:
        steps["telemetry"].undo()
        steps["database"].undo()  # a prepared, uncommitted install must not orphan its schema and role
    if purge:
        steps["database"].purge()
    journal_path(root, app_id).unlink(missing_ok=True)  # a stale pending install must not be committed later


def list_lines() -> list[str]:
    with _connect() as conn:
        return [f"{app_id}\t{version}\t{installed_at.isoformat()}"
                for app_id, version, installed_at in registry.installed_apps(conn)]
