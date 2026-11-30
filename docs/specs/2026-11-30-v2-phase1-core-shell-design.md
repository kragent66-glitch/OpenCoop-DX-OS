<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Đặc tả thiết kế — OpenCoop DX-OS v2.0, Giai đoạn 1: Lõi giao diện trung tính và plugin ngành thứ hai

> **Trạng thái:** Giai đoạn 1 đã triển khai ở v1.28.0 (gói ngành, một nguồn menu, chặn theo gói, API kiểm toán đọc, `./dxos install --htx`) và v1.29.0 (trang tổng quan trung tính và thẻ của app, plugin `shrimp-farm`, HTX mẫu `ST`, nghiệm thu), 2026-11-30. Chủ dự án giao làm tiếp các giai đoạn mà không cần duyệt trước ("em cứ làm sang các giai đoạn sau đi, không cần a duyệt đâu", 2026-11-30); các điểm tự quyết nằm ở §9 để ông xem lại. Những chỗ mã khác đặc tả ghi ở "Ghi chú sau triển khai".
> **Căn cứ:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md) (quyết định 1, 2, 6), [product-roadmap-v2.md](../product-roadmap-v2.md) (Phase 1: Epic 1.1, 1.2 và nghiệm thu), [đặc tả giai đoạn 0](./2026-11-30-v2-phase0-plugin-protocol-design.md).

## 1. Mục đích

Hôm nay mọi HTX đăng nhập đều thấy một ứng dụng chè: menu của bốn vai trò, trang tổng quan, lời chào đăng nhập đều nói về chè. Một HTX nuôi tôm không có chỗ đứng.

Giai đoạn 1 làm hai việc:

1. **Lõi trung tính.** Mỗi HTX có danh sách gói ngành đã bật. HTX chưa bật gói chè chỉ thấy phần lõi dùng chung và các app của mình.
2. **Ngành thứ hai chạy thật.** Plugin `shrimp-farm` viết bằng Go, cài qua `./dxos`, phục vụ HTX tôm mẫu `ST` bên cạnh HTX chè `TC`, trên cùng một lõi, một cổng đăng nhập, một kho ứng dụng.

Giai đoạn này **không** dời bảng chè hay thay lời gọi Prisma. Đó là giai đoạn 2.

## 2. Mục tiêu, ràng buộc, ngoài phạm vi

**Mục tiêu**
- G1. `HtxProfile.enabled_packs`: danh sách gói ngành của HTX. HTX mới: rỗng. Mọi HTX đang có: `tea-core`.
- G2. Menu của cả bốn vai trò lấy từ một nguồn, lọc theo gói. HTX không có `tea-core` không thấy mục chè nào.
- G3. Trang và API của gói chè từ chối HTX không bật gói.
- G4. Trang tổng quan trung tính cho HTX không có gói chè, hiển thị thẻ số liệu do plugin khai (`dashboards` của giai đoạn 0).
- G5. Quản trị nền tảng bật, tắt gói cho từng HTX.
- G6. API lõi cho plugin: đọc lại sự kiện kiểm toán của mình và kiểm chuỗi (đã hẹn ở giai đoạn 0).
- G7. Plugin `shrimp-farm` (Go): ao nuôi, số đo nước, nhật ký cho ăn, thu hoạch và trang truy xuất công khai.
- G8. HTX mẫu `ST` trong dữ liệu mẫu, với tài khoản và dữ liệu tôm.

**Ràng buộc**
- R1. **Không hồi quy cho HTX chè.** `TC` và `LB` thấy và làm được đúng như trước. Mọi kiểm thử hiện có xanh mà không sửa, trừ kiểm thử gắn với chỗ menu được chuyển nguồn.
- R2. **Không sửa lõi để chạy plugin.** `shrimp-farm` chỉ dùng hợp đồng của giai đoạn 0 và G6. Nếu thiếu, phần thiếu được bổ sung vào hợp đồng chung, không viết riêng cho tôm.
- R3. **Cách ly HTX như cũ.** Gói ngành là phạm vi sản phẩm, không phải lớp bảo mật. Mọi kiểm tra `htx_code` hiện có giữ nguyên; kiểm tra gói chỉ thêm vào.
- R4. Người luôn duyệt việc liên quan tiền và an toàn thực phẩm. Worker của `shrimp-farm` chỉ tạo đề xuất.

