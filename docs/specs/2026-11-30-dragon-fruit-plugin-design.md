<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Đặc tả Sản phẩm & Kiến trúc — Plugin Ngành Thanh Long (`dragon-fruit` v1.0) trên OpenCoop DX-OS v2.0

> **Trạng thái:** Đã duyệt định hướng PO/BA (2026-11-30) — Sẵn sàng triển khai trên Core `v1.29.0+`.
> **Căn cứ:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md), [product-roadmap-v2.md](../product-roadmap-v2.md), tài liệu khảo sát nghiệp vụ Thanh Long xuất khẩu của nhóm `ICTU.QKĐ` (30/11/2026), và kiến trúc bộ plugin bổ trợ ngang (`coop-finance`, `coop-ledger`).

---

## 1. Hiệu chỉnh Kiến trúc sang Chuẩn OpenCoop DX-OS v2.0

So với bản nháp khảo sát ban đầu (vốn viết theo `ADR 0005` cũ và khuôn `leaf-purchase` `v1.10`), plugin Thanh Long được chuẩn hóa lại theo **4 quyết định kiến trúc bắt buộc** của v2.0:

1. **Plugin Ngành Dọc Độc lập (`miniapps/dragon-fruit`), Không sửa bảng Lõi:**
   * Tuân thủ quy tắc **English-Only Code Identifiers**: định danh kỹ thuật là `id: dragon-fruit` (thư mục `miniapps/dragon-fruit`, schema `app_dragon_fruit`), tên hiển thị tiếng Việt là `"HTX Thanh long"`.
   * Toàn bộ đặc thù cây Thanh Long (*số trụ, nhiều đợt hoa chồng nhau, chong đèn trái vụ, cách ly đa thị trường, mã vùng trồng/cơ sở đóng gói, mẻ đóng gói hao hụt*) nằm gọn trong schema `app_dragon_fruit` — **không nhồi vào bảng Lõi**, giúp nhóm phát triển chủ động 100% mà không phải chờ sửa Core.
2. **Dùng chung Tài chính & Sổ cái qua Bộ Plugin Bổ trợ Ngang (`coop-finance` & `coop-ledger`):**
   * Không tạo lại các bảng `advances`, `periods`, `payouts` cục bộ trong `dragon-fruit`.
   * Các khoản ứng vật tư, bao trái và **ứng tiền điện chong đèn** đi qua **`coop-finance`** (tuân thủ trần cho vay nội bộ `≤ 5%` NĐ 113/2024); tiền thu mua quả sau khi chốt phiếu được bắn sự kiện qua `core.outbox` sang **`coop-ledger`** để tự động cấn trừ công nợ và tính phân phối thu nhập cuối năm (Điều 86 Luật HTX 2023).
   * *(Định hướng Phase 4: mô-đun **Cách ly đa thị trường + Mã vùng trồng/Đóng gói** trong `dragon-fruit` được viết tách biệt sạch sẽ để sẵn sàng trích xuất thành plugin bổ trợ ngang `export-compliance` dùng chung cho Vải thiều `lychee-orchard`, Xoài, Sầu riêng).*
3. **Khai thác trọn Giao thức Lõi `v1.29.0+` (Ưu tiên Go `FROM scratch`):**
   * Ưu tiên viết bằng **Go `FROM scratch`** theo khuôn mẫu chuẩn của `miniapps/shrimp-farm` (`USER 10001:10001`, image ~15 MB, build 3 giây; `requires: { core: ">=1.29.0", services: [audit, files, notify] }`).
   * **Kho lạnh IoT:** Không mở endpoint `POST /cold/iot` tự chế; khai báo `telemetry.asset_types` (`kind: cold_room`, `ngsi_type: AgriWarehouse`, cảm biến `temperature` và `humidity`) trong `app.yaml` để dùng thẳng đường ống **MQTT `htx/<htx_code>/cold_room/<code>/temperature` → `telemetry.asset_readings` & NGSI-LD** của Lõi.
   * **Bản scan Chứng nhận & Kiểm toán:** Lưu giấy chứng nhận VietGAP/GlobalGAP qua `/api/internal/apps/core/files` (SeaweedFS + ClamAV) và ghi dấu tạo lô/thu mua vào `/api/internal/apps/core/audit/events` (chuỗi băm SHA-256).
