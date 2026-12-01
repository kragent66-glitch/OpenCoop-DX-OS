# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from dxos_cli import reuse_check, sdk, scaffold
from dxos_cli.manifest import load_manifest

CLI_DIR = Path(__file__).resolve().parents[1]
REPO = CLI_DIR.parents[1]
GO = os.environ.get("DXOS_TEST_GO") or shutil.which("go")
TEMPLATES = ("python", "node", "go")
TOKEN = re.compile(r"__(APP_ID|APP_NAME|PUBLISHER|YEAR)__")
FILES = {
    "python": {"app.py", "test_app.py", "Dockerfile", ".dockerignore", "app.yaml", "README.md"},
    "node": {"app.js", "app.test.js", "Dockerfile", "app.yaml", "README.md"},
    "go": {"main.go", "server.go", "server_test.go", "go.mod", "Dockerfile", ".gitignore", "app.yaml", "README.md",
           "templates/layout.html", "templates/home.html"},
}


def make(tmp_path: Path, template: str, name: str = "Demo", publisher: str = "Tester") -> Path:
    dest = tmp_path / f"demo-{template}"
    scaffold.init(f"demo-{template}", template, dest, name, publisher, 2026)
    return dest


def relative_files(root: Path) -> set[str]:
    return {p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()}


def run_template_tests(template: str, dest: Path) -> subprocess.CompletedProcess:
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    if template == "python":
        cmd = [sys.executable, "-m", "unittest", "-v"]
    elif template == "node":
        if shutil.which("node") is None:
            pytest.skip("node is not installed")
        cmd = ["node", "--test"]
    else:
        if GO is None:
            pytest.skip("go is not installed")
        cmd = ["sh", "-c", f'"{GO}" vet ./... && "{GO}" test ./...']
    return subprocess.run(cmd, cwd=dest, env=env, capture_output=True, text=True, timeout=300)


@pytest.mark.parametrize("template", TEMPLATES)
def test_init_writes_the_files_and_leaves_no_placeholder(tmp_path, template):
    dest = make(tmp_path, template)
    assert relative_files(dest) == FILES[template]
    for path in dest.rglob("*"):
        if path.is_file():
            assert not TOKEN.search(path.read_text(encoding="utf-8")), path
    manifest = load_manifest(dest)
    assert manifest["id"] == f"demo-{template}" and manifest["publisher"] == "Tester"
    assert sdk.cmd_validate([str(dest)]) == 0
    assert reuse_check.check([dest]) == ([], [])
    assert "2026 Tester" in (dest / "README.md").read_text(encoding="utf-8")


@pytest.mark.parametrize("template", TEMPLATES)
def test_the_template_own_test_passes_with_a_reserved_character_name(tmp_path, template):
    dest = make(tmp_path, template, name="Cà phê & <b>Hoa</b>", publisher='Nhóm "A" & <B>'.replace('"', ""))
    manifest = load_manifest(dest)
    assert manifest["name"] == "Cà phê & <b>Hoa</b>"
    assert sdk.cmd_validate([str(dest)]) == 0
    done = run_template_tests(template, dest)
    assert done.returncode == 0, done.stdout + done.stderr


def test_the_go_template_manifest_and_dockerfile(tmp_path):
    dest = make(tmp_path, "go")
    manifest = load_manifest(dest)
    assert manifest["runtime"]["healthcheck"] == ["CMD", "/demo-go", "healthcheck"]
    assert "COPY go.mod go.sum* ./" in (dest / "Dockerfile").read_text(encoding="utf-8")
    gomod = (dest / "go.mod").read_text(encoding="utf-8")
    assert "module demo-go" in gomod and "go 1.27" in gomod and "require" not in gomod


def test_manifest_values_of_every_template(tmp_path):
    for template in TEMPLATES:
        manifest = load_manifest(make(tmp_path, template))
        assert manifest["requires"]["core"] == ">=1.27.0" and manifest["license"] == "MIT" and manifest["version"] == "0.1.0"
        assert manifest["routes"]["protected"] == {"/": ["farmer", "officer", "accountant", "manager"]}
        assert len(manifest["menu"]) == 1 and manifest["store"]["category"] == "production" and manifest["store"]["icon"] == "sparkles"


@pytest.mark.parametrize("app_id", ["Bad", "1abc", "a", "has_underscore", "x" * 32, "core", "tea"])
def test_init_refuses_a_bad_or_reserved_id(tmp_path, app_id):
    with pytest.raises(scaffold.ScaffoldError):
        scaffold.init(app_id, "python", tmp_path / "d", "N", "P", 2026)
    assert not (tmp_path / "d").exists()


def test_init_refuses_a_non_empty_directory_and_accepts_an_empty_one(tmp_path):
    (tmp_path / "d").mkdir()
    scaffold.init("okay", "python", tmp_path / "d", "N", "P", 2026)  # empty: fine
    with pytest.raises(scaffold.ScaffoldError):
        scaffold.init("okay", "python", tmp_path / "d", "N", "P", 2026)


