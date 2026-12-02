<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `rice-coop`: HTX lúa gạo, viết bằng Go

Plugin ngành thứ năm (chè, tôm, thanh long, vải thiều, lúa), cùng khuôn `shrimp-farm`: Go 1.27, `pgx/v5`, ảnh `FROM scratch`, schema riêng `app_rice_coop`, mọi bảng có `htx_code`. Đặc tả: [`docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md`](../../docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md), mục 4.5. Bản 0.1.0 gồm lược đồ, kho dữ liệu, luật, các trang, ảnh ống đo, kiểm toán và sự kiện (phần 1 và 2), cùng hành động có người duyệt, worker `season-watch`, kiểm `plot_awd`, bảng số liệu và dữ liệu mẫu `MX` (phần 3). Cần lõi `>=1.38.0` (dịch vụ `files`, `PUT /files/content`).

```
miniapps/rice-coop/
├── app.yaml                  # manifest: route theo vai, menu, thông tin cửa hàng
├── Dockerfile                # golang:1.27-alpine -> FROM scratch, uid 10001, không shell
├── main.go                   # chạy máy chủ, `healthcheck`, `seed-demo <HTX>`
├── server.go core.go         # chốt gateway, claim, vai trò; client gọi lõi (kiểm toán, sự kiện, tệp, hộ qua Hasura)
├── rules.go                  # luật thuần: cửa sổ ngày, lịch thời vụ, mã lô, sự kiện, kiểm giá trị
├── store.go                  # giao diện Store, bản pgx (mọi câu SQL ở đây), lỗi có kiểu
├── plots.go seasons.go inputs.go water.go lots.go format.go
├── agent.go dashboard.go     # hành động có người duyệt, worker season-watch, kiểm plot_awd, bảng số liệu
├── seed.go                   # `seed-demo MX`: dữ liệu mẫu của HTX MX
├── templates/*.html          # html/template, tiếng Việt, không script (CSP script-src 'none')
├── migrations/001_init.sql
└── *_test.go                 # go test ./...; store_pg_test.go cần RICE_TEST_DB_URL
```

## Route và vai

| Route | Vai | Việc |
|---|---|---|
| `GET /plots`, `POST /plots`, `POST /plots/{code}/deactivate` | xem: farmer, officer, manager; ghi: officer, manager | thửa ruộng, hộ, theo AWD, luân canh |
| `GET /seasons`, `POST /seasons`, `GET /seasons/{code}` | xem: 3 vai; ghi: officer, manager | vụ và khung xuống giống |
| `POST /seasons/{code}/plantings`, `POST /seasons/{code}/stages`, `POST /seasons/{code}/close` | officer, manager | gieo sạ (tạo sáu mốc), sửa ngày dự kiến và đánh dấu đã làm, đóng vụ |
| `GET/POST /inputs` | xem: 3 vai; ghi: officer, manager (mọi thửa), farmer (thửa của hộ mình) | nhật ký vật tư |
| `GET/POST /water`, `GET /water/{id}/photo` | xem: 3 vai; ghi: như `/inputs` | số đo AWD (form nhiều phần, ảnh tuỳ chọn), 14 ngày gần nhất |
| `GET/POST /lots` | officer, manager | lô thu hoạch |
| `GET /dashboards/overview` | officer, manager | bốn thẻ: thửa đang hoạt động; thửa AWD có số đo trong 7 ngày trên tổng thửa AWD; mốc thời vụ trong 7 ngày; kg thu của vụ đang mở |
| `GET /agent/season-watch` | agent | worker `season-watch` (mỗi 1440 phút): mốc chưa làm (trừ `SOWING`) của thửa đang hoạt động trong vụ mở, ngày dự kiến trong hôm nay đến hôm nay + 2, gợi ý `notify_stage_due` (tối đa 10, sớm nhất trước) |
| `GET /agent/checks/plot_awd?plot_code=` | actor (mọi vai của người gửi, cả kế toán) | `{ok, reason_vi}` theo ngày Việt Nam của `Requested-At` nếu đủ bốn header hợp lệ, không thì hôm nay: thửa có, còn hoạt động, theo AWD, chưa có số đo ngày đó; ngày của bản nháp ngoài [hôm nay − 3, hôm nay] cũng `ok: false`; với người gửi `farmer`, thửa phải thuộc hộ của người gửi; chỉ đọc, không khoá |
| `POST /agent/actions/record-water-level` | actor | ghi số đo `source = message` từ tin nhắn, xem dưới |
| `POST /agent/actions/notify-stage-due` | actor | nhắc mốc: báo tài khoản của hộ trước, rồi cán bộ và trưởng HTX |
| `GET /healthz` | không cần token | kiểm tra sống |

