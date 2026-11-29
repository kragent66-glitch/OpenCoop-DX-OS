<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `tea-cupping`: sổ thử nếm trà

Cán bộ và trưởng HTX cùng chấm cảm quan trà cho từng lô theo bốn chỉ tiêu của TCVN 3218 (Ngoại hình, Màu nước, Mùi, Vị), có chế độ chấm mù. Trưởng HTX xem bảng tổng hợp, chốt phiên và phát hành phiếu kết quả cho khách mua qua liên kết hoặc mã QR; xã viên chỉ thấy lô của mình đạt hay chưa đạt khi HTX bật chia sẻ. Cách viết một mini-app: `docs/miniapps.md`.

Thang phân loại và hệ số theo định hướng sản phẩm, cần đối chiếu văn bản TCVN 3218 hiện hành trước khi dùng cho hồ sơ chính thức. Các trang chấm, tổng hợp, in và công khai đều có nhãn "Mẫu" kèm câu này.

## Trang

| Đường dẫn (dưới `/apps/tea-cupping`) | Ai vào | Nội dung |
| --- | --- | --- |
| `/` | `officer`, `manager` | "Lô chưa có phiếu thử nếm" (lô của lõi chưa có phiên, mới nhất trước, tối đa 20, nút Tạo phiên) và "Các phiên thử nếm" với bộ lọc `status` (`cho`, `dang`, `chot`), `grade` (`tot`, `kha`, `dat`, `kem`, `hong`), `product`, `from`, `to` |
| `/sessions/new` | `officer`, `manager` | Chọn lô (`?lot=` chọn sẵn) và điều kiện pha; `POST` tạo phiên |
| `/sessions/<id>` | `officer`, `manager` | Phiếu chấm của tôi: bốn khối, mỗi khối chín nút điểm 1,0 đến 5,0 và các thẻ mô tả; danh sách phiếu của mọi người (ẩn khi chấm mù chưa chốt) |
| `/sessions/<id>/card`, `/card/delete` | `officer`, `manager` | Lưu hoặc xoá phiếu của chính mình (`POST`); phiên đã chốt trả 409 |
| `/sessions/<id>/panel` | `officer`, `manager` | Tổng hợp hội đồng: điểm từng người, trung bình, độ lệch, cờ "Cần thảo luận lại", tổng D, xếp loại, cảnh báo tụt điểm. Chấm mù chưa chốt: cán bộ chỉ thấy số phiếu, trưởng HTX thấy đủ |
| `/sessions/<id>/lock`, `/unlock` | `manager` | Chốt phiên kèm nhận xét; mở lại (409 khi đã phát hành) |
| `/sessions/<id>/sheet` | `officer`, `manager` | Xem phiếu kết quả sau khi chốt; trưởng HTX phát hành (`/publish`), thu hồi (`/unpublish`), bật chia sẻ cho xã viên (`/share`); liên kết công khai và mã QR |
| `/sessions/<id>/print` | `officer`, `manager` | Phiếu A4 để in và ký, không hiện tên người chấm |
| `/trend`, `/trend.csv?product=` | `officer`, `manager` | Biểu đồ đường điểm D của 10 phiên đã chốt gần nhất của một sản phẩm (SVG vẽ ở server), bảng và tệp CSV |
| `/mine` | `farmer` | Lô có thửa của xã viên: "Đạt yêu cầu" hoặc "Chưa đạt" khi HTX chia sẻ, ngược lại "Chưa có kết quả chia sẻ" |
| `/public/<htx>/phieu/<mã>` | công khai | Phiếu kết quả đã phát hành, chỉ đọc; chưa phát hành, đã thu hồi hay sai mã đều trả 404 |
| `/sessions/<id>/photos` | `officer`, `manager` | Tải ảnh lên (`POST`, multipart); `/photos/<ảnh>` xem ảnh; `/photos/<ảnh>/delete` xoá (người tải lên hoặc trưởng HTX, phiên chưa chốt) |
| `/sessions/<id>/describe`, `/flavor` | `manager` | Nhờ AI gợi ý đoạn mô tả hương vị (bản nháp); lưu đoạn mô tả đã duyệt lên phiếu |
| `/public/<htx>/phieu/<mã>/anh/<ảnh>` | công khai | Ảnh mẫu (cánh khô, nước, bã) của phiếu đã phát hành; không bao giờ là ảnh scan phiếu giấy |
| `/agent/suggestions` | vai `agent` (route riêng do gateway sinh) | Gợi ý cho trợ lý AI của nền tảng, xem "Gợi ý AI" |
| `/agent/actions/session-create`, `/session-recheck` | `dxos-apps-actor` thay người duyệt | Chạy đề xuất đã được duyệt |

