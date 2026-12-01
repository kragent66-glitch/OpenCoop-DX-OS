<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Hệ thống Tài liệu OpenCoop DX-OS

Thư mục `docs/` là nguồn sự thật về nghiệp vụ, kiến trúc 3 tầng **DX-OS Open-Core** (mô hình **HPDI** của TS. Tạ Tuấn Anh), hợp đồng kỹ thuật và lộ trình phát triển sản phẩm cho **OpenCoop DX-OS** (hợp tác xã đa ngành, với **OpenTea** là Domain Plugin tham chiếu đầu tiên).

---

## 1. Hướng dẫn Đọc theo Vai trò

| Vai trò | Đọc theo thứ tự | Mục tiêu |
|---|---|---|
| **Giám khảo & BTC OLP PMNM 2026** | 1. [Hướng dẫn Chấm thi & Đối chiếu PoF](./judging-guide.md)<br>2. [Kịch bản Demo 12 phút & Q&A](./demo-and-qa.md)<br>3. [Lộ trình Sản phẩm v2.0](./product-roadmap-v2.md) & [ADR 0006](./adr/0006-opencoop-multi-coop-agentic-dxos.md) | Kiểm chứng nhanh 6 tiêu chí PoF (50đ), 4 nguyên lý TS. Tạ Tuấn Anh bằng lệnh thật, tách bạch giấy phép OSI và kịch bản demo đa ngành. |
| **PO / BA / Ban quản trị HTX** | 1. [Lộ trình Sản phẩm v2.0](./product-roadmap-v2.md)<br>2. [Phân tích Nghiệp vụ (BA)](./business-analysis.md)<br>3. [Lộ trình v1.x](./product-roadmap.md) & [ADR 0005](./adr/0005-multi-tenant-tea-value-chain-dxos.md) | Hiểu đúng mô hình 3 tầng (Lõi → 3 App ngang → 5 Ngành dọc), HPDI + Poka-yoke và mô hình SaaS đa HTX. |
| **Kỹ sư Lõi & Mini-app** | 1. [Ngữ cảnh Dự án & Thuật ngữ](./project-context.md)<br>2. [Quy tắc & Giới hạn Cứng](./rules-and-limits.md)<br>3. [Lược đồ CSDL](./database-schema.md) & [Hợp đồng API](./api-contract.md)<br>4. [Hướng dẫn Viết Mini-app](./miniapps.md) | Nắm kiến trúc Hexagonal, rào chắn bảo mật/tenant, quy tắc đặt tên mã, hợp đồng APISIX/Hasura và `dxos-cli` SDK (Go/Python/Node). |
| **Platform / DevOps** | 1. [Cài đặt Môi trường Dev](./dev-setup.md)<br>2. [Đặc tả Tầng 1a](./specs/2026-11-08-tier1-core-platform-design.md), [1b](./specs/2026-11-08-tier1b-zero-trust-edge-design.md), [1c](./specs/2026-11-09-tier1c-data-events-design.md)<br>3. [Cấu trúc Mẫu P.A.R.A](./templates/para-tea-cooperative/1-projects/spring-tea-flush-2026/README.md) | Dựng hạ tầng Keycloak, APISIX, Hasura, SeaweedFS, ClamAV, Mosquitto, DataOps Parquet/DuckDB, `dxos-outbox`, Ollama. |
| **QA / Kiểm toán Hệ thống** | 1. [Chiến lược Kiểm thử](./testing-strategy.md)<br>2. [Sổ Ghi nhận Sai lệch (Deviation Register)](./deviation-register.md)<br>3. [Benchmark Agent](./benchmark.md) | Kiểm thử tự động (`sector-acceptance`, `db-integration`), kiểm tra không hồi quy, theo dõi sai lệch đã biết và hiệu năng agent. |

---

## 2. Danh mục Tài liệu Chính thức

