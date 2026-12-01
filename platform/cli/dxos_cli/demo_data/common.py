# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Common layer of the realistic dev data generator (spec docs/specs/2026-12-01-realistic-dev-data-design.md).

The contract a sector module (tea.py, shrimp.py, dragon_fruit.py, lychee.py, rice.py) keeps, and the only thing the runner
(`demo_data.run`) relies on:

    SECTOR   = "tea"                      # key of platform/demo/reference/<sector>/ and of SECTORS in __init__.py
    PLUGIN   = None | "shrimp-farm"       # mini-app that must be enabled for the HTX (platform.app_enablements); None for the core
    TABLES   = (TableSpec(...), ...)     # every table the module writes, parents first: this order inserts, its reverse resets
    def build(htx, rng, anchor, ref, defaults) -> Plan

`build` is pure: no database. `rng` is `Rng(htx, seed)` (use `rng.child("<section>")` for a stream per section), `anchor` is a
date (history = the 365 days before it), `ref` is reference.json, `defaults` is `load_defaults()` of defaults.json. It returns a
`Plan`, which only collects rows in memory, so tests check the sector rules on it without a database.

Keys (spec 4.3): every string id the generator writes is `key(htx, table, n)` = `rd_<HTX>_<table>_<n>`; `--reset` deletes
`starts_with(<reset_col>, 'rd_<HTX>_')` table by table, so a table without an id of its own names the column that holds a key
(`reset_col`, e.g. weather_cache.parcel_id). A row that points at a row the generator did not write (the HTX profile, a shared
catalogue row, a leaf grade that already existed) holds a `Ref`, resolved by the writer with one SELECT.

