<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.0 Phase 0 — Plugin Protocol and Core Services Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A plugin in any language, installed with `./dxos install`, can write to the audit chain, register assets that receive MQTT readings, carry its own n8n workflows and agent workers, upload files and send notifications, with no change to core code.

**Architecture:** The app proves itself to APISIX with its existing per-app secret; the gateway rewrites the call to `/api/internal/app-core/<id>/...`, so the web learns the app id from the path. One web function resolves `{appId, htxCode, actor}` for every core route. New manifest keys are optional; each task adds its own key together with the code that honours it.

**Tech Stack:** Python 3.12 (`platform/cli`, `platform/dataops`, `platform/agent`, pytest), TypeScript / Next.js 14 route handlers and Prisma raw SQL (`apps/web`, jest), APISIX standalone YAML, PostgreSQL init SQL, Mosquitto ACL, n8n 2.47.2 CLI, bash smoke tests.

**Spec:** [docs/specs/2026-11-30-v2-phase0-plugin-protocol-design.md](../specs/2026-11-30-v2-phase0-plugin-protocol-design.md). Read it before any task; section numbers below (§) refer to it.

## Global Constraints

- R1: `htx_code` comes only from the verified user token or from `X-Dxos-Htx` checked against `platform.app_enablements`. Never from a body, query or path.
- R2: no `dxos` command deletes a row in schema `audit` or `telemetry`, including `remove --purge`.
- R3: MQTT topic `htx/<htx_code>/<asset_kind>/<asset_code>/<sensor>`; `plot` and `batch` keep their ranges, reject reasons and tables. Their existing tests pass unmodified.
- Every existing manifest stays valid unchanged: all 12 apps under `miniapps/` pass `python -m dxos_cli validate` after every task. `apiVersion` stays `dxos/v1`.
- A manifest that uses any new key (`requires.services`, `telemetry`, `workflows`, `agent.workers`, `dashboards`) must declare `requires.core` of at least `1.27.0`. An app with `generated: true` may not use `requires.services`, `telemetry`, `workflows` or `agent.workers`.
- Code identifiers in English. User-facing copy and CLI messages in Vietnamese, as the surrounding code does.
- Commits: `git -c user.name=maiychrus25 -c user.email=ninhkhuongpl7@gmail.com`, English Conventional Commits, no `Co-Authored-By` and no AI attribution line.
- Never read or print `docker/.env.local`, `.env.local`, `docker/.env` or any file under `docker/runtime/apps/*.env`. A test may load a secret into a shell variable; it never echoes it.
- New files carry the SPDX header (`MIT`, `2026 OpenTea Developers`); `reuse lint` stays clean.
- Each task ends with: its unit tests green, `cd platform/cli && python -m pytest tests -q -W error`, `cd apps/web && npx jest && npx tsc --noEmit && npx next lint --quiet`, and an entry appended to `docs/timelines/<today>.md`.

## Rulings made while planning

- **Version.** Task 1 bumps the core to `1.27.0` and is released as `v1.27.0`, because a manifest that declares `requires.core: ">=1.27.0"` cannot be installed, or used as a test fixture, on a 1.26.x core. Tasks 2–5 add to `[Unreleased]`; Task 6 cuts the next minor release. This replaces "PR 6 releases 1.27.0" in spec §8. Cost if wrong: one extra release.
- **File types (§4.3).** The document upload route has no allow-list to reuse. App files accept `image/jpeg`, `image/png`, `image/webp`, `application/pdf`, `text/csv`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- **Actor format.** `user:<sub>` in user mode and `app:<id>` in app mode, the form `PrismaProposalRepository` already writes to `dxos.actor`.
- **Merge order.** Task 1, then 2, 3, 4, 5 in that order (each rebases on main before merge), then 6. Tasks 2–5 touch `manifest.schema.json`, `manifest.py`, `test_manifest.py`, `gateway.py`, `commands.py` and `docs/miniapps.md` in separate sections; conflicts there are adjacent additions.

## Review Focus

1. Two installed apps both have a `core` route on the same URI. A call with app A's secret must reach A's path and never B's. → Task 1 smoke.
2. n8n is stopped when an app is removed. Its workflow must not run when n8n starts later. → Task 3 script test.
3. A reinstall fails half-way. The undo must not deactivate or delete an asset kind that existed before this install. → Task 2 step test.
4. An asset code or kind that contains an MQTT wildcard or separator (`+`, `#`, `/`), or differs only by case. → Task 2 API and ingest tests.
5. A notification whose `link` points outside the calling app's own area, or to an absolute URL. → Task 4 test.

---

### Task 1: App identity, `requires.services` and the audit API (PR 1, release v1.27.0)

