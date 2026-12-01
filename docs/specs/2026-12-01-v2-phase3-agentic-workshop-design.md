<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Giai đoạn 3 (v2): Xưởng AI Agentic — thiết kế

- **Trạng thái:** Đã triển khai trong 1.34.0 đến 1.38.0 (2026-12-01); Zalo nhận tin và trả lời tư vấn đóng sau cờ, xem "Ghi chú sau triển khai" ở cuối. Đã chốt để triển khai (2026-12-01), bản sửa sau lần rà soát độc lập (`scratchpad/phase3-spec-review.md`). Chủ dự án giao làm trọn các giai đoạn rồi mới xem lại ("giai đoạn 3 hay giai đoạn sau cũng không cần a duyệt"), nên các điểm tự quyết ở §9 là quyết định của người thiết kế và người rà soát, chờ chủ dự án xem lại sau.
- **Nguồn:** `docs/product-roadmap-v2.md` (PHASE 3, ma trận rủi ro), ADR 0006 quyết định 5, ADR 0003 (lớp agentic), spec `docs/specs/2026-11-23-agentic-layer-design.md`.
- **Nền:** bản 1.33.0 (Giai đoạn 2 xong: schema `core`/`app_tea`, `core.outbox` + `dxos-outbox`, đọc lõi qua Hasura). Đường dẫn `file:line` dưới đây tính từ gốc repo ở bản đó.

## 1. Mục đích

AI làm thay phần nhập liệu và đối soát; con người duyệt ngoại lệ. Một xã viên nhắn một câu (chữ, giọng nói, kèm ảnh) qua Telegram hoặc Zalo, hoặc cảm biến MQTT vượt ngưỡng, thì hệ thống tự tạo **bản nháp có cấu trúc** cho đúng biểu mẫu của plugin. Bản nháp qua **rào chắn chính sách**, tới người duyệt dưới dạng **một chạm**, rồi được ghi vào dữ liệu plugin, ghi dấu kiểm toán SHA-256 và báo lại cho người gửi. Việc rủi ro thấp đã qua thử việc thì tự chạy và được tóm tắt hằng ngày.

## 2. Mục tiêu, ràng buộc, ngoài phạm vi

**Mục tiêu (theo 4 epic):**
- **3.1 Nạp đa phương thức:** chữ và giọng nói (Telegram có sẵn STT) và ảnh, từ Telegram và Zalo, thành bản nháp của một hành động plugin.
- **3.2 Worker theo sự kiện:** worker của plugin chạy ngay khi có sự kiện `core.outbox` khớp (kể cả sự kiện cảm biến vượt ngưỡng), không chờ lịch 30 phút.
- **3.3 Rào chắn:** một module chính sách duy nhất đánh giá đề xuất lúc tạo và lúc quyết (người duyệt, duyệt lô, tự chạy): vai trò, tiền, an toàn thực phẩm, ngưỡng an toàn và điều kiện sống do plugin khai báo. Lúc hiện thì hiện kết quả đã lưu.
- **3.4 Trung tâm duyệt v2:** hai làn (tự chạy sau thử việc / cần người duyệt), duyệt theo lô cho việc rủi ro thấp và vừa, việc rủi ro cao có đủ bằng chứng và duyệt một chạm.

**Ràng buộc:**
- Bất biến ADR 0006: `harvest.approve`, việc liên quan ngày cách ly và mọi hành động `money` **luôn** cần người duyệt, không vào lô. Chỉ việc `low` đã qua thử việc mới được tự chạy, có ghi kiểm toán.
- Tổng RAM ≤ 8 GB: không thêm mô hình thị giác, không thêm dịch vụ. Mô hình cục bộ vẫn là `qwen2.5:0.5b` (chữ).
- Không đổi hợp đồng của plugin đã phát hành: khoá manifest mới là tuỳ chọn, có mức sàn `requires.core` riêng (cùng cách Giai đoạn 0, `platform/cli/dxos_cli/manifest.py:259-280`). `money` giữ kiểu boolean.
- Web là nơi duy nhất có quyền (ADR 0003): `dxos-agent` chỉ đề xuất.
- Payload hành động plugin vẫn phẳng (không mảng, không object, không kiểu ngày).

**Ngoài phạm vi:**
- Trích trường từ nội dung ảnh (thị giác máy, OCR). Lớp nhà cung cấp LLM chỉ nhận chữ (`platform/agent/dxos_agent/providers/base.py:28-34`), mô hình cục bộ không đọc ảnh, và ảnh ruộng ao không nên gửi ra nhà cung cấp ngoài. Ảnh là bằng chứng; chú thích và giọng nói là nguồn trích trường.
- Ghi âm qua Zalo (Zalo nhận chữ và ảnh). Duyệt đề xuất trên Zalo.
- **Chuyển sang Giai đoạn 4:** hạn mức tiền theo HTX, trường số tiền của hành động `money`, vai `accountant` làm người duyệt. Chưa có hành động `money` nào (`docs/rules-and-limits.md:431`); làm cùng plugin tiền đầu tiên.
- Bộ plugin mới (`lychee-orchard`, `rice-coop`): Giai đoạn 4.
- A8 (việc nhân viên), A11 (chiến lược), A12 (xưởng app), MCP vẫn đóng băng sau `DXOS_LABS`.
- Quét định kỳ đề xuất hết hạn: hết hạn vẫn được ghi khi có người quyết hoặc khi tạo bản trùng, như hiện nay (`apps/web/src/infrastructure/db/agent/PrismaProposalRepository.ts:105-118`).

## 3. Hiện trạng (1.33.0, khảo sát `scratchpad/phase3-facts.md`, đã đối chiếu code)

- Mọi bản nháp là một dòng `platform.agent_proposals` của một loại trong danh mục; không có thực thể "draft" riêng. Loại có sẵn: 14 loại ở `apps/web/src/application/agent/action-catalog.ts:60-75`; `lot.create`, `lot.export_qr` là chat action của Telegram, không phải loại đề xuất.
- Hành động plugin là `agent.actions[]` (khoá `approver_roles` chỉ nhận `manager|officer`, `money` boolean bắt buộc; `platform/apps/manifest.schema.json:12,26-55`) và `agent.workers[]` (khoá `every_minutes` 30–1440, bắt buộc; `:204-218`).
- Trong `AppActionCatalog.ts:55-90`:
  - hành động chỉ do agent tạo (`origins: ['agent']`);
  - không trường nào sửa được;
  - không bao giờ cũ;
  - `money: true` → `autonomy: 'never'`;
  - đối tượng chống trùng lấy từ dòng bằng chứng `app:<id>`, cửa sổ lặp 24 giờ.
- Thực thi qua actor: web gọi `POST /apps/<id><path>` với token `dxos-apps-actor` và ba header `X-DXOS-Acting-Sub/Role/Htx` của người duyệt (`apps-actor-client.ts:62-84`).
  - Gateway chỉ sinh route GET chính xác cho `suggestions`/worker (token agent) và POST cho hành động (token actor) (`platform/cli/dxos_cli/gateway.py:83-95`). Nó xoá các header Acting ở mọi route khác (`:19,63,175-177`).
  - App kit Python (bản chép trong từng app, ví dụ `miniapps/tea-shop/tea_shop/appkit.py:208-230`) và Go (`miniapps/shrimp-farm/server.go:178-184`) chỉ nhận vai Acting `manager|officer` và không có tên người.
- `shrimp-farm` đang ở **0.1.0** (`miniapps/shrimp-farm/app.yaml:7`):
  - `feedings.recorded_by_sub/name` bắt buộc (`migrations/001_init.sql:18-31`);
  - `pond-watch` xét trung bình oxy 60 phút (`worker.go:14,79`);
  - ngưỡng là hằng số Go (`ponds.go:16-20`).
- Chế độ tự chạy (autopilot, thử việc, khung chặn, phanh, tóm tắt) đã có nhưng **đóng băng** sau `DXOS_LABS=1`:
  - các gate: `api/agent/autopilot/{route,enable,stop}`, `api/internal/agent/autopilot/tick/route.ts:17`, `platform/agent/dxos_agent/__main__.py:435-436`, `/tuvanhanh` ở `TelegramUpdateHandler.ts:453`, `AutopilotSection` ở `app/manager/ai/settings/page.tsx:24`;
  - nằm trong danh sách đóng băng `docs/product-roadmap.md:65`, `docs/rules-and-limits.md:411`;
  - CI bật `DXOS_LABS=1` ở mọi job có stack, nên đường không có labs chưa được thử.
