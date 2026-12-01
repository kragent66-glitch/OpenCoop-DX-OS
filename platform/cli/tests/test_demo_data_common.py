# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The common layer of the dev data generator (no database): random streams, dates, weather, prices, names, keys, Plan, writer SQL."""
import contextlib
from datetime import date, datetime, timedelta

import pytest

from dxos_cli.demo_data import common
from dxos_cli.demo_data.common import (
    FAMILY_NAMES_NORTH, FAMILY_NAMES_SOUTH, GIVEN_NAMES_FEMALE, GIVEN_NAMES_MALE, KHMER_FAMILY_NAMES, MIDDLE_NAMES_FEMALE,
    MIDDLE_NAMES_MALE, GeneratorError, People, Plan, Ref, Rng, TableSpec, WeatherSeries,
)

ANCHOR = date(2026, 12, 1)


def test_same_seed_same_sequence_and_other_seed_differs():
    a, b, c = Rng("TC", 7), Rng("TC", 7), Rng("TC", 8)
    first = [a.randint(0, 10**9) for _ in range(5)]
    assert first == [b.randint(0, 10**9) for _ in range(5)]
    assert first != [c.randint(0, 10**9) for _ in range(5)]


def test_htx_and_label_give_independent_streams():
    draw = lambda rng: [rng.randint(0, 10**9) for _ in range(3)]  # noqa: E731
    base = draw(Rng("TC", 7))
    assert base != draw(Rng("LB", 7))
    parent = Rng("TC", 7)
    child = parent.child("prices")
    assert draw(child) != base
    # A child never moves its parent: adding a section later does not shift the others.
    assert draw(parent) == base


def test_vn_today_uses_utc_plus_seven():
    assert common.vn_today(datetime(2026, 11, 30, 17, 30)) == date(2026, 12, 1)  # 00:30 next day in Vietnam
    assert common.vn_today(datetime(2026, 11, 30, 16, 59)) == date(2026, 11, 30)


def test_history_is_365_days_before_the_anchor_and_vn_time_converts_to_utc():
    days = common.history_days(ANCHOR)
    assert len(days) == 365 and days[0] == ANCHOR - timedelta(days=365) and days[-1] == ANCHOR - timedelta(days=1)
    assert common.utc_naive(date(2026, 3, 1), 7, 30) == datetime(2026, 3, 1, 0, 30)


def test_parse_anchor_rejects_garbage():
    assert common.parse_anchor("2026-12-01") == ANCHOR
    with pytest.raises(GeneratorError):
        common.parse_anchor("01/12/2026")


def make_weather(tmp_path):
    path = tmp_path / "weather.csv"
    path.write_text("date,t_max_c,t_min_c,precip_mm,rh_mean_pct,wind_max_kmh\n"
                    "2025-12-01,24.0,16.0,0.0,80,10.0\n2025-12-02,22.0,15.0,5.0,90,8.0\n2026-11-30,23.0,12.0,0.0,75,5.0\n",
                    encoding="utf-8")
    return WeatherSeries.load(path)


def test_weather_exact_then_a_year_earlier_then_nearest(tmp_path):
    weather = make_weather(tmp_path)
    assert weather.get(date(2025, 12, 2)).precip_mm == 5.0
    assert weather.get(date(2026, 12, 2)).precip_mm == 5.0  # not in the file: same day one year earlier
    assert weather.get(date(2026, 3, 1)).t_max_c in (24.0, 22.0, 23.0)  # neither: the nearest date
    assert weather.get(date(2026, 3, 1)).date == date(2025, 12, 2) or weather.get(date(2026, 3, 1)).date == date(2026, 11, 30)
    assert weather.get(date(2028, 2, 29)).date  # a leap day has no "year earlier": still answers


def test_real_tea_weather_file_covers_the_history_window():
    weather = WeatherSeries.load(common.REFERENCE_ROOT / "tea" / "weather.csv")
    for day in common.history_days(ANCHOR):
        assert weather.get(day)


POINTS = [(date(2020, 10, 15), 24500.0), (date(2026, 9, 4), 52500.0)]


def test_price_series_interpolates_between_dated_points_without_noise():
    series = common.price_series(POINTS, [date(2020, 10, 15), date(2023, 7, 10), date(2026, 9, 4)], Rng("TC", 1),
                                 noise_pct=0, lo=1, hi=10**9, margin_pct=0, step=1)
    assert series[date(2020, 10, 15)] == 24500 and series[date(2026, 9, 4)] == 52500
    assert 24500 < series[date(2023, 7, 10)] < 52500
    # Outside the dated points the nearest value is held.
    held = common.price_series(POINTS, [date(2027, 1, 1)], Rng("TC", 1), noise_pct=0, lo=1, hi=10**9, margin_pct=0, step=1)
    assert held[date(2027, 1, 1)] == 52500


