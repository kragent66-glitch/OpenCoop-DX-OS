# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Every sector at several past anchors (no database): nothing is dated after the anchor, and nothing crashes (a leap day included)."""
from datetime import date, datetime, timedelta

import pytest

from dxos_cli.demo_data import common, dragon_fruit, lychee, rice, shrimp, tea
from dxos_cli.demo_data.common import Rng, VN_TZ

ANCHORS = (date(2025, 7, 1), date(2026, 5, 28), date(2026, 6, 2), date(2026, 6, 15), date(2026, 7, 10), date(2026, 8, 2), date(2026, 10, 5), date(2026, 12, 1), date(2027, 3, 1), date(2028, 2, 29))
MODULES = ((tea, "TC"), (tea, "LB"), (shrimp, "ST"), (dragon_fruit, "BT"), (lychee, "LN"), (rice, "MX"))
# Columns that name a day or a time that is ahead on purpose: a harvest not yet done, a plan, a planned stage, a bloom to come.
PLANNED = {"planned_on", "harvest_on", "bloom_on", "expected_harvest_on", "expected_harvest_date", "safe_harvest_date", "sow_to", "estimated_harvest_date",
           "intake_from", "intake_to", "stock_on", "valid_to", "expires_on", "due_on", "sow_from", "reminded_on"}


@pytest.fixture(autouse=True)
def past_clock(monkeypatch):
    monkeypatch.setattr(common, "vn_now", lambda: datetime(2030, 1, 1, 9, tzinfo=VN_TZ))  # every anchor is in the past: the clock must not matter


def too_late(value, anchor):
    """The value is a date or time of the anchor day or later (a naive datetime is the UTC of a Vietnam time)."""
    if isinstance(value, datetime):
        return (value + timedelta(hours=7) if value.tzinfo is None else value.astimezone(VN_TZ)).date() >= anchor
    if isinstance(value, date):
        return value >= anchor
    return False


@pytest.mark.parametrize("anchor", ANCHORS)
@pytest.mark.parametrize("module,htx", MODULES)
def test_nothing_is_dated_on_or_after_the_anchor_except_what_is_planned(module, htx, anchor):
    ref, defaults, _ = common.load_reference(module.SECTOR)
    plan = module.build(htx, Rng(htx, 2026), anchor, ref, defaults)
    plan.validate()
    late = {}
    for spec in plan.tables:
        for row in plan.rows[spec.name]:
            for column, value in row.items():
                if column in PLANNED or not too_late(value, anchor):
                    continue
                late.setdefault(f"{spec.name}.{column}", value)
    assert not late, late
    assert plan.rows["core.households"]
