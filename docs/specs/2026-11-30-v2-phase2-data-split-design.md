<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Đặc tả thiết kế — OpenCoop DX-OS v2.0, Giai đoạn 2: Tách dữ liệu lõi khỏi dữ liệu ngành, đọc lõi qua cổng, và hộp sự kiện

> **Trạng thái:** Đã triển khai trong v1.30.0 đến v1.33.0 (nghiệm thu và ghi chú ở cuối tệp); đã duyệt 2026-11-30. Chủ dự án duyệt cả 10 điểm ở §9 và thứ tự 7 việc ở §8, kèm ba điểm sửa bắt buộc đã đưa vào bản này: `search_path` đặt trên role chủ (§4.2), quyền của vai `farmer` trên Hasura (§4.5), và phân biệt lỗi tạm thời với lỗi cố định ở dịch vụ đẩy sự kiện (§4.4).
> **Ghi chú sau phát hành (đợt 1, v1.30.0):** tám bảng lõi đã ở schema `core`. Khác với bản đặc tả: cả tám bảng đều là model Prisma (§3 ghi bốn); `datasource.schemas` hiện là `["public", "core"]` (`app_tea` thêm ở đợt 2); đường lùi của đợt 1 là `scripts/schema-move-rollback-core.sql` (đợt 2 có script riêng); `DATABASE_URL` mang `?schema=` bị web bỏ qua kèm cảnh báo; `htx_memberships` vẫn chưa được Hasura theo dõi.
> **Ghi chú sau phát hành (đợt 2, v1.31.0):** hai mươi tám bảng chè đã ở schema `app_tea` (migration `20261130120000_app_tea_schema`, đường lùi `scripts/schema-move-rollback-tea.sql`). Khác với bản đặc tả: mục 1 của §7 đọc là "`public` không còn bảng nào ngoài `_prisma_migrations` và các bảng do extension sở hữu", vì PostGIS giữ `spatial_ref_sys` (cùng kiểu và hàm của nó) ở `public`; bài kiểm tra bố cục loại các bảng đó bằng `pg_depend`. Workflow n8n `weather-sync` bỏ nút upsert có ghi `schema: public` để dùng một câu `INSERT ... ON CONFLICT` không ghi schema, và một test tĩnh cấm workflow nào ghi schema.
> **Căn cứ:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md) (quyết định 2, 4, 6), [product-roadmap-v2.md](../product-roadmap-v2.md) (Phase 2: Epic 2.1, 2.2 và nghiệm thu), [đặc tả giai đoạn 1](./2026-11-30-v2-phase1-core-shell-design.md).

## 1. Mục đích

Sau giai đoạn 1, giao diện đã trung tính nhưng dữ liệu thì chưa: 36 bảng của lõi và của ngành chè nằm chung trong schema `public`, và lõi không có cách nào báo cho n8n hay agent biết "vừa có việc xảy ra" ngoài việc để họ tự hỏi lại theo lịch.

Giai đoạn 2 làm ba việc:

1. **Tách chỗ ở của dữ liệu.** Bảng lõi về schema `core`, bảng nghiệp vụ chè về schema `app_tea`. Không dòng dữ liệu nào bị chép hay đổi.
2. **Hộp sự kiện.** Bảng `core.outbox` ghi sự kiện trong cùng giao dịch với thay đổi, và một dịch vụ Go nhỏ đẩy sự kiện tới n8n và tới agent.
3. **Đọc lõi qua cổng.** Các lượt đọc bảng lõi phục vụ người dùng đi qua `CoreGatewayClient` (APISIX + Hasura lọc theo `htx_code`), như năm bảng chè đã đi từ trước.

## 2. Mục tiêu, ràng buộc, ngoài phạm vi

**Mục tiêu (theo nghiệm thu của lộ trình):**

- Schema `core` không có bảng của một ngành cụ thể.
- `CoreGatewayClient` phục vụ các lượt đọc lõi.
- `core.outbox` phát sự kiện tới n8n và tới worker của agent.

**Ràng buộc:**

- R1. Không hồi quy cho HTX chè: mọi test và smoke hiện có xanh sau từng bước, không sửa khẳng định nào của test cũ để cho qua.
- R2. Bóc tách cuốn chiếu: mỗi bước là một bản phát hành chạy được, có đường lùi.
- R3. Không thêm hạ tầng ngoài Postgres và n8n sẵn có (không Redis, không hàng đợi mới). Tổng bộ nhớ vẫn dưới 8 GB.
- R4. Cách ly theo `htx_code` giữ nguyên ở mọi đường đọc và mọi sự kiện.
- R5. Chuỗi băm kiểm toán (`audit.events`) không đổi một byte: không sửa, không ghi lại bản ghi cũ.
- R6. Go cho dịch vụ lõi mới (dịch vụ đẩy sự kiện); Next.js và Python giữ phần việc hiện có.

**Ngoài phạm vi giai đoạn 2:**

- Viết lại API lõi của web bằng Go (xem §9, điểm 4).
- Tách giao diện chè ra khỏi `apps/web` thành plugin cài và gỡ được (xem §9, điểm 5).
- Row-level security gốc của Postgres. "RLS" trong lộ trình là bộ lọc `htx_code` của Hasura, như hiện nay.
- Ghi tên schema vào mọi câu SQL thô và bỏ cầu nối `search_path` (xem §4.2 và §9, điểm 3).
- Đổi tên các schema `platform`, `audit`, `telemetry`.

## 3. Hiện trạng đã kiểm trên `main` (1.29.0, `e46e2876`)

