<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.0 Phase 1 — Neutral Core Shell and the Shrimp-Farm Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A cooperative without the tea pack sees a sector-neutral product, and a second industry (shrimp, cooperative `ST`) runs end to end as a Go plugin on the same core, while tea cooperatives see no change.

**Architecture:** `htx_profiles.enabled_packs` holds a cooperative's packs. One menu source and one path table (`domain/packs`) decide what a cooperative sees; the middleware passes the request path in an internal header, and the role layouts and `requireTenant` refuse a pack's paths for a cooperative without it. The neutral dashboard shows cards that installed apps declare. `shrimp-farm` uses only the Phase 0 plugin contract plus one addition (reading its own audit events).

**Tech Stack:** TypeScript / Next.js 14 App Router, Prisma (one migration), jest, Playwright; Python 3.12 CLI (`platform/cli`, pytest) and bash (`dxos`, smokes); Go (standard library plus `github.com/jackc/pgx/v5`) for `miniapps/shrimp-farm`; Keycloak realm JSON; PostgreSQL.

**Spec:** [docs/specs/2026-11-30-v2-phase1-core-shell-design.md](../specs/2026-11-30-v2-phase1-core-shell-design.md). Read it before any task; section numbers (§) refer to it. The plugin contract is in `docs/miniapps.md` (section "Viết plugin bằng ngôn ngữ bất kỳ").

## Global Constraints