Mọi route đi qua gateway (`X-Dxos-App-Gateway`) và kiểm lại token và vai ở đây. Token của agent và của actor không dùng được ở các route người dùng.

## Cửa sổ ngày (ngày Việt Nam của đồng hồ máy chủ)

| Bản ghi | Khoảng ngày |
|---|---|
| Số đo AWD `measured_on` | [hôm nay − 3, hôm nay] |
| Vật tư `applied_on`, lô thu hoạch `harvested_on` | [hôm nay − 7, hôm nay] |
| Ngày sạ | bất kỳ từ năm 2000; lệch khung của vụ thì được ghi và trang cảnh báo, không chặn |

Ngoài khoảng, kể cả ngày tương lai, trang báo 400 với khoảng cho phép. Mọi ngày nhập vào phải từ năm 2000 trở đi.

## Vụ, gieo sạ và lịch thời vụ

- Khung xuống giống của vụ chỉ sửa được khi vụ chưa có gieo sạ nào; tên vụ sửa được luôn.
- Ghi gieo sạ (80 đến 150 ngày) tạo sáu mốc cùng lúc với ngày dự kiến: `SOWING` S, `TILLERING` S+20, `PANICLE` S+N−50, `FLOWERING` S+N−30, `RIPENING` S+N−15, `HARVEST` S+N. **Các hệ số này là quy ước thực hành mặc định, chưa kiểm từ nguồn chính thức.** Mốc `SOWING` được đánh dấu đã làm ngay vào ngày sạ nếu ngày sạ là hôm nay hoặc trước đó (ngày sạ ở tương lai thì chưa). Cán bộ sửa được ngày dự kiến và đánh dấu đã làm; ngày đã làm không ở tương lai. Thẻ "Mốc thời vụ trong 7 ngày" đếm các mốc chưa làm từ hôm nay đến hôm nay + 6, bỏ mốc `SOWING` như worker.
- Vụ `CLOSED` từ chối gieo sạ, vật tư và lô thu hoạch mới (409). Số đo AWD gắn với thửa nên không bị chặn. **Thửa ngừng** giữa vụ vẫn ghi được vật tư và lô của vụ đang chạy (cây còn ngoài đồng), nhưng **từ chối số đo AWD và từ chối gieo sạ mới** (trang gieo sạ chỉ liệt kê thửa đang hoạt động). Lưu lại một thửa đã ngừng sẽ bật lại thửa đó.

**Kiểm toán và sự kiện ghi vào lõi trước lúc plugin commit:** nếu lõi đã nhận mà commit sau đó lỗi (hoặc lời gọi lõi thứ hai trong cùng giao dịch lỗi), lõi giữ một mục kiểm toán cho lần ghi không xảy ra (đã biết, chấp nhận; thử lại dùng lại mã lô). Kiểm toán và sự kiện luôn ghi ở chế độ app (cooperative lấy từ token đã kiểm, khoá riêng của app), và người ghi nằm trong chi tiết dưới dạng mã (`recorded_by_sub`, `changed_by_sub`, không tên); gửi ảnh, xem trạng thái và tải ảnh cũng ở chế độ app (dịch vụ `files` nhận khoá của app và `X-Dxos-Htx`, nên client nào cũng dùng được, không riêng `nextjs-web`); chỉ việc đọc danh sách hộ dùng token người dùng (Hasura cần). Lõi từ chối ảnh bằng 4xx (quá lớn, sai loại) thì trang báo "thử lại cũng không được" và gợi ý ghi không kèm ảnh.

## Số đo AWD là bằng chứng

