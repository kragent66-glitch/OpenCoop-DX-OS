<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Wave 1 — Pilot-blocking security and AI fixes (P0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the pilot blockers F-00..F-03 from WP22-01 and the two P0 AI gaps from WP19-01 (unpriced model fail-open, prompt-fence break-out), released as Core 1.46.0.

**Architecture:** Configuration-first fixes. Keycloak gets a policy-hardened realm and a generated production realm (no demo users, secret from env) used by the release overlay in `start` mode; demo stacks opt back into demo users explicitly. Two small code fixes (public QR gate, weak-PIN denylist), one SQL trigger change (audit redaction), two agent fixes (unpriced model, fence escaping).

**Tech Stack:** Keycloak 24.0.5 realm JSON + docker compose overlays, Next.js 14 route/page code (TypeScript, jest), PostgreSQL plpgsql init SQL, Python agent (pytest).

**Spec:** `docs/masterplan/wave0/WP22-01.md` (F-00, F-01, F-02, F-03 and §8 "Đã quyết"), `docs/masterplan/wave0/WP19-01.md` (F3 d, F5, #210), `docs/masterplan/v0.9/07-Functional-Requirements/WP-22.md` and `WP-19.md`, ADR 0007. Master-plan task IDs: WP22-02 (F-00..F-03) and an early P0 slice of WP19-02 (Tech Lead ruling 2026-12-03: these two AI fixes are P0 and do not wait for WP12-02).

## Global Constraints

- Baseline: Core `main` at `1e20364a` (tag v1.45.0 + docs). Branch `fix/wave1-security-p0`.
- Never write secret or password values into code comments, docs, tests or commit messages; reference `file:line` only. Tests use obviously fake values (e.g. `test-secret-not-real`).
- Dev and CI keep working unchanged: `docker/docker-compose.yml` still runs `start-dev --import-realm` with the current demo realm, and every existing smoke/e2e login keeps passing.
- Existing installs are not mutated: realm import runs only on first start; upgrades are documented, not scripted.
- Farmers keep 6-digit PINs (product decision); only weak PINs are refused at registration.
- Money and food-safety behaviour must not change.
- Docs travel with code (repo rule): `CHANGELOG.md [1.46.0]`, `SYSTEM_DOCUMENTATION.md` version line + affected sections, README upgrade/rollback note, version bump to 1.46.0 everywhere the release checklist lists it (copy the 1.45.0 release commit `237da2e3` list of files).
- Commits: English Conventional Commits, identity `maiychrus25`, no AI attribution trailers.
- No `make`, `./dxos`, `docker compose up` on the owner's stack; container experiments use throwaway `docker run --rm` only, removed afterwards.

## Review Focus

1. An existing install upgraded to 1.46.0 keeps its old realm (import is first-start only): the release notes must tell operators to rotate the `nextjs-web` secret and remove demo users by hand — Task 8 checks the README/CHANGELOG wording names both steps.
2. Dev, CI smoke and e2e still log in with demo accounts after the realm split — Task 2 runs the realm-sync check and the existing realm policy tests; Task 8 relies on CI's Platform Smoke and Browser Smoke.
3. A farmer registering with `123456`, `000000` or `111111` is refused with a Vietnamese message, while `482915` passes — Task 3 tests both.
4. A DRAFT/READY lot code typed into `/q/<code>` by anyone returns the same not-found page as an unknown code (no "lot exists" oracle) — Task 4 tests DRAFT, READY, QR_EXPORTED and unknown.
5. An UPDATE to `households` that changes only `phone` still produces an audit event that shows a change happened without the value — Task 5 tests the redacted payload and the changed-fields marker.

---

### Task 1: Realm policy hardening (F-01)

**Files:**
- Modify: `docker/keycloak/realm-agrimarket.json` (realm-level keys only)
- Test: `platform/tests/test_realm_policy.py`

**Interfaces:**
- Produces: realm keys relied on by Task 2's generator: `bruteForceProtected`, `passwordPolicy`, `eventsEnabled`, `adminEventsEnabled`.

- [ ] **Step 1: Write failing tests** in `test_realm_policy.py`:
  - `test_brute_force_protection_is_on`: `realm["bruteForceProtected"] is True`, `realm["permanentLockout"] is False`, `realm["failureFactor"] == 5`, `realm["waitIncrementSeconds"] == 60`, `realm["maxFailureWaitSeconds"] == 900`, `realm["maxDeltaTimeSeconds"] == 43200`.
  - `test_password_policy_keeps_six_digit_pins`: `realm["passwordPolicy"] == "length(6) and notUsername"`.
  - `test_login_and_admin_events_are_recorded`: `realm["eventsEnabled"] is True`, `realm["eventsExpiration"] == 2592000`, `realm["adminEventsEnabled"] is True`, `realm["adminEventsDetailsEnabled"] is False`.
- [ ] **Step 2: Run** `cd platform && python -m pytest tests/test_realm_policy.py -q` (use the scratch venv `SCRATCH/venv-p0/bin/python` if the repo venv is missing) → the three new tests FAIL.
- [ ] **Step 3: Add the keys** at realm level next to `"sslRequired"` (line ~6) with exactly the values above.
- [ ] **Step 4: Run** the same pytest → all pass. Also confirm the JSON still parses with `python -c "import json;json.load(open('docker/keycloak/realm-agrimarket.json'))"`.
- [ ] **Step 5: Commit** `fix(auth): brute-force protection, password policy and login events in the realm`.

### Task 2: Production realm without demo users, Keycloak `start` in release (F-00)

**Files:**
- Create: `scripts/realm-production.py` (generator, stdlib only), `docker/keycloak/production/realm-agrimarket.json` (generated, committed), `docker/docker-compose.demo.yml`
- Modify: `docker/docker-compose.release.yml` (keycloak service), `Makefile` (`demo-up` adds `-f docker/docker-compose.demo.yml`; a check target wired into the existing `--check` list near `Makefile:261`), `.github/workflows/ci.yml` (run the generator `--check` in "Validate Scripts & Structure")
- Test: `platform/tests/test_realm_production.py`

**Interfaces:**
- Consumes: the hardened dev realm from Task 1.
- Produces: `scripts/realm-production.py [--check]` (exit 0 when the committed production realm equals the generated one; exit 1 with a one-line diff hint otherwise).

Decisions (Tech Lead):
- The production realm = the dev realm with: `users` removed (empty list); every confidential client's `secret` replaced by the Keycloak import placeholder `${KEYCLOAK_CLIENT_SECRET}` for `nextjs-web` (other confidential clients: same pattern with their existing env var names — find them in docker/*.example; if a client has no env var, STOP and report); `redirectUris`/`webOrigins`/`rootUrl` of `nextjs-web` replaced by `${DXOS_PUBLIC_WEB_URL}/*` / `${DXOS_PUBLIC_WEB_URL}` (use the env var the release compose already uses for the public web URL; find it — if none exists, STOP and report).
- Release overlay keycloak: `command: ["start", "--import-realm"]`, mount `./keycloak/production` as the import dir instead of the dev realm, set `KC_HTTP_ENABLED=true`, `KC_PROXY_HEADERS=xforwarded`, `KC_HOSTNAME=<public auth URL env>`; the entrypoint already refuses a default admin password — extend it to refuse an empty `KEYCLOAK_CLIENT_SECRET` or the value from `.env.local.example` (compare in the shell, never echo it).
- `docker/docker-compose.demo.yml` mounts the dev realm (with demo users) for demo stacks; `make demo-up` includes it. Header comment: "demo only — never on a pilot or production stack".

- [ ] **Step 1: Spike (throwaway, no commit):** prove Keycloak 24.0.5 substitutes `${ENV}` placeholders in `--import-realm` files: `docker run --rm` the keycloak image with a tiny realm containing a client secret `${TEST_SECRET}`, `TEST_SECRET=test-secret-not-real`, then read the client via the admin REST API; record the command and result in the task report. If substitution does not work, STOP and report (the Tech Lead will choose a post-start `kcadm` step instead).
- [ ] **Step 2: Write failing tests** `test_realm_production.py`: `test_production_realm_has_no_users` (`users == []`); `test_production_client_secret_is_a_placeholder` (`nextjs-web` secret == `"${KEYCLOAK_CLIENT_SECRET}"`); `test_production_redirects_use_the_public_url` (no `localhost` in `nextjs-web` redirectUris/webOrigins/rootUrl); `test_production_keeps_policies` (the Task 1 keys equal the dev realm's); `test_production_realm_is_in_sync` (running the generator in check mode exits 0).
- [ ] **Step 3: Run** → FAIL (no file).
- [ ] **Step 4: Implement** the generator (deterministic JSON: `indent=2`, `ensure_ascii=False`, trailing newline, key order preserved), generate the file, add the release/demo overlay changes, the Makefile and CI wiring.
- [ ] **Step 5: Run** the tests, `python3 scripts/realm-production.py --check`, `docker compose -f docker/docker-compose.yml -f docker/docker-compose.release.yml config -q` and the same with `-f docker/docker-compose.public.yml` and with `-f docker/docker-compose.demo.yml` (config only, no up) → all succeed.
- [ ] **Step 6: Commit** `fix(auth): release Keycloak runs start with a production realm; demo users only on demo stacks`.

### Task 3: Refuse weak PINs at registration (F-01)

**Files:**
- Modify: `apps/web/src/app/api/register/route.ts:19` (the `pin` schema)
- Test: the existing register route test (find it under `apps/web/src/__tests__`; extend it)

**Interfaces:**
- Produces: `isWeakPin(pin: string): boolean` exported from a small helper next to the route's domain code (put it in `apps/web/src/domain/auth/weak-pin.ts`).

- [ ] **Step 1: Failing tests:** `isWeakPin` true for `000000`, `111111`, `999999`, `123456`, `654321`, `012345`, `121212`; false for `482915`, `903817`. Route test: POST with pin `123456` → 400 with message `"Mã PIN quá dễ đoán, hãy chọn 6 chữ số khác"`; pin `482915` keeps today's success path.
- [ ] **Step 2: Run** `npx jest <those tests>` → FAIL.
- [ ] **Step 3: Implement** `isWeakPin`: all digits equal, strictly ascending or descending by 1 (wrapping not allowed), or a repeated 2-digit pair; add `.refine(p => !isWeakPin(p), 'Mã PIN quá dễ đoán, hãy chọn 6 chữ số khác')` after the existing regex.
- [ ] **Step 4: Run** the tests → PASS; `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: Commit** `fix(auth): refuse easily guessed PINs at registration`.

### Task 4: Public trace page shows QR-exported lots only (F-02)

**Files:**
- Modify: `apps/web/src/app/q/[lot_code]/public-page-data.ts:51-67` (or `page.tsx:45` — gate once, where `loadPublicPageData` decides)
- Test: `apps/web/src/__tests__/app/q-page-status.test.tsx` (extend) or a new `q-page-exported-only.test.tsx`

**Interfaces:**
- Consumes: the same rule as `app/api/lot/[lot_code]/certificate/route.ts:50-55` and `app/01/[gtin]/10/[lot_code]/route.ts:28`.

- [ ] **Step 1: Grep** for in-app links to `/q/` (components, emails, QR generation) and list in the report which statuses can reach them; if any staff screen links a DRAFT/READY lot to `/q/`, STOP and report.
- [ ] **Step 2: Failing tests:** `loadPublicPageData` (or the page) returns not-found for DRAFT and READY lots exactly as for an unknown code; QR_EXPORTED renders as today (from the locked `public_page_data` snapshot).
- [ ] **Step 3: Run** → FAIL for DRAFT/READY.
- [ ] **Step 4: Implement** the `status === 'QR_EXPORTED'` gate, same wording/404 as the certificate route.
- [ ] **Step 5: Run** the tests and the existing `q-page-status.test.tsx` → PASS.
- [ ] **Step 6: Commit** `fix(trace): the public lot page shows QR-exported lots only`.

### Task 5: Audit trail stops copying household phone, address and bank fields (F-03)

**Files:**
- Modify: `platform/postgres/init/03-audit-triggers.sql` (`audit.capture_row`)
- Test: a Postgres-backed test in the existing audit test suite (find where `audit.capture_row`/`verify_chain` are tested — e.g. `apps/web/src/__tests__/**/*.integration.test.ts` run by `bash scripts/db-integration.sh`, or `platform/tests`); add the new case there.

**Interfaces:**
- Produces: for `TG_TABLE_NAME = 'households'`, the stored OLD/NEW JSON has `phone`, `address`, `bank_bin`, `bank_account`, `bank_account_name` replaced by the string `"<redacted>"` (only when the source value is not null; null stays null), and NEW (or OLD for DELETE) gets `"_redacted_changed": [<names of redacted fields whose value differs between OLD and NEW>]` on UPDATE.

- [ ] **Step 1: Confirm** how init SQL reaches an existing database (does `platform-init` re-run `03-audit-triggers.sql`?) and write it in the report; the change must be `CREATE OR REPLACE` so a rerun applies it.
- [ ] **Step 2: Failing test:** insert a household with a phone and bank account → the audit event's NEW has `"<redacted>"` for those keys and no raw value anywhere in the row; update only `phone` → `_redacted_changed == ["phone"]`; `audit.verify_chain()` still returns ok; another audited table (e.g. `parcels`) is unchanged.
- [ ] **Step 3: Run** via `bash scripts/db-integration.sh <test>` (throwaway Postgres) → FAIL.
- [ ] **Step 4: Implement** a helper `audit.redact_row(tbl text, row jsonb) returns jsonb` and use it in `audit.capture_row`; keep the function idempotent.
- [ ] **Step 5: Run** → PASS, plus the existing audit tests.
- [ ] **Step 6: Commit** `fix(audit): household phone, address and bank fields are redacted in the audit trail`.

### Task 6: Unpriced external model counts as an exhausted budget (WP19-01 F3 d)

**Files:**
- Modify: `platform/agent/dxos_agent/providers/pricing.py`, `platform/agent/dxos_agent/settings.py:114-130` (`choose_providers`)
- Test: `platform/agent/tests/test_settings.py` (or the existing choose_providers tests) and `test_pricing.py`

**Interfaces:**
- Produces: `is_priced(model: str) -> bool` in `pricing.py`.

- [ ] **Step 1: Failing tests:** with an external provider whose resolved model is not in `PRICES_PER_MTOK` and `budget_has_limit=True`, `budget_exhausted=False` → `choose_providers` returns the internal (Ollama) provider and logs one warning naming the model and the agent; same model with `budget_has_limit=False` → external provider is used (unchanged); a priced model with budget left → external (unchanged).
- [ ] **Step 2: Run** `cd platform/agent && SCRATCH/venv-p0/bin/python -m pytest -q tests/<files>` → FAIL.
- [ ] **Step 3: Implement** `is_priced` and the extra condition in `choose_providers` (after `external.model` is resolved).
- [ ] **Step 4: Run** the full agent suite `python -m pytest -q tests` → all pass (585 + new).
- [ ] **Step 5: Commit** `fix(agent): an unpriced external model cannot run past a budget limit`.

### Task 7: Prompt fences cannot be closed by user text (#210 and the summarizer)

**Files:**
- Modify: `platform/agent/dxos_agent/agents/strategy.py:118,129`, `platform/agent/dxos_agent/agents/session_summarizer.py:121-124`
- Create: `platform/agent/dxos_agent/fence.py` with `fenced_json(value: Any) -> str` (json.dumps with `ensure_ascii=False, sort_keys=True`, then replace `<` with the JSON escape `\u003c` and `>` with `\u003e`)
- Test: `platform/agent/tests/test_fence.py` plus one case each in the strategy and summarizer tests

**Interfaces:**
- Produces: `fenced_json(value: Any) -> str`; `json.loads(fenced_json(v)) == v` for any JSON value.

- [ ] **Step 1: Failing tests:** a demand `requests_vi` containing `<<END_DEMAND_JSON>>` → the built user message contains exactly one `<<END_DEMAND_JSON>>`; a transcript turn containing `<<END_TRANSCRIPT_JSON>>` → exactly one closing fence; round-trip property for strings with `<`, `>`, Vietnamese text and numbers; the strategy input hash (`strategy.py:188-189`) is unchanged for inputs without `<`/`>`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `fenced_json` and use it only for the fenced blocks (not for the input hash).
- [ ] **Step 4: Run** the full agent suite → pass.
- [ ] **Step 5: Commit** `fix(agent): escape angle brackets inside prompt data fences (#210)`.

### Task 8: Release 1.46.0 docs

**Files:**
- Modify: the 1.45.0 release file list (see commit `237da2e3`): version in Makefile, README(.en), apps/web/package.json + lock, docs/demo-and-qa.md, docs/miniapps.md, core-version.txt, dxos_mcp.py; `CHANGELOG.md` `[1.46.0]`; `SYSTEM_DOCUMENTATION.md` version line and the auth/audit/agent sections touched; README upgrade note "Từ 1.45.x lên 1.46.0"; `docs/dev-setup.md` row; `docs/masterplan/v0.9/10-Delivery-Register.xlsx` is NOT edited here (the coordinator updates it).

- [ ] **Step 1:** CHANGELOG `[1.46.0]` lists Tasks 1–7 and closes #210; "Upgrade" says, for existing installs: rotate the `nextjs-web` client secret in Keycloak and set the same value in `KEYCLOAK_CLIENT_SECRET`; delete or disable the demo users on any non-demo stack; demo stacks use `make demo-up` (adds the demo overlay). "Rollback": images back to 1.45.x; the audit trigger change is forward-compatible; realm settings stay.
- [ ] **Step 2: Run** `bash scripts/release-notes.sh 1.46.0`, `bash scripts/validate-structure.sh`, `bash scripts/sdk-sync.sh --check`, `python3 scripts/realm-production.py --check` → all exit 0.
- [ ] **Step 3: Commit** `docs(release): 1.46.0 security hardening notes and version`.
