# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The shrimp generator (no database): determinism, the reset keys and the rules of the shrimp-farm plugin, checked on the in-memory Plan."""
import json
import re
from collections import defaultdict
from datetime import date, datetime, timedelta

import pytest

from dxos_cli import demo_data
from dxos_cli.demo_data import common, shrimp
from dxos_cli.demo_data.common import GeneratorError, Ref, Rng, VN_TZ

ANCHOR = date(2026, 12, 1)
SEED = 2026
S = "app_shrimp_farm"
SEED_DEMO_PONDS = {"A1", "A2", "B1"}  # seed-demo of the plugin (main.go demoPonds)
SEED_DEMO_CODES = {"canals": {"K1", "K2"}, "hatcheries": {"BL01", "CM02"}, "drugs": {"MAU-A", "MAU-B"}}


@pytest.fixture(scope="module")
def reference():
    ref, defaults, _ = common.load_reference("shrimp")
    return ref, defaults


@pytest.fixture(scope="module")
def plan(reference):
    ref, defaults = reference
    with pytest.MonkeyPatch.context() as mp:  # a fixed anchor in the past: the clock must not matter
        mp.setattr(common, "vn_now", lambda: datetime(2026, 12, 5, 9, 0, tzinfo=VN_TZ))
        return shrimp.build("ST", Rng("ST", SEED), ANCHOR, ref, defaults)


@pytest.fixture(scope="module")
def weather():
    return common.WeatherSeries.load(common.REFERENCE_ROOT / "shrimp" / "weather.csv")


def rows(plan, table):
    return plan.rows[f"{S}.{table}"]


def vn_day(moment):
    return moment.astimezone(VN_TZ).date()


def effective_feedings(plan):
    """Feeding lines that no other line corrects."""
    lines = rows(plan, "feedings")
    corrected = {line["corrects_id"] for line in lines if line["corrects_id"]}
    return [line for line in lines if line["id"] not in corrected]


def crops(plan):
    """One entry per stocking: the seed batch with the harvest lot that ended it (None while the crop is growing)."""
    harvests = defaultdict(list)
    for harvest in rows(plan, "harvests"):
        harvests[harvest["pond_code"]].append(harvest)
    out = []
    for batch in rows(plan, "seed_batches"):
        later = sorted((h for h in harvests[batch["pond_code"]] if h["harvested_on"] > batch["stocked_on"]), key=lambda h: h["harvested_on"])
        out.append({"batch": batch, "harvest": later[0] if later else None})
    return out


def test_defaults_file_documents_every_value():
    raw = json.loads((common.REFERENCE_ROOT / "shrimp" / "defaults.json").read_text(encoding="utf-8"))
    for name, entry in raw["values"].items():
        assert set(entry) == {"value", "why", "confidence"}, name
        assert entry["why"] and entry["confidence"] in ("low", "medium", "high"), name
    assert raw["values"]["household_count"]["value"] == {"ST": 24}
    assert raw["values"]["stocking_window"]["confidence"] == "high"


def test_same_seed_and_anchor_give_identical_plans_and_another_seed_differs(reference, plan):
    ref, defaults = reference
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(common, "vn_now", lambda: datetime(2026, 12, 9, 22, 0, tzinfo=VN_TZ))
        assert shrimp.build("ST", Rng("ST", SEED), ANCHOR, ref, defaults).rows == plan.rows
    other = shrimp.build("ST", Rng("ST", SEED + 1), ANCHOR, ref, defaults)
    assert [r["name"] for r in other.rows["core.households"]] != [r["name"] for r in plan.rows["core.households"]]


def test_other_htx_is_refused_and_the_sector_is_registered(reference):
    with pytest.raises(GeneratorError):
        shrimp.build("TC", Rng("TC", 1), ANCHOR, *reference)
    assert demo_data.SECTORS["shrimp"] is shrimp
    assert demo_data.HTX_SECTOR["ST"] == "shrimp" and shrimp.PLUGIN == "shrimp-farm" and shrimp.SECTOR == "shrimp"


def test_tables_are_declared_parents_first_and_have_a_reset_rule():
    names = [spec.name for spec in shrimp.TABLES]
    assert len(names) == len(set(names))
    for spec in shrimp.TABLES:
        for column, target in spec.refs.items():
            assert column in spec.columns and names.index(target) <= names.index(spec.name), (spec.name, column)  # a correcting line is inserted after its original
        assert spec.reset_where or spec.keep_on_reset or spec.reset_col in spec.columns, spec.name
    assert "pending_events" not in " ".join(names)


