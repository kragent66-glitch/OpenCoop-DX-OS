# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""download-model.sh: fetches the model files listed in models.sha256 and refuses any file whose SHA-256 differs."""
import hashlib
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def layout(tmp_path):
    """A repo root with the script and a pinned list of two small files, and a release folder served as file://."""
    root = tmp_path / "repo"
    root.mkdir()
    shutil.copy(REPO / "download-model.sh", root / "download-model.sh")
    release = tmp_path / "release"
    release.mkdir()
    files = {"ai-models/a.keras": b"model a", "piper-voices/b.onnx": b"voice b"}
    for path, data in files.items():
        (release / Path(path).name).write_bytes(data)
    (root / "models.sha256").write_text("".join(f"{_sha(d)}  {p}\n" for p, d in files.items()), encoding="utf-8")
    return root, release, files


def _run(root, release):
    return subprocess.run(["bash", str(root / "download-model.sh")], cwd=root, capture_output=True, text=True,
                          env={"PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "DXOS_MODELS_BASE_URL": f"file://{release}"})


def test_downloads_every_pinned_file_then_skips_them(layout):
    root, release, files = layout
    first = _run(root, release)
    assert first.returncode == 0, first.stderr
    for path, data in files.items():
        assert (root / path).read_bytes() == data
    second = _run(root, release)
    assert second.returncode == 0, second.stderr
    assert second.stdout.count("[OK]") == 2 and "[DOWNLOAD]" not in second.stdout


def test_a_download_with_the_wrong_hash_is_refused_and_removed(layout):
    root, release, _ = layout
    (release / "a.keras").write_bytes(b"tampered")
    result = _run(root, release)
    assert result.returncode != 0
    assert "a.keras" in result.stderr
    assert not (root / "ai-models" / "a.keras").exists()
    assert not list((root / "ai-models").glob("*.part"))


def test_an_existing_file_with_another_hash_is_kept_and_reported(layout):
    root, release, _ = layout
    (root / "ai-models").mkdir()
    (root / "ai-models" / "a.keras").write_bytes(b"retrained locally")
    result = _run(root, release)
    assert result.returncode != 0
    assert "a.keras" in result.stderr
    assert (root / "ai-models" / "a.keras").read_bytes() == b"retrained locally"


def test_the_pinned_list_names_the_three_models_and_the_tea_registry_agrees():
    lines = dict(reversed(line.split("  ", 1)) for line in (REPO / "models.sha256").read_text(encoding="utf-8").split("\n") if line)
    assert set(lines) == {"ai-models/leaf_disease_model.keras", "ai-models/tea_leaf_model.keras",
                          "piper-voices/vi_VN-vais1000-medium.onnx"}
    registry = (REPO / "ai-models" / "tea" / "registry.json").read_text(encoding="utf-8")
    assert f'"sha256": "{lines["ai-models/tea_leaf_model.keras"]}"' in registry
