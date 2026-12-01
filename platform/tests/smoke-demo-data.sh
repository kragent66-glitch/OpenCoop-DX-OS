#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Acceptance of the realistic dev data (spec docs/specs/2026-12-01-realistic-dev-data-design.md, section 6): `./dxos demo data` on the stack
# after the sector seeds. It generates a year of history for TC, LB, ST, BT, LN and MX, checks a minimum of rows per cooperative and table,
# the invariants of the sectors as SQL, every foreign key for orphans, a second run that adds nothing, and `--reset` of MX back to its counts.
# A sector whose plugin is not installed for its cooperative is skipped with a message, and so is a cooperative that is not on the stack.
# The minimums are 80% of the plan sizes where the size does not depend on the day the run is made (tea) and a floor where it does (the
# shrimp crops, the lychee season, the rice season, the cold rooms move with the date).
# Under CI (CI=true) a sector that should be installed (TC, LB, ST, LN, MX) and is missing FAILS the run; BT is skipped there, the job does not install
# dragon-fruit. ./dxos demo data runs only when the caller sets DXOS_ALLOW_DEMO_DATA=1; this smoke exports it for its own runs.
# shellcheck disable=SC1091,SC2015  # the sourced helpers are not followed; `check && pass || fail` is the idiom of the smokes (pass never fails)
set -euo pipefail
cd "$(dirname "$0")/../.."
source platform/tests/lib.sh

# --- helpers: every one is defined above its first use ---
skip() { echo "SKIP: $*"; }
# expected <HTX> <message>: a skip, or a failure under CI for a cooperative whose sector the job installs.
expected() {
  local htx="$1"; shift
  if [ "${CI:-}" = true ]; then case "$htx" in TC|LB|ST|LN|MX) fail "$* (the CI stack must have it)";; esac; fi
  skip "$*"
}
plugin_on() { [ -n "$(psql_app "select 1 from platform.app_enablements where app_id = '$1' and htx_code in ('$2', '*') limit 1")" ]; }
htx_on() { [ -n "$(psql_app "select 1 from core.htx_profiles where htx_code = '$1'")" ]; }
# min_rows <count sql> <minimum> <message>
min_rows() {
  local got; got="$(psql_app "$1")"
  if [ "$got" -ge "$2" ]; then pass "$3 ($got >= $2)"; else fail "$3 (expected at least $2, got $got)"; fi
}
# hh_mismatch <schema.table>: generated rows whose htx_code is not the cooperative of their household.
hh_mismatch() {
  psql_app "select count(*) from $1 p join core.households h on h.id = p.household_id join core.htx_profiles x on x.id = h.htx_profile_id where starts_with(p.household_id, 'rd_') and x.htx_code <> p.htx_code"
}
# generated <htx>: the generated households of a cooperative.
generated() { psql_app "select count(*) from core.households h join core.htx_profiles x on x.id = h.htx_profile_id where x.htx_code = '$1' and starts_with(h.id, 'rd_$1_')"; }
# snapshot: the row count of every table the generator writes (the households of the core, the tea and plugin schemas, the telemetry readings and
# assets), one line, to compare before and after. A schema that does not exist yet has no tables and adds nothing.
snapshot() {
  psql_app "select coalesce(string_agg(t.name || '=' || t.c, ',' order by t.name), '') from (
    select schemaname || '.' || relname as name,
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, relname), false, true, '')))[1]::text as c
    from pg_stat_user_tables
    where schemaname in ('app_tea', 'app_shrimp_farm', 'app_dragon_fruit', 'app_lychee_orchard', 'app_rice_coop')
       or (schemaname, relname) in (('core', 'households'), ('telemetry', 'asset_readings'), ('telemetry', 'assets'))) t"
}
# mx_snapshot: the MX rows a reset deletes (not the seasons: a season is a catalogue row of the cooperative, added if absent and kept).
mx_snapshot() {
  psql_app "select concat_ws(',', (select count(*) from core.households h join core.htx_profiles x on x.id = h.htx_profile_id where x.htx_code = 'MX'),
    (select count(*) from app_rice_coop.plots where htx_code = 'MX'), (select count(*) from app_rice_coop.plantings where htx_code = 'MX'),
    (select count(*) from app_rice_coop.stages where htx_code = 'MX'), (select count(*) from app_rice_coop.input_logs where htx_code = 'MX'),
    (select count(*) from app_rice_coop.water_readings where htx_code = 'MX'), (select count(*) from app_rice_coop.harvest_lots where htx_code = 'MX'))"
}
# fk_orphans: every foreign key of the generated schemas; any "ORPHANS" line fails the run.
fk_orphans() {
  local out; out="$($COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -f - < platform/tests/demo-data-fk-orphans.sql 2>&1)" \
    || fail "the foreign-key check did not run: $out"
  if grep -q "ORPHANS" <<<"$out"; then fail "orphan rows: $(grep ORPHANS <<<"$out" | tr '\n' ';')"; fi
  local checked; checked="$(sed -n 's/.*checked \([0-9]*\) foreign keys.*/\1/p' <<<"$out")"
  [ "${checked:-0}" -ge 50 ] && pass "no orphan among $checked foreign keys" || fail "the foreign-key check saw only '${checked:-0}' keys: $out"
}