Mọi thao tác ghi là `POST` và trả 303 về một trang dưới `/apps/tea-cupping/`. Lỗi nhập báo ngay dưới ô và giữ giá trị đã gõ (400).

## Quy tắc chấm điểm

| Chỉ tiêu | Hệ số | Điểm thô | Tối đa sau hệ số |
| --- | ---: | ---: | ---: |
| Ngoại hình | 1,0 | 1,0 đến 5,0, bước 0,5 | 5,0 |
| Màu nước | 0,6 | 1,0 đến 5,0, bước 0,5 | 3,0 |
| Mùi | 1,2 | 1,0 đến 5,0, bước 0,5 | 6,0 |
| Vị | 1,2 | 1,0 đến 5,0, bước 0,5 | 6,0 |
| Tổng | 4,0 | | 20,0 |

- Điểm thô lưu dạng nửa điểm nguyên (`2` đến `10`), tính bằng `Decimal`. Tổng `D` là tổng điểm trung bình từng chỉ tiêu nhân hệ số, giữ nguyên giá trị đúng; chỉ khi hiển thị hoặc xếp loại mới làm tròn half-up một chữ số lẻ.
- Xếp loại theo `D` đã làm tròn: từ 18,2 là Tốt; từ 15,2 là Khá; từ 11,3 là Đạt; từ 7,3 là Kém; dưới đó là Hỏng. Kém và Hỏng hiện hộp đỏ "Ứng dụng chỉ cảnh báo. Việc giữ, phân loại lại hay huỷ lô do trưởng HTX quyết định trong hệ thống lõi."
- Hội đồng: độ lệch = điểm cao nhất trừ thấp nhất của một chỉ tiêu; lớn hơn 1,0 thì đánh dấu "Cần thảo luận lại". Đúng 1,0 chưa đánh dấu.
- Thẻ mô tả cố định theo từng chỉ tiêu (tối đa 12 thẻ mỗi phiếu); khoá lạ bị từ chối với 400.
- Cảnh báo tụt điểm là quy tắc cố định, không phải AI: khi điểm Mùi hoặc Vị của phiên đã chốt thấp hơn trung bình đúng 3 phiên đã chốt trước đó của cùng sản phẩm từ 1,0 trở lên.
- Một người một phiếu mỗi phiên (lưu lại là cập nhật). Người chấm là `officer` hoặc `manager`, nhận diện bằng `sub` của token, hiện bằng `name`.
- Phiên đã chốt không sửa được phiếu; phiên đã phát hành không mở lại được, phải thu hồi phiếu trước. Thu hồi giữ nguyên mã, phát hành lại dùng lại mã cũ.
- AI không bao giờ chấm điểm thay người; app không khoá hay huỷ lô trong lõi và không lưu giá hay chiết khấu.

## Dữ liệu và mạng

- Bảng `sessions`, `cards` và `photos` trong schema `app_tea_cupping` (`migrations/001_init.sql`, `002_ai_photos.sql`), đều có `htx_code`; mọi truy vấn lọc theo `htx_code` của token, riêng trang công khai lọc theo `htx_code` trong URL cùng mã phiếu và `published_at IS NOT NULL`.
- App đọc `DXOS_APP_DB_URL`; tối đa 8 kết nối cùng lúc, chờ quá 2 giây thì trả 503 "Hệ thống đang bận".
- Lô và tên HTX lấy từ `http://apisix:9081/api/data/graphql` bằng header `Authorization` và `x-hasura-role` của chính người dùng, hết giờ sau 5 giây, và luôn gọi trước khi mở kết nối database. Lõi lỗi thì trang vẫn hiện, kèm "Chưa đọc được danh sách lô từ lõi."
- Giao diện: `/dxos-app.css` cùng một tệp `/assets/cupping.<băm>.css` cho các trang của cán bộ (nút điểm, biểu đồ, khổ A4); trang xã viên và trang công khai chỉ dùng `/dxos-app.css`. Không JavaScript, `?theme=light|dark` đi theo mọi link, form và chuyển hướng. Ngày `dd/mm/yyyy`, giờ Việt Nam (UTC+7), số thập phân dùng dấu phẩy.
- Mã QR là SVG nhúng, vẽ ở server bằng thư viện `segno` (thuần Python, không script).