4. **Quy chuẩn Giao diện & Bảng màu trên Core Shell:**
   * Giữ nguyên khung ngoài **Core OS Shell** (Sidebar, TopBar) của `OpenCoop DX-OS` để trải nghiệm đa HTX đồng nhất; đẩy thẻ tóm tắt lên `CoreDashboard` qua khóa `dashboards` trong `app.yaml`.
   * Bên trong vùng làm việc của Plugin, Tem in và Trang QR công khai: áp dụng bảng màu nhận diện Thanh Long đạt chuẩn tương phản WCAG `≥ 4.5:1` (viền thẻ vườn theo giống Ruột trắng `#A3155A` / Ruột đỏ `#8E1446` / Vỏ vàng `#F2C230`; trạng thái được thu xanh cành `#3F7A1F`; cảnh báo/chặn cách ly dùng **cam đỏ `#C2410C`** kèm biểu tượng để không lẫn với sắc hồng chủ đạo).

```mermaid
flowchart LR
    subgraph CORE["Lõi OpenCoop DX-OS (v1.29.0+)"]
        MQTT["MQTT + NGSI-LD (cold_room)"]
        FILES["Core Files + ClamAV (Scan VietGAP)"]
        AUDIT["Audit SHA-256 + QR Public"]
        OUTBOX["core.outbox + Xưởng AI (HITL)"]
    end

    subgraph DF["Plugin Ngành Dọc: dragon-fruit (app_dragon_fruit)"]
        ORCH["Vườn & Số trụ (orchards) + Mã PUC"]
        FLOW["Nhiều Đợt hoa song song & Chong đèn"]
        PHI["Cách ly theo Thị trường (VN / CN / EU / US)"]
        PACK["Phiếu cân theo Loại -> Mẻ đóng gói -> Lô xuất"]
        ORCH --> FLOW --> PHI --> PACK
    end

    subgraph HORIZ["Plugin Bổ trợ Ngang (Dùng chung)"]
        FIN["coop-finance (Ứng phân, bao trái, điện chong đèn)"]
        LED["coop-ledger (Quyết toán cấn trừ & Chia thu nhập Điều 86)"]
    end

    MQTT --> PACK
    PACK --> FILES
    PACK --> AUDIT
    FLOW --> OUTBOX
    PACK --> OUTBOX
    OUTBOX --> FIN
    OUTBOX --> LED
```

---

## 2. Mô hình Dữ liệu Chuẩn (`app_dragon_fruit` — English Identifiers)

Mọi bảng bắt buộc có cột `htx_code` và mọi khóa ngoại đều ràng buộc theo cặp `(id, htx_code)` để cô lập tuyệt đối giữa các HTX:

| Nhóm | Tên bảng (`app_dragon_fruit`) | Các cột cốt lõi |
|---|---|---|
| **Thị trường & Mã số xuất khẩu** | `export_markets` | `(htx_code, code)` PK (`VN`, `CN`, `EU`, `US`, `JP`, `KR`), `name_vi`, `requires_puc` (`bool`), `requires_phc` (`bool`), `active` |
| | `growing_area_codes` *(Mã vùng trồng - PUC)* | `id`, `htx_code`, `code`, `allowed_markets` (`text[]`), `valid_from`, `valid_to`, `cert_file_key` |
| | `packing_facilities` *(Cơ sở đóng gói - PHC)* | `id`, `htx_code`, `code`, `name`, `allowed_markets` (`text[]`), `valid_to` |
| **Vườn & Chu kỳ Đợt hoa** | `orchards` | `id`, `htx_code`, `household_id` *(đối chiếu Hasura `households`)*, `code`, `name`, `area_m2`, `pillar_count` (`1..100000`), `variety` (`white` \| `red` \| `yellow`), `planted_year`, `puc_id`, `vietgap_file_key`, `active` |
| | `flowering_cycles` | `id`, `htx_code`, `orchard_id`, `cycle_code`, `kind` (`NATURAL` \| `LIGHTING`), `bloom_on`, `expected_harvest_on`, `estimated_kg`, `status` (`OPEN` \| `HARVESTING` \| `CLOSED`) — **cho phép nhiều chu kỳ `OPEN` đồng thời trên 1 vườn** |
| | `lighting_logs` *(Chong đèn)* | `id`, `htx_code`, `orchard_id`, `cycle_id`, `started_on`, `nights`, `pillars_lit`, `kwh_consumed`, `electricity_cost_vnd`, `advanced_by_htx` (`bool`) |
| **Thuốc, Cách ly & Nhật ký** | `pesticide_items` | `id`, `htx_code`, `name`, `active_ingredient`, `unit`, `banned_markets` (`text[]`) |
| | `pesticide_market_phis` | `(htx_code, pesticide_id, market_code)` PK, `phi_days` (`0..365`) |
| | `cultivation_logs` | `id`, `htx_code`, `orchard_id`, `cycle_id`, `activity` (`SPRAY` \| `FERTILIZE` \| `BAG_FRUIT` \| `PRUNE` \| `WATER`), `pesticide_id`, `performed_on`, `dose_text`, `recorded_by_sub`, `corrects_id` *(bất biến sau ngày ghi)* |
| **Thu mua, Đóng gói & Xuất lô** | `fruit_grades` & `daily_prices` | Loại quả (`G1`, `G2`, `G3`, `REJECT` kèm `min_weight_g`, `max_weight_g`) và bảng giá công bố theo `(price_date, market_code, grade_code)` |
| | `intake_tickets` | `id`, `htx_code`, `orchard_id`, `cycle_id`, `household_id`, `market_code`, `harvested_on`, `grade_code`, `weight_kg`, `unit_price_vnd` *(sao chép cứng lúc cân)*, `amount_vnd`, `phi_verified_at`, `voided` |
| | `packing_batches` & `batch_tickets` | `id`, `htx_code`, `facility_id`, `market_code`, `packed_on`, `kg_in`, `kg_out`, `box_count`, `box_spec`, `shrinkage_pct`, `shrinkage_reason`; `batch_tickets` khóa `UNIQUE (htx_code, ticket_id)` |
| | `export_lots` | `id`, `htx_code`, `lot_code` (`DF-<htx>-<YYYYMMDD>-<seq>`), `batch_id`, `market_code`, `puc_codes_snapshot` (`text[]`), `phc_code_snapshot`, `cold_room_code`, `qr_token`, `created_at` |

