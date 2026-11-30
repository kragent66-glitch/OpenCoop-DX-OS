<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.0 Phase 2 (data split, outbox, core reads through the gateway) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the core tables to schema `core` and the tea tables to schema `app_tea` without copying a row, add the `core.outbox` event box with a Go dispatcher, and serve user-facing core reads through `CoreGatewayClient`, while the tea cooperative `TC` keeps working after every step.

**Architecture:** Tables move with `ALTER TABLE ... SET SCHEMA` inside hand-written Prisma migrations; a role-level `search_path` keeps every unqualified SQL statement working; Prisma `multiSchema` and Hasura `custom_name` keep the model API and the GraphQL contract unchanged. Events are written by `core.emit_event` in the same transaction as the business change and delivered at least once by a small Go service. Core reads go through Hasura with the signed-in user's token; writes stay in Prisma repositories.

**Tech Stack:** Next.js 14 + Prisma 5.22 (`multiSchema` preview), PostgreSQL 16, Hasura v2 metadata, Python CLI `./dxos`, Go 1.27 + `pgx/v5` (new service), n8n, GitHub Actions.

**Spec:** `docs/specs/2026-11-30-v2-phase2-data-split-design.md` (approved 2026-11-30 with three mandatory changes, already in the file).

## Global Constraints

- R1. No regression for `TC`: every existing test, smoke and Playwright story passes unmodified after each task. An existing assertion is never edited to make it pass; a test that must change because a name it pins moved is listed in the task report with the reason.
- R2. Each release (1.30.0, 1.31.0, 1.32.0, 1.33.0) runs on its own and has a rollback path.
- R3. No new infrastructure besides Postgres and the existing n8n. The new Go service is one process; total memory stays under 8 GB.
- R4. Isolation by `htx_code` holds on every read path and every event.
- R5. `audit.events` is never rewritten; `table_name` stays the bare table name.
- R6. The role-level bridge, exactly: `ALTER ROLE %I IN DATABASE %I SET search_path = "$user", public, core, app_tea` with `current_user` and `current_database()`, plus `REVOKE ALL ON SCHEMA <new schema> FROM PUBLIC`. Never `ALTER DATABASE ... SET search_path`.
- R7. GraphQL root fields and type names of every moved table stay exactly as today (`lots`, `lots_by_pk`, `lots_aggregate`, ...).
- R8. English-only identifiers; Vietnamese user-facing copy and docs; commits as `maiychrus25 <ninhkhuongpl7@gmail.com>`, English Conventional Commits, no AI attribution.
- R9. One heavy run at a time on the owner's machine: a subagent never runs full jest, `tsc`, a docker build or a throwaway Postgres while another one does. Throwaway containers get a unique name, bind `127.0.0.1`, and are removed with `docker rm -f -v`. Never `docker compose` on the owner's stack. Never read or print a `.env*` file other than `*.example`.
- R10. Every PR appends a timestamped entry to `docs/timelines/<day>.md` and updates `CHANGELOG.md`; operator steps go under `### Upgrade notes`.

## Review Focus

1. A database that was already migrated before the task (an upgrade), not only a fresh install: triggers, the telemetry view and Hasura metadata must be right on both.
2. A connection whose `DATABASE_URL` carries `?schema=public`: Prisma then pins `search_path` and raw SQL cannot see moved tables. The docs and the example file must not carry it, and the integration job must run without it.
3. An unqualified table name inside a PL/pgSQL function or a view body that is resolved at run time by a role other than the owner role.
4. An event emitted in a transaction that later rolls back must not exist; an event of cooperative A must never be readable by the agent of cooperative B.
5. A webhook receiver that answers `4xx` for one event must not delay events of other cooperatives by more than a few seconds.

---

### Task 1: Safety net (CI integration job, layout checks, reserved app id, pack-aware agent)