**Ngoài phạm vi**
- Dời bảng chè sang schema riêng, thay `prisma.*`, `core.outbox`: giai đoạn 2.
- Đóng gói chè thành plugin cài, gỡ được. Giai đoạn 1 chỉ gắn nhãn gói cho phần chè đang nằm trong lõi.
- Biểu đồ HPDI cho ngành khác. HTX không có gói chè chưa thấy thẻ HPDI.
- Telegram, Zalo và các agent đọc bảng chè: không đổi. Chúng không tạo gì cho HTX không có dữ liệu chè.
- Đổi tên thương hiệu sang OpenCoop trong giao diện: do nhánh riêng của chủ dự án lo.
- Ký Ed25519 cho lô tôm. Giai đoạn 1 dùng chuỗi băm SHA-256 và kiểm chuỗi (§4.5 và §9).

## 3. Hiện trạng đã kiểm trên `origin/main` (1.27.0)

| Hạng mục | Thực tế |
|---|---|
| Menu | Mỗi vai trò tự dựng mảng menu trong `layout.tsx` của mình, trên máy chủ. Trưởng HTX có 23 mục, 14 mục là chè. Cán bộ, nông hộ, kế toán gần như toàn mục chè |
| Mục chè viết cứng ngoài menu | `Sidebar.tsx` ("Thửa chè của tôi"), danh sách đường dẫn trong `AppShell.tsx` |
| `HtxProfile` | Không có cột cấu hình chung. Có `crop_types` |
| Bảo vệ đường dẫn | `middleware.ts` chỉ kiểm đăng nhập và khu vực theo vai trò, không đọc cơ sở dữ liệu. `requireTenant` dùng trong 114 trên 186 route |
| Trang tổng quan | Của cả bốn vai trò đều dựng trên số liệu chè |
| Dữ liệu mẫu | `prisma/seed.ts` tạo `TC` và `LB`; `demo-seed.ts` chỉ làm cho `TC`; tài khoản nằm trong tệp realm Keycloak và `./dxos demo accounts` |
| Kho ứng dụng | `./dxos install` bật app cho mọi HTX; bật cho một HTX đi qua hàng đợi của kho |
| Go | Chưa có dòng Go nào, chưa có bước CI nào cho Go |
| Hợp đồng plugin | Giai đoạn 0: danh tính app, kiểm toán (chỉ ghi), thực thể và số đo, tệp, thông báo, workflow, worker, `dashboards` (chỉ khai báo) |

## 4. Thiết kế

### 4.1 Gói ngành trên HTX

- Cột mới `enabled_packs text[] NOT NULL DEFAULT '{}'` trên `htx_profiles`. Migration điền `{tea-core}` cho mọi dòng đang có.
- Danh mục gói nằm trong mã của web (`domain/packs`). Giai đoạn 1 có đúng một gói: `tea-core`. Tên gói khớp `^[a-z][a-z0-9-]{1,30}$`.
- `prisma/seed.ts`: `TC` và `LB` có `tea-core`; `ST` không có gói nào.
- `POST /api/platform/htx` tạo HTX với danh sách rỗng, như hành vi mặc định của cột.
- Quản trị nền tảng đổi gói qua `PUT /api/platform/htx/[htx_code]/packs` với thân `{ "packs": ["tea-core"] }`. Chỉ vai `platform_admin`. Gói không có trong danh mục: 400. Thay đổi ghi vào chuỗi kiểm toán nhờ trigger sẵn có trên `htx_profiles`. Trang quản trị HTX có thêm ô chọn gói.
- Tắt gói không xóa dữ liệu nào. Bật lại là thấy lại.

### 4.2 Một nguồn menu, lọc theo gói

- Một tệp `lib/navigation/role-menus.ts` giữ menu của cả bốn vai trò. Mỗi mục có thêm `pack`: bỏ trống là mục lõi, `tea-core` là mục chè.
- Bốn `layout.tsx` gọi một hàm `menuFor(role, packs)` rồi nối mục app như hiện nay. Thứ tự và nhãn của HTX có `tea-core` giữ nguyên từng mục.
- Mục lõi:

| Vai trò | Mục lõi |
|---|---|
| Trưởng HTX | Tổng quan; Quản lý thành viên; Hồ sơ HTX; Bản tin; Thông báo; Chatbot; Đề xuất AI; Kho ứng dụng |
| Cán bộ | Tổng quan; Tài liệu; Chatbot; Đề xuất AI; Thông báo; Tài khoản |
| Nông hộ | Tổng quan; Bản tin; Thông báo; Tài khoản |
| Kế toán | Tổng quan; Chatbot; Thông báo; Tài khoản |

- Mọi mục khác thuộc `tea-core`, kể cả Bản đồ đối tác và Thông báo Zalo (dùng mẫu tin của chè).
- "Truy xuất & Kiểm toán" trong lộ trình chưa có trang riêng trong lõi; giai đoạn 1 không thêm mục menu cho nó (§9).
- Hai chỗ viết cứng (`Sidebar.tsx`, `AppShell.tsx`) đọc từ cùng nguồn. Thanh điều hướng dưới trên điện thoại lấy bốn mục đầu của menu đã lọc.

### 4.3 Trang và API của gói chè từ chối HTX không bật gói

- `domain/packs` giữ bảng tiền tố đường dẫn của gói chè, cho trang (`/manager/leaf-tickets`, `/officer/journal`...) và cho API (`/api/leaf-tickets`, `/api/journal`...). Bảng này sinh từ chính các mục menu chè cộng danh sách thư mục API chè, và có kiểm thử so với cây thư mục thật để không sót trang mới.
- `middleware.ts` gắn đường dẫn đang gọi vào một header yêu cầu nội bộ (`x-dxos-pathname`), ghi đè mọi giá trị người gọi gửi lên. Middleware vẫn không đọc cơ sở dữ liệu.
- **Trang:** layout của mỗi vai trò đã tải HTX; nó đọc header đó, và nếu đường dẫn thuộc một gói mà HTX không bật thì chuyển về trang tổng quan của vai trò.
- **API:** `requireTenant` đọc header đó; đường dẫn thuộc gói mà HTX không bật thì trả 403 `PACK_NOT_ENABLED`.
- Không có header (gọi thẳng hàm trong kiểm thử đơn vị) thì không kiểm gói. Kiểm tra gói là phạm vi sản phẩm (R3): HTX không có gói mà gọi được API chè cũng chỉ chạm dữ liệu rỗng của chính mình.
- Các route nội bộ (`/api/internal/*`), route công khai (`/q`, `/htx/[code]`, GS1) và route nền tảng không thuộc gói nào.

### 4.4 Trang tổng quan trung tính và thẻ của plugin

- HTX có `tea-core`: bốn trang tổng quan giữ nguyên.
- HTX không có `tea-core`: mỗi vai trò thấy một trang tổng quan lõi gồm lời chào và tên HTX, thông báo mới, thời tiết (đã có, không gắn với chè), và **thẻ của các app đã bật**.
- Thẻ của app: với mỗi app đã bật có khai `dashboards` cho vai trò đó, web gọi `GET /apps/<id><path>` bằng token người dùng, theo đúng cách đang gọi `feed`: chờ tối đa 1,5 giây, thân tối đa 64 KB, nhớ 15 giây, lỗi thì bỏ qua thẻ của app đó và không làm hỏng trang. Web kiểm khuôn theo hợp đồng ở giai đoạn 0 (§4.7 của đặc tả đó): tối đa 12 thẻ, `label_vi`, `value`, `unit`, `status`, `href`. Nội dung hiện dạng văn bản thuần. `href` mở trang của app trong khung như mọi mục app.
- HTX có `tea-core` cũng thấy khối thẻ của app, đặt dưới các khối hiện có, khi có app khai `dashboards`.
- Lời văn "hợp tác xã chè" ở trang đăng nhập và đăng ký đổi thành "hợp tác xã". Trang chủ công khai và trang tra cứu lô không đổi.

### 4.5 API kiểm toán cho plugin: đọc và kiểm chuỗi

Bổ sung vào dịch vụ `audit` của giai đoạn 0:

`GET /api/internal/apps/core/audit/events?subject=<chuỗi>&limit=<n>`

- Trả các sự kiện có nguồn `app:<id>` của chính app, thuộc HTX của ngữ cảnh, khớp đúng `subject`; mới nhất trước; tối đa 100.
- Mỗi sự kiện: `event_id`, `op`, `subject`, `details`, `actor`, `recorded_at`, `event_hash`, `prev_hash`.
- Kèm `chain_intact`: chuỗi băm từ đầu tới sự kiện mới nhất trong danh sách còn nguyên, dùng hàm kiểm chuỗi sẵn có của lõi.
- App khác, HTX khác: không thấy gì.

