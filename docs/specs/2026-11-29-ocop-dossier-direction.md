<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->

# Định hướng sản phẩm — `ocop-dossier` (Hồ sơ & Tự chấm điểm OCOP 3–5 sao)

- **Trạng thái:** Định hướng sản phẩm (Product Direction) — chưa bước vào lập kế hoạch mã nguồn.
- **Loại ứng dụng:** Tier-3 Mini-App (`dxos/v1`), render HTML từ server qua `appkit` (CSP `script-src 'none'`), chạy trong ranh giới tenant theo từng Hợp tác xã (HTX).
- **Mốc pháp lý tham chiếu:** Bộ tiêu chí đánh giá, phân hạng sản phẩm OCOP theo **Quyết định 26/2026/QĐ-TTg (22/05/2026)** (kế thừa và cập nhật trực tiếp khung 3 phần 100 điểm từ **Quyết định 148/QĐ-TTg** và 1489/2025/QĐ-TTg) cùng **TCVN 11892-1:2026** (VietGAP trồng trọt).

---

## 1. Mục tiêu sản phẩm & Vấn đề giải quyết

Mỗi HTX chè tại Thái Nguyên đều hướng tới chứng nhận **OCOP 3–4–5 sao** để nâng giá bán, mở rộng kênh siêu thị/xuất khẩu và tiếp cận chính sách hỗ trợ địa phương. Tuy nhiên thực tế làm hồ sơ giấy rất nặng:

- Minh chứng nằm rải rác: diện tích vùng nguyên liệu ở sổ thửa, chứng nhận VietGAP ở tủ hồ sơ, sản lượng mẻ sao và mã QR lô hàng ở sổ sản xuất, bao bì và câu chuyện sản phẩm ở file rời.
- Ban chủ nhiệm không tự ước lượng được hồ sơ đang được khoảng bao nhiêu điểm, thiếu giấy tờ nào trước 2 đợt nộp hồ sơ định kỳ hằng năm (cấp xã đề nghị trước **30/04** và **30/10**).
- Mỗi lần thay đổi nhân sự hoặc bổ sung sản phẩm mới lại phải làm lại bộ hồ sơ từ đầu.

**`ocop-dossier` giải quyết trọn vẹn bài toán này bằng 3 năng lực lõi:**
1. **Kéo dữ liệu vận hành thật từ Lõi DX-OS và các mini-app chất lượng** (`tea-cupping`, `workshop-hygiene`) để tự điền phần lớn bảng kê minh chứng thay vì gõ tay.
2. **Tự chấm điểm thử theo đúng khung 3 phần A – B – C (thang 100 điểm)** để HTX thấy ngay điểm hiện tại, ngưỡng sao dự kiến (3 / 4 / 5 sao) và danh sách "lỗ hổng điểm" cần bù trước ngày nộp.
3. **Đóng gói & xuất bộ hồ sơ nộp Hội đồng OCOP cấp huyện/tỉnh** kèm mục lục minh chứng thống nhất, sẵn sàng in ấn hoặc nộp bản điện tử.

---

## 2. Vai trò người dùng & Phân quyền

| Vai trò trong hệ thống | Quyền trong `ocop-dossier` | Mục đích sử dụng |
|---|---|---|
| **Manager** (Chủ nhiệm / Giám đốc HTX) | Toàn quyền: tạo/chỉnh sửa hồ sơ sản phẩm, cập nhật tài liệu quản trị, chốt tự chấm điểm, duyệt phát hành bộ hồ sơ xuất bản. | Chịu trách nhiệm cuối cùng trước Hội đồng OCOP. |
| **Officer** (Cán bộ kỹ thuật / Chất lượng) | Tạo nháp hồ sơ, kéo số liệu minh chứng từ Lõi, điền nhật ký chất lượng/cảm quan/ATTP, rà soát thiếu sót. Không được tự chốt phát hành bản chính thức. | Thu thập minh chứng thực tế và kiểm tra chéo tiêu chuẩn. |
| **Farmer** (Xã viên) | Không truy cập quản trị hồ sơ; chỉ gián tiếp đóng góp dữ liệu thông qua sổ thửa và nhật ký canh tác đã ghi ở Lõi. | Tránh rò rỉ dữ liệu thương mại, kế toán và nhân sự của HTX. |
| **Guest / Thẩm định viên ngoài** *(tùy chọn theo mã chia sẻ)* | Chỉ xem bản tóm tắt hồ sơ và mục lục minh chứng qua liên kết chỉ đọc có hạn, không thấy dữ liệu nội bộ ngoài phạm vi bộ hồ sơ. | Cho phép cán bộ xã/tỉnh hoặc tư vấn OCOP xem trước từ xa để góp ý. |