The writer inserts one HTX in one transaction with parameterised statements only, and switches triggers off for it
(`session_replication_role = replica`: no audit rows for history, no outbox events, append-only guards out of the way for reset).
Foreign keys are therefore not enforced by the database during the run; `Plan.validate()` checks them first, from `TableSpec.refs`, and the writer
and reset count the orphans of every foreign key (`orphan_counts`) before they commit and roll back on a new one. Superuser is required.
Reset deletes only what the generator wrote: a key, a marker uuid or a marker time; a catalogue row is `keep_on_reset`, never deleted.
"""
import json
import math
import os
import random
import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

REFERENCE_ROOT = Path(__file__).resolve().parents[3] / "demo" / "reference"
VN_TZ = timezone(timedelta(hours=7))  # Vietnam has no daylight saving time, so a fixed offset needs no tz database
DEFAULT_SEED = 2026
ACTOR = "rd-generator"  # created_by_id and the like: a generator is not a Keycloak user
HTX_INDEX = {"TC": 10, "LB": 20, "ST": 30, "BT": 40, "LN": 50, "MX": 60}  # the two digits after 0900 in the demo phone numbers


class GeneratorError(Exception):
    """A rule of the generator or of the database state it needs is broken; the message is for the operator (Vietnamese)."""


# --- random streams ---------------------------------------------------------------------------------------------------

class Rng:
    """random.Random seeded by `<HTX>:<seed>[:<label>]`: the same code, seed and anchor always give the same data."""

    def __init__(self, htx: str, seed: int, label: str = ""):
        self.htx, self.seed, self.label = htx, seed, label
        self._random = random.Random(f"{htx}:{seed}" + (f":{label}" if label else ""))

    def child(self, label: str) -> "Rng":
        """An independent stream: adding or reordering a section never shifts the numbers another section draws."""
        return Rng(self.htx, self.seed, f"{self.label}/{label}" if self.label else label)

    def random(self) -> float:
        return self._random.random()

    def uniform(self, low: float, high: float) -> float:
        return self._random.uniform(low, high)

    def randint(self, low: int, high: int) -> int:
        return self._random.randint(low, high)

    def gauss(self, mean: float, sd: float) -> float:
        return self._random.gauss(mean, sd)

    def triangular(self, low: float, high: float, mode: float) -> float:
        return self._random.triangular(low, high, mode)

    def chance(self, p: float) -> bool:
        return self._random.random() < p

    def choice(self, items: Sequence):
        return items[self._random.randrange(len(items))]

    def weighted(self, items: Sequence, weights: Sequence[float]):
        return self._random.choices(items, weights=weights, k=1)[0]

    def sample(self, items: Sequence, k: int) -> list:
        return self._random.sample(list(items), k)

    def shuffle(self, items: list) -> None:
        self._random.shuffle(items)


# --- dates ------------------------------------------------------------------------------------------------------------

def vn_now() -> datetime:
    """The clock in Vietnam as an aware datetime (a function so tests can fix it; modules call it as `common.vn_now()`)."""
    return datetime.now(VN_TZ)


def vn_today(now: datetime | None = None) -> date:
    """Today in Vietnam. `now` is a naive UTC datetime (tests); default is the clock."""
    moment = datetime.now(timezone.utc) if now is None else now.replace(tzinfo=timezone.utc)
    return moment.astimezone(VN_TZ).date()


def parse_anchor(text: str) -> date:
    try:
        return date.fromisoformat(text)
    except ValueError as exc:
        raise GeneratorError(f"Ngày neo '{text}' không hợp lệ, dùng dạng YYYY-MM-DD") from exc


def history_days(anchor: date, length: int = 365) -> list[date]:
    """The `length` days before the anchor, oldest first (the anchor day itself belongs to the live system)."""
    return [anchor - timedelta(days=length - index) for index in range(length)]


def utc_naive(day: date, hour: int = 0, minute: int = 0) -> datetime:
    """A Vietnam wall-clock time as the naive UTC datetime Prisma stores in `timestamp(3)` columns."""
    return datetime(day.year, day.month, day.day, hour, minute) - timedelta(hours=7)


def month_end(day: date) -> date:
    return (day.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)


# --- weather ----------------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Weather:
    date: date
    t_max_c: float
    t_min_c: float
    precip_mm: float
    rh_mean_pct: float
    wind_max_kmh: float

    @property
    def t_mean_c(self) -> float:
        return round((self.t_max_c + self.t_min_c) / 2, 1)

    @property
    def wmo_code(self) -> str:
        """A coarse WMO weather code from the day's rain, the same kind of code the app's weather cache holds."""
        if self.precip_mm >= 20:
            return "65"
        if self.precip_mm >= 5:
            return "63"
        if self.precip_mm >= 0.5:
            return "61"
        return "3" if self.rh_mean_pct >= 80 else "1"

    @property
    def label_vi(self) -> str:
        return {"65": "Mưa to", "63": "Mưa vừa", "61": "Mưa nhẹ", "3": "Nhiều mây", "1": "Nắng"}[self.wmo_code]


class WeatherSeries:
    """weather.csv by date; a date outside the file takes the same day a year earlier, then the nearest date in the file."""

    def __init__(self, rows: Mapping[date, Weather]):
        if not rows:
            raise GeneratorError("weather.csv không có dòng nào")
        self.rows = dict(rows)
        self._dates = sorted(self.rows)

    @classmethod
    def load(cls, path: Path) -> "WeatherSeries":
        import csv

        rows = {}
        with open(path, encoding="utf-8", newline="") as handle:
            for record in csv.DictReader(handle):
                day = date.fromisoformat(record["date"])
                rows[day] = Weather(day, float(record["t_max_c"]), float(record["t_min_c"]), float(record["precip_mm"]),
                                    float(record["rh_mean_pct"]), float(record["wind_max_kmh"]))
        return cls(rows)

    def get(self, day: date) -> Weather:
        if day in self.rows:
            return self.rows[day]
        try:
            earlier = day.replace(year=day.year - 1)
        except ValueError:  # 29 February has no day a year earlier
            earlier = None
        if earlier in self.rows:
            return self.rows[earlier]
        return self.rows[min(self._dates, key=lambda known: abs((known - day).days))]


# --- prices -----------------------------------------------------------------------------------------------------------

def price_series(points: Sequence[tuple[date, float]], days: Iterable[date], rng: Rng, *, seasonal: Mapping[int, float] | None = None,
                 noise_pct: float, lo: float, hi: float, margin_pct: float, step: int = 1) -> dict[date, int]:
    """A daily price: linear between the dated reference points (the nearest one is held outside them), times a month factor,
    times a slowly moving noise of at most `noise_pct`, clamped to the reference range [lo, hi] widened by `margin_pct`,
    rounded to `step`."""
    ordered = sorted(points)
    if not ordered:
        raise GeneratorError("Chuỗi giá cần ít nhất một điểm tham chiếu có ngày")
    floor, ceiling = lo * (1 - margin_pct), hi * (1 + margin_pct)
    noise, out = 0.0, {}
    for day in days:
        if day <= ordered[0][0]:
            base = ordered[0][1]
        elif day >= ordered[-1][0]:
            base = ordered[-1][1]
        else:
            for (d0, v0), (d1, v1) in zip(ordered, ordered[1:]):
                if d0 <= day <= d1:
                    base = v0 + (v1 - v0) * ((day - d0).days / (d1 - d0).days) if d1 > d0 else v0
                    break
        if noise_pct:
            noise = max(-noise_pct, min(noise_pct, 0.85 * noise + rng.gauss(0, noise_pct / 2.5)))
        value = base * (seasonal or {}).get(day.month, 1.0) * (1 + noise)
        value = max(floor, min(ceiling, value))
        out[day] = int(round(value / step) * step)
    return out


# --- people -----------------------------------------------------------------------------------------------------------

FAMILY_NAMES_NORTH = ("Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Vũ", "Đặng", "Bùi", "Đỗ", "Hà", "Ma", "Lương", "Dương", "Nông", "Triệu",
                      "Hoàng", "Phan", "Vương", "Lý", "Đinh")
FAMILY_NAMES_SOUTH = ("Nguyễn", "Trần", "Lê", "Phạm", "Huỳnh", "Võ", "Trương", "Đặng", "Dương", "Lý", "Châu", "Diệp", "Quách", "Phan",
                      "Bùi", "Đỗ", "Hồ", "Ngô")
KHMER_FAMILY_NAMES = ("Thạch", "Sơn", "Kim", "Lâm", "Danh", "Thị")
MIDDLE_NAMES_MALE = ("Văn", "Đức", "Quang", "Minh", "Hữu", "Xuân", "Công", "Ngọc", "Thanh", "Trọng")
MIDDLE_NAMES_FEMALE = ("Thị", "Thu", "Hồng", "Kim", "Bích", "Mỹ", "Diệu", "Thúy", "Phương", "Hải")
GIVEN_NAMES_MALE = ("Hùng", "Dũng", "Thắng", "Tuấn", "Long", "Hải", "Nam", "Sơn", "Bình", "Khải", "Tâm", "Hiếu", "Phúc", "Thành", "Trung",
                    "Cường", "Quân", "Đạt", "Toàn", "Kiên", "Lộc", "Vinh", "Hòa", "Tài")
GIVEN_NAMES_FEMALE = ("Hạnh", "Mai", "Lan", "Hoa", "Huệ", "Thủy", "Hà", "Linh", "Nga", "Thảo", "Liên", "Yến", "Hương", "Loan", "Nhung",
                      "Phượng", "Trang", "Dung", "Oanh", "Xuân", "Tuyết", "Chi", "Ngân", "Vân")


class People:
    """Fictional full names put together from the parts above: family, gendered middle name, given name. No list of real people."""

    def __init__(self, region: str, rng: Rng, khmer_share: float = 0.0):
        if region not in ("north", "south"):
            raise GeneratorError(f"Vùng tên '{region}' không có (north hoặc south)")
        self.region, self.rng = region, rng
        self.khmer_share = khmer_share if region == "south" else 0.0
        self._used: set[str] = set()

    def name(self, unique: bool = False) -> str:
        for _ in range(30):
            male = self.rng.chance(0.62)
            khmer = self.rng.chance(self.khmer_share)
            family = self.rng.choice(KHMER_FAMILY_NAMES if khmer else (FAMILY_NAMES_NORTH if self.region == "north" else FAMILY_NAMES_SOUTH))
            middles = [m for m in (MIDDLE_NAMES_MALE if male else MIDDLE_NAMES_FEMALE) if m != family]
            full = f"{family} {self.rng.choice(middles)} {self.rng.choice(GIVEN_NAMES_MALE if male else GIVEN_NAMES_FEMALE)}"
            if not unique or full not in self._used:
                self._used.add(full)
                return full
        return full


def ascii_upper(text: str) -> str:
    """Upper case without diacritics, the form of a bank account name."""
    text = text.replace("đ", "d").replace("Đ", "D")
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn").upper()


def phone(htx: str, number: int) -> str:
    """`0900<2-digit HTX index><4 digits>`: the pattern of the demo seeds; generated numbers start at 1000, the seeds use 0001-0999."""
    return f"0900{HTX_INDEX[htx]:02d}{number:04d}"


# --- keys -------------------------------------------------------------------------------------------------------------

def prefix(htx: str) -> str:
    return f"rd_{htx}_"


def key(htx: str, table: str, number: int) -> str:
    return f"{prefix(htx)}{table}_{number}"


def key_uuid(htx: str, table: str, number: int) -> str:
    """A stable uuid for a uuid primary key; the rows are found again through their parent's key (`reset_col`)."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, key(htx, table, number)))