Trang truy xuất của `shrimp-farm` dùng API này để hiện "chuỗi kiểm toán còn nguyên" cho từng lô.

### 4.6 Plugin `shrimp-farm`

Thư mục `miniapps/shrimp-farm`, viết bằng Go, thư viện chuẩn cộng trình điều khiển Postgres `pgx`. Image nhiều tầng, tầng chạy không có shell; kiểm tra sức khỏe là chính tệp chạy (`/shrimp-farm healthcheck`).

**Manifest**
- `requires.core: ">=1.29.0"`, `services: [audit, notify]`.
- `database.migrations`: bảng `ponds` (thông tin ao), `feedings` (nhật ký cho ăn và chế phẩm), `harvests` (lô thu hoạch). Mọi bảng có `htx_code`.
- `telemetry.asset_types`: loại `pond`, `ngsi_type: FishContainment`, cảm biến `dissolved_oxygen` (0–20 mg/L), `ph` (0–14), `salinity` (0–50 ppt), `water_temp` (0–45 °C).
- `routes.protected`: quản lý và cán bộ làm mọi thao tác; nông hộ xem ao và ghi nhật ký cho ăn. `routes.public`: trang truy xuất lô và route cho workflow.
- `agent`: hành động `notify-low-oxygen` (rủi ro thấp, người duyệt là quản lý hoặc cán bộ, không liên quan tiền) và worker `pond-watch` mỗi 30 phút.
- `dashboards`: một bảng thẻ cho quản lý và cán bộ.
- `menu`: "Ao nuôi", "Nhật ký cho ăn", "Thu hoạch".

**Chức năng**

| Việc | Cách làm |
|---|---|
| Ao nuôi | Thêm, sửa, ngừng ao. Mỗi ao được đăng ký làm thực thể `pond` qua API lõi, nên nhận số đo qua MQTT `htx/<htx>/pond/<mã ao>/<cảm biến>` |
| Số đo nước | Trang ao hiện số đo mới nhất và 24 giờ gần đây, đọc qua API lõi. Ngoài ngưỡng an toàn (DO dưới 4 mg/L, pH ngoài 7,5–8,5) thì đánh dấu cảnh báo |
| Nhật ký cho ăn | Ghi ngày, ao, loại thức ăn hoặc chế phẩm, khối lượng, người ghi. Sửa trong ngày; sau đó chỉ thêm dòng đính chính |
| Thu hoạch | Tạo lô: ao, ngày, khối lượng, cỡ tôm. Mỗi lô ghi một sự kiện kiểm toán `HARVEST_RECORDED` qua lõi, và có mã lô dạng `ST-<năm><tháng><ngày>-<số>` |
| Truy xuất | Trang công khai `/apps/shrimp-farm/public/lot/<mã lô>`: ao, ngày thu, khối lượng, nhật ký cho ăn 30 ngày trước thu hoạch, mã băm sự kiện, trạng thái chuỗi kiểm toán, và mã QR của chính địa chỉ đó. Không hiện tên người |
| Worker `pond-watch` | Với mỗi ao đang hoạt động, đọc số đo DO 60 phút gần nhất; trung bình dưới 4 mg/L thì gợi ý `notify-low-oxygen`. Người duyệt xong, app gửi thông báo cho quản lý và cán bộ qua API thông báo của lõi |
| Thẻ tổng quan | Số ao hoạt động, số ao đang cảnh báo, khối lượng thu trong tháng, số lô trong tháng |

Trang truy xuất công khai đi qua web như mọi route công khai của app. Mã QR do app tự vẽ dạng SVG bằng mã của mình, không gọi dịch vụ ngoài.

### 4.7 HTX mẫu `ST`

