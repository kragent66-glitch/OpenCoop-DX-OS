# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Static checks of the Phase 4 sector demos (lychee cooperative LN, rice cooperative MX) and of the job that runs their acceptance.

The smoke and the browser story need a stack and run in CI (job `sector-acceptance`); these tests keep the files they rely on
consistent with each other. test_smoke_scripts.py is not touched (spec 2026-12-01, section 4.7).
"""
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEMO = ROOT / "platform" / "demo"
SEED_LYCHEE = DEMO / "seed-lychee.sh"
SMOKE_SECTORS = ROOT / "platform" / "tests" / "smoke-sectors.sh"
LN_SQL = DEMO / "ln-htx.sql"
LN_FARMER_ID = "6f2c9a10-1b3d-4e5f-8a01-0000000000c1"
SEED_RICE = DEMO / "seed-rice.sh"
MX_SQL = DEMO / "mx-htx.sql"
MX_FARMER_ID = "6f2c9a10-1b3d-4e5f-8a01-0000000000d1"


def code_of(path):
    """The script without its comment lines, so a word in a comment is never taken for a command."""
    return "\n".join(line for line in path.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#"))


def ci_job(name):
    text = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    match = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  [a-z][a-z0-9-]*:\n|\Z)", text, re.S | re.M)
    assert match, f"job {name} not in ci.yml"
    return match.group(1)


def test_lychee_seed_parses_is_executable_and_runs_seed_demo_as_an_exec_argv():
    assert subprocess.run(["bash", "-n", str(SEED_LYCHEE)], capture_output=True, text=True).returncode == 0
    assert SEED_LYCHEE.stat().st_mode & 0o111
    text = code_of(SEED_LYCHEE)
    assert "HTX=LN" in text and "APP=lychee-orchard" in text
    assert '"app-$APP" "/$APP" seed-demo "$HTX"' in text  # the image has no shell: never through sh -c
    assert '"$DXOS" install "miniapps/$APP" --htx "$HTX"' in text
    assert "manager_ln officer_ln farmer_ln" in text and '--password "$DEMO_PASSWORD"' in text
    assert "mosquitto" not in text and "mosquitto_pub" not in text  # no MQTT for this sector
    # postgres and web checked first, then the cooperative's SQL, the accounts, the install, the seed, the agent note last
    order = [text.index(step) for step in ("--status running postgres", "--status running web", "platform/demo/ln-htx.sql",
                                           '"$DXOS" demo accounts', '"$DXOS" install', 'seed-demo "$HTX"')]
    order.append(text.rindex("agent_note"))  # the call, last
    assert order == sorted(order)


def test_ln_profile_sql_describes_the_cooperative_and_its_households():
    sql = LN_SQL.read_text(encoding="utf-8")
    values = re.search(r"values \('(\w+)', '(\w+)', '([^']+)', '([^']+)', '(\d+)', ARRAY\['([^']+)'\], '(\{\})'", sql)
    assert values, sql
    assert values.groups() == ("htx_ln", "LN", "HTX Vải thiều Lục Ngạn", "Xã Phượng Sơn, Huyện Lục Ngạn, Tỉnh Bắc Giang",
                               "0900500000", "Vải thiều Thanh Hà", "{}")
    assert "on conflict (htx_code) do nothing" in sql
    for n in (1, 2, 3):
        assert f"'hh_ln_{n}'" in sql and f"'090050000{n}'" in sql
    assert sql.count("on conflict") == 2 and sql.count("now()") == 2
    assert f"'{LN_FARMER_ID}'" in sql  # hh_ln_1 is linked to farmer_ln


def test_ln_accounts_agree_between_the_realm_dxos_and_the_sql():
    realm = json.loads((ROOT / "docker" / "keycloak" / "realm-agrimarket.json").read_text(encoding="utf-8"))
    users = {u["username"]: u for u in realm["users"]}
    for name, role in (("manager_ln", "manager"), ("officer_ln", "officer"), ("farmer_ln", "farmer")):
        user = users[name]
        assert user["realmRoles"] == [role] and user["attributes"]["htx_code"] == ["LN"]
        assert user["credentials"][0]["value"] == "Test1234!"
    assert users["farmer_ln"]["id"] == LN_FARMER_ID
    assert "id" not in users["manager_ln"] and "id" not in users["officer_ln"]
    names = [u["username"] for u in realm["users"]]
    assert names.index("accountant_tc") < names.index("manager_ln") < names.index("farmer_ln") < names.index("platform_admin")
    dxos = (ROOT / "dxos").read_text(encoding="utf-8")
    assert 'DEMO_USERS_LN="manager_ln officer_ln farmer_ln"' in dxos
    assert f"farmer_ln) echo \"farmer|LN|{LN_FARMER_ID}|" in dxos
    assert 'manager_ln) echo "manager|LN||' in dxos and 'officer_ln) echo "officer|LN||' in dxos
    assert "$DEMO_USERS_LN" in dxos.split("[[ \" $DEMO_USERS", 1)[1].split("\n", 1)[0]  # the name check accepts them


def test_makefile_has_the_lychee_target_and_demo_up_runs_it_before_shrimp():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "\n.PHONY: demo-seed-lychee\n" in makefile  # its own line, next to the shared one
    assert "\ndemo-seed-lychee: gateway-sync\n\tbash platform/demo/seed-lychee.sh\n" in makefile
    recipe = makefile.split("\ndemo-up: ", 1)[1]
    assert recipe.index("$(MAKE) demo-seed-lychee") < recipe.index("$(MAKE) demo-seed-shrimp")


def test_sector_acceptance_job_has_a_timeout_and_runs_the_smoke_first():
    job = ci_job("sector-acceptance")
    assert re.search(r"^    timeout-minutes: 25$", job, re.M)
    assert "runs-on: ubuntu-latest" in job
    steps = [job.index(s) for s in ("run: bash platform/tests/smoke-sectors.sh", "run: bash platform/demo/seed-shrimp.sh",
                                    "run: bash platform/demo/seed-lychee.sh", "name: Lychee Orchard Story Browser Test",
                                    "name: Upload Screenshots", "name: Docker Logs on Failure")]
    assert steps == sorted(steps)
    assert "E2E_LYCHEE_ORCHARD: installed" in job and "tests/e2e/story/lychee-orchard.spec.ts" in job


def test_browser_store_and_apps_smoke_are_not_given_the_new_steps():
    for name in ("browser-store", "apps-smoke"):
        job = ci_job(name)
        assert "smoke-sectors.sh" not in job and "seed-lychee.sh" not in job and "lychee" not in job


def test_smoke_sectors_parses_defines_helpers_before_use_and_has_both_sections():
    assert subprocess.run(["bash", "-n", str(SMOKE_SECTORS)], capture_output=True, text=True).returncode == 0
    text = code_of(SMOKE_SECTORS)
    assert 'echo "[households: every cooperative]"' in text and 'echo "[lychee-orchard acceptance]"' in text
    assert text.index("[households: every cooperative]") < text.index("[lychee-orchard acceptance]")
    defined = {}
    for match in re.finditer(r"^([a-z_][a-z0-9_]*)\(\) \{", text, re.M):
        defined.setdefault(match.group(1), match.start())
    assert defined, "no helper found"
    for name, at in defined.items():
        uses = [m.start() for m in re.finditer(rf"(?<![A-Za-z0-9_-]){name}(?![A-Za-z0-9_-])", text) if m.start() != at]
        assert not uses or min(uses) > at, f"{name} is used above its definition"
    # stops when a Phase 4 plugin is already installed; sources the shared helpers
    assert "lychee-orchard rice-coop" in text and "platform/tests/tokens.sh" in text and "platform/tests/lib-zalo.sh" in text
    # never passes vacuously: the lychee section ends on assertions, and each section cleans up what it made
    assert text.count("assert_eq") >= 25
    assert "./dxos remove lychee-orchard --purge" in text


def test_rice_seed_parses_is_executable_and_runs_seed_demo_as_an_exec_argv():
    assert subprocess.run(["bash", "-n", str(SEED_RICE)], capture_output=True, text=True).returncode == 0
    assert SEED_RICE.stat().st_mode & 0o111
    text = code_of(SEED_RICE)
    assert "HTX=MX" in text and "APP=rice-coop" in text
    assert '"app-$APP" "/$APP" seed-demo "$HTX"' in text
    assert '"$DXOS" install "miniapps/$APP" --htx "$HTX"' in text
    assert "manager_mx officer_mx farmer_mx" in text and '--password "$DEMO_PASSWORD"' in text
    assert "mosquitto" not in text
    order = [text.index(step) for step in ("--status running postgres", "--status running web", "platform/demo/mx-htx.sql",
                                           '"$DXOS" demo accounts', '"$DXOS" install', 'seed-demo "$HTX"')]
    assert order == sorted(order)


def test_mx_profile_sql_matches_the_plugin_demo_and_the_realm():
    sql = MX_SQL.read_text(encoding="utf-8")
    values = re.search(r"values \('(\w+)', '(\w+)', '([^']+)', '([^']+)', '(\d+)', ARRAY\['([^']+)'\], '(\{\})'", sql)
    assert values, sql
    assert values.groups() == ("htx_mx", "MX", "HTX Lúa Tôm Mỹ Xuyên", "Xã Tham Đôn, Huyện Mỹ Xuyên, Tỉnh Sóc Trăng",
                               "0900600000", "Lúa ST25", "{}")
    assert "on conflict (htx_code) do nothing" in sql
    for n in (1, 2, 3):
        assert f"'hh_mx_{n}'" in sql and f"'090060000{n}'" in sql
    assert sql.count("on conflict") == 2 and sql.count("now()") == 2
    assert f"'{MX_FARMER_ID}'" in sql
    # the plugin's seed uses the same households and farmer id
    seed = (ROOT / "miniapps" / "rice-coop" / "seed.go").read_text(encoding="utf-8")
    assert f'"{MX_FARMER_ID}"' in seed and 'demoHtx = "MX"' in seed
    for n in (1, 2, 3):
        assert f"hh_mx_{n}" in seed


def test_mx_accounts_agree_between_the_realm_and_dxos():
    realm = json.loads((ROOT / "docker" / "keycloak" / "realm-agrimarket.json").read_text(encoding="utf-8"))
    users = {u["username"]: u for u in realm["users"]}
    for name, role in (("manager_mx", "manager"), ("officer_mx", "officer"), ("farmer_mx", "farmer")):
        user = users[name]
        assert user["realmRoles"] == [role] and user["attributes"]["htx_code"] == ["MX"]
        assert user["credentials"][0]["value"] == "Test1234!"
    assert users["farmer_mx"]["id"] == MX_FARMER_ID
    assert "id" not in users["manager_mx"] and "id" not in users["officer_mx"]
    names = [u["username"] for u in realm["users"]]
    assert names.index("accountant_tc") < names.index("manager_mx") < names.index("farmer_mx") < names.index("platform_admin")
    dxos = (ROOT / "dxos").read_text(encoding="utf-8")
    assert 'DEMO_USERS_MX="manager_mx officer_mx farmer_mx"' in dxos
    assert f"farmer_mx) echo \"farmer|MX|{MX_FARMER_ID}|" in dxos
    assert 'manager_mx) echo "manager|MX||' in dxos and 'officer_mx) echo "officer|MX||' in dxos
    assert "$DEMO_USERS_MX" in dxos.split("[[ \" $DEMO_USERS", 1)[1].split("\n", 1)[0]


def test_makefile_has_the_rice_target_and_demo_up_runs_both_demos_before_shrimp():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "\n.PHONY: demo-seed-rice\n" in makefile
    assert "\ndemo-seed-rice: gateway-sync\n\tbash platform/demo/seed-rice.sh\n" in makefile
    recipe = makefile.split("\ndemo-up: ", 1)[1]
    assert recipe.index("$(MAKE) demo-seed\n") < recipe.index("$(MAKE) demo-seed-lychee") < recipe.index("$(MAKE) demo-seed-rice") \
        < recipe.index("$(MAKE) demo-seed-shrimp")


def test_sector_acceptance_job_seeds_mx_runs_the_rice_story_and_ends_on_the_four_sector_check():
    job = ci_job("sector-acceptance")
    steps = [job.index(s) for s in ("run: bash platform/tests/smoke-sectors.sh", "run: bash platform/demo/seed-lychee.sh",
                                    "run: bash platform/demo/seed-rice.sh", "name: Lychee Orchard Story Browser Test",
                                    "name: Rice Coop Story Browser Test", "name: Four Sector Check",
                                    "name: Upload Screenshots", "name: Docker Logs on Failure")]
    assert steps == sorted(steps)
    assert "E2E_RICE_COOP: installed" in job and "tests/e2e/story/rice-coop.spec.ts" in job
    check = job.split("name: Four Sector Check", 1)[1].split("- name:", 1)[0]
    assert "docker compose -f docker/docker-compose.yml exec -T postgres psql" in check
    for expected in ("shrimp-farm|ST", "lychee-orchard|LN", "rice-coop|MX", "tea-core"):
        assert expected in check
    assert "'TC'" in check and "'LB'" in check


def test_smoke_sectors_has_the_rice_section_after_the_lychee_one_and_purges_rice_on_exit():
    text = code_of(SMOKE_SECTORS)
    assert 'echo "[rice-coop acceptance]"' in text
    assert text.index("[lychee-orchard acceptance]") < text.index("[rice-coop acceptance]")
    assert text.count("./dxos remove rice-coop --purge") >= 2  # the cleanup and the section's own purge
    assert "mx-htx.sql" in text and "RICE_LOT_RECORDED" in text and "app.rice-coop.harvest_lot.recorded" in text
    assert "RC_AUDIT_MAX" in text and "RC_AUDIT_FLOOR" in text  # purge check compares only rows from before the purge


SMOKE_DEMO_DATA = ROOT / "platform" / "tests" / "smoke-demo-data.sh"
FK_ORPHANS = ROOT / "platform" / "tests" / "demo-data-fk-orphans.sql"


def test_demo_data_smoke_parses_defines_helpers_before_use_and_checks_the_invariants():
    assert subprocess.run(["bash", "-n", str(SMOKE_DEMO_DATA)], capture_output=True, text=True).returncode == 0
    assert SMOKE_DEMO_DATA.stat().st_mode & 0o111
    text = code_of(SMOKE_DEMO_DATA)
    helpers = re.findall(r"^([a-z_]+)\(\) \{", text, re.M)
    assert {"skip", "expected", "plugin_on", "hh_mismatch", "min_rows", "snapshot", "mx_snapshot", "fk_orphans"} <= set(helpers)
    body = SMOKE_DEMO_DATA.read_text(encoding="utf-8").split("# --- the run ---", 1)  # the marker is a comment
    assert len(body) == 2 and all(f"{name}() {{" not in body[1] for name in helpers)  # nothing is defined after the run starts
    for expected in ("./dxos demo data", "./dxos demo data MX --reset", "đã có, không thêm gì", "phi_until", "voided_at IS NULL", "phi_breach",
                     "measured_on", "pesticide_market_phis", "withdrawal_days", "demo-data-fk-orphans.sql", "ORPHANS",
                     "array_position", "pg_stat_user_tables", "PUC and PHC gate", "disease_incidents", "withdrawal_until", '"${CI:-}" = true'):
        assert expected in text, expected
    for plugin in ("shrimp-farm", "dragon-fruit", "lychee-orchard", "rice-coop"):
        assert f"plugin_on {plugin}" in text
    assert "TC|LB|ST|LN|MX" in text  # under CI a missing sector that the job installs fails; BT is skipped
    assert "app_rice_coop.seasons" not in text.split("mx_snapshot() {", 1)[1].split("# fk_orphans", 1)[0]  # a season is a kept catalogue row
    assert re.search(r"harvest_lots where htx_code = 'LN'[^\n]*\" (\d+) ", text) and int(re.search(r"harvest_lots where htx_code = 'LN'[^\n]*\" (\d+) ", text).group(1)) >= 60
    sql = FK_ORPHANS.read_text(encoding="utf-8")
    assert "ORPHANS" in sql and "app_rice_coop" in sql and "telemetry" in sql and sql.startswith("-- SPDX-License-Identifier: MIT")


def test_sector_acceptance_runs_the_demo_data_smoke_after_the_rice_seed_and_before_the_stories():
    job = ci_job("sector-acceptance")
    steps = [job.index(s) for s in ("run: bash platform/demo/seed-rice.sh", "name: Demo Data Smoke", "name: Lychee Orchard Story Browser Test",
                                    "name: Rice Coop Story Browser Test", "name: Four Sector Check")]
    assert steps == sorted(steps)
    step = job.split("name: Demo Data Smoke", 1)[1].split("- name:", 1)[0]
    assert "run: bash platform/tests/smoke-demo-data.sh" in step