def test_reset_finds_every_generated_row_and_nothing_points_across(plan):
    plan.validate()
    marker = common.marker_prefix("ST")
    specs = {spec.name: spec for spec in plan.tables}
    for spec in plan.tables:
        for row in plan.rows[spec.name]:
            assert "rd_BT_" not in json.dumps(row, default=str) and "rd_TC_" not in json.dumps(row, default=str)
    for row in plan.rows["core.households"]:
        assert row["id"].startswith("rd_ST_households_") and row["htx_profile_id"] == Ref("core.htx_profiles", (("htx_code", "ST"),))
    for row in rows(plan, "ponds"):
        assert row["household_id"].startswith("rd_ST_") and row["htx_code"] == "ST"
    for table in ("crop_plans", "quarantine_certs", "seed_batches", "feedings", "pond_events", "disease_incidents", "water_advisories",
                  "harvest_schedules", "lot_rfqs", "buyer_quotes", "weigh_tickets", "harvests"):
        assert specs[f"{S}.{table}"].reset_where == common.marker_where("ST")
        assert all(row["id"].startswith(marker) and row["htx_code"] == "ST" for row in rows(plan, table)), table
    assert specs[f"{S}.lot_rfq_items"].reset_where == common.marker_where("ST", "rfq_id")
    assert all(row["rfq_id"].startswith(marker) for row in rows(plan, "lot_rfq_items"))
    # catalogue rows (canals, hatcheries, drugs) and registered ponds may be edited or owned by someone else too: added if absent, never deleted
    for table in ("canal_routes", "hatcheries", "aquaculture_drugs"):
        assert specs[f"{S}.{table}"].conflict_skip and specs[f"{S}.{table}"].keep_on_reset and not specs[f"{S}.{table}"].reset_where
    assert specs["telemetry.assets"].keep_on_reset and specs["telemetry.assets"].conflict_skip
    # a reset never deletes by a code list: readings go by the marker ingestion time of the generator
    reading = specs["telemetry.asset_readings"]
    assert "ingested_at = timestamptz '2000-01-01 00:00:00+00'" in reading.reset_where and "'pond'" in reading.reset_where and "IN (" not in reading.reset_where
    assert {r["ingested_at"] for r in plan.rows["telemetry.asset_readings"]} == {common.MARKER_TIME}
    assert specs[f"{S}.ponds"].reset_col == "household_id"


def test_codes_are_natural_unique_and_clear_of_the_seed_demo(plan):
    ponds = [p["code"] for p in rows(plan, "ponds")]
    assert len(ponds) == len(set(ponds)) and all(re.fullmatch(r"[C-H]\d{2}", code) for code in ponds)
    assert not set(ponds) & SEED_DEMO_PONDS and not {r["code"] for r in rows(plan, "canal_routes")} & SEED_DEMO_CODES["canals"]
    assert not {r["code"] for r in rows(plan, "hatcheries")} & SEED_DEMO_CODES["hatcheries"]
    assert not {r["code"] for r in rows(plan, "aquaculture_drugs")} & SEED_DEMO_CODES["drugs"]
    lots = [h["lot_code"] for h in rows(plan, "harvests")]
    assert len(lots) == len(set(lots)) and all(re.fullmatch(r"ST-\d{8}-5\d{2}", code) for code in lots)
    assert not any(code.endswith("-1") for code in lots)  # number 1 of a day belongs to seed-demo's lots, 2 and up to a person's
    by_day = defaultdict(list)
    for h in rows(plan, "harvests"):
        by_day[h["harvested_on"]].append(int(h["lot_code"].rsplit("-", 1)[1]))
        assert h["lot_code"].startswith(f"ST-{h['harvested_on']:%Y%m%d}-")
    assert all(sorted(numbers) == list(range(501, 501 + len(numbers))) for numbers in by_day.values())
    certs = [c["cert_no"] for c in rows(plan, "quarantine_certs")]
    assert len(certs) == len(set(certs)) and all(re.fullmatch(r"[\w ./-]{1,60}", c) for c in certs)
    assert all(re.fullmatch(r"[0-9a-f]{32}", t["buyer_token"]) for t in rows(plan, "weigh_tickets"))
    assert len({t["buyer_token"] for t in rows(plan, "weigh_tickets")}) == len(rows(plan, "weigh_tickets"))