- `prisma/seed.ts`: thêm HTX `ST` "HTX Nuôi Tôm Sóc Trăng", `crop_types: ['Tôm thẻ chân trắng']`, không có gói.
- Tệp realm Keycloak và `./dxos demo accounts`: `manager_st`, `officer_st`, `farmer_st`, mật khẩu theo quy ước tài khoản mẫu.
- Lệnh mới `make demo-seed-shrimp`: cài `shrimp-farm`, bật cho `ST`, tạo 3 ao, nhật ký cho ăn 14 ngày, 2 lô thu hoạch, và số đo 24 giờ cho mỗi ao (một ao có DO thấp để worker có việc). Chạy lại nhiều lần cho cùng kết quả.
- `./dxos install` nhận thêm tùy chọn chỉ bật cho các HTX được nêu (`--htx ST`), thay cho việc sửa bảng bằng tay. Mặc định vẫn bật cho mọi HTX.
- `make demo-up` gọi thêm bước này.

## 5. Lỗi

| Tình huống | Phản hồi |
|---|---|
| HTX không bật gói gọi API của gói | 403 `PACK_NOT_ENABLED` |
| HTX không bật gói mở trang của gói | Chuyển về trang tổng quan của vai trò |
| Đặt gói không có trong danh mục | 400, nêu tên gói |
| Không phải `platform_admin` đổi gói | 403 |
| App khai `dashboards` trả sai khuôn, chậm hoặc lỗi | Bỏ thẻ của app đó; trang vẫn hiện |

## 6. Kiểm thử

- **Gói và menu (jest):** `menuFor` cho từng vai trò, có và không có `tea-core`; với `tea-core`, danh sách nhãn và đường dẫn bằng đúng danh sách hiện tại (chép nguyên vào kiểm thử trước khi chuyển nguồn). Bảng tiền tố của gói chè phủ mọi trang và mọi thư mục API chè có thật.
- **Chặn theo gói (jest):** layout và `requireTenant` với header đường dẫn, có và không có gói; không có header thì không chặn.
- **API gói (jest):** quyền, gói lạ, ghi kiểm toán.
- **Thẻ của app (jest):** khuôn đúng, khuôn sai từng trường, quá 12 thẻ, quá hạn, lỗi mạng.
- **API kiểm toán đọc (jest và kiểm thử Postgres thật):** app khác và HTX khác không thấy; `chain_intact` sai khi chuỗi bị sửa.
- **`shrimp-farm` (go test):** kiểm tra đầu vào, ngưỡng cảnh báo, quy tắc sửa nhật ký, mã lô, vẽ QR, worker với số đo giả. CI có bước `go vet` và `go test`.
- **Smoke:** cài `shrimp-farm` cho `ST`; đăng ký ao; gửi số đo MQTT; tạo lô; trang truy xuất công khai trả 200 và báo chuỗi nguyên; HTX `TC` không thấy app.
- **Trình duyệt (Playwright):** `manager_st` đăng nhập: thanh bên và thanh dưới không có chữ "chè" (không phân biệt hoa thường), có "Ao nuôi"; mở thẳng `/manager/leaf-tickets` thì về trang tổng quan. `manager_tc`: danh sách mục menu bằng đúng danh sách hiện tại.

## 7. Nghiệm thu

1. Đăng nhập `manager_st`, `officer_st`, `farmer_st`: không có chữ "chè" trên thanh bên, thanh dưới và trang tổng quan.
2. `manager_st` làm trọn một vòng trong `shrimp-farm`: thêm ao, thấy số đo, ghi nhật ký cho ăn, tạo lô, mở trang truy xuất công khai thấy "chuỗi kiểm toán còn nguyên".
3. Worker `pond-watch` tạo đề xuất cho ao có DO thấp; quản lý duyệt; thông báo tới quản lý và cán bộ của `ST`.
4. Thẻ của `shrimp-farm` hiện trên trang tổng quan của `manager_st`.
5. `manager_tc`: menu và trang tổng quan y như trước; mọi kiểm thử, smoke và kịch bản trình duyệt hiện có xanh.
6. Quản trị nền tảng tắt `tea-core` của một HTX thử: HTX đó mất mục chè; bật lại: có lại, dữ liệu còn nguyên.
7. `shrimp-farm` không cần sửa tệp nào ngoài thư mục của nó, trừ phần hợp đồng chung nêu ở G6 và §4.7.

## 8. Chia việc

| PR | Nội dung | Phụ thuộc |
|---|---|---|
| 1 | `enabled_packs`, danh mục gói, API và ô chọn gói cho quản trị nền tảng | — |
| 2 | Một nguồn menu, lọc theo gói; chặn trang và API theo gói; lời văn đăng nhập | 1 |
| 3 | Trang tổng quan trung tính và thẻ của app | 2 |
| 4 | API kiểm toán đọc và kiểm chuỗi; `./dxos install --htx` | — |
| 5 | Plugin `shrimp-farm` (Go) và bước CI cho Go | 4 |
| 6 | HTX mẫu `ST`, `make demo-seed-shrimp`, smoke và kịch bản trình duyệt nghiệm thu, tài liệu, phát hành `1.29.0` | 1–5 |

