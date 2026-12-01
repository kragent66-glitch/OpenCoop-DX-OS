<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Kịch bản Demo 12 phút, Phân công Thành viên & Q&A Giám khảo OLP PMNM 2026

> **Nguyên tắc sân khấu:** Trình diễn **đúng 1 mạch xuyên suốt** cho Ban Giám khảo thấy rõ: **Lõi thuần (không dính chè) → Cắm ngành dọc viết bằng Go `FROM scratch` không sửa Lõi → Xưởng AI Autopilot + duyệt lô → Truy xuất QR công khai `/q/...`**. Bốn ngành còn lại giữ làm bằng chứng chiều sâu và chỉ mở khi Giám khảo hỏi thêm.

---

## 1. Chuẩn bị trước giờ trình bày (1 lệnh dựng sạch)

```bash
# Trên máy demo với release v1.42.0 (hoặc make platform-up && make web-up ở môi trường dev)
make demo-up OPENTEA_VERSION=1.42.0
```

| HTX mẫu | Ngành | Tài khoản demo (`Test1234!`) | Vai trò trình diễn chính |
|---|---|---|---|
| **ST** (`HTX Nuôi Tôm Sóc Trăng`) | **Lõi thuần** + `shrimp-farm` (Go) | `manager_st`, `officer_st`, `farmer_st` | Mở màn **Lõi thuần không chè** + IoT ao tôm MQTT |
| **MX** (`HTX Lúa Tôm Mỹ Xuyên`) | `rice-coop` (Go `FROM scratch`) | `manager_mx`, `officer_mx`, `farmer_mx` | Chứng minh cắm ngành mới không sửa Lõi + chặn trùng `409` / lệch HTX `403` |
| **LN** (`HTX Vải thiều Lục Ngạn`) | `lychee-orchard` (Go `FROM scratch`) | `manager_ln`, `officer_ln`, `farmer_ln` | Dự phòng hỏi sâu: khóa cách ly PHI & chiếu xạ lô US |
| **TC** (`HTX Chè Tân Cương`) | `tea-core` + `coop-finance` + AI `A13` | `manager_tc`, `accountant_tc`, `officer_tc`, `farmer_tc` | Dự phòng hỏi sâu: AI đối soát, quyết toán VietQR, `/q/TC-CHE-A3-001` |

**Kiểm tra 30 giây trước khi bấm giờ:**
1. Mở sẵn 4 tab: `/login`, `/manager/dashboard` (đăng nhập `manager_st` hoặc `manager_mx`), `/manager/ai` (`manager_tc`), và `/q/TC-CHE-A3-001` (ẩn danh).
2. Chạy trước `docker compose -f docker/docker-compose.yml exec dxos-agent python -m dxos_agent --once cross-check --htx TC` để đề xuất AI `A13` đã sẵn sàng trong `/manager/ai`.

---

## 2. Kịch bản Demo 12 phút (1 mạch xuyên suốt)

### Phút 00:00 – 03:00 · Lõi thuần đa đơn vị (`maiychrus25`)
1. Mở trang chủ `/` và đăng nhập bằng **`manager_st`** (`HTX Nuôi Tôm Sóc Trăng` — không bật `tea-core`).
2. **Điểm chốt cho Giám khảo:** Thanh bên và Tổng quan hoàn toàn không có nghiệp vụ chè (`<CoreDashboard>` + thẻ ứng dụng). Mở **`custom-books` (Sổ tự tạo)** hoặc **`coop-finance`**, mở **Kho ứng dụng** (`/manager/app-store`) để thấy kiến trúc cài/gỡ mini-app theo từng `htx_code`.
3. Chốt ý **kiểm toán & bảo mật**: dữ liệu đi qua APISIX + Hasura RLS cô lập `htx_code` và ghi chuỗi băm SHA-256 vào `audit.events`.

