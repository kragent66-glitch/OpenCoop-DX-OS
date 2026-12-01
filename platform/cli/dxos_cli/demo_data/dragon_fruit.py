# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Dragon fruit sector of the dev data generator: a year of history for the demo cooperative BT (HTX Thanh Long Hàm Thuận Nam, plugin dragon-fruit).

Reads platform/demo/reference/dragon-fruit/{reference.json, defaults.json, weather.csv}. Writes the core households and the
app_dragon_fruit tables the plugin pages read (the market and grade catalogue, growing-area codes, packing facilities, orchards, flowering
cycles, lighting logs, pesticides with their pre-harvest interval per market, the cultivation log, daily prices, intake tickets, packing
batches with their tickets, export lots, cold rooms) and the cold-room sensors in the telemetry tables.

Rules of the plugin held by construction (and checked again on the Plan by the tests): no ticket is weighed inside the pre-harvest interval
of any spray of its orchard for its market (the gate of phi.go: the interval of a market, 15 days, 21 for the EU; a spray corrected by a later
line does not count); a ticket takes the price of its day, market and grade; a batch holds live tickets of one market only, kg_out never above
kg_in, a shrinkage above the cooperative's threshold carries a reason; a lot is made only behind the PUC and PHC gate (every orchard of the
batch has a valid growing-area code listing the market, the facility lists the market and has not expired); its number is from 501 on its day and
the plugin's own day counter is never written, so a person's lot keeps its number;
a lighting log belongs to a LIGHTING cycle and lights at most the pillars of the orchard.