def test_households_ponds_and_people(plan):
    people = plan.rows["core.households"]
    assert len(people) == 24 and len({p["phone"] for p in people}) == 24
    assert all(p["phone"].startswith("090030") and len(p["phone"]) == 10 for p in people)
    family = set(common.FAMILY_NAMES_SOUTH) | set(common.KHMER_FAMILY_NAMES)
    middles = set(common.MIDDLE_NAMES_MALE) | set(common.MIDDLE_NAMES_FEMALE)
    givens = set(common.GIVEN_NAMES_MALE) | set(common.GIVEN_NAMES_FEMALE)
    for person in people:
        a, b, c = person["name"].split(" ", 2)
        assert a in family and b in middles and c in givens
        assert person["address"].endswith("xã Long Phú, TP Cần Thơ")
    assert any(p["name"].split(" ")[0] in common.KHMER_FAMILY_NAMES for p in people)
    per_household = defaultdict(list)
    for pond in rows(plan, "ponds"):
        per_household[pond["household_id"]].append(pond)
        assert 3000 <= pond["area_m2"] <= 4700 and pond["farming_mode"] == "THAM_CANH" and pond["active"]
        assert pond["canal_route_code"] in shrimp.CANAL_CODES and pond["household_user_id"] is None
    assert set(per_household) == {p["id"] for p in people}
    assert all(2 <= len(v) <= 4 for v in per_household.values()) and {len(v) for v in per_household.values()} >= {2, 3}
    for household_ponds in per_household.values():
        assert len({p["canal_route_code"] for p in household_ponds}) == 1


def test_a_crop_starts_inside_the_stocking_window_lasts_at_most_90_days_and_ponds_do_not_overlap(plan):
    by_pond = defaultdict(list)
    for crop in crops(plan):
        by_pond[crop["batch"]["pond_code"]].append(crop)
        stocked = crop["batch"]["stocked_on"]
        assert date(2026, 1, 10) <= stocked <= date(2026, 9, 30)
        assert stocked <= ANCHOR - timedelta(days=1)
        if crop["harvest"]:
            days = (crop["harvest"]["harvested_on"] - stocked).days
            assert 20 <= days <= 90, (crop["batch"]["pond_code"], days)
        else:
            assert (ANCHOR - stocked).days <= 90
    assert {len(v) for v in by_pond.values()} <= {1, 2, 3} and sum(len(v) for v in by_pond.values()) >= 150
    assert sum(1 for v in by_pond.values() if len(v) >= 2) > len(by_pond) / 2
    for pond, items in by_pond.items():
        items.sort(key=lambda c: c["batch"]["stocked_on"])
        for first, second in zip(items, items[1:]):
            assert first["harvest"] is not None
            assert (second["batch"]["stocked_on"] - first["harvest"]["harvested_on"]).days >= 15, pond
    running = [c for c in crops(plan) if c["harvest"] is None]
    assert len(running) >= 15 and all(c["batch"]["survival_pct"] is None for c in running)


def test_stocking_plans_never_overlap_on_one_canal_and_every_batch_follows_its_plan(plan):
    canal_of = {p["code"]: p["canal_route_code"] for p in rows(plan, "ponds")}
    planned = defaultdict(list)
    plans = {p["id"]: p for p in rows(plan, "crop_plans")}
    for p in plans.values():
        assert p["intake_from"] <= p["intake_to"] <= p["stock_on"] + timedelta(days=0) or p["intake_to"] <= p["stock_on"]
        assert p["intake_from"] <= p["stock_on"] and (p["intake_to"] - p["intake_from"]).days + 1 <= 30
        assert 0 < p["seed_quantity"] <= 100_000_000 and p["status"] in ("PLANNED", "CANCELLED")
        assert re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,19}", p["season_code"]) and len(p["note"]) <= 200
        assert p["created_at"].astimezone(VN_TZ).date() <= p["intake_from"]
        if p["status"] == "PLANNED":
            planned[canal_of[p["pond_code"]]].append(p)
    for canal, items in planned.items():
        items.sort(key=lambda p: p["intake_from"])
        for first, second in zip(items, items[1:]):
            assert first["intake_to"] < second["intake_from"], canal
    used = {b["plan_id"] for b in rows(plan, "seed_batches")}
    assert used == {p["id"] for p in plans.values() if p["status"] == "PLANNED"}
    assert any(p["status"] == "CANCELLED" for p in plans.values())
    for batch in rows(plan, "seed_batches"):
        chosen = plans[batch["plan_id"]]
        assert chosen["pond_code"] == batch["pond_code"] and chosen["stock_on"] == batch["stocked_on"] and chosen["seed_quantity"] == batch["post_count"]