- Mỗi thửa theo AWD một số đo mỗi ngày (khoá `UNIQUE (htx_code, plot_code, measured_on)`): lần thứ hai trong ngày là 409 "Thửa {mã} đã có số đo ngày {ngày}".
- Mực nước từ −50 đến +50 cm so với mặt ruộng (âm là dưới mặt ruộng). Mỗi số đo ghi kiểm toán `AWD_RECORDED` (thửa, ngày, mức, khoá ảnh; không có tên người) trong cùng giao dịch: lõi không nhận thì không lưu gì (502).
- **Giới hạn của 0.1.0: số đo không sửa, không xoá được.** Ghi nhầm thì giá trị đó đứng nguyên (không có route và không có câu SQL nào sửa hay xoá, nhưng cơ sở dữ liệu chưa có bẫy chặn một người có quyền ghi thẳng). Plugin chỉ ghi số đo và ảnh; **không tính phát thải, không tính tín chỉ carbon.**
- Ảnh ống đo (tuỳ chọn, JPEG, PNG hoặc WebP, tối đa 10 MB): kiểm kích thước và byte đầu tệp (không tin tên tệp) trước khi gửi qua dịch vụ `files` của lõi (`POST /files`, `PUT /files/content`). Số đo vẫn được ghi khi ảnh chưa quét xong; trang ảnh hiện "Đang quét" hoặc "Bị cách ly" và chỉ cho tải khi đã sạch. Số đo bị từ chối (trùng ngày, ngoài khoảng, thửa không theo AWD hay không phải của hộ) thì ảnh không được gửi. Việc gửi ảnh có hạn 30 giây riêng (các cuộc gọi lõi khác 5 giây), nhưng web vẫn cắt một lời gọi app sau 10 giây. **Giới hạn còn lại: ảnh mồ côi.** Nếu lõi từ chối ghi kiểm toán (hoặc hai người ghi trùng ngày cùng lúc) sau khi ảnh đã gửi, số đo không được lưu nhưng ảnh đã quét nằm lại ở lõi, không có số đo nào trỏ tới; thử lại gửi một ảnh mới. Plugin chưa xoá được tệp đã gửi.

## Lô thu hoạch và sự kiện

- Mã lô `<mã thửa>-<YYMMDD>-<n>`, duy nhất trong HTX (`n` = số lớn nhất + 1, thử lại khi đụng khoá).
- Ghi lô đánh dấu mốc `HARVEST` của gieo sạ là đã làm, ghi kiểm toán `RICE_LOT_RECORDED` và phát sự kiện `harvest_lot.recorded` (`subject = harvest_lot:<mã>`, payload `{lot_code, season_code, plot_code, household_id, weight_kg}`, không tên, không tiền) trong cùng giao dịch. Cuộc gọi lõi trong giao dịch có hạn 2 giây riêng; quá hạn hay lõi từ chối thì 502 và không lưu gì. Thử lại sau lỗi commit có thể phát thêm một sự kiện cùng `subject`; nơi nhận bỏ trùng theo mã lô.

## Hành động có người duyệt

Cả hai hành động `risk: low`, `money: false`, **không có `food_safety`**: lúa không có khoá cách ly ở 0.1.0 (quyết định 15 của đặc tả), nên theo luật của Giai đoạn 3 chúng không bị ép luôn chờ người duyệt. Chỉ `notify_stage_due` (đề xuất của worker, `origins` mặc định) có thể tự chạy khi HTX bật chế độ tự vận hành; `record_water_level` có `origins: [user]`, bản nháp của người dùng không bao giờ tự chạy và luôn chờ người có quyền duyệt.

- `record_water_level` (người dùng nhắn "ruộng R1 nước âm 12 cm"): người gửi (`Requested-By`) là người ghi, người duyệt (header Acting) là `approved_by_sub`; thiếu người gửi thì 400. Ngày đo là ngày Việt Nam của `Requested-At`, ngoài [hôm nay − 3, hôm nay] thì 409. Người gửi `farmer` phải có thửa của hộ mình (xét lại trên dòng thửa đã khoá). Số đo đi qua cùng `AddReading` như form nên khoá duy nhất của ngày là người quyết cuối (409 nếu trùng ngày). Mực nước ngoài [−40, +30] bị từ chối ở bước guardrail và ở đây. Ảnh của đề xuất không chuyển vào số đo (hợp đồng actor chưa mang tệp). Kiểm toán `AWD_RECORDED` kèm `source`, `recorded_by_sub`, `approved_by_sub` (mã, không tên); lõi không nhận thì 502 và không lưu gì.
- `notify_stage_due` (từ worker; mỗi mốc chỉ được đề xuất cho tới khi đã gửi nhắc, cột `stages.reminded_on` của migration 002; đổi ngày dự kiến thì xoá dấu và được nhắc lại, nên tự vận hành không gửi cùng một lời nhắc ba ngày liền): `preview_vi` dùng nhãn ngày dd/mm/yyyy (`planned_on_vi`). Báo hộ trước (tài khoản của hộ, nếu có), rồi cán bộ và trưởng HTX; thông báo hộ lỗi thì 424 và chưa báo cán bộ.