### Tài liệu Sống (Living Reference Documents)
- [judging-guide.md](./judging-guide.md) — **Hướng dẫn chấm thi OLP PMNM 2026**: đối chiếu 6 tiêu chí PoF (50đ), 4 lệnh kiểm chứng 4 nguyên lý DX-OS và ma trận giấy phép OSI vs tùy chọn.
- [demo-and-qa.md](./demo-and-qa.md) — **Kịch bản Demo 12 phút duy nhất**, phân công làm chủ mã nguồn cho 3 thành viên và bộ Q&A phản biện thẳng.
- [product-roadmap-v2.md](./product-roadmap-v2.md) — **Lộ trình sản phẩm v2.0 (OpenCoop DX-OS)**: tách Lõi dùng chung, Xưởng AI Agentic và mở rộng đa ngành.
- [business-analysis.md](./business-analysis.md) — Đặc tả phân tích nghiệp vụ toàn diện trên khung HPDI & 3 tầng DX-OS (tham chiếu miền Chè).
- [product-roadmap.md](./product-roadmap.md) — Lộ trình sản phẩm v1.x (GĐ0–GĐ4), ma trận vai trò – màn hình và KPI chuyển đổi số.
- [project-context.md](./project-context.md) — Điểm vào cho AI Agent & Developer: tech stack, kiến trúc, thuật ngữ và quy chuẩn mã nguồn.
- [rules-and-limits.md](./rules-and-limits.md) — Bất biến kiến trúc, giới hạn kỹ thuật, quy tắc nghiệp vụ, bảo mật và rào chắn `core.outbox`.
- [database-schema.md](./database-schema.md) — Tài liệu tham khảo các schema PostgreSQL (`public`, `core`, `audit`, `telemetry`, `platform`, `app_*`) và đối chiếu với `schema.prisma`.
- [api-contract.md](./api-contract.md) — Hợp đồng API của Web App, Internal Agent/Telegram/Staff endpoints, `/api/internal/app-core/*` và Mini-app Gateway.
- [miniapps.md](./miniapps.md) — Chuẩn phát triển Mini-app Tầng 3 (`app.yaml`, AppKit, Hasura RLS, `./dxos` & `dxos-cli` SDK 3 ngôn ngữ).
- [dev-setup.md](./dev-setup.md) — Hướng dẫn khởi chạy cục bộ, `db-integration.sh`, nâng cấp/lùi bản và kịch bản seed 4 HTX (`TC`, `ST`, `LN`, `MX`).
- [testing-strategy.md](./testing-strategy.md) — Chiến lược kiểm thử Unit, Integration, E2E Playwright, `sector-acceptance` và Smoke Platform.
- [deviation-register.md](./deviation-register.md) — Sổ theo dõi các sai lệch kỹ thuật & nghiệp vụ đã ghi nhận.
- [benchmark.md](./benchmark.md) — Kết quả đo kiểm bộ kịch bản Agentic AI theo từng nhà cung cấp mô hình.

### Quyết định Kiến trúc (`docs/adr/`)
- [0001-n8n-workflow-engine.md](./adr/0001-n8n-workflow-engine.md) — Sử dụng n8n (tùy chọn) làm bộ điều phối quy trình & lối thoát sang Kestra.
- [0002-miniapp-architecture.md](./adr/0002-miniapp-architecture.md) — Kiến trúc Mini-app Tầng 3 chạy tách container sau cổng APISIX.
- [0003-agentic-layer.md](./adr/0003-agentic-layer.md) — Kiến trúc lớp AI vận hành 3 vùng tin cậy & sổ kiểm toán băm.
- [0004-external-llm-providers.md](./adr/0004-external-llm-providers.md) — Tích hợp tùy chọn LLM bên ngoài với lớp che PII và ngân sách HTX.
- [0005-multi-tenant-tea-value-chain-dxos.md](./adr/0005-multi-tenant-tea-value-chain-dxos.md) — Định hướng SaaS đa HTX, chuỗi giá trị chè khép kín chuẩn DX-OS & rào chắn Poka-yoke cho con người.
- [0006-opencoop-multi-coop-agentic-dxos.md](./adr/0006-opencoop-multi-coop-agentic-dxos.md) — Chuyển hóa lên **OpenCoop DX-OS v2.0**: Lõi dùng chung đa HTX, Xưởng AI Agentic và bộ công cụ mở rộng đa ngành.

### Thư mục Lịch sử, Nhật ký & Mẫu (`docs/specs/`, `docs/plans/`, `docs/timelines/`, `docs/templates/`)
- `docs/specs/` — Đặc tả thiết kế theo từng mốc triển khai (giữ nguyên nội dung lịch sử; chỉ cập nhật dòng `Trạng thái` và phụ lục định hướng khi có thay đổi).
- `docs/plans/` — Kế hoạch triển khai chi tiết tương ứng với từng đặc tả.
- `docs/timelines/` — Nhật ký công việc hàng ngày của các agent (`YYYY-MM-DD.md`), mỗi ngày một tệp ghi lại toàn bộ tác vụ đã thực hiện cho dự án.
- `docs/templates/para-tea-cooperative/` — Cấu trúc thư mục mẫu P.A.R.A dành cho HTX Chè Việt Nam.

