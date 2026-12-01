# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The dragon-fruit generator (no database): determinism, the reset keys and the rules of the dragon-fruit plugin, checked on the in-memory Plan."""
import json
import re
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

import pytest

from dxos_cli import demo_data
from dxos_cli.demo_data import common, dragon_fruit
from dxos_cli.demo_data.common import GeneratorError, Ref, Rng, VN_TZ, half_up

ANCHOR = date(2026, 12, 1)
SEED = 2026
S = "app_dragon_fruit"
EXPORT = ("CN", "EU", "JP", "KR", "US")


@pytest.fixture(scope="module")
def reference():
    ref, defaults, _ = common.load_reference("dragon-fruit")
    return ref, defaults


@pytest.fixture(scope="module")
def plan(reference):
    ref, defaults = reference
    with pytest.MonkeyPatch.context() as mp:  # a fixed anchor in the past: the clock must not matter
        mp.setattr(common, "vn_now", lambda: datetime(2026, 12, 5, 9, 0, tzinfo=VN_TZ))
        return dragon_fruit.build("BT", Rng("BT", SEED), ANCHOR, ref, defaults)


@pytest.fixture(scope="module")
def weather():
    return common.WeatherSeries.load(common.REFERENCE_ROOT / "dragon-fruit" / "weather.csv")


def rows(plan, table):
    return plan.rows[f"{S}.{table}"]


def vn_day(moment):
    return moment.astimezone(VN_TZ).date()


def effective_sprays(plan):
    """The spray lines no other line corrects, by orchard."""
    lines = rows(plan, "cultivation_logs")
    corrected = {line["corrects_id"] for line in lines if line["corrects_id"]}
    out = defaultdict(list)
    for line in lines:
        if line["activity"] == "SPRAY" and line["id"] not in corrected:
            out[line["orchard_id"]].append(line)
    return out


def test_defaults_file_documents_every_value():
    raw = json.loads((common.REFERENCE_ROOT / "dragon-fruit" / "defaults.json").read_text(encoding="utf-8"))
    for name, entry in raw["values"].items():
        assert set(entry) == {"value", "why", "confidence"}, name
        assert entry["why"] and entry["confidence"] in ("low", "medium", "high"), name
    assert raw["values"]["household_count"]["value"] == {"BT": 35}
    assert raw["values"]["phi_days"]["value"]["default"] == 15 and raw["values"]["phi_days"]["confidence"] == "low"


def test_same_seed_and_anchor_give_identical_plans_and_another_seed_differs(reference, plan):
    ref, defaults = reference
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(common, "vn_now", lambda: datetime(2026, 12, 9, 22, 0, tzinfo=VN_TZ))
        assert dragon_fruit.build("BT", Rng("BT", SEED), ANCHOR, ref, defaults).rows == plan.rows
    other = dragon_fruit.build("BT", Rng("BT", SEED + 1), ANCHOR, ref, defaults)
    assert [r["name"] for r in other.rows["core.households"]] != [r["name"] for r in plan.rows["core.households"]]


def test_other_htx_is_refused_and_the_sector_is_registered(reference):
    with pytest.raises(GeneratorError):
        dragon_fruit.build("ST", Rng("ST", 1), ANCHOR, *reference)
    assert demo_data.SECTORS["dragon-fruit"] is dragon_fruit
    assert demo_data.HTX_SECTOR["BT"] == "dragon-fruit" and dragon_fruit.PLUGIN == "dragon-fruit" and dragon_fruit.SECTOR == "dragon-fruit"


def test_the_events_outbox_is_never_written(plan):
    """PR 184 gave the plugin a pending_events table, filled by its code (store_events.go), not by a trigger: nothing the generator writes is announced."""
    names = [spec.name for spec in dragon_fruit.TABLES]
    assert not [n for n in names if "event" in n or "outbox" in n]
    assert not [n for n in plan.rows if "event" in n or "outbox" in n]
    assert "pending_events" not in json.dumps(plan.rows, default=str)


