# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The rice generator (no database): determinism and the rules of spec section 5 for rice, checked on the in-memory Plan."""
import json
import re
from collections import defaultdict
from datetime import date, timedelta

import pytest

from dxos_cli.demo_data import common, rice
from dxos_cli.demo_data.common import GeneratorError, Ref, Rng

ANCHOR = date(2026, 12, 1)
SEED = 2026
S = rice.SCHEMA
PAST, CURRENT = "LT2526", "LT2627"


@pytest.fixture(scope="module")
def reference():
    ref, defaults, _ = common.load_reference("rice")
    return ref, defaults


@pytest.fixture(scope="module")
def plan(reference):
    ref, defaults = reference
    return rice.build("MX", Rng("MX", SEED), ANCHOR, ref, defaults)


def rows(plan, table):
    return plan.rows[f"{S}.{table}"]


def plantings(plan):
    return {(p["season_code"], p["plot_code"]): p for p in rows(plan, "plantings")}


def stages_of(plan):
    out = defaultdict(dict)
    for stage in rows(plan, "stages"):
        out[(stage["season_code"], stage["plot_code"])][stage["stage"]] = stage
    return out


def test_defaults_file_documents_every_value():
    raw = json.loads((common.REFERENCE_ROOT / "rice" / "defaults.json").read_text(encoding="utf-8"))
    for name, entry in raw["values"].items():
        assert set(entry) == {"value", "why", "confidence"}, name
        assert entry["why"] and entry["confidence"] in ("low", "medium", "high"), name
    assert raw["values"]["household_count"]["value"] == {"MX": 30}


def test_same_seed_and_anchor_give_identical_plans_and_another_seed_differs(reference, plan):
    ref, defaults = reference
    assert rice.build("MX", Rng("MX", SEED), ANCHOR, ref, defaults).rows == plan.rows
    other = rice.build("MX", Rng("MX", SEED + 1), ANCHOR, ref, defaults)
    assert [r["name"] for r in other.rows["core.households"]] != [r["name"] for r in plan.rows["core.households"]]


def test_unknown_htx_is_refused(reference):
    with pytest.raises(GeneratorError):
        rice.build("LN", Rng("LN", 1), ANCHOR, *reference)


def test_every_row_belongs_to_mx_and_reset_finds_every_row(plan):
    plan.validate()
    keyless = {f"{S}.seasons", f"{S}.stages"}
    for spec in plan.tables:
        for row in plan.rows[spec.name]:
            if "htx_code" in row:
                assert row["htx_code"] == "MX"
            if "htx_profile_id" in row:
                assert row["htx_profile_id"] == Ref("core.htx_profiles", (("htx_code", "MX"),))
            if spec.name not in keyless:
                assert str(row[spec.reset_col]).startswith(common.prefix("MX")), (spec.name, spec.reset_col)
    # Seasons are shared and never deleted (their reset column never starts with rd_); a stage goes with its planting's owner.
    assert plan.specs[f"{S}.seasons"].conflict_skip and plan.specs[f"{S}.seasons"].reset_col == "htx_code"
    where = plan.specs[f"{S}.stages"].reset_where
    assert where.count("%s") == 1 and "starts_with(created_by_sub, %s)" in where and f"{S}.plantings" in where
    owners = {h["id"] for h in plan.rows["core.households"]}
    assert all(p["created_by_sub"] in owners for p in rows(plan, "plantings"))


