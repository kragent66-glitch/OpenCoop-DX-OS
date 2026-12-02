# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Round 1 starts from the `dxos init` Python scaffold; the builder, not the AI, decides id, version and `generated: true`."""
import sys
from pathlib import Path

import yaml

BUILDER = Path(__file__).resolve().parents[1]
ROOT = BUILDER.parents[1]
sys.path.insert(0, str(BUILDER))
import entrypoint  # noqa: E402
import gates  # noqa: E402

REQUEST = {"app_id": "gen-init-notes", "version": "0.2.0", "name": 'Sổ "ghi" chú', "summary": "Ghi chú của HTX"}
KIT = ROOT / "platform" / "appkit"
CONFIG = gates.Config(cli_dir=ROOT / "platform" / "cli", repo_root=ROOT, allowed=BUILDER / "allowed-requirements.txt")


def test_the_scaffold_has_the_dxos_init_python_files_and_the_kit(tmp_path):
    entrypoint.scaffold(tmp_path, REQUEST, KIT)
    names = {p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*") if p.is_file()}
    assert {"app.py", "app.yaml", "Dockerfile", "test_app.py", "README.md", ".dockerignore", "_kit/appkit.py", "_kit/kit.html"} <= names
    manifest = yaml.safe_load((tmp_path / "app.yaml").read_text(encoding="utf-8"))
    assert (manifest["id"], manifest["version"], manifest["generated"]) == ("gen-init-notes", "0.2.0", True)
    assert manifest["name"] == REQUEST["name"] and manifest["description"] == "Ghi chú của HTX"


def test_files_already_in_work_are_kept_and_the_manifest_is_enforced_again(tmp_path):
    (tmp_path / "app.py").write_text("# mine\n", encoding="utf-8")
    entrypoint.scaffold(tmp_path, REQUEST, KIT)
    (tmp_path / "app.yaml").write_text((tmp_path / "app.yaml").read_text(encoding="utf-8").replace("id: gen-init-notes", "id: other"), encoding="utf-8")
    entrypoint.scaffold(tmp_path, REQUEST, KIT)
    assert (tmp_path / "app.py").read_text(encoding="utf-8") == "# mine\n"
    assert yaml.safe_load((tmp_path / "app.yaml").read_text(encoding="utf-8"))["id"] == "gen-init-notes"


def test_the_init_scaffold_recording_passes_the_light_gates(tmp_path):
    work = tmp_path / "work"
    entrypoint.materialize_fixture(BUILDER / "replay", "init-scaffold", work)
    results = gates.run_all(work, REQUEST | {"version": "0.1.0"}, tmp_path / "out", CONFIG, only=("manifest", "reuse", "kit", "files"))
    assert {r.name: r.detail_vi for r in results if not r.ok} == {}


def test_prompt_rule_six_names_every_extension_and_file_the_reuse_check_wants():
    from dxos_cli import reuse_check
    rule = next(line for line in (BUILDER / "prompt.md").read_text(encoding="utf-8").splitlines() if line.startswith("6. "))
    assert [x for x in sorted(reuse_check.HEADER_EXTENSIONS | reuse_check.HEADER_NAMES) if f"`{x}`" not in rule] == []