def test_tables_are_declared_parents_first_and_have_a_reset_rule():
    names = [spec.name for spec in dragon_fruit.TABLES]
    assert len(names) == len(set(names))
    for spec in dragon_fruit.TABLES:
        for column, target in spec.refs.items():
            assert column in spec.columns and names.index(target) <= names.index(spec.name), (spec.name, column)
        assert spec.reset_where or spec.keep_on_reset or spec.reset_col in spec.columns, spec.name
        for column in spec.casts:
            assert column in spec.columns, (spec.name, column)
        common.insert_statement(spec)
    assert f"{S}.lot_day_counters" not in names  # the plugin's day counter is never written or deleted: a real lot of the same day keeps its number


def test_reset_finds_every_generated_row_and_leaves_the_shared_catalogue(plan):
    plan.validate()
    marker = common.marker_prefix("BT")
    specs = {spec.name: spec for spec in plan.tables}
    assert "rd_ST_" not in json.dumps(plan.rows, default=str)
    for row in plan.rows["core.households"]:
        assert row["id"].startswith("rd_BT_households_") and row["htx_profile_id"] == Ref("core.htx_profiles", (("htx_code", "BT"),))
    for row in rows(plan, "orchards"):
        assert row["household_id"].startswith("rd_BT_") and row["id"].startswith(marker)
    for table in ("growing_area_codes", "packing_facilities", "flowering_cycles", "lighting_logs", "pesticide_items", "cultivation_logs", "intake_tickets",
                  "packing_batches", "export_lots"):
        assert specs[f"{S}.{table}"].reset_where == common.marker_where("BT")
        assert all(row["id"].startswith(marker) and row["htx_code"] == "BT" for row in rows(plan, table)), table
    assert specs[f"{S}.pesticide_market_phis"].reset_where == common.marker_where("BT", "pesticide_id")
    assert all(r["pesticide_id"].startswith(marker) for r in rows(plan, "pesticide_market_phis"))
    assert specs[f"{S}.batch_tickets"].reset_where == common.marker_where("BT", "batch_id")
    assert all(r["batch_id"].startswith(marker) for r in rows(plan, "batch_tickets"))
    for table in ("export_markets", "fruit_grades", "cold_rooms"):  # catalogue rows: added if absent, never deleted, never by a code list
        assert specs[f"{S}.{table}"].conflict_skip and specs[f"{S}.{table}"].keep_on_reset and not specs[f"{S}.{table}"].reset_where
    assert {r["code"] for r in rows(plan, "cold_rooms")} == set(dragon_fruit.COLD_ROOM_CODES) and specs["telemetry.assets"].keep_on_reset
    assert specs[f"{S}.daily_prices"].conflict_skip and "updated_at = timestamptz '2000-01-01 00:00:00+00'" in specs[f"{S}.daily_prices"].reset_where
    assert {r["updated_at"] for r in rows(plan, "daily_prices")} == {common.MARKER_TIME}  # a price a person saves has now(), and is left by a reset
    reading = specs["telemetry.asset_readings"]
    assert "ingested_at = timestamptz '2000-01-01 00:00:00+00'" in reading.reset_where and "'cold_room'" in reading.reset_where and "IN (" not in reading.reset_where
    assert {r["ingested_at"] for r in plan.rows["telemetry.asset_readings"]} == {common.MARKER_TIME}
    assert specs[f"{S}.orchards"].reset_col == "household_id"


