# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""`python -m dxos_cli demo-data`: a year of realistic history for the six demo cooperatives (spec 4.4).

A sector module (see common.py for its contract) is added to SECTORS and nothing else changes: the HTX-to-sector map below is fixed
by the spec. The runner skips what it cannot do and says why; one transaction per HTX, so an error in one HTX undoes that HTX only and the others go on.
"""
from datetime import date

import psycopg
from typing import Callable

from dxos_cli.demo_data import dragon_fruit, lychee, rice, shrimp, tea
from dxos_cli.demo_data.common import (
    DEFAULT_SEED, GeneratorError, Rng, already_generated, htx_exists, load_reference, plugin_enabled, reset_plan, write_plan,
)

HTX_SECTOR = {"TC": "tea", "LB": "tea", "ST": "shrimp", "BT": "dragon-fruit", "LN": "lychee", "MX": "rice"}
SECTORS = {"tea": tea}
SECTORS["shrimp"] = shrimp
SECTORS["dragon-fruit"] = dragon_fruit
SECTORS["lychee"] = lychee
SECTORS["rice"] = rice


def guard_dev_database(conn, env, *, allow_other_htx: bool = False) -> None:
    """Fail closed before anything is written: the generator is for a dev or CI database only (spec 2). It needs the opt-in that only the
    dev compose file sets, and it refuses a database that holds a cooperative outside the six samples (a real tenant)."""
    if env.get("DXOS_ALLOW_DEMO_DATA") != "1":
        raise GeneratorError("Bộ sinh dữ liệu dev chỉ chạy trên stack dev hoặc CI: biến DXOS_ALLOW_DEMO_DATA=1 chỉ có trong docker/docker-compose.yml "
                             "(bản phát hành đặt 0). Không chạy trên máy chủ thật.")
    with conn.cursor() as cur:
        cur.execute("SELECT htx_code FROM core.htx_profiles WHERE htx_code <> ALL(%s) ORDER BY htx_code", (list(HTX_SECTOR),))
        others = [row[0] for row in cur.fetchall()]
    if others and not allow_other_htx:
        raise GeneratorError(f"Cơ sở dữ liệu có HTX ngoài sáu HTX mẫu ({', '.join(others[:5])}): có thể là dữ liệu thật, nên bộ sinh từ chối. "
                             "Nếu đây là máy dev có HTX thử, thêm --allow-other-htx.")


def describe_database(conn) -> str:
    return f"cơ sở dữ liệu {conn.info.dbname} trên {conn.info.host or 'socket cục bộ'}"


def run(conn, htxs: list[str], *, reset: bool = False, force_reset: bool = False, seed: int = DEFAULT_SEED, anchor: date,
        say: Callable[[str], None] = print) -> int:
    """Generate (or reset) the given cooperatives, all six when none is given; return a process exit code. An error in one cooperative
    is reported for it and the others go on; the exit code is 1 when any failed."""
    codes = [code.upper() for code in htxs] or list(HTX_SECTOR)
    unknown = [code for code in codes if code not in HTX_SECTOR]
    if unknown:
        say(f"HTX không có trong danh sách mẫu: {', '.join(unknown)} (có: {', '.join(HTX_SECTOR)})")
        return 1
    failed = 0
    for htx in codes:
        sector = HTX_SECTOR[htx]
        module = SECTORS.get(sector)
        if module is None:
            say(f"{htx}: bỏ qua, chưa có bộ sinh cho ngành {sector}")
            continue
        try:
            with conn.cursor() as cur:
                if not htx_exists(cur, htx):
                    say(f"{htx}: bỏ qua, HTX chưa có trong cơ sở dữ liệu (chạy seed demo của HTX này trước)")
                    continue
                enabled = not module.PLUGIN or plugin_enabled(cur, module.PLUGIN, htx)
                generated = already_generated(cur, htx)
            if reset:
                if not generated and not force_reset:
                    say(f"{htx}: chưa sinh dữ liệu nào (không có hộ rd_{htx}_households_*), không xoá gì (--force-reset để xoá theo khoá dù vậy)")
                    continue
                skipped: list[str] = []
                counts = reset_plan(conn, htx, module.TABLES, skipped)
                say(f"{htx}: đã xoá {sum(counts.values())} dòng của bộ sinh" + (f" ({_table_counts(counts)})" if sum(counts.values()) else ""))
                if skipped:
                    say(f"{htx}: mini-app {module.PLUGIN} không còn bảng, nên dòng của nó không được xoá ({', '.join(t.split('.')[-1] for t in skipped)})")
                continue
            if not enabled:
                say(f"{htx}: bỏ qua, mini-app {module.PLUGIN} chưa bật cho HTX này" + (" (hộ do bộ sinh tạo còn đó: --reset để xoá)" if generated else ""))
                continue
            if generated:
                say(f"{htx}: đã có, không thêm gì (dùng --reset để xoá rồi sinh lại)")
                continue
            ref, defaults, _ = load_reference(module.SECTOR)
            plan = module.build(htx, Rng(htx, seed), anchor, ref, defaults)
            counts = write_plan(conn, plan)
            say(f"{htx}: đã thêm {sum(counts.values())} dòng, lịch sử 365 ngày trước {anchor} (hạt giống {seed})\n  {_table_counts(counts)}")
        except GeneratorError as exc:
            say(f"{htx}: {exc}")
            failed += 1
        except psycopg.Error as exc:
            say(f"{htx}: lỗi cơ sở dữ liệu, giao dịch của HTX này đã huỷ: {str(exc).strip().splitlines()[0] if str(exc).strip() else type(exc).__name__}")
            failed += 1
    return 1 if failed else 0


def _table_counts(counts: dict[str, int]) -> str:
    return ", ".join(f"{table.split('.')[-1]} {count}" for table, count in counts.items() if count)