### Phút 03:00 – 06:00 · Cắm ngành dọc Go `FROM scratch` không sửa Lõi (`Vudinhdat02`)
1. Chuyển sang **`rice-coop`** (`manager_mx` — HTX Lúa Tôm Mỹ Xuyên) hoặc **`shrimp-farm`** (`manager_st` — cảnh báo oxy hòa tan ao `B1` < 4 mg/L từ MQTT).
2. Thực hiện trực tiếp 2 thao tác:
   - Ghi nhận 1 số đo mực nước AWD (hoặc nhật ký ao/lô).
   - Cố tình ghi trùng ngày (`409 Conflict`) hoặc truy cập trái tuyến sang `/manager/leaf-tickets` của gói chè → bị chặn sạch, chứng minh **Fail-Closed & cô lập plugin**.
3. Mở ngắn `miniapps/rice-coop/app.yaml` (hoặc `Dockerfile` `FROM scratch`) để chứng minh **viết bằng Go độc lập hoàn toàn, giao tiếp Lõi qua SDK/APISIX/Outbox, không đụng 1 dòng code Next.js Lõi**.

### Phút 06:00 – 09:00 · Xưởng AI Agentic v2: `Autopilot` & Duyệt lô (`maiychrus25`)
1. Mở **`/manager/ai`** (`manager_tc`): trình diễn 2 làn tách bạch của Trung tâm duyệt v2:
   - **Làn việc rủi ro thấp (`Autopilot v2`)**: các tác vụ tự chạy trong ngưỡng an toàn do Trưởng HTX bật/tắt.
   - **Làn cần con người duyệt (`Human-in-the-Loop`)**: mở cảnh báo đối soát `A13` (ứng thuốc không nhật ký phun hoặc vượt định mức 1.800 kg/ha × 1,35) kèm bằng chứng cụ thể, thực hiện **Duyệt lô (Batch Approval)** và chỉ ra AI không bao giờ tự ý sửa sổ cái.

### Phút 09:00 – 11:30 · Truy xuất QR công khai `/q/...` & Mini-app tài chính (`nguyenbaquyen075`)
1. Mở trình duyệt ẩn danh (chưa đăng nhập) truy cập **`/q/TC-CHE-A3-001`**:
   - Chỉ cho BGK thấy 4 lớp dữ liệu đã khóa: **Vùng trồng → An toàn cách ly thuốc BVTV → Mẻ chế biến → Chứng nhận VietGAP/OCOP & Chuỗi kiểm toán SHA-256 còn nguyên**.
2. Chuyển sang tab **`coop-ledger` / Quyết toán (`farmer_tc`)**: mở phiếu quyết toán có trừ vật tư ứng và **mã VietQR** sẵn sàng thanh toán.
3. Nhắc gọn hệ sinh thái mở rộng cùng giao thức đã chạy trong repo: `hub-mobile` (Flutter 5 vai trò + PKCE), 3 mini-app Tier 3 (`ocop-dossier`, `tea-cupping`, `workshop-hygiene`) và `dragon-fruit` (đa thị trường PHI).

### Phút 11:30 – 12:00 · Chốt thông điệp (30 giây cuối)
- **Một câu đọng lại:** *"OpenCoop DX-OS chứng minh thực tế trên CI xanh rằng **1 Lõi 100% OSI** có thể vận hành **3 ứng dụng tài chính–sổ sách dùng chung** và **5 ngành sản xuất khác nhau** viết bằng Go `FROM scratch`, Python và Node.js mà không cần sửa Lõi."*

---

## 3. Phân công làm chủ mã nguồn của cả 3 thành viên

Khi Giám khảo hỏi sâu về từng phân hệ, đúng người phụ trách phần đó sẽ trả lời ngay dựa trên đóng góp thực tế trong git:

| Thành viên | Số commits / PRs chính đã làm | Phân hệ nắm vững nhất | Phần trình bày phụ trách |
|---|---|---|---|
| **`maiychrus25`** | ~2.370 commits | Kiến trúc Lõi (`core` vs `app_tea`), `core.outbox` (`dxos-outbox`), `dxos-cli` SDK, `lychee-orchard`, `rice-coop`, `AI Command Center v2`, CI/CD | Mở đầu **Lõi thuần (00–03')** & **Xưởng AI (06–09')** |
| **`nguyenbaquyen075`** (Quyến Nguyễn Bá) | ~409 commits (`#41`, `#49`, `#53`, `#62`, `#66`, `#90`, `#127`, `#129`, `#130`) | Lớp Agentic M0/M1, Flutter `hub-mobile` & PKCE `dxos-mobile`, Web UI nông hộ/cán bộ/trưởng HTX, 3 mini-app `ocop-dossier`, `tea-cupping`, `workshop-hygiene` | **QR công khai `/q/...`, VietQR, Mobile & Mini-app Tier 3 (09–11'30)** |
| **`Vudinhdat02`** (Vũ Đình Đạt) | ~292 commits (`#46`, `#63`, `#173`, `#184`) | Plugin Go `dragon-fruit` (đa thị trường PHI, PUC/PHC, kho lạnh, Outbox events), `apps/tea-iot` (MQTT), `apps/staff-desktop` & `apps/staff-mobile` | **Plugin Go `FROM scratch` & IoT (03–06')** |

---

## 4. Bộ Q&A trả lời thẳng 4 câu hỏi chí mạng của Giám khảo

### Câu (a): *Vì sao nhóm không dùng Flowable BPMN 2.0 trong Lõi như các đội khác, mà dùng `core.outbox` + trạng thái trong mã + `n8n` tùy chọn?*
- **Trả lời thẳng:**
  1. Trong bài toán HTX và chuỗi giá trị nông sản (cân búp, khóa cách ly thuốc BVTV, sổ cái quyết toán `FOR UPDATE`, tỉ lệ tươi/khô 4,5–5,0:1), **bất biến nghiệp vụ gắn chặt với giao dịch ACID của CSDL**. Tách trạng thái sang một engine BPMN JVM rời sẽ làm nặng RAM (Keycloak + Flowable JVM không phù hợp máy chủ HTX 4 GB RAM) và tạo rủi ro lệch trạng thái giữa engine và sổ cái.
  2. Thay vào đó, Lõi giữ **Transactional Outbox** (`core.outbox` + service Go **`dxos-outbox`** dùng con trỏ `(txid, id)` không bỏ sót sự kiện khi transaction commit chậm) để phát sự kiện chuẩn hóa ra ngoài; phần tự động hóa quy trình đẩy cho **n8n là tích hợp tùy chọn (Non-OSI)** — tắt `n8n` đi hệ thống vẫn chạy đủ 100%, giữ trọn cam kết **Lõi 100% OSI** và đường thoát sang Kestra ([ADR 0001](./adr/0001-n8n-workflow-engine.md)).

### Câu (b): *Nếu mang Lõi sang doanh nghiệp ngoài nông nghiệp (không cài chè), Lõi còn vướng bảng `app_tea` và mất H-P-D-I — nhóm giải quyết thế nào?*
- **Trả lời thẳng (không né tránh):**
  1. Ở **Tầng dữ liệu (`v1.30–v1.31`)**, nhóm đã tách xong **8 bảng lõi sang schema `core`** và dời **28 bảng chè sang schema `app_tea`**, kèm script kiểm chứng rollback bảo toàn dữ liệu trong CI (`db-integration`). Các trang/API dùng chung (`households`, `notifications`, `bulletins`, `CoreDashboard`, `AI Command Center v2`, `custom-books`, `coop-finance`, `coop-ledger`) đều chạy hoàn toàn trên schema `core` và **4 HTX mẫu `ST`, `LN`, `MX`, `BT` hoạt động bình thường không cần bật `tea-core`**.
  2. Nhóm thừa nhận trung thực 2 việc đang hoàn tất ở pha tiếp theo sau kỳ thi (`v2.x`): *(i)* tách nốt model Prisma `app_tea` để boot DB với **zero bảng chè** (`make up-core`), và *(ii)* đưa bộ chỉ số **H-P-D-I tổng quát** vào `<CoreDashboard>` dựa trên sự kiện của `core.outbox` và `audit.events` thay vì chỉ tính trên dữ liệu chè.

### Câu (c): *Vì sao tỷ lệ commit lệch về một tài khoản (`maiychrus25`: ~2.370 vs ~409 và ~292) — liệu có phải một người hoặc AI viết hết rồi nộp nhóm?*
- **Trả lời thẳng:**
  1. Nhóm phân vai theo **kiến trúc mô-đun**: `maiychrus25` giữ vai trò Tech Lead & Platform/Release Engineer (gánh toàn bộ CI/CD, hạ tầng Docker/Keycloak/APISIX/Outbox, tách schema `v1.30–1.42` và ghép PR nên mật độ commit Lõi + release tag cao).
  2. Hai thành viên còn lại **sở hữu trọn vẹn từng phân hệ lớn bằng PR riêng trên GitHub** (có thể mở lịch sử PR kiểm chứng tại chỗ):
     - **`Vudinhdat02`** viết trực tiếp `apps/staff-desktop`, `apps/staff-mobile`, `apps/tea-iot` (`PR #46`, `#63`) và nguyên plugin Go `dragon-fruit` (`PR #173`, `#184`).
     - **`nguyenbaquyen075`** xây `hub-mobile` Flutter (`PR #49`, `#53`), `agentic M0/M1` (`PR #62`, `#66`), giao diện Web (`PR #90`) và 3 mini-app `ocop-dossier`, `tea-cupping`, `workshop-hygiene` (`PR #127`, `#129`, `#130`).
  3. Mọi thành viên trong buổi bảo vệ hôm nay đều trực tiếp trình bày và trả lời phản biện đúng phân hệ mình đứng tên PR.

### Câu (d): *Vì sao dung lượng repo `.git` tới ~118 MB dù nhóm nói triển khai nhẹ?*
- **Trả lời thẳng:**
  1. Dung lượng `.git` ~118 MB đến từ **lịch sử git trước bản `v1.25.0`** từng lưu các tệp trọng số mô hình AI (`.keras`, `piper-voices`) trực tiếp trong repo trước khi kiểm toán PoF.
  2. Từ `v1.25.0`, nhóm đã **gỡ toàn bộ binary model khỏi cây mã nguồn** (`download-model.sh` tải ngoài kèm kiểm SHA-256 `models.sha256`), giữ nguyên lịch sử git để minh bạch tiến trình phát triển cho vòng PoF thay vì `rebase/squash` xóa dấu vết; còn **ảnh container chạy thực tế** của các ngành mới (`shrimp-farm`, `lychee-orchard`, `rice-coop`, `dragon-fruit`) biên dịch từ **Go `FROM scratch`** chỉ nặng vài MB và toàn bộ stack chạy được trong khoảng 4 GB RAM.

### Câu hỏi phụ thường gặp
- **Vì sao Zalo 2 chiều còn tắt mặc định (`ZALO_INBOUND_VERIFIED=false`)?** Vì tài liệu chính thức chữ ký webhook Zalo OA yêu cầu kiểm chứng trên OA doanh nghiệp đã xác thực; nhóm giữ nguyên tắc *Fail-Closed — không đoán công thức bảo mật* và đã chuẩn bị đầy đủ relay + unit test chờ điền đúng 1 hàm xác thực chữ ký là bật được ngay.
- **Khác biệt lớn nhất với nền tảng ghép nhiều công cụ enterprise (BI/Wiki/Chat/NoSQL)?** Một HTX ở vùng cao hoặc ĐBSCL không thể vận hành 15–20 container ngốn chục GB RAM. `OpenCoop DX-OS` đóng gói gọn, chạy không cần JVM phụ (trừ Keycloak), giao tiếp VietQR/Zalo/Telegram bản địa và chứng minh chạy thật cùng lúc **5 ngành nông nghiệp khác nhau** qua CI `sector-acceptance`.
