# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import argparse
import os
import sys
import time
from pathlib import Path

try:
    import psycopg
except ModuleNotFoundError:  # the SDK commands (`dxos`) never need it
    sys.exit("Lệnh vận hành cần psycopg: chạy pip install 'dxos-cli[operator]'")
import yaml

from dxos_cli import builder, commands, outbox, store
from dxos_cli.demo_data.common import DEFAULT_SEED
from dxos_cli.gateway import GatewayError, sync_gateway
from dxos_cli.manifest import ManifestError, load_manifest, read_core_version, repo_root, validate_manifest
from dxos_cli.sdk import cmd_validate  # one implementation, shared with the pip package
from dxos_cli.steps import InstallError


def cmd_manifest_id(raw: str) -> int:
    """Print the id of a valid manifest (installed or not), for ./dxos; errors go to stderr."""
    try:
        data = load_manifest(Path(raw))
        errors = validate_manifest(data, read_core_version(repo_root()), set())
    except ManifestError as exc:
        errors = [str(exc)]
    for message in errors:
        print(f"{raw}: {message}", file=sys.stderr)
    if errors:
        return 1
    print(data["id"])
    return 0


def cmd_install(args) -> int:
    root = repo_root()
    try:
        if args.command == "prepare":
            print(f"Đã chuẩn bị {commands.prepare(root, Path(args.dir))}; chạy commit hoặc abort")
        elif args.command == "upgrade-prepare":
            print(f"Đã chuẩn bị nâng cấp {commands.upgrade_prepare(root, Path(args.dir))}; chạy upgrade-commit")
        elif args.command == "upgrade-commit":
            commands.upgrade_commit(root, args.id)
            print(f"Đã đăng ký bản mới của {args.id}")
        elif args.command == "commit":
            commands.commit(root, args.id, not args.no_enable_all, args.enable_for)
            print(f"Đã đăng ký {args.id}")
        elif args.command == "enable":
            print(commands.enable_for(args.id, args.htx))
        elif args.command == "abort":
            commands.abort(root, args.id)
            print(f"Đã hoàn tác bản cài dở của {args.id}")
        elif args.command == "workflows-archive":
            commands.workflows_archive(root, args.id)
            print(f"Đã đánh dấu lưu trữ các workflow của {args.id}")
        elif args.command == "workflows-rollback":
            commands.workflows_rollback(root, args.id)
            print(f"Đã đặt lại bộ workflow cũ của {args.id}")
        elif args.command == "remove":
            commands.remove(root, args.id, args.purge)
            print(f"Đã gỡ {args.id}" + (" và xoá dữ liệu" if args.purge else ""))
        else:
            print("\n".join(commands.list_lines()) or "Chưa cài app nào")
    except (InstallError, ManifestError, GatewayError, OSError, yaml.YAMLError, psycopg.Error) as exc:
        print(f"{args.command}: {exc}", file=sys.stderr)
        return 1
    return 0


def cmd_store(args) -> int:
    """catalog-sync and the worker-* subcommands; stdout is one machine-readable line per result."""
    root = repo_root()
    try:
        with psycopg.connect(os.environ["DXOS_DB_URL"], autocommit=True) as conn:
            if args.command == "catalog-sync":
                for app_id in store.sync_catalog(conn, root / "miniapps", read_core_version(root)):
                    print(app_id)
            elif args.command == "worker-start":
                store.sync_catalog(conn, root / "miniapps", read_core_version(root))
                for job in store.fail_stale(conn):
                    # Only a half install is undone; a registered app's container serves other HTXs.
                    if job.action == "ENABLE" and not job.installed:
                        print(job.app_id)
            elif args.command == "worker-claim":
                deadline = time.monotonic() + args.wait
                while True:
                    store.heartbeat(conn)
                    if job := store.claim_known(conn):
                        print(f"{job.id}\t{job.action}\t{job.app_id}\t{job.htx_code}\t{int(job.installed)}"
                              + (f"\t{job.version}" if job.version else ""))
                        break
                    if time.monotonic() >= deadline:
                        break
                    time.sleep(1)
            elif args.command == "worker-progress":
                store.set_phase(conn, args.job_id, args.phase)
            else:
                print(f"remaining={store.finish(conn, args.job_id, args.result == 'ok', args.message)}")
    except (LookupError, ValueError, ManifestError, OSError, yaml.YAMLError, psycopg.Error) as exc:
        print(f"{args.command}: {exc}", file=sys.stderr)
        return 1
    return 0