- Điều kiện tự chạy nằm ở `eligibility.ts:64-94`: chỉ `origin = agent`, thêm loại `unlockable`, khung chờ low 0 / medium 15 phút / high hoặc money 2 giờ. Tick nhận tối đa 20 mục (`RunAutopilotTickUseCase.ts:17`). Agent gọi tick với timeout HTTP 10 giây (`client.py:69`).
- Telegram:
  - Chữ và giọng nói đi qua A7: chỉ điền sẵn các luồng chat viết cứng (bước `choice|text|integer|photo`, `chat/types.ts:117-140`).
  - Ảnh chỉ nhận trong bước ảnh.
  - Mã liên kết là 96 bit ngẫu nhiên, lưu dạng băm (`domain/telegram/link-code.ts`).
  - Prompt A7 viết "trợ lý chat HTX chè" (`assistant.py:37`). A7 đã trả `args` theo gợi ý của từng action (`assistant.py:69-81`).
- Zalo chỉ gửi đi bằng ZNS:
  - `platform.zalo_outbox` có CHECK bốn mẫu chè, `phone NOT NULL` (`10-zalo.sql:7-25`);
  - `zalo_credentials` một dòng, token mã hoá AES-256-GCM, đặt qua `PUT /api/platform/zalo/credentials`;
  - `ZALO_APP_ID/SECRET` nằm trong env của relay (`platform/zalo/dxos_zalo/config.py`).
- Agent và sự kiện:
  - Agent chỉ phản ứng với `tea.leaf_ticket.created` (A13). `events_cycle` chạy sau A1–A4 trong vòng lặp tuần tự theo HTX (`__main__.py:294-351`). Lượt chạy do sự kiện vẫn ghi `trigger = 'schedule'` (`agents/common.py`).
  - Worker/gợi ý chỉ bỏ qua lỗi HTTP 400 (`app_workers.py:45`).
  - Ingest MQTT không phát sự kiện.
  - Các agent chè chạy cho mọi HTX, không xét gói. Gói đọc được qua Hasura `htx_profiles.enabled_packs` với vai `agent`.
  - A9/A10 đọc cả đề xuất và số liệu mini-app.
- Rào chắn và duyệt:
  - Rào chắn rải rác ở `CreateProposalUseCase` và `DecideProposalUseCase` (kiểm vai người duyệt 403, kiểm cũ, claim nguyên tử `:179-190`).
  - "Duyệt cả chiến dịch" quyết mọi mục không `high` (`ApproveCampaignUseCase.ts:55-75`), kể cả hành động app.
  - `accountant` không vào được route đề xuất (`api/agent/proposals/route.ts:21`).
- Hộp thư `/manager/ai` duyệt từng đề xuất; chưa có duyệt lô chung, chưa có liên kết tới một đề xuất.

## 4. Thiết kế

### 4.1 Hợp đồng plugin v2 (manifest, actor, route kiểm)

**Khoá mới trong `agent.actions[]`** (tất cả tuỳ chọn; mặc định giữ đúng hành vi 1.33.0):

| Khoá | Kiểu | Ý nghĩa | Sàn `requires.core` |
|---|---|---|---|
| `editable` | mảng tên trường của `payload` | trường người duyệt được sửa trước khi duyệt | 1.34.0 |
| `food_safety` | boolean | việc ảnh hưởng an toàn thực phẩm: không tự chạy, không vào lô; bắt buộc `risk` là `medium` hoặc `high` | 1.34.0 |
| `guardrails.bounds` | `{ "<trường số>": { "min"?, "max"?, "reason_vi" } }` | ngưỡng an toàn cứng; `reason_vi` ≤ 200 ký tự, hiện cho người gửi | 1.34.0 |
| `guardrails.checks` | mảng tên (`^[a-z][a-z0-9_]{1,30}$`, ≤ 3) | điều kiện sống do app tự kiểm, route ở dưới | 1.34.0 |
| `origins` | `["agent"]` \| `["agent","user"]` \| `["user"]` | ai được tạo bản nháp; mặc định `["agent"]` | 1.36.0 |
| `starters` | mảng vai (`farmer`, `officer`, `manager`, `accountant`) | ai được tạo bản nháp `user`; bắt buộc khi `origins` có `user` | 1.36.0 |
| `intake` | `{ "examples_vi": [≤ 5 câu, mỗi câu ≤ 120 ký tự], "fields": { "<trường>": { "description_vi": "≤ 120 ký tự" } } }` | gợi ý cho A7 | 1.36.0 |
| `photo` | `"none"` \| `"optional"` \| `"required"` | bản nháp nhận ảnh làm bằng chứng không; mặc định `none` | 1.36.0 |

**Các khoá khác:**
- Khoá mới cấp `agent`: `checks_path` (route), bắt buộc khi có `guardrails.checks`. Sàn 1.34.0.
- `money` và `approver_roles` không đổi.
- `agent.workers[]` nhận thêm `on`: mảng mẫu chủ đề. Chỉ hai dạng hợp lệ:
  - `telemetry.reading.threshold_crossed`;
  - `app.<id của chính app>.*` (hoặc tên đủ của một chủ đề `app.<id>.…`).
  
  Có `on` thì `every_minutes` thành tuỳ chọn. Sàn 1.35.0.
- `telemetry.asset_types[].sensors[]` nhận thêm `alert: { "below"?, "above"? }`: ngưỡng phát sự kiện, phải nằm trong `[min, max]` (`min`/`max` vẫn là ngưỡng hợp lệ). Sàn 1.35.0.

**CLI (`./dxos validate`)** kiểm mọi khoá mới:
- tên trong `editable`, `intake.fields`, `guardrails.bounds` phải có trong `payload`;
- trường `bounds` phải là `integer`/`number`;
- `starters` bắt buộc khi `origins` có `user`;
- `food_safety: true` cần `risk` ≠ `low`;
- `checks_path` nằm dưới `routes.protected`, không dưới tiền tố công khai, không trùng đường dẫn agent khác;
- `on` chỉ gồm hai dạng trên;
- `alert` trong khoảng `min`/`max`;
- app `generated: true` không được dùng khoá nào mới;
- mỗi khoá có sàn của nó.

**Hợp đồng actor v2:**
- Với đề xuất `origin = user`, web thêm vào lời gọi hành động bốn header lấy từ dòng đề xuất:
  - `X-DXOS-Requested-By-Sub`, `X-DXOS-Requested-By-Name`, `X-DXOS-Requested-By-Role`;
  - `X-DXOS-Requested-At` (giờ ISO lúc tạo bản nháp).
- `gateway.py` thêm bốn header này vào danh sách bị xoá ở mọi route không phải actor hay check (`ACTING_HEADERS`, `:19`).
- App kit (mọi bản `appkit.py` chép trong `miniapps/*`) và helper Go của `shrimp-farm` chỉ đọc các header này khi `azp = dxos-apps-actor`, rồi đưa vào claims (`requested_by_sub/name/role/at`).
- Vai Acting trên route hành động vẫn chỉ `manager|officer`.

**Route kiểm điều kiện (`guardrails.checks`):**
- Mỗi tên kiểm sinh một route gateway `app-<id>-check-<n>`, `GET` đúng URI `/apps/<id><checks_path>/<tên>`, chỉ ở cổng nội bộ 9081, chỉ nhận `azp = dxos-apps-actor`, giữ các header Acting.
- Web gọi `GET …/<tên>?<payload phẳng dạng query, bỏ _labels>` kèm header Acting:
  - lúc tạo: người gửi;
  - lúc quyết: người duyệt;
  - lúc tự chạy: người đã bật chế độ.
- Trên route kiểm, app kit nhận vai Acting là bất kỳ vai nào trong `role`.
- App trả `200 {ok: boolean, reason_vi}` trong **3 giây**.
- Đây là bộ lọc trước. Route hành động vẫn là nơi quyết cuối (`docs/miniapps.md`, "App phải tự kiểm lại luật").

### 4.2 Lớp chính sách (Epic 3.3)

Module thuần `apps/web/src/application/agent/policy/`:
- `evaluateProposalPolicy(input) → PolicyVerdict[]`. Mỗi verdict có dạng `{ rule, outcome: "allow" | "require_human" | "block", reason_vi }`.
- `isBatchEligible(definition, proposal) → boolean`.

Luật không gọi LLM. Định nghĩa loại có sẵn thêm cờ `foodSafety`, bật cho `harvest.approve` và `journal.approve` (nhật ký phun mang ngày cách ly).