## Gợi ý AI

AI chỉ đề xuất và viết lại; con người duyệt và chấm điểm.

- **Nhắc chấm lô mới** (`session.create`, người duyệt: cán bộ hoặc trưởng HTX). Mỗi 30 phút `dxos-agent` gọi `/agent/suggestions`. App đọc lô của HTX bằng token của agent (vai `agent` chỉ thấy `id`, `status`, `created_at`, không thấy mã lô) và gợi ý cho mọi lô tạo trong 14 ngày gần đây mà chưa có phiên: kiểm tra "trước đóng túi" nếu lô đã sẵn sàng hoặc đã in QR, "đầu mẻ sao" nếu lô còn nháp. Khi được duyệt, app tạo phiên với điều kiện pha mặc định, người tạo là người duyệt (tên "Trợ lý AI (đã duyệt)"). Token thực thi không đọc được lõi nên mã lô và sản phẩm để trống (trang hiện "Lô chưa đọc tên"); trang chủ của cán bộ đọc danh sách lô và tự điền lại. Phiên chưa có mã lô không phát hành được phiếu. Hai lần duyệt cùng lúc cho một lô chỉ tạo một phiên.
- **Chấm lại khi tụt điểm** (`session.recheck`, chỉ trưởng HTX duyệt). Phiên đã chốt trong 30 ngày có điểm Mùi hoặc Vị thấp hơn trung bình 3 phiên trước cùng sản phẩm ít nhất 1 điểm (cùng quy tắc với cảnh báo ở bảng tổng hợp), và lô chưa có phiên mới hơn. Khi được duyệt, app tạo phiên "Kiểm tra định kỳ lưu kho" cho cùng lô, cùng điều kiện pha; nếu lô đã có phiên tạo sau phiên bị tụt điểm thì trả 409.
- Tối đa 10 gợi ý mỗi lần, gợi ý tụt điểm đứng trước. Lõi lỗi thì vẫn trả gợi ý tụt điểm.
- **Mô tả hương vị trên phiếu.** Ở thẻ Phiếu kết quả, trưởng HTX bấm "Gợi ý bằng AI". App gửi mô hình ngôn ngữ của nền tảng (`/api/ai/llm/v1/chat/completions` qua gateway, bằng token của trưởng HTX, chờ tối đa 7 giây) tên sản phẩm, xếp loại, mức của từng chỉ tiêu bằng chữ (rất tốt, tốt, trung bình, kém; không có con số) và các thẻ cảm quan người chấm đã chọn. Câu trả lời bị bỏ nếu rỗng, dưới 40 hoặc trên 800 ký tự, có chữ số, hoặc nói tới giá, thuốc hay chữa bệnh; khi đó (hoặc khi mô hình không trả lời) app soạn đoạn mô tả từ thẻ cảm quan. Đoạn này là bản nháp, chỉ lên phiếu (xem trước, in, công khai) khi trưởng HTX sửa và bấm "Lưu mô tả". Mở lại phiên thì xoá đoạn mô tả, vì điểm có thể đổi.

## Ảnh mẫu và ảnh scan phiếu

