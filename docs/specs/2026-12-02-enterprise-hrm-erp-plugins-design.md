<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Đặc tả Thiết kế — Bộ Plugin Doanh nghiệp Ngang (`org-hrm` & `org-erp`) trên OpenCoop DX-OS v2.0

> **Trạng thái:** Đã duyệt (2026-12-02) — Giao dev @nguyenbaquyen075 triển khai 2 đợt (`org-hrm` → `org-erp`) trên Core `>=1.38.0` (`v1.42.0+`).
> **Căn cứ:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md), [product-roadmap-v2.md](../product-roadmap-v2.md), [2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md](./2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md), [2026-11-30-dragon-fruit-plugin-design.md](./2026-11-30-dragon-fruit-plugin-design.md) và [manifest.schema.json](../../platform/apps/manifest.schema.json).

---

## 1. Mục tiêu, Phương án đã cân nhắc & Ranh giới Kiến trúc

### 1.1 Bối cảnh & lý do chọn plugin bản địa thay vì nhúng Frappe (`ERPNext` / `HRMS` / `CRM`)

Nhu cầu vận hành một doanh nghiệp hoặc tổ chức hoàn chỉnh trên cùng Lõi OpenCoop DX-OS đòi hỏi hai trụ cột nội bộ chưa có ở tầng dùng chung hiện tại: **(1) Quản trị Nhân sự, Hợp đồng, Công, Tăng ca & Lương (`org-hrm`)** và **(2) Kiểm soát Ngân sách phòng ban, Mua sắm 3 chiều, Kho vật tư & Tài sản cố định (`org-erp`)**.

Qua đánh giá trực tiếp hệ sinh thái `github.com/frappe`:
- **Về giấy phép:** `frappe/frappe` (`MIT`), `frappe/erpnext` (`GPL-3.0`), `frappe/hrms` (`GPL-3.0`), `frappe/crm` (`AGPL-3.0`) đều là giấy phép chuẩn OSI. Tuy nhiên, nhúng code vào repo `MIT` sẽ gây xung đột giấy phép/PoF #5, còn dựng cả stack `Frappe + MariaDB + Redis + Bench` sẽ tạo ra **"ốc đảo dữ liệu" thứ 2** (tách khỏi PostgreSQL RLS theo `htx_code`, tách khỏi `audit.events` SHA-256 và `core.outbox`), đồng thời tăng thêm ~3–6 GB RAM.
- **Lựa chọn kiến trúc:** Xây dựng **`org-hrm`** và **`org-erp`** dưới dạng **plugin ngang bản địa viết bằng Go `FROM scratch`** (`MIT`, image vài MB, chạy trên cùng PostgreSQL 16 của Lõi, giao tiếp qua APISIX + `/api/internal/apps/core/*` + `core.outbox`). Nếu tổ chức lớn về sau cần tích hợp `ERPNext`/`HRMS`, tầng kết nối ngoài qua Keycloak OIDC và `dxos-outbox` vẫn hoàn toàn mở.

### 1.2 Các phương án đã cân nhắc

1. **Phương án 1 (`org-hrm` + `org-crm`):** Phù hợp doanh nghiệp thương mại B2B nhưng `org-crm` ít phổ quát với nhà máy, trường học, cơ quan và hơi chồng lên danh mục đối tác/đơn bán ở các ngành dọc.
2. **Phương án 2 (`org-hrm` + `org-erp`) — ĐƯỢC CHỌN:** Giải quyết ~95–100% nhu cầu kiểm soát vận hành nội bộ của mọi doanh nghiệp/HTX (chi phí con người + chi phí mua sắm/ngân sách/kho/tài sản) với chiều sâu chốt chặn tài chính–pháp lý Việt Nam. `org-crm` xếp làm đợt mở rộng số 3 cho đơn vị có kênh bán hàng B2B riêng.
3. **Phương án 3 (Gộp thành một monolith `org-erp` chứa cả HRM):** Đi ngược nguyên lý cắm/rút từng phần của DX-OS (tổ chức chỉ cần HRM phải kéo theo cả kho và mua sắm).

### 1.3 Ranh giới rạch ròi giữa 4 ứng dụng ngang (0% chồng lấn)