| Luật | Áp cho | Kết quả |
|---|---|---|
| `rbac` | bản nháp `user` | vai sống của người gửi phải nằm trong `starters`, sai thì `block`. Vai người duyệt vẫn kiểm như hiện nay ở `DecideProposalUseCase` (403) |
| `food_safety` | `foodSafety` của loại có sẵn, hành động plugin `food_safety: true` | `require_human` |
| `money` | hành động `money: true` | `require_human` |
| `bounds` | trường có `guardrails.bounds` (trên payload đã sửa nếu có sửa) | ngoài ngưỡng: `block`, `reason_vi` của plugin |
| `plugin_checks` | `guardrails.checks` | `ok: false` → `block` kèm `reason_vi` của app. Gọi lỗi hoặc quá 3 giây → không có kết luận (xem thứ tự dưới) |
| `self_approval` | lúc quyết bản nháp `user` | người duyệt trùng `requested_by` thì chỉ được khi `risk = low` và không `money`, không `food_safety`; sai thì `block` |

Không có luật tự chạy trong module này: `eligibility.ts` vẫn là nơi duy nhất quyết việc tự chạy (§4.3).

**Đánh giá ở đâu:**
- **Lúc tạo** (`CreateProposalUseCase`, nhận thêm vai sống của người gửi):
  - Áp `rbac`, `food_safety`, `money`, `bounds`.
  - `plugin_checks` chỉ chạy cho bản nháp `user`. Gợi ý của agent do chính app sinh ra nên không kiểm lại.
  - `block` → **`400 POLICY_BLOCKED`** kèm `reasons`, không tạo đề xuất. Agent đã bỏ qua 400 nên một gợi ý bị chặn không làm hỏng lượt chạy.
  - Kiểm không được lúc tạo → `503 POLICY_CHECK_UNAVAILABLE`, chat báo thử lại.
- **Lúc hiện** (`GET /api/agent/proposals`, thẻ Telegram): trả và hiện `policy` đã lưu, **không đánh giá lại**.
- **Lúc quyết:** người duyệt trên web hoặc Telegram, duyệt lô, tick tự chạy. Cả bốn đều đi qua `DecideProposalUseCase`. Đánh giá lại sau bước kiểm payload/kiểm cũ hiện có, trước claim nguyên tử, theo thứ tự:
  1. `rbac`, `bounds` hoặc `self_approval` ra `block` → từ chối quyết định: kết quả `policy_blocked`, route trả **`409 POLICY_BLOCKED`** kèm lý do (riêng tự duyệt là **`409 SELF_APPROVAL`**). Đề xuất vẫn `proposed`.
  2. Kiểm của plugin trả `ok: false` → đề xuất thành `stale` kèm lý do.
  3. Kiểm của plugin lỗi hoặc quá giờ → từ chối quyết định với **`503 POLICY_CHECK_UNAVAILABLE`**. Đề xuất vẫn `proposed`, **không bao giờ** thành `stale` vì lỗi.
  
  Từ chối (`reject`) không đánh giá lại.

**Lưu trữ:**
- Cột `platform.agent_proposals.policy` giữ verdict lúc tạo: `{verdicts, evaluated_at, digest}`. `digest` là SHA-256 của JSON chuẩn hoá của danh sách verdict, không gồm `evaluated_at`.
- Đề xuất tạo trước 1.34.0 có `policy` NULL, được hiểu là không có verdict.
- Sự kiện kiểm toán `agent.proposal.approved|executed` mang `{rules, digest}` của lần đánh giá lúc quyết.

**Duyệt lô:** `isBatchEligible` sai khi đề xuất `high`, `money`, `food_safety` hoặc có verdict `require_human`. Cùng một hàm dùng cho `POST /batch-decision` và cho "Duyệt cả chiến dịch".

### 4.3 Làn tự chạy (Epic 3.4, phần tự động)

**Mở băng chế độ tự chạy:**
- Bỏ cổng `DXOS_LABS` khỏi các route autopilot, route tick, lời gọi tick của agent, `/tuvanhanh` và `AutopilotSection`.
- Mặc định vẫn **tắt** cho mỗi HTX. Quản lý bật như hiện nay (xác thực lại ≤ 5 phút), thử việc vẫn là chặn cứng.
- A8, A11, A12, MCP và tab xưởng app giữ cổng labs.
- Cùng commit đó sửa danh sách đóng băng ở `docs/product-roadmap.md` và `docs/rules-and-limits.md`.

**Điều kiện tự chạy** (`eligibility.ts`, nơi duy nhất):
- `origin = agent`, `risk = low`, không `money`, không `food_safety`, không verdict `require_human`, loại `autonomy = auto`, manager là người duyệt.
- Bỏ khung chờ medium/high/money và đường `unlockable`. Khung chờ của low giữ 0 phút.
- Bản nháp `user` không bao giờ tự chạy.
- `shadow_auto` vẫn ghi cho mọi loại để tính thử việc.

**Màn hình bật:**
- Chỉ liệt kê các loại low/auto, cả có sẵn lẫn hành động plugin của các app đã bật cho HTX. `AppActionCatalog` thêm hàm liệt kê theo HTX.
- API bật bỏ qua `unlocked_kinds` gửi lên.
- Cột `platform.autopilot.unlocked_kinds` giữ nguyên dữ liệu, khi đọc thì lọc còn các loại đủ điều kiện.

**Tick:**
- Tổng ngân sách **8 giây**. Mục chưa tới được nhả claim (`run_claimed_at = NULL`) để tick sau chạy.
- Kết quả `policy_blocked` thì trả về làn người duyệt (bỏ `run_at`).
- `POLICY_CHECK_UNAVAILABLE` thì bỏ qua, giữ `run_at`, tick sau thử lại.

**Tóm tắt có danh sách từng việc:** báo cáo ngày (Telegram + trang `/manager/ai`) liệt kê từng việc đã tự chạy: loại, tóm tắt một dòng, giờ, liên kết `/manager/ai?proposal=<id>`.

**Agent theo gói:**
- Chỉ A1–A5 và A13 chạy cho HTX bật `tea-core`, đọc từ Hasura `htx_profiles.enabled_packs` (vai `agent`, cùng truy vấn như `client.py:299-312`).
- A6, A7, A9, A10 chạy cho mọi HTX.
- Prompt A7 trung tính: tên HTX và danh sách gói, do web gửi kèm mỗi yêu cầu. `PROMPT_VERSION = m5-a7-v2`. Tool/chat action chè chỉ vào danh sách khi HTX bật `tea-core`.

### 4.4 Worker theo sự kiện (Epic 3.2)

**Ingest phát sự kiện:**
- Khi số đo của tài sản plugin nằm ngoài `alert` (§4.1), `dxos-ingest` gọi `core.emit_event('telemetry.reading.threshold_crossed', htx, '<asset_type>:<asset_code>', payload)`.
- Lời gọi nằm trong **cùng giao dịch** với lệnh ghi số đo, bọc trong một SAVEPOINT. Phát lỗi thì lùi về savepoint, số đo vẫn ghi, lỗi ghi vào `telemetry.ingest_rejects`.
- Chống dội: mỗi `(asset, sensor, hướng)` tối đa một sự kiện mỗi 15 phút, giữ trong `telemetry.alert_state`.
- Payload: `asset_type`, `asset_code`, `sensor`, `value`, `bound`, `direction`, `reading_at`. Không có dữ liệu cá nhân.

**Agent chuyển sự kiện cho worker:**
- `events_cycle` chạy **đầu tiên** trong mỗi vòng lặp, cho mọi HTX, trước mọi agent dùng LLM. A13 vẫn chạy tối đa một lần mỗi chu kỳ và chỉ cho HTX bật `tea-core`.
- Với mỗi trang sự kiện, agent tìm worker của app đã cài và bật cho HTX đó có `on` khớp chủ đề. Agent tự kiểm lại quy tắc `on` như CLI.
- Sự kiện ngưỡng chỉ gửi cho app có `telemetry.asset_types[].kind` bằng `asset_type` trong subject. Sự kiện `app.<id>.*` chỉ gửi cho chính app đó.
- Hợp đồng gọi:
  - `GET /apps/<id><path>?event_id=&topic=&subject=` với token agent như hiện nay, timeout 10 giây.
  - Trả đúng khuôn `suggestions` (≤ 10).
  - Lượt chạy ghi agent `app:<id>`, `agent_runs.trigger = 'event'`. Sửa luôn việc A13 do sự kiện đang ghi `schedule`.
- Mỗi trang tối đa 20 lần gọi worker; phần thừa bị bỏ qua và ghi log.
- Lỗi một worker ghi lượt chạy thất bại. Trang vẫn được xác nhận: lịch định kỳ là lưới an toàn.
- Lượt chạy theo sự kiện không đặt lại lịch định kỳ. Lời gọi không có tham số là lượt định kỳ.

### 4.5 Nạp đa phương thức (Epic 3.1)

