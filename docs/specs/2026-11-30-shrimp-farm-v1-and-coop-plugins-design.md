<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Đặc tả Sản phẩm & Kiến trúc — Plugin Ngành Tôm (`shrimp-farm` v1.0) & Bộ Plugin Bổ trợ Tài chính HTX (`coop-finance`, `coop-ledger`)

> **Trạng thái:** Đã duyệt định hướng PO/BA (2026-11-30) — Giao triển khai cuốn chiếu.
> **Căn cứ:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md), [product-roadmap-v2.md](../product-roadmap-v2.md), Luật Hợp tác xã 2023, Nghị định 113/2024/NĐ-CP, Nghị định 26/2019/NĐ-CP (sửa đổi bởi NĐ 37/2024/NĐ-CP), và nền tảng `miniapps/shrimp-farm` `0.1.0` trên `main` (`v1.29.0+`).

---

## 1. Triết lý Lắp ghép Ma trận 2 Chiều (Chuẩn DX-OS)

Để tuân thủ chiến lược *"Nhả khớp"* trong khung DX-OS của TS. Tạ Tuấn Anh, hệ thống không gom toàn bộ quy trình `Q0 → Q9` của một HTX thành một ứng dụng đóng kín cho riêng ngành Tôm, mà chia thành **hai trục plugin độc lập cắm trên cùng một Lõi vô tri**:

1. **Plugin Ngành Dọc (`Vertical Domain Plugins`):** Chịu trách nhiệm đặc thù vật lý sản xuất, an toàn sinh học/thực phẩm và thu mua của từng ngành (`shrimp-farm`, `tea-core`, `rice-coop`, `lychee-orchard`...).
2. **Plugin Bổ trợ Ngang (`Horizontal Support Plugins`):** Chịu trách nhiệm các nghiệp vụ quản trị – tài chính theo **Luật HTX 2023** mà mọi HTX Việt Nam đều dùng chung:
   * **`coop-finance`:** Mua chung vật tư đầu vào & Cho vay nội bộ (trần `≤ 5%` vốn cho vay nội bộ/thành viên; khóa giải ngân mới khi nợ quá hạn `> 5%` theo Điều 19 NĐ 113/2024).
   * **`coop-ledger`:** Quyết toán vụ cấn trừ tự động, hạch toán tách bạch `Nội bộ` / `Bên ngoài` và phân phối thu nhập cuối năm theo mức độ sử dụng dịch vụ (Điều 86 Luật HTX 2023).

```mermaid
flowchart TB
    subgraph VERTICAL["1. Các Plugin Ngành Dọc (Vertical Domain Plugins)"]
        P_TEA["tea-core / OpenTea (Nương chè, PHI, Sao sấy, Búp tươi)"]
        P_SHRIMP["shrimp-farm v1.0 - Go (Ao nuôi, Tuyến kênh, Giống SPF, Cân cỡ con/kg)"]
        P_RICE["rice-coop / lychee-orchard (Lúa, Vải, Mã vùng trồng, GlobalGAP)"]
    end

    subgraph HORIZONTAL["2. Các Plugin Bổ trợ Ngang (Horizontal Support Plugins - Luật HTX 2023)"]
        P_FIN["coop-finance - Go (Mua chung vật tư & Cho vay nội bộ trần 5% - NĐ 113/2024)"]
        P_LED["coop-ledger - Go (Quyết toán cấn trừ, Tách Nội bộ/Bên ngoài & Chia thu nhập Điều 86)"]
    end

    subgraph KERNEL["3. Lõi Hệ điều hành Dùng chung (Headless OpenCoop DX-OS Kernel)"]
        K_CORE["Schema core: Hồ sơ HTX, Thành viên & Thỏa thuận dịch vụ (Điều 4), Thông báo"]
        K_BUS["core.outbox + dxos-outbox (Go) + n8n + Xưởng AI Agentic"]
        K_INFRA["Keycloak SSO · APISIX · Hasura RLS · MQTT NGSI-LD · SeaweedFS/ClamAV · Audit SHA-256"]
    end

    P_TEA --> K_BUS
    P_SHRIMP --> K_BUS
    P_RICE --> K_BUS

    K_BUS --> P_FIN
    K_BUS --> P_LED

    P_FIN --> K_INFRA
    P_LED --> K_INFRA
    P_SHRIMP --> K_INFRA
    K_CORE --- K_INFRA
```