| Plugin ngang (`miniapps/`) | Bản chất nghiệp vụ | Đối tượng dùng | Quan hệ qua `core.outbox` |
|---|---|---|---|
| `coop-finance` *(đã có)* | Tín dụng nội bộ & mua chung vật tư cho **xã viên HTX** theo Luật HTX 2023 (trần 5%/hộ, khóa nợ quá hạn 5%) | HTX có quỹ vay nội bộ | Độc lập hoàn toàn; không làm ngân sách phòng ban hay kho/tài sản |
| `coop-ledger` *(đã có)* | Sổ cái thu chi `append-only`, quyết toán & chia lợi ích cuối năm | Mọi HTX / tổ chức dùng sổ tổng hợp | **Consumer** nhận sự kiện tài chính đã khóa |
| **`org-hrm`** *(mới — Đợt 1)* | Hồ sơ nhân sự, HĐLĐ, phép/OT (BLLĐ 2019), chấm công & **Bảng lương khóa 2 lớp** | Mọi doanh nghiệp / HTX có nhân sự | Phát `app.org-hrm.payroll.locked` |
| **`org-erp`** *(mới — Đợt 2)* | Ngân sách phòng ban + tiền lệ giá, Mua sắm **3-Way Match**, Kho giá vốn bình quân & **Tài sản QR** | Mọi doanh nghiệp / HTX quản lý chi tiêu & tài sản | Phát `app.org-erp.payable.matched`, `app.org-erp.stock.issued`, `app.org-erp.asset.disposed` |

```mermaid
flowchart LR
    subgraph CORE["Tầng 1 · Lõi OpenCoop DX-OS (v1.38.0+)"]
        AUTH["Keycloak OIDC + APISIX Gateway"]
        FILES["Core Files + ClamAV (HĐLĐ / Báo giá / Hóa đơn)"]
        AUDIT["audit.events (SHA-256) + QR Public"]
        OUTBOX["core.outbox (dxos-outbox Go)"]
        AI["AI Command Center v2 + A7 Telegram Intake"]
    end

    subgraph HRM["Tầng 2 · org-hrm (app_org_hrm · Go FROM scratch)"]
        EMP["Phòng ban · Nhân sự · HĐLĐ (ClamAV)"]
        LEAVE["Phép năm · OT 40h/tháng & 200h/năm (FOR UPDATE)"]
        PAY["Chấm công · BHXH/TNCN · Khóa lương 2 lớp + VietQR"]
        EMP --> LEAVE --> PAY
    end

    subgraph ERP["Tầng 2 · org-erp (app_org_erp · Go FROM scratch)"]
        BUD["Ngân sách phòng ban + Tiền lệ giá 12 tháng"]
        PROC["Đề nghị mua (≥2 báo giá) -> PO -> Nhập kho -> 3-Way Match"]
        STK["Kho append-only (Giá vốn BQGQ) + Tài sản QR"]
        BUD --> PROC --> STK
    end

    LEDGER["coop-ledger (Sổ cái tổng hợp append-only)"]

    AUTH --> HRM
    AUTH --> ERP
    HRM --> FILES
    ERP --> FILES
    HRM --> AUDIT
    ERP --> AUDIT
    AI --> HRM
    AI --> ERP
    PAY -.->|"app.org-hrm.payroll.locked"| OUTBOX
    PROC -.->|"app.org-erp.payable.matched"| OUTBOX
    STK -.->|"app.org-erp.stock.issued / asset.disposed"| OUTBOX
    OUTBOX --> LEDGER
```

### 1.4 Ánh xạ 4 vai trò chuẩn của Lõi

Giữ nguyên enum `role` (`farmer`, `officer`, `accountant`, `manager`) trong [manifest.schema.json](../../platform/apps/manifest.schema.json), không sửa realm Keycloak:

| Vai trò Lõi | Vị trí trong `org-hrm` | Vị trí trong `org-erp` |
|---|---|---|
| `manager` *(Giám đốc / Trưởng đơn vị)* | Duyệt phép dài/OT, **khóa sổ bảng lương (Checker)**, cấu hình trần OT/quy tắc thuế | Khai/sửa ngân sách, duyệt PR, chọn báo giá NCC, mở/khóa thanh lý tài sản |
| `accountant` *(Kế toán)* | Lập công, **tạo bảng lương nháp (Maker)**, kiểm đối chiếu | Kiểm **3-Way Match** hóa đơn NCC, theo dõi cam kết ngân sách |
| `officer` *(Trưởng bộ phận / Thủ kho)* | Duyệt sơ cấp đơn phép/OT phòng mình | Lập PR/PO, ký nhận hàng nhập kho (`goods_receipts`), cấp phát & bảo trì tài sản |
| `farmer` *(Nhân viên / Thành viên)* | Tự phục vụ: xem HĐLĐ, gửi đơn phép/OT (Web hoặc Telegram `A7`), xem phiếu lương VietQR | Xem danh sách tài sản đang được bàn giao cho mình |

---

## 2. Đặc tả Plugin 1: `org-hrm` (`miniapps/org-hrm`, schema `app_org_hrm`)

### 2.1 Khai báo Manifest (`app.yaml`)