def test_households_and_plots_look_natural_and_avoid_the_seed_codes(plan):
    people = plan.rows["core.households"]
    assert len(people) == 30 and len({p["phone"] for p in people}) == 30
    assert all(p["phone"].startswith("090060") and len(p["phone"]) == 10 for p in people)
    assert any(p["name"].split(" ")[0] in common.KHMER_FAMILY_NAMES for p in people)
    plots = rows(plan, "plots")
    per_household = defaultdict(int)
    for plot in plots:
        per_household[plot["household_id"]] += 1
        assert re.fullmatch(r"R\d{2}", plot["code"]) and plot["code"] not in ("R1", "R2", "R3", "R4")
        assert 3000 <= plot["area_m2"] <= 30000
        assert (plot["rotation"] == "RICE_SHRIMP") == (plot["shrimp_pond_code"] is not None)  # the table's rotation check
        if plot["shrimp_pond_code"]:
            assert re.fullmatch(r"A\d{2}", plot["shrimp_pond_code"]) and plot["shrimp_pond_code"] not in ("A01", "A02")
    assert set(per_household) == {p["id"] for p in people} and set(per_household.values()) == {1, 2}
    assert len({p["code"] for p in plots}) == len(plots)
    assert any(p["awd_enrolled"] for p in plots) and any(not p["awd_enrolled"] for p in plots)
    assert any(p["rotation"] == "RICE_ONLY" for p in plots)
    hectares = defaultdict(float)
    for plot in plots:
        hectares[plot["household_id"]] += plot["area_m2"] / 10000
    assert all(0.3 <= ha <= 3.6 for ha in hectares.values())


def test_the_rotation_calendar_two_seasons_one_closed_one_mid_crop(plan):
    seasons = {s["code"]: s for s in rows(plan, "seasons")}
    assert set(seasons) == {PAST, CURRENT}
    assert seasons[PAST]["status"] == "CLOSED" and seasons[CURRENT]["status"] == "OPEN"
    assert seasons[CURRENT]["sow_from"] == date(2026, 9, 1) and seasons[CURRENT]["sow_to"] == date(2026, 11, 15)
    for planting in rows(plan, "plantings"):
        season = seasons[planting["season_code"]]
        assert season["sow_from"] <= planting["sowed_on"] <= season["sow_to"]  # sown September to November
        assert 102 <= planting["duration_days"] <= 112 and planting["variety"] in ("ST25", "ST24")
        assert (planting["shrimp_season_code"] is not None) == (
            next(p for p in rows(plan, "plots") if p["code"] == planting["plot_code"])["rotation"] == "RICE_SHRIMP")
    # shrimp March-June, salt washing August-October: the rice of a season starts after them, harvest runs December to March
    lots = rows(plan, "harvest_lots")
    assert lots and {lot["season_code"] for lot in lots} == {PAST}  # the current crop is not ripe yet at the anchor
    assert all(lot["harvested_on"].month in (12, 1, 2, 3) for lot in lots)
    assert len(plantings(plan)) >= 2 * 25


def test_current_season_is_mid_crop_at_the_anchor(plan):
    by_plot = stages_of(plan)
    state = defaultdict(int)
    for (season, plot), stages in by_plot.items():
        if season != CURRENT:
            continue
        done = [name for name in rice.STAGES if stages[name]["done_on"] is not None]
        state[len(done)] += 1
    assert set(state) >= {2, 3, 4} and max(state) <= 5  # from tillering to flowering (ripening for the earliest), none harvested
    assert sum(state.values()) >= 25


def test_six_stages_follow_the_plugin_calendar_and_sowing_is_done_at_planting(plan):
    by_plot = stages_of(plan)
    assert len(rows(plan, "stages")) == 6 * len(rows(plan, "plantings"))
    for key_, planting in plantings(plan).items():
        stages = by_plot[key_]
        assert list(stages) == list(rice.STAGES)
        n, sowed = planting["duration_days"], planting["sowed_on"]
        offsets = {"SOWING": 0, "TILLERING": 20, "PANICLE": n - 50, "FLOWERING": n - 30, "RIPENING": n - 15, "HARVEST": n}  # rules.go stageDates
        for name, offset in offsets.items():
            assert stages[name]["planned_on"] == sowed + timedelta(days=offset), (key_, name)
        assert stages["SOWING"]["done_on"] == sowed  # done at planting, the rule since 1.42.0
        done = [s["done_on"] for s in stages.values() if s["done_on"] is not None]
        assert done == sorted(done) and all(d < ANCHOR for d in done)
        assert all(s["reminded_on"] is None for s in stages.values())