@pytest.mark.parametrize("bad", ['say "hi"', "back\\slash", "two\nlines", "x" * 81, "", "a\u2028b", "a\u0085b", "a\u2029b"])
def test_init_refuses_a_name_that_would_break_the_manifest(tmp_path, bad):
    with pytest.raises(scaffold.ScaffoldError):
        scaffold.init("okay", "python", tmp_path / "d", bad, "P", 2026)
    with pytest.raises(scaffold.ScaffoldError):
        scaffold.init("okay", "python", tmp_path / "e", "N", bad, 2026)


def test_a_placeholder_inside_a_value_is_not_replaced_again(tmp_path):
    dest = tmp_path / "d"
    scaffold.init("okay", "python", dest, "__YEAR__", "__APP_ID__", 2026)
    assert load_manifest(dest)["name"] == "__YEAR__"


def test_main_init_without_publisher_exits_1(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(sdk, "git_user_name", lambda: "")
    assert sdk.main(["init", "okay", "--template", "python", "--dir", str(tmp_path / "d")]) == 1
    assert "Cần --publisher (tên người hoặc nhóm giữ bản quyền)" in capsys.readouterr().err


def test_main_init_validates_and_prints_next_steps(tmp_path, capsys):
    dest = tmp_path / "plug"
    assert sdk.main(["init", "plug", "--template", "node", "--dir", str(dest), "--publisher", "Tester", "--name", "Plug"]) == 0
    out = capsys.readouterr().out
    assert "hợp lệ" in out and "node --test" in out and "dxos dev" in out and str(dest) in out


def test_main_init_uses_the_git_user_name_by_default(tmp_path, monkeypatch):
    monkeypatch.setattr(sdk, "git_user_name", lambda: "Git Person")
    dest = tmp_path / "plug"
    assert sdk.main(["init", "plug", "--template", "python", "--dir", str(dest)]) == 0
    assert load_manifest(dest)["publisher"] == "Git Person"


def test_main_exit_codes(tmp_path, capsys):
    assert sdk.main(["bogus"]) == 2
    assert sdk.main(["init", "x", "--template", "ruby"]) == 2
    assert sdk.main(["--version"]) == 0
    assert sdk.core_version() in capsys.readouterr().out
    assert sdk.main(["validate", str(tmp_path)]) == 1  # no app.yaml
    write = tmp_path / "f.py"
    write.write_text("x = 1\n")
    assert sdk.main(["reuse", str(tmp_path)]) == 1
    assert "kiểm header gần đúng, không thay `reuse lint`" in capsys.readouterr().out


def test_validate_outside_the_repo_uses_the_packaged_data_even_next_to_a_fake_package_json(tmp_path, monkeypatch):
    dest = make(tmp_path, "python")
    fake = tmp_path / "work"
    (fake / "apps" / "web").mkdir(parents=True)
    (fake / "apps" / "web" / "package.json").write_text('{"version": "0.1.0"}')
    monkeypatch.delenv("DXOS_REPO_ROOT", raising=False)
    monkeypatch.chdir(fake)
    assert sdk.core_version() == (CLI_DIR / "dxos_cli" / "sdk_data" / "core-version.txt").read_text().strip()
    assert sdk.cmd_validate([str(dest)]) == 0  # requires.core >=1.27.0 would fail against 0.1.0


def test_inside_the_repo_the_repo_files_win(monkeypatch):
    monkeypatch.delenv("DXOS_REPO_ROOT", raising=False)
    monkeypatch.chdir(REPO)
    assert sdk.core_version() == json.loads((REPO / "apps" / "web" / "package.json").read_text())["version"]


def test_the_sdk_data_copies_match_the_repo():
    data = CLI_DIR / "dxos_cli" / "sdk_data"
    assert (data / "manifest.schema.json").read_bytes() == (REPO / "platform" / "apps" / "manifest.schema.json").read_bytes()
    assert (data / "dxos-app.css").read_bytes() == (REPO / "apps" / "web" / "public" / "dxos-app.css").read_bytes()
    assert (data / "core-version.txt").read_text().strip() == json.loads((REPO / "apps" / "web" / "package.json").read_text())["version"]


def test_importing_sdk_needs_neither_psycopg_nor_an_operator_module():
    code = ("import sys; sys.modules['psycopg'] = None; import dxos_cli.sdk, dxos_cli.scaffold, dxos_cli.reuse_check; "
            "bad = [m for m in sys.modules if m in ('psycopg', 'dxos_cli.database', 'dxos_cli.commands', 'dxos_cli.store', "
            "'dxos_cli.builder', 'dxos_cli.gateway', 'dxos_cli.outbox', 'dxos_cli.registry', 'dxos_cli.compose', "
            "'dxos_cli.telemetry', 'dxos_cli.steps', 'dxos_cli.appenv', 'dxos_cli.__main__') and sys.modules[m] is not None]; "
            "assert not bad, bad")
    done = subprocess.run([sys.executable, "-c", code], cwd=CLI_DIR, env={"PATH": os.environ["PATH"]},
                          capture_output=True, text=True)  # the working directory is on sys.path with -c
    assert done.returncode == 0, done.stderr


def test_the_wheel_carries_the_package_data(tmp_path):
    source = tmp_path / "src"
    shutil.copytree(CLI_DIR, source, ignore=shutil.ignore_patterns("tests", "__pycache__", "build", "*.egg-info", ".pytest_cache"))
    env = {k: v for k, v in os.environ.items() if k not in ("DXOS_REPO_ROOT", "PYTHONPATH")}
    venv = tmp_path / "venv"
    subprocess.run([sys.executable, "-m", "venv", str(venv)], check=True)
    bindir = venv / ("Scripts" if os.name == "nt" else "bin")
    done = subprocess.run([str(bindir / "python"), "-m", "pip", "install", "-q", "--disable-pip-version-check", str(source)],
                          cwd=tmp_path, env=env, capture_output=True, text=True, timeout=600)
    assert done.returncode == 0, done.stderr
    work = tmp_path / "work"
    work.mkdir()
    version = subprocess.run([str(bindir / "dxos"), "--version"], cwd=work, env=env, capture_output=True, text=True)
    assert version.returncode == 0 and sdk.core_version() in version.stdout
    for template in TEMPLATES:
        done = subprocess.run([str(bindir / "dxos"), "init", f"w-{template}", "--template", template, "--publisher", "CI"],
                              cwd=work, env=env, capture_output=True, text=True)
        assert done.returncode == 0, done.stdout + done.stderr
        assert relative_files(work / f"w-{template}") == FILES[template]
    psycopg = subprocess.run([str(bindir / "python"), "-c", "import psycopg"], capture_output=True)
    assert psycopg.returncode != 0  # the operator extra is not installed


def sync_tree(tmp_path: Path) -> Path:
    root = tmp_path / "tree"
    for rel in ("platform/apps/manifest.schema.json", "apps/web/public/dxos-app.css", "apps/web/package.json"):
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / rel, root / rel)
    (root / "scripts").mkdir()
    shutil.copy(REPO / "scripts" / "sdk-sync.sh", root / "scripts" / "sdk-sync.sh")
    (root / "platform" / "cli" / "dxos_cli" / "sdk_data").mkdir(parents=True)
    return root


