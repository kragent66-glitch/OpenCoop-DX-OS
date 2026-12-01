# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The tea generator (no database): determinism and every rule of spec section 5 for tea, checked on the in-memory Plan."""
import json
from collections import defaultdict
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

import pytest

from dxos_cli import demo_data
from dxos_cli.demo_data import common, tea
from dxos_cli.demo_data.common import GeneratorError, Ref, Rng

ANCHOR = date(2026, 12, 1)
SEED = 2026
HTX_CODES = ("TC", "LB")


@pytest.fixture(scope="module")
def reference():
    ref, defaults, folder = common.load_reference("tea")
    return ref, defaults


@pytest.fixture(scope="module")
def plans(reference):
    ref, defaults = reference
    return {htx: tea.build(htx, Rng(htx, SEED), ANCHOR, ref, defaults) for htx in HTX_CODES}


def vn_day(moment):
    return (moment + timedelta(hours=7)).date()


def rows(plan, table):
    return plan.rows[f"app_tea.{table}"] if table != "households" else plan.rows["core.households"]


def walk(value):
    if isinstance(value, dict):
        for item in value.values():
            yield from walk(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk(item)
    elif isinstance(value, Ref):
        for _, item in value.where:
            yield from walk(item)
    else:
        yield value


def grade_name(ref):
    return dict(ref.where)["name"]


@pytest.mark.parametrize("htx", HTX_CODES)
def test_defaults_file_documents_every_value(htx):
    raw = json.loads((common.REFERENCE_ROOT / "tea" / "defaults.json").read_text(encoding="utf-8"))
    for name, entry in raw["values"].items():
        assert set(entry) == {"value", "why", "confidence"}, name
        assert entry["why"] and entry["confidence"] in ("low", "medium", "high"), name
    assert raw["values"]["household_count"]["value"][htx] == {"TC": 60, "LB": 45}[htx]


def test_same_seed_and_anchor_give_identical_plans_and_another_seed_differs(reference, plans):
    ref, defaults = reference
    again = tea.build("TC", Rng("TC", SEED), ANCHOR, ref, defaults)
    assert again.rows == plans["TC"].rows
    other = tea.build("TC", Rng("TC", SEED + 1), ANCHOR, ref, defaults)
    assert [r["name"] for r in other.rows["core.households"]] != [r["name"] for r in plans["TC"].rows["core.households"]]


def test_unknown_htx_is_refused(reference):
    with pytest.raises(GeneratorError):
        tea.build("ST", Rng("ST", 1), ANCHOR, *reference)


@pytest.mark.parametrize("htx", HTX_CODES)
def test_every_row_belongs_to_its_htx_and_nothing_points_across(plans, htx):
    plan = plans[htx]
    other = "LB" if htx == "TC" else "TC"
    plan.validate()
    own = Ref("core.htx_profiles", (("htx_code", htx),))
    for spec in plan.tables:
        for row in plan.rows[spec.name]:
            assert row[spec.reset_col] is None or str(row[spec.reset_col]).startswith(common.prefix(htx)) or isinstance(row[spec.reset_col], str)
            if "htx_profile_id" in row:
                assert row["htx_profile_id"] == own
            if "id" in row and spec.name != "app_tea.weather_cache":
                assert row["id"].startswith(common.prefix(htx))
    assert not any(isinstance(v, str) and common.prefix(other) in v for r in plan.rows.values() for row in r for v in walk(row))
    # Reset finds every row: the key column of each table holds the HTX prefix.
    for spec in plan.tables:
        assert all(str(row[spec.reset_col]).startswith(common.prefix(htx)) for row in plan.rows[spec.name]), spec.name


@pytest.mark.parametrize("htx,households", [("TC", 60), ("LB", 45)])
def test_households_parcels_and_people(plans, htx, households):
    plan = plans[htx]
    people = plan.rows["core.households"]
    assert len(people) == households
    assert len({p["phone"] for p in people}) == households
    assert all(p["phone"].startswith(f"0900{common.HTX_INDEX[htx]:02d}") and len(p["phone"]) == 10 for p in people)
    allowed = {"family": set(common.FAMILY_NAMES_NORTH), "male": (set(common.MIDDLE_NAMES_MALE), set(common.GIVEN_NAMES_MALE)),
               "female": (set(common.MIDDLE_NAMES_FEMALE), set(common.GIVEN_NAMES_FEMALE))}
    for person in people:
        family, middle, given = person["name"].split(" ", 2)
        assert family in allowed["family"]
        assert (middle in allowed["male"][0] and given in allowed["male"][1]) or (middle in allowed["female"][0] and given in allowed["female"][1])
    per_household = defaultdict(list)
    for parcel in rows(plan, "parcels"):
        per_household[parcel["household_id"]].append(parcel)
        assert 0.2 <= parcel["area_ha"] <= 1.2 and parcel["parcel_code"].startswith(f"{htx}-T")
    assert set(per_household) == {p["id"] for p in people}
    assert all(1 <= len(parcels) <= 3 for parcels in per_household.values())
    assert any(len(parcels) == 3 for parcels in per_household.values()) and any(len(parcels) == 1 for parcels in per_household.values())
    assert {p["crop_type"] for p in rows(plan, "parcels")} <= {f"Chè {v}" for v in ("Trung du", "LDP1", "TRI777", "Kim Tuyên", "Phúc Thọ", "Long Vân", "VN20")}


@pytest.mark.parametrize("htx", HTX_CODES)
def test_daily_prices_cover_every_day_for_every_grade_within_the_reference_band(plans, reference, htx):
    _, defaults = reference
    prices = rows(plans[htx], "daily_leaf_prices")
    by_grade = defaultdict(dict)
    for price in prices:
        by_grade[grade_name(price["grade_id"])][price["price_date"]] = price["price_vnd_per_kg"]
    assert set(by_grade) == set(tea.GRADES)
    wanted = {ANCHOR - timedelta(days=n) for n in range(1, 366)}  # the anchor day itself belongs to the live system
    margin, band = defaults["price_margin_pct"], defaults["fresh_price_band_vnd"]
    for name, series in by_grade.items():
        assert set(series) == wanted
        ratio = defaults["grade_price_ratio"][name]
        assert all(band[0] * ratio * (1 - margin) - 500 <= v <= band[1] * ratio * (1 + margin) + 500 for v in series.values())
    spring = [v for d, v in by_grade[tea.GRADES[0]].items() if d.month == 3]
    summer = [v for d, v in by_grade[tea.GRADES[0]].items() if d.month == 7]
    assert sum(spring) / len(spring) > sum(summer) / len(summer)


@pytest.mark.parametrize("htx", HTX_CODES)
def test_tickets_take_the_daily_price_and_the_ticket_math(plans, htx):
    plan = plans[htx]
    prices = {(grade_name(p["grade_id"]), p["price_date"]): p["price_vnd_per_kg"] for p in rows(plan, "daily_leaf_prices")}
    tickets = rows(plan, "fresh_leaf_tickets")
    assert len(tickets) > 1500
    assert len({t["ticket_no"] for t in tickets}) == len(tickets)
    for t in tickets:
        day = vn_day(t["weighed_at"])
        assert t["price_vnd_per_kg"] == prices[(grade_name(t["grade_id"]), day)]
        assert ANCHOR - timedelta(days=365) <= day < ANCHOR
        net = (t["gross_kg"] * (100 - t["deduction_pct"]) / 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
        assert t["net_kg"] == net and Decimal(0) < t["gross_kg"] <= 5000 and Decimal(0) <= t["deduction_pct"] <= 30
        assert t["amount_vnd"] == int((net * t["price_vnd_per_kg"]).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        assert t["ticket_no"] == f"{htx}-PC-{day:%Y%m%d}-{t['ticket_no'][-3:]}"


@pytest.mark.parametrize("htx", HTX_CODES)
def test_tickets_only_inside_flush_cycles_and_months(plans, htx):
    plan = plans[htx]
    cycles = {c["id"]: c for c in rows(plan, "parcel_crop_cycles")}
    assert len({c["season"] for c in cycles.values()}) >= 8
    for t in rows(plan, "fresh_leaf_tickets"):
        day = vn_day(t["weighed_at"])
        cycle = cycles[t["cycle_id"]]
        assert cycle["parcel_id"] == t["parcel_id"]
        assert vn_day(cycle["sowed_at"]) <= day and (cycle["harvested_at"] is None or day <= vn_day(cycle["harvested_at"]))
        assert 3 <= day.month <= 10  # the flush calendar: first about 1 March, last about 20 October


@pytest.mark.parametrize("htx", HTX_CODES)
def test_no_ticket_from_a_parcel_inside_the_phi_of_a_spray_on_it(plans, htx):
    plan = plans[htx]
    entries = {e["id"]: e for e in rows(plan, "journal_entries")}
    sprays = defaultdict(list)
    for activity in rows(plan, "journal_activities"):
        if activity["withdrawal_days"]:
            entry = entries[activity["journal_entry_id"]]
            assert entry["activity_type"] == "SPRAYING"
            spray_day = vn_day(entry["entry_date"])
            assert vn_day(activity["safe_harvest_date"]) == spray_day + timedelta(days=activity["withdrawal_days"])
            sprays[entry["parcel_id"]].append((spray_day, activity["withdrawal_days"]))
    assert sum(len(v) for v in sprays.values()) > 100  # the check is not vacuous
    close_calls = 0
    for t in rows(plan, "fresh_leaf_tickets"):
        day = vn_day(t["weighed_at"])
        for spray_day, phi in sprays.get(t["parcel_id"], ()):
            assert not (spray_day <= day < spray_day + timedelta(days=phi)), (t["ticket_no"], spray_day, phi)
            close_calls += 0 <= (day - spray_day).days - phi <= 3
    assert close_calls > 0  # sprays are planned right up to the PHI, not far from it
    labels = {r["pesticide_product_id"] for r in rows(plan, "htx_pesticide_labels")}
    assert {a["pesticide_product_id"] for a in rows(plan, "journal_activities") if a["pesticide_product_id"]} <= labels
    assert all(r["label_phi_days"] in (7, 14) for r in rows(plan, "htx_pesticide_labels"))


@pytest.mark.parametrize("htx", HTX_CODES)
def test_journal_rows_match_the_tickets_and_fertilising_uses_the_inputs(plans, htx):
    plan = plans[htx]
    entries = rows(plan, "journal_entries")
    harvests = [e for e in entries if e["activity_type"] == "HARVEST"]
    assert len(harvests) == len(rows(plan, "fresh_leaf_tickets"))
    types = {e["activity_type"] for e in entries}
    assert types == {"HARVEST", "SPRAYING", "FERTILIZING"}
    assert {e["status"] for e in entries} <= {"APPROVED", "PENDING_APPROVAL"}
    names = {a["product_name"] for a in rows(plan, "journal_activities") if a["product_name"]}
    items = {i["name"] for i in rows(plan, "input_items")}
    assert names <= items and {"Phân hữu cơ vi sinh", "NPK 3:1:2"} <= names
    assert next(i for i in rows(plan, "input_items") if i["name"] == "Phân hữu cơ vi sinh")["unit_price_vnd"] == 9500
    for e in entries:
        assert e["weather_temperature"] is not None and (e["cycle_id"] is None or e["cycle_id"].startswith(common.prefix(htx)))


@pytest.mark.parametrize("htx", HTX_CODES)
def test_batches_use_the_fresh_to_dry_ratio_and_outputs_add_up(plans, htx):
    plan = plans[htx]
    tickets_by_batch = defaultdict(list)
    for t in rows(plan, "fresh_leaf_tickets"):
        if t["processing_batch_id"]:
            tickets_by_batch[t["processing_batch_id"]].append(t)
    outputs = defaultdict(list)
    for o in rows(plan, "processing_batch_outputs"):
        outputs[o["batch_id"]].append(o)
    batches = rows(plan, "processing_batches")
    assert len(batches) > 50
    inside = 0
    for b in batches:
        assert b["fresh_kg"] == sum(t["net_kg"] for t in tickets_by_batch[b["id"]])
        assert b["recovery_ratio"] == (b["fresh_kg"] / b["dry_kg"]).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) or abs(b["recovery_ratio"] - b["fresh_kg"] / b["dry_kg"]) < Decimal("0.01")
        assert b["out_of_band"] == (not (Decimal("4.5") <= b["recovery_ratio"] <= Decimal("5.0")))
        assert (b["deviation_note"] is not None) == b["out_of_band"]
        assert sum(o["kg"] for o in outputs[b["id"]]) == b["dry_kg"] and all(o["kg"] > 0 for o in outputs[b["id"]])
        assert len({o["grade"] for o in outputs[b["id"]]}) == len(outputs[b["id"]])
        assert {vn_day(t["weighed_at"]) for t in tickets_by_batch[b["id"]]} == {b["processed_on"]}
        inside += not b["out_of_band"]
    assert inside / len(batches) > 0.8
    assert all(Decimal("4.4") < b["recovery_ratio"] < Decimal("6.1") for b in batches)
    unbatched = [t for t in rows(plan, "fresh_leaf_tickets") if not t["processing_batch_id"]]
    assert all(vn_day(t["weighed_at"]) > ANCHOR - timedelta(days=4) for t in unbatched)


@pytest.mark.parametrize("htx", HTX_CODES)
def test_every_lot_traces_back_to_batches_and_parcels(plans, htx):
    plan = plans[htx]
    batches = {b["id"]: b for b in rows(plan, "processing_batches")}
    outputs = {o["id"]: o for o in rows(plan, "processing_batch_outputs")}
    parcels_of_batch = defaultdict(set)
    for t in rows(plan, "fresh_leaf_tickets"):
        if t["processing_batch_id"]:
            parcels_of_batch[t["processing_batch_id"]].add(t["parcel_id"])
    sources, lot_parcels = defaultdict(list), defaultdict(set)
    for s in rows(plan, "lot_batch_sources"):
        sources[s["lot_id"]].append(s)
    for lp in rows(plan, "lot_parcels"):
        assert lp["parcel_id"] not in lot_parcels[lp["lot_id"]]
        lot_parcels[lp["lot_id"]].add(lp["parcel_id"])
    lots = rows(plan, "lots")
    assert len(lots) > 20 and len({l["lot_code"] for l in lots}) == len(lots)
    used_outputs = set()
    for lot in lots:
        assert sources[lot["id"]], lot["lot_code"]
        assert sum(s["kg"] for s in sources[lot["id"]]) == Decimal(str(lot["actual_weight_kg"])) == Decimal(str(lot["total_weight_kg"]))
        wanted = set()
        for s in sources[lot["id"]]:
            output = outputs[s["output_id"]]
            assert s["kg"] == output["kg"] and output["grade"] == lot["dry_grade"] and s["output_id"] not in used_outputs
            used_outputs.add(s["output_id"])
            wanted |= parcels_of_batch[output["batch_id"]]
            assert batches[output["batch_id"]]["processed_on"] <= vn_day(lot["harvest_date"])
        assert wanted == lot_parcels[lot["id"]]
        assert lot["lot_code"].startswith(f"{htx}-CHE-") and lot["status"] in ("DRAFT", "READY", "QR_EXPORTED")
        assert (lot["public_page_data"] is not None) == (lot["status"] == "QR_EXPORTED")
        if lot["public_page_data"]:
            snapshot = lot["public_page_data"]
            assert snapshot["lot_code"] == lot["lot_code"] and snapshot["batches"] and snapshot["intake"] and snapshot["htx_name"]
            json.dumps(snapshot)
    assert {"READY", "QR_EXPORTED"} <= {l["status"] for l in lots}


@pytest.mark.parametrize("htx", HTX_CODES)
def test_settlement_equals_tickets_minus_advances_and_the_ledger_balances(plans, htx):
    plan = plans[htx]
    periods = {p["id"]: p for p in rows(plan, "settlement_periods")}
    tickets, advances = defaultdict(list), defaultdict(list)
    for t in rows(plan, "fresh_leaf_tickets"):
        tickets[t["settlement_id"]].append(t)
    for a in rows(plan, "input_advances"):
        advances[a["settlement_id"]].append(a)
    lines = rows(plan, "member_settlements")
    assert len(periods) == 12 and len(lines) > 100
    assert max(p["date_to"] for p in periods.values()) == ANCHOR - timedelta(days=1)
    entries = defaultdict(int)
    for e in rows(plan, "member_ledger_entries"):
        entries[e["household_id"]] += e["amount_vnd"]
    expected = defaultdict(int)
    for line in sorted(lines, key=lambda l: periods[l["period_id"]]["date_to"]):
        mine = tickets[line["id"]]
        theirs = advances[line["id"]]
        assert all(t["household_id"] == line["household_id"] for t in mine) and all(a["household_id"] == line["household_id"] for a in theirs)
        period = periods[line["period_id"]]
        assert all(period["date_from"] <= vn_day(t["weighed_at"]) <= period["date_to"] for t in mine)
        assert all(period["date_from"] <= a["advanced_on"] <= period["date_to"] for a in theirs)
        assert line["leaf_amount_vnd"] == sum(t["amount_vnd"] for t in mine)
        assert line["leaf_net_kg"] == sum(t["net_kg"] for t in mine)
        assert line["advances_vnd"] == sum(a["amount_vnd"] for a in theirs)
        assert line["payable_vnd"] - line["debt_out_vnd"] == line["leaf_amount_vnd"] - line["advances_vnd"] - line["debt_in_vnd"]
        assert line["payable_vnd"] == 0 or line["debt_out_vnd"] == 0
        expected[line["household_id"]] += line["leaf_amount_vnd"] - line["advances_vnd"]
        if line["paid_at"]:
            assert line["payable_vnd"] > 0 and line["paid_by_id"] and line["payment_method"] in ("TRANSFER", "CASH")
            expected[line["household_id"]] -= line["payable_vnd"]
    assert dict(entries) == {h: v for h, v in expected.items() if v or h in entries}
    # No valid ticket or advance of a closed month is left outside a settlement.
    assert all(t["settlement_id"] for t in rows(plan, "fresh_leaf_tickets"))
    assert all(a["settlement_id"] for a in rows(plan, "input_advances"))
    for a in rows(plan, "input_advances"):
        assert a["amount_vnd"] == (int(a["quantity"] * 100) * a["unit_price_vnd"] + 50) // 100
    assert any(l["debt_out_vnd"] > 0 for l in lines) and any(l["debt_in_vnd"] > 0 for l in lines) and any(l["paid_at"] is None and l["payable_vnd"] > 0 for l in lines)
    assert {e["entry_type"] for e in rows(plan, "member_ledger_entries")} == {"LEAF_CREDIT", "INPUT_DEBIT", "PAYOUT"}


def test_certificates_follow_the_vietgap_share_and_only_la_bang_has_organic(plans, reference):
    ref, _ = reference
    for htx, block in (("TC", ref["farm_structure"]["tan_cuong"]), ("LB", ref["farm_structure"]["la_bang"])):
        plan = plans[htx]
        kinds = {c["kind"] for c in rows(plan, "htx_certificates")}
        assert kinds == ({"VIETGAP", "ORGANIC"} if htx == "LB" else {"VIETGAP"})
        for certificate in rows(plan, "htx_certificates"):
            assert certificate["expires_on"] > certificate["issued_on"] and certificate["file_size"] > 0 and certificate["issuer"]
        linked = {l["lot_id"] for l in rows(plan, "lot_certificates")}
        assert linked and linked < {l["id"] for l in rows(plan, "lots")}
        area = block["tea_area_ha"][0] if isinstance(block["tea_area_ha"], list) else block["tea_area_ha"]
        share = block["vietgap_ha"] / area
        certified_lots = len(linked) / len(rows(plan, "lots"))
        assert 0.2 < certified_lots < 0.8
        assert abs(share - 0.3) < 0.05


@pytest.mark.parametrize("htx", HTX_CODES)
def test_sales_draw_from_lot_stock_and_payments_do_not_exceed_totals(plans, htx):
    plan = plans[htx]
    lots = {l["id"]: l for l in rows(plan, "lots")}
    orders = {o["id"]: o for o in rows(plan, "sales_orders")}
    lines = defaultdict(list)
    for line in rows(plan, "sales_order_lines"):
        lines[line["order_id"]].append(line)
    sold = defaultdict(int)
    for order_id, order in orders.items():
        order_lines = lines[order_id]
        assert order_lines and order["total_vnd"] == sum(l["amount_vnd"] for l in order_lines)
        assert ANCHOR - timedelta(days=365) <= order["ordered_on"] < ANCHOR
        for line in order_lines:
            assert vn_day(lots[line["lot_id"]]["harvest_date"]) <= order["ordered_on"]
            assert lots[line["lot_id"]]["status"] != "DRAFT"
            if order["status"] == "CONFIRMED":
                sold[line["lot_id"]] += line["net_g"]
            if order["kind"] == "WHOLESALE":
                assert order["partner_id"] and order["due_on"] >= order["ordered_on"] and line["pack_count"] is None and line["price_vnd_per_kg"] > 0
                assert line["amount_vnd"] == (line["net_g"] * line["price_vnd_per_kg"] + 500) // 1000
            else:
                assert order["partner_id"] is None and order["due_on"] is None and line["net_g"] == line["pack_count"] * line["pack_net_g"]
    assert all(grams <= Decimal(str(lots[lot_id]["actual_weight_kg"])) * 1000 for lot_id, grams in sold.items())
    paid = defaultdict(int)
    for payment in rows(plan, "sales_payments"):
        order = orders[payment["order_id"]]
        assert order["status"] == "CONFIRMED" and payment["amount_vnd"] > 0 and order["ordered_on"] <= payment["paid_on"] < ANCHOR
        paid[payment["order_id"]] += payment["amount_vnd"]
    assert all(amount <= orders[order_id]["total_vnd"] for order_id, amount in paid.items())
    assert {o["kind"] for o in orders.values()} == {"WHOLESALE", "RETAIL"} and any(o["status"] == "CANCELLED" for o in orders.values())
    assert any(o["total_vnd"] > paid.get(i, 0) for i, o in orders.items() if o["kind"] == "WHOLESALE")  # some receivables stay open
    assert len({o["order_no"] for o in orders.values()}) == len(orders)


@pytest.mark.parametrize("htx", HTX_CODES)
def test_weather_cache_rows_come_from_the_weather_file(plans, htx):
    weather = common.WeatherSeries.load(common.REFERENCE_ROOT / "tea" / "weather.csv")
    cache = rows(plans[htx], "weather_cache")
    assert len({(r["parcel_id"], r["recorded_at"]) for r in cache}) == len(cache) and len({r["id"] for r in cache}) == len(cache)
    for r in cache[:200]:
        day = vn_day(r["recorded_at"])
        assert r["temperature_c"] == weather.get(day).t_mean_c and r["precipitation_mm"] == weather.get(day).precip_mm and r["source"] == "open-meteo"
    assert sum(1 for r in cache if r["forecast_json"]) == len(rows(plans[htx], "parcels"))
    entries = rows(plans[htx], "journal_entries")
    sample = next(e for e in entries if e["activity_type"] == "HARVEST")
    assert sample["weather_precipitation"] == weather.get(vn_day(sample["entry_date"])).precip_mm


def test_tables_are_declared_parents_first_and_cover_the_plan():
    names = [spec.name for spec in tea.TABLES]
    assert len(names) == len(set(names))
    for spec in tea.TABLES:
        for column, target in spec.refs.items():
            assert column in spec.columns and names.index(target) < names.index(spec.name), (spec.name, column)


# --- runner ---------------------------------------------------------------------------------------------------------

class Conn:
    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def runner(monkeypatch):
    calls = []
    state = {"exists": {"TC", "LB", "ST"}, "generated": set()}
    monkeypatch.setattr(demo_data, "htx_exists", lambda cur, htx: htx in state["exists"])
    monkeypatch.setattr(demo_data, "already_generated", lambda cur, htx: htx in state["generated"])
    monkeypatch.setattr(demo_data, "write_plan", lambda conn, plan: calls.append(("write", plan.htx)) or {"core.households": 2, "app_tea.lots": 1})
    monkeypatch.setattr(demo_data, "reset_plan", lambda conn, htx, tables, skipped=None: calls.append(("reset", htx)) or {"app_tea.lots": 4, "core.households": 0})
    monkeypatch.setattr(demo_data, "SECTORS", {"tea": tea})  # the runner tests are about tea and the sectors that are not written, whatever is registered later
    return calls, state


def run_lines(**kwargs):
    lines = []
    code = demo_data.run(Conn(), anchor=ANCHOR, say=lines.append, **kwargs)
    return code, "\n".join(lines)


def test_runner_skips_missing_generated_and_unwritten_sectors_and_says_why(runner):
    calls, state = runner
    state["generated"].add("LB")
    code, text = run_lines(htxs=[])
    assert code == 0
    assert calls == [("write", "TC")]
    assert "LB: đã có, không thêm gì" in text
    assert "ST: bỏ qua, chưa có bộ sinh cho ngành shrimp" in text
    assert "BT: bỏ qua, chưa có bộ sinh" in text and "TC: đã thêm 3 dòng" in text and "core.households" not in text and "households 2" in text


def test_runner_skips_an_htx_that_is_not_in_the_database(runner):
    calls, state = runner
    state["exists"].discard("LB")
    _, text = run_lines(htxs=["LB"])
    assert calls == [] and "LB: bỏ qua, HTX chưa có trong cơ sở dữ liệu" in text


def test_runner_reset_deletes_instead_of_generating_even_when_generated(runner):
    calls, state = runner
    state["generated"].add("TC")
    _, text = run_lines(htxs=["tc"], reset=True)
    assert calls == [("reset", "TC")] and "đã xoá 4 dòng" in text


def test_runner_refuses_an_unknown_htx_and_a_disabled_plugin(runner, monkeypatch):
    calls, state = runner
    code, text = run_lines(htxs=["XX"])
    assert code == 1 and "XX" in text and calls == []

    class Fake:
        SECTOR, PLUGIN, TABLES = "shrimp", "shrimp-farm", ()

    monkeypatch.setitem(demo_data.SECTORS, "shrimp", Fake)
    monkeypatch.setattr(demo_data, "plugin_enabled", lambda cur, plugin, htx: False)
    _, text = run_lines(htxs=["ST"])
    assert "ST: bỏ qua, mini-app shrimp-farm chưa bật cho HTX này" in text and calls == []


def test_runner_reports_a_generator_error_and_returns_failure(runner, monkeypatch):
    def boom(conn, plan):
        raise GeneratorError("Thiếu dòng nền core.htx_profiles")

    monkeypatch.setattr(demo_data, "write_plan", boom)
    code, text = run_lines(htxs=["TC"])
    assert code == 1 and "TC: Thiếu dòng nền" in text


@pytest.mark.parametrize("htx", HTX_CODES)
def test_stock_receivables_and_payouts_look_like_a_working_cooperative(plans, htx):
    plan = plans[htx]
    lots = {l["id"]: l for l in rows(plan, "lots")}
    orders = {o["id"]: o for o in rows(plan, "sales_orders")}
    sold_g = defaultdict(int)
    for line in rows(plan, "sales_order_lines"):
        if orders[line["order_id"]]["status"] == "CONFIRMED":
            sold_g[lots[line["lot_id"]]["dry_grade"]] += line["net_g"]
    made_g = defaultdict(int)
    for output in rows(plan, "processing_batch_outputs"):
        made_g[output["grade"]] += int(output["kg"] * 1000)
    for grade, made in made_g.items():
        if made < 200_000:
            continue
        assert 0.78 <= sold_g[grade] / made <= 0.92, (grade, sold_g[grade] / made)  # 80-90% sold, the rest is stock
    paid = defaultdict(int)
    for payment in rows(plan, "sales_payments"):
        paid[payment["order_id"]] += payment["amount_vnd"]
    confirmed = [o for o in orders.values() if o["status"] == "CONFIRMED"]
    outstanding = sum(o["total_vnd"] - paid[o["id"]] for o in confirmed)
    total = sum(o["total_vnd"] for o in confirmed)
    assert 0.05 <= outstanding / total <= 0.10, outstanding / total
    overdue = [o for o in confirmed if o["kind"] == "WHOLESALE" and o["due_on"] < ANCHOR and paid[o["id"]] < o["total_vnd"]]
    assert 1 <= len(overdue) < 0.10 * len(confirmed)
    periods = {p["id"]: p for p in rows(plan, "settlement_periods")}
    latest = max(periods[l["period_id"]]["date_to"] for l in rows(plan, "member_settlements") if l["leaf_amount_vnd"] > 0)  # the last period with leaf
    unpaid = [l for l in rows(plan, "member_settlements") if l["payable_vnd"] > 0 and l["paid_at"] is None]
    assert unpaid and all(periods[l["period_id"]]["date_to"] == latest for l in unpaid)
    payable_latest = sum(l["payable_vnd"] for l in rows(plan, "member_settlements") if periods[l["period_id"]]["date_to"] == latest)
    assert 0.2 * payable_latest <= sum(l["payable_vnd"] for l in unpaid) <= 0.6 * payable_latest


@pytest.mark.parametrize("htx", HTX_CODES)
def test_dry_stock_as_the_board_counts_it_is_not_zero(plans, htx):
    """PrismaBoardSource LEFT_PER_OUTPUT: output kg minus what lots took, FINISHED batches, only positive remainders."""
    plan = plans[htx]
    taken = defaultdict(Decimal)
    for source in rows(plan, "lot_batch_sources"):
        taken[source["output_id"]] += source["kg"]
    batches = {b["id"]: b for b in rows(plan, "processing_batches")}
    stock, made = defaultdict(Decimal), defaultdict(Decimal)
    for output in rows(plan, "processing_batch_outputs"):
        assert taken[output["id"]] <= output["kg"]  # a lot never takes more than the output has
        made[output["grade"]] += output["kg"]
        left = output["kg"] - taken[output["id"]]
        if batches[output["batch_id"]]["status"] == "FINISHED" and left > 0:
            stock[output["grade"]] += left
    assert set(stock) == set(tea.DRY_GRADES)
    for grade, kg in stock.items():
        assert 0.05 <= kg / made[grade] <= 0.14, (grade, kg)
    assert sum(stock.values()) > 5000 / 2
    assert any(l["status"] == "READY" for l in rows(plan, "lots"))