def test_lots_come_only_after_ripening_and_the_first_lot_marks_the_harvest(plan):
    by_plot, lots_by = stages_of(plan), defaultdict(list)
    for lot in rows(plan, "harvest_lots"):
        lots_by[(lot["season_code"], lot["plot_code"])].append(lot)
    assert len(lots_by) >= 20
    for key_, lots in lots_by.items():
        stages = by_plot[key_]
        ripening = stages["RIPENING"]
        assert ripening["done_on"] is not None
        first = min(lot["harvested_on"] for lot in lots)
        assert first >= ripening["planned_on"] + timedelta(days=10) and first > ripening["done_on"]
        assert stages["HARVEST"]["done_on"] == first
        for lot in lots:
            assert re.fullmatch(rf"{lot['plot_code']}-{lot['harvested_on']:%y%m%d}-\d", lot["lot_code"])
            assert 1 <= lot["weight_kg"] <= 200000 and 5 <= lot["moisture_pct"] <= 40
    assert len({lot["lot_code"] for lot in rows(plan, "harvest_lots")}) == len(rows(plan, "harvest_lots"))
    for key_, stages in by_plot.items():  # a planting without lots has no harvest yet
        if key_ not in lots_by:
            assert stages["HARVEST"]["done_on"] is None and key_[0] == CURRENT
    plot_ha = {p["code"]: p["area_m2"] / 10000 for p in rows(plan, "plots")}
    yields = [sum(l["weight_kg"] for l in lots) / plot_ha[k[1]] / 1000 for k, lots in lots_by.items()]
    assert 5.0 <= sum(yields) / len(yields) <= 7.5 and all(4.0 <= y <= 9.0 for y in yields)  # t/ha, ST25 typical 6.0-7.0


def test_a_closed_season_gets_no_write_after_it_closed(plan):
    closed_on = date(2026, 4, 15)
    seasons = {s["code"]: s for s in rows(plan, "seasons")}
    assert seasons[PAST]["status"] == "CLOSED"
    for table in ("plantings", "input_logs", "harvest_lots"):
        mine = [r for r in rows(plan, table) if r["season_code"] == PAST]
        assert mine, table
        assert all(r["created_at"].date() <= closed_on for r in mine), table
    assert all(r["applied_on"] <= closed_on for r in rows(plan, "input_logs") if r["season_code"] == PAST)
    for key_, stages in stages_of(plan).items():  # every stage of a closed season is finished
        if key_[0] == PAST:
            assert all(s["done_on"] is not None and s["done_on"] <= closed_on for s in stages.values())
    assert all(r["created_at"].date() < ANCHOR for table in ("plantings", "input_logs", "harvest_lots", "water_readings") for r in rows(plan, table))


def test_one_awd_reading_per_plot_per_day_and_only_on_enrolled_planted_plots(plan):
    readings = rows(plan, "water_readings")
    assert len(readings) > 2500
    assert len({(r["plot_code"], r["measured_on"]) for r in readings}) == len(readings)  # the table's unique key
    enrolled = {p["code"] for p in rows(plan, "plots") if p["awd_enrolled"]}
    sown = defaultdict(list)
    for p in rows(plan, "plantings"):
        sown[p["plot_code"]].append(p)
    for r in readings:
        assert r["plot_code"] in enrolled and -15 <= r["level_cm"] <= 50 and r["source"] == "form" and r["approved_by_sub"] is None
        assert r["measured_on"] < ANCHOR and r["created_at"].date() == r["measured_on"]
        assert any(p["sowed_on"] <= r["measured_on"] <= p["sowed_on"] + timedelta(days=p["duration_days"] + 7) for p in sown[r["plot_code"]])