def test_seed_batches_use_an_approved_hatchery_and_a_certificate_of_that_hatchery(plan):
    approved = {h["code"] for h in rows(plan, "hatcheries") if h["approved"]}
    certs = {c["id"]: c for c in rows(plan, "quarantine_certs")}
    area = {p["code"]: p["area_m2"] for p in rows(plan, "ponds")}
    assert approved == {"ST03", "CT04", "MP05"} and len(rows(plan, "hatcheries")) == 4
    for batch in rows(plan, "seed_batches"):
        cert = certs[batch["cert_id"]]
        assert batch["hatchery_code"] in approved and cert["hatchery_code"] == batch["hatchery_code"]
        assert cert["issued_on"] <= batch["stocked_on"] and (ANCHOR - cert["issued_on"]).days <= 365
        assert 0 <= (vn_day(batch["created_at"]) - batch["stocked_on"]).days <= 60
        assert batch["seed_size"] in ("PL12", "PL13") and 0 < batch["post_count"] <= 100_000_000
        assert 79.9 <= batch["post_count"] / area[batch["pond_code"]] <= 141.5, batch["post_count"] / area[batch["pond_code"]]
        assert batch["survival_pct"] is None or 5 <= batch["survival_pct"] <= 97
    assert len(certs) < len(rows(plan, "seed_batches"))  # one shipment covers several batches
    assert all(len({b["hatchery_code"] for b in rows(plan, "seed_batches") if b["cert_id"] == cid}) == 1 for cid in certs)
    assert {c["file_key"] for c in certs.values()} and len({c["file_key"] for c in certs.values()}) == len(certs)
    assert all(c["file_key"].startswith("apps/shrimp-farm/ST/") for c in certs.values())


def test_feed_follows_the_biomass_and_the_fcr_band(plan, reference):
    _, defaults = reference
    low, high = defaults["fcr"]
    feeds = defaultdict(list)
    for line in effective_feedings(plan):
        feeds[line["pond_code"]].append(line)
    checked = 0
    for crop in crops(plan):
        batch, harvest = crop["batch"], crop["harvest"]
        lines = [l for l in feeds[batch["pond_code"]] if batch["stocked_on"] < l["fed_on"] <= (harvest["harvested_on"] if harvest else ANCHOR)]
        assert lines
        if harvest is None:
            assert max(l["fed_on"] for l in lines) >= ANCHOR - timedelta(days=2)
            continue
        fcr = sum(l["amount_kg"] for l in lines) / harvest["weight_kg"]
        assert low - 0.02 <= fcr <= high + 0.02, (batch["pond_code"], fcr)
        assert max(l["fed_on"] for l in lines) <= harvest["harvested_on"] and len({l["fed_on"] for l in lines}) == len(lines)
        checked += 1
    assert checked >= 100
    for line in rows(plan, "feedings"):
        assert 0 < line["amount_kg"] <= 100000 and line["feed_type"] and len(line["feed_type"]) <= 80 and len(line["note"]) <= 200
        assert vn_day(line["created_at"]) >= line["fed_on"] and vn_day(line["created_at"]) <= ANCHOR - timedelta(days=1)
    by_id = {l["id"]: l for l in rows(plan, "feedings")}
    fixes = [l for l in rows(plan, "feedings") if l["corrects_id"]]
    assert fixes and len({l["corrects_id"] for l in fixes}) == len(fixes)  # a line is corrected once
    for fix in fixes:
        original = by_id[fix["corrects_id"]]
        assert original["pond_code"] == fix["pond_code"] and original["fed_on"] == fix["fed_on"] and original["amount_kg"] != fix["amount_kg"]
        assert (vn_day(fix["created_at"]) - vn_day(original["created_at"])).days == 1


