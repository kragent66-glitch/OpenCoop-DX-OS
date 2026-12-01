# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Shrimp sector of the dev data generator: a year of history for the demo cooperative ST (HTX Nuôi Tôm Sóc Trăng, plugin shrimp-farm).

Reads platform/demo/reference/shrimp/{reference.json, defaults.json, weather.csv}. Writes the core households and the app_shrimp_farm
tables the plugin pages read (canals, hatcheries, drugs, ponds, stocking plans, quarantine certificates and seed batches, the feeding
log, the pond log, disease reports, water advisories, harvest schedules, joint lots with quotes and weigh tickets, harvest lots) and the
pond sensors in the telemetry tables (assets and 21 days of hourly readings).

Rules of the plugin held by construction (and checked again on the Plan by the tests): a crop lasts at most 90 days and starts inside the
stocking window; the PLANNED plans of one canal never overlap in intake; a seed batch has an approved hatchery and a certificate of that
hatchery; feed adds up to the harvested biomass times an FCR of the reference band; a drug line keeps the days of its drug and no
schedule, ticket or lot falls inside the withdrawal; a pond with an open disease report lets no water out and a blocked canal takes no
water in; a weigh ticket takes the price of the awarded buyer for its size, and a harvest lot of a joint lot is the sum of its tickets.
Not written: audit events (the history has none, spec 2.), the files behind certificates and photos (no file store here), memberships.
shortcut: crops are placed from the 10 Jan - 30 Sep stocking window of one calendar year (the year of the anchor, or the year before
for an anchor before October), so an anchor in the first half of a year gives a thinner history; upgrade when a second year is needed.
"""
import math
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from dxos_cli.demo_data import common
from dxos_cli.demo_data.common import (
    ACTOR, GeneratorError, MARKER_TIME, MARKER_TIME_SQL, People, Plan, Ref, Rng, TableSpec, VN_TZ, WeatherSeries, ascii_upper, history_days, key, marker_uuid,
    marker_where, phone, price_series, reference_root, utc_naive,
)

SECTOR = "shrimp"
PLUGIN = "shrimp-farm"
HTX = "ST"
HTX_CODES = (HTX,)
SCHEMA = "app_shrimp_farm"
OWNER_APP = PLUGIN
CANAL_CODES = ("K03", "K04", "K05", "K06", "K07", "K08")
HATCHERY_CODES = ("ST03", "CT04", "MP05", "VL06")
DRUG_CODES = ("DOXY", "IODINE", "OTC", "FLOR")
POND_LETTERS = "CDEFGH"  # one block letter per canal (seed-demo uses A and B)
FIRST_LOT_NUMBER = 501  # a generated lot is numbered from 501 on its day, clear of seed-demo's lot (1) and of what a person records, and a reset never disturbs a day counter
SENSORS = ("dissolved_oxygen", "ph", "salinity", "water_temp")

TABLE_NO = {"crop_plans": 1, "quarantine_certs": 2, "seed_batches": 3, "feedings": 4, "pond_events": 5, "disease_incidents": 6,
            "water_advisories": 7, "harvest_schedules": 8, "lot_rfqs": 9, "buyer_quotes": 10, "weigh_tickets": 11, "harvests": 12}


def _spec(name, columns, **kwargs):
    return TableSpec(f"{SCHEMA}.{name}", tuple(columns), **kwargs)


def _uuid_spec(name, columns, refs=None, casts=None, **kwargs):
    """A plugin table with a uuid id: marker uuids, found again by `reset_where`."""
    casts = {"id": "uuid", **(casts or {})}
    return _spec(name, columns, reset_where=marker_where(HTX), refs=refs or {}, casts=casts, **kwargs)


TABLES = (
    TableSpec("core.households", ("id", "name", "phone", "address", "bank_bin", "bank_account", "bank_account_name", "created_at", "updated_at",
                                  "htx_profile_id")),
    # Catalogue rows the manager can edit too (and no column to mark them by): added when absent, never deleted by a reset.
    _spec("canal_routes", ("htx_code", "code", "name", "tide_zone", "water_intake_status", "created_at"), conflict_skip=True, keep_on_reset=True),
    _spec("hatcheries", ("htx_code", "code", "name", "address", "license_no", "approved", "created_at"), conflict_skip=True, keep_on_reset=True),
    _spec("aquaculture_drugs", ("htx_code", "code", "name", "active_ingredient", "withdrawal_days", "approved", "created_at"), conflict_skip=True,
          keep_on_reset=True),
    _spec("ponds", ("htx_code", "code", "name", "area_m2", "active", "created_at", "household_id", "canal_route_code", "farming_mode",
                    "aquaculture_reg_no", "vietgap_certified", "disease_lock", "withdrawal_until", "household_user_id"), reset_col="household_id"),
    _uuid_spec("crop_plans", ("id", "htx_code", "pond_code", "season_code", "intake_from", "intake_to", "stock_on", "seed_quantity", "note", "status",
                              "created_by_sub", "created_by_name", "created_at")),
    _uuid_spec("quarantine_certs", ("id", "htx_code", "hatchery_code", "cert_no", "issued_on", "file_key", "filename", "uploaded_by_sub",
                                    "uploaded_by_name", "created_at")),
    _uuid_spec("seed_batches", ("id", "htx_code", "pond_code", "plan_id", "hatchery_code", "cert_id", "stocked_on", "post_count", "seed_size",
                                "spf_verified", "survival_pct", "created_by_sub", "created_by_name", "created_at"),
               refs={"plan_id": f"{SCHEMA}.crop_plans", "cert_id": f"{SCHEMA}.quarantine_certs"}, casts={"plan_id": "uuid", "cert_id": "uuid"}),
    _uuid_spec("feedings", ("id", "htx_code", "pond_code", "fed_on", "feed_type", "amount_kg", "recorded_by_sub", "recorded_by_name", "created_at",
                            "corrects_id", "note"), refs={"corrects_id": f"{SCHEMA}.feedings"}, casts={"corrects_id": "uuid"}),
    _uuid_spec("pond_events", ("id", "htx_code", "pond_code", "event_on", "kind", "drug_code", "withdrawal_days", "dose", "note", "recorded_by_sub",
                               "recorded_by_name", "on_behalf", "corrects_id", "created_at"),
               refs={"corrects_id": f"{SCHEMA}.pond_events"}, casts={"corrects_id": "uuid"}),
    _uuid_spec("disease_incidents", ("id", "htx_code", "pond_code", "reported_on", "symptoms", "suspected", "vet_reported", "photo_keys", "status",
                                     "reported_by_sub", "reported_by_name", "closed_by_name", "closed_on", "created_at"), casts={"photo_keys": "text[]"}),
    _uuid_spec("water_advisories", ("id", "htx_code", "canal_code", "issued_on", "intake_status", "source", "message", "created_by_name", "created_at")),
    _uuid_spec("harvest_schedules", ("id", "htx_code", "pond_code", "planned_on", "expected_g", "expected_size", "status", "created_by_name",
                                     "created_at")),
    _uuid_spec("lot_rfqs", ("id", "htx_code", "title", "harvest_on", "status", "awarded_buyer", "created_by_name", "created_at", "closed_on")),
    _spec("lot_rfq_items", ("htx_code", "rfq_id", "schedule_id"), reset_where=marker_where(HTX, "rfq_id"),
          refs={"rfq_id": f"{SCHEMA}.lot_rfqs", "schedule_id": f"{SCHEMA}.harvest_schedules"}, casts={"rfq_id": "uuid", "schedule_id": "uuid"}),
    _uuid_spec("buyer_quotes", ("id", "htx_code", "rfq_id", "buyer_name", "buyer_phone", "size_from", "size_to", "price_vnd_per_kg",
                                "created_by_name", "created_at"), refs={"rfq_id": f"{SCHEMA}.lot_rfqs"}, casts={"rfq_id": "uuid"}),
    _uuid_spec("weigh_tickets", ("id", "htx_code", "rfq_id", "pond_code", "gross_g", "ice_pct_x10", "net_g", "size_per_kg", "price_vnd_per_kg",
                                 "amount_vnd", "buyer_name", "buyer_token", "member_confirmed_at", "member_confirmed_by", "member_on_behalf",
                                 "buyer_confirmed_at", "status", "weighed_by_name", "created_at"),
               refs={"rfq_id": f"{SCHEMA}.lot_rfqs"}, casts={"rfq_id": "uuid"}),
    _uuid_spec("harvests", ("id", "htx_code", "lot_code", "pond_code", "harvested_on", "weight_kg", "size_per_kg", "created_at", "rfq_id"),
               refs={"rfq_id": f"{SCHEMA}.lot_rfqs"}, casts={"rfq_id": "uuid"}),
    # A registered pond is a catalogue row (the core and MQTT ingest own it too): kept by a reset. Readings carry a marker ingestion time
    # (the live system writes now()), so a reset deletes the generated ones and never a live reading.
    TableSpec("telemetry.assets", ("tenant_code", "asset_kind", "asset_code", "owner_app", "name", "attributes", "active", "registered_at"),
              conflict_skip=True, json_columns=("attributes",), keep_on_reset=True),
    TableSpec("telemetry.asset_readings", ("htx_code", "asset_kind", "asset_code", "sensor", "ts", "value", "ingested_at"), conflict_skip=True,
              reset_where=f"htx_code = '{HTX}' AND asset_kind = 'pond' AND ingested_at = {MARKER_TIME_SQL}"),
)


def vn(day: date, hour: int = 12, minute: int = 0) -> datetime:
    """A Vietnam wall-clock time as an aware datetime (the plugin tables hold timestamptz)."""
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=VN_TZ)


def round_half(value: float, step: float = 0.5) -> float:
    return math.floor(value / step + 0.5) * step


def net_grams(gross: int, ice_x10: int) -> int:
    """The plugin's own rule (sales.go netGrams): the ice taken off, rounding half up."""
    return (gross * (1000 - ice_x10) + 500) // 1000


