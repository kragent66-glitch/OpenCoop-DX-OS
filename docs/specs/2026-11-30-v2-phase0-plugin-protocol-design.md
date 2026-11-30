<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Đặc tả thiết kế — OpenCoop DX-OS v2.0, Giai đoạn 0: Giao thức Plugin và Dịch vụ Lõi

> **Trạng thái:** Chủ dự án duyệt ngày 2026-11-30. Giai đoạn 0 đã triển khai ở v1.27.0 và v1.28.0 (2026-11-30); kế hoạch ở [docs/plans/2026-11-30-v2-phase0-plugin-protocol.md](../plans/2026-11-30-v2-phase0-plugin-protocol.md). Những chỗ mã khác đặc tả ghi ở "Ghi chú sau triển khai".
> **Căn cứ:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md) (quyết định 3, 4, 6), [product-roadmap-v2.md](../product-roadmap-v2.md) (Phase 0: Epic 0.1, 0.2, 0.3 và nghiệm thu), [ADR 0002](../adr/0002-miniapp-architecture.md), [Hướng dẫn viết mini-app](../miniapps.md).
> **Cách duyệt:** chủ dự án duyệt hướng thiết kế trong phiên làm việc ngày 2026-11-30 và nêu ba ràng buộc bắt buộc (§2, R1–R3). Các điểm lộ trình chưa nói rõ được quyết ở §10 và cần chủ dự án xem lại.

## 1. Mục đích

Hôm nay một mini-app chỉ là một màn hình phụ: nó có schema riêng và route riêng, nhưng không ghi được vào chuỗi kiểm toán, không đăng ký được thực thể có cảm biến, không gửi được thông báo, và không tự mang theo tự động hóa. Muốn làm một ngành mới (nuôi tôm, vải, lúa) thì phải sửa lõi.

Giai đoạn 0 mở rộng hợp đồng giữa lõi và plugin để **một plugin độc lập, viết bằng ngôn ngữ bất kỳ, gánh được nghiệp vụ của một ngành mà không sửa một dòng mã lõi**. Giai đoạn này chưa làm ngành mới và chưa đổi giao diện. Đó là việc của giai đoạn 1.

## 2. Mục tiêu, ràng buộc, ngoài phạm vi

**Mục tiêu**
- G1. **Danh tính app.** Lõi biết chắc app nào đang gọi mình, và app chỉ làm được những dịch vụ nó đã khai trong manifest.
- G2. **Dịch vụ lõi cho plugin** qua một bộ API nội bộ: ghi chuỗi kiểm toán, đăng ký thực thể và đọc số đo, đọc thực thể theo NGSI-LD, tải tệp qua ClamAV, gửi thông báo.
- G3. **`telemetry.asset_types`.** Plugin khai loại thực thể và cảm biến của mình. Cài xong là bộ nhận MQTT nhận số đo cho loại đó.
- G4. **`workflows`.** Plugin mang theo workflow n8n. `./dxos install` nạp và bật, `./dxos remove` tắt.
- G5. **`agent.workers`.** Plugin khai tác vụ nền để `dxos-agent` gọi theo lịch; kết quả là đề xuất chờ người duyệt.
- G6. **`dashboards`.** Plugin khai thẻ số liệu của mình. Giai đoạn 0 chỉ khai báo và kiểm tra; hiển thị ở giai đoạn 1.

**Ràng buộc bắt buộc (chủ dự án nêu ngày 2026-11-30)**
- R1. **Cách ly HTX.** Mọi lời gọi API lõi đều gắn với đúng một `htx_code` lấy từ ngữ cảnh đã xác thực (§4.2). Lõi không bao giờ đọc `htx_code` từ thân hay tham số của yêu cầu. App ở HTX này không đọc, không ghi được dữ liệu của HTX khác.
- R2. **Gỡ app không làm mất lịch sử.** `./dxos remove` gỡ container, route gateway, tệp compose, khóa gateway và tắt workflow. Nó **không bao giờ** xóa dòng nào trong `audit.events` (xóa là gãy chuỗi SHA-256), và không xóa thực thể hay số đo: thực thể chỉ chuyển sang ngừng hoạt động.
- R3. **Topic MQTT tổng quát.** Quy ước chung là `htx/<htx_code>/<asset_kind>/<asset_code>/<sensor>`. `plot` và `batch` giữ nguyên hành vi; loại mới của plugin dùng cùng quy ước.

**Điều cấm**
- Không manifest hiện có nào phải sửa. Mọi khóa mới đều tùy chọn, `apiVersion` giữ `dxos/v1`.
- Không đổi hành vi nhận số đo của `plot` và `batch`: cùng ngưỡng, cùng lý do từ chối, cùng bảng lưu.
- Không lệnh `dxos` nào xóa dữ liệu trong schema `audit` và `telemetry`, kể cả `remove --purge`.
- Workflow của plugin không được chạy mã tùy ý trong n8n (§4.5).
- Tiền và an toàn thực phẩm vẫn luôn cần người duyệt. `agent.workers` chỉ tạo đề xuất, không tự thực thi.

**Ngoài phạm vi giai đoạn 0**
- Gói ngành theo HTX (`enabled_packs`), menu trung tính, plugin `shrimp-farm`: giai đoạn 1.
- Tách bảng chè, chuyển `prisma.*` qua gateway, `core.outbox`: giai đoạn 2.
- Zalo ZNS cho plugin. Mỗi tin ZNS phải dùng mẫu Zalo đã duyệt trước, cần một thiết kế riêng cho mẫu do plugin khai.
- Hiển thị `dashboards` trên màn hình Tổng quan.
- Mã Go. Giai đoạn 0 chỉ sửa các thành phần đang có bằng ngôn ngữ của chúng (§9).
- Lưu lạnh Parquet cho số đo của loại thực thể mới (hiện chỉ `sensor_readings` có).
- App tự tải tệp lên từ tiến trình máy chủ của nó. URL tải lên dành cho trình duyệt của người dùng.
- Xóa hẳn workflow khỏi n8n (§4.5 giải thích).