# --- the run ---
export DXOS_ALLOW_DEMO_DATA=1  # the deliberate opt-in; the compose file defaults to 0
command -v docker >/dev/null || { echo "docker is required"; exit 1; }
echo "[demo data: generate]"
MX_BEFORE=""; MX_PRE_GENERATED=0
if htx_on MX && plugin_on rice-coop MX; then MX_PRE_GENERATED=$(generated MX); MX_BEFORE=$(mx_snapshot); fi
OUT="$(./dxos demo data 2>&1)" && pass "./dxos demo data exits 0" || fail "./dxos demo data failed: $OUT"
echo "$OUT"
SNAP_1=$(snapshot)

echo "[demo data: row counts]"
if htx_on TC; then
  min_rows "select count(*) from app_tea.fresh_leaf_tickets where starts_with(id, 'rd_TC_')" 2400 "TC has generated weighing tickets"
else expected TC "TC is not on this stack"; fi
if htx_on LB; then
  min_rows "select count(*) from app_tea.fresh_leaf_tickets where starts_with(id, 'rd_LB_')" 2000 "LB has generated weighing tickets"
else expected LB "LB is not on this stack"; fi
if htx_on ST && plugin_on shrimp-farm ST; then
  min_rows "select count(*) from app_shrimp_farm.feedings where htx_code = 'ST'" 3500 "ST has feeding lines"
  if [ "$(psql_app "select count(*) from app_shrimp_farm.feedings where htx_code = 'ST' and fed_on >= current_date - 20 and starts_with(id::text, 'd5d530')")" -gt 0 ]; then
    min_rows "select count(*) from telemetry.asset_readings where htx_code = 'ST' and asset_kind = 'pond'" 1000 "ST ponds with a crop have sensor readings"
  else skip "no ST pond has a crop in the last 20 days: no sensor readings expected"; fi
else expected ST "shrimp-farm is not installed for ST"; fi
if htx_on BT && plugin_on dragon-fruit BT; then
  min_rows "select count(*) from app_dragon_fruit.intake_tickets where htx_code = 'BT'" 600 "BT has intake tickets"
  min_rows "select count(*) from app_dragon_fruit.export_lots where htx_code = 'BT'" 40 "BT has export lots"
else skip "dragon-fruit is not installed for BT"; fi
if htx_on LN && plugin_on lychee-orchard LN; then
  min_rows "select count(*) from app_lychee_orchard.harvest_lots where htx_code = 'LN' and starts_with(recorded_by_sub, 'rd_LN_')" 60 "LN has generated lots"
  min_rows "select count(*) from app_lychee_orchard.orchard_blocks where htx_code = 'LN' and starts_with(household_id, 'rd_LN_')" 50 "LN has generated blocks"
else expected LN "lychee-orchard is not installed for LN"; fi
if htx_on MX && plugin_on rice-coop MX; then
  min_rows "select count(*) from app_rice_coop.water_readings where htx_code = 'MX'" 800 "MX has water readings"
else expected MX "rice-coop is not installed for MX"; fi

echo "[demo data: invariants]"
if htx_on LN && plugin_on lychee-orchard LN; then
  assert_eq "$(psql_app "select count(*) from app_lychee_orchard.harvest_lots l join app_lychee_orchard.spray_logs s on s.htx_code = l.htx_code and s.block_code = l.block_code and s.voided_at IS NULL and s.sprayed_on <= l.harvested_on where starts_with(l.recorded_by_sub, 'rd_LN_') and l.harvested_on < s.phi_until")" 0 "no generated lychee lot is inside the PHI of a spray"
  assert_eq "$(psql_app "select count(*) from app_lychee_orchard.harvest_lots where starts_with(recorded_by_sub, 'rd_LN_') and phi_breach")" 0 "no generated lychee lot is flagged phi_breach"
  assert_eq "$(hh_mismatch app_lychee_orchard.orchard_blocks)" 0 "LN blocks belong to the cooperative of their household"