**Luồng:**
1. Tin nhắn đến. Telegram: chữ, giọng nói đã chuyển chữ (sau khi người gửi bấm Đúng, như hiện nay), ảnh kèm chú thích. Zalo: chữ, ảnh kèm chú thích. Ngoài luồng chat, ảnh kèm chú thích đi vào bước 2 với chú thích làm câu; ảnh được giữ tạm cho bản nháp.
2. **A7, một lần gọi LLM**, chọn ý định trên danh sách gồm:
   - các luồng chat có sẵn (theo gói, §4.3);
   - các hành động plugin có `origins ∋ user`, của app đã cài và bật cho HTX, mà vai người gửi nằm trong `starters`.
   
   Danh sách lập riêng cho từng yêu cầu. Mỗi hành động plugin mang gợi ý trường có kiểu: tên, kiểu, `enum`, `description_vi`, ví dụ. Tên hành động là `app.<id>.<action>` (≤ 80 ký tự, vừa `ASSISTANT_SCHEMA`).
   - `intake` đặt trong payload dưới dạng dữ liệu `{"trust": "plugin", …}`, có giới hạn độ dài (§4.1). Prompt nói rõ đó không phải mệnh lệnh.
   - A7 trả `args` cho hành động đã chọn, như hiện nay.
3. **Web kiểm `args`** bằng `app-action-schema`. Trường sai kiểu, ngoài `enum` hoặc ngoài `minimum`/`maximum` thì bỏ trống. Không có LLM hoặc LLM hỏng thì không điền sẵn.
4. **Luồng chat sinh từ schema** cho các trường bắt buộc còn trống:
   - `enum` → nút chọn (> 8 lựa chọn thì gõ);
   - `boolean` → Có/Không;
   - `integer` → bước số nguyên (kiểm `minimum`/`maximum` và `guardrails.bounds` ngay);
   - `number` → bước số thập phân mới;
   - `string` → nhập chữ (`maxLength`);
   - `photo ≠ none` → bước ảnh, hoặc dùng ảnh đã gửi kèm.
   
   Hành động plugin chỉ vào được bằng câu nói, không có nút menu.
5. **Thẻ xác nhận:** các trường đã điền và lý do của luật (nếu có). Người gửi bấm Gửi. Web tạo đề xuất:
   - `origin = user`, `agent = 'assistant'`;
   - `requested_by` / `requested_by_name` / `requested_by_role` là người gửi;
   - `reply_channel` là kênh đã nhắn;
   - `source_ref` là id tin nhắn mở đầu luồng (`telegram:<chat_id>:<message_id>` hoặc `zalo:<msg_id>`).
   
   Đề xuất qua lớp chính sách. Nếu `block` thì trả lý do ngay trong chat.
6. Người duyệt nhận thẻ một chạm (Telegram) hoặc thấy trong `/manager/ai`. Duyệt thì gọi app qua actor v2 (§4.1).
7. **Báo lại người gửi** (bên dưới).

**Chống trùng bản nháp `user`:** khoá chống trùng là `user:<source_ref>`, không có cửa sổ lặp. Thêm chỉ mục duy nhất `(htx_code, source_ref)` cho dòng có `source_ref`. Hai xã viên ghi hai lần cho ăn trong ngày là hai đề xuất; một tin nhắn đến hai lần chỉ thành một.

**Báo lại người gửi:**
- `DecideProposalUseCase` báo sau kết quả `executed`, `rejected`, `failed`, `stale`, `expired` của đề xuất `origin = user`. Gửi qua liên kết đang hoạt động của `requested_by` trên `reply_channel`: `telegram_outbox`, hoặc `zalo_cs_outbox` (§4.6).
- Mẫu câu cố định trong code: "Đã ghi: …", "Không được duyệt: <ghi chú>", "Chưa ghi được: <lý do>", "Không còn phù hợp: <lý do>", "Đã hết hạn duyệt".
- Liên kết không còn → gửi thông báo trong app cho người gửi.
- Tự chạy không bao giờ gửi (bản nháp `user` không tự chạy).

**Ảnh:**
- Lưu trong bucket riêng tư `agrimarket-private` qua `TelegramPhotoStore` (khoá `intake/<htx>/<uuid>`). `dxos-scanner` đã quét bucket này (`platform/scanner/dxos_scanner/config.py:28`); tệp nhiễm bị chuyển sang `dxos-quarantine`.
- Ảnh gắn vào đề xuất làm dòng bằng chứng bảng `file`: `id` = khoá, `values` = `{sha256, content_type, size_bytes}` của bytes.
- Thêm bộ nạp bằng chứng `file`: khoá phải mang mã HTX của đề xuất và đối tượng phải còn tồn tại.
- Người duyệt xem ảnh qua URL ký ngắn hạn do web cấp sau khi kiểm HTX. Ảnh đã bị cách ly thì hiện "tệp đã bị cách ly".
- Không trích trường từ nội dung ảnh.

**Lưu ý chất lượng:** `qwen2.5:0.5b` trích trường kém, nên hệ thống phải dùng được khi không trích được gì; bước 4 hỏi từng trường. HTX có khoá nhà cung cấp ngoài thì dùng nhà cung cấp đó (có sẵn, có che PII).

### 4.6 Zalo hai chiều

**Nhận:**
- Route công khai `POST /api/public/zalo/webhook` ở web, qua APISIX, có `limit-count` 120 yêu cầu mỗi 60 giây cho mỗi IP nguồn (quá thì 429) và giới hạn thân 64 KB.
- Kiểm chữ ký sự kiện của Zalo OA theo tài liệu chính thức (`developers.zalo.me`; người làm ghi URL nguồn vào code và tài liệu).
- Từ chối sự kiện có timestamp lệch quá 5 phút. Chống lặp theo `msg_id` trong `platform.zalo_inbound`; dòng cũ hơn 7 ngày bị xoá ngay khi chèn dòng mới.
- Chỉ nhận tin chữ và ảnh của người dùng; bỏ qua sự kiện khác. Chữ đi thẳng vào bước nạp (§4.5).
- Ảnh:
  - Web ghi dòng `zalo_inbound` có URL ảnh, trạng thái `pending`.
  - `dxos-zalo` thuê các dòng chờ qua `GET /api/internal/zalo/media/pending`, tải ảnh với danh sách host lấy từ tài liệu chính thức, ≤ 5 MB, kiểm magic bytes JPEG/PNG.
  - Relay gửi bytes tới `POST /api/internal/zalo/media`, như Telegram. Web không bao giờ tự tải một URL do người dùng gửi.
- Khoá ký webhook và `app_id` lưu trong `platform.zalo_credentials` (cột mới, mã hoá như token bằng `DXOS_ZALO_TOKEN_KEY`). Quản trị nền tảng đặt qua `PUT /api/platform/zalo/credentials`.
- Nhận cần URL HTTPS công khai; máy cục bộ chỉ chạy với stub.

**Liên kết người dùng:**
- Xã viên lấy mã ở trang hồ sơ: 96 bit, dùng lại `newLinkCode()`/`hashLinkCode()` của `link-code.ts`, hạn 10 phút, có nút sao chép. Người dùng gửi mã cho OA.
- Web ghi `platform.zalo_links`. Chưa liên kết thì OA trả lời hướng dẫn liên kết.
- Vai được đọc sống lúc dùng (như Telegram `roles.read`).

**Trả lời:**
- Bảng mới `platform.zalo_cs_outbox`. Relay thuê qua `/api/internal/zalo/cs-outbox`, gửi bằng API tin tư vấn của OA, báo kết quả qua `/api/internal/zalo/cs-outbox/[id]/result`.
- Gửi lỗi tạm thời: tối đa 6 lần. Giãn cách như hàng đợi Zalo hiện có (`ZaloNotifier.ts:130`): `retry_after_seconds` của Zalo nếu có, nếu không thì 5 giây nhân đôi mỗi lần, tối đa 15 phút. Không áp giờ yên lặng, vì đây là lời đáp trong khung tương tác.
- Chỉ gửi trong khung tương tác Zalo cho phép. Ngoài khung thì `skipped` kèm lý do; với lời báo kết quả thì dùng thông báo trong app thay thế.

**Phạm vi nạp trên Zalo:** chỉ các hành động plugin có `origins ∋ user` (luồng sinh từ schema, §4.5 bước 4). Các luồng chat có sẵn (nhật ký, bệnh, thu hoạch…) dựng trên nút bấm Telegram nên chỉ có trên Telegram.
- Trên Zalo, A7 chỉ nhận danh sách hành động plugin.
- Câu không khớp hành động nào thì nhận lời hướng dẫn ngắn.