def amount_vnd(net_g: int, price_per_kg: int) -> int:
    """sales.go amountVND: net weight times price per kg, rounded half up to the dong."""
    return (net_g * price_per_kg + 500) // 1000


def lot_code(harvested_on: date, number: int) -> str:
    return f"{HTX}-{harvested_on:%Y%m%d}-{number}"


def size_for_days(days: int, growth: dict, rng: Rng) -> int:
    """Count per kg of a shrimp after `days` of culture: a power curve through the reference size at 85 days."""
    weight = growth["abw_g_at_85_days"] * (days / 85) ** growth["exponent"] * rng.gauss(1.0, growth["noise"])
    return max(20, int(round(1000 / max(weight, 2.0))))


def build(htx: str, rng: Rng, anchor: date, ref: dict, defaults: dict) -> Plan:
    if htx not in HTX_CODES:
        raise GeneratorError(f"Bộ sinh tôm chỉ có cho {', '.join(HTX_CODES)}, không có cho {htx}")
    return ShrimpBuilder(htx, rng, anchor, ref, defaults).build()


@dataclass
class Crop:
    pond: dict
    number: int
    stock: date
    harvest: date  # the day the pond is harvested (nominal until aligned and cut by an incident)
    incident: dict | None = None
    channel: str = "direct"  # direct | joint
    plan_id: str = ""
    batch_id: str = ""
    hatchery: str = ""
    forced_open: bool = False
    # filled by the simulation
    biomass_kg: float = 0.0
    size: int = 0
    post_count: int = 0
    feed_total_kg: float = 0.0

    @property
    def days(self) -> int:
        return (self.harvest - self.stock).days