- `apps/web/prisma/schema.prisma`: 36 model, 21 enum, một schema (`public`), Prisma 5.22, chưa bật `multiSchema`. 36 migration.
- Trong tám bảng lõi mà lộ trình liệt kê, chỉ bốn là model Prisma (`htx_profiles`, `htx_memberships`, `notifications`, `bulletins`). `AiProposal`, `AuditEvent`, `InstalledApp` đã là bảng SQL thô ở `platform.agent_proposals`, `audit.events`, `platform.installed_apps`. Chưa có bảng outbox nào ngoài hai hộp gửi tin `platform.telegram_outbox` và `platform.zalo_outbox`.
- 409 lời gọi model Prisma ngoài test, trong 89 tệp: 307 (75%) nằm trong lớp `infrastructure`, 102 nằm ngoài (nhiều nhất ở `application/telegram/chat` 17, `lib/api/tenant-guard.ts` 13, `app/officer/dashboard` 12, `app/farmer/dashboard` 8). Theo cách phân loại ở §4.1, 103 lời gọi là vào 8 bảng lõi, trong đó 43 nằm ngoài `infrastructure`. Con số "hơn 1.100 lời gọi `prisma.*`" của lộ trình tính cả tệp test (1.266 dòng). Ngoài ra web có khoảng 340 câu SQL thô, 339 câu trong `infrastructure`. Hầu hết SQL thô, 16 câu trong workflow n8n, các script và khoảng 165 chỗ trong smoke gọi bảng không kèm tên schema.
- Không role nào đặt `search_path`. Mọi dịch vụ nối bằng một role chủ (`POSTGRES_USER`); role của mini-app `app_<id>` không có quyền gì trên bảng lõi.
- Hasura theo dõi 28 bảng (20 ở `public`), chỉ có quyền đọc. Bảng `public` lộ tên trần (`lots`, `parcels`), bảng schema khác có tiền tố (`platform_agent_proposals`). Năm trình đọc của web, khoảng 13 truy vấn của agent và 9 mini-app dùng các tên trần đó.
- Hai script khởi tạo chạy lại sau mỗi lần migrate và dò bảng bằng `to_regclass('public.<bảng>')`: `03-audit-triggers.sql` (gắn trigger kiểm toán cho 29 bảng) và `13-registered-assets.sql` (view `telemetry.registered_assets`, phần lô và thửa). Nếu bảng rời `public` mà không sửa hai script này, lần chạy lại sẽ lặng lẽ bỏ trigger trên cài đặt mới và dựng lại view thiếu thửa và mẻ, không báo lỗi.
- 13 tệp test tích hợp Jest chạy trên Postgres thật đều bị bỏ qua trong CI vì không biến môi trường nào được đặt.
- `schema_name(app_id) = "app_" + id`: một app có id `tea` sẽ tạo, sở hữu và khi gỡ sẽ `DROP SCHEMA app_tea CASCADE`. Chưa có danh sách id bị cấm.
- Web đã có `CoreGatewayClient` (GraphQL chỉ đọc, dùng token Keycloak của người dùng) với năm trình đọc cho bảng chè. Chưa bảng lõi nào được đọc qua đó; `bulletins` và `htx_memberships` chưa được Hasura theo dõi.
- n8n có 8 workflow, 6 cái chạy theo lịch, không cái nào nhận webhook từ nền tảng. `mattermost-push` hỏi bảng `notifications` mỗi phút.

## 4. Thiết kế

### 4.1 Bố trí schema

| Schema | Nội dung sau giai đoạn 2 |
|---|---|
| `core` | `htx_profiles`, `htx_memberships`, `households`, `notifications`, `bulletins`, `chat_history`, `fx_rates`, `market_data`, và các bảng outbox mới (§4.4) |
| `app_tea` | 28 bảng: `parcels`, `parcel_crop_cycles`, `journal_entries`, `journal_activities`, `pesticide_products`, `htx_pesticide_labels`, `lots`, `lot_parcels`, `disease_reports`, `disease_labels`, `weather_cache`, `partners`, `leaf_grades`, `daily_leaf_prices`, `fresh_leaf_tickets`, `input_items`, `input_advances`, `settlement_periods`, `member_settlements`, `member_ledger_entries`, `processing_batches`, `processing_batch_outputs`, `lot_batch_sources`, `htx_certificates`, `lot_certificates`, `sales_orders`, `sales_order_lines`, `sales_payments` |
| `platform`, `audit`, `telemetry` | Giữ nguyên. Đây đã là phần lõi (đề xuất của agent, app đã cài, chuỗi kiểm toán, số đo). |
| `public` | Chỉ còn kiểu enum, hai hàm trigger chỉ-ghi-thêm, và `_prisma_migrations`. |

Mọi khoá ngoại xuyên schema đều đi từ `app_tea` sang `core` (ví dụ `parcels.household_id`, `lots.htx_profile_id`). Không bảng `core` nào tham chiếu bảng `app_tea`.

`households` thuộc lõi vì đó là danh tính thành viên, mọi ngành đều cần (sáu mini-app đang đọc). `market_data`, `fx_rates` và `bulletins` thuộc lõi vì cấu trúc của chúng không gắn với một cây trồng (cột `commodity` là chữ tự do) và "Bản tin & Thông báo" là mục của lõi. Hai cột mang nghĩa chè trên `htx_profiles` (`crop_types`, `disease_training_consent`) ở lại; tách cột không thuộc giai đoạn này.

### 4.2 Cách dời bảng

Một migration Prisma viết tay cho mỗi đợt, chỉ gồm:

```sql
CREATE SCHEMA IF NOT EXISTS core;
ALTER TABLE public.htx_profiles SET SCHEMA core;
-- ... từng bảng của đợt
```

`ALTER TABLE ... SET SCHEMA` chỉ đổi siêu dữ liệu: dữ liệu, chỉ mục, khoá ngoại, trigger, sequence và quyền đi theo bảng. View `telemetry.registered_assets` và các trigger kiểm toán tham chiếu bảng bằng OID nên vẫn đúng ngay sau lệnh.

Bốn thứ phải đổi cùng migration, trong cùng một PR:

1. **Prisma:** bật `previewFeatures = ["multiSchema"]`, `schemas = ["public", "core", "app_tea"]`, mỗi model có `@@schema`, mỗi enum `@@schema("public")`. Tên bảng (`@@map`) không đổi, nên mã gọi model không đổi.
2. **Cầu nối `search_path`, đặt trên role chủ:** migration chạy `DO $$ BEGIN EXECUTE format('ALTER ROLE %I IN DATABASE %I SET search_path = "$user", public, core, app_tea', current_user, current_database()); END $$;` và `REVOKE ALL ON SCHEMA core, app_tea FROM PUBLIC;`. Mọi dịch vụ của lõi nối bằng chính role chạy migration (`POSTGRES_USER`), nên mọi câu SQL không ghi schema (web, n8n, script, smoke, `./dxos`) vẫn tìm thấy bảng. Đặt trên role (không đặt trên cơ sở dữ liệu) để các role `app_<id>` của mini-app không thừa kế gì: chúng giữ `search_path` mặc định và không có quyền nào trên hai schema mới. Mệnh đề `IN DATABASE` giữ thiết lập trong đúng cơ sở dữ liệu này, không lan sang cơ sở dữ liệu khác mà role đó nối tới. Lệnh chạy được trong giao dịch của migration (đã thử trên Postgres 16: cả `ALTER ROLE ... SET` lẫn `ALTER DATABASE ... SET` đều chạy được trong một giao dịch; chọn role vì lý do cách ly nêu trên). Kết nối đang mở giữ `search_path` cũ cho tới khi nối lại, nên các dịch vụ được khởi động lại sau migrate (thứ tự sẵn có của `make platform-up`).
3. **Hasura:** mỗi bảng dời đổi `schema:` và thêm `configuration.custom_name` bằng tên trần cũ, để trường gốc và tên kiểu GraphQL giữ nguyên (`lots`, `lots_by_pk`, `lots_aggregate`). Mọi `schema: public` trong quan hệ thủ công đổi theo. Hợp đồng GraphQL với web, agent và mini-app không đổi một chữ; một test đọc metadata khẳng định điều đó cho từng bảng.
4. **Script khởi tạo:** `03-audit-triggers.sql` và `13-registered-assets.sql` dò bảng trong `core`, `app_tea` rồi `public` (để chạy được cả trước và sau migrate). `table_name` trong `audit.events` vẫn là tên trần (`TG_TABLE_NAME`), nên chuỗi băm và các bộ lọc lịch sử không đổi.