**Files:**
- Create: `scripts/db-integration.sh`, `apps/web/src/__tests__/db/database-layout-postgres.integration.test.ts`
- Modify: `.github/workflows/ci.yml` (new job `db-integration`, name "Database Integration Tests"), `platform/tests/smoke-platform.sh`, `platform/cli/dxos_cli/manifest.py`, `platform/cli/dxos_cli/commands.py`, `platform/cli/tests/test_manifest.py`, `platform/agent/dxos_agent/client.py` and its test, `platform/hasura/metadata/databases/default/tables/public_htx_profiles.yaml`, `platform/tests/test_hasura_agent_permissions.py`, `docs/dev-setup.md`, `docs/miniapps.md`, `CHANGELOG.md`

**Interfaces:**
- Produces: `bash scripts/db-integration.sh [jest args]`: starts a throwaway Postgres from the `platform/postgres` image (unique name, `127.0.0.1`, random free port), applies `platform/postgres/init/*.sql` in order, runs `npx prisma migrate deploy`, applies the init scripts again (the order of `make platform-up`), exports the twelve `*_TEST_DATABASE_URL` variables plus `LAYOUT_TEST_DATABASE_URL` (all the same URL, without `?schema=`), runs `npx jest src/__tests__/db --runInBand` with the given args, removes the container with `docker rm -f -v` on exit, and exits with jest's code. Tasks 2 and 3 extend this script.
- Produces: `RESERVED_SCHEMAS = frozenset({"core", "app_tea"})` in `manifest.py`; `./dxos validate` and `./dxos install` refuse an app whose `schema_name(id)` is in it, with a Vietnamese message naming the schema.
- Produces: `CoreGatewayClient.get_enabled_apps()` returns only apps whose manifest has no `pack` or whose `pack` is in the cooperative's `enabled_packs` (read through Hasura in the same query; the `agent` role gains the column `enabled_packs` on `htx_profiles`).

- [ ] **Step 1: Failing test for the layout** in `database-layout-postgres.integration.test.ts` (skipped unless `LAYOUT_TEST_DATABASE_URL` is set, host must be `127.0.0.1` or `localhost`, like its siblings). It reads `prisma/schema.prisma` and asserts on the real database:
  - every model's table (`@@map`) exists in the schema its `@@schema` names (`public` when the model has none);
  - every table named in the array of `platform/postgres/init/03-audit-triggers.sql` has a trigger `dxos_audit_row` (read the list from the file, do not copy it);
  - `member_ledger_entries` and `sales_payments` each have their `*_append_only` and `*_no_truncate` triggers;
  - after inserting one cooperative, household, parcel and processing batch (deleted afterwards), `telemetry.registered_assets` returns one `plot` row and one `batch` row for that cooperative;
  - `npx prisma migrate diff --from-url <url> --to-schema-datamodel prisma/schema.prisma --script` prints no `CREATE TABLE`, `DROP TABLE`, `ADD COLUMN` or `DROP COLUMN` (index and constraint differences are tolerated and printed).
- [ ] **Step 2: `scripts/db-integration.sh`**, then run it. The thirteen existing integration files run for the first time with every migration applied: a file that fails shows a real defect or a stale test. Fix the code when the code is wrong; when a test is stale, change it and list file, line and reason in the report. Expected at the end: every `db` suite passes, none skipped.
- [ ] **Step 3: CI job `db-integration`** after `lint` and `changes`, gated on the stack scope like the smoke jobs, running `bash scripts/db-integration.sh --ci`. Add it to whatever list makes a job required for the release gate if such a list exists in the workflows.
- [ ] **Step 4: Smoke assertions** in `platform/tests/smoke-platform.sh`: no table of the 03 list lacks `dxos_audit_row`; `pg_get_viewdef('telemetry.registered_assets')` mentions `parcels` and `processing_batches`; Hasura reports no inconsistent metadata (use the admin access the smokes already have; if they have none, leave this one out and say so). The final PASS count the CI step compares (`149`) rises by the number of assertions added.
- [ ] **Step 5: Reserved schemas.** Tests first: an app with `id: tea` is refused by `validate` and by `install` before anything is prepared; `tea-shop`, `tea-tour`, `tea-cupping` stay valid; an id that maps to `app_core` is valid (`core` is the schema, not `app_core`).
- [ ] **Step 6: Pack-aware agent.** Tests first (agent unit test with a fake gateway answer): an app with `pack: tea-core` is dropped for a cooperative whose `enabled_packs` is `[]` and kept for `['tea-core']`; an app without `pack` is always kept; a missing `htx_profiles` row keeps only apps without `pack`. Then the Hasura column and the permission test's expected columns for `htx_profiles`.
- [ ] **Step 7: Docs** (how to run the integration tests locally; the reserved id; the agent rule), CHANGELOG `[Unreleased]`, timeline. Run: `bash scripts/db-integration.sh`, the CLI pytest, `platform/tests` pytest, the agent pytest, `tsc`, lint, full jest. Commit.