def test_yield_and_size_match_the_reference_and_the_days_of_culture(plan, reference):
    _, defaults = reference
    growth, band = defaults["growth"], defaults["yield_t_per_ha"]
    area = {p["code"]: p["area_m2"] for p in rows(plan, "ponds")}
    sick = {(i["pond_code"], i["reported_on"]) for i in rows(plan, "disease_incidents")}
    normal = 0
    for crop in crops(plan):
        harvest, batch = crop["harvest"], crop["batch"]
        if not harvest:
            continue
        days = (harvest["harvested_on"] - batch["stocked_on"]).days
        expected = 1000 / (growth["abw_g_at_85_days"] * (days / 85) ** growth["exponent"])
        assert 0.7 * expected <= harvest["size_per_kg"] <= 1.4 * expected + 3, (days, harvest["size_per_kg"], expected)
        was_sick = any(p == batch["pond_code"] and batch["stocked_on"] <= d <= harvest["harvested_on"] + timedelta(days=30) for p, d in sick)
        if not was_sick:
            normal += 1
            per_ha = harvest["weight_kg"] / 1000 / (area[batch["pond_code"]] / 10000)
            assert band["min"] * 0.97 <= per_ha <= band["max"] * 1.03, per_ha
            assert 70 <= days <= 90 and 20 <= harvest["size_per_kg"] <= 100
    assert normal >= 100
    sizes = [h["size_per_kg"] for h in rows(plan, "harvests")]
    assert 1 <= min(sizes) and max(sizes) <= 1000


def test_drug_lines_keep_their_withdrawal_and_nothing_is_sold_inside_it(plan):
    drugs = {d["code"]: d for d in rows(plan, "aquaculture_drugs")}
    events = rows(plan, "pond_events")
    assert {e["kind"] for e in events} >= {"DRUG", "LIME", "PROBIOTIC", "WATER_IN", "WATER_OUT", "OTHER"}
    by_pond = defaultdict(list)
    for e in events:
        assert (e["kind"] == "DRUG") == (e["drug_code"] is not None) and (e["kind"] == "DRUG") == (e["withdrawal_days"] is not None)
        assert e["corrects_id"] is None and len(e["dose"]) <= 80 and len(e["note"]) <= 300
        assert 0 <= (vn_day(e["created_at"]) - e["event_on"]).days <= 7
        assert e["on_behalf"] in (True, False) and (e["recorded_by_name"] != "")
        if e["kind"] == "DRUG":
            assert drugs[e["drug_code"]]["approved"] and e["withdrawal_days"] == drugs[e["drug_code"]]["withdrawal_days"]
            by_pond[e["pond_code"]].append(e)
    assert by_pond
    windows = {pond: [(e["event_on"], e["event_on"] + timedelta(days=e["withdrawal_days"])) for e in items] for pond, items in by_pond.items()}

    def inside(pond, day):
        return any(a <= day <= b for a, b in windows.get(pond, ()))

    for s in rows(plan, "harvest_schedules"):
        assert not inside(s["pond_code"], s["planned_on"]), s
    for h in rows(plan, "harvests"):
        assert not inside(h["pond_code"], h["harvested_on"]), h
    for t in rows(plan, "weigh_tickets"):
        assert not inside(t["pond_code"], vn_day(t["created_at"])), t
    for pond in rows(plan, "ponds"):
        mine = by_pond.get(pond["code"], [])
        assert pond["withdrawal_until"] == (max(e["event_on"] + timedelta(days=e["withdrawal_days"]) for e in mine) if mine else None)