def test_codes_are_natural_unique_and_clear_of_the_seed_demo(plan):
    orchards = [o["code"] for o in rows(plan, "orchards")]
    assert len(orchards) == len(set(orchards)) and all(re.fullmatch(r"V\d{2}", c) for c in orchards) and not set(orchards) & {"A", "B", "C", "D"}
    pucs = [p["code"] for p in rows(plan, "growing_area_codes")]
    assert len(pucs) == len(set(pucs)) and all(re.fullmatch(r"BT-HTN-\d{3}", c) and int(c[-3:]) >= 3 for c in pucs)
    assert {f["code"] for f in rows(plan, "packing_facilities")} == {"BT-PHC-02", "BT-PHC-03"}
    assert not {r["code"] for r in rows(plan, "cold_rooms")} & {"KL-01"}
    assert "Anvil 5SC" not in {p["name"] for p in rows(plan, "pesticide_items")} and len({p["name"] for p in rows(plan, "pesticide_items")}) == 9
    by_orchard = defaultdict(list)
    for c in rows(plan, "flowering_cycles"):
        by_orchard[c["orchard_id"]].append(c["cycle_code"])
        assert re.fullmatch(r"DOT\d", c["cycle_code"])
    assert all(len(v) == len(set(v)) for v in by_orchard.values())
    lots = [l["lot_code"] for l in rows(plan, "export_lots")]
    assert len(lots) == len(set(lots)) and all(re.fullmatch(r"DF-BT-\d{8}-\d+", c) for c in lots)
    assert all(re.fullmatch(r"[0-9a-f]{32}", l["qr_token"]) for l in rows(plan, "export_lots")) and len({l["qr_token"] for l in rows(plan, "export_lots")}) == len(lots)


def test_households_and_orchards(plan):
    people = plan.rows["core.households"]
    assert len(people) == 35 and len({p["phone"] for p in people}) == 35 and all(p["phone"].startswith("090040") for p in people)
    family = set(common.FAMILY_NAMES_SOUTH)
    for person in people:
        a, b, c = person["name"].split(" ", 2)
        assert a in family and b in set(common.MIDDLE_NAMES_MALE) | set(common.MIDDLE_NAMES_FEMALE) and c in set(common.GIVEN_NAMES_MALE) | set(common.GIVEN_NAMES_FEMALE)
        assert person["address"].endswith("xã Hàm Thuận Nam, tỉnh Lâm Đồng")
    per_household = Counter(o["household_id"] for o in rows(plan, "orchards"))
    assert set(per_household) == {p["id"] for p in people} and set(per_household.values()) == {1, 2}
    for o in rows(plan, "orchards"):
        assert 5000 <= o["area_m2"] <= 20000 and o["variety"] in ("white", "red", "yellow") and 1950 <= o["planted_year"] <= 2026 and o["active"]
        assert 1 <= o["pillar_count"] <= 100000 and 0.9 <= o["pillar_count"] / (o["area_m2"] / 10000) / 1100 <= 1.1 and len(o["household_id"]) <= 64
    assert Counter(o["variety"] for o in rows(plan, "orchards"))["white"] > len(rows(plan, "orchards")) / 2
    pucs = {p["id"]: p for p in rows(plan, "growing_area_codes")}
    assert 0 < len(pucs) < len(rows(plan, "orchards")) and len({o["puc_id"] for o in rows(plan, "orchards") if o["puc_id"]}) == len(pucs)
    for p in pucs.values():
        assert p["valid_from"] <= p["valid_to"] and set(p["allowed_markets"]) <= set(EXPORT) and p["allowed_markets"] == sorted(p["allowed_markets"])
    assert sum(1 for p in pucs.values() if p["valid_to"] == date(2026, 6, 30)) == 2


def test_no_ticket_is_weighed_inside_the_waiting_period_of_a_spray(plan, reference):
    _, defaults = reference
    phis = defaultdict(dict)
    product = {p["id"]: p for p in rows(plan, "pesticide_items")}
    for r in rows(plan, "pesticide_market_phis"):
        phis[r["pesticide_id"]][r["market_code"]] = r["phi_days"]
    assert all(set(phis[p]) == {"VN", "CN", "EU", "US", "JP", "KR"} for p in product)  # no gap: the gate would refuse for a missing interval
    assert all(days >= 15 for p in phis.values() for days in p.values()) and all(p["EU"] == 21 for p in phis.values())
    assert all(p["banned_markets"] == [] for p in product.values())
    sprays = effective_sprays(plan)
    checked = Counter()
    for t in rows(plan, "intake_tickets"):
        for line in sprays[t["orchard_id"]]:
            if t["harvested_on"] - timedelta(days=365) <= line["performed_on"] <= t["harvested_on"]:
                assert t["harvested_on"] >= line["performed_on"] + timedelta(days=phis[line["pesticide_id"]][t["market_code"]]), (t["market_code"], line, t)
                checked[t["market_code"]] += 1
    assert checked["VN"] > 500 and checked["CN"] > 100
    assert sum(len(v) for v in sprays.values()) >= 400


