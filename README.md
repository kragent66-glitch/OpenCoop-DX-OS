<div align="center">

  <img src="./apps/web/public/icon-192x192.png" alt="OpenCoop DX-OS Logo" width="88" height="88">

  <h1>OpenCoop DX-OS</h1>

  <p><strong>Hệ điều hành chuyển đổi số mã nguồn mở đa hợp tác xã</strong></p>

  <p><em>1 Lõi chung (100% OSI) → 3 Ứng dụng ngang (Luật HTX 2023) → 5 Ngành dọc (Go / Python / Node) · Xưởng AI Agentic · Truy xuất QR ký số</em></p>

  <p>
    🇻🇳 <strong>Tiếng Việt</strong> ·
    🇬🇧 <a href="./README.en.md"><strong>English</strong></a> ·
    🌐 <a href="https://app.ahvlabs.com"><strong>Dùng thử bản demo</strong></a> ·
    📋 <a href="./docs/judging-guide.md"><strong>Hướng dẫn chấm thi &amp; PoF</strong></a> ·
    🎬 <a href="./docs/demo-and-qa.md"><strong>Kịch bản Demo 12 phút &amp; Q&amp;A</strong></a>
  </p>

  <br>

  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](./LICENSE)
  [![OSI core](https://img.shields.io/badge/Lõi-100%25_OSI_(MIT%2FApache--2.0%2FPostgreSQL)-2E7D32?style=for-the-badge)](./DEPENDENCIES.md)
  [![REUSE 3.3](https://img.shields.io/badge/REUSE-3.3-2E7D32?style=for-the-badge)](./REUSE.toml)
  [![Release](https://img.shields.io/badge/Release-v1.46.0-0D47A1?style=for-the-badge)](./CHANGELOG.md)
  [![Docker Ready](https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white)](./docker/docker-compose.yml)
  [![Next.js](https://img.shields.io/badge/Web-Next.js_14-000000?style=for-the-badge&logo=next.js&logoColor=white)](./apps/web)
  [![SDK](https://img.shields.io/badge/SDK-Go_%7C_Python_%7C_Node-009688?style=for-the-badge)](./platform/cli)
  [![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL_16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](./apps/web/prisma/schema.prisma)
  [![Keycloak](https://img.shields.io/badge/Auth-Keycloak-4D4D4D?style=for-the-badge&logo=keycloak&logoColor=white)](./docker/keycloak)

  <br>

  [Giao diện](#-giao-diện-thực-tế) •
  [Mô hình 3 tầng](#-mô-hình-3-tầng-1-lõi--3-app-ngang--5-ngành-dọc) •
  [Tính năng](#-tính-năng) •
  [Hướng dẫn chấm thi](./docs/judging-guide.md) •
  [Bắt đầu](#-bắt-đầu-nhanh) •
  [Mini-app](#-mini-app) •
  [Phát hành](#-bản-phát-hành-releases) •
  [Giấy phép](#-giấy-phép-và-thành-phần-osi)

</div>

---

## 🖼️ Giao diện thực tế

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/director-board.png" alt="Bảng điều hành Trưởng HTX" />
      <br />
      <sub><strong>Bảng điều hành Trưởng HTX</strong>: sản lượng ngày, giá thu mua, công nợ &amp; cảnh báo cách ly</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/app-store.png" alt="Kho ứng dụng Tầng 3 OpenCoop DX-OS" />
      <br />
      <sub><strong>Kho ứng dụng Tầng 3</strong>: cài/gỡ mini-app qua <code>app.yaml</code> (Sổ tự tạo, Cửa hàng, Đặt tour, Vật tư…)</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/lot-trace.png" alt="Trang truy xuất nguồn gốc QR công khai" />
      <br />
      <sub><strong>Truy xuất QR công khai <code>/q/&lt;mã lô&gt;</code></strong>: 4 lớp dữ liệu đã khóa kiểm toán &amp; tuân thủ PHI</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/settlement-slip.png" alt="Phiếu quyết toán xã viên kèm mã VietQR" />
      <br />
      <sub><strong>Phiếu quyết toán &amp; VietQR</strong>: tự động đối trừ công nợ trên sổ cái chỉ ghi thêm</sub>
    </td>
  </tr>
</table>

---

## 🧭 Mô hình 3 tầng: 1 Lõi → 3 App ngang → 5 Ngành dọc

OpenCoop DX-OS là hệ điều hành chuyển đổi số mã nguồn mở (**MIT**, Lõi **100% OSI**) cho các hợp tác xã và tổ chức đa ngành tại Việt Nam theo định hướng v2.0 ([ADR 0006](./docs/adr/0006-opencoop-multi-coop-agentic-dxos.md)). Các ứng dụng ngành dọc chạy độc lập như mini-app qua `./dxos install` và giao tiếp với Lõi qua cổng APISIX, `dxos-cli` SDK (Go / Python / Node) và `core.outbox` — **không sửa mã nguồn Lõi**.

```mermaid
flowchart TB
    subgraph T1["Tầng 1 · Lõi Open-Core dùng chung (100% OSI · cô lập theo htx_code)"]
        KC["Keycloak 24 (OIDC · RBAC · Multi-role)"]
        APISIX["Apache APISIX (Fail-Closed Gateway · HMAC)"]
        PG["PostgreSQL 16 (core.* + PostGIS + pgvector) + Hasura RLS"]
        BUS["dxos-outbox (Go Event Bus) + audit.events (SHA-256)"]
        IO["SeaweedFS + ClamAV + Mosquitto MQTT / NGSI-LD Telemetry"]
        AI["AI Command Center v2 (Ollama + A7 Intake) + dxos-cli SDK (Go / Python / Node)"]
    end

    subgraph T2["Tầng 2 · 3 Ứng dụng ngang dùng chung (Luật HTX 2023)"]
        BOOKS["custom-books (Sổ tự tạo no-code)"]
        FIN["coop-finance (Tài chính & quyết toán)"]
        LEDGER["coop-ledger (Sổ cái xã viên chỉ ghi thêm)"]
    end

    subgraph T3["Tầng 3 · 5 Plugin ngành dọc độc lập (cắm/rút qua ./dxos, không sửa Lõi)"]
        TEA["tea-core + ocop-dossier / tea-cupping / workshop-hygiene (TS / Python)"]
        SHRIMP["shrimp-farm (Go FROM scratch · HTX ST)"]
        LYCHEE["lychee-orchard (Go FROM scratch · HTX LN)"]
        RICE["rice-coop (Go FROM scratch · HTX MX)"]
        DRAGON["dragon-fruit (Go FROM scratch · HTX BT)"]
    end

    T1 --> T2
    T1 --> T3
    T3 -.->|"core.outbox & /api/internal/app-core/*"| T2
```

> 📋 **Dành cho Giám khảo OLP PMNM 2026:** Xem đối chiếu đầy đủ **6 tiêu chí PoF (50 điểm)**, **4 lệnh kiểm chứng 4 nguyên lý**, **giấy phép OSI vs tùy chọn** tại [`docs/judging-guide.md`](./docs/judging-guide.md) và kịch bản trình diễn + Q&A tại [`docs/demo-and-qa.md`](./docs/demo-and-qa.md).

## 🌱 Vì sao mã nguồn mở

Hơn 30.000 hợp tác xã và hàng trăm nghìn đơn vị sản xuất tại Việt Nam thường kẹt giữa phần mềm rời rạc (tạo ốc đảo dữ liệu) hoặc phần mềm đóng gói cứng (bị khóa nhà cung cấp, chi phí cấp phép cao). OpenCoop DX-OS tách phần hạ tầng dùng chung thành một **Lõi Open-Core** (`MIT`, thành phần lõi **100% OSI**) tự cài trên Docker Compose, cô lập từng hợp tác xã theo `htx_code`, và cho phép gắn từng ngành dọc qua `app.yaml` mà không viết lại Lõi. Phần không phải OSI (`n8n`, API LLM ngoài) là tùy chọn hoàn toàn — hệ thống chạy đầy đủ khi tắt chúng.

Kiến trúc theo hướng **Hexagonal (Ports & Adapters)** ở tầng nghiệp vụ, **Zero-Trust Fail-Closed** ở cổng API, và **Human-in-the-Loop** ở lớp AI Agentic.

## ✨ Tính năng

Chi tiết từng phiên bản trong [CHANGELOG.md](./CHANGELOG.md), lộ trình v1.x tại [docs/product-roadmap.md](./docs/product-roadmap.md) và định hướng v2.0 tại [docs/product-roadmap-v2.md](./docs/product-roadmap-v2.md).

| Tầng | Phân hệ tiêu biểu (`v1.46.0`) | Đã kiểm chứng |
| --- | --- | --- |
| **Tầng 1 · Lõi chung** | SSO Keycloak đa vai trò, cổng APISIX, Hasura RLS, `core.outbox` (`dxos-outbox`), kiểm toán chuỗi băm `audit.events` (SHA-256), lưu trữ `SeaweedFS + ClamAV`, telemetry MQTT/NGSI-LD, `/api/internal/app-core/*`, SDK `dxos-cli` (**Go / Python / Node**), **AI Command Center v2** (duyệt lô, rào chắn chính sách, `Autopilot` việc rủi ro thấp, `A7` hội thoại đa lượt), Telegram & Zalo relay. | CI Quality Gate, `db-integration`, `sdk-quickstart` (Go/Node/Py) |
| **Tầng 2 · 3 App ngang** | `custom-books` (sổ ghi chép tự định nghĩa không cần code), `coop-finance` (tài chính HTX theo Luật HTX 2023, `FOR UPDATE`), `coop-ledger` (sổ cái xã viên chỉ ghi thêm + VietQR). | `apps-smoke`, Unit & DB integration tests |
| **Tầng 3 · 5 Ngành dọc** | `tea-core` + `ocop-dossier` + `tea-cupping` + `workshop-hygiene` (chè & OCOP · `TC`); `shrimp-farm` (nuôi tôm & MQTT oxy hòa tan · `ST`); `lychee-orchard` (vải thiều xuất khẩu & khóa cách ly PHI/chiếu xạ · `LN`); `rice-coop` (lúa ST25 & đo ngập-khô xen kẽ AWD · `MX`); `dragon-fruit` (thanh long đa thị trường PHI/PUC/PHC & kho lạnh · `BT`). | CI `sector-acceptance` (15m15s xanh trên 4 HTX độc lập `TC/ST/LN/MX`), E2E Playwright |

<details>
<summary><strong>Chi tiết gói tham chiếu đầu tiên OpenTea (v1.18.0 – v1.23.0)</strong></summary>

- ⚖️ **Cân búp và giá thu mua**: công bố giá theo ngày/loại; phiếu cân trừ mưa và tạp chất; khóa thửa đang cách ly thuốc BVTV; in phiếu 80 mm.
- 💰 **Vật tư, sổ thành viên, quyết toán**: chốt kỳ `Tiền búp − Nợ vật tư = Thực lĩnh`, phiếu A5 kèm mã **VietQR**, sổ chỉ ghi thêm.
- 🏭 **Mẻ sao sấy và lô hàng**: kiểm tra tỉ lệ tươi/khô 4,50–5,00 : 1; xuất trang truy xuất QR công khai `/q/<mã lô>` gồm 4 lớp và chứng nhận VietGAP/OCOP/hữu cơ (thu hồi được).
- 📊 **Bảng điều hành, bán buôn, AI**: dự báo 14 ngày xưởng sao sấy, agent đối soát `A13` 05:45 mỗi sáng kèm bằng chứng, trợ lý đọc PDF có lớp chữ, nghe giọng đọc Piper TTS, nhận diện sâu bệnh 14 nhãn (`ai-models/tea/MODEL_CARD.md`) và Zalo ZNS 4 mẫu tin.

</details>

## 🧭 Vai trò và chuyển vai trò

| Vai trò | Ai | Làm gì chính |
| --- | --- | --- |
| `platform_admin` | Quản trị nền tảng | Quản lý các HTX, danh mục vật tư/thuốc chuẩn, cấu hình AI và ngân sách từng HTX, mẫu tin và kênh tích hợp. |
| `manager` | Trưởng HTX | Quản trị hồ sơ HTX, cài/gỡ mini-app từ Kho ứng dụng, công bố bảng tin, duyệt đề xuất AI, chốt kỳ quyết toán và bán buôn. |
| `accountant` | Kế toán | Ghi phiếu thu mua/cân hàng, vật tư ứng trước, sổ thành viên, phiếu chuyển khoản VietQR, theo dõi công nợ. |
| `officer` | Cán bộ kỹ thuật | Duyệt nhật ký sản xuất, xác nhận kiểm tra hiện trường/bệnh hại, quản lý lịch mùa vụ, chế biến và xuất lô QR. |
| `farmer` | Xã viên / Nông hộ | Ghi nhật ký sản xuất (web/Telegram), theo dõi lịch thu hoạch & thời gian cách ly, xem số dư & phiếu quyết toán, nhận thông báo. |

Một tài khoản có thể giữ nhiều vai trò trong cùng một HTX và chuyển vai trò từ menu. Dữ liệu được lọc theo mã HTX trong token của người dùng: mỗi HTX chỉ thấy dữ liệu của mình.

## 🧭 Kiến trúc hệ thống

```mermaid
flowchart TB
    U["Người dùng<br/>quản trị · kế toán · cán bộ · nông hộ"]
    KC["Keycloak<br/>đăng nhập một lần (OIDC)"]
    WEB["Web app<br/>Next.js 14"]
    APIX["APISIX<br/>cổng API"]
    HAS["Hasura<br/>GraphQL chỉ đọc"]
    PG[("PostgreSQL 16<br/>PostGIS · pgvector")]
    S3[("SeaweedFS<br/>lưu trữ S3")]
    DA["disease-api<br/>FastAPI · mô hình chè"]
    OL["Ollama<br/>qwen2.5:0.5b"]
    PI["Piper TTS"]
    AG["dxos-agent<br/>đề xuất, người duyệt"]
    TG["dxos-telegram"]
    ZL["dxos-zalo<br/>ZNS"]
    MINI["Mini-app đã cài<br/>qua cổng, có khoá riêng"]
    OM["Open-Meteo<br/>thời tiết trực tiếp"]
    N8N["n8n<br/>tuỳ chọn, không OSI"]
    EXT["Groq · OpenAI · Anthropic<br/>tuỳ chọn, gọi qua HTTP"]

    U --> WEB
    U --> KC
    WEB <-->|OIDC| KC
    WEB --> APIX
    APIX --> HAS
    HAS --> PG
    WEB --> PG
    WEB --> S3
    WEB --> DA
    WEB --> OL
    WEB --> PI
    AG --> APIX
    TG --> AG
    ZL --> APIX
    APIX --> MINI
    WEB -.-> OM
    N8N -.-> PG
    WEB -.-> EXT
```

Nguyên tắc:

1. **Hexagonal** — logic nghiệp vụ không phụ thuộc Next.js hay Prisma. Route API chỉ là adapter vào của HTTP.
2. **Người duyệt quyết định** — agent chỉ đề xuất. Mọi thay đổi dữ liệu do người bấm duyệt; trợ lý chỉ nêu nguồn.
3. **Mini-app chỉ tin cổng** — app chỉ nhận yêu cầu đi qua APISIX mang khoá riêng của app; mọi yêu cầu khác bị từ chối (fail closed).

## 🧰 Ngăn xếp và giấy phép

| Lớp | Thành phần | Giấy phép |
| --- | --- | --- |
| Lõi | PostgreSQL 16 | PostgreSQL License (OSI) |
| Lõi | PostGIS · pgvector | GPL-2.0-or-later · PostgreSQL License (OSI) |
| Lõi | Keycloak 24 · APISIX 3.19 · Hasura 2.51 · SeaweedFS 4.50 | Apache-2.0 (OSI) |
| Lõi | Ollama · mô hình qwen2.5:0.5b | MIT · Apache-2.0 (OSI) |
| Lõi | Piper · whisper.cpp | MIT · MIT (OSI) |
| Lõi | `dxos-agent`, `dxos-telegram`, `dxos-zalo`, `dxos-outbox` | MIT (dự án) |
| Ứng dụng | Next.js 14 · React 18 · Prisma 5 · Zod · Leaflet | MIT · MIT · Apache-2.0 · MIT · BSD-2-Clause |
| AI | FastAPI · TensorFlow · Keras | MIT · Apache-2.0 · Apache-2.0 |
| Tuỳ chọn, không OSI | **n8n** (workflow) | Sustainable Use License |
| Tuỳ chọn, HTTP | Groq · OpenAI · Anthropic | dịch vụ bên ngoài, cần khoá API |

Danh sách đầy đủ, kèm phiên bản và giấy phép từng gói, nằm trong [DEPENDENCIES.md](./DEPENDENCIES.md). Hệ thống chạy không cần n8n và không cần khoá của Groq, OpenAI hay Anthropic: khi không có khoá, trợ lý dùng mô hình cục bộ qua Ollama.

## 🚀 Bắt đầu nhanh

**Yêu cầu:** Docker và Docker Compose ≥ 2.24, khoảng 4 GB RAM cho stack đầy đủ (xem bảng RAM bên dưới để chạy phần lõi).

1. **Lấy mã nguồn và tạo file cấu hình:**
   ```bash
   git clone https://github.com/maiychrus25/OpenCoop-DX-OS.git
   cd OpenCoop-DX-OS
   cp .env.example .env.local
   cp docker/.env.local.example docker/.env.local
   ```
   Thay mọi mật khẩu và secret mặc định trong `docker/.env.local` trước khi dùng cho dữ liệu thật.

   Tải ba tệp model (nhận diện bệnh lá, mô hình chè, giọng đọc tiếng Việt). Chúng không nằm trong Git mà ở bản [`models-2026.11`](https://github.com/maiychrus25/OpenCoop-DX-OS/releases/tag/models-2026.11); script kiểm SHA-256 của từng tệp theo `models.sha256`:
   ```bash
   bash download-model.sh          # Windows: .\download-model.ps1
   ```

2. **Khởi tạo nền tảng và gateway** (một lần đầu, chạy lại khi có migration mới):
   ```bash
   make platform-up      # postgres, platform-init, migrate, gateway với các route của app đã cài
   make web-up           # web và disease-api
   ```
   `make platform-up` là đường chính. Lệnh `docker compose up` trực tiếp chỉ dựng lõi mà không nạp route của mini-app.

3. **Nạp dữ liệu demo cho HTX Tân Cương (TC) và tạo tài khoản:**
   ```bash
   cd apps/web && npm run seed          # dữ liệu mẫu hai HTX TC và LB (cần DATABASE_URL, xem docs/dev-setup.md)
   cd ../.. && make demo-seed           # dữ liệu cho buổi trình diễn: giá hôm nay, phiếu cân, mẻ, lô A3, kỳ quyết toán, cảnh báo đối soát
   ./dxos demo accounts                 # đưa năm tài khoản demo về trạng thái dùng được, không yêu cầu hành động lần đầu
   ```
   `make demo-seed` và `./dxos demo accounts` được thêm trong v1.24.0. Năm tài khoản của TC là `platform_admin`, `manager_tc`, `accountant_tc`, `officer_tc` và `farmer_tc`; từ v1.29.0 có thêm ba tài khoản `manager_st`, `officer_st`, `farmer_st` của HTX tôm mẫu ST, do `make demo-seed-shrimp` tạo (xem docs/dev-setup.md), và ba tài khoản `manager_bt`, `officer_bt`, `farmer_bt` của HTX thanh long mẫu BT, do `make demo-seed-dragon-fruit` tạo (xem miniapps/dragon-fruit/README.md). Lệnh không đổi mật khẩu trừ khi có `--password`, và `--reset-otp` xoá mã OTP đã đăng ký. Trước mỗi buổi trình diễn trên sân khấu, chạy lại `./dxos demo accounts`. Các bước bấm theo từng vai trò nằm trong [docs/dev-setup.md](./docs/dev-setup.md).

4. **Mở dịch vụ:**

   | Dịch vụ | Địa chỉ |
   | --- | --- |
   | 🌐 Web app | http://localhost:3000 |
   | 🔐 Keycloak (quản trị) | http://localhost:8080 |
   | 🚪 API Gateway (APISIX) | http://localhost:9080 |
   | 🗄️ SeaweedFS S3 | http://localhost:9000 |
   | ⚙️ n8n (chỉ khi bật `make up-workflow`) | http://localhost:5678 |

Các bước thiết lập chi tiết (bucket S3, mô hình Ollama, Telegram, Zalo) nằm trong [docs/dev-setup.md](./docs/dev-setup.md).

### Chạy stack nhỏ hơn khi máy ít RAM

Phần lõi tối thiểu để đăng nhập, dùng bảng điều hành và Kho ứng dụng:

```bash
make platform-up     # lần đầu
make up-core         # postgres, keycloak, hasura, apisix, web, dxos-outbox
make stop-extras     # dừng (không xoá) các nhóm tuỳ chọn; dữ liệu còn nguyên
```

| Lệnh bật lại | Dịch vụ | Khi tắt nhóm này |
| --- | --- | --- |
| `make up-docs` | seaweedfs, clamav, dxos-scanner, dxos-lifecycle | Không tải được ảnh nhật ký và chứng nhận |
| `make up-sensors` | mosquitto, dxos-ingest | Không nhận số đo cảm biến |
| `make up-ai` | disease-api, ollama | Chẩn đoán bệnh và chatbot không trả lời |
| `make up-voice` | piper, dxos-stt | Không có giọng đọc; tin thoại Telegram không được chép lại |
| `make up-workflow` | n8n | Các workflow tuỳ chọn không chạy |
| `make up-chat` | mattermost | Không có thông báo sang Mattermost (chỉ máy x86) |
| `make up-agent` | dxos-agent, dxos-telegram | Agent đề xuất và Telegram không chạy; không ảnh hưởng chức năng khác |

Số RAM đo bằng `docker stats` trên máy phát triển, thay đổi theo tải.

### Chạy không giao diện (`make up-headless`)

Chỉ dựng Tầng 1 (nền tảng), không có `web` và không có giao diện: postgres và `platform-init` (chạy trước và sau migrate, như `platform-up`), keycloak, apisix, hasura, seaweedfs, mosquitto, dxos-ingest, dxos-lifecycle. Cơ sở dữ liệu vẫn nhận các bảng của ứng dụng chè, vì migrate chạy như thường.

Thử bằng ba bước, không cần bảng chè. `ACME` là một mã tenant có tài khoản thiết bị trong `DXOS_MQTT_DEVICES` (dạng `ACME:mật_khẩu`):

```bash
make up-headless
# 1. Đăng ký một tài sản: tenant, loại (plot hoặc batch), mã
docker compose -f docker/docker-compose.yml exec -T postgres psql -U agrimarket -d agrimarket \
  -c "INSERT INTO telemetry.assets VALUES ('ACME', 'plot', 'FIELD-1')"
# 2. Gửi một số đo qua MQTT
docker compose -f docker/docker-compose.yml exec -T mosquitto mosquitto_pub -u ACME -P '<mật_khẩu>' \
  -t htx/ACME/plot/FIELD-1/soil_moisture -m '{"ts":"2026-11-29T08:00:00Z","value":23.4}'
# 3. Xem số đo
docker compose -f docker/docker-compose.yml exec -T postgres psql -U agrimarket -d agrimarket \
  -c "SELECT * FROM telemetry.sensor_readings WHERE htx_code = 'ACME'"
```

Tài sản chưa đăng ký thì số đo vào `telemetry.ingest_rejects`. Nhận số đo tra `telemetry.registered_assets`, không tra bảng chè.

## 🧩 Mini-app

Mini-app là app cài thêm qua `app.yaml` và `./dxos`, không sửa lõi. Bản đang được quảng bá trong v1.24.0:

| App | Phiên bản | Việc làm |
| --- | --- | --- |
| `tea-shop` (Cửa hàng chè) | 0.4.1 | Bán lẻ; lấy hàng từ tồn kho lô qua Core Action API |
| `tea-tour` (Đặt tour đồi chè) | 0.2.1 | Tour và đặt chỗ trên đồi chè |
| `custom-books` (Sổ tự tạo) | 0.3.0 | Sổ ghi chép trưởng HTX tự tạo từ mẫu, không cần lập trình |
| `lychee-orchard` (Vải thiều xuất khẩu) | 0.1.0 | Plugin Go ngành thứ tư: khối vườn, danh mục thuốc, nhật ký phun, khoá thời gian cách ly khi ghi lô thu hoạch (chạy dưới khoá dòng khối vườn) và lô xuất khẩu có hồ sơ chiếu xạ cho Hoa Kỳ và Úc; HTX mẫu `LN` (`make demo-seed-lychee`); bật theo HTX |
| `rice-coop` (Lúa gạo) | 0.1.0 | Plugin Go ngành thứ năm: thửa ruộng (lúa thuần hoặc luân canh lúa–tôm), vụ và lịch sáu mốc thời vụ, nhật ký vật tư, mực nước AWD mỗi thửa một số đo mỗi ngày kèm ảnh ống đo làm bằng chứng không sửa được (kiểm toán `AWD_RECORDED`), lô thu hoạch; HTX mẫu `MX` (`make demo-seed-rice`); bật theo HTX |
| `hello` (Xin chào) | 0.1.0 | App mẫu tối giản để bắt đầu |
| `hello-node` (Xin chào, Node.js) | 0.2.0 | App mẫu bằng Node.js cho người không dùng Python |
| `shrimp-farm` (Nuôi tôm) | 0.7.0 | Plugin Go đầu tiên và ngành thứ hai: tuyến kênh, lịch thả, trại giống và lô giống có giấy kiểm dịch, nhật ký ao, báo bệnh, bán chung, nhật ký cho ăn (cả bằng một câu nhắn Telegram, người duyệt bấm một chạm), lô thu hoạch có trang truy xuất công khai, worker báo oxy thấp; chỉ bật cho HTX tôm (`ST`) |
| `dragon-fruit` (HTX Thanh long) | 0.1.0 | Plugin Go ngành thứ ba: vườn và số trụ, nhiều đợt hoa chồng nhau, chong đèn, thị trường xuất khẩu, mã vùng trồng (PUC) và cơ sở đóng gói (PHC) có chứng nhận qua kho tệp của lõi; bật theo HTX (`BT`) |
| `coop-finance` (Mua chung và cho vay nội bộ) | 0.1.0 | Plugin Go ngang cho mọi HTX: mua chung vật tư có so giá và cho vay nội bộ theo trần vốn |
| `coop-ledger` (Sổ cái và quyết toán HTX) | 0.1.0 | Plugin Go ngang cho mọi HTX: sổ cái tách giao dịch nội bộ và bên ngoài, quyết toán vụ, phân phối thu nhập cuối năm |

Các app `leaf-purchase`, `farm-supply`, `htx-dashboard` và `hub-mobile` đã đóng băng: vẫn nằm trong repo, không được quảng bá, và kho app ẩn chúng khi `DXOS_LABS` tắt. Nghiệp vụ của ba app đầu đã chuyển vào lõi; `hub-mobile` là trang tải app điện thoại, cũng đang đóng băng.

**Bảo mật của app.** Mỗi app đã cài có một khoá riêng, ghi trong tệp env của app. APISIX gắn khoá đó vào header `X-Dxos-App-Gateway` trên mọi route của app. App trả 403 cho mọi yêu cầu không mang đúng khoá, trừ `/healthz` dùng cho kiểm tra sức khoẻ. Thiếu khoá thì app từ chối mọi yêu cầu (fail closed) và ghi lý do một lần vào log.

```bash
./dxos validate miniapps/tea-shop    # chỉ kiểm tra manifest
./dxos install miniapps/tea-shop     # cài; lỗi ở bước nào thì hoàn tác các bước trước
./dxos upgrade miniapps/tea-shop     # nâng cấp app đã cài, giữ việc bật theo HTX
./dxos remove tea-shop               # gỡ, giữ dữ liệu
./dxos remove tea-shop --purge       # gỡ và xoá toàn bộ dữ liệu của app
./dxos list                          # các app đã cài
```

**Viết plugin ngoài repo (từ v1.40.0).** Gói pip `dxos-cli` có lệnh `dxos` riêng cho người viết plugin, không cần Docker hay stack để bắt đầu: `dxos init <id> --template {python,node,go}`, `dxos validate`, `dxos reuse` và `dxos dev` (gateway và đăng nhập giả chỉ để phát triển). Cách cài và danh sách lệnh nằm ở [platform/cli/README.md](./platform/cli/README.md); hướng dẫn năm phút ở [docs/miniapps.md](./docs/miniapps.md) mục 9 và phần SDK ngoài repo ở mục 11. Bash `./dxos` ở gốc repo (cài, nâng cấp, gỡ app) không đổi.

Trưởng HTX bật và tắt app cho HTX của mình tại **Kho ứng dụng** (`/manager/app-store`). Thao tác cài và gỡ cần `./dxos worker` đang chạy. Chi tiết và ràng buộc của từng app: [docs/miniapps.md](./docs/miniapps.md).

Chỉ còn MCP và tạo lô từ thửa chạy sau `DXOS_LABS=1` (ADR 0005). Mặc định tắt. Từ 1.45.0 mini-app factory, agent chiến lược và việc của cán bộ (A12, A11, A8) chạy cho mọi HTX, cùng chế độ tự vận hành (từ 1.34.0, chỉ với việc rủi ro thấp; xem `docs/rules-and-limits.md`).

## 📦 Bản phát hành (Releases)

- Phiên bản theo [Semantic Versioning](https://semver.org/), ghi trong [CHANGELOG.md](./CHANGELOG.md) theo [Keep a Changelog](https://keepachangelog.com/).
- Mỗi bản trên [GitHub Releases](https://github.com/maiychrus25/OpenCoop-DX-OS/releases) có ghi chú, gói `opentea-dx-os-X.Y.Z.tar.gz` (kèm `SHA256SUMS`) và các image GHCR cùng tag `X.Y.Z`:

  | Image | Ghi chú |
  | --- | --- |
  | `ghcr.io/maiychrus25/opentea-dx-os-web` | giao diện và API |
  | `…-api` | `disease-api`, nhận diện bệnh |
  | `…-postgres` | PostgreSQL với PostGIS và pgvector |
  | `…-scanner` | kiểm dịch tệp |
  | `…-migrate` | migration cơ sở dữ liệu |
  | `…-dataops` | đường dữ liệu cảm biến |
  | `…-agent` | `dxos-agent` |
  | `…-telegram` | `dxos-telegram` |
  | `…-zalo` | `dxos-zalo` |
  | `…-outbox` | `dxos-outbox`, giao sự kiện tới n8n và web |

**Dựng demo từ bản phát hành bằng một lệnh** (từ bản clone mã nguồn, chạy image dựng sẵn; điền secret trong `docker/.env.local` trước):

```bash
make demo-up OPENTEA_VERSION=X.Y.Z DEMO_PASSWORD='<mật khẩu demo>'
```

Lệnh này tải và kiểm model, kéo image của bản `X.Y.Z`, dựng stack theo đúng thứ tự bên dưới, seed dữ liệu mẫu nếu database còn trống, chuẩn bị năm tài khoản demo và nạp câu chuyện demo của HTX Tân Cương. Từ v1.29.0 lệnh còn cài `shrimp-farm` cho HTX tôm mẫu ST (`make demo-seed-shrimp`); broker cần một mục `ST:<mật khẩu>` trong `DXOS_MQTT_DEVICES` của `docker/.env.local` (tệp mẫu đã có), nếu thiếu thì bước số đo MQTT bị bỏ qua kèm hướng dẫn (sau khi thêm mục, chạy lại `make demo-up OPENTEA_VERSION=<cùng phiên bản>`; không dùng `make up-sensors` trên bản phát hành vì nó dùng tệp compose phát triển) và `make demo-up` vẫn hoàn tất.

**Triển khai một bản phát hành:**

```bash
tar -xzf opentea-dx-os-X.Y.Z.tar.gz && cd opentea-dx-os-X.Y.Z
cp .env.example .env.local && cp docker/.env.local.example docker/.env.local   # rồi điền secret production
bash download-model.sh                     # model không nằm trong gói: tải từ bản models-2026.11, kiểm SHA-256
export OPENTEA_VERSION=X.Y.Z
COMPOSE="docker compose --env-file docker/.env.local -f docker/docker-compose.yml -f docker/docker-compose.release.yml"
$COMPOSE pull web disease-api postgres migrate dxos-scanner dxos-ingest dxos-lifecycle dxos-outbox dxos-agent dxos-telegram dxos-zalo
$COMPOSE up -d --wait postgres
$COMPOSE run --rm platform-init
$COMPOSE --profile tools run --rm migrate
$COMPOSE run --rm platform-init          # lần hai: gắn trigger kiểm toán vào các bảng vừa migrate
$COMPOSE up -d --no-build
$COMPOSE --profile tools run --rm ollama-init   # kéo mô hình, cần mạng ra ngoài
```

> [!WARNING]
> Trước khi triển khai, đặt `KEYCLOAK_CLIENT_SECRET` (dài, ngẫu nhiên, khác giá trị mẫu: Keycloak từ chối khởi động nếu còn trống hoặc giá trị mẫu) và `AUTH_URL` (URL công khai của web, không có dấu `/` ở cuối: `realm-production.py` ghép `${AUTH_URL}/*` làm redirect URI nên dấu `/` thừa làm callback không khớp) trong `docker/.env.local`. Realm của bản phát hành không có người dùng nào, nên sau lần khởi động đầu hãy tạo `platform_admin` đầu tiên bằng `kcadm` ngay trong container Keycloak (cách này không phụ thuộc tên miền hay reverse proxy, và là cách duy nhất khi dùng `docker-compose.public.yml`: tệp đó đặt `KC_HOSTNAME_ADMIN_URL` về URL công khai, nơi proxy chặn `/admin`, nên đường hầm SSH tới cổng 8080 nhiều khả năng không vào được trang quản trị; chưa chạy thử). Chạy từ thư mục của gói, với `COMPOSE` như khối C bên dưới:

```bash
$COMPOSE exec keycloak sh -c '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 --realm master --user "$KEYCLOAK_ADMIN"'   # hỏi mật khẩu admin Keycloak
$COMPOSE exec keycloak /opt/keycloak/bin/kcadm.sh create users -r agrimarket -s username=<tên đăng nhập> -s enabled=true
$COMPOSE exec keycloak /opt/keycloak/bin/kcadm.sh set-password -r agrimarket --username <tên đăng nhập>   # hỏi mật khẩu mới, không đưa mật khẩu vào dòng lệnh
$COMPOSE exec keycloak /opt/keycloak/bin/kcadm.sh add-roles -r agrimarket --uusername <tên đăng nhập> --rolename platform_admin
```

Các lệnh giống [docs/dev-setup.md](./docs/dev-setup.md#tài-khoản-quản-trị-nền-tảng-và-totp-keycloak) (ở đó ví dụ dùng chỗ giữ `<mật khẩu>`). Lưu ý: các lệnh này chưa được chạy thử trên stack phát hành (không smoke test nào của repo thực hiện chúng), nên hãy đăng nhập thử bằng tài khoản vừa tạo ngay sau đó. Chỉ khi stack không có `docker-compose.public.yml` mới có thể thay bằng trang quản trị Keycloak (`KEYCLOAK_ADMIN`, cổng 8080): realm `agrimarket`, Users, Add user, Credentials, Set password (tắt Temporary), Role mapping, gán vai realm `platform_admin`. Tài khoản đó tạo từng HTX và quản lý đầu tiên của HTX trong khu quản trị nền tảng của web. Đặt `HASURA_GRAPHQL_ADMIN_SECRET` mạnh trong `docker/.env.local`: Hasura từ chối khởi động nếu còn giá trị rỗng hoặc `change_me*`. Đổi `MINIO_ACCESS_KEY` và `MINIO_SECRET_KEY` (SeaweedFS từ chối khởi động nếu còn placeholder; cổng 9000 mở ra ngoài). Đổi `KEYCLOAK_ADMIN_PASSWORD` (cổng 8080 mở ra ngoài). Đặt `DXOS_MQTT_DEVICES` và `DXOS_MQTT_INGEST_PASSWORD`: broker không khởi động khi mật khẩu còn bắt đầu bằng `change_me`.

**Chạy trên máy chủ công khai sau reverse proxy** (nginx, Caddy giữ HTTPS): thêm `-f docker/docker-compose.public.yml` vào `COMPOSE`. Tệp này ghim mọi cổng của stack vào `127.0.0.1` (cổng Docker đi vòng qua tường lửa của máy) và lấy URL công khai của Keycloak từ `KC_PUBLIC_URL`. Trong `docker/.env.local` đặt thêm `AUTH_URL`, `KC_PUBLIC_ISSUER`, `KC_PUBLIC_URL` và `MINIO_PUBLIC_ENDPOINT` theo tên miền của web, Keycloak và S3; proxy chuyển `X-Forwarded-Proto/Host/For` và chặn `/admin` của Keycloak.

> [!IMPORTANT]
> Thứ tự khởi động là bắt buộc: postgres, platform-init, migrate, platform-init lần hai, các dịch vụ còn lại. Hasura chỉ nạp metadata lúc khởi động, nên sau khi nâng cấp hãy `restart hasura apisix`. Production chỉ chạy image dựng sẵn (`--no-build`). Đặt `OPENTEA_VERSION` về bản cũ và chạy lại `up -d --no-build` chỉ lùi được giữa hai bản không chuyển bảng sang schema khác; để lùi từ v1.30.0 (tám bảng lõi sang `core`) hoặc v1.31.0 (hai mươi tám bảng chè sang `app_tea`) làm theo mục "Lùi về bản trước" bên dưới. Migration không tự đảo: sao lưu database trước khi nâng cấp.

Ghi chú nâng cấp từng bản nằm trong mục "Upgrade notes" của CHANGELOG.

### Nâng cấp một cài đặt đang chạy

Có ba loại cài đặt; chọn khối đúng với cách bạn đã dựng stack. Mọi lệnh chạy từ thư mục ghi ở dòng đầu khối. Ghi chú riêng của từng bản (ví dụ v1.30.0: tám bảng lõi chuyển sang schema `core`; v1.31.0: hai mươi tám bảng chè chuyển sang schema `app_tea`; cả hai: web cũ không được chạy khi migrate; v1.32.0: dịch vụ lõi mới `dxos-outbox` và nhập lại workflow `mattermost-push`; v1.33.0: các trang đọc lõi qua Hasura nên Hasura phải chạy, không có migration; v1.34.0: năm cột và một chỉ mục mới của `platform.agent_proposals` do lượt init của `make platform-up` / `make demo-up` thêm, không có bước thủ công; v1.35.0: bảng `telemetry.alert_state` do cùng lượt init thêm, và app `shrimp-farm` đã cài chỉ lên 0.2.0 khi chạy `./dxos upgrade miniapps/shrimp-farm`; v1.36.0: hai cột nullable của `platform.assistant_requests` do lượt init của `09-telegram.sql` thêm, nên lượt init phải chạy trước khi web mới khởi động, và `shrimp-farm` 0.3.0 cũng chỉ lên khi chạy `./dxos upgrade miniapps/shrimp-farm` (cần `./dxos apps actor enable` nếu chưa bật, không thì mọi hành động và kiểm của app trả 503 `POLICY_CHECK_UNAVAILABLE`); v1.37.0: các bảng và cột của Zalo hai chiều do lượt init của `09-telegram.sql` và `10-zalo.sql` thêm, nên lượt init phải chạy trước khi web mới khởi động, rồi `make gateway-sync` và khởi động lại `apisix` để nạp route công khai `zalo-webhook`; nhận tin từ Zalo vẫn đóng cho tới khi có người đọc tài liệu chính thức của Zalo; v1.38.0: giao diện Trung tâm duyệt v2, không migration và không dịch vụ mới; metadata Hasura đổi (vai `accountant` đọc hộ gia đình) nên `restart hasura apisix`, và các app `shrimp-farm` 0.7.0, `coop-finance`, `coop-ledger` chỉ có khi bạn cài hoặc chạy `./dxos upgrade`; v1.39.0: trang Nông hộ dùng chung cho mọi HTX, không migration và không dịch vụ mới, chỉ cần web mới; v1.40.0: gói pip `dxos-cli` cho người viết plugin, không migration, không dịch vụ mới và không đổi metadata Hasura; v1.41.0: plugin `lychee-orchard` và HTX mẫu `LN`, không migration của lõi, không dịch vụ mới; plugin không cài mặc định, chỉ cài khi bạn chạy `./dxos install miniapps/lychee-orchard --htx LN` hoặc `make demo-seed-lychee`; v1.42.0: plugin `rice-coop` và HTX mẫu `MX`, không migration của lõi, không dịch vụ mới; plugin không cài mặc định, chỉ cài khi bạn chạy `./dxos install miniapps/rice-coop --htx MX` hoặc `make demo-seed-rice`; v1.43.0: tư vấn khách hàng bằng AI qua Telegram, các bảng và cột mới (`platform.care_requests`, `platform.workflow_core_runs`, cột mới của `platform.chat_sessions`) do lượt init của `08-agent.sql` thêm, nên `make platform-up` phải chạy trước khi web mới khởi động; tư vấn tắt cho tới khi trưởng HTX bật ở trang cài đặt AI, và `tea-shop` 0.5.0 (danh mục, nút tư vấn, 5 workflow cần n8n: `make up-workflow`) chỉ lên khi chạy `./dxos upgrade miniapps/tea-shop`; v1.43.1: không đổi cơ sở dữ liệu, quản trị nền tảng chọn nhà cung cấp cho "Tư vấn khách hàng (A13)" ở trang AI của từng HTX, mặc định là Ollama; v1.44.0: đặt `DXOS_OUTBOX_SECRET` trong `docker/.env.local` trước `make platform-up && make web-up`, rồi `./dxos upgrade` `dragon-fruit`, `coop-finance`, `coop-ledger` và khai báo lịch vụ trong Sổ cái; v1.46.0: làm mục "Từ 1.45.x lên 1.46.0" bên dưới TRƯỚC khi chạy một khối (đặt `KEYCLOAK_CLIENT_SECRET` và `AUTH_URL`, đổi secret của `nextjs-web`); v1.45.0: thêm bảng `platform.staff_tasks` và cột `platform.chat_sessions.handoff_reason` do lượt init của `08-agent.sql` hoặc `migrate` thêm, nên `make platform-up` phải chạy trước khi web mới khởi động, rồi `./dxos upgrade` năm plugin `dragon-fruit`, `shrimp-farm`, `lychee-orchard`, `rice-coop`, `coop-ledger` nếu đã cài) nằm ở mục "Upgrade notes" của bản đó trong [CHANGELOG.md](./CHANGELOG.md). Sao lưu cơ sở dữ liệu trước khi nâng cấp: migration không tự đảo.

Nhận biết loại cài đặt (chọn sai khối sẽ tạo lại container từ tệp compose khác, ví dụ khối A trên cài đặt B): `docker inspect -f '{{.Config.Image}}' opentea-web`. Kết quả là `docker-web` (image dựng tại máy từ mã nguồn; phần trước `-web` là tên project compose, mặc định `docker`): loại A. Kết quả là `ghcr.io/maiychrus25/opentea-dx-os-web:X.Y.Z` (image dựng sẵn; phần trước `-web` khác nếu bạn đặt `OPENTEA_IMAGE_PREFIX`): loại B nếu stack được dựng từ bản clone mã nguồn (thư mục có `Makefile`), loại C nếu được dựng từ thư mục gói `opentea-dx-os-X.Y.Z` (không có `Makefile`).

**A. Bản clone mã nguồn, image dựng từ mã nguồn** (`make platform-up`, `make web-up`):

```bash
# thư mục gốc của bản clone, đã checkout bản mới (ví dụ git checkout v1.46.0)
make web-stop        # chỉ dừng web; web cũ không được chạy khi migrate
make platform-up     # init, migrate, init; khởi động lại hasura, apisix và n8n nếu chúng đã chạy từ trước
make web-up          # dựng image web từ mã nguồn mới, khởi động web và disease-api
make stop-extras     # chỉ khi bạn giữ các dịch vụ tuỳ chọn ở trạng thái tắt (platform-up đã bật chúng)
```

**B. Bản clone mã nguồn, image dựng sẵn** (`make demo-up OPENTEA_VERSION=...`, dùng `docker/.env.local` và tệp `docker-compose.release.yml`). Từ 1.46.0 khối B chỉ dành cho stack demo: `make demo-up` luôn thêm `docker/docker-compose.demo.yml` (realm demo, bỏ kiểm tra secret) và tạo lại các tài khoản demo TC; một cài đặt thật từ bản clone dùng các lệnh `$COMPOSE` của khối C, bắt đầu từ dòng `export OPENTEA_VERSION=...` (bỏ `tar`, `cd`, `OLD=` và hai lệnh `cp`: bản clone đã có `docker/.env.local` của bạn) và chạy từ thư mục gốc của bản clone:

```bash
# thư mục gốc của bản clone, đã checkout bản mới
make web-stop
make demo-up OPENTEA_VERSION=1.46.0   # kéo image, migrate, tạo lại dịch vụ có image mới, khởi động lại hasura, apisix và n8n đã chạy từ trước; chạy lại cả phần seed demo
make stop-extras                      # chỉ khi bạn giữ các dịch vụ tuỳ chọn ở trạng thái tắt
```

**C. Gói phát hành** (`opentea-dx-os-X.Y.Z.tar.gz`: không có Makefile; mỗi bản giải nén vào thư mục riêng, cùng một project compose `docker` nên volume dùng chung):

```bash
# giải nén gói mới cạnh gói cũ rồi vào thư mục của nó
tar -xzf opentea-dx-os-1.46.0.tar.gz && cd opentea-dx-os-1.46.0
OLD=../opentea-dx-os-1.42.0            # thư mục của bản đang chạy (1.45.x, 1.44.x, 1.43.x, 1.42.x, 1.41.x, 1.40.x, 1.39.x, 1.38.x, 1.37.x, 1.36.x, 1.35.x, 1.34.x, 1.33.x, 1.32.x, 1.31.x, 1.30.x hoặc 1.29.x)
cp "$OLD/docker/.env.local" docker/.env.local   # secret mà compose đọc (--env-file và env_file); giữ nguyên tệp cũ, không bao giờ bắt đầu từ tệp .example khi nâng cấp
cp "$OLD/.env.local" .env.local                 # không tệp compose nào đọc tệp này; chỉ để giữ bản của gói cũ, bỏ qua nếu gói cũ không có
bash download-model.sh                 # model không nằm trong gói
export OPENTEA_VERSION=1.46.0
COMPOSE="docker compose --env-file docker/.env.local -f docker/docker-compose.yml -f docker/docker-compose.release.yml"
$COMPOSE stop web n8n                  # web cũ không được chạy khi migrate
$COMPOSE pull web disease-api postgres migrate dxos-scanner dxos-ingest dxos-lifecycle dxos-outbox dxos-agent dxos-telegram dxos-zalo
$COMPOSE up -d --wait postgres
$COMPOSE run --rm platform-init
$COMPOSE --profile tools run --rm migrate
$COMPOSE run --rm platform-init
$COMPOSE up -d --no-build              # khởi động mọi dịch vụ không có profile, kể cả n8n và các dịch vụ tuỳ chọn
$COMPOSE restart hasura apisix         # Hasura chỉ nạp metadata lúc khởi động; nếu container không bị tạo lại, nó còn giữ metadata cũ
```

Nếu bạn giữ dịch vụ tuỳ chọn ở trạng thái tắt, dừng lại bằng `$COMPOSE stop <tên dịch vụ>` sau bước `up -d`.

### Từ 1.45.x lên 1.46.0 (bảo mật)

Bản 1.46.0 không đổi lược đồ cơ sở dữ liệu; các khối nâng cấp ở trên vẫn dùng nguyên. Có ba việc phải làm với Keycloak, đều ghi chi tiết (kèm giá trị từng cài đặt) trong "Upgrade notes" của `[1.46.0]` ở [CHANGELOG.md](./CHANGELOG.md):

1. **Đặt `KEYCLOAK_CLIENT_SECRET` và `AUTH_URL` trong `docker/.env.local` trước khi kéo bản mới.** Thiếu một trong hai, mọi lệnh `docker compose` có tệp release dừng với thông báo `Set ... in docker/.env.local`. Giá trị mẫu của `KEYCLOAK_CLIENT_SECRET` (dòng 14 của `docker/.env.local.example`) bị từ chối: Keycloak không khởi động (`Refusing to start: set a long random KEYCLOAK_CLIENT_SECRET`). Nếu Keycloak đã từ chối khởi động (container lặp lại vì `restart: always`): đặt tạm một giá trị dài, ngẫu nhiên vào `KEYCLOAK_CLIENT_SECRET`, tạo lại `keycloak`, vào trang quản trị, đổi secret của `nextjs-web` rồi đặt giá trị đó vào `docker/.env.local`. Stack demo thì dùng `make demo-up` (gói phát hành: thêm `-f docker/docker-compose.demo.yml` sau `docker-compose.release.yml` trong `COMPOSE`); lệnh này giữ realm demo và chỉ dành cho stack demo. Realm demo cố định secret của `nextjs-web` trong tệp realm (không phải chỗ giữ chỗ), nên một stack demo dựng mới phải để `KEYCLOAK_CLIENT_SECRET` đúng giá trị mẫu của `docker/.env.local.example`; muốn dùng giá trị khác thì cũng phải đổi secret đó trong trang quản trị Keycloak.
2. **Cài đặt có sẵn giữ realm cũ** (Keycloak chỉ nhập realm ở lần khởi động đầu). Trong trang quản trị Keycloak, realm `agrimarket`: đổi secret của client `nextjs-web` (Clients, `nextjs-web`, Credentials, Regenerate) và đặt cùng giá trị vào `KEYCLOAK_CLIENT_SECRET`, rồi tạo lại `web` (`make web-up` ở khối A, `make demo-up` ở khối B, `$COMPOSE up -d --no-build web` ở khối C); trước khi xoá người dùng demo hãy tạo `platform_admin` thật (xem phần Bản phát hành), nếu không không ai vào được khu quản trị nền tảng; xoá hoặc vô hiệu hoá các người dùng demo ở stack không phải demo; bật chống dò mật khẩu, chính sách mật khẩu và ghi sự kiện đăng nhập.
3. **Chạy `platform-init`** như các khối trên (đã có trong cả ba khối): lần chạy đầu thay hàm `audit.capture_row()`, từ đó sự kiện kiểm toán mới của `households` không còn lưu số điện thoại, địa chỉ và tài khoản ngân hàng. Các dòng đã ghi trước đó giữ nguyên (sổ kiểm toán chỉ ghi thêm, có chuỗi băm).

Ngoài ra: tài khoản nông dân đang có mã PIN dễ đoán vẫn đăng nhập được, quy tắc chỉ áp cho đăng ký và lời mời mới; lô chưa xuất QR trả trang "không tìm thấy" ở `/q/<mã lô>` cho tới khi được xuất QR; mô hình AI ngoài không có giá trong `PRICES_PER_MTOK` chỉ chạy cho HTX không đặt ngân sách tháng, HTX có ngân sách thì agent dùng mô hình nội bộ (thêm dòng giá, hoặc để trống ô ngân sách ở trang AI của HTX trong khu quản trị nền tảng).

### Lùi về bản trước

Từ 1.46.0 về 1.45.x chỉ đổi image hoặc mã nguồn, không đổi cơ sở dữ liệu; đặt `PREV=1.45.0` ở khối dưới. Phần đã làm tay trong Keycloak vẫn còn: realm giữ secret mới của `nextjs-web`, nên bản 1.45.x phải đọc cùng giá trị đó. Ở khối C, chép `KEYCLOAK_CLIENT_SECRET` mới vào `docker/.env.local` của thư mục 1.45.x trước khi lùi (khối C dùng tệp đó và README bảo giữ nguyên nó): web 1.45.x còn giá trị cũ thì không đăng nhập được ai; các cài đặt chống dò mật khẩu, chính sách mật khẩu và ghi sự kiện cũng ở lại, 1.45.x không phụ thuộc vào chúng. Hàm kiểm toán: khối A và B chạy `platform-init` của 1.45.x nên đặt lại hàm `audit.capture_row()` cũ, từ đó sự kiện kiểm toán mới của `households` lại lưu số điện thoại, địa chỉ và tài khoản ngân hàng; khối C giữ hàm đã che dữ liệu, và 1.45.x chạy bình thường với nó; các dòng kiểm toán đã che không khôi phục được. Bản 1.45.x khởi động Keycloak bằng `start-dev` với realm demo, và cơ sở dữ liệu có sẵn bỏ qua tệp nhập đó. Lô chưa xuất QR hiện lại ở `/q/<mã lô>` khi về 1.45.x.

Từ 1.45.0 về 1.44.x không cần script: 1.45.0 chỉ thêm bảng `platform.staff_tasks` (cùng trigger và hai chỉ mục của nó) và cột `platform.chat_sessions.handoff_reason` mà 1.44.x bỏ qua, không thêm dịch vụ, không đổi metadata Hasura; chúng nằm yên và không ai đọc. Hệ quả: 1.44.x không có trang "Việc của tôi", nên các việc đã giao trong bảng mới không hiện ở đó. Trước khi lùi, hãy duyệt hoặc từ chối mọi đề xuất `staff.task.create` đang mở, vì schema của 1.44.x từ chối payload của 1.45.0. Khi nâng cấp: việc khiếu nại đã bấm "Xong" mà phiên chat vẫn `handed_off` sẽ được đề xuất lại sau 24 giờ (tối đa 7 ngày), đóng phiên chat để dừng; đề xuất mà web cũ (chạy với `DXOS_LABS=1`) gửi cho app nhân viên giữa `migrate` và lúc web mới khởi động không có dòng việc, nên hãy quyết lại các đề xuất đó sau khi nâng cấp hoặc chạy lại lệnh. Nếu bạn đã nâng năm plugin `dragon-fruit` (0.3.0), `shrimp-farm` (0.8.0), `lychee-orchard` (0.2.0), `rice-coop` (0.2.0), `coop-ledger` (0.3.0), không có đường lùi: chúng đòi `requires.core >=1.45.0` nên lõi 1.44.x từ chối chúng; giữ lõi ở 1.45.0 hoặc gỡ chúng trước bằng `./dxos remove <app>` từ bản clone 1.45.0 (thêm `--purge` nếu chấp nhận mất dữ liệu của app). Nếu bạn không muốn bảng và cột mới, `DROP TABLE platform.staff_tasks; ALTER TABLE platform.chat_sessions DROP COLUMN handoff_reason;` an toàn sau khi đã lùi lõi. Từ 1.44.0 về 1.43.x không cần SQL cho lõi, nhưng không lùi ba app `dragon-fruit`, `coop-finance`, `coop-ledger` về 0.1.x khi đã có dữ liệu mới (migration không tự đảo). Từ 1.43.1 về 1.43.0 chỉ đổi image hoặc mã nguồn, không đổi cơ sở dữ liệu. Từ 1.43.0 về 1.42.x không cần script: 1.43.0 chỉ thêm bảng và cột mà 1.42.x bỏ qua (`platform.care_requests`, `platform.workflow_core_runs`, các cột `assigned_to`, `handed_off_at`, `summary_parts`, `last_customer_at`, `idle_notified_at`, `care_opt_out` và `entered_at` của `platform.chat_sessions`) và chỉ mục của chúng, không thêm dịch vụ, không đổi metadata Hasura; chúng nằm yên và không ai đọc. Việc duy nhất: nếu bạn đã nâng `tea-shop` lên 0.5.0, đưa nó về 0.4.1 để gỡ 5 workflow chăm sóc (chúng gọi `/workflow-core/...` mà lõi 1.42.x không có), bằng cách chạy `./dxos upgrade miniapps/tea-shop` từ bản clone hoặc gói 1.42.0 (loại A và B; migration của 0.5.0 không tự đảo, bảng của app nằm yên); sau đó đặt `PREV=1.42.0` ở khối dưới (lùi xa hơn thì chạy cùng lệnh từ bản clone hoặc gói của bản đích, trước khi đặt `PREV`). Từ 1.42.0 về 1.41.0 không cần script: 1.42.0 không đổi cơ sở dữ liệu của lõi, không thêm dịch vụ, không đổi metadata Hasura và không đổi tệp init; chỉ thêm plugin `rice-coop` (không cài mặc định) và dữ liệu demo `MX`. Nếu bạn đã cài plugin, gỡ nó trước khi lùi, từ bản clone 1.42.0 (loại A và B): `./dxos remove rice-coop --purge` xoá app, route và schema `app_rice_coop`, còn lịch sử kiểm toán và `core.outbox` giữ nguyên; bỏ `--purge` nếu muốn giữ dữ liệu của app. Hàng của HTX `MX`, ba hộ và ba tài khoản Keycloak `manager_mx`, `officer_mx`, `farmer_mx` nằm yên và vô hại với 1.41.x. Đặt `PREV=1.41.0` ở khối dưới. Từ 1.41.0 về 1.40.0 không cần script: 1.41.0 không đổi cơ sở dữ liệu của lõi, không thêm dịch vụ, không đổi metadata Hasura và không đổi tệp init; chỉ thêm plugin `lychee-orchard` (không cài mặc định) và dữ liệu demo `LN`. Nếu bạn đã cài plugin, gỡ nó trước khi lùi, từ bản clone 1.41.0 (loại A và B): `./dxos remove lychee-orchard --purge` xoá app, route và schema `app_lychee_orchard`, còn lịch sử kiểm toán và `core.outbox` giữ nguyên; bỏ `--purge` nếu muốn giữ dữ liệu của app. Hàng của HTX `LN`, ba hộ và ba tài khoản Keycloak `manager_ln`, `officer_ln`, `farmer_ln` nằm yên và vô hại với 1.40.x. Đặt `PREV=1.40.0` ở khối dưới. Từ 1.40.0 về 1.39.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): 1.40.0 không đổi cơ sở dữ liệu, không thêm dịch vụ và không đổi metadata Hasura; gói pip `dxos-cli` nằm ngoài mọi image nên không có gì để hoàn tác trên stack (người viết plugin đã cài nó thì gỡ hoặc giữ tuỳ ý, bash `./dxos` không đổi). Đặt `PREV=1.39.0` ở khối dưới. Từ 1.39.0 về 1.38.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): 1.39.0 không đổi cơ sở dữ liệu, không thêm dịch vụ và không đổi metadata Hasura; chỉ có mã web (trang Nông hộ của mọi HTX, vai `manager` tạo hộ, `accountant` không còn sửa hộ). Đặt `PREV=1.38.0` ở khối dưới. Từ 1.38.0 về 1.37.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): 1.38.0 không thêm bảng hay cột của lõi; chỉ có metadata Hasura (quyền đọc của `accountant`, web 1.37.x và Hasura cũ bỏ qua), một route mới của lõi cho app (`PUT /files/content`) mà bản cũ không có, và giao diện. Nếu bạn đã cài `shrimp-farm` 0.7.0, nó vẫn chạy trên 1.37.x (bảng của nó nằm yên, migration của app không tự đảo) nhưng tải tệp chứng nhận lên sẽ trả 404 cho tới khi web quay lại 1.38.0; `coop-finance` và `coop-ledger` trả 502 ở các trang đọc hộ gia đình khi Hasura quay về metadata cũ. Đặt `PREV=1.37.0` ở khối dưới. Từ 1.37.0 về 1.36.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): các bảng mới (`zalo_links`, `zalo_link_codes`, `zalo_inbound`, `zalo_conversations`, `zalo_cs_outbox`) và các cột mới (`zalo_credentials.app_id`, `webhook_secret_enc`, `assistant_requests.channel`, `zalo_user_id`) bị web 1.36.x bỏ qua; webhook `/api/public/zalo/webhook` trả 404 trên bản cũ nên Zalo tự bỏ sự kiện; relay `dxos-zalo` cũ chỉ gửi ZNS và không thuê hàng đợi trả lời. Chỉ một việc phải làm nếu bạn đã bật nhận tin từ Zalo: sau khi dừng web (`make web-stop`, hoặc `$COMPOSE stop web` ở loại C; khối bên dưới dừng nó ở dòng đầu, chạy việc này ngay sau dòng đó, khi postgres còn chạy) xoá các yêu cầu trợ lý của kênh Zalo còn tồn, bằng `docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -c "DELETE FROM platform.assistant_requests WHERE channel = '\''zalo'\''"'`, vì web 1.36.x không biết kênh này và sẽ lỗi khi hết hạn một yêu cầu không có `chat_id`. Chạy trước khi dừng web thì một yêu cầu tạo sau đó vẫn còn. Đặt `PREV=1.36.0` ở khối dưới. Từ 1.36.0 về 1.35.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): hai cột nullable mới của `platform.assistant_requests` (`message_id`, `photo_key`) và điều kiện `role` rộng hơn không làm web 1.35.x hỏng (nó không đọc chúng), và ảnh nằm yên dưới `intake/` trong `agrimarket-private`. Một việc phải làm trước khi lùi, vì `shrimp-farm` 0.3.0 cần người gửi: web 1.35.x không gửi bốn header `Requested-By-*`, nên một đề xuất `record_feeding` đang mở được duyệt trên bản cũ sẽ bị app từ chối (400 "Thiếu người ghi nhật ký.") và thành `failed`, không có dòng nhật ký nào không rõ người ghi. Để tránh đề xuất hỏng, trước khi lùi hãy quyết (duyệt hoặc từ chối) các đề xuất `record_feeding` đang mở rồi đưa `shrimp-farm` về 0.2.0 (chỉ làm được trên loại A và B, vì loại C không có `./dxos`): `git checkout v1.35.0`, chạy `./dxos upgrade miniapps/shrimp-farm` (web vẫn là 1.36.0 lúc này; 0.2.0 cần lõi từ 1.35.0 nên lệnh được chấp nhận), rồi chạy khối lùi bên dưới với `PREV=1.35.0` (khối A và B tự `git checkout v$PREV` lần nữa, không hại gì). Đặt `PREV=1.35.0` ở khối dưới. Từ 1.35.0 về 1.34.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): bảng `telemetry.alert_state` mới không ai đọc khi lùi (cứ để nguyên, `13-registered-assets.sql` của 1.34.0 không đụng tới nó), bộ nhận MQTT cũ không phát sự kiện ngưỡng nên `shrimp-farm` 0.2.0 (nếu đã nâng) vẫn chạy bằng lịch 30 phút như trước, và agent cũ gọi worker của nó theo lịch (worker vẫn khai `every_minutes`); đặt `PREV=1.34.0` ở khối dưới, và không đặt `DXOS_LABS` sau khi lùi. Từ 1.34.0 về 1.33.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): các cột mới của `platform.agent_proposals` đều nullable và web 1.33.x chỉ đọc, ghi các cột nó biết nên bỏ qua chúng; đặt `PREV=1.33.0` ở khối dưới, và không đặt `DXOS_LABS` sau khi lùi. Từ 1.33.0 về 1.32.0 không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy): 1.33.0 không thêm migration, chỉ đổi metadata Hasura, nên đặt `PREV=1.32.0` ở khối dưới (khối bỏ qua SQL lùi, khởi động bản cũ và khởi động lại Hasura để nạp metadata của nó). Từ 1.33.0 về 1.31.0 (hoặc từ 1.32.0) không cần script (gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài, từ bản clone đang chạy) (đặt `PREV=1.31.0`; khối gỡ `opentea-outbox` vì bản cũ không có nó): các bảng `core.outbox*` và ràng buộc `source` của `platform.system_alerts` mà 1.32.0 thêm không làm 1.31.x hỏng; chỉ cần dừng `opentea-outbox` (`docker rm -f opentea-outbox`) rồi khởi động bản cũ. Script lùi chỉ có ở hai bản (v1.31.0: `scripts/schema-move-rollback-tea.sql`; v1.30.0: `scripts/schema-move-rollback-core.sql`; cả hai có trong gói phát hành). Từ 1.31.0 về 1.30.x chạy script chè; về 1.29.x chạy script chè rồi script lõi (cả hai đều gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài; script lõi từ chối khi schema `app_tea` còn bảng; chỉ nó mới đặt lại `search_path`). Thứ tự luôn là: dừng những gì ghi vào cơ sở dữ liệu, chạy SQL lùi, rồi khởi động bản trước từ thư mục của chính nó và khởi động lại Hasura (Hasura đọc metadata từ thư mục nó được khởi động và chỉ lúc khởi động; metadata 1.31.0 ghi `schema: app_tea` và metadata 1.30.0 ghi `schema: core` sẽ không khớp với bảng đã về `public`). Mỗi khối dưới đây chạy các script đó qua `docker exec` vào container postgres, sau khi đã dừng web và n8n, nên không cần `psql` trên máy chủ. Chọn khối theo loại cài đặt (cách nhận biết ở mục trên).

Mỗi khối dưới đây đặt `PREV` ở dòng đầu rồi suy mọi lệnh sau từ nó, và chạy trong một subshell `( set -e; ... )`: lệnh nào lỗi thì các lệnh sau không chạy và terminal của bạn không bị đóng. `PREV` là 1.42.0 để lùi về 1.42.x (không script, đưa `tea-shop` về 0.4.1 trước nếu đã nâng lên 0.5.0), 1.41.0 để lùi về 1.41.x (không script, gỡ `rice-coop` trước nếu đã cài), 1.40.0 để lùi về 1.40.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.39.0 để lùi về 1.39.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.38.0 để lùi về 1.38.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.37.0 để lùi về 1.37.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.36.0 để lùi về 1.36.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.35.0 để lùi về 1.35.x (không script, gỡ `shrimp-farm` 0.3.0, `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.34.0 để lùi về 1.34.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.33.0 để lùi về 1.33.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.32.0 để lùi về 1.32.x (không script, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), 1.31.0 để lùi về 1.31.x (không script, gỡ `opentea-outbox`, `rice-coop` và `lychee-orchard`), 1.30.0 để lùi về 1.30.x (chỉ script chè, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài), hoặc một bản 1.29.x (script chè rồi script lõi, gỡ `rice-coop` và `lychee-orchard` trước nếu đã cài; khối tự quyết từ `PREV`).

**A. Bản clone mã nguồn, image dựng từ mã nguồn:**

```bash
# thư mục gốc của bản clone (bản 1.46.0)
PREV=1.30.0   # hoặc 1.42.0, 1.41.0, 1.40.0, 1.39.0, 1.38.0, 1.37.0, 1.36.0, 1.35.0, 1.34.0, 1.33.0, 1.32.0, 1.31.0, 1.29.0: bản muốn quay về (đúng số phiên bản, không phải mẫu 1.29.x)
(
set -e
git rev-parse -q --verify "refs/tags/v$PREV" >/dev/null || { echo "Không có tag v$PREV: đặt PREV đúng phiên bản, ví dụ 1.29.0" >&2; false; }
make web-stop
make stop-extras          # dừng cả n8n; web-stop chỉ dừng web
case "$PREV" in
  1.29.*|1.30.*) docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-tea.sql ;;   # 1.42.x, 1.41.x, 1.40.x, 1.39.x, 1.38.x, 1.37.x, 1.36.x, 1.35.x, 1.34.x, 1.33.x, 1.32.x và 1.31.x giữ nguyên bố cục schema: không SQL
esac
case "$PREV" in
  1.29.*) docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-core.sql ;;   # chỉ khi lùi về 1.29.x, và luôn sau script chè
esac
case "$PREV" in 1.29.*|1.30.*|1.31.*) docker rm -f opentea-outbox ;; esac   # bản cũ hơn 1.32.0 không có dxos-outbox, và `up -d` không gỡ container mồ côi
git checkout "v$PREV"
make platform-up
make web-up
)
# stop-extras cũng dừng piper, dxos-stt và mattermost; hai target trên không bật lại chúng: dùng make up-voice / make up-chat nếu bạn cần
```

**B. Bản clone mã nguồn, image dựng sẵn:**

```bash
# thư mục gốc của bản clone (bản 1.46.0)
PREV=1.30.0   # hoặc 1.42.0, 1.41.0, 1.40.0, 1.39.0, 1.38.0, 1.37.0, 1.36.0, 1.35.0, 1.34.0, 1.33.0, 1.32.0, 1.31.0, 1.29.0: bản muốn quay về (đúng số phiên bản, không phải mẫu 1.29.x)
(
set -e
git rev-parse -q --verify "refs/tags/v$PREV" >/dev/null || { echo "Không có tag v$PREV: đặt PREV đúng phiên bản, ví dụ 1.29.0" >&2; false; }
make web-stop
make stop-extras
case "$PREV" in
  1.29.*|1.30.*) docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-tea.sql ;;   # 1.42.x, 1.41.x, 1.40.x, 1.39.x, 1.38.x, 1.37.x, 1.36.x, 1.35.x, 1.34.x, 1.33.x, 1.32.x và 1.31.x giữ nguyên bố cục schema: không SQL
esac
case "$PREV" in
  1.29.*) docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-core.sql ;;   # chỉ khi lùi về 1.29.x, và luôn sau script chè
esac
case "$PREV" in 1.29.*|1.30.*|1.31.*) docker rm -f opentea-outbox ;; esac   # bản cũ hơn 1.32.0 không có dxos-outbox, và `up -d` không gỡ container mồ côi
git checkout "v$PREV"
make demo-up OPENTEA_VERSION="$PREV"   # không dùng make platform-up / make web-up ở đây: chúng tạo lại postgres và các dịch vụ từ tệp compose dev, không có tệp release và không có --env-file
docker restart opentea-hasura opentea-apisix   # demo-up của 1.29.0 không khởi động lại Hasura (container không bị tạo lại), nên nó còn giữ metadata mới với bảng ở schema khác; với 1.30.0 dòng này vô hại
)
```

**C. Gói phát hành:** gói của bản `PREV` phải đã được giải nén cạnh gói hiện tại (`../opentea-dx-os-$PREV`, giữ nguyên `docker/.env.local` của nó). Một cài đặt đi thẳng từ 1.29.x lên 1.43.0 không có thư mục của các bản giữa (1.30.0 đến 1.42.0), nên chỉ lùi được về 1.29.x (đặt `PREV` là bản 1.29.x đó); khối dừng ngay, trước khi dừng dịch vụ nào, nếu thiếu thư mục.

```bash
# thư mục của gói 1.46.0
PREV=1.30.0   # hoặc 1.42.0, 1.41.0, 1.40.0, 1.39.0, 1.38.0, 1.37.0, 1.36.0, 1.35.0, 1.34.0, 1.33.0, 1.32.0, 1.31.0, 1.29.0: bản muốn quay về (đúng số phiên bản, không phải mẫu 1.29.x)
(
set -e
[ -d "../opentea-dx-os-$PREV" ] || { echo "Không thấy ../opentea-dx-os-$PREV: giải nén gói $PREV cạnh gói này trước" >&2; false; }
export OPENTEA_VERSION=1.46.0          # tệp release bắt buộc biến này, kể cả khi chỉ dừng dịch vụ
COMPOSE="docker compose --env-file docker/.env.local -f docker/docker-compose.yml -f docker/docker-compose.release.yml"
$COMPOSE stop web n8n
case "$PREV" in
  1.29.*|1.30.*) docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-tea.sql ;;   # 1.42.x, 1.41.x, 1.40.x, 1.39.x, 1.38.x, 1.37.x, 1.36.x, 1.35.x, 1.34.x, 1.33.x, 1.32.x và 1.31.x giữ nguyên bố cục schema: không SQL
esac
case "$PREV" in
  1.29.*) docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-core.sql ;;   # chỉ khi lùi về 1.29.x, và luôn sau script chè
esac
case "$PREV" in 1.29.*|1.30.*|1.31.*) docker rm -f opentea-outbox ;; esac   # bản cũ hơn 1.32.0 không có dxos-outbox, và `up -d` không gỡ container mồ côi
cd "../opentea-dx-os-$PREV"
export OPENTEA_VERSION="$PREV"
COMPOSE="docker compose --env-file docker/.env.local -f docker/docker-compose.yml -f docker/docker-compose.release.yml"
$COMPOSE up -d --no-build              # cũng bật lại n8n và các dịch vụ tuỳ chọn; dừng lại nếu bạn giữ chúng tắt
$COMPOSE restart hasura apisix         # nạp metadata của bản cũ
)
```

Lùi về 1.42.x, 1.41.x, 1.40.x, 1.39.x, 1.38.x, 1.37.x, 1.36.x, 1.35.x, 1.34.x, 1.33.x hoặc 1.32.x trên loại A hoặc B: `make stop-extras` đã bỏ đăng ký n8n (`n8n-notifications`) và `make platform-up` / `make demo-up` của 1.32.0 trở lên không đăng ký lại, nên Mattermost chỉ đẩy theo lịch 15 phút; chạy `make up-workflow` (sau khi nó kiểm n8n) để n8n nhận lại `core.notification.created`. Một lùi xuống dưới 1.32.0 (1.31.x, 1.30.x, 1.29.x) còn để n8n giữ bản `mattermost-push` của 1.32.0 (webhook và lịch 15 phút); muốn đẩy mỗi phút như cũ, nhập lại `workflows/mattermost-push.json` của bản cũ. Loại C (gói phát hành, không có `make` và `./dxos`) chưa từng có đăng ký nào, và `make up-workflow` không có ở đó: sau khi đã nhập `mattermost-push` mới, bật nó bằng CLI của n8n và khởi động lại n8n, chạy từ thư mục gói (cùng tên, mẫu và đích với `make up-workflow`; `dxos-cli` không có image phát hành nên compose dựng nó từ `platform/cli` của gói):

```bash
# thư mục của gói đang chạy (ví dụ opentea-dx-os-1.46.0)
export OPENTEA_VERSION=1.46.0          # số phiên bản của gói này; tệp release bắt buộc biến này
COMPOSE="docker compose --env-file docker/.env.local -f docker/docker-compose.yml -f docker/docker-compose.release.yml"
$COMPOSE --profile tools build --quiet dxos-cli && $COMPOSE --profile tools run --rm -T dxos-cli events subscribe n8n-notifications core.notification.created http://n8n:5678/webhook/outbox-notification
```

Điều cần xác nhận trước (đây là phép kiểm của `make up-workflow`): `docker exec opentea-n8n n8n list:workflow --active=true --onlyId` có `mattermost-push-wf` và `docker exec opentea-n8n n8n export:workflow --id=mattermost-push-wf` có chuỗi `outbox-notification`; chưa thì webhook trả 404 và sự kiện bị bỏ qua sau vài lần thử.

## 🧪 Kiểm thử và chất lượng

```bash
cd apps/web
npm run check        # schema → ESLint → TypeScript → contract test → build
npm test             # unit test (Jest)
npm run test:e2e     # end-to-end (Playwright)

make platform-smoke  # kiểm tra nền tảng trên stack đang chạy
make apps-smoke      # kiểm tra mini-app đã cài (sau npm run seed)
```

Mọi Pull Request vào `main` đi qua **CI Quality Gate** trên GitHub Actions: lint, type-check, unit test, smoke trình duyệt, production build và smoke Docker Compose. Chiến lược chi tiết: [docs/testing-strategy.md](./docs/testing-strategy.md).

## 📂 Cấu trúc thư mục

```text
OpenCoop-DX-OS/
├── apps/
│   ├── web/                # Next.js 14: giao diện, API, schema Prisma và migration
│   ├── disease-api/        # FastAPI: nhận diện bệnh hại cây trồng
│   ├── staff-desktop/      # C# WPF: nhân sự và chấm công cho chủ HTX
│   └── staff-mobile/       # Kotlin Compose: ứng dụng nhận việc cho nhân viên (Android)
├── miniapps/               # Mini-app cắm thêm qua app.yaml và ./dxos
├── platform/               # Dịch vụ nền: gateway, agent, telegram, zalo, scanner, dataops, cli
├── ai-models/              # Mô hình AI và registry của mô hình chè
├── database/               # Dữ liệu và script PostgreSQL
├── docker/                 # Docker Compose, realm Keycloak, cấu hình hạ tầng
├── docs/                   # Tài liệu nghiệp vụ, kiến trúc và kiểm thử
├── workflows/              # Workflow n8n tuỳ chọn
├── site/                   # Trang giới thiệu (tiếng Việt và tiếng Anh)
├── scripts/                # Kiểm tra cấu trúc, smoke test, build trang
└── .github/workflows/      # CI Quality Gate, Pages và Release
```

## 📚 Tài liệu

- 📋 **[Hướng dẫn chấm thi & Đối chiếu PoF (OLP 2026)](./docs/judging-guide.md)** — đối chiếu 6 tiêu chí PoF (50đ), 4 lệnh kiểm chứng 4 nguyên lý DX-OS và ma trận giấy phép OSI vs tùy chọn.
- 🎬 **[Kịch bản Demo 12 phút & Bộ Q&A](./docs/demo-and-qa.md)** — kịch bản 1 mạch xuyên suốt, phân công 3 thành viên và trả lời thẳng các câu hỏi phản biện.
- 🇬🇧 **[English Overview](./README.en.md)** — tóm tắt kiến trúc 3 tầng, giấy phép và lệnh chạy kiểm chứng bằng tiếng Anh.
- 🗂️ **[Mục lục tài liệu](./docs/README.md)** — bản đồ tài liệu theo vai trò.
- 🚀 **[Lộ trình sản phẩm v2.0 (OpenCoop DX-OS)](./docs/product-roadmap-v2.md)** & **[ADR 0006](./docs/adr/0006-opencoop-multi-coop-agentic-dxos.md)** — định hướng đa HTX, plugin ngành & Xưởng AI Agentic.
- 📖 **[Project context](./docs/project-context.md)** — công nghệ, thuật ngữ và các bất biến cốt lõi.
- 🧭 **[Lộ trình sản phẩm v1.x](./docs/product-roadmap.md)** — giai đoạn GĐ0–GĐ4 gói tham chiếu OpenTea.
- 🏛️ **[Rules and limits](./docs/rules-and-limits.md)** — ràng buộc nghiệp vụ và giới hạn đã biết.
- 🔌 **[API contract](./docs/api-contract.md)** — endpoint của web app và gateway.
- 🗄️ **[Database schema](./docs/database-schema.md)** — cấu trúc PostgreSQL, đối chiếu với `schema.prisma`.
- 🧩 **[Mini-app](./docs/miniapps.md)** — cách viết, cài và gỡ app.
- 🧪 **[Testing strategy](./docs/testing-strategy.md)** — công cụ và chiến lược kiểm thử.
- 🛠️ **[Dev setup](./docs/dev-setup.md)** — môi trường phát triển và demo sân khấu 10 phút.
- 📝 **[Deviation register](./docs/deviation-register.md)** — các sai lệch kỹ thuật đã ghi nhận.
- 🤝 **[Lớp AI vận hành có người duyệt](./docs/specs/2026-11-23-agentic-layer-design.md)** — agent đề xuất, người duyệt, bằng chứng SHA-256.
- 🎨 **[DESIGN.md](./DESIGN.md)** — hệ thiết kế giao diện.

## 🐛 Báo lỗi và đóng góp

- **Báo lỗi và đề xuất:** tạo issue tại [GitHub Issues](https://github.com/maiychrus25/OpenCoop-DX-OS/issues).
- **Đóng góp:** đọc [CONTRIBUTING.md](./CONTRIBUTING.md) và [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) trước khi gửi Pull Request.
- **Lỗ hổng bảo mật:** không mở issue công khai; xem [SECURITY.md](./SECURITY.md).
- **Commit:** [Conventional Commits](https://www.conventionalcommits.org/) bằng tiếng Anh, ví dụ `feat(journal): add withdrawal-day validation`.

## 📜 Giấy phép và thành phần OSI

- Mã nguồn của dự án theo giấy phép **[MIT](./LICENSE)**.
- Repo đạt chuẩn [REUSE 3.3](https://reuse.software/): mọi tệp có thông tin bản quyền và giấy phép (header SPDX, hoặc `REUSE.toml` cho tệp không ghi được header), văn bản giấy phép nằm trong `LICENSES/`. CI chạy `reuse lint` và quét bí mật bằng gitleaks trên toàn bộ lịch sử.
- Các thành phần lõi đều có giấy phép OSI (MIT, Apache-2.0, PostgreSQL License, BSD, GPL): PostgreSQL với PostGIS và pgvector, Keycloak, APISIX, Hasura, SeaweedFS, Ollama với `qwen2.5:0.5b`, Piper, whisper.cpp, và các dịch vụ `dxos-agent`, `dxos-telegram`, `dxos-zalo`.
- **Không phải OSI và không bắt buộc:** n8n (Sustainable Use License). Groq, OpenAI và Anthropic là tích hợp HTTP tuỳ chọn, cần khoá API riêng.
- Giấy phép từng gói, kèm phiên bản: [DEPENDENCIES.md](./DEPENDENCIES.md).

---

<div align="center">
  <p>Phát triển bởi <strong>OpenCoop Developers</strong></p>
</div>
