<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `dragon-fruit`: HTX thanh long xuất khẩu, viết bằng Go

Plugin ngành dọc thứ ba sau chè và tôm, theo đặc tả [`docs/specs/2026-11-30-dragon-fruit-plugin-design.md`](../../docs/specs/2026-11-30-dragon-fruit-plugin-design.md). Nó chỉ dùng hợp đồng plugin ([`docs/miniapps.md`](../../docs/miniapps.md), mục 10) và không sửa bảng lõi: mọi dữ liệu nằm trong schema `app_dragon_fruit`. Cùng khuôn với `shrimp-farm`: thư viện chuẩn của Go cộng `github.com/jackc/pgx/v5` và `rsc.io/qr`, không framework, image `FROM scratch`.

```
miniapps/dragon-fruit/
├── app.yaml                 # manifest: kho lạnh (cold_room), route theo vai, bảng số liệu, menu
├── Dockerfile               # golang:1.27-alpine -> FROM scratch, uid 10001, không shell
├── main.go                  # chạy máy chủ, `healthcheck`
├── server.go routes.go      # chốt gateway, claim, vai trò, danh sách route
├── core.go                  # client gọi lõi: hộ qua Hasura, kho tệp
├── store*.go                # giao diện Store và bản pgx (mọi câu SQL ở đây)
├── markets.go codes.go certificates.go orchards.go cycles.go dashboard.go
├── templates/*.html         # html/template, tiếng Việt, không script
├── migrations/001_init.sql  # thị trường, PUC, PHC, vườn, đợt hoa, chong đèn
└── *_test.go                # go test ./...
```

## Chức năng

| Route (sau `/apps/dragon-fruit`) | Vai | Việc |
| --- | --- | --- |
| `/manage/markets` | trưởng HTX, cán bộ | Danh mục thị trường (`VN`, `CN`, `EU`, `US`, `JP`, `KR`), thị trường nào cần mã vùng trồng (PUC) và mã cơ sở đóng gói (PHC). Nút thêm sáu thị trường thường dùng khi danh mục trống |
| `/manage/codes` | trưởng HTX, cán bộ | Mã vùng trồng (thị trường được phép, hiệu lực từ ngày đến ngày) và cơ sở đóng gói (thị trường, ngày hết hạn). Tải bản scan chứng nhận lên kho tệp của lõi |
| `/field/orchards`, `/field/orchards/<mã>` | cả ba vai xem; trưởng HTX và cán bộ thêm, sửa, ngừng | Vườn: số trụ, giống (ruột trắng, ruột đỏ, vỏ vàng), năm trồng, mã vùng trồng, hộ. Trang vườn có các đợt hoa và nhật ký chong đèn |
| `/manage/orchards/<mã>/cycles` | trưởng HTX, cán bộ | Mở đợt hoa `NATURAL` hoặc `LIGHTING`; **nhiều đợt có thể mở cùng lúc** trên một vườn. Đợt chỉ đi một chiều: đang ra hoa, đang thu, đã đóng |
| `/field/orchards/<mã>/lighting` | cả ba vai | Ghi chong đèn cho một đợt `LIGHTING` chưa đóng: ngày, số đêm, số trụ thắp (không quá số trụ của vườn), kWh, tiền điện. Chỉ trưởng HTX và cán bộ đánh dấu được "HTX ứng trước tiền điện" |
| `/dashboards/overview` | trưởng HTX, cán bộ | Thẻ: vườn đang canh tác, tổng số trụ, đợt hoa chưa đóng |

**Hộ của vườn.** Role của app không đọc được bảng lõi, nên `orchards.household_id` chỉ giữ mã hộ, không phải khoá ngoại. Danh sách và tên hộ đọc qua Hasura bằng token của chính người dùng (như `leaf-purchase`), chỉ cho trưởng HTX và cán bộ; nông hộ xem vườn nhưng không thấy vườn của ai. Lõi không trả lời thì trang hiện mã hộ và một dòng báo.

**Chứng nhận.** Trang không có script, nên trình duyệt gửi tệp cho app (`multipart/form-data`, tối đa 10 MB, đọc thẳng vào bộ nhớ vì gốc hệ tệp chỉ đọc); app nhận diện loại tệp từ chính nội dung (PDF, JPEG, PNG, WebP, không tin tên tệp), xin lõi `POST /files` rồi `PUT` nội dung vào `upload_url`. Tên tệp lưu là `puc-<mã>`, `phc-<mã>` hoặc `vietgap-<mã vườn>`, không dùng tên tệp của người dùng. App chỉ giữ `key`. Tải về: app hỏi `GET /files/status`; chỉ khi `clean` mới xin `POST /files/download-url` và chuyển người xem tới đó; `pending` báo đang quét, `quarantined` báo tệp bị cách ly. `upload_url` là địa chỉ công khai của kho tệp (`MINIO_PUBLIC_ENDPOINT` của web): container của app phải tới được địa chỉ đó, nếu không trang báo "Kho tệp của lõi chưa nhận tệp này".

**Màu.** Khung ngoài là Core Shell. Bên trong trang dùng `/dxos-app.css` chung (sáng và tối) cộng bảng màu thanh long của đặc tả, chỉ ở dạng viền: ruột trắng `#A3155A`, ruột đỏ `#8E1446`, vỏ vàng `#F2C230`, đủ ngày thu `#3F7A1F`, chốt chặn `#C2410C` luôn kèm biểu tượng ⛔. Chữ giữ màu của theme chung nên giữ được độ tương phản WCAG ở cả hai chế độ.

## Cấu hình

| Biến | Ý nghĩa |
| --- | --- |
| `DXOS_APP_GATEWAY_SECRET` | khoá của app (`./dxos` ghi vào tệp env); thiếu thì từ chối mọi request trừ `GET /healthz` |
| `DXOS_APP_DB_URL` | URL PostgreSQL của role `app_dragon_fruit`; app đặt `search_path` về schema của mình |
| `DXOS_CORE_INTERNAL_URL` | địa chỉ lõi, mặc định `http://apisix:9081` |
| `DXOS_PUBLIC_BASE_URL` | gốc địa chỉ công khai, cho mã QR của trang truy xuất; giá trị sai bị bỏ qua và ghi một dòng log |

## Cài

```
./dxos install miniapps/dragon-fruit --htx BT
```

Không khai `pack`, nên bật theo HTX như `shrimp-farm`.

## Kiểm thử

```
cd miniapps/dragon-fruit && go vet ./... && go test ./...
```

- Không cần cơ sở dữ liệu: `Store` và `Core` là interface, test dùng bản giả trong bộ nhớ; câu SQL được kiểm bằng văn bản (hằng số, có tham số, `htx_code = $1`), và migration được kiểm rằng mọi bảng có `htx_code text NOT NULL`, mọi khoá ngoại bắt đầu bằng `htx_code`.
- `store_pg_test.go` chạy bản pgx trên Postgres thật khi đặt `DRAGON_TEST_DB_URL` (chỉ nhận `127.0.0.1` hoặc `localhost`). Mỗi test tạo một schema `df_test_<n>` và chạy mọi tệp trong `migrations/` theo thứ tự tên như `./dxos`, nên không cần chuẩn bị gì trước; dùng database bỏ đi được.
- Go chạy trong container tạm: `docker run --rm -v "$PWD":/src -w /src golang:1.27-alpine go test ./...`.