---

## 3. Quy chuẩn Bắt buộc về Đặt tên File & Thư mục Tài liệu

Để toàn bộ dự án đồng nhất, dễ tra cứu và tự động kiểm tra qua `scripts/validate-structure.sh`, mọi file và thư mục tài liệu **bắt buộc** tuân thủ bảng quy tắc dưới đây:

| Vị trí | Quy chuẩn Đặt tên | Định dạng / Regex | Ví dụ Đúng | Cấm (Ví dụ Sai) |
|---|---|---|---|---|
| **Gốc repo** (chuẩn OSS) | `UPPER_SNAKE_CASE.md` | `^[A-Z0-9_]+\.md$` | `README.md`, `CHANGELOG.md`, `DESIGN.md`, `AGENTS.md` | `readme-vi.md`, `DesignDoc.md` |
| **Trang chỉ mục thư mục** | `README.md` | `^README\.md$` | `docs/README.md`, `miniapps/tea-shop/README.md` | `index.md`, `Muc_Luc.md` |
| **Tài liệu sống trong `docs/`** | Tiếng Anh, chữ thường `kebab-case.md` | `^[a-z0-9]+(-[a-z0-9]+)*\.md$` | `business-analysis.md`, `product-roadmap.md`, `rules-and-limits.md` | `BA_Document.md`, `roadmap_v2.md`, `TaiLieuNghiepVu.md` |
| **Quyết định Kiến trúc (`docs/adr/`)** | Số thứ tự 4 chữ số + `kebab-case.md` | `^[0-9]{4}-[a-z0-9]+(-[a-z0-9]+)*\.md$` | `0005-multi-tenant-tea-value-chain-dxos.md` | `adr5.md`, `005-tea.md` |
| **Đặc tả thiết kế (`docs/specs/`)** | Ngày ISO + `kebab-case` + `-design.md` (hoặc `-direction.md`) | `^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$` | `2026-11-23-agentic-layer-design.md` | `spec-moi-final.md` |
| **Kế hoạch triển khai (`docs/plans/`)** | Ngày ISO + `kebab-case.md` | `^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$` | `2026-11-27-agentic-m15-voice.md` | `plan_v2.md` |
| **Nhật ký công việc ngày (`docs/timelines/`)** | Ngày ISO `YYYY-MM-DD.md` | `^[0-9]{4}-[0-9]{2}-[0-9]{2}\.md$` | `2026-11-28.md` | `timeline-28-11.md`, `2026-11-28-work.md` |
| **Thư mục mẫu (`docs/templates/**`)** | Tiếng Anh `kebab-case`, không dấu | `^[a-z0-9]+(-[a-z0-9]+)*$` | `para-tea-cooperative/1-projects/spring-tea-flush-2026/` | `Kho_Tai_Nguyen_HTX/Vu_Lua_Dong_Xuan_2026/` |

### Quy tắc Bảo toàn & Ngôn ngữ Tài liệu
1. **Định danh tệp tin & thư mục chỉ dùng tiếng Anh không dấu**, không khoảng trắng, không ký tự đặc biệt ngoài dấu gạch ngang `-` (ngoại trừ các file chuẩn OSS ở gốc repo).
2. **Không tạo file rác phiên bản:** Tuyệt đối không đặt hậu tố `.bak`, `.old`, `.orig`, `-v2`, `-v3`, `-final`, `-copy`. Lịch sử thay đổi do Git quản lý.
3. **Không viết lại thân tài liệu lịch sử:** Khi một đặc tả cũ trong `docs/specs/` bị thay thế hoặc điều chỉnh định hướng, giữ nguyên phần thân lịch sử, chỉ cập nhật dòng `> **Trạng thái:**` ở đầu file và thêm mục ghi chú định hướng ở cuối file.
4. **Kiểm tra tự động:** Chạy `bash scripts/validate-structure.sh` để xác minh toàn bộ cây tài liệu tuân thủ quy chuẩn trước khi gửi Pull Request.
