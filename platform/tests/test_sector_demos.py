# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Static checks of the Phase 4 sector demos (lychee cooperative LN) and of the job that runs their acceptance.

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
    assert re.search(r"^    timeout-minutes: 45$", job, re.M)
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