---

## 3. Khung nghiệp vụ: Bộ tiêu chí 3 phần A – B – C (100 điểm)

> [!IMPORTANT]
> **Cập nhật khung pháp lý:** Trong quá trình rà soát tài liệu nghiệp vụ chè (`para-tea-cooperative`), **Quyết định 26/2026/QĐ-TTg** đã thay thế **Quyết định 148/QĐ-TTg** (giữ nguyên cấu trúc lõi 3 phần 100 điểm cho nhóm Đồ uống / Trà nhưng điều chỉnh chi tiết dẫn chiếu tiêu chuẩn hiện hành như VietGAP `TCVN 11892-1:2026`). Sản phẩm sẽ hỗ trợ **Profile tiêu chí có phiên bản** (mặc định `QĐ 26/2026/QĐ-TTg`, kèm chú thích đối chiếu tương đương `QĐ 148/QĐ-TTg` để HTX quen tra cứu).

| Phần | Trọng số | Nội dung cốt lõi với sản phẩm Trà | Nguồn dữ liệu tự điền đề xuất |
|---|---:|---|---|
| **Phần A — Sản phẩm & Sức mạnh cộng đồng** | **40 điểm** | Tổ chức sản xuất, phát triển sản phẩm từ vùng nguyên liệu địa phương, hợp đồng liên kết hộ xã viên, tạo việc làm & thu nhập cộng đồng, bảo vệ môi trường trong sơ chế/chế biến. | Tự đọc từ Lõi: danh sách hộ xã viên (`households`), diện tích & số thửa vùng trồng (`parcels`), chu kỳ canh tác (`parcel_crop_cycles`), phiếu thu mua búp tươi (`fresh_leaf_tickets`) + khai báo bổ sung về lao động/hợp đồng liên kết. |
| **Phần B — Khả năng tiếp thị** | **25 điểm** | Tiếp thị & kênh phân phối, câu chuyện sản phẩm (vùng trà, truyền thống), quy cách bao bì – nhãn hàng hóa – tem truy xuất, hoạt động quảng bá & chuyển đổi số bán hàng. | Tự kiểm tra sự hiện diện mã QR truy xuất từ Lõi (`lots`), thông tin giới thiệu HTX (`htx_profiles`), cộng thêm ảnh bao bì, câu chuyện sản phẩm và danh mục kênh bán hàng do HTX tải lên trong app. |
| **Phần C — Chất lượng sản phẩm** | **35 điểm** | Chỉ tiêu cảm quan (hương, vị, màu nước, ngoại hình), an toàn thực phẩm (VietGAP / HACCP / ISO / kiểm nghiệm), sở hữu trí tuệ / nhãn hiệu tập thể, hồ sơ truy xuất nguồn gốc, tiềm năng xuất khẩu. | Tự kéo từ Lõi (`lots`, `lot_parcels`, nhật ký `journal_entries` & `journal_activities`) + **liên thông trực tiếp từ `tea-cupping` (điểm cảm quan TCVN 3218)** và **`workshop-hygiene` (sổ vệ sinh xưởng & hiệu chuẩn cân/máy sao)** + file scan giấy chứng nhận/phiếu kiểm nghiệm định kỳ. |

### Quy tắc quy đổi hạng sao dự kiến
- **50 đến dưới 70 điểm:** Đạt chuẩn dự kiến **OCOP 3 sao** (thẩm quyền đánh giá/công nhận cấp cơ sở theo phân cấp).
- **70 đến dưới 90 điểm:** Đạt chuẩn dự kiến **OCOP 4 sao** (cấp tỉnh).
- **90 đến 100 điểm:** Đủ ngưỡng đề xuất **OCOP 5 sao** (cấp Trung ương/Quốc gia).
- **Dưới 50 điểm:** Chưa đủ ngưỡng nộp — hiển thị danh sách nhóm tiêu chí rớt điểm sâu nhất để cải thiện trước kỳ nộp (`30/04` hoặc `30/10`).

