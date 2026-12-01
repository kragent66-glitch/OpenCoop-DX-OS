<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Hướng dẫn Chấm thi OLP PMNM 2026 & Đối chiếu Proof of Freedom (PoF)

> **Phiên bản đối chiếu:** `v1.42.0` (`main` · **OpenCoop DX-OS**)  
> **Đề thi:** Xây dựng Hệ điều hành Chuyển đổi số bằng Công nghệ Lõi nguồn mở (**DX-OS Open-Core**) — OLP Phần mềm Nguồn mở 2026 (VAIP / VFOSSA).

Tài liệu này giúp Ban Giám khảo kiểm chứng trong **5 phút** toàn bộ **6 tiêu chí Proof of Freedom (50 điểm)**, **4 nguyên lý kỹ thuật DX-OS của TS. Tạ Tuấn Anh** bằng lệnh chạy thực tế, cùng bảng phân tách giấy phép **Lõi 100% OSI** với thành phần tùy chọn. Kịch bản trình diễn trực tiếp 12 phút và bộ Q&A nằm tại [demo-and-qa.md](./demo-and-qa.md).

---

## 1. Tóm tắt kiến trúc 3 tầng trong 60 giây

- **Tầng 1 — Lõi Open-Core (100% OSI):** Keycloak 24 (OIDC, đa vai trò), Apache APISIX (cổng Fail-Closed + HMAC), PostgreSQL 16 (`core.*`, PostGIS, pgvector) + Hasura RLS theo `htx_code`, `dxos-outbox` (Go Event Bus), `audit.events` (chuỗi băm SHA-256 chống sửa xóa), SeaweedFS + ClamAV quét mã độc, telemetry MQTT/NGSI-LD, `/api/internal/app-core/*`, SDK `dxos-cli` (**Go / Python / Node**) và AI Command Center v2 (Ollama `qwen2.5:0.5b` + `A7` hội thoại theo schema).
- **Tầng 2 — 3 Ứng dụng ngang (Luật HTX 2023):** `custom-books` (sổ tự tạo không cần lập trình), `coop-finance` (tài chính & quyết toán `FOR UPDATE`), `coop-ledger` (sổ cái xã viên chỉ ghi thêm + VietQR).
- **Tầng 3 — 5 Ngành dọc độc lập (cắm/rút qua `./dxos install` & `app.yaml`, không sửa Lõi):**
  - `tea-core` + `ocop-dossier`, `tea-cupping`, `workshop-hygiene` (HTX Chè Tân Cương · `TC`).
  - `shrimp-farm` — **Go `FROM scratch`** + MQTT oxy hòa tan (HTX Tôm Sóc Trăng · `ST`).
  - `lychee-orchard` — **Go `FROM scratch`** + khóa cách ly PHI & chiếu xạ xuất khẩu Mỹ (HTX Vải Lục Ngạn · `LN`).
  - `rice-coop` — **Go `FROM scratch`** + đo ngập-khô xen kẽ AWD & mốc sinh trưởng (HTX Lúa Mỹ Xuyên · `MX`).
  - `dragon-fruit` — **Go `FROM scratch`** + kiểm tra PHI đa thị trường & kho lạnh (HTX Thanh long Bình Thuận · `BT`).

---

## 2. Bảng đối chiếu 6 tiêu chí Proof of Freedom (PoF — 50 điểm)

