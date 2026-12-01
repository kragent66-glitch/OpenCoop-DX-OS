<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.0 Phase 4 (Multi-sector rollout: shared household page, `lychee-orchard`, `rice-coop`, `dxos-sdk`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four sectors run side by side on one core (tea `TC`/`LB`, shrimp `ST`, lychee `LN`, rice `MX`), and an outside developer goes from an installed `dxos-cli` to a running plugin skeleton (`init → validate → dev → health`) in under 5 minutes, measured by CI.

**Architecture:**
- One core change: the household page and API become core paths for every cooperative; tea-only fields stay behind `tea-core`.
- `lychee-orchard` and `rice-coop` are Go plugins in the `shrimp-farm` shape (`FROM scratch`, `pgx/v5`, own schema, no `pack`). Each keeps one `Store` interface (pgx implementation plus a fake) and pure rule functions in `rules.go`.
- The PHI gate runs in Go under a `SELECT … FOR UPDATE` on the block row; there is no DB CHECK for it.
- `dxos-cli` is a pip package built from `platform/cli`: `dxos init|validate|reuse|dev`, with the schema, CSS, core version and three templates copied into `sdk_data/`.
- `dxos dev` is a loopback-only gateway and login simulator. It does not simulate the agent, actor, core services or Hasura.
- All new stack-level CI lives in two new jobs, `sector-acceptance` and `sdk-quickstart`. `browser-store`, `apps-smoke` and `smoke-apps.sh` are not touched, so PR #173 (dragon-fruit) rebases cleanly.

**Tech Stack:** Next.js 14 + Prisma 5.22, Python 3.11/3.12 (`dxos-cli`, setuptools), Go 1.27 (`pgx/v5 v5.13.0`), Node 22 (template), Docker, APISIX, GitHub Actions.

**Spec:** `docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md` (reviewed independently 2026-12-01; the coordinator's rulings are applied in the file).

## Global Constraints

- **G1. No regression for `TC`, `LB`, `ST`.** Every existing test, smoke and Playwright spec passes unmodified after each task. An existing assertion changes only when it pins a value this spec changes on purpose; the task report lists file, line and reason. Known list: `role-menus.test.ts` (manager and officer core entries), `officer-summary.test.tsx` (props of `HouseholdManager`), `member-list.test.tsx`, `members-roles.test.tsx`, `tenant-routes.test.ts` (new manager row, nothing removed).
- **G2. Releases.** 1.39.0 (Task 1), 1.40.0 (Tasks 2–3), 1.41.0 (Tasks 4a–4c, 5), 1.42.0 (Tasks 6a–6c, 7, 8).
  - Each release adds only: no core migration, no new manifest key, no core container.
  - Each has CHANGELOG `### Upgrade notes` and README upgrade and rollback blocks.
  - If an earlier release number moves, the later ones move with it.
- **G3. Invariants.**
  - `record_harvest_lot` and `notify_phi_ending` declare `food_safety: true` and `risk: medium`: never auto-run, never in a batch.
  - No Phase 4 action has `money: true`.
  - A plugin reads no table of another plugin; the rice–shrimp link is the text columns `shrimp_pond_code`, `shrimp_season_code`.
  - Every plugin table has `htx_code text NOT NULL`; every query filters by it.
- **G4. Pinned values.**

  | What | Value |
  |---|---|
  | Lychee harvest date | `harvested_on` ∈ [today − 3, today] (Vietnam day) |
  | Lychee spray date | `sprayed_on` ∈ [today − 7, today] |
  | Rice windows | `measured_on` ∈ [today − 3, today]; `applied_on`, `harvested_on` ∈ [today − 7, today] |
  | PHI gate | lot allowed iff `harvested_on ≥ max(sprayed_on + phi_days)` over every non-void spray of the block, whatever the spray date |
  | Breach flag | on a spray: every lot of the block with `sprayed_on + phi_days > harvested_on`; on void: recomputed, `PHI_BREACH_CLEARED` for lots that clear |
  | Lock | `POST /lots`, `POST /sprays`, `POST /sprays/{id}/void`, action `record-harvest-lot` all `SELECT … FOR UPDATE` the `orchard_blocks` row first |
  | Lychee limits | `phi_days` 0–90; `tanks` 1–500; `quantity_kg` 1–100000, guardrail max 10000; ≤ 40 lots per export batch; markets `CN JP US AU EU KR OTHER`; irradiation required for `US`, `AU` |
  | Rice limits | `duration_days` 80–150; `level_cm` −50..50, guardrail −40..30; `moisture_pct` 5–40; `weight_kg` 1–200000; photo ≤ 10 MB JPEG/PNG/WebP |
  | Stage dates | `SOWING S`, `TILLERING S+20`, `PANICLE S+N−50`, `FLOWERING S+N−30`, `RIPENING S+N−15`, `HARVEST S+N` |
  | Lot codes | `<BLOCK or PLOT>-<YYMMDD>-<n>`, unique per HTX; export batch `<HTX>-XK-YYYYMMDD-<n>`; `n` = max + 1, retried on a key clash |
  | Events | topic ≤ 2 segments `^[a-z][a-z0-9_-]*$`; payload ≤ 4096 B; no names, phones, addresses, money |
  | Plugin floors | `requires.core` lychee `">=1.36.0"`, rice `">=1.38.0"` (`PUT /files/content` first exists in 1.38.0); services lychee `[audit, notify, events]`, rice `[audit, files, notify, events]`; check timeout 3 s (core) |
  | `dxos dev` | `127.0.0.1` only; ports 8090 (`--port`), 18080 (`--app-port`); `--wait` 90 s; default `--role manager`, `--htx DEV` (`^[A-Z0-9_-]{1,20}$`); token JWT `alg:none`, exp +1 h; body ≤ 11 MB; unsupported core path → 501 `CORE_NOT_SIMULATED` |
  | `dxos-cli` | `requires-python >=3.11`; `PyYAML>=6.0.3,<7`, `jsonschema>=4.26,<5`; operator extra `psycopg[binary]>=3.3.6,<4`; id `^[a-z][a-z0-9-]{1,30}$` |
  | CI | `sdk-quickstart`: measured block < 300 s, job `timeout-minutes: 10`; `sector-acceptance`: `timeout-minutes: 45` |
  | Demo cooperatives | `LN` `htx_ln` phone `0900500000`, farmer id `6f2c9a10-1b3d-4e5f-8a01-0000000000c1`; `MX` `htx_mx` phone `0900600000`, farmer id `…0000000000d1`; households `hh_ln_1..3` `0900500001..3`, `hh_mx_1..3` `0900600001..3`; password `Test1234!` |
- **G5. Error and text contract.** Texts are Vietnamese.

  | Situation | Answer |
  |---|---|
  | Household `phone` changed on a linked household | `409 HOUSEHOLD_PHONE_LOCKED` (same value re-sent: 200) |
  | Date outside a window (form) | `400` page message; (actor) `409 {message_vi}` |
  | Lot in the PHI period | `409` "Khối {mã} còn trong thời gian cách ly đến {ngày} (thuốc {tên}); chưa thu được." |
  | Farmer writes on a block or plot not theirs | `403` |
  | AWD reading twice on one day | `409` "Thửa {mã} đã có số đo ngày {ngày}" |
  | Core did not take audit or event | `502` "Lõi chưa nhận được, chưa ghi; thử lại" (whole transaction rolled back) |
  | Actor call without Requested-By headers | `400 {message_vi}` |
  | Check answer | `200 {ok: boolean, reason_vi: string}` |
- **G6. Conventions.** English identifiers, Vietnamese copy and docs. Commits as `maiychrus25 <ninhkhuongpl7@gmail.com>`, English Conventional Commits, no AI attribution. Every new file has the SPDX header (templates: the `__YEAR__ __PUBLISHER__` form).
- **G7. Owner's machine.** One heavy run at a time. Throwaway containers have unique names, bind `127.0.0.1` and are removed with `docker rm -f -v`. Never `docker compose` on the owner's stack. Never read or print a `.env*` file other than `*.example`.
- **G8. Docs ride with code.** Each task updates the docs it names, `CHANGELOG.md` `[Unreleased]` and `docs/timelines/<day>.md`, and `node scripts/check-docs.js` is clean before the commit. Operator steps go under `### Upgrade notes`.
- **G9. PR #173 coexistence.** No task edits `apps/web/prisma/demo-cooperatives.ts` (or its test), `apps/web/prisma/seed.ts`, `scripts/db-integration.sh`, `platform/tests/test_smoke_scripts.py`, `platform/tests/smoke-apps.sh`, or the `browser-store` and `apps-smoke` jobs. Insertion points are those of spec §4.7.

**Order and dependencies:** 3 needs 2; 4a → 4b → 4c; 5 needs 1 and 4c; 6a → 6b → 6c; 7 needs 1, 5 and 6c; 8 needs all. Tasks 1, 2, 4a and 6a can start in parallel. Tasks 5 and 7 edit the same files (`dxos`, realm, `Makefile`, `ci.yml`) and run one after the other.

## Review Focus

Each item is an input or failure the spec implies and no spec test exercises. The owning task carries the test.

1. **Concurrent spray and lot on one block.** A lot and a spray committed at the same time must not both pass (the lot would escape the breach flag). Owner: Task 4a (the `store_pg_test.go` test, run locally; CI cannot run it, so Task 4a also pins the lock by SQL text).
2. **Vietnamese text and reserved characters through `dxos dev`.** Token claim `name = "Nguyễn Thị Hoa & <b>Co</b>"` must reach each template's greeting unchanged and HTML-escaped. Owner: Task 2 (templates) and Task 3 (proxy).
3. **Vietnam day versus UTC.** A request at `2026-12-01T17:30:00Z` is the Vietnam day 2026-12-02: window edges, `Requested-At`, "today" in checks. Owner: Tasks 4a and 6a.
4. **The edit form re-sends an unchanged phone.** `PUT` with the household's current `phone` plus a new `address` must be 200 even when the household is linked. Owner: Task 1.
5. **`seed-demo` run again on a later day.** The data is relative to the run date, so a second run on another day must add nothing. Owner: Tasks 4c and 6c.

---

### Task 1: Shared household page and API (release 1.39.0) — frontend (page, form, member list), API and Telegram

**Frontend:** `app/manager/households/page.tsx`, `HouseholdManager.tsx`, `member-list.tsx` and the Sửa form are UI work. Read `DESIGN.md` first; the controller may route the UI steps to a frontend implementer and the API steps to a backend one.

**Files:**
- Create:
  - `apps/web/src/app/manager/households/page.tsx`;
  - `apps/web/src/__tests__/app/api/farm-households-roles.test.ts`, `apps/web/src/__tests__/application/farm/update-household-phone-lock.test.ts`;
  - `apps/web/tests/e2e/story/households-core.spec.ts`.
- Modify (paths and menus):
  - `apps/web/src/domain/packs/pack-paths.ts`, `apps/web/src/__tests__/domain/pack-paths.test.ts`;
  - `apps/web/src/lib/navigation/role-menus.ts`, `apps/web/src/__tests__/lib/navigation/role-menus.test.ts`.
- Modify (API and use case):
  - `apps/web/src/app/api/farm/households/route.ts`, `apps/web/src/app/api/farm/households/[id]/route.ts`;
  - `apps/web/src/application/farm/UpdateHouseholdUseCase.ts`;
  - `apps/web/src/__tests__/app/api/tenant-routes.test.ts`.
- Modify (Telegram): `apps/web/src/application/telegram/chat/actions/household.ts` and its test.
- Modify (UI):
  - `apps/web/src/app/officer/households/page.tsx`, `_components/HouseholdManager.tsx`, `households.module.css`;
  - `apps/web/src/app/manager/members/page.tsx`, `_components/member-list.tsx`;
  - tests `officer-summary.test.tsx`, `member-list.test.tsx`, `members-roles.test.tsx`.
- Modify (docs and release): `docs/api-contract.md`, `docs/rules-and-limits.md`, `README.md`, `CHANGELOG.md`, and the version files the 1.37.0 bump touched (`apps/web/package.json`, `apps/web/package-lock.json`, `Makefile` demo-up examples, `platform/mcp/dxos_mcp.py`, `docs/dev-setup.md`, `docs/miniapps.md`).

**Interfaces:**
- **Paths:** `export const CORE_PATHS: readonly RegExp[] = [/^\/(manager|officer)\/households\/?$/, /^\/api\/farm\/households(\/[^/]+)?\/?$/]`. `packForPath` returns `null` when one matches, before the tea tables. `TEA_PAGES`, `TEA_API` unchanged.
- **Menus:** officer `Nông hộ` loses `TEA`. Manager gains `['Nông hộ', 'households', 'Quản trị', 'Users']` right after `Quản lý thành viên`.
- **API:**
  - `POST /api/farm/households`: roles `officer|manager`, else 403.
  - `PUT /api/farm/households/[id]`: roles `officer|manager|farmer` (farmer: own household as today), else 403.
  - `GET` unchanged.
- **Phone lock:** `UpdateHouseholdUseCase.execute` throws `new ConflictError('HOUSEHOLD_PHONE_LOCKED', 'Hộ này đã nối tài khoản; số điện thoại là khoá nối nên không đổi được')` when `existing.keycloak_user_id` is set and `data.phone !== undefined && data.phone !== existing.phone`. `withErrorHandler` already maps `ConflictError` to 409.
- **Page props:** `HouseholdManager({ tea, role }: { tea: boolean; role: 'manager' | 'officer' })`. Both pages read `enabled_packs` and pass `tea = isTeaOrUnknown(packs)` (`@/domain/packs/tea-scope`, as `farmer/bulletin/page.tsx`). `MemberList({ tea })`.
- **UI:** with `tea = false` there is no parcel or area box, no ratio bar and no detail link; the page description is "Hộ thành viên và liên hệ. Ứng dụng ngành gắn khối vườn, ao, ruộng vào hộ." Every card has a **Sửa** button opening an inline form (owner name, phone, address) that sends `PUT`; the phone input is disabled with the lock sentence when the household has a `keycloak_user_id`. With `tea = false`, `MemberList` does not call `/api/farm/households` and has no "Số thửa" or "Diện tích" column (table and CSV).
- **Telegram:** `householdAddAction.roles = ['officer', 'manager']`, comment updated.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `pack-paths.test.ts`: `/manager/households`, `/officer/households`, `/api/farm/households`, `/api/farm/households/abc` → `null`; `/officer/households/9/soil-health`, `/manager/households/x`, `/api/households`, `/api/farm/parcels` stay `tea-core`; the directory-coverage tests stay green.
  - `farm-households-roles.test.ts`: `POST` as `manager` → 201, as `accountant` and `farmer` → 403; `PUT` as `accountant` → 403; an `ST` tenant (no packs) reads and creates; `GET /api/households` for `ST` stays 403 `PACK_NOT_ENABLED`.
  - `update-household-phone-lock.test.ts` (Review Focus 4): linked household, `{ phone: <same>, address: 'Xã mới' }` → updated; `{ phone: '0900000099' }` → `ConflictError` code `HOUSEHOLD_PHONE_LOCKED`; unlinked household may change the phone.
  - `role-menus.test.ts`: `PINNED.manager` gains `e('Nông hộ', '/manager/households', 'Quản trị', 'Users')` after `Quản lý thành viên`; core lists become manager `['Tổng quan','Quản lý thành viên','Nông hộ','Hồ sơ HTX','Bản tin','Thông báo','Chatbot','Đề xuất AI','Kho ứng dụng']`, officer `['Tổng quan','Nông hộ','Tài liệu','Chatbot','Đề xuất AI','Thông báo','Tài khoản']`.
  - UI tests: `HouseholdManager` `tea=false` has no parcel box, no "Xem chi tiết", has "Sửa"; `tea=true` keeps the old assertions of `officer-summary.test.tsx` (link `/officer/households/h1`); the phone input is disabled for a linked household; `MemberList` `tea=false` makes no `/api/farm/households` fetch and its CSV has no parcel columns.
  - Telegram: `household.add` roles `['officer','manager']`.
  - `households-core.spec.ts` (job `browser-core`): `manager_st` opens Nông hộ, creates a household, edits its address, sees no "Số thửa"; ST Thành viên has no "Số thửa" column; `officer_tc` still sees parcels and area; each step at 1280 × 800 and 390 × 844, light and dark, no page-level horizontal overflow.
  - Run `cd apps/web && npx jest pack-paths role-menus farm-households-roles update-household-phone-lock officer-summary member-list members-roles household`. Expected: failures on the new paths, props and roles.
- [ ] **Step 2: Implement** as in Interfaces. Reuse `households.module.css` classes; add the form styles there, tokens from `DESIGN.md`.
- [ ] **Step 3: Pass.** Re-run Step 1, then full `npx jest`, `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 4: Docs.** `docs/api-contract.md` (roles of `POST`/`PUT`, `HOUSEHOLD_PHONE_LOCKED`, the page now core), `docs/rules-and-limits.md`; CHANGELOG, timeline. `node scripts/check-docs.js` clean. Commit `feat(web): household page and API for every cooperative`.
- [ ] **Step 5: Release 1.39.0.**
  - Bump where 1.37.0 touched; if Task 2 has already merged, also run `bash scripts/sdk-sync.sh` so `core-version.txt` follows.
  - CHANGELOG 1.39.0 `### Upgrade notes`: none required; cooperatives without `tea-core` gain the Nông hộ page.
  - README upgrade block; rollback "1.39.0 → 1.38.x không cần script; các đường nông hộ lại thuộc gói chè, hộ đã tạo vẫn nằm trong `core.households`".
  - Commit `chore(release): 1.39.0`.

**What only CI can confirm:** `households-core.spec.ts` in `browser-core` (needs the stack and the seeded `manager_st`).

### Task 2: `dxos-cli` package: `sdk_data`, `validate`, `init`, `reuse`

**Files:**
- Create:
  - `platform/cli/pyproject.toml`, `platform/cli/README.md`, `platform/cli/.gitignore` (`build/`, `*.egg-info/`);
  - `platform/cli/dxos_cli/sdk.py`, `scaffold.py`, `reuse_check.py`;
  - `platform/cli/dxos_cli/sdk_data/{manifest.schema.json,dxos-app.css,core-version.txt}` (copies);
  - `platform/cli/dxos_cli/sdk_data/templates/{python,node,go}/…` (every file `*.tmpl`; dotfiles as `dot-gitignore.tmpl`, `dot-dockerignore.tmpl`);
  - `scripts/sdk-sync.sh`;
  - tests `platform/cli/tests/test_sdk.py`, `test_reuse_check.py`.
- Modify: `platform/cli/dxos_cli/__main__.py` (re-import `cmd_validate`), `platform/cli/dxos_cli/manifest.py` (`_schema()` fallback), `Makefile` (`sdk-sync` target on its own `.PHONY` line after `appkit-sync`; `lint` runs `bash scripts/sdk-sync.sh --check`), `.github/workflows/ci.yml` (step "SDK Data Check" after "Mini-app Kit Check"), `REUSE.toml` (templates override entry), `DEPENDENCIES.md`, `docs/miniapps.md` (SDK reference stub), `CHANGELOG.md`.

**Interfaces:**
- **Build:** `[project] name = "dxos-cli"`, `dynamic = ["version"]` with `tool.setuptools.dynamic.version.file = "dxos_cli/sdk_data/core-version.txt"`, `requires-python = ">=3.11"`, `dependencies = ["PyYAML>=6.0.3,<7", "jsonschema>=4.26,<5"]`, `optional-dependencies.operator = ["psycopg[binary]>=3.3.6,<4"]`, `scripts.dxos = "dxos_cli.sdk:main"`, `tool.setuptools.package-data.dxos_cli = ["sdk_data/**/*"]`, `tool.setuptools.packages.find.include = ["dxos_cli*"]`, `build-system.requires = ["setuptools>=69"]`.
- **`sdk.py`:** `main(argv: list[str] | None = None) -> int`; `cmd_validate(dirs: list[str]) -> int` (moved unchanged from `__main__.py`); `core_version() -> str`. Exit codes 0 / 1 / 2 (argparse). `sdk.py`, `scaffold.py`, `reuse_check.py` import neither `psycopg` nor any operator module.
- **Repo copies rule:** use `platform/apps/manifest.schema.json` and `apps/web/package.json` only when `DXOS_REPO_ROOT` is set, or both `platform/apps/manifest.schema.json` and `platform/cli/dxos_cli/manifest.py` exist under `repo_root()`; else `sdk_data`. Implemented in `manifest.repo_copies_present() -> bool`.
- **`scripts/sdk-sync.sh [--check]`:** copies `platform/apps/manifest.schema.json`, `apps/web/public/dxos-app.css`, and the `version` of `apps/web/package.json` into `sdk_data`; `--check` changes nothing and exits 1 naming each differing copy (same shape as `scripts/appkit-sync.sh`).
- **`scaffold.init(app_id, template, dest: Path, name, publisher, year) -> list[Path]`:**
  - refuses an invalid id, an id whose schema is in `RESERVED_SCHEMAS`, a non-empty `dest`;
  - strips `.tmpl`, maps `dot-` to `.`, replaces `__APP_ID__ __APP_NAME__ __PUBLISHER__ __YEAR__` with `str.replace`;
  - `--publisher` defaults to `git config user.name`, else exit 1 "Cần --publisher (tên người hoặc nhóm giữ bản quyền)";
  - then runs `cmd_validate` and `reuse_check.check` on the result and prints the next steps.
- **Templates:** python (from `miniapps/hello`, no echo form), node (from `miniapps/hello-node`, greeting only), go (skeleton of `shrimp-farm`: `main.go` with `serve` and `healthcheck`, `server.go`, `templates/{layout,home}.html`, `server_test.go`, `go.mod` `module __APP_ID__` `go 1.27` no dependencies, Dockerfile with `COPY go.mod go.sum* ./`). Each serves open `GET /healthz` and `GET /` greeting `name`, HTX code, role from the token claims (HTML-escaped); the listen address comes from `DXOS_APP_LISTEN` (default `:8080`). Manifest values as spec §4.2 (`requires.core >=1.27.0`, `routes.protected` `/` for all four roles, one menu entry, `store.category production`, `icon sparkles`). Template tests: `/healthz` open; no gateway key → 403; key and no token → 401; key and token → 200 with the HTX code.
- **`reuse_check.check(dirs: list[Path]) -> tuple[list[str], list[str]]`** (errors, warnings):
  - file list: inside a git work tree `git -C <dir> ls-files -z --cached --others --exclude-standard`; otherwise a walk skipping hidden dirs, `.venv`, `vendor`, `node_modules`, `dist`, `build`, `__pycache__`;
  - a file passes when `SPDX-License-Identifier:` and `SPDX-FileCopyrightText:` both appear in its first 10 lines, or a sibling `<name>.license` holds both;
  - extension and name sets, warnings and the once-only `REUSE.toml` `path = "**"` warning as spec §4.2; warns when the SPDX license differs from the manifest `license`.
  - Output wording: "kiểm header gần đúng, không thay `reuse lint`".
- **`REUSE.toml`:** `path = "platform/cli/dxos_cli/sdk_data/templates/**"`, `precedence = "override"`, MIT, `2026 OpenTea Developers`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `test_sdk.py`:
    - for each template: `init` yields the expected files, no `__…__` left, `validate` and `reuse` pass;
    - Review Focus 2 for the templates: run each template's own test with a name containing `& <b>` (template tests assert the greeting escapes it);
    - rejections: bad id, reserved id (`tea`, `core`), non-empty dir, missing `--publisher`;
    - `validate` with cwd = a temp dir holding a fake `apps/web/package.json` (`version 0.1.0`) still uses `sdk_data`;
    - `python -c "import dxos_cli.sdk"` succeeds in a subprocess that blocks `psycopg`;
    - an installed wheel (`pip install` into a temp venv, run from `$TMP`) can `init` all three templates (proves package data).
  - `test_reuse_check.py`: missing header → error (even when repo `reuse lint` would pass via `**`); `.json` without `.license` → warning; CRLF and a shebang first line pass; a file with the pair after line 10 fails; inside a git work tree a `.gitignore`d file is skipped and an untracked new file is counted; outside, `.venv`/`vendor` are skipped; the `**` warning appears once when a parent `REUSE.toml` has it; license mismatch warns.
  - `sdk-sync.sh --check` exits 1 when `core-version.txt` differs from `apps/web/package.json`.
  - Run `cd platform/cli && python -m pytest tests/test_sdk.py tests/test_reuse_check.py tests/test_manifest.py`. Expected: modules missing.
- [ ] **Step 2: Implement** as in Interfaces. Run `bash scripts/sdk-sync.sh` once to create `sdk_data/` copies.
- [ ] **Step 3: Pass.** Re-run Step 1, then `cd platform/cli && python -m pytest -q`, `bash scripts/sdk-sync.sh --check`, `make lint`, and `reuse lint` locally if installed.
- [ ] **Step 4: Docs.** `platform/cli/README.md` (install with `pipx install "dxos-cli @ git+…@vX.Y.Z#subdirectory=platform/cli"`, the four commands, honest scope: `dxos dev` simulates only the user path), `DEPENDENCIES.md` (`dxos-cli` ranges), CHANGELOG, timeline. Commit `feat(cli): dxos-cli package with init, validate and reuse`.

**What only CI can confirm:** `reuse lint` on the templates dir with the override entry; the "SDK Data Check" step in `platform-units`.

### Task 3: `dxos dev`, job `sdk-quickstart`, docs, release 1.40.0

**Files:**
- Create: `platform/cli/dxos_cli/devserver.py`, `platform/cli/tests/test_devserver.py`.
- Modify: `platform/cli/dxos_cli/sdk.py` (`dev` subcommand), `.github/workflows/ci.yml` (job `sdk-quickstart` at the end of the file), `docs/miniapps.md` (§9 rewritten as "Năm phút với `dxos`", the Go block `:712-774` replaced by a pointer to the Go template; `hello` stays as a reading), `docs/dev-setup.md` (post-release checklist), `README.md`, `CHANGELOG.md`, version files.

**Interfaces:**
- **CLI:** `dxos dev <dir> [--port 8090] [--app-port 18080] [--role {farmer,officer,accountant,manager}] [--htx DEV] [--wait 90] [-- <cmd>...]`. Default command by marker file: `go.mod` → `go run .`; `app.js` → `node app.js`; `app.py` → `<sys.executable> app.py`; none → `-- <cmd>` required.
- **`devserver.py`:**
  - `serve(host: str, port: int, cfg: DevConfig) -> None` raises `ValueError` unless `host == "127.0.0.1"`.
  - `DevConfig(app_dir, manifest, app_port, role, htx, secret)`; `mint_token(role, htx, now) -> str` (header `{"alg":"none","typ":"JWT"}`, empty signature; claims `sub=dev-<role>`, `name="Người thử (<role>)"`, `preferred_username=dev_<role>`, `htx_code`, `azp=nextjs-web`, `aud=dx-os-core`, `realm_access.roles=[role]`, `exp=now+3600`).
  - Request gate order: `Host` ∈ {`127.0.0.1:<port>`, `localhost:<port>`} else 403; `Sec-Fetch-Site: cross-site` → 403; non-GET/HEAD with `Origin` not `http://127.0.0.1:<port>`/`http://localhost:<port>` → 403.
  - Routes: `GET /`, `GET /_dxos/health`, `GET /dxos-app.css`, `/apps/<id>/…`, `/api/internal/apps/core/…` → 501 `{"error":{"code":"CORE_NOT_SIMULATED","message":"dxos dev chưa giả lập dịch vụ lõi"}}`, else 404.
  - `/apps/<id>/…`: longest matching prefix via `manifest.covers()`; public prefix passes without a token; protected prefix needs `role ∈ roles` else 403; strips the prefix; removes `Authorization`, `X-Dxos-App-Gateway`, every `X-DXOS-Acting-*` and `X-DXOS-Requested-*` from the browser; sets `X-Dxos-App-Gateway` (random `secrets.token_urlsafe(32)`, never printed) and, on protected routes, `Authorization: Bearer <token>`; body ≤ 11 MB; no redirect following; plugin status, headers and body returned as they are.
  - Child process: `start_new_session=True`; on exit SIGTERM the group (`os.killpg`), SIGKILL after 5 s. Child env as spec §4.2 (`DXOS_APP_LISTEN=127.0.0.1:<app-port>`, `DXOS_APP_GATEWAY_SECRET`, `DXOS_CORE_INTERNAL_URL`, `DXOS_PUBLIC_BASE_URL`, optional `DXOS_APP_DB_URL` from `DXOS_DEV_DB_URL` with a warning). First output line: "CHỈ DÙNG KHI PHÁT TRIỂN: giả lập gateway và đăng nhập bằng token không ký. Mở http://127.0.0.1:<port>/".
  - Failures exit 1: plugin not healthy within `--wait` (print its last 50 log lines), plugin exits early, busy port ("Cổng <n> đang bận; dùng --port/--app-port").
- **Job `sdk-quickstart`:** matrix `template: [python, node, go]` on Python 3.12 plus `{template: python, python: "3.11"}`; `ubuntu-latest`, `timeout-minutes: 10`; steps as spec §4.2 (steps 2–7 measured, 1 and 8–9 not); runs in `$RUNNER_TEMP`.
- **Release checklist** (in `docs/dev-setup.md`, "Phát hành"): after tagging `vX.Y.Z`, in a clean venv run `pip install "dxos-cli @ git+https://github.com/maiychrus25/OpenCoop-DX-OS@vX.Y.Z#subdirectory=platform/cli"`, then `dxos --version`, `dxos init demo --template python --publisher x`, `dxos validate demo`.

**Steps:**
- [ ] **Step 1: Failing tests (`test_devserver.py`).**
  - `serve("0.0.0.0", …)` and `serve("::1", …)` raise `ValueError`.
  - Token claims equal the table; the plugin's `readClaims`/`read_claims` accept it (run the Python template's `read` against it).
  - Public route has no `Authorization`; role not in the route → 403; browser-sent `X-DXOS-Acting-Sub`, `X-DXOS-Requested-At`, `Authorization` never reach the plugin (a recording plugin returns its received headers).
  - `Host: evil.example` → 403; `Sec-Fetch-Site: cross-site` → 403; POST with `Origin: http://evil.example` → 403; POST with the right origin passes.
  - Core path → 501 with the exact body; unknown path → 404; prefix matching follows `covers()`.
  - Review Focus 2: with `name` containing `Nguyễn Thị Hoa & <b>Co</b>` (a test seam `DevConfig.display_name`), the Python template page shows it escaped.
  - Stop kills the whole group: a plugin command that spawns a grandchild holding the app port; after stop the port is free.
  - End to end on temp ports with the Python template: `/_dxos/health` 200, `/apps/<id>/` 200 containing `DEV`.
  - Run `cd platform/cli && python -m pytest tests/test_devserver.py`. Expected: module missing.
- [ ] **Step 2: Implement.** `ThreadingHTTPServer` and `urllib`/`http.client`, no new dependency.
- [ ] **Step 3: Pass.** Re-run Step 1, full CLI tests, `actionlint`, then try the job's bash block by hand once for each template in a temp dir.
- [ ] **Step 4: Docs.** `docs/miniapps.md` §9, README SDK block (what `dxos dev` does not simulate: agent, actor, core services, Hasura), `docs/dev-setup.md` checklist, CHANGELOG, timeline. Commit `feat(cli): dxos dev gateway simulator and sdk-quickstart job`.
- [ ] **Step 5: Release 1.40.0.**
  - Bump where 1.37.0 touched; run `bash scripts/sdk-sync.sh` so `core-version.txt` equals `1.40.0`.
  - CHANGELOG 1.40.0 `### Upgrade notes`: tool only; the operator CLI `./dxos` is unchanged.
  - README upgrade and rollback blocks ("1.40.0 → 1.39.0 không cần script").
  - Commit `chore(release): 1.40.0`.

**What only CI can confirm:** the whole `sdk-quickstart` matrix on a clean runner, including `docker build`, the container health curl and the < 300 s measure.

### Task 4a: `lychee-orchard` part 1: migration, `Store`, pure rules, tests

**Files:**
- Create under `miniapps/lychee-orchard/`: `go.mod` (`module github.com/opentea/dx-os/miniapps/lychee-orchard`, `go 1.27`, `pgx/v5 v5.13.0`), `go.sum` (from `go mod tidy`), `Dockerfile` (the `shrimp-farm` one: `golang:1.27-alpine` then `scratch`, `USER 10001:10001`, `time/tzdata` linked in), `.gitignore`, `migrations/001_init.sql` (the DDL of spec §4.4 without the PHI CHECK), `rules.go`, `store.go`, `rules_test.go`, `store_test.go` (SQL text and migration checks), `store_pg_test.go`, `fakes_test.go`.
- Modify: `.github/workflows/ci.yml` (cache line `miniapps/lychee-orchard/go.sum` after `platform/outbox/go.sum`; unit line `(cd miniapps/lychee-orchard && go vet ./... && go test ./...)` after the `coop-ledger` line), `DEPENDENCIES.md` (`pgx/v5` MIT for this plugin), `docs/rules-and-limits.md` (lychee windows and limits).

**Interfaces (Go, package `main`; dates are `string` `YYYY-MM-DD`, ISO order compares correctly):**
- **Types:** `Block{Code, Name, HouseholdID, HouseholdUserID string; AreaM2, TreeCount int; Variety, PUC, GlobalGAP string; Active bool}`; `Product{ID, Name, ActiveIngredient string; PhiDays int; Approved bool}`; `Spray{ID, BlockCode, SprayedOn, ProductID, ProductName string; DoseAmount float64; DoseUnit string; Tanks, PhiDays int; PhiUntil string; RecordedBySub, RecordedByName string; Voided bool}`; `HarvestLot{Code, BlockCode, HarvestedOn string; QuantityKg int; PUC, GlobalGAP, PhiClearFrom string; PhiBreach bool; ExportBatchCode, Source, RecordedBySub, RecordedByName, ApprovedBySub string}`; `ExportBatch{Code, Market, PackhouseCode, Status string; Irradiation *Irradiation; ClosedBySub string}`; `Irradiation{Facility, On string; DoseKgy float64; CertNo string}`.
- **`TxHook`:** `type TxHook func(ctx context.Context) error`. Every mutating store method that must audit or emit takes one and calls it after the data writes and before commit; an error rolls the transaction back and surfaces as `*CoreNotAccepted`.
- **`rules.go` (pure):**
  - `addDays(day string, n int) string`; `vnDay(t time.Time) string` (`Asia/Ho_Chi_Minh`); `inWindow(day, today string, backDays int) bool`; consts `harvestBackDays = 3`, `sprayBackDays = 7`, `maxLotsPerBatch = 40`.
  - `phiClearOn(sprays []Spray, day string) (ok bool, until, product string)`.
  - `breachedLots(sprays []Spray, lots []HarvestLot) []string` (codes of lots with any non-void spray whose `PhiUntil > HarvestedOn`).
  - `needsIrradiation(market string) bool` (`US`, `AU`).
  - `closeProblem(b ExportBatch, lots []HarvestLot) string` ("" when closable).
  - `lotCode(block, day string, n int) string` → `<BLOCK>-<YYMMDD>-<n>`; `batchCode(htx, day string, n int) string`.
  - `exportEvent(b ExportBatch, lots []HarvestLot, householdOf map[string]string) (topic, subject string, payload map[string]any)` with topic `export_batch.closed`, subject `export_batch:<code>`, payload `{batch_code, market, total_kg, lines:[{household_id|null, quantity_kg}]}`.
  - Algorithm of the gate:
    ```
    phiClearOn: until := ""; for each s in sprays: if s.Voided { continue };
      if u := addDays(s.SprayedOn, s.PhiDays); u > until { until, product = u, s.ProductName }
    return day >= until, until, product        // no spray: until "" → ok
    ```
- **`Store`:**
  - `Blocks(ctx, htx) ([]Block, error)`, `Block(ctx, htx, code) (Block, bool, error)`, `SaveBlock(ctx, htx, b Block) error`, `DeactivateBlock(ctx, htx, code) error`.
  - `Products(ctx, htx) ([]Product, error)`, `SaveProduct(ctx, htx, p Product) (Product, error)` (upsert by name; `phi_days` editable), `SetApproval(ctx, htx, id string, approved bool) error`.
  - `Sprays(ctx, htx, blockCode string, limit int) ([]Spray, error)`; `RecordSpray(ctx, htx string, in SprayInput, today string, hook TxHook) (SprayResult, error)` with `SprayResult{Spray Spray; Breached []string}`; `VoidSpray(ctx, htx, id, reason, bySub string, hook TxHook) (VoidResult, error)` with `VoidResult{Breached, Cleared []string}`.
  - `Lots(ctx, htx string, limit int) ([]HarvestLot, error)`; `RecordLot(ctx, htx string, in LotInput, today string, hook TxHook) (HarvestLot, error)`; `PhiClear(ctx, htx, blockCode, day string) (PhiVerdict, error)` (read only, no lock) with `PhiVerdict{Known, Active, OK bool; Until, Product string}`.
  - `CreateBatch(ctx, htx string, in BatchInput, today string) (ExportBatch, error)`, `Batch(ctx, htx, code) (ExportBatch, []HarvestLot, bool, error)`, `Batches(ctx, htx) ([]ExportBatch, error)`, `AddLot(ctx, htx, batch, lot string) error`, `RemoveLot(...)`, `SaveIrradiation(ctx, htx, batch string, r Irradiation) error`, `CloseBatch(ctx, htx, batch, bySub string, hook TxHook) (ExportBatch, []HarvestLot, error)`.
  - Typed errors: `*WindowError{Field, Min, Max string}`, `*PhiBlockedError{Block, Until, Product string}`, `*RuleError{MessageVI string}` (not closable, batch closed, lot already in a batch, unapproved product, inactive block), `*DuplicateKeyRetry`, `*CoreNotAccepted`.
  - Lot and spray writes all open a transaction and run `SELECT … FROM orchard_blocks WHERE htx_code = $1 AND code = $2 FOR UPDATE` first; the lot path reads **all** non-void sprays of the block (any date); lot and batch codes use max + 1 and retry on a unique clash.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `rules_test.go`: `phiClearOn` cases from spec §6 (no spray; voided; several, max wins; exact `phi_until` day passes; a spray dated **after** the lot day still blocks); window edges for 3 and 7 days; `breachedLots` incl. a lot harvested before the new spray; `closeProblem` (empty, breach, `US`/`AU` without all four irradiation fields, `JP` fine); code formats; `exportEvent` groups by household, `household_id` null for a block without household, JSON < 4096 B with 40 lots.
  - Review Focus 3: `vnDay(time.Date(2026,12,1,17,30,0,0,time.UTC)) == "2026-12-02"`, and a window decision taken at that instant uses `2026-12-02`.
  - `store_test.go` (SQL text, as `shrimp-farm`): every statement has `htx_code = $1`; the statements of `RecordLot`, `RecordSpray`, `VoidSpray` begin with the `FOR UPDATE` on `orchard_blocks` before any read of `spray_logs` or `harvest_lots` (Review Focus 1, part CI can run); the migration has no `CHECK` that mentions `phi_clear_from` and every table has `htx_code text NOT NULL`.
  - `store_pg_test.go` (skips without `LYCHEE_TEST_DB_URL`, accepts only `127.0.0.1`/`localhost`, schema per test): Review Focus 1: two goroutines, one `RecordSpray` and one `RecordLot` on the same block, repeated 50 times; invariant after each round: if both succeeded, the lot has `phi_breach = true` or `harvested_on ≥` the spray's `phi_until`. Also: breach flag set and cleared by void; unique-code retry; the three PHI sub-cases through the real SQL.
  - Run `cd miniapps/lychee-orchard && go vet ./... && go test ./...`. Expected: build errors (nothing exists).
- [ ] **Step 2: Implement** `rules.go`, `store.go`, `migrations/001_init.sql` (DDL of spec §4.4; `phi_clear_from` kept as display data; comment where the PHI CHECK would be), `fakes_test.go` (in-memory `Store` honouring the same rules, used by Tasks 4b and 4c).
- [ ] **Step 3: Pass.** Re-run Step 1; run the PG test once locally against a throwaway Postgres (`docker run -d --name lychee-pg-$$ -p 127.0.0.1:55432:5432 …`, remove with `docker rm -f -v`).
- [ ] **Step 4: Docs.** `docs/rules-and-limits.md`, `DEPENDENCIES.md`, CHANGELOG, timeline. Commit `feat(lychee-orchard): schema, store and PHI rules`.

**What only CI can confirm:** the unit line and `go.sum` cache in `platform-units`. The PG test and the real lock are not run in CI (known limit).

### Task 4b: `lychee-orchard` part 2: server, pages, audit and events — frontend (Go templates)

**Frontend:** the HTML templates are UI. Use `/dxos-app.css` classes (as `shrimp-farm/templates`), no script (`script-src 'none'`), light and dark by the shared CSS, text that fits at 390 px; page-level horizontal overflow is a defect.

**Files (under `miniapps/lychee-orchard/`):**
- Create: `main.go`, `server.go`, `core.go`, `format.go`, `blocks.go`, `sprays.go`, `products.go`, `lots.go`, `batches.go`, `templates/{layout,blocks,products,sprays,lots,batches,batch,message}.html`, `app.yaml`, `README.md`, and tests `server_test.go`, `core_test.go`, `blocks_test.go`, `sprays_test.go`, `lots_test.go`, `batches_test.go`.
- Modify: `docs/miniapps.md` (list), `CHANGELOG.md`.

**Interfaces:**
- **Helpers copied from `shrimp-farm`:** `Server`, `Config`, `fromGateway`, `Claims` (with `Actor`, `Agent`, `RequestedBy`), `readClaims(auth, header, kind)`, `routeKind` (`userRoute|agentRoute|actorRoute|checkRoute`), `protected`, `messageVI`, `View`/`Href`, `Caller`, `CoreError`, `Household`, `Notification`.
- **`Core`:** `RecordAudit(ctx, who Caller, op, subject string, details map[string]any) error`, `Households(ctx, authorization, role string) ([]Household, error)`, `Notify(ctx, who Caller, n Notification) error`, and new `EmitEvent(ctx, who Caller, topic, subject string, payload map[string]any) error` (`POST ${DXOS_CORE_INTERNAL_URL}/api/internal/apps/core/events`).
- **Config:** `DXOS_APP_LISTEN` (default `:8080`), `DXOS_APP_GATEWAY_SECRET`, `DXOS_APP_DB_URL`, `DXOS_CORE_INTERNAL_URL`, `DXOS_PUBLIC_BASE_URL`. Schema name `app_lychee_orchard`.
- **Routes (user routes; roles as spec §4.4):**
  - `GET /blocks`, `POST /blocks` (fields `code,name,household_id,area_m2,tree_count,variety,puc_code,globalgap_cert_no`), `POST /blocks/{code}/deactivate`.
  - `GET /products`, `POST /products` (`name,active_ingredient,phi_days`), `POST /products/{id}/approval` (`approved=true|false`).
  - `GET /sprays`, `POST /sprays` (`block_code,sprayed_on,product_id,dose_amount,dose_unit,tanks`), `POST /sprays/{id}/void` (`reason` 1–200; manager only).
  - `GET /lots`, `POST /lots` (`block_code,harvested_on,quantity_kg`).
  - `GET /batches`, `POST /batches` (`market,packhouse_code`), `GET /batches/{code}`, `POST /batches/{code}/lots` (`lot_code`), `POST /batches/{code}/lots/{lot}/remove`, `POST /batches/{code}/irradiation` (`facility,irradiated_on,dose_kgy,cert_no`), `POST /batches/{code}/close` (manager).
  - `GET /healthz` open.
- **Write scope:** `canWrite(c Claims, b Block) bool`: `officer`/`manager` always; `farmer` only when `b.HouseholdUserID == c.Sub` and non-empty; else 403. Block `household_id` is checked against `Core.Households` (user token); `household_user_id` is copied at save; when the core does not answer, the form does not allow changing the household.
- **Hooks:** the `TxHook` of each write calls `Core.RecordAudit` and, for `CloseBatch`, `Core.EmitEvent`. Ops and subjects: `HARVEST_LOT_RECORDED` `lot:<code>`; `SPRAY_VOIDED` `spray:<id>`; `PHI_BREACH_FOUND` `lot:<code>` (details: spray id); `PHI_BREACH_CLEARED` `lot:<code>`; `EXPORT_BATCH_CLOSED` `batch:<code>` (market, lot codes, total kg). A hook error → `502` page "Lõi chưa nhận được, chưa ghi; thử lại" and nothing is stored.
- **Messages:** PHI-blocked lot → 409 page with the G5 sentence; window violation → 400 with the allowed range; batch close refusals use `closeProblem`.
- **`app.yaml`:** as spec §4.4 table, without `agent` and `dashboards` (added in Task 4c); `requires.core ">=1.36.0"`, `services [audit, notify, events]`, `healthcheck ["CMD","/lychee-orchard","healthcheck"]`, `routes.protected` per the spec, `menu` of five entries, `store` with `about`, `data`, `personal_data`, `core_reads`.

**Steps:**
- [ ] **Step 1: Failing tests (fake `Store` and fake `Core`).**
  - Gateway key: missing → 403 everywhere except `/healthz`; no token → 401; wrong role → 403.
  - `POST /lots` for a block in its PHI period → 409 with the G5 text and no audit call; for a clear block → 303 and one `HARVEST_LOT_RECORDED`; `harvested_on` four days back → 400.
  - `POST /sprays` as `farmer` on a block whose `HouseholdUserID` differs → 403; on their own block → 303; as `officer` → 303; a spray making an existing lot breach → `PHI_BREACH_FOUND` audited; void by `officer` → 403, by `manager` → 303 with `SPRAY_VOIDED` (+ `PHI_BREACH_CLEARED` when applicable).
  - Batch: close with no lots, with a breach lot, `US` without irradiation → refused; with irradiation → one `EXPORT_BATCH_CLOSED` audit and one `export_batch.closed` event with the payload of spec §4.4; closed twice → refused; a lot can be removed from an `OPEN` batch only.
  - `Core` hook failure → 502 and the fake store shows no change.
  - Claims helper tests copied from `shrimp-farm` (user, agent and actor tokens, Requested-By) plus the Vietnamese name `Nguyễn Thị Hoa & Co` through the percent-encoded header.
  - Page tests: each page renders with and without data; no `<script`; CSP header `script-src 'none'`.
  - Run `go vet ./... && go test ./...`. Expected: failures.
- [ ] **Step 2: Implement** per Interfaces. Templates reuse the `layout.html` pattern of `shrimp-farm` and `/dxos-app.css`.
- [ ] **Step 3: Pass.** Re-run; `PYTHONPATH=platform/cli python -m dxos_cli validate miniapps/lychee-orchard`; build the image locally once (`docker build miniapps/lychee-orchard`), check `docker run --rm -d --name lychee-$$ -p 127.0.0.1:18090:8080` answers `/healthz` and remove it.
- [ ] **Step 4: Docs.** README of the plugin (routes, roles, windows, the PHI gate and its limits: not enforced by the DB, concurrency test local only), `docs/miniapps.md`, CHANGELOG, timeline. Commit `feat(lychee-orchard): pages, audit and export events`.

**What only CI can confirm:** the unit job; `dxos validate miniapps/*` in `platform-units`.

### Task 4c: `lychee-orchard` part 3: agent actions, worker, checks, dashboard, `seed-demo`

**Files (under `miniapps/lychee-orchard/`):** Create `agent.go`, `dashboard.go`, `seed.go`, `agent_test.go`, `dashboard_test.go`, `seed_test.go`. Modify `app.yaml` (version `0.1.0` stays), `main.go` (`seed-demo <HTX>`), `server.go` (routes), `store.go` (`Overview`, `DueTomorrow`, `Seed`), `fakes_test.go`, `README.md`, `docs/miniapps.md`, `CHANGELOG.md`.

**Interfaces:**
- **Manifest additions:** `agent.checks_path: /agent/checks`; `agent.workers: [{name: phi-watch, path: /agent/phi-watch, every_minutes: 1440}]`; `dashboards: [{id: overview, title_vi: "Tổng quan vườn vải", path: /dashboards/overview, roles: [manager, officer]}]`; two actions exactly as spec §4.4: `record_harvest_lot` (`risk: medium`, `money: false`, `food_safety: true`, `approver_roles [officer, manager]`, `origins [user]`, `starters [farmer, officer, manager]`, `editable [quantity_kg]`, `photo optional`, payload `block_code` string 1–40 and `quantity_kg` integer `minimum 1`, `guardrails.bounds.quantity_kg.max 10000`, `guardrails.checks [phi_clear]`, `intake`), `notify_phi_ending` (`risk: medium`, `money: false`, `food_safety: true`, `approver_roles [manager, officer]`, payload `block_code`).
- **Routes:**
  - `GET /dashboards/overview` → `{"cards":[…]}` four cards: active blocks; blocks in PHI today; kg harvested in 30 days; open export batches.
  - `GET /agent/phi-watch` (agent token) → `{"suggestions":[{"action":"notify_phi_ending","payload":{"block_code":…},"labels":{"phi_until":"YYYY-MM-DD"},"reason_vi":…,"subjects":[block]}]}`, ≤ 10, only blocks whose max `phi_until` = tomorrow (VN) and no lot dated tomorrow.
  - `GET /agent/checks/phi_clear?block_code=&quantity_kg=` (check route; acting role any of the four starters, plus `accountant`) → `{ok, reason_vi}`; the day is the Vietnam day of `Requested-At` when the four Requested-By headers are valid, else today; unknown, inactive or in-PHI block → `ok:false`.
  - `POST /agent/actions/record-harvest-lot` (actor): requires Requested-By (else 400 `{message_vi}`); the harvest day is the Vietnam day of `Requested-At` (outside [today − 3, today] → 409 `{message_vi}`); if the sender's role is `farmer` the block's `household_user_id` must equal `RequestedBy.Sub` (409 otherwise); runs `RecordLot` (lock, gate) with `source = 'message'`, `recorded_by_*` from Requested-By, `approved_by_sub` from the acting sub; a PHI block → 409 `{message_vi}`.
  - `POST /agent/actions/notify-phi-ending` (actor): re-reads the block, `Core.Notify` to roles `officer`, `manager` and to `household_user_id` when set.
- **Store:** `Overview(ctx, htx, today string) (Overview, error)`; `DueTomorrow(ctx, htx, tomorrow string, limit int) ([]PhiEnding, error)` with `PhiEnding{BlockCode, Until string}`; `Seed(ctx, htx, today string) (SeedCounts, error)` writing through the store with no window checks, inserting only when the cooperative has no block yet (so a rerun on any day adds nothing).
- **`seed-demo <HTX>`:** exactly the data of spec §4.6 (two products, blocks B1–B4, four sprays, two lots, one open `US` batch holding both lots without irradiation); first run prints `seed-demo LN: blocks=4 sprays=4 lots=2 batches=1`, a rerun prints `seed-demo LN: nothing added`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - Manifest test: parses `app.yaml`; both actions have `food_safety: true` and `risk: medium`; `PYTHONPATH=platform/cli python -m dxos_cli validate miniapps/lychee-orchard` is run in the step.
  - Check route: B2 (sprayed 3 days ago, Azoxystrobin) → `ok:false` naming the date; B1 → `ok:true`; draft sent yesterday with `Requested-At` yesterday uses yesterday; missing headers use today (Review Focus 3 at the check: `Requested-At = 2026-12-01T17:30:00Z` evaluates on `2026-12-02`).
  - Action route: no Requested-By → 400; farmer sender on another household's block → 409; PHI block → 409 with `message_vi` and nothing stored; success stores `source='message'`, `recorded_by_sub` = sender, `approved_by_sub` = acting sub; a hook failure → 502 and no row.
  - `phi-watch` suggests B4 only, caps at 10, omits a block that already has tomorrow's lot; labels carry `phi_until`.
  - `notify-phi-ending` notifies the roles and the household account.
  - Dashboard cards from seeded data.
  - `seed_test.go`: first run counts as above; second run on the same day and a run with `today + 3 days` both add nothing (Review Focus 5); the seeded lots pass `phiClearOn`; B2 stays blocked.
  - Run `go vet ./... && go test ./...`. Expected: failures.
- [ ] **Step 2: Implement.** `RecordLot` is the same store method as Task 4a; the action route only prepares its input.
- [ ] **Step 3: Pass.** Re-run, `dxos validate`, image build, `docker run … seed-demo` is left to Task 5's CI.
- [ ] **Step 4: Docs.** Plugin README (actions, worker, checks, dashboard, seed), `docs/miniapps.md`, CHANGELOG, timeline. Commit `feat(lychee-orchard): agent actions, phi-watch, checks, dashboard and seed`.

**What only CI can confirm:** gateway routes for the check and actor paths load in APISIX (Task 5's job installs the plugin).

### Task 5: Demo `LN`, job `sector-acceptance`, lychee smoke and story, release 1.41.0

**Frontend note:** `lychee-orchard.spec.ts` is a Playwright story; no UI code changes in this task.

**Files:**
- Create: `platform/demo/ln-htx.sql`, `platform/demo/seed-lychee.sh`, `platform/tests/smoke-sectors.sh`, `platform/tests/test_sector_demos.py`, `apps/web/tests/e2e/story/lychee-orchard.spec.ts`.
- Modify: `docker/keycloak/realm-agrimarket.json` (`manager_ln`, `officer_ln`, `farmer_ln` after `accountant_tc`, before `platform_admin`), `platform/tests/test_realm_policy.py` (three rows after `accountant_tc`), `dxos` (`DEMO_USERS_LN`, three `demo_spec` rows after `platform_admin)`, the name-check line), `Makefile` (`demo-seed-lychee` with its own `.PHONY` line; `demo-up` calls it before `$(MAKE) demo-seed-shrimp`), `.github/workflows/ci.yml` (job `sector-acceptance` just before the end), `README.md` (table row above `hello`), `docs/miniapps.md` (bullet after `hub-mobile`), `docs/dev-setup.md` (LN accounts), `CHANGELOG.md`, version files.

**Interfaces:**
- **Cooperative:** `LN` / `htx_ln`, "HTX Vải thiều Lục Ngạn", address "Xã Phượng Sơn, Huyện Lục Ngạn, Tỉnh Bắc Giang", phone `0900500000`, `crop_types {Vải thiều Thanh Hà}`, `enabled_packs {}`; households `hh_ln_1` (linked to `farmer_ln`), `hh_ln_2`, `hh_ln_3` (`insert … on conflict do nothing`, `updated_at = now()`).
- **Accounts:** `manager_ln`, `officer_ln`, `farmer_ln` (id `6f2c9a10-1b3d-4e5f-8a01-0000000000c1`), password `Test1234!`, attribute `htx_code LN`, like the `_st` users.
- **`seed-lychee.sh`:** same order as `seed-shrimp.sh` without MQTT: postgres and web running, load `ln-htx.sql`, `"$DXOS" demo accounts [--password "$DEMO_PASSWORD"] manager_ln officer_ln farmer_ln`, `"$DXOS" install miniapps/lychee-orchard --htx LN`, `seed-demo LN` inside the container (exec argv form, no `sh -c`), then the agent note.
- **`smoke-sectors.sh`:** sources `platform/tests/tokens.sh` and `lib-zalo.sh`, stops with 1 when `./dxos list` shows `lychee-orchard` or `rice-coop`. Sections:
  - `[households: every cooperative]`: `manager_st` `POST /api/farm/households` → 201; `officer_st` list contains it; `GET /api/households?q=` for ST → 403 `PACK_NOT_ENABLED`; `accountant_tc` `PUT` on a TC household → 403; `PUT` changing the phone of `farmer_tc`'s household → 409 `HOUSEHOLD_PHONE_LOCKED`; cleanup.
  - `[lychee-orchard acceptance]`: load sql; `install --htx LN`; enabled only for LN; container healthy by its own healthcheck; `seed-demo` prints the totals, rerun prints "nothing added"; no row of another HTX; app mode with `X-Dxos-Htx TC` → 403; B2 lot via the app (token `manager_ln`, through the gateway) → 409 containing "còn trong thời gian cách ly"; B1 lot with `harvested_on` 4 days back → 400; `farmer_ln` spray on a block of another household → 403; close the `US` batch without irradiation → refused; record irradiation then close → `audit.events` has `EXPORT_BATCH_CLOSED`, `core.outbox` has `app.lychee-orchard.export_batch.closed` for `LN`, `audit.verify_chain()` intact; `--purge` removes the schema and keeps the audit.
- **Job `sector-acceptance`:** `ubuntu-latest`, `timeout-minutes: 45`; same stack chain as `browser-store`; steps in this order: `bash platform/tests/smoke-sectors.sh`; seed ST (`platform/demo/seed-shrimp.sh`), seed LN (`platform/demo/seed-lychee.sh`); "Lychee Orchard Story Browser Test"; screenshots upload; container logs on failure. Task 7 adds the rice parts.
- **Story `lychee-orchard.spec.ts`** (`E2E_LYCHEE_ORCHARD=installed`): `manager_ln` logs in; sidebar has no "chè"; overview card of the app shows; block B2 shows "còn cách ly đến"; a lot for B2 is refused with the reason; a lot for B1 today is accepted; closing the `US` batch asks for irradiation; after recording it, closing works.
- **Static test `test_sector_demos.py`** (new; `test_smoke_scripts.py` untouched): script step order; `ln-htx.sql` matches code, name and farmer id with the realm and `dxos`; Makefile has the target and `demo-up` calls it before shrimp; the job has `timeout-minutes` and runs `smoke-sectors.sh`.

**Steps:**
- [ ] **Step 1: Failing tests:** `test_sector_demos.py` (LN part), `test_realm_policy.py` rows, `bash -n` on both scripts. Run `python -m pytest platform/tests/test_sector_demos.py platform/tests/test_realm_policy.py`. Expected: missing files.
- [ ] **Step 2: Implement** files and edits at the insertion points of spec §4.7 (one line apart from #173's insertions; do not edit `browser-store` or `apps-smoke`).
- [ ] **Step 3: Pass.** Re-run Step 1; `actionlint`; `bash -n platform/tests/smoke-sectors.sh`; `python -m pytest platform/tests -q`; `cd apps/web && npx tsc --noEmit` for the spec file.
- [ ] **Step 4: Docs.** README table row, `docs/miniapps.md`, `docs/dev-setup.md`, CHANGELOG, timeline. Commit `feat(demo): lychee cooperative LN, sector-acceptance job`.
- [ ] **Step 5: Release 1.41.0.**
  - Bump where 1.37.0 touched, then `bash scripts/sdk-sync.sh`.
  - CHANGELOG 1.41.0 `### Upgrade notes`: `./dxos install miniapps/lychee-orchard --htx <CODE>` per cooperative; demo accounts via `./dxos demo accounts manager_ln officer_ln farmer_ln`.
  - README upgrade and rollback ("`./dxos remove lychee-orchard` giữ schema; `--purge` xoá schema riêng; kiểm toán và `core.outbox` không bị xoá").
  - Commit `chore(release): 1.41.0`.

**What only CI can confirm:** everything in `sector-acceptance` (stack, APISIX routes for the actor and check paths, outbox row, audit chain, the story).

### Task 6a: `rice-coop` part 1: migration, `Store`, pure rules, tests

**Files:**
- Create under `miniapps/rice-coop/`: `go.mod` (`module github.com/opentea/dx-os/miniapps/rice-coop`, `go 1.27`, `pgx/v5 v5.13.0`), `go.sum`, `Dockerfile` (as Task 4a), `.gitignore`, `migrations/001_init.sql` (DDL of spec §4.5), `rules.go`, `store.go`, `rules_test.go`, `store_test.go`, `store_pg_test.go`, `fakes_test.go`.
- Modify: `.github/workflows/ci.yml` (cache line `miniapps/rice-coop/go.sum` after `platform/outbox/go.sum`; unit line after the lychee line), `DEPENDENCIES.md`, `docs/rules-and-limits.md`.

**Interfaces (Go, package `main`; dates are `YYYY-MM-DD` strings; `addDays`, `vnDay`, `inWindow`, `TxHook` as in Task 4a, copied, not shared):**
- **Types:** `Plot{Code, Name, HouseholdID, HouseholdUserID string; AreaM2 int; AWDEnrolled bool; Rotation, ShrimpPondCode string; Active bool}`; `Season{Code, Name, SowFrom, SowTo, Status string}`; `Planting{SeasonCode, PlotCode, Variety string; DurationDays int; SowedOn, ShrimpSeasonCode string}`; `Stage{SeasonCode, PlotCode, Stage, PlannedOn, DoneOn string}`; `InputLog{ID, SeasonCode, PlotCode, AppliedOn, Kind, Product, Unit string; Amount float64; RecordedBySub, RecordedByName string}`; `WaterReading{ID, PlotCode, MeasuredOn string; LevelCm int; PhotoKey, Source, RecordedBySub, RecordedByName, ApprovedBySub string}`; `RiceLot{Code, SeasonCode, PlotCode, HarvestedOn string; WeightKg int; MoisturePct *float64; RecordedBySub, RecordedByName string}`.
- **`rules.go`:**
  - consts `measureBackDays = 3`, `inputBackDays = 7`, `harvestBackDays = 7`; `StageDate{Stage, PlannedOn string}`.
  - `stageDates(sowedOn string, durationDays int) []StageDate`:
    ```
    S, N := sowedOn, durationDays          // 80 ≤ N ≤ 150, so each date is strictly after the previous
    SOWING S · TILLERING S+20 · PANICLE S+N−50 · FLOWERING S+N−30 · RIPENING S+N−15 · HARVEST S+N
    ```
  - `dueStages(stages []Stage, today string, withinDays int) []Stage` (not done, `planned_on` in [today, today + withinDays]); `awdVerdict(p Plot, hasReadingOn bool) (ok bool, reasonVI string)`; `rotationValid(rotation, pond string) bool`; `lotCode(plot, day string, n int) string`; `harvestEvent(l RiceLot, householdID string) (topic, subject string, payload map[string]any)` with topic `harvest_lot.recorded`, subject `harvest_lot:<code>`, payload `{lot_code, season_code, plot_code, household_id, weight_kg}`.
- **`Store`:**
  - `Plots`, `Plot`, `SavePlot`, `DeactivatePlot`; `Seasons`, `Season(ctx, htx, code) (Season, []Planting, []Stage, bool, error)`, `SaveSeason` (window editable only while the season has no planting), `CloseSeason`.
  - `AddPlanting(ctx, htx string, p Planting, createdBySub, createdByName string) error` creates the planting and its six `stages` in one transaction; a `CLOSED` season → `*SeasonClosedError`; sowing outside the season window is stored and returned as a warning flag, not an error.
  - `SaveStage(ctx, htx, season, plot, stage string, plannedOn, doneOn *string) error`.
  - `AddInput(ctx, htx string, in InputInput, today string) (InputLog, error)`; `Inputs(ctx, htx, plot string, limit int)`.
  - `AddReading(ctx, htx string, in ReadingInput, today string, hook TxHook) (WaterReading, error)` → `*DuplicateReadingError{Plot, Day}`; `Readings(ctx, htx, plot string, days int)`; `Reading(ctx, htx, id) (WaterReading, bool, error)`; `PlotAWD(ctx, htx, plot, day string) (PlotVerdict, error)` with `PlotVerdict{Known, Active, AWD, HasReading bool}`.
  - `AddLot(ctx, htx string, in LotInput, today string, hook TxHook) (RiceLot, error)` (marks the planting's `HARVEST` stage done in the same transaction; `CLOSED` season → `*SeasonClosedError`); `Lots(ctx, htx string, limit int)`.
  - Typed errors: `*WindowError{Field, Min, Max string}`, `*DuplicateReadingError`, `*SeasonClosedError`, `*RuleError{MessageVI string}`, `*CoreNotAccepted`.
- **Migration notes:** exactly the tables and CHECKs of spec §4.5 (`plots`, `seasons`, `plantings`, `stages`, `input_logs`, `water_readings`, `harvest_lots`); `UNIQUE (htx_code, plot_code, measured_on)` on readings.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `rules_test.go`: `stageDates("2026-12-01", 95)` = `+0, +20, +45, +65, +80, +95` days; N = 80 and N = 150 strictly increasing; `dueStages` includes a stage due in 2 days, drops a done one; window edges (3 and 7 days) and the Vietnam-day cases of Review Focus 3 (`2026-12-01T17:30:00Z` is `2026-12-02`); `rotationValid("RICE_ONLY", "A1")` false; `harvestEvent` JSON under 4096 B and no name or money.
  - `store_test.go`: SQL text has `htx_code = $1` everywhere; the migration has the rotation CHECK and the reading `UNIQUE`; every table has `htx_code text NOT NULL`.
  - `store_pg_test.go` (skips without `RICE_TEST_DB_URL`): second reading same day → `*DuplicateReadingError`; `AddPlanting` makes six stages; a `CLOSED` season refuses a planting, an input and a lot, but accepts a reading; `AddLot` marks `HARVEST` done; the rotation CHECK refuses `RICE_ONLY` with a pond.
  - Run `cd miniapps/rice-coop && go vet ./... && go test ./...`. Expected: build errors.
- [ ] **Step 2: Implement** `rules.go`, `store.go`, migration, `fakes_test.go` (in-memory `Store` with the same behaviours, used by 6b and 6c).
- [ ] **Step 3: Pass.** Re-run; the PG test once locally against a throwaway Postgres (unique container name, `127.0.0.1`, `docker rm -f -v`).
- [ ] **Step 4: Docs.** `docs/rules-and-limits.md`, `DEPENDENCIES.md`, CHANGELOG, timeline. Commit `feat(rice-coop): schema, store and season rules`.

**What only CI can confirm:** unit line and `go.sum` cache in `platform-units`. The PG test is not run in CI.

### Task 6b: `rice-coop` part 2: server, pages, AWD photo, audit and events — frontend (Go templates)

**Frontend:** the HTML templates are UI (same rules as Task 4b).

**Files (under `miniapps/rice-coop/`):** Create `main.go`, `server.go`, `core.go`, `format.go`, `plots.go`, `seasons.go`, `inputs.go`, `water.go`, `lots.go`, `templates/{layout,plots,seasons,season,inputs,water,lots,message}.html`, `app.yaml`, `README.md`, tests `server_test.go`, `core_test.go`, `plots_test.go`, `seasons_test.go`, `inputs_test.go`, `water_test.go`, `lots_test.go`. Modify `docs/miniapps.md`, `CHANGELOG.md`.

**Interfaces:**
- **Helpers and `Core`:** as Task 4b, plus `UploadFile(ctx, who, filename, contentType string, content []byte) (key string, err error)`, `FileStatus(ctx, who, key) (string, error)` (`pending|clean|quarantined`), `FileContent(ctx, who, key) ([]byte, string, error)` (409 `FILE_NOT_CLEAN`), copied from `shrimp-farm`. Schema `app_rice_coop`.
- **Routes (roles of spec §4.5):**
  - `GET /plots`, `POST /plots` (`code,name,household_id,area_m2,awd_enrolled,rotation,shrimp_pond_code`), `POST /plots/{code}/deactivate`.
  - `GET /seasons`, `POST /seasons` (`code,name,sow_from,sow_to`), `GET /seasons/{code}`, `POST /seasons/{code}/plantings` (`plot_code,variety,duration_days,sowed_on,shrimp_season_code`), `POST /seasons/{code}/stages` (`plot_code,stage,planned_on,done_on`), `POST /seasons/{code}/close`.
  - `GET /inputs`, `POST /inputs` (`season_code,plot_code,applied_on,kind,product,amount,unit`).
  - `GET /water`, `POST /water` (multipart: `plot_code,measured_on,level_cm`, optional file `photo`), `GET /water/{id}/photo`.
  - `GET /lots`, `POST /lots` (`season_code,plot_code,harvested_on,weight_kg,moisture_pct`).
- **Write scope:** the `canWrite(c Claims, p Plot)` rule of Task 4b for inputs and readings (plots written by officer/manager only).
- **Photo flow:** the handler checks size ≤ 10 MB and the magic bytes (JPEG, PNG, WebP) before `Core.UploadFile`; the key goes into `photo_key`; `GET /water/{id}/photo` shows "Đang quét" when pending and "Bị cách ly" when quarantined, else streams `FileContent` (as `shrimp-farm` `incidentPhoto`). A reading is stored even when the photo is not clean yet.
- **Hooks:** `AWD_RECORDED` (subject `plot:<code>`, details plot, day, level, photo key) on every reading; `RICE_LOT_RECORDED` + `EmitEvent(harvest_lot.recorded)` on every lot. Hook failure → 502 "Lõi chưa nhận được, chưa ghi; thử lại", nothing stored.
- **Pages:** a rotation plot shows "Luân canh với ao {mã}" linking `/apps/shrimp-farm/ponds/{mã}`; the plugin reads no shrimp table.

**Steps:**
- [ ] **Step 1: Failing tests (fakes).**
  - Gateway key and role cases; `POST /seasons/{code}/plantings` creates six stages with the dates of Task 6a and flags a sowing outside the window without refusing it.
  - `POST /water`: second reading same day → 409 with the G5 text; `measured_on` four days back → 400; `farmer` on another household's plot → 403, on their own → 303; `level_cm` 51 → 400; photo of 11 MB → 400; a text file renamed `.jpg` → 400 (magic bytes); a pending photo shows "Đang quét" and no download; quarantined shows "Bị cách ly"; one `AWD_RECORDED` audit per reading.
  - `POST /lots`: `RICE_LOT_RECORDED` + one `harvest_lot.recorded` event with the payload of spec §4.5; `CLOSED` season → 409; hook failure → 502 and no row.
  - `POST /inputs` on a closed season → 409; date window 400.
  - Percent-encoded Vietnamese name through Requested-By (as Task 4b).
  - Run `go vet ./... && go test ./...`. Expected: failures.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Pass.** Re-run; `dxos validate miniapps/rice-coop`; local image build and `/healthz` check (unique container name, removed).
- [ ] **Step 4: Docs.** Plugin README (routes, windows, AWD evidence meaning and its limit: readings cannot be edited or deleted in 0.1.0; the stage coefficients are a default, not verified), `docs/miniapps.md`, CHANGELOG, timeline. Commit `feat(rice-coop): pages, AWD evidence with photo, audit and events`.

**What only CI can confirm:** unit job and `dxos validate miniapps/*`.

### Task 6c: `rice-coop` part 3: agent actions, worker, checks, dashboard, `seed-demo`

**Files (under `miniapps/rice-coop/`):** Create `agent.go`, `dashboard.go`, `seed.go`, `agent_test.go`, `dashboard_test.go`, `seed_test.go`. Modify `app.yaml`, `main.go` (`seed-demo <HTX>`), `server.go`, `store.go` (`Overview`, `DueStages`, `Seed`), `fakes_test.go`, `README.md`, `docs/miniapps.md`, `CHANGELOG.md`.

**Interfaces:**
- **Manifest additions:** `agent.checks_path: /agent/checks`; `agent.workers: [{name: season-watch, path: /agent/season-watch, every_minutes: 1440}]`; `dashboards: [{id: overview, title_vi: "Tổng quan đồng lúa", path: /dashboards/overview, roles: [manager, officer]}]`; actions as spec §4.5: `record_water_level` (`risk: low`, `money: false`, no `food_safety`, `approver_roles [officer, manager]`, `origins [user]`, `starters [farmer, officer, manager]`, `editable [level_cm]`, `photo optional`, payload `plot_code` string 1–40, `level_cm` integer −50..50, `guardrails.bounds.level_cm` min −40 max 30, `guardrails.checks [plot_awd]`, `intake` hints) and `notify_stage_due` (`risk: low`, `money: false`, payload `plot_code` and `stage` enum `[TILLERING, PANICLE, FLOWERING, RIPENING, HARVEST]`).
- **Routes:**
  - `GET /dashboards/overview` → `{"cards":[…]}`: plots; AWD plots with a reading in 7 days over AWD plots; stages due in 7 days; kg harvested in the open season.
  - `GET /agent/season-watch` (agent) → suggestions `notify_stage_due` for undone stages with `planned_on` within 2 days, ≤ 10, `labels {planned_on}`.
  - `GET /agent/checks/plot_awd?plot_code=&level_cm=` (check route; all four roles accepted) → `{ok, reason_vi}`: plot exists, active, AWD-enrolled, no reading on the Vietnam day of `Requested-At` (else today).
  - `POST /agent/actions/record-water-level` (actor): Requested-By required (400), day = Vietnam day of `Requested-At` (outside [today − 3, today] → 409 `{message_vi}`), a `farmer` sender must own the plot (409), re-runs `plot_awd`, stores `source='message'`, `approved_by_sub` = acting sub; the photo of the proposal is not carried (contract limit).
  - `POST /agent/actions/notify-stage-due` (actor): `Core.Notify` to officer, manager and `household_user_id`.
- **Seed:** `Seed(ctx, htx, today)` inserts only when the cooperative has no plot. Data of spec §4.6: plots R1, R2 (AWD, households 1, 2), R3, R4 (`RICE_SHRIMP`, ponds `A1`, `A2`, household 3); season `HT26` closed with a planting for R1 sown `today − 195` (ST25, 95 days, all stages done) and one lot of 5400 kg at `today − 100`; season `DX2627` open with plantings R1 `today − 12`, R2 `today − 19` (tillering tomorrow), R3 `today − 5` (`shrimp_season_code DX-2026`), ST25, 95 days; AWD readings for R1 and R2 on `today − 10 … today − 1` with values `5, 3, 0, −4, −8, −12, −15, 5, 3, 0`, no photo; four input lines. First run prints `seed-demo MX: plots=4 plantings=4 readings=20 lots=1`; a rerun prints `seed-demo MX: nothing added`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - Manifest: `record_water_level` and `notify_stage_due` are `risk: low` without `food_safety`; `dxos validate miniapps/rice-coop` run in the step.
  - Check: R1 with no reading today → `ok:true`; R1 after a reading today → `ok:false`; a non-AWD plot → `ok:false`; `Requested-At = 2026-12-01T17:30:00Z` evaluates on `2026-12-02`.
  - Action: missing Requested-By → 400; farmer on another household's plot → 409; duplicate day → 409 `{message_vi}`; success stores `source='message'`, one `AWD_RECORDED`; hook failure → 502, no row.
  - `season-watch`: R2's tillering tomorrow is suggested, done stages and stages 3 days out are not; ≤ 10.
  - `notify-stage-due` audience; dashboard cards.
  - `seed_test.go` (Review Focus 5): counts as above; rerun same day and run with `today + 3` add nothing; seeded data satisfies the CHECKs; readings stop at `today − 1` so a reading for today is accepted.
  - Run `go vet ./... && go test ./...`. Expected: failures.
- [ ] **Step 2: Implement** (the action reuses `AddReading`, so the unique key is the single authority).
- [ ] **Step 3: Pass.** Re-run, `dxos validate`, image build.
- [ ] **Step 4: Docs.** README, `docs/miniapps.md`, CHANGELOG, timeline. Commit `feat(rice-coop): agent actions, season-watch, checks, dashboard and seed`.

**What only CI can confirm:** the APISIX actor and check routes (Task 7's job installs the plugin).

### Task 7: Demo `MX`, rice smoke and story, four-sector check

**Frontend note:** `rice-coop.spec.ts` is a Playwright story; no UI code changes.

**Files:**
- Create: `platform/demo/mx-htx.sql`, `platform/demo/seed-rice.sh`, `apps/web/tests/e2e/story/rice-coop.spec.ts`.
- Modify: `docker/keycloak/realm-agrimarket.json` (`manager_mx`, `officer_mx`, `farmer_mx` after `accountant_tc`, before `platform_admin`), `platform/tests/test_realm_policy.py`, `dxos` (`DEMO_USERS_MX` on the line with `DEMO_USERS_LN`, three `demo_spec` rows, name check), `Makefile` (`demo-seed-rice`, own `.PHONY` line; `demo-up` calls it before shrimp), `platform/tests/smoke-sectors.sh` (rice section and the final check), `platform/tests/test_sector_demos.py` (MX part), `.github/workflows/ci.yml` (job `sector-acceptance` gains seed MX, rice story, final check), `README.md`, `docs/miniapps.md`, `docs/dev-setup.md`, `CHANGELOG.md`.

**Interfaces:**
- **Cooperative:** `MX` / `htx_mx`, "HTX Lúa Tôm Mỹ Xuyên", "Xã Tham Đôn, Huyện Mỹ Xuyên, Tỉnh Sóc Trăng", phone `0900600000`, `crop_types {Lúa ST25}`, `enabled_packs {}`; households `hh_mx_1` (linked to `farmer_mx`), `hh_mx_2`, `hh_mx_3`; accounts `manager_mx`, `officer_mx`, `farmer_mx` (id `…0000000000d1`).
- **`seed-rice.sh`:** same shape as `seed-lychee.sh` for `mx-htx.sql`, `rice-coop`, `MX`.
- **Section `[rice-coop acceptance]`:** as the lychee section for install, health, seed totals and rerun, isolation, purge; plus a second AWD reading for the same plot and day → 409; `farmer_mx` reading for another household's plot → 403; a new lot → `RICE_LOT_RECORDED` in `audit.events` and `app.rice-coop.harvest_lot.recorded` in `core.outbox` for `MX`.
- **Story `rice-coop.spec.ts`** (`E2E_RICE_COOP=installed`): `manager_mx` logs in; sidebar has no "chè"; R3 shows "Luân canh với ao A1"; the `DX2627` schedule of R2 shows the tillering stage tomorrow; an AWD reading for R1 today is accepted and a second one is refused.
- **Final check (last step before screenshots in `sector-acceptance`, after all three seeds and both stories):** a bash step querying `platform.app_enablements` through `docker compose … exec -T postgres psql` and asserting `shrimp-farm → ST`, `lychee-orchard → LN`, `rice-coop → MX`, each app enabled for exactly one cooperative, and that `TC` and `LB` still have `tea-core` in `core.htx_profiles.enabled_packs`.

**Steps:**
- [ ] **Step 1: Failing tests:** `test_sector_demos.py` MX rows (order of steps, `mx-htx.sql` matches code, name and farmer id with realm and `dxos`; Makefile; job contains the final check), `test_realm_policy.py` rows, `bash -n` on both scripts. Run `python -m pytest platform/tests/test_sector_demos.py platform/tests/test_realm_policy.py`. Expected: failures.
- [ ] **Step 2: Implement.** Insertion points of spec §4.7; `demo-up` prints both demo seeds before shrimp.
- [ ] **Step 3: Pass.** Re-run Step 1, `actionlint`, `python -m pytest platform/tests -q`, `npx tsc --noEmit`.
- [ ] **Step 4: Docs.** README row, `docs/miniapps.md`, `docs/dev-setup.md` (nine accounts `_st`, `_ln`, `_mx`), CHANGELOG, timeline. Commit `feat(demo): rice cooperative MX and the four-sector check`.

**What only CI can confirm:** the rice section, story and final check in `sector-acceptance`.

### Task 8: Acceptance, measurement, roadmap and release 1.42.0

**Files:** `docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md` (status line and `## Ghi chú sau triển khai`), `docs/product-roadmap-v2.md` (Epic 4.1 wording, Phase 4 status), `.github/workflows/ci.yml` (`timeout-minutes` of `sector-acceptance` only), `docs/miniapps.md`, `docs/api-contract.md`, `docs/rules-and-limits.md`, version files, `README.md`, `CHANGELOG.md`.

- [ ] **Step 1: Acceptance map.** A table "mục → kiểm tra" for the 11 items of spec §7 (plus 5a) in the spec's notes; each item names an existing assertion from Tasks 1–7. An item with no assertion fails the task. Item 11 (no #173 file touched) is checked with `git diff --name-only origin/main...HEAD` against the list in G9.
- [ ] **Step 2: Measure.** Read the first green `sector-acceptance` run: replace the estimate table of spec §4.6 with measured minutes and set `timeout-minutes` to measured × 1.5, rounded to 5. If the total is over 35 minutes, split into `sector-acceptance-smoke` and `sector-acceptance-browser` before release.
- [ ] **Step 3: Rebase rehearsal.** `git fetch origin && git merge-tree --write-tree origin/main <phase4 head>` and the same against the head of PR #173 (`gh pr view 173 --json headRefOid`); record every conflict in the notes. The only expected conflict is the `dxos` name-check line.
- [ ] **Step 4: Roadmap and docs.** Change Epic 4.1 to "phát sự kiện mà `coop-finance` và `coop-ledger` có thể nhận; nối vào sổ là bước sau", mark Epic 4.1 and 4.2 done, write the upgrade path 1.38.x → 1.42.0 and what is not verified (the PHI lock under real concurrency in CI; the agronomic stage coefficients; irradiation dose limits).
- [ ] **Step 5: `make demo-up` on a clean stack** by the owner's controller (not on the owner's stack; one heavy run at a time): nine accounts log in. Record the result in the notes.
- [ ] **Step 6: Release 1.42.0.** Bump where 1.37.0 touched and `bash scripts/sdk-sync.sh`; CHANGELOG `### Upgrade notes` (install commands for both plugins, no migration); README blocks (rollback to 1.41.x needs no script, plugins removable); post-release checklist of Task 3 run after the tag; timeline; whole-branch review. Commit `chore(release): 1.42.0`.

**What only CI can confirm:** all stack jobs green on the release commit, including `sector-acceptance` and `sdk-quickstart`.

---

## Self-review (writing-plans method)

- **Spec coverage:**
  - §4.1 → Task 1; §4.2 → Tasks 2 (package, init, reuse), 3 (dev, CI job); §4.3 → Tasks 4a/4b/6a/6b (shared shape); §4.4 → 4a (DDL, rules, store), 4b (pages, audit, events), 4c (actions, worker, checks, seed); §4.5 → 6a/6b/6c; §4.6 → Tasks 5 and 7; §4.7 → G9 and the insertion points in Tasks 5 and 7; §5 → release steps and README blocks; §6 → each task's tests, the final check in Task 7; §7 → Task 8 map; §8 → task order (1; 2; 3; 4a–c; 5; 6a–c; 7; 8) and the post-release checklist in Task 3; §9 decisions 22–30 → G4/G5 and the owning tasks.
  - Spec details placed deliberately: phone lock (Task 1), Telegram `household.add` (Task 1), `sdk_data` fallback rule (Task 2), process-group kill and `Sec-Fetch-Site` (Task 3), farmer write scope (4b, 6b), lock on three paths (4a), void recompute (4a), batch lot removal (4a, 4b), AWD immutability and stage coefficients disclosed (6b README, Task 8 notes).
- **Step scan:** every step names a file, a value or a command. Bodies appear only for the PHI gate (`phiClearOn`) and the stage dates (`stageDates`).
- **Type consistency:** `TxHook`, `Core.EmitEvent`, `Claims.RequestedBy`, `WindowError`, `Store.RecordLot/RecordSpray/VoidSpray`, `AddReading`, `AddLot` are defined in 4a/6a and used unchanged in 4b/4c/6b/6c; audit ops and event topics are listed once in 4b and 6b and asserted in Tasks 5 and 7; the `sdk.py` entry points of Task 2 are the ones Task 3 extends; demo accounts and ids match G4 in Tasks 5 and 7.
- **Review Focus:** 1 → 4a; 2 → 2 and 3; 3 → 4a, 6a (and 4c, 6c checks); 4 → 1; 5 → 4c and 6c.
- **Proportion:** interfaces and pinned values only; no function bodies besides the two algorithms.
