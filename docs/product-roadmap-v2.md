<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Product Roadmap v2.0 — OpenCoop DX-OS (Đa Hợp tác xã & Xưởng AI Agentic)

> **Vai trò tài liệu:** Định hướng PO/BA cho giai đoạn v2.0, kế thừa và mở rộng từ [product-roadmap.md](./product-roadmap.md).
> **Căn cứ kiến trúc:** [ADR 0006](./adr/0006-opencoop-multi-coop-agentic-dxos.md) và khung kiến trúc **DX-OS / H-P-D-I** của TS. Tạ Tuấn Anh.

---

## 1. Khung Quy chiếu Kiến trúc (Chuẩn DX-OS của TS. Tạ Tuấn Anh)

Mọi Epic và User Story trong lộ trình v2.0 bám sát 4 nguyên lý cốt lõi:
1. **Chuỗi tiến hóa quyền lực điều khiển `H-P-D-I`:** Chuyển dịch tỷ trọng điều khiển từ bản năng con người (`[H]`) sang rào chắn quy trình (`[P]`), điều hành bằng dữ liệu sự thật (`[D]`), và tự hành ở Trí tuệ nhân tạo (`[I]`).
2. **Triết lý "Hằng số con người" (Human-in-the-loop):** Con người dịch chuyển vai trò từ *người thực thi nhập liệu thủ công* sang *kiến trúc sư luồng việc & người duyệt ngoại lệ ở tầng trên*.
3. **Chiến lược "Nhả khớp" & Chống "Ốc đảo thông tin" (Data Silos):** Tách lớp giữa Lõi nền tảng (vô tri về ngành) và các phân hệ nghiệp vụ, đảm bảo dữ liệu liên thông qua chuẩn mở.
4. **Chống "Rác đầu vào - Rác đầu ra" (GIGO) & Kỷ luật "5 RÕ":** Mọi dữ liệu từ hiện trường trước khi vào Lõi hoặc ra quyết định đều qua rào chắn kiểm chứng (Poka-yoke / Guardrails / Audit SHA-256).

---

## 2. Đường cơ sở Hiện trạng (`v1.25.0`)

* **Hạ tầng nền sẵn có:** Keycloak SSO (`htx_code`), APISIX Gateway + `X-Dxos-App-Gateway` HMAC secret, Hasura GraphQL + PostgreSQL RLS, SeaweedFS + ClamAV, Mosquitto MQTT + `dxos_dataops` (`telemetry.registered_assets`), Audit SHA-256 + Ed25519 signed bundle, NGSI-LD, GS1/EPCIS 2.0, `REUSE 3.3`, `dxos-agent` (`app_builder`, `cross_check`, `journal_review`...), `CoreGatewayClient`.
* **Nợ kỹ thuật cần xử lý trong v2.0:**
  * `apps/web` chứa hơn 1.100 lời gọi `prisma.*` trực tiếp xuống PostgreSQL và 36 model chè trong schema `public`.
  * `apps/web/src/app/manager/layout.tsx` hardcode 13 mục menu chè cho mọi HTX.
  * `platform/apps/manifest.schema.json` thiếu `accountant` và khai báo `workflows`/`dashboards`/`telemetry.asset_types`/`agent.workers`.
  * `platform/cli/dxos_cli/compose.py` hardcode healthcheck bằng Python.

> **Nguyên tắc triển khai:** Thực hiện tuần tự từ **Phase 0 → Phase 4** theo chiến lược **Strangler Fig (bóc tách cuốn chiếu)**, dùng `core.outbox` trên **PostgreSQL + `n8n` sẵn có** (không thêm Redis Streams để giữ trần `≤ 8 GB RAM`), và giữ toàn bộ test suite + CI xanh sau mỗi chặng.
>
> **Phân công Ngôn ngữ Polyglot (Ưu tiên Go đúng chỗ):**
> - **Next.js / TypeScript:** Lớp giao diện Core UI Shell (`apps/web`).
> - **Python:** Lớp AI/ML (`dxos-agent`, `disease-api`).
> - **Go (Ưu tiên theo thứ tự):** (1) Các Domain Plugin mới từ Phase 1 (`shrimp-farm`, `lychee-orchard`, `rice-coop` — image ~15–25 MB, build 3–5s), (2) Core Backend API & Postgres `core.outbox` Dispatcher khi tách khỏi Next.js ở Phase 2, (3) MQTT DataOps Ingest & `dxos` CLI khi tối ưu hiệu năng ở Phase 2/4.

---

## 3. Lộ trình 5 Phases

