# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The lychee generator (no database): determinism and the rules of spec section 5 for lychee, checked on the in-memory Plan."""
import json
import re
from collections import defaultdict
from datetime import date, timedelta

import pytest

from dxos_cli.demo_data import common, lychee
from dxos_cli.demo_data.common import GeneratorError, Ref, Rng

ANCHOR = date(2026, 12, 1)
SEED = 2026
S = lychee.SCHEMA


@pytest.fixture(scope="module")
def reference():
    ref, defaults, _ = common.load_reference("lychee")
    return ref, defaults


@pytest.fixture(scope="module")
def plan(reference):
    ref, defaults = reference
    return lychee.build("LN", Rng("LN", SEED), ANCHOR, ref, defaults)


def rows(plan, table):
    return plan.rows[f"{S}.{table}"]


def live_sprays(plan):
    by_block = defaultdict(list)
    for spray in rows(plan, "spray_logs"):
        if spray["voided_at"] is None:
            by_block[spray["block_code"]].append(spray)
    return by_block


def test_defaults_file_documents_every_value():
    raw = json.loads((common.REFERENCE_ROOT / "lychee" / "defaults.json").read_text(encoding="utf-8"))
    for name, entry in raw["values"].items():
        assert set(entry) == {"value", "why", "confidence"}, name
        assert entry["why"] and entry["confidence"] in ("low", "medium", "high"), name
    assert raw["values"]["household_count"]["value"] == {"LN": 40}


def test_same_seed_and_anchor_give_identical_plans_and_another_seed_differs(reference, plan):
    ref, defaults = reference
    assert lychee.build("LN", Rng("LN", SEED), ANCHOR, ref, defaults).rows == plan.rows
    other = lychee.build("LN", Rng("LN", SEED + 1), ANCHOR, ref, defaults)
    assert [r["name"] for r in other.rows["core.households"]] != [r["name"] for r in plan.rows["core.households"]]


def test_unknown_htx_is_refused(reference):
    with pytest.raises(GeneratorError):
        lychee.build("TC", Rng("TC", 1), ANCHOR, *reference)


def test_every_row_belongs_to_ln_and_reset_finds_every_row(plan):
    plan.validate()
    for spec in plan.tables:
        for row in plan.rows[spec.name]:
            if "htx_code" in row:
                assert row["htx_code"] == "LN"
            if "htx_profile_id" in row:
                assert row["htx_profile_id"] == Ref("core.htx_profiles", (("htx_code", "LN"),))
            if spec.name != f"{S}.spray_products":  # the shared catalogue is never deleted by a reset
                assert str(row[spec.reset_col]).startswith(common.prefix("LN")), (spec.name, spec.reset_col)
    assert all(row["htx_code"] == "LN" for row in rows(plan, "spray_products"))
    assert plan.specs[f"{S}.spray_products"].conflict_skip
    assert not any(common.prefix("LN") in str(v) for row in rows(plan, "spray_products") for v in row.values())


def test_households_blocks_and_codes_look_natural(plan):
    people = plan.rows["core.households"]
    assert len(people) == 40 and len({p["phone"] for p in people}) == 40
    assert all(p["phone"].startswith("090050") and len(p["phone"]) == 10 for p in people)
    blocks = rows(plan, "orchard_blocks")
    per_household = defaultdict(int)
    for block in blocks:
        per_household[block["household_id"]] += 1
        assert re.fullmatch(r"K\d{2,3}", block["code"]) and not block["code"].startswith("rd_")
        assert 2500 <= block["area_m2"] <= 12000 and block["tree_count"] > 0
        assert block["variety"] in ("Vải thiều chín sớm", "Vải thiều Thanh Hà") and block["puc_code"].startswith("VN-BG-")
    assert set(per_household) == {p["id"] for p in people} and set(per_household.values()) == {1, 2, 3}
    assert len({b["code"] for b in blocks}) == len(blocks)
    assert not {b["code"] for b in blocks} & {"B1", "B2", "B3", "B4"}  # the seed demo's blocks
    assert any(b["globalgap_cert_no"] for b in blocks) and any(not b["globalgap_cert_no"] for b in blocks)


def test_products_carry_a_waiting_period_of_at_least_the_policy(plan, reference):
    _, defaults = reference
    products = rows(plan, "spray_products")
    assert len(products) >= 8 and len({p["name"] for p in products}) == len(products)
    assert all(p["phi_days"] >= defaults["phi_policy"]["min_days"] and p["approved"] for p in products)
    assert not {p["name"] for p in products} & {"Abamectin", "Azoxystrobin"}  # the seed demo's products
    phi = {p["name"]: p["phi_days"] for p in products}
    for spray in rows(plan, "spray_logs"):
        assert spray["phi_days"] == phi[dict(spray["product_id"].where)["name"]]
        assert spray["dose_unit"] in ("ML_PER_16L", "G_PER_16L") and spray["dose_amount"] > 0 and 1 <= spray["tanks"] <= 500


def test_phi_gate_every_lot_is_after_the_latest_phi_end_of_its_block(plan):
    sprays = live_sprays(plan)
    lots = rows(plan, "harvest_lots")
    assert len(lots) > 200 and rows(plan, "spray_logs")
    for lot in lots:
        until = max((s["sprayed_on"] + timedelta(days=s["phi_days"]) for s in sprays.get(lot["block_code"], [])), default=None)
        assert until is None or lot["harvested_on"] >= until, lot["lot_code"]
        assert lot["phi_clear_from"] == until and lot["phi_breach"] is False