### Task 2: Wave 1, eight core tables to schema `core` (release 1.30.0)

**Files:**
- Create: `apps/web/prisma/migrations/<timestamp>_core_schema/migration.sql`, `scripts/schema-move-rollback-core.sql`
- Modify: `apps/web/prisma/schema.prisma`, `platform/postgres/init/03-audit-triggers.sql`, `platform/postgres/init/13-registered-assets.sql`, Hasura metadata (`tables.yaml`, the files of `htx_profiles`, `households`, `notifications`, `chat_history`, `market_data`, `bulletins`, `fx_rates`, and every relationship elsewhere that names one of them with `schema: public`), `platform/tests/test_hasura_agent_permissions.py` (keying only), `apps/web/src/infrastructure/db/**/PrismaZaloRepository.ts`, `platform/dataops/dxos_dataops/simulate.py`, `scripts/check-schema-doc.py` and its test, `docs/database-schema.md`, `apps/web/.env.example`, `scripts/db-integration.sh`, `apps/web/package.json` and lock (1.30.0), every `requires.core` that must follow, `CHANGELOG.md`, `docs/dev-setup.md`, README release section
- Test: `platform/tests/test_hasura_root_fields.py` (new), the layout test of Task 1 (unchanged: it follows `@@schema`)

**Interfaces:**
- Consumes: `scripts/db-integration.sh`, the layout test.
- Produces: the eight tables `htx_profiles`, `htx_memberships`, `households`, `notifications`, `bulletins`, `chat_history`, `fx_rates`, `market_data` in schema `core`; enums stay in `public`.
- Produces: in both init scripts a table is found by trying `core`, `app_tea`, `public` in that order (`to_regclass(format('%I.%I', schema, table))`), so the scripts are right before migrate, after wave 1 and after wave 2. Task 3 relies on this and does not touch them again.
- Produces: `schema.prisma` with `previewFeatures = ["multiSchema"]`, `schemas = ["public", "core"]`, `@@schema("core")` on the eight models, `@@schema("public")` on every other model and every enum.

