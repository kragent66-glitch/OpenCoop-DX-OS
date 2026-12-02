<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# ADR 0006: Định hướng OpenCoop DX-OS v2.0 — Lõi Đa Hợp tác xã, Domain Plugins & Xưởng AI Agentic

- **Trạng thái:** Accepted
- **Ngày:** 2026-11-30
- **Kế thừa & Mở rộng:** [ADR 0002](./0002-miniapp-architecture.md), [ADR 0003](./0003-agentic-layer.md), [ADR 0005](./0005-multi-tenant-tea-value-chain-dxos.md)
- **Lộ trình thực thi PO/BA:** [product-roadmap-v2.md](../product-roadmap-v2.md)

## Bối cảnh (Context)

Qua giai đoạn `v1.25.0`, hệ thống đã hoàn thiện mạch nghiệp vụ khép kín cho HTX Chè theo [ADR 0005](./0005-multi-tenant-tea-value-chain-dxos.md). Tuy nhiên, đánh giá kiến trúc thực tế cho thấy nền tảng đang mang tỷ trọng lớn của một ứng dụng web chuyên biệt cho một ngành:

1. **Lõi UI và Database dính cứng vào nghiệp vụ chè:** `apps/web` giữ 36 model chè trong schema `public`, có hơn 1.100 lời gọi `prisma.*` trực tiếp bỏ qua tầng Gateway, và `apps/web/src/app/manager/layout.tsx` hardcode 13 mục menu chè cho mọi tenant.
2. **Tầng Plugin (`miniapps/`) còn giới hạn về giao thức:** `platform/apps/manifest.schema.json` thiếu vai trò `accountant`, chưa hỗ trợ khai báo `workflows` (n8n), `dashboards`, `telemetry.asset_types` hay `agent.workers`; `platform/cli/dxos_cli/compose.py` còn giả định container Python trong healthcheck.
3. **Lớp Trí tuệ (`[I]`) mới ở mức hỗ trợ rời rạc (Mức 2):** Người dùng vẫn phải nhập liệu thủ công trên nhiều màn hình, chưa đạt tới mô hình *"Hằng số con người"* theo giáo trình DX-OS của TS. Tạ Tuấn Anh (AI làm thay phần lớn việc nhập liệu và đối soát, con người đứng trên duyệt ngoại lệ).

Theo chiến lược *"Nhả khớp"* và *"Nghĩ lớn, Bắt đầu nhỏ, Mở rộng thần tốc"* trong tài liệu DX-OS, sau khi đã làm sâu chuỗi giá trị chè, hệ thống cần tiến hóa lên kiến trúc **Micro-Kernel Đa Hợp tác xã**.

## Quyết định (Decision)

1. **Định vị & Đổi tên sản phẩm v2.0 thành `OpenCoop DX-OS`:**
   - Định vị mới: **Hệ điều hành Chuyển đổi số Mở Đa Hợp tác xã** (phục vụ nhiều ngành: Chè, Tôm, Vải, Lúa, Làng nghề...) trên **một Lõi dùng chung duy nhất** (Multi-Tenant `htx_code` + PostgreSQL RLS).
   - Toàn bộ nghiệp vụ ngành chè hiện tại được tái định vị thành Domain Plugin tham chiếu đầu tiên (**`tea-core` / `OpenTea`**) chạy trên nền `OpenCoop DX-OS`, song song với các plugin ngành khác (`shrimp-farm`, `lychee-orchard`, `rice-coop`).

2. **Tách Lõi UI Trung tính & Bóc tách Dữ liệu theo chiến lược Strangler Fig:**
   - Biến `apps/web` thành **Core OS Shell** trung tính (chỉ giữ Tổng quan H-P-D-I, Thành viên & RBAC, Hồ sơ Tổ chức, Bản tin/Thông báo, AI Command Center, Truy xuất/Kiểm toán, Kho ứng dụng); các mục ngành chè chỉ hiển thị khi tenant kích hoạt gói `tea-core`.
   - Tách 36 model trong `schema.prisma`: giữ ở schema `core` phần định danh/tenant/audit/app-store/outbox; chuyển dần bảng nghiệp vụ chè sang schema `app_tea` và chuyển truy vấn lõi qua `CoreGatewayClient` (APISIX + Hasura RLS).