- **Định danh & Runtime:** `apiVersion: dxos/v1`, `id: org-hrm`, `version: 0.1.0`, `license: MIT`, **không khai `pack`** (cài được cho mọi HTX/doanh nghiệp), `requires: { core: ">=1.38.0", services: [audit, events, files, notify] }`, binary Go `FROM scratch` (`uid 10001`, cổng `8080`, `health: /healthz`).
- **Store & Menu:** `store.category: members`, `store.icon: users`, `store.data` tối đa 8 mục, `store.core_reads` tối đa 6 mục. Routes bảo vệ:
  - `/manage` (`[manager, accountant, officer]`): phòng ban, nhân sự, hợp đồng, lịch nghỉ lễ, quy tắc thuế/BH.
  - `/time` (`[manager, officer, farmer]`): lịch phép, tăng ca OT, bảng chấm công tháng.
  - `/payroll` (`[manager, accountant]`): kỳ lương nháp, duyệt khóa sổ, xuất báo cáo.
  - `/mine` (`[farmer, officer, accountant, manager]`): hồ sơ cá nhân, đơn phép/OT của tôi, phiếu lương & mã VietQR.
  - `/dashboards/overview` (`[manager, accountant, officer]`) và `/agent` (`[manager, officer]`).

### 2.2 Mô hình dữ liệu PostgreSQL (`app_org_hrm` — English Identifiers)

Mọi bảng bắt buộc có `htx_code` và khóa ngoại kép `(id, htx_code)`. **Tuyệt đối không dùng số thực (`FLOAT`)**: tiền lưu bằng `BIGINT` (`*_vnd`), giờ tăng ca lưu bằng `INTEGER` (`minutes`), ngày phép/công lưu bằng phần mười `SMALLINT` (`*_tenths`, ví dụ `15` = `1,5` ngày), tỷ lệ lưu bằng phần vạn `INT` (`*_bps`, ví dụ `1050` = `10,50%`).

| Nhóm | Bảng (`app_org_hrm`) | Cột trọng tâm & Ràng buộc |
|---|---|---|
| **Tổ chức & Nhân sự** | `departments` | `(id, htx_code)`, `code`, `name`, `manager_employee_id`, `active` |
| | `employees` | `(id, htx_code)`, `user_sub` *(từ Keycloak/Hasura)*, `employee_code`, `full_name`, `department_id`, `job_title`, `dependents_count`, `annual_leave_tenths`, `ot_monthly_cap_minutes` *(mặc định `2400` = 40h)*, `ot_annual_cap_minutes` *(mặc định `12000` = 200h)*, `bank_code`, `bank_account`, `status` |
| | `employment_contracts` | `(id, htx_code)`, `employee_id`, `contract_kind` (`PROBATION` \| `DEFINITE` \| `INDEFINITE`), `is_executive` (`bool`), `base_salary_vnd`, `allowance_vnd`, `probation_pct` (`CHECK 85..100` nếu `PROBATION`), `starts_on`, `ends_on`, `scan_file_key`, `status` |
| **Công, Phép & OT** | `work_calendar_holidays` | `(htx_code, holiday_on)` PK, `name`, `is_paid` |
| | `leave_requests` | `(id, htx_code)`, `employee_id`, `leave_kind` (`ANNUAL` \| `UNPAID` \| `SICK`), `starts_on`, `ends_on`, `days_tenths`, `reason`, `evidence_file_key`, `status` (`PENDING` \| `APPROVED` \| `REJECTED` \| `CANCELLED`), `requested_by_sub`, `decided_by_sub`, `decision_note`, `CHECK (decided_by_sub IS NULL OR decided_by_sub <> requested_by_sub)` |
| | `overtime_logs` | `(id, htx_code)`, `employee_id`, `work_on`, `minutes` (`CHECK > 0 AND <= 720`), `day_type` (`WEEKDAY` 150% \| `WEEKEND` 200% \| `HOLIDAY` 300%), `status`, `requested_by_sub`, `decided_by_sub`, `CHECK (decided_by_sub IS NULL OR decided_by_sub <> requested_by_sub)` |
| | `attendance_entries` | `(htx_code, employee_id, work_on)` PK, `worked_tenths` (`0` \| `5` \| `10`), `source` (`MANUAL` \| `LEAVE` \| `CSV`) |
| **Lương & Sự kiện** | `payroll_tax_rules` | `(id, htx_code)`, `effective_from`, `emp_bhxh_bps` (`800`), `emp_bhyt_bps` (`150`), `emp_bhtn_bps` (`100`), `insurance_cap_vnd` *(trần đóng BHXH/BHYT)*, `personal_deduction_vnd`, `dependent_deduction_vnd`, `standard_work_days_tenths` (`220`–`260`) |
| | `payroll_runs` | `(id, htx_code)`, `period_ym` (`YYYY-MM`, `UNIQUE (htx_code, period_ym)`), `rule_id`, `status` (`DRAFT` \| `LOCKED`), `prepared_by_sub`, `locked_by_sub`, `locked_at`, `total_gross_vnd`, `total_net_vnd`, `CHECK (locked_by_sub IS NULL OR locked_by_sub <> prepared_by_sub)` |
| | `payroll_lines` | `(id, htx_code)`, `run_id`, `employee_id`, `paid_days_tenths`, `ot_150_minutes`, `ot_200_minutes`, `ot_300_minutes`, `gross_vnd`, `insurance_emp_vnd`, `pit_tax_vnd`, `net_vnd`, `adjustment_for_run_id` *(nếu là dòng điều chỉnh)* |
| | `pending_events` | Bảng hộp thư đi cục bộ (`id`, `htx_code`, `topic`, `subject`, `payload_json`, `attempts`, `sent_at`) để flush tuần tự sang Lõi `POST /events` |