**Ranh giới cô lập bắt buộc:** Mỗi plugin sở hữu schema riêng (`app_shrimp_farm`, `app_coop_finance`, `app_coop_ledger`), chạy container Go `FROM scratch` độc lập và **không truy vấn trực tiếp bảng DB của plugin khác**.

---

## 2. Phân bổ 10 Quy trình Chuẩn (`Q0 → Q9`)

| Mã | Quy trình nghiệp vụ | Thành phần sở hữu | Lý do phân định |
|---|---|---|---|
| **Q0** *(1–2)* | Kết nạp xã viên, sổ đăng ký thành viên & **thỏa thuận dịch vụ bằng văn bản** (Điều 4 Luật HTX 2023) | **Lõi (`core`)** | Điều kiện pháp lý bắt buộc cho mọi HTX trước khi phát sinh giao dịch nội bộ. |
| **Q0** *(3–4)* | Hồ sơ **Ao nuôi** (`THAM_CANH` / `QCCT`), gắn **Tuyến kênh cấp nước**, mã đăng ký nuôi trồng thủy sản (NĐ 26/2019 & 37/2024) | **`shrimp-farm`** | Đặc thù quản lý vùng nuôi tôm theo ao và tuyến kênh nguồn nước. |
| **Q1** | Đăng ký nhu cầu vụ (hoặc đợt thả bổ sung cho QCCT) & **xếp lịch thả lệch pha theo tuyến kênh** | **`shrimp-farm`** | Tránh các ao cùng kênh lấy nước đồng loạt; tổng hợp nhu cầu đầu vào chuyển sang mua chung. |
| **Q2** | Danh mục trại giống được duyệt, nhập **Lô giống bắt buộc kèm ảnh Giấy kiểm dịch**, gắn vào ao – vụ, chấm điểm tỉ lệ sống | **`shrimp-farm`** *(qua Core Files + ClamAV)* | Đặc thù an toàn sinh học con giống thủy sản (SPF). |
| **Q3** | **Mua chung & Ứng vật tư (Cho vay nội bộ):** hợp đồng vay vụ, so giá NCC, phiếu giao xác nhận 2 chiều = giải ngân, trần **≤ 5%/thành viên**, khóa khi **nợ quá hạn > 5%** | **`coop-finance`** *(dùng chung đa HTX)* | Quy định của Luật HTX 2023 (Điều 9.11, 83.2) & NĐ 113/2024 (Điều 19) dùng chung cho mọi ngành. |
| **Q4** | Chuẩn bị ao, lấy nước qua ao lắng/lịch con triều (QCCT), chuyển kết quả quan trắc Chi cục thành khuyến cáo theo tuyến, **cấm xả nước ao bệnh** | **`shrimp-farm`** *(qua Core Notifications)* | Kiểm soát lây nhiễm theo tuyến kênh vùng nuôi. |
| **Q5** | **Nhật ký ao** (theo ngày với Thâm canh, theo sự kiện với QCCT; cán bộ ghi hộ), xuất nhập kho ao, dùng thuốc thú y → tự tính **ngày hết ngưng thuốc** | **`shrimp-farm`** | Kế thừa cơ chế nhật ký bất biến `corrects_id` của `shrimp-farm 0.1.0`. |
| **Q6** | Báo tôm bất thường kèm ảnh, khai báo thú y khi nghi dịch, **cảnh báo ẩn danh cho các ao cùng tuyến kênh**, giám sát mốc 20–45 và 60–65 ngày | **`shrimp-farm`** | Khoanh ổ dịch theo tuyến nước mà không nêu tên hộ trên bản tin chung. |
| **Q7** | Báo thu trước 2–3 tuần, **Khóa đỏ 3 điểm**, gom lô chào nhiều thương lái báo giá công khai, **cân tại bờ theo cỡ (`con/kg`)** trừ `% băng đá`, xác nhận kép 2 bên, Lô QR & hồ sơ VietGAP | **`shrimp-farm`** | Giải quyết nạn ép giá bán lẻ và đảm bảo hồ sơ an toàn thực phẩm xuất khẩu. |
| **Q8** | **Quyết toán vụ trong 7 ngày:** `Thực lĩnh = Tiền tôm − (Nợ vay nội bộ đã xác nhận + lãi) − Phí dịch vụ`, xử lý nợ quá hạn mất vụ theo quy chế Đại hội, gắn nhãn `Nội bộ` / `Bên ngoài` | **`coop-ledger`** *(dùng chung đa HTX)* | Hạch toán cấn trừ thống nhất cho mọi sản phẩm HTX bán chung. |
| **Q9** | **Chốt năm & Phân phối thu nhập (Điều 86):** tách thu nhập nội bộ/bên ngoài, tính mức độ sử dụng dịch vụ từng hộ, trình **Ban kiểm soát** & Đại hội duyệt | **`coop-ledger`** *(dùng chung đa HTX)* | Đảm bảo minh bạch lợi ích kinh tế của xã viên theo Luật HTX 2023. |