Ba chỗ ghi `public.` tường minh ngoài migration cũ được sửa: `platform/dataops/dxos_dataops/simulate.py`, `PrismaZaloRepository.ts`, và các DO block gắn trigger trong script khởi tạo. Migration cũ không sửa.

**Hai đợt, hai bản phát hành:** đợt 1 dời 8 bảng lõi sang `core`; đợt 2 dời 28 bảng chè sang `app_tea`. Cơ chế giống nhau; đợt nhỏ chứng minh cơ chế trước.

**Đường lùi:** `scripts/schema-move-rollback.sql` dời bảng về `public`, bỏ thiết lập `search_path` của role chủ (`ALTER ROLE ... IN DATABASE ... RESET search_path`, cũng qua `current_user` và `current_database()`) và xoá dòng migration tương ứng trong `_prisma_migrations`, để ảnh web cũ chạy lại được. Test tích hợp chạy tới rồi lùi rồi tới lại và so số dòng cùng tổng băm của từng bảng.

**Cửa sổ nâng cấp:** ảnh web cũ gọi `"public"."<bảng>"` nên không đọc được bảng đã dời. Thứ tự đã có của `make platform-up` và `make demo-up` (migrate trước, web sau) đáp ứng điều này; ghi chú phát hành nói rõ phải dừng web cũ trước khi migrate trên một cài đặt đang chạy.

**Khoá id app:** `./dxos validate` và `./dxos install` từ chối app có id `tea` (schema của nó trùng `app_tea`). Danh sách cấm được tính từ các schema lõi sở hữu, không viết tay từng tên.

### 4.3 Lưới an toàn (làm trước khi dời bảng nào)

- **CI chạy test tích hợp Postgres.** Một job mới dựng Postgres, chạy script khởi tạo, migrate, script khởi tạo lần hai (đúng thứ tự của `make platform-up`), đặt 12 biến môi trường và chạy 13 tệp test đang bị bỏ qua cộng các test mới dưới đây. Test nào đỏ ở lần chạy đầu được sửa ở mã, không ở test.
- **Test "bố trí cơ sở dữ liệu"** trên cùng Postgres đó:
  - mỗi bảng nằm đúng schema của bảng ở §4.1;
  - mỗi bảng trong danh sách của `03-audit-triggers.sql` có trigger `dxos_audit_row`;
  - `member_ledger_entries` và `sales_payments` còn trigger chỉ-ghi-thêm và cấm truncate;
  - `telemetry.registered_assets` trả về tài sản loại thửa và mẻ khi có dữ liệu;
  - `prisma migrate diff` giữa thư mục migration và `schema.prisma` không ra khác biệt.
- **Smoke:** `smoke-platform.sh` thêm ba khẳng định giống trên (trigger, view, schema) trên stack thật.
- **Việc tồn của giai đoạn 1:** `dxos-agent` lọc app theo gói ngành của HTX (đọc `enabled_packs` qua Hasura), để không gọi gợi ý và worker của app chè cho HTX không có gói.

### 4.4 Hộp sự kiện `core.outbox`

**Bảng:**

- `core.outbox(id bigint identity, occurred_at timestamptz, htx_code text, topic text, subject text, payload jsonb)`: chỉ ghi thêm (trigger cấm sửa, xoá, truncate như `audit.events`). `htx_code` rỗng chỉ cho sự kiện toàn hệ thống.
- `core.outbox_subscriptions(id, name unique, topic_pattern, target_url, enabled, created_at)`: ai nhận sự kiện nào. `topic_pattern` là tiền tố kết thúc bằng `*` hoặc tên đầy đủ.
- `core.outbox_cursors(consumer, last_id, attempts, next_attempt_at, last_error)`: mỗi nơi nhận một con trỏ; `consumer` là tên nơi nhận webhook hoặc `agent:<htx_code>`.
- `core.outbox_failures(subscription_id, outbox_id, attempts, last_error, failed_at)`: sự kiện bị bỏ qua sau khi thử hết số lần.

**Ghi sự kiện:** hàm SQL `core.emit_event(topic, htx_code, subject, payload)` được gọi trong cùng giao dịch với thay đổi nghiệp vụ, nên sự kiện tồn tại khi và chỉ khi thay đổi được ghi. Hàm gọi `pg_notify('core_outbox', id)` để đánh thức dịch vụ đẩy.

**Tải trọng không mang dữ liệu cá nhân:** `payload` chỉ gồm định danh và vài trường phân loại (ví dụ `{"ticket_id": "...", "grade": "A"}`), không tên, số điện thoại, số tiền. Nơi nhận muốn chi tiết thì đọc qua cổng bằng quyền của chính mình. Nhờ đó sự kiện không thành đường rò dữ liệu giữa các HTX.

**Chủ đề của giai đoạn 2** (đặt tên `<gói hoặc lõi>.<thực thể>.<động từ>`):

| Chủ đề | Phát khi |
|---|---|
| `core.notification.created` | một thông báo được tạo |
| `core.proposal.created`, `core.proposal.decided` | đề xuất của agent được tạo, được duyệt hoặc từ chối |
| `tea.leaf_ticket.created` | phiếu cân chè tươi được ghi |
| `tea.journal_entry.created` | nhật ký canh tác được ghi |
| `tea.disease_report.created` | báo cáo bệnh được gửi |
| `tea.batch.closed` | mẻ chế biến đóng |
| `tea.lot.created` | lô truy xuất được tạo |
| `app.<id>.<tên>` | plugin tự phát qua API lõi (dưới đây) |