## 3. Hiện trạng đã kiểm trên `origin/main` (1.26.4)

| Hạng mục | Thực tế |
|---|---|
| Role `accountant` trong manifest | Đã có từ v1.26.0 |
| Healthcheck không phụ thuộc Python | Đã có từ v1.26.0: `runtime.healthcheck` là lệnh exec-form; phép thử Python chỉ là mặc định |
| Mẫu plugin không phải Python | Đã có: `miniapps/hello-node` |
| Schema riêng cho app | Đã có: role và schema `app_<id>`, migration chạy bằng role của app |
| Khóa gateway theo app | Đã có một chiều: gateway gắn `X-Dxos-App-Gateway` để app biết yêu cầu đi qua gateway |
| App gọi lõi | Chỉ có 3 route bán hàng `/api/internal/apps/sales/*`, xác thực bằng token của người dùng. Lõi không biết app nào gọi |
| Chuỗi kiểm toán | `audit.record_event(source, op, subject, details)` có sẵn. Role của app không có quyền gọi |
| Thực thể | `telemetry.assets (tenant_code, asset_kind, asset_code)` và view `telemetry.registered_assets` |
| Bộ nhận MQTT | Chỉ nghe `htx/+/plot/+/+` và `htx/+/batch/+/+`; ngưỡng cảm biến viết cứng trong `payload.py` |
| n8n | Nằm trong compose lõi. Workflow của repo được nạp tay; không có mã nào nạp tự động |
| Khối `agent` | Có `suggestions` (agent gọi mỗi 30 phút) và `actions` |

## 4. Thiết kế

### 4.1 Các khóa mới trong `app.yaml`

Tất cả đều tùy chọn. Ví dụ đầy đủ:

```yaml
requires:
  core: ">=1.27.0"
  services: [audit, files, notify]

telemetry:
  asset_types:
    - kind: sample_tank
      label_vi: Bể mẫu
      ngsi_type: Tank
      sensors:
        - { name: level, unit: cm, min: 0, max: 300 }
        - { name: water_temp, unit: "°C", min: 0, max: 50 }

workflows:
  - name: nightly
    file: workflows/nightly.json

agent:
  actions: [ ... ]
  workers:
    - name: tank-watch
      path: /agent/tank-watch
      every_minutes: 30

dashboards:
  - id: tank-overview
    title_vi: Tổng quan bể
    path: /dashboards/tank-overview
    roles: [manager, officer]
```

| Khóa | Quy tắc |
|---|---|
| `requires.services` | Tập con của `audit`, `files`, `notify`, không trùng. App chỉ gọi được dịch vụ đã khai. Quyền dùng API thực thể đi theo `telemetry.asset_types`, không cần khai ở đây |
| `telemetry.asset_types` | 1–5 loại. `kind` khớp `^[a-z][a-z0-9_]{1,30}$`, không được là `plot` hay `batch`. `label_vi` 1–60 ký tự. `ngsi_type` tùy chọn, khớp `^[A-Z][A-Za-z0-9]{1,40}$`. `sensors` 1–12 mục; `name` khớp `^[a-z][a-z0-9_]{1,40}$`, `unit` 1–16 ký tự, `min < max` và đều là số hữu hạn |
| `workflows` | 1–5 mục. `name` khớp `^[a-z][a-z0-9-]{1,30}$`, không trùng. `file` là đường dẫn tương đối trong thư mục app, đuôi `.json`, tối đa 256 KB. Nội dung theo §4.5 |
| `agent.workers` | 1–5 mục. `name` khớp `^[a-z][a-z0-9-]{1,30}$`, không trùng. `path` nằm dưới một tiền tố trong `routes.protected`, không trùng `suggestions` hay `path` của hành động. `every_minutes` nguyên, 30–1440 |
| `agent` | Bắt buộc `actions`, và ít nhất một trong `suggestions`, `workers`. Manifest cũ có cả hai vẫn hợp lệ |
| `dashboards` | 1–6 mục. `id` khớp `^[a-z][a-z0-9-]{1,30}$`, không trùng. `title_vi` 1–60 ký tự. `path` nằm dưới một tiền tố `routes.protected` mà mọi vai trong `roles` đều được vào |

`./dxos validate` còn từ chối:
- manifest dùng bất kỳ khóa mới nào mà `requires.core` thấp hơn `1.27.0`;
- app `generated: true` (app do máy sinh) khai `requires.services`, `telemetry`, `workflows` hoặc `agent.workers`.

Manifest đầy đủ vẫn được lưu trong `platform.installed_apps.manifest`, nên web và agent đọc được khóa mới mà không đổi bảng.

### 4.2 Danh tính app và HTX khi gọi lõi

**App gọi lõi ở đâu.** App gọi `${DXOS_CORE_INTERNAL_URL}/api/internal/apps/core/...` (mặc định `http://apisix:9081`, biến môi trường `tea-shop` đang dùng).

**App chứng minh mình là ai.** App gửi header `X-Dxos-App-Gateway` với giá trị `DXOS_APP_GATEWAY_SECRET` trong tệp env của nó. Đây là khóa riêng của từng app mà gateway đã dùng để chứng minh mình với app; giờ dùng thêm chiều ngược lại. Không thêm khóa mới.

**Gateway làm gì.** Với app có `requires.services` hoặc `telemetry.asset_types`, `./dxos` ghi thêm một route vào mảnh gateway của app:

- id `app-<id>-core-1`, uri `/api/internal/apps/core/*`, chỉ trên cổng nội bộ 9081;
- chỉ khớp khi header `X-Dxos-App-Gateway` đúng bằng khóa của app đó;
- viết lại đường dẫn thành `/api/internal/app-core/<id>/...`, gắn `X-Dxos-Gateway` (khóa nội bộ của lõi) và bỏ `X-Dxos-App-Gateway`;
- giới hạn 300 yêu cầu mỗi phút cho mỗi app.

Mã app nằm trong đường dẫn do gateway viết lại, không nằm trong header do app gửi. Không route nào khác của gateway dẫn tới `/api/internal/app-core/*`, nên app không thể tự khai mình là app khác. `sync_gateway` tự ghi lại mã app và khóa vào route này ở mỗi lần đồng bộ, giống cách nó đang ghi lại header khóa, và từ chối mảnh nào có route `core` sai khuôn.

**Lõi kiểm tra gì.** Mọi route dưới `/api/internal/app-core/[appId]/` qua một hàm chung, theo thứ tự:

1. `X-Dxos-Gateway` đúng (như các route nội bộ khác). Sai: 401.
2. `appId` là app đang cài. Không: 404.
3. Xác định HTX theo một trong hai chế độ:
   - **Chế độ người dùng:** có `Authorization: Bearer <token người dùng>` mà app chuyển tiếp nguyên vẹn. Lõi kiểm chữ ký token bằng `KeycloakUserTokenVerifier` (đã dùng cho `/api/internal/apps/sales/*`). `htx_code` lấy từ token. Nếu có thêm `X-Dxos-Htx` thì phải trùng, không thì 403 `HTX_MISMATCH`. Token không hợp lệ, hoặc là token dịch vụ (agent, staff): 401.
   - **Chế độ app:** không có `Authorization`. Bắt buộc có `X-Dxos-Htx: <htx_code>` hợp lệ. Dùng cho việc chạy nền: workflow gọi tới, worker của agent gọi tới.
4. App được bật cho HTX đó (`platform.app_enablements` có dòng của HTX hoặc dòng `*`). Không: 403 `APP_NOT_ENABLED`.
5. App đã khai dịch vụ tương ứng. Không: 403 `SERVICE_NOT_DECLARED`.

Kết quả là một ngữ cảnh `{appId, htxCode, actor}`. `actor` là mã người dùng ở chế độ người dùng, là `app:<id>` ở chế độ app. Mọi truy vấn và mọi dòng ghi của các API ở §4.3 đều lấy `htxCode` từ ngữ cảnh này (R1).

Ở chế độ app, app tự nêu HTX. Điều này không mở rộng quyền của app: nó chỉ nêu được HTX đã bật nó, và mọi thứ nó chạm tới đều nằm trong phần riêng của nó (nguồn kiểm toán `app:<id>`, loại thực thể nó sở hữu, thư mục tệp của nó).

### 4.3 API lõi cho plugin

Đường dẫn dưới đây là phần sau `/api/internal/apps/core`. Thân và phản hồi là JSON. Lỗi theo khuôn hiện có của web: `{ "error": { "code", "message" } }`.

**Kiểm toán** (cần `audit`)

`POST /audit/events`

```json
{ "op": "TANK_CLEANED", "subject": "sample_tank:T1", "details": { "by": "ca sáng" } }
```

- `op` khớp `^[A-Z][A-Z0-9_]{2,39}$`; `subject` 1–200 ký tự; `details` là object, tối đa 8 KB sau khi tuần tự hóa.
- Lõi gọi `audit.record_event('app:<id>', op, subject, {"htx_code": <ngữ cảnh>, "details": <details>})`, với `dxos.actor` đặt theo ngữ cảnh. `htx_code` do lõi ghi, app không ghi đè được.
- Trả 201: `{ "event_id", "event_hash", "recorded_at" }`. `event_hash` là mã SHA-256 (hex) của sự kiện trong chuỗi.
- Giai đoạn 0 chỉ có ghi. Đọc lại và kiểm chuỗi cho plugin làm ở giai đoạn 1, khi `shrimp-farm` cần cho tem QR.

**Thực thể và số đo** (cần `telemetry.asset_types`; chỉ với loại do chính app khai)

| Lời gọi | Việc làm |
|---|---|
| `PUT /assets/{kind}/{code}` | Đăng ký hoặc cập nhật thực thể. Thân: `{ "name_vi", "attributes": {...} }`. `code` khớp `^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`; `name_vi` 1–80 ký tự; `attributes` tối đa 4 KB. Gọi lại nhiều lần cho cùng kết quả. Thực thể đang ngừng thì hoạt động lại. 201 khi tạo mới, 200 khi cập nhật |
| `GET /assets?kind=` | Danh sách thực thể của HTX thuộc các loại của app, kèm cờ `active` |
| `DELETE /assets/{kind}/{code}` | Chuyển thực thể sang ngừng hoạt động (204). Không xóa dòng, không xóa số đo (R2) |
| `GET /assets/{kind}/{code}/readings?sensor=&from=&to=&limit=` | Số đo, mới nhất trước, tối đa 1.000 dòng mỗi lần |
| `GET /ngsi-ld/entities?type=` | Thực thể đang hoạt động theo NGSI-LD dạng chuẩn hóa: `id` là `urn:ngsi-ld:<ngsi_type>:<htx_code>:<code>`, mỗi thuộc tính và mỗi số đo mới nhất là một `Property` (số đo có `observedAt`). Thiếu `ngsi_type` thì dùng `kind` viết hoa chữ đầu |

Mỗi app tối đa 1.000 thực thể đang hoạt động cho một HTX. Vượt: 409 `ASSET_LIMIT`.

"Ghi NGSI-LD" trong lộ trình được hiểu là đăng ký thực thể kèm thuộc tính qua `PUT /assets`. Không dựng context broker.

**Tệp** (cần `files`)