**Files:**
- Modify: `platform/apps/manifest.schema.json` (`requires.services`)
- Modify: `platform/cli/dxos_cli/manifest.py` (`NEW_KEYS_CORE`, rules of §4.1)
- Modify: `platform/cli/dxos_cli/gateway.py` (`app_routes`, `sync_gateway`)
- Modify: `apps/web/src/lib/api/internal-gateway-auth.ts` (export `requireGateway`)
- Create: `apps/web/src/lib/api/internal-app-auth.ts`
- Create: `apps/web/src/domain/apps/ports/AppAuditRepository.ts`
- Create: `apps/web/src/infrastructure/db/apps/PrismaAppAuditRepository.ts`
- Create: `apps/web/src/app/api/internal/app-core/[appId]/audit/events/route.ts`
- Modify: `platform/cli/tests/fixtures/db-app/app.yaml` (`requires.core: ">=1.27.0"`, `requires.services: [audit]`)
- Create: `platform/cli/tests/fixtures/core-app/` (a copy of the `valid` fixture with id `core-app`, `requires.core: ">=1.27.0"`, `requires.services: [audit]`), installed and removed by the smoke
- Modify: `platform/tests/smoke-apps.sh` (core route checks; PASS counts)
- Modify: `apps/web/package.json`, `apps/web/package-lock.json`, `platform/mcp/dxos_mcp.py`, `docs/miniapps.md` (version `1.27.0`), `CHANGELOG.md`
- Test: `platform/cli/tests/test_manifest.py`, `platform/cli/tests/test_gateway.py`, `apps/web/src/__tests__/lib/api/internal-app-auth.test.ts`, `apps/web/src/__tests__/app/api/internal-app-core-audit.test.ts`

**Interfaces:**
- Produces (Python): `manifest.NEW_KEYS_CORE = (1, 27, 0)`; `gateway.CORE_URI = "/api/internal/apps/core/*"`; `gateway.uses_core(manifest: dict) -> bool` (true when `requires.services` is non-empty or `telemetry.asset_types` is present).
- Produces (TypeScript), used by Tasks 2 and 4:

```ts
export type AppService = 'audit' | 'files' | 'notify' | 'telemetry'
export interface AppCallerContext {
  appId: string
  htxCode: string
  htxProfileId: string
  actor: string            // 'user:<sub>' or 'app:<id>'
  mode: 'user' | 'app'
  manifest: Record<string, unknown>
}
export async function requireAppCaller(req: Request, appId: string, service: AppService, deps?: AppCallerDeps): Promise<AppCallerContext>
```

  `'telemetry'` is granted when the manifest has `telemetry.asset_types`; the other three when listed in `requires.services`.

- [ ] **Step 1: Failing manifest tests** in `test_manifest.py`:

```python
def test_services_accepts_the_three_names(valid):
    assert errors(mutated(valid, requires={"core": ">=1.27.0", "services": ["audit", "files", "notify"]})) == []

def test_services_rejects_unknown_and_duplicate(valid):
    assert errors(mutated(valid, requires={"core": ">=1.27.0", "services": ["audit", "audit"]}))
    assert errors(mutated(valid, requires={"core": ">=1.27.0", "services": ["zalo"]}))

def test_new_key_needs_core_1_27(valid):
    assert any("1.27.0" in e for e in errors(mutated(valid, requires={"core": ">=1.26.0", "services": ["audit"]})))

def test_generated_app_cannot_declare_services(valid):
    assert errors(mutated(valid, id="gen-abc", generated=True, requires={"core": ">=1.27.0", "services": ["audit"]}))
```

  Use the file's existing `valid` / `mutated` fixtures and its helper that returns the error list; pass a core version of `1.27.0`.

- [ ] **Step 2:** Run `cd platform/cli && python -m pytest tests/test_manifest.py -q`. Expected: the four new tests fail.
- [ ] **Step 3:** Add `requires.services` to the schema (array, `uniqueItems`, items `enum: ["audit","files","notify"]`) and the two rules to `validate_manifest`. Put the "new key needs 1.27.0" rule in one helper `_new_key_errors(data) -> list[str]` that Tasks 2, 3 and 5 extend with their keys.
- [ ] **Step 4: Failing gateway tests** in `test_gateway.py`:

```python
def test_core_route_is_added_only_for_apps_that_use_the_core(manifest):
    assert not [r for r in app_routes(manifest, "s3cret") if r["id"].endswith("-core-1")]
    manifest["requires"]["services"] = ["audit"]
    (core,) = [r for r in app_routes(manifest, "s3cret") if r["id"] == f"app-{manifest['id']}-core-1"]
    assert core["uri"] == "/api/internal/apps/core/*"
    assert core["vars"] == [["server_port", "==", "9081"], ["http_x_dxos_app_gateway", "==", "s3cret"]]
    assert core["upstream_id"] == "web" and "upstream" not in core
    rewrite = core["plugins"]["proxy-rewrite"]
    assert rewrite["regex_uri"] == ["^/api/internal/apps/core/(.*)$", f"/api/internal/app-core/{manifest['id']}/$1"]
    assert rewrite["headers"]["remove"] == ["X-Dxos-App-Gateway"]
    assert "X-Dxos-App-Gateway" not in rewrite["headers"]["set"]
    assert core["plugins"]["limit-count"]["count"] == 300 and core["plugins"]["limit-count"]["time_window"] == 60

def test_sync_restamps_the_core_route_and_refuses_a_forged_one(repo):
    # a fragment whose core route names another app id in regex_uri, or another uri, raises GatewayError;
    # a fragment whose core route carries a stale secret is rewritten with the secret of <id>.env
```