---

## 3. Đặc tả Chi tiết Từng Plugin

### 3.1. Nâng cấp `miniapps/shrimp-farm` từ `0.1.0` lên `1.0` (Go `FROM scratch`)

Giữ nguyên 3 bảng hiện có trong `001_init.sql` (`ponds`, `feedings`, `harvests`) và mở rộng qua các migration tiếp theo:

1. **`canal_routes`:** `(htx_code, code)` PK, `name`, `tide_zone`, `water_intake_status` (`OPEN` | `ADVISORY` | `BLOCKED_DISEASE`).
2. **Mở rộng `ponds`:** thêm `household_id` (đối chiếu hộ qua Hasura `households`), `canal_route_code`, `farming_mode` (`THAM_CANH` | `QCCT`), `aquaculture_reg_no`, `vietgap_certified`, `disease_lock` (`boolean` DEFAULT `false`), `withdrawal_until` (`date`).
3. **`crop_plans`:** kế hoạch thả giống theo vụ (`THAM_CANH`) hoặc đợt thả bổ sung (`QCCT`), kiểm tra lệch lịch lấy nước trên cùng `canal_route_code`.
4. **`hatcheries` & `seed_batches`:** lưu thông tin trại giống được duyệt, `quarantine_file_key` (chỉ nhận tệp có trạng thái `clean` từ `/api/internal/apps/core/files/status`), cờ `spf_verified`, số lượng post, cỡ giống, tỉ lệ sống cuối vụ.
5. **`aquaculture_drugs` & `pond_events`:** danh mục thuốc/chế phẩm thủy sản được phép lưu hành kèm `withdrawal_days`; khi ghi sự kiện dùng thuốc trên ao, tự động cập nhật `ponds.withdrawal_until = GREATEST(COALESCE(withdrawal_until, event_date), event_date + withdrawal_days)`. Hỗ trợ `recorded_on_behalf_by` cho cán bộ ghi hộ xã viên lớn tuổi; giữ luật bất biến chỉ sửa trong ngày, qua ngày mới dùng `corrects_id`.
6. **`disease_incidents` & `water_advisories`:** lưu ảnh báo bệnh, bật `ponds.disease_lock = true`, gửi thông báo ẩn danh tới các hộ có ao thuộc cùng `canal_route_code` qua `/api/internal/apps/core/notifications`.
7. **`harvest_schedules`, `lot_rfqs`, `buyer_quotes`, `weigh_tickets`:**
   * Xếp lịch thu trước 2–3 tuần; tạo bản chào lô nhận nhiều báo giá theo biểu cỡ (`con/kg`).
   * Phiếu cân tại bờ ghi `gross_kg`, `ice_deduction_pct`, `net_kg`, `size_per_kg`, `unit_price`, trạng thái xác nhận của xã viên và người mua; tổng hợp thành `harvests` (lô QR công khai ẩn tên người + ghi `audit` SHA-256).

