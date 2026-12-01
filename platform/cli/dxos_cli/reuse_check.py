# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Kiểm header SPDX gần đúng của thư mục plugin (spec dxos-sdk, `dxos reuse`). Không thay `reuse lint`."""
import os
import re
import subprocess
import tomllib
from pathlib import Path

import yaml

HEADER_EXTENSIONS = frozenset({".py", ".js", ".mjs", ".cjs", ".ts", ".go", ".sql", ".sh", ".yaml", ".yml", ".html", ".css",
                               ".md", ".toml", ".txt", ".ini"})
HEADER_NAMES = frozenset({"Dockerfile", "Makefile", "go.mod", ".gitignore", ".dockerignore"})
SKIPPED_DIRS = frozenset({".venv", "vendor", "node_modules", "dist", "build", "__pycache__", "LICENSES"})
# Built from two pieces so `reuse lint` does not read these constants as a header of this file.
LICENSE_LINE = "SPDX-" + "License-Identifier:"
COPYRIGHT_LINE = "SPDX-" + "FileCopyrightText:"
_LICENSE_RE = re.compile("SPDX-" + r"License-Identifier:\s*(\S+)")
GLOB_WARNING = ("REUSE.toml của repo có mục `path = \"**\"` phủ mọi tệp, nên `reuse lint` của repo không báo tệp thiếu header; "
                "lệnh này kiểm từng tệp, và khi plugin rời repo thì chỉ header của chính tệp còn giá trị.")


def _git_files(directory: Path) -> list[str] | None:
    """Tracked and untracked-but-not-ignored files, or None outside a git work tree (or without git)."""
    try:
        inside = subprocess.run(["git", "-C", str(directory), "rev-parse", "--is-inside-work-tree"],
                                capture_output=True, text=True)
        if inside.returncode != 0 or inside.stdout.strip() != "true":
            return None
        listed = subprocess.run(["git", "-C", str(directory), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                                capture_output=True, check=True)
    except (OSError, subprocess.CalledProcessError):
        return None
    return sorted(set(name for name in listed.stdout.decode("utf-8", "surrogateescape").split("\0") if name))


def _walk_files(directory: Path) -> list[str]:
    found = []
    for current, dirs, files in os.walk(directory):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in SKIPPED_DIRS)
        found += [(Path(current) / name).relative_to(directory).as_posix() for name in files]
    return sorted(found)


def list_files(directory: Path) -> list[str]:
    files = _git_files(directory)
    if not files:  # an empty answer may be a directory git ignores as a whole: look at the tree itself
        files = _walk_files(directory)
    return [name for name in files if name.split("/")[0] != "LICENSES" and (directory / name).is_file()]


def _head(path: Path) -> str:
    with path.open("rb") as handle:
        head = handle.read(4096)  # bounded: a minified file has no newline to stop at
    return "\n".join(head.decode("utf-8", "replace").split("\n")[:10])


def _has_header(text: str) -> bool:
    return LICENSE_LINE in text and COPYRIGHT_LINE in text


def _is_binary(path: Path) -> bool:
    with path.open("rb") as handle:
        return b"\0" in handle.read(8192)


def _manifest_license(directory: Path) -> str | None:
    try:
        data = yaml.safe_load((directory / "app.yaml").read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return None
    return data.get("license") if isinstance(data, dict) and isinstance(data.get("license"), str) else None


def _glob_annotation_above(directory: Path) -> bool:
    for parent in [directory.resolve(), *directory.resolve().parents]:
        config = parent / "REUSE.toml"
        if not config.is_file():
            continue
        try:
            annotations = tomllib.loads(config.read_text(encoding="utf-8")).get("annotations", [])
        except (OSError, tomllib.TOMLDecodeError):
            continue
        for item in annotations if isinstance(annotations, list) else []:
            paths = item.get("path") if isinstance(item, dict) else None
            if paths == "**" or (isinstance(paths, list) and "**" in paths):
                return True
    return False


def check(dirs: list[Path]) -> tuple[list[str], list[str]]:
    """Return (errors, warnings). An error is a file that can carry a comment and has no header."""
    errors: list[str] = []
    warnings: list[str] = []
    glob_seen = False
    for directory in dirs:
        glob_seen = glob_seen or _glob_annotation_above(directory)
        wanted = _manifest_license(directory)
        for name in list_files(directory):
            path = directory / name
            if name.endswith(".license"):
                continue
            label = f"{directory}/{name}"
            text = _head(path)
            sibling = path.with_name(path.name + ".license")
            if not _has_header(text) and sibling.is_file():
                text = _head(sibling)
            if _has_header(text):
                found = _LICENSE_RE.search(text)
                if wanted and found and found.group(1) != wanted:
                    warnings.append(f"{label}: SPDX-License-Identifier {found.group(1)} khác `license` {wanted} của manifest")
            elif path.name in HEADER_NAMES or path.suffix in HEADER_EXTENSIONS:
                errors.append(f"{label}: thiếu SPDX-License-Identifier hoặc SPDX-FileCopyrightText trong 10 dòng đầu")
            elif path.suffix == ".json" or _is_binary(path) or path.name == "go.sum":
                warnings.append(f"{label}: không mang được chú thích; thêm tệp {path.name}.license")
            else:
                warnings.append(f"{label}: kiểu tệp lạ và không có header SPDX; thêm header hoặc tệp {path.name}.license")
    if glob_seen:
        warnings.append(GLOB_WARNING)
    return errors, warnings