def test_tickets_take_the_price_of_their_day_and_the_log_rules_hold(plan):
    prices = {(r["price_date"], r["market_code"], r["grade_code"]): r["price_vnd"] for r in rows(plan, "daily_prices")}
    assert len(prices) == len(rows(plan, "daily_prices")) == 365 * 6 * 3
    orchard_of = {o["id"]: o for o in rows(plan, "orchards")}
    cycles = {c["id"]: c for c in rows(plan, "flowering_cycles")}
    voided = 0
    for t in rows(plan, "intake_tickets"):
        assert t["unit_price_vnd"] == prices[(t["harvested_on"], t["market_code"], t["grade_code"])] and t["amount_vnd"] == half_up(t["weight_kg"] * t["unit_price_vnd"])
        assert 0 < t["weight_kg"] <= 100000 and t["household_id"] == orchard_of[t["orchard_id"]]["household_id"] and t["phi_verified_at"] is not None
        assert 0 <= (vn_day(t["created_at"]) - t["harvested_on"]).days <= 7 and ANCHOR - timedelta(days=365) <= t["harvested_on"] < ANCHOR
        assert cycles[t["cycle_id"]]["orchard_id"] == t["orchard_id"] and (t["voided"]) == bool(t["void_reason"]) and len(t["void_reason"]) <= 200
        assert t["market_code"] in ("VN", *EXPORT) and t["grade_code"] in ("G1", "G2", "G3")
        voided += t["voided"]
    assert voided >= 10
    assert Counter(t["market_code"] for t in rows(plan, "intake_tickets"))["VN"] > 1000
    for market in ("CN", "US", "JP", "KR", "EU"):
        assert any(t["market_code"] == market for t in rows(plan, "intake_tickets")), market


def test_daily_prices_follow_the_reference_series_and_the_market_ratios(plan, reference):
    _, defaults = reference
    band = defaults["price_band_vnd"]
    g1 = {r["price_date"]: r["price_vnd"] for r in rows(plan, "daily_prices") if r["market_code"] == "VN" and r["grade_code"] == "G1"}
    assert set(g1) == {ANCHOR - timedelta(days=n) for n in range(1, 366)}
    assert all(band["lo"] * (1 - band["margin_pct"]) - 500 <= v <= band["hi"] * (1 + band["margin_pct"]) + 500 and v % 500 == 0 for v in g1.values())
    assert g1[date(2026, 1, 19)] > 25000 > 12000 > g1[date(2026, 2, 12)] and g1[date(2026, 7, 15)] > 25000
    ratios = defaults["market_premium"]
    for r in rows(plan, "daily_prices"):
        base = g1[r["price_date"]] * defaults["grade_ratio"][r["grade_code"]] * ratios[r["market_code"]]
        assert abs(r["price_vnd"] - base) <= 500
    assert {(r["code"], r["requires_puc"], r["requires_phc"]) for r in rows(plan, "export_markets")} >= {("VN", False, False), ("CN", True, True)}
    assert [g["code"] for g in rows(plan, "fruit_grades")] == ["G1", "G2", "G3", "REJECT"]