**Bốn chốt chặn `Poka-yoke` bắt buộc trong `shrimp-farm`:**
* **Seed Gate:** Không có `quarantine_file_key` đã quét sạch virus thì từ chối tạo `seed_batches` (`422`).
* **Biosecurity Gate:** Ao đang `disease_lock = true` không được đăng ký xả nước ra kênh (`409`).
* **Triple Red-Lock (Khóa đỏ 3 điểm):** Khi `CURRENT_DATE <= withdrawal_until`, từ chối cứng ở cả 3 thao tác: (1) Xếp lịch thu, (2) Lập phiếu cân, (3) Đóng lô bán chung (`409`).
* **Dual-Confirm Gate:** Phiếu cân chưa đủ xác nhận của xã viên và người mua thì không cho đóng lô (`409`).

---

### 3.2. Tạo mới `miniapps/coop-finance` (Go `FROM scratch`)

Plugin bổ trợ ngang (không gắn `pack:` để mọi HTX đều cài được):
* **`lending_pool_configs`:** vốn chủ sở hữu dùng cho vay nội bộ (`equity_pool_vnd`), trần cứng mỗi thành viên `max_member_pct = 5.0` (CHECK `<= 5.0`), trần nợ quá hạn `max_overdue_pct = 5.0`.
* **`internal_loan_contracts`:** hợp đồng vay nội bộ theo hộ và vụ (`household_id`, `season_code`, `limit_vnd`, `interest_rate_pct`, `due_date`, `signed_file_key`).
* **`supplier_rfqs`, `supplier_quotes`, `delivery_disbursements`:** mua chung có so giá; mỗi phiếu giao vật tư khi xã viên xác nhận nhận hàng (`confirmed_at IS NOT NULL`) mới tính là 1 lần giải ngân và ghi `audit` SHA-256.
* **Ba chốt chặn pháp lý NĐ 113/2024:**
  1. Từ chối giải ngân nếu tổng dư nợ gốc của hộ vượt `5%` của `equity_pool_vnd` (kể cả `manager` cũng không vượt được).
  2. Tự động chặn mọi giải ngân mới trên toàn HTX khi `tổng nợ quá hạn / tổng dư nợ > 5%`.
  3. Phiếu giao chưa có `confirmed_at` của xã viên không được tính vào công nợ quyết toán.

---

### 3.3. Tạo mới `miniapps/coop-ledger` (Go `FROM scratch`)

Plugin sổ cái quyết toán & phân phối thu nhập dùng chung đa HTX:
* **`ledger_postings`:** mọi dòng thu/chi/bán chung/mua chung bắt buộc có `scope` (`INTERNAL` | `EXTERNAL`), `household_id` (nếu là thành viên), `service_usage_value_vnd`, `source_app`, `source_ref` (idempotent).
* **`crop_settlements`:** lập bảng kê quyết toán (`Thực lĩnh = Tiền bán sản phẩm − Nợ vay nội bộ đã xác nhận − Phí dịch vụ`), theo dõi hạn thanh toán 7 ngày; trường hợp mất vụ đến hạn chưa trả tự chuyển thành nợ quá hạn theo quy chế Đại hội (cấm xóa nợ tùy tiện).
* **`annual_distributions`:** cuối năm tách kết quả giao dịch `INTERNAL` và `EXTERNAL`, tính tỷ lệ sử dụng dịch vụ từng thành viên theo Điều 86 Luật HTX 2023, trích quỹ và xuất **Phiếu lợi ích HTX** sau khi có bước xác nhận kiểm tra của Kiểm soát viên / Ban kiểm soát và phê duyệt Đại hội.

---

## 4. Hợp đồng Phối hợp Liên-Plugin & Lõi

* **Khi `core.outbox` (Phase 2 — `v1.32.0`) sẵn sàng:** các plugin giao tiếp qua `POST /api/internal/apps/core/events` với các chủ đề:
  * `app.shrimp-farm.demand.aggregated` → gợi ý đợt mua chung bên `coop-finance`.
  * `app.shrimp-farm.lot.closed` → đẩy kết quả thu mua đã xác nhận sang `coop-ledger`.
  * `app.coop-finance.disbursement.confirmed` → đồng bộ dư nợ hợp lệ sang `coop-ledger`.
  * `app.coop-finance.overdue_cap.breached` → phát cảnh báo quản trị khi nợ quá hạn vượt 5%.
