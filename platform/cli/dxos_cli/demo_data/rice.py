# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Rice sector of the dev data generator: a year of history for the demo cooperative MX (Ngọc Tố), plugin `rice-coop`.

Reads platform/demo/reference/rice/{reference.json, defaults.json, weather.csv}. Writes the core households and the
app_rice_coop tables: plots, seasons, plantings, the six stages of each planting, inputs, AWD water readings and harvest lots.
Tables and columns come from miniapps/rice-coop/migrations; the rules from rules.go (`stageDates`, the date and value bounds),
store.go (a planting creates its six stages and marks SOWING done; a lot marks HARVEST done on the first lot's day).

Rules that hold by construction, and are checked again on the Plan by the tests:
- two seasons: the one sown in the latest September before the anchor (open, mid-crop at the anchor) and the one before it
  (CLOSED after its last harvest, nothing written in it later: the plugin refuses plantings, inputs and lots in a CLOSED season);
- the six stages are the ones `stageDates` gives from the sowing day and the duration; SOWING is done on the sowing day;
- one AWD reading per plot per day; the level falls to -15 cm and the next day the field is flooded again; from panicle
  initiation to ripening (flowering in the middle) the field stays flooded;
- lots start after the planted ripening stage is done, and no pesticide is applied within its waiting period of the first lot.
"""
from datetime import date, datetime, timedelta

from dxos_cli.demo_data.common import (
    VN_TZ, GeneratorError, People, Plan, Ref, Rng, TableSpec, WeatherSeries, ascii_upper, key, key_uuid, phone, reference_root, utc_naive,
)

SECTOR = "rice"
PLUGIN = "rice-coop"
HTX_CODES = ("MX",)
COMMUNE = "xã Ngọc Tố"
SCHEMA = "app_rice_coop"
STAGES = ("SOWING", "TILLERING", "PANICLE", "FLOWERING", "RIPENING", "HARVEST")


def _spec(name, columns, **kwargs):
    return TableSpec(name, tuple(columns), **kwargs)


TABLES = (
    _spec("core.households", ("id", "name", "phone", "address", "bank_bin", "bank_account", "bank_account_name", "created_at", "updated_at",
                              "htx_profile_id")),
    _spec(f"{SCHEMA}.plots", ("htx_code", "code", "name", "household_id", "household_user_id", "area_m2", "awd_enrolled", "rotation",
                              "shrimp_pond_code", "created_at"),
          reset_col="household_id", refs={"household_id": "core.households"}),
    # A season belongs to the cooperative, not to a household: inserted when absent, never deleted by a reset (htx_code never starts with rd_).
    _spec(f"{SCHEMA}.seasons", ("htx_code", "code", "name", "sow_from", "sow_to", "status", "created_at"), reset_col="htx_code", conflict_skip=True),
    _spec(f"{SCHEMA}.plantings", ("htx_code", "season_code", "plot_code", "variety", "duration_days", "sowed_on", "shrimp_season_code",
                                  "created_by_sub", "created_by_name", "created_at"), reset_col="created_by_sub"),
    # A stage has no key of its own: it goes with the planting of a generated household.
    _spec(f"{SCHEMA}.stages", ("htx_code", "season_code", "plot_code", "stage", "planned_on", "done_on", "reminded_on"),
          reset_where=f"(htx_code, season_code, plot_code) IN (SELECT htx_code, season_code, plot_code FROM {SCHEMA}.plantings "
                      "WHERE starts_with(created_by_sub, %s))"),
    _spec(f"{SCHEMA}.input_logs", ("id", "htx_code", "season_code", "plot_code", "applied_on", "kind", "product", "amount", "unit",
                                   "recorded_by_sub", "recorded_by_name", "created_at"), reset_col="recorded_by_sub", casts={"id": "uuid"}),
    _spec(f"{SCHEMA}.water_readings", ("id", "htx_code", "plot_code", "measured_on", "level_cm", "photo_key", "source", "recorded_by_sub",
                                       "recorded_by_name", "approved_by_sub", "created_at"), reset_col="recorded_by_sub", casts={"id": "uuid"}),
    _spec(f"{SCHEMA}.harvest_lots", ("htx_code", "lot_code", "season_code", "plot_code", "harvested_on", "weight_kg", "moisture_pct",
                                     "recorded_by_sub", "recorded_by_name", "created_at"), reset_col="recorded_by_sub"),
)


def build(htx: str, rng: Rng, anchor: date, ref: dict, defaults: dict) -> Plan:
    if htx not in HTX_CODES:
        raise GeneratorError(f"Bộ sinh lúa chỉ có cho {', '.join(HTX_CODES)}, không có cho {htx}")
    return RiceBuilder(htx, rng, anchor, ref, defaults).build()


def stage_dates(sowed_on: date, duration_days: int) -> list[tuple[str, date]]:
    """The crop calendar, as `stageDates` in miniapps/rice-coop/rules.go (offsets in days from the sowing)."""
    n = duration_days
    offsets = (0, 20, n - 50, n - 30, n - 15, n)
    return [(stage, sowed_on + timedelta(days=offset)) for stage, offset in zip(STAGES, offsets)]


def month_day(text: str, year: int) -> date:
    month, day = (int(x) for x in text.split("-"))
    return date(year, month, day)


def daterange(first: date, last: date):
    for offset in range((last - first).days + 1):
        yield first + timedelta(days=offset)


class RiceBuilder:
    def __init__(self, htx, rng, anchor, ref, defaults):
        self.htx, self.rng, self.anchor, self.d = htx, rng, anchor, defaults
        self.plan = Plan(htx, TABLES)
        self.htx_ref = Ref("core.htx_profiles", (("htx_code", htx),))
        self.last_day = anchor - timedelta(days=1)
        self.place = ref["place"]
        self.weather = WeatherSeries.load(reference_root() / SECTOR / "weather.csv")
        self.first_weather = min(self.weather.rows)
        self.people = People("south", rng.child("people"), khmer_share=defaults["khmer_share"])
        self.counters: dict[str, int] = {}
        self.plots: list[dict] = []
        self.seasons: list[dict] = []
        self.lot_numbers: dict[str, int] = {}

    def new_id(self, table: str) -> str:
        self.counters[table] = self.counters.get(table, 0) + 1
        return key(self.htx, table, self.counters[table])

    def at(self, day: date, hour: int, minute: int = 0) -> datetime:
        return datetime(day.year, day.month, day.day, hour, minute, tzinfo=VN_TZ)  # the plugin tables are timestamptz

    def weather_of(self, day: date):
        """weather.csv starts on 2025-11-30; the sowing weeks before it take the same days a year later (the rainy season)."""
        return self.weather.get(day.replace(year=day.year + 1) if day < self.first_weather else day)

    def build(self) -> Plan:
        self.make_households_and_plots()
        self.make_seasons()
        for season in self.seasons:
            self.make_season_rows(season)
        self.plan.validate()
        return self.plan

    # --- households and plots ----------------------------------------------------------------------------------------

    def make_households_and_plots(self) -> None:
        rng, d = self.rng.child("households"), self.d
        cfg, rotation = d["household_hectares"], d["rotation"]
        per, area = d["plots_per_household"], d["plot_area_m2"]
        plot_number, pond_number = 4, rotation["pond_first"] - 1  # R05 and A03 on: the seed demo has R1-R4 and A1-A2
        for index in range(d["household_count"][self.htx]):
            hid = self.new_id("households")
            name = self.people.name(unique=True)
            hamlet = rng.choice(d["hamlets"])
            has_bank = rng.chance(0.7)
            bank = (rng.choice(d["bank_bins"]), "".join(str(rng.randint(0, 9)) for _ in range(rng.randint(9, 13))), ascii_upper(name)) if has_bank else (None, None, None)
            created = utc_naive(self.anchor - timedelta(days=rng.randint(400, 1800)), 9)
            self.plan.add("core.households", id=hid, name=name, phone=phone(self.htx, 1000 + index), address=f"{hamlet}, {COMMUNE}",
                          bank_bin=bank[0], bank_account=bank[1], bank_account_name=bank[2], created_at=created, updated_at=created,
                          htx_profile_id=self.htx_ref)
            household = {"id": hid, "name": name}
            hectares = rng.triangular(cfg["min"], cfg["max"], cfg["mode"])
            count = rng.weighted(per["counts"], per["weights"])
            shares = [rng.uniform(0.7, 1.3) for _ in range(count)]
            for share in shares:
                plot_number += 1
                m2 = hectares * 10000 * share / sum(shares)
                m2 = int(round(max(area["min"], min(area["max"], m2)) / area["step"]) * area["step"])
                shrimp = rng.chance(rotation["rice_shrimp_share"])
                pond = None
                if shrimp:
                    pond_number += 1
                    pond = rotation["pond_code_format"].format(n=pond_number)
                plot = {"code": f"R{plot_number:02d}", "household": household, "area_m2": m2, "awd": rng.chance(d["awd_enrolled_share"]),
                        "rotation": "RICE_SHRIMP" if shrimp else "RICE_ONLY"}
                self.plan.add(f"{SCHEMA}.plots", htx_code=self.htx, code=plot["code"], name=f"{rng.choice(d['plot_names'])} {plot_number}",
                              household_id=hid, household_user_id=None, area_m2=m2, awd_enrolled=plot["awd"], rotation=plot["rotation"],
                              shrimp_pond_code=pond, created_at=self.at(self.anchor - timedelta(days=rng.randint(400, 1800)), 10))
                self.plots.append(plot)

    # --- seasons -----------------------------------------------------------------------------------------------------

    def make_seasons(self) -> None:
        cfg = self.d["seasons"]
        base = self.anchor.year if self.anchor.month >= cfg["new_season_month"] else self.anchor.year - 1
        for year in (base - 1, base):
            closed_on = month_day(cfg["closed_on"], year + 1)
            season = {"year": year, "code": cfg["code_format"].format(a=year % 100, b=(year + 1) % 100), "closed_on": closed_on,
                      "status": "CLOSED" if closed_on <= self.anchor else "OPEN", "sow_from": month_day(cfg["sow_from"], year),
                      "sow_to": month_day(cfg["sow_to"], year), "shrimp_code": cfg["shrimp_code_format"].format(y=year)}
            self.seasons.append(season)
            self.plan.add(f"{SCHEMA}.seasons", htx_code=self.htx, code=season["code"], name=cfg["name_format"].format(y=year, y1=year + 1),
                          sow_from=season["sow_from"], sow_to=season["sow_to"], status=season["status"], created_at=self.at(season["sow_from"] - timedelta(days=20), 9))

    def make_season_rows(self, season: dict) -> None:
        rng = self.rng.child(f"season-{season['year']}")
        windows = self.d["sowing_windows"]
        for plot in self.plots:
            if not rng.chance(self.d["planted_share"]):
                continue
            low, high, _ = rng.weighted(windows, [w[2] for w in windows])
            first, last = month_day(low, season["year"]), month_day(high, season["year"])
            planting = {"season": season, "plot": plot, "sowed_on": first + timedelta(days=rng.randint(0, (last - first).days)),
                        "variety": rng.weighted(list(self.d["varieties"]), list(self.d["varieties"].values())),
                        "days": rng.randint(*self.d["duration_days"])}
            self.make_planting(planting, rng)

    # --- one planting ------------------------------------------------------------------------------------------------

    def make_planting(self, p: dict, rng: Rng) -> None:
        season, plot, sowed = p["season"], p["plot"], p["sowed_on"]
        if sowed > self.last_day:  # a sowing after the anchor day is not history
            return
        household = plot["household"]
        stages = stage_dates(sowed, p["days"])
        self.plan.add(f"{SCHEMA}.plantings", htx_code=self.htx, season_code=season["code"], plot_code=plot["code"], variety=p["variety"],
                      duration_days=p["days"], sowed_on=sowed, shrimp_season_code=season["shrimp_code"] if plot["rotation"] == "RICE_SHRIMP" else None,
                      created_by_sub=household["id"], created_by_name=household["name"], created_at=self.at(sowed, 8, rng.randint(0, 59)))
        lots = self.make_lots(p, stages)
        self.make_stage_rows(p, stages, lots, rng)
        self.make_inputs(p, stages, lots)
        if plot["awd"]:
            self.make_readings(p, lots)

    def make_stage_rows(self, p, stages, lots, rng) -> None:
        delay = self.d["stage_done_delay_days"]
        previous = None
        for stage, planned in stages:
            if stage == "SOWING":
                done = planned  # the plugin marks the sowing done when the planting is recorded (1.42.0)
            elif stage == "HARVEST":
                done = lots[0]["day"] if lots else None  # the first lot marks the harvest done
            else:
                done = planned + timedelta(days=rng.randint(*delay))
                done = done if done <= self.last_day else None
            if done is not None and previous is not None and done < previous:
                done = previous
            self.plan.add(f"{SCHEMA}.stages", htx_code=self.htx, season_code=p["season"]["code"], plot_code=p["plot"]["code"], stage=stage,
                          planned_on=planned, done_on=done, reminded_on=None)
            previous = done if done is not None else previous

    def make_lots(self, p, stages) -> list[dict]:
        cfg, rng = self.d["harvest"], self.rng.child(f"lots-{p['season']['code']}-{p['plot']['code']}")
        ripening, sowed = dict(stages)["RIPENING"], p["sowed_on"]
        start = max(sowed + timedelta(days=p["days"] + rng.randint(*cfg["start_after_sowing"])), ripening + timedelta(days=cfg["min_days_after_ripening_planned"]))
        if start > self.last_day:
            return []
        yields = cfg["yield_kg_per_ha"]
        total = min(yields["max"], max(yields["min"], rng.gauss(yields["mean"], yields["sd"]))) * p["plot"]["area_m2"] / 10000
        count = max(1, min(int(total // cfg["min_lot_kg"]), round(total / rng.uniform(*cfg["lot_kg"]))))
        days = sorted(start + timedelta(days=rng.randint(0, cfg["days_spread"])) for _ in range(count))
        days[0] = start
        weights = [rng.uniform(0.7, 1.3) for _ in days]
        lots = []
        for day, weight in zip(days, weights):
            if day > self.last_day:
                continue
            number = self.lot_numbers[f"{p['plot']['code']}-{day}"] = self.lot_numbers.get(f"{p['plot']['code']}-{day}", 0) + 1
            moisture = round(rng.uniform(*cfg["moisture_dry"]) if rng.chance(cfg["dry_share"]) else rng.uniform(*cfg["moisture_fresh"]), 1)
            lot = {"day": day, "code": f"{p['plot']['code']}-{day:%y%m%d}-{number}", "kg": max(1, int(round(total * weight / sum(weights)))), "moisture": moisture}
            household = p["plot"]["household"]
            self.plan.add(f"{SCHEMA}.harvest_lots", htx_code=self.htx, lot_code=lot["code"], season_code=p["season"]["code"], plot_code=p["plot"]["code"],
                          harvested_on=day, weight_kg=lot["kg"], moisture_pct=moisture, recorded_by_sub=household["id"],
                          recorded_by_name=household["name"], created_at=self.at(day, 16, rng.randint(0, 59)))
            lots.append(lot)
        return lots

    # --- inputs --------------------------------------------------------------------------------------------------------

    def add_input(self, p, day, kind, product, amount, unit, rng) -> None:
        if day > self.last_day:  # not yet applied at the anchor
            return
        household = p["plot"]["household"]
        self.plan.add(f"{SCHEMA}.input_logs", id=key_uuid(self.htx, "input_logs", len(self.plan.rows[f"{SCHEMA}.input_logs"]) + 1), htx_code=self.htx,
                      season_code=p["season"]["code"], plot_code=p["plot"]["code"], applied_on=day, kind=kind, product=product,
                      amount=round(amount, 3), unit=unit, recorded_by_sub=household["id"], recorded_by_name=household["name"],
                      created_at=self.at(day, 9, rng.randint(0, 59)))

    def make_inputs(self, p, stages, lots) -> None:
        rng, cfg = self.rng.child(f"inputs-{p['season']['code']}-{p['plot']['code']}"), self.d["inputs"]
        ha, sowed, harvest = p["plot"]["area_m2"] / 10000, p["sowed_on"], dict(stages)["HARVEST"]
        first_lot = lots[0]["day"] if lots else None
        self.add_input(p, sowed, "SEED", f"Lúa giống {p['variety']}", ha * rng.uniform(*cfg["seed_kg_per_ha"]), "kg", rng)
        basal = cfg["basal"]
        self.add_input(p, sowed - timedelta(days=basal["days_before_sowing"]), "FERTILIZER", basal["product"], ha * rng.uniform(*basal["kg_per_ha"]), "kg", rng)
        for low, high in cfg["urea"]["das"]:
            self.add_input(p, sowed + timedelta(days=rng.randint(low, high)), "FERTILIZER", cfg["urea"]["product"], ha * rng.uniform(*cfg["urea"]["kg_per_ha"]) / 2, "kg", rng)
        panicle = cfg["panicle"]
        self.add_input(p, harvest - timedelta(days=panicle["days_before_harvest"]), "FERTILIZER", panicle["product"], ha * rng.uniform(*panicle["kg_per_ha"]), "kg", rng)
        if rng.chance(cfg["kcl"]["share"]):
            self.add_input(p, harvest - timedelta(days=cfg["kcl"]["days_before_harvest"]), "FERTILIZER", cfg["kcl"]["product"], ha * rng.uniform(*cfg["kcl"]["kg_per_ha"]), "kg", rng)
        if not rng.chance(cfg["pesticide_share"]):
            return
        for product in rng.sample(cfg["pesticides"], rng.randint(1, 2)):
            for before in product["days_before_harvest"]:
                day = harvest - timedelta(days=before + rng.randint(0, 2))
                if first_lot is not None and day + timedelta(days=product["phi_days"]) > first_lot:
                    continue  # still inside the waiting period when the first lot is picked
                self.add_input(p, day, product["kind"], product["product"], ha * product["per_ha"] * rng.uniform(0.95, 1.05), product["unit"], rng)

    # --- AWD readings --------------------------------------------------------------------------------------------------

    def make_readings(self, p, lots) -> None:
        rng, cfg = self.rng.child(f"awd-{p['season']['code']}-{p['plot']['code']}"), self.d["awd"]
        sowed, n = p["sowed_on"], p["days"]
        last = min(lots[0]["day"] - timedelta(days=1) if lots else self.last_day, self.last_day)
        household = p["plot"]["household"]
        floor, level, wet_left, dry = cfg["floor_cm"], 3, 0, False
        for day in daterange(sowed + timedelta(days=7), last):
            das = (day - sowed).days
            rain = self.weather_of(day).precip_mm
            if das < cfg["establish_days"]:
                level, wet_left, dry = rng.randint(*cfg["flooded_level_cm"]), 0, False
            elif n - 50 <= das < n - 15:  # panicle initiation to ripening: flowering in the middle, never dried
                level, wet_left, dry = rng.randint(*cfg["flowering_level_cm"]), rng.randint(*cfg["wet_days"]), False
            elif das >= n - 15:  # ripening: the field drains slowly toward the harvest
                level = max(cfg["ripening_floor_cm"], level - rng.randint(0, 2))
            elif dry and level <= floor:  # the floor was reached yesterday: flood again
                level, wet_left, dry = rng.randint(*cfg["reflood_to_cm"]), rng.randint(*cfg["wet_days"]), False
            elif dry and rain >= cfg["rain_reflood_mm"]:  # a heavy rain floods the field before the floor
                level, wet_left, dry = rng.randint(*cfg["reflood_to_cm"]), rng.randint(*cfg["wet_days"]), False
            elif dry:
                level = max(floor, int(round(level - rng.uniform(*cfg["dry_rate_cm_per_day"]))))
            elif wet_left > 0:
                level, wet_left = rng.randint(*cfg["reflood_to_cm"]), wet_left - 1
            else:  # the wet days are over: start drying down
                level, dry = max(floor, int(round(level - rng.uniform(*cfg["dry_rate_cm_per_day"])))), True
            self.plan.add(f"{SCHEMA}.water_readings", id=key_uuid(self.htx, "water_readings", len(self.plan.rows[f"{SCHEMA}.water_readings"]) + 1),
                          htx_code=self.htx, plot_code=p["plot"]["code"], measured_on=day, level_cm=level, photo_key=None, source="form",
                          recorded_by_sub=household["id"], recorded_by_name=household["name"], approved_by_sub=None,
                          created_at=self.at(day, cfg["reading_hour"], rng.randint(0, 59)))
