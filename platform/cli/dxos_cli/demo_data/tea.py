# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Tea sector of the dev data generator: a year of history for the demo cooperatives TC (Tân Cương) and LB (La Bằng).

Reads platform/demo/reference/tea/{reference.json, defaults.json, weather.csv}. Writes the core and app_tea tables the tea pages
read: households, parcels and flushes, leaf grades and daily prices, weighing tickets, input advances, journal, monthly
settlement with its ledger, roasting batches, lots with their trace, certificates, partners and sales, weather cache.
The rules of spec section 5 hold by construction (a spray is planned so that the next pick is at least the product's PHI later;
a ticket takes the price of its grade and day; a lot is made of batch outputs) and are checked again on the Plan by the tests.
Not written: market_data (a global table, not per cooperative, and its fake rows were purged on purpose by migration
20261128110000), memberships (they belong to Keycloak accounts, which the fictional households do not have).
"""
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal

from dxos_cli.demo_data.common import (
    ACTOR, GeneratorError, People, Plan, Ref, Rng, TableSpec, WeatherSeries, ascii_upper, history_days, key, key_uuid, month_end,
    parse_months, phone, price_series, reference_root, utc_naive,
)

SECTOR = "tea"
PLUGIN = None  # the tea tables belong to the core
HTX_CODES = ("TC", "LB")
HTX_NAMES = {"TC": "HTX Chè Tân Cương", "LB": "HTX Chè La Bằng"}
COMMUNE_OF = {"TC": "Tân Cương", "LB": "La Bằng"}
GRADES = ("Loại 1 (1 tôm 2 lá)", "Loại 2", "Loại 3")  # the grade names of seed.ts
DRY_GRADES = ("DINH", "TOM_NON", "MOC_CAU", "BOM", "CAM")
DRY_GRADE_LABELS = {"DINH": "Đinh", "TOM_NON": "Tôm nõn", "MOC_CAU": "Móc câu", "BOM": "Bồm", "CAM": "Cám"}
QUALITY_OF = {"DINH": "Loại 1", "TOM_NON": "Loại 1", "MOC_CAU": "Loại 2", "BOM": "Loại 2", "CAM": "Loại 3"}
PACKAGING_OF = {"DINH": "Túi hút chân không 100 g", "TOM_NON": "Túi hút chân không 250 g", "MOC_CAU": "Túi hút chân không 500 g",
                "BOM": "Bao 1 kg", "CAM": "Bao 5 kg"}
RECOVERY_BAND = (4.5, 5.0)  # the app's own band, apps/web/src/domain/processing/grades.ts
PEST_KEYWORDS = ("rầy xanh", "bọ xít muỗi", "nhện đỏ", "phồng lá", "thối búp", "đốm xám", "bọ cánh tơ")
ORGANIC_GROUPS = ("BOTANICAL", "MICROBIAL", "BIOLOGICAL")
FIRST_SEQUENCE = 501  # per-day sequence of tickets, advances, orders and lots: clear of the demo seeds (9xx) and of the app's counters


def _spec(name, columns, **kwargs):
    return TableSpec(name, tuple(columns), **kwargs)


CAST = {"parcel": 'public."ParcelStatus"', "activity": 'public."ActivityType"', "role": 'public."UserRole"', "ticket": 'public."LeafTicketStatus"',
        "input": 'public."InputKind"', "batch": 'public."ProcessingBatchStatus"', "dry": 'public."DryTeaGrade"',
        "period": 'public."SettlementStatus"', "pay": 'public."PaymentMethod"', "ledger": 'public."LedgerEntryType"',
        "lot": 'public."LotStatus"', "cert": 'public."CertificateKind"', "partner": 'public."PartnerType"', "kind": 'public."SalesKind"',
        "source": 'public."SalesSource"', "sale": 'public."SalesStatus"', "uuid": "uuid"}

TABLES = (
    _spec("core.households", ("id", "name", "phone", "address", "bank_bin", "bank_account", "bank_account_name", "created_at", "updated_at",
                              "htx_profile_id")),
    _spec("app_tea.parcels", ("id", "parcel_code", "household_id", "crop_type", "area_ha", "centroid_lat", "centroid_lng", "status",
                              "estimated_yield_per_ha", "created_at", "updated_at"),
          refs={"household_id": "core.households"}, casts={"status": CAST["parcel"]}),
    _spec("app_tea.parcel_crop_cycles", ("id", "parcel_id", "season", "sowed_at", "harvested_at", "estimated_harvest_date", "created_at"),
          refs={"parcel_id": "app_tea.parcels"}),
    _spec("app_tea.leaf_grades", ("id", "htx_profile_id", "name", "sort_order", "updated_at"), conflict_skip=True),
    _spec("app_tea.daily_leaf_prices", ("id", "htx_profile_id", "grade_id", "price_date", "price_vnd_per_kg", "published_by_id", "published_at",
                                        "updated_at"), conflict_skip=True),
    _spec("app_tea.htx_pesticide_labels", ("id", "htx_profile_id", "pesticide_product_id", "label_phi_days", "label_note", "verified_by_id",
                                           "verified_at", "updated_at"), conflict_skip=True),
    _spec("app_tea.input_items", ("id", "htx_profile_id", "name", "unit", "unit_price_vnd", "kind", "pesticide_product_id", "updated_at"),
          casts={"kind": CAST["input"]}),
    _spec("app_tea.processing_batches", ("id", "htx_profile_id", "batch_code", "processed_on", "status", "master_name", "shift", "notes",
                                         "fresh_kg", "dry_kg", "recovery_ratio", "out_of_band", "deviation_note", "created_by_id", "created_at",
                                         "finished_by_id", "finished_at"), casts={"status": CAST["batch"]}),
    _spec("app_tea.processing_batch_outputs", ("id", "batch_id", "grade", "kg"), refs={"batch_id": "app_tea.processing_batches"},
          casts={"grade": CAST["dry"]}),
    _spec("app_tea.settlement_periods", ("id", "htx_profile_id", "code", "date_from", "date_to", "status", "created_by_id", "created_by_name",
                                         "created_at", "closed_by_id", "closed_by_name", "closed_at"), casts={"status": CAST["period"]}),
    _spec("app_tea.member_settlements", ("id", "period_id", "household_id", "leaf_net_kg", "leaf_amount_vnd", "advances_vnd", "debt_in_vnd",
                                         "payable_vnd", "debt_out_vnd", "paid_at", "paid_by_id", "payment_method", "payment_ref"),
          refs={"period_id": "app_tea.settlement_periods", "household_id": "core.households"}, casts={"payment_method": CAST["pay"]}),
    _spec("app_tea.input_advances", ("id", "htx_profile_id", "advance_no", "household_id", "item_id", "quantity", "unit_price_vnd", "amount_vnd",
                                     "advanced_on", "status", "settlement_id", "created_by_id", "created_at"),
          refs={"household_id": "core.households", "item_id": "app_tea.input_items", "settlement_id": "app_tea.member_settlements"},
          casts={"status": CAST["ticket"]}),
    _spec("app_tea.fresh_leaf_tickets", ("id", "htx_profile_id", "ticket_no", "household_id", "parcel_id", "cycle_id", "grade_id", "weighed_at",
                                         "gross_kg", "deduction_pct", "net_kg", "price_vnd_per_kg", "amount_vnd", "status", "created_by_id",
                                         "settlement_id", "processing_batch_id", "created_at"),
          refs={"household_id": "core.households", "parcel_id": "app_tea.parcels", "cycle_id": "app_tea.parcel_crop_cycles",
                "settlement_id": "app_tea.member_settlements", "processing_batch_id": "app_tea.processing_batches"},
          casts={"status": CAST["ticket"]}),
    _spec("app_tea.member_ledger_entries", ("id", "htx_profile_id", "household_id", "entry_type", "amount_vnd", "settlement_id", "note",
                                            "created_by_id", "created_at"),
          refs={"household_id": "core.households", "settlement_id": "app_tea.member_settlements"}, casts={"entry_type": CAST["ledger"]}),
    _spec("app_tea.journal_entries", ("id", "parcel_id", "entry_date", "activity_type", "performed_by", "submitted_by_id", "submitted_role",
                                      "status", "approved_by_id", "approved_at", "reviewed_by_id", "notes", "cycle_id", "weather_condition",
                                      "weather_temperature", "weather_precipitation", "weather_humidity", "created_at", "updated_at"),
          refs={"parcel_id": "app_tea.parcels", "cycle_id": "app_tea.parcel_crop_cycles"},
          casts={"activity_type": CAST["activity"], "submitted_role": CAST["role"]}),
    _spec("app_tea.journal_activities", ("id", "journal_entry_id", "activity_detail", "product_name", "dosage", "withdrawal_days",
                                         "safe_harvest_date", "fresh_leaf_kg", "pesticide_product_id", "created_at"),
          refs={"journal_entry_id": "app_tea.journal_entries"}),
    _spec("app_tea.lots", ("id", "lot_code", "commodity", "quality_grade", "harvest_date", "estimated_weight_kg", "actual_weight_kg",
                           "packaging_type", "packaging_date", "total_weight_kg", "packaging_spec", "status", "public_page_data", "dry_grade",
                           "created_by_id", "created_at", "updated_at", "htx_profile_id"),
          casts={"status": CAST["lot"], "dry_grade": CAST["dry"]}, json_columns=("public_page_data",)),
    _spec("app_tea.lot_parcels", ("id", "lot_id", "parcel_id", "cycle_id"),
          refs={"lot_id": "app_tea.lots", "parcel_id": "app_tea.parcels", "cycle_id": "app_tea.parcel_crop_cycles"}),
    _spec("app_tea.lot_batch_sources", ("id", "lot_id", "output_id", "kg"),
          refs={"lot_id": "app_tea.lots", "output_id": "app_tea.processing_batch_outputs"}),
    _spec("app_tea.htx_certificates", ("id", "htx_profile_id", "kind", "number", "issuer", "issued_on", "expires_on", "scope_note", "file_key",
                                       "file_name", "file_mime", "file_size", "created_by_id", "created_at"), casts={"kind": CAST["cert"]}),
    _spec("app_tea.lot_certificates", ("id", "lot_id", "certificate_id"),
          refs={"lot_id": "app_tea.lots", "certificate_id": "app_tea.htx_certificates"}),
    _spec("app_tea.partners", ("id", "name", "partner_type", "contact_phone", "primary_commodities", "lat", "lng", "address", "htx_profile_id",
                               "created_at", "updated_at"), casts={"partner_type": CAST["partner"]}),
    _spec("app_tea.sales_orders", ("id", "htx_profile_id", "order_no", "kind", "source", "partner_id", "customer_name", "ordered_on", "due_on",
                                   "status", "total_vnd", "created_by_id", "created_at", "cancelled_by_id", "cancelled_at", "cancel_reason"),
          refs={"partner_id": "app_tea.partners"}, casts={"kind": CAST["kind"], "source": CAST["source"], "status": CAST["sale"]}),
    _spec("app_tea.sales_order_lines", ("id", "order_id", "lot_id", "net_g", "pack_count", "pack_net_g", "price_vnd_per_kg", "amount_vnd"),
          refs={"order_id": "app_tea.sales_orders", "lot_id": "app_tea.lots"}),
    _spec("app_tea.sales_payments", ("id", "order_id", "amount_vnd", "paid_on", "method", "ref", "created_by_id", "created_at"),
          refs={"order_id": "app_tea.sales_orders"}, casts={"method": CAST["pay"]}),
    _spec("app_tea.weather_cache", ("id", "parcel_id", "recorded_at", "condition", "temperature_c", "precipitation_mm", "humidity_pct", "source",
                                    "forecast_json"), reset_col="parcel_id", refs={"parcel_id": "app_tea.parcels"}, casts={"id": CAST["uuid"]},
          json_columns=("forecast_json",)),
)


@dataclass
class Flush:
    year: int
    number: int
    start: date
    end: date  # nominal last day on which a parcel is still picked
    weight_share: float
    phase: str  # early | middle | late: the leaf grade mix

    @property
    def label(self) -> str:
        return f"Lứa {self.number}/{self.year}"


def build(htx: str, rng: Rng, anchor: date, ref: dict, defaults: dict) -> Plan:
    if htx not in HTX_CODES:
        raise GeneratorError(f"Bộ sinh chè chỉ có cho {', '.join(HTX_CODES)}, không có cho {htx}")
    return TeaBuilder(htx, rng, anchor, ref, defaults).build()


def dec(tenths: int) -> Decimal:
    return Decimal(tenths) / 10


def ticket_math(gross: float, deduction: float, price: int) -> tuple[int, int]:
    """Net tenths of a kg and amount in dong, as apps/web/src/domain/weighing/ticket-math.ts (whole tenths, half up)."""
    gross_tenths, deduction_tenths = round(gross * 10), round(deduction * 10)
    net_tenths = (gross_tenths * (1000 - deduction_tenths) + 500) // 1000
    return net_tenths, (net_tenths * price + 5) // 10


def advance_amount(quantity: float, unit_price: int) -> int:
    return (round(quantity * 100) * unit_price + 50) // 100


class TeaBuilder:
    def __init__(self, htx, rng, anchor, ref, defaults):
        self.htx, self.rng, self.anchor, self.ref, self.d = htx, rng, anchor, ref, defaults
        self.plan = Plan(htx, TABLES)
        self.htx_ref = Ref("core.htx_profiles", (("htx_code", htx),))
        self.days = history_days(anchor)
        self.start = self.days[0]
        self.last_day = anchor - timedelta(days=1)
        self.weather = WeatherSeries.load(reference_root() / SECTOR / "weather.csv")
        self.counters: dict[str, int] = {}
        self.people = People("north", rng.child("people"))
        self.place = next((p for p in ref["place"] if COMMUNE_OF[htx] in p["commune"]), ref["place"][0])
        self.households: list[dict] = []
        self.parcels: list[dict] = []
        self.flushes: list[Flush] = []
        self.tickets: list[dict] = []
        self.sprays: list[dict] = []
        self.advances: list[dict] = []

    # --- helpers ---------------------------------------------------------------------------------------------------

    def new_id(self, table: str) -> str:
        self.counters[table] = self.counters.get(table, 0) + 1
        return key(self.htx, table, self.counters[table])

    def sequence_no(self, prefix_code: str, day: date) -> str:
        """`{HTX}-{PC|VT|DH}-{YYYYMMDD}-{NNN}` with NNN counting from 501 within the day."""
        stamp = f"{self.htx}-{prefix_code}-{day:%Y%m%d}"
        self.counters[stamp] = self.counters.get(stamp, FIRST_SEQUENCE - 1) + 1
        return f"{stamp}-{self.counters[stamp]:03d}"

    def at(self, day: date, hour: int, minute: int = 0) -> datetime:
        return utc_naive(day, hour, minute)

    def build(self) -> Plan:
        self.make_flush_calendar()
        self.make_households_and_parcels()
        self.make_grades_and_prices()
        self.make_catalogue_rows()
        self.make_work_plan()
        self.make_batches()
        self.make_settlements()
        self.make_lots_and_certificates()
        self.make_sales()
        self.make_weather()
        self.plan.validate()
        return self.plan

    # --- flushes ---------------------------------------------------------------------------------------------------

    def make_flush_calendar(self) -> None:
        cal, rng = self.d["flush_calendar"], self.rng.child("flushes")
        total = sum(cal["weights"])
        month, day = (int(x) for x in cal["first_start"].split("-"))
        for year in sorted({self.start.year, self.anchor.year}):
            current = date(year, month, day)
            for number in range(1, cal["count"] + 1):
                if number > 1:
                    current += timedelta(days=rng.randint(*cal["interval_days"]))
                end = current + timedelta(days=cal["spread_days"] + 8)
                if end < self.start or current > self.last_day:
                    continue
                phase = "early" if number <= 2 else ("middle" if number <= 6 else "late")
                self.flushes.append(Flush(year, number, current, end, cal["weights"][number - 1] / total, phase))

    # --- households and parcels -----------------------------------------------------------------------------------

    def make_households_and_parcels(self) -> None:
        rng, d, farm = self.rng.child("households"), self.d, self.ref["farm_structure"]
        count = d["household_count"][self.htx]
        block = farm["tan_cuong"] if self.htx == "TC" else farm["la_bang"]
        area = block["tea_area_ha"][0] if isinstance(block["tea_area_ha"], list) else block["tea_area_ha"]
        organic_count = max(2, round(count * block.get("organic_ha", 0) / area)) if block.get("organic_ha") else 0
        vietgap_count = round(count * block["vietgap_ha"] / area)
        order = list(range(count))
        rng.shuffle(order)
        classes = {}
        for position, index in enumerate(order):
            classes[index] = "organic" if position < organic_count else ("vietgap" if position < organic_count + vietgap_count else "standard")
        yields = self.ref["yield"]["fresh_leaf_t_per_ha_per_year"]
        hamlets = d["hamlets"][self.htx]
        banks = d["bank_bins"]
        phone_base = 1000
        for index in range(count):
            hid = self.new_id("households")
            name = self.people.name(unique=True)
            klass = classes[index]
            hamlet = rng.choice(hamlets)
            hamlet = hamlet if hamlet.startswith("Xóm") else f"Xóm {hamlet}"
            has_bank = rng.chance(0.7)
            bank = (rng.choice(banks), "".join(str(rng.randint(0, 9)) for _ in range(rng.randint(9, 13))), ascii_upper(name)) if has_bank else (None, None, None)
            created = self.at(self.anchor - timedelta(days=rng.randint(400, 1800)), 9)
            self.plan.add("core.households", id=hid, name=name, phone=phone(self.htx, phone_base + index), address=f"{hamlet}, xã {COMMUNE_OF[self.htx]}",
                          bank_bin=bank[0], bank_account=bank[1], bank_account_name=bank[2], created_at=created, updated_at=created,
                          htx_profile_id=self.htx_ref)
            household = {"id": hid, "name": name, "class": klass, "bank": has_bank, "parcels": [], "fertilizers": []}
            lo, hi, mode = (d["household_hectares"][k] for k in ("min", "max", "mode"))
            hectares = rng.triangular(lo, hi, mode)
            n_parcels = 1 if hectares < 0.5 else (rng.choice([1, 2]) if hectares < 0.9 else rng.choice([2, 3]))
            weights = [rng.uniform(0.6, 1.4) for _ in range(n_parcels)]
            for weight in weights:
                share = hectares * weight / sum(weights)
                parcel_ha = round(max(d["parcel_area_ha"]["min"], min(d["parcel_area_ha"]["max"], share)), 2)
                self.make_parcel(household, parcel_ha, yields, rng)
            household["fertilizers"] = [name_ for name_, plan_ in d["fertilizer_plan"].items() if rng.chance(plan_["share"])]
            self.households.append(household)

    def make_parcel(self, household: dict, hectares: float, yields: dict, rng: Rng) -> None:
        d = self.d
        pid = self.new_id("parcels")
        variety = rng.weighted(list(d["variety_share"][self.htx]), list(d["variety_share"][self.htx].values()))
        if self.htx == "TC":
            per_ha = yields["tan_cuong_survey_2026"]["viet_gap" if household["class"] != "standard" else "non_viet_gap"]
        else:
            per_ha = sum(yields["province_avg"]) / 2
        per_ha *= 1000 * (0.85 if household["class"] == "organic" else 1.0) * rng.uniform(0.88, 1.12)  # kg fresh leaf per ha per year
        number = len(self.parcels) + 1
        created = self.at(self.anchor - timedelta(days=rng.randint(400, 1800)), 10)
        parcel = {"id": pid, "code": f"{self.htx}-T{number:03d}", "household": household, "area": hectares, "variety": variety, "kg_ha_year": per_ha,
                  "cycles": {}}
        self.plan.add("app_tea.parcels", id=pid, parcel_code=parcel["code"], household_id=household["id"], crop_type=f"Chè {variety}",
                      area_ha=hectares, centroid_lat=round(self.place["lat"] + rng.uniform(-0.03, 0.03), 6),
                      centroid_lng=round(self.place["lon"] + rng.uniform(-0.04, 0.04), 6), status="TENDING",
                      estimated_yield_per_ha=round(per_ha / len(self.flush_weights()) ), created_at=created, updated_at=created)
        household["parcels"].append(parcel)
        self.parcels.append(parcel)

    def flush_weights(self) -> list[float]:
        return self.d["flush_calendar"]["weights"]

    # --- grades and prices -----------------------------------------------------------------------------------------

    def make_grades_and_prices(self) -> None:
        d, rng = self.d, self.rng.child("prices")
        self.grade_refs = {}
        for order, name in enumerate(GRADES, start=1):
            self.grade_refs[name] = Ref("app_tea.leaf_grades", (("htx_profile_id", self.htx_ref), ("name", name)))
            self.plan.add("app_tea.leaf_grades", id=self.new_id("leaf_grades"), htx_profile_id=self.htx_ref, name=name, sort_order=order,
                          updated_at=self.at(self.start, 8))
        points = [(date.fromisoformat(p["date"]), (p["min"] + p["max"]) / 2) for p in self.ref["prices"]["fresh_leaf_vnd_per_kg"]]
        seasonal = {int(month): factor for month, factor in d["fresh_price_seasonal"].items()}
        band = d["fresh_price_band_vnd"]
        self.leaf_price: dict[tuple[str, date], int] = {}
        for name in GRADES:
            ratio = d["grade_price_ratio"][name]
            # self.days stops before the anchor: the live system publishes today's price
            series = price_series([(day, value * ratio) for day, value in points], self.days, rng.child(name), seasonal=seasonal,
                                  noise_pct=d["price_noise_pct"], lo=band[0] * ratio, hi=band[1] * ratio, margin_pct=d["price_margin_pct"], step=500)
            for day, price in series.items():
                self.leaf_price[(name, day)] = price
                published = self.at(day, 6, 30)
                self.plan.add("app_tea.daily_leaf_prices", id=self.new_id("daily_leaf_prices"), htx_profile_id=self.htx_ref, grade_id=self.grade_refs[name],
                              price_date=day, price_vnd_per_kg=price, published_by_id=ACTOR, published_at=published, updated_at=published)
        self.dry_price = {}
        for grade, (low, high) in d["dry_price_band_vnd"].items():
            damped = {month: 1 + (factor - 1) * 0.5 for month, factor in seasonal.items()}
            series = price_series([(self.anchor, (low + high) / 2)], self.days, rng.child(f"dry:{grade}"), seasonal=damped, noise_pct=d["price_noise_pct"],
                                  lo=low, hi=high, margin_pct=d["price_margin_pct"], step=5000)
            for day, price in series.items():
                self.dry_price[(grade, day)] = price

    # --- catalogue, labels, input items --------------------------------------------------------------------------

    def make_catalogue_rows(self) -> None:
        d = self.d
        self.catalogue = {c["trade_name"]: c for c in d["pesticide_catalogue"]}
        verified = self.at(self.start, 8)
        for product in self.catalogue.values():
            self.plan.add("app_tea.htx_pesticide_labels", id=self.new_id("htx_pesticide_labels"), htx_profile_id=self.htx_ref,
                          pesticide_product_id=self.product_ref(product["trade_name"]), label_phi_days=product["phi_days"],
                          label_note="Thời gian cách ly theo danh mục khởi đầu (dữ liệu dev)", verified_by_id=ACTOR, verified_at=verified,
                          updated_at=verified)
        self.items = {}
        prices = d["input_prices_vnd"]
        for name in d["fertilizer_plan"]:
            self.add_item(name, "kg", prices[name], "FERTILIZER", None)
        for product in self.catalogue.values():
            self.add_item(product["trade_name"], "gói" if product["group"] == "MICROBIAL" else "chai", prices[product["group"]], "PESTICIDE", product["trade_name"])

    def product_ref(self, trade_name: str) -> Ref:
        return Ref("app_tea.pesticide_products", (("trade_name", trade_name),))

    def add_item(self, name, unit, price, kind, product) -> None:
        item = {"id": self.new_id("input_items"), "name": name, "unit": unit, "price": price}
        self.plan.add("app_tea.input_items", id=item["id"], htx_profile_id=self.htx_ref, name=name, unit=unit, unit_price_vnd=price, kind=kind,
                      pesticide_product_id=self.product_ref(product) if product else None, updated_at=self.at(self.start, 8))
        self.items[name] = item

    # --- work on the parcels: picks, sprays, fertilising ---------------------------------------------------------

    def pest_windows(self) -> list[tuple[str, set, list]]:
        windows = []
        for pest in self.ref["pests_diseases"]:
            lowered = pest["name"].lower()
            keyword = next((k for k in PEST_KEYWORDS if k in lowered), None)
            months = parse_months(pest["months"])
            products = [c for c in self.catalogue.values() if keyword and keyword in c["targets"]]
            if keyword and months and products:
                windows.append((pest["name"].split(" (")[0], months, products))
        return windows

    def make_work_plan(self) -> None:
        rng, cal = self.rng.child("work"), self.d["flush_calendar"]
        windows = self.pest_windows()
        self.events = []  # journal events: (day, kind, parcel, payload)
        for parcel in self.parcels:
            prow = rng.child(parcel["id"])
            trips_by_flush = self.plan_trips(parcel, prow, cal)
            self.make_cycles(parcel, trips_by_flush)
            self.plan_sprays(parcel, prow, trips_by_flush, windows)
            self.plan_fertilizing(parcel, prow)
            self.make_tickets(parcel, trips_by_flush, prow)
        self.make_journal()

    def plan_trips(self, parcel, rng, cal) -> dict:
        out = {}
        for flush in self.flushes:
            kg = parcel["area"] * parcel["kg_ha_year"] * flush.weight_share * rng.uniform(0.85, 1.15)
            n = max(cal["trips"][0], min(cal["trips"][1], round(kg / rng.uniform(*cal["trip_kg"]))))
            weights = [rng.uniform(0.7, 1.3) for _ in range(n)]
            day = flush.start + timedelta(days=rng.randint(0, cal["spread_days"]))
            trips = []
            for weight in weights:
                if self.start <= day <= self.last_day:
                    trips.append((day, round(kg * weight / sum(weights), 1)))
                day += timedelta(days=rng.randint(1, 3))
            if trips:
                out[flush.label] = trips
        return out

    def make_cycles(self, parcel, trips_by_flush) -> None:
        for flush in self.flushes:
            trips = trips_by_flush.get(flush.label)
            open_now = flush.start <= self.last_day <= flush.end
            if not trips and not open_now:
                continue
            first = trips[0][0] if trips else None
            closed = bool(trips) and not open_now
            cid = self.new_id("parcel_crop_cycles")
            start = max(flush.start, self.start)
            self.plan.add("app_tea.parcel_crop_cycles", id=cid, parcel_id=parcel["id"], season=flush.label, sowed_at=self.at(start, 7),
                          harvested_at=self.at(trips[-1][0], 17) if closed else None, estimated_harvest_date=self.at(first, 7) if first else None,
                          created_at=self.at(start, 7))
            parcel["cycles"][flush.label] = {"id": cid, "start": start, "end": trips[-1][0] if trips else None}

    def plan_sprays(self, parcel, rng, trips_by_flush, windows) -> None:
        household = parcel["household"]
        flush_trips = [(f, trips_by_flush[f.label]) for f in self.flushes if f.label in trips_by_flush]
        gaps = []
        for index, (flush, trips) in enumerate(flush_trips):
            nxt = flush_trips[index + 1][1][0][0] if index + 1 < len(flush_trips) else None
            gaps.append((trips[-1][0] + timedelta(days=1), nxt))
        if flush_trips and flush_trips[0][1][0][0] - self.start > timedelta(days=15):
            gaps.insert(0, (self.start, flush_trips[0][1][0][0]))
        for low, next_pick in gaps:
            high = (next_pick - timedelta(days=8)) if next_pick else self.last_day
            if high < low or not rng.chance(self.d["spray_probability"]):
                continue
            for _ in range(6):
                day = low + timedelta(days=rng.randint(0, (high - low).days))
                options = [(pest, products) for pest, months, products in windows if day.month in months]
                if not options:
                    continue
                pest, products = rng.choice(options)
                if household["class"] == "organic":
                    products = [p for p in products if p["group"] in ORGANIC_GROUPS]
                if not products:
                    continue
                product = rng.choice(products)
                if next_pick and day + timedelta(days=product["phi_days"]) > next_pick:
                    continue
                unit = "kg/ha" if product["trade_name"].split()[-1].endswith(("WP", "WG")) else "lít/ha"
                spray = {"day": day, "parcel": parcel, "product": product, "pest": pest, "dose": f"{rng.uniform(0.3, 1.0):.1f} {unit}".replace(".", ",")}
                self.sprays.append(spray)
                self.events.append((day, "spray", parcel, spray))
                if rng.chance(self.d["advance_share"]):
                    self.add_advance(parcel, product["trade_name"], max(1, round(parcel["area"] * 1.5 + 0.49)), day - timedelta(days=rng.randint(1, 5)), rng)
                break

    def plan_fertilizing(self, parcel, rng) -> None:
        for name in parcel["household"]["fertilizers"]:
            plan_ = self.d["fertilizer_plan"][name]
            for year in range(self.start.year, self.anchor.year + 1):
                for month in plan_["months"]:
                    day = date(year, month, rng.randint(3, 20))
                    if not (self.start <= day <= self.last_day):
                        continue
                    kg_ha = rng.uniform(*plan_["kg_per_ha"])
                    self.events.append((day, "fertilize", parcel, {"item": name, "kg_ha": kg_ha}))
                    if rng.chance(self.d["advance_share"]):
                        self.add_advance(parcel, name, round(parcel["area"] * kg_ha, 2), day - timedelta(days=rng.randint(2, 10)), rng)

    def add_advance(self, parcel, item_name, quantity, day, rng) -> None:
        if day < self.start:
            return
        item = self.items[item_name]
        amount = advance_amount(quantity, item["price"])
        row = {"id": self.new_id("input_advances"), "household": parcel["household"], "day": day, "amount": amount, "settlement": None}
        self.plan.add("app_tea.input_advances", id=row["id"], htx_profile_id=self.htx_ref, advance_no=self.sequence_no("VT", day),
                      household_id=parcel["household"]["id"], item_id=item["id"], quantity=Decimal(str(quantity)), unit_price_vnd=item["price"],
                      amount_vnd=amount, advanced_on=day, status="VALID", settlement_id=None, created_by_id=ACTOR, created_at=self.at(day, 8))
        row["row"] = self.plan.rows["app_tea.input_advances"][-1]
        self.advances.append(row)

    def make_tickets(self, parcel, trips_by_flush, rng) -> None:
        mix = self.d["leaf_grade_mix"]
        deductions = self.d["ticket_deduction_pct"]
        for flush in self.flushes:
            cycle = parcel["cycles"].get(flush.label)
            for day, gross in trips_by_flush.get(flush.label, []):
                grade = rng.weighted(GRADES, mix[flush.phase])
                price = self.leaf_price[(grade, day)]
                deduction = rng.choice(deductions)
                net_tenths, amount = ticket_math(gross, deduction, price)
                weighed = self.at(day, 5, 30) + timedelta(minutes=rng.randint(0, 270))
                ticket = {"id": self.new_id("fresh_leaf_tickets"), "parcel": parcel, "household": parcel["household"], "day": day, "flush": flush,
                          "grade": grade, "net_tenths": net_tenths, "amount": amount, "price": price, "cycle": cycle, "weighed": weighed,
                          "settlement": None, "batch": None}
                self.plan.add("app_tea.fresh_leaf_tickets", id=ticket["id"], htx_profile_id=self.htx_ref, ticket_no=self.sequence_no("PC", day),
                              household_id=parcel["household"]["id"], parcel_id=parcel["id"], cycle_id=cycle["id"] if cycle else None,
                              grade_id=self.grade_refs[grade], weighed_at=weighed, gross_kg=dec(round(gross * 10)), deduction_pct=dec(round(deduction * 10)),
                              net_kg=dec(net_tenths), price_vnd_per_kg=price, amount_vnd=amount, status="VALID", created_by_id=ACTOR,
                              settlement_id=None, processing_batch_id=None, created_at=weighed)
                ticket["row"] = self.plan.rows["app_tea.fresh_leaf_tickets"][-1]
                self.tickets.append(ticket)
                self.events.append((day, "harvest", parcel, {"gross": gross, "ticket": ticket}))

    # --- journal ---------------------------------------------------------------------------------------------------

    def cycle_at(self, parcel, day):
        best = None
        for flush in self.flushes:
            cycle = parcel["cycles"].get(flush.label)
            if cycle and cycle["start"] <= day:
                best = cycle
        return best

    def make_journal(self) -> None:
        rng = self.rng.child("journal")
        for day, kind, parcel, payload in sorted(self.events, key=lambda e: (e[0], e[2]["id"], e[1])):
            weather = self.weather.get(day)
            household = parcel["household"]
            stamp = self.at(day, 17, rng.randint(0, 59))
            recent = (self.anchor - day).days <= 3
            pending = recent and rng.chance(0.3)
            activity = {"spray": "SPRAYING", "fertilize": "FERTILIZING", "harvest": "HARVEST"}[kind]
            eid = self.new_id("journal_entries")
            cycle = self.cycle_at(parcel, day)
            self.plan.add("app_tea.journal_entries", id=eid, parcel_id=parcel["id"], entry_date=self.at(day, 6, rng.randint(0, 59)), activity_type=activity,
                          performed_by=household["name"], submitted_by_id=None, submitted_role="FARMER",
                          status="PENDING_APPROVAL" if pending else "APPROVED", approved_by_id=None if pending else ACTOR,
                          approved_at=None if pending else min(stamp + timedelta(hours=14), self.at(self.last_day, 23, 59)), reviewed_by_id=None if pending else ACTOR, notes=None,
                          cycle_id=cycle["id"] if cycle else None, weather_condition=weather.label_vi, weather_temperature=weather.t_mean_c,
                          weather_precipitation=weather.precip_mm, weather_humidity=weather.rh_mean_pct, created_at=stamp, updated_at=stamp)
            columns = dict(activity_detail="", product_name=None, dosage=None, withdrawal_days=None, safe_harvest_date=None, fresh_leaf_kg=None,
                           pesticide_product_id=None)
            if kind == "spray":
                product = payload["product"]
                columns.update(activity_detail=f"Phun trừ {payload['pest']}", product_name=product["trade_name"], dosage=payload["dose"],
                               withdrawal_days=product["phi_days"], safe_harvest_date=self.at(day + timedelta(days=product["phi_days"]), 0),
                               pesticide_product_id=self.product_ref(product["trade_name"]))
            elif kind == "fertilize":
                columns.update(activity_detail=f"Bón {payload['item']}", product_name=payload["item"], dosage=f"{round(payload['kg_ha'])} kg/ha")
            else:
                gross = payload["gross"]
                columns.update(activity_detail=f"Hái một tôm hai lá, {gross:.0f} kg búp tươi".replace(".", ","), fresh_leaf_kg=gross)
            self.plan.add("app_tea.journal_activities", id=self.new_id("journal_activities"), journal_entry_id=eid, created_at=stamp, **columns)

    # --- roasting batches ------------------------------------------------------------------------------------------

    def make_batches(self) -> None:
        d, rng = self.d, self.rng.child("batches")
        masters = [self.people.name() for _ in range(d["batch_masters"])]
        ratios = d["fresh_dry_ratio"]
        shares = d["dry_grade_shares"]
        self.batches = []
        groups: dict[tuple[date, str], list] = {}
        for ticket in self.tickets:
            if ticket["day"] <= self.anchor - timedelta(days=3):
                groups.setdefault((ticket["day"], ticket["household"]["class"]), []).append(ticket)
        per_day: dict[date, int] = {}
        for (day, klass), tickets in sorted(groups.items()):
            fresh_tenths = sum(t["net_tenths"] for t in tickets)
            out_of_band = rng.chance(ratios["out_of_band_share"])
            ratio = rng.uniform(*(ratios["out_of_band_range"] if out_of_band else ratios["band"]))
            dry_tenths = max(1, round(fresh_tenths / ratio))
            real_ratio = round(fresh_tenths / dry_tenths, 2)
            out_of_band = not (RECOVERY_BAND[0] <= real_ratio <= RECOVERY_BAND[1])
            per_day[day] = per_day.get(day, 0) + 1
            bid = self.new_id("processing_batches")
            finished = self.at(day, 16)
            self.plan.add("app_tea.processing_batches", id=bid, htx_profile_id=self.htx_ref, batch_code=f"{self.htx}-MS-{day:%Y%m%d}-{per_day[day]:02d}",
                          processed_on=day, status="FINISHED", master_name=rng.choice(masters), shift=rng.choice(["Ca sáng", "Ca chiều"]), notes=None,
                          fresh_kg=dec(fresh_tenths), dry_kg=dec(dry_tenths), recovery_ratio=Decimal(str(real_ratio)), out_of_band=out_of_band,
                          deviation_note="Lá non nhiều nước, tỉ lệ khô cao hơn bình thường" if out_of_band else None, created_by_id=ACTOR,
                          created_at=self.at(day, 12), finished_by_id=ACTOR, finished_at=finished)
            outputs, remaining = [], dry_tenths
            for position, grade in enumerate(DRY_GRADES):
                tenths = remaining if position == len(DRY_GRADES) - 1 else max(0, min(remaining, round(dry_tenths * shares[grade] * rng.uniform(0.8, 1.2))))
                remaining -= tenths
                if tenths > 0:
                    oid = self.new_id("processing_batch_outputs")
                    self.plan.add("app_tea.processing_batch_outputs", id=oid, batch_id=bid, grade=grade, kg=dec(tenths))
                    outputs.append({"id": oid, "grade": grade, "tenths": tenths})
            batch = {"id": bid, "day": day, "class": klass, "tickets": tickets, "outputs": outputs, "fresh_tenths": fresh_tenths, "dry_tenths": dry_tenths,
                     "ratio": real_ratio, "code": self.plan.rows["app_tea.processing_batches"][-1]["batch_code"],
                     "master": self.plan.rows["app_tea.processing_batches"][-1]["master_name"], "out_of_band": out_of_band, "flush": tickets[0]["flush"]}
            for ticket in tickets:
                ticket["batch"] = batch
                ticket["row"]["processing_batch_id"] = bid
            self.batches.append(batch)

    # --- monthly settlement and ledger --------------------------------------------------------------------------

    def make_settlements(self) -> None:
        rng = self.rng.child("settlement")
        balance: dict[str, int] = {}
        unpaid: dict[str, int] = {}
        month_start = date(self.start.year, self.start.month, 1)
        periods = []
        while month_start <= self.last_day:
            last = month_end(month_start)
            if last <= self.last_day:
                periods.append((max(month_start, self.start), last))
            month_start = last + timedelta(days=1)
        active = []
        for date_from, date_to in periods:
            tickets = [t for t in self.tickets if date_from <= t["day"] <= date_to]
            advances = [a for a in self.advances if date_from <= a["day"] <= date_to]
            if tickets or advances:
                active.append((date_from, date_to, tickets, advances))
        for index, (date_from, date_to, tickets, advances) in enumerate(active):
            recent = index == max((i for i, a in enumerate(active) if a[2]), default=-1)  # the last period with leaf: only the latest closed period still has payouts waiting
            closed_day = min(date_to + timedelta(days=1), self.last_day)
            closed_at = self.at(closed_day, 9) if closed_day > date_to else self.at(date_to, 23)
            pid = self.new_id("settlement_periods")
            code = f"{self.htx}-QT-{date_to:%Y%m%d}"
            self.plan.add("app_tea.settlement_periods", id=pid, htx_profile_id=self.htx_ref, code=code, date_from=date_from, date_to=date_to, status="CLOSED",
                          created_by_id=ACTOR, created_by_name="Dữ liệu dev", created_at=self.at(date_from, 8), closed_by_id=ACTOR,
                          closed_by_name="Dữ liệu dev", closed_at=closed_at)
            households = {}
            for t in tickets:
                households.setdefault(t["household"]["id"], {"household": t["household"], "tickets": [], "advances": []})["tickets"].append(t)
            for a in advances:
                households.setdefault(a["household"]["id"], {"household": a["household"], "tickets": [], "advances": []})["advances"].append(a)
            for hid, line in sorted(households.items()):
                leaf_tenths = sum(t["net_tenths"] for t in line["tickets"])
                leaf = sum(t["amount"] for t in line["tickets"])
                adv = sum(a["amount"] for a in line["advances"])
                outstanding = balance.get(hid, 0) - unpaid.get(hid, 0)
                net = leaf - adv + outstanding
                payable, debt_out, debt_in = max(net, 0), max(-net, 0), max(-outstanding, 0)
                lid = self.new_id("member_settlements")
                pay_day = closed_day + timedelta(days=rng.randint(1, 6))
                paid = payable > 0 and pay_day <= self.last_day and not (recent and rng.chance(0.35))
                bank = line["household"]["bank"]
                self.plan.add("app_tea.member_settlements", id=lid, period_id=pid, household_id=hid, leaf_net_kg=dec(leaf_tenths), leaf_amount_vnd=leaf,
                              advances_vnd=adv, debt_in_vnd=debt_in, payable_vnd=payable, debt_out_vnd=debt_out, paid_at=self.at(pay_day, 10) if paid else None,
                              paid_by_id=ACTOR if paid else None, payment_method=("TRANSFER" if bank else "CASH") if paid else None,
                              payment_ref=f"CK {code}" if paid and bank else None)
                for t in line["tickets"]:
                    t["settlement"] = lid
                    t["row"]["settlement_id"] = lid
                for a in line["advances"]:
                    a["settlement"] = lid
                    a["row"]["settlement_id"] = lid
                if leaf > 0:
                    self.add_ledger(hid, "LEAF_CREDIT", leaf, lid, None, closed_at)
                if adv > 0:
                    self.add_ledger(hid, "INPUT_DEBIT", -adv, lid, None, closed_at)
                balance[hid] = balance.get(hid, 0) + leaf - adv
                if paid:
                    self.add_ledger(hid, "PAYOUT", -payable, lid, f"CK {code}" if bank else None, self.at(pay_day, 10))
                    balance[hid] -= payable
                elif payable > 0:
                    unpaid[hid] = unpaid.get(hid, 0) + payable

    def add_ledger(self, household_id, entry_type, amount, settlement_id, note, created) -> None:
        self.plan.add("app_tea.member_ledger_entries", id=self.new_id("member_ledger_entries"), htx_profile_id=self.htx_ref, household_id=household_id,
                      entry_type=entry_type, amount_vnd=amount, settlement_id=settlement_id, note=note, created_by_id=ACTOR, created_at=created)

    # --- lots, trace, certificates ---------------------------------------------------------------------------------

    def make_lots_and_certificates(self) -> None:
        d = self.d
        self.certificates = {}
        cert_defs = {"VIETGAP": ("VietGAP", "Chứng nhận VietGAP chè (dữ liệu dev, không phải chứng nhận thật)"),
                     "ORGANIC": ("hữu cơ", "Chứng nhận hữu cơ (dữ liệu dev, không phải chứng nhận thật)")}
        for kind, (label, note) in cert_defs.items():
            if kind == "ORGANIC" and self.htx != "LB":
                continue
            conf = d["certificates"][kind]
            issued = self.anchor - timedelta(days=conf["issued_days_before"])
            cid = self.new_id("htx_certificates")
            self.plan.add("app_tea.htx_certificates", id=cid, htx_profile_id=self.htx_ref, kind=kind, number=f"{kind[:2]}-{self.htx}-{issued.year}-001",
                          issuer="Tổ chức chứng nhận (dữ liệu dev)", issued_on=issued, expires_on=issued + timedelta(days=conf["valid_days"]), scope_note=note,
                          file_key=f"para/{self.htx}/Certificates/rd-{kind.lower()}.pdf", file_name=f"{label}-{self.htx}.pdf", file_mime="application/pdf",
                          file_size=48_000, created_by_id=ACTOR, created_at=self.at(issued, 9))
            self.certificates[kind] = cid
        # The board counts dry stock as output kg minus what lots took, so the newest outputs (7-11% of a grade's year, about 2-4 weeks)
        # are left out of every lot: they are loose dry tea in the workshop, not yet packed.
        lrng = self.rng.child("unlotted")
        unlotted = set()
        for grade in DRY_GRADES:
            newest = sorted(((b["day"], o) for b in self.batches for o in b["outputs"] if o["grade"] == grade), key=lambda x: x[0], reverse=True)
            need, got = sum(o["tenths"] for _, o in newest) * lrng.uniform(0.07, 0.11), 0
            for _, output in newest:
                if got >= need:
                    break
                unlotted.add(output["id"])
                got += output["tenths"]
        groups: dict[tuple[str, str, str], list] = {}
        for batch in self.batches:
            for output in batch["outputs"]:
                if output["id"] in unlotted:
                    continue
                groups.setdefault((batch["flush"].label, batch["class"], output["grade"]), []).append((batch, output))
        self.lots = []
        per_day: dict[date, int] = {}
        for (label, klass, grade), sources in sorted(groups.items(), key=lambda kv: (max(b["day"] for b, _ in kv[1]), kv[0])):
            tenths = sum(o["tenths"] for _, o in sources)
            if tenths < 50:
                continue
            harvest = max(b["day"] for b, _ in sources)
            per_day[harvest] = per_day.get(harvest, 0) + 1
            age = (self.anchor - harvest).days
            status = "QR_EXPORTED" if age > 60 else ("READY" if age > 20 else "DRAFT")
            lid = self.new_id("lots")
            code = f"{self.htx}-CHE-{harvest:%Y%m%d}-{FIRST_SEQUENCE - 1 + per_day[harvest]:03d}"
            kg = float(dec(tenths))
            lot = {"id": lid, "code": code, "grade": grade, "class": klass, "label": label, "harvest": harvest, "tenths": tenths, "sources": sources,
                   "status": status}
            parcels = {}
            for batch, _ in sources:
                for ticket in batch["tickets"]:
                    parcels.setdefault(ticket["parcel"]["id"], (ticket["parcel"], ticket["cycle"]))
            lot["parcels"] = parcels
            row = self.plan.add("app_tea.lots", id=lid, lot_code=code, commodity="Chè", quality_grade=QUALITY_OF[grade], harvest_date=self.at(harvest, 12),
                                estimated_weight_kg=round(kg * 1.02, 1), actual_weight_kg=kg, packaging_type=PACKAGING_OF[grade],
                                packaging_date=self.at(harvest + timedelta(days=1), 9), total_weight_kg=kg, packaging_spec=PACKAGING_OF[grade],
                                status=status, public_page_data=None, dry_grade=grade, created_by_id=ACTOR,
                                created_at=self.at(harvest + timedelta(days=1), 9), updated_at=self.at(harvest + timedelta(days=1), 9),
                                htx_profile_id=self.htx_ref)
            lot["row"] = row
            for parcel, cycle in parcels.values():
                self.plan.add("app_tea.lot_parcels", id=self.new_id("lot_parcels"), lot_id=lid, parcel_id=parcel["id"], cycle_id=cycle["id"] if cycle else None)
            for _, output in sources:
                self.plan.add("app_tea.lot_batch_sources", id=self.new_id("lot_batch_sources"), lot_id=lid, output_id=output["id"], kg=dec(output["tenths"]))
            certificate = self.certificates.get("ORGANIC" if klass == "organic" else "VIETGAP") if klass != "standard" else None
            if certificate:
                self.plan.add("app_tea.lot_certificates", id=self.new_id("lot_certificates"), lot_id=lid, certificate_id=certificate)
                lot["certificate"] = certificate
            if status == "QR_EXPORTED":
                row["public_page_data"] = self.snapshot(lot)
            self.lots.append(lot)

    def safe_dates(self, parcel_id, until: date) -> list[date]:
        return [s["day"] + timedelta(days=s["product"]["phi_days"]) for s in self.sprays if s["parcel"]["id"] == parcel_id and s["day"] <= until]

    def snapshot(self, lot) -> dict:
        """The trace snapshot of an exported lot, the shape of LotTraceData in apps/web/src/domain/entities/lot-trace-data.ts."""
        iso = lambda value: value.isoformat() + "Z"  # noqa: E731
        window_start = min(b["day"] for b, _ in lot["sources"]) - timedelta(days=40)
        parcels = [p for p, _ in lot["parcels"].values()]
        journal = sorted(((s["day"], s["parcel"]["household"]["name"], s) for s in self.sprays
                          if s["parcel"]["id"] in lot["parcels"] and window_start <= s["day"] <= lot["harvest"]), key=lambda x: x[0])[:30]
        safe = [d for p in parcels for d in self.safe_dates(p["id"], lot["harvest"])]
        batches = []
        intake = []
        for batch, output in lot["sources"]:
            batches.append({"batch_code": batch["code"], "processed_on": batch["day"].isoformat(), "master_name": batch["master"],
                            "fresh_kg": float(dec(batch["fresh_tenths"])), "dry_kg": float(dec(batch["dry_tenths"])), "recovery_ratio": batch["ratio"],
                            "out_of_band": batch["out_of_band"], "grade": lot["grade"], "kg_in_lot": float(dec(output["tenths"])),
                            "ticket_count": len(batch["tickets"]), "parcel_codes": sorted({t["parcel"]["code"] for t in batch["tickets"]})})
            for t in batch["tickets"]:
                later = [d for d in self.safe_dates(t["parcel"]["id"], t["day"]) if d <= t["day"]]
                intake.append({"parcel_code": t["parcel"]["code"], "cycle_label": t["flush"].label, "weighed_on": t["day"].isoformat(),
                               "net_kg": float(dec(t["net_tenths"])), "safe_on": max(later).isoformat() if later else None})
        certificates = []
        if lot.get("certificate"):
            row = next(r for r in self.plan.rows["app_tea.htx_certificates"] if r["id"] == lot["certificate"])
            certificates.append({"id": row["id"], "kind": row["kind"], "number": row["number"], "issuer": row["issuer"],
                                 "issued_on": row["issued_on"].isoformat(), "expires_on": row["expires_on"].isoformat(), "file_key": row["file_key"],
                                 "revoked_at": None})
        return {"lot_code": lot["code"], "commodity": "Chè", "quality_grade": QUALITY_OF[lot["grade"]], "status": "QR_EXPORTED",
                "packaging_date": iso(self.at(lot["harvest"] + timedelta(days=1), 9)), "packaging_spec": PACKAGING_OF[lot["grade"]],
                "total_weight_kg": float(dec(lot["tenths"])), "qr_image_url": None, "created_at": iso(self.at(lot["harvest"] + timedelta(days=1), 9)),
                "is_harvest_safe": True, "latest_safe_harvest_date": iso(self.at(max(safe), 0)) if safe else None,
                "parcels": [{"parcel_code": p["code"], "area_ha": p["area"], "household_name": p["household"]["name"], "crop_type": f"Chè {p['variety']}",
                             "status": "TENDING"} for p in parcels],
                "journal_summaries": [{"entry_date": iso(self.at(day, 6)), "activity_type": "SPRAYING", "performed_by": name, "approved_by_id": ACTOR,
                                       "activity_detail": f"Phun trừ {s['pest']}", "product_name": s["product"]["trade_name"], "dosage": s["dose"],
                                       "withdrawal_days": s["product"]["phi_days"]} for day, name, s in journal],
                "certificate_keys": [], "htx_name": HTX_NAMES[self.htx], "dry_grade": lot["grade"], "batches": batches, "intake": intake,
                "certificates": certificates}

    # --- partners and sales ------------------------------------------------------------------------------------------

    def make_sales(self) -> None:
        d, rng = self.d, self.rng.child("sales")
        split = d["sale_split"]
        partners = []
        for item in d["partners"]:
            pid = self.new_id("partners")
            created = self.at(self.start, 9)
            self.plan.add("app_tea.partners", id=pid, name=item["name"], partner_type=item["type"], contact_phone=phone(self.htx, 5000 + len(partners)),
                          primary_commodities=["Chè"], lat=item["lat"], lng=item["lng"], address=item["city"], htx_profile_id=self.htx_ref,
                          created_at=created, updated_at=created)
            partners.append(pid)
        customers = People("north", rng.child("customers"))
        # shortcut: stock and receivables shares are fixed here, not in defaults.json; move them there if they need tuning per sector.
        # Per grade 3-6% of the year's output stays in unsold lots (newest first); the un-lotted outputs add 7-11% (see make_lots_and_certificates).
        targets = {}
        for grade in DRY_GRADES:
            lots = sorted((l for l in self.lots if l["grade"] == grade), key=lambda l: l["harvest"], reverse=True)
            keep = sum(l["tenths"] for l in lots) * 100 * rng.uniform(0.03, 0.06)
            for lot in lots:
                lot_g = lot["tenths"] * 100
                held = min(lot_g, keep)
                keep -= held
                targets[lot["id"]] = (lot_g - held) * (0.97 if held == 0 else 1.0)
        for lot in self.lots:
            if lot["status"] == "DRAFT":
                continue
            target_g = targets[lot["id"]]
            sold_g = 0
            while sold_g < target_g - 500:
                remaining = lot["tenths"] * 100 - sold_g
                day = min(self.last_day, lot["harvest"] + timedelta(days=rng.randint(2, 70)))
                if lot["grade"] != "CAM" and rng.chance(split["retail_share"]):
                    pack_g = rng.choice(split["retail_packs_g"])
                    packs = rng.randint(1, 8)
                    if pack_g * packs > remaining:
                        break
                    net_g = pack_g * packs
                    sold_g += net_g
                    kg_price = int(self.dry_price[(lot["grade"], max(day, self.start))] * 1.25)
                    pack_price = max(10_000, round(kg_price * pack_g / 1000 / 1000) * 1000)
                    self.add_order(lot, "RETAIL", None, customers.name(), day, net_g, packs, pack_g, None, packs * pack_price, rng)
                else:
                    grams = min(remaining, int(rng.uniform(*split["wholesale_kg"][lot["grade"]]) * 1000))
                    grams = grams // 1000 * 1000 or min(remaining, 1000)
                    sold_g += grams
                    price = int(self.dry_price[(lot["grade"], max(day, self.start))] * d["wholesale_discount"] // 1000 * 1000)
                    self.add_order(lot, "WHOLESALE", rng.choice(partners), None, day, grams, None, None, price, (grams * price + 500) // 1000, rng)

    def add_order(self, lot, kind, partner, customer, day, net_g, packs, pack_g, price, amount, rng) -> None:
        split = self.d["sale_split"]
        cancelled = rng.chance(split["cancel_share"])
        oid = self.new_id("sales_orders")
        due = day + timedelta(days=rng.choice([15, 30])) if kind == "WHOLESALE" else None
        created = self.at(day, 10)
        self.plan.add("app_tea.sales_orders", id=oid, htx_profile_id=self.htx_ref, order_no=self.sequence_no("DH", day), kind=kind, source="CORE",
                      partner_id=partner, customer_name=customer, ordered_on=day, due_on=due, status="CANCELLED" if cancelled else "CONFIRMED",
                      total_vnd=amount, created_by_id=ACTOR, created_at=created, cancelled_by_id=ACTOR if cancelled else None,
                      cancelled_at=created + timedelta(hours=5) if cancelled else None, cancel_reason="Khách đổi ý" if cancelled else None)
        self.plan.add("app_tea.sales_order_lines", id=self.new_id("sales_order_lines"), order_id=oid, lot_id=lot["id"], net_g=net_g, pack_count=packs,
                      pack_net_g=pack_g, price_vnd_per_kg=price, amount_vnd=amount)
        if cancelled:
            return
        order_no = self.plan.rows["app_tea.sales_orders"][-1]["order_no"]
        if kind == "RETAIL":
            self.add_payment(oid, amount, day, "CASH", None, rng)
        elif due <= self.last_day:
            if rng.chance(0.93):  # most wholesale orders are paid within their terms
                self.add_payment(oid, amount, due + timedelta(days=rng.randint(-12, 3)), "TRANSFER", f"CK {order_no}", rng)
        elif rng.chance(0.4):  # not yet due: some buyers pay early
            self.add_payment(oid, amount, day + timedelta(days=rng.randint(3, 14)), "TRANSFER", f"CK {order_no}", rng)

    def add_payment(self, order_id, amount, day, method, ref, rng) -> None:
        day = max(day, self.start)
        order_day = next(r["ordered_on"] for r in self.plan.rows["app_tea.sales_orders"] if r["id"] == order_id)
        day = min(self.last_day, max(day, order_day))
        self.plan.add("app_tea.sales_payments", id=self.new_id("sales_payments"), order_id=order_id, amount_vnd=amount, paid_on=day, method=method, ref=ref,
                      created_by_id=ACTOR, created_at=self.at(day, 11))

    # --- weather -----------------------------------------------------------------------------------------------------

    def make_weather(self) -> None:
        cfg = self.d["weather"]
        recent = self.days[-cfg["recent_days"]:]
        for index, parcel in enumerate(self.parcels):
            days = self.days if index < cfg["full_year_parcels"] else recent
            for day in days:
                w = self.weather.get(day)
                forecast = None
                if day == days[-1]:
                    ahead = [self.weather.get(self.anchor + timedelta(days=i)) for i in range(7)]
                    forecast = {"time": [(self.anchor + timedelta(days=i)).isoformat() for i in range(7)], "temperature_2m_max": [a.t_max_c for a in ahead],
                                "temperature_2m_min": [a.t_min_c for a in ahead], "precipitation_sum": [a.precip_mm for a in ahead],
                                "weather_code": [int(a.wmo_code) for a in ahead]}
                self.plan.add("app_tea.weather_cache", id=key_uuid(self.htx, "weather_cache", len(self.plan.rows["app_tea.weather_cache"]) + 1),
                              parcel_id=parcel["id"], recorded_at=self.at(day, 12), condition=w.wmo_code, temperature_c=w.t_mean_c,
                              precipitation_mm=w.precip_mm, humidity_pct=w.rh_mean_pct, source="open-meteo", forecast_json=forecast)