**Plugin phát sự kiện:** `POST /api/internal/apps/core/events` (dịch vụ `events` trong `requires.services`, cùng cách xác thực và cách ly `htx_code` của giai đoạn 0). Chủ đề luôn bị ép tiền tố `app.<id>.`; tải trọng tối đa 4 KB; giới hạn 300 sự kiện mỗi giờ cho mỗi app và HTX.

**Dịch vụ đẩy `dxos-outbox` (Go, `platform/outbox`):**

- Một tiến trình, ảnh `scratch`, nối Postgres bằng `pgx`. `LISTEN core_outbox` để phản ứng ngay, và quét mỗi 5 giây để không phụ thuộc vào thông báo.
- Với mỗi nơi nhận: đọc sự kiện sau con trỏ theo thứ tự `id`, khớp `topic_pattern`, `POST` JSON `{id, occurred_at, htx_code, topic, subject, payload}` tới `target_url` với hạn 10 giây. Mã 2xx thì tiến con trỏ.
- **Hai loại lỗi, để một sự kiện hỏng không chặn hàng của các HTX khác:**
  - *Lỗi tạm thời* (lỗi mạng, hết hạn chờ, mọi `5xx`, `408`, `429`): nơi nhận đang gặp sự cố, sự kiện nào gửi lúc này cũng hỏng. Lùi dần (5 giây gấp đôi tới 5 phút), tối đa 12 lần.
  - *Lỗi cố định* (mọi `4xx` khác `408` và `429`, ví dụ `400`, `401`, `403`, `404`, `422`): nơi nhận từ chối chính sự kiện này, thử lại không đổi được gì. Thử lại tối đa 2 lần, cách nhau 2 giây.
  - Hết số lần của loại nào thì cũng: ghi `core.outbox_failures` (kèm mã trả lời và loại lỗi), báo `platform.system_alerts`, rồi tiến con trỏ ngay. Một sự kiện lỗi cấu hình của một HTX vì thế giữ hàng chung không quá vài giây, thay vì hơn nửa giờ.
- Giao ít nhất một lần, đúng thứ tự trong từng nơi nhận. Nơi nhận phải chịu được sự kiện lặp (có `id`).
- `target_url` chỉ được trỏ tới máy trong mạng nội bộ của stack theo danh sách cho phép (`n8n`, `web`), kiểm lúc ghi nơi nhận và lúc gửi. Không theo chuyển hướng.
- Ghi nhịp vào `platform.service_heartbeats` như các dịch vụ khác.

**Hai nơi nhận có sẵn:**

1. **n8n:** workflow `mattermost-push` bỏ lịch hỏi mỗi phút, nhận webhook `core.notification.created` và đẩy ngay; lịch cũ được giữ ở chu kỳ 15 phút làm lưới đỡ cho thông báo bị lỡ. Nơi nhận được ghi vào `core.outbox_subscriptions` bằng lệnh mới `./dxos events subscribe <tên> <mẫu chủ đề> <url>` (và gỡ bằng `./dxos events unsubscribe <tên>`); `make up-workflow` gọi lệnh đó cho n8n, nên stack không chạy n8n không có nơi nhận này.
2. **Agent:** `GET /api/internal/agent/events?limit=` (web, quyền agent, lọc theo HTX của token) trả các sự kiện của HTX đó sau con trỏ của agent, và `POST /api/internal/agent/events/ack` với `last_id` đẩy con trỏ lên. Con trỏ nằm ở máy chủ (một dòng `core.outbox_cursors` cho mỗi HTX), nên agent khởi động lại không đọc lại từ đầu và không bỏ sót. Worker `cross_check` chạy ngay khi có `tea.leaf_ticket.created` thay vì chờ lịch; lịch cũ vẫn giữ. Đây là điểm bám cho "worker tự chủ theo sự kiện" của giai đoạn 3.

### 4.5 Đọc lõi qua cổng

- Hasura theo dõi thêm `bulletins` và `htx_memberships` (đã ở `core`). `bulletins` có `htx_code` rỗng là bản tin chung, vai nào cũng đọc được; bản tin có `htx_code` chỉ HTX đó đọc.
- **Quyền đọc trên `htx_memberships`** (cột thật là `keycloak_user_id` và `htx_profile_id`; HTX được so qua quan hệ `htx_profile.htx_code`):
  - `manager`, `officer`: các dòng của HTX mình (`htx_profile.htx_code = X-Hasura-Htx-Code`).
  - `farmer`: chỉ dòng của chính mình (`htx_profile.htx_code = X-Hasura-Htx-Code` VÀ `keycloak_user_id = X-Hasura-User-Id`). Nông hộ không liệt kê được thành viên của HTX.
  - `agent`: không có quyền trên bảng này.
- **Quyền đọc trên `notifications`:** hôm nay cả ba vai chỉ đọc dòng `recipient_id = X-Hasura-User-Id`, nên thông báo chung không đọc được qua cổng. Quy tắc mới, giống nhau cho `farmer`, `officer`, `manager`: dòng gửi cho mình (`recipient_id = X-Hasura-User-Id`) HOẶC thông báo chung của đúng HTX mình (`recipient_id IS NULL` VÀ `htx_profile.htx_code = X-Hasura-Htx-Code`). Thông báo chung có `htx_profile_id` rỗng không vai nào đọc được qua cổng.
- **Test quyền Hasura cho `farmer`:** test đọc metadata (theo mẫu `platform/tests/test_hasura_agent_permissions.py`) khẳng định đúng hai bộ lọc trên và danh sách cột; smoke trên stack thật dùng hai nông hộ của hai HTX: mỗi người chỉ thấy một dòng thành viên (của mình), không thấy thông báo riêng của người khác, không thấy thông báo chung của HTX kia.
- Thêm trình đọc cạnh năm trình đọc hiện có (`apps/web/src/infrastructure/core/`): thông báo, bản tin, hồ sơ HTX, thành viên. Các trang và route đọc bảng lõi cho người dùng đang đăng nhập chuyển sang trình đọc này.
- **Ở lại Prisma, có chủ ý:** mọi lượt ghi (Hasura chỉ đọc, theo ADR 0002 và 0005: ghi phải qua lớp có kiểm tra của lõi), `tenant-guard.ts` (nó là nơi xác lập HTX của phiên, không thể tự hỏi qua bộ lọc mà nó dựng nên), tác vụ nền, seed, công cụ Telegram.
- **Chốt chặn:** một test đếm `prisma.<model lõi>` ngoài `src/infrastructure` và ngoài danh sách tệp được phép; con số chỉ được giảm. Các lời gọi lạc trong trang và route được đưa vào trình đọc hoặc repository.

## 5. Lỗi và đường lùi