| TT | Tiêu chí PoF (Thang 50đ) | Trạng thái | Minh chứng cụ thể trong kho & lệnh kiểm tra |
|---|---|---|---|
| **1** | **Quản lý mã nguồn công khai trên Internet** (5đ) | Đạt | Kho GitHub công khai `maiychrus25/OpenCoop-DX-OS`, lịch sử phát triển liên tục từ `v0.x` đến `v1.42.0`, CI Quality Gate chạy trên mọi Pull Request (`.github/workflows/ci.yml`). |
| **2** | **Giấy phép PMMN chuẩn OSI & header từng tệp** (10đ) | Đạt | Giấy phép chính [MIT](../LICENSE); toàn văn giấy phép phụ thuộc nằm trong `LICENSES/`; **REUSE 3.3** ([REUSE.toml](../REUSE.toml)) kèm job `REUSE & Secret Scan` (`fsfe/reuse-action` + `gitleaks`) chạy bắt buộc trên CI. Phần lõi 100% OSI (xem mục 4). |
| **3** | **Có bản phát hành (Release) làm sản phẩm dự thi** (5đ) | Đạt | Đóng gói phát hành liên tục đến **`v1.42.0`** ([CHANGELOG.md](../CHANGELOG.md)), tự động phát hành mã nguồn + Docker images lên GHCR qua `.github/workflows/release.yml`, chạy dựng một lệnh bằng `make demo-up OPENTEA_VERSION=1.42.0`. |
| **4** | **Cài đặt và biên dịch từ mã nguồn** (10đ) | Đạt | Khởi chạy toàn bộ từ mã nguồn bằng [Makefile](../Makefile) (`make platform-up && make web-up`), mẫu biến môi trường [`.env.example`](../.env.example), Dockerfile chuẩn cho mọi service và plugin **Go `FROM scratch`**. |
| **5** | **Quản lý thư viện & không đóng gói độc quyền** (10đ) | Đạt | Toàn bộ phụ thuộc cài từ package manager kèm lockfile (`package-lock.json`, `requirements.txt`, `go.mod`); danh mục phiên bản & giấy phép đầy đủ tại [DEPENDENCIES.md](../DEPENDENCIES.md); model huấn luyện tách khỏi cây mã từ `v1.25.0`, tải ngoài kèm kiểm băm SHA-256 (`models.sha256`, `download-model.sh`). |
| **6** | **Tài liệu & giao tiếp cộng đồng** (10đ) | Đạt | Song ngữ [README.md](../README.md) & [README.en.md](../README.en.md), [CHANGELOG.md](../CHANGELOG.md), [CONTRIBUTING.md](../CONTRIBUTING.md), [SECURITY.md](../SECURITY.md), [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md), 6 bản ADR (`docs/adr/`), GitHub Issues/PRs và `bash scripts/validate-structure.sh`. |

---

## 3. Kiểm chứng 4 nguyên lý kỹ thuật DX-OS bằng 4 lệnh thật

### Nguyên lý 1: Lõi Headless, 100% OSI, không khóa nhà cung cấp
- **Ý nghĩa:** Lõi chạy độc lập không cần giao diện web và không phụ thuộc thành phần Non-OSI (`n8n` hay LLM ngoài).
- **Lệnh kiểm chứng thật:**
```bash
make up-headless
bash scripts/smoke-test.sh
```
- **Kết quả mong đợi:** Các dịch vụ lõi (`postgres`, `keycloak`, `apisix`, `hasura`, `seaweedfs`, `clamav`, `dxos-outbox`, `mosquitto`) khởi động và vượt kiểm tra sức khỏe khi không bật container giao diện hay `n8n`.

### Nguyên lý 2: Đa đơn vị (Multi-Tenant RLS) & Zero-Trust Fail-Closed
- **Ý nghĩa:** Mọi dữ liệu cô lập theo `htx_code` từ JWT Keycloak qua Hasura RLS và cổng APISIX (`fail-closed`); bảng lõi nằm ở schema `core`, tách khỏi schema miền `app_tea` và schema từng plugin `app_<sector>`.
- **Lệnh kiểm chứng thật:**
```bash
bash scripts/db-integration.sh database-layout
pytest platform/tests/test_hasura_farmer_permissions.py platform/tests/test_hasura_accountant_permissions.py
```
- **Kết quả mong đợi:** Kiểm tra tách schema `core` / `app_tea`, thử đường lùi rollback giữ nguyên dữ liệu từng dòng, kiểm tra trigger kiểm toán và xác nhận token HTX A không đọc/ghi được dữ liệu HTX B.

### Nguyên lý 3: Cắm/rút ứng dụng đa ngành qua `app.yaml` & SDK 3 ngôn ngữ — không sửa Lõi
- **Ý nghĩa:** Một ngành dọc mới viết bằng Go, Python hoặc Node.js tự khai báo route, vai trò, migration và dashboard card trong `app.yaml`; `./dxos install` tự cấu hình APISIX/Keycloak/PostgreSQL mà không sửa một dòng mã Lõi.
- **Lệnh kiểm chứng thật:**
```bash
# Kiểm tự động 4 HTX độc lập (TC chè, ST tôm, LN vải, MX lúa)
bash platform/tests/smoke-sectors.sh

# Kiểm bộ khởi tạo & kiểm chuẩn SDK 3 ngôn ngữ (Go, Python, Node.js)
pytest platform/cli/tests/test_sdk.py
```
- **Kết quả mong đợi:** `rice-coop` (`MX`), `lychee-orchard` (`LN`), `shrimp-farm` (`ST`) cài, chạy kiểm tra nghiệp vụ + cô lập HTX (`403`/`409`) và gỡ (`--purge`) sạch, không ảnh hưởng dữ liệu HTX `TC`.