def run_sync(root: Path, *flags: str) -> subprocess.CompletedProcess:
    return subprocess.run(["bash", str(root / "scripts" / "sdk-sync.sh"), *flags], capture_output=True, text=True)


def test_sdk_sync_check_names_each_differing_copy_and_sync_fixes_them(tmp_path):
    root = sync_tree(tmp_path)
    data = root / "platform" / "cli" / "dxos_cli" / "sdk_data"
    missing = run_sync(root, "--check")
    assert missing.returncode == 1
    for name in ("manifest.schema.json", "dxos-app.css", "core-version.txt"):
        assert name in missing.stderr
    assert not any(data.iterdir())  # --check changes nothing
    assert run_sync(root).returncode == 0
    assert run_sync(root, "--check").returncode == 0
    (data / "core-version.txt").write_text("0.0.1\n")
    stale = run_sync(root, "--check")
    assert stale.returncode == 1 and "core-version.txt" in stale.stderr and "manifest.schema.json" not in stale.stderr
    assert (data / "core-version.txt").read_text() == "0.0.1\n"
    assert run_sync(root, "--bogus").returncode == 2


def test_a_failed_post_check_removes_a_directory_init_created_but_not_an_existing_one(tmp_path, monkeypatch):
    monkeypatch.setattr(sdk, "cmd_reuse", lambda dirs: 1)
    fresh = tmp_path / "fresh"
    assert sdk.main(["init", "okay", "--template", "python", "--dir", str(fresh), "--publisher", "P"]) == 1
    assert not fresh.exists()
    existing = tmp_path / "existing"
    existing.mkdir()
    assert sdk.main(["init", "okay", "--template", "python", "--dir", str(existing), "--publisher", "P"]) == 1
    assert existing.is_dir()  # it was there before: never removed


def test_the_operator_module_without_psycopg_says_how_to_install_it():
    code = "import sys; sys.modules['psycopg'] = None; import runpy; runpy.run_module('dxos_cli', run_name='__main__')"
    done = subprocess.run([sys.executable, "-c", code], cwd=CLI_DIR, env={"PATH": os.environ["PATH"]}, capture_output=True, text=True)
    assert done.returncode == 1 and "pip install 'dxos-cli[operator]'" in done.stderr and "Traceback" not in done.stderr


def test_repo_copies_follow_dxos_repo_root(tmp_path, monkeypatch):
    from dxos_cli import manifest
    monkeypatch.chdir(tmp_path)  # no repo files here
    monkeypatch.delenv("DXOS_REPO_ROOT", raising=False)
    assert manifest.repo_copies_present() is False
    monkeypatch.setenv("DXOS_REPO_ROOT", str(REPO))
    assert manifest.repo_copies_present() is True
    assert manifest._schema() == json.loads((REPO / "platform" / "apps" / "manifest.schema.json").read_text())
