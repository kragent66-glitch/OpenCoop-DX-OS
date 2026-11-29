<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->

# Định hướng sản phẩm — `tea-cupping` (Sổ Thử nếm & Chấm điểm Cảm quan Trà — Chuẩn TCVN 3218)

- **Trạng thái:** Định hướng sản phẩm (Product Direction) — chưa bước vào lập kế hoạch mã nguồn.
- **Loại ứng dụng:** Tier-3 Mini-App (`dxos/v1`), render HTML từ server qua `appkit` (CSP `script-src 'none'`), lưu dữ liệu trong store riêng của app theo từng HTX.
- **Chuẩn nghiệp vụ cốt lõi:** **TCVN 3218** (Chè — Xác định các chỉ tiêu cảm quan bằng phương pháp cho điểm).

---

## 1. Mục tiêu sản phẩm & Vấn đề giải quyết

Với chè đặc sản Thái Nguyên (chè móc câu, tôm nõn, chè đinh, trà ướp hương...), giá bán sỉ giữa các lô chè có thể chênh lệch hàng trăm nghìn đồng/kg phụ thuộc hoàn toàn vào **chất lượng thử nếm (cupping)**: cánh trà có xoăn đều không, nước có xanh vàng trong không, hương cốm có dậy không, vị có tiền chát dịu – hậu ngọt sâu không.

Hiện nay HTX thường gặp 3 vấn đề:
- Nghệ nhân thử nếm xong ghi chép rời trên giấy hoặc nhớ miệng, sau 1–2 tuần không đối chiếu lại được lô đó ngon nhờ mẻ sao nào, lứa hái nào.
- Khi chào hàng cho siêu thị, doanh nghiệp thu mua hoặc đối tác xuất khẩu, HTX thiếu một **phiếu đánh giá cảm quan chuẩn hóa theo TCVN 3218** gắn liền với mã mẻ/mã lô truy xuất.
- Khi nộp hồ sơ OCOP Phần C (chỉ tiêu cảm quan & ổn định chất lượng), HTX không có chuỗi dữ liệu chứng minh sự đồng đều qua nhiều lô.

**`tea-cupping` giải quyết bằng cách:** Số hóa quy trình thử nếm theo **TCVN 3218** gắn trực tiếp vào từng **`batch_code` (mẻ sao sấy)** và **`lot_code` (lô đóng gói)** của Lõi DX-OS, hỗ trợ chấm nhiều giám khảo, xuất phiếu đánh giá cảm quan gửi khách B2B và truyền điểm sang `ocop-dossier`.

---

## 2. Quy chuẩn TCVN 3218 trong sản phẩm

Toàn bộ logic chấm điểm của `tea-cupping` bám sát thang điểm chuẩn Việt Nam (**TCVN 3218**):

| Chỉ tiêu đánh giá | Hệ số quan trọng ($k$) | Thang điểm thô (bước 0.5) | Điểm tối đa sau nhân hệ số | Trọng số |
|---|---:|---:|---:|---:|
| **1. Ngoại hình** (độ xoăn, đồng đều, màu sắc cánh trà, cẫng/vụn) | **1.0** | `1.0 – 5.0` | `5.0` | 25% |
| **2. Màu nước** (độ trong, sáng, ánh xanh/vàng mật đặc trưng dòng trà) | **0.6** | `1.0 – 5.0` | `3.0` | 15% |
| **3. Mùi** (hương cốm non, hương hoa tự nhiên, không mùi khét/khói/mốc) | **1.2** | `1.0 – 5.0` | `6.0` | 30% |
| **4. Vị** (chát dịu, hậu ngọt sâu, độ đậm, không gắt/chua/lợ) | **1.2** | `1.0 – 5.0` | `6.0` | 30% |
| **Tổng cộng** | **4.0** | — | **20.0 điểm** | **100%** |

- **Công thức tổng điểm chung:**
  $$D = D_{\text{ngoại hình}} \times 1.0 + D_{\text{màu nước}} \times 0.6 + D_{\text{mùi}} \times 1.2 + D_{\text{vị}} \times 1.2$$
- **Quy đổi phân loại chất lượng (thang 20 điểm chuẩn TCVN 3218):**
  - `18.2 – 20.0`: **Loại Tốt** *(đạt ngưỡng hàng biếu cao cấp / chào mẫu siêu thị & xuất khẩu)*
  - `15.2 – 18.1`: **Loại Khá** *(hàng thương phẩm chủ lực đạt chuẩn)*
  - `11.3 – 15.1`: **Loại Đạt** *(tiêu chuẩn thương mại phổ thông)*
  - `7.3 – 11.2`: **Loại Kém** *(cảnh báo giữ lại xử lý/phân loại lại, không đóng túi cao cấp)*
  - `0 – 7.2`: **Loại Hỏng** *(khuyến cáo không xuất bán thành phẩm)*