def test_price_series_seasonal_noise_clamp_and_determinism():
    days = common.history_days(ANCHOR)
    seasonal = {month: 1.0 for month in range(1, 13)} | {3: 1.25, 7: 0.8}
    args = dict(noise_pct=0.05, lo=25000, hi=70000, margin_pct=0.1, step=500)
    a = common.price_series(POINTS, days, Rng("TC", 1), seasonal=seasonal, **args)
    b = common.price_series(POINTS, days, Rng("TC", 1), seasonal=seasonal, **args)
    c = common.price_series(POINTS, days, Rng("TC", 2), seasonal=seasonal, **args)
    assert a == b and a != c
    assert all(25000 * 0.9 <= v <= 70000 * 1.1 and v % 500 == 0 for v in a.values())
    march = [v for d, v in a.items() if d.month == 3]
    july = [v for d, v in a.items() if d.month == 7]
    assert sum(march) / len(march) > sum(july) / len(july)


def test_names_come_only_from_the_parts_lists_and_khmer_share_is_south_only():
    north, south = People("north", Rng("TC", 3)), People("south", Rng("MX", 3), khmer_share=0.15)
    allowed_family = set(FAMILY_NAMES_NORTH) | set(FAMILY_NAMES_SOUTH) | set(KHMER_FAMILY_NAMES)
    for people in (north, south):
        for _ in range(300):
            name = people.name()
            family, middle, given = name.split(" ", 2)
            assert family in allowed_family
            assert (middle in MIDDLE_NAMES_MALE and given in GIVEN_NAMES_MALE) or (middle in MIDDLE_NAMES_FEMALE and given in GIVEN_NAMES_FEMALE)
    assert KHMER_FAMILY_NAMES == ("Thạch", "Sơn", "Kim", "Lâm", "Danh", "Thị")
    assert not (set(KHMER_FAMILY_NAMES) - set(FAMILY_NAMES_NORTH)) & {People("north", Rng("TC", 9)).name().split(" ")[0] for _ in range(200)}
    khmer = sum(People("south", Rng("MX", s), khmer_share=0.15).name().split(" ")[0] in KHMER_FAMILY_NAMES for s in range(2000))
    assert 0.10 < khmer / 2000 < 0.20


def test_phone_pattern_and_unique_run_numbers():
    phones = [common.phone("TC", n) for n in range(1000, 1060)]
    assert phones[0] == "0900101000" and common.phone("MX", 1001) == "0900601001"
    assert len(set(phones)) == 60 and all(len(p) == 10 and p.startswith("0900") for p in phones)


def test_key_convention():
    assert common.key("TC", "parcels", 12) == "rd_TC_parcels_12"
    assert common.prefix("TC") == "rd_TC_" and common.key("TC", "parcels", 1).startswith(common.prefix("TC"))
    assert not common.key("TC", "parcels", 1).startswith(common.prefix("T"))


SPEC_HH = TableSpec("core.households", ("id", "name", "htx_profile_id"), refs={"htx_profile_id": "core.htx_profiles"})
SPEC_PARCEL = TableSpec("app_tea.parcels", ("id", "household_id", "area"), refs={"household_id": "core.households"})
HTX_REF = Ref("core.htx_profiles", (("htx_code", "TC"),))


def test_plan_collects_rows_and_rejects_wrong_columns():
    plan = Plan("TC", (SPEC_HH, SPEC_PARCEL))
    plan.add("core.households", id="rd_TC_households_1", name="A", htx_profile_id=HTX_REF)
    assert plan.counts() == {"core.households": 1}
    with pytest.raises(GeneratorError):
        plan.add("core.households", id="x", name="A")
    with pytest.raises(GeneratorError):
        plan.add("core.nope", id="x")


def test_plan_validate_finds_dangling_and_cross_htx_references():
    plan = Plan("TC", (SPEC_HH, SPEC_PARCEL))
    plan.add("core.households", id="rd_TC_households_1", name="A", htx_profile_id=HTX_REF)
    plan.add("app_tea.parcels", id="rd_TC_parcels_1", household_id="rd_TC_households_1", area=1)
    plan.validate()
    plan.add("app_tea.parcels", id="rd_TC_parcels_2", household_id="rd_TC_households_9", area=1)
    with pytest.raises(GeneratorError, match="households_9"):
        plan.validate()
    other = Plan("TC", (SPEC_HH,))
    other.add("core.households", id="rd_LB_households_1", name="A", htx_profile_id=Ref("core.htx_profiles", (("htx_code", "LB"),)))
    with pytest.raises(GeneratorError, match="khác HTX|HTX"):
        other.validate()