def marker_prefix(htx: str) -> str:
    """The first six hex digits of every marker uuid of this HTX (`d5d5` + the two digits of HTX_INDEX)."""
    return f"d5d5{HTX_INDEX[htx]:02d}"


def marker_uuid(htx: str, table_no: int, number: int) -> str:
    """A uuid primary key that reset can find by its text form: `<marker_prefix><table_no as 2 hex>-0000-4000-8000-<number>`.
    A plugin table whose rows have a uuid id and no column that can hold an `rd_` key uses this; the other tables of the plugin
    are found through `reset_where`."""
    return f"{marker_prefix(htx)}{table_no:02x}-0000-4000-8000-{number:012x}"


def marker_where(htx: str, column: str = "id") -> str:
    """`TableSpec.reset_where` for rows whose uuid `column` has the whole marker shape of this HTX (not just the prefix):
    `d5d5<HTX index><table 2 hex>-0000-4000-8000-0000<8 hex>`. A random uuid never has it."""
    return f"{column}::text ~ '^{marker_prefix(htx)}[0-9a-f]{{2}}-0000-4000-8000-0000[0-9a-f]{{8}}$'"


# What the generator writes into columns the apps never show, so that reset finds exactly its own rows without a key column:
MARKER_TIME = datetime(2000, 1, 1, tzinfo=timezone.utc)  # telemetry.asset_readings.ingested_at and daily_prices.updated_at (the live system writes now())
MARKER_TIME_SQL = "timestamptz '2000-01-01 00:00:00+00'"