def test_there_are_blocks_never_sprayed_and_voided_sprays_do_not_count(plan):
    blocks = {b["code"] for b in rows(plan, "orchard_blocks")}
    assert blocks - set(live_sprays(plan))  # a lot of an unsprayed block has no phi_clear_from
    voided = [s for s in rows(plan, "spray_logs") if s["voided_at"] is not None]
    assert voided
    for spray in voided:  # all three void columns together, as the table demands
        assert spray["voided_by_sub"] and spray["void_reason"]
    live = [s for s in rows(plan, "spray_logs") if s["voided_at"] is None]
    assert all(s["voided_by_sub"] is None and s["void_reason"] is None for s in live)


def test_sprays_and_lots_stay_inside_the_year_before_the_anchor(plan):
    first = ANCHOR - timedelta(days=365)
    assert all(first <= s["sprayed_on"] < ANCHOR for s in rows(plan, "spray_logs"))
    assert all(first <= l["harvested_on"] < ANCHOR for l in rows(plan, "harvest_lots"))


def test_harvests_only_in_may_to_july_and_early_varieties_come_first(plan):
    variety = {b["code"]: b["variety"] for b in rows(plan, "orchard_blocks")}
    first_day = {}
    for lot in rows(plan, "harvest_lots"):
        assert lot["harvested_on"].month in (5, 6, 7), lot["lot_code"]
        first_day[lot["block_code"]] = min(first_day.get(lot["block_code"], lot["harvested_on"]), lot["harvested_on"])
    early = [d for code, d in first_day.items() if variety[code] == "Vải thiều chín sớm"]
    main = [d for code, d in first_day.items() if variety[code] == "Vải thiều Thanh Hà"]
    assert early and main and all(date(2026, 5, 25) <= d <= date(2026, 6, 5) for d in early)
    assert all(date(2026, 6, 10) <= d <= date(2026, 7, 5) for d in main)
    assert 0.15 <= len(early) / len(first_day) <= 0.4  # the reference share is 27% early
    assert max(l["harvested_on"] for l in rows(plan, "harvest_lots")) <= date(2026, 7, 31)


def test_lots_follow_the_plugin_format_and_copy_the_block(plan):
    blocks = {b["code"]: b for b in rows(plan, "orchard_blocks")}
    codes = set()
    for lot in rows(plan, "harvest_lots"):
        assert lot["lot_code"] == f"{lot['block_code']}-{lot['harvested_on']:%y%m%d}-1"
        assert 1 <= lot["quantity_kg"] <= 100000
        assert lot["puc_code"] == blocks[lot["block_code"]]["puc_code"] and lot["globalgap_cert_no"] == blocks[lot["block_code"]]["globalgap_cert_no"]
        assert lot["source"] == "form" and lot["approved_by_sub"] is None
        codes.add(lot["lot_code"])
    assert len(codes) == len(rows(plan, "harvest_lots"))


def test_batches_hold_at_most_forty_lots_and_every_lot_batch_exists(plan):
    batches = {b["batch_code"]: b for b in rows(plan, "export_batches")}
    count = defaultdict(int)
    for lot in rows(plan, "harvest_lots"):
        if lot["export_batch_code"] is not None:
            assert lot["export_batch_code"] in batches
            assert lot["harvested_on"] <= (batches[lot["export_batch_code"]]["created_at"].date())
            count[lot["export_batch_code"]] += 1
    assert count and max(count.values()) <= 40
    assert set(count) == set(batches)  # no empty batch
    assert any(lot["export_batch_code"] is None for lot in rows(plan, "harvest_lots"))  # domestic lots
    for code, batch in batches.items():
        assert re.fullmatch(r"LN-XK-\d{8}-\d{1,3}", code) and batch["status"] == "CLOSED"
        assert batch["closed_at"] is not None and batch["closed_by_sub"] == batch["created_by_sub"]


def test_us_and_australia_batches_carry_an_irradiation_record_of_at_least_400_gy(plan):
    batches = rows(plan, "export_batches")
    markets = {b["market"] for b in batches}
    assert {"CN", "JP", "US", "AU"} <= markets <= {"CN", "JP", "US", "AU", "EU", "KR", "OTHER"}
    for batch in batches:
        fields = (batch["irradiation_facility"], batch["irradiated_on"], batch["irradiation_dose_kgy"], batch["irradiation_cert_no"])
        assert all(f is None for f in fields) or all(f is not None for f in fields)  # the table's all-or-none check
        if batch["market"] in ("US", "AU"):
            assert all(f is not None for f in fields), batch["batch_code"]
        if batch["irradiation_dose_kgy"] is not None:
            assert batch["irradiation_dose_kgy"] >= 0.4 and batch["irradiation_dose_kgy"] == round(batch["irradiation_dose_kgy"], 3)  # kGy, numeric(6,3)
            assert len(batch["irradiation_facility"]) <= 120 and len(batch["irradiation_cert_no"]) <= 60
            assert batch["irradiated_on"] >= batch["created_at"].date() and batch["closed_at"].date() >= batch["irradiated_on"]
    assert any(b["market"] in ("CN",) and b["irradiation_dose_kgy"] is None for b in batches)


def test_eu_batches_only_hold_globalgap_lots(plan):
    batches = {b["batch_code"]: b for b in rows(plan, "export_batches")}
    for lot in rows(plan, "harvest_lots"):
        if lot["export_batch_code"] and batches[lot["export_batch_code"]]["market"] == "EU":
            assert lot["globalgap_cert_no"]


def test_the_plan_has_the_scale_of_spec_4_2(plan):
    counts = plan.counts()
    assert 60 <= counts[f"{S}.orchard_blocks"] <= 100
    assert counts[f"{S}.harvest_lots"] > 200 and counts[f"{S}.spray_logs"] > 150 and counts[f"{S}.export_batches"] > 20