### 2.3 Sáu Chốt chặn `Poka-yoke` Bất biến (`gates.go`)

1. **Hợp đồng Thử việc (Điều 25, 27 Bộ luật Lao động 2019):** Chặn (`422`) nếu `contract_kind = 'PROBATION'` mà `probation_pct < 85` hoặc thời hạn thử việc vượt `60` ngày (chỉ cho phép tới `180` ngày khi `is_executive = true`).
2. **Quỹ phép năm & Chống trùng lịch (`SELECT ... FROM employees WHERE id = $1 AND htx_code = $2 FOR UPDATE`):** Tự loại trừ Chủ nhật và ngày trong `work_calendar_holidays` khi đếm `days_tenths`; chặn cứng (`409`) nếu giao thoa với đơn phép `PENDING`/`APPROVED` khác hoặc `LEAVE_ANNUAL` vượt số ngày phép khả dụng trong năm (`annual_leave_tenths - used_tenths`).
3. **Trần giờ làm thêm (Điều 107 BLLĐ 2019 — `FOR UPDATE` trên `employees`):** Khi ghi/duyệt `overtime_logs` cho ngày `work_on`, cộng dồn phút OT `PENDING`/`APPROVED` trong **cùng tháng dương lịch** và **cùng năm dương lịch**; vượt `ot_monthly_cap_minutes` (**40 giờ = 2.400 phút/tháng**) hoặc `ot_annual_cap_minutes` (**200 giờ = 12.000 phút/năm**; cho phép nâng tới 300 giờ nếu cấu hình ngành nghề kèm lý do bắt buộc) → **Chặn cứng (`409`)** và trả rõ số phút còn lại.
4. **Cấm tự duyệt & Maker–Checker khóa bảng lương:** Người tạo đơn phép/OT không thể tự duyệt (`403` ở API + `CHECK` ở DB). Kỳ lương `payroll_runs` do `accountant` lập (`DRAFT`), chỉ `manager` khác `prepared_by_sub` mới được bấm **Khóa sổ (`LOCKED`)**. Thao tác khóa sổ ghi `PAYROLL_LOCKED` vào Core `audit.events` SHA-256 trước khi commit; nếu Lõi trả lỗi → rollback và trả `502` (*Fail-Closed*).
5. **Bất biến bảng lương đã khóa & Tệp sạch virus:** Trigger `BEFORE UPDATE OR DELETE` trên `payroll_runs` và `payroll_lines` chặn mọi sửa/xóa khi `status = 'LOCKED'` (sai sót kỳ trước phải lập dòng điều chỉnh có `adjustment_for_run_id`). Bản scan HĐLĐ hoặc giấy khám bệnh chỉ tải về khi `Core.FileStatus == "clean"`.
6. **Bảo vệ PII & VietQR cá nhân:** Người dùng vai `farmer` chỉ đọc được hồ sơ, đơn và phiếu lương có `employee.user_sub = jwt.sub`. Thông tin số tài khoản ngân hàng chỉ render mã VietQR trên trang `/mine` cá nhân, **không bao giờ đẩy vào `audit.events` hay `core.outbox`**.

### 2.4 Công thức Tính lương Số nguyên (`money.go` + `payroll.go`)