**Hiển thị luồng chat trên Zalo:**
- Chỉ chữ: lựa chọn đánh số, người dùng trả lời bằng số; xác nhận bằng "Gửi"/"Huỷ".
- Trạng thái luồng của từng người dùng Zalo nằm trong `platform.zalo_conversations` (§9.1). Yêu cầu A7 của Zalo dùng chung `platform.assistant_requests` với `channel = 'zalo'`.
- Không duyệt đề xuất trên Zalo.

**Kênh thông báo plugin `zalo`:** `POST /api/internal/apps/core/notifications` nhận thêm kênh `zalo`, chỉ tới người đã liên kết, cùng giới hạn 30/giờ.

**CI:** stub `dxos_zalo/stub_zns_api.py` mở rộng cho webhook (có ký) và tin tư vấn.

**Ghi chú sau phát hành (1.37.0, việc 6a và 6b):** code khác spec ở ba điểm, đều vì không đọc được tài liệu chính thức của Zalo (các trang `developers.zalo.me` dựng bằng JavaScript; lấy tự động chỉ ra tiêu đề).
- Nhận tin đóng: `verifyAndParseZaloEvent` trả `503 ZALO_INBOUND_NOT_VERIFIED`, cờ `ZALO_INBOUND_VERIFIED = false`, `ZALO_MEDIA_HOSTS` rỗng.
- Gửi tin tư vấn đóng: `send_cs_message` (`platform/zalo/dxos_zalo/cs_api.py`) từ chối không gọi mạng khi `CS_API_VERIFIED = False`; relay không thuê dòng nào nên dòng ở lại `pending`. Trang cần đọc: `https://developers.zalo.me/docs/official-account/tin-nhan/tin-tu-van/gui-tin-tu-van-dang-van-ban`.
- Smoke Zalo đầu cuối hoãn (cần sự kiện có chữ ký). Để bật: điền `verifyAndParseZaloEvent` và đặt cờ nhận tin; điền `ZALO_MEDIA_HOSTS`; xác nhận API tin tư vấn (địa chỉ, thân, mã "ngoài khung", mã lỗi vĩnh viễn: hiện chưa lỗi nào được báo `permanent`) rồi đặt `CS_API_VERIFIED`; viết bước smoke (liên kết `farmer_st`, câu nói, các bước đánh số, "Gửi", duyệt ở Telegram, dòng `feedings`, tin "Đã ghi: …" tới Zalo id của nông dân ở stub, người chưa liên kết nhận hướng dẫn). Phần còn lại (hàng đợi, engine, kênh, relay với stub) có test đơn vị và tích hợp.

Không xác minh được hình dạng API (chữ ký, tin tư vấn, host ảnh) từ tài liệu chính thức thì phần Zalo dừng ở mức webhook + stub, ghi rõ trong ghi chú triển khai, không đoán.

### 4.7 Trung tâm duyệt v2 (Epic 3.4, giao diện)

**`/manager/ai` và `/officer/ai` có hai làn:**
- **Cần duyệt:** nhóm theo mức rủi ro.
  - Mỗi thẻ có: chip luật (verdict đã lưu), bằng chứng (kể cả ảnh), nút Duyệt / Sửa rồi duyệt (trường `editable`) / Từ chối.
  - Lỗi `POLICY_BLOCKED`, `SELF_APPROVAL`, `POLICY_CHECK_UNAVAILABLE` hiện thành câu tiếng Việt.
- **Tự chạy:** việc đã đặt lịch hoặc đã chạy hôm nay, có nút Chặn và tóm tắt ngày.
- Liên kết sâu `/manager/ai?proposal=<id>` mở đúng thẻ.

**Duyệt theo lô:**
- Chọn nhiều đề xuất cùng loại, tối đa 50, mỗi cái `isBatchEligible`.
- `POST /api/agent/proposals/batch-decision { ids, decision, note? }`:
  - Ghi chú bắt buộc khi từ chối, dùng chung cho cả lô. Kênh `web`.
  - Server kiểm lại tất cả. Lô lẫn loại → `400 BATCH_MIXED_KINDS`.
  - Từng mục quyết **tuần tự** qua `DecideProposalUseCase`, trong tổng ngân sách **25 giây**.
  - Trả `{results: [{id, outcome, message_vi?}]}`. `outcome` là một trong: kết quả của use case, `not_found` (id của HTX khác hoặc không có), `not_eligible`, `policy_blocked`, `self_approval`, `check_unavailable`, `not_processed` (hết ngân sách; giao diện gửi lại).
- "Duyệt cả chiến dịch" dùng cùng `isBatchEligible`: mục không đủ điều kiện chờ duyệt từng cái như mục `high`.
- Việc `high`, `money`, `food_safety` duyệt từng cái.

**Telegram:** giữ thẻ một chạm có ký; thêm chip luật vào nội dung thẻ.

### 4.8 Plugin tham chiếu: `shrimp-farm` 0.2.0 và 0.3.0

**0.2.0** (`requires.core >=1.35.0`):
- `sensors.dissolved_oxygen.alert.below = 4`.
- Worker `pond-watch` giữ `every_minutes: 30`, thêm `on: ["telemetry.reading.threshold_crossed"]`.
- Khi được gọi với `subject = pond:<code>`, worker đọc số đo mới nhất của ao đó và đề xuất `notify_low_oxygen` nếu dưới ngưỡng. Số đo cũ hơn 60 phút thì không xét. Lượt định kỳ giữ trung bình 60 phút.
- Hằng số Go giữ nguyên, có test khẳng định bằng giá trị trong manifest.

**0.3.0** (`requires.core >=1.36.0`), hành động `record_feeding`:
- Khai báo:
  - `origins: ["user"]`, `starters: ["farmer","officer","manager"]`;
  - `approver_roles: [officer, manager]`, `risk: low`, `money: false`;
  - `editable: ["amount_kg"]`, `photo: "optional"`.
- Payload:
  - `pond_code`: string 1–40, khớp `pondCodePattern` của app;
  - `feed_type`: string 1–60, chữ tự do;
  - `amount_kg`: integer, `minimum: 1`.
- `guardrails.bounds.amount_kg.max = 200`, `reason_vi`: "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg." Lý do: 200 kg/lần vượt xa lượng thức ăn của một ao nuôi của HTX nhỏ; con số chặn lỗi gõ (thêm số 0), không thay cho định mức.
- `guardrails.checks: ["pond_active"]`, `agent.checks_path: /agent/checks`: ao có thuộc HTX và còn hoạt động không.
- `intake`: ví dụ "ao A1 cho ăn 12 kg thức ăn số 2".
- Route actor `POST /agent/actions/record-feeding` ghi một dòng `feedings`:
  - `recorded_by_sub/name` lấy từ Requested-By;
  - `fed_on` là ngày Việt Nam của `X-DXOS-Requested-At`;
  - thiếu header Requested-By thì trả 400 `message_vi`.

## 5. Lỗi và đường lùi

**Mỗi bản phát hành chỉ thêm** (bảng DDL §9.1, khoá manifest tuỳ chọn). README có khối nâng cấp và khối lùi cho từng bản 1.34–1.38. Bản lùi bỏ qua cột và bảng mới. Không có container mới.

**Lùi về 1.33:**
- **Không** đặt `DXOS_LABS` sau khi lùi; HTX đã bật tự chạy thì thành tắt.
- Hành động `food_safety` có `risk` ≠ `low` nên vẫn cần người.
- `money` vẫn boolean nên vẫn `never`.
- Hành động `origins: [user]` bị 1.33 coi là chỉ do agent tạo (`AppActionCatalog.ts:63`), an toàn.
- Webhook Zalo trả 404.
- Agent cũ đọc và xác nhận các chủ đề lạ mà không làm gì.

**Khi thiếu thành phần:**
- LLM không có: nạp vẫn chạy bằng luồng hỏi từng trường.
- Ingest lỗi phát sự kiện: số đo vẫn ghi (savepoint).
- App kiểm lỗi: quyết định bị hoãn (503), không làm cũ đề xuất.

## 6. Kiểm thử

**Đơn vị:**
- Lớp chính sách:
  - mọi luật, thứ tự lúc quyết, 400/409/503;
  - không `stale` khi kiểm lỗi;
  - `isBatchEligible`;
  - chiến dịch bỏ qua `money`/`food_safety`.
