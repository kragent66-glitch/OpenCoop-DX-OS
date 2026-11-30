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
├── phi.go                   # chốt chặn cách ly đa thị trường (hàm thuần, có test biên ngày)
├── pesticides.go logs.go prices.go intake.go
├── packing.go               # chốt chặn tách thị trường, cân bằng khối lượng, mã PUC/PHC (hàm thuần)
├── lots.go trace.go qr.go settings.go
├── templates/*.html         # html/template, tiếng Việt, không script
├── migrations/001_init.sql  # thị trường, PUC, PHC, vườn, đợt hoa, chong đèn
├── migrations/002_intake_phi.sql # thuốc, cách ly theo thị trường, nhật ký bất biến, loại quả, giá ngày, phiếu cân
├── migrations/003_packing_lots.sql # cài đặt HTX, mẻ đóng gói, phiếu trong mẻ, lô xuất, bộ đếm số lô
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
| `/manage/pesticides` | trưởng HTX, cán bộ | Danh mục thuốc (hoạt chất, đơn vị, thị trường cấm) và **thời gian cách ly riêng cho từng thị trường**. Ô chưa khai hiện "Chưa khai" |
| `/field/logs` | cả ba vai | Nhật ký canh tác (phun thuốc, bón phân, bao trái, tỉa cành, tưới), ngày làm từ 60 ngày trước tới hôm nay. **Không sửa, không xoá** (trigger của bảng từ chối `UPDATE` và `DELETE`): ghi nhầm thì thêm một dòng đính chính (`corrects_id`), mỗi dòng đính chính được một lần |
| `/manage/prices` | trưởng HTX, cán bộ | Loại quả (`G1`, `G2`, `G3`, `REJECT` theo khối lượng quả) và bảng giá theo ngày, thị trường, loại |
| `/intake/tickets` | trưởng HTX, cán bộ | Phiếu cân theo vườn, đợt, thị trường, loại, khối lượng. Qua **chốt chặn cách ly đa thị trường** rồi mới lưu; đơn giá chép cứng từ bảng giá ngày. Hủy phiếu cần lý do |
| `/intake/lots` | trưởng HTX, cán bộ | Đóng mẻ từ phiếu chưa đóng gói (một thị trường mỗi mẻ, khối lượng vào là tổng phiếu), tạo lô xuất cho từng mẻ, in tem. Phiếu đã vào mẻ không sửa, không hủy được (trigger của bảng) |
| `/intake/lots/<mã lô>/label` | trưởng HTX, cán bộ | Tem in: mã lô, thị trường, mã vùng trồng, mã cơ sở đóng gói, ngày đóng gói, khối lượng, số thùng và mã QR của trang công khai |
| `/manage/settings` | trưởng HTX, cán bộ xem; trưởng HTX sửa | Ngưỡng hao hụt đóng gói của HTX (mặc định 8%) |
| `/public/<HTX>/lot/<mã QR>` | công khai | Trang truy xuất: mã vùng trồng, đợt hoa, ngày thu, số vườn và số vườn có VietGAP, thuốc đã phun 120 ngày trước ngày thu cùng thời gian cách ly cho thị trường của lô, cơ sở đóng gói, chứng nhận có trong hồ sơ, kho lạnh, mã băm sự kiện và kết quả kiểm chuỗi, mã QR. Không tên hộ, không tên người, không giá mua |
| `/dashboards/overview` | trưởng HTX, cán bộ | Thẻ: vườn đang canh tác, tổng số trụ, đợt hoa chưa đóng, thu mua hôm nay (kg), phiếu cân hôm nay |

**Hộ của vườn.** Role của app không đọc được bảng lõi, nên `orchards.household_id` chỉ giữ mã hộ, không phải khoá ngoại. Danh sách và tên hộ đọc qua Hasura bằng token của chính người dùng (như `leaf-purchase`), chỉ cho trưởng HTX và cán bộ; nông hộ xem vườn nhưng không thấy vườn của ai. Lõi không trả lời thì trang hiện mã hộ và một dòng báo.

**Chứng nhận.** Trang không có script, nên trình duyệt gửi tệp cho app (`multipart/form-data`, tối đa 10 MB, đọc thẳng vào bộ nhớ vì gốc hệ tệp chỉ đọc); app nhận diện loại tệp từ chính nội dung (PDF, JPEG, PNG, WebP, không tin tên tệp), xin lõi `POST /files` rồi `PUT` nội dung vào `upload_url`. Tên tệp lưu là `puc-<mã>`, `phc-<mã>` hoặc `vietgap-<mã vườn>`, không dùng tên tệp của người dùng. App chỉ giữ `key`. Tải về: app hỏi `GET /files/status`; chỉ khi `clean` mới xin `POST /files/download-url` và chuyển người xem tới đó; `pending` báo đang quét, `quarantined` báo tệp bị cách ly. `upload_url` là địa chỉ công khai của kho tệp (`MINIO_PUBLIC_ENDPOINT` của web): container của app phải tới được địa chỉ đó, nếu không trang báo "Kho tệp của lõi chưa nhận tệp này".

**Màu.** Khung ngoài là Core Shell. Bên trong trang dùng `/dxos-app.css` chung (sáng và tối) cộng bảng màu thanh long của đặc tả, chỉ ở dạng viền: ruột trắng `#A3155A`, ruột đỏ `#8E1446`, vỏ vàng `#F2C230`, đủ ngày thu `#3F7A1F`, chốt chặn `#C2410C` luôn kèm biểu tượng ⛔. Chữ giữ màu của theme chung nên giữ được độ tương phản WCAG ở cả hai chế độ.

## Chốt chặn cách ly đa thị trường (đặc tả mục 3.1)

Khi lưu phiếu cho vườn `O`, thị trường `M`, ngày thu `H`, kho dữ liệu mở một giao dịch, khoá dòng vườn (`SELECT ... FOR UPDATE`; ghi nhật ký cũng khoá dòng này, nên một lần phun ghi cùng lúc không lọt qua), đọc mọi lần phun của `O` từ `H - 365` đến `H` (bỏ dòng đã có dòng đính chính, đọc dòng đính chính thay), giá đã công bố, rồi gọi hàm thuần `CheckPHI`. Phiếu bị từ chối **409** khi:

1. thuốc đã phun trong 365 ngày bị cấm ở `M`;
2. thuốc đã phun **chưa khai** thời gian cách ly cho `M` (thiếu dữ liệu thì không đoán);
3. `H < ngày phun + số ngày cách ly của M`. Thông báo nêu tên thuốc, thị trường và ngày sớm nhất được thu, ví dụ "Ngày sớm nhất được thu: 11/12/2026 (còn 11 ngày)".

Nhiều lần phun cùng chặn thì báo lý do giữ lâu nhất: cấm trước, thiếu dữ liệu sau, rồi lần chờ kết thúc muộn nhất. Ngày biên (`H` đúng bằng ngày phun cộng số ngày cách ly) được thu. Cùng vườn đó cân cho `VN` đã đủ ngày vẫn được nhận. Chưa công bố giá ngày cho loại và thị trường đó cũng là 409. Lỗi chặn hiện viền cam đỏ `#C2410C` và biểu tượng ⛔.

## Đóng gói, lô xuất và trang công khai (đặc tả mục 3.2 đến 3.5)

- **Tách thị trường.** `CreateBatch` khoá các phiếu đã chọn (`SELECT ... FOR UPDATE OF t`) và hàm thuần `CheckSegregation` từ chối 409 khi có phiếu đã hủy, đã nằm trong mẻ khác hoặc cân cho thị trường khác với thị trường của mẻ. `batch_tickets` có `UNIQUE (htx_code, ticket_id)` nên một phiếu chỉ vào một mẻ, kể cả khi hai mẻ được lưu cùng lúc.
- **Cân bằng khối lượng.** Khối lượng đầu vào là tổng các phiếu, không nhập tay. Thành phẩm lớn hơn đầu vào là 422 (bảng còn có `CHECK (kg_out <= kg_in)`). Hao hụt `(vào - ra) / vào` lớn hơn ngưỡng của HTX (mặc định 8%, đổi ở Cài đặt) thì phải có lý do, và trưởng HTX nhận thông báo qua `POST /notifications` của lõi.
- **Phiếu đã vào mẻ là cố định.** Trigger `intake_tickets_packed_fixed` từ chối sửa, hủy hay xoá phiếu đã vào mẻ; mẻ, phiếu trong mẻ và lô cũng không sửa, không xoá được.
- **Mã PUC và PHC.** `CreateLot` khoá mẻ, đọc thị trường, mã vùng trồng hiện tại của từng vườn có quả trong mẻ và cơ sở đóng gói, rồi gọi hàm thuần `CheckExportCodes`. Với thị trường cần mã vùng trồng, mọi vườn phải có mã có thị trường đó và còn hiệu lực ngày xuất; với thị trường cần mã cơ sở, cơ sở phải có thị trường đó và chưa hết hạn. Một vườn không đạt là chặn cả lô (409), thông báo nêu tên mọi vườn không đạt. Thị trường nội địa không cần mã.
- **Số lô và kiểm toán.** Lô có mã `DF-<HTX>-<YYYYMMDD>-<n>`, `n` lấy từ `lot_day_counters` bằng một upsert khoá dòng, nên hai lô tạo cùng lúc không trùng số. Mã vùng trồng và mã cơ sở được chép vào lô. Sự kiện `EXPORT_LOT_CREATED` (chủ thể `lot:<mã lô>`, không có người hay giá) được ghi vào chuỗi kiểm toán SHA-256 của lõi trong cùng giao dịch: ghi kiểm toán lỗi thì không có lô nào, và số lô không bị mất. Mẻ được ghi `PACKING_BATCH_CREATED` sau khi lưu (lỗi chỉ ghi log).
- **Trang công khai.** Địa chỉ là `/public/<HTX>/lot/<mã QR>`, mã QR là 128 bit ngẫu nhiên, nên không đoán được từ mã lô (mã lô đánh số tuần tự). Kết quả kiểm chuỗi được nhớ 60 giây (tối đa 500 lô) như `shrimp-farm`. Tem in và trang vẽ mã QR của chính địa chỉ đó khi có `DXOS_PUBLIC_BASE_URL`.

## Cấu hình

| Biến | Ý nghĩa |
| --- | --- |
| `DXOS_APP_GATEWAY_SECRET` | khoá của app (`./dxos` ghi vào tệp env); thiếu thì từ chối mọi request trừ `GET /healthz` |
| `DXOS_APP_DB_URL` | URL PostgreSQL của role `app_dragon_fruit`; app đặt `search_path` về schema của mình |
| `DXOS_CORE_INTERNAL_URL` | địa chỉ lõi, mặc định `http://apisix:9081` |
| `DXOS_PUBLIC_BASE_URL` | gốc địa chỉ công khai, cho mã QR của tem và trang truy xuất; thiếu thì không có mã QR, giá trị sai bị bỏ qua và ghi một dòng log |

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