- **Điều kiện thử nếm chuẩn lưu kèm phiếu:** Lượng trà mẫu (mặc định `3g` trong chén `150 ml` hoặc theo tỷ lệ HTX chọn), nhiệt độ nước pha (`80–85°C` cho trà xanh Thái Nguyên), thời gian hãm (`3–5 phút`), nguồn nước pha.

---

## 3. Vai trò người dùng & Phân quyền

| Vai trò | Quyền trong `tea-cupping` | Ý nghĩa thực tế |
|---|---|---|
| **Manager** (Chủ nhiệm HTX) | Tạo phiên thử nếm, chỉ định hội đồng chấm (1 hoặc nhiều người), chốt kết quả phiên, duyệt phát hành **Phiếu cảm quan B2B / QR công khai**. | Đảm bảo kỷ luật kiểm soát chất lượng trước khi xuất kho giá cao. |
| **Officer / Nghệ nhân chấm trà** | Tạo phiên thử nếm cho mẻ/lô mới, nhập phiếu chấm điểm cá nhân cho 4 chỉ tiêu + mô tả hương vị. Khi phiên có chế độ **chấm mù (blind cupping)**, không thấy điểm của người khác cho đến khi khóa phiên. | Loại bỏ tâm lý chấm theo số đông khi có nhiều nghệ nhân cùng thử một mẻ trà. |
| **Farmer** (Xã viên) | Không truy cập danh sách điểm thương mại toàn HTX; có thể xem trạng thái đạt/chưa đạt ở mức tóm tắt nếu HTX chia sẻ phản hồi chất lượng lứa chè của hộ. | Giúp xã viên hiểu vì sao cần hái đúng chuẩn 1 tôm 2 lá mà vẫn bảo mật giá trị thương phẩm. |
| **Khách hàng B2B / Siêu thị** | Truy cập trang **Phiếu cảm quan công khai** theo liên kết hoặc mã QR gắn trên bao bì/báo giá (chỉ đọc). | Minh bạch chất lượng lô hàng, tạo niềm tin thay cho lời quảng cáo suông. |

---

## 4. Cấu trúc sản phẩm & Các màn hình chính

### Màn hình 1: Danh sách phiên thử nếm & Hàng đợi mẻ/lô chưa chấm
- Hiển thị ngay **các Lô (`lot_code`) và Mẻ sao sấy (`batch_code`) mới tạo ở Lõi nhưng chưa có phiếu thử nếm**, giúp cán bộ chất lượng không bỏ sót lô nào trước khi đóng túi.
- Bộ lọc nhanh theo: trạng thái (`Chờ chấm` / `Đang chấm` / `Đã chốt`), xếp loại (`Tốt` / `Khá` / `Đạt` / `Kém`), dòng trà, và thời gian vụ thu hoạch.

### Màn hình 2: Tạo phiên thử nếm & Ghi nhận điều kiện pha chuẩn
- Gắn phiên thử nếm với **một `lot_code` hoặc một `batch_code`** lấy trực tiếp từ Lõi DX-OS (tự hiển thị thông tin nền: giống trà, ngày thu hái/sao, khối lượng, vùng thửa nguồn nếu có).
- Cấu hình phiên:
  - Loại kiểm tra: *Kiểm tra đầu mẻ sao* / *Kiểm tra trước đóng túi xuất lô* / *Kiểm tra định kỳ lưu kho*.
  - Điều kiện pha: tỷ lệ trà/nước, nhiệt độ nước (`°C`), thời gian hãm (phút/giây).
  - Bật/tắt chế độ **Chấm mù** khi có từ 2 nghệ nhân trở lên.

### Màn hình 3: Phiếu chấm 4 chỉ tiêu TCVN 3218 (Giao diện thao tác nhanh trên điện thoại & máy tính)
- 4 khối lớn tương ứng **Ngoại hình (`×1.0`)**, **Màu nước (`×0.6`)**, **Mùi (`×1.2`)**, **Vị (`×1.2`)** với các nút chọn bước `0.5` từ `1.0` đến `5.0` (chạm một chạm, không cần nhập bàn phím phức tạp trong phòng thử trà).
- **Thẻ từ vựng mô tả cảm quan gợi ý sẵn (Sensory Tags)** để chọn nhanh bên cạnh ô ghi chú tự do:
  - *Ngoại hình:* Cánh xoăn chặt, mốc trắng nhẹ, đều cánh, nhiều cẫng, vụn...
  - *Màu nước:* Xanh ánh vàng, trong sáng, sánh mật, hơi đục, ngả đỏ...
  - *Mùi:* Hương cốm non, hương hoa bưởi/nhài, thơm thanh, ám khói, hơi nồng...
  - *Vị:* Chát dịu, tiền chát hậu ngọt, ngọt sâu, vị đậm dày, chát gắt, lợ...