fi
if htx_on MX && plugin_on rice-coop MX; then
  assert_eq "$(psql_app "select count(*) from (select plot_code, measured_on from app_rice_coop.water_readings where htx_code = 'MX' group by 1, 2 having count(*) > 1) d")" 0 "one water reading per rice plot and day"
  assert_eq "$(hh_mismatch app_rice_coop.plots)" 0 "MX plots belong to the cooperative of their household"
  assert_eq "$(psql_app "select count(*) from app_rice_coop.stages b join app_rice_coop.stages a on a.htx_code = b.htx_code and a.season_code = b.season_code and a.plot_code = b.plot_code join app_rice_coop.plantings p on p.htx_code = b.htx_code and p.season_code = b.season_code and p.plot_code = b.plot_code where starts_with(p.created_by_sub, 'rd_MX_') and b.done_on is not null and array_position(array['SOWING','TILLERING','PANICLE','FLOWERING','RIPENING','HARVEST'], a.stage::text) = array_position(array['SOWING','TILLERING','PANICLE','FLOWERING','RIPENING','HARVEST'], b.stage::text) - 1 and (a.done_on is null or a.done_on > b.done_on)")" 0 "rice stages are done in order (a stage is done only after the one before it)"
  assert_eq "$(psql_app "select count(*) from app_rice_coop.harvest_lots l join app_rice_coop.stages s on s.htx_code = l.htx_code and s.season_code = l.season_code and s.plot_code = l.plot_code and s.stage = 'RIPENING' where starts_with(l.recorded_by_sub, 'rd_MX_') and (s.done_on is null or s.done_on > l.harvested_on)")" 0 "no generated rice lot comes before its ripening stage is done"
fi
if htx_on BT && plugin_on dragon-fruit BT; then
  assert_eq "$(psql_app "select count(*) from app_dragon_fruit.intake_tickets t join app_dragon_fruit.cultivation_logs l on l.htx_code = t.htx_code and l.orchard_id = t.orchard_id and l.activity = 'SPRAY' and l.performed_on <= t.harvested_on and l.performed_on >= t.harvested_on - 365 and not exists (select 1 from app_dragon_fruit.cultivation_logs c where c.htx_code = l.htx_code and c.corrects_id = l.id) left join app_dragon_fruit.pesticide_market_phis m on m.htx_code = l.htx_code and m.pesticide_id = l.pesticide_id and m.market_code = t.market_code where starts_with(t.id::text, 'd5d540') and (m.phi_days is null or t.harvested_on < l.performed_on + m.phi_days)")" 0 "no generated BT ticket is inside the interval of a spray for its market"
  assert_eq "$(hh_mismatch app_dragon_fruit.orchards)" 0 "BT orchards belong to the cooperative of their household"
  assert_eq "$(psql_app "select count(*) from app_dragon_fruit.export_lots l join app_dragon_fruit.packing_batches b on b.htx_code = l.htx_code and b.id = l.batch_id left join app_dragon_fruit.packing_facilities f on f.htx_code = b.htx_code and f.id = b.facility_id where l.id::text ~ '^d5d540' and (f.id is null or not (l.market_code = any (f.allowed_markets)) or (l.created_at at time zone 'Asia/Ho_Chi_Minh')::date > f.valid_to or exists (select 1 from app_dragon_fruit.batch_tickets bt join app_dragon_fruit.intake_tickets t on t.htx_code = bt.htx_code and t.id = bt.ticket_id join app_dragon_fruit.orchards o on o.htx_code = t.htx_code and o.id = t.orchard_id left join app_dragon_fruit.growing_area_codes g on g.htx_code = o.htx_code and g.id = o.puc_id where bt.htx_code = b.htx_code and bt.batch_id = b.id and (g.id is null or not (l.market_code = any (g.allowed_markets)) or (l.created_at at time zone 'Asia/Ho_Chi_Minh')::date not between g.valid_from and g.valid_to)))")" 0 "every generated BT export lot passes the PUC and PHC gate"
  assert_eq "$(psql_app "select count(*) from app_dragon_fruit.packing_batches b where b.id::text ~ '^d5d540' and (b.kg_out > b.kg_in or (b.shrinkage_pct > 8 and b.shrinkage_reason = ''))")" 0 "BT batches keep the mass balance and give a reason above the shrinkage threshold"