- `eligibility.ts` chỉ low.
- Kiểm manifest v2 (CLI + schema, sàn, `on`, `food_safety` cần medium/high).
- Gateway sinh route `check` và xoá header Requested-By.
- App kit/Go đọc header v2.
- Trích trường (bỏ trường sai, không bịa).
- Sinh luồng chat từ schema (kể cả bước `number`).
- Chống trùng `source_ref`; tự duyệt.
- Phát sự kiện ngưỡng có chống dội và savepoint.
- Chuyển sự kiện cho worker (lọc `on`, `asset_type`, giới hạn 20).
- Duyệt lô (ngân sách, `not_processed`, HTX khác).
- Zalo webhook: chữ ký đúng/sai, timestamp cũ, `msg_id` lặp, mã liên kết sai.

**Tích hợp DB:**
- Các cột mới của `agent_proposals` và chỉ mục `source_ref`.
- `alert_state`, phát sự kiện trong giao dịch ingest.
- Các bảng Zalo mới, dọn `zalo_inbound` 7 ngày.

**Smoke trên stack (CI):**
- Telegram (stub) "ao A1 cho ăn 12 kg thức ăn số 2" từ `farmer_st`:
  1. LLM stub trả ý định và trường.
  2. Thẻ → Gửi → đề xuất.
  3. Quản lý bấm duyệt (callback có ký).
  4. Dòng `feedings` có người ghi là `farmer_st`.
  5. `audit.verify_chain()`.
  6. Tin báo lại người gửi.
- Gửi lại cùng tin không tạo đề xuất thứ hai.
- 250 kg bị chặn có lý do.
- Quản lý tự gửi rồi tự duyệt một bản nháp low được phép.
- Bản Zalo của cùng luồng với stub.
- MQTT DO 3.2 ở ao A1 → sự kiện → `pond-watch` theo sự kiện → đề xuất trong 90 giây.
- Làn tự chạy: `notify_low_oxygen` đủ thử việc tự chạy và có trong tóm tắt.
- Duyệt lô 3 đề xuất.
- **Bước không labs** trong job `platform-smoke`: khởi động lại web không có `DXOS_LABS`, kiểm API autopilot trả lời, route A12 (`/api/agent/app-requests`) và MCP (`/api/mcp/tools`) trả 404.

**Trình duyệt:** hai làn, duyệt lô, chip luật, liên kết sâu; trên desktop và mobile, sáng và tối.

## 7. Nghiệm thu

1. Luồng DoD của roadmap chạy trọn trên CI cho tôm (§6 smoke đầu), không gõ biểu mẫu web. Dòng `feedings` ghi đúng người gửi và ngày.
2. Vượt `guardrails.bounds` thì không tạo đề xuất (400 `POLICY_BLOCKED`), người gửi thấy lý do.
3. Hành động `money` và `food_safety` không bao giờ tự chạy, không vào lô và không vào "Duyệt cả chiến dịch" (test đơn vị + smoke).
4. Sự kiện cảm biến vượt ngưỡng tạo đề xuất trong 90 giây.
5. A1–A5, A13 không chạy cho HTX không bật `tea-core`; A7 chạy cho `ST`.
6. Tự chạy hoạt động khi không có `DXOS_LABS`; A8/A11/A12/MCP vẫn bị chặn (bước không labs trong CI).
7. Duyệt lô quyết từng đề xuất qua cùng use case, báo riêng từng kết quả, kể cả `not_processed`.
8. Kiểm của plugin lỗi không bao giờ làm đề xuất thành `stale`.
9. Tự duyệt chỉ được với bản nháp low, không `money`/`food_safety`; ngoài ra trả 409 `SELF_APPROVAL`.
10. Bản nháp `user` chống trùng theo `source_ref`: hai tin khác nhau là hai đề xuất, một tin lặp là một.
11. Zalo: webhook kiểm chữ ký, timestamp và `msg_id`; tin chưa liên kết được hướng dẫn liên kết; luồng tôm chạy qua stub Zalo.
12. HTX `TC` chạy trọn các smoke và kịch bản trình duyệt hiện có.
13. Mọi khoá manifest mới có sàn `requires.core` và bị CLI từ chối khi sàn thấp hơn.

## 8. Chia việc

Mọi việc làm đổi hành vi mang theo tài liệu của nó trong cùng commit: `docs/miniapps.md`, `docs/api-contract.md`, `docs/rules-and-limits.md`, tài liệu schema (`scripts/check-schema-doc.py`). Mỗi bản phát hành có CHANGELOG và khối nâng cấp/lùi trong README.

| Việc | Nội dung | Phát hành |
|---|---|---|
| 1 | Manifest v2 + actor v2 + route kiểm: schema, CLI, `AppActionCatalog` (đọc khoá mới), `gateway.py`, mọi bản `appkit.py`, helper Go | — |
| 2 | Module chính sách + `isBatchEligible` + sửa "Duyệt cả chiến dịch" + thứ tự lúc quyết + cột DDL của `agent_proposals` | 1.34.0 |
| 3 | Mở băng tự chạy chỉ low + agent theo gói + prompt A7 trung tính + bước CI không labs + sửa tài liệu đóng băng | — |
| 4 | Worker theo sự kiện + ingest phát sự kiện ngưỡng + `alert_state` + `shrimp-farm` 0.2.0 | 1.35.0 |
| 5a | Lõi nạp trên Telegram: A7 nhận hành động plugin, luồng chat sinh từ schema, bản nháp `user` với `source_ref`, báo lại người gửi, luật tự duyệt | — |
| 5b | Bằng chứng ảnh (`file`) + `shrimp-farm` 0.3.0 `record_feeding` + smoke E2E Telegram | 1.36.0 |
| 6a | Zalo nhận: webhook, chữ ký, chống lặp, liên kết, relay tải ảnh | — |
| 6b | Zalo trả lời (`zalo_cs_outbox`) + hiển thị chat bằng chữ + kênh thông báo plugin `zalo` + smoke E2E Zalo | 1.37.0 |
| 7 | Giao diện Trung tâm duyệt v2: hai làn, duyệt lô, chip luật, liên kết sâu | — |
| 8 | Nghiệm thu, rà tài liệu, phát hành | 1.38.0 |

## 9. Các điểm đã tự quyết (chủ dự án xem lại sau)

### 9.1 DDL

Không bảng nào đọc qua Hasura: web dùng SQL thô như các bảng `platform.*` khác, ingest ghi thẳng. `platform_agent_proposals.yaml` liệt kê cột rõ ràng nên cột mới không bị lộ.

| Đối tượng | File init | Định nghĩa | Kiểm toán dòng |
|---|---|---|---|
| `platform.agent_proposals` (thêm cột) | `08-agent.sql` | `policy jsonb NULL`; `reply_channel text NULL CHECK IN ('telegram','zalo')`; `source_ref text NULL` + chỉ mục duy nhất `(htx_code, source_ref) WHERE source_ref IS NOT NULL`; `requested_by_name text NULL`; `requested_by_role text NULL CHECK IN ('farmer','officer','manager','accountant')` | có sẵn |
| `platform.zalo_links` | `10-zalo.sql` | `id uuid PK`, `zalo_user_id text NOT NULL`, `user_id text NOT NULL`, `user_name text`, `role text`, `htx_code text NOT NULL`, `linked_at`, `unlinked_at`; duy nhất theo `zalo_user_id` và theo `user_id` khi `unlinked_at IS NULL` | có (như `telegram_links`) |
| `platform.zalo_link_codes` | `10-zalo.sql` | `code_hash text PK`, `user_id`, `user_name`, `role`, `htx_code`, `expires_at`, `used_at` | không |
| `platform.zalo_inbound` | `10-zalo.sql` | `msg_id text PK`, `zalo_user_id`, `kind CHECK IN ('text','image')`, `image_url NULL`, `media_status CHECK IN ('none','pending','leased','done','failed')`, `lease_until`, `received_at`; giữ 7 ngày | không (như `telegram_updates_seen`) |
| `platform.zalo_cs_outbox` | `10-zalo.sql` | `id uuid PK`, `htx_code`, `zalo_user_id`, `kind CHECK IN ('chat','result','plugin_notify')`, `text` 1–2000, `status` (`pending/leased/sent/failed/skipped`), `attempts` (tối đa 6), `next_attempt_at`, `lease_until`, `zalo_msg_id`, `last_error`, `created_at`, `sent_at` | không (như `zalo_outbox`) |
| `platform.zalo_conversations` | `10-zalo.sql` | như `telegram_conversations` (`09-telegram.sql:72-95`), khoá theo người dùng Zalo: `zalo_user_id text PK`, `htx_code text NOT NULL`, `kind text NOT NULL CHECK IN ('flow')`, `expires_at timestamptz NOT NULL`, `flow text`, `step integer`, `state jsonb NOT NULL DEFAULT '{}'`, `token text`, `options jsonb NOT NULL DEFAULT '[]'` (các lựa chọn đánh số vừa gửi) | không (như `telegram_conversations`) |
| `platform.assistant_requests` (sửa) | `09-telegram.sql` | thêm `channel text NOT NULL DEFAULT 'telegram' CHECK IN ('telegram','zalo')` và `zalo_user_id text NULL`; `telegram_user_id`, `chat_id` bỏ `NOT NULL`; CHECK `(channel = 'telegram' AND telegram_user_id IS NOT NULL AND chat_id IS NOT NULL AND zalo_user_id IS NULL) OR (channel = 'zalo' AND zalo_user_id IS NOT NULL AND telegram_user_id IS NULL AND chat_id IS NULL)`; CHECK `role` mở thêm `accountant` | không (như hiện nay) |
| `platform.zalo_credentials` (thêm cột) | `10-zalo.sql` | `app_id text NULL`, `webhook_secret_enc text NULL` | không (bí mật) |
| `telemetry.alert_state` | `13-registered-assets.sql` | `htx_code`, `asset_type`, `asset_code`, `sensor`, `direction CHECK IN ('below','above')`, `last_emitted_at`; PK năm cột đầu | không (thay đổi liên tục) |