def cmd_builder(args) -> int:
    """builder-start, builder-claim and builder-finish; builder-claim prints one line or nothing."""
    try:
        with psycopg.connect(os.environ["DXOS_DB_URL"], autocommit=True) as conn:
            if args.command == "builder-start":
                builder.start(conn)
            elif args.command == "builder-claim":
                if claimed := builder.claim(conn):
                    print(claimed.line())
            else:
                builder.finish(conn, repo_root(), args.build, args.result, Path(args.dir), args.error)
    except (builder.BuilderError, LookupError, ValueError, ManifestError, OSError, yaml.YAMLError, psycopg.Error) as exc:
        print(f"{args.command}: {exc}", file=sys.stderr)
        return 1
    return 0


def cmd_events(args) -> int:
    """events subscribe|unsubscribe|list: the targets of the event box (core.outbox_subscriptions)."""
    try:
        with psycopg.connect(os.environ["DXOS_DB_URL"], autocommit=True) as conn:
            if args.events_command == "subscribe":
                outbox.subscribe(conn, args.name, args.pattern, args.url)
                print(f"Đã đăng ký {args.name}: {args.pattern} -> {args.url}")
            elif args.events_command == "unsubscribe":
                outbox.unsubscribe(conn, args.name)
                print(f"Đã bỏ đăng ký {args.name}")
            else:
                for line in outbox.list_lines(conn):
                    print(line)
    except (outbox.OutboxError, psycopg.Error, KeyError) as exc:
        print(f"events {args.events_command}: {exc}", file=sys.stderr)
        return 1
    return 0