### PHASE 0: Nâng cấp Giao thức Plugin & Core Services (Nền móng)
* **Mục tiêu PO:** Đủ năng lực để một Domain Plugin độc lập (Python, Node.js, Go...) gánh trọn nghiệp vụ của cả một ngành mà không sửa code Lõi.
* **Epics & User Stories:**
  * **Epic 0.1 (`manifest.schema.json`):** Thêm role `accountant`; hỗ trợ khai báo `workflows` (n8n JSON + trigger), `dashboards`, `telemetry.asset_types` (tự đăng ký vào `telemetry.registered_assets`), và `agent.workers`.
  * **Epic 0.2 (`dxos_cli/compose.py`):** Bỏ hardcode Python healthcheck, hỗ trợ polyglot (Node.js, Go, Rust, Python); tự động import/dọn workflow n8n khi `./dxos install` / `uninstall`.
  * **Epic 0.3 (Core Platform Internal APIs):** Chuẩn hóa API nội bộ (xác thực `X-Dxos-App-Gateway`) cho Audit Hash-Chain SHA-256, Upload qua ClamAV + SeaweedFS, Zalo ZNS / Telegram, và NGSI-LD Digital Twin.
* **Nghiệm thu (DoD):** Cài 1 plugin Node.js qua `./dxos install` tự tạo schema DB, nạp workflow n8n, ghi sự kiện vào `telemetry.registered_assets` và ghi audit SHA-256 vào Lõi mà không sửa 1 dòng code Lõi.

### PHASE 1: Tách Lõi UI Trung Tính (`Core Shell`) khỏi Ngành Chè
* **Mục tiêu PO:** Đăng nhập vào trang quản trị chỉ thấy Hệ điều hành HTX tổng quan; HTX nào bật gói ngành nào thì mới thấy giao diện ngành đó.
* **Epics & User Stories:**
  * **Epic 1.1 (`Core OS Shell` + `enabled_packs`):** Thêm danh sách gói kích hoạt trên `HtxProfile` (giữ `tea-core` cho `TC` để không hồi quy); Sidebar mặc định chỉ giữ `Tổng quan (H-P-D-I)`, `Thành viên & RBAC`, `Hồ sơ Tổ chức`, `Bản tin & Thông báo`, `Chatbot`, `AI Command Center`, `Truy xuất & Kiểm toán`, `Kho ứng dụng` + mini-apps đã bật.
  * **Epic 1.2 (Plugin ngành thứ 2 — `shrimp-farm`):** Xây dựng plugin HTX Nuôi Tôm (Ao nuôi đăng ký vào `telemetry.registered_assets`, cảm biến DO/pH/độ mặn, nhật ký cho ăn & chế phẩm, thu hoạch + QR Ed25519) và thêm HTX Tôm mẫu (`ST`) song song `TC` trong `demo-seed`.
* **Nghiệm thu (DoD):** Đăng nhập `ST` -> 0 chữ "chè" trên Sidebar; đăng nhập `TC` -> đầy đủ nghiệp vụ Chè, test cũ xanh 100%.

### PHASE 2: Bóc tách Dữ liệu & API khỏi Monolith (`apps/web` → `Plugins`)
* **Mục tiêu PO:** Lõi database hoàn toàn vô tri về nghiệp vụ ngành; `tea-core` có thể cài/gỡ độc lập như `shrimp-farm`.
* **Epics & User Stories:**
  * **Epic 2.1 (Tách Schema):** Giữ bảng lõi (`HtxProfile`, `HtxMembership`, `Notification`, `Bulletin`, `AiProposal`, `AuditEvent`, `InstalledApp`, `OutboxEvent`) ở schema `core`; chuyển bảng nghiệp vụ chè sang `app_tea` qua migration an toàn.
  * **Epic 2.2 (Gateway & Postgres Outbox):** Chuyển truy vấn lõi từ `prisma.*` trực tiếp sang `CoreGatewayClient` (APISIX + Hasura RLS); thiết lập bảng `core.outbox` trên PostgreSQL đẩy sự kiện sang `n8n` sẵn có.
* **Nghiệm thu (DoD):** Schema `core` sạch bóng bảng ngành cụ thể; `CoreGatewayClient` xử lý truy vấn lõi qua RLS; `core.outbox` phát sự kiện realtime cho n8n và AI workers.

### PHASE 3: Xây dựng "Xưởng AI Agentic" (Mức tự chủ 3–4)
* **Mục tiêu PO:** AI chủ động làm thay phần nhập liệu, đối soát và chuẩn bị; con người đứng trên duyệt ngoại lệ.
* **Epics & User Stories:**
  * **Epic 3.1 (Multimodal Ingestion Agents):** Nhận ảnh, giọng nói, tin nhắn Zalo/Telegram, MQTT -> tự bóc tách và tạo **Bản nháp có cấu trúc (Structured Draft)** điền sẵn vào biểu mẫu Plugin.
  * **Epic 3.2 (Autonomous Event Workers):** Lắng nghe `core.outbox` và MQTT để tự chạy `cross_check`, phát hiện bất thường và soạn sẵn phương án xử lý.
  * **Epic 3.3 (Policy & Formal Guardrails):** Mọi bản nháp/đề xuất trước khi xuất hiện hoặc tự chạy phải qua bộ kiểm tra ràng buộc cứng (PHI, ngưỡng an toàn thủy sản, hạn mức tiền, RBAC).
  * **Epic 3.4 (AI Command Center v2):** Bảng điều phối theo Lô (`Batch Approval`) phân 2 luồng: `Low-risk` qua `probation` tự thực thi + báo Digest; `Medium/High-risk` (tiền, thuốc, xuất lô) AI chuẩn bị 100% bằng chứng để Trưởng HTX **Duyệt 1 chạm**.