# --- Plan -------------------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Ref:
    """A row the generator did not write: `SELECT id FROM <table> WHERE <col> = <value> AND ...`, where a value may be a Ref."""
    table: str
    where: tuple[tuple[str, Any], ...]

    def describe(self) -> str:
        return f"{self.table} {dict((c, v.describe() if isinstance(v, Ref) else v) for c, v in self.where)}"


@dataclass(frozen=True)
class TableSpec:
    """One table the generator writes. `columns` are the columns it supplies (the others take the database default).
    `refs` names the foreign keys to rows of the same plan (column -> table), `casts` the enum or uuid columns (column -> type),
    `json_columns` the jsonb ones; `conflict_skip` makes a clash with a row that already exists (a leaf grade, a price) a no-op.
    `reset_where`, when set, is the whole SQL condition reset deletes by, instead of `starts_with(reset_col, 'rd_<HTX>_')`: for a
    table keyed by a natural code (a pond code, a telemetry asset) or a marker uuid. It holds one `%s` (given the prefix) or none.
    `keep_on_reset` is for a catalogue row the plugin or the operator may own as well (a canal, a hatchery, a market, a telemetry asset):
    inserted when absent and never deleted, so a reset is exact."""
    name: str
    columns: tuple[str, ...]
    reset_col: str = "id"
    refs: Mapping[str, str] = field(default_factory=dict)
    casts: Mapping[str, str] = field(default_factory=dict)
    json_columns: tuple[str, ...] = ()
    conflict_skip: bool = False
    reset_where: str = ""
    keep_on_reset: bool = False