- [ ] **Step 1: Failing root-field test** `test_hasura_root_fields.py`: for every tracked table whose schema is not one of `platform`, `telemetry`, `audit`, the GraphQL name (`configuration.custom_name` when present, the table name for a `public` table) equals the bare table name; no tracked table of schema `core` or `app_tea` lacks `custom_name`; every manual relationship's `remote_table` names a tracked table. Pin the full list of today's bare names in the test so a rename fails it.
- [ ] **Step 2: The migration**, in this order inside the one transaction Prisma gives it: `CREATE SCHEMA IF NOT EXISTS core;` then `ALTER TABLE public.<t> SET SCHEMA core;` for the eight tables, then the role statement of R6 in a `DO` block, then `REVOKE ALL ON SCHEMA core FROM PUBLIC;`. No data statement.
- [ ] **Step 3: `schema.prisma`** as in Interfaces. `npx prisma validate` and `npx prisma generate` pass; `tsc` passes with no source change (the model API is the same).
- [ ] **Step 4: Init scripts** resolve tables by schema list. In `03`, the trigger is created on the resolved table; in `13`, the view body uses the resolved qualified names, and the union is added when both `parcels` and `processing_batches` resolve.
- [ ] **Step 5: Hasura metadata**: `schema: core` and `configuration: {custom_name: <table>}` for the seven tracked tables, relationships updated, files renamed `core_<table>.yaml`. The permission test keeps every assertion; only how it finds a table's file changes.
- [ ] **Step 6: The two explicit `public.` references** to core tables become `core.`; `apps/web/.env.example` loses `?schema=public`, with a comment that a `schema` parameter pins `search_path` and hides the moved tables.
- [ ] **Step 7: Rollback script** `schema-move-rollback-core.sql`: moves the eight tables back to `public`, `ALTER ROLE ... IN DATABASE ... RESET search_path` through the same `DO` form, deletes the migration's row from `_prisma_migrations`, all in one transaction. Extend `scripts/db-integration.sh` with a round trip before jest: load `platform/tests/fixtures/two-htx.sql`, record `count(*)` and `md5(string_agg(t::text, ',' ORDER BY t::text))` per moved table, apply the rollback, compare, run `prisma migrate deploy` again, compare, and fail on any difference.
- [ ] **Step 8: Run** `bash scripts/db-integration.sh` (all thirteen files plus layout green on the moved layout), the CLI and `platform/tests` pytest, `check-schema-doc.py`, `tsc`, lint, full jest.
- [ ] **Step 9: Release bookkeeping**: version 1.30.0; CHANGELOG 1.30.0 with `### Upgrade notes` (stop the web before `migrate` on a running install because the old image asks for `"public"."<table>"`; restart services after migrate so connections pick up the role's `search_path`; a `DATABASE_URL` must not carry `?schema=`; the rollback script and when to use it); `docs/database-schema.md`; timeline. Commit.

### Task 3: Wave 2, twenty-eight tea tables to schema `app_tea` (release 1.31.0)

**Files:**
- Create: `apps/web/prisma/migrations/<timestamp>_app_tea_schema/migration.sql`, `scripts/schema-move-rollback-tea.sql`
- Modify: `apps/web/prisma/schema.prisma` (`schemas` gains `app_tea`; the twenty-eight models get `@@schema("app_tea")`), Hasura metadata of the thirteen tracked tea tables and the relationships that name them, `platform/dataops/dxos_dataops/simulate.py` (`public.parcels`), `scripts/db-integration.sh` (round trip for wave 2), `docs/database-schema.md`, version 1.31.0, CHANGELOG, docs

**Interfaces:**
- Consumes: the schema-list resolution of the init scripts, the root-field test, the round-trip harness, `RESERVED_SCHEMAS`.
- Produces: the twenty-eight tables listed in spec §4.1 in `app_tea`; `public` holds only enum types, the two `*_refuse_change` functions and `_prisma_migrations`.

- [ ] **Step 1: Extend the layout test's expectations only through `schema.prisma`** (no test edit should be needed); add to it one assertion that fails today: `SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'` is `0`.
- [ ] **Step 2: The migration**: `CREATE SCHEMA IF NOT EXISTS app_tea;`, the twenty-eight `ALTER TABLE public.<t> SET SCHEMA app_tea;` in an order that needs no thought (the statement is metadata-only and foreign keys follow), `REVOKE ALL ON SCHEMA app_tea FROM PUBLIC;`. The role statement is already in place from wave 1 and is repeated here unchanged so an install that skipped nothing still ends with the same setting.
- [ ] **Step 3: `schema.prisma`, Hasura metadata (files renamed `app_tea_<table>.yaml`), `simulate.py`.**
- [ ] **Step 4: Rollback script and round trip** as in Task 2, for the twenty-eight tables.
- [ ] **Step 5: Run** the integration script, both pytest suites, `check-schema-doc.py`, `tsc`, lint, full jest. Then walk every n8n workflow SQL (`workflows/*.json`) and every `psql` in `platform/tests/*.sh` and `platform/demo/*.sh` for a statement that names a schema explicitly (`public.`): each one is corrected and listed in the report.
- [ ] **Step 6: Release bookkeeping** for 1.31.0 (same upgrade notes, wave 2), docs, timeline. Commit.

### Task 4: `core.outbox`, `core.emit_event`, the first topics, events API for plugins

**Files:**
- Create: `platform/postgres/init/15-core-outbox.sql`, `apps/web/src/infrastructure/db/outbox/emit-event.ts` and its test, `apps/web/src/app/api/internal/app-core/[appId]/events/route.ts` and its test, `apps/web/src/__tests__/db/outbox-postgres.integration.test.ts`
- Modify: the eight repositories or use cases that own the changes named in spec §4.4, `platform/apps/manifest.schema.json` and `platform/cli/dxos_cli/manifest.py` (service `events`, floor `requires.core >= 1.32.0`), `docker/docker-compose.yml` (mount the new init script like its siblings), `platform/tests/test_compose_files.py`, `docs/miniapps.md`, `docs/database-schema.md`, `scripts/db-integration.sh` (new variable `OUTBOX_TEST_DATABASE_URL`)

**Interfaces:**
- Produces (SQL, idempotent, `CREATE SCHEMA IF NOT EXISTS core` first): tables `core.outbox(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(), htx_code text, topic text NOT NULL, subject text, payload jsonb NOT NULL DEFAULT '{}')`, `core.outbox_subscriptions(id, name text UNIQUE NOT NULL, topic_pattern text NOT NULL, target_url text NOT NULL, enabled boolean NOT NULL DEFAULT true, created_at)`, `core.outbox_cursors(consumer text PRIMARY KEY, last_id bigint NOT NULL DEFAULT 0, attempts int NOT NULL DEFAULT 0, next_attempt_at timestamptz, last_error text, updated_at)`, `core.outbox_failures(consumer text, outbox_id bigint, attempts int, error_class text, status_code int, last_error text, failed_at timestamptz, PRIMARY KEY (consumer, outbox_id))`; append-only and no-truncate triggers on `core.outbox` in the style of `audit.events`; function `core.emit_event(p_topic text, p_htx_code text, p_subject text, p_payload jsonb) RETURNS bigint` that inserts and calls `pg_notify('core_outbox', id::text)`. Topic must match `^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*){1,3}$`; payload at most 4096 bytes.
- Produces (web): `emitEvent(tx, { topic, htxCode, subject, payload })` where `tx` is the Prisma transaction client of the caller, so the event commits or rolls back with the change.
- Produces (plugin API): `POST /api/internal/apps/core/events` with `{ topic, subject?, payload? }`; the stored topic is `app.<id>.<topic>`; the cooperative comes from `requireAppCaller` (never from the body); 300 events per hour per app and cooperative (the limiter pattern of the notifications API); errors in the shape of the other app-core routes.

- [ ] **Step 1: Failing integration test** (`OUTBOX_TEST_DATABASE_URL`): an event emitted in a transaction that rolls back does not exist; a committed one does, with the cooperative given; `UPDATE`, `DELETE` and `TRUNCATE` on `core.outbox` are refused; a topic with an upper-case letter or five segments is refused; a payload of 4097 bytes is refused.
- [ ] **Step 2: The init script and `emitEvent`.**
- [ ] **Step 3: One failing unit test per producer**, then the call: `core.notification.created`, `core.proposal.created`, `core.proposal.decided`, `tea.leaf_ticket.created`, `tea.journal_entry.created`, `tea.disease_report.created`, `tea.batch.closed`, `tea.lot.created`. Each test pins the topic, the cooperative and that the payload holds identifiers and classification fields only (no name, phone or amount). A producer whose change is not inside a transaction today gets one around the change and the event, nothing wider.
- [ ] **Step 4: Plugin route**, tests first: user mode and app mode; another cooperative's code in `X-Dxos-Htx` without enablement is 403; the topic prefix is forced; the rate limit answers 429; an app without service `events` is 403.
- [ ] **Step 5: Manifest schema, CLI rule, docs.** Run the integration script, pytest, `tsc`, lint, jest. Commit.

### Task 5: Go dispatcher `dxos-outbox`, the n8n and agent consumers (release 1.32.0)

**Files:**
- Create: `platform/outbox/` (`go.mod` module `github.com/opentea/dx-os/platform/outbox`, `main.go`, `dispatcher.go`, `classify.go`, `store.go`, their `_test.go` files, `Dockerfile`, `.gitignore` for the binary), `platform/tests/smoke-outbox.sh`, `apps/web/src/app/api/internal/agent/events/route.ts`, `apps/web/src/app/api/internal/agent/events/ack/route.ts` and tests
- Modify: `docker/docker-compose.yml` and `docker/docker-compose.release.yml` (service `dxos-outbox`, container `opentea-outbox`, memory limit 64 MB, started by `make platform-up` and `make up-core`), `Makefile`, `.github/workflows/ci.yml` (`go vet`, `go test` in `platform-units`; the smoke in `platform-smoke`), the image matrices of `docker-publish.yml` and `release.yml`, `dxos` and `platform/cli/dxos_cli/` (`events subscribe|unsubscribe|list`), `workflows/mattermost-push.json`, `platform/agent/dxos_agent/client.py` and `__main__.py` (event read and the `cross_check` trigger), `REUSE.toml` if needed, version 1.32.0, CHANGELOG, docs

**Interfaces:**
- Consumes: the tables and `core_outbox` notification of Task 4.
- Produces (Go): `Classify(statusCode int, err error) ErrorClass` with `Transient` for a network error, a timeout, any `5xx`, `408`, `429`; `Permanent` for every other `4xx`; `Delivered` for `2xx`. Transient: back-off 5 s doubling to 5 min, at most 12 attempts. Permanent: at most 2 retries 2 s apart. When attempts run out, in one transaction: insert `core.outbox_failures`, insert a `platform.system_alerts` row, advance the cursor.
- Produces: allowed targets are hosts `n8n` and `web` on the internal network only, checked when a subscription is written (CLI) and again before each send; redirects are not followed; request timeout 10 s; body `{id, occurred_at, htx_code, topic, subject, payload}`.
- Produces (web, agent role): `GET /api/internal/agent/events?limit=<1..100>` returns the events of the token's cooperative after the cursor of consumer `agent:<htx_code>`; `POST /api/internal/agent/events/ack {last_id}` advances that cursor, never backwards and never beyond the newest id returned to that cooperative.

- [ ] **Step 1: Go tests first** (fake clock, `httptest` receivers, a store interface with an in-memory fake): topic pattern matching; `Classify` for each class; a receiver that answers `422` once per event is skipped after two retries and the next event (another cooperative) is delivered within the test's fake 10 s; a receiver that answers `503` backs off and is skipped after 12; a target outside the allow-list is refused; a redirect is not followed; order is kept per consumer; a crash between send and cursor update re-sends (at least once).
- [ ] **Step 2: The service**: `LISTEN core_outbox`, a 5 s poll as fallback, one goroutine per subscription, heartbeat row in `platform.service_heartbeats`, `scratch` image, user 10001.
- [ ] **Step 3: A Postgres-backed Go test** for the store (cursor, failures, alert), skipped without `OUTBOX_TEST_DB_URL`, run by `scripts/db-integration.sh`.
- [ ] **Step 4: CLI `events` commands** with tests, the compose service, the Makefile targets (`make up-workflow` subscribes n8n; `make stop-extras` leaves `dxos-outbox` alone since it is core).
- [ ] **Step 5: n8n**: `mattermost-push` gets a webhook trigger for `core.notification.created`; its schedule goes from 1 to 15 minutes. The workflow lint still passes.
- [ ] **Step 6: Agent events API**, tests first: cooperative A cannot read or acknowledge events of B; the cursor survives a restart; `limit` bounds. Then the agent client and the `cross_check` trigger on `tea.leaf_ticket.created` (the schedule stays).
- [ ] **Step 7: `smoke-outbox.sh`** on the stack: a leaf ticket written through the web produces the outbox row within 5 s; a stub receiver subscribed with the CLI gets it once and in order; the receiver stopped then started gets the backlog; a receiver answering `422` gets the event recorded in `core.outbox_failures` while an event of another cooperative arrives within 10 s; the agent of `TC` reads its event and the agent of `LB` reads none.
- [ ] **Step 8: Release bookkeeping** for 1.32.0, docs, timeline. Commit.

### Task 6: Core reads through `CoreGatewayClient`, Hasura permissions, the ratchet

**Files:**
- Create: `apps/web/src/infrastructure/core/gateway-notification-reader.ts`, `gateway-bulletin-reader.ts`, `gateway-htx-profile-reader.ts`, `gateway-membership-reader.ts` and tests beside `gateway-readers.test.ts`; `apps/web/src/__tests__/architecture/core-model-access.test.ts`; `platform/tests/test_hasura_farmer_permissions.py`
- Modify: Hasura metadata (`core_bulletins.yaml` permissions, new `core_htx_memberships.yaml`, `core_notifications.yaml`), the pages and routes that read the eight core tables for the signed-in user, `platform/tests/smoke-platform.sh` (two farmers of two cooperatives)

**Interfaces:**
- Consumes: the readers' existing pattern (`CoreGatewayClient.graphql`, the error mapping).
- Produces (Hasura), exactly: `htx_memberships`: `manager` and `officer` filter `{htx_profile: {htx_code: {_eq: X-Hasura-Htx-Code}}}`; `farmer` filter `{_and: [{htx_profile: {htx_code: {_eq: X-Hasura-Htx-Code}}}, {keycloak_user_id: {_eq: X-Hasura-User-Id}}]}`; `agent` none. `notifications`, the same for `farmer`, `officer`, `manager`: `{_or: [{recipient_id: {_eq: X-Hasura-User-Id}}, {_and: [{recipient_id: {_is_null: true}}, {htx_profile: {htx_code: {_eq: X-Hasura-Htx-Code}}}]}]}`. `bulletins`: rows with `htx_code` null or equal to `X-Hasura-Htx-Code`.
- Produces: the ratchet test counts `prisma.<core model>` call sites outside `src/infrastructure` and outside an explicit allow-list (`lib/api/tenant-guard.ts`, seeds, background jobs, Telegram tools), and fails when the count rises above the number recorded in the test; the task lowers that number and records the new one.

- [ ] **Step 1: Failing permission test** `test_hasura_farmer_permissions.py` pinning the three filters above and the column lists (no column outside what the page shows).
- [ ] **Step 2: Metadata.** The root-field test of Task 2 still passes.
- [ ] **Step 3: Readers, tests first** with a fake gateway, including the three error mappings.
- [ ] **Step 4: Move the user-facing reads** (notification list and unread count, bulletin list, cooperative profile page, member list) to the readers; writes and the allow-listed files stay on Prisma. A page whose gateway call fails shows its error state and does not fall back to Prisma.
- [ ] **Step 5: The ratchet test** with the new count.
- [ ] **Step 6: Smoke**: two farmers of two cooperatives: each sees exactly one membership row, no private notification of the other, no broadcast of the other cooperative. Run every suite. Commit.

### Task 7: Acceptance, documentation, release 1.33.0

**Files:** `platform/tests/smoke-platform.sh` (the acceptance section), `docs/dev-setup.md`, `docs/database-schema.md`, `docs/miniapps.md`, `docs/rules-and-limits.md`, the spec (`## Ghi chú sau triển khai` and the status line), `CHANGELOG.md`, version 1.33.0

- [ ] **Step 1: An acceptance section** that maps each of the ten items of spec §7 to an assertion that runs in CI, and a table in the spec's notes naming the check for each item.
- [ ] **Step 2: Docs**: the three schemas and what lives where; how to write SQL against them; the event topics and how a plugin emits and how a consumer subscribes; the upgrade path from 1.29.0 to 1.33.0 in one place.
- [ ] **Step 3: Release bookkeeping**, timeline, final whole-branch review.