class FakeCursor:
    def __init__(self, log, answers):
        self.log, self.answers, self.rowcount = log, answers, 0

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, query, params=None):
        self.log.append(("execute", render(query), params))
        self._last = render(query)

    def executemany(self, query, params):
        params = list(params)
        self.log.append(("executemany", render(query), params))
        self.rowcount = len(params)

    def fetchone(self):
        for needle, answer in self.answers.items():
            if needle in self._last:
                return answer
        return None

    def fetchall(self):
        return self.answers.get("fetchall:" + self._last[:20], [])


class FakeConn:
    def __init__(self, answers=None):
        self.log, self.answers = [], answers or {}

    def cursor(self):
        return FakeCursor(self.log, self.answers)

    @contextlib.contextmanager
    def transaction(self):
        self.log.append(("begin",))
        yield
        self.log.append(("commit",))


def render(query):
    return query if isinstance(query, str) else query.as_string(None)


def test_insert_statement_uses_placeholders_and_casts_only():
    spec = TableSpec("app_tea.parcels", ("id", "status", "meta"), casts={"status": 'public."ParcelStatus"'}, json_columns=("meta",), conflict_skip=True)
    text = render(common.insert_statement(spec))
    assert text == ('INSERT INTO "app_tea"."parcels" ("id", "status", "meta") VALUES (%s, %s::public."ParcelStatus", %s) '
                    "ON CONFLICT DO NOTHING")


def test_write_plan_resolves_refs_in_one_transaction_and_never_formats_values():
    conn = FakeConn({'FROM "core"."htx_profiles"': ("htx_tc",)})
    plan = Plan("TC", (SPEC_HH,))
    plan.add("core.households", id="rd_TC_households_1", name="Nguyễn'; DROP TABLE x;--", htx_profile_id=HTX_REF)
    counts = common.write_plan(conn, plan)
    assert counts == {"core.households": 1}
    assert conn.log[0] == ("begin",) and conn.log[-1] == ("commit",)
    assert any("session_replication_role" in entry[1] for entry in conn.log if entry[0] == "execute")
    many = [entry for entry in conn.log if entry[0] == "executemany"][0]
    assert many[2] == [("rd_TC_households_1", "Nguyễn'; DROP TABLE x;--", "htx_tc")]
    assert "DROP" not in many[1]


def test_write_plan_reports_a_missing_base_row():
    conn = FakeConn()
    plan = Plan("TC", (SPEC_HH,))
    plan.add("core.households", id="rd_TC_households_1", name="A", htx_profile_id=HTX_REF)
    with pytest.raises(GeneratorError, match="htx_profiles"):
        common.write_plan(conn, plan)


def test_reset_deletes_only_prefixed_keys_in_reverse_table_order():
    weather = TableSpec("app_tea.weather_cache", ("id", "parcel_id"), reset_col="parcel_id")
    conn = FakeConn({"to_regclass": ("x",)})
    counts = common.reset_plan(conn, "TC", (SPEC_HH, SPEC_PARCEL, weather))
    deletes = [entry for entry in conn.log if entry[0] == "execute" and entry[1].startswith("DELETE")]
    assert [d[1] for d in deletes] == [
        'DELETE FROM "app_tea"."weather_cache" WHERE starts_with("parcel_id", %s)',
        'DELETE FROM "app_tea"."parcels" WHERE starts_with("id", %s)',
        'DELETE FROM "core"."households" WHERE starts_with("id", %s)',
    ]
    assert all(d[2] == ("rd_TC_",) for d in deletes)
    assert set(counts) == {"app_tea.weather_cache", "app_tea.parcels", "core.households"}
    assert any("session_replication_role" in entry[1] for entry in conn.log if entry[0] == "execute")


def test_already_generated_looks_for_the_household_prefix():
    conn = FakeConn({"starts_with": (1,)})
    with conn.cursor() as cur:
        assert common.already_generated(cur, "TC") is True
        assert common.already_generated(FakeCursor([], {}), "TC") is False