def test_flowering_cycles_and_night_lighting(plan, reference):
    _, defaults = reference
    cycles = {c["id"]: c for c in rows(plan, "flowering_cycles")}
    orchards = {o["id"]: o for o in rows(plan, "orchards")}
    last = ANCHOR - timedelta(days=1)
    for c in cycles.values():
        assert c["bloom_on"] <= c["expected_harvest_on"] <= c["bloom_on"] + timedelta(days=180) and c["bloom_on"] <= ANCHOR + timedelta(days=60) and c["estimated_kg"] >= 0
        expected = "OPEN" if last < c["expected_harvest_on"] else ("HARVESTING" if last <= c["expected_harvest_on"] + timedelta(days=25) else "CLOSED")
        assert c["status"] == expected and c["kind"] in ("NATURAL", "LIGHTING")
    assert {c["status"] for c in cycles.values()} == {"OPEN", "HARVESTING", "CLOSED"}
    assert {c["kind"] for c in cycles.values()} == {"NATURAL", "LIGHTING"}
    logs = rows(plan, "lighting_logs")
    assert sum(1 for c in cycles.values() if c["kind"] == "LIGHTING") == len(logs) and len({l["cycle_id"] for l in logs}) == len(logs)
    per_pillar = defaults["lighting"]["kwh_per_pillar_night"]
    for l in logs:
        cycle, orchard = cycles[l["cycle_id"]], orchards[l["orchard_id"]]
        assert cycle["kind"] == "LIGHTING" and cycle["orchard_id"] == l["orchard_id"] and 1 <= l["nights"] <= 120 and 15 <= l["nights"] <= 20
        assert 1 <= l["pillars_lit"] <= orchard["pillar_count"] and l["started_on"] <= last and l["started_on"] + timedelta(days=l["nights"]) <= cycle["bloom_on"]
        per_night = l["kwh_consumed"] / (l["pillars_lit"] * l["nights"])
        assert per_pillar["LED"] * 0.88 <= per_night <= per_pillar["LED"] * 1.12 or per_pillar["CFL"] * 0.88 <= per_night <= per_pillar["CFL"] * 1.12
        assert 1900 <= l["electricity_cost_vnd"] / l["kwh_consumed"] <= 2200 and l["recorded_by_sub"]
    assert 0 < sum(l["advanced_by_htx"] for l in logs) < len(logs)


def test_cultivation_log_is_append_only_with_one_correction_per_line(plan):
    lines = {l["id"]: l for l in rows(plan, "cultivation_logs")}
    cycles = {c["id"]: c for c in rows(plan, "flowering_cycles")}
    assert {l["activity"] for l in lines.values()} == {"SPRAY", "FERTILIZE", "BAG_FRUIT", "PRUNE", "WATER"}
    fixes = [l for l in lines.values() if l["corrects_id"]]
    assert fixes and len({l["corrects_id"] for l in fixes}) == len(fixes)
    for fix in fixes:
        original = lines[fix["corrects_id"]]
        assert original["orchard_id"] == fix["orchard_id"] and original["activity"] == fix["activity"] == "SPRAY" and original["pesticide_id"] == fix["pesticide_id"]
        assert original["performed_on"] != fix["performed_on"] and fix["created_at"] > original["created_at"]
    for l in lines.values():
        assert (l["activity"] == "SPRAY") == (l["pesticide_id"] is not None) and len(l["dose_text"]) <= 120 and l["recorded_by_sub"]
        assert ANCHOR - timedelta(days=365) <= l["performed_on"] < ANCHOR and 0 <= (vn_day(l["created_at"]) - l["performed_on"]).days <= 60
        assert l["cycle_id"] is None or cycles[l["cycle_id"]]["orchard_id"] == l["orchard_id"]


