# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Lychee sector of the dev data generator: a year of history for the demo cooperative LN (Phượng Sơn), plugin `lychee-orchard`.

Reads platform/demo/reference/lychee/{reference.json, defaults.json}. Writes the core households and the app_lychee_orchard tables:
blocks, the spray products, spray logs, export batches and harvest lots. Tables and columns come from miniapps/lychee-orchard/
migrations/001_init.sql; the rules from rules.go (the PHI gate `phiClearOn`, `breachedLots`, `closeProblem`, `maxLotsPerBatch`).

Rules that hold by construction, and are checked again on the Plan by the tests:
- the PHI gate: a spray is only made when its date plus its PHI is not after the block's first harvest, so every lot has
  harvested_on >= max(sprayed_on + phi_days) over all non-void sprays of its block (a spray after a harvest would flag the lot,
  so there is none), and phi_breach is false everywhere;
- harvests only in May-July, early varieties first, main crop later;
- a batch for the United States or Australia carries all four irradiation fields, at least 0.4 kGy (400 Gy; the plugin stores kGy);
- at most 40 lots in a batch; every batch is CLOSED, as a past season's batches are.
Not written: prices (the plugin has no price table).
"""
from datetime import date, datetime, timedelta

from dxos_cli.demo_data.common import (
    VN_TZ, GeneratorError, People, Plan, Ref, Rng, TableSpec, ascii_upper, history_days, key, key_uuid, phone, utc_naive,
)

SECTOR = "lychee"
PLUGIN = "lychee-orchard"
HTX_CODES = ("LN",)
COMMUNE = "phường Phượng Sơn"
SCHEMA = "app_lychee_orchard"
MAX_LOTS_PER_BATCH = 40  # rules.go maxLotsPerBatch


def _spec(name, columns, **kwargs):
    return TableSpec(name, tuple(columns), **kwargs)


TABLES = (
    _spec("core.households", ("id", "name", "phone", "address", "bank_bin", "bank_account", "bank_account_name", "created_at", "updated_at",
                              "htx_profile_id")),
    _spec(f"{SCHEMA}.orchard_blocks", ("htx_code", "code", "name", "household_id", "household_user_id", "area_m2", "tree_count", "variety",
                                       "puc_code", "globalgap_cert_no", "created_at"),
          reset_col="household_id", refs={"household_id": "core.households"}),
    # A catalogue row the plugin shares (unique per name): inserted when absent, never deleted by a reset (htx_code never starts with rd_).
    _spec(f"{SCHEMA}.spray_products", ("htx_code", "name", "active_ingredient", "phi_days", "approved", "created_at"),
          reset_col="htx_code", conflict_skip=True),
    _spec(f"{SCHEMA}.spray_logs", ("id", "htx_code", "block_code", "sprayed_on", "product_id", "dose_amount", "dose_unit", "tanks", "phi_days",
                                   "recorded_by_sub", "recorded_by_name", "voided_at", "voided_by_sub", "void_reason", "created_at"),
          reset_col="recorded_by_sub", refs={"product_id": f"{SCHEMA}.spray_products"}, casts={"id": "uuid", "product_id": "uuid"}),
    _spec(f"{SCHEMA}.export_batches", ("htx_code", "batch_code", "market", "packhouse_code", "status", "irradiation_facility", "irradiated_on",
                                       "irradiation_dose_kgy", "irradiation_cert_no", "created_by_sub", "created_by_name", "created_at",
                                       "closed_at", "closed_by_sub"),
          reset_col="created_by_sub"),
    _spec(f"{SCHEMA}.harvest_lots", ("htx_code", "lot_code", "block_code", "harvested_on", "quantity_kg", "puc_code", "globalgap_cert_no",
                                     "phi_clear_from", "phi_breach", "export_batch_code", "source", "recorded_by_sub", "recorded_by_name",
                                     "approved_by_sub", "created_at"),
          reset_col="recorded_by_sub"),
)


def build(htx: str, rng: Rng, anchor: date, ref: dict, defaults: dict) -> Plan:
    if htx not in HTX_CODES:
        raise GeneratorError(f"Bộ sinh vải thiều chỉ có cho {', '.join(HTX_CODES)}, không có cho {htx}")
    return LycheeBuilder(htx, rng, anchor, ref, defaults).build()


def season_year(anchor: date) -> int:
    """The year of the latest harvest season that has ended before the anchor (the harvest is May-July)."""
    return anchor.year if anchor >= date(anchor.year, 8, 1) else anchor.year - 1


def month_day(text: str, year: int) -> date:
    month, day = (int(x) for x in text.split("-"))
    return date(year, month, day)


class LycheeBuilder:
    def __init__(self, htx, rng, anchor, ref, defaults):
        self.htx, self.rng, self.anchor, self.d = htx, rng, anchor, defaults
        self.plan = Plan(htx, TABLES)
        self.htx_ref = Ref("core.htx_profiles", (("htx_code", htx),))
        self.start = history_days(anchor)[0]
        self.last_day = anchor - timedelta(days=1)
        self.year = season_year(anchor)
        self.place = ref["place"]
        self.people = People("north", rng.child("people"))
        self.counters: dict[str, int] = {}
        self.households: list[dict] = []
        self.blocks: list[dict] = []
        self.catalogue: dict[str, dict] = {}
        self.lots: list[dict] = []

    def new_id(self, table: str) -> str:
        self.counters[table] = self.counters.get(table, 0) + 1
        return key(self.htx, table, self.counters[table])

    def at(self, day: date, hour: int, minute: int = 0) -> datetime:
        return datetime(day.year, day.month, day.day, hour, minute, tzinfo=VN_TZ)  # the plugin tables are timestamptz

    def build(self) -> Plan:
        self.make_households_and_blocks()
        self.make_products()
        self.make_harvest_days()
        self.make_sprays()
        self.make_lots()
        self.make_batches()
        self.plan.validate()
        return self.plan

    # --- households and blocks ---------------------------------------------------------------------------------------

    def make_households_and_blocks(self) -> None:
        rng, d = self.rng.child("households"), self.d
        count = d["household_count"][self.htx]
        per = d["blocks_per_household"]
        area, density, codes = d["block_area_m2"], d["tree_density_per_ha"], d["puc_and_ggn"]
        names = d["block_names"]
        number = 0
        for index in range(count):
            hid = self.new_id("households")
            name = self.people.name(unique=True)
            hamlet = rng.choice(d["hamlets"])
            has_bank = rng.chance(0.7)
            bank = (rng.choice(d["bank_bins"]), "".join(str(rng.randint(0, 9)) for _ in range(rng.randint(9, 13))), ascii_upper(name)) if has_bank else (None, None, None)
            created = utc_naive(self.anchor - timedelta(days=rng.randint(400, 1800)), 9)
            self.plan.add("core.households", id=hid, name=name, phone=phone(self.htx, 1000 + index), address=f"{hamlet}, {COMMUNE}",
                          bank_bin=bank[0], bank_account=bank[1], bank_account_name=bank[2], created_at=created, updated_at=created,
                          htx_profile_id=self.htx_ref)
            household = {"id": hid, "name": name, "blocks": []}
            puc = codes["puc_format"].format(n=codes["puc_first"] + index)
            ggn = codes["ggn_format"].format(n=codes["ggn_first"] + index) if rng.chance(codes["ggn_household_share"]) else ""
            for _ in range(rng.weighted(per["counts"], per["weights"])):
                number += 1
                m2 = int(round(rng.uniform(area["min"], area["max"]) / area["step"]) * area["step"])
                early = rng.chance(d["early_variety_share"])
                block = {"code": f"K{number:02d}", "household": household, "area_m2": m2, "early": early, "puc": puc, "ggn": ggn}
                block["trees"] = int(round(m2 / 10000 * rng.uniform(*density)))
                self.plan.add(f"{SCHEMA}.orchard_blocks", htx_code=self.htx, code=block["code"], name=f"{rng.choice(names)} {number}", household_id=hid,
                              household_user_id=None, area_m2=m2, tree_count=block["trees"],
                              variety=d["varieties"]["early" if early else "main"], puc_code=puc, globalgap_cert_no=ggn,
                              created_at=self.at(self.anchor - timedelta(days=rng.randint(400, 1800)), 10))
                household["blocks"].append(block)
                self.blocks.append(block)
            self.households.append(household)

    # --- products ----------------------------------------------------------------------------------------------------

    def make_products(self) -> None:
        for product in self.d["spray_products"]:
            if product["phi_days"] < self.d["phi_policy"]["min_days"]:
                raise GeneratorError(f"PHI của {product['name']} thấp hơn mức tối thiểu của chính sách")
            self.catalogue[product["name"]] = product
            self.plan.add(f"{SCHEMA}.spray_products", htx_code=self.htx, name=product["name"], active_ingredient=product["active_ingredient"],
                          phi_days=product["phi_days"], approved=True, created_at=self.at(self.start, 8))

    def product_ref(self, name: str) -> Ref:
        return Ref(f"{SCHEMA}.spray_products", (("htx_code", self.htx), ("name", name)))

    # --- harvest days and sprays ---------------------------------------------------------------------------------------

    def make_harvest_days(self) -> None:
        rng, d = self.rng.child("harvest-days"), self.d
        picking = d["picking_days_per_block"]
        for block in self.blocks:
            low, high = d["first_harvest_window"]["early" if block["early"] else "main"]
            first, last = month_day(low, self.year), month_day(high, self.year)
            begin = first + timedelta(days=rng.randint(0, (last - first).days))
            extra = rng.sample(range(1, picking["span_days"] + 1), rng.randint(*picking["count"]) - 1)
            block["days"] = [begin] + sorted(begin + timedelta(days=n) for n in extra)
            block["first_harvest"] = begin

    def make_sprays(self) -> None:
        rng, d = self.rng.child("sprays"), self.d
        tanks_cfg = d["tank_litres"]["m2_per_tank"]
        for block in self.blocks:
            household = block["household"]
            if rng.chance(d["unsprayed_block_share"]):
                continue
            for program in d["spray_programme"]:
                if not rng.chance(program["share"]):
                    continue
                product = self.catalogue[rng.choice(program["products"])]
                begin, end = month_day(program["from"], self.year), month_day(program["to"], self.year)
                day = begin + timedelta(days=rng.randint(0, (end - begin).days))
                for number in range(program["count"]):
                    if number:
                        day += timedelta(days=rng.randint(*program["gap_days"]))
                    if day + timedelta(days=product["phi_days"]) > block["first_harvest"]:
                        break  # the farmer stops spraying before the waiting period would reach the harvest
                    if day >= self.start:
                        self.add_spray(block, household, product, day, rng, tanks_cfg)
            if rng.chance(d["voided_spray_share"]):  # a spray written on the wrong block and voided: it would breach the gate if it counted
                product = self.catalogue[rng.choice(list(self.catalogue))]
                day = block["first_harvest"] - timedelta(days=rng.randint(0, 5))
                self.add_spray(block, household, product, day, rng, tanks_cfg, void_reason="Ghi nhầm khối, đã ghi lại ở khối đúng")

    def add_spray(self, block, household, product, day, rng, tanks_cfg, void_reason=None) -> None:
        low, high = product["dose"]
        record = self.plan.add(f"{SCHEMA}.spray_logs", id=key_uuid(self.htx, "spray_logs", len(self.plan.rows[f"{SCHEMA}.spray_logs"]) + 1),
                               htx_code=self.htx, block_code=block["code"], sprayed_on=day, product_id=self.product_ref(product["name"]),
                               dose_amount=round(rng.uniform(low, high), 1), dose_unit=product["unit"],
                               tanks=max(1, round(block["area_m2"] / rng.uniform(*tanks_cfg))), phi_days=product["phi_days"],
                               recorded_by_sub=household["id"], recorded_by_name=household["name"],
                               voided_at=self.at(day + timedelta(days=1), 9) if void_reason else None,
                               voided_by_sub=household["id"] if void_reason else None, void_reason=void_reason,
                               created_at=self.at(day, 8, rng.randint(0, 59)))
        if not void_reason:
            until = day + timedelta(days=product["phi_days"])
            block["clear_from"] = max(until, block.get("clear_from", until))

    # --- lots --------------------------------------------------------------------------------------------------------

    def make_lots(self) -> None:
        rng, d = self.rng.child("lots"), self.d
        yields = d["yield_kg_per_ha"]
        for block in self.blocks:
            household = block["household"]
            per_ha = min(yields["max"], max(yields["min"], rng.gauss(yields["mean"], yields["sd"])))
            total = per_ha * block["area_m2"] / 10000
            weights = [rng.uniform(0.5, 1.5) for _ in block["days"]]
            for day, weight in zip(block["days"], weights):
                if day > self.last_day:
                    continue
                kilos = max(d["min_lot_kg"], int(round(total * weight / sum(weights))))
                lot = {"code": f"{block['code']}-{day:%y%m%d}-1", "block": block, "day": day, "kg": kilos, "batch": None}
                self.lots.append(lot)

    def make_batches(self) -> None:
        rng, export = self.rng.child("batches"), self.d["export"]
        irradiation = self.d["irradiation"]
        by_day: dict[date, list[dict]] = {}
        for lot in self.lots:
            if not rng.chance(export["domestic_share"]):
                by_day.setdefault(lot["day"], []).append(lot)
        markets, weights = list(export["market_weights"]), list(export["market_weights"].values())
        batches: dict[str, dict] = {}
        for day in sorted(by_day):
            pool = by_day[day][:]
            rng.shuffle(pool)
            groups = []
            globalgap = [lot for lot in pool if lot["block"]["ggn"]]
            if globalgap and rng.chance(export["eu_share_of_globalgap_days"]):
                groups.append(("EU", globalgap[:MAX_LOTS_PER_BATCH]))
                pool = [lot for lot in pool if lot not in groups[0][1]]
            while pool:
                size = min(rng.randint(*export["batch_lots"]), MAX_LOTS_PER_BATCH)
                groups.append((rng.weighted(markets, weights), pool[:size]))
                pool = pool[size:]
            for number, (market, lots) in enumerate(groups, start=1):
                code = f"{self.htx}-XK-{day:%Y%m%d}-{number}"
                batches[code] = self.add_batch(code, market, lots, day, rng, irradiation)
        # lots are written after their batches so a reset (children first) and the insert order both hold
        for lot in self.lots:
            block, household = lot["block"], lot["block"]["household"]
            self.plan.add(f"{SCHEMA}.harvest_lots", htx_code=self.htx, lot_code=lot["code"], block_code=block["code"], harvested_on=lot["day"],
                          quantity_kg=lot["kg"], puc_code=block["puc"], globalgap_cert_no=block["ggn"], phi_clear_from=block.get("clear_from"),
                          phi_breach=False, export_batch_code=lot["batch"], source="form", recorded_by_sub=household["id"],
                          recorded_by_name=household["name"], approved_by_sub=None, created_at=self.at(lot["day"], 17, rng.randint(0, 59)))

    def add_batch(self, code, market, lots, day, rng, irradiation) -> dict:
        facility = on = dose = cert = None
        if market in ("US", "AU") or (market == "JP" and rng.chance(irradiation["jp_share"])):
            low, high = irradiation["dose_kgy"]
            wait = rng.randint(*irradiation["days_after_harvest"])
            facility, on = irradiation["facilities"][market], day + timedelta(days=wait)
            dose, cert = round(rng.uniform(low, high), 3), f"CX-{on:%y%m}-{rng.randint(1, 9999):04d}"
        closed = (on or day) + timedelta(days=1)
        owner = self.new_id("export_batches")
        for lot in lots:
            lot["batch"] = code
        self.plan.add(f"{SCHEMA}.export_batches", htx_code=self.htx, batch_code=code, market=market,
                      packhouse_code=f"PH-{rng.randint(1, self.d['export']['packhouses']):03d}", status="CLOSED", irradiation_facility=facility,
                      irradiated_on=on, irradiation_dose_kgy=dose, irradiation_cert_no=cert, created_by_sub=owner,
                      created_by_name="Cán bộ HTX", created_at=self.at(day, 15), closed_at=self.at(closed, 16), closed_by_sub=owner)
        return {"code": code}