- [ ] **Step 5:** Implement in `gateway.py`. The core route sets `X-Dxos-Gateway` to the same `${{DXOS_INTERNAL_GATEWAY_SECRET:=dev-internal-gateway-secret}}` string the base file uses, `priority: 50`, `limit-count` with `key_type: constant`. In `sync_gateway`: accept the id `app-<id>-core-1`; for it, require `uri == CORE_URI`, rebuild `vars` and `regex_uri` from the app id and the secret, and skip the loop that sets `X-Dxos-App-Gateway` and the acting-header removal.
- [ ] **Step 6: Failing web tests** in `internal-app-auth.test.ts` (inject `deps`: `findApp`, `isEnabledFor`, `verifyUser`, `findHtx`). One test per row, asserting the error code:

| Case | Expected |
|---|---|
| no or wrong `x-dxos-gateway` | `ForbiddenError('INTERNAL_GATEWAY_REQUIRED')` |
| app not installed | not found (404) |
| bearer present and valid, HTX `TC` | `{ mode: 'user', htxCode: 'TC', actor: 'user:<sub>' }` |
| valid bearer `TC` with `x-dxos-htx: LB` | 403 `HTX_MISMATCH` |
| bearer present but refused by the verifier (a service token) | 401; the code never falls back to app mode |
| no bearer, `x-dxos-htx: TC` | `{ mode: 'app', htxCode: 'TC', actor: 'app:<id>' }` |
| no bearer, no `x-dxos-htx` | 400 `HTX_REQUIRED` |
| no bearer, `x-dxos-htx: tc!` | 400 `HTX_REQUIRED` |
| app not enabled for the HTX | 403 `APP_NOT_ENABLED` |
| service not declared | 403 `SERVICE_NOT_DECLARED` |
| `service: 'telemetry'` with `telemetry.asset_types` and no `requires.services` | resolves |

- [ ] **Step 7:** Implement `requireGateway(req): void` (the header half of `requireGatewayBearer`, which now calls it) and `requireAppCaller`. Defaults: `PrismaInstalledAppRepository.find` / `.isEnabledFor`, `KeycloakUserTokenVerifier`, `PrismaHtxProfileRepository.findByCode`. Use the error classes of `@/domain/errors`; add a class only if the 400 with a code has none.
- [ ] **Step 8: Failing route test** `internal-app-core-audit.test.ts`, with a fake `AppAuditRepository`:

```ts
// POST { op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { by: 'ca sáng' } } -> 201
// repository receives source 'app:<id>', actor from the context, and newData { htx_code: 'TC', details: { by: 'ca sáng' } }
// a body that itself contains htx_code 'LB' at top level or inside details never changes the stored htx_code
// op 'tank' -> 400; subject of 201 chars -> 400; details serialised over 8 KB -> 400; details not an object -> 400
// response body: { event_id: '<string>', event_hash: '<64 hex>', recorded_at: '<ISO>' }
```

- [ ] **Step 9:** Implement the port `AppAuditRepository.record(ctx, { op, subject, details }): Promise<{ eventId: string; eventHash: string; recordedAt: Date }>`, the Prisma class (one transaction: `set_config('dxos.actor', actor, true)`, `SELECT audit.record_event(...)`, then read `hash` and `occurred_at` of that id) and the route with `withErrorHandler`, `dynamic = 'force-dynamic'`. `op` matches `^[A-Z][A-Z0-9_]{2,39}$`.
- [ ] **Step 10: Smoke.** In `smoke-apps.sh`, after `db-app` is installed (it now declares `audit`), add:
  - app-mode `POST /api/internal/apps/core/audit/events` with the secret from `db-app.env` and `X-Dxos-Htx: TC` → 201, and `audit.events` has one row with `source = 'app:db-app'` and `new_data->>'htx_code' = 'TC'`;
  - the same call with a wrong secret → not 201, and no new row;
  - a manager token of TC with `X-Dxos-Htx: LB` → 403;
  - `POST /api/internal/app-core/db-app/audit/events` straight on the gateway → not 201, no new row;
  - install the second core app `core-app` (below): with both installed, the call with db-app's secret writes `app:db-app` and the call with core-app's secret writes `app:core-app` (Review Focus 1);
  - `select audit.verify_chain()` still reports an intact chain.
  Update the fixed PASS counts in `smoke-apps.sh` and any smoke that counts them.
- [ ] **Step 11:** Bump the version to `1.27.0` in the four places, add the `[1.27.0]` CHANGELOG section, document `requires.services`, the two modes and the audit API in `docs/miniapps.md` and `docs/api-contract.md`.
- [ ] **Step 12:** Run the Global Constraints checks. Commit in small commits (`feat(cli)`, `feat(web)`, `test(smoke)`, `chore(release): v1.27.0`).

---