def test_reset_where_replaces_the_prefix_condition_and_marker_uuids_are_found_by_it():
    marked = TableSpec("app_x.things", ("id",), reset_where=common.marker_where("ST"))
    listed = TableSpec("app_x.codes", ("code",), reset_where="htx_code = 'ST' AND starts_with(code, %s)")
    conn = FakeConn({"to_regclass": ("x",)})
    common.reset_plan(conn, "ST", (marked, listed))
    deletes = [entry for entry in conn.log if entry[0] == "execute" and entry[1].startswith("DELETE")]
    assert deletes[0][1] == 'DELETE FROM "app_x"."codes" WHERE htx_code = \'ST\' AND starts_with(code, %s)'
    assert deletes[0][2] == ("rd_ST_",)
    assert deletes[1][1] == 'DELETE FROM "app_x"."things" WHERE id::text ~ \'^d5d530[0-9a-f]{2}-0000-4000-8000-0000[0-9a-f]{8}$\''
    assert deletes[1][2] is None
    uid = common.marker_uuid("ST", 7, 12)
    assert uid == "d5d53007-0000-4000-8000-00000000000c" and uid.startswith(common.marker_prefix("ST"))
    assert common.marker_prefix("BT") == "d5d540"
    plan = Plan("ST", (TableSpec("t.a", ("id",)), TableSpec("t.b", ("id", "a_id"), refs={"a_id": "t.a"})))
    plan.add("t.a", id=uid)
    plan.add("t.b", id=common.marker_uuid("ST", 8, 1), a_id=uid)
    plan.validate()
    other = Plan("ST", plan.tables)
    other.add("t.a", id=common.marker_uuid("BT", 7, 1))
    other.add("t.b", id=common.marker_uuid("ST", 8, 1), a_id=common.marker_uuid("BT", 7, 1))
    with pytest.raises(GeneratorError, match="thuộc HTX khác"):
        other.validate()


# --- the safety of the writer and of reset ---------------------------------------------------------------------------------

class Denied(FakeConn):
    """A connection whose user is not superuser: SET LOCAL session_replication_role is refused."""

    def cursor(self):
        cursor = super().cursor()
        execute = cursor.execute

        def refuse(query, params=None):
            if "session_replication_role" in render(query):
                raise common.psycopg.errors.InsufficientPrivilege("permission denied")
            execute(query, params)

        cursor.execute = refuse
        return cursor


def test_write_and_reset_stop_without_superuser_instead_of_firing_audit_and_outbox_triggers():
    plan = Plan("TC", (SPEC_HH,))
    plan.add("core.households", id="rd_TC_households_1", name="A", htx_profile_id=HTX_REF)
    conn = Denied({'FROM "core"."htx_profiles"': ("htx_tc",)})
    with pytest.raises(GeneratorError, match="superuser"):
        common.write_plan(conn, plan)
    assert not [e for e in conn.log if e[0] == "executemany"]
    with pytest.raises(GeneratorError, match="superuser"):
        common.reset_plan(Denied(), "TC", (SPEC_HH,))


class Orphaning(FakeConn):
    """The orphan query answers 0 before the work and 3 after it."""

    def cursor(self):
        cursor = super().cursor()
        seen = {"counts": 0}
        execute = cursor.execute

        def run(query, params=None):
            execute(query, params)
            if "NOT EXISTS" in render(query):
                seen["counts"] += 1
        cursor.execute = run
        cursor.fetchall = lambda: [("fk_a", "core.households", "core.htx_profiles", ["htx_profile_id"], ["id"])]
        cursor.fetchone = lambda: (3 if seen["counts"] > 1 else 0,) if "NOT EXISTS" in cursor._last else ("htx_tc",)
        return cursor


def test_a_write_or_reset_that_leaves_a_new_orphan_is_rolled_back():
    plan = Plan("TC", (SPEC_HH,))
    plan.add("core.households", id="rd_TC_households_1", name="A", htx_profile_id=HTX_REF)
    with pytest.raises(GeneratorError, match="mồ côi"):
        common.write_plan(Orphaning(), plan)
    with pytest.raises(GeneratorError, match="mồ côi"):
        common.reset_plan(Orphaning({"to_regclass": ("x",)}), "TC", (SPEC_HH,))
    assert common.refuse_new_orphans({"a": 2}, {"a": 2}, "x") is None  # an orphan that was already there is not this run's


def test_reset_keeps_catalogue_rows_skips_a_missing_plugin_and_takes_an_advisory_lock():
    keep = TableSpec("app_x.codes", ("code",), keep_on_reset=True)
    gone = TableSpec("app_gone.things", ("id",))
    conn = FakeConn({"to_regclass": (None,)})
    skipped = []
    counts = common.reset_plan(conn, "ST", (SPEC_HH, keep, gone), skipped)
    deletes = [e[1] for e in conn.log if e[0] == "execute" and e[1].startswith("DELETE")]
    assert deletes == ['DELETE FROM "core"."households" WHERE starts_with("id", %s)'] and skipped == ["app_gone.things"] and "app_x.codes" not in counts
    assert any("pg_advisory_xact_lock" in e[1] for e in conn.log if e[0] == "execute")


def test_marker_uuid_where_matches_only_the_whole_shape():
    import re

    pattern = re.compile(re.search(r"~ '(.*)'$", common.marker_where("ST")).group(1))
    assert pattern.match(common.marker_uuid("ST", 7, 12)) and not pattern.match(common.marker_uuid("BT", 7, 12))
    assert not pattern.match("d5d53007-1234-4000-8000-00000000000c") and not pattern.match("d5d53007-0000-4000-8000-123456789abc")