class ShrimpBuilder:
    def __init__(self, htx, rng, anchor, ref, defaults):
        self.htx, self.rng, self.anchor, self.ref, self.d = htx, rng, anchor, ref, defaults
        self.plan = Plan(htx, TABLES)
        self.days = history_days(anchor)
        self.start = self.days[0]
        self.last_day = anchor - timedelta(days=1)
        now = common.vn_now()  # an anchor that is today also gets the sensor hours of today up to this hour; a past anchor does not read the clock
        self.now_hour = now.hour if anchor == now.date() else None
        self.weather = WeatherSeries.load(reference_root() / SECTOR / "weather.csv")
        self.counters: dict[str, int] = {}
        self.people = People("south", rng.child("people"), defaults["khmer_share"])
        self.office = [self.people.name(unique=True) for _ in range(defaults["office_people"])]
        self.htx_ref = Ref("core.htx_profiles", (("htx_code", htx),))
        self.households: list[dict] = []
        self.ponds: list[dict] = []
        self.crops: list[Crop] = []
        self.canals: dict[str, dict] = {}
        self.incidents: list[dict] = []
        self.event_rows: list[dict] = []
        self.lot_numbers: dict[date, int] = {}
        self.tokens: set[str] = set()

    # --- helpers ---------------------------------------------------------------------------------------------------

    def uid(self, table: str) -> str:
        self.counters[table] = self.counters.get(table, 0) + 1
        return marker_uuid(self.htx, TABLE_NO[table], self.counters[table])

    def office_name(self, rng: Rng) -> str:
        return rng.choice(self.office)

    def build(self) -> Plan:
        self.make_catalogue()
        self.make_households_and_ponds()
        self.make_crop_calendar()
        self.make_incidents()
        self.make_joint_lots()
        self.make_plans_certs_batches()
        self.simulate_crops()
        self.make_feedings()
        self.make_pond_events()
        self.make_advisories()
        self.write_events()
        self.make_sales()
        self.finish_ponds()
        self.make_telemetry()
        self.plan.validate()
        return self.plan

    # --- catalogue, households, ponds ----------------------------------------------------------------------------

    def make_catalogue(self) -> None:
        d, created = self.d, vn(self.start - timedelta(days=400), 9)
        for spec in d["canals"]:
            self.canals[spec["code"]] = {**spec, "status": "OPEN", "ponds": []}
        if tuple(self.canals) != CANAL_CODES:
            raise GeneratorError("Mã tuyến kênh trong defaults.json không khớp CANAL_CODES")
        for spec in d["hatcheries"]:
            self.plan.add(f"{SCHEMA}.hatcheries", htx_code=self.htx, code=spec["code"], name=spec["name"], address=spec["address"],
                          license_no=spec["license_no"], approved=spec["approved"], created_at=created)
        for spec in d["drugs"]:
            self.plan.add(f"{SCHEMA}.aquaculture_drugs", htx_code=self.htx, code=spec["code"], name=spec["name"], active_ingredient=spec["active_ingredient"],
                          withdrawal_days=spec["withdrawal_days"], approved=spec["approved"], created_at=created)
        self.drugs = {spec["code"]: spec for spec in d["drugs"]}

    def make_households_and_ponds(self) -> None:
        rng, d = self.rng.child("households"), self.d
        count = d["household_count"][self.htx]
        per_canal = math.ceil(count / len(CANAL_CODES))
        weights = d["ponds_per_household"]
        for index in range(count):
            hid = key(self.htx, "households", index + 1)
            name = self.people.name(unique=True)
            has_bank = rng.chance(0.7)
            bank = (rng.choice(d["bank_bins"]), "".join(str(rng.randint(0, 9)) for _ in range(rng.randint(9, 13))), ascii_upper(name)) if has_bank \
                else (None, None, None)
            created = utc_naive(self.start - timedelta(days=rng.randint(400, 1800)), 9)  # a Prisma timestamp(3) column: naive UTC
            self.plan.add("core.households", id=hid, name=name, phone=phone(self.htx, 1000 + index), address=f"{rng.choice(d['hamlets'])}, {d['commune_text']}",
                          bank_bin=bank[0], bank_account=bank[1], bank_account_name=bank[2], created_at=created, updated_at=created,
                          htx_profile_id=self.htx_ref)
            household = {"id": hid, "name": name, "ponds": [], "vietgap": rng.chance(d["vietgap_share"]), "brand": rng.choice(d["feed_brands"])}
            canal_code = CANAL_CODES[index // per_canal]
            n_ponds = int(rng.weighted(list(weights), list(weights.values())))
            for _ in range(n_ponds):
                canal = self.canals[canal_code]
                number = len(canal["ponds"]) + 1
                area = int(round(rng.uniform(d["pond_area_m2"]["min"], d["pond_area_m2"]["max"]) / d["pond_area_m2"]["step"])) * d["pond_area_m2"]["step"]
                pond = {"code": f"{POND_LETTERS[CANAL_CODES.index(canal_code)]}{number:02d}", "household": household, "canal": canal_code, "area": area,
                        "created": vn(self.start - timedelta(days=rng.randint(400, 1800)), 10), "crops": [], "events": []}
                canal["ponds"].append(pond)
                household["ponds"].append(pond)
                self.ponds.append(pond)
            self.households.append(household)

    # --- crop calendar -----------------------------------------------------------------------------------------------

    def window(self) -> tuple[date, date]:
        year = self.anchor.year if self.anchor.month >= 10 else self.anchor.year - 1
        (m1, d1), (m2, d2) = self.d["stocking_window"]["from"], self.d["stocking_window"]["to"]
        return date(year, m1, d1), date(year, m2, d2)

    def crop_days(self, rng: Rng) -> int:
        spec = self.d["crop_days"]
        return int(round(rng.triangular(spec["min"], spec["max"], spec["mode"])))

    def make_crop_calendar(self) -> None:
        d = self.d
        first_allowed, last_allowed = self.window()
        first_allowed = max(first_allowed, self.start)
        for pond in self.ponds:
            rng = self.rng.child(f"calendar/{pond['code']}")
            late = rng.chance(d["late_crop_share"])
            (m1, d1), (m2, d2) = d["last_stock_windows"]["late" if late else "early"]
            year = last_allowed.year
            low, high = date(year, m1, d1), min(date(year, m2, d2), last_allowed)
            stock = low + timedelta(days=rng.randint(0, max(0, (high - low).days)))
            chain = []
            days = self.crop_days(rng)
            while stock >= first_allowed and len(chain) < d["max_crops_per_year"]:
                chain.append((stock, stock + timedelta(days=days)))
                days = self.crop_days(rng)  # the crop before this one
                stock = stock - timedelta(days=rng.randint(*d["turnaround_days"]) + days)
            for number, (stock, harvest) in enumerate(reversed(chain), start=1):
                crop = Crop(pond, number, stock, harvest)
                crop.channel = "joint" if rng.chance(d["joint_sale_share"]) else "direct"
                pond["crops"].append(crop)
                self.crops.append(crop)
        self.crops.sort(key=lambda c: (c.stock, c.pond["code"]))

    # --- incidents (decided before lots are grouped, a severe one cuts the crop short) ----------------------------------

    def make_incidents(self) -> None:
        d, rng = self.d, self.rng.child("incidents")
        types = d["incident_types"]
        for crop in self.crops:
            if not rng.chance(d["incident_rate"]):
                continue
            low, high = d["incident_window_days"]
            day_no = rng.randint(low, high)
            if crop.stock + timedelta(days=day_no) > self.last_day:
                continue
            reported = crop.stock + timedelta(days=day_no)
            eligible = [name for name, spec in types.items() if reported.month in spec["months"]]
            if not eligible:
                continue
            name = rng.weighted(eligible, [types[n]["weight"] for n in eligible])
            spec = types[name]
            if name == "RAIN_SHOCK":  # after a real heavy-rain day inside the window, else it is not a rain shock
                rainy = [crop.stock + timedelta(days=n) for n in range(15, high + 1)
                         if crop.stock + timedelta(days=n) < self.last_day and self.weather.get(crop.stock + timedelta(days=n)).precip_mm >= spec["rain_mm"]]
                if not rainy:
                    continue
                reported = rng.choice(rainy) + timedelta(days=1)
            crop.incident = {"type": name, "spec": spec, "reported": reported, "day": (reported - crop.stock).days,
                             "closed": reported + timedelta(days=rng.randint(*d["incident_close_days"])),
                             "factor": rng.uniform(*spec["yield"])}
            if spec["severe"]:
                crop.harvest = reported + timedelta(days=rng.randint(*d["emergency_harvest_after_incident_days"]))
                crop.channel = "direct"
                crop.incident["closed"] = max(crop.incident["closed"], crop.harvest + timedelta(days=1))
        # One crop still growing at the anchor with a fresh open report (the plugin's biosecurity lock has a live case).
        spec_open = d["open_incident"]
        running = [c for c in self.crops if c.harvest > self.last_day and c.incident is None and (self.last_day - c.stock).days >= 40]
        for crop in rng.sample(running, min(spec_open["crops"], len(running))):
            spec = d["incident_types"][spec_open["type"]]
            reported = self.anchor - timedelta(days=spec_open["days_before_anchor"])
            crop.incident = {"type": spec_open["type"], "spec": spec, "reported": reported, "day": (reported - crop.stock).days,
                             "closed": None, "factor": rng.uniform(*spec["yield"])}
            crop.forced_open = True

    # --- joint lots: ponds harvested within a few days go to one lot on one day ---------------------------------------------

    def make_joint_lots(self) -> None:
        group_rule = self.d["lot_group"]
        joint = sorted((c for c in self.crops if c.channel == "joint" and c.incident is None), key=lambda c: (c.harvest, c.pond["code"]))
        self.groups: list[list[Crop]] = []
        current: list[Crop] = []
        for crop in joint:
            if current and ((crop.harvest - current[0].harvest).days > group_rule["window_days"] or len(current) >= group_rule["max_ponds"]):
                self.groups.append(current)
                current = []
            current.append(crop)
        if current:
            self.groups.append(current)
        kept = []
        for group in self.groups:
            if len(group) < group_rule["min_ponds"]:
                for crop in group:
                    crop.channel = "direct"
                continue
            day = group[0].harvest  # everybody harvests on the first day: a shorter crop by at most the window, never longer
            for crop in group:
                crop.harvest = day
            kept.append(group)
        self.groups = kept

    # --- plans, certificates, seed batches ---------------------------------------------------------------------------------

    def make_plans_certs_batches(self) -> None:
        d, rng = self.d, self.rng.child("plans")
        busy: dict[str, list[tuple[date, date]]] = {code: [] for code in CANAL_CODES}
        hatcheries = list(d["hatchery_weights"])
        certs: dict[tuple[str, str], dict] = {}
        for crop in sorted(self.crops, key=lambda c: c.stock):
            pond = crop.pond
            width = rng.randint(3, 5)
            end = crop.stock - timedelta(days=rng.randint(0, 1))
            start = end - timedelta(days=width - 1)
            moved = True
            while moved:
                moved = False
                for taken_from, taken_to in busy[pond["canal"]]:
                    if start <= taken_to and taken_from <= end:
                        end = taken_from - timedelta(days=1)
                        start = end - timedelta(days=width - 1)
                        moved = True
            busy[pond["canal"]].append((start, end))
            season = f"{crop.stock.year}-V{1 if crop.stock.month <= 4 else (2 if crop.stock.month <= 8 else 3)}"
            crop.window = (start, end)
            crop.season = season
            crop.plan_id = self.uid("crop_plans")
            office = self.office_name(rng)
            density = rng.uniform(*d["density_per_m2"])
            self.plan.add(f"{SCHEMA}.crop_plans", id=crop.plan_id, htx_code=self.htx, pond_code=pond["code"], season_code=season, intake_from=start,
                          intake_to=end, stock_on=crop.stock, seed_quantity=0, note="", status="PLANNED", created_by_sub=ACTOR,
                          created_by_name=office, created_at=vn(start - timedelta(days=rng.randint(4, 14)), 9))
            crop.plan_row = self.plan.rows[f"{SCHEMA}.crop_plans"][-1]
            if rng.chance(d["cert_cancelled_plan_share"]):
                shift = timedelta(days=rng.randint(7, 14))
                self.plan.add(f"{SCHEMA}.crop_plans", id=self.uid("crop_plans"), htx_code=self.htx, pond_code=pond["code"], season_code=season,
                              intake_from=start - shift, intake_to=end - shift, stock_on=crop.stock - shift,
                              seed_quantity=int(round(pond["area"] * density / 1000) * 1000), note="Đổi lịch vì triều kém", status="CANCELLED",
                              created_by_sub=ACTOR, created_by_name=office, created_at=vn(start - shift - timedelta(days=5), 9))
            crop.hatchery = rng.weighted(hatcheries, [d["hatchery_weights"][h] for h in hatcheries])
            week = crop.stock.isocalendar()
            cert_key = (crop.hatchery, f"{week[0]}-{week[1]}")
            if cert_key not in certs:
                certs[cert_key] = {"id": self.uid("quarantine_certs"), "stocks": []}
            certs[cert_key]["stocks"].append(crop.stock)
            crop.cert = certs[cert_key]
        for (hatchery, _), cert in sorted(certs.items(), key=lambda item: min(item[1]["stocks"])):
            issued = min(cert["stocks"]) - timedelta(days=rng.randint(1, 3))
            number = len([c for c in self.plan.rows[f"{SCHEMA}.quarantine_certs"] if c["hatchery_code"] == hatchery]) + 1
            self.plan.add(f"{SCHEMA}.quarantine_certs", id=cert["id"], htx_code=self.htx, hatchery_code=hatchery,
                          cert_no=f"KD-{hatchery}-{issued:%Y%m%d}-{number:03d}", issued_on=issued, file_key=f"apps/{PLUGIN}/{self.htx}/rd/{cert['id']}.pdf",
                          filename=f"kiem-dich-{hatchery}.pdf", uploaded_by_sub=ACTOR, uploaded_by_name=self.office_name(rng),
                          created_at=vn(issued + timedelta(days=1), 9))

    # --- the simulation of each crop: yield, size, survival ------------------------------------------------------------------------

    def simulate_crops(self) -> None:
        d, rng = self.d, self.rng.child("simulate")
        for crop in self.crops:
            area, ha = crop.pond["area"], crop.pond["area"] / 10000
            crop.size = size_for_days(crop.days, d["growth"], rng)
            if crop.incident is None:  # the yield of the reference decides the biomass, the stocking follows from it
                low, high, mode = d["yield_t_per_ha"]["min"], d["yield_t_per_ha"]["max"], d["yield_t_per_ha"]["mode"]
                crop.biomass_kg = round(rng.triangular(low, high, mode) * 1000 * ha, 1)
                count = crop.biomass_kg * crop.size
                density = min(max(count / area / rng.uniform(0.62, 0.85), d["density_per_m2"][0]), d["density_per_m2"][1])
                post = max(area * density, count / 0.95)
            else:  # a disease crop: the stocking is normal and the survival is cut
                density = rng.uniform(*d["density_per_m2"])
                survival = min(0.95, rng.uniform(0.62, 0.85) * crop.incident["factor"])
                crop.biomass_kg = round(area * density * survival / crop.size, 1)
                post = area * density
            crop.post_count = int(math.ceil(post / 1000) * 1000)
            crop.plan_row["seed_quantity"] = crop.post_count
            crop.feed_total_kg = crop.biomass_kg * rng.uniform(*d["fcr"])

    # --- feeding log -----------------------------------------------------------------------------------------------------

    def make_feedings(self) -> None:
        d, rng = self.d, self.rng.child("feedings")
        rain = d["rain_feed_cut"]
        rows = f"{SCHEMA}.feedings"
        for crop in self.crops:
            days = crop.days
            household = crop.pond["household"]
            weights = []
            for n in range(1, days + 1):
                day = crop.stock + timedelta(days=n)
                weight = ((n + 5) / days) ** 1.7 * (1 + rng.uniform(-d["feed_noise_pct"], d["feed_noise_pct"]))
                if self.weather.get(day).precip_mm >= rain["precip_mm"]:
                    weight *= 1 - rain["cut"]
                if crop.incident and crop.incident["reported"] <= day <= crop.incident["reported"] + timedelta(days=2):
                    weight *= 0 if day == crop.incident["reported"] else 0.5
                weights.append(weight)
            total = sum(weights)
            cumulative, written = 0.0, 0.0
            for n, weight in enumerate(weights, start=1):
                cumulative += weight / total * crop.feed_total_kg
                day = crop.stock + timedelta(days=n)
                amount = round_half(cumulative) - written
                if day > self.last_day:
                    break
                if amount <= 0:
                    continue
                written += amount
                stage = next(label for limit, label in d["feed_stages"] if n <= limit)
                feed_type = f"Cám {household['brand']} 40% đạm {stage}"
                created = vn(day, rng.randint(7, 18), rng.randint(0, 59))
                line_id = self.uid("feedings")
                if n > 5 and day < self.last_day and rng.chance(0.012):  # a wrong line, replaced the next day by a correcting line (corrected once)
                    wrong = round_half(amount * rng.choice([0.5, 0.6, 1.5, 1.8, 2.0]))
                    self.plan.add(rows, id=line_id, htx_code=self.htx, pond_code=crop.pond["code"], fed_on=day, feed_type=feed_type, amount_kg=max(wrong, 0.5),
                                  recorded_by_sub=ACTOR, recorded_by_name=household["name"], created_at=created, corrects_id=None, note="")
                    next_day = day + timedelta(days=1)
                    self.plan.add(rows, id=self.uid("feedings"), htx_code=self.htx, pond_code=crop.pond["code"], fed_on=day, feed_type=feed_type,
                                  amount_kg=amount, recorded_by_sub=ACTOR, recorded_by_name=household["name"], created_at=vn(next_day, rng.randint(7, 18)),
                                  corrects_id=line_id, note="Đính chính số kg ghi nhầm")
                else:
                    self.plan.add(rows, id=line_id, htx_code=self.htx, pond_code=crop.pond["code"], fed_on=day, feed_type=feed_type, amount_kg=amount,
                                  recorded_by_sub=ACTOR, recorded_by_name=household["name"], created_at=created, corrects_id=None, note="")

    # --- pond log, disease reports ------------------------------------------------------------------------------------------

    def add_event(self, crop, day, kind, dose="", note="", drug=None):
        if day > self.last_day or day < self.start:
            return None
        rng = self.rng.child(f"events/{crop.pond['code']}/{day}/{kind}")
        office = rng.chance(0.3)
        row = {"id": self.uid("pond_events"), "htx_code": self.htx, "pond_code": crop.pond["code"], "event_on": day, "kind": kind,
               "drug_code": drug, "withdrawal_days": self.drugs[drug]["withdrawal_days"] if drug else None, "dose": dose, "note": note,
               "recorded_by_sub": ACTOR, "recorded_by_name": self.office_name(rng) if office else crop.pond["household"]["name"],
               "on_behalf": office, "corrects_id": None, "created_at": vn(day, rng.randint(8, 18), rng.randint(0, 59))}
        self.event_rows.append(row)
        crop.pond["events"].append(row)
        return row

    def make_pond_events(self) -> None:
        d = self.d
        for crop in self.crops:
            rng = self.rng.child(f"pond-log/{crop.pond['code']}/{crop.number}")
            start, end = crop.window
            area = crop.pond["area"]
            self.add_event(crop, start - timedelta(days=rng.randint(2, 4)), "LIME", f"Vôi nông nghiệp (CaCO3) {int(area * 0.09)} kg", "Cải tạo ao trước khi lấy nước")
            self.add_event(crop, start + timedelta(days=min(1, (end - start).days)), "WATER_IN", "Cấp nước qua lưới lọc", f"Lấy nước từ tuyến {crop.pond['canal']}")
            for n in (rng.randint(8, 12), rng.randint(22, 28)):
                self.add_event(crop, crop.stock + timedelta(days=n), "WATER_IN", "Cấp bổ sung", "Bù nước hao hụt")
            n = rng.randint(2, 4)
            while crop.stock + timedelta(days=n) < crop.harvest - timedelta(days=1):
                self.add_event(crop, crop.stock + timedelta(days=n), "PROBIOTIC", "Chế phẩm Bacillus theo nhãn", "Xử lý đáy ao")
                n += rng.randint(7, 10)
            if rng.chance(0.4):
                self.add_event(crop, crop.stock + timedelta(days=rng.randint(30, 50)), "LIME", f"Vôi CaCO3 {int(area * 0.02)} kg", "Nâng kiềm sau mưa")
            if rng.chance(0.15) and not crop.incident:
                self.add_event(crop, crop.stock + timedelta(days=rng.randint(30, 44)), "DRUG", "Povidone-iodine 1 ppm", "Sát trùng nước định kỳ", "IODINE")
            incident = crop.incident
            if incident:
                reported = incident["reported"]
                spec = incident["spec"]
                if spec["severe"]:
                    self.add_event(crop, reported + timedelta(days=1), "OTHER", "Chlorine 30 ppm", "Xử lý nước ao bệnh trước khi xả")
                elif spec.get("drug"):
                    self.add_event(crop, reported + timedelta(days=1), "DRUG", "Doxycycline 2 g/kg thức ăn, 5 ngày", "Theo đơn của thú y", spec["drug"])
                    self.add_event(crop, reported + timedelta(days=4), "DRUG", "Doxycycline 2 g/kg thức ăn, ngày 4", "Theo đơn của thú y", spec["drug"])
                if not spec["severe"]:
                    self.add_event(crop, reported + timedelta(days=2), "PROBIOTIC", "Chế phẩm Bacillus gấp đôi liều", "Ổn định môi trường")
            if crop.harvest <= self.last_day:
                drain = crop.harvest + timedelta(days=1)
                if incident and incident["closed"] and drain <= incident["closed"]:
                    drain = incident["closed"] + timedelta(days=1)  # a pond with an open report keeps its water
                self.add_event(crop, drain, "WATER_OUT", "Xả nước sau thu hoạch", "Xả qua ao lắng")
        for crop in self.crops:
            if crop.incident:
                self.make_incident_row(crop)

    def write_events(self) -> None:
        for row in sorted(self.event_rows, key=lambda r: (r["event_on"], r["pond_code"], r["kind"])):
            if not row.pop("dropped", False):
                self.plan.add(f"{SCHEMA}.pond_events", **row)

    def make_incident_row(self, crop) -> None:
        rng = self.rng.child(f"incident/{crop.pond['code']}/{crop.number}")
        spec, incident = crop.incident["spec"], crop.incident
        closed = incident["closed"]
        status = "CLOSED" if closed and closed <= self.last_day else "OPEN"
        self.plan.add(f"{SCHEMA}.disease_incidents", id=self.uid("disease_incidents"), htx_code=self.htx, pond_code=crop.pond["code"],
                      reported_on=incident["reported"], symptoms=spec["symptoms"], suspected=spec["suspected"], vet_reported=spec["severe"] or rng.chance(0.4),
                      photo_keys=[], status=status, reported_by_sub=ACTOR, reported_by_name=crop.pond["household"]["name"],
                      closed_by_name=self.office_name(rng) if status == "CLOSED" else "", closed_on=closed if status == "CLOSED" else None,
                      created_at=vn(incident["reported"], rng.randint(7, 17), rng.randint(0, 59)))
        incident["status"] = status
        self.incidents.append({"pond": crop.pond["code"], "canal": crop.pond["canal"], "reported": incident["reported"],
                               "closed": closed if status == "CLOSED" else None, "severe": spec["severe"]})

    # --- water advisories (weather and incidents), canal status ------------------------------------------------------------

    def make_advisories(self) -> None:
        d, rng = self.d, self.rng.child("advisories")
        rows = f"{SCHEMA}.water_advisories"
        source = d["advisory_source"]
        water_in = {code: [e for p in canal["ponds"] for e in p["events"] if e["kind"] == "WATER_IN"] for code, canal in self.canals.items()}
        notices: dict[str, list[tuple[date, str, str]]] = {code: [] for code in CANAL_CODES}
        for code in CANAL_CODES:
            if rng.chance(0.75):  # dry season: salinity rises on a long hot dry spell
                days = [x for x in history_days(self.anchor) if date(x.year, 2, 15) <= x <= date(x.year, 3, 31) and self.weather.get(x).t_max_c >= 33
                        and self.weather.get(x).precip_mm < 1]
                if days:
                    day = rng.choice(days)
                    notices[code].append((day, "ADVISORY", "Nắng nóng kéo dài, độ mặn kênh tăng cao: hạn chế lấy nước lúc triều kém, đo độ mặn trước khi cấp."))
                    notices[code].append((day + timedelta(days=rng.randint(10, 14)), "OPEN", "Độ mặn kênh đã giảm về mức cho phép, lấy nước lại bình thường."))
            if rng.chance(0.5):  # rainy season: three days of heavy rain
                days = [x for x in history_days(self.anchor) if 8 <= x.month <= 10 and
                        sum(self.weather.get(x - timedelta(days=n)).precip_mm for n in range(3)) >= 60]
                if days:
                    day = rng.choice(days)
                    notices[code].append((day, "ADVISORY", "Mưa lớn nhiều ngày, độ mặn và pH nước kênh dao động mạnh: kiểm tra trước khi lấy nước."))
                    notices[code].append((day + timedelta(days=rng.randint(4, 7)), "OPEN", "Nước kênh đã ổn định sau mưa."))
        for incident in self.incidents:
            if not incident["severe"]:
                continue
            code, issued = incident["canal"], incident["reported"] + timedelta(days=1)
            reopened = (incident["closed"] or self.anchor) + timedelta(days=1)
            clash = [e for e in water_in[code] if issued <= e["event_on"] < reopened]
            if any(e["note"].startswith("Lấy nước") for e in clash):  # the first filling of a crop cannot wait: only a warning
                notices[code].append((issued, "ADVISORY", "Có ao trên tuyến nghi tôm bệnh: theo dõi ao của mình, tạm không xả nước ra kênh."))
                continue
            for e in clash:  # a top-up waits for the block to end: the line is not written
                e["dropped"] = True
            notices[code].append((issued, "BLOCKED_DISEASE", "Có dịch trên tuyến: chặn lấy nước cho tới khi hết ổ bệnh."))
            if reopened <= self.last_day:
                notices[code].append((reopened, "OPEN", "Hết ổ bệnh trên tuyến, mở lại lấy nước."))
        for code, items in notices.items():
            for day, status, message in sorted(items):
                if day < self.start or day > self.last_day:
                    continue
                self.plan.add(rows, id=self.uid("water_advisories"), htx_code=self.htx, canal_code=code, issued_on=day, intake_status=status, source=source,
                              message=message, created_by_name=self.office_name(rng), created_at=vn(day, rng.randint(7, 11), rng.randint(0, 59)))
                self.canals[code]["status"] = status
            self.canals[code]["notices"] = sorted(i for i in items if self.start <= i[0] <= self.last_day)
        created = vn(self.start - timedelta(days=400), 9)
        for code, canal in self.canals.items():
            self.plan.add(f"{SCHEMA}.canal_routes", htx_code=self.htx, code=code, name=canal["name"], tide_zone=d["tide_zone"],
                          water_intake_status=canal["status"], created_at=created)

    # --- harvest schedules, joint lots, quotes, tickets, harvest lots -------------------------------------------------------------

    def price_index(self) -> dict[date, float]:
        points = [(date.fromisoformat(day), value) for day, value in self.d["size100_series"]]
        series = price_series(points, history_days(self.anchor + timedelta(days=40), 410), self.rng.child("index"), noise_pct=self.d["price_noise_pct"],
                              lo=87000, hi=105000, margin_pct=0.03)
        return {day: value / 95000 for day, value in series.items()}

    def base_price(self, size: float) -> float:
        points = sorted((int(k), v) for k, v in self.d["price_by_size_2026_12_01"].items())
        if size <= points[0][0]:
            return points[0][1]
        for (s0, p0), (s1, p1) in zip(points, points[1:]):
            if s0 <= size <= s1:
                return p0 + (p1 - p0) * (size - s0) / (s1 - s0)
        return points[-1][1]

    def make_sales(self) -> None:
        d, rng = self.d, self.rng.child("sales")
        index = self.price_index()
        buyers = [{"name": name, "phone": phone(self.htx, 5000 + n)} for n, name in enumerate(d["buyers"])]
        schedules, items = f"{SCHEMA}.harvest_schedules", f"{SCHEMA}.lot_rfq_items"
        in_lot = {id(c) for group in self.groups for c in group}
        # schedules and joint lots first (they decide the lot numbering order), then every harvest of the year in date order
        harvests: list[dict] = []
        for group in sorted(self.groups, key=lambda g: g[0].harvest):
            day = group[0].harvest
            past = day <= self.last_day
            lead = rng.randint(14, 21)
            created_schedule = day - timedelta(days=lead)
            if created_schedule > self.last_day:
                continue  # the harvest is too far ahead for a schedule to exist yet
            rfq_created = day - timedelta(days=rng.randint(8, 12))
            offered = rfq_created <= self.last_day
            schedule_ids = {}
            for crop in group:
                sid = self.uid("harvest_schedules")
                schedule_ids[id(crop)] = sid
                status = "SOLD" if past else ("OFFERED" if offered else "PLANNED")
                self.plan.add(schedules, id=sid, htx_code=self.htx, pond_code=crop.pond["code"], planned_on=day, expected_g=int(crop.biomass_kg * 1000 * rng.uniform(0.92, 1.08)),
                              expected_size=max(1, crop.size + rng.randint(-2, 2)), status=status, created_by_name=self.office_name(rng),
                              created_at=vn(created_schedule, rng.randint(7, 16)))
                if past and rng.chance(0.06):  # an earlier date for the same pond was cancelled and moved
                    self.plan.add(schedules, id=self.uid("harvest_schedules"), htx_code=self.htx, pond_code=crop.pond["code"], planned_on=day - timedelta(days=rng.randint(3, 6)),
                                  expected_g=int(crop.biomass_kg * 1000), expected_size=crop.size, status="CANCELLED", created_by_name=self.office_name(rng),
                                  created_at=vn(created_schedule - timedelta(days=1), 10))
            if not offered:
                continue
            rfq_id = self.uid("lot_rfqs")
            crops_text = len(group)
            low, high = min(c.size for c in group), max(c.size for c in group)
            title = f"Thu {day:%d/%m/%Y}: {crops_text} ao, tôm cỡ {low if low == high else f'{low}-{high}'} con/kg"
            quotes = self.make_quotes(rfq_id, day, rfq_created, group, buyers, index, rng)
            awarded = self.award(quotes, group, rng) if past else ""
            self.plan.add(f"{SCHEMA}.lot_rfqs", id=rfq_id, htx_code=self.htx, title=title, harvest_on=day, status="CLOSED" if past else "OPEN", awarded_buyer=awarded,
                          created_by_name=self.office_name(rng), created_at=vn(rfq_created, 9), closed_on=day if past else None)
            for crop in group:
                self.plan.add(items, htx_code=self.htx, rfq_id=rfq_id, schedule_id=schedule_ids[id(crop)])
            if past:
                for crop in group:
                    harvests.append({"crop": crop, "rfq": rfq_id, "buyer": awarded, "quotes": quotes})
        for crop in self.crops:
            if crop.harvest <= self.last_day and id(crop) not in in_lot:
                harvests.append({"crop": crop, "rfq": None, "buyer": None, "quotes": None})
        harvests.sort(key=lambda h: (h["crop"].harvest, h["crop"].pond["code"]))
        for item in harvests:
            self.make_harvest(item, rng)

    def make_quotes(self, rfq_id, day, created, group, buyers, index, rng):
        d = self.d
        chosen = rng.sample(buyers, 3)
        quote_day = created + timedelta(days=1)
        rows = []
        for buyer in chosen:
            factor = rng.uniform(*d["buyer_factor"])
            idx = index.get(day, 1.0)
            for low, high in d["quote_size_bands"]:
                price = int(round(self.base_price((low + high) / 2) * idx * factor / 1000) * 1000)
                row = {"id": self.uid("buyer_quotes"), "htx_code": self.htx, "rfq_id": rfq_id, "buyer_name": buyer["name"], "buyer_phone": buyer["phone"],
                       "size_from": low, "size_to": high, "price_vnd_per_kg": price, "created_by_name": self.office_name(rng),
                       "created_at": vn(min(quote_day, self.last_day), rng.randint(9, 17), rng.randint(0, 59))}
                rows.append(row)
                self.plan.add(f"{SCHEMA}.buyer_quotes", **row)
        return rows

    def price_for(self, quotes, buyer, size):
        for q in quotes:
            if q["buyer_name"] == buyer and q["size_from"] <= size <= q["size_to"]:
                return q["price_vnd_per_kg"]
        raise GeneratorError(f"Thương lái {buyer} chưa báo giá cho cỡ {size}")

    def award(self, quotes, group, rng) -> str:
        names = sorted({q["buyer_name"] for q in quotes})
        best = max(names, key=lambda n: (sum(self.price_for(quotes, n, c.size) * c.biomass_kg for c in group), n))
        return best

    def make_harvest(self, item, rng) -> None:
        crop = item["crop"]
        day = crop.harvest
        seq_key = day
        number = self.lot_numbers.get(seq_key, FIRST_LOT_NUMBER - 1) + 1
        self.lot_numbers[seq_key] = number
        crop.lot_code = lot_code(day, number)
        weight_kg, size = round(crop.biomass_kg, 1), crop.size
        if item["rfq"]:
            tickets = rng.randint(*self.d["tickets_per_pond"])
            cuts = sorted(rng.uniform(0.2, 0.8) for _ in range(tickets - 1))
            portions = [b - a for a, b in zip([0.0, *cuts], [*cuts, 1.0])]
            net_total, weighted = 0, 0
            for portion in portions:
                ice = rng.randint(*self.d["ice_pct_x10"])
                gross = max(1, int(round(crop.biomass_kg * 1000 * portion / (1 - ice / 1000))))
                net = net_grams(gross, ice)
                ticket_size = max(1, crop.size + rng.randint(-2, 2))
                price = self.price_for(item["quotes"], item["buyer"], ticket_size)
                token = self.token(rng)
                office = rng.chance(0.3)
                at = vn(day, rng.randint(8, 13), rng.randint(0, 59))
                self.plan.add(f"{SCHEMA}.weigh_tickets", id=self.uid("weigh_tickets"), htx_code=self.htx, rfq_id=item["rfq"], pond_code=crop.pond["code"], gross_g=gross,
                              ice_pct_x10=ice, net_g=net, size_per_kg=ticket_size, price_vnd_per_kg=price, amount_vnd=amount_vnd(net, price), buyer_name=item["buyer"],
                              buyer_token=token, member_confirmed_at=at + timedelta(minutes=rng.randint(5, 30)),
                              member_confirmed_by=self.office_name(rng) if office else crop.pond["household"]["name"], member_on_behalf=office,
                              buyer_confirmed_at=at + timedelta(minutes=rng.randint(5, 40)), status="OPEN", weighed_by_name=self.office_name(rng), created_at=at)
                net_total += net
                weighted += net * ticket_size
            weight_kg, size = net_total / 1000, (weighted + net_total // 2) // net_total
            crop.biomass_kg = weight_kg
            if rng.chance(0.08):  # a ticket written twice by mistake and voided before both sides confirmed it
                at = vn(day, 7, rng.randint(0, 59))
                price = self.price_for(item["quotes"], item["buyer"], size)
                self.plan.add(f"{SCHEMA}.weigh_tickets", id=self.uid("weigh_tickets"), htx_code=self.htx, rfq_id=item["rfq"], pond_code=crop.pond["code"], gross_g=520000,
                              ice_pct_x10=80, net_g=net_grams(520000, 80), size_per_kg=size, price_vnd_per_kg=price, amount_vnd=amount_vnd(net_grams(520000, 80), price),
                              buyer_name=item["buyer"], buyer_token=self.token(rng), member_confirmed_at=None, member_confirmed_by="", member_on_behalf=False,
                              buyer_confirmed_at=None, status="VOID", weighed_by_name=self.office_name(rng), created_at=at)
        crop.final_size = size
        self.plan.add(f"{SCHEMA}.harvests", id=self.uid("harvests"), htx_code=self.htx, lot_code=crop.lot_code, pond_code=crop.pond["code"], harvested_on=day,
                      weight_kg=weight_kg, size_per_kg=int(size), created_at=vn(day, rng.randint(14, 19), rng.randint(0, 59)), rfq_id=item["rfq"])

    def token(self, rng) -> str:
        while True:
            token = "".join(rng.choice("0123456789abcdef") for _ in range(32))
            if token not in self.tokens:
                self.tokens.add(token)
                return token

    # --- seed batches (after the harvests, which fix the survival) and the ponds -------------------------------------------------

    def finish_ponds(self) -> None:
        d, rng = self.d, self.rng.child("batches")
        for crop in sorted(self.crops, key=lambda c: c.stock):
            survival = None
            if crop.harvest <= self.last_day:
                survival = round(min(crop.biomass_kg * crop.final_size / crop.post_count * 100, 97.0), 2)
            batch_id = self.uid("seed_batches")
            self.plan.add(f"{SCHEMA}.seed_batches", id=batch_id, htx_code=self.htx, pond_code=crop.pond["code"], plan_id=crop.plan_id, hatchery_code=crop.hatchery,
                          cert_id=crop.cert["id"], stocked_on=crop.stock, post_count=crop.post_count, seed_size=rng.choice(["PL12", "PL13"]),
                          spf_verified=rng.chance(d["spf_verified_share"]), survival_pct=survival, created_by_sub=ACTOR, created_by_name=self.office_name(rng),
                          created_at=vn(crop.stock + timedelta(days=rng.randint(0, 2)), rng.randint(7, 16), rng.randint(0, 59)))
        locked = {i["pond"] for i in self.incidents if i["closed"] is None}
        for pond in self.ponds:
            drugs = [e["event_on"] + timedelta(days=e["withdrawal_days"]) for e in pond["events"] if e["kind"] == "DRUG"]
            household = pond["household"]
            self.plan.add(f"{SCHEMA}.ponds", htx_code=self.htx, code=pond["code"], name=f"Ao nuôi {pond['code']}", area_m2=pond["area"], active=True, created_at=pond["created"],
                          household_id=household["id"], canal_route_code=pond["canal"], farming_mode=d["farming_mode"], aquaculture_reg_no="",
                          vietgap_certified=household["vietgap"], disease_lock=pond["code"] in locked, withdrawal_until=max(drugs) if drugs else None,
                          household_user_id=None)

    # --- sensors: assets and 21 days of hourly readings -------------------------------------------------------------------------

    def make_telemetry(self) -> None:
        t, d = self.d["telemetry"], self.d
        for pond in self.ponds:
            self.plan.add("telemetry.assets", tenant_code=self.htx, asset_kind="pond", asset_code=pond["code"], owner_app=OWNER_APP, name=f"Ao nuôi {pond['code']}",
                          attributes={"area_m2": pond["area"]}, active=True, registered_at=pond["created"])
        noise = d["sensor_noise"]
        first = self.anchor - timedelta(days=t["days"])
        for pond in self.ponds:
            rng = self.rng.child(f"telemetry/{pond['code']}")
            offset = rng.uniform(-0.25, 0.25)
            pond["rain_sensitivity"] = rng.uniform(0.4, 1.0)  # an aerator that copes with rain, or not
            for crop in pond["crops"]:
                if crop.harvest < first or crop.stock > self.last_day:
                    continue
                end = min(crop.harvest, self.anchor if self.now_hour is not None else self.last_day)
                day = max(first, crop.stock + timedelta(days=1))
                while day <= end:
                    for hour in range(self.now_hour + 1 if day == self.anchor else 24):
                        self.reading_row(pond, crop, day, hour, offset, rng, t, noise)
                    day += timedelta(days=1)

    def reading_row(self, pond, crop, day, hour, offset, rng, t, noise) -> None:
        age = (day - crop.stock).days
        weather = self.weather.get(day)
        previous = self.weather.get(day - timedelta(days=1))
        heavy = (weather.precip_mm >= t["alarm_rain_mm"] and hour >= 17) or (previous.precip_mm >= t["alarm_rain_mm"] and hour <= 9) \
            or (weather.t_max_c >= t["alarm_tmax_c"] and 11 <= hour <= 16)
        shape = math.sin(2 * math.pi * (hour - 10) / 24)  # peaks at 16:00, lowest at 04:00
        dissolved = t["do_mean_start"] - t["do_mean_slope"] * age + offset + (t["do_amp_start"] + t["do_amp_slope"] * age) * shape + rng.gauss(0, noise["do"])
        ph = t["ph_mean"] + t["ph_amp"] * shape + offset / 4 + rng.gauss(0, noise["ph"])
        if heavy:
            dissolved -= t["do_rain_drop"] * pond["rain_sensitivity"] * (1.0 if age >= t["do_rain_min_day"] else 0.4)
            ph -= t["ph_rain_drop"]
        salinity = self.d["salinity_by_month"][str(day.month)] + offset * 2 + (-1.5 if previous.precip_mm >= t["alarm_rain_mm"] else 0) + rng.gauss(0, noise["salinity"])
        temperature = weather.t_mean_c + t["temp_offset"] + t["temp_amp"] * math.sin(2 * math.pi * (hour - 9) / 24) + rng.gauss(0, noise["temp"])
        stamp = vn(day, hour)
        for sensor, value in zip(SENSORS, (dissolved, ph, salinity, temperature)):
            self.plan.add("telemetry.asset_readings", htx_code=self.htx, asset_kind="pond", asset_code=pond["code"], sensor=sensor, ts=stamp, value=round(value, 2), ingested_at=MARKER_TIME)
