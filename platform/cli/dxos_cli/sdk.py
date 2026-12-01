# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Lệnh `dxos` của gói pip dxos-cli: init, validate, reuse, dev. Không nhập psycopg hay module vận hành."""
import argparse
import datetime
import re
import shutil
import subprocess
import sys
from pathlib import Path

from dxos_cli import reuse_check, scaffold, workflows
from dxos_cli.manifest import SDK_DATA, ManifestError, load_manifest, read_core_version, repo_copies_present, repo_root, validate_manifest
from dxos_cli.store_assets import check_store_files

TEST_COMMANDS = {"python": "python -m unittest -v", "node": "node --test", "go": "go vet ./... && go test ./..."}


def core_version() -> str:
    if repo_copies_present():
        return read_core_version(repo_root())
    return (SDK_DATA / "core-version.txt").read_text(encoding="utf-8").strip()


def cmd_validate(dirs: list[str]) -> int:
    core = core_version()
    failed = False
    for raw in dirs:
        try:
            manifest = load_manifest(Path(raw))
            errors = validate_manifest(manifest, core, set())
            if not errors:
                errors = check_store_files(Path(raw), manifest) + workflows.check_files(Path(raw), manifest)
        except ManifestError as exc:
            errors = [str(exc)]
        for message in errors:
            print(f"{raw}: {message}", file=sys.stderr)
        failed = failed or bool(errors)
        if not errors:
            print(f"{raw}: hợp lệ")
    return 1 if failed else 0


def cmd_reuse(dirs: list[str]) -> int:
    print("kiểm header gần đúng, không thay `reuse lint`")
    errors, warnings = reuse_check.check([Path(raw) for raw in dirs])
    for message in warnings:
        print(f"cảnh báo: {message}", file=sys.stderr)
    for message in errors:
        print(message, file=sys.stderr)
    if not errors:
        print("header đạt")
    return 1 if errors else 0


def git_user_name() -> str:
    try:
        done = subprocess.run(["git", "config", "user.name"], capture_output=True, text=True)
    except OSError:
        return ""
    return done.stdout.strip()


def cmd_init(args) -> int:
    publisher = args.publisher if args.publisher is not None else git_user_name()
    if not publisher:
        print("Cần --publisher (tên người hoặc nhóm giữ bản quyền)", file=sys.stderr)
        return 1
    dest = Path(args.dir) if args.dir else Path(args.id)
    existed = dest.exists()
    try:
        scaffold.init(args.id, args.template, dest, args.name or args.id, publisher, datetime.date.today().year)
    except scaffold.ScaffoldError as exc:
        print(exc, file=sys.stderr)
        return 1
    print(f"Đã tạo {dest} từ mẫu {args.template}")
    if cmd_validate([str(dest)]) or cmd_reuse([str(dest)]):
        if not existed:
            shutil.rmtree(dest, ignore_errors=True)  # only what this call created
        return 1
    print(f"Bước tiếp theo:\n  cd {dest} && {TEST_COMMANDS[args.template]}\n  dxos dev {dest}")
    return 0


def cmd_dev(args) -> int:
    from dxos_cli import devserver  # not imported for the other commands

    app_dir = Path(args.dir)
    try:
        manifest = load_manifest(app_dir)
        errors = validate_manifest(manifest, core_version(), set())
    except ManifestError as exc:
        errors = [str(exc)]
    for message in errors:
        print(f"{args.dir}: {message}", file=sys.stderr)
    if errors:
        return 1
    command = args.plugin_command or devserver.default_command(app_dir)
    if not command:
        print("Không nhận ra loại plugin (không có go.mod, app.js hay app.py); thêm `-- <lệnh chạy plugin>`", file=sys.stderr)
        return 1
    return devserver.run(app_dir, manifest, args.port, args.app_port, args.role, args.htx, args.wait, command)


def _port(text: str) -> int:
    if not text.isascii() or not text.isdigit() or not 1 <= int(text) <= 65535:
        raise argparse.ArgumentTypeError("cổng phải là số từ 1 đến 65535")
    return int(text)


def _htx_code(text: str) -> str:
    if not re.fullmatch(r"[A-Z0-9_-]{1,20}", text):
        raise argparse.ArgumentTypeError("mã HTX phải khớp ^[A-Z0-9_-]{1,20}$")
    return text


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dxos", description="Công cụ viết plugin DX-OS ngoài repo: init, validate, reuse")
    parser.add_argument("--version", action="version", version=f"dxos-cli {core_version()}")
    sub = parser.add_subparsers(dest="command", required=True)
    init = sub.add_parser("init", help="Dựng plugin mới từ mẫu")
    init.add_argument("id")
    init.add_argument("--template", required=True, choices=scaffold.TEMPLATES)
    init.add_argument("--dir")
    init.add_argument("--name")
    init.add_argument("--publisher")
    sub.add_parser("validate", help="Kiểm app.yaml (không cần Docker)").add_argument("dirs", nargs="+")
    sub.add_parser("reuse", help="Kiểm header SPDX gần đúng, không thay `reuse lint` của repo đích").add_argument("dirs", nargs="+")
    dev = sub.add_parser("dev", help="Chạy thử plugin trên máy (giả lập gateway và đăng nhập, chỉ dùng khi phát triển)")
    dev.add_argument("dir")
    dev.add_argument("--port", type=_port, default=8090)
    dev.add_argument("--app-port", type=_port, default=18080)
    dev.add_argument("--role", choices=("farmer", "officer", "accountant", "manager"), default="manager")
    dev.add_argument("--htx", type=_htx_code, default="DEV")
    dev.add_argument("--wait", type=int, default=90, help="số giây chờ plugin lên")
    dev.epilog = "Thêm `-- <lệnh chạy plugin>` ở cuối để thay lệnh mặc định (go run ., node app.js, python app.py)."
    argv = sys.argv[1:] if argv is None else argv
    plugin_command: list[str] = []
    if "--" in argv:  # argparse's REMAINDER would swallow the options placed after <dir>
        cut = argv.index("--")
        argv, plugin_command = argv[:cut], argv[cut + 1:]
    try:
        args = parser.parse_args(argv)
        args.plugin_command = plugin_command
    except SystemExit as exc:  # argparse: 2 for a bad command line, 0 for --version
        return exc.code if isinstance(exc.code, int) else 1
    if args.command == "init":
        return cmd_init(args)
    if args.command == "dev":
        if args.port == args.app_port:
            print("--port và --app-port phải khác nhau", file=sys.stderr)
            return 2
        return cmd_dev(args)
    return cmd_validate(args.dirs) if args.command == "validate" else cmd_reuse(args.dirs)


if __name__ == "__main__":
    sys.exit(main())