* **Nghiệm thu (DoD):** Chạy khép kín luồng không chạm form nhập liệu: *Tin nhắn/Ảnh/MQTT → AI tạo Draft → Guardrails kiểm tra → Duyệt 1 chạm → Ghi DB Plugin + Audit SHA-256 + Phản hồi Zalo*.

### PHASE 4: Nhân rộng Hệ sinh thái Đa ngành & SDK Cộng đồng
* **Mục tiêu PO:** Mở rộng ra nhiều ngành nông-lâm-thủy sản Việt Nam theo mô hình ma trận **Plugin Ngành Dọc + Plugin Bổ trợ Ngang** và thu hút cộng đồng viết plugin.
* **Epics & User Stories:**
  * **Epic 4.0 (Hoàn thiện `shrimp-farm` v1.0 & Bộ Plugin Tài chính HTX dùng chung — [đặc tả chi tiết](./specs/2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md)):** Nâng cấp `shrimp-farm` lên trọn quy trình `Q0 → Q9` (tuyến kênh, giống kiểm dịch, thuốc thủy sản & Khóa đỏ 3 điểm, cân cỡ `con/kg`), đồng thời phát hành 2 plugin bổ trợ ngang bằng Go dùng chung cho mọi HTX theo Luật HTX 2023 & NĐ 113/2024: **`coop-finance`** (mua chung & cho vay nội bộ trần 5%) và **`coop-ledger`** (quyết toán cấn trừ & chia thu nhập Điều 86).
  * **Epic 4.1 (Bộ Plugin Chính thức Mở rộng) — xong (1.41.0, 1.42.0):** Phát hành `lychee-orchard` (Vải thiều xuất khẩu/GlobalGAP/chiếu xạ) và `rice-coop` (Lúa gạo/lịch thời vụ/AWD/lúa-tôm); cả hai phát sự kiện mà `coop-finance` và `coop-ledger` có thể nhận; nối vào sổ là bước sau. Số đo AWD chỉ được ghi làm bằng chứng; giao dịch và tính toán tín chỉ carbon chưa làm.
  * **Epic 4.2 (`dxos-sdk` Độc lập) — xong (1.40.0):** Đóng gói CLI `dxos init --template python|node|go`, bộ giả lập Gateway/SSO local và kiểm tra chuẩn `REUSE 3.3` + `manifest.schema.json` tự động.
* **Nghiệm thu (DoD):** Ít nhất 4 ngành chạy độc lập trên cùng 1 Lõi; dev ngoài tạo xong khung 1 plugin chạy được dưới 5 phút.
* **Trạng thái (2026-12-01):** Giai đoạn 4 đã triển khai trong 1.39.0 đến 1.42.0 (trang Nông hộ dùng chung, `dxos-cli`, `lychee-orchard`, `rice-coop`, HTX `LN` và `MX`; bốn ngành chạy trên một lõi, job CI `sector-acceptance` đo 15,3 phút). Chưa kiểm: khoá cách ly dưới tải song song thật ngoài test Postgres; hệ số mốc sinh trưởng của lúa; giới hạn liều chiếu xạ; `make demo-up` trên stack sạch (việc của chủ dự án). Đường nâng cấp 1.38.x đến 1.42.0: `docs/dev-setup.md`. Chi tiết: [đặc tả](./specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md), "Ghi chú sau triển khai".

---

## 4. Ma trận Rủi ro & Kiểm soát PO/BA

| Rủi ro | Mức độ | Biện pháp kiểm soát |
|---|---|---|
| Hồi quy tính năng Chè khi tách monolith | Cao | Giữ 100% test suite hiện có chạy xanh sau mỗi PR; tách UI (Phase 1) trước khi tách DB (Phase 2). |
| AI tự thực thi sai về tiền hoặc an toàn thực phẩm | Rất cao | Khóa cứng `money: true` và PHI/xuất lô luôn qua HITL duyệt người; mọi tự động hóa low-risk phải qua `probation` và ghi Audit SHA-256. |
| Phình tài nguyên hạ tầng khi mở rộng đa ngành | Trung bình | Không thêm Redis Streams (dùng Postgres `core.outbox` + `n8n`); tách profile container theo từng ngành. |