| Tình huống | Hành vi |
|---|---|
| Migrate dời bảng thất bại giữa chừng | Migration chạy trong một giao dịch; không bảng nào dời nửa chừng |
| Web cũ chạy trên cơ sở dữ liệu đã dời | Lỗi "bảng không tồn tại"; ghi chú phát hành yêu cầu dừng web trước; đường lùi là script ở §4.2 |
| Hasura khởi động trước migrate | Metadata không khớp; `make platform-up` đã khởi động lại Hasura sau migrate, smoke kiểm `inconsistent_objects` rỗng |
| Nơi nhận sự kiện sập | Sự kiện nằm trong `core.outbox`, con trỏ không tiến, thử lại theo lùi dần |
| Nơi nhận từ chối một sự kiện (`4xx` khác `408`, `429`) | Thử lại 2 lần cách 2 giây, ghi `core.outbox_failures`, cảnh báo, đi tiếp ngay |
| Nơi nhận lỗi tạm thời mãi (mạng, `5xx`, `408`, `429`) | Sau 12 lần lùi dần: ghi `core.outbox_failures`, cảnh báo, đi tiếp |
| `dxos-outbox` sập | Không sự kiện nào mất; nghiệp vụ không bị chặn; nhịp tim cũ sinh cảnh báo hệ thống |
| Plugin phát sự kiện cho HTX khác | 403, như mọi API lõi của plugin |
| Cổng hoặc Hasura không trả lời khi đọc lõi | `CoreUnavailableError` như năm trình đọc hiện có; trang hiện trạng thái lỗi, không rơi về Prisma |

## 6. Kiểm thử

- Test tích hợp Postgres trong CI (§4.3), gồm tới-lùi-tới của từng đợt dời.
- Test metadata Hasura: tên trường gốc trước và sau từng đợt giống hệt nhau.
- Go: `go vet`, `go test` cho `platform/outbox` (khớp chủ đề; lỗi tạm thời lùi dần và bỏ qua sau 12 lần; lỗi cố định bỏ qua sau 2 lần thử lại và không chặn sự kiện của HTX khác đứng sau; từ chối URL ngoài danh sách; không theo chuyển hướng), và test trên Postgres thật cho con trỏ và thứ tự.
- Jest: trình đọc mới với cổng giả; test chốt chặn.
- Pytest: quyền Hasura của `farmer` trên `htx_memberships` và `notifications` (§4.5).
- Smoke: phần `[outbox]` mới (ghi phiếu cân, sự kiện xuất hiện, nơi nhận giả nhận đúng một lần theo thứ tự, nơi nhận sập rồi sống lại nhận bù); các smoke hiện có chạy nguyên trạng qua cả hai đợt dời.
- Playwright: bộ hiện có, không đổi.

## 7. Nghiệm thu

1. `\dt public.*` chỉ còn `_prisma_migrations`; `core` có đúng các bảng ở §4.1; `app_tea` có đúng 28 bảng.
2. HTX `TC` chạy trọn các smoke và kịch bản trình duyệt hiện có, không sửa khẳng định nào.
3. Trường gốc GraphQL của mọi bảng đã dời giữ nguyên tên.
4. Trigger kiểm toán có trên mọi bảng trong danh sách sau khi cài mới và sau khi nâng cấp; `audit.verify_chain()` vẫn đúng.
5. Ghi một phiếu cân chè: trong 5 giây có một dòng `tea.leaf_ticket.created` trong `core.outbox` và nơi nhận thử nghiệm nhận được nó. Một sự kiện bị nơi nhận trả `422` được ghi vào `core.outbox_failures` và sự kiện của HTX khác đứng sau nó tới nơi trong vòng 10 giây.
6. Tạo một thông báo: workflow n8n nhận webhook `core.notification.created` (khi n8n chạy).
7. `dxos-agent` đọc được sự kiện của HTX mình và không đọc được sự kiện của HTX khác.
8. Trang thông báo, bản tin và hồ sơ HTX đọc qua `CoreGatewayClient`; test chốt chặn xanh. Nông hộ chỉ đọc được dòng thành viên của chính mình và thông báo gửi cho mình hoặc thông báo chung của HTX mình.
9. Một app có id `tea` bị `./dxos validate` từ chối.
10. Đường lùi của từng đợt dời chạy được trên Postgres thử và giữ nguyên dữ liệu.

## 8. Chia việc

| # | Việc | Bản phát hành |
|---|---|---|
| 1 | Lưới an toàn: CI chạy test tích hợp, test bố trí, khoá id `tea`, agent lọc theo gói | 1.30.0 |
| 2 | Đợt 1: dời 8 bảng lõi sang `core` (Prisma `multiSchema`, `search_path`, Hasura, script khởi tạo, đường lùi) | 1.30.0 |
| 3 | Đợt 2: dời 28 bảng chè sang `app_tea` | 1.31.0 |
| 4 | `core.outbox`, `core.emit_event`, các chủ đề, API phát sự kiện cho plugin | 1.32.0 |
| 5 | Dịch vụ Go `dxos-outbox`, nơi nhận n8n và agent | 1.32.0 |
| 6 | Đọc lõi qua cổng, test chốt chặn | 1.33.0 |
| 7 | Nghiệm thu, tài liệu, ghi chú nâng cấp | 1.33.0 |

Việc 1 đi trước mọi việc khác. Việc 2 rồi 3 theo thứ tự. Việc 4 và 5 cần `core` (sau việc 2). Việc 6 cần việc 2.

## 9. Các điểm đã tự quyết, cần chủ dự án xem lại

