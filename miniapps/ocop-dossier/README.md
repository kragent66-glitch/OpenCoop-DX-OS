<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `ocop-dossier`: hồ sơ OCOP

Cán bộ HTX gom giấy tờ minh chứng và làm nháp điểm tự chấm theo ba phần A (40), B (25), C (35) của bộ tiêu chí OCOP; trưởng HTX chốt bảng điểm và đánh dấu hồ sơ hoàn tất. App chỉ đọc số liệu của HTX từ lõi (số hộ, thửa, diện tích, lô, mã QR), không sửa gì ở lõi. Định hướng sản phẩm: `docs/specs/` của repo nguồn; cách viết một mini-app: `docs/miniapps.md`.

Điểm và hạng sao là bảng tự đánh giá nội bộ giúp HTX chuẩn bị minh chứng, không phải giấy chứng nhận hay kết quả thẩm định chính thức của Hội đồng đánh giá, phân hạng sản phẩm OCOP các cấp. Bộ tiêu chí con (phiên bản `qd-26-2026`) là mẫu, cần đối chiếu văn bản gốc QĐ 26/2026/QĐ-TTg trước khi nộp.

## Trang

| Đường dẫn (dưới `/apps/ocop-dossier`) | Ai vào | Nội dung |
| --- | --- | --- |
| `/` | `officer`, `manager` | Các hồ sơ của HTX (mới nhất trước): sản phẩm, loại, hạn nộp và số ngày còn lại, điểm, hạng sao, minh chứng `x/y`, trạng thái (Nháp, Đã chốt điểm, Đã hoàn tất) |
| `/dossiers/new` | `officer`, `manager` | Tạo hồ sơ: tên sản phẩm, loại hồ sơ, hạn nộp (30/04 hoặc 30/10 kế tiếp); tạo luôn 9 dòng giấy tờ |
| `/dossiers/<id>/evidence` | `officer`, `manager` | Khối A: số liệu từ lõi (và ảnh đã chốt cạnh số hiện tại); khối B: từng giấy tờ (có, số giấy, ngày cấp, ngày hết hạn, ghi chú, còn hạn, sắp hết hạn, hết hạn); câu chuyện sản phẩm |
| `POST /dossiers/<id>/snapshot`, `/documents/<key>`, `/story` | `officer`, `manager` | Chốt ảnh số liệu, lưu giấy tờ, lưu câu chuyện |
| `POST /dossiers/<id>/documents/<key>/scans` | `officer`, `manager` | Tải bản scan của một giấy tờ (multipart, ô `scan`) |
| `/dossiers/<id>/scans/<mã>`, `POST .../delete` | `officer`, `manager` | Xem ảnh scan (JPEG) hoặc tải tệp PDF (luôn là tệp tải về); xoá bản scan |
| `/dossiers/<id>/score` | `officer`, `manager` | Ba phần A, B, C, mỗi phần một bảng và một form: gợi ý và lý do, trạng thái minh chứng, ô chọn điểm và ghi chú cho từng tiêu chí; `POST /dossiers/<id>/score/part/<A|B|C>` lưu cả phần trong một transaction (chọn "Chưa chấm" thì xoá dòng; một ô sai thì không lưu gì và trả 400 giữ giá trị đã gõ) |
| `POST /dossiers/<id>/lock`, `/unlock`, `/finalise` | `manager` | Chốt bảng tự chấm, mở lại, đánh dấu hồ sơ hoàn tất (cán bộ nhận 403) |
| `/dossiers/<id>/gaps` | `officer`, `manager` | Lỗ hổng theo mức cao và vừa, liên kết in, CSV, JSON; trưởng HTX đánh dấu hoàn tất |
| `/dossiers/<id>/print` | `officer`, `manager` | Bản tóm tắt A4 để in (mở ngoài khung): bảng A, B, C, giấy tờ, số liệu, lời miễn trừ, chỗ ký |
| `/dossiers/<id>/export.csv`, `/export.json` | `officer`, `manager` | Tải bảng điểm và giấy tờ (CSV UTF-8 có BOM) hoặc toàn bộ hồ sơ (JSON) |

Thanh tab trong hồ sơ: Minh chứng, Tự chấm điểm, Lỗ hổng và xuất hồ sơ. Mọi thao tác ghi là `POST` và trả 303 về một trang dưới `/apps/ocop-dossier/`; lỗi nhập báo ngay dưới ô (trang 400, giữ giá trị đã gõ).

## Quy tắc

