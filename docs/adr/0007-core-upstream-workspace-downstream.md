<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# ADR 0007: Core là upstream, Workspace v4 là downstream — repo chuẩn, nhánh tích hợp, di chuyển và rollback

- **Trạng thái:** Chấp nhận — Tech Lead duyệt 2026-12-03 (review độc lập đạt); chủ dự án đã quyết repo UI để công khai tạm và cho phép đẩy nhánh tích hợp; còn mở: ai khác commit vào repo UI.
- **Ngày:** 2026-12-03
- **Task:** WP01-02 (Master Plan v0.9, gói WP-01, PF-04, gate G0)
- **Kế thừa:** [ADR 0005](./0005-multi-tenant-tea-value-chain-dxos.md), [ADR 0006](./0006-opencoop-multi-coop-agentic-dxos.md)
- **Bằng chứng chính:** [WP01-01](../masterplan/wave0/WP01-01.md) (diff, bảng conflict, thứ tự giải quyết)

## Bối cảnh (Context)

Hiện có hai repository mang hai dòng phát triển lệch nhau:

- **Core:** `maiychrus25/OpenCoop-DX-OS`, baseline kiểm toán `0209a50a6d3339ab69e535b57a8da33923558bcf` (CI run 46931961190 xanh). Cơ sở tích hợp là **tag `v1.45.0`** = `ef44743eaedde3f33b994c3b6393e7eed6b46af3` (`git rev-parse v1.45.0^{}`; đối tượng tag có chú thích `2941b9f0`). `0209a50a` = `v1.45.0` cộng 2 commit chỉ có tài liệu (PR #211, timeline), nên run CI 46931961190 là của `0209a50a`, khác `v1.45.0` chỉ ở tài liệu.
- **Workspace v4:** `maiychrus25/OpenCoop-UI-Workspace`, nhánh `feat/opencoop-workspace-v4` tại `f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a` (version 1.44.0), chưa có run CI nào. UI `main` là `cd2c2bad51e9edb610f93f479541341ba538dbed`, CI run 46882171815 đỏ.

Số liệu từ WP01-01 (đều mức C, đọc bằng `git` trong bản sao scratch):

1. Tổ tiên chung (`git merge-base f74cd389 v1.45.0`, cùng kết quả với `0209a50a`) là `cd22f7833bdc30a3c00583505568b0601c1af70c` = tag `v1.44.0` (merge PR #203).
2. Từ tổ tiên, Core đi trước **66 commit đến `v1.45.0`** (68 commit đến `0209a50a`); v4 đi trước 6 commit (một commit trong đó là merge `4492e35b`). Quy mô đo đến `0209a50a`: Core 215 file (+6662/-618), v4 160 file (+18865/-911); diff thuần của v4 không có file nhị phân (`git diff --numstat cd22f783 f74cd389`).
3. 15 file bị chạm cả hai phía; `git merge-tree` cho **5 conflict văn bản** (`nav-items.tsx`, `role-menus.test.ts`, `domain/agent/strategy.ts`, `season-progress.ts`, `ProposalInbox.tsx`) và 10 file tự merge nhưng cần kiểm ngữ nghĩa. Chạy lại `git merge-tree --write-tree f74cd389 v1.45.0` cho cùng 5 conflict như với `0209a50a`.
4. Có **một lỗi build** sau khi tự merge: `manager/ai/page.tsx` còn dùng `isLabsEnabled()` nhưng import đã bị xóa (TS2304, `next build` lỗi); thêm trôi hành vi `labs` ở `AgentNavigation.tsx` (mức P).
5. Lỗi CI của repo UI không phải lỗi SPDX của Core: Builder Smoke dừng vì runner hết đĩa (`No space left on device`) trước bước smoke; các job Store and Apps và Platform Smoke quá thời gian. Lỗi SPDX của Core đã sửa ở `f6ab5edd` và đã nằm trong `v1.45.0`.

Nếu không chốt quyền sở hữu, mỗi bên sẽ phát hành một "bản" khác nhau và không thể nói một release candidate gồm commit nào. Master Plan yêu cầu "một release candidate duy nhất, có SHA và CI" ([09-Technical-Implementation.md](../masterplan/v0.9/09-Technical-Implementation.md) mục 1).

## Quyết định (Decision)

1. **Giữ hai repository, có chủ đích.** Một quyết định trước đó đã được chủ dự án duyệt để repo Core công khai `maiychrus25/OpenCoop-DX-OS` không chứa giao diện Workspace v4; giao diện nằm ở `maiychrus25/OpenCoop-UI-Workspace` (từng dự kiến riêng tư). **Quyết định của chủ dự án 2026-12-03: giữ repo UI ở chế độ PUBLIC tạm thời ("để public tạm")**; phải xem lại trước khi có bất kỳ dữ liệu khách hàng thật hoặc bí mật nào có thể đi vào repo đó. ADR này không đổi chế độ hiển thị của repo nào.
2. **Core là upstream và là nguồn sự thật duy nhất cho mã Core:** domain, API, schema/migration, giao thức plugin (manifest, CLI), agent, CI. Mọi thay đổi Core vào Core trước, qua PR + CI + tag phát hành. Repo UI không mang sửa đổi Core nào chưa có trong một tag Core. Commit lớp Workspace chỉ được sửa file của Core ở các **điểm móc Workspace** đã liệt kê; WP01-03 phải lập "danh mục mã chỉ-Workspace" (danh sách file và điểm móc) để kiểm điều này.
2a. **Ngoại lệ tạm cho plugin `org-hrm` và `org-erp`.** Hai plugin Go (mã, `app.yaml`, migration SQL, mục `go vet/test` trong CI) là mã giao thức plugin của Core nên về nguyên tắc thuộc Core theo quyết định 2. Tạm thời chúng ở lại repo UI như "plugin chờ đưa lên upstream" **cho đến khi WP14-01/02 quyết định build/integrate/defer** (Core issue #196 sở hữu chúng; đây là thời điểm hết hạn của ngoại lệ). Trong lúc chờ, không làm thêm việc `org-*` mới trong repo UI.
3. **Repo UI là downstream.** Nhánh tích hợp `integrate/core-<tag>` = tag Core + một commit "Workspace v4 layer" chứa lớp thay đổi chỉ-Workspace. Có thể **thêm commit sửa lỗi lên trên** commit lớp trên chính nhánh đó (nhánh đã publish không bị viết lại). Khi Core ra tag mới, nhánh mới nhận **một commit squash** = `git diff <tag cũ> <đầu nhánh cũ>` áp lên tag mới (không merge). Mã chỉ-Workspace (shell, component Workspace, Vitality, route/menu chỉ có ở v4) ở lại repo UI. Nhánh v4 cũ `feat/opencoop-workspace-v4` giữ nguyên, không đụng tới, làm lịch sử. `main` của repo UI cũng giữ nguyên (không fast-forward, không viết lại); nguồn phát hành là nhánh `integrate/core-<tag>`. Việc chuyển `main` của UI sang một nhánh tích hợp do chủ dự án quyết, sau lần CI xanh đầu tiên trên một nhánh tích hợp; đến lúc đó `main` và nhánh v4 cũ chỉ là lịch sử.
4. **Release candidate được định danh bằng cặp (Core tag/SHA, UI integration SHA) cùng image digest.** Release manifest ghi cả hai, thêm schema version, version plugin, feature flag, chế độ demo và môi trường (environment).
5. **Lần tích hợp đầu:** **không replay 6 commit của v4** (có merge commit `4492e35b`). Dựng nhánh `integrate/core-1.45.0` trong repo UI từ **tag Core `v1.45.0` (`ef44743e`)** rồi áp lớp thuần của v4 thành **một commit "Workspace v4 layer"** (lệnh ở mục Quy trình cho WP01-03), giải một lần 5 conflict cộng lỗi build, theo thứ tự của WP01-01:
   1. `strategy.ts` trước: nhận thiết kế mở `GoalKey`/`GOAL_KEY_PATTERN` của Core, diễn đạt lại mục tiêu Vitality trên nền đó (`VITALITY_GOAL_DEFS` xuất theo dạng `GoalDef`);
   2. `season-progress.ts` và vitality;
   3. `nav-items.tsx`, `role-menus.ts` và `role-menus.test.ts`;
   4. `ProposalInbox.tsx`;
   5. lỗi import ở `manager/ai/page.tsx` và trôi `labs` ở `AgentNavigation`: theo Core 1.45.0, xưởng không còn nằm sau `DXOS_LABS`.

   Vấn đề phía Core phát hiện khi tích hợp quay về Core bằng PR upstream.
6. **Cổng CI:** repo UI chạy đủ cổng chất lượng của Core cộng test UI riêng trên mọi nhánh tích hợp; phải xanh trước mọi lần deploy. Lỗi Builder Smoke do hết đĩa và việc kiểm SPDX (Core `f6ab5edd`, đã có sẵn trong `v1.45.0`) thuộc WP01-03. Lỗi CI đỏ do hết đĩa/quá thời gian là hạng mục hạ tầng của WP01-03 và **chặn deploy**. `manifest.schema.json` thuộc Core: bản tích hợp lấy bản của Core; kiểm các manifest `org-*` với nó, và kiểm các truy vấn trực tiếp của `api/vitality` với bảng Core 1.45.0, là việc kiểm của WP01-03.
7. **Di chuyển và rollback:** **Không thay đổi schema Core/Prisma** (WP01-01 F5: v4 không có migration Prisma, không đổi `schema.prisma`); migration SQL của plugin `org-*` đi theo ngoại lệ 2a. Nhu cầu schema phía UI về sau đi upstream vào Core. Lần tích hợp đầu đưa deploy từ Core 1.44 lên 1.45.0, kéo theo migration Core **chỉ tiến** (xem mục Rollback): rollback cặp image chỉ lùi image, CSDL ở lại schema mới; sao lưu trước deploy là bắt buộc. **Không bao giờ viết lại nhánh tích hợp đã publish**; mỗi tag Core tạo một nhánh mới.
8. **Ai làm:** Tech Lead sở hữu và điều phối việc tích hợp; phần thực thi giao cho một subagent DevOps (WP-01 liệt kê DevOps). Lần đầu push lên repo UI cần chủ dự án đồng ý, vì repo đó nằm ngoài repo Core.

### Quy trình cho WP01-03

1. Tạo nhánh: `git switch -c integrate/core-1.45.0 v1.45.0 && git merge --squash f74cd389` (3-way trên diff thuần; merge-base `cd22f783`; không có file nhị phân), rồi giải conflict và commit thành "Workspace v4 layer". Core đến repo UI qua remote `core`, chỉ lấy tag.
2. **Phiên bản:** version package/app giữ bằng version Core (`1.45.0`); hậu tố prerelease semver sẽ làm hỏng kiểm `requires.core >=1.45.0`. Tag image mang hậu tố `-ws<N>`.
3. Rà soát ngữ nghĩa 10 file tự merge: `lib/navigation/role-menus.ts`, `app/manager/layout.tsx`, `app/officer/layout.tsx`, `app/manager/ai/page.tsx`, `app/manager/ai/apps/page.tsx`, `app/manager/ai/apps/[id]/page.tsx`, `.github/workflows/ci.yml`, `README.md`, `README.en.md`, `docs/miniapps.md` (đường dẫn web nằm dưới `apps/web/src/` trừ ba file cuối và `ci.yml`).
4. Kiểm cụ thể: `next build` và typecheck (bắt lỗi TS2304 ở `manager/ai/page.tsx`); `./dxos validate` cho `org-hrm`, `org-erp` (cả hai khai `requires.core ">=1.38.0"`); giữ hai mục `org-*` trong `ci.yml` (`:367-368`, `:425-426` ở v4); lần chạy CI đầu tiên trên nhánh tích hợp; test hợp đồng Core/UI (PF-04); danh mục mã chỉ-Workspace (quyết định 2).

## Phương án đã cân nhắc

- **A. Merge v4 vào repo Core: bị loại.** Trái quyết định của chủ dự án giữ repo Core không chứa giao diện Workspace v4.
- **B. Giữ hai dòng phát triển lệch nhau: bị loại.** Không có release candidate duy nhất; mỗi lần Core ra tag, drift (hiện 66 và 6 commit đến `v1.45.0`) lại tăng, mà CI của UI chưa chạy trên v4.
- **C. Upstream/downstream: chọn.** Một nguồn sự thật cho Core, UI chỉ giữ phần riêng và có lớp commit được áp lên từng tag; cặp SHA truy được cả hai đầu, đúng nghiệm thu PF-04.

## Hệ quả (Consequences)

- **Tích cực:** một cặp SHA xác định mọi bản dựng; Core không bị UI kéo lệch; rollback là thao tác triển khai, không phải thao tác git.
- **Chi phí:** mỗi tag Core cần một nhánh tích hợp mới và một commit squash lớp; Tech Lead trở thành điểm nghẽn tích hợp; cần giữ danh mục "mã chỉ-Workspace" để tránh trôi dần mã Core sang repo UI.
- **Hai repo cùng công khai:** không thứ gì trong repo UI được chứa bí mật, dữ liệu khách hàng thật hoặc dữ liệu demo không phải dữ liệu tổng hợp (synthetic), đúng quy tắc của Core.
- **Chặn pilot ngoài demo:** màn đăng nhập v4 hiển thị tài khoản demo và mật khẩu demo `<giá trị cứng trong repo>` (`apps/web/src/app/(auth)/login/_components/login-form.tsx:20-31, 90`); phải xử lý ở WP01-04 (PF-05, demo so với runtime) và WP22 trước mọi môi trường không phải demo.
- **Cần làm tiếp:** WP01-03 tạo CI/staging cho nhánh tích hợp; WP01-04 xử lý mock/demo; cập nhật `docs/demo-and-qa.md` (mô tả 1.45.0) cho khớp route hai phía (PF-17).

## Rollback

1. Giữ mọi nhánh `integrate/core-<tag>` đã publish và image đã build; không xóa, không force-push.
2. **Cặp rollback** = (Core tag, UI SHA) cộng **bộ plugin và version** trong release manifest. Cặp đích của lần rollback đầu tiên: chưa có release manifest nào trước đó, nên ghi cặp đang chạy của bản deploy ailearn hiện tại (U: chưa biết SHA/tag, WP01-03 phải ghi lại trước khi deploy).
3. **Rollback cặp image chỉ lùi image; CSDL ở lại schema mới.** Lần tích hợp đầu lên 1.45.0 áp migration chỉ tiến `20261202150000_staff_tasks` và `08-agent.sql` (thêm `platform.staff_tasks` và `platform.chat_sessions.handoff_reason`), chạy bằng `prisma migrate deploy` (`apps/web/prisma/Dockerfile:10`); CHANGELOG 1.45.0 nói migration không đảo ngược. **Sao lưu CSDL trước deploy là bắt buộc.**
4. Lùi về 1.44.x không cần SQL (bảng/cột mới bị 1.44.x bỏ qua), nhưng phải gỡ trước 5 plugin yêu cầu core `>=1.45.0` (`coop-ledger`, `dragon-fruit`, `lychee-orchard`, `rice-coop`, `shrimp-farm`; CHANGELOG 1.45.0 mục Rollback) bằng `./dxos remove <app>` từ bản checkout 1.45.0. Ngoài CHANGELOG, Tech Lead bổ sung: xử lý mọi proposal `staff.task.create` đang mở trước khi lùi.
5. Hàng `staff_tasks` ghi dưới 1.45 vô hình với 1.44.x: đó là tình huống "mất/trùng" thuộc tiêu chí rollback. Tiêu chí rollback theo mục 6: quyền nghiêm trọng, toàn vẹn dữ liệu, PHI, tiền, mất/trùng, demo giả, hồi quy lớn ([09-Technical-Implementation.md](../masterplan/v0.9/09-Technical-Implementation.md) mục 6, kèm diễn tập restore).
6. Từ sau lần này, migration Core vẫn theo quy trình Core; phía UI không thêm migration Prisma. Diễn tập rollback thành công là một phần nghiệm thu PF-04 (QA-PF-04), thực hiện ở WP01-03.

## Rủi ro / phản biện

Các điểm dưới đây mâu thuẫn một phần với quyết định; chưa đổi quyết định, chờ Tech Lead xử lý.

- **R1. "Chỉ-Workspace" chưa sạch.** v4 chứa hai plugin Go `miniapps/org-hrm` và `miniapps/org-erp` (`app.yaml`, mã Go, migration SQL) và thêm chúng vào `go vet/test` của `.github/workflows/ci.yml` (WP01-01 F6, F2 #12). Theo quyết định 2 đó là mã Core (giao thức plugin, CI); Core có issue mở #196 "Triển khai 2 plugin Go FROM scratch (org-hrm & org-erp)". Cần đưa lên Core (PR) hoặc ghi rõ ngoại lệ trước khi tích hợp.
  - **Phán quyết:** ngoại lệ tạm 2a, hết hạn khi WP14-01/02 quyết định; không thêm việc `org-*` mới ở repo UI.
- **R2. "Không có thay đổi schema" chỉ đúng cho Prisma.** v4 có hai migration SQL của plugin: `miniapps/org-hrm/migrations/001_directory.sql`, `miniapps/org-erp/migrations/001_init.sql` (WP01-01 F5). Vì vậy quyết định 7 phải đọc là "không migration Prisma/schema Core"; nếu R1 đi upstream thì hai migration đi theo.
  - **Phán quyết:** quyết định 7 đã viết lại thành "không thay đổi schema Core/Prisma"; migration SQL `org-*` theo 2a.
- **R3. `manifest.schema.json` của v4 không có khối `strategy`** nên 5 manifest Core ở 1.45.0 không hợp lệ trên v4; còn `org-hrm`/`org-erp` (`requires.core >=1.38.0`) chưa qua validator `STRATEGY_CORE` của Core (WP01-01 F6, mức U). Tích hợp trên 1.45.0 giải được phía schema, nhưng hai manifest v4 cần kiểm lại.
  - **Phán quyết:** `manifest.schema.json` thuộc Core, bản tích hợp lấy bản của Core; kiểm manifest `org-*` là việc của WP01-03.
- **R4. `api/vitality` đọc DB trực tiếp** qua `PostgresOrganizationVitalityReader.ts` (v4). File này không đọc `staff_tasks`; nó đọc `platform.chat_sessions`, `platform.agent_proposals`, `platform.app_enablements`, `core.htx_profiles`, `core.htx_memberships` và các schema plugin (`app_tea`, `app_tea_shop`, `app_coop_ledger`, `app_org_hrm`, `app_org_erp`), có bảo vệ bằng `to_regclass` (WP01-01 F4, mức U cho việc khớp với Core 1.45.0; `platform.chat_sessions` đổi ở 1.45.0 do thêm `handoff_reason`).
  - **Phán quyết:** giữ mức U; WP01-03 kiểm các truy vấn này với bảng/cột Core 1.45.0.
- **R5. Lịch sử v4 có merge commit.** `4492e35b` là merge "combine OpenCoop Workspace v4 UI with v1.44.0 core" (cha: `85019459` và `cd2c2bad`). Rebase từng commit sẽ làm phẳng/bỏ merge commit và có thể lặp conflict theo từng commit, không chỉ 5 file của `merge-tree` (`git rev-list --count cd22f783..f74cd389` = 6, gồm cả merge này).
  - **Phán quyết:** không replay; dựng từ tag `v1.45.0` (`ef44743e`) và áp một commit lớp (quyết định 3 và 5); nhánh v4 cũ giữ nguyên làm lịch sử.
- **R6. Số phận `main` của UI.** UI `main` (`cd2c2bad`) là tổ tiên của v4 và chỉ khác base ở 3 file README/logo (WP01-01 F1); `main` đang đỏ vì runner/thời gian, không vì mã. Cần chọn một lần: `main` của UI sẽ được tiến lên nhánh tích hợp (fast-forward) hay giữ nguyên.
  - **Phán quyết:** `main` của UI giữ nguyên; nguồn phát hành là nhánh tích hợp; chủ dự án quyết việc chuyển `main` sau lần CI xanh đầu tiên (quyết định 3).
- **R7. Hết đĩa và quá thời gian chưa rõ nguyên nhân gốc** (Store and Apps, Platform Smoke vượt 40/45 phút trên UI so với 30m22s/26m49s ở Core, WP01-01 F7c, mức U). Quyết định 6 ("phải xanh trước khi deploy") có thể bị chặn bởi hạ tầng chứ không bởi mã; WP01-03 phải xử lý trước.
  - **Phán quyết:** hạng mục hạ tầng của WP01-03; chặn deploy, quyết định 6 giữ nguyên.
- **R8. Màn đăng nhập v4 hiển thị tài khoản demo và mật khẩu demo `<giá trị cứng trong repo>`** (`apps/web/src/app/(auth)/login/_components/login-form.tsx:20-31, 90`, WP01-01 F11). Release manifest ghi chế độ demo, nhưng cần cờ tắt trước mọi deploy ngoài demo (WP01-04, PF-05).
  - **Phán quyết:** chuyển WP01-04 (PF-05) và WP22; ghi là điều kiện chặn pilot trong Hệ quả.
- **R9. Vitality đọc trực tiếp schema plugin**, bỏ qua hợp đồng `strategy.figures_read` của Core 1.45.0, và phụ thuộc ngoại lệ 2a (`app_org_hrm`, `app_org_erp`). Nếu WP14 chọn "defer" cho `org-*`, tín hiệu Vitality tương ứng lặng lẽ về 0 (nhờ `to_regclass`) mà không báo lỗi. Ý kiến của người rà soát độc lập, được chấp nhận.
  - **Phán quyết:** rủi ro thuộc WP04 và WP14 (không đổi quyết định ADR này).

## Câu hỏi mở cho chủ dự án

1. **Ai khác commit vào repo UI** ngoài Tech Lead (người, tài khoản, quyền)? Điều này quyết định quy tắc review nhánh tích hợp.
2. **Cho phép push lần đầu** nhánh `integrate/core-1.45.0` lên repo UI không? (Nằm ngoài repo Core; chưa push khi chưa có đồng ý.)

Đã quyết (không còn mở): chế độ hiển thị repo UI giữ PUBLIC tạm thời, xem Quyết định 1.

## Liên kết

- PF-04: [03-Master-Gap-Analysis.md](../masterplan/v0.9/03-Master-Gap-Analysis.md) mục PF-04; gói [WP-01](../masterplan/v0.9/07-Functional-Requirements/WP-01.md)
- WP01-01 (diff, conflict, thứ tự giải quyết): [WP01-01.md](../masterplan/wave0/WP01-01.md)
- WP01-03 (CI/staging cho nhánh tích hợp, Builder Smoke, diễn tập rollback): [WP-01.md](../masterplan/v0.9/07-Functional-Requirements/WP-01.md)
- QA-PF-04 ([11-QA-Acceptance-Master-Plan.md](../masterplan/v0.9/11-QA-Acceptance-Master-Plan.md)): build SHA tích hợp truy được cả hai đầu; CI bắt buộc; rollback thử nghiệm thành công)
- Kỹ thuật: [09-Technical-Implementation.md](../masterplan/v0.9/09-Technical-Implementation.md) mục 1 và 6