- Bốn loại: cánh trà khô, nước trà, bã trà, ảnh scan phiếu chấm giấy. Tối đa 6 ảnh một phiên; thêm hoặc xoá khi phiên chưa chốt.
- Nhận JPEG, PNG, WebP (nhận theo nội dung tệp, không theo đuôi), tối đa 8 MB (thân request lớn hơn bị từ chối 413 ngay từ `content-length`) và tối đa khoảng 25 triệu điểm ảnh với JPEG (13 triệu với PNG, WebP), kiểm tra từ phần đầu tệp trước khi giải nén, để một tệp nhỏ không bung ra hàng GB bộ nhớ. App mở ảnh bằng Pillow, xoay theo EXIF, thu về cạnh dài tối đa 1600 px và lưu lại dạng JPEG không có metadata, nên thông tin vị trí GPS của điện thoại bị xoá. Ảnh lưu trong bảng `photos` của app (container của app chỉ đọc, không có thư mục ghi).
- Ảnh scan phiếu giấy chỉ dùng trong HTX (phiếu của tôi, bảng tổng hợp). Phiếu A4 và trang công khai chỉ hiện ảnh mẫu.
- Chấm mù chưa chốt: ảnh scan phiếu giấy của người khác bị ẩn (cả trang lẫn đường dẫn ảnh trả 404), vì ảnh đó lộ điểm. Chỉ người tải lên và trưởng HTX thấy.

## Biến môi trường

| Biến | Ý nghĩa |
| --- | --- |
| `LLM_MODEL` | Tên mô hình gửi tới `/api/ai/llm`, mặc định `qwen2.5:0.5b` (giống chatbot của web). |
| `PUBLIC_BASE_URL` | Địa chỉ gốc công khai của hệ thống, ví dụ `https://hub.htx-example.vn` (không có dấu `/` cuối). Có biến này thì trang phiếu kết quả và bản in hiện liên kết đầy đủ và mã QR. Không có thì chỉ hiện đường dẫn tương đối `/apps/tea-cupping/public/<htx>/phieu/<mã>` và dòng "Cần cấu hình PUBLIC_BASE_URL để in mã QR". |

## Xuất cho hồ sơ OCOP

`/trend.csv?product=<sản phẩm>` tải xu hướng điểm của 10 phiên đã chốt gần nhất (UTF-8 có BOM, cột: ngày, mã lô, sản phẩm, bốn điểm trung bình, tổng D, xếp loại). Tệp này là dữ liệu mà `ocop-dossier` Phần C sẽ dùng sau này; hiện chưa có liên thông tự động.

## Thang điểm và nhận xét

Mỗi chỉ tiêu có mô tả cho 1 đến 5 điểm (`levels` trong `tcvn.py`). Phiếu chấm có khối đóng "Thang điểm ..." để đối chiếu khi chấm. Điểm đơn hoặc điểm trung bình được làm tròn half-up đến điểm nguyên gần nhất (3,5 thành 4) rồi hiện lời nhận xét tương ứng: ở danh sách phiếu, bảng tổng hợp, phiếu kết quả (xem trước, in A4, công khai). Trang xã viên không hiện nhận xét: xã viên chỉ thấy "Đạt yêu cầu" hoặc "Chưa đạt". Lời mô tả là mẫu, cần đối chiếu TCVN 3218 hiện hành.

## Giới hạn hiện tại

- Chưa chỉ định trước hội đồng chấm: mọi cán bộ và trưởng HTX đăng nhập đều chấm được phiên đang mở.
- Chưa đọc mẻ sao sấy (`processing_batches`, `processing_batch_outputs`, `lot_batch_sources`) từ lõi: cần mở quyền `select` cho `manager` và `officer` ở Hasura. Tạm thời mã mẻ là ô nhập tay.
- Gợi ý AI cần nền tảng bật `dxos-agent` và `./dxos apps actor enable`; mô tả hương vị cần mô hình ngôn ngữ đang chạy (không có thì dùng đoạn soạn từ thẻ).
- Chưa tự động liên thông với `ocop-dossier` và huy hiệu trên `tea-shop` (hiện chỉ có CSV xu hướng).
- Danh sách lô cần chấm lấy tối đa 200 lô mới nhất của lõi.

## Kiểm thử

Cần Docker và image `opentea-dx-os/postgres:local`:

```
cd miniapps/tea-cupping
python -m pip install -r requirements-dev.txt
python -m pytest tests -q -W error
```

## Cài, gỡ

```
./dxos install miniapps/tea-cupping
./dxos remove tea-cupping            # giữ schema và dữ liệu
./dxos remove tea-cupping --purge    # xoá cả schema app_tea_cupping và role
```