---

## 3. Năm Chốt chặn `Poka-yoke` Bất biến (Trọng tâm Kiểm thử & Trình diễn)

1. **Chốt chặn Cách ly Đa thị trường (`Multi-Market PHI Gate` — Fail-Closed):**
   * Khi lập `intake_tickets` cho vườn `O`, thị trường `M`, ngày thu `H` (chạy trong cùng transaction với `SELECT ... FROM orchards WHERE id = $1 FOR UPDATE`):
     * Nếu vườn từng phun thuốc có `M` nằm trong `banned_markets` trong 365 ngày qua → **Chặn cứng (`409`)**.
     * Nếu bất kỳ lần phun nào chưa khai báo dòng `pesticide_market_phis` cho thị trường `M` → **Chặn cứng (`409` — thiếu dữ liệu không đoán)**.
     * Nếu `H < performed_on + phi_days` của thị trường `M` → **Chặn cứng (`409`)**, trả thông báo tiếng Việt nêu rõ tên thuốc, thị trường `M` và ngày sớm nhất được thu (trong khi cùng vườn đó lập phiếu cho thị trường nội địa `VN` đã đủ ngày vẫn được nhận bình thường).
2. **Chốt chặn Mã số Xuất khẩu (`PUC & PHC Validity Gate`):**
   * Khi tạo `export_lots` cho thị trường có `requires_puc = true` / `requires_phc = true`: mọi vườn đóng góp phiếu trong mẻ phải có `growing_area_codes` chứa `market_code` và còn hiệu lực tại ngày xuất (`valid_from <= D <= valid_to`), đồng thời `packing_facilities` phải hợp lệ cho thị trường đó. Chỉ 1 vườn không đạt → **Chặn toàn bộ lô (`409`)** và chỉ đích danh vườn vi phạm.
3. **Chốt chặn Tách Thị trường (`Market Segregation Gate`):**
   * Cấm đưa `intake_tickets` có `market_code` khác với `market_code` của `packing_batches` vào chung một mẻ (hàng nội địa không bao giờ trộn lẫn vào mẻ xuất `EU`/`CN`).
4. **Chốt chặn Cân bằng Khối lượng (`Packing Mass-Balance Gate`):**
   * `kg_out > kg_in` bị từ chối cứng (`422`); nếu tỷ lệ hao hụt `(kg_in - kg_out) / kg_in` vượt ngưỡng cấu hình của HTX (mặc định `8%`) thì bắt buộc phải nhập `shrinkage_reason` mới cho lưu mẻ và phát cảnh báo quản trị.
5. **Chốt chặn Bất biến Phiếu & Ẩn danh Truy xuất:**
   * Phiếu cân đã đưa vào `packing_batches` không được sửa hoặc hủy (`void`). Trang truy xuất công khai `/public/qr/{qr_token}` hiển thị vùng trồng (`PUC`), đợt hoa, ngày thu, lịch sử hoạt chất đã qua cách ly, cơ sở đóng gói (`PHC`), chứng nhận và dải nhiệt độ kho lạnh (`cold_room`), **tuyệt đối không lộ tên hộ dân và giá mua**.

---

## 4. Tích hợp Xưởng AI Agentic (`agent.workers` & `agent.actions`)

