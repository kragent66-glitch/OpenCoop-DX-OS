# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import shutil
import subprocess
from pathlib import Path

import pytest

from dxos_cli import reuse_check

HEADER = "# SPDX-License-Identifier: MIT\n# SPDX-FileCopyrightText: 2026 Someone\n"


def write(root: Path, rel: str, text: str | bytes) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text if isinstance(text, bytes) else text.encode())
    return path


def names(messages: list[str]) -> str:
    return "\n".join(messages)


def test_a_file_without_a_header_is_an_error_even_under_a_repo_wide_glob(tmp_path):
    (tmp_path / "REUSE.toml").write_text('version = 1\n[[annotations]]\npath = "**"\nSPDX-License-Identifier = "MIT"\n'
                                         'SPDX-FileCopyrightText = "x"\n')
    plugin = tmp_path / "plugin"
    write(plugin, "app.py", "print(1)\n")
    write(plugin, "ok.py", HEADER + "print(1)\n")
    errors, warnings = reuse_check.check([plugin])
    assert len(errors) == 1 and "app.py" in errors[0]
    assert sum("path = \"**\"" in w for w in warnings) == 1


def test_the_glob_warning_appears_once_for_several_directories(tmp_path):
    (tmp_path / "REUSE.toml").write_text('version = 1\n[[annotations]]\npath = ["**"]\nSPDX-License-Identifier = "MIT"\n'
                                         'SPDX-FileCopyrightText = "x"\n')
    for name in ("a", "b"):
        write(tmp_path / name, "x.py", HEADER)
    _, warnings = reuse_check.check([tmp_path / "a", tmp_path / "b"])
    assert sum("path = \"**\"" in w for w in warnings) == 1


def test_no_glob_warning_without_a_parent_reuse_toml(tmp_path):
    write(tmp_path / "p", "x.py", HEADER)
    _, warnings = reuse_check.check([tmp_path / "p"])
    assert not any("REUSE.toml" in w for w in warnings)


def test_json_without_a_license_file_is_a_warning_not_an_error(tmp_path):
    write(tmp_path, "data.json", "{}")
    write(tmp_path, "pic.png", b"\x89PNG\x00\x00")
    write(tmp_path, "go.sum", "")
    errors, warnings = reuse_check.check([tmp_path])
    assert errors == []
    assert all(any(n in w for w in warnings) for n in ("data.json", "pic.png", "go.sum"))


def test_a_sibling_license_file_covers_a_json(tmp_path):
    write(tmp_path, "data.json", "{}")
    write(tmp_path, "data.json.license", HEADER)
    assert reuse_check.check([tmp_path]) == ([], [])


def test_crlf_and_a_shebang_first_line_pass(tmp_path):
    write(tmp_path, "a.py", HEADER.replace("\n", "\r\n") + "x = 1\r\n")
    write(tmp_path, "run.sh", "#!/usr/bin/env bash\n" + HEADER)
    assert reuse_check.check([tmp_path]) == ([], [])


def test_the_pair_after_line_ten_fails(tmp_path):
    write(tmp_path, "late.py", "x = 1\n" * 10 + HEADER)
    errors, _ = reuse_check.check([tmp_path])
    assert len(errors) == 1 and "late.py" in errors[0]


def test_only_one_of_the_two_lines_fails(tmp_path):
    write(tmp_path, "half.py", "# SPDX-" + "License-Identifier: MIT\nx = 1\n")
    errors, _ = reuse_check.check([tmp_path])
    assert len(errors) == 1


def test_the_special_names_need_a_header(tmp_path):
    for name in ("Dockerfile", "Makefile", "go.mod", ".gitignore", ".dockerignore"):
        write(tmp_path, name, "x\n")
    errors, _ = reuse_check.check([tmp_path])
    assert len(errors) == 5


def test_an_unknown_text_file_without_header_is_a_warning(tmp_path):
    write(tmp_path, "notes.xyz", "hello\n")
    errors, warnings = reuse_check.check([tmp_path])
    assert errors == [] and len(warnings) == 1


def test_license_mismatch_with_the_manifest_warns(tmp_path):
    write(tmp_path, "app.yaml", "# SPDX-License-Identifier: MIT\n# SPDX-FileCopyrightText: x\nlicense: Apache-2.0\n")
    write(tmp_path, "a.py", HEADER)
    errors, warnings = reuse_check.check([tmp_path])
    assert errors == []
    assert any("a.py" in w and "MIT" in w and "Apache-2.0" in w for w in warnings)


@pytest.mark.skipif(shutil.which("git") is None, reason="git is not installed")
def test_inside_a_git_work_tree_ignored_files_are_skipped_and_untracked_ones_counted(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    write(tmp_path, ".gitignore", HEADER + "ignored.py\n")
    write(tmp_path, "ignored.py", "no header\n")
    write(tmp_path, "tracked.py", HEADER)
    subprocess.run(["git", "-C", str(tmp_path), "add", ".gitignore", "tracked.py"], check=True)
    write(tmp_path, "new.py", "untracked, no header\n")
    # a vendored tree is NOT skipped inside git: git decides
    write(tmp_path, "vendor/v.py", "no header\n")
    errors, _ = reuse_check.check([tmp_path])
    text = names(errors)
    assert "new.py" in text and "vendor/v.py" in text and "ignored.py" not in text and "tracked.py" not in text


def test_outside_git_hidden_and_build_directories_are_skipped(tmp_path):
    for skipped in (".venv", ".git", "vendor", "node_modules", "dist", "build", "__pycache__", ".hidden"):
        write(tmp_path, f"{skipped}/x.py", "no header\n")
    write(tmp_path, "src/y.py", "no header\n")
    errors, _ = reuse_check.check([tmp_path])
    assert len(errors) == 1 and "y.py" in errors[0]


def test_a_huge_file_without_newlines_is_read_only_in_part(tmp_path):
    write(tmp_path, "big.txt", b"x" * (50 * 1024 * 1024))
    errors, _ = reuse_check.check([tmp_path])
    assert len(errors) == 1
    assert len(reuse_check._head(tmp_path / "big.txt")) <= 4096