def test_disease_reports_lock_the_pond_and_canal_advisories_block_the_intake(plan):
    incidents = rows(plan, "disease_incidents")
    assert 8 <= len(incidents) <= 40 and any(i["status"] == "OPEN" for i in incidents) and any(i["status"] == "CLOSED" for i in incidents)
    for i in incidents:
        assert i["symptoms"] and len(i["symptoms"]) <= 500 and len(i["suspected"]) <= 120 and len(i["photo_keys"]) <= 3
        assert (i["status"] == "OPEN") == (i["closed_on"] is None) == (i["closed_by_name"] == "")
        assert i["closed_on"] is None or i["closed_on"] > i["reported_on"]
    locked = {i["pond_code"] for i in incidents if i["status"] == "OPEN"}
    for pond in rows(plan, "ponds"):
        assert pond["disease_lock"] == (pond["code"] in locked)
    canal_of = {p["code"]: p["canal_route_code"] for p in rows(plan, "ponds")}
    for e in rows(plan, "pond_events"):
        if e["kind"] == "WATER_OUT":
            for i in incidents:  # the biosecurity gate: no water out of a pond with an open report
                if i["pond_code"] == e["pond_code"]:
                    assert not (i["reported_on"] <= e["event_on"] and (i["closed_on"] is None or e["event_on"] < i["closed_on"])), (e, i)
    advisories = defaultdict(list)
    for a in rows(plan, "water_advisories"):
        assert a["intake_status"] in ("OPEN", "ADVISORY", "BLOCKED_DISEASE") and 0 < len(a["message"]) <= 300 and len(a["source"]) <= 120
        advisories[a["canal_code"]].append(a)
    assert {a["intake_status"] for items in advisories.values() for a in items} == {"ADVISORY", "OPEN", "BLOCKED_DISEASE"}
    for canal in rows(plan, "canal_routes"):
        items = sorted(advisories[canal["code"]], key=lambda a: a["issued_on"])
        assert canal["water_intake_status"] == (items[-1]["intake_status"] if items else "OPEN")
        for current, following in zip(items, items[1:] + [None]):
            if current["intake_status"] != "BLOCKED_DISEASE":
                continue
            until = following["issued_on"] if following else ANCHOR
            for e in rows(plan, "pond_events"):
                if e["kind"] == "WATER_IN" and canal_of[e["pond_code"]] == canal["code"]:
                    assert not (current["issued_on"] <= e["event_on"] < until), (canal["code"], e)