The plugin keeps a box of events to send to the core (table pending_events, migration 005): it is filled by the plugin's code in the same
transaction as a ticket, a void or an electricity advance, never by a trigger, and the generator does not write that table, so the history
announces nothing. Not written: htx_settings (the default threshold stands), watch_alerts, audit events, the files behind growing-area codes.
shortcut: cycles are placed in the season of one calendar year (the year of the anchor, or the year before for an anchor before October);
upgrade when a second year is needed.
"""
import math
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from dxos_cli.demo_data import common
from dxos_cli.demo_data.common import (
    ACTOR, GeneratorError, MARKER_TIME, MARKER_TIME_SQL, People, Plan, Ref, Rng, TableSpec, VN_TZ, WeatherSeries, ascii_upper, half_up, history_days, key,
    marker_uuid, marker_where, phone, price_series, reference_root, utc_naive,
)

SECTOR = "dragon-fruit"
PLUGIN = "dragon-fruit"
HTX = "BT"
HTX_CODES = (HTX,)
SCHEMA = "app_dragon_fruit"
MARKETS = (("VN", "Nội địa", False), ("CN", "Trung Quốc", True), ("EU", "Liên minh châu Âu", True), ("US", "Hoa Kỳ", True), ("JP", "Nhật Bản", True),
           ("KR", "Hàn Quốc", True))  # the plugin's own default catalogue (markets.go defaultMarkets)
GRADES = (("G1", "Loại 1", 450, 0, 1), ("G2", "Loại 2", 350, 449, 2), ("G3", "Loại 3", 250, 349, 3), ("REJECT", "Loại bỏ", 0, 249, 4))  # prices.go defaultGrades
PRICED_GRADES = ("G1", "G2", "G3")
COLD_ROOM_CODES = ("KL-02", "KL-03")  # seed-demo registers KL-01
FIRST_LOT_NUMBER = 501  # lot numbers of a day start here: a person's lot (from 1, by the plugin's day counter) never meets one
SHRINKAGE_THRESHOLD_PCT = 8.0  # packing.go defaultShrinkagePct: the cooperative has no htx_settings row

TABLE_NO = {"growing_area_codes": 1, "packing_facilities": 2, "orchards": 3, "flowering_cycles": 4, "lighting_logs": 5, "pesticide_items": 6, "cultivation_logs": 7,
            "intake_tickets": 8, "packing_batches": 9, "export_lots": 10}


def _spec(name, columns, **kwargs):
    return TableSpec(f"{SCHEMA}.{name}", tuple(columns), **kwargs)


def _uuid_spec(name, columns, refs=None, casts=None, **kwargs):
    casts = {"id": "uuid", **(casts or {})}
    return _spec(name, columns, reset_where=marker_where(HTX), refs=refs or {}, casts=casts, **kwargs)


def _in(column: str, codes) -> str:
    return f"htx_code = '{HTX}' AND {column} IN ({', '.join(repr(c) for c in codes)})"


TABLES = (
    TableSpec("core.households", ("id", "name", "phone", "address", "bank_bin", "bank_account", "bank_account_name", "created_at", "updated_at",
                                  "htx_profile_id")),
    _spec("export_markets", ("htx_code", "code", "name_vi", "requires_puc", "requires_phc", "active", "created_at"), conflict_skip=True, keep_on_reset=True),
    _spec("fruit_grades", ("htx_code", "code", "name_vi", "min_weight_g", "max_weight_g", "sort_order"), conflict_skip=True, keep_on_reset=True),
    _uuid_spec("growing_area_codes", ("id", "htx_code", "code", "allowed_markets", "valid_from", "valid_to", "cert_file_key", "created_at"),
               casts={"allowed_markets": "text[]"}),
    _uuid_spec("packing_facilities", ("id", "htx_code", "code", "name", "allowed_markets", "valid_to", "cert_file_key", "created_at"),
               casts={"allowed_markets": "text[]"}),
    _spec("orchards", ("id", "htx_code", "household_id", "code", "name", "area_m2", "pillar_count", "variety", "planted_year", "puc_id", "vietgap_file_key",
                       "active", "created_at"), reset_col="household_id", refs={"puc_id": f"{SCHEMA}.growing_area_codes"}, casts={"id": "uuid", "puc_id": "uuid"}),
    _uuid_spec("flowering_cycles", ("id", "htx_code", "orchard_id", "cycle_code", "kind", "bloom_on", "expected_harvest_on", "estimated_kg", "status", "created_at"),
               refs={"orchard_id": f"{SCHEMA}.orchards"}, casts={"orchard_id": "uuid"}),
    _uuid_spec("lighting_logs", ("id", "htx_code", "orchard_id", "cycle_id", "started_on", "nights", "pillars_lit", "kwh_consumed", "electricity_cost_vnd",
                                 "advanced_by_htx", "recorded_by_sub", "created_at"),
               refs={"orchard_id": f"{SCHEMA}.orchards", "cycle_id": f"{SCHEMA}.flowering_cycles"}, casts={"orchard_id": "uuid", "cycle_id": "uuid"}),
    _uuid_spec("pesticide_items", ("id", "htx_code", "name", "active_ingredient", "unit", "banned_markets", "active", "created_at"), casts={"banned_markets": "text[]"}),
    _spec("pesticide_market_phis", ("htx_code", "pesticide_id", "market_code", "phi_days"), reset_where=marker_where(HTX, "pesticide_id"),
          refs={"pesticide_id": f"{SCHEMA}.pesticide_items"}, casts={"pesticide_id": "uuid"}),
    _uuid_spec("cultivation_logs", ("id", "htx_code", "orchard_id", "cycle_id", "activity", "pesticide_id", "performed_on", "dose_text", "recorded_by_sub",
                                    "recorded_by_name", "created_at", "corrects_id"),
               refs={"orchard_id": f"{SCHEMA}.orchards", "cycle_id": f"{SCHEMA}.flowering_cycles", "pesticide_id": f"{SCHEMA}.pesticide_items",
                     "corrects_id": f"{SCHEMA}.cultivation_logs"},
               casts={"orchard_id": "uuid", "cycle_id": "uuid", "pesticide_id": "uuid", "corrects_id": "uuid"}),
    # A price is found again by its marker update time (a person's save writes now()); one a person edited is theirs and is left.
    _spec("daily_prices", ("htx_code", "price_date", "market_code", "grade_code", "price_vnd", "updated_at"), conflict_skip=True,
          reset_where=f"htx_code = '{HTX}' AND updated_at = {MARKER_TIME_SQL}"),
    _uuid_spec("intake_tickets", ("id", "htx_code", "orchard_id", "cycle_id", "household_id", "market_code", "harvested_on", "grade_code", "weight_kg",
                                  "unit_price_vnd", "amount_vnd", "phi_verified_at", "voided", "void_reason", "recorded_by_sub", "created_at"),
               refs={"orchard_id": f"{SCHEMA}.orchards", "cycle_id": f"{SCHEMA}.flowering_cycles"}, casts={"orchard_id": "uuid", "cycle_id": "uuid"}),
    _uuid_spec("packing_batches", ("id", "htx_code", "facility_id", "market_code", "packed_on", "kg_in", "kg_out", "box_count", "box_spec", "shrinkage_pct",
                                   "shrinkage_reason", "created_by_sub", "created_at"),
               refs={"facility_id": f"{SCHEMA}.packing_facilities"}, casts={"facility_id": "uuid"}),
    _spec("batch_tickets", ("htx_code", "batch_id", "ticket_id"), reset_where=marker_where(HTX, "batch_id"),
          refs={"batch_id": f"{SCHEMA}.packing_batches", "ticket_id": f"{SCHEMA}.intake_tickets"}, casts={"batch_id": "uuid", "ticket_id": "uuid"}),
    _uuid_spec("export_lots", ("id", "htx_code", "lot_code", "batch_id", "market_code", "puc_codes_snapshot", "phc_code_snapshot", "cold_room_code", "qr_token",
                               "created_by_sub", "created_at"), refs={"batch_id": f"{SCHEMA}.packing_batches"}, casts={"batch_id": "uuid", "puc_codes_snapshot": "text[]"}),
    # A cold room and its registered asset are catalogue rows the plugin and the core own too: added when absent, kept by a reset.
    _spec("cold_rooms", ("htx_code", "code", "name", "min_temp_c", "max_temp_c", "active", "created_at"), conflict_skip=True, keep_on_reset=True),
    TableSpec("telemetry.assets", ("tenant_code", "asset_kind", "asset_code", "owner_app", "name", "attributes", "active", "registered_at"), conflict_skip=True,
              json_columns=("attributes",), keep_on_reset=True),
    TableSpec("telemetry.asset_readings", ("htx_code", "asset_kind", "asset_code", "sensor", "ts", "value", "ingested_at"), conflict_skip=True,
              reset_where=f"htx_code = '{HTX}' AND asset_kind = 'cold_room' AND ingested_at = {MARKER_TIME_SQL}"),
)


def vn(day: date, hour: int = 12, minute: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=VN_TZ)


def lot_code(day: date, number: int) -> str:
    return f"DF-{HTX}-{day:%Y%m%d}-{number}"


def build(htx: str, rng: Rng, anchor: date, ref: dict, defaults: dict) -> Plan:
    if htx not in HTX_CODES:
        raise GeneratorError(f"Bộ sinh thanh long chỉ có cho {', '.join(HTX_CODES)}, không có cho {htx}")
    return DragonFruitBuilder(htx, rng, anchor, ref, defaults).build()


@dataclass
class Orchard:
    id: str
    code: str
    household: dict
    area_m2: int
    pillars: int
    puc: dict | None
    cycles: list = field(default_factory=list)
    picks: list = field(default_factory=list)
    sprays: list = field(default_factory=list)  # (date, pesticide) of the effective lines


class DragonFruitBuilder:
    def __init__(self, htx, rng, anchor, ref, defaults):
        self.htx, self.rng, self.anchor, self.ref, self.d = htx, rng, anchor, ref, defaults
        self.plan = Plan(htx, TABLES)
        self.days = history_days(anchor)
        self.start = self.days[0]
        self.last_day = anchor - timedelta(days=1)
        now = common.vn_now()  # an anchor that is today also gets the cold-room hours of today up to this hour; a past anchor does not read the clock
        self.now_hour = now.hour if anchor == now.date() else None
        self.year = anchor.year if anchor.month >= 10 else anchor.year - 1
        self.weather = WeatherSeries.load(reference_root() / SECTOR / "weather.csv")
        self.counters: dict[str, int] = {}
        self.people = People("south", rng.child("people"))
        self.office = [self.people.name(unique=True) for _ in range(defaults["office_people"])]
        self.htx_ref = Ref("core.htx_profiles", (("htx_code", htx),))
        self.households: list[dict] = []
        self.orchards: list[Orchard] = []
        self.pesticides: list[dict] = []
        self.facilities: list[dict] = []
        self.tickets: list[dict] = []
        self.tokens: set[str] = set()

    def uid(self, table: str) -> str:
        self.counters[table] = self.counters.get(table, 0) + 1
        return marker_uuid(self.htx, TABLE_NO[table], self.counters[table])

    def build(self) -> Plan:
        self.make_catalogue()
        self.make_households_and_orchards()
        self.make_cycles()
        self.make_picks()
        self.make_sprays()
        self.make_other_logs()
        self.make_lighting()
        self.make_prices()
        self.make_tickets()
        self.make_batches_and_lots()
        self.make_cold_rooms()
        self.plan.validate()
        return self.plan

    # --- catalogue ----------------------------------------------------------------------------------------------------------

    def phi(self, market: str) -> int:
        spec = self.d["phi_days"]
        return spec.get(market, spec["default"])

    def make_catalogue(self) -> None:
        d, created = self.d, vn(self.start - timedelta(days=400), 9)
        for code, name, needs_codes in MARKETS:
            self.plan.add(f"{SCHEMA}.export_markets", htx_code=self.htx, code=code, name_vi=name, requires_puc=needs_codes, requires_phc=needs_codes, active=True,
                          created_at=created)
        for code, name, low, high, order in GRADES:
            self.plan.add(f"{SCHEMA}.fruit_grades", htx_code=self.htx, code=code, name_vi=name, min_weight_g=low, max_weight_g=high, sort_order=order)
        for spec in d["facilities"]:
            row = {"id": self.uid("packing_facilities"), "code": spec["code"], "markets": spec["markets"], "valid_to": max(date.fromisoformat(spec["valid_to"]), self.anchor + timedelta(days=400))}
            self.plan.add(f"{SCHEMA}.packing_facilities", id=row["id"], htx_code=self.htx, code=spec["code"], name=spec["name"], allowed_markets=sorted(spec["markets"]),
                          valid_to=row["valid_to"], cert_file_key="", created_at=created)
            self.facilities.append(row)
        for spec in d["pesticides"]:
            row = {**spec, "id": self.uid("pesticide_items")}
            self.plan.add(f"{SCHEMA}.pesticide_items", id=row["id"], htx_code=self.htx, name=spec["name"], active_ingredient=spec["active_ingredient"], unit=spec["unit"],
                          banned_markets=[], active=True, created_at=created)
            for code, _, _ in MARKETS:
                self.plan.add(f"{SCHEMA}.pesticide_market_phis", htx_code=self.htx, pesticide_id=row["id"], market_code=code, phi_days=self.phi(code))
            self.pesticides.append(row)

    # --- households, orchards, growing-area codes ------------------------------------------------------------------------------

    def make_households_and_orchards(self) -> None:
        rng, d = self.rng.child("households"), self.d
        weights = d["orchards_per_household"]
        puc_spec = d["puc"]
        puc_number = puc_spec["first_number"]
        expired = []
        orchard_no = 0
        for index in range(d["household_count"][self.htx]):
            hid = key(self.htx, "households", index + 1)
            name = self.people.name(unique=True)
            has_bank = rng.chance(0.7)
            bank = (rng.choice(d["bank_bins"]), "".join(str(rng.randint(0, 9)) for _ in range(rng.randint(9, 13))), ascii_upper(name)) if has_bank else (None, None, None)
            created = utc_naive(self.start - timedelta(days=rng.randint(400, 1800)), 9)  # a Prisma timestamp(3) column: naive UTC
            self.plan.add("core.households", id=hid, name=name, phone=phone(self.htx, 1000 + index), address=f"{rng.choice(d['hamlets'])}, {d['commune_text']}",
                          bank_bin=bank[0], bank_account=bank[1], bank_account_name=bank[2], created_at=created, updated_at=created, htx_profile_id=self.htx_ref)
            household = {"id": hid, "name": name}
            self.households.append(household)
            for _ in range(int(rng.weighted(list(weights), list(weights.values())))):
                orchard_no += 1
                hectares = rng.triangular(d["orchard_ha"]["min"], d["orchard_ha"]["max"], d["orchard_ha"]["mode"])
                pillars = int(round(hectares * d["pillars_per_ha"]["value"] * rng.uniform(1 - d["pillars_per_ha"]["noise"], 1 + d["pillars_per_ha"]["noise"])))
                puc = None
                if not rng.chance(puc_spec["no_code_share"]):
                    markets = rng.weighted([m for m, _ in puc_spec["markets"]], [w for _, w in puc_spec["markets"]])
                    first, last = (min(date.fromisoformat(x), self.start - timedelta(days=30)) for x in puc_spec["valid_from"])  # in force before the history starts
                    puc = {"id": self.uid("growing_area_codes"), "code": f"BT-HTN-{puc_number:03d}", "markets": sorted(markets),
                           "valid_from": first + timedelta(days=rng.randint(0, (last - first).days)), "valid_to": max(date.fromisoformat(puc_spec["valid_to"]), self.anchor + timedelta(days=400))}
                    puc_number += 1
                    expired.append(puc)
                orchard = Orchard(self.uid("orchards"), f"V{orchard_no:02d}", household, int(round(hectares * 10000 / 100) * 100), pillars, puc)
                orchard.variety = rng.weighted(list(d["variety_share"]), list(d["variety_share"].values()))
                orchard.planted = self.anchor.year - rng.randint(*d["planted_age_years"])
                orchard.created = vn(self.start - timedelta(days=rng.randint(400, 1800)), 10)
                self.orchards.append(orchard)
        for puc in rng.sample(expired, min(puc_spec["expired"]["count"], len(expired))):
            puc["valid_to"] = self.anchor - timedelta(days=puc_spec["expired"]["days_before_anchor"])
        for orchard in self.orchards:
            puc = orchard.puc
            if puc:
                self.plan.add(f"{SCHEMA}.growing_area_codes", id=puc["id"], htx_code=self.htx, code=puc["code"], allowed_markets=puc["markets"], valid_from=puc["valid_from"],
                              valid_to=puc["valid_to"], cert_file_key="", created_at=vn(puc["valid_from"], 9))
            self.plan.add(f"{SCHEMA}.orchards", id=orchard.id, htx_code=self.htx, household_id=orchard.household["id"], code=orchard.code, name=f"Vườn {orchard.code}",
                          area_m2=orchard.area_m2, pillar_count=orchard.pillars, variety=orchard.variety, planted_year=orchard.planted, puc_id=puc["id"] if puc else None,
                          vietgap_file_key="", active=True, created_at=orchard.created)

    # --- flowering cycles -----------------------------------------------------------------------------------------------------

    def make_cycles(self) -> None:
        d = self.d
        lighting, natural, yields = d["lighting"], d["natural_cycles"], d["yield_kg_per_pillar"]
        for orchard in self.orchards:
            rng = self.rng.child(f"cycles/{orchard.code}")
            plans = []
            (m1, d1), (m2, d2) = natural["first_bloom"]
            low, high = date(self.year, m1, d1), date(self.year, m2, d2)
            bloom = low + timedelta(days=rng.randint(0, (high - low).days))
            for _ in range(rng.choice(natural["waves"])):
                harvest = bloom + timedelta(days=rng.randint(*natural["bloom_to_harvest_days"]))
                plans.append({"kind": "NATURAL", "bloom": bloom, "harvest": harvest, "created": bloom - timedelta(days=20), "light": None,
                              "kg": orchard.pillars * rng.uniform(*yields["natural"])})
                bloom += timedelta(days=rng.randint(*natural["wave_gap_days"]))
            for window in d["lighting_windows"]:
                if not rng.chance(window["probability"]):
                    continue
                year = self.year + window["year_offset"]
                (m1, d1), (m2, d2) = window["from"], window["to"]
                low, high = date(year, m1, d1), date(year, m2, d2)
                started = low + timedelta(days=rng.randint(0, (high - low).days))
                nights = rng.randint(*lighting["nights"])
                bloom = started + timedelta(days=nights + rng.randint(*lighting["lighting_to_bloom_days"]))
                lit = int(round(orchard.pillars * rng.uniform(*lighting["lit_share"])))
                plans.append({"kind": "LIGHTING", "bloom": bloom, "harvest": bloom + timedelta(days=rng.randint(*lighting["bloom_to_harvest_days"])), "created": started,
                              "light": {"started": started, "nights": nights, "lit": lit}, "kg": lit * rng.uniform(*yields["lighting"])})
            for plan in sorted(plans, key=lambda p: p["bloom"]):
                if plan["harvest"] + timedelta(days=25) < self.start or plan["created"] > self.last_day or plan["bloom"] > self.anchor + timedelta(days=60):
                    continue
                number = len(orchard.cycles) + 1
                if self.last_day < plan["harvest"]:
                    status = "OPEN"
                elif self.last_day <= plan["harvest"] + timedelta(days=25):
                    status = "HARVESTING"
                else:
                    status = "CLOSED"
                cycle = {**plan, "id": self.uid("flowering_cycles"), "code": f"DOT{number}", "status": status, "orchard": orchard, "estimated": round(plan["kg"] / 100) * 100}
                orchard.cycles.append(cycle)
                self.plan.add(f"{SCHEMA}.flowering_cycles", id=cycle["id"], htx_code=self.htx, orchard_id=orchard.id, cycle_code=cycle["code"], kind=cycle["kind"],
                              bloom_on=cycle["bloom"], expected_harvest_on=cycle["harvest"], estimated_kg=float(cycle["estimated"]), status=status,
                              created_at=vn(cycle["created"], 8))

    def cycle_at(self, orchard: Orchard, day: date):
        near = [c for c in orchard.cycles if c["bloom"] - timedelta(days=45) <= day <= c["harvest"] + timedelta(days=25)]
        return min(near, key=lambda c: abs((c["bloom"] - day).days)) if near else None

    # --- pick days (what is harvested when) -----------------------------------------------------------------------------------------

    def make_picks(self) -> None:
        d = self.d
        spec, yields = d["picks"], d["yield_kg_per_pillar"]
        for orchard in self.orchards:
            rng = self.rng.child(f"picks/{orchard.code}")
            for cycle in orchard.cycles:
                total = cycle["estimated"] * rng.uniform(*yields["actual_over_estimate"])
                count = rng.randint(*spec["count"])
                day = cycle["harvest"] + timedelta(days=rng.randint(*spec["first_offset_days"]))
                shares = sorted((rng.uniform(0.5, 1.5) for _ in range(count)), reverse=True)
                for share in shares:
                    if day > self.last_day:
                        break
                    if day >= self.start:  # a pick before the history starts is not written
                        orchard.picks.append({"day": day, "kg": total * share / sum(shares), "cycle": cycle})
                    day += timedelta(days=rng.randint(*spec["spacing_days"]))
            orchard.picks.sort(key=lambda p: p["day"])

    # --- the cultivation log: sprays stay out of the interval before any pick ----------------------------------------------------------

    def log_row(self, orchard, activity, day, dose, pesticide=None, cycle=None, corrects=None, created=None, rng=None):
        rng = rng or self.rng
        row = {"id": self.uid("cultivation_logs"), "htx_code": self.htx, "orchard_id": orchard.id, "cycle_id": cycle["id"] if cycle else None, "activity": activity,
               "pesticide_id": pesticide["id"] if pesticide else None, "performed_on": day, "dose_text": dose, "recorded_by_sub": ACTOR,
               "recorded_by_name": orchard.household["name"], "created_at": created or vn(day + timedelta(days=rng.randint(0, self.d["spray"]["write_delay_max_days"])), rng.randint(7, 19), rng.randint(0, 59)),
               "corrects_id": corrects}
        if row["created_at"].astimezone(VN_TZ).date() > self.last_day:
            row["created_at"] = vn(self.last_day, 18)
        self.plan.add(f"{SCHEMA}.cultivation_logs", **row)
        return row

    def make_sprays(self) -> None:
        spray = self.d["spray"]
        fungicides = [p for p in self.pesticides if p["group"] == "fungicide"]
        insecticides = [p for p in self.pesticides if p["group"] == "insecticide"]
        for orchard in self.orchards:
            rng = self.rng.child(f"sprays/{orchard.code}")
            forbidden = set()
            for pick in orchard.picks:
                forbidden.update(pick["day"] - timedelta(days=n) for n in range(0, 15))
            day = self.start + timedelta(days=rng.randint(0, 10))
            turn = rng.randint(0, len(fungicides) - 1)
            while day <= self.last_day:
                rainy = day.month in spray["rainy_months"]
                gap = rng.randint(*spray["rainy_gap_days"] if rainy else spray["dry_gap_days"])
                if day not in forbidden:
                    cycle = self.cycle_at(orchard, day)
                    fruit_stage = cycle is not None and cycle["harvest"] - timedelta(days=40) <= day
                    if fruit_stage and rng.chance(spray["insecticide_share"] + 0.3):
                        product = rng.choice(insecticides)
                    elif rng.chance(spray["insecticide_share"] / 2):
                        product = rng.choice(insecticides)
                    else:
                        product = fungicides[turn % len(fungicides)]
                        turn += 1
                    dose = f"Theo nhãn, phun ướt đều thân và cành, trị {product['use']}"
                    if rng.chance(spray["correction_share"]) and day - timedelta(days=5) >= self.start:
                        wrong = day - timedelta(days=rng.randint(2, 5))
                        first = self.log_row(orchard, "SPRAY", wrong, dose, product, cycle, rng=rng)
                        written = first["created_at"].astimezone(VN_TZ).date()
                        later = min(written + timedelta(days=rng.randint(2, 10)), self.last_day)
                        self.log_row(orchard, "SPRAY", day, dose, product, cycle, corrects=first["id"], created=vn(later, rng.randint(7, 19)), rng=rng)
                    else:
                        self.log_row(orchard, "SPRAY", day, dose, product, cycle, rng=rng)
                    orchard.sprays.append((day, product))
                day += timedelta(days=gap)

    def make_other_logs(self) -> None:
        logs = self.d["logs"]
        for orchard in self.orchards:
            rng = self.rng.child(f"logs/{orchard.code}")
            water_from = self.start
            while water_from <= self.last_day:
                if water_from.month in logs["dry_months"] and any(c["kind"] == "LIGHTING" for c in orchard.cycles):
                    self.log_row(orchard, "WATER", water_from, "Tưới nhỏ giọt 2 giờ, giữ ẩm gốc", rng=rng, cycle=self.cycle_at(orchard, water_from))
                water_from += timedelta(days=logs["water_gap_days"])
            for cycle in orchard.cycles:
                events = [(cycle["harvest"] + timedelta(days=rng.randint(*logs["fertilize"]["after_harvest_days"])), "FERTILIZE", "NPK 20-20-15, 0,4 kg/trụ, kèm hữu cơ sau thu"),
                          (cycle["bloom"] - timedelta(days=rng.randint(*logs["fertilize"]["before_bloom_days"])), "FERTILIZE", "NPK 1:3:2, 0,3 kg/trụ, phun thêm Ca và B"),
                          (cycle["bloom"] + timedelta(days=logs["fertilize"]["after_set_days"]), "FERTILIZE", "Tăng kali sau đậu quả, 0,3 kg/trụ"),
                          (cycle["harvest"] + timedelta(days=logs["prune_after_harvest_days"] + 10), "PRUNE", "Tỉa cành già, cắt chồi non sau thu hoạch"),
                          (cycle["bloom"] + timedelta(days=rng.randint(*logs["bag_after_bloom_days"])), "BAG_FRUIT", f"Bao trái bằng túi lưới, khoảng {int(orchard.pillars * 3)} trái")]
                for day, activity, dose in events:
                    if self.start <= day <= self.last_day:
                        self.log_row(orchard, activity, day, dose, cycle=cycle, rng=rng)

    # --- night lighting ------------------------------------------------------------------------------------------------------------

    def make_lighting(self) -> None:
        spec = self.d["lighting"]
        for orchard in self.orchards:
            rng = self.rng.child(f"lighting/{orchard.code}")
            bulbs = "LED" if rng.chance(spec["led_share"]) else "CFL"
            for cycle in orchard.cycles:
                light = cycle["light"]
                if not light:
                    continue
                kwh = round(light["lit"] * light["nights"] * spec["kwh_per_pillar_night"][bulbs] * rng.uniform(1 - spec["kwh_noise"], 1 + spec["kwh_noise"]), 1)
                cost = int(round(kwh * rng.uniform(*spec["price_per_kwh"]) / 1000) * 1000)
                recorded = min(light["started"] + timedelta(days=light["nights"]), self.last_day)
                self.plan.add(f"{SCHEMA}.lighting_logs", id=self.uid("lighting_logs"), htx_code=self.htx, orchard_id=orchard.id, cycle_id=cycle["id"], started_on=light["started"],
                              nights=light["nights"], pillars_lit=light["lit"], kwh_consumed=kwh, electricity_cost_vnd=cost, advanced_by_htx=rng.chance(spec["advanced_share"]),
                              recorded_by_sub=ACTOR, created_at=vn(recorded, rng.randint(8, 17)))

    # --- daily prices ---------------------------------------------------------------------------------------------------------------

    def make_prices(self) -> None:
        d = self.d
        band = d["price_band_vnd"]
        points = [(date.fromisoformat(day), value) for day, value in d["price_points"]]
        series = price_series(points, self.days, self.rng.child("prices"), noise_pct=band["noise_pct"], lo=band["lo"], hi=band["hi"], margin_pct=band["margin_pct"],
                              step=band["step"])
        self.prices: dict[tuple[date, str, str], int] = {}
        for day in self.days:
            for code, _, _ in MARKETS:
                for grade in PRICED_GRADES:
                    value = int(round(series[day] * d["grade_ratio"][grade] * d["market_premium"][code] / band["step"]) * band["step"])
                    self.prices[(day, code, grade)] = value
                    self.plan.add(f"{SCHEMA}.daily_prices", htx_code=self.htx, price_date=day, market_code=code, grade_code=grade, price_vnd=value, updated_at=MARKER_TIME)

    # --- intake tickets ---------------------------------------------------------------------------------------------------------------

    def eligible_markets(self, orchard: Orchard, day: date) -> list[str]:
        """Export markets the fruit of this orchard may take on this day: a valid code that lists the market, and no spray inside its interval."""
        puc = orchard.puc
        if puc is None or day < puc["valid_from"] or day + timedelta(days=4) > puc["valid_to"]:
            return []
        last = max((d for d, _ in orchard.sprays if d <= day), default=None)
        return [m for m in puc["markets"] if m in self.d["picks"]["market_weights"] and (last is None or (day - last).days >= self.phi(m))]

    def make_tickets(self) -> None:
        spec = self.d["picks"]
        for orchard in self.orchards:
            rng = self.rng.child(f"tickets/{orchard.code}")
            for pick in orchard.picks:
                day = pick["day"]
                g1, g2 = rng.uniform(*spec["grade_share"]["G1"]), rng.uniform(*spec["grade_share"]["G2"])
                shares = {"G1": g1, "G2": g2, "G3": max(0.05, 1 - g1 - g2 - 0.04)}
                for grade in PRICED_GRADES:
                    market = "VN"
                    if rng.chance(spec["export_share"].get(grade, 0.0)):
                        options = self.eligible_markets(orchard, day)
                        if options:
                            market = rng.weighted(options, [spec["market_weights"][m] for m in options])
                    weight = round(pick["kg"] * shares[grade], 1)
                    if weight < 1:
                        continue
                    price = self.prices[(day, market, grade)]
                    created = vn(day + timedelta(days=rng.randint(0, 1)), rng.randint(14, 19), rng.randint(0, 59))
                    if created.astimezone(VN_TZ).date() > self.last_day:
                        created = vn(self.last_day, 19, rng.randint(0, 59))
                    row = {"id": self.uid("intake_tickets"), "htx_code": self.htx, "orchard_id": orchard.id, "cycle_id": pick["cycle"]["id"], "household_id": orchard.household["id"],
                           "market_code": market, "harvested_on": day, "grade_code": grade, "weight_kg": weight, "unit_price_vnd": price,
                           "amount_vnd": half_up(weight * price), "phi_verified_at": created, "voided": False, "void_reason": "", "recorded_by_sub": ACTOR, "created_at": created}
                    self.plan.add(f"{SCHEMA}.intake_tickets", **row)
                    row["orchard"] = orchard
                    self.tickets.append(row)
                    if rng.chance(spec["void_share"]):  # a ticket written twice or on the wrong orchard is voided with its reason
                        extra = {**{k: v for k, v in row.items() if k != "orchard"}, "id": self.uid("intake_tickets"), "voided": True, "void_reason": rng.choice(spec["void_reasons"]),
                                 "created_at": created + timedelta(minutes=rng.randint(5, 40))}
                        extra["phi_verified_at"] = extra["created_at"]
                        self.plan.add(f"{SCHEMA}.intake_tickets", **extra)

    # --- packing batches, their tickets, export lots ----------------------------------------------------------------------------------------

    def make_batches_and_lots(self) -> None:
        d, rng = self.d, self.rng.child("batches")
        spec = d["batches"]
        facility_for = {market: [f for f in self.facilities if market in f["markets"]] for market, _, _ in MARKETS}
        by_market: dict[str, list[dict]] = {}
        cutoff = self.anchor - timedelta(days=4)  # the last three days stay unpacked, everything older is in a batch of its own market
        for ticket in sorted(self.tickets, key=lambda t: (t["harvested_on"], t["orchard"].code, t["grade_code"])):
            if ticket["harvested_on"] > cutoff:
                continue
            by_market.setdefault(ticket["market_code"], []).append(ticket)
        batches = []
        for market, tickets in by_market.items():
            group: list[dict] = []
            for ticket in tickets + [None]:
                if group and (ticket is None or (ticket["harvested_on"] - group[0]["harvested_on"]).days > spec["window_days"]
                              or sum(t["weight_kg"] for t in group) + ticket["weight_kg"] > spec["max_kg"]):
                    packed = group[-1]["harvested_on"] + timedelta(days=1)
                    if packed <= self.last_day:
                        batches.append((packed, market, group))
                    group = []
                if ticket is not None:
                    group.append(ticket)
        lots = []
        for packed, market, group in sorted(batches, key=lambda b: (b[0], b[1])):
            kg_in = round(sum(t["weight_kg"] for t in group), 1)
            over = rng.chance(spec["over_threshold_share"])
            pct = rng.uniform(*spec["over_threshold_range"]) if over else min(rng.triangular(spec["shrinkage_pct"][0], spec["shrinkage_pct"][1], spec["shrinkage_pct"][2]), 7.9)
            kg_out = round(kg_in * (1 - pct / 100), 1)
            shrinkage = half_up((kg_in - kg_out) / kg_in * 10000) / 100
            reason = rng.choice(spec["over_reasons"]) if shrinkage > SHRINKAGE_THRESHOLD_PCT else ""
            facility = rng.choice(facility_for[market]) if market != "VN" else None
            batch_id = self.uid("packing_batches")
            self.plan.add(f"{SCHEMA}.packing_batches", id=batch_id, htx_code=self.htx, facility_id=facility["id"] if facility else None, market_code=market, packed_on=packed,
                          kg_in=kg_in, kg_out=kg_out, box_count=max(1, math.ceil(kg_out / spec["box_kg"][market])), box_spec=spec["box_spec"][market], shrinkage_pct=shrinkage,
                          shrinkage_reason=reason, created_by_sub=ACTOR, created_at=vn(packed, rng.randint(15, 20), rng.randint(0, 59)))
            for ticket in group:
                self.plan.add(f"{SCHEMA}.batch_tickets", htx_code=self.htx, batch_id=batch_id, ticket_id=ticket["id"])
            if market != "VN":
                lots.append({"packed": packed, "market": market, "batch": batch_id, "facility": facility, "group": group})
        counters: dict[date, int] = {}  # the plugin's own day counter is not written: a generated lot is numbered from FIRST_LOT_NUMBER, clear of real ones
        for lot in sorted(lots, key=lambda l: (l["packed"], l["market"])):
            day = min(lot["packed"] + timedelta(days=rng.randint(*d["lots"]["gap_days"])), self.last_day)
            counters[day] = counters.get(day, FIRST_LOT_NUMBER - 1) + 1
            token = self.token(rng)
            codes = sorted({t["orchard"].puc["code"] for t in lot["group"]})
            cold = "" if rng.chance(d["lots"]["no_cold_share"]) else rng.choice(d["lots"]["cold_rooms"])
            self.plan.add(f"{SCHEMA}.export_lots", id=self.uid("export_lots"), htx_code=self.htx, lot_code=lot_code(day, counters[day]), batch_id=lot["batch"],
                          market_code=lot["market"], puc_codes_snapshot=codes, phc_code_snapshot=lot["facility"]["code"], cold_room_code=cold, qr_token=token,
                          created_by_sub=ACTOR, created_at=vn(day, rng.randint(8, 17), rng.randint(0, 59)))

    def token(self, rng) -> str:
        while True:
            token = "".join(rng.choice("0123456789abcdef") for _ in range(32))
            if token not in self.tokens:
                self.tokens.add(token)
                return token

    # --- cold rooms and their sensors --------------------------------------------------------------------------------------------------------

    def make_cold_rooms(self) -> None:
        t, d = self.d["telemetry"], self.d
        created = vn(self.start - timedelta(days=300), 9)
        first = self.anchor - timedelta(days=t["days"])
        for room in d["cold_rooms"]:
            self.plan.add(f"{SCHEMA}.cold_rooms", htx_code=self.htx, code=room["code"], name=room["name"], min_temp_c=5.0, max_temp_c=8.0, active=True, created_at=created)
            self.plan.add("telemetry.assets", tenant_code=self.htx, asset_kind="cold_room", asset_code=room["code"], owner_app=PLUGIN, name=room["name"], attributes={}, active=True,
                          registered_at=created)
            rng = self.rng.child(f"cold/{room['code']}")
            day = first
            while day <= (self.anchor if self.now_hour is not None else self.last_day):
                weather = self.weather.get(day)
                for hour in range(self.now_hour + 1 if day == self.anchor else 24):
                    temperature = room["setpoint_c"] + rng.gauss(0, t["noise"])
                    if hour in t["defrost_hours"]:
                        temperature += t["defrost_rise"]
                    if t["door_hours"][0] <= hour <= t["door_hours"][1]:
                        temperature += t["door_rise"]
                    if room["code"] == t["hot_room"] and weather.t_max_c >= t["hot_tmax_c"] and t["hot_hours"][0] <= hour <= t["hot_hours"][1]:
                        temperature += t["hot_rise"]
                    humidity = min(95.0, max(80.0, rng.gauss(*t["humidity"])))
                    stamp = vn(day, hour)
                    self.plan.add("telemetry.asset_readings", htx_code=self.htx, asset_kind="cold_room", asset_code=room["code"], sensor="temperature", ts=stamp, value=round(temperature, 2), ingested_at=MARKER_TIME)
                    self.plan.add("telemetry.asset_readings", htx_code=self.htx, asset_kind="cold_room", asset_code=room["code"], sensor="humidity", ts=stamp, value=round(humidity, 1), ingested_at=MARKER_TIME)
                day += timedelta(days=1)