def test_awd_goes_down_to_minus_15_then_refloods_and_flowering_stays_flooded(plan):
    by_plant = defaultdict(dict)
    for r in rows(plan, "water_readings"):
        by_plant[r["plot_code"]][r["measured_on"]] = r["level_cm"]
    by_stage = stages_of(plan)
    reached = 0
    for (season, plot), planting in plantings(plan).items():
        series = by_plant.get(plot)
        if not series:
            continue
        sowed, n = planting["sowed_on"], planting["duration_days"]
        mine = {d: v for d, v in series.items() if sowed <= d <= sowed + timedelta(days=n + 7)}
        for day, level in mine.items():
            das = (day - sowed).days
            if n - 50 <= das < n - 15:  # panicle initiation to ripening, flowering (n-30) in the middle
                assert level >= 3, (plot, day, level)  # flooded
            if das < 14:
                assert level >= 3
            if level == -15:
                reached += 1
                following = mine.get(day + timedelta(days=1))
                assert following is None or following >= 3, (plot, day, following)  # re-flooded the next day
        flowering = by_stage[(season, plot)]["FLOWERING"]["planned_on"]
        around = [mine[flowering + timedelta(days=k)] for k in range(-7, 8) if flowering + timedelta(days=k) in mine]
        assert all(level >= 3 for level in around)
    assert reached >= 40  # about three dry-downs per enrolled planting
    assert all(level >= -15 for series in by_plant.values() for level in series.values())


def test_pesticides_respect_their_waiting_period_before_the_first_lot(plan, reference):
    _, defaults = reference
    phi = {p["product"]: p["phi_days"] for p in defaults["inputs"]["pesticides"]}
    by_plot_season = defaultdict(list)
    for lot in rows(plan, "harvest_lots"):
        by_plot_season[(lot["season_code"], lot["plot_code"])].append(lot["harvested_on"])
    ripe = stages_of(plan)
    pesticides = [i for i in rows(plan, "input_logs") if i["kind"] == "PESTICIDE"]
    assert pesticides and {i["product"] for i in pesticides} <= set(phi)
    for item in pesticides:
        planned_harvest = ripe[(item["season_code"], item["plot_code"])]["HARVEST"]["planned_on"]
        assert item["applied_on"] + timedelta(days=phi[item["product"]]) <= planned_harvest - timedelta(days=5)
        lots = by_plot_season.get((item["season_code"], item["plot_code"]))
        if lots:
            assert item["applied_on"] + timedelta(days=phi[item["product"]]) <= min(lots)


def test_inputs_are_valid_for_the_table_and_belong_to_a_planting(plan):
    keys = set(plantings(plan))
    kinds = defaultdict(int)
    for item in rows(plan, "input_logs"):
        assert (item["season_code"], item["plot_code"]) in keys
        assert item["kind"] in ("SEED", "FERTILIZER", "PESTICIDE", "OTHER") and item["unit"] in ("kg", "g", "l", "ml")
        assert item["amount"] > 0 and 1 <= len(item["product"]) <= 120 and item["applied_on"] < ANCHOR
        kinds[item["kind"]] += 1
    assert kinds["SEED"] >= 50 and kinds["FERTILIZER"] > kinds["SEED"] and kinds["PESTICIDE"] > 0
    for key_ in keys:  # nothing is written for a plot and season without a planting
        assert any(i["season_code"] == key_[0] and i["plot_code"] == key_[1] for i in rows(plan, "input_logs"))
    rows_with_planting = {(r["season_code"], r["plot_code"]) for t in ("input_logs", "harvest_lots", "stages") for r in rows(plan, t)}
    assert rows_with_planting <= keys


def test_the_plan_has_the_scale_of_spec_4_2(plan):
    counts = plan.counts()
    assert 35 <= counts[f"{S}.plots"] <= 55 and counts["core.households"] == 30
    assert counts[f"{S}.water_readings"] > 2500 and counts[f"{S}.harvest_lots"] > 25