### Task 2: `telemetry.asset_types`, generic MQTT topic, asset and NGSI-LD API (PR 2)

**Files:**
- Modify: `platform/postgres/init/13-registered-assets.sql` (tables and view of §4.4)
- Modify: `platform/tests/test_compose_files.py` (its assertions on that file)
- Modify: `platform/mosquitto/acl`
- Modify: `platform/apps/manifest.schema.json`, `platform/cli/dxos_cli/manifest.py`
- Create: `platform/cli/dxos_cli/telemetry.py`
- Modify: `platform/cli/dxos_cli/commands.py` (`TelemetryStep`, `_steps`, `upgrade_prepare`, `prepare`, `remove`)
- Modify: `platform/dataops/dxos_dataops/payload.py`, `platform/dataops/dxos_dataops/ingest.py`
- Create: `apps/web/src/domain/apps/ports/AppAssetRepository.ts`, `apps/web/src/infrastructure/db/apps/PrismaAppAssetRepository.ts`, `apps/web/src/domain/standards/ngsi-app-assets.ts`
- Create routes under `apps/web/src/app/api/internal/app-core/[appId]/`: `assets/route.ts`, `assets/[kind]/[code]/route.ts`, `assets/[kind]/[code]/readings/route.ts`, `ngsi-ld/entities/route.ts`
- Test: `platform/cli/tests/test_manifest.py`, `test_commands.py`, new `test_telemetry.py`; `platform/dataops/tests/test_payload.py`, `test_ingest.py`; jest files beside the Task 1 ones.

**Interfaces:**
- Consumes: `requireAppCaller(req, appId, 'telemetry')`; `_new_key_errors`.
- Produces (SQL): `telemetry.asset_kinds(kind text PRIMARY KEY, owner_app text NOT NULL, label_vi text NOT NULL, ngsi_type text, sensors jsonb NOT NULL, active boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now())`; `telemetry.assets` gains `owner_app text`, `name text`, `attributes jsonb NOT NULL DEFAULT '{}'`, `active boolean NOT NULL DEFAULT true`, `registered_at timestamptz NOT NULL DEFAULT now()`, `deactivated_at timestamptz`; `telemetry.asset_readings(htx_code, asset_kind, asset_code, sensor, ts, value double precision, ingested_at)` with primary key `(htx_code, asset_kind, asset_code, sensor, ts)` and an index on `ts`.
- Produces (Python): `telemetry.register_kinds(conn, app_id: str, asset_types: list[dict]) -> list[str]` (kinds this call created; raises `InstallError` when a kind belongs to another app), `telemetry.deactivate_kinds(conn, app_id: str, keep: frozenset[str] = frozenset()) -> None`, `telemetry.delete_kinds(conn, kinds: list[str]) -> None` (only kinds with no row in `telemetry.assets`). Step name `"telemetry"`, journal key `telemetry_created`.

- [ ] **Step 1: Failing manifest tests.** Valid: the `sample_tank` block of §4.1. Rejected, one assertion each: `kind: plot`, `kind: batch`, `kind: "Tank"`, 6 kinds, 13 sensors, a sensor with `min: 5, max: 5`, `min: .nan`, duplicate sensor names, duplicate kinds, `requires.core: ">=1.26.0"`, a `gen-` app.
- [ ] **Step 2:** Schema and rules. Extend `_new_key_errors` with `telemetry`; `uses_core` already covers the gateway route.
- [ ] **Step 3: Failing SQL-backed tests** in `test_telemetry.py` (the `conftest.py` throwaway Postgres):

```python
def test_register_creates_then_is_idempotent(conn):
    assert register_kinds(conn, "hello-node", [TANK]) == ["sample_tank"]
    assert register_kinds(conn, "hello-node", [TANK]) == []

def test_a_kind_of_another_app_is_refused(conn):
    register_kinds(conn, "app-a", [TANK])
    with pytest.raises(InstallError): register_kinds(conn, "app-b", [TANK])

def test_deactivate_hides_assets_but_keeps_rows(conn):
    # insert an asset (TC, sample_tank, T1) and one asset_readings row; deactivate_kinds(conn, "hello-node")
    # -> registered_assets has no (TC, sample_tank, T1); telemetry.assets and asset_readings row counts unchanged
    # register again -> the asset is back in registered_assets

def test_legacy_plot_and_batch_rows_stay_registered(conn):
    # INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code) VALUES ('X1','plot','P1') -> in registered_assets

def test_inactive_asset_is_not_registered(conn):
    # an asset with active=false of an active kind is absent from registered_assets
```

