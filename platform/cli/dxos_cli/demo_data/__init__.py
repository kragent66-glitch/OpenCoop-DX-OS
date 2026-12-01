# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""`python -m dxos_cli demo-data`: a year of realistic history for the six demo cooperatives (spec 4.4).

A sector module (see common.py for its contract) is added to SECTORS and nothing else changes: the HTX-to-sector map below is fixed
by the spec. The runner skips what it cannot do and says why, never fails half way through an HTX (one transaction per HTX).
"""
from datetime import date
from typing import Callable

from dxos_cli.demo_data import dragon_fruit, shrimp, tea
from dxos_cli.demo_data.common import (
    DEFAULT_SEED, GeneratorError, Rng, already_generated, htx_exists, load_reference, plugin_enabled, reset_plan, write_plan,
)

HTX_SECTOR = {"TC": "tea", "LB": "tea", "ST": "shrimp", "BT": "dragon-fruit", "LN": "lychee", "MX": "rice"}
SECTORS = {"tea": tea}  # Tasks B and C add shrimp, dragon-fruit, lychee and rice here
SECTORS["shrimp"] = shrimp
SECTORS["dragon-fruit"] = dragon_fruit


def run(conn, htxs: list[str], *, reset: bool = False, seed: int = DEFAULT_SEED, anchor: date, say: Callable[[str], None] = print) -> int:
    """Generate (or reset) the given cooperatives, all six when none is given; return a process exit code."""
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
                if module.PLUGIN and not plugin_enabled(cur, module.PLUGIN, htx):
                    say(f"{htx}: bỏ qua, mini-app {module.PLUGIN} chưa bật cho HTX này")
                    continue
                generated = already_generated(cur, htx)
            if reset:
                counts = reset_plan(conn, htx, module.TABLES)
                say(f"{htx}: đã xoá {sum(counts.values())} dòng của bộ sinh" + (f" ({_table_counts(counts)})" if sum(counts.values()) else ""))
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
    return 1 if failed else 0


def _table_counts(counts: dict[str, int]) -> str:
    return ", ".join(f"{table.split('.')[-1]} {count}" for table, count in counts.items() if count)