class Plan:
    """The rows one HTX gets, per table, in memory."""

    def __init__(self, htx: str, tables: Sequence[TableSpec]):
        self.htx = htx
        self.tables = tuple(tables)
        self.specs = {spec.name: spec for spec in self.tables}
        self.rows: dict[str, list[dict]] = {spec.name: [] for spec in self.tables}
        self.ids: dict[str, set] = {spec.name: set() for spec in self.tables}

    def add(self, table: str, **row) -> dict:
        spec = self.specs.get(table)
        if spec is None:
            raise GeneratorError(f"Bảng {table} không thuộc kế hoạch của {self.htx}")
        if set(row) != set(spec.columns):
            raise GeneratorError(f"{table}: cột không khớp (thiếu {sorted(set(spec.columns) - set(row))}, thừa {sorted(set(row) - set(spec.columns))})")
        self.rows[table].append(row)
        if "id" in row:
            self.ids[table].add(row["id"])
        return row

    def counts(self) -> dict[str, int]:
        return {name: len(rows) for name, rows in self.rows.items() if rows}

    def validate(self) -> None:
        """Every foreign key points at a row of this plan (its id carries this HTX's prefix) or at a Ref of this HTX."""
        for spec in self.tables:
            for row in self.rows[spec.name]:
                for column, target in spec.refs.items():
                    value = row[column]
                    if value is None:
                        continue
                    if isinstance(value, Ref):
                        self._check_ref(value, f"{spec.name}.{column}")
                    elif value not in self.ids.get(target, ()):
                        raise GeneratorError(f"{spec.name}.{column} = {value} không trỏ tới dòng nào của {target} trong kế hoạch {self.htx}")
                    elif not str(value).startswith((prefix(self.htx), marker_prefix(self.htx))):
                        raise GeneratorError(f"{spec.name}.{column} = {value} thuộc HTX khác {self.htx}")

    def _check_ref(self, ref: Ref, where: str) -> None:
        for column, value in ref.where:
            if isinstance(value, Ref):
                self._check_ref(value, where)
            elif ref.table == "core.htx_profiles" and column == "htx_code" and value != self.htx:
                raise GeneratorError(f"{where}: tham chiếu tới HTX khác {value} (kế hoạch của {self.htx})")


# --- writer -----------------------------------------------------------------------------------------------------------

def _table(name: str) -> sql.Identifier:
    schema, table = name.split(".")
    return sql.Identifier(schema, table)


def insert_statement(spec: TableSpec) -> sql.Composed:
    columns = sql.SQL(", ").join(sql.Identifier(c) for c in spec.columns)
    holders = sql.SQL(", ").join(sql.SQL("%s::" + spec.casts[c]) if c in spec.casts else sql.SQL("%s") for c in spec.columns)
    statement = sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(_table(spec.name), columns, holders)
    return statement + sql.SQL(" ON CONFLICT DO NOTHING") if spec.conflict_skip else statement


class Resolver:
    """Resolves Refs to ids, one SELECT each, cached for the run."""

    def __init__(self, cur):
        self.cur, self.cache = cur, {}

    def resolve(self, ref: Ref) -> str:
        if ref in self.cache:
            return self.cache[ref]
        conditions, params = [], []
        for column, value in ref.where:
            conditions.append(sql.SQL("{} = %s").format(sql.Identifier(column)))
            params.append(self.resolve(value) if isinstance(value, Ref) else value)
        self.cur.execute(sql.SQL("SELECT id FROM {} WHERE {}").format(_table(ref.table), sql.SQL(" AND ").join(conditions)), params)
        row = self.cur.fetchone()
        if row is None:
            raise GeneratorError(f"Thiếu dòng nền {ref.describe()}: chạy các lệnh seed demo trước")
        self.cache[ref] = row[0]
        return row[0]