## 9. Các điểm đã tự quyết, cần chủ dự án xem lại

1. **Gói chè ở giai đoạn 1 là nhãn, chưa phải plugin.** Phần chè vẫn nằm trong lõi; HTX không bật gói thì không thấy và không gọi được. Tách thành plugin cài, gỡ được là giai đoạn 2.
2. **Kiểm tra gói không chặn khi thiếu header đường dẫn.** Nó là phạm vi sản phẩm, không phải bảo mật; cách ly HTX vẫn do các kiểm tra sẵn có lo.
3. **Mọi HTX đang có đều được gắn `tea-core`,** kể cả HTX do quản trị tạo trước đây, để không ai mất chức năng.
4. **Chưa có mục menu "Truy xuất & Kiểm toán" trong lõi,** vì lõi chưa có trang đó. Truy xuất tôm nằm trong plugin.
5. **Thẻ HPDI chưa có cho HTX không phải chè.** Cần định nghĩa bằng chứng H-P-D-I chung cho mọi ngành trước.
6. **Lô tôm dùng chuỗi băm SHA-256 và kiểm chuỗi, chưa ký Ed25519.** Lộ trình ghi "QR Ed25519"; bộ ký của lõi hiện gắn với gói dữ liệu truy hồi của chè. Mở bộ ký cho plugin cần một thiết kế riêng về khóa và phạm vi.
7. **`shrimp-farm` dùng thư viện `pgx`** để nói chuyện với Postgres bằng truy vấn có tham số. Đây là phụ thuộc Go đầu tiên của kho mã.
8. **Bản đồ đối tác và Thông báo Zalo xếp vào gói chè** ở giai đoạn 1, vì nội dung hiện tại của chúng là của chè.
9. **Phiên bản phát hành là `1.29.0`.**

## Ghi chú sau triển khai