Mọi phép nhân chia làm bằng `int64` làm tròn xuống phần nguyên đồng (`VND`):
- `daily_wage_vnd = (base_salary_vnd * 10) / standard_work_days_tenths`
- `base_pay_vnd = (daily_wage_vnd * paid_days_tenths) / 10` *(cộng thêm phụ cấp theo tỷ lệ công nếu cấu hình)*
- `hourly_wage_vnd = daily_wage_vnd / 8`
- `ot_pay_vnd = hourly_wage_vnd * (ot_150*150 + ot_200*200 + ot_300*300) / (60 * 100)`
- `gross_vnd = base_pay_vnd + allowance_vnd + ot_pay_vnd`
- `insurance_base_vnd = min(base_salary_vnd, insurance_cap_vnd)` → `insurance_emp_vnd = insurance_base_vnd * (emp_bhxh_bps + emp_bhyt_bps + emp_bhtn_bps) / 10000`
- `taxable_income_vnd = max(0, gross_vnd - ot_exempt_vnd - insurance_emp_vnd - personal_deduction_vnd - dependents_count * dependent_deduction_vnd)` *(với `ot_exempt_vnd` là phần chênh lệch cao hơn 100% lương OT theo quy định miễn thuế TNCN)* → áp dụng biểu thuế lũy tiến 7 bậc (`5% → 35%`).
- `net_vnd = gross_vnd - insurance_emp_vnd - pit_tax_vnd`.

### 2.5 Tích hợp Xưởng AI Agentic (`org-hrm`)

- **Worker `hr-watch` (`every_minutes: 30`):**
  1. Quét hợp đồng có `ends_on` trong 30 ngày tới → đề xuất `notify_hr_alert` (`risk: low`) cho `manager`/`officer`.
  2. Quét nhân sự đạt ≥ 80% trần OT tháng (≥ 32 giờ) → đề xuất cảnh báo điều phối nhân lực sớm.
  3. Trước ngày chốt công cuối tháng 3 ngày, nhắc nếu còn đơn phép/OT `PENDING`.
- **Action `request_leave` (`origins: ["user"]`, `starters: ["farmer", "officer", "accountant", "manager"]`, `approver_roles: ["officer", "manager"]`, `photo: "optional"`):**
  - Cho phép nhân viên nhắn tự nhiên trên Telegram qua luồng `A7` (ví dụ: *"xin nghỉ phép từ 2026-12-10 đến 2026-12-11 vì việc gia đình"* kèm ảnh giấy tờ tùy chọn) → `guardrails.checks: ["leave_balance"]` kiểm tra ngay quỹ phép khả dụng trước khi hiện thẻ duyệt một chạm cho quản lý.

---

## 3. Đặc tả Plugin 2: `org-erp` (`miniapps/org-erp`, schema `app_org_erp`)

### 3.1 Khai báo Manifest (`app.yaml`)

- **Định danh & Runtime:** `apiVersion: dxos/v1`, `id: org-erp`, `version: 0.1.0`, `license: MIT`, **không khai `pack`**, `requires: { core: ">=1.38.0", services: [audit, events, files, notify] }`, binary Go `FROM scratch` (`uid 10001`).
- **Store & Menu:** `store.category: production`, `store.icon: package`, `store.data` tối đa 8 mục, `store.core_reads` tối đa 6 mục.
- **Routes:**
  - `public: [/public/]` → trang xác thực & kiểm kê tài sản QR công khai `/public/asset/{qr_token}`.
  - `protected`:
    - `/budgets` (`[manager, accountant, officer]`): trung tâm chi phí & dự toán ngân sách quý/năm.
    - `/requests` (`[manager, accountant, officer]`): đề nghị mua sắm (PR), báo giá NCC & xem trước tác động ngân sách.
    - `/orders` (`[manager, accountant, officer]`): đơn mua hàng (PO), biên bản nhập kho (GR) & **Khớp 3 chiều (`3-Way Match`)** hóa đơn.
    - `/inventory` (`[manager, accountant, officer]`): danh mục SKU, đa kho, sổ kho bất biến & giá vốn bình quân.
    - `/assets` (`[manager, accountant, officer, farmer]`): tài sản cố định, bàn giao/thu hồi, bảo trì & in tem QR.
    - `/dashboards/overview` (`[manager, accountant, officer]`) và `/agent` (`[manager, officer]`).

### 3.2 Mô hình dữ liệu PostgreSQL (`app_org_erp` — English Identifiers)

Số lượng vật tư lưu bằng phần nghìn số nguyên (`BIGINT *_millies`, ví dụ `1.500 kg = 1500`); tiền lưu bằng `BIGINT *_vnd`. Mọi khóa ngoại đều theo cặp `(id, htx_code)`.