| Lời gọi | Việc làm |
|---|---|
| `POST /files` | Thân: `{ "filename", "content_type", "size_bytes" }`. Trả `{ "key", "upload_url", "expires_in" }`. `key` là `apps/<id>/<htx_code>/<uuid>/<tên tệp đã làm sạch>` trong bucket riêng tư mà `dxos-scanner` đang quét. Tối đa 50 MB (giới hạn của bộ quét). Loại tệp theo cùng danh sách cho phép của tải tài liệu hiện có |
| `GET /files/status?key=` | `{ "status" }` là `pending` (chưa có kết quả quét), `clean` (sạch) hoặc `quarantined` (đã cách ly), suy ra từ `audit.file_scans` |
| `POST /files/download-url` | Thân `{ "key" }`. Chỉ cấp URL tải xuống khi tệp đã có kết quả quét sạch; chưa thì 409 `FILE_NOT_CLEAN` |

`key` phải bắt đầu bằng `apps/<id>/<htx_code>/` của đúng ngữ cảnh, không thì 403. App vì thế không đọc được tệp của app khác hay HTX khác.

**Thông báo** (cần `notify`)

`POST /notifications`

```json
{ "audience": { "roles": ["manager"] },
  "title_vi": "Bể T1 cạn nước", "body_vi": "Mực nước 12 cm, dưới ngưỡng 20 cm.",
  "link": "/manager/apps/hello-node/tanks/T1",
  "channels": ["in_app", "telegram"] }
```

- `audience` là `{ "roles": [...] }` (vai trong HTX) hoặc `{ "users": [...] }` (tối đa 20 mã người dùng, phải là thành viên của HTX đó; ai không phải thì bị bỏ qua).
- `title_vi` 1–80 ký tự, `body_vi` 1–500 ký tự, văn bản thuần. `link` tùy chọn, phải nằm trong khu vực của chính app (`/<vai trò>/apps/<id>/...`); không nhận URL ngoài.
- `in_app` dùng cổng thông báo trong ứng dụng sẵn có. `telegram` xếp tin vào hàng đợi Telegram sẵn có cho các tài khoản đã liên kết của người nhận; tin có tên app ở đầu. HTX chưa bật Telegram thì kênh này được bỏ qua.
- Trả 202: `{ "queued": { "in_app": 3, "telegram": 0 } }`.
- Mỗi app tối đa 30 thông báo mỗi giờ cho một HTX. Vượt: 429.

### 4.4 Thực thể và số đo

**Dữ liệu** (schema `telemetry`, tệp SQL khởi tạo của nền tảng, chạy lại nhiều lần được)

- Bảng mới `telemetry.asset_kinds`: `kind` (khóa chính), `owner_app`, `label_vi`, `ngsi_type`, `sensors` (jsonb: tên, đơn vị, min, max), `active`, `updated_at`.
- `telemetry.assets` thêm cột: `owner_app`, `name`, `attributes` (jsonb, mặc định `{}`), `active` (mặc định `true`), `registered_at`, `deactivated_at`. Dòng cũ và cách đăng ký thủ công trong README vẫn dùng được nguyên như trước.
- Bảng mới `telemetry.asset_readings`: `htx_code`, `asset_kind`, `asset_code`, `sensor`, `ts`, `value`, `ingested_at`; khóa chính `(htx_code, asset_kind, asset_code, sensor, ts)`, chỉ mục theo `ts`. Không có khóa ngoại, cùng lý do với `sensor_readings`: số đo phải sống lâu hơn thực thể.
- View `telemetry.registered_assets` giữ nguyên ba cột `(tenant_code, asset_kind, asset_code)`. Phần lấy từ `telemetry.assets` chỉ còn dòng `active`, và với loại không phải `plot`/`batch` thì loại đó phải đang `active` trong `asset_kinds`. Phần lấy từ bảng chè không đổi.

**Ai ghi gì**
- Loại thực thể: `./dxos` ghi khi cài (bước mới trong chuỗi bước cài đặt, có ghi nhật ký và hoàn tác như các bước khác). Một loại chỉ thuộc về một app. Cài app khai một loại mà app khác đang sở hữu: lỗi rõ ràng, không cài.
- Thực thể: app ghi qua `PUT /assets` (§4.3). Lõi ghi `tenant_code` từ ngữ cảnh.
- Số đo: chỉ bộ nhận MQTT ghi.

**Topic MQTT (R3)**

`htx/<htx_code>/<asset_kind>/<asset_code>/<sensor>`, thân không đổi: `{"value": <số>, "ts": "<ISO 8601 có múi giờ>"}`.

- Bộ nhận nghe một bộ lọc `htx/+/+/+/+` thay cho hai bộ lọc hiện tại.
- ACL của Mosquitto: thiết bị được ghi `htx/%u/+/+/+` (`%u` là tên đăng nhập, tức mã HTX), bộ nhận được đọc `htx/+/+/+/+`. Thiết bị của HTX này vẫn không ghi được vào topic của HTX khác.
- `asset_kind` là `plot` hoặc `batch`: xử lý y như hiện tại (ngưỡng trong mã, lý do từ chối cũ, lưu vào `sensor_readings` và `batch_readings`).
- Loại khác: tra `asset_kinds`. Thứ tự kiểm tra và lý do từ chối ghi vào `telemetry.ingest_rejects`:

| Kiểm tra | Lý do từ chối |
|---|---|
| Topic đủ 5 đoạn, không đoạn nào rỗng | `bad_topic` |
| Thân là JSON có `value` là số | `bad_json` |
| `ts` hợp lệ, có múi giờ | `bad_ts` |
| `ts` không vượt quá hiện tại 5 phút | `future_ts` |
| Loại có trong `asset_kinds` và đang hoạt động | `unknown_kind` (mới) |
| Cảm biến được loại đó khai | `unknown_sensor` |
| Giá trị trong `[min, max]` | `out_of_range` |
| Thực thể có trong `registered_assets` của đúng HTX | `unknown_asset` (mới) |