def test_batches_keep_one_market_and_the_mass_balance(plan, reference):
    _, defaults = reference
    tickets = {t["id"]: t for t in rows(plan, "intake_tickets")}
    facilities = {f["id"]: f for f in rows(plan, "packing_facilities")}
    members = defaultdict(list)
    for link in rows(plan, "batch_tickets"):
        members[link["batch_id"]].append(tickets[link["ticket_id"]])
    assert len({l["ticket_id"] for l in rows(plan, "batch_tickets")}) == len(rows(plan, "batch_tickets"))  # a ticket goes into one batch only, ever
    assert {len(v) for v in members.values()} and set(members) == {b["id"] for b in rows(plan, "packing_batches")}
    for b in rows(plan, "packing_batches"):
        group = members[b["id"]]
        assert all(not t["voided"] and t["market_code"] == b["market_code"] for t in group)  # market segregation, no voided ticket
        assert abs(b["kg_in"] - sum(t["weight_kg"] for t in group)) < 0.2 and 0 < b["kg_out"] <= b["kg_in"]
        assert b["shrinkage_pct"] == half_up((b["kg_in"] - b["kg_out"]) / b["kg_in"] * 10000) / 100 and 0 <= b["shrinkage_pct"] <= 100
        assert (b["shrinkage_pct"] > 8.0) == bool(b["shrinkage_reason"]) and len(b["shrinkage_reason"]) <= 200  # the default threshold needs a reason above it
        assert b["box_count"] >= 1 and 0 < len(b["box_spec"]) <= 60 and b["packed_on"] >= max(t["harvested_on"] for t in group) and b["packed_on"] < ANCHOR
        assert (b["facility_id"] is None) == (b["market_code"] == "VN")
        if b["facility_id"]:
            assert b["market_code"] in facilities[b["facility_id"]]["allowed_markets"]
        if b["market_code"] == "US":
            assert "400 Gy" in b["box_spec"]  # the plugin has no irradiation column: the dose is on the box spec
        assert 0 < len(group) and max(t["harvested_on"] for t in group) - min(t["harvested_on"] for t in group) <= timedelta(days=defaults["batches"]["window_days"])
    assert sum(1 for b in rows(plan, "packing_batches") if b["shrinkage_reason"]) >= 5


def test_lots_are_made_only_behind_the_puc_and_phc_gate_and_numbered_by_the_day_counter(plan):
    batches = {b["id"]: b for b in rows(plan, "packing_batches")}
    tickets = {t["id"]: t for t in rows(plan, "intake_tickets")}
    orchards = {o["id"]: o for o in rows(plan, "orchards")}
    pucs = {p["id"]: p for p in rows(plan, "growing_area_codes")}
    facilities = {f["id"]: f for f in rows(plan, "packing_facilities")}
    members = defaultdict(list)
    for link in rows(plan, "batch_tickets"):
        members[link["batch_id"]].append(tickets[link["ticket_id"]])
    lots = rows(plan, "export_lots")
    assert len(lots) > 100 and len({l["batch_id"] for l in lots}) == len(lots)  # one lot per batch
    assert {l["batch_id"] for l in lots} == {b["id"] for b in batches.values() if b["market_code"] != "VN"}
    per_day = defaultdict(list)
    for lot in lots:
        batch = batches[lot["batch_id"]]
        day = vn_day(lot["created_at"])
        assert lot["market_code"] == batch["market_code"] and batch["packed_on"] <= day <= batch["packed_on"] + timedelta(days=1) and day < ANCHOR
        facility = facilities[batch["facility_id"]]
        assert batch["market_code"] in facility["allowed_markets"] and day <= facility["valid_to"] and lot["phc_code_snapshot"] == facility["code"]
        codes = set()
        for orchard_id in {t["orchard_id"] for t in members[batch["id"]]}:
            puc = pucs[orchards[orchard_id]["puc_id"]]  # an orchard without a code could never be in an export lot
            assert batch["market_code"] in puc["allowed_markets"] and puc["valid_from"] <= day <= puc["valid_to"]
            codes.add(puc["code"])
        assert lot["puc_codes_snapshot"] == sorted(codes)
        assert lot["cold_room_code"] in ("", *dragon_fruit.COLD_ROOM_CODES) and lot["lot_code"].startswith(f"DF-BT-{day:%Y%m%d}-")
        per_day[day].append(int(lot["lot_code"].rsplit("-", 1)[1]))
    for day, numbers in per_day.items():  # numbered from 501 on their day, clear of the plugin's own counter (the plan never writes it)
        assert sorted(numbers) == list(range(501, 501 + len(numbers)))