---

## 4. Cấu trúc sản phẩm & Các màn hình chính

### Màn hình 1: Tổng quan đợt đánh giá & Danh mục sản phẩm đăng ký OCOP
- Chọn sản phẩm trà đăng ký (ví dụ: *Trà Móc Câu Tân Cương*, *Trà Đinh Ngọc*, *Trà Shan Tuyết cổ thụ*) và loại hồ sơ (*Đánh giá lần đầu* / *Đánh giá lại sau 36 tháng* / *Nâng hạng 3→4 sao*).
- Thanh tiến độ đếm ngược theo 2 mốc thời gian nộp hồ sơ trong năm (**trước 30/04** và **trước 30/10**).
- Thẻ tổng hợp nhanh: Tổng điểm tự chấm (`.../100`), Hạng sao dự kiến, Tỷ lệ minh chứng đã có (`số mục đủ / tổng mục`), Số mục đang thiếu dữ liệu bắt buộc.

### Màn hình 2: Bảng tự điền minh chứng tự động từ Hệ sinh thái DX-OS
Chia làm 2 cột rõ ràng để người dùng phân biệt minh chứng sống với minh chứng tải lên:
- **Khối A — Minh chứng kéo tự động (Chỉ đọc từ Lõi & App chất lượng):**
  - Vùng trồng: Tổng số hộ xã viên tham gia, tổng số thửa, tổng diện tích vùng trà liên kết.
  - Chuỗi chế biến & Truy xuất: Số lô đã đóng gói có mã QR, tỷ lệ lô gắn đủ nguồn thửa (`lot_parcels`), số mẻ sao sấy gần nhất.
  - Chất lượng & ATTP liên thông: Điểm cảm quan trung bình từ `tea-cupping`, tỷ lệ ca sản xuất đạt nhật ký vệ sinh và trạng thái hiệu chuẩn cân/máy từ `workshop-hygiene`.
  - Nút **"Làm mới ảnh chụp số liệu (Snapshot)"** để đóng băng số liệu tại ngày chốt hồ sơ (tránh số liệu hồ sơ bị nhảy khi HTX tiếp tục sản xuất các ngày sau đó).
- **Khối B — Minh chứng bổ sung của bộ hồ sơ (Lưu trong kho riêng của `ocop-dossier`):**
  - Đính kèm scan Giấy chứng nhận VietGAP / ATTP / Kết quả kiểm nghiệm mẫu trà, Giấy đăng ký kinh doanh / Điều lệ HTX, Hồ sơ nhãn hiệu/SHTT, Hợp đồng tiêu thụ, Ảnh bao bì các mặt & Câu chuyện sản phẩm.

### Màn hình 3: Bảng tự chấm điểm chi tiết Phần A – B – C
- Hiển thị dạng cây 3 phần **A (40đ) – B (25đ) – C (35đ)** với các nhóm tiêu chí con của nhóm Đồ uống / Trà.
- Mỗi tiêu chí con thể hiện:
  - Điểm tối đa của tiêu chí và các bậc điểm quy định.
  - Gợi ý điểm dựa trên dữ liệu đã kéo (ví dụ: có VietGAP còn hạn + có sổ vệ sinh xưởng + có phiếu thử nếm TCVN 3218 → gợi ý mức điểm tương ứng).
  - Ô để **Manager/Officer xác nhận hoặc điều chỉnh điểm tự chấm** kèm ghi chú giải trình gửi Hội đồng.
  - Trạng thái minh chứng đi kèm (`Đủ` / `Thiếu file` / `Chứng nhận sắp hết hạn`).

### Màn hình 4: Kiểm tra chéo "Lỗ hổng hồ sơ" & Bản trình Hội đồng (Export)
- **Bộ lọc lỗ hổng trước khi nộp:** Liệt kê đích danh những điểm mất trắng hoặc bị điểm liệt (ví dụ: chứng nhận ATTP hết hạn trong 60 ngày tới, thiếu ảnh chụp nhãn phụ hàng hóa, chưa có phiếu thử nếm cho lô đại diện, thiếu bản tự công bố chất lượng).
- **Trình xuất bộ hồ sơ hoàn chỉnh:**
  - Xuất **Bản tóm tắt tự chấm điểm A–B–C (PDF/Print HTML chuẩn A4)** kèm bảng đối chiếu minh chứng.
  - Xuất **Bộ chỉ mục & Số liệu tổng hợp (CSV/JSON)** hoặc gói tài liệu sắp xếp theo thứ tự bìa kẹp hồ sơ nộp xã/huyện/tỉnh.