- Số đo hợp lệ vào `telemetry.asset_readings`; trùng khóa thì bỏ qua như hiện tại.
- Bộ nhận nhớ danh sách loại trong 30 giây. Cài app xong, loại mới nhận số đo sau tối đa 30 giây, không phải khởi động lại gì.

### 4.5 Workflow n8n

n8n chạy trong mạng lõi và giữ thông tin đăng nhập của lõi. Một workflow có node Code hay Execute Command sẽ chạy mã của plugin ngay trong lõi, vượt qua lớp cách ly của plugin. Vì vậy giai đoạn 0 chỉ nhận workflow dạng **"hẹn giờ hoặc webhook → gọi về chính app"**; mọi logic nằm trong app.

`./dxos validate` kiểm từng tệp workflow, trước khi bất cứ thứ gì chạm tới n8n:

- Tệp chứa đúng một workflow.
- Chỉ các loại node: `scheduleTrigger`, `webhook`, `respondToWebhook`, `httpRequest`, `noOp` (đều thuộc `n8n-nodes-base`).
- Không node nào có `credentials`.
- Không tham số nào là biểu thức n8n (chuỗi bắt đầu bằng `=`).
- `url` của `httpRequest` là chuỗi cố định bắt đầu bằng `http://apisix:9081/apps/<id>/`.
- `path` của `webhook` bắt đầu bằng `app-<id>/`.

Route mà workflow gọi là route công khai của app (`routes.public`). Yêu cầu tới đó không mang danh tính người dùng hay HTX. Hướng dẫn viết plugin ghi rõ: route này phải chạy lại nhiều lần được mà không hại, và coi mọi dữ liệu gửi tới là không tin cậy. Muốn làm việc theo HTX, app gọi API lõi ở chế độ app (§4.2).

**Nạp và tắt.** Đã chạy thử trên n8n 2.47.2 (bản đang ghim trong compose) ngày 2026-11-30:

| Việc | Lệnh | Kết quả đo được |
|---|---|---|
| Nạp | `n8n import:workflow --input=<tệp>` | Nạp theo `id`. Nạp lại cùng `id` thì cập nhật, không tạo bản thứ hai. Nạp lại làm workflow về trạng thái chưa bật |
| Bật | `n8n publish:workflow --id=<id>` | n8n đang chạy nhận trong khoảng 15 giây, không cần khởi động lại. n8n đang tắt thì áp dụng khi bật |
| Tắt | `n8n unpublish:workflow --id=<id>` | Webhook trả 404 trong vòng 30 giây |
| Lưu trữ | nạp lại cùng `id` với `isArchived: true` | Workflow đã lưu trữ không bật lại được ("Cannot activate an archived workflow") |
| Khôi phục | nạp lại với `isArchived: false`, rồi bật | Chạy lại bình thường |
| Xóa | không có | CLI của n8n không có lệnh xóa workflow. Cờ `--activeState=fromJson` không dùng được ở chế độ chạy thường |

Từ đó:

- Trước khi nạp, `./dxos` đặt lại `id` thành `app-<id>-<name>`, `name` thành `app:<id>:<name>`, `active: false`, `isArchived: false`. Tệp đã chuẩn hóa nằm trong `docker/runtime/` và được ghi vào nhật ký bước cài đặt.
- **Cài:** nạp, rồi bật từng workflow, sau khi container của app đã khỏe và trước khi ghi nhận cài đặt. Lỗi ở đây hoàn tác cả lần cài như mọi bước khác.
- **Nâng cấp:** nạp lại rồi bật lại. Workflow không còn trong manifest: tắt rồi lưu trữ.
- **Gỡ:** tắt, rồi nạp lại cùng `id` ở dạng lưu trữ và không còn node nào. Workflow không chạy và không bật lại được. Cài lại app thì khôi phục.
- n8n đang chạy thì `./dxos` chạy lệnh trong container đó. n8n đang tắt (nó là nhóm dịch vụ tùy chọn) thì `./dxos` chạy lệnh bằng một container n8n tạm; thay đổi có hiệu lực khi n8n được bật, và `./dxos` in một dòng nói rõ điều đó.

### 4.6 `agent.workers`

- Với mỗi HTX đã bật app, `dxos-agent` gọi `GET /apps/<id><path>` bằng token agent của HTX đó, không dày hơn `every_minutes` một lần. Gateway thêm cho mỗi worker một route chỉ nhận token agent, như route `suggestions` hiện có.
- App trả cùng khuôn với `suggestions`: tối đa 10 gợi ý `{"suggestions": [{"action", "payload", "labels", "reason_vi", "subjects"}]}`. Agent đăng mỗi gợi ý thành đề xuất loại `app.<id>.<action>` qua đúng đường hiện có: web kiểm khuôn, không lặp đề xuất cùng loại cùng đối tượng trong 24 giờ, người duyệt theo `approver_roles`, hành động `money` luôn cần người.
- Trong lúc xử lý, worker gọi API lõi ở chế độ app, với `X-Dxos-Htx` lấy từ claim `htx_code` của token agent vừa nhận. Lõi không nhận token agent làm `Authorization` (§4.2).
- Mỗi lần chạy để lại một dòng lượt chạy như các agent khác, để Bảng duyệt AI cho thấy worker có chạy. Worker lỗi hay quá hạn không làm hỏng vòng của agent.
- Web: `suggestions` trong khối `agent` trở thành tùy chọn.

### 4.7 `dashboards`

Giai đoạn 0 chỉ kiểm khai báo và lưu vào manifest đã cài. Hợp đồng phản hồi được chốt ngay bây giờ, để giai đoạn 1 hiển thị mà plugin không phải sửa:

`GET /apps/<id><path>` kèm token người dùng trả

```json
{ "cards": [ { "label_vi": "Bể đang hoạt động", "value": 4, "unit": "bể", "status": "ok", "href": "/tanks" } ] }
```

Tối đa 12 thẻ. `label_vi` 1–40 ký tự; `value` là số hoặc chuỗi tối đa 20 ký tự; `unit` tùy chọn, tối đa 16 ký tự; `status` là `ok`, `warn` hoặc `alert`, mặc định `ok`; `href` tùy chọn, là đường dẫn trong app.

### 4.8 Vòng đời

| Lệnh | Việc làm thêm ở giai đoạn 0 |
|---|---|
| `./dxos install` | Kiểm manifest và tệp workflow → schema DB (đã có) → **đăng ký loại thực thể** → route gateway, có thêm route `core` và route worker → compose → container khỏe → **nạp và bật workflow** → ghi nhận cài đặt |
| `./dxos upgrade` | Cập nhật loại thực thể (loại bị bỏ khỏi manifest chuyển sang ngừng), ghi lại route, nạp và bật lại workflow |
| `./dxos remove` | Gỡ container, route, compose, khóa gateway (đã có). Thêm: tắt và lưu trữ workflow; chuyển các loại thực thể của app sang ngừng hoạt động |
| `./dxos remove --purge` | Như trên, và xóa schema riêng `app_<id>` (đã có). Vẫn không chạm tới `audit` và `telemetry` |

Sau khi gỡ (R2):
- Mọi dòng `audit.events` của app còn nguyên; `audit.verify_chain()` vẫn đúng.
- Dòng trong `telemetry.assets` và `telemetry.asset_readings` còn nguyên. Vì loại đã ngừng, thực thể không còn trong `registered_assets`; số đo mới bị từ chối với lý do `unknown_kind`.
- Tệp đã tải lên còn trong kho.
- Cài lại cùng app: loại hoạt động lại, thực thể cũ nhận số đo lại, workflow được khôi phục.

Bước cài đặt mới tuân theo quy tắc của chuỗi bước hiện có: trạng thái mà bước hoàn tác cần được ghi vào nhật ký lúc chuẩn bị (hoàn tác chạy trong một tiến trình khác), hoàn tác chạy lại nhiều lần được, và hoàn tác chỉ gỡ thứ lần cài này tạo ra.

## 5. Lỗi

| Tình huống | Phản hồi |
|---|---|
| Sai hoặc thiếu khóa app | Yêu cầu không khớp route `core` của app nào và không tới được trình xử lý của lõi |
| Token người dùng không hợp lệ, hoặc là token dịch vụ | 401 |
| `X-Dxos-Htx` khác HTX trong token | 403 `HTX_MISMATCH` |
| Chế độ app mà thiếu `X-Dxos-Htx` | 400 `HTX_REQUIRED` |
| App chưa bật cho HTX | 403 `APP_NOT_ENABLED` |
| App chưa khai dịch vụ | 403 `SERVICE_NOT_DECLARED` |
| Loại thực thể không thuộc app | 403 `KIND_NOT_OWNED` |
| Thân sai khuôn | 400 `VALIDATION`, nêu trường sai |
| Vượt giới hạn tần suất | 429 |

Lõi không trả về dữ liệu của HTX khác trong bất kỳ thông báo lỗi nào.

## 6. Kiểm thử

- **Manifest và CLI** (pytest trong `platform/cli/tests/`): mỗi quy tắc ở §4.1 và §4.5 có ca hợp lệ và ca bị từ chối; các bước cài mới có kiểm thử áp dụng, hoàn tác, hoàn tác lặp lại; mảnh gateway có route `core` đúng khuôn và mảnh sai khuôn bị từ chối.
- **Bộ nhận MQTT** (pytest trong `platform/dataops`): các ca hiện có của `plot` và `batch` giữ nguyên và phải xanh không sửa; thêm ca cho từng dòng trong bảng lý do từ chối ở §4.4.
- **Web** (jest): hàm ngữ cảnh ở §4.2 có ca cho từng nhánh ở §5; mỗi API có ca "HTX khác không thấy, không ghi được".
- **Smoke trên CI**: kịch bản nghiệm thu ở §7 chạy trong `platform/tests/smoke-apps.sh`. Các số đếm PASS cố định trong smoke được cập nhật cùng PR.

## 7. Nghiệm thu

Mở rộng `miniapps/hello-node` (vẫn chỉ dùng thư viện chuẩn của Node.js): thêm một migration, loại thực thể `sample_tank`, một workflow webhook, và các lời gọi API lõi. Smoke kiểm:

1. `./dxos install miniapps/hello-node` thành công; schema `app_hello_node` có bảng của app.
2. Workflow `app-hello-node-<name>` có trong n8n và đã bật: gọi webhook của nó thì app nhận được lời gọi.
3. Loại `sample_tank` có trong `asset_kinds`. App đăng ký bể `T1` cho HTX TC; `T1` có trong `telemetry.registered_assets`.
4. Gửi MQTT `htx/TC/sample_tank/T1/level` với giá trị hợp lệ: có dòng trong `asset_readings`. Giá trị ngoài ngưỡng: bị từ chối `out_of_range`. Số đo `plot` và `batch` vẫn vào bảng cũ.
5. App ghi một sự kiện kiểm toán: `audit.events` có dòng nguồn `app:hello-node` với `htx_code` là TC; `audit.verify_chain()` đúng.
6. Cách ly (R1):
   - chế độ app với `X-Dxos-Htx` của HTX chưa bật app: 403;
   - token của TC kèm `X-Dxos-Htx: LB`: 403;
   - sai khóa app: không tới lõi;
   - gọi thẳng `/api/internal/app-core/<app khác>/...` qua gateway: không tới lõi.