1. **`platform`, `audit`, `telemetry` giữ tên.** Lộ trình viết "giữ bảng lõi ở schema `core`", nhưng `AiProposal`, `AuditEvent`, `InstalledApp` đã sống ở các schema đó với hàng trăm câu SQL ghi tên đầy đủ. Đổi tên chỉ để gom về một chữ `core` là rủi ro không đổi lấy gì. `core` nhận các bảng đang ở `public` và bảng outbox.
2. **`households`, `market_data`, `fx_rates`, `chat_history` thuộc lõi; chứng chỉ, đối tác, sổ cái, bán hàng thuộc `app_tea`.** Lộ trình không phân loại 17 bảng này. Tiêu chí em dùng: bảng nào mọi ngành đều cần và không tham chiếu bảng chè thì thuộc lõi.
3. **Cầu nối `search_path` ở lại sau giai đoạn 2.** Ghi tên schema vào khoảng 340 câu SQL, 16 câu n8n và 165 chỗ trong smoke là một đợt sửa rộng, không đổi hành vi, dễ sót. Bảng đã ở đúng schema; việc ghi tên đầy đủ có thể làm dần sau.
4. **Không viết lại API lõi bằng Go trong giai đoạn này.** Quyết định 6 của ADR ưu tiên Go cho "Core Backend API và dịch vụ outbox khi tách khỏi Next.js". Dịch vụ outbox là mã mới nên viết bằng Go. API lõi cho plugin (giai đoạn 0) đang chạy, có test và có nghiệm thu; viết lại nó không nằm trong nghiệm thu của giai đoạn 2 và là rủi ro hồi quy thuần tuý.
5. **"`tea-core` cài và gỡ độc lập như `shrimp-farm`" chưa đạt ở giai đoạn này.** Sau giai đoạn 2, dữ liệu chè nằm riêng ở `app_tea` và gói chè bật tắt được cho từng HTX, nhưng giao diện và nghiệp vụ chè vẫn nằm trong `apps/web`. Tách chúng thành một plugin là một giai đoạn riêng, lớn hơn cả giai đoạn này; nghiệm thu của lộ trình cho Phase 2 không đòi điều đó.
6. **Sự kiện do mã gọi `core.emit_event`, không do trigger sinh tự động.** Trigger trên mọi bảng thì không cần sửa mã, nhưng không biết `htx_code` của các bảng chỉ thừa kế HTX qua bảng cha, và sẽ phát cả những thay đổi không ai cần. Gọi tường minh ở tám chỗ thì đúng HTX và đúng nghĩa.
7. **Tải trọng sự kiện không mang dữ liệu cá nhân hay số tiền.** Nơi nhận đọc chi tiết qua cổng bằng quyền của mình.
8. **Agent đọc sự kiện bằng con trỏ qua API của web, không nhận webhook.** `dxos-agent` hôm nay là một vòng lặp, không phải máy chủ; mở cổng nghe cho nó là thêm bề mặt tấn công không cần thiết.
9. **Hai đợt dời là hai bản phát hành.** Nếu đợt lõi có vấn đề trên máy của anh hay trên bản demo thì chỉ phải lùi 8 bảng.
10. **Bản demo trực tuyến không được nâng cấp tự động qua các bản này.** Mỗi đợt dời cần dừng web trước khi migrate; em sẽ chỉ làm khi anh đồng ý.

## Ghi chú sau triển khai

Giai đoạn 2 phát hành trong v1.30.0 (việc 1 và 2), v1.31.0 (việc 3), v1.32.0 (việc 4 và 5) và v1.33.0 (việc 6 và 7). Thân đặc tả ở trên giữ nguyên; phần này ghi cái gì kiểm từng mục nghiệm thu của §7 và chỗ mã khác đặc tả.

### Bảng nghiệm thu (§7)

"Job" là tên job trong `.github/workflows/ci.yml`. "Mới" là kiểm tra thêm ở việc 7; "có sẵn" là kiểm tra đã chạy trong CI từ các việc trước.

| Mục | Kiểm tra | Job | Mới / có sẵn |
| --- | --- | --- | --- |
| 1 | `database-layout-postgres.integration.test.ts`: "holds exactly the expected tables in public, core and app_tea" (`public` đúng `_prisma_migrations` và `spatial_ref_sys`; `core` đúng 8 bảng lõi và 4 bảng `outbox*`; `app_tea` đúng 28 bảng), cùng "has no table name in more than one of ..." và "leaves no table in public besides _prisma_migrations"; `scripts/db-integration.sh` `expect_in` | Database Integration Tests | Mới (đúng tập hợp bảng); phần còn lại có sẵn |
| 2 | Các smoke và bộ Playwright chạy nguyên trạng trên HTX `TC`; những khẳng định có đổi nghĩa được liệt kê ở mục "Mục 2" dưới đây | Platform Smoke Test, Browser Smoke (Core), Browser Smoke (Store & Apps), Mini-app Smoke | Có sẵn (kèm danh sách) |
| 3 | `platform/tests/test_hasura_root_fields.py` (`test_every_tracked_table_keeps_its_bare_graphql_name`, `test_a_table_outside_public_names_itself_explicitly`, ...) ghim tên trường gốc; `smoke-platform.sh` gọi GraphQL bằng các tên đó và kiểm `get_inconsistent_metadata` | Platform Unit Tests (Platform Script Tests); Platform Smoke Test | Có sẵn |
| 4 | `database-layout-postgres.integration.test.ts` "captures every audited table with the dxos_audit_row trigger" (sau khi cài mới và sau khi `db-integration.sh` đã lùi rồi migrate lại, tức sau nâng cấp); `smoke-platform.sh` dòng 15-19 (mọi bảng của `03-audit-triggers.sql` có trigger) và `audit.verify_chain()` ở dòng 179, 185, 190, 193, 212, 230, 280 | Database Integration Tests; Platform Smoke Test | Có sẵn |
| 5 | `smoke-outbox.sh` dòng 132 (hai phiếu cân thành dòng `core.outbox` trong 5 giây), 135 (nơi nhận giả nhận), 151 (sự kiện của LB tới trong 10 giây sau một `422` của TC), 154 (`core.outbox_failures`); `outbox-postgres.integration.test.ts`; Go: `go test ./...` của `platform/outbox` | Platform Smoke Test (bước "Outbox Smoke"); Database Integration Tests; Platform Unit Tests (Outbox Unit Tests) | Có sẵn |
| 6 | **Không có trong CI.** Không job nào nhập workflow `mattermost-push` và đăng ký n8n. Kiểm bằng tay trên stack đang chạy sau khi phát hành 1.33.0 (`make up-workflow`, tạo một thông báo, xem lượt chạy của webhook `outbox-notification`). Phía lõi (`core.notification.created` vào `core.outbox`) có `outbox-producers/notification.test.ts` | Unit Tests (chỉ phần phát sự kiện) | Chưa có kiểm tự động |
| 7 | `smoke-outbox.sh` dòng 192-201, 212 (agent của TC đọc sự kiện của TC, không đọc của LB, sự kiện không có HTX không giao cho ai); `agent-events-postgres.integration.test.ts`; `internal-agent-events-routes.test.ts` | Platform Smoke Test; Database Integration Tests; Unit Tests | Có sẵn |
| 8 | `infrastructure/core/gateway-core-readers.test.ts` và `architecture/core-model-access.test.ts` (test chốt chặn); `platform/tests/test_hasura_farmer_permissions.py` (quyền của `farmer`); `smoke-platform.sh` dòng 104-161 (hai nông hộ của hai HTX, mỗi người chỉ thấy dòng thành viên và thông báo của mình, bản tin của HTX mình hoặc dùng chung) | Unit Tests; Platform Unit Tests; Platform Smoke Test | Có sẵn |
| 9 | `platform/cli/tests/test_manifest.py`: `test_a_reserved_schema_is_refused` và `test_cli_validate_refuses_the_reserved_id` (chạy `./dxos validate` trên app id `tea`, thoát mã 1, nêu `app_tea`); `test_commands.py`: `test_prepare_refuses_a_reserved_schema_before_anything_is_prepared` | Platform Unit Tests (DXOS CLI Unit Tests) | Có sẵn |
| 10 | `scripts/db-integration.sh`, hàm `round_trip`: thêm một dòng vào mỗi bảng, chụp số dòng và md5, lùi chè, lùi lõi, `migrate deploy` lại, so từng bảng; script lõi phải từ chối khi `app_tea` còn bảng | Database Integration Tests | Có sẵn |