| Nhóm | Bảng (`app_org_erp`) | Cột trọng tâm & Ràng buộc |
|---|---|---|
| **Ngân sách & Danh mục** | `cost_centers` | `(id, htx_code)`, `code`, `name`, `active` |
| | `budgets` | `(id, htx_code)`, `cost_center_id`, `fiscal_period` (`2026-Q4`), `allocated_vnd`, `warn_pct` (`80`), `hard_cap` (`true`), `quote_threshold_vnd` (`10000000`), `min_quotes` (`2`), `price_tolerance_bps` (`0`) |
| | `vendors` | `(id, htx_code)`, `code`, `name`, `tax_code`, `bank_code`, `bank_account`, `active` |
| | `items` | `(id, htx_code)`, `sku`, `name`, `unit`, `min_stock_millies`, `track_serial` (`bool`), `active` |
| **Mua sắm & 3-Way Match** | `purchase_requests` | `(id, htx_code)`, `pr_code`, `budget_id`, `title`, `justification`, `estimated_total_vnd`, `status` (`DRAFT` \| `PENDING` \| `APPROVED` \| `REJECTED`), `requested_by_sub`, `decided_by_sub`, `budget_snapshot_json`, `selection_justification`, `CHECK (decided_by_sub IS NULL OR decided_by_sub <> requested_by_sub)` |
| | `purchase_request_lines` & `purchase_quotes` | PR lines (`item_id`, `qty_millies`, `est_unit_price_vnd`); Quotes (`pr_id`, `vendor_id`, `quoted_total_vnd`, `unit_prices_json`, `quote_file_key`, `selected` `bool`) |
| | `purchase_orders` & `purchase_order_lines` | PO (`po_code`, `pr_id`, `budget_id`, `vendor_id`, `total_vnd`, `status` `OPEN` \| `PARTIAL_RECEIVED` \| `CLOSED` \| `CANCELLED`, `issued_by_sub`); PO lines (`item_id`, `ordered_millies`, `unit_price_vnd`) |
| | `goods_receipts` | `(id, htx_code)`, `gr_code`, `po_id`, `warehouse_id`, `received_on`, `lines_json`, `receipt_file_key`, `received_by_sub` |
| | `vendor_invoices` | `(id, htx_code)`, `invoice_no`, `po_id`, `vendor_id`, `invoice_total_vnd`, `lines_json`, `invoice_file_key`, `status` (`SUBMITTED` \| `VARIANCE_BLOCKED` \| `MATCHED_READY_TO_PAY` \| `PAID`), `variance_reason`, `matched_by_sub` |
| **Kho & Tài sản** | `warehouses`, `stock_balances`, `stock_ledger` | `stock_balances`: `(htx_code, warehouse_id, item_id)` PK, `qty_millies CHECK >= 0`, `moving_avg_cost_vnd`; `stock_ledger`: `IN` \| `OUT` \| `TRANSFER` \| `ADJUST` (**trigger cấm UPDATE/DELETE**) |
| | `fixed_assets`, `asset_assignments` | `fixed_assets`: `(id, htx_code)`, `asset_code`, `name`, `category`, `serial_no`, `qr_token` (`UNIQUE`), `purchase_price_vnd`, `holder_sub`, `location_text`, `next_maintenance_on`, `status` (`IN_STOCK` \| `ASSIGNED` \| `MAINTENANCE` \| `DISPOSED`); `asset_assignments`: nhật ký bàn giao/thu hồi/bảo trì (`append-only`) |
| | `pending_events` | Hộp thư đi cục bộ flush sang Core `POST /events` |

### 3.3 Sáu Chốt chặn `Poka-yoke` Bất biến (`gates.go`)

1. **Xem trước Tác động Ngân sách & Tiền lệ Giá 12 tháng (`SELECT ... FROM budgets FOR UPDATE`):**
   - Trước và trong khi `manager` duyệt `purchase_requests`: API trả về bảng **Tác động ngân sách** (`allocated_vnd`, `spent_vnd` từ hóa đơn đã khớp, `committed_vnd` từ các PO chưa đóng, `remaining_after_vnd = allocated - spent - committed - pr_total`) và **Tiền lệ giá 12 tháng** (`last_price`, `min_price`, `avg_price` của cùng `item_id` trên các PO đã khớp).
   - Nếu `hard_cap = true` và `remaining_after_vnd < 0` → **Chặn cứng (`409`)**. Khi duyệt hợp lệ, chụp cứng `budget_snapshot_json` vào PR và ghi `PR_APPROVED` vào `audit.events`.
2. **Bắt buộc So giá Cạnh tranh:**
   - Nếu `estimated_total_vnd >= budget.quote_threshold_vnd` (mặc định `10.000.000 đ`), chặn phát hành PO nếu số báo giá từ các `vendors` khác nhau `< budget.min_quotes` (mặc định `2`) hoặc có tệp scan báo giá chưa qua ClamAV (`FileClean`). Nếu chọn báo giá không thấp nhất, bắt buộc điền `selection_justification` (`>= 10` ký tự).
