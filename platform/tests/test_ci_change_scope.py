# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""scripts/ci-change-scope.sh and the jobs it gates in ci.yml: light pull requests skip only the stack smokes."""
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
HEAVY = {"smoke-test-docker", "platform-smoke", "browser-core", "browser-store", "apps-smoke", "builder-smoke", "db-integration", "sector-acceptance"}


def scope(*paths):
    out = subprocess.run(["bash", str(ROOT / "scripts" / "ci-change-scope.sh")], input="\n".join(paths) + "\n",
                         capture_output=True, text=True, check=True).stdout.strip()
    return out


@pytest.mark.parametrize("paths", [
    ("workflows/officer-reminder.json", "apps/web/__tests__/workflows/officer-reminder.test.ts"),
    ("docs/miniapps.md", "README.md", "CHANGELOG.md", "site/index.html"),
    ("miniapps/tea-shop/README.md", "LICENSES/MIT.txt", "REUSE.toml"),
])
def test_light_changes_skip_the_stack(paths):
    assert scope(*paths) == "stack=false"


@pytest.mark.parametrize("paths", [
    ("apps/web/src/app/page.tsx",),
    ("docs/miniapps.md", "platform/tests/smoke-apps.sh"),
    ("apps/web/tests/e2e/story/tea-a3.spec.ts",),
    ("docs/templates/para-tea-cooperative/3-resources/x.md",),
    (".github/workflows/ci.yml",),
    ("apps/web/src/__tests__/db/database-layout-postgres.integration.test.ts",),  # the db-integration job runs it
    ("scripts/db-integration.sh",),
    (),
])
def test_anything_else_runs_the_stack(paths):
    assert scope(*paths) == "stack=true"


def test_only_the_stack_jobs_wait_for_the_scope():
    jobs = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))["jobs"]
    gated = {name for name, job in jobs.items() if job.get("if") == "needs.changes.outputs.stack == 'true'"}
    assert gated == HEAVY
    for name in HEAVY:
        assert "changes" in jobs[name]["needs"]
    run = jobs["changes"]["steps"][-1]["run"]
    assert 'if [ "$EVENT" != "pull_request" ]; then echo "stack=true"' in run  # push and release run everything