- [ ] **Step 4:** Write the SQL (idempotent: `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`) and `telemetry.py`. The view keeps exactly the columns `(tenant_code, asset_kind, asset_code)`; its first branch is `telemetry.assets a WHERE a.active AND (a.asset_kind IN ('plot','batch') OR EXISTS (SELECT 1 FROM telemetry.asset_kinds k WHERE k.kind = a.asset_kind AND k.active))`.
- [ ] **Step 5: Failing step tests** in `test_commands.py`: `TelemetryStep.apply` registers and records `telemetry_created`; `undo` deletes only kinds in `telemetry_created` and is safe to run twice; with a kind that existed before the install (reinstall), a failed install leaves it exactly as it was (Review Focus 3); `remove` deactivates and deletes nothing; `upgrade` deactivates a kind dropped from the manifest; `_steps()` order is `validate, database, telemetry, gateway, compose`.
- [ ] **Step 6:** Implement `TelemetryStep` and wire it. Its undo works with `manifest=None`.
- [ ] **Step 7: Failing ingest tests.** `test_payload.py` and `test_batch_ingest.py` existing cases stay untouched. New cases in `test_payload.py` / `test_ingest.py`, with a kinds map `{"sample_tank": {"level": (0, 300)}}` passed in:

| Topic and payload | Result |
|---|---|
| `htx/TC/sample_tank/T1/level`, value 120 | stored in `telemetry.asset_readings` |
| same message again | `duplicate` |
| `htx/TC/unknown_kind/T1/level` | reject `unknown_kind` |
| `htx/TC/sample_tank/T1/ph` | reject `unknown_sensor` |
| value 301 | reject `out_of_range` |
| asset `T9` not registered | reject `unknown_asset` |
| `htx/TC/sample_tank//level` | reject `bad_topic` |
| `htx/TC/plot/<unknown parcel>/soil_moisture` | reject `unknown_parcel` (unchanged) |
| kinds cache older than 30 s | the next message reloads it; a kind removed from the table is then `unknown_kind` |

- [ ] **Step 8:** Implement. `parse_message(topic, payload, now, kinds=None)` keeps its behaviour when `kind` is `plot` or `batch`. `TOPIC_FILTERS = ("htx/+/+/+/+",)`. A `KindCache` in `ingest.py` reloads `SELECT kind, sensors FROM telemetry.asset_kinds WHERE active` when older than 30 s; inject the clock. ACL: `pattern write htx/%u/+/+/+` and `topic read htx/+/+/+/+` replace the four lines.
- [ ] **Step 9: Failing web tests** for the four routes with a fake `AppAssetRepository`:
  - `PUT /assets/sample_tank/T1` → 201 first, 200 second; the repository gets `tenantCode` from the context;
  - `PUT /assets/plot/P1` and a kind owned by another app → 403 `KIND_NOT_OWNED`;
  - codes `a/b`, `a+b`, `#`, 41 characters, empty → 400 (Review Focus 4);
  - `attributes` over 4 KB → 400; the 1,001st active asset → 409 `ASSET_LIMIT`;
  - `DELETE` → 204 and calls `deactivate`, never a delete;
  - `GET /assets` of HTX `TC` never returns an `LB` row (the repository is called with `TC` only);
  - `readings`: `limit` above 1000 is clamped to 1000; `sensor` not declared by the kind → 400;
  - `ngsi-ld/entities?type=Tank` → `id: 'urn:ngsi-ld:Tank:TC:T1'`, `type: 'Tank'`, each attribute `{ type: 'Property', value }`, each latest reading `{ type: 'Property', value, observedAt }`; without `ngsi_type` the type is `Sample_tank`.