def silence_triggers(conn, cur, *, required: bool = True) -> bool:
    """`SET LOCAL session_replication_role = replica` for this transaction. It needs superuser; without it history would write
    audit rows and outbox events and reset could not pass the append-only guards, so both stop (`required`, the default)."""
    try:
        with conn.transaction():
            cur.execute("SET LOCAL session_replication_role = replica")
        return True
    except psycopg.errors.InsufficientPrivilege as exc:
        if required:
            raise GeneratorError("Cần quyền superuser để tắt trigger (session_replication_role): không có thì lịch sử sinh dòng kiểm toán và sự kiện hộp thư đi; "
                                 "chạy bằng tài khoản quản trị") from exc
        return False


FK_SCHEMAS = ("core", "app_tea", "app_shrimp_farm", "app_dragon_fruit", "app_lychee_orchard", "app_rice_coop", "telemetry")
_FK_LIST = ("SELECT c.conname, c.conrelid::regclass::text, c.confrelid::regclass::text, array_agg(a.attname::text ORDER BY k.ord), array_agg(af.attname::text ORDER BY k.ord) "
            "FROM pg_constraint c JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(ck, pk, ord) ON true "
            "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.ck JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = k.pk "
            "WHERE c.contype = 'f' AND (SELECT nspname FROM pg_namespace WHERE oid = (SELECT relnamespace FROM pg_class WHERE oid = c.conrelid)) = ANY(%s) "
            "GROUP BY c.conname, c.conrelid, c.confrelid")


def orphan_counts(cur) -> dict[str, int]:
    """Child rows without a parent, per foreign key of the generated schemas (the same check as platform/tests/demo-data-fk-orphans.sql).
    The writer and reset run with the foreign-key triggers off, so they ask this before they commit."""
    cur.execute(_FK_LIST, (list(FK_SCHEMAS),))
    keys, found = list(cur.fetchall()), {}
    for name, child, parent, child_columns, parent_columns in keys:
        present = sql.SQL(" AND ").join(sql.SQL("ch.{} IS NOT NULL").format(sql.Identifier(c)) for c in child_columns)
        match = sql.SQL(" AND ").join(sql.SQL("p.{} = ch.{}").format(sql.Identifier(pc), sql.Identifier(cc)) for pc, cc in zip(parent_columns, child_columns))
        cur.execute(sql.SQL("SELECT count(*) FROM {} ch WHERE {} AND NOT EXISTS (SELECT 1 FROM {} p WHERE {})").format(sql.SQL(child), present, sql.SQL(parent), match))
        found[f"{name} ({child} -> {parent})"] = cur.fetchone()[0]
    return found


def refuse_new_orphans(before: dict[str, int], after: dict[str, int], what: str) -> None:
    new = {key: n - before.get(key, 0) for key, n in after.items() if n > before.get(key, 0)}
    if new:
        raise GeneratorError(f"{what} bị huỷ vì sẽ để lại dòng mồ côi: " + "; ".join(f"{key}: {n}" for key, n in sorted(new.items())))


def lock_htx(cur, htx: str) -> None:
    """One run per cooperative at a time: a second one waits, then finds the cooperative generated."""
    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"dxos-demo-data:{htx}",))


def write_plan(conn, plan: Plan, batch: int = 2000) -> dict[str, int]:
    """Insert one HTX's plan in one transaction; return the rows inserted per table. Triggers are off for the transaction (superuser
    required), so the foreign keys are checked by `orphan_counts` before the commit; a new orphan rolls the whole HTX back."""
    counts: dict[str, int] = {}
    with conn.transaction():
        with conn.cursor() as cur:
            lock_htx(cur, plan.htx)
            silence_triggers(conn, cur, required=True)
            before = orphan_counts(cur)
            resolver = Resolver(cur)
            for spec in plan.tables:
                rows = plan.rows[spec.name]
                if not rows:
                    continue
                statement, inserted = insert_statement(spec), 0
                for start in range(0, len(rows), batch):
                    params = [tuple(_param(row[c], c, spec, resolver) for c in spec.columns) for row in rows[start:start + batch]]
                    cur.executemany(statement, params)
                    inserted += cur.rowcount if spec.conflict_skip else len(params)
                counts[spec.name] = inserted
            refuse_new_orphans(before, orphan_counts(cur), f"Việc ghi {plan.htx}")
    return counts