def test_joint_lots_weigh_tickets_and_harvest_lots_add_up(plan, reference):
    _, defaults = reference
    rfqs = {r["id"]: r for r in rows(plan, "lot_rfqs")}
    quotes = defaultdict(list)
    for q in rows(plan, "buyer_quotes"):
        quotes[q["rfq_id"]].append(q)
    items = defaultdict(list)
    schedules = {s["id"]: s for s in rows(plan, "harvest_schedules")}
    for item in rows(plan, "lot_rfq_items"):
        items[item["rfq_id"]].append(schedules[item["schedule_id"]])
    assert {i["schedule_id"] for i in rows(plan, "lot_rfq_items")} and len({i["schedule_id"] for i in rows(plan, "lot_rfq_items")}) == len(rows(plan, "lot_rfq_items"))
    tickets = defaultdict(list)
    for t in rows(plan, "weigh_tickets"):
        tickets[t["rfq_id"]].append(t)
    closed = [r for r in rfqs.values() if r["status"] == "CLOSED"]
    assert len(closed) >= 15 and any(r["status"] == "OPEN" for r in rfqs.values())
    lo, hi = defaults["price_index_range"]
    base = {int(k): v for k, v in defaults["price_by_size_2026_12_01"].items()}
    sizes = sorted(base)

    def base_price(size):
        for s0, s1 in zip(sizes, sizes[1:]):
            if s0 <= size <= s1:
                return base[s0] + (base[s1] - base[s0]) * (size - s0) / (s1 - s0)
        return base[sizes[0]] if size < sizes[0] else base[sizes[-1]]

    for rfq_id, rfq in rfqs.items():
        assert 1 <= len(rfq["title"]) <= 80 and 2 <= len(items[rfq_id]) <= 6
        assert {s["planned_on"] for s in items[rfq_id]} == {rfq["harvest_on"]}
        buyers = {q["buyer_name"] for q in quotes[rfq_id]}
        assert len(buyers) == 3
        for q in quotes[rfq_id]:
            assert 0 < q["size_from"] <= q["size_to"] <= 1000 and q["price_vnd_per_kg"] % 1000 == 0
            mid = (q["size_from"] + q["size_to"]) / 2
            assert lo * 0.94 <= q["price_vnd_per_kg"] / base_price(mid) <= hi * 1.06, (q, base_price(mid))
            assert vn_day(q["created_at"]) <= min(rfq["harvest_on"], ANCHOR - timedelta(days=1))
        if rfq["status"] == "OPEN":
            assert rfq["awarded_buyer"] == "" and rfq["closed_on"] is None and not tickets[rfq_id]
            assert {s["status"] for s in items[rfq_id]} == {"OFFERED"}
            continue
        assert rfq["awarded_buyer"] in buyers and rfq["closed_on"] == rfq["harvest_on"] and {s["status"] for s in items[rfq_id]} == {"SOLD"}
        live = [t for t in tickets[rfq_id] if t["status"] == "OPEN"]
        by_pond = defaultdict(list)
        for t in live:
            by_pond[t["pond_code"]].append(t)
            assert t["buyer_name"] == rfq["awarded_buyer"] and t["buyer_token"]
            assert t["member_confirmed_at"] and t["buyer_confirmed_at"] and t["member_confirmed_by"]  # the Dual-Confirm Gate before closing
            assert 0 <= t["ice_pct_x10"] <= 300 and 0 < t["net_g"] <= t["gross_g"] and t["net_g"] == shrimp.net_grams(t["gross_g"], t["ice_pct_x10"])
            assert t["amount_vnd"] == shrimp.amount_vnd(t["net_g"], t["price_vnd_per_kg"]) > 0 and 1 <= t["size_per_kg"] <= 1000
            price = [q["price_vnd_per_kg"] for q in quotes[rfq_id] if q["buyer_name"] == t["buyer_name"] and q["size_from"] <= t["size_per_kg"] <= q["size_to"]]
            assert price == [t["price_vnd_per_kg"]]
            assert vn_day(t["created_at"]) == rfq["harvest_on"]
        for t in tickets[rfq_id]:
            if t["status"] == "VOID":
                assert t["member_confirmed_at"] is None or t["buyer_confirmed_at"] is None
        assert set(by_pond) == {s["pond_code"] for s in items[rfq_id]}
        lots = {h["pond_code"]: h for h in rows(plan, "harvests") if h["rfq_id"] == rfq_id}
        assert set(lots) == set(by_pond)
        for pond, group in by_pond.items():
            net = sum(t["net_g"] for t in group)
            assert lots[pond]["weight_kg"] == net / 1000 and lots[pond]["harvested_on"] == rfq["harvest_on"]
            assert lots[pond]["size_per_kg"] == (sum(t["net_g"] * t["size_per_kg"] for t in group) + net // 2) // net
    direct = [h for h in rows(plan, "harvests") if h["rfq_id"] is None]
    assert direct and all(h["weight_kg"] > 0 for h in direct)
    assert {s["status"] for s in schedules.values()} >= {"SOLD", "CANCELLED"}
    for s in schedules.values():
        assert 0 < s["expected_g"] and 0 < s["expected_size"] <= 1000
        assert vn_day(s["created_at"]) <= ANCHOR - timedelta(days=1) and vn_day(s["created_at"]) <= s["planned_on"]


def test_sensor_readings_are_hourly_for_21_days_normal_except_justified_episodes(plan, reference, weather):
    _, defaults = reference
    t = defaults["telemetry"]
    assets = plan.rows["telemetry.assets"]
    assert {a["asset_code"] for a in assets} == {p["code"] for p in rows(plan, "ponds")} and all(a["owner_app"] == "shrimp-farm" for a in assets)
    assert all(a["tenant_code"] == "ST" and a["asset_kind"] == "pond" and a["attributes"]["area_m2"] > 0 for a in assets)
    readings = plan.rows["telemetry.asset_readings"]
    first = datetime(2026, 12, 1, tzinfo=VN_TZ) - timedelta(days=21)
    series = defaultdict(list)
    for r in readings:
        assert r["htx_code"] == "ST" and r["asset_kind"] == "pond" and r["sensor"] in shrimp.SENSORS
        assert first <= r["ts"] < datetime(2026, 12, 1, tzinfo=VN_TZ) and r["ts"].minute == 0 and r["ts"].second == 0
        series[(r["asset_code"], r["sensor"])].append(r)
    ponds = {k[0] for k in series}
    assert len(ponds) >= 15
    for pond in ponds:  # the four sensors have the same hours
        assert len({tuple(r["ts"] for r in series[(pond, s)]) for s in shrimp.SENSORS}) == 1
        assert len(series[(pond, "ph")]) == len({r["ts"] for r in series[(pond, "ph")]})
    crops_of = defaultdict(list)
    for c in crops(plan):
        crops_of[c["batch"]["pond_code"]].append((c["batch"]["stocked_on"], c["harvest"]["harvested_on"] if c["harvest"] else ANCHOR))
    for (pond, sensor), items in series.items():
        for r in items:
            day = vn_day(r["ts"])
            assert any(a < day <= b for a, b in crops_of[pond]), (pond, day)  # only a pond with a crop in it has sensor readings
    low_do = [r for (p, s), items in series.items() if s == "dissolved_oxygen" for r in items if r["value"] < 4.0]
    assert low_do, "the 20 mm rain of 2026-11-11 should give a few low-oxygen nights"
    for r in low_do:
        day = vn_day(r["ts"])
        assert weather.get(day).precip_mm >= t["alarm_rain_mm"] or weather.get(day - timedelta(days=1)).precip_mm >= t["alarm_rain_mm"], r
    for (pond, sensor), items in series.items():
        for r in items:
            day = vn_day(r["ts"])
            episode = weather.get(day).precip_mm >= t["alarm_rain_mm"] or weather.get(day - timedelta(days=1)).precip_mm >= t["alarm_rain_mm"]
            if sensor == "dissolved_oxygen":
                assert 2.0 <= r["value"] <= 9.0 and (episode or r["value"] >= 4.0), r
            elif sensor == "ph":
                assert 6.9 <= r["value"] <= 8.8 and (episode or 7.5 <= r["value"] <= 8.5), r
            elif sensor == "salinity":
                assert 5 <= r["value"] <= 35, r
            else:
                assert 18 <= r["value"] <= 36, r
    # a diurnal shape: the afternoon is richer in oxygen than the pre-dawn
    afternoon = [r["value"] for (p, s), items in series.items() if s == "dissolved_oxygen" for r in items if r["ts"].hour == 16]
    dawn = [r["value"] for (p, s), items in series.items() if s == "dissolved_oxygen" for r in items if r["ts"].hour == 4]
    assert sum(afternoon) / len(afternoon) > sum(dawn) / len(dawn) + 1.0


def test_timestamps_and_dates_stay_inside_the_history(plan):
    start, end = ANCHOR - timedelta(days=365), ANCHOR - timedelta(days=1)
    for table, column in (("feedings", "fed_on"), ("pond_events", "event_on"), ("disease_incidents", "reported_on"), ("water_advisories", "issued_on"),
                          ("harvests", "harvested_on"), ("seed_batches", "stocked_on")):
        assert all(start <= row[column] <= end for row in rows(plan, table)), table
    for table in ("feedings", "pond_events", "harvests", "weigh_tickets", "buyer_quotes"):
        assert all(row["created_at"].tzinfo is not None and row["created_at"] < datetime(2026, 12, 1, tzinfo=VN_TZ) for row in rows(plan, table)), table


def test_the_writer_statements_name_real_columns_and_types():
    from dxos_cli.demo_data.common import insert_statement

    for spec in shrimp.TABLES:
        assert len(set(spec.columns)) == len(spec.columns)
        for column in spec.casts:
            assert column in spec.columns, (spec.name, column)
        insert_statement(spec)  # builds without a database


def test_readings_reach_the_current_hour_only_when_the_anchor_is_today(reference, plan):
    ref, defaults = reference
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(common, "vn_now", lambda: datetime(2026, 12, 1, 14, 35, tzinfo=VN_TZ))
        live = shrimp.build("ST", Rng("ST", SEED), ANCHOR, ref, defaults)
    old = plan.rows["telemetry.asset_readings"]
    new = live.rows["telemetry.asset_readings"]
    midnight = datetime(2026, 12, 1, tzinfo=VN_TZ)
    assert max(r["ts"] for r in new) == datetime(2026, 12, 1, 14, tzinfo=VN_TZ) and max(r["ts"] for r in old) < midnight
    today = [r for r in new if r["ts"] >= midnight]
    assert today and {r["ts"].hour for r in today} == set(range(15))
    growing = {c["batch"]["pond_code"] for c in crops(live) if c["harvest"] is None}
    assert {r["asset_code"] for r in today} == growing
    assert [r for r in new if r["ts"] < midnight] == old  # the history before the anchor is the same
    assert len(today) == len(growing) * 4 * 15