## Số liệu quý cho trợ lý chiến lược (lõi ≥ 1.45.0)

App khai chỉ tiêu `harvest_kg` (kg, tăng là tốt, cộng dồn) trong `strategy:`. Lõi đọc `GET /internal/reads/quarter-figures?season=YYYY-Qn` qua relay đọc (chỉ token `dxos-apps-actor`, HTX trong `X-Dxos-Htx`, người đăng nhập nhận `403`) và nhận `{"figures": {"harvest_kg": số hoặc null}}`: tổng `weight_kg` của các lô thu hoạch có `harvested_on` trong quý. Quý là nửa mở `[ngày đầu 00:00 +07:00, ngày đầu quý sau)`; `null` khi quý không có dòng nào; `400` khi `season` thiếu hoặc sai khuôn. Không bao giờ đếm dòng của HTX khác.

## Dữ liệu mẫu

`rice-coop seed-demo MX` (chỉ chấp nhận mã `MX`: dữ liệu mang mã hộ `hh_mx_1..3` và tài khoản `farmer_mx`): thửa R1, R2 (AWD, hộ 1 và 2), R3, R4 (luân canh, ao A1, A2, hộ 3); vụ `HT26` đã đóng (một gieo sạ R1, mọi mốc đã làm, một lô 5.400 kg) và vụ `DX2627` mở với gieo sạ R1 (hôm nay − 12), R2 (hôm nay − 19, mốc đẻ nhánh ngày mai) và R3 (hôm nay − 5, mã vụ tôm `DX-2026`); 20 số đo AWD của R1, R2 từ hôm nay − 10 đến hôm nay − 1 (không có hôm nay) và bốn dòng vật tư. Chỉ ghi khi HTX chưa có thửa nào, nên chạy lại vào ngày khác không thêm gì. In `seed-demo MX: plots=4 plantings=4 readings=20 lots=1`, lần sau `seed-demo MX: nothing added`.

## Nông hộ và liên kết lúa–tôm

- Thửa gắn với một hộ (đọc qua Hasura bằng token người dùng); khi sửa một thửa, ô hộ mặc định "Giữ nguyên" (chọn "Bỏ gắn hộ" mới gỡ hộ, và việc gỡ được ghi kiểm toán); mỗi lần lưu mà lõi trả lời thì chép lại tài khoản của hộ. Lõi không trả lời thì hộ cũ giữ nguyên tài khoản và không đổi được hộ. Đổi hộ của thửa ghi kiểm toán `PLOT_HOUSEHOLD_CHANGED` trước, lõi không nhận thì không đổi.
- Nông dân chỉ ghi vật tư và số đo trên thửa có tài khoản hộ là của mình; kiểm lại trên dòng thửa đã khoá.
- Thửa `RICE_SHRIMP` hiện "Luân canh với ao {mã}" và liên kết `/apps/shrimp-farm/ponds/{mã}`. Liên kết chỉ mở được khi HTX có bật `shrimp-farm`. Plugin không đọc bảng nào của `shrimp-farm` và không kiểm mã ao.

## Nâng cấp và lùi

Bản 0.1.0 chỉ thêm: không migration lõi, không khoá manifest mới. Bật: `./dxos install miniapps/rice-coop --htx <HTX>`. Lùi: `./dxos remove rice-coop` (giữ schema) hoặc `--purge` (xoá schema riêng); dòng kiểm toán và `core.outbox` không bao giờ bị xoá.

## Chạy test

`cd miniapps/rice-coop && go vet ./... && go test ./...`. Các test PostgreSQL thật (`TestPG*`) chạy khi có `RICE_TEST_DB_URL` trỏ tới `127.0.0.1` hoặc `localhost`; CI chạy chúng trong `scripts/db-integration.sh`.
