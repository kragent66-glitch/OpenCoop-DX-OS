# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""`dxos init`: dựng một plugin từ mẫu đóng gói trong sdk_data/templates."""
import re
from pathlib import Path

from dxos_cli.manifest import RESERVED_SCHEMAS, SDK_DATA, schema_name

TEMPLATES = ("python", "node", "go")
ID_RE = re.compile(r"[a-z][a-z0-9-]{1,30}")  # same as "id" in manifest.schema.json
# `core` maps to schema app_core, which the manifest rules do not reserve, but /api/internal/apps/core/ is the core's own service path.
RESERVED_IDS = frozenset({"core"})
_PLACEHOLDER = re.compile(r"__(APP_ID|APP_NAME|PUBLISHER|YEAR)__")


class ScaffoldError(Exception):
    pass


def _check_text(label: str, value: str) -> None:
    # The values land inside double quotes in app.yaml and inside comment lines: no quote, backslash or control character.
    if not value or len(value) > 80 or '"' in value or "\\" in value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ScaffoldError(f"{label} phải dài 1 đến 80 ký tự, không có dấu \", dấu \\ hay ký tự điều khiển")


def init(app_id: str, template: str, dest: Path, name: str, publisher: str, year: int) -> list[Path]:
    """Write the template into dest and return the files written. Refuses before it writes anything."""
    if template not in TEMPLATES:
        raise ScaffoldError(f"Mẫu '{template}' không có; chọn một trong {', '.join(TEMPLATES)}")
    if not ID_RE.fullmatch(app_id):
        raise ScaffoldError(f"id '{app_id}' không hợp lệ: chữ thường, số và '-', bắt đầu bằng chữ, dài 2 đến 31 ký tự")
    if app_id in RESERVED_IDS or schema_name(app_id) in RESERVED_SCHEMAS:
        raise ScaffoldError(f"id '{app_id}' trùng tên dành riêng của lõi; chọn id khác")
    _check_text("--name", name)
    _check_text("--publisher", publisher)
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise ScaffoldError(f"{dest} đã có nội dung; chọn thư mục chưa có hoặc rỗng")
    values = {"APP_ID": app_id, "APP_NAME": name, "PUBLISHER": publisher, "YEAR": str(year)}
    source = SDK_DATA / "templates" / template
    written = []
    for path in sorted(p for p in source.rglob("*.tmpl") if p.is_file()):
        relative = path.relative_to(source).as_posix().removesuffix(".tmpl")
        relative = "/".join("." + part.removeprefix("dot-") if part.startswith("dot-") else part for part in relative.split("/"))
        text = _PLACEHOLDER.sub(lambda match: values[match.group(1)], path.read_text(encoding="utf-8"))  # one pass: a value is never re-expanded
        target = dest / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        written.append(target)
    return written