- Hạng sao: dưới 50 điểm chưa đủ ngưỡng, 50 đến 69 là 3 sao, 70 đến 89 là 4 sao, từ 90 là 5 sao. Tiêu chí chưa chấm tính 0 điểm.
- Giấy tờ còn hạn khi đã có và (không có ngày hết hạn hoặc ngày hết hạn từ hôm nay trở đi); sắp hết hạn khi còn hạn và hết trong 60 ngày. Trạng thái minh chứng của tiêu chí: Đủ, Sắp hết hạn, Thiếu minh chứng, hoặc "—" khi tiêu chí không gắn giấy tờ.
- Gợi ý điểm theo quy tắc cố định trong `criteria.py` và `scoring.py`; dùng ảnh số liệu nếu đã chốt, nếu không thì số hiện tại từ lõi. Không đọc được số liệu thì không gợi ý. Điểm cuối cùng do người dùng xác nhận.
- Bảng điểm đã chốt: ghi điểm trả 409 "Bảng điểm đã chốt". Hồ sơ đã hoàn tất (chỉ chốt rồi mới hoàn tất được): mọi thao tác ghi, kể cả mở lại bảng điểm, trả 409 "Hồ sơ đã hoàn tất, chỉ xem".
- Mã hồ sơ của HTX khác trả 404 ở mọi trang và mọi thao tác. Nông hộ không vào được app (403).

## Bản scan giấy tờ

- Mỗi giấy tờ Khối B có tối đa 5 bản scan. Thêm hoặc xoá được khi hồ sơ chưa hoàn tất; hồ sơ đã hoàn tất thì chỉ xem.
- Ảnh JPEG, PNG, WebP (nhận theo nội dung tệp, không theo đuôi), tối đa 8 MB; JPEG tối đa khoảng 25 triệu điểm ảnh, PNG và WebP 13 triệu (kiểm tra từ phần đầu tệp, trước khi giải nén). App mở ảnh bằng Pillow, xoay theo EXIF, thu về cạnh dài tối đa 2000 px (đủ đọc chữ nhỏ trên giấy chứng nhận) và lưu lại dạng JPEG không có metadata, nên thông tin vị trí GPS của điện thoại bị xoá.
- Tệp PDF (bắt đầu bằng `%PDF-`) tối đa 5 MB, giữ nguyên như khi tải lên và chỉ phục vụ dạng tệp tải về (`content-disposition: attachment`), không bao giờ mở bên trong trang.
- Thân request lớn hơn 9 MB bị từ chối 413 ngay từ `content-length`.
- Trang Lỗ hổng thêm mức vừa "đã đánh dấu có nhưng chưa tải bản scan"; bản in có cột "Bản scan" (số tệp). Tệp scan không đi vào CSV hay JSON.

## Đọc chữ trên bản scan

- Sau khi tải một bản scan (và khi bấm "Đọc lại", `POST /dossiers/<id>/scans/<mã>/read`), app đọc chữ bằng Tesseract (mạng nơ-ron LSTM, dữ liệu tiếng Việt) ngay trong container; PDF có lớp chữ đọc bằng `pdftotext`, PDF ảnh thì dựng 2 trang đầu bằng `pdftoppm` rồi đọc. Ảnh và chữ không rời khỏi app. Việc đọc chạy nền, tối đa 45 giây, một việc nặng một lúc; trang tải lên chờ 3 giây, trang giấy nhiều chữ thì báo "đang đọc" và người dùng tải lại trang. Ảnh được thu về 1600 px, trang PDF dựng ở 1800 px dù khổ giấy khai bao nhiêu, và mỗi công cụ bị giới hạn 200 MB bộ nhớ.
- Số giấy, ngày cấp, ngày hết hạn được nhặt bằng quy tắc cố định (`reading.py`), không đoán bằng mô hình ngôn ngữ: chỉ lấy khi từ khoá đứng ngay trước nói rõ ("Số:", "cấp ngày", "có hiệu lực đến", "từ ngày … đến ngày …", "hiệu lực 3 năm", dòng ngày ký). Mã số thuế, số điện thoại, ngày trong văn bản pháp luật được dẫn, ngày trên căn cước, ngày sinh, ngày đăng ký kinh doanh, ngày điều chỉnh và hạn sử dụng sản phẩm bị bỏ qua. Ba giá trị điền sẵn luôn lấy từ cùng một bản scan.
- Kết quả được **điền sẵn vào ô trống** của form giấy tờ, kèm nhãn "Đọc từ bản scan"; giá trị đã lưu không bị thay, chỉ báo "Khác với đã lưu". Không có gì được lưu cho đến khi người dùng bấm "Lưu giấy tờ".
- Đã thử với giấy chứng nhận mẫu dựng trên máy (rõ, hơi nghiêng và mờ, PDF ảnh), chưa thử với ảnh chụp giấy thật. Chữ viết tay, ảnh tối, chụp lệch nhiều hoặc con dấu đè chữ có thể đọc sai: luôn đối chiếu với giấy.