7. `./dxos remove hello-node`: container, route, compose và khóa không còn; webhook trả 404; loại ngừng hoạt động; số đo mới bị từ chối `unknown_kind`; số dòng `asset_readings` và `audit.events` không giảm; `audit.verify_chain()` vẫn đúng (R2).
8. Cài lại: `T1` nhận số đo lại, workflow chạy lại.
9. Toàn bộ các bước trên không cần sửa tệp nào ngoài `miniapps/hello-node/`.

Mọi smoke và kiểm thử hiện có vẫn xanh. 12 mini-app hiện có vẫn qua `./dxos validate` mà không sửa.

## 8. Chia việc

Mỗi PR tự thêm khóa manifest của mình cùng phần thực thi, nên không có khóa nào được nhận mà chưa có tác dụng. PR 1 làm trước; PR 2 đến 5 độc lập với nhau; PR 6 làm sau cùng.

| PR | Nội dung |
|---|---|
| 1 | `requires.services`, route `core` ở gateway, hàm ngữ cảnh app và HTX (§4.2), API kiểm toán |
| 2 | `telemetry.asset_types`: bảng và view, bước cài, topic và ACL tổng quát, bộ nhận, API thực thể, số đo và NGSI-LD |
| 3 | `workflows`: kiểm tệp, nạp, bật, tắt, lưu trữ; nâng cấp và gỡ |
| 4 | API tệp và API thông báo |
| 5 | `agent.workers` và khai báo `dashboards` |
| 6 | Mở rộng `hello-node`, smoke nghiệm thu, tài liệu (`miniapps.md`, `api-contract.md`, `database-schema.md`), phát hành `1.27.0` |

## 9. Ngôn ngữ lập trình

Theo ADR 0006 quyết định 6, Go được ưu tiên cho plugin ngành mới từ giai đoạn 1, cho API lõi và bộ phát `core.outbox` ở giai đoạn 2, và cho bộ nhận MQTT và CLI ở giai đoạn 2 hoặc 4. Giai đoạn 0 vì thế:

- **Không viết lại gì.** Mỗi phần được sửa bằng ngôn ngữ hiện có của nó: manifest và CLI bằng Python, bộ nhận MQTT bằng Python, API lõi trong `apps/web` bằng TypeScript.
- **Giữ hợp đồng trung lập về ngôn ngữ.** Plugin chỉ thấy HTTP, JSON, header, topic MQTT và `app.yaml`. Khi các phần lõi chuyển sang Go ở giai đoạn sau, plugin không phải đổi gì. Tài liệu `miniapps.md` mô tả hợp đồng đủ để viết plugin bằng Go mà không cần thư viện trợ giúp nào của Python.
- **Đã soát cho Go:** image Go tối giản không có shell hay `wget`; `runtime.healthcheck` nhận lệnh exec-form, nên plugin Go dùng chính tệp chạy của nó làm lệnh kiểm tra sức khỏe.
- Plugin nghiệm thu của giai đoạn 0 vẫn là `hello-node`, đúng tiêu chí nghiệm thu trong lộ trình. Plugin Go đầu tiên là `shrimp-farm` ở giai đoạn 1.

## 10. Các điểm đã tự quyết, cần chủ dự án xem lại

1. **Zalo ZNS cho plugin để sau.** Lộ trình ghi "Zalo ZNS / Telegram"; giai đoạn 0 làm thông báo trong ứng dụng và Telegram.
2. **Workflow bị giới hạn chặt:** chỉ hẹn giờ hoặc webhook rồi gọi về app, không biểu thức, không node chạy mã. Workflow phong phú hơn cần một cơ chế duyệt riêng.
3. **Gỡ app thì workflow được tắt và lưu trữ, không bị xóa hẳn khỏi n8n.** CLI của n8n không có lệnh xóa. Xóa hẳn cần khóa API của n8n hoặc ghi thẳng vào bảng nội bộ của n8n; cả hai chưa được chọn.
4. **Route mà workflow gọi là route công khai của app.** App khác trong mạng nội bộ cũng gọi được, như mọi route công khai hiện nay. Nếu cần chặt hơn, `./dxos` có thể tự gắn một khóa riêng vào workflow lúc nạp.
5. **Quyền theo dịch vụ khai báo** (`requires.services`) là bổ sung so với lộ trình, để app do máy sinh và plugin bên ngoài không mặc nhiên ghi được kiểm toán hay gửi thông báo.
6. **"Ghi NGSI-LD" là đăng ký thực thể kèm thuộc tính**, không dựng context broker.
7. **`dashboards` chỉ khai báo ở giai đoạn 0**, nhưng hợp đồng phản hồi được chốt ngay.
8. **Phiên bản phát hành là `1.27.0`**, vì mọi thay đổi đều là bổ sung. `2.0.0` dành cho lúc tách xong lõi.
9. **Số đo của loại mới chưa có lưu lạnh.** Bảng `asset_readings` sẽ lớn dần cho tới khi có vòng đời dữ liệu ở giai đoạn sau.

## Ghi chú sau triển khai