- Ảnh chụp bã trà / nước trà / cánh trà khô (tối đa vài ảnh minh họa trực tiếp cho lô).

### Màn hình 4: Bảng tổng hợp hội đồng & So sánh độ đồng đều giữa các lô
- Khi nhiều giám khảo chấm cùng phiên: tính tự động trung bình từng chỉ tiêu, tổng điểm `D` (/20), **độ lệch giữa các giám khảo** (nếu lệch > 1.0 điểm ở một chỉ tiêu thì đánh dấu cần thảo luận lại trước khi chốt).
- **Biểu đồ xu hướng chất lượng theo thời gian / vùng nguyên liệu:** So sánh điểm TCVN 3218 của 5–10 lô gần nhất của cùng một dòng sản phẩm (chứng minh chất lượng đồng đều với nhà mua sỉ và đưa vào **`ocop-dossier` Phần C**).

### Màn hình 5: Phiếu kết quả cảm quan B2B & Trang tra cứu công khai
- Bản in A4 / trang chia sẻ gọn gàng mang thông tin HTX, `lot_code`, ngày thử nếm, điều kiện pha, điểm số 4 chỉ tiêu, phân loại **Tốt / Khá / Đạt**, nhận xét tổng kết của Manager và mã QR dẫn về trang xác nhận phiếu của HTX.

---

## 5. Ranh giới dữ liệu với Lõi DX-OS & Liên thông hệ sinh thái

- **`tea-cupping` chỉ đọc (Read-only) từ Lõi:** danh sách `lots` (`lot_code`, tên sản phẩm, trạng thái) và `processing_batch_outputs` / `processing_batches` (`batch_code`, sản lượng mẻ).
  - *Lưu ý Hasura Gap tương tự `ocop-dossier`:* Hiện `processing_batches` mới mở quyền `select` cho vai trò `agent`; khi triển khai cần mở quyền đọc tối thiểu cho `manager`/`officer` (và cân nhắc `lot_batch_sources` nếu muốn truy ngược trực tiếp lô ↔ mẻ trên một màn hình).
- **Dữ liệu riêng do `tea-cupping` sở hữu:** phiên thử nếm, danh sách người chấm, điểm số từng chỉ tiêu, thẻ mô tả cảm quan, ảnh mẫu nước trà, trạng thái duyệt phiếu B2B.
- **Liên thông sang các app khác:**
  - **`ocop-dossier`:** Đọc điểm trung bình TCVN 3218 và số lô đạt chuẩn Tốt/Khá để tự điền chỉ tiêu cảm quan ở **Phần C**.
  - **`tea-shop` (trong phạm vi định hướng trưng bày sản phẩm):** Có thể đính kèm điểm cảm quan / huy hiệu "Đã kiểm định TCVN 3218 — Loại Tốt" của lô hàng hiện bán mà không can thiệp vào luồng đơn hàng.

---

## 6. Trợ lý AI (`agent.suggestions` / `agent.actions`) & Ranh giới không làm

### Hook Agent hợp lý
- **Nhắc chấm mẫu trước khi xuất lô:** Khi phát hiện có lô mới tạo/chuẩn bị đóng gói mà chưa gắn phiếu thử nếm, gửi gợi ý nhắc Officer thực hiện phiên chấm.
- **Tổng hợp nhận xét chuyên môn dễ hiểu cho khách hàng:** Từ bộ điểm 4 chỉ tiêu và các thẻ từ vựng nghệ nhân đã tích, AI gợi ý đoạn mô tả hương vị mạch lạc bằng tiếng Việt để đưa lên phiếu B2B (Manager kiểm duyệt trước khi phát hành).
- **Cảnh báo tụt điểm bất thường:** Nếu điểm Mùi hoặc Vị của mẻ mới giảm sâu so với 3 mẻ trước của cùng vùng nguyên liệu, nhắc Manager kiểm tra lại nhiệt độ sao sấy hoặc độ ẩm bảo quản.

### Ranh giới không làm
- **Không tự động chấm điểm bằng AI thay cho con người:** Cảm quan chè là đánh giá giác quan của nghệ nhân/cán bộ chuyên môn; AI không tự sinh điểm số.
- **Không tự ý khóa bán hoặc hủy lô hàng trong Lõi:** Dù phiếu đạt loại Kém/Hỏng, app chỉ cảnh báo đỏ rõ ràng trên giao diện và nhắc Manager; quyền xử lý lô thuộc Lõi và con người.
- **Không lưu công thức định giá/chiết khấu thương lái** trong `tea-cupping`.