### 9.2 Vai trò

| Việc | Ai |
|---|---|
| Tạo bản nháp `user` | vai sống của người gửi nằm trong `starters`; `CreateProposalUseCase` nhận vai này |
| Duyệt | `approver_roles` (`manager`, `officer`), vai sống; tự duyệt theo luật `self_approval` |
| Bật/tắt tự chạy, cài đặt agent | chỉ `manager` |
| Tạo đề xuất qua MCP (đóng băng) | giữ kiểm `approverRoles` như hiện nay (`CreateMcpProposal.ts:24`) |
| Liên kết Zalo | người có tài khoản HTX, như liên kết Telegram |

### 9.3 Các quyết định

1. Không tạo thực thể "draft" riêng: bản nháp là đề xuất `origin = user`.
2. Không trích trường từ ảnh; ảnh là bằng chứng `file`.
3. Mở băng tự chạy nhưng thu hẹp: chỉ `low`, `eligibility.ts` là nơi duy nhất. Bỏ khung medium/high và đường `unlockable`.
4. **Đã chuyển sang Giai đoạn 4:** hạn mức tiền, `amount_field`, `accountant` làm người duyệt.
5. **Đã bỏ:** quy tắc "xấu hơn lúc tạo thì `stale`". Thay bằng thứ tự lúc quyết ở §4.2; kiểm lỗi trả 503, không làm cũ.
6. Kiểm của plugin: 3 giây; chỉ cho bản nháp `user` lúc tạo, và mọi lần quyết.
7. Ngân sách: duyệt lô 25 giây tuần tự; tick 8 giây.
8. Lỗi worker theo sự kiện không giữ con trỏ; lịch định kỳ là lưới an toàn. Tối đa 20 lời gọi mỗi trang.
9. Chống dội sự kiện ngưỡng 15 phút cho mỗi tài sản, cảm biến và hướng. Subject `<asset_type>:<asset_code>`.
10. Liên kết Zalo bằng mã 96 bit giống Telegram. Webhook có chữ ký, khung 5 phút, chống lặp `msg_id`, `limit-count` 120 yêu cầu/60 giây mỗi IP. `zalo_cs_outbox` thử tối đa 6 lần, giãn cách như `zalo_outbox`.
    - Nạp trên Zalo chỉ gồm hành động plugin; luồng chat có sẵn chỉ có trên Telegram (dựng trên nút bấm).
11. Duyệt lô ≤ 50, cùng loại, qua `isBatchEligible`; cùng hàm cho "Duyệt cả chiến dịch".
12. A1–A5, A13 chạy theo gói `tea-core`; A6, A7, A9, A10 cho mọi HTX.
13. Một lần gọi LLM cho cả ý định và trường; `intake` là dữ liệu có giới hạn độ dài.
14. Tự duyệt chỉ cho bản nháp low, không `money`/`food_safety`.
15. `money` giữ boolean. `food_safety: true` cần `risk` medium/high, để bản lùi vẫn cần người.
16. Chống trùng bản nháp `user` bằng `source_ref`, không có cửa sổ lặp.
17. Actor v2 mang người gửi (`Requested-By-*`, `Requested-At`); vai Acting trên route hành động vẫn `manager|officer`.
18. Lúc hiện chỉ hiện verdict đã lưu; đánh giá lại chỉ lúc quyết.
19. Plugin tự khai `food_safety` trung thực: lõi không kiểm được, nên `docs/miniapps.md` ghi rõ hành động đụng tới thuốc, thu hoạch hoặc ngày cách ly phải khai `food_safety`. Kho app xét khi duyệt app.
20. Khoá nạp (`origins`, `starters`, `intake`, `photo`) có sàn 1.36.0, là bản đầu tiên dùng chúng, để plugin không khai một khả năng mà lõi chưa có.

## Ghi chú sau triển khai

Phase 3 phát hành qua 1.34.0 (chính sách), 1.35.0 (worker theo sự kiện), 1.36.0 (nạp bằng câu nói trên Telegram, `shrimp-farm` 0.3.0), 1.37.0 (Zalo hai chiều, nhận tin đóng) và 1.38.0 (giao diện trung tâm duyệt, nghiệm thu). Đường nâng cấp 1.33.0 đến 1.38.0 nằm ở `docs/dev-setup.md`.

### Mục nghiệm thu → kiểm tra

Cột "Việc chạy" là job CI của `.github/workflows/ci.yml`: `test-unit` (jest), `db-integration`, `platform-units` (pytest, go), `platform-smoke` (bước "Agentic Smoke With Web" chạy `smoke-agentic.sh`, và bước "No-Labs Smoke"), `browser-core`.