Khai báo trực tiếp trong `miniapps/dragon-fruit/app.yaml`:
* **Worker `orchard-and-cold-watch` (chạy mỗi 30 phút):**
  1. Đọc số đo cảm biến `cold_room` từ Core Assets API: nếu nhiệt độ kho lạnh ra ngoài ngưỡng cấu hình (`5–8 °C`), tạo đề xuất cảnh báo khẩn cho `manager` và `officer`.
  2. Quét các `flowering_cycles` sắp đến `expected_harvest_on` trong 7 ngày tới và thông báo danh sách vườn vừa mở khóa cách ly cho từng thị trường (`CN`, `EU`).
  3. Nhắc trước 30 ngày các `growing_area_codes` hoặc `packing_facilities` sắp hết hạn hiệu lực.
* **AI Nhập liệu có người duyệt (Phase 3):** Nhận tin nhắn/ghi âm của xã viên (*"Vườn A đêm qua chong đèn 400 trụ hết 120 ký điện"* hoặc ảnh chụp nhãn thuốc/chứng nhận PUC) → tạo bản nháp có cấu trúc; mọi thao tác chốt thu mua, xuất lô và tiền điện ứng trước đều bắt buộc con người duyệt (`HITL`).

---

## 5. Kịch bản Dữ liệu Mẫu Chuẩn (`BT` — HTX Thanh Long Hàm Thuận Nam)

Dùng cho cả kiểm thử tự động và trình diễn đối chứng đa HTX (`TC` Chè – `ST` Tôm – `BT` Thanh Long):
* **4 Vườn:** Vườn A (`1.200` trụ ruột trắng) & Vườn B (`800` trụ ruột đỏ) thuộc mã vùng trồng `BT-HTN-001` (`CN`, `EU`); Vườn C (`1.000` trụ ruột trắng) & Vườn D (`600` trụ ruột đỏ) thuộc `BT-HTN-002` (chỉ `VN`).
* **Đợt hoa chồng nhau:** Vườn A mở đồng thời Đợt 1 (`NATURAL`) và Đợt 2 (`LIGHTING` — có ứng tiền điện chong đèn).
* **Kiểm chứng trực diện:** Vườn A phun thuốc trừ đốm nâu cách ngày demo `10` ngày (`VN: 7 ngày`, `CN: 14 ngày`, `EU: 21 ngày`) → Cân cho `VN` **thành công**, cân cho `EU` **bị chặn báo rõ còn 11 ngày**; Vườn C đủ ngày thu nhưng đóng lô đi `CN` **bị chặn do thiếu mã vùng trồng `CN`**.

---

## 6. Phân chia 5 Đợt PR Thực thi (Chạy ngay trên Core `v1.29.0+`)

Toàn bộ **PR 1 → PR 4** sử dụng các API đã có sẵn trên `origin/main` (`v1.29.0+`), hoàn toàn không bị chặn bởi tiến độ dời DB của Phase 2:

| Đợt PR | Phạm vi công việc | Phụ thuộc Core |
|---|---|---|
| **PR 1** | Khởi tạo `miniapps/dragon-fruit` (ưu tiên Go `FROM scratch`), `app.yaml` (khai báo `cold_room` asset type + `dashboards`), danh mục thị trường, mã `PUC`/`PHC` (tích hợp Core Files + ClamAV), và quản lý `orchards` + `flowering_cycles` chồng nhau + `lighting_logs`. | **Làm ngay trên `main`** |
| **PR 2** | Danh mục thuốc, bảng `pesticide_market_phis`, nhật ký `cultivation_logs` bất biến, bảng giá ngày và `intake_tickets` kèm **chốt chặn `Multi-Market PHI Gate` (Fail-Closed)** + unit tests đầy đủ các biên ngày cách ly. | **Làm ngay trên `main`** |
| **PR 3** | Mẻ đóng gói `packing_batches` (`Market Segregation` + `Mass-Balance` hao hụt), `export_lots` kèm **chốt chặn `PUC & PHC Gate`**, ghi `audit` SHA-256 và trang QR công khai + in tem. | **Làm ngay trên `main`** |
| **PR 4** | Kết nối đọc nhiệt độ kho lạnh `cold_room` qua MQTT/Core Assets API, worker `orchard-and-cold-watch`, script seed HTX `BT` (`make demo-seed-dragon-fruit`) và smoke/E2E test đối chứng `BT` không dính chữ chè/tôm. | **Làm ngay trên `main`** |
| **PR 5** | Nối sự kiện `app.dragon-fruit.lighting.advanced` và `app.dragon-fruit.intake.confirmed` qua `core.outbox` sang **`coop-finance`** & **`coop-ledger`** để tự động hóa cấn trừ tiền điện chong đèn/vật tư và quyết toán xã viên. | Sau khi `core.outbox` (`v1.32.0`) và `coop-finance`/`coop-ledger` sẵn sàng |