3. **Khớp 3 chiều (`3-Way Match`: PO ↔ Nhập kho ↔ Hóa đơn NCC — Fail-Closed):**
   - Khi kế toán chạy đối soát `vendor_invoices`:
     - Tệp hóa đơn scan (`invoice_file_key`) bắt buộc `Core.FileStatus == "clean"`.
     - Với từng dòng mặt hàng: `invoiced_millies <= received_millies <= ordered_millies`.
     - Đơn giá hóa đơn không vượt `po.unit_price_vnd * (10000 + budget.price_tolerance_bps) / 10000` (mặc định `0 bps` = khớp chính xác `<= po.unit_price_vnd`), và tổng `invoice_total_vnd` khớp từng đồng tổng các dòng.
   - Bất kỳ sai lệch nào → chuyển `status = 'VARIANCE_BLOCKED'`, trả `409` kèm danh sách dòng lệch, **khóa thanh toán và không phát sự kiện sang `coop-ledger`**. Đạt đủ 3 chiều → chuyển `MATCHED_READY_TO_PAY`, ghi `INVOICE_3WAY_MATCHED` vào `audit.events` SHA-256 và xếp `app.org-erp.payable.matched` vào `pending_events`.
4. **Tách nhiệm vụ 3 lớp (`Separation of Duties`):**
   - `PR.decided_by_sub <> PR.requested_by_sub`; `GR.received_by_sub <> PO.issued_by_sub`; `INVOICE.matched_by_sub <> GR.received_by_sub` (có kiểm tra trong handler + lưu vết user Keycloak `sub` vào `audit.events`).
5. **Sổ kho `append-only` & Giá vốn Bình quân Gia quyền (`FOR UPDATE` trên `stock_balances`):**
   - Nhập kho từ `goods_receipts` cập nhật ngay tồn kho và tính lại giá vốn bình quân gia quyền bằng số nguyên `int64`: `new_avg = ((old_qty * old_avg) + (in_qty * po_unit_price)) / (old_qty + in_qty)`.
   - Xuất kho/chuyển kho trừ kho nguồn dưới `FOR UPDATE`; cấm tồn kho âm (`qty_millies < 0` bị chặn `409` và `CHECK`). Trigger DB chặn mọi `UPDATE`/`DELETE` trên `stock_ledger` và `asset_assignments`.
6. **Tem QR Kiểm kê Tài sản Công khai & Bảo vệ PII (`/public/asset/{qr_token}`):**
   - Trang công khai không yêu cầu đăng nhập chỉ hiển thị: `asset_code`, `name`, `category`, `status`, bộ phận/vị trí, `next_maintenance_on`, lịch sử luân chuyển ẩn danh và trạng thái chuỗi kiểm toán SHA-256 từ Lõi. **Tuyệt đối không lộ giá mua, thông tin NCC hay SĐT người giữ.**

### 3.4 Tích hợp Xưởng AI Agentic (`org-erp`)

- **Worker `erp-watch` (`every_minutes: 30`):**
  1. Cảnh báo mặt hàng có tổng `stock_balances.qty_millies <= items.min_stock_millies`.
  2. Cảnh báo ngân sách đạt ≥ `warn_pct` (mặc định 80%).
  3. Nhắc trước 14 ngày các `fixed_assets` sắp đến `next_maintenance_on`.
  4. Báo hóa đơn đang bị kẹt ở `VARIANCE_BLOCKED` quá 48 giờ.
- **Action `create_purchase_request` (`origins: ["user"]`, `starters: ["officer", "accountant", "manager"]`, `approver_roles: ["manager"]`, `photo: "optional"`):** Cho phép tạo bản nháp PR từ Telegram qua `A7` kèm ảnh báo giá và guardrail kiểm ngân sách còn lại.

---

## 4. Hợp đồng Liên ứng dụng (`core.outbox`) & Quy chuẩn Giao diện

### 4.1 Sự kiện chuẩn phát lên `core.outbox` (Id-only Payload)

Tuân thủ mẫu chuẩn `pending_events` đã kiểm chứng ở `dragon-fruit` (`PR #184`): ghi cùng transaction nghiệp vụ vào `pending_events` trong schema của plugin rồi đẩy tuần tự qua Core `POST /api/internal/apps/core/events`; **payload chỉ chứa ID/mã tham chiếu và phân loại, không chứa PII hay chi tiết tài chính nhạy cảm**:

| Chủ đề (`topic`) | Nguồn | Ý nghĩa cho `coop-ledger` hoặc consumer ngoài |
|---|---|---|
| `app.org-hrm.payroll.locked` | `org-hrm` | Kỳ lương `period_ym` đã khóa 2 lớp (kèm `run_id`, `period_ym`) |
| `app.org-erp.payable.matched` | `org-erp` | Hóa đơn NCC đã qua `3-Way Match` (kèm `invoice_id`, `po_id`, `cost_center_id`) |
| `app.org-erp.stock.issued` | `org-erp` | Phiếu xuất kho vật tư ghi nhận chi phí nội bộ (kèm `ledger_id`, `warehouse_id`) |
| `app.org-erp.asset.disposed` | `org-erp` | Ghi nhận thanh lý/hủy tài sản cố định (kèm `asset_id`, `asset_code`) |