---

## 5. Ranh giới dữ liệu với Lõi DX-OS & Các khoảng trống Hasura cần mở

Theo nguyên tắc kiến trúc `ADR 0002` và `ADR 0005`:
- **`ocop-dossier` KHÔNG tự lưu lại danh sách xã viên, thửa đất, nhật ký canh tác, mẻ sao hay lô hàng**, cũng **không sửa đổi dữ liệu trong Lõi**.
- Toàn bộ số liệu vận hành đọc qua GraphQL Hasura (kèm JWT RLS theo `htx_id`), còn dữ liệu **chính thức thuộc riêng `ocop-dossier`** gồm: các bộ hồ sơ theo kỳ nộp, snapshot số liệu tại thời điểm chốt, bảng điểm tự chấm từng tiêu chí, câu chuyện sản phẩm và tệp đính kèm minh chứng hành chính.

### Lưu ý kỹ thuật quan trọng cho giai đoạn triển khai sau này (Hasura Gap)
Khi đối chiếu thực tế metadata Hasura hiện tại của repo (`platform/hasura/metadata/databases/default/tables/tables.yaml`):
1. **Đã có sẵn và đọc được:** `htx_profiles`, `households`, `parcels`, `parcel_crop_cycles`, `journal_entries`, `journal_activities`, `lots`, `lot_parcels`, `fresh_leaf_tickets`, `processing_batch_outputs`.
2. **Cần mở thêm quyền hoặc track bảng ở Lõi khi làm `ocop-dossier`:**
   - `processing_batches` hiện mới cấp quyền `select` cho vai trò `agent`, **chưa mở cho `manager`/`officer`**.
   - Các bảng liên quan chứng nhận & nguồn lô như `lot_certificates`, `lot_batch_sources` **chưa được track** trong `tables.yaml`.
   - Việc mở các bảng/quyền đọc này thuộc phạm vi nâng cấp tối thiểu ở Lõi khi bắt đầu triển khai, nhưng định hướng sản phẩm ghi nhận rõ từ đầu để tránh bị hụt dữ liệu lúc thiết kế.

---

## 6. Trợ lý AI (`agent.suggestions` / `agent.actions`) & Ranh giới an toàn

### Gợi ý tự động được phép
- **Nhắc mốc thời gian nộp hồ sơ:** Trước hạn `30/04` và `30/10` 45 ngày và 15 ngày, tạo đề xuất nhắc Manager những chứng nhận/tài liệu còn thiếu.
- **Soạn nháp Câu chuyện sản phẩm & Tóm tắt minh chứng:** Đọc tên HTX, giống trà, vùng trồng và nhật ký chăm sóc để gợi ý bản nháp mô tả sản phẩm cho Phần B (người dùng tự biên tập trước khi lưu).
- **Cảnh báo chứng nhận hết hạn:** Nhắc trước khi chứng nhận VietGAP/ATTP/kiểm nghiệm mẫu chạm mốc hết hạn làm tụt điểm Phần C hoặc mất hiệu lực tái đánh giá sau 36 tháng.

### Nguyên tắc bắt buộc (Human-in-the-loop) & Giới hạn pháp lý
- **Không tự chấm thay và không tự nộp hồ sơ:** Mọi điểm số cuối cùng và thao tác xuất/đóng dấu bộ hồ sơ phải do **Manager** xác nhận.
- **Tuyên bố miễn trừ pháp lý rõ ràng trên giao diện & bản in:** Kết quả điểm và hạng sao trong `ocop-dossier` là **bảng tự đánh giá nội bộ giúp HTX chuẩn bị minh chứng**, **không phải giấy chứng nhận hay kết quả thẩm định chính thức của Hội đồng Đánh giá, phân hạng sản phẩm OCOP các cấp**.
- **Không làm trong phạm vi `ocop-dossier`:** Không quản lý kế toán/thuế, không đăng ký sở hữu trí tuệ trực tuyến với Cục SHTT, và không thay thế Cổng dịch vụ công quốc gia/tỉnh.