fi
if htx_on ST && plugin_on shrimp-farm ST; then
  assert_eq "$(hh_mismatch app_shrimp_farm.ponds)" 0 "ST ponds belong to the cooperative of their household"
  assert_eq "$(psql_app "select count(*) from app_shrimp_farm.harvests h join app_shrimp_farm.pond_events e on e.htx_code = h.htx_code and e.pond_code = h.pond_code and e.kind = 'DRUG' where h.id::text ~ '^d5d530' and h.harvested_on between e.event_on and e.event_on + e.withdrawal_days")" 0 "no generated ST harvest lot is inside a drug withdrawal"
  assert_eq "$(psql_app "select count(*) from app_shrimp_farm.harvest_schedules s join app_shrimp_farm.pond_events e on e.htx_code = s.htx_code and e.pond_code = s.pond_code and e.kind = 'DRUG' where s.id::text ~ '^d5d530' and s.planned_on between e.event_on and e.event_on + e.withdrawal_days")" 0 "no generated ST harvest schedule is inside a drug withdrawal"
  assert_eq "$(psql_app "select count(*) from (select f.pond_code, f.fed_on from app_shrimp_farm.feedings f where f.htx_code = 'ST' and f.id::text ~ '^d5d530' and not exists (select 1 from app_shrimp_farm.feedings c where c.htx_code = f.htx_code and c.corrects_id = f.id) group by 1, 2 having count(*) > 1) d")" 0 "one effective feeding line per generated ST pond and day (a corrected line is replaced, not added)"
  assert_eq "$(psql_app "select count(*) from app_shrimp_farm.ponds p where starts_with(p.household_id, 'rd_ST_') and (p.withdrawal_until is distinct from (select max(e.event_on + e.withdrawal_days) from app_shrimp_farm.pond_events e where e.htx_code = p.htx_code and e.pond_code = p.code and e.kind = 'DRUG' and not exists (select 1 from app_shrimp_farm.pond_events c where c.htx_code = e.htx_code and c.corrects_id = e.id)) or p.disease_lock <> exists (select 1 from app_shrimp_farm.disease_incidents i where i.htx_code = p.htx_code and i.pond_code = p.code and i.status = 'OPEN'))")" 0 "ST ponds carry the withdrawal date and the disease lock their log says"
  assert_eq "$(psql_app "select count(*) from app_shrimp_farm.pond_events e join app_shrimp_farm.disease_incidents i on i.htx_code = e.htx_code and i.pond_code = e.pond_code where e.kind = 'WATER_OUT' and e.id::text ~ '^d5d530' and e.event_on >= i.reported_on and (i.closed_on is null or e.event_on < i.closed_on)")" 0 "no generated ST pond lets water out while a disease report of it is open"
fi
if htx_on TC; then
  assert_eq "$(psql_app "select count(*) from app_tea.fresh_leaf_tickets t join app_tea.journal_entries e on e.parcel_id = t.parcel_id and starts_with(e.id, 'rd_') join app_tea.journal_activities a on a.journal_entry_id = e.id where starts_with(t.id, 'rd_') and a.withdrawal_days > 0 and (e.entry_date + interval '7 hours')::date <= (t.weighed_at + interval '7 hours')::date and (t.weighed_at + interval '7 hours')::date < (e.entry_date + interval '7 hours')::date + a.withdrawal_days")" 0 "no generated tea ticket comes from a parcel inside the PHI of a spray"
  assert_eq "$(psql_app "select count(*) from app_tea.fresh_leaf_tickets t join core.households h on h.id = t.household_id where starts_with(t.id, 'rd_') and h.htx_profile_id is distinct from t.htx_profile_id")" 0 "tea tickets belong to the cooperative of their household"
fi

echo "[demo data: foreign keys]"
fk_orphans

echo "[demo data: second run]"
OUT2="$(./dxos demo data 2>&1)" && pass "the second ./dxos demo data exits 0" || fail "the second run failed: $OUT2"
for htx in TC LB ST BT LN MX; do
  if [ "$(generated "$htx")" -gt 0 ]; then
    grep -q "^$htx: đã có, không thêm gì" <<<"$OUT2" && pass "$htx: the second run adds nothing" || fail "$htx: the second run did not say 'đã có, không thêm gì': $OUT2"
  fi
done
assert_eq "$(snapshot)" "$SNAP_1" "the row counts are the same after the second run"

echo "[demo data: reset of MX]"
if htx_on MX && plugin_on rice-coop MX; then
  MX_FULL=$(mx_snapshot)
  ./dxos demo data MX --reset >/dev/null && pass "./dxos demo data MX --reset exits 0" || fail "./dxos demo data MX --reset"
  assert_eq "$(generated MX)" 0 "the reset removed every generated MX household"
  if [ "$MX_PRE_GENERATED" = 0 ]; then
    assert_eq "$(mx_snapshot)" "$MX_BEFORE" "the reset brought MX back to its counts before the generation"
  else skip "MX was already generated before this run: no pre-generation counts to compare"; fi
  ./dxos demo data MX >/dev/null && pass "MX is generated again" || fail "./dxos demo data MX"
  assert_eq "$(mx_snapshot)" "$MX_FULL" "the regenerated MX has the same counts as the first generation"
else expected MX "rice-coop is not installed for MX"; fi
fk_orphans