Hai chỗ khác chữ của §7: mục 1 đọc là "`public` chỉ còn `_prisma_migrations` và các bảng do extension sở hữu" (PostGIS giữ `spatial_ref_sys` ở `public`; bài kiểm tra mới yêu cầu đúng hai bảng đó, không rộng hơn); mục 6 kiểm bằng tay như trên.

### Mục 2: những khẳng định đã đổi nghĩa từ `e46e2876` (1.29.0)

Đối chiếu `git diff e46e2876..HEAD` trên `platform/tests/*.sh`, `platform/tests/*.py`, `platform/cli/tests`, `apps/web/tests/e2e` và `apps/web/src/__tests__`. Chỉ liệt kê khẳng định có sẵn bị đổi; test mới không nằm ở đây. Không khẳng định nào bị xoá để cho qua: mỗi dòng dưới đây có lý do.

- Số PASS CI so sánh: `platform/tests/smoke-apps.sh:1295` đổi 149 thành 167 (15 dòng của việc 6 cho quyền đọc qua cổng, 3 dòng của các việc trước: bảng kiểm toán, view tài sản đăng ký, metadata Hasura nhất quán); đây là số dòng `PASS` của `make platform-smoke`, tăng vì có kiểm tra mới, không có kiểm tra nào bị bỏ.
- Danh sách thông báo qua cổng, `apps/web/src/__tests__/app/api/notifications-tenant.test.ts:67` và `:75`: trước ghim `prisma.notification.findMany` với mệnh đề `where`; nay ghim yêu cầu gửi cổng bằng vai của người gọi (Hasura lọc), và Prisma không được gọi. Lý do: danh sách của mọi vai trừ `accountant` đọc qua cổng (việc 6).
- Cùng tệp, `:112` (luồng trực tiếp của chuông): mệnh đề `where` mất nhánh "không người nhận, không HTX" (`OR: scoped.OR.slice(0, 2)`), nên dòng `SYSTEM` của n8n không còn tới chuông. Đây là chỗ hẹp lại có chủ ý (xem dưới). Các khẳng định "which null-recipient rows a user can see" nay chạy với vai `accountant`, vì chỉ vai đó còn đọc qua Prisma.
- `tenant-routes.test.ts:122` (`/api/bulletin`), `manager-bulletin-page.test.tsx`, `farmer/bulletin-page.test.tsx`, `officer-bulletin-page.test.tsx`, `neutral-wording.test.tsx`: trước mock `PrismaBulletinRepository` hoặc `prisma.bulletin.findFirst/findMany`; nay mock `GatewayBulletinReader` và `getCoreToken`. Lý do: bản tin và hồ sơ HTX đọc qua cổng. `manager-bulletin-page` ghim `findRecent(50)` thay cho `where`/`take` của Prisma (lọc nay do Hasura).
- Chữ ký có thêm đối số cuối `{ htxCode: 'TC' }` (HTX của nơi ghi, cho sự kiện `core.notification.created`): `notification-actions.test.ts`, `field-actions.test.ts`, `improvement-adopt.test.ts`, `review-disease-report.usecase.test.ts`, `broadcast-announcement-usecase.test.ts`, `telegram/chat/actions/admin-actions.test.ts`, `infrastructure/apps/core-app-notifier.test.ts:44`. Nghĩa không đổi, chỉ thêm đối số mà việc 4 yêu cầu.
- `members-tenant.test.ts:21` và `:329`: `notification.createMany` thành `createManyAndReturn` (mỗi dòng cần id cho sự kiện của nó), cộng mock `$transaction`; `diagnosis-farmer-isolation.test.ts`: mock `prisma` có `$transaction`; `reject-journal-entry`, `flush-assignment`, `prisma-proposal-repository`, `notifications-accountant`, `role-layout-*.test.tsx`: chỉ thêm mock mà mã mới nhập (`emitEvent`, `emitNotificationsCreated`, `getCoreToken`).
- Bộ test về schema: `schema-phase1-s4.test.ts:39`, `schema-phase2-certificates.test.ts:14`, `schema-phase3-sales.test.ts` (ba enum): biểu thức chính quy thêm `@@schema("public")` vào cuối enum (enum ở lại `public`, Prisma `multiSchema` đòi dòng đó); các giá trị enum không đổi.
- `db/app-packs-postgres.integration.test.ts:37-39`: tìm `htx_profiles` bằng `to_regclass('htx_profiles')` (theo `search_path`) thay cho `public.htx_profiles`, và chỉ tạo bảng giả khi không có bảng nào; `CREATE TABLE IF NOT EXISTS` chỉ nhìn schema đầu của đường dẫn nên sẽ không thấy bảng ở `core`.
- `db/demo-seed-postgres.integration.test.ts:87`: kỳ quyết toán lấy theo `htx_code: 'TC'` và `date_to` mới nhất, vì các bộ khác trong cùng lần chạy `db-integration.sh` giờ cũng tạo kỳ cho HTX khác. Cùng khẳng định về kỳ đã đóng của TC.
- `components/sales/sales-screens.test.tsx:46`: máy chủ giả trả `{ data: receivables }` thay cho `receivables`: sửa lỗi thật của màn "Bán hàng" (mã cũ lưu cả thân trả lời, CHANGELOG 1.32.0 "Fixed"), khẳng định về hiển thị không đổi.
- `smoke-platform.sh:238` (vòng kiểm trigger của từng bảng): trigger kiểm toán tìm bằng `tgrelid='<bảng>'::regclass` thay cho `'public.<bảng>'::regclass` (bảng đã dời; tên không ghi schema tìm theo `search_path`). Ngay trên đó có thêm kiểm tra mới đọc danh sách bảng từ `03-audit-triggers.sql` và tìm trigger ở bất kỳ schema nào.
- `smoke-dataops.sh:107`: câu đếm thửa ghi `app_tea.parcels`, `core.households`, `core.htx_profiles` thay cho `public.*`; cùng nghĩa.
- `smoke-dataops.sh:179-187` (phép kiểm "migrations match schema.prisma"): dựng lại cơ sở dữ liệu `prisma_shadow` mới, chạy `migrate deploy` vào đó rồi so với `schema.prisma` bằng `migrate diff --from-schema-datasource`, thay cho `migrate diff --from-migrations`; lý do: `--from-migrations` không hiểu `multiSchema` và báo mọi bảng vừa thêm vừa xoá. Cùng yêu cầu "lịch sử migration cho ra đúng `schema.prisma`".
- `platform/tests/test_compose_files.py:489-490`: view `telemetry.registered_assets` chỉ thêm phần chè khi bốn bảng cùng tìm thấy, theo thứ tự `core`, `app_tea`, `public` (trước: hai bảng ở `public`).
- `platform/tests/test_hasura_agent_permissions.py:87`, `:96-99`, `:113`: khoá quyền theo `core.<bảng>` hoặc `app_tea.<bảng>` thay cho `public.<bảng>` (cột và bộ lọc giữ nguyên); thêm `test_htx_profiles_expose_the_industry_packs_and_nothing_personal`.
- `platform/cli/tests/test_dxos_script.py:473` (và test mới ngay dưới): `docker ps -q web` thành `ps -aq web` trong `./dxos` và Makefile, vì `make web-stop` dừng web trước khi migrate và app tạo lại lúc đó vẫn phải lấy `AUTH_URL` của web đã dừng.
- `platform/tests/test_ci_change_scope.py:11`: tập job nặng thêm `db-integration` (job mới của việc 1, bị bỏ qua cùng các smoke khi chỉ đổi tài liệu).
- Smoke `[outbox]` (`smoke-outbox.sh:96-101`): mỗi hộ của smoke có số điện thoại riêng (`households.phone` là duy nhất giữa các HTX và các seed dùng sẵn `0900000001` đến `04`); đây là tệp mới của việc 5, ghi lại vì chủ dự án hỏi, không phải khẳng định có sẵn bị đổi.
- Playwright (`apps/web/tests/e2e/story/*.spec.ts`, `visual/screens.spec.ts`, `tools/store-screenshots.spec.ts`): chỉ đổi dòng `import` để dùng `test` chung có nạp lại khung mini-app bị `net::ERR_NETWORK_CHANGED` một lần; không khẳng định hay thời hạn nào đổi.