- [ ] **Step 10:** Implement the port, the Prisma class (raw SQL on schema `telemetry`, every statement filtered by `tenant_code` / `htx_code` from the context and by the app's own kinds) and the routes. Asset code pattern `^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`.
- [ ] **Step 11:** Docs (`miniapps.md`, `api-contract.md`, `database-schema.md` if it lists `telemetry`), CHANGELOG `[Unreleased]`. Run the checks. Commit.

---

### Task 3: `workflows` — validate, import, publish, archive (PR 3)

**Files:**
- Modify: `platform/apps/manifest.schema.json`, `platform/cli/dxos_cli/manifest.py`
- Create: `platform/cli/dxos_cli/workflows.py`
- Modify: `platform/cli/dxos_cli/commands.py` (`WorkflowStep`), `platform/cli/dxos_cli/__main__.py` (`workflows-archive` subcommand; `validate` passes the app directory)
- Modify: `dxos` (shell: `n8n_cli`, `n8n_apply`, hooks in `install`, `upgrade`, `remove`, `undo_install`)
- Create: `platform/cli/tests/test_workflows.py`; extend `test_commands.py`, `test_dxos_script.py`, `test_manifest.py`
- Create fixtures: `platform/cli/tests/fixtures/workflow-app/` (a copy of `db-app` with id `workflow-app`, a public route `/hooks` whose `POST /hooks/ping` counts calls in its own table, and `workflows/ping.json`)

**Interfaces:**
- Consumes: `_new_key_errors`.
- Produces (Python):

```python
ALLOWED_NODES = frozenset({"n8n-nodes-base.scheduleTrigger", "n8n-nodes-base.webhook",
                           "n8n-nodes-base.respondToWebhook", "n8n-nodes-base.httpRequest", "n8n-nodes-base.noOp"})
def workflow_id(app_id: str, name: str) -> str            # "app-<id>-<name>"
def workflow_errors(app_id: str, name: str, text: str) -> list[str]
def normalize(app_id: str, name: str, data: dict) -> dict  # id, name "app:<id>:<name>", active False, isArchived False
def archived_stub(app_id: str, name: str) -> dict          # same id and name, nodes [], connections {}, isArchived True
def stage_dir(repo_root: Path, app_id: str) -> Path        # docker/runtime/n8n/apps/<id>/
```

- Produces (staging contract between the Python step and the shell): `<name>.json` is a workflow to import and publish; `<name>.archived.json` is a stub to unpublish and import; the file `.imported` exists once the shell has imported anything for this app.

- [ ] **Step 1: Failing validation tests** in `test_workflows.py`. Valid: a `webhook` (path `app-workflow-app/ping`) → `httpRequest` (`http://apisix:9081/apps/workflow-app/hooks/ping`). Rejected, one test each, with the offending node or field named in the message: a `n8n-nodes-base.code` node; `executeCommand`; a node with `credentials`; a parameter string starting with `=` at any depth; an `httpRequest` url to `http://apisix:9081/apps/other-app/x`, to `http://postgres:5432`, and one starting with `=`; a webhook path `ping`; two workflows in one file; invalid JSON; a file of 256 KB + 1 byte; `file: ../x.json`; a missing file.
- [ ] **Step 2:** Implement `workflows.py` and call `workflow_errors` wherever the CLI validates a manifest from a directory (`validate` command and `ValidateStep`). Manifest rules of §4.1 for `workflows`, plus `_new_key_errors`.
- [ ] **Step 3: Failing step tests:** `WorkflowStep.apply` writes one normalised `<name>.json` per workflow; on upgrade, a workflow no longer in the manifest becomes `<name>.archived.json`; `undo` turns every staged workflow into a stub and is safe to run twice and with `manifest=None`; `workflows-archive <id>` does the same for `remove`. Step order: `validate, database, telemetry, gateway, compose, workflows` (without Task 2 merged: the same list minus `telemetry`).
- [ ] **Step 4:** Implement the step and the subcommand.
- [ ] **Step 5: Failing shell tests** in `test_dxos_script.py` (the file's fake `docker` records calls):

```python
def test_install_imports_then_publishes_after_the_app_is_healthy(...)
    # order of calls: app up --wait, n8n import:workflow, n8n publish:workflow --id=app-workflow-app-ping, cli commit
def test_a_failed_publish_undoes_the_install(...)
    # publish exits 1 -> the container is removed, cli abort runs, n8n unpublish and the stub import run, exit code 1
def test_remove_unpublishes_and_archives_before_unregistering(...)
def test_remove_with_n8n_stopped_uses_a_one_off_container(...)
    # `compose ps` shows no running n8n -> `compose run --rm --no-deps` carries the same unpublish and import (Review Focus 2)
def test_undo_of_an_install_that_imported_nothing_does_not_touch_n8n(...)
    # no .imported marker -> no n8n call
def test_an_app_without_workflows_never_calls_n8n(...)
```

- [ ] **Step 6:** Implement in `dxos`. `n8n_cli` runs `compose exec -T n8n ...` when the n8n service is running and `compose run --rm --no-deps -T n8n ...` otherwise, and prints one Vietnamese line when it used the one-off container. `n8n_apply <id>` pipes each staged file through stdin to a file in the container, then: `import:workflow --input=<file>` and `publish:workflow --id=<id>` for `<name>.json`; `unpublish:workflow --id=<id>` then `import:workflow` for `<name>.archived.json`; it touches `.imported` after the first successful import and removes the stage directory after a successful archive on `remove`.
- [ ] **Step 7: Smoke.** In `smoke-apps.sh` install `workflow-app`: the webhook `http://n8n:5678/webhook/app-workflow-app/ping` answers 200 within 60 s and the app counts one hook call; after `./dxos remove`, the webhook answers 404 within 60 s; reinstall brings back 200. Update PASS counts.
- [ ] **Step 8:** Docs (`miniapps.md`: the allowed nodes, the hook route rules of §4.5, the n8n facts table), CHANGELOG. Run the checks. Commit.

---

### Task 4: File and notification API (PR 4)

**Files:**
- Create: `platform/postgres/init/14-app-core.sql` (`platform.app_notifications`)
- Create: `apps/web/src/domain/apps/ports/AppFileStore.ts`, `apps/web/src/domain/apps/ports/AppNotifier.ts`
- Create: `apps/web/src/infrastructure/apps/MinioAppFileStore.ts`, `apps/web/src/infrastructure/apps/CoreAppNotifier.ts`
- Create routes under `apps/web/src/app/api/internal/app-core/[appId]/`: `files/route.ts`, `files/status/route.ts`, `files/download-url/route.ts`, `notifications/route.ts`
- Test: jest files beside the Task 1 ones.

**Interfaces:**
- Consumes: `requireAppCaller(req, appId, 'files' | 'notify')`.
- Produces: `platform.app_notifications(id bigint identity primary key, app_id text NOT NULL, htx_code text NOT NULL, title text NOT NULL, channels text[] NOT NULL, created_at timestamptz NOT NULL DEFAULT now())` with an index on `(app_id, htx_code, created_at)`.

- [ ] **Step 1: Failing file tests** (fake `AppFileStore`):
  - `POST /files { filename: 'Phiếu cân 1.JPG', content_type: 'image/jpeg', size_bytes: 1000 }` → 201 with `key` matching `^apps/<appId>/TC/[0-9a-f-]{36}/phieu-can-1\.jpg$`, `upload_url`, `expires_in: 300`;
  - `content_type: 'application/x-msdownload'` → 400; `size_bytes` 52428801 (50 MB + 1) → 400; `size_bytes` 0 → 400; a filename of only `../` → 400;
  - `status` and `download-url` with a key under `apps/<other app>/TC/` or `apps/<appId>/LB/` → 403;
  - `status`: no scan row → `pending`; clean row → `clean`; any other verdict → `quarantined`;
  - `download-url` while `pending` or `quarantined` → 409 `FILE_NOT_CLEAN`; while `clean` → 200 with `download_url`.
- [ ] **Step 2:** Implement. `MinioAppFileStore` wraps `MinioDocumentAdapter.generateUploadUrl` / `generateDownloadUrl` (bucket `agrimarket-private`) and reads `audit.file_scans` for that bucket and key, latest `scanned_at` first; take the literal for a clean verdict from `platform/scanner/dxos_scanner/scanner.py`.
- [ ] **Step 3: Failing notification tests** (fake `AppNotifier`, fake clock):
  - the example of §4.3 → 202 `{ queued: { in_app: <n>, telegram: <m> } }`;
  - `link: '/manager/apps/other-app/x'`, `link: 'https://evil.example'`, `link: '//evil.example'` → 400 (Review Focus 5);
  - `title_vi` of 81 characters, `body_vi` of 501, 21 `users`, an unknown role, an unknown channel, both `roles` and `users` → 400;
  - a user id that is not a member of the HTX is dropped, the others are notified;
  - the 31st notification of one app for one HTX inside an hour → 429; another HTX of the same app is not affected;
  - with no Telegram link in the HTX, `telegram` is 0 and the call still succeeds.
- [ ] **Step 4:** Implement. `CoreAppNotifier`: members from `HtxMembership` of the context's `htxProfileId`; in-app through the existing notification repository (`sendDirectNotification`, type `app`); Telegram through `TelegramRepository.userLinkRecipients(htxCode, roles)` or `activeUserLinkByUser(userId)` and `enqueue` with `op: 'send'`, `purpose: 'report'`, text `[<app name>] <title>\n<body>`, no buttons. Count and insert `platform.app_notifications` in one transaction for the limit.
- [ ] **Step 5:** Docs, CHANGELOG. Run the checks. Commit.

---

### Task 5: `agent.workers` and the `dashboards` declaration (PR 5)

**Files:**
- Modify: `platform/apps/manifest.schema.json`, `platform/cli/dxos_cli/manifest.py` (`_agent_errors`, new `_dashboard_errors`)
- Modify: `platform/cli/dxos_cli/gateway.py` (agent routes for workers)
- Create: `platform/agent/dxos_agent/agents/app_workers.py`
- Modify: `platform/agent/dxos_agent/agents/app_suggestions.py` (export what the worker reuses), `platform/agent/dxos_agent/__main__.py`
- Modify: `apps/web/src/application/agent/app-actions/AppActionCatalog.ts` (`suggestions?: string`) and its readers
- Test: `platform/cli/tests/test_manifest.py`, `test_gateway.py`; `platform/agent/tests/test_app_workers.py`, `test_main.py`; the jest tests of `AppActionCatalog`.

**Interfaces:**
- Consumes: `_new_key_errors`; `app_suggestions._proposal`, `submit_rule_run`, `CoreGatewayClient.get_app_suggestions(app_id, path)`.
- Produces: `app_workers.run_app_workers(gateway: CoreGatewayClient, now: datetime, schedules: dict[tuple[str, str], IntervalSchedule]) -> list[RuleRun]`.

- [ ] **Step 1: Failing manifest tests.** Valid: `agent` with `actions` and `workers` and no `suggestions`; with both; `dashboards` of §4.1. Rejected: `agent` with `actions` only; `every_minutes` 29 and 1441; a worker `path` outside `routes.protected`, equal to `suggestions`, or equal to an action path; duplicate worker names; 6 workers; a dashboard whose `roles` include a role its protected prefix does not allow; duplicate dashboard ids; 7 dashboards; a `gen-` app with workers; `requires.core` below `1.27.0`. Every existing fixture with `suggestions` and `actions` still validates.
- [ ] **Step 2:** Schema (`agent.required: ["actions"]` plus `anyOf` of `suggestions` / `workers`) and rules.
- [ ] **Step 3: Failing gateway test:** each worker gets a route `app-<id>-agent-<n>` (numbering continues after the suggestions route), `methods: ["GET"]`, `priority: 100`, the `*oidc_agent` plugin; an app with workers and no `suggestions` gets no suggestions route and `app_routes` does not raise.
- [ ] **Step 4:** Implement in `gateway.py`.
- [ ] **Step 5: Failing agent tests** in `test_app_workers.py` (fake gateway):
  - a worker with `every_minutes: 30` runs on the first cycle, not again at +29 min, again at +30 min;
  - its suggestions become proposals `app.<id>.<action>` through `submit_rule_run`, at most 10;
  - an unknown action or a malformed item is skipped, the rest are submitted;
  - one worker raising does not stop the next worker or the next app;
  - an app with `suggestions` only is not called by `run_app_workers`; an app with `workers` only is not called by `run_app_suggestions` and that function does not raise.
- [ ] **Step 6:** Implement `app_workers.py` and call it in `__main__.py` from the `app suggestions` guarded cycle, with a `dict` of schedules kept on `_CooperativeRuntime`.
- [ ] **Step 7:** Web: `suggestions` optional in `AgentBlock`; fix every reader the type checker reports. A jest case: an installed app with workers and no suggestions is listed by the action catalog and its actions can be proposed.
- [ ] **Step 8:** Docs: workers contract (§4.6, including "use app mode with `X-Dxos-Htx` from the agent token's `htx_code` claim") and the dashboards response contract (§4.7). CHANGELOG. Run the checks. Commit.

---

### Task 6: `hello-node` acceptance plugin, acceptance smoke, release (PR 6)

**Files:**
- Modify: `miniapps/hello-node/app.yaml`, `app.js`, `app.test.js`, `README.md`
- Create: `miniapps/hello-node/migrations/001_init.sql`, `miniapps/hello-node/workflows/ping.json`, `miniapps/hello-node/core.js`
- Modify: `platform/tests/smoke-apps.sh`, `docs/miniapps.md`, `docs/api-contract.md`, `CHANGELOG.md`, version files

**Interfaces:**
- Consumes: everything Tasks 1–5 produce. Nothing outside `miniapps/hello-node/` changes to make the plugin work (acceptance item 9).
- `core.js` (Node standard library only): `callCore({ method, path, body, authorization, htxCode })` sends `X-Dxos-App-Gateway` from `DXOS_APP_GATEWAY_SECRET` to `DXOS_CORE_INTERNAL_URL` (default `http://apisix:9081`).

- [ ] **Step 1: Failing `node --test` cases:** `callCore` sends the secret header and never logs it; user mode forwards `authorization` unchanged and sends no `X-Dxos-Htx`; app mode sends `X-Dxos-Htx` and no `authorization`; `POST /tanks` (manager) calls `PUT /assets/sample_tank/<code>` then `POST /audit/events`; `POST /hooks/ping` (public) is idempotent and counts calls in the app's own table.
- [ ] **Step 2:** Implement. `app.yaml`: `requires.core: ">=1.27.0"`, `services: [audit]`, `database.migrations: migrations`, the `sample_tank` type with sensor `level` (0–300 cm), workflow `ping`, a public route `/hooks`, a protected route `/tanks`.
- [ ] **Step 3: Acceptance smoke**, items 1–9 of spec §7, each as one or more `pass`/`fail` lines in `smoke-apps.sh`:
  - schema `app_hello_node` has the app's table;
  - the n8n webhook `app-hello-node/ping` reaches the app;
  - `sample_tank` is in `telemetry.asset_kinds`; after `POST /tanks` with a TC manager token, `(TC, sample_tank, T1)` is in `telemetry.registered_assets`;
  - `mosquitto_pub` on `htx/TC/sample_tank/T1/level` value 120 → one row in `telemetry.asset_readings`; value 301 → reject `out_of_range`; a `plot` reading still lands in `telemetry.sensor_readings`;
  - one `audit.events` row with `source = 'app:hello-node'` and `htx_code` TC; `audit.verify_chain()` intact;
  - the four isolation checks of §7 item 6;
  - after `./dxos remove hello-node`: container, route fragment, compose file and env file gone; webhook 404; kind inactive; a new reading is rejected `unknown_kind`; `count(*)` of `telemetry.asset_readings` and of `audit.events` not lower than before; chain intact;
  - after reinstall: a reading for `T1` is stored again; the webhook answers 200 again;
  - `git status --porcelain` shows no change outside `miniapps/hello-node/` caused by the install.
- [ ] **Step 4:** Update PASS counts. Run the full smoke locally only with the stack rules of the repository (never a raw `docker compose up` on the owner's stack); otherwise rely on the PR's CI.
- [ ] **Step 5:** `docs/miniapps.md`: one "Viết plugin bằng ngôn ngữ bất kỳ" section that states the whole contract (headers, two modes, error codes, topic, healthcheck for images without a shell) so a Go plugin can be written from it alone. Bump the version, write the CHANGELOG section, update the spec's Trạng thái line and add "Ghi chú sau triển khai" for every place the code differs from the spec.
- [ ] **Step 6:** Run the Global Constraints checks. Commit. Release after the PR's CI is green.