## Trợ lý AI

AI chỉ nhắc việc và soạn nháp; người dùng duyệt, sửa và chấm điểm.

- **Khối "Trợ lý AI gợi ý"** ở trang Minh chứng và trang Lỗ hổng: nhắc hạn nộp (trong 45 và 15 ngày, khi bảng điểm chưa chốt), giấy tờ đã hết hạn hoặc hết trong 60 ngày, chưa có câu chuyện sản phẩm, giấy tờ đã đánh dấu có mà chưa tải scan.
- **Soạn nháp câu chuyện** (`POST /dossiers/<id>/story/draft`): gửi mô hình ngôn ngữ của nền tảng (qua gateway, bằng token của người dùng, chờ tối đa 7 giây) tên sản phẩm, tên HTX, số hộ, số thửa, diện tích. Câu trả lời bị bỏ nếu quá ngắn hoặc quá dài, có con số không nằm trong số liệu đã gửi, hoặc nói tới giá, thuốc, chữa bệnh, chứng nhận, số sao OCOP; khi đó (hoặc khi mô hình không trả lời) app dựng khung câu chuyện từ số liệu với các chỗ trong ngoặc để điền. Bản nháp hiện trong ô soạn, chỉ vào hồ sơ khi bấm "Lưu câu chuyện".
- **Đề xuất cho trợ lý nền tảng** (`/agent/suggestions`, vai `agent`): các nhắc hạn và nhắc giấy tờ của mọi hồ sơ chưa chốt, tối đa 10. Hành động `dossier.remind` (cán bộ hoặc trưởng HTX duyệt) thêm việc vào danh sách "Việc đã duyệt cần làm" của hồ sơ; app kiểm tra lại quy tắc lúc chạy, từ chối nếu không còn đúng hoặc đã có.

## Dữ liệu và mạng

- Bảng `dossiers`, `documents`, `scores`, `scans`, `reminders` trong schema `app_ocop_dossier` (`migrations/001_init.sql` đến `006_reading_pending.sql`), đều có `htx_code`; mọi truy vấn lọc theo `htx_code` của token. Khoá ngoại gồm cả `htx_code`.
- App đọc `DXOS_APP_DB_URL`; tối đa 8 kết nối cùng lúc, yêu cầu HTTP chờ quá 2 giây thì trả 503 "Hệ thống đang bận". Luồng OCR nền chờ tối đa 15 giây để ghi kết quả.
- Số liệu lõi lấy từ `http://apisix:9081/api/data/graphql` bằng header `Authorization` và vai trò của người dùng, hết giờ sau 5 giây, và luôn đọc trước khi mở kết nối database. Cán bộ và trưởng HTX không có quyền aggregate nên app lấy các dòng rồi tự đếm. Ba truy vấn độc lập (HTX, hộ và thửa, lô); nhóm nào lỗi thì các dòng của nhóm đó hiện "Chưa đọc được từ lõi" và trang vẫn mở.
- Ảnh số liệu chỉ lưu số đếm tổng hợp (số hộ, thửa, diện tích, lô), không lưu dữ liệu cá nhân của nông hộ.
- Giao diện: `/dxos-app.css`, không JavaScript, `?theme=light|dark` đi theo mọi link, form và chuyển hướng. Ngày `dd/mm/yyyy`, giờ Việt Nam (UTC+7).

## Giới hạn hiện tại

- Bộ tiêu chí con là mẫu, cần đối chiếu văn bản gốc QĐ 26/2026/QĐ-TTg trước khi nộp.
- Chưa có liên kết chỉ đọc cho thẩm định viên bên ngoài.
- Gợi ý của trợ lý nền tảng cần `dxos-agent` và `./dxos apps actor enable`; soạn nháp bằng AI cần mô hình ngôn ngữ đang chạy (không có thì dùng khung soạn sẵn).
- Lõi chưa mở quyền đọc `processing_batches`, `lot_certificates`, `htx_certificates` cho `manager` và `officer`, nên chưa lấy được mẻ sao sấy và chứng nhận của lô.
- Chưa có app `tea-cupping` (điểm cảm quan) và `workshop-hygiene` (sổ vệ sinh xưởng, hiệu chuẩn cân), nên tiêu chí C1 chưa có gợi ý.

## Kiểm thử

Cần Docker và image `opentea-dx-os/postgres:local`:

```
cd miniapps/ocop-dossier
python -m pip install -r requirements-dev.txt
python -m pytest tests -q -W error
```

## Cài, gỡ

```
./dxos install miniapps/ocop-dossier
./dxos remove ocop-dossier            # giữ schema và dữ liệu
./dxos remove ocop-dossier --purge    # xoá cả schema app_ocop_dossier và role
```