### Chỗ mã khác đặc tả

- **`public` giữ `spatial_ref_sys`** (xem mục 1 ở trên và ghi chú đợt 2).
- **Con trỏ của bộ đọc outbox** là `(txid, id)` và chỉ đọc dòng có `txid < pg_snapshot_xmin(pg_current_snapshot())`, không phải con trỏ `id` thuần: id lấy từ sequence còn commit thì đến lệch thứ tự, con trỏ theo `id` có thể vượt qua một dòng chưa commit và không bao giờ thấy nó. Thêm cột `core.outbox.txid` và `core.outbox_cursors.last_txid`; hệ quả đã biết: một giao dịch nghiệp vụ mở lâu làm chậm giao mọi sự kiện sau nó.
- **`15-core-outbox.sql` chờ `_prisma_migrations`:** tệp là SQL (không qua Prisma) và đụng schema `core`, mà schema đó do migration đợt 1 tạo; nên tệp không làm gì cho tới khi migration đầu tiên chạy, và bốn bảng chỉ có sau `platform-init` lần hai (README và `dev-setup.md` nêu).
- **Lỗi của dịch vụ đẩy cũng ghi `platform.system_alerts`** (nguồn `outbox`, báo cho quản lý của HTX của sự kiện), ngoài `core.outbox_failures` (§4.4 và §5 đã đòi cảnh báo); chỗ khác duy nhất là phải nới ràng buộc `source` của bảng đó (`09-telegram.sql`) để nhận `outbox`.
- **`make stop-extras` bỏ đăng ký n8n và `make up-workflow` chỉ đăng ký khi đã nhập và bật `mattermost-push` mới** (kiểm bằng CLI của n8n, không gọi webhook): n8n trả 404 cho webhook cho tới lúc đó. Trên stack dựng bằng `make platform-up` hay `make demo-up`, n8n chưa được đăng ký cho tới khi chạy `make up-workflow`; Mattermost đẩy theo lịch (mỗi 15 phút) làm lưới an toàn.
- **`core.outbox_failures` khoá theo `consumer`** (tên đăng ký, khoá chính `(consumer, outbox_id)`) và có `error_class` (`transient` hay `permanent`) và `status_code`, không có `subscription_id` như §4.4; **sự kiện toàn hệ thống có `htx_code` NULL**, không phải rỗng như §4.4.
- **Mẫu chủ đề** của `./dxos events subscribe` là tên đầy đủ hoặc tiền tố kết thúc bằng `.*` (ví dụ `core.*`), không phải `*` trần như §4.4; mã kiểm là `PREFIX_RE` trong `platform/cli/dxos_cli/outbox.py`.
- **Không có trình đọc thành viên nào được chuyển sang cổng:** trang thành viên đọc Keycloak, không đọc `htx_memberships`; chỉ quyền Hasura của bảng này được thêm (nông hộ chỉ thấy dòng của mình).
- **Thông báo của kế toán vẫn đọc bằng Prisma:** Hasura chưa có vai `accountant`, nên danh sách và luồng của vai đó giữ nguyên quy tắc cũ.
- **Quản lý không còn thấy cảnh báo hệ thống của n8n trên chuông** (dòng `SYSTEM`, không người nhận, không HTX): qua Hasura một dòng không thuộc HTX nào không khớp bộ lọc của vai nào, nên bị hẹp lại có chủ ý theo quy tắc của chủ dự án; luồng trực tiếp của chuông dùng cùng quy tắc.
- **Quyền Hasura của bản tin có chốt `htx_code <> ''`** (v1.33.0, việc 7): nhánh theo HTX của bộ lọc `bulletins` cho `farmer`, `manager`, `officer` thêm `_neq: ''`, cùng dạng với `htx_memberships` và `notifications`, để token không có `htx_code` không khớp bản tin có mã rỗng; bản tin dùng chung (`htx_code` null) vẫn thấy. `test_hasura_farmer_permissions.py` ghim.
- **Kế hoạch** `docs/plans/2026-11-30-v2-phase2-data-split.md` không có dòng trạng thái, nên không đổi.