def test_cold_room_sensors_are_hourly_for_21_days_and_leave_the_range_only_on_hot_afternoons(plan, reference, weather):
    _, defaults = reference
    t = defaults["telemetry"]
    assets = plan.rows["telemetry.assets"]
    assert {a["asset_code"] for a in assets} == set(dragon_fruit.COLD_ROOM_CODES) and all(a["asset_kind"] == "cold_room" and a["owner_app"] == "dragon-fruit" for a in assets)
    first, end = datetime(2026, 12, 1, tzinfo=VN_TZ) - timedelta(days=21), datetime(2026, 12, 1, tzinfo=VN_TZ)
    series = defaultdict(list)
    for r in plan.rows["telemetry.asset_readings"]:
        assert r["htx_code"] == "BT" and r["asset_kind"] == "cold_room" and r["sensor"] in ("temperature", "humidity") and first <= r["ts"] < end and r["ts"].minute == 0
        series[(r["asset_code"], r["sensor"])].append(r)
    assert set(series) == {(c, s) for c in dragon_fruit.COLD_ROOM_CODES for s in ("temperature", "humidity")}
    assert all(len(items) == 21 * 24 == len({r["ts"] for r in items}) for items in series.values())
    out = []
    for (room, sensor), items in series.items():
        for r in items:
            if sensor == "humidity":
                assert 0 <= r["value"] <= 100
            elif not 5.0 <= r["value"] <= 8.0:
                out.append((room, r))
    assert out, "the hot afternoons of 18-24 November should push KL-02 over 8 C"
    for room, r in out:
        assert room == t["hot_room"] and weather.get(r["ts"].date()).t_max_c >= t["hot_tmax_c"] and t["hot_hours"][0] <= r["ts"].hour <= t["hot_hours"][1] and r["value"] > 8.0
    assert max(r["value"] for r in series[("KL-03", "temperature")]) <= 8.0 and min(r["value"] for r in series[("KL-03", "temperature")]) >= 5.0


def test_dates_stay_inside_the_history(plan):
    start, end = ANCHOR - timedelta(days=365), ANCHOR - timedelta(days=1)
    for table, column in (("intake_tickets", "harvested_on"), ("cultivation_logs", "performed_on"), ("packing_batches", "packed_on")):
        assert all(start <= row[column] <= end for row in rows(plan, table)), table
    for table in ("intake_tickets", "cultivation_logs", "packing_batches", "export_lots", "lighting_logs"):
        assert all(row["created_at"].tzinfo is not None and row["created_at"] < datetime(2026, 12, 1, tzinfo=VN_TZ) for row in rows(plan, table)), table


def test_every_ticket_older_than_three_days_is_packed_into_a_batch_of_its_own_market(plan):
    packed = {l["ticket_id"] for l in rows(plan, "batch_tickets")}
    cutoff = ANCHOR - timedelta(days=4)
    old = [t for t in rows(plan, "intake_tickets") if not t["voided"] and t["harvested_on"] <= cutoff]
    assert old and all(t["id"] in packed for t in old)
    assert any(t["market_code"] == "VN" for t in old)
    assert not any(t["voided"] and t["id"] in packed for t in rows(plan, "intake_tickets"))
    recent = [t for t in rows(plan, "intake_tickets") if t["harvested_on"] > cutoff]
    assert all(ANCHOR - t["harvested_on"] <= timedelta(days=3) for t in recent)
    assert {b["market_code"] for b in rows(plan, "packing_batches")} == {"VN", *EXPORT}
    assert not [t for t in rows(plan, "intake_tickets") if not t["voided"] and t["id"] not in packed and t["harvested_on"] <= cutoff]


def test_cold_room_readings_reach_the_current_hour_only_when_the_anchor_is_today(reference, plan):
    ref, defaults = reference
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(common, "vn_now", lambda: datetime(2026, 12, 1, 14, 35, tzinfo=VN_TZ))
        live = dragon_fruit.build("BT", Rng("BT", SEED), ANCHOR, ref, defaults)
    midnight = datetime(2026, 12, 1, tzinfo=VN_TZ)
    old, new = plan.rows["telemetry.asset_readings"], live.rows["telemetry.asset_readings"]
    assert max(r["ts"] for r in old) < midnight and max(r["ts"] for r in new) == datetime(2026, 12, 1, 14, tzinfo=VN_TZ)
    assert len([r for r in new if r["ts"] >= midnight]) == 2 * 2 * 15
    assert [r for r in new if r["ts"] < midnight] == old