### 4.2 Quy chuẩn Giao diện (`DESIGN.md` & `/dxos-app.css`)

- Kế thừa trọn vẹn `/dxos-app.css` và bộ token sáng/tối của [DESIGN.md](../../DESIGN.md): không dùng mã màu hex/rgb cứng trong template, hỗ trợ đủ `data-theme="light" | "dark"`, không tràn ngang ở `390px`, vùng chạm tối thiểu `44px`.
- Bảng xem trước tác động ngân sách dùng 1 màu nhấn hổ phách (`--color-accent`) cho cảnh báo ngưỡng và `--color-danger` + chữ rõ nghĩa (`Vượt trần ngân sách`) cho chặn cứng.
- Có sẵn CSS `@media print` sạch cho **Phiếu lương cá nhân VietQR** (`org-hrm`) và **Tem QR Tài sản A7/nhãn dán** (`org-erp`).

---

## 5. Kịch bản Dữ liệu Mẫu (`DN`) & Lộ trình Triển khai 2 Đợt

### 5.1 Dữ liệu mẫu kiểm chứng doanh nghiệp trên Lõi thuần (`DN` — không cài gói chè)

- **Đơn vị `DN` ("Công ty Chế biến & Thương mại Tân Tiến"):** Không bật `tea-core`, chứng minh toàn bộ Lõi vận hành doanh nghiệp chuẩn mực:
  - **`org-hrm`:** 2 phòng ban (`Kinh doanh`, `Kho vận`), 4 nhân sự (`manager_dn`, `accountant_dn`, `officer_dn`, `farmer_dn` + 1 nhân sự thử việc sắp hết hạn trong 15 ngày), 1 nhân sự đã có 36 giờ OT trong tháng (thử nhập thêm 6 giờ → **bị chặn trần 40 giờ**), 1 bảng lương tháng trước đã khóa + VietQR và 1 kỳ nháp tháng này.
  - **`org-erp`:** 2 ngân sách quý (`Kho vận` 200 triệu, `Văn phòng` 50 triệu — đã cam kết 42 triệu để thử **vượt trần ngân sách** khi lập PR 15 triệu), 3 NCC, 2 kho vật tư, 1 PO đang chờ **3-Way Match** và 1 hóa đơn lệch đơn giá bị khóa `VARIANCE_BLOCKED`, cùng 3 tài sản cố định có tem QR `/public/asset/{qr_token}`.

### 5.2 Lộ trình triển khai chia 2 đợt độc lập

1. **Đợt 1 — `miniapps/org-hrm`:** `app.yaml`, migrations SQL + triggers bất biến, `gates.go`, `payroll.go`, `core.go` (Hasura/Audit/Files/Events), giao diện HTML + VietQR, `hr-watch` + `A7` leave intake, unit tests + Postgres concurrency test cho `FOR UPDATE` quỹ phép/trần OT/khóa lương, `seed-demo DN`, kiểm `dxos_cli validate` & `reuse lint`.
2. **Đợt 2 — `miniapps/org-erp`:** `app.yaml`, migrations SQL + triggers bất biến kho/tài sản, `gates.go` (ngân sách, tiền lệ 12 tháng, so giá, 3-Way Match, giá vốn bình quân), trang QR tài sản công khai, `erp-watch` + `A7` PR intake, unit + Postgres concurrency test cho `FOR UPDATE` ngân sách/tồn kho, `seed-demo DN`, kiểm `dxos_cli validate` & `reuse lint`.

### 5.3 Các quyết định thiết kế đã chốt mặc định (xin anh xác nhận)

1. Dùng đúng **4 vai chuẩn của Lõi** (`manager`, `accountant`, `officer`, `farmer`) thay vì thêm vai mới vào Keycloak realm để cài cắm tức thì qua `./dxos install`.
2. Giữ **`coop-finance` tách biệt hoàn toàn** cho tín dụng nội bộ HTX; `org-erp` chỉ xử lý ngân sách phòng ban, mua sắm 3 chiều, kho & tài sản.
3. Cho phép **`org-hrm` và `org-erp` cài độc lập nhau** (không bắt buộc cài cả cặp nếu tổ chức chỉ cần 1 phân hệ).
4. Mọi ngưỡng pháp lý/tài chính (`40h/200h` OT, trần BHXH, mức giảm trừ TNCN, ngưỡng so giá `10.000.000 đ`, sai số `3-Way Match` `0 bps`) lưu trong **bảng tham số cấu hình theo từng `htx_code`** để cập nhật được khi chính sách Nhà nước thay đổi mà không sửa code.