def cmd_demo_data(args) -> int:
    """demo-data [HTX ...] [--reset] [--seed N] [--anchor YYYY-MM-DD]: the dev data generator (platform/cli/dxos_cli/demo_data)."""
    from dxos_cli import demo_data
    from dxos_cli.demo_data.common import GeneratorError, parse_anchor, vn_today

    try:
        anchor = parse_anchor(args.anchor) if args.anchor else vn_today()
        if anchor > vn_today():
            raise GeneratorError(f"Ngày neo {anchor} ở tương lai: lịch sử chỉ có thể tới hôm nay ({vn_today()})")
        with psycopg.connect(os.environ["DXOS_DB_URL"], autocommit=True) as conn:
            demo_data.guard_dev_database(conn, os.environ, allow_other_htx=args.allow_other_htx)
            print(f"demo-data: {demo_data.describe_database(conn)}", file=sys.stderr)
            return demo_data.run(conn, args.htx, reset=args.reset or args.force_reset, force_reset=args.force_reset, seed=args.seed, anchor=anchor)
    except (GeneratorError, psycopg.Error, KeyError) as exc:
        print(f"demo-data: {exc}", file=sys.stderr)
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dxos")
    sub = parser.add_subparsers(dest="command", required=True)
    validate = sub.add_parser("validate", help="Kiểm tra app.yaml của mini-app")
    validate.add_argument("dirs", nargs="+")
    sub.add_parser("manifest-id", help="In id của manifest hợp lệ (dùng cho ./dxos)").add_argument("dir")
    sub.add_parser("gateway-sync", help="Ghép route của các app đã cài vào docker/runtime/gateway/apisix.yaml")
    sub.add_parser("prepare", help="Kiểm tra và chuẩn bị cài một mini-app (chưa đăng ký)").add_argument("dir")
    sub.add_parser("upgrade-prepare", help="Chuẩn bị nâng cấp app đã cài (route, compose, migration mới)").add_argument("dir")
    sub.add_parser("upgrade-commit", help="Ghi phiên bản mới của app đã nâng cấp").add_argument("id")
    commit = sub.add_parser("commit", help="Đăng ký app đã chuẩn bị xong")
    commit.add_argument("id")
    enabling = commit.add_mutually_exclusive_group()
    enabling.add_argument("--no-enable-all", action="store_true", help="Không bật app cho mọi HTX ('*')")
    enabling.add_argument("--enable-for", metavar="HTX[,HTX...]", help="Chỉ bật app cho các HTX này, không bật cho mọi HTX")
    enable = sub.add_parser("enable", help="Bật app đã cài cho các HTX được nêu (ghi thêm, không bớt)")
    enable.add_argument("id")
    enable.add_argument("htx", metavar="HTX[,HTX...]")
    sub.add_parser("catalog-sync", help="Đồng bộ miniapps/*/app.yaml vào kho ứng dụng")
    sub.add_parser("worker-start", help="Đồng bộ kho, đánh dấu lỗi yêu cầu dở; in id app cài dở")
    claim = sub.add_parser("worker-claim", help="Nhận yêu cầu cũ nhất; in một dòng hoặc không in gì")
    claim.add_argument("--wait", type=int, default=30, help="Số giây chờ yêu cầu")
    done = sub.add_parser("worker-finish", help="Đóng yêu cầu; in remaining=<số HTX còn bật>")
    done.add_argument("job_id")
    done.add_argument("result", choices=["ok", "fail"])
    done.add_argument("message", nargs="?")
    progress = sub.add_parser("worker-progress", help="Ghi giai đoạn cài đặt của yêu cầu đang chạy")
    progress.add_argument("job_id")
    progress.add_argument("phase")
    sub.add_parser("builder-start", help="Đóng các bản xây còn 'running' của lần chạy trước (host dừng giữa chừng)")
    sub.add_parser("builder-claim", help="Nhận yêu cầu xây app đã duyệt đặc tả; in một dòng hoặc không in gì")
    built = sub.add_parser("builder-finish", help="Ghi kết quả một bản xây; 'passed' đưa app vào kho cho HTX yêu cầu")
    built.add_argument("build", help="build_id (hoặc request_id của bản đang chạy)")
    built.add_argument("result", choices=["passed", "failed"])
    built.add_argument("dir", help="thư mục có gates.json, review.md, spec.md và bốn ảnh PNG")
    built.add_argument("error", nargs="?", help="lý do (tiếng Việt) khi failed")
    sub.add_parser("abort", help="Hoàn tác bản cài dở theo nhật ký").add_argument("id")
    sub.add_parser("workflows-archive", help="Đổi workflow n8n đã chuẩn bị của app thành bản lưu trữ (dùng cho ./dxos remove)").add_argument("id")
    sub.add_parser("workflows-rollback", help="Đặt lại bộ workflow n8n trước nâng cấp hỏng (dùng cho ./dxos upgrade)").add_argument("id")
    remove = sub.add_parser("remove", help="Gỡ app; giữ dữ liệu trừ khi có --purge")
    remove.add_argument("id")
    remove.add_argument("--purge", action="store_true", help="Xoá cả schema, role và tệp env của app")
    sub.add_parser("list", help="Liệt kê app đã cài")
    events = sub.add_parser("events", help="Nơi nhận sự kiện của hộp sự kiện (n8n, web)").add_subparsers(dest="events_command", required=True)
    subscribe = events.add_parser("subscribe", help="Đăng ký (hoặc cập nhật) một nơi nhận")
    subscribe.add_argument("name")
    subscribe.add_argument("pattern")
    subscribe.add_argument("url")
    events.add_parser("unsubscribe", help="Bỏ đăng ký và xoá con trỏ").add_argument("name")
    events.add_parser("list", help="Liệt kê nơi nhận, vị trí, số lần thử và số sự kiện bị bỏ qua")
    demo = sub.add_parser("demo-data", help="Sinh một năm dữ liệu dev thật cho các HTX mẫu (chỉ dev và CI)")
    demo.add_argument("htx", nargs="*", metavar="HTX", help="TC LB ST BT LN MX; bỏ trống là cả sáu")
    demo.add_argument("--reset", action="store_true", help="Xoá đúng những dòng bộ sinh đã tạo thay vì sinh thêm")
    demo.add_argument("--force-reset", action="store_true", help="Như --reset nhưng cả khi chưa thấy hộ do bộ sinh tạo (xoá theo khoá và dấu của bộ sinh)")
    demo.add_argument("--allow-other-htx", action="store_true", help="Chạy dù cơ sở dữ liệu có HTX ngoài sáu HTX mẫu (máy dev có HTX thử)")
    demo.add_argument("--seed", type=int, default=DEFAULT_SEED, help="Hạt giống ngẫu nhiên (mặc định 2026): cùng hạt giống và ngày neo cho cùng dữ liệu")
    demo.add_argument("--anchor", metavar="YYYY-MM-DD", help="Ngày neo: lịch sử là 365 ngày trước đó (mặc định hôm nay theo giờ Việt Nam)")
    args = parser.parse_args(argv)
    if args.command in ("prepare", "commit", "enable", "abort", "remove", "list", "upgrade-prepare", "upgrade-commit", "workflows-archive", "workflows-rollback"):
        return cmd_install(args)
    if args.command in ("catalog-sync", "worker-start", "worker-claim", "worker-finish", "worker-progress"):
        return cmd_store(args)
    if args.command in ("builder-start", "builder-claim", "builder-finish"):
        return cmd_builder(args)
    if args.command == "events":
        return cmd_events(args)
    if args.command == "demo-data":
        return cmd_demo_data(args)
    if args.command == "manifest-id":
        return cmd_manifest_id(args.dir)
    if args.command == "gateway-sync":
        try:
            sync_gateway(repo_root())
        except (GatewayError, OSError, yaml.YAMLError) as exc:
            print(f"gateway-sync: {exc}", file=sys.stderr)
            return 1
        print("Đã ghi docker/runtime/gateway/apisix.yaml")
        return 0
    return cmd_validate(args.dirs)


if __name__ == "__main__":
    sys.exit(main())