3. **Nâng cấp Giao thức Plugin (`manifest.schema.json` & `dxos_cli`):**
   - Bổ sung `accountant` vào `roles` của `manifest.schema.json`; hỗ trợ khai báo `workflows` (n8n), `dashboards`, `telemetry.asset_types` (tự đăng ký vào `telemetry.registered_assets`) và `agent.workers`.
   - Hỗ trợ healthcheck đa ngôn ngữ (Node.js, Go, Rust, Python) trong `compose.py` và chuẩn hóa Core Internal API (Audit SHA-256, SeaweedFS + ClamAV, Zalo/Telegram, NGSI-LD).

4. **Event Outbox dùng PostgreSQL + `n8n` sẵn có (Không thêm Redis Streams):**
   - Sử dụng bảng `core.outbox` trên PostgreSQL (kết hợp `LISTEN/NOTIFY` hoặc polling nhẹ) đẩy sự kiện sang **n8n sẵn có**, giữ nguyên cam kết hạ tầng gọn nhẹ (`≤ 8 GB RAM`) và tránh phát sinh dịch vụ mới ngoài thiết kế.

5. **Nâng cấp Xưởng AI Agentic (Mức tự chủ 3–4) giữ chặt Rào chắn `Poka-yoke` (`Cập nhật ADR 0003 & ADR 0005`):**
   - Mở rộng `dxos-agent` theo luồng: *Đầu vào đa phương thức (Ảnh/Giọng nói/Zalo/MQTT) → Tạo Bản nháp có cấu trúc → Kiểm tra Policy/Formal Guardrails → Bảng Duyệt Trung tâm (Batch Approval)*.
   - **Bất biến an toàn:** Mọi hành động liên quan đến **An toàn thực phẩm** (`harvest.approve`, ngày cách ly PHI) và **Tài chính/Tiền tệ** (`money: true`) luôn bắt buộc con người duyệt (`HITL`); chỉ tác vụ `low-risk` đã qua thời gian thử việc (`probation`) mới được tự động thực thi kèm ghi dấu chuỗi kiểm toán SHA-256.

6. **Chiến lược Ngôn ngữ Polyglot — Ưu tiên Go cho Core Services & Plugins mới:**
   - **Giữ nguyên sở trường hiện tại:** **Next.js/React** (`apps/web`) chỉ đảm nhiệm lớp Core UI Shell; **Python** (`dxos-agent`, `disease-api`) giữ nguyên cho AI/ML và nhận diện ảnh.
   - **Ưu tiên dùng Go theo 3 mức:** (1) Các Domain Plugin mới từ Phase 1 (`shrimp-farm`, `lychee-orchard`, `rice-coop` — image ~15–25 MB, build 3–5 giây), (2) Core Backend API & `core.outbox` Dispatcher khi bóc tách khỏi Next.js ở Phase 2, và (3) MQTT Ingest Collector & `dxos` CLI khi tối ưu hiệu năng đa HTX.

## Hệ quả (Consequences)

- **Tích cực:** Lõi OS hoàn toàn tách khỏi một cây trồng đơn lẻ; dễ dàng nhân rộng sang bất kỳ HTX ngành nào tại Việt Nam; giảm mạnh thao tác nhập liệu thủ công cho xã viên trong khi vẫn giữ chặt kỷ luật kiểm toán và an toàn thực phẩm.
- **Đánh đổi:** Quá trình bóc tách schema `app_tea` và chuyển `prisma.*` qua Gateway ở Phase 2 đòi hỏi kỷ luật test tích hợp chặt chẽ để không làm gián đoạn chuỗi giá trị chè đã ổn định ở `v1.25.0`. Toàn bộ các chặng triển khai được quản lý theo [product-roadmap-v2.md](../product-roadmap-v2.md).

## Ghi chú sau 1.45.0

A8, A11 và A12 đã rời `DXOS_LABS` và chạy cho mọi HTX. Cách chia lõi và plugin của quyết định này không đổi: lõi không học thêm ngành nào, kiến thức chè nằm sau gói `tea-core`, chỉ tiêu của ngành khác đến từ `strategy:` trong manifest plugin. A11 không có chỉ tiêu thì không lập kế hoạch; A12 không có khoá nhà cung cấp thì rơi về "sổ tự tạo". MCP và app nhân viên vẫn đóng băng. Xem ADR 0005, mục cùng tên.