def _param(value, column: str, spec: TableSpec, resolver: Resolver):
    if isinstance(value, Ref):
        return resolver.resolve(value)
    if column in spec.json_columns and value is not None:
        return Jsonb(value)
    return value


def reset_plan(conn, htx: str, tables: Sequence[TableSpec], skipped: list[str] | None = None) -> dict[str, int]:
    """Delete exactly the rows the generator wrote (a key `rd_<HTX>_`, a marker uuid, a marker time), child tables first; one transaction.
    A table of a plugin that is no longer installed is skipped and named in `skipped`; a `keep_on_reset` table is never touched.
    Triggers are off (the append-only guards), so a new orphan rolls the reset back."""
    counts: dict[str, int] = {}
    with conn.transaction():
        with conn.cursor() as cur:
            lock_htx(cur, htx)
            silence_triggers(conn, cur, required=True)
            before = orphan_counts(cur)
            for spec in reversed(tuple(tables)):
                if spec.keep_on_reset:
                    continue
                if spec.name.startswith("app_"):
                    cur.execute("SELECT to_regclass(%s)", (spec.name,))
                    if cur.fetchone()[0] is None:
                        if skipped is not None:
                            skipped.append(spec.name)
                        continue
                if spec.reset_where:
                    condition, params = sql.SQL(spec.reset_where), ((prefix(htx),) if "%s" in spec.reset_where else None)
                else:
                    condition, params = sql.SQL("starts_with({}, %s)").format(sql.Identifier(spec.reset_col)), (prefix(htx),)
                cur.execute(sql.SQL("DELETE FROM {} WHERE {}").format(_table(spec.name), condition), params)
                counts[spec.name] = cur.rowcount
            refuse_new_orphans(before, orphan_counts(cur), f"Việc xoá {htx}")
    return counts


def already_generated(cur, htx: str) -> bool:
    cur.execute("SELECT 1 FROM core.households WHERE starts_with(id, %s) LIMIT 1", (f"{prefix(htx)}households_",))
    return cur.fetchone() is not None


def htx_exists(cur, htx: str) -> bool:
    cur.execute("SELECT 1 FROM core.htx_profiles WHERE htx_code = %s", (htx,))
    return cur.fetchone() is not None


def plugin_enabled(cur, plugin: str, htx: str) -> bool:
    cur.execute("SELECT 1 FROM platform.app_enablements WHERE app_id = %s AND htx_code IN (%s, '*') LIMIT 1", (plugin, htx))
    return cur.fetchone() is not None


# --- reference data ---------------------------------------------------------------------------------------------------

def reference_root() -> Path:
    """platform/demo/reference of the repository the CLI runs against (/repo in the container), else of this checkout."""
    base = os.environ.get("DXOS_REPO_ROOT")
    candidate = Path(base) / "platform" / "demo" / "reference" if base else None
    return candidate if candidate and candidate.is_dir() else REFERENCE_ROOT


def load_reference(sector: str, root: Path | None = None) -> tuple[dict, dict, Path]:
    """(reference.json, defaults values, sector directory). defaults.json maps each key to {value, why, confidence}."""
    folder = (root or reference_root()) / sector
    try:
        ref = json.loads((folder / "reference.json").read_text(encoding="utf-8"))
        raw = json.loads((folder / "defaults.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise GeneratorError(f"Không đọc được dữ liệu tham chiếu của ngành {sector} ở {folder}: {exc}") from exc
    return ref, {name: entry["value"] for name, entry in raw["values"].items()}, folder


def parse_months(text: str) -> set[int]:
    """'3-5, 9-10' -> {3, 4, 5, 9, 10}; text without a month range gives an empty set."""
    months: set[int] = set()
    for first, last in re.findall(r"(\d{1,2})-(\d{1,2})", text or ""):
        if 1 <= int(first) <= int(last) <= 12:
            months.update(range(int(first), int(last) + 1))
    return months


def half_up(value: float) -> int:
    return int(math.floor(value + 0.5))