### Nguyên lý 4: Kiểm toán chống sửa xóa SHA-256 & Xưởng AI Agentic có người duyệt
- **Ý nghĩa:** Mọi thao tác trọng yếu ghi chuỗi băm SHA-256 vào `audit.events`; agent chạy trên vùng tin cậy tách biệt chỉ **đề xuất kèm bằng chứng**, không tự ghi dữ liệu nghiệp vụ khi chưa có người bấm duyệt (hoặc chính sách rủi ro thấp được Trưởng HTX bật).
- **Lệnh kiểm chứng thật:**
```bash
docker compose -f docker/docker-compose.yml exec dxos-agent python -m dxos_agent --once cross-check --htx TC
```
- **Kết quả mong đợi:** Sinh đề xuất đối soát `A13` (ứng thuốc không nhật ký phun / vượt định mức hái) kèm bằng chứng tại `/manager/ai`, có nút duyệt/từ chối lưu vết kiểm toán, và trang công khai `/q/TC-CHE-A3-001` kiểm chứng chuỗi kiểm toán.

---

## 4. Phân tách minh bạch Giấy phép: Lõi 100% OSI vs Thành phần Tùy chọn

| Nhóm | Thành phần | Giấy phép | Bắt buộc để Lõi chạy? |
|---|---|---|---|
| **Lõi dữ liệu & API** | PostgreSQL 16, pgvector, Hasura 2.51, Apache APISIX 3.19, SeaweedFS 4.50, Keycloak 24 | PostgreSQL License / Apache-2.0 (**OSI**) | **Bắt buộc** |
| **Lõi mở rộng & bảo mật** | PostGIS 3.7, ClamAV 1.4, Mosquitto 2.1, `dxos-outbox`, `dxos-scanner`, `dxos-ingest`, `dxos-cli` | GPL-2.0 / EPL-2.0 / MIT (**OSI**) | **Bắt buộc** (tắt ClamAV/MQTT được ở cấu hình ít RAM) |
| **AI cục bộ trong Lõi** | Ollama 0.40, `qwen2.5:0.5b`, Piper TTS, whisper.cpp, FastAPI `disease-api` | MIT / Apache-2.0 (**OSI**) | Tùy chọn bật hồ sơ AI |
| **Tích hợp ngoài (Non-OSI)** | **n8n** (`workflows/`), API Groq / OpenAI / Anthropic | **Sustainable Use License** (Non-OSI) / Dịch vụ ngoài | **Không bắt buộc** — Lõi và toàn bộ 5 ngành dọc chạy đầy đủ khi tắt `n8n` và không có API key ngoài |

---

## 5. Minh bạch giới hạn hiện tại & hướng hoàn thiện sau `v1.42.0`

Để Giám khảo đánh giá sát thực tế vận hành, đội thi ghi rõ các giới hạn đã được lập sổ tại [deviation-register.md](./deviation-register.md) và [dev-setup.md](./dev-setup.md):
1. **Zalo 2 chiều đang khóa an toàn (`ZALO_INBOUND_VERIFIED=false`, `CS_API_VERIFIED=False`):** Do tài liệu webhook chính thức trên `developers.zalo.me` cần xác nhận ký số trực tiếp bằng tài khoản OA thật nên đội không đoán công thức; toàn bộ relay & test đã sẵn sàng và trả `503` an toàn khi cờ chưa bật.
2. **Tách schema `app_tea` đã xong ở PostgreSQL (`v1.31.0`), đang hoàn tất tách khỏi `schema.prisma` & H-P-D-I tổng quát:** 28 bảng chè đã dời sang schema `app_tea` và 8 bảng lõi sang `core`; bước tiếp theo của v2.x là tách `tea-core` ra thành package deploy zero-`app_tea` hoàn toàn và tổng quát hóa bộ chỉ số H-P-D-I cho các HTX không trồng chè.
3. **Kích thước lịch sử `.git` (`~118 MB`):** Do các commit giai đoạn đầu trước `v1.25.0` từng lưu trọng số mô hình nhận diện bệnh; từ `v1.25.0` trở đi mô hình đã tách khỏi repo (`download-model.sh` + SHA-256) và ảnh runtime các ngành mới (`Go FROM scratch`) chỉ vài MB.