- (a) Route đổi gói là `PUT /api/platform/htx/[code]/packs`. Đoạn động được đặt tên `code`, như các route anh em đã đặt (`[code]/agent-settings`), vì Next.js không cho hai tên khác nhau ở cùng một cấp.
- (b) Nhiệm vụ 4. `limit` của `GET .../audit/events` mặc định 20. Kết quả kiểm chuỗi được nhớ 30 giây vì `audit.verify_chain()` đọc cả bảng. Danh sách rỗng trả `chain_intact: true` và không chứng minh gì về `subject` đó. `./dxos install --htx` với app đã cài đi qua lệnh con mới `enable` của `dxos-cli`, và từ chối HTX không có trong `htx_profiles` (không bật HTX nào trong danh sách).
- (c) `AppShell.tsx` giữ danh sách đường dẫn chè chính xác: đó là móc CSS, không hiện chữ và không là liên kết. Bảng tiền tố của gói chè được viết tay và được kiểm thử hai chiều với menu và với cây thư mục thật, thay vì sinh từ menu. Việc chuyển trang về tổng quan chạy khi tải trang đầy đủ; điều hướng phía client tới trang chè trong ứng dụng không bị chuyển, và API của trang đó trả 403 `PACK_NOT_ENABLED`; vì vậy kết quả tìm kiếm và menu không bao giờ dẫn HTX không có gói tới trang chè.
- (d) Nhiệm vụ 5. `shrimp-farm` không có workflow n8n và không có route workflow ở Giai đoạn 1 (danh sách manifest ở §4.6 nhắc tới nhưng không định nghĩa workflow nào; việc theo dõi ao là worker của agent). Trang truy xuất công khai là `/apps/shrimp-farm/public/<HTX>/lot/<mã lô>`, vì hợp đồng gateway đặt mã HTX ngay sau `/public/`. Hành động agent tên `notify_low_oxygen` vì tên hành động không nhận dấu `-`. Mã QR vẽ bằng thư viện được duy trì (`rsc.io/qr`) và chỉ khi nền tảng cung cấp địa chỉ công khai qua `DXOS_PUBLIC_BASE_URL`. Mã lô đánh số tuần tự theo thiết kế (đoán được), và trang truy xuất không hiện tên người nào. Một dòng nhật ký cho ăn chỉ được đính chính một lần; cửa sổ cho ăn của trang truy xuất là 30 ngày trước ngày thu hoạch (không gồm chính ngày thu hoạch).
- (e) Nhiệm vụ 6. Mọi container app có thêm `DXOS_PUBLIC_BASE_URL`, địa chỉ công khai của web: một dòng `environment` trong tệp compose do `./dxos` sinh (`${AUTH_URL:-http://localhost:3000}`, compose tự nội suy, không chép bí mật). Đặc tả §4.6 chỉ nói "địa chỉ công khai do nền tảng cung cấp"; đây là phần bổ sung vào hợp đồng chung (R2), ghi ở `docs/miniapps.md` §10. App đã cài trước v1.29.0 nhận biến ở lần `make gateway-sync` hoặc `make platform-up` kế tiếp (lệnh ghi thêm `environment` và đánh dấu tạo lại container) hoặc `./dxos upgrade`.
- (f) Thứ tự của dữ liệu mẫu: HTX `ST` phải có trước `./dxos install miniapps/shrimp-farm --htx ST`, vì `--htx` từ chối HTX không có. Thứ tự là: dữ liệu nền (`npm run seed` tạo `ST`, hoặc `platform/demo/st-htx.sql`), tài khoản mẫu, cài với `--htx ST`, `shrimp-farm seed-demo ST`, rồi số đo qua MQTT. `make demo-seed-shrimp` thêm hồ sơ `ST` bằng một câu SQL khi cơ sở dữ liệu cũ hơn `ST`, vì chạy lại `npm run seed` sau `demo-seed` dựng lại lô A3 và làm hỏng dữ liệu chè. Hồ sơ `TC`, `LB`, `ST` nằm ở `prisma/demo-cooperatives.ts`, để kiểm thử đọc được mà không chạy seed.
- (g) Tài khoản thiết bị MQTT của `ST` là một mục `ST:<mật khẩu>` trong `DXOS_MQTT_DEVICES` (broker dựng tệp mật khẩu từ đó lúc khởi động; ACL cho phép ghi dưới `htx/%u/`). Tệp mẫu `docker/.env.local.example` có sẵn mục đó; một `docker/.env.local` có từ trước phải thêm tay rồi tạo lại `mosquitto`. Số đo mẫu gồm 24 điểm theo giờ trên lưới giờ (chạy lại trong cùng giờ không thêm điểm theo giờ nào) và một điểm "bây giờ" mỗi lần chạy, xem ghi chú (k).
- (h) Nghiệm thu §7 và kiểm tra tự động của từng mục. Mục 3 (worker `pond-watch` tạo đề xuất, quản lý duyệt, thông báo tới quản lý) có kiểm tra trên stack thật ở phần `[app actions: shrimp-farm]` của `platform/tests/smoke-app-actions.sh`: cùng cách với tea-shop (khởi động lại `dxos-agent`, mọi worker chạy một lần lúc agent khởi động), sau một số đo oxy dưới 4 mg/L của ao `B1` gửi qua MQTT; đề xuất `app.shrimp-farm.notify_low_oxygen` của `ST` xuất hiện, quản lý duyệt qua web, hành động chạy, và thành viên quản lý của `ST` nhận thông báo. (Ghi chú trước đó viết rằng smoke không có token agent nên không kiểm được: sai, chuỗi này không cần token agent riêng.) Mục 6 (quản trị nền tảng tắt và bật `tea-core`) có dòng smoke trong `smoke-apps.sh`: tắt gói của `LB`, API chè của `LB` trả 403 `PACK_NOT_ENABLED`, bật lại, API trả như cũ và số dòng `leaf_grades` của `LB` không đổi; cộng các kiểm thử jest. Mục 7 có kiểm tra `git status` ngoài thư mục `miniapps/shrimp-farm/`. `./dxos demo accounts` nhận thêm ba tên `_st` khi gọi đích danh nhưng danh sách mặc định vẫn là năm tài khoản của TC, nên kiểm thử cũ của nó không đổi.
- (i) Chỉ vai nông hộ có thanh dưới (`AppShell.tsx`: `role === 'farmer' && <BottomNav>`), và thanh dưới chỉ hiện bốn mục đầu của menu đã lọc, mục app đứng sau mục lõi theo thứ tự id app. Vì vậy §7 mục 1 ("thanh dưới không có chữ chè") được kiểm bằng `farmer_st` trên màn hình điện thoại, không phải `manager_st` như đoạn văn đọc; chữ "Ao nuôi" được kiểm ở thanh bên của cả ba tài khoản ST, không ở thanh dưới (app khác cài cho mọi HTX có thể đứng trước `shrimp-farm`).
- (j) `DXOS_PUBLIC_BASE_URL` (ghi chú e) lấy giá trị từ `AUTH_URL` của container web đang chạy khi `./dxos` và `make apps-recreate` tạo container app, vì hai lệnh này không có tệp env mà `AUTH_URL` của bản phát hành đến từ đó (`--env-file docker/.env.local`); đưa tệp env vào mọi lời gọi compose của `./dxos` sẽ đổi cả những giá trị khác mà chúng nội suy (mật khẩu, khoá), nên không làm. Smoke so giá trị trong container app với `AUTH_URL` của web.
- (k) Số đo mẫu của `ST` gồm 24 điểm theo giờ và một điểm "bây giờ" cho mỗi cảm biến, vì worker và trang ao chỉ xét 60 phút gần nhất; tình huống oxy thấp của `B1` kéo dài một giờ sau lần chạy, nên chạy `make demo-seed-shrimp` ngay trước buổi trình diễn. Hồ sơ `ST` có một định nghĩa SQL (`platform/demo/st-htx.sql`, dùng cho lệnh demo và smoke) và một định nghĩa trong `demo-cooperatives.ts`; một kiểm thử tĩnh so hai bên.
- (l) Nhiệm vụ 7 (bổ sung ngoài kế hoạch gốc). Mục 1 của §7 cần app chè không hiện với HTX không có gói, nên manifest có khoá tuỳ chọn `pack` (cần lõi `>=1.29.0`, app `generated` không được khai). Quy tắc nằm ở SQL: `list` và `isEnabledFor` của kho app đã cài, `snapshot` của kho ứng dụng (cột mới `app_catalog.pack`) và `listAgentApps`; HTX không có hồ sơ chỉ thấy app không có `pack`, và enablement `*` vẫn chịu quy tắc gói. Bình luận: Hasura cho vai `agent` đọc `platform_installed_apps` chỉ lọc theo enablement, không theo gói, nên agent vẫn gọi được đường dẫn `suggestions` và worker của app chè cho HTX không có gói (xem báo cáo của nhiệm vụ); metadata Hasura chưa đổi. Bảy app khai `pack: tea-core`: `leaf-purchase`, `tea-cupping`, `tea-shop`, `tea-tour`, `workshop-hygiene`, `htx-dashboard` (tab Lô chè và số liệu chè) và `ocop-dossier` (trợ lý viết cho HTX chè); `hub-mobile`, `farm-supply`, `custom-books`, `hello`, `hello-node`, `shrimp-farm` không khai. `isEnabledFor` trả `false` cho dòng enablement của app chưa cài (trước đây trả `true`). `expireOrphaned` coi app có gói là đã tắt với HTX không còn gói, nên đề xuất đang mở của HTX đó hết hạn với lý do `app_disabled`. Đề xuất sinh ra từ agent cho app như vậy bị từ chối lúc tạo và lúc quyết định, vì cả hai đi qua `listAgentApps`. **Cài lại để có hiệu lực trên bản đã cài.** Web đọc `pack` từ manifest đã cài (`platform.installed_apps.manifest`), mà chỉ `./dxos install` và `./dxos upgrade` mới ghi lại cột đó; `make platform-up`, `make demo-up`, `make apps-recreate` và `make gateway-sync` không cài lại hay nâng cấp app. Sau khi lên v1.29.0, người vận hành chạy `./dxos upgrade miniapps/<app>` cho `leaf-purchase`, `tea-cupping`, `tea-shop`, `tea-tour`, `workshop-hygiene`, `htx-dashboard`, `ocop-dossier` (và mọi app chè khác đã cài); cho tới lúc đó các app ấy vẫn chạy như app không có gói với mọi HTX đã bật chúng, dù Kho ứng dụng đã ẩn chúng khỏi HTX không có gói. Không có mã nào tự ghi lại manifest đã cài.