- R1: tea cooperatives (`TC`, `LB`) see and can do exactly what they could before. Every existing test passes unmodified, except tests tied to the place the menus move from.
- R2: `miniapps/shrimp-farm` needs no core change beyond the general additions of Tasks 4 and 6.
- R3: the pack check is product scope, added on top of the existing cooperative checks; no existing check is removed or weakened.
- R4: money and food-safety actions always need a person; `shrimp-farm` workers only create proposals.
- Pack names match `^[a-z][a-z0-9-]{1,30}$`. Phase 1 has exactly one pack: `tea-core`.
- A cooperative without a pack that calls a pack's API gets 403 with code `PACK_NOT_ENABLED`; opening a pack's page redirects to `/<role>/dashboard`.
- Code identifiers in English; user-facing copy in Vietnamese. No brand strings are changed (the rebrand is another branch's work).
- Commits: `git -c user.name=maiychrus25 -c user.email=ninhkhuongpl7@gmail.com`, English Conventional Commits, no `Co-Authored-By`, no AI attribution line.
- Never read or print `.env*` files or anything under `docker/runtime/`. Do not run `docker compose`, `make` stack targets, the smokes or Playwright against a stack on the development machine; CI runs them.
- New files carry the SPDX header (`MIT`, `2026 OpenTea Developers`).
- Each task ends with its unit tests green, the suites of the areas it touched green (`npx jest`, `npx tsc --noEmit`, `npx next lint --quiet` in `apps/web`; `python -m pytest tests -q -W error` in `platform/cli`), `python3 scripts/check-schema-doc.py` when the Prisma schema changed, and an entry appended to `docs/timelines/<today>.md`.

## Review Focus

1. A farmer or manager of a cooperative whose tea pack was just switched off follows an old bookmark to a tea page: they land on their dashboard, not on an error. → Task 2.
2. A client sends its own `x-dxos-pathname` header to dodge the pack check. → Task 2.
3. An installed app's dashboard route is slow or answers garbage: the cooperative's dashboard still renders in time. → Task 3.
4. A pond code or lot code with characters the core's asset code or an MQTT topic cannot carry. → Task 5.
5. `./dxos install miniapps/shrimp-farm --htx ST` run twice, or after the app was installed for every cooperative. → Task 4.

---

### Task 1: `enabled_packs`, the pack catalogue and the platform admin switch (PR 1)

**Files:**
- Create: `apps/web/prisma/migrations/20261130090000_htx_enabled_packs/migration.sql`
- Modify: `apps/web/prisma/schema.prisma` (`HtxProfile.enabled_packs String[] @default([])`), `apps/web/prisma/seed.ts`, `docs/database-schema.md`
- Create: `apps/web/src/domain/packs/packs.ts`
- Modify: the `HtxProfile` domain entity and `apps/web/src/infrastructure/db/repositories/PrismaHtxProfileRepository.ts` (map `enabledPacks`, add `setPacks`)
- Create: `apps/web/src/app/api/platform/htx/[htx_code]/packs/route.ts`
- Modify: the platform admin cooperative page under `apps/web/src/app/platform/htx/` (a pack checkbox per cooperative)
- Test: `apps/web/src/__tests__/domain/packs.test.ts`, `apps/web/src/__tests__/app/api/platform-htx-packs.test.ts`, the platform page's test

**Interfaces:**
- Produces, used by Tasks 2, 3 and 6:

```ts
export const PACK_IDS = ['tea-core'] as const
export type PackId = (typeof PACK_IDS)[number]
export function isPackId(value: unknown): value is PackId
export function hasPack(packs: readonly string[], pack: PackId): boolean
```

  and `enabledPacks: string[]` on the profile object every role layout already loads.

- [ ] **Step 1: Failing tests.** `packs.test.ts`: `isPackId('tea-core')` true, `isPackId('shrimp')` false, `hasPack([], 'tea-core')` false. Route test (fake repository): `PUT { packs: ['tea-core'] }` as `platform_admin` → 200 and `setPacks('TC', ['tea-core'])`; `{ packs: [] }` → 200; `{ packs: ['shrimp'] }` → 400 naming `shrimp`; `{ packs: ['tea-core', 'tea-core'] }` → 400; a manager → 403; an unknown cooperative → 404; a body that is not an object → 400.
- [ ] **Step 2:** Run them; they fail.
- [ ] **Step 3:** Migration: `ALTER TABLE htx_profiles ADD COLUMN enabled_packs text[] NOT NULL DEFAULT '{}'; UPDATE htx_profiles SET enabled_packs = '{tea-core}';`. Schema, entity, repository mapping, `setPacks(htxCode, packs)`. Seed: `TC` and `LB` upsert with `enabled_packs: ['tea-core']` in both `create` and `update`.
- [ ] **Step 4:** The route, with the platform-admin guard the sibling `/api/platform/htx` route uses and `withErrorHandler`.
- [ ] **Step 5:** The admin page: one checkbox per catalogue pack with the label "Gói chè (tea-core)", saving through the route; a failed save shows the existing error pattern of that page. Component test: toggling calls the route with the new list.
- [ ] **Step 6:** `docs/database-schema.md` (run `python3 scripts/check-schema-doc.py`), `docs/api-contract.md`, CHANGELOG `[Unreleased]`. Run the checks. Commit.

---

### Task 2: one menu source, pack-scoped pages and APIs (PR 2)

**Files:**
- Create: `apps/web/src/lib/navigation/role-menus.ts`, `apps/web/src/domain/packs/pack-paths.ts`
- Modify: `apps/web/src/app/{manager,officer,farmer,accountant}/layout.tsx`, `apps/web/src/components/layout/Sidebar/Sidebar.tsx`, `apps/web/src/components/layout/AppShell/AppShell.tsx`, `apps/web/src/middleware.ts`, `apps/web/src/lib/api/tenant.ts`
- Modify: the login and register pages (the phrase "hợp tác xã chè" becomes "hợp tác xã") and the tests that assert that phrase
- Test: `apps/web/src/__tests__/lib/navigation/role-menus.test.ts`, `apps/web/src/__tests__/domain/pack-paths.test.ts`, `apps/web/src/__tests__/lib/api/tenant-packs.test.ts`, `apps/web/src/__tests__/middleware-pathname.test.ts`, layout tests

**Interfaces:**
- Consumes: `PackId`, `hasPack`, `enabledPacks`.
- Produces, used by Tasks 3 and 6:

```ts
export type Role = 'manager' | 'officer' | 'farmer' | 'accountant'
export interface MenuEntry { label: string; href: string; group?: string; icon?: string; hidden?: boolean; pack?: PackId }
export function menuFor(role: Role, packs: readonly string[]): MenuEntry[]
export function packForPath(pathname: string): PackId | null   // pack-paths.ts
export const PATHNAME_HEADER = 'x-dxos-pathname'
```

- [ ] **Step 1: Pin today's menus first.** Before moving anything, write `role-menus.test.ts` with the exact label and href of every entry of the four layouts as they are on the branch's base, in order, as literal arrays in the test. This test must fail only because `menuFor` does not exist.
- [ ] **Step 2: Failing tests** for the new behaviour:

```ts
// menuFor(role, ['tea-core']) equals the pinned array of that role, entry by entry
// menuFor('manager', []) labels: ['Tổng quan','Quản lý thành viên','Hồ sơ HTX','Bản tin','Thông báo','Chatbot','Đề xuất AI','Kho ứng dụng']
// menuFor('officer', []) labels: ['Tổng quan','Tài liệu','Chatbot','Đề xuất AI','Thông báo','Tài khoản']
// menuFor('farmer', [])  labels: ['Tổng quan','Bản tin','Thông báo','Tài khoản']
// menuFor('accountant', []) labels: ['Tổng quan','Chatbot','Thông báo','Tài khoản']
// no label or href of menuFor(role, []) contains 'chè', 'che' as a path word, 'leaf', 'tea' (case-insensitive)
// packForPath('/manager/leaf-tickets') === 'tea-core'; packForPath('/manager/leaf-tickets/123') === 'tea-core'
// packForPath('/manager/dashboard') === null; packForPath('/manager/apps/shrimp-farm') === null
// packForPath('/api/leaf-tickets') === 'tea-core'; packForPath('/api/internal/agent/runs') === null
// packForPath('/api/platform/htx') === null; packForPath('/q/ABC') === null; packForPath('/api/notifications') === null
// coverage: every directory under src/app/{manager,officer,farmer,accountant} is either the href of a core entry,
//   a path packForPath maps to a pack, or in an explicit CORE_PAGES list in the test (apps, dashboard, profile, ...);
//   every top-level directory under src/app/api is either in TEA_API or in an explicit CORE_API list in the test
```

- [ ] **Step 3:** Implement `role-menus.ts` and `pack-paths.ts`. Tea API directories: `certificates, cycles, diagnosis, disease-labels, dry-stock, farm, households, input-advances, input-items, journal, leaf-grades, leaf-prices, leaf-tickets, ledger, lineage, lot, lots, market-data, officer, parcels, partners, pesticides, processing-batches, reports, sales, schedule, seed-farmer, settlements, zalo`. Everything else under `/api` is core. Confirm each against the code and correct the list where a directory serves a core page; say what you changed in the report.
- [ ] **Step 4: Failing guard tests.** Middleware: the forwarded request headers carry `x-dxos-pathname` equal to the request path, and a client-sent `x-dxos-pathname` is replaced (Review Focus 2). `requireTenant`: with the header `/api/leaf-tickets` and a cooperative without `tea-core` → `ForbiddenError` with code `PACK_NOT_ENABLED`; with the pack → resolves; with no header → resolves; with a core path → resolves. Layout: with the header `/manager/leaf-tickets` and no pack → `redirect('/manager/dashboard')` (Review Focus 1); with the pack → renders.
- [ ] **Step 5:** Implement the middleware header (set on the request headers passed to `NextResponse.next`), the `requireTenant` check (read with `headers()` inside a try that treats "outside a request" as no header) and the layout check. The layouts call `menuFor(role, profile.enabledPacks)` and keep appending app entries as today.
- [ ] **Step 6:** `Sidebar.tsx` and `AppShell.tsx` take their tea links from the menu they are given; with no tea pack, "Thửa chè của tôi" is not rendered.
- [ ] **Step 7:** Login and register copy. Docs (`docs/miniapps.md` is unaffected; `docs/api-contract.md` gets `PACK_NOT_ENABLED`), CHANGELOG. Run the checks. Commit.

---

### Task 3: neutral dashboards and app cards (PR 3)

**Files:**
- Create: `apps/web/src/lib/apps/app-dashboards.ts`, `apps/web/src/components/features/core-dashboard/CoreDashboard.tsx`, `AppCards.tsx` and their CSS module
- Modify: `apps/web/src/app/{manager,officer,farmer,accountant}/dashboard/page.tsx`
- Test: `apps/web/src/__tests__/lib/apps/app-dashboards.test.ts`, component tests, the four page tests

**Interfaces:**
- Consumes: `hasPack`, `enabledPacks`; the dashboards contract of Phase 0 (`docs/miniapps.md`).
- Produces:

```ts
export interface AppCard { appId: string; appName: string; label: string; value: string; unit?: string; status: 'ok' | 'warn' | 'alert'; href?: string }
export async function loadAppCards(repo: InstalledAppSource, role: Role, htxCode: string, fetchCards: CardFetcher): Promise<AppCard[]>
```

- [ ] **Step 1: Failing tests** for `loadAppCards`, modelled on the tests of the feed loader in `apps/web/src/lib/apps/app-nav.ts`: only apps enabled for the cooperative and declaring `dashboards` for the role are called; a valid answer yields its cards with `href` turned into `/<role>/apps/<id><href>`; rejected, each dropping only the bad card or app: more than 12 cards (the rest dropped), `label_vi` of 41 characters, `value` of 21 characters, an unknown `status` (becomes `ok`), an `href` that is absolute or contains `..`, a body over 64 KB, a non-200, a timeout over 1.5 s (Review Focus 3), invalid JSON; results are cached 15 s per (app, cooperative, role) and a failure 5 s.
- [ ] **Step 2:** Implement, reusing the feed loader's fetch, timeout and cache helpers rather than copying them.
- [ ] **Step 3: Failing page tests:** for a profile without `tea-core`, each role's dashboard renders `CoreDashboard` (greeting, cooperative name, notices, weather, app cards) and none of the tea blocks, and its text contains no "chè"; for a profile with `tea-core`, the page renders exactly the blocks it renders today, plus the app cards block when there is a card.
- [ ] **Step 4:** Implement the components (follow `DESIGN.md` tokens, both themes, no horizontal overflow at 390 px) and the page branches.
- [ ] **Step 5:** CHANGELOG, `docs/miniapps.md` (where dashboards are shown). Run the checks. Commit.

---

### Task 4: audit read API for plugins and `./dxos install --htx` (PR 4)

**Files:**
- Modify: `apps/web/src/app/api/internal/app-core/[appId]/audit/events/route.ts` (add `GET`), `apps/web/src/domain/apps/ports/AppAuditRepository.ts`, `apps/web/src/infrastructure/db/apps/PrismaAppAuditRepository.ts`
- Modify: `dxos` (the `install` argument parsing), `platform/cli/dxos_cli/__main__.py` and `commands.py` (`commit --enable-for`), `platform/cli/dxos_cli/registry.py` if needed
- Test: the audit route test, the Postgres integration test beside `app-core-postgres.integration.test.ts`, `platform/cli/tests/test_commands.py`, `test_dxos_script.py`

**Interfaces:**
- Produces, used by Task 5: `GET /api/internal/apps/core/audit/events?subject=<s>&limit=<1..100>` → `{ data: { events: [{ event_id, op, subject, details, actor, recorded_at, event_hash, prev_hash }], chain_intact: boolean } }`.
- Produces, used by Task 6: `./dxos install <dir> --htx CODE[,CODE...]`.

- [ ] **Step 1: Failing route tests:** `subject` missing → 400 naming `subject`; `limit` 0, 101 or not a number → 400; the repository is called with the context's `appId` and `htxCode` only; the response maps the fields above; service `audit` not declared → 403.
- [ ] **Step 2: Failing integration test** (env-gated, localhost guard, like its neighbours): events of another app with the same subject are not returned; events of another cooperative are not returned; newest first; `chain_intact` is true on an untouched chain and false after one row's `new_data` is altered with triggers disabled in the test.
- [ ] **Step 3:** Implement `list(ctx, subject, limit)`: `source = 'app:' || appId`, `row_id = subject`, `new_data->>'htx_code' = htxCode`; `chain_intact` from the existing chain check the public lot page uses (`auditChainIntactThrough` in `prisma-lot-verification-repository.ts`): reuse it, do not write a second verifier.
- [ ] **Step 4: Failing CLI tests:** `./dxos install <dir> --htx ST` commits with enablement for `ST` only; `--htx ST,TC` for both; a code that is not a valid cooperative code → usage error before anything is prepared; with the app already installed for every cooperative, `--htx ST` changes nothing and says so in Vietnamese; run twice → same state (Review Focus 5); without `--htx` the behaviour is today's.
- [ ] **Step 5:** Implement. The cooperative code pattern is the one the CLI already uses for `./dxos agent enable`.
- [ ] **Step 6:** Docs (`docs/miniapps.md`, `docs/api-contract.md`), CHANGELOG. Run the checks. Commit.

---

### Task 5: the `shrimp-farm` plugin in Go (PR 5)

**Files:**
- Create under `miniapps/shrimp-farm/`: `app.yaml`, `Dockerfile`, `go.mod`, `go.sum`, `main.go`, `server.go`, `core.go` (core client), `store.go` (queries), `ponds.go`, `feedings.go`, `harvests.go`, `trace.go`, `worker.go`, `qr.go`, `templates/*.html`, `migrations/001_init.sql`, `README.md`, and a `_test.go` beside each logic file
- Modify: `.github/workflows/ci.yml` (job `platform-units`: set up Go, `go vet ./...` and `go test ./...` in `miniapps/shrimp-farm`), `REUSE.toml` if `go.sum` needs an annotation
- Modify: `apps/web/src/application/apps/app-store.usecase.ts` only if the store's category list needs "aquaculture" — otherwise use an existing category

**Interfaces:**
- Consumes: the plugin contract of `docs/miniapps.md`; the audit read API of Task 4.
- Produces, used by Task 6: app id `shrimp-farm`; asset kind `pond` with sensors `dissolved_oxygen` (0–20), `ph` (0–14), `salinity` (0–50), `water_temp` (0–45); routes `/ponds`, `/feedings`, `/harvests`, `/public/lot/<code>`, `/agent/pond-watch`, `/dashboards/overview`; a command `shrimp-farm seed-demo <HTX>` that fills the app's own tables and registers ponds through the core in app mode, idempotently.

- [ ] **Step 1:** `app.yaml` exactly as spec §4.6 describes; it must pass `python -m dxos_cli validate`. Health: `GET /healthz`; `runtime.healthcheck: ["CMD", "/shrimp-farm", "healthcheck"]`.
- [ ] **Step 2: Failing Go tests, then code, per unit:**
  - input validation: a pond code must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$` (the core's asset code); `a/b`, `a+b`, `#`, an empty code and 41 characters are refused before any core call (Review Focus 4);
  - gateway guard: a request without the right `X-Dxos-App-Gateway` gets 403, except `GET /healthz`; the comparison is constant-time;
  - core client: user mode forwards `Authorization` and sends no `X-Dxos-Htx`; app mode sends `X-Dxos-Htx` and no `Authorization`; the secret is never logged;
  - water status: `dissolved_oxygen` below 4 → alert; `ph` outside 7.5–8.5 → warn; otherwise ok;
  - feeding log: an entry is editable on the day it was written (Vietnam time), afterwards only a correcting entry may be added;
  - lot code: `<HTX>-<YYYYMMDD>-<n>` with `n` counting that cooperative's lots of that day from 1;
  - worker `pond-watch`: with fake readings, an average `dissolved_oxygen` under 4 over the last 60 minutes yields one suggestion `notify-low-oxygen` with the pond as subject; no readings yields none; the cooperative comes from the agent token's `htx_code` claim;
  - trace page: shows pond, harvest date, weight, the feedings of the 30 days before harvest, the event hash and "Chuỗi kiểm toán còn nguyên" or "Chuỗi kiểm toán có vấn đề" from `chain_intact`; shows no person's name; every value is HTML-escaped (use `html/template`);
  - QR: the SVG encodes the page's own URL; test against a known vector.
- [ ] **Step 3:** Every SQL statement is parameterised and filtered by `htx_code` from the verified token or the agent claim. Role rules from spec §4.6 are enforced in the handlers as well as declared in `routes.protected`.
- [ ] **Step 4:** `Dockerfile`: build stage `golang` (pinned tag), run stage without a shell, user `10001:10001`, read-only root file system friendly.
- [ ] **Step 5:** CI step, `README.md`, CHANGELOG. Run `go vet ./... && go test ./...`, `python -m dxos_cli validate miniapps/*`. Commit.

---

### Task 6: cooperative `ST`, demo seed, acceptance, release (PR 6)

**Files:**
- Modify: `apps/web/prisma/seed.ts` (cooperative `ST`), `docker/keycloak/realm-agrimarket.json` (`manager_st`, `officer_st`, `farmer_st`), `dxos` (`DEMO_USERS` / `demo_spec`), `Makefile` (`demo-seed-shrimp`, `demo-up`)
- Create: `platform/demo/seed-shrimp.sh` (installs with `--htx ST`, runs `shrimp-farm seed-demo ST`, publishes 24 hours of readings per pond over MQTT with past timestamps)
- Modify: `platform/tests/smoke-apps.sh`, `.github/workflows/ci.yml` (the browser job installs `shrimp-farm` for `ST` before its story)
- Create: `apps/web/tests/e2e/story/shrimp-farm.spec.ts`
- Modify: `docs/miniapps.md`, `docs/dev-setup.md`, `CHANGELOG.md`, the version files (`1.29.0`), both specs' status lines

**Interfaces:**
- Consumes: everything Tasks 1 to 5 produce.

- [ ] **Step 1:** Seed and accounts: `ST` "HTX Nuôi Tôm Sóc Trăng", `crop_types: ['Tôm thẻ chân trắng']`, `enabled_packs: []`. Realm users with `attributes.htx_code: ['ST']` and their roles, in the form of the existing `_tc` users. A seed test asserts `TC` and `LB` keep `tea-core` and `ST` has no pack.
- [ ] **Step 2:** `seed-shrimp.sh` and the Make targets. Idempotent: a second run changes nothing. One pond gets `dissolved_oxygen` readings under 4 so the worker has a case.
- [ ] **Step 3: Smoke** in `smoke-apps.sh`, defining every helper before its first use: install for `ST`; `enabled_for shrimp-farm` is `ST`; a pond registered in app mode appears in `telemetry.registered_assets`; an MQTT reading on `htx/ST/pond/<code>/dissolved_oxygen` lands in `telemetry.asset_readings`; a harvest lot created by the seed has an audit row with source `app:shrimp-farm`; `GET /apps/shrimp-farm/public/lot/<code>` through the gateway answers 200 and contains "Chuỗi kiểm toán còn nguyên"; app mode with `X-Dxos-Htx: TC` answers 403; remove with `--purge` at the end and in the EXIT trap.
- [ ] **Step 4: Playwright** `shrimp-farm.spec.ts` (run only in CI): `manager_st` signs in; the sidebar and the bottom navigation contain no "chè" (case-insensitive) and contain "Ao nuôi"; the dashboard shows the app's cards; opening `/manager/leaf-tickets` lands on `/manager/dashboard`; the manager adds a pond with a run-unique code and sees it listed; `manager_tc` signs in and the sidebar labels equal the pinned tea list of Task 2.
- [ ] **Step 5:** Docs, version `1.29.0`, CHANGELOG section, spec status lines and "Ghi chú sau triển khai" for every place the code differs from the spec. Run the checks. Commit. Release after the PR's CI is green.