| # | Mục §7 | Kiểm tra đã có | Việc chạy |
| --- | --- | --- | --- |
| 1 | Luồng DoD của tôm trên CI, dòng `feedings` đúng người và ngày | `platform/tests/smoke-intake.sh`: câu "ao A1 cho ăn 12 kg thức ăn số 2" thành đề xuất `user` (dòng 134), chưa có dòng `feedings` trước khi duyệt (136), sau khi quản lý bấm duyệt có dòng ghi bởi `farmer_st` đúng ngày Việt Nam (140), `audit.verify_chain()` (142), tin "Đã ghi:" tới người gửi (144) | `platform-smoke` |
| 2 | Vượt `guardrails.bounds` thì 400 `POLICY_BLOCKED`, người gửi thấy lý do | `smoke-intake.sh:153-163` (250 kg bị từ chối trong chat với lý do của plugin, không có đề xuất); `internal-agent-policy-route.test.ts:56` (400 `POLICY_BLOCKED` kèm lý do, không tạo gì); `agent-proposals-routes.test.ts:149`; `evaluate-policy.test.ts:98`; `create-proposal-policy.test.ts:68` | `platform-smoke`, `test-unit` |
| 3 | `money` và `food_safety` không tự chạy, không vào lô, không vào "Duyệt cả chiến dịch" | Đơn vị: `evaluate-policy.test.ts:83` (cần người lúc tạo và lúc quyết); `eligibility.test.ts:43,46,88` (không tự chạy); `batch-decide.test.ts:84,96` (`not_eligible`), `batch-eligibility.test.ts:16`; `campaign-policy.test.ts:52,68` (chờ duyệt từng cái). Smoke: `smoke-campaign.sh:136-146` (việc `high` và việc có verdict `require_human` ở lại `proposed` sau "Duyệt cả chiến dịch"). Smoke không có ca `money` riêng: phần `money` chỉ có test đơn vị | `test-unit`, `platform-smoke` |
| 4 | Sự kiện cảm biến vượt ngưỡng tạo đề xuất trong 90 giây | `smoke-app-actions.sh:162-173` (MQTT DO 3.2 ở ao A1 của `ST`, rồi một đề xuất mở của lượt chạy `trigger = 'event'` trong 90 giây, có chẩn đoán khi hỏng); đơn vị: `test_ingest.py:393,427,436,448` (phát sự kiện, chống dội, savepoint), `test_app_workers.py:201,211,259` (chuyển cho worker, lọc `asset_type`, giới hạn 20 mỗi trang) | `platform-smoke`, `platform-units` |
| 5 | A1–A5, A13 không chạy cho HTX không có `tea-core`; A7 chạy cho `ST` | `platform/agent/tests/test_pack_gating.py:50,57,63,71` (có và không có gói; A6, A7, A9, A10 vẫn chạy); `chat-pack-gating.test.ts:77-125`, `chat-pack-lists.test.ts:8`; A7 thật cho `ST`: `smoke-intake.sh:129-134` | `platform-units`, `test-unit`, `platform-smoke` |
| 6 | Tự chạy hoạt động khi không có `DXOS_LABS`; A8/A11/A12/MCP vẫn chặn | `platform/tests/smoke-nolabs.sh:62-66` (khởi động lại web với `DXOS_LABS` rỗng: `/api/agent/autopilot` 200, `/api/agent/app-requests` và `/api/mcp/tools` trả 404 "chưa mở" của chính web); `labs-frozen-routes.test.ts:62`; `test_labs.py:32`; `test_pack_gating.py:108` (tick gọi không cần labs) | `platform-smoke` (bước "No-Labs Smoke"), `test-unit`, `platform-units` |
| 7 | Duyệt lô quyết từng đề xuất qua cùng use case, báo riêng từng kết quả, kể cả `not_processed` | `batch-decide.test.ts:31` (tuần tự, một kết quả mỗi id, qua use case), `:41` (hết ngân sách thì `not_processed`, đồng hồ giả), `:49,57,102,126`; `agent-batch-decision.test.ts:83,91,101`; trình duyệt `command-center-v2.spec.ts:74-92` (lô 3 đề xuất rời làn mở), dữ liệu từ `seed-command-center.sh` | `test-unit`, `browser-core` |
| 8 | Kiểm của plugin lỗi không bao giờ làm đề xuất `stale` | `evaluate-policy.test.ts:144` (kiểm không trả lời là `unavailable`, không `stale`), `:138,152`; `decide-policy.test.ts:110,122`; `apps-actor-check.test.ts:75,80,87,94` (lỗi mạng, quá 3,1 giây, thiếu khoá: `unavailable`) | `test-unit` |
| 9 | Tự duyệt chỉ với bản nháp low không `money`/`food_safety`; ngoài ra 409 `SELF_APPROVAL` | `self-approval.test.ts:28,31`; `evaluate-policy.test.ts:175`; `decide-policy-self-approval.test.ts:32,39`; `agent-proposals-routes.test.ts:154` (409 `SELF_APPROVAL`); `smoke-intake.sh:173` (quản lý tự gửi, tự duyệt bản nháp low) | `test-unit`, `platform-smoke` |
| 10 | Chống trùng `source_ref`: hai tin là hai đề xuất, một tin lặp là một | `create-proposal.test.ts:39,65`; `agent-proposal-policy-postgres.integration.test.ts:50,79` (chỉ mục duy nhất, Postgres thật); `smoke-intake.sh:151` (cùng tin gửi lại vẫn một đề xuất) | `test-unit`, `db-integration`, `platform-smoke` |
| 11 | Zalo: webhook kiểm chữ ký, timestamp, `msg_id`; chưa liên kết được hướng dẫn; luồng tôm qua stub Zalo | **Hoãn tới khi API Zalo được xác nhận** (xem "Điểm khác spec", ý 1). Đã kiểm ở mức không phụ thuộc API: `webhook-signature.test.ts:9` (hàm kiểm từ chối mọi yêu cầu), `zalo-inbound-routes.test.ts:88,97,103,112` (thứ tự 413, 503, 401, 200), `zalo-webhook-service.test.ts:23,30,48,74` (`msg_id` lặp, timestamp quá 300 giây, mã liên kết, hướng dẫn cho người chưa liên kết), `zalo-link-card.test.tsx:47` (thẻ liên kết ẩn), `zalo-intake-engine.test.ts:55` (luồng chữ qua chỗ nối), `zalo-cs-outbox.test.ts:21`, `zalo-inbound-postgres.integration.test.ts:33`; stub ZNS: `smoke-zalo.sh` chỉ kiểm hàng đợi mẫu có sẵn. Luồng tôm đầu cuối qua stub Zalo **không có**: cần sự kiện có chữ ký | `test-unit`, `db-integration`, `platform-units` |
| 12 | HTX `TC` chạy trọn smoke và kịch bản trình duyệt hiện có | Không xoá test nào từ 1.33.0 (`git diff --diff-filter=D v1.33.0` rỗng) và không sửa kịch bản trình duyệt nào có sẵn. Smoke TC chạy đủ: `smoke-telegram.sh`, `smoke-campaign.sh`, `smoke-app-actions.sh` (tea-shop), `smoke-autopilot.sh`, `smoke-apps.sh`; trình duyệt TC: `tea-a3`, `tea-tour`, `core-tenant`, `app-kit`, `screens` trong `browser-core` và `browser-store`. Test hiện có đã sửa vì spec buộc (autopilot bỏ cổng labs, `self_approval`, `file` evidence, kênh Zalo) được liệt kê ở mục "Changed tests" của CHANGELOG từng bản | `platform-smoke`, `apps-smoke`, `browser-core`, `browser-store` |
| 13 | Mọi khoá manifest mới có sàn `requires.core`, CLI từ chối khi sàn thấp hơn | `platform/cli/tests/test_manifest.py:712` (mỗi khoá một sàn, thấp hơn một bậc thì bị từ chối), `:696,700,720,725,733,771,913` | `platform-units` |

### Điểm khác spec

1. **Zalo nhận tin và trả lời tư vấn đóng sau cờ** (§4.6, mục 11): chữ ký, dạng sự kiện, host ảnh và API tin tư vấn không xác nhận được từ tài liệu chính thức, nên `ZALO_INBOUND_VERIFIED = false` và `CS_API_VERIFIED = False`, không đoán. Hệ quả: webhook trả 503, thẻ liên kết ẩn, hàng `zalo_cs_outbox` ở `pending`. Bước bật và smoke đầu cuối hoãn; các bước ở `docs/dev-setup.md`, "Chưa kiểm với API Zalo thật".
2. **Không trích trường từ ảnh** (§4.5): đúng spec và quyết định 9.3.2; ghi lại vì ảnh đi kèm chỉ làm bằng chứng `file`, không bao giờ điền trường.
3. **MCP không gắn gói** (§4.3): người dùng MCP dựng không có danh sách gói nên công cụ chè chạy cho mọi HTX. Hoãn vì MCP đóng băng sau `DXOS_LABS`; sửa khi mở băng MCP.
4. **Giới hạn `link_help` không an toàn khi song song** (§4.6): một người chưa liên kết gửi nhiều tin cùng lúc có thể nhận hai tin hướng dẫn thay vì một mỗi 10 phút. Chấp nhận, một tin dư mỗi loạt.
5. **Ảnh tuỳ chọn không thành một bước** (§4.5 bước 4): chỉ ảnh `required` thành bước hỏi; ảnh `optional` được dùng nếu người gửi đã gửi kèm, không hỏi thêm.
6. **Kiểm lại ảnh lúc quyết có giới hạn đọc 3 giây** (§4.5): lúc quyết, web băm lại đối tượng ảnh; ảnh mất, bị cách ly hoặc bị thay là `stale`, lỗi lưu trữ hoặc quá 3 giây là `503 POLICY_CHECK_UNAVAILABLE` và đề xuất vẫn `proposed`.
7. **Giới hạn của plugin còn được kiểm trong `record_feeding`** (§4.1, §4.8): app tự từ chối `amount_kg` quá 200 kg (400) ngoài kiểm của lõi, vì `docs/miniapps.md` hứa app kiểm lại.
8. **"Duyệt cả chiến dịch" không còn chạy `journal.approve`** (§4.7): loại này là `food_safety` nên chờ duyệt từng cái (lùi so với 1.33.0, có chủ đích).
9. **Mở băng tự chạy chỉ cho `low`** (§4.3, quyết định 9.3.3): cột `unlocked_kinds` và tham số `unlockedKinds` của `eligibility.ts` còn đó cho khỏi đổi chữ ký nhưng không mở loại nào (bộ lọc khi đọc nằm trong `AutopilotService`, không đổi dữ liệu); trang cài đặt của `officer` cũng bỏ cổng labs để người đó dừng được chế độ.
10. **Báo cáo 18:00 trên Telegram** (§4.3): liệt kê tối đa 5 việc tự chạy; liên kết `/manager/ai?proposal=<id>` chỉ gửi cho quản lý trong chat riêng, nhân viên và nhóm nhận dòng không liên kết.
11. **`PUT /api/platform/zalo/credentials` vẫn bắt buộc `access_token`, `refresh_token`, `expires_at`** ngay cả khi chỉ đặt `app_id` và khoá webhook (hợp đồng API không đổi ở giai đoạn này); form `/platform/zalo` có ô cho hai trường mới.
12. **Duyệt lô 3 đề xuất** (§6, smoke trên stack): chạy trong Playwright `command-center-v2.spec.ts` của `browser-core`, không phải smoke bash; phần `not_processed` và `not_eligible` chỉ có test đơn vị và test route.