- (a) `X-Dxos-Gateway` sai hoặc thiếu trả 403 với `code` `FORBIDDEN` và `message` `INTERNAL_GATEWAY_REQUIRED`, như mọi route nội bộ khác của lõi, không phải 401 như viết ở §4.2.
- (b) Mã lỗi cho thân yêu cầu sai khuôn là `VALIDATION_ERROR`, mã web đã dùng sẵn, không phải `VALIDATION` như viết ở §5; thông báo nêu trường sai (`op`, `subject` hoặc `details`).
- (c) Hoàn tác một lần cài hỏng hoặc bị hủy (`install` lỗi, `abort`, `remove` một app chưa đăng ký) xóa dòng loại thực thể trong `telemetry.asset_kinds` mà chính lần cài đó vừa tạo, còn thuộc app đó và chưa có thực thể nào. Không dòng nào của `telemetry.assets`, `telemetry.asset_readings` và `audit.events` bị xóa; loại đã có từ trước được đưa về y như cũ, kể cả `updated_at`.
- (d) Workflow của plugin không bao giờ đi theo chuyển hướng: node `httpRequest` của n8n 2.47.2 (v4.2) mặc định đi theo mã 302 (đã đo: với `parameters.options.redirect.redirect.followRedirects` là `false` thì đích của chuyển hướng không nhận yêu cầu nào), nên một app có thể đẩy n8n tới địa chỉ nội bộ. `./dxos` luôn đặt `followRedirects: false` cho mọi node `httpRequest` khi chuẩn hóa, và `validate` từ chối tệp tự bật nó.
- (e) Tệp workflow đã chuẩn hóa nằm trong thư mục đặt tệp `docker/runtime/<project>/n8n/apps/<id>/` trên máy chủ (`docker/runtime/n8n/apps/<id>/` là đường dẫn trong container `dxos-cli`), không nằm trong nhật ký bước cài đặt như §4.5 viết; nhật ký chỉ giữ thứ hoàn tác và khôi phục cần (`workflows_previous`). Tham số của node là danh sách cho phép theo từng loại node (khóa nào không có trong danh sách bị từ chối, kể cả `options.proxy` và `options.pagination`), và `httpRequest` phải là `typeVersion` 4.2, vì các bản cũ bỏ qua cờ chuyển hướng. Id workflow `app-<id>-<name>` dài tối đa 36 ký tự (cột `varchar(36)` của n8n).
- (f) `POST /files` trả URL ký sẵn không ràng buộc dung lượng 50 MB hay loại tệp (`presignedPutObject` không có điều kiện đó); bộ quét cách ly tệp quá 50 MB và tải xuống luôn là tệp đính kèm, nên plugin không được coi lời gọi này là bằng chứng về dung lượng hay loại. `status` là `clean` chỉ khi dòng quét của đúng etag hiện tại có `uploaded_at` bằng `LastModified` của đối tượng, như bộ quét tự kiểm; tệp bị ghi đè sau khi quét sạch quay về `pending`. `link` của thông báo không được có chuỗi truy vấn hay đoạn neo. Thông báo trong ứng dụng của plugin dùng loại `SYSTEM` sẵn có (không thêm giá trị enum), và vượt giới hạn trả 429 với mã `RATE_LIMITED`.
- (g) Worker được kiểm trong nhịp 30 phút của agent cho app, nên `every_minutes` được làm tròn lên bội số của 30 (45 chạy mỗi 60); mọi worker chạy một lần khi agent khởi động; lần chạy worker không cho đề xuất nào không để lại dòng lượt chạy, đúng như `suggestions`.
- (h) Chế độ người dùng không thử được từ smoke bash: token của smoke lấy từ client Keycloak `dxos-smoke`, còn lõi chỉ nhận token người dùng được chuyển tiếp từ client của chính web, nên một lời gọi chế độ người dùng bằng token smoke trả 401. Vì vậy smoke nghiệm thu (§7) gọi lõi ở chế độ app (khoá của app và `X-Dxos-Htx`), còn luồng người dùng của `hello-node` (`POST /tanks` chuyển token của trưởng HTX) được kiểm bằng một spec trình duyệt, `apps/web/tests/e2e/story/hello-node.spec.ts`, chạy trong job `browser-store` sau khi cài app. Kiểm tra cách ly cần token người dùng (§7 mục 6, token TC kèm `X-Dxos-Htx: LB`) vẫn nằm ở mục `[core API for apps]` của smoke, chấp nhận 401 hoặc 403.
- (i) Bản phát hành nghiệm thu là `1.28.0`, không phải `1.27.0` như §8 và §10 điểm 8 viết: `1.27.0` đã được cắt cùng PR 1, vì manifest khai `requires.core: ">=1.27.0"` không cài được (và không dùng làm mẫu thử được) trên lõi 1.26.x.
- (j) `./dxos remove` giữ tệp env của app có database, như mọi app có schema (chỉ `--purge` xoá), nên khoá gateway vẫn nằm trong tệp đó sau khi gỡ; điều mục 7 nghiệm thu cần là khoá không còn được nhận, vì route `core` đã mất cùng mảnh gateway. Smoke kiểm điều đó: khoá của app đã gỡ không còn tới được lõi.
- (k) Node không có driver PostgreSQL trong thư viện chuẩn và mẫu `hello-node` không có dependency (§7), nên app tạo schema và bảng bằng migration nhưng không truy vấn chúng: số lần gọi webhook được đếm trong bộ nhớ (container khởi động lại thì về 0) và đọc ở `GET /hooks/count`. Plugin thật dùng driver được duy trì (`pg` cho Node.js) với truy vấn tham số hoá.
- (l) Smoke thu hẹp việc bật của `hello-node` về TC bằng một câu lệnh SQL trên `platform.app_enablements` ngay sau khi cài (`./dxos install` bật cho mọi HTX `*`), để LB là HTX mà app chưa được bật; kiểm tra cách ly §7 mục 6 dùng LB, một HTX có thật.
- (m) Từ v1.29.0 mọi container app có thêm biến `DXOS_PUBLIC_BASE_URL`, địa chỉ công khai của web (lấy từ `AUTH_URL`, mặc định `http://localhost:3000`), để plugin dựng đường dẫn tuyệt đối (mã QR của trang công khai). Hợp đồng gốc của giai đoạn này không có biến đó; nó được thêm ở giai đoạn 1 vì `shrimp-farm` cần, và nằm trong `docs/miniapps.md` §10. API đọc kiểm toán đã hẹn ở §4.7 được giai đoạn 1 giao ở v1.28.0.
