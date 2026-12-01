<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Giai đoạn 4 (v2): Nhân rộng đa ngành và SDK cộng đồng — thiết kế

- **Trạng thái:** Đã triển khai trong 1.39.0 đến 1.42.0 (2026-12-01); xem "Ghi chú sau triển khai" ở cuối. Bản nháp đã qua một lần rà soát độc lập (2026-12-01) và đã sửa theo kết luận của người điều phối. Chủ dự án đã giao quyền duyệt; các điểm tự quyết và các điểm cần báo chủ dự án ở §9 chờ ông xem lại sau.
- **Nguồn:** `docs/product-roadmap-v2.md` (PHASE 4, ma trận rủi ro), ADR 0006 (quyết định 1, 5, 6), spec `docs/specs/2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md` (Epic 4.0), spec Giai đoạn 3 `docs/specs/2026-12-01-v2-phase3-agentic-workshop-design.md`, khảo sát `scratchpad/phase4-facts.md`.
- **Nền:** `origin/main` = `69a103f1` (gồm Giai đoạn 3 việc 7, PR #179), lõi `1.37.0` (`apps/web/package.json`). Giai đoạn 4 bắt đầu sau khi bản 1.38.0 (nghiệm thu Giai đoạn 3) phát hành. Đường dẫn `file:line` dưới đây tính trên `69a103f1`.

## 1. Mục đích

Một lõi, nhiều ngành. Sau giai đoạn này lõi chạy song song bốn ngành, mỗi ngành ở HTX mẫu riêng: chè (`TC`, `LB`), tôm (`ST`), vải thiều xuất khẩu (`LN`, mới) và lúa gạo (`MX`, mới). Hai ngành mới là plugin Go chính thức, không sửa lõi ngoài một chỗ: trang Nông hộ thành trang dùng chung cho mọi HTX, vì plugin ngành nào cũng gắn khối vườn, ao, ruộng vào hộ.

Cùng lúc, người ngoài repo viết được plugin: `pip install` một gói, `dxos init` ra khung chạy được, `dxos dev` chạy thử không cần Docker hay cả stack, `dxos validate` và `dxos reuse` kiểm trước khi gửi PR. CI đo đường `init → validate → dev → health` của từng mẫu, kèm `docker build` và chạy thử container của mẫu, dưới 5 phút kể từ khi đã cài `dxos-cli`.

## 2. Mục tiêu, ràng buộc, ngoài phạm vi

**Mục tiêu (theo epic):**
- **Nền (điều kiện của 4.1):** trang Nông hộ là trang lõi cho mọi HTX; trường riêng của chè (thửa, diện tích) vẫn chỉ hiện ở HTX có `tea-core`.
- **4.1 Plugin chính thức:**
  - `lychee-orchard` 0.1.0: khối vườn theo hộ, nhật ký phun có ngày cách ly (PHI) và khoá thu hoạch, lô thu hoạch có trường GlobalGAP, lô xuất khẩu có hồ sơ chiếu xạ;
  - `rice-coop` 0.1.0: thửa ruộng, lịch thời vụ theo giai đoạn, nhật ký vật tư, ghi mực nước AWD làm bằng chứng cho tín chỉ carbon (chỉ ghi), cờ luân canh lúa–tôm tham chiếu ao của `shrimp-farm`, lô thu hoạch.
  - Mỗi plugin có HTX mẫu, tài khoản realm, script seed, mục smoke, kịch bản trình duyệt.
- **4.2 `dxos-sdk`:** gói pip `dxos-cli` với `dxos init|validate|reuse|dev`; job CI đo `init → validate → dev → health` cho từng mẫu, rồi `docker build` và chạy container của mẫu.
- **DoD:** ≥ 4 ngành chạy độc lập trên cùng một lõi; từ một `dxos-cli` đã cài, `init → validate → dev → health` của một khung plugin mất dưới 5 phút (CI đo). "Khung chạy" nghĩa là chạy dưới `dxos dev` (không có dịch vụ lõi) và build được thành image; cài lên stack nằm ngoài phạm vi (§2).

**Ràng buộc:**
- Bất biến ADR 0006: hành động thả lô thu hoạch hoặc báo hết cách ly khai `food_safety: true`, `risk` ≠ `low`, nên luôn cần người duyệt, không vào lô, không tự chạy.
- Không thêm dịch vụ lõi, không thêm container lõi. Mỗi plugin mới là một container Go `FROM scratch` (giới hạn 256 MB, 0,5 CPU, `platform/cli/dxos_cli/compose.py:53-54`). Tổng RAM ≤ 8 GB.
- Mỗi plugin giữ schema riêng (`app_lychee_orchard`, `app_rice_coop`), không đọc bảng của plugin khác (spec Epic 4.0, `:56`). Liên kết lúa–tôm chỉ là mã tham chiếu.
- Không đổi hợp đồng plugin đã phát hành: không khoá manifest mới, không đổi schema manifest.
- Không sửa PR #173 (dragon-fruit). Thay đổi của giai đoạn này tránh làm việc rebase của PR đó khó hơn mức cần (§4.7); mọi bước CI mới của hai plugin ngành nằm trong một job mới `sector-acceptance`, không đụng `apps-smoke` hay `browser-store`.
- Mã định danh tiếng Anh; chữ hiện cho người dùng tiếng Việt.

**Ngoài phạm vi:**
- Duyệt tiền và vai `accountant` làm người duyệt (chuyển từ Giai đoạn 3): không plugin nào của giai đoạn này có hành động `money: true`. Làm cùng hành động `money` đầu tiên, nhiều khả năng của `coop-finance` (Epic 4.0, do thành viên khác phụ trách), bằng spec riêng (§9.3 quyết định 9).
- Xác minh Zalo (nhận tin, tin tư vấn) vẫn đóng như ghi chú sau phát hành 1.37.0.
- Mô hình bệnh mới (vải, lúa); giao dịch tín chỉ carbon và mọi phép tính carbon.
- Nối tự động sự kiện plugin sang `coop-finance` và `coop-ledger` (plugin không tự đăng ký nhận được; `dxos-outbox` chỉ giao tới `n8n`/`web`, `platform/cli/dxos_cli/outbox.py:20`). Plugin mới chỉ **phát** sự kiện đúng khuôn để hai plugin đó nhận được sau. Lời của roadmap Epic 4.1 ("cắm chung vào `coop-finance` và `coop-ledger`") vì vậy đổi thành "phát sự kiện mà `coop-finance` và `coop-ledger` có thể nhận; việc nối vào là bước sau" (§9.4, mục báo chủ dự án).
- Trang truy xuất công khai và mã QR cho lô vải/lúa; khoá cách ly cho lúa; cảm biến mực nước (telemetry) cho AWD; tách plugin `export-compliance` dùng chung với dragon-fruit.
- Đăng gói lên PyPI.
- Cài một mẫu đã sinh bằng `dxos init` lên stack (`./dxos install`); CI chỉ build image và chạy container của mẫu.

## 3. Hiện trạng (khảo sát `scratchpad/phase4-facts.md`, đã đối chiếu `origin/main`)

**Ngành và gói:**
- Manifest không có trường ngành; dấu duy nhất là `pack` (`platform/apps/manifest.schema.json:246`). Lõi chỉ biết `PACK_IDS = ['tea-core']` (`apps/web/src/domain/packs/packs.ts:5`).
- HTX mẫu: `TC`, `LB` có `tea-core`, `ST` không gói (`apps/web/prisma/demo-cooperatives.ts:18-46`). `shrimp-farm`, `coop-finance`, `coop-ledger` không khai `pack`, bật theo HTX bằng `./dxos install <dir> --htx CODE`.
- Trên main có 2 ngành (chè, tôm). PR #173 (dragon-fruit, HTX `BT`) đang mở, xung đột với main.

**Nông hộ:**
- Bảng `core.households` (Prisma `Household`, `apps/web/prisma/schema.prisma:150-175`), `phone` duy nhất toàn hệ thống (`:153`). Thửa là `app_tea.parcels`, nối qua quan hệ Hasura `parcels` (`platform/hasura/metadata/databases/default/tables/core_households.yaml`). Vai `accountant` đọc `id, name, keycloak_user_id` (cho `coop-finance`, `coop-ledger`).
- Hộ chỉ được tạo phụ khi mời một thành viên vai `farmer` (`apps/web/src/application/auth/invite-member.use-case.ts:36,60`) hoặc khi nông dân tự đăng ký (`register-farmer.use-case.ts:39-43`). Hộ mồ côi cùng số điện thoại được nối vào tài khoản (`findOrphanedByPhone`).
- Trang danh sách và tạo hộ chỉ có ở `/officer/households` (`apps/web/src/app/officer/households/page.tsx`, `_components/HouseholdManager.tsx`), chỉ vai `officer` (`page.tsx:11`), thuộc gói chè:
  - `TEA_PAGES.officer` có `households` (`apps/web/src/domain/packs/pack-paths.ts:15`), `TEA_PAGES.manager` có `households` cho trang `/manager/households/[id]` (đồng ý nhận Zalo, `:13`);
  - mục menu `['Nông hộ', 'households', …, TEA]` của officer (`apps/web/src/lib/navigation/role-menus.ts:53`); manager không có mục nông hộ;
  - API `GET/POST /api/farm/households` và `GET/PUT /api/farm/households/[id]` nằm dưới thư mục `farm` của `TEA_API` (`pack-paths.ts:22`), nên HTX không có `tea-core` nhận `403 PACK_NOT_ENABLED` (`apps/web/src/lib/api/tenant.ts:39`).
- `POST /api/farm/households` chỉ nhận `officer` (`apps/web/src/app/api/farm/households/route.ts:27`). `PUT …/[id]` không giới hạn vai ngoài luật nông dân chỉ sửa hộ mình (`[id]/route.ts:34-55`).
- `packForPath` chỉ xét đoạn thứ hai của đường dẫn (`pack-paths.ts:28-32`), nên `/officer/households/9/soil-health` là đường chè (`apps/web/src/__tests__/domain/pack-paths.test.ts:15`).
- Trang lõi `/manager/members` gọi `/api/farm/households` để thêm cột "Số thửa", "Diện tích" (`apps/web/src/app/manager/members/_components/member-list.tsx:68`); với `ST` lời gọi bị 403 nên cột hiện "—".
- Plugin đọc hộ qua Hasura bằng token người dùng và lưu `household_id` không khoá ngoại (`miniapps/shrimp-farm/migrations/002_canals_and_plans.sql`, `core.go:104-129`). HTX mẫu `ST` không có hộ (`apps/web/prisma/seed.ts:42`).

**Plugin Go mẫu (`shrimp-farm` 0.7.0):** Go 1.27, `FROM scratch`, `pgx/v5`; helper trong `server.go`: `fromGateway` (HMAC `X-Dxos-App-Gateway`, `:179`), `Claims` và `readClaims` (giải mã JWT không kiểm chữ ký; actor, agent, check, Requested-By, `:185-283`), `protected` theo `routeKind` (`:298-323`); `main.go` có `healthcheck`, `seed-demo <HTX>`; khoá Phase 3 (`origins`, `starters`, `food_safety`, `guardrails`, `intake`, `checks_path`, worker `on`) dùng ở `app.yaml:47-107`.

**Sự kiện plugin:** `POST /api/internal/apps/core/events` (dịch vụ `events`, lõi ≥ 1.32.0); payload ≤ 4096 byte, không tên người, số điện thoại, địa chỉ hay số tiền (`docs/miniapps.md:237-260`).

**SDK và CLI:**
- `./dxos` (bash) chạy mọi lệnh trong container `dxos-cli` (`dxos:25-30`), kể cả `validate` (`:855-858`).
- `PYTHONPATH=platform/cli python -m dxos_cli validate` chạy không Docker (CI `ci.yml:370-371`), nhưng đọc schema và phiên bản lõi từ gốc repo (`platform/cli/dxos_cli/manifest.py:40-41,54-55,75-76`), nên không chạy được ngoài repo. `__main__.py` nhập `psycopg` ở đầu tệp (`:9`).
- Không có `init`, mẫu, máy chủ dev hay giả lập gateway/SSO. Không có `pyproject.toml`; `platform/cli/requirements.txt` ghim `PyYAML==6.0.3`, `jsonschema==4.26.0`, `psycopg[binary]==3.3.6`.
- Mẫu có sẵn: `miniapps/hello` (Python stdlib), `miniapps/hello-node` (Node stdlib, kèm database, telemetry, workflow); Go chỉ có khối mã trong `docs/miniapps.md:712-774`.
- Gateway bỏ tiền tố `/apps/<id>`, đặt `X-Dxos-App-Gateway`, giữ `Authorization`, xoá các header Acting/Requested (`platform/cli/dxos_cli/gateway.py:60-66`). Trang app nạp `/dxos-app.css` của web (`apps/web/public/dxos-app.css`, 31,5 KB).
- REUSE chỉ kiểm trong CI (`ci.yml:274-283`); `REUSE.toml:7-11` có mục `path = "**"` (MIT, `precedence = "closest"`) nên tệp thiếu header vẫn qua. Kiểm SPDX duy nhất ngoài CI là cổng `gate_files` của xưởng app (`platform/builder/gates.py:275-298`). Trong `miniapps/`, chỉ ba `go.mod` thiếu header.
- §9 "Mười phút với `hello`" (`docs/miniapps.md:599-639`) cần cả stack Docker.

**CI:** unit Go của plugin ở bước "Mini-app Unit Tests" (`ci.yml:377-387`); smoke plugin trong `platform/tests/smoke-apps.sh` (danh sách từ chối `:18`, phần tôm `:954-1074`); kịch bản trình duyệt ở job `browser-store` (tôm `ci.yml:783-792`). Test kho Postgres của plugin Go bị bỏ qua trong CI (thiếu `*_TEST_DB_URL`).

## 4. Thiết kế

### 4.1 Trang Nông hộ dùng chung

**Đường dẫn lõi giữa gói chè.** `pack-paths.ts` thêm danh sách ngoại lệ, xét trước bảng chè:

| Đường dẫn | Sau thay đổi |
|---|---|
| `/manager/households`, `/officer/households` (đúng trang danh sách) | lõi |
| `/api/farm/households`, `/api/farm/households/<id>` | lõi |
| `/manager/households/<id>`, `/officer/households/<id>`, `/officer/households/<id>/soil-health` | vẫn chè |
| `/api/households…` (tìm hộ ở bàn cân, tài khoản ngân hàng, sổ, đồng ý Zalo), mọi `/api/farm/parcels…` | vẫn chè |

Cách làm: hằng `CORE_PATHS: readonly RegExp[] = [/^\/(manager|officer)\/households\/?$/, /^\/api\/farm\/households(\/[^/]+)?\/?$/]`; `packForPath` trả `null` khi một mẫu khớp. Bảng `TEA_PAGES`, `TEA_API` không đổi.

**Menu (`role-menus.ts`):**
- officer: hàng `Nông hộ` bỏ thẻ `TEA` (thành mục lõi).
- manager: thêm `['Nông hộ', 'households', 'Quản trị', 'Users']` ngay sau `Quản lý thành viên`.
- Kỳ vọng của `apps/web/src/__tests__/lib/navigation/role-menus.test.ts` đổi theo, vì hai mục này nay là mục lõi: `PINNED.manager` thêm `e('Nông hộ', '/manager/households', 'Quản trị', 'Users')` sau `Quản lý thành viên`; danh sách "manager keeps the core entries only" thêm `Nông hộ` sau `Quản lý thành viên`; danh sách "officer keeps the core entries only" thêm `Nông hộ` ngay sau `Tổng quan`. Các bài kiểm "no tea word" và "tea entries carry the tea pack mark" giữ nguyên và vẫn phải xanh (`Nông hộ`, `/…/households` không chứa từ chè).

**API:**
- `POST /api/farm/households`: nhận `officer` và `manager` (trước: chỉ `officer`). Kiểm hợp lệ, kho và lỗi trùng số điện thoại (409 qua `withErrorHandler`) giữ nguyên.
- `PUT /api/farm/households/[id]`: thêm kiểm vai `officer | manager | farmer`; `accountant` nhận 403. Lý do: route thành lõi nên mở cho mọi HTX; trước đây không giới hạn vai. Chưa có nơi gọi nào của kế toán (đã kiểm: chỉ `household-profile.tsx` của officer/manager và hành động chat `household.edit` của farmer/officer/manager).
- **Số điện thoại của hộ đã nối tài khoản không sửa được.** Hộ có `keycloak_user_id` khác rỗng mà `PUT` đổi `phone` → `ConflictError` 409 (`withErrorHandler` đã ánh xạ `ConflictError`, mã `HOUSEHOLD_PHONE_LOCKED`, câu "Hộ này đã nối tài khoản; số điện thoại là khoá nối nên không đổi được"). Kiểm đặt trong `UpdateHouseholdUseCase` nên hành động chat `household.edit` (trường `phone`) cũng bị chặn bằng cùng câu. Lý do: số điện thoại là khoá nối hộ với tài khoản (`findOrphanedByPhone`) và khoá cột "Số thửa" của `MemberList`. Biểu mẫu Sửa hiện ô số điện thoại bị vô hiệu kèm cùng câu giải thích khi hộ đã nối.
- **Telegram:** hành động `household.add` (`apps/web/src/application/telegram/chat/actions/household.ts:33`) đổi `roles` thành `['officer', 'manager']` và sửa chú thích, để khớp route; `household.edit` giữ nguyên vai. Test của hai hành động cập nhật.
- `GET` giữ nguyên. Hình dạng trả về không đổi (`parcel_count`, `total_area_ha` là 0 với HTX không có thửa chè), để các nơi gọi của chè (`ApproveList.tsx:125`, `step1-household.tsx:41,113`) không đổi.

**Trang:**
- Mới `apps/web/src/app/manager/households/page.tsx`: chỉ `manager`, dựng `HouseholdManager`.
- Hai trang (manager, officer) đọc gói của HTX như `farmer/bulletin/page.tsx:29-33` (`isTeaOrUnknown`) rồi truyền `tea` và `role` vào `HouseholdManager`.
- `HouseholdManager` nhận `{ tea: boolean; role: 'manager' | 'officer' }`:
  - `tea = true`: giữ nguyên ô số thửa, diện tích, thanh tỉ lệ; liên kết chi tiết tới `/${role}/households/<id>` (manager trước đây không có danh sách; trang chi tiết của manager là trang đồng ý Zalo có sẵn).
  - `tea = false`: không có ô thửa, diện tích, thanh tỉ lệ, liên kết chi tiết. Mô tả trang: "Hộ thành viên và liên hệ. Ứng dụng ngành gắn khối vườn, ao, ruộng vào hộ."
  - Mọi HTX: mỗi thẻ có nút **Sửa** mở biểu mẫu tại chỗ (tên chủ hộ, số điện thoại, địa chỉ), gửi `PUT /api/farm/households/<id>`; lỗi hiện bằng câu tiếng Việt của API.
- `MemberList` nhận `tea` từ `manager/members/page.tsx` (đọc gói như trên). `tea = false`: không gọi `/api/farm/households`, không có cột "Số thửa", "Diện tích" (cả bảng và CSV). `tea = true`: như cũ.

Không đổi Prisma, Hasura hay migration. Hộ tạo ở trang này chưa có tài khoản; mời thành viên `farmer` cùng số điện thoại sau đó sẽ nối hộ đó vào tài khoản (luồng có sẵn).

### 4.2 `dxos-sdk`: gói `dxos-cli`

**Đóng gói (quyết định §9.3 số 5):** một gói pip từ thư mục có sẵn `platform/cli`, không phải script rời.

| Khoá `platform/cli/pyproject.toml` (mới) | Giá trị |
|---|---|
| `project.name` | `dxos-cli` |
| `project.version` | động, từ `dxos_cli/sdk_data/core-version.txt` (`tool.setuptools.dynamic.version.file`) |
| `requires-python` | `>=3.11` |
| `dependencies` | `PyYAML>=6.0.3,<7`, `jsonschema>=4.26,<5` (khoảng tương thích, để không xung đột với môi trường của dev; `requirements.txt` cho image vẫn ghim chính xác và CI chạy test CLI với bản ghim đó) |
| `optional-dependencies.operator` | `psycopg[binary]>=3.3.6,<4` (chỉ các lệnh vận hành `python -m dxos_cli`) |
| `project.scripts` | `dxos = "dxos_cli.sdk:main"` |
| `tool.setuptools.package-data` | `dxos_cli = ["sdk_data/**/*"]` |
| `build-system` | `setuptools>=69` |
| `tool.setuptools.packages.find` | `include = ["dxos_cli*"]` (thư mục `tests/` cùng cấp không vào gói) |

- Cài ngoài repo (khuyên dùng `pipx install`): `pip install "dxos-cli @ git+https://github.com/maiychrus25/OpenCoop-DX-OS@v1.40.0#subdirectory=platform/cli"`. Trong repo: `pip install -e platform/cli`. Repo công khai, nặng khoảng 118 MB nên lần cài đầu phải clone cả repo; thẻ trong lệnh sinh từ `core-version.txt`, không viết tay. Việc chạy đúng lệnh này sau mỗi lần gắn thẻ là một bước của danh sách kiểm sau phát hành (§8), không phải bước CI.
- Python tối thiểu 3.11 (`tomllib`); CI chạy cả 3.11 và 3.12 (§4.2, job `sdk-quickstart`). `pip install <thư mục>` để lại `build/` và `*.egg-info` trong cây làm việc: thêm vào `.gitignore` của `platform/cli` và job dọn chúng.
- Lệnh `dxos` (gói pip) chỉ có bốn lệnh SDK. `./dxos` (bash ở gốc repo) vẫn là CLI vận hành, giữ nguyên, kể cả `./dxos validate` qua Docker.
- `dxos_cli/sdk_data/` gồm: `manifest.schema.json` (bản chép của `platform/apps/manifest.schema.json`), `dxos-app.css` (bản chép của `apps/web/public/dxos-app.css`), `core-version.txt` (phiên bản trong `apps/web/package.json`), `templates/{python,node,go}/`.
- `scripts/sdk-sync.sh [--check]` chép ba tệp trên (cùng khuôn `scripts/appkit-sync.sh`). `make sdk-sync` chạy nó; `make lint` và bước CI mới "SDK Data Check" (cạnh "Mini-app Kit Check", `ci.yml:373`) chạy `--check`. Mỗi lần tăng phiên bản lõi phải chạy `make sdk-sync`.
- `sdk.py` chỉ nhập `manifest`, `store_assets`, `workflows` (không nhập `psycopg`); test khẳng định `import dxos_cli.sdk` chạy khi không có `psycopg`.

**Tìm schema và phiên bản lõi:**
- Dùng bản trong repo **chỉ khi** `DXOS_REPO_ROOT` được đặt tường minh, hoặc khi cả `platform/apps/manifest.schema.json` và `platform/cli/dxos_cli/manifest.py` cùng tồn tại dưới `repo_root()` (cwd). Một thư mục chỉ có `apps/web/package.json` (monorepo của dev) không đủ.
- `manifest._schema()`: bản trong repo theo điều kiện trên, không thì bản trong `sdk_data`.
- `sdk.core_version()`: `repo_root()/apps/web/package.json` theo cùng điều kiện, không thì `sdk_data/core-version.txt`.
- Trong repo kết quả như cũ (bản chép bằng bản gốc nhờ `--check`); test: cwd là thư mục có `apps/web/package.json` giả thì vẫn dùng `sdk_data`.
- `cmd_validate` chuyển từ `__main__.py` sang `sdk.py`; `__main__` nhập lại từ đó (một cài đặt duy nhất).

**Hình dạng lệnh:**

```
dxos --version
dxos init <id> --template {python,node,go} [--dir <thư mục>] [--name <tên hiển thị>] [--publisher <tên>]
dxos validate <thư mục>...
dxos reuse <thư mục>...
dxos dev <thư mục> [--port <cổng, mặc định 8090>] [--app-port <cổng, mặc định 18080>]
                   [--role {farmer,officer,accountant,manager}, mặc định manager] [--htx <mã, mặc định DEV, khớp ^[A-Z0-9_-]{1,20}$>]
                   [--wait <giây chờ plugin lên, mặc định 90>] [-- <lệnh chạy plugin>...]
```

Mã thoát: 0 đạt; 1 kiểm không đạt hoặc lỗi chạy; 2 sai cú pháp (argparse).

**`dxos init`:**
- `<id>` khớp `^[a-z][a-z0-9-]{1,30}$` (cùng schema) và không ra schema dành riêng (`RESERVED_SCHEMAS`); sai → thoát 1.
- `--dir` mặc định `./<id>`; thư mục phải chưa có hoặc rỗng, không ghi đè.
- `--name` mặc định là `<id>`. `--publisher` mặc định `git config user.name`; không có thì thoát 1 với "Cần --publisher (tên người hoặc nhóm giữ bản quyền)".
- Dựng mẫu: mọi tệp mẫu có đuôi `.tmpl` (bỏ đi khi ghi); tiền tố `dot-` thành `.` (setuptools không gom tệp ẩn); thay `__APP_ID__`, `__APP_NAME__`, `__PUBLISHER__`, `__YEAR__` bằng `str.replace`.
- Xong thì tự chạy `validate` và `reuse` trên thư mục mới, rồi in bước tiếp theo (lệnh test của mẫu, `dxos dev <dir>`).
- Giấy phép mẫu luôn là MIT; muốn khác thì sửa `license` trong `app.yaml` và header.

**Ba mẫu** (mọi tệp có header `SPDX-License-Identifier: MIT` và `SPDX-FileCopyrightText: __YEAR__ __PUBLISHER__`, kể cả README, `go.mod`, Dockerfile):

| Mẫu | Lấy từ | Tệp | Test |
|---|---|---|---|
| `python` | `miniapps/hello` (bỏ form echo) | `app.py`, `test_app.py`, `Dockerfile` (`python:3.12.15-slim-bookworm`), `.dockerignore`, `app.yaml`, `README.md` | `python -m unittest -v` |
| `node` | `miniapps/hello-node`, chỉ phần chào (bỏ database, telemetry, workflow, `core.js`) | `app.js`, `app.test.js`, `Dockerfile` (`node:22.22-alpine3.24`), `app.yaml`, `README.md` | `node --test` |
| `go` | khung của `shrimp-farm`: `main.go` (`serve`, `healthcheck`), `server.go` (`fromGateway`, `readClaims` chỉ cho token người dùng, `protected`, `/healthz`, CSP `script-src 'none'`, `MaxBytesReader`), `templates/layout.html`, `templates/home.html` (embed) | thêm `server_test.go`, `go.mod` (`module __APP_ID__`, `go 1.27`, không phụ thuộc), `Dockerfile` (`golang:1.27-alpine` rồi `scratch`; **dùng `COPY go.mod go.sum* ./`**, không phát hành `go.sum` rỗng, để mẫu không có phụ thuộc vẫn build và khi dev thêm thư viện thì `go.sum` do `go mod tidy` sinh ra được chép), `.gitignore`, `app.yaml`, `README.md` | `go vet ./... && go test ./...` |

- Mỗi mẫu có đúng một route sức khoẻ `GET /healthz` (mở, như mọi plugin) và một trang `GET /` chào người dùng bằng tên, mã HTX, vai trò lấy từ claim. Không gọi lõi, không database.
- Địa chỉ nghe đọc từ biến `DXOS_APP_LISTEN` (`host:port`), mặc định `:8080`. Container không đặt biến này nên chạy như hiện nay; `dxos dev` đặt `127.0.0.1:<app-port>`.
- Test của mẫu: `/healthz` mở; thiếu khoá gateway → 403; có khoá, không token → 401; có khoá và token → 200 và trang có mã HTX.

Manifest của mẫu (khoá):

| Khoá | Giá trị |
|---|---|
| `apiVersion`, `id`, `name`, `version`, `license`, `publisher` | `dxos/v1`, `__APP_ID__`, `__APP_NAME__`, `0.1.0`, `MIT`, `__PUBLISHER__` |
| `description` | "Plugin tạo bằng dxos init." |
| `requires.core` | `>=1.27.0` (sàn của `runtime.healthcheck` đa ngôn ngữ) |
| `runtime` | `build: .`, `port: 8080`, `health: /healthz`; `healthcheck` cho Node (`node -e fetch(...)` như hello-node) và Go (`["CMD", "/__APP_ID__", "healthcheck"]`) |
| `routes.protected` | `/`: `[farmer, officer, accountant, manager]` |
| `menu` | một mục `{label: __APP_NAME__, path: /, roles: [farmer, officer, accountant, manager]}` |
| `store` | `category: production`, `icon: sparkles`, `about` hai câu nhắc tác giả viết lại |

**`dxos validate <dir>...`:** đúng hành vi `cmd_validate` hiện nay (schema, luật CLI, sàn `requires.core`, tệp kho app, tệp workflow), không cần Docker, chạy trong hay ngoài repo.

**`dxos reuse <dir>...`:** kiểm header gần đúng từng tệp của thư mục plugin, không thay `reuse lint`, không phụ thuộc `REUSE.toml` của repo. Kết quả cuối cùng vẫn là `reuse lint` của repo đích; README và `--help` nói rõ điều này.
- **Danh sách tệp:** trong một git work tree thì `git -C <dir> ls-files -z --cached --others --exclude-standard` (tệp đã theo dõi và tệp mới chưa theo dõi, trừ tệp bị `.gitignore`). Ngoài work tree (hoặc không có `git`) thì duyệt cây, bỏ qua thư mục ẩn, `.venv`, `vendor`, `node_modules`, `dist`, `build`, `__pycache__`.
- Một tệp đạt khi trong 10 dòng đầu có cả `SPDX-License-Identifier:` và `SPDX-FileCopyrightText:`, hoặc có tệp kèm `<tên>.license` chứa cả hai.
- **Lỗi** (thoát 1): tệp có thể mang chú thích mà không đạt. Loại có thể mang chú thích: đuôi `.py .js .mjs .cjs .ts .go .sql .sh .yaml .yml .html .css .md .toml .txt .ini`, tên `Dockerfile`, `Makefile`, `go.mod`, `.gitignore`, `.dockerignore`.
- **Cảnh báo** (thoát 0): tệp không mang được chú thích (`.json`, `go.sum`, ảnh, phông, tệp nhị phân nhận ra bằng byte NUL trong 8 KB đầu) mà không có tệp `.license` kèm; tệp chữ lạ không đạt; `SPDX-License-Identifier` khác `license` của manifest.
- **Cảnh báo một lần** khi một thư mục cha có `REUSE.toml` chứa mục `path = "**"`: "REUSE.toml của repo có mục `**` phủ mọi tệp, nên `reuse lint` của repo không báo tệp thiếu header; lệnh này kiểm từng tệp, và khi plugin rời repo thì chỉ header của chính tệp còn giá trị."
- `REUSE.toml` của repo thêm một mục `path = "platform/cli/dxos_cli/sdk_data/templates/**"`, `precedence = "override"`, MIT, OpenTea Developers, vì header của tệp mẫu chứa chỗ giữ `__YEAR__ __PUBLISHER__`. Mục này làm `reuse lint` bỏ qua header của tệp mẫu; `test_sdk.py` bù lại bằng cách sinh từng mẫu rồi chạy `reuse` trên kết quả.

**`dxos dev <dir>`: giả lập gateway và đăng nhập, chỉ dùng khi phát triển.**
- In dòng đầu: "CHỈ DÙNG KHI PHÁT TRIỂN: giả lập gateway và đăng nhập bằng token không ký. Mở http://127.0.0.1:<port>/".
- **Chỉ nghe ở `127.0.0.1`.** Không có tuỳ chọn host. Hàm `serve(host, …)` ném lỗi khi `host != "127.0.0.1"` (có test).
- Chạy plugin làm tiến trình con, lệnh mặc định theo tệp đánh dấu: `go.mod` → `go run .`; `app.js` → `node app.js`; `app.py` → `<python đang chạy> app.py`; không có tệp nào thì bắt buộc `-- <lệnh>`.
- Biến môi trường của tiến trình con (kế thừa môi trường hiện tại, ghi đè):
  - `DXOS_APP_LISTEN=127.0.0.1:<app-port>`;
  - `DXOS_APP_GATEWAY_SECRET` ngẫu nhiên mỗi lần chạy (`secrets.token_urlsafe(32)`), không in ra;
  - `DXOS_CORE_INTERNAL_URL` và `DXOS_PUBLIC_BASE_URL` = `http://127.0.0.1:<port>`;
  - manifest có `database` thì `DXOS_APP_DB_URL` = `DXOS_DEV_DB_URL` nếu người dùng đặt, không thì cảnh báo "plugin có database; đặt DXOS_DEV_DB_URL, dxos dev không tạo schema hay chạy migration".
- Chờ `GET http://127.0.0.1:<app-port>/healthz` trả 200, tối đa `--wait` giây (mặc định 90; lần đầu `go run` phải biên dịch, và máy có Go cũ hơn `go 1.27` còn phải tải toolchain nên có thể cần `--wait` lớn hơn). Tiến trình con thoát → giả lập thoát mã 1.
- Tiến trình con chạy trong nhóm tiến trình riêng (`start_new_session=True`); khi thoát (Ctrl-C, lỗi, SIGTERM) giả lập gửi SIGTERM cả nhóm (`os.killpg`), 5 giây sau SIGKILL, để binary con của `go run` không sống mồ côi giữ cổng. Không nạp tệp `.env`.
- Đường của giả lập:

| Đường | Hành vi |
|---|---|
| `GET /` | trang mục lục: tên app, vai, HTX, các mục menu của vai đó dẫn tới `/apps/<id><path>` |
| `GET /_dxos/health` | 200 `ok` khi `/healthz` của plugin trả 200, không thì 503 |
| `GET /dxos-app.css` | bản trong `sdk_data` |
| `/apps/<id>/…` | như gateway: tiền tố công khai (`routes.public`) chuyển không token; tiền tố cần đăng nhập (khớp bằng `manifest.covers()`, cùng hàm CLI dùng, lấy tiền tố dài nhất trong `routes.protected`) cần vai `--role` nằm trong danh sách, sai thì 403; không khớp route nào thì 404. Bỏ tiền tố `/apps/<id>`, xoá `Authorization`, `X-Dxos-App-Gateway` và mọi header `X-DXOS-Acting-*`, `X-DXOS-Requested-*` từ trình duyệt, đặt `X-Dxos-App-Gateway` và (route cần đăng nhập) `Authorization: Bearer <token>`. Thân tối đa 11 MB; trả nguyên mã, header và thân của plugin, không theo chuyển hướng |
| `/api/internal/apps/core/…` | 501 `{"error":{"code":"CORE_NOT_SIMULATED","message":"dxos dev chưa giả lập dịch vụ lõi"}}`, ghi một dòng log |
| khác | 404 |

- Token: JWT không ký, header `{"alg":"none","typ":"JWT"}`, phần chữ ký rỗng. Claim: `sub = dev-<role>`, `name = "Người thử (<role>)"`, `preferred_username = dev_<role>`, `htx_code = <--htx>`, `azp = nextjs-web`, `aud = dx-os-core`, `realm_access.roles = [<role>]`, `exp` = bây giờ + 1 giờ. Đó đúng là các claim `readClaims`/`read_claims` của app kit đọc (`miniapps/shrimp-farm/server.go:238-283`, `platform/appkit/appkit.py:238-270`). APISIX thật không bao giờ nhận token này.
- Chống trang lạ gọi vào máy dev: từ chối 403 khi `Host` không phải `127.0.0.1:<port>` hay `localhost:<port>` (DNS rebinding); khi yêu cầu (mọi phương thức) mang `Sec-Fetch-Site: cross-site`; và khi yêu cầu không phải GET/HEAD mang `Origin` khác `http://127.0.0.1:<port>`/`http://localhost:<port>` (CSRF).
- Không giả lập: token agent, token actor và header Acting (worker, hành động, route kiểm), dịch vụ lõi, Hasura. README của gói ghi rõ: các phần đó thử trên stack (`./dxos install`).

**Job CI `sdk-quickstart` (DoD < 5 phút):**
- Ma trận: `template: [python, node, go]` với Python 3.12, cộng một chân `python` với Python 3.11. `runs-on: ubuntu-latest`, `timeout-minutes: 10`, không cần stack, không phụ thuộc `changes.stack`. Đặt ở cuối `ci.yml`.
- Bước: checkout; setup Python (theo ma trận), Node 22, Go 1.27 (ngoài phần đo: dev ngoài đã có công cụ); rồi một bước bash chạy trong `$RUNNER_TEMP` (ngoài repo, để chứng minh dữ liệu đóng gói đủ). Phần đo thời gian chỉ gồm bước 2 đến 7, tức `init → validate → dev → health` từ một `dxos-cli` đã cài (bước 1 và các bước 8-9 nằm ngoài phần đo):
  1. `pip install "$GITHUB_WORKSPACE/platform/cli"` (không đo);
  2. `dxos init demo-$T --template $T --publisher "CI"`;
  3. `dxos validate demo-$T` và `dxos reuse demo-$T`;
  4. test của mẫu (bảng trên);
  5. `dxos dev demo-$T --port 8090 &`, chờ `curl -fsS http://127.0.0.1:8090/_dxos/health` tối đa 120 giây;
  6. `curl -fsS http://127.0.0.1:8090/apps/demo-$T/` trả 200 và chứa `DEV`;
  7. dừng `dxos dev`; tổng thời gian các bước 2-7 < 300 giây, không thì job đỏ và in số giây;
  8. `docker build -t demo-$T demo-$T` (không đo);
  9. chạy container (`docker run -d --user 10001:10001 --read-only -p 18081:8080 demo-$T`, như `./dxos` chạy app), chờ `curl -fsS http://127.0.0.1:18081/healthz` tối đa 30 giây, rồi dừng và xoá container. Lệnh `healthcheck` của manifest (Node, Go) chạy khi cài lên stack, nên CI này không kiểm nó.
- Cài mẫu lên stack không nằm trong CI này (§2).

### 4.3 Khung chung của hai plugin ngành

- Cùng khuôn `shrimp-farm`: Go 1.27, `FROM scratch`, `pgx/v5 v5.13.0`, mỗi bảng có `htx_code text NOT NULL`, migration chạy với `search_path` của schema app.
- Helper: chép `fromGateway`, `readClaims` (đủ actor v2, agent, check, Requested-By), `protected`, `View`/`Href`, `messageVI`, cách đọc hộ qua Hasura (`Households`) từ `shrimp-farm`. Không tạo module Go dùng chung (§9.3 quyết định 7).
- Không khai `pack` (§9.3 quyết định 1); bật theo HTX bằng `./dxos install miniapps/<id> --htx <CODE>`.
- `household_id` là `core.households.id`, kiểm với danh sách hộ đọc qua Hasura bằng token người gọi lúc lưu, không khoá ngoại. `household_user_id` là `keycloak_user_id` của hộ, chép lúc lưu, để gửi thông báo. Lõi không trả lời thì biểu mẫu không cho đổi hộ (như `shrimp-farm`).
- Nông dân thấy mọi khối vườn, thửa của HTX (như ao của tôm) nhưng **chỉ ghi** nhật ký phun, vật tư và số đo AWD trên khối, thửa có `household_user_id` bằng `sub` của chính họ (khối, thửa không gắn hộ hoặc hộ chưa có tài khoản: nông dân không ghi được). `officer` và `manager` ghi trên mọi khối, thửa của HTX. Route kiểm tra điều này từ claim người dùng, không từ thân yêu cầu. Với bản nháp từ tin nhắn, route actor áp luật này cho **người gửi** (`Requested-By`, nếu vai là `farmer`), không cho người duyệt, và là nơi quyết cuối (sai → 409 `message_vi`); route kiểm áp khi có `Requested-By` hợp lệ. Chỉ `manager` huỷ dòng phun; nông dân không huỷ dòng của mình.
- Mọi dòng ghi lại `recorded_by_sub/name` của người ghi.
- Ngày tính theo giờ Việt Nam; "hôm nay" là ngày Việt Nam của đồng hồ máy chủ (route người dùng) hoặc của `Requested-At` (route actor, route kiểm). Cửa sổ ngày của từng loại bản ghi nêu ở §4.4, §4.5; ngoài cửa sổ (kể cả ngày tương lai) → 400 (form) hoặc 409 `message_vi` (actor).
- Mã lô: đọc số lớn nhất của cùng tiền tố trong cùng HTX rồi cộng một; hai người ghi cùng lúc thì khoá khoá chính `(htx_code, mã)` từ chối bản thứ hai, bản đó tính lại và thử lại (như `shrimp-farm/store.go:828`). Không thêm bảng đếm.
- Route kiểm của plugin (`GET /agent/checks/<tên>`) nhận mọi vai starter cộng `accountant` (như `shrimp-farm/server.go:141`), dù `routes.protected` của manifest chỉ khai `/agent` cho `officer`, `manager`; nếu không, bản nháp của nông dân bị 403 ở bước kiểm. Ghi chuỗi kiểm toán và phát sự kiện nằm trong giao dịch ghi dữ liệu, trước khi commit: lõi không nhận thì huỷ giao dịch, trang báo 502 "Lõi chưa nhận được, chưa ghi; thử lại". Commit lỗi sau khi lõi đã nhận thì lần thử lại ghi thêm một sự kiện cùng `subject`; nơi nhận bỏ trùng theo mã lô (giới hạn đã biết, như `coop-ledger`).
- Route hành động (actor) là nơi quyết cuối: kiểm lại luật như route kiểm (`docs/miniapps.md`, "App phải tự kiểm lại luật"). Bản nháp từ tin nhắn lấy người ghi từ `Requested-By`, ngày từ `X-Dxos-Requested-At`; thiếu header thì 400 `message_vi`; người duyệt ghi vào `approved_by_sub`.
- Mỗi plugin có `seed-demo <HTX>` (chạy lại không thêm gì) và một bảng số liệu `overview` (thẻ JSON theo hợp đồng `dashboards`).

### 4.4 `lychee-orchard` 0.1.0 (vải thiều xuất khẩu)

**Nghiệp vụ:**
- **Khối vườn** của hộ: mã, tên, hộ, diện tích, số cây, giống, mã số vùng trồng (PUC), số chứng nhận GlobalGAP.
- **Danh mục thuốc** của HTX: tên, hoạt chất, số ngày cách ly (PHI), đã duyệt chưa. Chỉ thuốc đã duyệt được chọn khi ghi phun (xem "Danh mục thuốc" dưới).
- **Danh mục thuốc:** `approved` do `officer`, `manager` bật hoặc tắt (`POST /products/{id}/approval`); thuốc chưa duyệt (hoặc đã tắt) không chọn được khi ghi phun, nhưng các dòng phun đã ghi giữ nguyên. `phi_days` của một thuốc sửa được (`POST /products`, theo tên), chỉ ảnh hưởng các lần phun ghi sau.
- **Nhật ký phun:** khối, ngày phun, thuốc, liều pha, số bình. `phi_days` chép từ danh mục lúc ghi (sửa danh mục sau không dời ngày). `phi_until = sprayed_on + phi_days` là ngày sớm nhất được thu (đúng ngày đó thu được). **`sprayed_on` ∈ [hôm nay − 7, hôm nay]** (ngày Việt Nam). Dòng không sửa; trưởng HTX huỷ được một dòng ghi nhầm kèm lý do (ghi kiểm toán `SPRAY_VOIDED`). Dòng đã huỷ không tính vào khoá và vào cờ vi phạm (xem "Huỷ một lần phun").
- **Khoá cách ly (PHI gate):** lô thu từ khối K ngày D chỉ được ghi khi **D ≥ max(`phi_until`) của mọi lần phun chưa huỷ của K, bất kể `sprayed_on`** (lần phun ghi hôm nay mà ngày phun sau D cũng chặn lô lùi ngày). **`harvested_on` ∈ [hôm nay − 3, hôm nay]** (ngày Việt Nam). Hai cửa sổ này cùng với luật "mọi lần phun" đóng đường ghi lùi ngày thu để lách khoá. Hàm thuần `phiClearOn(sprays, day) (ok bool, until date, product string)`.
- **Khoá dòng khối:** ba đường `POST /lots` (và hành động `record-harvest-lot`), `POST /sprays` và `POST /sprays/{id}/void` đều mở giao dịch, `SELECT … FOR UPDATE` dòng `orchard_blocks` của khối, rồi mới đọc lần phun hoặc lô; nhờ vậy một lần phun và một lô ghi đồng thời không cùng lọt qua.
- **Không có CHECK ở CSDL cho luật này.** Một CHECK không đọc được bảng `spray_logs` nên không thực thi được khoá; luật chạy trong mã Go dưới khoá dòng khối và được ghim bằng test (§6). Cột `phi_clear_from` của lô chỉ là số liệu hiển thị (ngày thu sớm nhất lúc ghi).
- **Phun ghi sau lô:** khi ghi một lần phun, mọi lô đã có của khối mà `sprayed_on + phi_days > harvested_on` đều được đánh dấu `phi_breach = true` trong cùng giao dịch, và ghi kiểm toán `PHI_BREACH_FOUND` (mã lô, mã lần phun). Lần phun vẫn ghi (không giấu sự thật). Lô vi phạm không vào được lô xuất khẩu; trang lô hiện chữ đỏ. Hệ quả thận trọng đã chấp nhận: một lô thu **trước** ngày của lần phun mới cũng bị đánh dấu (khoá không phân biệt thu trước hay sau phun khi ngày phun ghi muộn), người dùng thấy cờ và lý do và quản lý quyết định; muốn tránh thì ghi phun đúng ngày.
- **Huỷ một lần phun** (`POST /sprays/{id}/void`, chỉ `manager`): dưới khoá dòng khối, tính lại `phi_breach` của mọi lô của khối theo cùng công thức trên các lần phun còn lại; lô nào hết vi phạm thì gỡ cờ và ghi kiểm toán `PHI_BREACH_CLEARED`. Lô đã nằm trong lô xuất khẩu `CLOSED` vẫn được đánh dấu hoặc gỡ cờ (trang hiện chữ đỏ), nhưng không bị gỡ khỏi lô xuất đã đóng và sự kiện `export_batch.closed` đã phát không thu hồi; cờ trong trường hợp này là cảnh báo để người có trách nhiệm xử lý ngoài hệ thống.
- **Lô thu hoạch:** khối (truy được về hộ, PUC), ngày thu, số kg, số chứng nhận GlobalGAP và PUC chép từ khối lúc ghi, ngày hết cách ly đã xét. Mã `<mã khối>-<YYMMDD>-<n>`, duy nhất trong HTX (khoá `(htx_code, lot_code)`; `n` theo §4.3). Ghi kiểm toán `HARVEST_LOT_RECORDED`. Từ biểu mẫu (cán bộ, trưởng HTX) hoặc từ tin nhắn (hành động `record_harvest_lot`).
- **Lô xuất khẩu:** thị trường, mã cơ sở đóng gói, các lô thu (tối đa 40), hồ sơ chiếu xạ (cơ sở chiếu xạ, ngày, liều kGy, số giấy chứng nhận). Mã `<HTX>-XK-YYYYMMDD-<n>` (cùng cách tính `n`).
  - Lô thu thêm được vào lô xuất `OPEN` và gỡ ra khỏi lô xuất `OPEN` (`POST /batches/{code}/lots/{lot}/remove`); mỗi lô thu thuộc tối đa một lô xuất. Hồ sơ chiếu xạ ghi và sửa được khi `OPEN`, không sửa sau khi đóng.
  - Đóng lô cần: ít nhất một lô thu; không lô nào `phi_breach`; với thị trường `US` hoặc `AU`, hồ sơ chiếu xạ đủ bốn trường. Liều chỉ được ghi, không so với ngưỡng (ngưỡng theo nước nhập khẩu chưa xác minh, §9.3 quyết định 12).
  - Đóng thì ghi kiểm toán `EXPORT_BATCH_CLOSED` (mã lô, thị trường, danh sách mã lô thu, tổng kg) và phát sự kiện `export_batch.closed`. Đã đóng thì không đổi gì: luật này chạy trong mã Go dưới khoá dòng lô xuất (không trigger), và được ghim bằng test.

**DDL (`miniapps/lychee-orchard/migrations/001_init.sql`):**

```sql
CREATE TABLE orchard_blocks (
  htx_code          text        NOT NULL,
  code              text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  name              text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  household_id      text        NULL,  -- core.households.id, checked through Hasura when saved; no FK (core table)
  household_user_id text        NULL,  -- the household's account, copied when saved, for notifications
  area_m2           integer     NOT NULL DEFAULT 0 CHECK (area_m2 >= 0),
  tree_count        integer     NOT NULL DEFAULT 0 CHECK (tree_count >= 0),
  variety           text        NOT NULL DEFAULT 'Vải thiều Thanh Hà' CHECK (char_length(variety) BETWEEN 1 AND 60),
  puc_code          text        NOT NULL DEFAULT '' CHECK (char_length(puc_code) <= 40),
  globalgap_cert_no text        NOT NULL DEFAULT '' CHECK (char_length(globalgap_cert_no) <= 60),
  active            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

CREATE TABLE spray_products (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code          text        NOT NULL,
  name              text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  active_ingredient text        NOT NULL CHECK (char_length(active_ingredient) BETWEEN 1 AND 120),
  phi_days          integer     NOT NULL CHECK (phi_days BETWEEN 0 AND 90),
  approved          boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, name),
  UNIQUE (htx_code, id)
);

CREATE TABLE spray_logs (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text          NOT NULL,
  block_code       text          NOT NULL,
  sprayed_on       date          NOT NULL,
  product_id       uuid          NOT NULL,
  dose_amount      numeric(10,2) NOT NULL CHECK (dose_amount > 0),
  dose_unit        text          NOT NULL CHECK (dose_unit IN ('ML_PER_16L', 'G_PER_16L')),
  tanks            integer       NOT NULL CHECK (tanks BETWEEN 1 AND 500),
  phi_days         integer       NOT NULL CHECK (phi_days BETWEEN 0 AND 90),  -- copied from the product
  phi_until        date          GENERATED ALWAYS AS (sprayed_on + phi_days) STORED,
  recorded_by_sub  text          NOT NULL,
  recorded_by_name text          NOT NULL,
  voided_at        timestamptz   NULL,
  voided_by_sub    text          NULL,
  void_reason      text          NULL CHECK (void_reason IS NULL OR char_length(void_reason) BETWEEN 1 AND 200),
  created_at       timestamptz   NOT NULL DEFAULT now(),
  CHECK ((voided_at IS NULL) = (voided_by_sub IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL)),
  FOREIGN KEY (htx_code, block_code) REFERENCES orchard_blocks (htx_code, code),
  FOREIGN KEY (htx_code, product_id) REFERENCES spray_products (htx_code, id)
);
CREATE INDEX spray_logs_block ON spray_logs (htx_code, block_code, phi_until) WHERE voided_at IS NULL;

CREATE TABLE export_batches (
  htx_code             text         NOT NULL,
  batch_code           text         NOT NULL,
  market               text         NOT NULL CHECK (market IN ('CN', 'JP', 'US', 'AU', 'EU', 'KR', 'OTHER')),
  packhouse_code       text         NOT NULL DEFAULT '' CHECK (char_length(packhouse_code) <= 40),
  status               text         NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  irradiation_facility text         NULL CHECK (irradiation_facility IS NULL OR char_length(irradiation_facility) BETWEEN 1 AND 120),
  irradiated_on        date         NULL,
  irradiation_dose_kgy numeric(6,3) NULL CHECK (irradiation_dose_kgy > 0),
  irradiation_cert_no  text         NULL CHECK (irradiation_cert_no IS NULL OR char_length(irradiation_cert_no) BETWEEN 1 AND 60),
  created_by_sub       text         NOT NULL,
  created_by_name      text         NOT NULL,
  created_at           timestamptz  NOT NULL DEFAULT now(),
  closed_at            timestamptz  NULL,
  closed_by_sub        text         NULL,
  PRIMARY KEY (htx_code, batch_code),
  -- the irradiation record is all four fields or none
  CHECK ((irradiation_facility IS NULL) = (irradiated_on IS NULL)
     AND (irradiated_on IS NULL) = (irradiation_dose_kgy IS NULL)
     AND (irradiation_dose_kgy IS NULL) = (irradiation_cert_no IS NULL)),
  CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_by_sub IS NULL)),
  CHECK (status = 'OPEN' OR market NOT IN ('US', 'AU') OR irradiated_on IS NOT NULL)
);

CREATE TABLE harvest_lots (
  htx_code          text        NOT NULL,
  lot_code          text        NOT NULL,
  block_code        text        NOT NULL,
  harvested_on      date        NOT NULL,
  quantity_kg       integer     NOT NULL CHECK (quantity_kg BETWEEN 1 AND 100000),
  puc_code          text        NOT NULL,  -- copied from the block
  globalgap_cert_no text        NOT NULL,  -- copied from the block
  phi_clear_from    date        NULL,      -- display only: the latest phi_until the gate saw; NULL when the block was never sprayed
  phi_breach        boolean     NOT NULL DEFAULT false,
  export_batch_code text        NULL,
  source            text        NOT NULL CHECK (source IN ('form', 'message')),
  recorded_by_sub   text        NOT NULL,
  recorded_by_name  text        NOT NULL,
  approved_by_sub   text        NULL,      -- the approver of a message draft
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, lot_code),
  -- no CHECK for the PHI gate: a CHECK cannot read spray_logs; the rule runs in Go under the block row lock (section 4.4)
  CHECK ((source = 'message') = (approved_by_sub IS NOT NULL)),
  FOREIGN KEY (htx_code, block_code) REFERENCES orchard_blocks (htx_code, code),
  FOREIGN KEY (htx_code, export_batch_code) REFERENCES export_batches (htx_code, batch_code)
);
CREATE INDEX harvest_lots_block ON harvest_lots (htx_code, block_code, harvested_on);
```

**Manifest (`miniapps/lychee-orchard/app.yaml`):**

| Khoá | Giá trị |
|---|---|
| `id`, `name`, `version`, `license` | `lychee-orchard`, "Vải thiều xuất khẩu", `0.1.0`, `MIT` |
| `requires` | `core: ">=1.36.0"` (sàn của `food_safety` 1.34, `origins`/`intake` 1.36, `events` 1.32), `services: [audit, notify, events]` |
| `runtime` | `build: .`, `port: 8080`, `health: /healthz`, `healthcheck: ["CMD", "/lychee-orchard", "healthcheck"]` |
| `database.migrations` | `migrations` |
| `pack` | không khai |
| `routes.protected` | `/blocks`: farmer, officer, manager; `/sprays`: farmer, officer, manager; `/products`: officer, manager; `/lots`: officer, manager; `/batches`: officer, manager; `/dashboards`: officer, manager; `/agent`: officer, manager |
| `menu` | Khối vườn `/blocks` (3 vai); Nhật ký phun `/sprays` (3 vai); Danh mục thuốc `/products`; Lô thu hoạch `/lots`; Lô xuất khẩu `/batches` (2 vai cuối: officer, manager) |
| `agent.checks_path` | `/agent/checks` |
| `agent.workers` | `{ name: phi-watch, path: /agent/phi-watch, every_minutes: 1440 }` |
| `dashboards` | `{ id: overview, title_vi: "Tổng quan vườn vải", path: /dashboards/overview, roles: [manager, officer] }` |
| `store` | `category: production`, `icon: leaf`, `about`, `data`, `personal_data` (tên người ghi; hộ của khối và mã tài khoản để thông báo), `core_reads` (danh sách nông hộ qua Hasura; ghi kiểm toán; phát sự kiện) |

Hành động `record_harvest_lot` (thả lô thu hoạch, khoá cách ly):

| Khoá | Giá trị |
|---|---|
| `title_vi` | "Ghi lô vải thu hoạch" |
| `risk`, `money`, `food_safety` | `medium`, `false`, `true` |
| `approver_roles` | `[officer, manager]` |
| `path` | `/agent/actions/record-harvest-lot` |
| `origins`, `starters` | `[user]`, `[farmer, officer, manager]` |
| `editable`, `photo` | `[quantity_kg]`, `optional` |
| `payload` | `required: [block_code, quantity_kg]`; `block_code`: string 1–40; `quantity_kg`: integer, `minimum: 1` |
| `preview_vi` | "Khối {block_code}: thu {quantity_kg} kg vải" |
| `guardrails.bounds` | `quantity_kg: { max: 10000, reason_vi: "Một lô thu trong ngày trên 10 tấn từ một khối vườn là bất thường; kiểm lại số kg." }` |
| `guardrails.checks` | `[phi_clear]` |
| `intake` | `examples_vi: ["khối B1 thu 800 kg vải"]`; `block_code`: "Mã khối vườn, ví dụ B1"; `quantity_kg`: "Số kg vải thu được, số nguyên" |

Hành động `notify_phi_ending` (báo hộ và cán bộ: khối hết thời gian cách ly ngày mai):

| Khoá | Giá trị |
|---|---|
| `title_vi` | "Báo khối vườn sắp hết thời gian cách ly" |
| `risk`, `money`, `food_safety` | `medium`, `false`, `true` (tin nhắn này cho phép bắt đầu thu, nên coi như thả thu hoạch; §9.3 quyết định 11) |
| `approver_roles`, `path` | `[manager, officer]`, `/agent/actions/notify-phi-ending` |
| `payload` | `required: [block_code]`; `block_code`: string 1–40 |
| `preview_vi` | "Báo hộ và cán bộ: khối {block_code} hết thời gian cách ly ngày {phi_until}" (`phi_until` trong `_labels`) |

**Route:**

| Route | Vai | Việc |
|---|---|---|
| `GET/POST /blocks`, `POST /blocks/{code}/deactivate` | xem: 3 vai; ghi: officer, manager | danh sách khối kèm "được thu từ" (max `phi_until`); thêm/sửa khối |
| `GET/POST /products`, `POST /products/{id}/approval` | officer, manager | danh mục thuốc, bật/tắt `approved` |
| `GET/POST /sprays`, `POST /sprays/{id}/void` | ghi: officer, manager (mọi khối), farmer (khối của hộ mình); huỷ: manager | nhật ký phun; ghi phun chạy luật "phun ghi sau lô"; `sprayed_on` ngoài [hôm nay − 7, hôm nay] → 400 |
| `GET/POST /lots` | officer, manager | lô thu; khoá cách ly; `harvested_on` ngoài [hôm nay − 3, hôm nay] → 400; từ chối với "Khối {mã} còn trong thời gian cách ly đến {ngày} (thuốc {tên}); chưa thu được." |
| `GET/POST /batches`, `GET /batches/{code}`, `POST /batches/{code}/lots`, `POST /batches/{code}/lots/{lot}/remove`, `POST /batches/{code}/irradiation`, `POST /batches/{code}/close` | officer, manager; đóng: manager | lô xuất khẩu |
| `GET /dashboards/overview` | officer, manager | thẻ: số khối đang hoạt động; khối còn cách ly hôm nay; kg thu 30 ngày; lô xuất khẩu đang mở |
| `GET /agent/phi-watch` | agent | khối có max `phi_until` = ngày mai và chưa có lô ngày mai → gợi ý `notify_phi_ending` (≤ 10) |
| `POST /agent/actions/record-harvest-lot` | actor | ghi lô `source = 'message'`, ngày thu = ngày Việt Nam của `Requested-At` (ngoài [hôm nay − 3, hôm nay] → 409 `message_vi`); khoá cách ly xét lại tại ngày đó dưới khoá dòng khối; vi phạm → 409 `message_vi` |
| `POST /agent/actions/notify-phi-ending` | actor | `POST /notifications` tới vai officer, manager và `household_user_id` nếu có (như `notify_pond_reminder`) |
| `GET /agent/checks/phi_clear` | check | `{ok, reason_vi}` theo ngày Việt Nam của `Requested-At` (cùng ngày với hành động; thiếu header hợp lệ thì hôm nay, vì bản nháp chưa có người gửi hợp lệ); khối không có, ngừng, hoặc còn cách ly (cùng hàm `phiClearOn`) → `ok: false`. Chỉ đọc, không khoá dòng |

**Sự kiện:** `export_batch.closed` (chủ đề lưu `app.lychee-orchard.export_batch.closed`), `subject = export_batch:<mã>`, payload `{batch_code, market, total_kg, lines: [{household_id, quantity_kg}]}` (gộp theo hộ; khối không có hộ thì `household_id: null`). Không tên, không tiền. 40 lô × khoảng 60 byte nằm dưới 4096 byte.

### 4.5 `rice-coop` 0.1.0 (lúa gạo)

**Nghiệp vụ:**
- **Thửa ruộng** của hộ: mã, tên, hộ, diện tích, có theo AWD không, hình thức luân canh (`RICE_ONLY` / `RICE_SHRIMP`), mã ao tôm tham chiếu khi luân canh lúa–tôm.
- **Vụ** của HTX: mã (ví dụ `DX2627`), tên ("Đông Xuân 2026–2027"), khung xuống giống từ–đến, mở/đóng. Khung sửa được khi vụ chưa có gieo sạ. Vụ `CLOSED` từ chối gieo sạ, nhật ký vật tư và lô thu hoạch mới của vụ đó (409); số đo AWD gắn với thửa, không với vụ, nên không bị chặn.
- **Gieo sạ** (một thửa trong một vụ): giống, số ngày sinh trưởng (80–150), ngày sạ, mã vụ tôm tham chiếu (`shrimp_season_code`, mã `crop_plans.season_code` của `shrimp-farm`, chỉ là chữ). Ngày sạ phải nằm trong khung của vụ (cảnh báo nếu lệch, không chặn, vì thực tế có thửa sạ muộn).
- **Lịch thời vụ:** khi lưu gieo sạ, ứng dụng tạo sáu mốc với ngày dự kiến tính từ ngày sạ `S` và thời gian sinh trưởng `N`: `SOWING` = S; `TILLERING` = S+20; `PANICLE` = S+N−50; `FLOWERING` = S+N−30; `RIPENING` = S+N−15; `HARVEST` = S+N (với N = 95: 20, 45, 65, 80, 95 ngày; tăng ngặt với mọi N trong 80–150). Các hệ số này là quy ước thực hành mặc định, **chưa xác minh từ nguồn chính thức** (như ngưỡng chiếu xạ, §9.3 quyết định 12), nên cán bộ sửa được ngày dự kiến và đánh dấu đã làm; README của plugin ghi rõ điều này.
- **Nhật ký vật tư:** thửa, vụ, ngày (`applied_on` ∈ [hôm nay − 7, hôm nay]), loại (`SEED`, `FERTILIZER`, `PESTICIDE`, `OTHER`), tên vật tư, lượng, đơn vị. Chỉ ghi, không khoá cách ly cho lúa ở bản này.
- **Mực nước AWD** (tưới ướt khô xen kẽ): thửa theo AWD, ngày đo, mực nước so với mặt ruộng trong ống đo (cm, âm là dưới mặt ruộng), ảnh ống đo tuỳ chọn qua dịch vụ `files` của lõi (JPEG/PNG/WebP, ≤ 10 MB, `PUT /files/content`), người ghi. Ngày đo `measured_on` ∈ [hôm nay − 3, hôm nay]. Mỗi thửa một số đo mỗi ngày (lần thứ hai: 409 "Thửa {mã} đã có số đo ngày {ngày}"). Số đo không sửa, không xoá (bằng chứng chống sửa): ghi nhầm thì giá trị đó đứng nguyên, đây là giới hạn đã biết của 0.1.0 và được ghi trong README. Mỗi số đo ghi kiểm toán `AWD_RECORDED` (thửa, ngày, mức, khoá ảnh): bằng chứng chống sửa cho hồ sơ tín chỉ carbon. **Không tính phát thải, không tính tín chỉ.**
- **Luân canh lúa–tôm:** thửa `RICE_SHRIMP` hiện "Luân canh với ao {mã}" và liên kết `/apps/shrimp-farm/ponds/{mã}`; liên kết chỉ mở được khi HTX có bật `shrimp-farm` (không thì shell báo app chưa bật). Plugin không đọc bảng nào của `shrimp-farm` và không kiểm mã ao.
- **Lô thu hoạch:** vụ, thửa, ngày thu (`harvested_on` ∈ [hôm nay − 7, hôm nay]), kg, độ ẩm (%) tuỳ chọn. Mã `<mã thửa>-<YYMMDD>-<n>`, duy nhất trong HTX (`n` theo §4.3). Ghi kiểm toán `RICE_LOT_RECORDED`, phát sự kiện `harvest_lot.recorded`, đánh dấu mốc `HARVEST` đã làm.

**DDL (`miniapps/rice-coop/migrations/001_init.sql`):**

```sql
CREATE TABLE plots (
  htx_code          text        NOT NULL,
  code              text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  name              text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  household_id      text        NULL,  -- core.households.id, checked through Hasura when saved; no FK
  household_user_id text        NULL,
  area_m2           integer     NOT NULL DEFAULT 0 CHECK (area_m2 >= 0),
  awd_enrolled      boolean     NOT NULL DEFAULT false,
  rotation          text        NOT NULL DEFAULT 'RICE_ONLY' CHECK (rotation IN ('RICE_ONLY', 'RICE_SHRIMP')),
  shrimp_pond_code  text        NULL CHECK (shrimp_pond_code IS NULL OR shrimp_pond_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),  -- shrimp-farm ponds.code, reference only
  active            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code),
  CHECK (rotation = 'RICE_SHRIMP' OR shrimp_pond_code IS NULL)
);

CREATE TABLE seasons (
  htx_code   text        NOT NULL,
  code       text        NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name       text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  sow_from   date        NOT NULL,
  sow_to     date        NOT NULL,
  status     text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code),
  CHECK (sow_to >= sow_from)
);

CREATE TABLE plantings (
  htx_code           text        NOT NULL,
  season_code        text        NOT NULL,
  plot_code          text        NOT NULL,
  variety            text        NOT NULL CHECK (char_length(variety) BETWEEN 1 AND 60),
  duration_days      integer     NOT NULL CHECK (duration_days BETWEEN 80 AND 150),
  sowed_on           date        NOT NULL,
  shrimp_season_code text        NULL CHECK (shrimp_season_code IS NULL OR char_length(shrimp_season_code) BETWEEN 1 AND 40),  -- shrimp-farm crop_plans.season_code, reference only
  created_by_sub     text        NOT NULL,
  created_by_name    text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, season_code, plot_code),
  FOREIGN KEY (htx_code, season_code) REFERENCES seasons (htx_code, code),
  FOREIGN KEY (htx_code, plot_code) REFERENCES plots (htx_code, code)
);

CREATE TABLE stages (
  htx_code    text NOT NULL,
  season_code text NOT NULL,
  plot_code   text NOT NULL,
  stage       text NOT NULL CHECK (stage IN ('SOWING', 'TILLERING', 'PANICLE', 'FLOWERING', 'RIPENING', 'HARVEST')),
  planned_on  date NOT NULL,
  done_on     date NULL,
  PRIMARY KEY (htx_code, season_code, plot_code, stage),
  FOREIGN KEY (htx_code, season_code, plot_code) REFERENCES plantings (htx_code, season_code, plot_code)
);
CREATE INDEX stages_due ON stages (htx_code, planned_on) WHERE done_on IS NULL;

CREATE TABLE input_logs (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text          NOT NULL,
  season_code      text          NOT NULL,
  plot_code        text          NOT NULL,
  applied_on       date          NOT NULL,
  kind             text          NOT NULL CHECK (kind IN ('SEED', 'FERTILIZER', 'PESTICIDE', 'OTHER')),
  product          text          NOT NULL CHECK (char_length(product) BETWEEN 1 AND 120),
  amount           numeric(12,3) NOT NULL CHECK (amount > 0),
  unit             text          NOT NULL CHECK (unit IN ('kg', 'g', 'l', 'ml')),
  recorded_by_sub  text          NOT NULL,
  recorded_by_name text          NOT NULL,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, season_code, plot_code) REFERENCES plantings (htx_code, season_code, plot_code)
);

CREATE TABLE water_readings (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  plot_code        text        NOT NULL,
  measured_on      date        NOT NULL,
  level_cm         integer     NOT NULL CHECK (level_cm BETWEEN -50 AND 50),
  photo_key        text        NULL,  -- key in the core's file store; shown only once the scanner found it clean
  source           text        NOT NULL CHECK (source IN ('form', 'message')),
  recorded_by_sub  text        NOT NULL,
  recorded_by_name text        NOT NULL,
  approved_by_sub  text        NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, plot_code, measured_on),
  CHECK ((source = 'message') = (approved_by_sub IS NOT NULL)),
  FOREIGN KEY (htx_code, plot_code) REFERENCES plots (htx_code, code)
);

CREATE TABLE harvest_lots (
  htx_code         text         NOT NULL,
  lot_code         text         NOT NULL,
  season_code      text         NOT NULL,
  plot_code        text         NOT NULL,
  harvested_on     date         NOT NULL,
  weight_kg        integer      NOT NULL CHECK (weight_kg BETWEEN 1 AND 200000),
  moisture_pct     numeric(4,1) NULL CHECK (moisture_pct BETWEEN 5 AND 40),
  recorded_by_sub  text         NOT NULL,
  recorded_by_name text         NOT NULL,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, lot_code),
  FOREIGN KEY (htx_code, season_code, plot_code) REFERENCES plantings (htx_code, season_code, plot_code)
);
```

**Manifest (`miniapps/rice-coop/app.yaml`):**

| Khoá | Giá trị |
|---|---|
| `id`, `name`, `version`, `license` | `rice-coop`, "Lúa gạo", `0.1.0`, `MIT` |
| `requires` | `core: ">=1.38.0"` (sàn của `PUT /files/content` mà ảnh ống đo dùng, có từ 1.38.0; các khoá còn lại cần tối đa 1.36), `services: [audit, files, notify, events]` |
| `runtime` | `build: .`, `port: 8080`, `health: /healthz`, `healthcheck: ["CMD", "/rice-coop", "healthcheck"]` |
| `database.migrations` | `migrations` |
| `pack` | không khai |
| `routes.protected` | `/plots`, `/seasons`, `/inputs`, `/water`: farmer, officer, manager; `/lots`, `/dashboards`, `/agent`: officer, manager |
| `menu` | Thửa ruộng `/plots`; Lịch thời vụ `/seasons`; Nhật ký vật tư `/inputs`; Mực nước AWD `/water` (3 vai); Lô thu hoạch `/lots` (officer, manager) |
| `agent.checks_path` | `/agent/checks` |
| `agent.workers` | `{ name: season-watch, path: /agent/season-watch, every_minutes: 1440 }` |
| `dashboards` | `{ id: overview, title_vi: "Tổng quan đồng lúa", path: /dashboards/overview, roles: [manager, officer] }` |
| `store` | `category: production`, `icon: calendar`, `about`, `data`, `personal_data`, `core_reads` (nông hộ qua Hasura; tệp ảnh; kiểm toán; sự kiện) |

Hành động `record_water_level` (nhắn mực nước AWD):

| Khoá | Giá trị |
|---|---|
| `title_vi` | "Ghi mực nước ruộng AWD" |
| `risk`, `money` | `low`, `false` |
| `approver_roles`, `path` | `[officer, manager]`, `/agent/actions/record-water-level` |
| `origins`, `starters` | `[user]`, `[farmer, officer, manager]` |
| `editable`, `photo` | `[level_cm]`, `optional` (ảnh là bằng chứng của đề xuất; không chuyển vào `photo_key`, vì hợp đồng actor chưa mang tệp) |
| `payload` | `required: [plot_code, level_cm]`; `plot_code`: string 1–40; `level_cm`: integer, `minimum: -50`, `maximum: 50` |
| `preview_vi` | "Ruộng {plot_code}: mực nước {level_cm} cm so với mặt ruộng" |
| `guardrails.bounds` | `level_cm: { min: -40, max: 30, reason_vi: "Mực nước ngoài khoảng −40 đến +30 cm so với mặt ruộng là bất thường với ống đo AWD; kiểm lại số và dấu." }` |
| `guardrails.checks` | `[plot_awd]` (thửa có, còn hoạt động, đang theo AWD, chưa có số đo hôm nay) |
| `intake` | `examples_vi: ["ruộng R1 nước âm 12 cm", "thửa R2 nước trên mặt ruộng 5 cm"]`; `plot_code`: "Mã thửa ruộng, ví dụ R1"; `level_cm`: "Mực nước trong ống đo, cm; dưới mặt ruộng là số âm" |

Hành động `notify_stage_due`:

| Khoá | Giá trị |
|---|---|
| `title_vi` | "Nhắc mốc thời vụ" |
| `risk`, `money` | `low`, `false` |
| `approver_roles`, `path` | `[manager, officer]`, `/agent/actions/notify-stage-due` |
| `payload` | `required: [plot_code, stage]`; `plot_code`: string 1–40; `stage`: enum `[TILLERING, PANICLE, FLOWERING, RIPENING, HARVEST]` |
| `preview_vi` | "Nhắc hộ và cán bộ: ruộng {plot_code} tới mốc {stage} ngày {planned_on}" |

**Route:**

| Route | Vai | Việc |
|---|---|---|
| `GET/POST /plots`, `POST /plots/{code}/deactivate` | xem: 3 vai; ghi: officer, manager | thửa, luân canh, AWD |
| `GET/POST /seasons`, `GET /seasons/{code}`, `POST /seasons/{code}/plantings`, `POST /seasons/{code}/stages` | xem: 3 vai; ghi: officer, manager | vụ, gieo sạ, lịch mốc (sửa ngày dự kiến, đánh dấu đã làm) |
| `GET/POST /inputs` | xem: 3 vai; ghi: officer, manager (mọi thửa), farmer (thửa của hộ mình) | nhật ký vật tư |
| `GET/POST /water`, `GET /water/{id}/photo` | xem: 3 vai; ghi: officer, manager (mọi thửa), farmer (thửa của hộ mình) | số đo AWD (multipart, ảnh tuỳ chọn), 14 ngày gần nhất theo thửa |
| `GET/POST /lots` | officer, manager | lô thu hoạch |
| `GET /dashboards/overview` | officer, manager | thẻ: số thửa; thửa AWD có số đo trong 7 ngày / tổng thửa AWD; mốc tới hạn trong 7 ngày; kg thu của vụ đang mở |
| `GET /agent/season-watch` | agent | mốc chưa làm có `planned_on` trong 2 ngày tới → gợi ý `notify_stage_due` (≤ 10) |
| `POST /agent/actions/record-water-level` | actor | ghi số đo `source = 'message'`, ngày = ngày Việt Nam của `Requested-At` (ngoài [hôm nay − 3, hôm nay] → 409 `message_vi`), kiểm lại `plot_awd` |
| `POST /agent/actions/notify-stage-due` | actor | `POST /notifications` tới officer, manager và `household_user_id` |
| `GET /agent/checks/plot_awd` | check | `{ok, reason_vi}` theo ngày của `Requested-At` (thiếu header hợp lệ thì hôm nay), cùng ngày với hành động |

**Sự kiện:** `harvest_lot.recorded`, `subject = harvest_lot:<mã>`, payload `{lot_code, season_code, plot_code, household_id, weight_kg}`.

### 4.6 HTX mẫu, tài khoản, seed, smoke, trình duyệt

| | Vải thiều | Lúa gạo |
|---|---|---|
| Mã, id | `LN`, `htx_ln` | `MX`, `htx_mx` |
| Tên | HTX Vải thiều Lục Ngạn | HTX Lúa Tôm Mỹ Xuyên |
| Địa chỉ | Xã Phượng Sơn, Huyện Lục Ngạn, Tỉnh Bắc Giang | Xã Tham Đôn, Huyện Mỹ Xuyên, Tỉnh Sóc Trăng |
| Điện thoại HTX | `0900500000` | `0900600000` |
| `crop_types`, `enabled_packs` | `{Vải thiều Thanh Hà}`, `{}` | `{Lúa ST25}`, `{}` |
| Hộ (id, điện thoại) | `hh_ln_1` `0900500001` (nối `farmer_ln`), `hh_ln_2` `0900500002`, `hh_ln_3` `0900500003` | `hh_mx_1` `0900600001` (nối `farmer_mx`), `hh_mx_2` `0900600002`, `hh_mx_3` `0900600003` |
| Tài khoản realm | `manager_ln`, `officer_ln`, `farmer_ln` (id cố định `6f2c9a10-1b3d-4e5f-8a01-0000000000c1`) | `manager_mx`, `officer_mx`, `farmer_mx` (id cố định `6f2c9a10-1b3d-4e5f-8a01-0000000000d1`) |

Mã, số điện thoại và id đã kiểm không trùng trên main và PR #173 (`BT` dùng `0900400000`, không id cố định).

**Tệp:**
- `platform/demo/ln-htx.sql`, `platform/demo/mx-htx.sql`: như `st-htx.sql`, thêm hồ sơ HTX và ba hộ (`insert … on conflict do nothing`, cột `updated_at = now()`), chạy lại an toàn. HTX mới **không** thêm vào `demo-cooperatives.ts` và `seed.ts` (§4.7).
- `docker/keycloak/realm-agrimarket.json`: sáu người dùng như các tài khoản `_st` (mật khẩu `Test1234!`, thuộc tính `htx_code`, vai realm), hai id cố định trên.
- `dxos`: `DEMO_USERS_LN`, `DEMO_USERS_MX` và sáu dòng `demo_spec` (farmer có id cố định), chấp nhận theo tên như `_st`.
- `platform/demo/seed-lychee.sh`, `platform/demo/seed-rice.sh`, cùng khuôn `seed-shrimp.sh` bỏ phần MQTT: kiểm `postgres`, `web` đang chạy → nạp `<mã>-htx.sql` → `"$DXOS" demo accounts [--password] <ba tài khoản>` → `"$DXOS" install miniapps/<id> --htx <mã>` → `seed-demo <mã>` trong container (argv dạng exec) → `agent_note`.
- `Makefile`: `demo-seed-lychee`, `demo-seed-rice` (tiên quyết `gateway-sync`), khai `.PHONY` trên **dòng riêng** cạnh hai đích; `demo-up` gọi hai đích ngay **trước** dòng `$(MAKE) demo-seed-shrimp`.

**Dữ liệu `seed-demo`** (ngày tính theo ngày chạy để luôn có ca khoá và ca nhắc):
- `lychee-orchard seed-demo LN`: hai thuốc (hoạt chất Abamectin, PHI 7 ngày; Azoxystrobin, PHI 14 ngày); khối B1 (hộ 1), B2 (hộ 1), B3 (hộ 2), B4 (hộ 3) có PUC và số GlobalGAP; phun B1 hôm nay−20 Azoxystrobin (cách ly tới hôm nay−6: đã hết), B2 hôm nay−3 Azoxystrobin (cách ly tới hôm nay+11: ca khoá), B3 hôm nay−10 Abamectin (tới hôm nay−3), B4 hôm nay−6 Abamectin (tới hôm nay+1, hết cách ly ngày mai: ca nhắc của `phi-watch`); lô B1 hôm nay−1 800 kg và B3 hôm nay−2 1.200 kg (cả hai ≥ `phi_until` của khối); `seed-demo` ghi thẳng qua kho nên không chịu cửa sổ ngày của form (lần phun hôm nay−20 và hôm nay−10 nằm ngoài [hôm nay − 7, hôm nay]); một lô xuất khẩu `US` đang mở chứa hai lô đó, chưa có hồ sơ chiếu xạ. In `seed-demo LN: blocks=4 sprays=4 lots=2 batches=1`.
- `rice-coop seed-demo MX`: thửa R1, R2 (AWD, hộ 1, 2), R3, R4 (`RICE_SHRIMP`, ao `A1`, `A2`, hộ 3); vụ `HT26` (đã đóng) có một gieo sạ R1 ngày hôm nay−195 (giống ST25, 95 ngày, mọi mốc đã làm) và lô R1 hôm nay−100 5.400 kg; vụ `DX2627` mở; gieo sạ R1 hôm nay−12, R2 hôm nay−19 (mốc đẻ nhánh ngày mai: ca nhắc của `season-watch`), R3 hôm nay−5 (mã vụ tôm `DX-2026`), giống ST25, 95 ngày; số đo AWD R1, R2 cho mười ngày từ hôm nay−10 đến hôm nay−1 (**không có hôm nay**, để truyện trình duyệt ghi được số đo hôm nay; mỗi thửa các giá trị 5, 3, 0, −4, −8, −12, −15, 5, 3, 0 cm), không ảnh; bốn dòng vật tư (ghi thẳng qua kho, không chịu cửa sổ ngày). In `seed-demo MX: plots=4 plantings=4 readings=20 lots=1`.

**Smoke (script mới `platform/tests/smoke-sectors.sh`, chạy trong job mới `sector-acceptance`):** không sửa `platform/tests/smoke-apps.sh` và job `apps-smoke` (đã dùng 35 trong 45 phút), nên danh sách từ chối ở `smoke-apps.sh:18` không đổi: hai plugin này chỉ được cài trên stack riêng của job mới. Script nạp `platform/tests/tokens.sh` và `lib-zalo.sh` như `smoke-apps.sh`, dừng với mã 1 khi `./dxos list` cho thấy `lychee-orchard` hoặc `rice-coop` đã cài.
- Mục `[households: every cooperative]` (cần web): `manager_st` tạo hộ qua `POST /api/farm/households` → 201; `officer_st` đọc danh sách thấy hộ đó; `GET /api/households?q=` của ST vẫn 403 `PACK_NOT_ENABLED`; `PUT` bởi tài khoản kế toán **của TC** (`accountant_tc`, trên một hộ của TC; ST không có tài khoản kế toán) → 403; `PUT` đổi `phone` của một hộ đã nối tài khoản (hộ `farmer_tc`) → 409 `HOUSEHOLD_PHONE_LOCKED`; dọn hộ thử.
- Mục `[lychee-orchard acceptance]` và `[rice-coop acceptance]`, cùng khuôn mục tôm (`smoke-apps.sh:954-1074`): nạp sql; cài `--htx`; bật chỉ cho HTX đó; container healthy bằng healthcheck của chính nó; `seed-demo` in đúng dòng tổng, chạy lần hai "nothing added"; không dòng nào của HTX khác; chế độ app với `X-Dxos-Htx TC` → 403; `--purge` xoá schema, giữ kiểm toán; không đổi gì ngoài thư mục plugin. Riêng:
  - vải: ghi lô cho B2 qua route của app (token `manager_ln`, qua gateway) → 409 có chữ "còn trong thời gian cách ly"; ghi lô cho B1 với `harvested_on` quá 3 ngày trước → 400; `farmer_ln` ghi phun cho khối của hộ khác → 403; đóng lô `US` chưa chiếu xạ → bị từ chối; ghi hồ sơ chiếu xạ rồi đóng → `audit.events` có `EXPORT_BATCH_CLOSED`, `core.outbox` có `app.lychee-orchard.export_batch.closed` của `LN`; `audit.verify_chain()` nguyên.
  - lúa: ghi số đo AWD lần hai cùng ngày → 409; `farmer_mx` ghi số đo cho thửa của hộ khác → 403; một lô mới → `RICE_LOT_RECORDED` và `app.rice-coop.harvest_lot.recorded` trong `core.outbox`.
- Test tĩnh mới `platform/tests/test_sector_demos.py` (không sửa `test_smoke_scripts.py`): thứ tự bước của hai script seed; `ln-htx.sql`, `mx-htx.sql` khớp mã, tên, id farmer với realm và `dxos`; `Makefile` có hai đích và `demo-up` gọi chúng; `test_realm_policy.py` có sáu tài khoản mới; job `sector-acceptance` có `timeout-minutes` và gọi `smoke-sectors.sh`.

**Job CI mới `sector-acceptance` (`ci.yml`, đặt ngay trước job `sdk-quickstart` ở cuối tệp; không sửa `apps-smoke`, `browser-store`):** `runs-on: ubuntu-latest`, `timeout-minutes: 25` (đã đo, xem dưới), cùng chuỗi dựng stack như `browser-store` (checkout, `make platform-up`, `npm run seed`, `make web-up`, Chromium). Thứ tự bước (smoke trước, vì nó cài rồi `--purge`; phần còn lại để app ở trạng thái đã cài):
1. `bash platform/tests/smoke-sectors.sh` (ba mục trên);
2. "Seed Shrimp Farm Demo For ST" (`platform/demo/seed-shrimp.sh`), "Seed Lychee Demo For LN", "Seed Rice Demo For MX";
3. "Lychee Orchard Story Browser Test" và "Rice Coop Story Browser Test" (dưới);
4. bước kiểm cuối bốn ngành (§6);
5. tải ảnh, log container khi lỗi (như `browser-store`).

Thời gian đã đo (lần chạy 46634870798 trên đầu cuối của PR #186, việc 142599230759, xanh; số ước tính trước khi chạy đã được thay bằng số đo). Tổng 15,3 phút, dưới ngưỡng tách job 35 phút nên job không tách. `timeout-minutes: 25` = 15,3 × 1,5 làm tròn lên bội số của 5. Một lần chạy đầy đủ trước đó, chỉ hỏng ở bước SQL cuối, mất 13,2 phút.

| Phần | Đo được (phút:giây) |
|---|---|
| Dựng stack: checkout, Node, `npm install`, tải model, giải phóng đĩa (2:01), `make platform-up` (3:53), seed nền (0:10), `make web-up` (3:58), Chromium (0:28) | 10:30 |
| `smoke-sectors.sh` (ba mục: households, vải, lúa; một bước) | 2:13 |
| Seed ST (1:08), LN (0:27), MX (0:26) | 2:01 |
| Hai truyện trình duyệt (vải 0:16, lúa 0:14) | 0:30 |
| Kiểm cuối bốn ngành và các bước dọn | dưới 0:02 |
| Tổng, từ bước đầu đến bước cuối | 15:15 |

**Trình duyệt (job `sector-acceptance`, không phải `browser-store`):** hai truyện dưới chạy ở bước 3 của job trên. Vì job mới nằm ở cuối `ci.yml`, không có bước nào trong `browser-store` bị chèn, nên không có điểm chèn chung với PR #173 (sau "Shrimp Farm Story Browser Test", `ci.yml:786`).
- `apps/web/tests/e2e/story/lychee-orchard.spec.ts` (`E2E_LYCHEE_ORCHARD=installed`): `manager_ln` đăng nhập; thanh bên không có chữ "chè"; Tổng quan có thẻ của app; khối B2 hiện "còn cách ly đến"; ghi lô B2 bị từ chối có lý do; ghi lô B1 hôm nay được; đóng lô US bị nhắc chiếu xạ; ghi chiếu xạ; đóng được.
- `apps/web/tests/e2e/story/rice-coop.spec.ts` (`E2E_RICE_COOP=installed`): `manager_mx`; thanh bên không có "chè"; R3 hiện "Luân canh với ao A1"; lịch vụ `DX2627` của R2 có mốc đẻ nhánh ngày mai; ghi số đo AWD hôm nay cho R1 rồi lần hai bị từ chối.
- `apps/web/tests/e2e/story/households-core.spec.ts` (job `browser-core`, nơi `manager_st` và `officer_tc` đã có từ `npm run seed`): `manager_st` mở Nông hộ, tạo một hộ, sửa địa chỉ, không thấy ô "Số thửa"; trang Thành viên của ST không có cột "Số thửa"; `officer_tc` vẫn thấy số thửa và diện tích; mỗi bước ở desktop 1280×800 và mobile 390×844, sáng và tối, không tràn ngang.

### 4.7 Chung sống với PR #173 (dragon-fruit)

Khi #173 được gộp, dragon-fruit (`BT`) là **ngành thứ năm** trên cùng lõi; nghiệm thu "≥ 4 ngành" của giai đoạn này không phụ thuộc nó. Không có việc nào sửa #173.

Để rebase của #173 không khó hơn mức cần:
- HTX `LN`, `MX` chỉ nằm trong `platform/demo/*.sql` và realm, **không** thêm vào `apps/web/prisma/demo-cooperatives.ts`, test của nó, `apps/web/prisma/seed.ts`, `scripts/db-integration.sh` (bốn tệp #173 sửa). Hộ của `LN`, `MX` không đổi truy vấn `limit 1` ở `db-integration.sh:142` (mã `LB` vẫn đứng đầu theo thứ tự chữ).
- Test tĩnh vào tệp mới `test_sector_demos.py`, không vào `platform/tests/test_smoke_scripts.py`.

Tệp cả hai cùng sửa và chỗ chèn chọn để không sát nhau:

| Tệp | #173 chèn | Giai đoạn 4 chèn |
|---|---|---|
| `.github/workflows/ci.yml` | `go.sum` của dragon-fruit, coop-finance, coop-ledger sau shrimp-farm; dòng unit sau shrimp-farm; hai bước trình duyệt sau bước truyện tôm, ngay trước "Upload Screenshots" của `browser-store` | `go.sum` sau `platform/outbox/go.sum`; dòng unit sau `coop-ledger`; bước "SDK Data Check" sau "Mini-app Kit Check"; hai job mới `sector-acceptance` và `sdk-quickstart` ở cuối tệp. **Không sửa `browser-store` và `apps-smoke`**, nên không có điểm chèn chung với #173 trong hai job đó |
| `Makefile` | dòng `.PHONY` chung, đích sau `demo-seed-shrimp`, dòng `demo-up` sau shrimp, chú thích `demo-up` | `.PHONY` dòng riêng; đích sau `appkit-sync` (cùng `sdk-sync`); dòng `demo-up` trước shrimp; không sửa chú thích |
| `dxos` | biến `DEMO_USERS_BT`, ba dòng `demo_spec`, **dòng kiểm tên** | hai biến trên một dòng mới đặt trước dòng `DEMO_USERS=…`; sáu dòng `demo_spec` ngay sau dòng `platform_admin)`; và **cùng dòng kiểm tên**: xung đột một dòng không tránh được, khi rebase gộp hai danh sách |
| `docker/keycloak/realm-agrimarket.json` | ba người dùng sau `farmer_st` | sáu người dùng sau `accountant_tc`, trước `platform_admin` |
| `platform/tests/test_realm_policy.py` | ba dòng sau `farmer_st` | sáu dòng sau `accountant_tc` |
| `README.md` | câu tài khoản demo dài; dòng bảng sau `shrimp-farm` | không sửa câu tài khoản (ghi vào `docs/dev-setup.md`); hai dòng bảng ngay trên dòng `hello` |
| `docs/miniapps.md` | một gạch đầu dòng sau `shrimp-farm` (`:12`) | hai gạch đầu dòng sau `hub-mobile` |
| `platform/tests/smoke-apps.sh`, `platform/tests/test_smoke_scripts.py` | không sửa | không sửa (smoke mới ở `smoke-sectors.sh`, test tĩnh mới ở `test_sector_demos.py`) |
| `CHANGELOG.md`, `docs/timelines/2026-12-0x.md` | `[Unreleased]`, nhật ký | như thường; xung đột chỉ ở chỗ ghép văn bản |

Các tệp khác của #173 (`docker/.env.local.example`, `apps/web/tests/e2e/story/dragon-fruit.spec.ts`, `docs/specs/2026-11-30-dragon-fruit-plugin-design.md`, `platform/demo/{bt-htx.sql,seed-dragon-fruit.sh}`, `miniapps/dragon-fruit/**`) giai đoạn này không động tới. Nhiều chỗ chèn ở bảng trên cách nhau đúng một dòng chưa đổi (khối realm, `test_realm_policy.py`, `demo-up`, `go.sum`); git gộp được nhưng sát. Nhiệm vụ 8 chạy thử `git merge-tree` giữa nhánh giai đoạn 4 và đầu #173 trước khi báo xong.

Điểm ngữ nghĩa: trang Nông hộ dùng chung (§4.1) cũng mở cho `BT`; dragon-fruit đọc tên hộ qua Hasura nên có hộ để đọc mà không cần đổi gì.

## 5. Lỗi và đường lùi

**Mỗi bản phát hành chỉ thêm.** Không migration lõi, không khoá manifest mới, không container lõi mới. README có khối nâng cấp và khối lùi cho từng bản 1.39–1.42.

**Lùi từng phần:**
- **Trang Nông hộ (1.39.0 → 1.38.x):** các đường lại thành chè; HTX không có `tea-core` lại nhận 403 ở trang và API nông hộ. Hộ đã tạo vẫn trong `core.households` và plugin vẫn đọc được qua Hasura. Không mất dữ liệu.
- **SDK (1.40.0):** chỉ là công cụ; gói pip cũ vẫn chạy được với manifest cũ. `./dxos` bash không đổi.
- **Plugin (1.41.0, 1.42.0):** `./dxos remove lychee-orchard` (giữ schema) hoặc `--purge` (xoá schema riêng); dòng kiểm toán và `core.outbox` không bao giờ bị xoá. Lõi cũ hơn `1.36.0` bị CLI từ chối cài (sàn `requires.core`).
- **Realm:** sáu tài khoản mới chỉ tạo khi nhập realm lần đầu hoặc qua `./dxos demo accounts`; lùi không cần xoá.

**Khi thiếu thành phần:**
- Lõi không trả lời danh sách hộ: biểu mẫu khối/thửa không cho đổi hộ, phần còn lại chạy (như `shrimp-farm`).
- Lõi không nhận kiểm toán hoặc sự kiện: thao tác ghi lô, đóng lô xuất khẩu, ghi số đo AWD bị huỷ cả giao dịch, trang báo 502, người dùng thử lại. Không có dữ liệu "ghi nửa chừng".
- Ảnh AWD chưa quét hoặc bị cách ly: số đo vẫn ghi; trang hiện "Đang quét" hoặc "Bị cách ly", không cho tải.
- Kiểm `phi_clear`/`plot_awd` lỗi hoặc quá 3 giây: lớp chính sách của Giai đoạn 3 trả 503 và giữ đề xuất ở `proposed`, không làm cũ.
- Thiếu LLM: nạp tin nhắn vẫn hỏi từng trường (Giai đoạn 3).
- `dxos dev`: plugin không lên trong `--wait` giây (mặc định 90) hoặc thoát giữa chừng → in 50 dòng log cuối của plugin và thoát 1. Cổng bận → thoát 1 với "Cổng <n> đang bận; dùng --port/--app-port".
- `dxos init`: thư mục đích có tệp → thoát 1, không ghi gì.

## 6. Kiểm thử

**Đơn vị (web):**
- `pack-paths.test.ts`: các đường lõi mới trả `null`; `/officer/households/9/soil-health`, `/manager/households/x`, `/api/households`, `/api/farm/parcels` vẫn là chè; các test phủ thư mục và menu vẫn xanh.
- Route: `POST /api/farm/households` cho `manager` → 201, `accountant` → 403; `PUT` cho `accountant` → 403; `PUT` đổi `phone` của hộ có `keycloak_user_id` → 409 `HOUSEHOLD_PHONE_LOCKED`, đổi `address` của cùng hộ → 200; HTX `ST` (không gói) đọc và tạo được, `GET /api/households` của `ST` vẫn 403 `PACK_NOT_ENABLED`. Test hiện có đổi hay thêm: `tenant-routes.test.ts` thêm hàng `POST households` với vai `manager` (các hàng 403/NO_HTX/401 của `officer` giữ nguyên); `tenant-isolation.test.ts` (`PUT` bởi `officer`) giữ nguyên; `role-menus.test.ts` đổi như §4.1; `pack-paths.test.ts` thêm các đường lõi. Lý do mọi chỗ đổi là vai và menu, không phải luật gói.
- Giao diện: `HouseholdManager` với `tea=false` không có ô thửa, diện tích, liên kết chi tiết, có nút Sửa; với `tea=true` như cũ cộng nút Sửa. `MemberList` với `tea=false` không gọi `/api/farm/households`, không có cột thửa (bảng và CSV). `officer-summary.test.tsx` dựng `HouseholdManager` không truyền prop: đổi thành `tea` và `role="officer"` (kỳ vọng liên kết "Xem chi tiết" tới `/officer/households/h1` giữ nguyên). `member-list.test.tsx` và `members-roles.test.tsx` truyền `tea`.

**Đơn vị (CLI, `platform/cli/tests/`):**
- `test_sdk.py`: `init` cho ba mẫu ra đúng tệp, không còn chỗ giữ `__…__`, `validate` và `reuse` đạt; từ chối id sai, id dành riêng, thư mục có tệp, thiếu `--publisher`; `validate` ngoài repo dùng `sdk_data` (đổi `cwd` sang thư mục tạm); `reuse` báo lỗi tệp thiếu header, cảnh báo `.json` không có `.license`, cảnh báo mục `**` của `REUSE.toml` cha; `reuse` trong một git work tree dùng `git ls-files` (tệp bị `.gitignore` không bị đếm, tệp mới chưa theo dõi bị đếm) và ngoài work tree bỏ qua `.venv`, `vendor`, `node_modules`, `dist`, `build`, thư mục ẩn; `validate` với cwd có `apps/web/package.json` giả vẫn dùng `sdk_data`; `import dxos_cli.sdk` khi chặn `psycopg`.
- `test_devserver.py`: từ chối host khác `127.0.0.1`; token có đúng claim; route công khai không có `Authorization`; vai không nằm trong route → 403; xoá header Acting/Requested của trình duyệt; `Host` lạ → 403; yêu cầu có `Sec-Fetch-Site: cross-site` → 403; POST có `Origin` lạ → 403; route khớp bằng `covers()` (tiền tố không theo ranh giới đoạn như APISIX); dừng thì cả nhóm tiến trình con chết (tiến trình cháu không giữ cổng); `/api/internal/apps/core/…` → 501; chạy mẫu Python thật trên cổng tạm, `/_dxos/health` 200 và trang có mã HTX.
- `scripts/sdk-sync.sh --check` trong bước "SDK Data Check".

**Đơn vị (plugin Go, chạy ở "Mini-app Unit Tests"):**
- Vải: `phiClearOn` (không phun, phun đã huỷ, nhiều lần phun lấy max, đúng ngày `phi_until` được thu, **lần phun có `sprayed_on` sau ngày thu vẫn chặn**); cửa sổ ngày (`harvested_on` ngoài [hôm nay − 3, hôm nay] và `sprayed_on` ngoài [hôm nay − 7, hôm nay] bị từ chối, ở route form lẫn route actor, biên đúng ngày thì qua); luật "phun ghi sau lô" đánh dấu đúng lô (kể cả lô thu trước ngày phun), huỷ lần phun gỡ cờ và ghi `PHI_BREACH_CLEARED`; nông dân chỉ ghi cho khối có `household_user_id` của mình; test văn bản câu SQL khẳng định cả ba đường (`POST /lots`, `POST /sprays`, `POST /sprays/{id}/void`) mở giao dịch và `SELECT … FOR UPDATE` dòng `orchard_blocks` trước khi đọc lần phun hoặc lô (chạy trong CI; phần khoá thật trên Postgres chỉ chạy trong `store_pg_test.go` khi có `LYCHEE_TEST_DB_URL`, nên không có trong CI: giới hạn đã biết); gỡ lô khỏi lô xuất `OPEN`, lô trong lô xuất `CLOSED` không đổi được; đóng lô xuất khẩu (rỗng, có lô vi phạm, `US`/`AU` thiếu chiếu xạ, `JP` không cần); mã lô; payload sự kiện gộp theo hộ và dưới 4096 byte; route kiểm `phi_clear`; route actor dùng `Requested-By`, thiếu header → 400, vi phạm cách ly → 409; `phi-watch` chỉ gợi ý khối hết cách ly ngày mai; thẻ bảng số liệu; helper claims (chép test của `shrimp-farm`).
- Lúa: sáu mốc từ ngày sạ và thời gian sinh trưởng (80, 95 và 150 ngày; tăng ngặt); CHECK luân canh; cửa sổ ngày của số đo, vật tư và lô; nông dân chỉ ghi cho thửa của hộ mình; vụ `CLOSED` từ chối gieo sạ, vật tư, lô mới; số đo thứ hai cùng ngày → 409; `plot_awd` (thửa không AWD, đã đo hôm nay); `season-watch` (mốc trong 2 ngày, bỏ mốc đã làm); payload sự kiện; ảnh AWD đi qua `files` (fake core).
- Test kho Postgres viết như `store_pg_test.go` của `shrimp-farm` (bỏ qua khi thiếu `LYCHEE_TEST_DB_URL`/`RICE_TEST_DB_URL`, như hiện nay); phần CSDL được smoke trên stack phủ.

**Smoke và trình duyệt:** như §4.6. Job `sdk-quickstart` như §4.2.

**Kiểm cuối cho DoD bốn ngành:** bước 4 của job mới `sector-acceptance` (sau ba lần seed ST, LN, MX và hai truyện vải, lúa; không phải job `browser-store`): truy vấn `platform.app_enablements` và khẳng định `shrimp-farm` → `ST`, `lychee-orchard` → `LN`, `rice-coop` → `MX`, mỗi app chỉ một HTX; `TC`, `LB` còn `tea-core`. Truyện TC ở job `browser-core` và truyện ba ngành chạy trên cùng một lõi trong cùng lượt CI.

**Mọi bước:** test hiện có của TC và LB xanh; `make lint` sạch (kể cả `sdk-sync --check`); REUSE và gitleaks xanh.

## 7. Nghiệm thu

1. HTX không có `tea-core` (`ST`, `LN`, `MX`) có mục **Nông hộ** cho manager và officer, tạo, sửa, xem danh sách hộ; không thấy số thửa, diện tích hay trang chi tiết chè. `TC`, `LB` giữ nguyên trang nông hộ có thửa và mọi test cũ xanh.
2. `pip install` gói `dxos-cli` từ thư mục ngoài repo, `dxos init` ra khung Python, Node, Go; mỗi khung qua `dxos validate`, `dxos reuse` và test của nó.
3. Job `sdk-quickstart` xanh cho cả ba mẫu (và chân Python 3.11), mỗi mẫu dưới 300 giây cho `init → validate → dev → health` từ một `dxos-cli` đã cài, rồi `docker build` và container chạy trả `/healthz` 200.
4. `dxos dev` chỉ nghe ở `127.0.0.1`, tự in cảnh báo chỉ dùng khi phát triển, từ chối `Host`, `Origin` và `Sec-Fetch-Site: cross-site` lạ (test đơn vị).
5. `dxos reuse` báo lỗi tệp thiếu header trong một thư mục mà `reuse lint` của repo vẫn cho qua (test đơn vị), và in cảnh báo về mục `**`.
5a. Sau mỗi lần gắn thẻ, danh sách kiểm sau phát hành chạy `pip install` từ thẻ git rồi `dxos init` và `dxos validate` (không phải bước CI; §8).
6. `lychee-orchard` cài cho `LN`: lô thu từ khối còn cách ly bị từ chối có lý do, kể cả khi ghi lùi ngày thu hoặc khi có lần phun ngày sau ngày thu (smoke, trình duyệt, test đơn vị); lô xuất khẩu `US` không đóng được khi thiếu hồ sơ chiếu xạ; đóng lô ghi kiểm toán và phát `app.lychee-orchard.export_batch.closed`.
7. `record_harvest_lot` và `notify_phi_ending` có `food_safety: true` và `risk: medium`: không tự chạy, không vào lô, không vào "Duyệt cả chiến dịch" (lớp chính sách Giai đoạn 3; test khẳng định khoá trong manifest).
8. `rice-coop` cài cho `MX`: lịch sáu mốc từ ngày sạ; số đo AWD một lần mỗi ngày, có kiểm toán; thửa lúa–tôm hiện mã ao tham chiếu; lô thu phát `app.rice-coop.harvest_lot.recorded`.
9. Bốn ngành (chè `TC`/`LB`, tôm `ST`, vải `LN`, lúa `MX`) chạy trên cùng một lõi trong cùng lượt CI; mỗi plugin ngành chỉ bật cho HTX của nó (bước kiểm cuối của job `sector-acceptance`).
10. `make demo-up` dựng cả bốn ngành; chín tài khoản `_st`, `_ln`, `_mx` đăng nhập được.
11. Không tệp nào của PR #173 ngoài bảng §4.7 bị sửa; không sửa `demo-cooperatives.ts`, `seed.ts`, `db-integration.sh`, `test_smoke_scripts.py`.

## 8. Chia việc

Mọi việc làm đổi hành vi mang tài liệu của nó trong cùng commit: `docs/miniapps.md`, `docs/api-contract.md`, `docs/rules-and-limits.md`, `docs/dev-setup.md`, README của plugin, `DEPENDENCIES.md` (mục cho hai plugin: `pgx/v5` MIT; mục gói `dxos-cli`). Mỗi bản phát hành có CHANGELOG và khối nâng cấp/lùi trong README. **Danh sách kiểm sau phát hành** (thêm vào phần quy trình phát hành trong `docs/dev-setup.md`, nhiệm vụ 3): sau khi gắn thẻ `vX.Y.Z`, trong venv sạch chạy `pip install "dxos-cli @ git+https://github.com/maiychrus25/OpenCoop-DX-OS@vX.Y.Z#subdirectory=platform/cli"`, rồi `dxos --version`, `dxos init demo --template python --publisher x` và `dxos validate demo`; lỗi thì sửa và phát hành bản vá.

| Việc | Nội dung | Phụ thuộc | Phát hành |
|---|---|---|---|
| 1 | Trang Nông hộ dùng chung: `pack-paths.ts` (ngoại lệ lõi), `role-menus.ts`, vai của `POST`/`PUT`, trang `/manager/households`, `HouseholdManager` (`tea`, `role`, Sửa), `MemberList` (`tea`), test đơn vị, truyện `households-core.spec.ts` (desktop, mobile, sáng, tối), sửa `UpdateHouseholdUseCase` (khoá số điện thoại), `household.add` của Telegram; tài liệu `api-contract`, `rules-and-limits` (mục smoke households nằm trong `smoke-sectors.sh` của việc 5) | — | 1.39.0 |
| 2 | Gói `dxos-cli`: `pyproject.toml`, `sdk_data` + `scripts/sdk-sync.sh` + `make sdk-sync` + kiểm trong `make lint` và CI, fallback schema/phiên bản, `cmd_validate` sang `sdk.py`, `dxos init` với ba mẫu, `dxos validate`, `dxos reuse`, mục `REUSE.toml` cho thư mục mẫu, `test_sdk.py` | — | — |
| 3 | `dxos dev` (`devserver.py`, `test_devserver.py`) + job `sdk-quickstart` (gồm build image và chạy container) + danh sách kiểm sau phát hành + viết lại `docs/miniapps.md` §9 thành "Năm phút với `dxos`" (giữ `hello` làm bài đọc; chuyển khối Go `:712-774` thành trỏ tới mẫu Go) + khối SDK trong README | 2 | 1.40.0 |
| 4a | `lychee-orchard`, phần 1: `go.mod`, migration, `Store` và bản pgx, hàm thuần (`phiClearOn`, cửa sổ ngày, mã lô, đóng lô xuất khẩu), test đơn vị và test văn bản SQL, dòng CI unit + `go.sum` cache | — | — |
| 4b | `lychee-orchard`, phần 2: máy chủ, helper claims, trang và route người dùng, kiểm toán và sự kiện, README | 4a | — |
| 4c | `lychee-orchard`, phần 3: manifest `agent` (hành động, worker `phi-watch`, route kiểm `phi_clear`), bảng số liệu, `seed-demo`, test | 4b | — |
| 5 | Demo `LN`: `ln-htx.sql`, realm, `dxos demo accounts`, `seed-lychee.sh`, đích Makefile, `demo-up`, `smoke-sectors.sh` (mục households và vải), job `sector-acceptance`, truyện trình duyệt vải, `test_sector_demos.py` (phần LN), `test_realm_policy.py`, dòng bảng README và `docs/miniapps.md` | 1, 4c | 1.41.0 |
| 6a | `rice-coop`, phần 1: như 4a (hàm thuần: sáu mốc, cửa sổ ngày, mã lô) | — | — |
| 6b | `rice-coop`, phần 2: như 4b, thêm ảnh AWD qua `files` | 6a | — |
| 6c | `rice-coop`, phần 3: như 4c (hành động `record_water_level`, `notify_stage_due`, worker `season-watch`, route kiểm `plot_awd`) | 6b | — |
| 7 | Demo `MX`: như việc 5 cho lúa (mục lúa của `smoke-sectors.sh`, truyện lúa, bước kiểm bốn ngành trong job `sector-acceptance`) | 1, 5, 6c | — |
| 8 | Nghiệm thu: đo thời gian `sector-acceptance` và chỉnh `timeout-minutes`, `git merge-tree` thử với #173, sửa dòng Epic 4.1 của roadmap, rà tài liệu (dòng Trạng thái của spec này, roadmap Phase 4 Epic 4.1 và 4.2, ghi chú sau phát hành), `make demo-up` thử trên stack sạch | 1–7 | 1.42.0 |

Việc 1, 2, 4a, 6a làm song song được; 4a→4b→4c và 6a→6b→6c nối tiếp. Việc 5 và 7 sửa chung `dxos`, realm, `Makefile`, `ci.yml` nên chạy nối tiếp (5 rồi 7). Mỗi việc 4 và 6 cỡ `shrimp-farm` 0.2–0.3 nên đã tách làm ba phần, mỗi phần một chu kỳ implement-và-review; tách không đổi mốc phát hành.

## 9. Các điểm đã tự quyết và các điểm báo chủ dự án (xem lại sau)

### 9.1 DDL

Toàn bộ DDL mới nằm trong schema riêng của plugin (§4.4, §4.5). Không bảng lõi mới, không cột lõi mới, không quyền Hasura mới. Hộ của HTX mẫu được thêm bằng SQL vào `core.households` có sẵn.

### 9.2 Vai trò

| Việc | Ai |
|---|---|
| Xem, tạo hộ ở trang Nông hộ | `manager`, `officer` (tạo: trước đây chỉ `officer`) |
| Sửa hộ | `manager`, `officer`; `farmer` chỉ hộ mình (như cũ); `accountant` không; số điện thoại của hộ đã nối tài khoản không ai sửa được (409) |
| Khối vườn, thửa, vụ, danh mục thuốc (kể cả bật/tắt `approved`), lô thu | ghi: `officer`, `manager` |
| Nhật ký phun, vật tư, số đo AWD | `officer`, `manager` (mọi khối, thửa của HTX); `farmer` chỉ khối, thửa có `household_user_id` là của mình |
| Huỷ dòng phun, đóng lô xuất khẩu | `manager` (nông dân không huỷ dòng của mình) |
| Duyệt `record_harvest_lot`, `notify_phi_ending` | `officer`, `manager`; không tự duyệt (rủi ro `medium`, luật Giai đoạn 3) |
| Duyệt `record_water_level`, `notify_stage_due` | `officer`, `manager`; tự duyệt được (low, không `money`, không `food_safety`) |

### 9.3 Các quyết định

1. **Không gói ngành cho vải và lúa; giữ như `shrimp-farm`.** Gói chỉ có nghĩa khi lõi giữ trang, API hay agent riêng của ngành để chặn (như chè: `TEA_PAGES`, `TEA_API`, A1–A5); hai ngành mới không có dòng mã nào trong lõi. Thêm gói buộc mỗi ngành mới một bản lõi (`PACK_IDS` viết cứng), trái mục tiêu "không sửa lõi". Không gói còn cho một HTX chạy nhiều ngành cùng lúc (HTX lúa–tôm bật cả `rice-coop` và `shrimp-farm`). Xét lại khi một ngành cần trang hay agent trong lõi.
2. **Trang Nông hộ dùng chung bằng danh sách ngoại lệ đường dẫn**, không đổi tên thư mục API hay tách route mới: thay đổi nhỏ nhất giữ mọi nơi gọi của chè. Chi tiết hộ có thửa vẫn là trang chè.
3. **API nông hộ giữ hình dạng trả về**; giao diện ẩn trường chè khi HTX không có `tea-core`.
4. **Manager được tạo hộ**, vì HTX nhỏ có thể không có cán bộ; **accountant không được sửa hộ** vì route thành lõi.
5. **SDK là gói pip `dxos-cli` từ `platform/cli`, không là script rời.** Lý do: `jsonschema` có phụ thuộc biên dịch, không đóng vào một tệp được; mã kiểm manifest đã nằm ở đây, nên một cài đặt duy nhất cho CLI vận hành và SDK. Cài từ thẻ git của repo công khai; không đăng PyPI. Dữ liệu cần ngoài repo (schema, CSS, phiên bản lõi) là bản chép có kiểm bằng `make lint`.
6. **`./dxos` bash không đổi.** Lệnh SDK là `dxos` của gói pip; `./dxos validate` vẫn qua Docker để không đổi hành vi vận hành.
7. **Không tạo module Go dùng chung.** Mỗi plugin chép helper của `shrimp-farm` như dragon-fruit đang làm; mẫu Go của SDK là bản rút gọn. Một module dùng chung là trừu tượng mới cần quy trình phát hành riêng; xét khi có plugin Go thứ năm.
8. **`dxos dev` không giả lập agent, actor, dịch vụ lõi hay Hasura**: chỉ đường người dùng, đủ cho DoD và trang của mẫu. Dịch vụ lõi trả 501 rõ ràng.
9. **Duyệt tiền và `accountant` làm người duyệt không thuộc giai đoạn này**: không plugin mới nào có hành động `money`. Làm cùng hành động `money: true` đầu tiên (nhiều khả năng của `coop-finance`), bằng spec riêng.
10. **Plugin ngành phát sự kiện mà `coop-finance` và `coop-ledger` có thể nhận**, không "cắm vào" chúng: cùng mã hộ (`core.households.id`) và sự kiện lô đúng khuôn (mã hộ, kg, không tiền). Nối sự kiện vào sổ cần plugin nhận được sự kiện, ngoài phạm vi và là bước sau (§9.4).
11. **`notify_phi_ending` cũng là `food_safety`**, `risk: medium`: lời báo "hết cách ly" cho phép hộ bắt đầu thu, nên rơi vào bất biến ADR 0006 về ngày cách ly. Vải vì vậy không có hành động nào tự chạy.
12. **Chiếu xạ chỉ ghi, chỉ bắt buộc cho `US`, `AU`, không kiểm ngưỡng liều**: ngưỡng theo nước nhập khẩu chưa xác minh từ nguồn chính thức; không đoán. Danh sách thị trường cần chiếu xạ là hằng số trong code và CHECK, sửa được ở bản sau.
13. **Phun ghi sau lô không bị từ chối**: ghi đúng sự thật, đánh dấu lô vi phạm (mọi lô của khối có `sprayed_on + phi_days > harvested_on`, kể cả lô thu trước ngày phun: khoá thận trọng, quản lý xử lý), ghi kiểm toán, chặn lô đó khỏi xuất khẩu; huỷ lần phun tính lại cờ.
14. **AWD chỉ ghi số đo và ảnh, có kiểm toán**; không cảm biến, không tính carbon. Ảnh trong đề xuất từ tin nhắn không chuyển vào số đo (hợp đồng actor chưa mang tệp).
15. **Lúa không có khoá cách ly ở bản 0.1.0**; nhật ký vật tư ghi thuốc nhưng không chặn thu. Thêm khi có yêu cầu thị trường.
16. **Liên kết lúa–tôm chỉ là mã chữ** (`shrimp_pond_code`, `shrimp_season_code`), không kiểm với `shrimp-farm`.
17. **HTX mẫu mới chỉ nằm trong SQL demo và realm**, không trong seed gốc, để không chạm bốn tệp của PR #173. Mã `LN`, `MX`; điện thoại `09005…`, `09006…`; id farmer cố định `…c1`, `…d1` để hộ của nông dân mẫu nối sẵn tài khoản.
18. **Không tách `export-compliance`** (gợi ý trong spec dragon-fruit): PR đó chưa gộp. Xét lại sau khi #173 gộp, khi đã có hai khoá cách ly để so.
19. **Dữ liệu mẫu theo ngày chạy**, nên vải có lô vào tháng 12; đổi lại luôn có ca khoá cách ly và ca nhắc cho buổi trình diễn và CI.
20. **Thời gian DoD đo `init → validate → dev → health` từ một `dxos-cli` đã cài**, không đo `pip install` (clone repo ~118 MB, đi qua danh sách kiểm sau phát hành, §8), không đo cài Python, Node, Go (dev ngoài đã có công cụ). Gói pip dùng khoảng phiên bản tương thích (`>=x.y,<major kế`), `requirements.txt` của image vẫn ghim chính xác.
21. Ngày bắt đầu: sau khi 1.38.0 (nghiệm thu Giai đoạn 3) phát hành; nếu số bản trước đó đổi, các bản ở §8 dời theo; thẻ trong lệnh `pip install` sinh từ `core-version.txt`.
22. **Khoá cách ly nằm trong mã Go dưới khoá dòng khối, không có CHECK ở CSDL** (CHECK không đọc được bảng khác). Cửa sổ ngày: `harvested_on` ∈ [hôm nay − 3, hôm nay], `sprayed_on` ∈ [hôm nay − 7, hôm nay]; khoá tính mọi lần phun chưa huỷ bất kể ngày phun. Với lúa (tự quyết, cùng tinh thần, chặt hơn không cần vì không có khoá): `measured_on` ∈ [hôm nay − 3, hôm nay]; `applied_on` và `harvested_on` ∈ [hôm nay − 7, hôm nay].
23. **Nông dân chỉ ghi cho khối, thửa có `household_user_id` của mình**; `officer`, `manager` ghi mọi khối, thửa. Khối, thửa chưa gắn hộ có tài khoản thì nông dân không ghi được.
24. **Số điện thoại của hộ đã nối tài khoản không sửa được** (API 409 `HOUSEHOLD_PHONE_LOCKED`, biểu mẫu vô hiệu ô), vì nó là khoá nối hộ với tài khoản và khoá cột "Số thửa".
25. **Route kiểm dùng ngày của `Requested-At`** như route hành động (thiếu header hợp lệ thì hôm nay); vai chấp nhận ở route kiểm của plugin là mọi vai starter cộng `accountant`.
26. **Mã lô**: `<mã khối>-<YYMMDD>-<n>` (vải), `<mã thửa>-<YYMMDD>-<n>` (lúa), duy nhất trong HTX; `n` đếm rồi thử lại khi trùng khoá chính. Mã lô xuất khẩu vải vẫn `<HTX>-XK-YYYYMMDD-<n>`.
27. **Hồ sơ chiếu xạ** ghi, sửa được khi lô xuất `OPEN`, không sửa khi đã đóng; lô thu gỡ khỏi lô xuất `OPEN` được; lô xuất đã đóng bất biến bằng luật trong mã (dưới khoá dòng), không trigger. Lô trong lô xuất đã đóng bị cờ vi phạm muộn: cờ hiện đỏ, kiểm toán ghi, không gỡ khỏi lô xuất, không thu hồi sự kiện đã phát.
28. **Danh mục thuốc**: `approved` bật/tắt bởi `officer`, `manager`; `phi_days` sửa được và chỉ ảnh hưởng lần phun ghi sau. **Vụ lúa `CLOSED`** chặn gieo sạ, vật tư, lô mới của vụ; **số đo AWD không sửa, không xoá** (giới hạn của 0.1.0, ghi trong README).
29. **`dxos dev`**: mặc định `--role manager`, `--htx DEV`, `--wait 90`; không nạp `.env`; dừng bằng SIGTERM cả nhóm tiến trình rồi SIGKILL sau 5 giây. **Mẫu Go** dùng `COPY go.mod go.sum* ./` (không phát hành `go.sum` rỗng). **`dxos reuse`** dùng `git ls-files --cached --others --exclude-standard` trong git work tree, duyệt cây có bỏ qua thư mục ẩn, `.venv`, `vendor`, `node_modules`, `dist`, `build` ngoài work tree.
30. **CI**: job mới `sector-acceptance` (smoke households, vải, lúa; hai truyện; kiểm cuối bốn ngành) và `sdk-quickstart` (kể cả `docker build` và chạy container mỗi mẫu, chân Python 3.11). `smoke-apps.sh`, `apps-smoke`, `browser-store` không sửa.

### 9.4 Điểm báo chủ dự án

1. **Lời roadmap Epic 4.1 đổi.** Roadmap ghi `lychee-orchard` và `rice-coop` "cắm chung vào `coop-finance` và `coop-ledger`". Giai đoạn này chỉ làm cho hai plugin ngành **phát sự kiện mà `coop-finance` và `coop-ledger` có thể nhận**; việc nối sự kiện vào hai plugin đó là bước sau (plugin chưa tự đăng ký nhận được sự kiện). Nhiệm vụ 8 sửa dòng Epic 4.1 của `docs/product-roadmap-v2.md` cho khớp. DoD (≥ 4 ngành, dưới 5 phút) không đổi về ý nhưng đổi cách đo như quyết định 20.
2. **Khoá cách ly vải thận trọng:** lô thu trước ngày của một lần phun ghi muộn cũng bị đánh dấu vi phạm (quyết định 13); quản lý thấy cờ và quyết định, không có thao tác gỡ cờ ngoài việc huỷ lần phun sai.
3. **Số đo AWD không sửa được** (quyết định 28) và bản 0.1.0 không có đường sửa nhầm.
4. **Hệ số mốc thời vụ lúa chưa xác minh** từ nguồn chính thức (§4.5).
5. **Ngưỡng liều chiếu xạ** chưa kiểm (quyết định 12) và **ngân sách thời gian của `sector-acceptance`** là ước tính đến khi nhiệm vụ 8 đo.


## Ghi chú sau triển khai

Giai đoạn 4 phát hành qua 1.39.0 (trang Nông hộ dùng chung), 1.40.0 (`dxos-cli`, job `sdk-quickstart`), 1.41.0 (`lychee-orchard`, HTX `LN`, job `sector-acceptance`) và 1.42.0 (`rice-coop`, HTX `MX`, nghiệm thu). Đường nâng cấp 1.38.x đến 1.42.0 nằm ở `docs/dev-setup.md`, "Nâng cấp từ 1.29.0 lên 1.42.0".

### Mục nghiệm thu → kiểm tra

Cột "Việc chạy" là job của `.github/workflows/ci.yml`: `test-unit` (jest), `db-integration` (có test Postgres của hai plugin qua `scripts/db-integration.sh`), `platform-units` (pytest `platform/cli/tests`, `platform/tests`, và `go vet`, `go test` của từng plugin), `browser-core`, `sdk-quickstart`, `sector-acceptance`. Dòng là dòng của tệp ở `dbc3076d`.

| # | Mục §7 | Kiểm tra đã có | Việc chạy |
| --- | --- | --- | --- |
| 1 | Nông hộ cho HTX không có `tea-core`; `TC`, `LB` giữ nguyên | `smoke-sectors.sh:95-127` (`manager_st` tạo hộ 201, `officer_st` thấy hộ, `GET /api/households?q=` 403 `PACK_NOT_ENABLED`, kế toán `TC` `PUT` 403, đổi số điện thoại hộ đã nối 409 `HOUSEHOLD_PHONE_LOCKED`); trình duyệt `households-core.spec.ts:56` (ST thêm, sửa, đọc hộ không cột thửa; danh sách thành viên ST không có cột) và `:94` (`officer_tc` vẫn thấy thửa và diện tích), mỗi bước desktop và mobile, sáng và tối; route `farm-households-roles.test.ts:81,90,97,103`, `farm-household-edit-routes.test.ts:44,63,79`. Test cũ của chè không sửa | `sector-acceptance`, `browser-core` (`ci.yml:560`), `test-unit` |
| 2 | `pip install dxos-cli` ngoài repo; `init` ra ba khung, mỗi khung qua `validate`, `reuse` và test của nó | `test_sdk.py:56` (ba khung, không còn placeholder), `:70` (test của chính khung qua với tên có ký tự đặc biệt), `:79`, `:88`, `:191` (bánh wheel mang dữ liệu gói); CI `ci.yml:1071-1074` chạy `init`, `validate`, `reuse` và test của khung từ `dxos-cli` đã cài trong venv sạch | `platform-units`, `sdk-quickstart` |
| 3 | `sdk-quickstart` xanh cho ba mẫu và chân Python 3.11, dưới 300 giây, rồi `docker build` và `/healthz` 200 | `ci.yml:1014-1091`: ma trận `python`, `node`, `go` cộng Python 3.11 (`:1025`), kiểm thời gian `elapsed -ge 300` (`:1086`), `docker run` rồi `wait_for …/healthz` (`:1091`) | `sdk-quickstart` |
| 4 | `dxos dev` chỉ nghe `127.0.0.1`, tự cảnh báo, từ chối `Host`, `Origin`, `Sec-Fetch-Site` lạ | `test_devserver.py:108` (mọi host trừ loopback IPv4 bị từ chối), `:147` (`Host` lạ), `:153` (cross-site trên mọi phương thức), `:159` (ghi cần `Origin` loopback hoặc không có), `:432` (từ chối đọc hết thân và đóng kết nối); `:333` chạy `dev` đầu cuối cho ba mẫu | `platform-units`, `sdk-quickstart` |
| 5 | `dxos reuse` báo lỗi tệp thiếu header ở nơi `reuse lint` cho qua, cảnh báo mục `**` | `test_reuse_check.py:25` (tệp thiếu header là lỗi dù `REUSE.toml` phủ `**`, và đúng một cảnh báo về `path = "**"`), `:36` (cảnh báo một lần cho nhiều thư mục), `:45` (không cảnh báo khi không có `REUSE.toml` cha) | `platform-units` |
| 5a | Danh sách kiểm sau khi gắn thẻ | Không có kiểm tra CI, đúng như §8: thẻ chưa có khi CI chạy. Danh sách nằm ở `docs/dev-setup.md`, mục "Phát hành"; người điều phối chạy sau khi gắn thẻ `v1.42.0` | (ngoài CI) |
| 6 | `lychee-orchard` cho `LN`: khoá cách ly kể cả ghi lùi ngày thu và phun sau ngày thu; lô `US` cần hồ sơ chiếu xạ; đóng lô ghi kiểm toán và phát sự kiện | Luật: `rules_test.go:18` (`phiClearOn`, gồm ca "phun sau ngày lô vẫn chặn"), `:83` (lô vi phạm); store: `sprays_test.go:65` (lần phun phủ lô cũ thì đánh cờ và ghi kiểm toán), `:84` (huỷ phun tính lại cờ), `lots_test.go:18,34,50`, `batches_test.go:49,72`; Postgres: `store_pg_test.go:84,163,291`; smoke `smoke-sectors.sh:179-184` (lô B2 trong thời gian cách ly 409, ghi lùi 4 ngày 400), `:197` (đóng lô `US` thiếu chiếu xạ bị từ chối), `:204-210` (cờ vi phạm rồi huỷ phun), `:214-215` (`EXPORT_BATCH_CLOSED` và `app.lychee-orchard.export_batch.closed`); trình duyệt `lychee-orchard.spec.ts:157,161,165,189` | `platform-units`, `db-integration`, `sector-acceptance` |
| 7 | `record_harvest_lot` và `notify_phi_ending` có `food_safety: true`, `risk: medium`, khoá trong manifest | `seed_test.go:76` (`TestManifestDeclaresTheActionsAsFoodSafetyMedium`: hai hành động đúng tên, mỗi cái có `food_safety: true`, `risk: medium`, `money: false`); lớp chính sách của lõi: `evaluate-policy.test.ts:82`, `eligibility.test.ts:44`, `batch-decide.test.ts:84`, `app-action-catalog.test.ts:128` | `platform-units`, `test-unit` |
| 8 | `rice-coop` cho `MX`: lịch sáu mốc, một số đo AWD mỗi ngày có kiểm toán, thửa lúa–tôm có mã ao, lô thu phát sự kiện | Lịch: `rules_test.go:15,29`, `seasons_test.go:33` (sáu mốc mỗi gieo sạ); AWD: `water_test.go:21,43` (số đo kiểm toán một lần, lần hai 409), `store_pg_test.go:95`; ao: `plots_test.go:72` (liên kết "Luân canh với ao A1"), `store_pg_test.go:443`, trình duyệt `rice-coop.spec.ts:123`; lô: `lots_test.go:18`, `store_pg_test.go:301`; smoke `smoke-sectors.sh:282-288` (số đo lần hai 409, `AWD_RECORDED` từ `app:rice-coop`, nông dân khác hộ 403), `:292-298` (vụ đóng 409, lô vụ mở 303, `RICE_LOT_RECORDED` và `app.rice-coop.harvest_lot.recorded`); trình duyệt `rice-coop.spec.ts:139,143,147,176` | `platform-units`, `db-integration`, `sector-acceptance` |
| 9 | Bốn ngành trên một lõi trong một lượt CI, mỗi plugin chỉ bật cho HTX của nó | Bước "Four Sector Check" (`ci.yml:1181`): `platform.app_enablements` đúng `lychee-orchard\|LN`, `rice-coop\|MX`, `shrimp-farm\|ST`, và `TC`, `LB` giữ `tea-core`; trong smoke `enabled_for` từng plugin (`smoke-sectors.sh:148`, `:253`) và app ở chế độ app với `X-Dxos-Htx TC` bị 403 (`:173`, `:276`); test tĩnh `test_sector_demos.py:186` | `sector-acceptance`, `platform-units` |
| 10 | `make demo-up` dựng bốn ngành; chín tài khoản đăng nhập được | Đích Makefile và thứ tự trong `demo-up`: `test_sector_demos.py:83,177`; ba tài khoản mỗi HTX khớp giữa realm, `dxos`, SQL: `:65,159`, `test_realm_policy.py:24-29`; `sector-acceptance` chạy `seed-lychee.sh` và `seed-rice.sh` rồi hai truyện đăng nhập `manager_ln` và `manager_mx`. Chín tài khoản đăng nhập trên một stack sạch chưa kiểm: xem "Chưa chạy `make demo-up`" dưới | `platform-units`, `sector-acceptance` (một phần) |
| 11 | Giai đoạn 4 không sửa tệp nào của dragon-fruit | Lệnh dưới. Không có kiểm tra tự động (mục này là hồi tố, không phải hành vi) | (kiểm tay) |

Mục 11 đã sửa lời: PR #173 (dragon-fruit) vào `main` trước khi Giai đoạn 4 bắt đầu, nên §4.7 không còn điểm chèn chung và mục trở thành "Giai đoạn 4 không sửa tệp nào của dragon-fruit". Lệnh và kết quả (không in dòng nào):

```
$ git diff --name-only v1.38.0..HEAD -- miniapps/dragon-fruit
$ git diff --name-only v1.38.0..HEAD -- miniapps/dragon-fruit | wc -l
       0
```

Ba tệp khác mà bản gốc của mục 11 cấm sửa, `apps/web/prisma/demo-cooperatives.ts`, `apps/web/prisma/seed.ts`, `platform/tests/test_smoke_scripts.py`, cũng không đổi từ `v1.38.0` (`git diff --stat v1.38.0..HEAD` trên ba tệp không có dòng nào). `scripts/db-integration.sh` thì đổi: xem "Điểm khác spec", ý 9.

### Thời gian đo của `sector-acceptance`

Đã thay vào bảng ở §4.6 và `docs/dev-setup.md`. Lần chạy 46634870798, việc 142599230759 (xanh, đầu cuối của PR #186): 15 phút 15 giây từ bước đầu đến bước cuối (stack 10:30, smoke 2:13, ba seed 2:01, hai truyện 0:30). Lần chạy đầy đủ trước đó, chỉ hỏng ở bước SQL cuối, mất 13,2 phút. `timeout-minutes` từ 45 xuống 25 (15,3 × 1,5 = 22,9, làm tròn lên bội số của 5); tổng dưới 35 phút nên job không tách.

### Thử gộp (rebase rehearsal)

PR #173 đã vào `main`, nên thử với PR #184 (dragon-fruit sự kiện 5/5, đầu `c190e38f`, mở): `git merge-tree --write-tree origin/main c190e38f` và với đầu nhánh nghiệm thu này. Xung đột ở đúng hai tệp, cả hai là tệp nối thêm: `CHANGELOG.md` (hai khối `[Unreleased]` và đầu `[1.42.0]` cùng đứng đầu tệp) và `docs/timelines/2026-12-01.md` (cả hai thêm mục cuối ngày). Không có xung đột nào ở mã, ở `ci.yml`, `Makefile`, `dxos` hay realm; dòng kiểm tên của `dxos` (điểm xung đột dự kiến trước đây) không xung đột. Cách giải: giữ cả hai bên, mục của #184 đặt dưới `[1.42.0]` hoặc `[Unreleased]` tuỳ thứ tự gộp. Thông tin cho đồng đội; không sửa nhánh của #184.

### Chưa chạy `make demo-up`

Bước 5 của kế hoạch (`make demo-up` trên stack sạch, chín tài khoản đăng nhập) chưa chạy: Docker tắt trên máy này và không được bật, và không chạy trên stack của chủ dự án. CI đã chứng minh một phần: job `sector-acceptance` chạy `seed-shrimp.sh`, `seed-lychee.sh` và `seed-rice.sh` (chính các bước mà `demo-up` gọi), tạo tài khoản bằng `./dxos demo accounts`, và hai truyện đăng nhập `manager_ln` và `manager_mx` qua Keycloak. Còn lại cho chủ dự án: chạy `make demo-up OPENTEA_VERSION=1.42.0` trên một stack sạch rồi đăng nhập đủ chín tài khoản `_st`, `_ln`, `_mx` (mật khẩu theo mục "Tài khoản demo" của `docs/dev-setup.md`).

### Điểm khác spec

1. **Audit và sự kiện của plugin ghi ở chế độ app** (§4.4, §4.5): ghi với khoá của app, người ghi là `app:<id>` trong cột `source`, mã người trong `details` (`recorded_by_sub`, `voided_by_sub`, `changed_by_sub`, `closed_by_sub`). Lý do: web chỉ nhận token người dùng chuyển tiếp từ client `nextjs-web`, nên ghi bằng token của người gọi trả 401 (lần chạy `sector-acceptance` đầu tiên); `dragon-fruit` làm đúng như vậy. Danh sách hộ vẫn đọc bằng token người dùng (Hasura cần). Ảnh số đo AWD của `rice-coop` cũng giữ token người dùng và smoke không chạm tới (truyện và test plugin phủ).
2. **Sàn `requires.core`:** `lychee-orchard` `>=1.36.0`, `rice-coop` `>=1.38.0` (rice dùng `PUT /files/content` của lõi từ 1.38.0). Hai sàn đã nằm ở §4.4 và §4.5 (sàn của rice nâng từ 1.36.0 lên 1.38.0 sau rà soát phần 6b); ghi lại để khớp với `app.yaml`.
3. **Migration `002_stage_reminders.sql` của `rice-coop`** (cột `stages.reminded_on`): không có trong DDL của §4.5. Cần để `season-watch` chỉ nhắc một mốc đến khi đã gửi, không nhắc lại ba ngày liền; plugin chưa phát hành nên đi cùng `001` ở bản đầu.
4. **Chữ trên trang khối của vải:** "(còn cách ly)" cạnh ngày được thu từ (`templates/blocks.html:16`), không phải "còn cách ly đến" như §4.6. Chữ của mẫu được giữ theo quyết định của người điều phối; truyện và test khẳng định chữ thật.
5. **Kiểm tra `--purge` so các dòng tới `max(id)` lấy trước khi gỡ**, không so tổng: CLI không ghi kiểm toán khi gỡ nhưng một bộ ghi khác của stack sống thêm dòng trong lúc gỡ (lần chạy thấy 58 so với 57). Bất biến vẫn là "gỡ không xoá dòng nào", và dòng cũ bị xoá vẫn bị bắt.
6. **Mục 11 của §7 sửa lời** vì dragon-fruit vào `main` trước Giai đoạn 4 (xem trên).
7. **Smoke lúa thêm một khẳng định:** ghi lô cho vụ đóng `HT26` trả 409 (spec chỉ nêu lô vụ mở). Smoke vải thêm cờ vi phạm (lần phun hôm nay trên B1 đánh cờ lô, đóng lô bị từ chối, huỷ phun xoá cờ) ngoài các ca spec nêu.
8. **Tên hộ của HTX `MX`** (và địa chỉ) là dữ liệu demo do người làm chọn, không phải do spec chốt.
9. **`scripts/db-integration.sh` đổi** (+45 −1): chạy test Postgres của hai plugin (`LYCHEE_TEST_DB_URL`, `RICE_TEST_DB_URL`). Mục 11 gốc cấm sửa tệp này theo cách tránh #173; Postgres của `db-integration` nằm trong chính script nên không có chỗ nào khác để nối; #173 đã vào `main` nên không còn xung đột. `go vet` và `go test` của hai plugin chạy ở `platform-units` (`ci.yml:393-394`).
10. **Vị trí job `sector-acceptance`** nằm sau `sdk-quickstart` (cuối `ci.yml`), không "ngay trước" như §4.6; không ảnh hưởng gì.
11. **Giới hạn `timeout-minutes`** 25 thay vì 45 (xem trên); bước seed đặt tên "Seed Rice Coop Demo For MX", không phải "Seed Rice Demo For MX".

### Chưa kiểm

- Khoá hàng khối (PHI) dưới tải song song thật ngoài test Postgres: `TestPGConcurrentSprayAndLotNeverEscapeTheFlag` (`store_pg_test.go:163`) chạy ở `db-integration`, nhưng không có kiểm tra tải nhiều tiến trình trên stack đầy đủ.
- Các hệ số mốc sinh trưởng (S+20, S+N−50, S+N−30, S+N−15) là giả định nông học của người thiết kế, chưa có chuyên gia lúa xác nhận (§4.5).
- Giới hạn liều chiếu xạ: plugin chỉ kiểm có đủ bốn trường hồ sơ (cơ sở, ngày, liều kGy, số giấy chứng nhận), không kiểm liều so với giới hạn của thị trường đích.

### Sửa sau review cuối

Ba người rà soát cả giai đoạn (lõi và SDK, vải, lúa); người điều phối chọn mười mục sửa trước khi gắn thẻ 1.42.0: F1 mẫu Node trả 400 khi dòng yêu cầu không phân tích được (trước đó sập tiến trình), F2 test chéo HTX cho `PUT /api/farm/households/[id]` (404, không ghi), F3 NaN và Inf bị từ chối ở liều phun và liều chiếu xạ, F4 lô vi phạm trong lô xuất đã đóng được ghi tên lô xuất vào kiểm toán và báo cán bộ, quản lý, F5 kiểm toán `SPRAY_PRODUCT_CHANGED` và `IRRADIATION_RECORDED` (các sửa khối khác không kiểm toán: không phải an toàn thực phẩm), F6 kiểm số và ngày trước khi ghi (int4, liều làm tròn về 0, ngày chiếu xạ ngoài 2000–2100, kiểm khối trước kiểm toán), F7 README: hạn hook 2 giây và kiểm toán ghi vào lõi trước lúc commit, F8 ảnh AWD gọi ở chế độ app, lõi từ chối 4xx không bảo thử lại, một ảnh PNG trong smoke (route `files` của lõi nhận chế độ app: `requireAppCaller` không phân biệt chế độ), F9 mốc `SOWING` làm xong khi ghi gieo sạ và thẻ bảng số liệu đếm 7 ngày không tính `SOWING`, F10 mọi dòng lùi về bản trước khi một plugin có mặt bảo gỡ plugin đó trước. Trong đó F8 sửa lệnh phán quyết "ảnh giữ token người dùng" ở nhiệm vụ 6b: CI không bao giờ gửi ảnh nên không thể báo 401, quyết định phải đọc mã.

### Còn lại sau 1.42.0

Chưa sửa, ghi cho chủ dự án (mỗi dòng một việc):

- Lõi và SDK: `devserver.py` đọc thân `Transfer-Encoding: chunked` thành rỗng; `devserver.py` cho `Sec-Fetch-Site: same-site` và không kiểm `Origin` ở GET; `stop_process` gọi `killpg` cả khi tiến trình đã thu dọn; `sdk-quickstart` không kiểm cổng đã giải phóng sau khi dừng; `scaffold.init` để lại tệp khi thư mục có sẵn rồi lỗi; mẫu Python và Node không lọc `azp` và `htx_code` như mẫu Go; `db-integration.sh` đếm `--- PASS: TestPG` không neo đầu dòng; số dòng của bảng nghiệm thu trôi, tên mới là chuẩn.
- `lychee-orchard`: M3 (một hạn 2 giây cho cả vòng lời gọi lõi), M4 (nông hộ thấy cả khối và lần phun của hộ khác, trang khối ghi "Chưa đọc được" thay vì "Hộ khác"), M5 (câu "chưa thu được" khi ngày hết cách ly đã qua, từ "lõi" trong câu lỗi), M6 (bản nháp do kế toán khởi tạo không bị giới hạn theo chủ khối), M7 (`azp` không buộc với htx, giống shrimp-farm và dragon-fruit), M8 (test đua không khẳng định có tranh chấp thật, kiểm cách ly chéo HTX chỉ phủ `Lots` và `RecordLot`), M9 (`DeactivateBlock` im lặng khi sai mã, không chống nhấp đúp ở `POST /lots`, mỗi khối vài truy vấn `PhiClear`, lần phun huỷ khi không cờ lô nào thì không ghi kiểm toán).
- `rice-coop`: sửa mốc và đổi tên vụ khi vụ đã đóng; lưu mốc xoá `reminded_on` dù ngày không đổi; mục kiểm toán sống sót khi commit lỗi (đã nêu ở README, F7); đổi tài khoản của hộ không ghi kiểm toán; web cắt app ở 10 giây còn plugin cho 35 giây; smoke chưa có ca nông hộ ghi thành công trên thửa của mình; danh sách `/water` cắt ở 300 dòng không báo; `seed-rice.sh` đòi web chạy; `002_stage_reminders.sql` không có `IF NOT EXISTS`; ngày thu lô chưa so với ngày sạ.
