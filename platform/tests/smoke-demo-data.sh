#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Acceptance of the realistic dev data (spec docs/specs/2026-12-01-realistic-dev-data-design.md, section 6): `./dxos demo data` on the stack
# after the sector seeds. It generates a year of history for TC, LB, ST, BT, LN and MX, checks a minimum of rows per cooperative and table,
# the invariants of the sectors as SQL, every foreign key for orphans, a second run that adds nothing, and `--reset` of MX back to its counts.
# A sector whose plugin is not installed for its cooperative is skipped with a message, and so is a cooperative that is not on the stack.
# The minimums are 80% of the plan sizes where the size does not depend on the day the run is made (tea) and a floor where it does (the
# shrimp crops, the lychee season, the rice season, the cold rooms move with the date).
# shellcheck disable=SC1091,SC2015  # the sourced helpers are not followed; `check && pass || fail` is the idiom of the smokes (pass never fails)
set -euo pipefail
cd "$(dirname "$0")/../.."
source platform/tests/lib.sh

# --- helpers: every one is defined above its first use ---
skip() { echo "SKIP: $*"; }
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
# snapshot: the row counts the generator writes (the plugins that are installed), one line, to compare before and after.
snapshot() {
  local parts="(select count(*) from core.households), (select count(*) from app_tea.fresh_leaf_tickets), (select count(*) from telemetry.asset_readings)"
  plugin_on shrimp-farm ST && parts="$parts, (select count(*) from app_shrimp_farm.feedings)"
  plugin_on dragon-fruit BT && parts="$parts, (select count(*) from app_dragon_fruit.intake_tickets)"
  plugin_on lychee-orchard LN && parts="$parts, (select count(*) from app_lychee_orchard.harvest_lots)"
  plugin_on rice-coop MX && parts="$parts, (select count(*) from app_rice_coop.water_readings)"
  psql_app "select concat_ws(',', $parts)"
}
mx_snapshot() {
  psql_app "select concat_ws(',', (select count(*) from core.households h join core.htx_profiles x on x.id = h.htx_profile_id where x.htx_code = 'MX'),
    (select count(*) from app_rice_coop.plots where htx_code = 'MX'), (select count(*) from app_rice_coop.seasons where htx_code = 'MX'),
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
else skip "TC is not on this stack"; fi
if htx_on LB; then
  min_rows "select count(*) from app_tea.fresh_leaf_tickets where starts_with(id, 'rd_LB_')" 2000 "LB has generated weighing tickets"
else skip "LB is not on this stack"; fi
if htx_on ST && plugin_on shrimp-farm ST; then
  min_rows "select count(*) from app_shrimp_farm.feedings where htx_code = 'ST'" 3500 "ST has feeding lines"
  if [ "$(psql_app "select count(*) from app_shrimp_farm.feedings where htx_code = 'ST' and fed_on >= current_date - 20 and starts_with(id::text, 'd5d530')")" -gt 0 ]; then
    min_rows "select count(*) from telemetry.asset_readings where htx_code = 'ST' and asset_kind = 'pond'" 1000 "ST ponds with a crop have sensor readings"
  else skip "no ST pond has a crop in the last 20 days: no sensor readings expected"; fi
else skip "shrimp-farm is not installed for ST"; fi
if htx_on BT && plugin_on dragon-fruit BT; then
  min_rows "select count(*) from app_dragon_fruit.intake_tickets where htx_code = 'BT'" 600 "BT has intake tickets"
  min_rows "select count(*) from app_dragon_fruit.export_lots where htx_code = 'BT'" 40 "BT has export lots"
else skip "dragon-fruit is not installed for BT"; fi
if htx_on LN && plugin_on lychee-orchard LN; then
  min_rows "select count(*) from app_lychee_orchard.harvest_lots where htx_code = 'LN' and starts_with(recorded_by_sub, 'rd_LN_')" 1 "LN has generated lots"
else skip "lychee-orchard is not installed for LN"; fi
if htx_on MX && plugin_on rice-coop MX; then
  min_rows "select count(*) from app_rice_coop.water_readings where htx_code = 'MX'" 800 "MX has water readings"
else skip "rice-coop is not installed for MX"; fi

echo "[demo data: invariants]"
if htx_on LN && plugin_on lychee-orchard LN; then
  assert_eq "$(psql_app "select count(*) from app_lychee_orchard.harvest_lots l join app_lychee_orchard.spray_logs s on s.htx_code = l.htx_code and s.block_code = l.block_code and s.voided_at IS NULL and s.sprayed_on <= l.harvested_on where starts_with(l.recorded_by_sub, 'rd_LN_') and l.harvested_on < s.phi_until")" 0 "no generated lychee lot is inside the PHI of a spray"
  assert_eq "$(psql_app "select count(*) from app_lychee_orchard.harvest_lots where starts_with(recorded_by_sub, 'rd_LN_') and phi_breach")" 0 "no generated lychee lot is flagged phi_breach"
  assert_eq "$(hh_mismatch app_lychee_orchard.orchard_blocks)" 0 "LN blocks belong to the cooperative of their household"
fi
if htx_on MX && plugin_on rice-coop MX; then
  assert_eq "$(psql_app "select count(*) from (select plot_code, measured_on from app_rice_coop.water_readings where htx_code = 'MX' group by 1, 2 having count(*) > 1) d")" 0 "one water reading per rice plot and day"
  assert_eq "$(hh_mismatch app_rice_coop.plots)" 0 "MX plots belong to the cooperative of their household"
fi
if htx_on BT && plugin_on dragon-fruit BT; then
  assert_eq "$(psql_app "select count(*) from app_dragon_fruit.intake_tickets t join app_dragon_fruit.cultivation_logs l on l.htx_code = t.htx_code and l.orchard_id = t.orchard_id and l.activity = 'SPRAY' and l.performed_on <= t.harvested_on and l.performed_on >= t.harvested_on - 365 and not exists (select 1 from app_dragon_fruit.cultivation_logs c where c.htx_code = l.htx_code and c.corrects_id = l.id) left join app_dragon_fruit.pesticide_market_phis m on m.htx_code = l.htx_code and m.pesticide_id = l.pesticide_id and m.market_code = t.market_code where starts_with(t.id::text, 'd5d540') and (m.phi_days is null or t.harvested_on < l.performed_on + m.phi_days)")" 0 "no generated BT ticket is inside the interval of a spray for its market"
  assert_eq "$(hh_mismatch app_dragon_fruit.orchards)" 0 "BT orchards belong to the cooperative of their household"
fi
if htx_on ST && plugin_on shrimp-farm ST; then
  assert_eq "$(hh_mismatch app_shrimp_farm.ponds)" 0 "ST ponds belong to the cooperative of their household"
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
else skip "rice-coop is not installed for MX"; fi
fk_orphans