* **Tích hợp Xưởng AI (`agent.workers` & `agent.actions`):**
  * Mở rộng worker `pond-watch` của `shrimp-farm` thêm nhắc mốc giám sát dịch **20–45 ngày** và **60–65 ngày** sau thả, cùng cảnh báo ao sắp đến lịch thu nhưng còn vướng `withdrawal_until`.
  * Mọi hành động chạm tới tiền tệ (`money: true`) hoặc an toàn thực phẩm/sinh học luôn bắt buộc người có thẩm quyền duyệt (`HITL`).

---

## 5. Đối chiếu với Core Hiện tại (`v1.29.0+`) & Thứ tự Chia PR Thực thi

Qua kiểm chứng trực tiếp trên `origin/main` (`v1.29.0+`), **Core hiện tại đã có sẵn đầy đủ**:
* Runtime Go `FROM scratch` + `./dxos install --htx` + kiểm tra `X-Dxos-App-Gateway` HMAC.
* `/api/internal/apps/core/files` + `/files/status` + `/files/download-url` (SeaweedFS + ClamAV).
* `/api/internal/apps/core/audit/events` (ghi và đọc chuỗi kiểm toán SHA-256).
* `/api/internal/apps/core/notifications` (In-App + Telegram — dùng ngay cho GĐ1–GĐ2 thay cho Zalo ZNS đang hoãn).
* `/api/internal/apps/core/assets` + `/ngsi-ld/entities` + `agent.workers` + `agent.actions` + `dashboards`.
* Hasura đọc `households` theo `htx_code`.

Nhờ đó, **85% khối lượng công việc hoàn toàn độc lập với tiến độ dời bảng của Phase 2** và có thể bắt tay triển khai ngay trên các nhánh tách từ `main` theo thứ tự từng PR nhỏ (mỗi PR có `go vet`, `go test` và CI xanh):

| Đợt PR | Phạm vi công việc (Độc lập với Phase 2 DB move) | Trạng thái phụ thuộc Core |
|---|---|---|
| **PR 1** | `shrimp-farm` v0.2: `canal_routes`, mở rộng `ponds` (`THAM_CANH`/`QCCT`, mã đăng ký), và `crop_plans` xếp lịch thả theo tuyến (`Q0, Q1`). | **Làm được ngay trên `main`** |
| **PR 2** | `shrimp-farm` v0.3: `hatcheries` & `seed_batches` tích hợp upload ảnh Giấy kiểm dịch qua Core Files + ClamAV (`Seed Gate` — `Q2`). | **Làm được ngay trên `main`** |
| **PR 3** | `shrimp-farm` v0.4: `aquaculture_drugs`, nhật ký sự kiện ao (`Q5`) và **Khóa đỏ 3 điểm** (`withdrawal_until`) + báo bệnh & khóa xả nước theo tuyến (`Q4, Q6`). | **Làm được ngay trên `main`** |
| **PR 4** | `shrimp-farm` v0.5: Lịch thu, bản chào lô đa báo giá, phiếu cân tại bờ theo cỡ `con/kg` trừ `% băng đá` có xác nhận kép (`Dual-Confirm Gate` — `Q7`). | **Làm được ngay trên `main`** |
| **PR 5** | Tạo plugin mới `miniapps/coop-finance` (Go): quỹ cho vay nội bộ, hợp đồng vay, mua chung & phiếu giao xác nhận 2 chiều, **3 chốt chặn 5% NĐ 113/2024** (`Q3`). | **Làm được ngay trên `main`** |
| **PR 6** | Tạo plugin mới `miniapps/coop-ledger` (Go) + mở rộng role `supervisor` (Ban kiểm soát): quyết toán vụ (`Q8`), tách `INTERNAL`/`EXTERNAL`, chia thu nhập Điều 86 (`Q9`), và nối sự kiện `core.outbox` (sau khi Phase 2 `v1.32.0` lên `main`). | Cần `core.outbox` ở bước nối tự động cuối cùng |
