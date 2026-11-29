<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->

# Định hướng sản phẩm — `workshop-hygiene` (Nhật ký Vệ sinh Xưởng & Hiệu chuẩn Máy sao / Bàn cân)

- **Trạng thái:** Định hướng sản phẩm (Product Direction) — chưa bước vào lập kế hoạch mã nguồn.
- **Loại ứng dụng:** Tier-3 Mini-App (`dxos/v1`), render HTML từ server qua `appkit` (CSP `script-src 'none'`), tích hợp `agent.suggestions` nhắc việc định kỳ.
- **Chuẩn nghiệp vụ cốt lõi:** Bộ checklist tự kiểm tra **VietGAP trồng trọt (`TCVN 11892-1:2026`, mục #10, #12, #13)** và điều kiện đảm bảo **An toàn thực phẩm (ATTP) cơ sở sơ chế/chế biến chè** (bao gồm quy tắc **lưu trữ hồ sơ tối thiểu 24 tháng**).

---

## 1. Mục tiêu sản phẩm & Vấn đề giải quyết

Trong chuỗi sản xuất của HTX chè, sổ nhật ký ngoài vườn đã có Lõi DX-OS theo dõi (bón phân, phun thuốc, cách ly). Tuy nhiên, **khu vực nhà xưởng sơ chế – sao sấy – cân thu mua – đóng gói** lại thường bị bỏ trống trên phần mềm:

- Khi đoàn đánh giá **VietGAP** hoặc thanh tra **ATTP** xuống kiểm tra, họ luôn yêu cầu xuất trình 3 nhóm hồ sơ giấy:
  1. **Sổ vệ sinh nhà xưởng hằng ngày / theo ca** (tách biệt khu nguyên liệu tươi và khu thành phẩm, quét dọn sàn, vệ sinh máng héo/máy vò/tôn sao, kiểm soát côn trùng/động vật gặm nhấm).
  2. **Sổ theo dõi bảo dưỡng máy sao, máy vò, máy sấy** (bôi trơn dầu mỡ thực phẩm, kiểm tra rò rỉ khói/bụi, vệ sinh khoang máy).
  3. **Lịch và tem hiệu chuẩn bàn cân thu mua búp tươi & cân đóng gói** (tránh sai lệch trọng lượng gây mất công bằng với xã viên hoặc sai khối lượng tịnh trên bao bì).
- Các sự cố quên hiệu chuẩn cân hoặc quên ký sổ vệ sinh đầu ca chỉ được phát hiện... ngay trước hôm đoàn kiểm tra tới, dẫn đến làm bù hồ sơ thiếu tính xác thực.

**`workshop-hygiene` giải quyết bằng cách:** Biến toàn bộ sổ vệ sinh xưởng và lịch hiệu chuẩn máy/cân thành bảng kiểm điện tử gọn nhẹ (30 giây/ca), tự động tính hạn kiểm định theo trạng thái Xanh/Vàng/Đỏ, phát cảnh báo qua Agent trước hạn và trước ngày đóng lô, đồng thời lưu trữ bất biến tối thiểu 24 tháng để in cho đoàn kiểm tra bất cứ lúc nào.

---

## 2. Vai trò người dùng & Phân quyền

| Vai trò | Quyền trong `workshop-hygiene` | Trách nhiệm |
|---|---|---|
| **Manager** (Chủ nhiệm HTX) | Khai báo danh mục khu vực xưởng & thiết bị (cân, máy sao, máy vò, kho), cài đặt chu kỳ hiệu chuẩn/bảo dưỡng, xem toàn bộ nhật ký, xử lý khắc phục sự cố, xuất sổ phục vụ thanh kiểm tra. | Chịu trách nhiệm tuân thủ ATTP / VietGAP toàn xưởng. |
| **Officer / Quản đốc xưởng** | Thực hiện chấm bảng kiểm vệ sinh theo ca, ghi nhận vệ sinh/bảo trì máy móc định kỳ, cập nhật biên bản hiệu chuẩn cân định kỳ và chụp ảnh hiện trường/tem kiểm định. | Người vận hành hằng ngày tại điểm cân và xưởng sao sấy. |
| **Farmer** (Xã viên) | Không chỉnh sửa sổ xưởng; có thể xem trạng thái **"Bàn cân đạt hiệu chuẩn gần nhất"** (nếu HTX bật chế độ minh bạch tại điểm thu mua). | Tăng niềm tin khi xã viên mang búp tươi tới cân bán cho HTX. |

---

## 3. Cấu trúc sản phẩm & Các màn hình chính

### Màn hình 1: Bảng điều khiển "Sẵn sàng kiểm tra" (Workshop Readiness Overview)
- 3 đèn trạng thái tổng quan ngay đầu trang:
  - **Vệ sinh ca hôm nay:** Đã ký đầu ca / cuối ca chưa (`Đạt` / `Chưa thực hiện` / `Có mục không đạt cần khắc phục`).
  - **Hiệu chuẩn bàn cân:** Số cân đang **Xanh** (còn hạn) / **Vàng** (sắp đến hạn trong 15–30 ngày) / **Đỏ** (quá hạn hiệu chuẩn).
  - **Bảo trì máy sao / máy vò:** Thiết bị đến kỳ bảo dưỡng hoặc vệ sinh sâu trong tuần.
- Cảnh báo nổi bật nếu chuẩn bị có **Lô đóng gói mới** hoặc **Lượt cân thu mua** trong ngày mà sổ vệ sinh ca đó chưa được ghi nhận.

### Màn hình 2: Danh mục khu vực xưởng & Thiết bị / Bàn cân
Quản lý tập trung các đối tượng cần theo dõi tại HTX:
- **Khu vực xưởng:** Khu tiếp nhận & cân búp tươi, Sân/máng làm héo, Khu sao – vò – sấy, Kho bảo quản thành phẩm, Khu đóng gói & dán tem, Khu chứa vật tư/bao bì (tách biệt hóa chất).
- **Thiết bị trọng yếu:**
  - **Bàn cân thu mua búp tươi & Cân đóng gói:** Mã thiết bị, loại cân (cơ/điện tử), tải trọng tối đa, ngày kiểm định/hiệu chuẩn gần nhất, **chu kỳ hiệu chuẩn (tháng)**, đơn vị kiểm định hoặc phép thử bằng quả cân chuẩn nội bộ, ảnh tem kiểm định.
  - **Máy sao tôn, máy vò, máy sấy, máy đóng túi:** Mã máy, chu kỳ vệ sinh sâu/bảo dưỡng, ghi chú dùng vật tư an toàn thực phẩm (ví dụ: không rò rỉ dầu mỡ công nghiệp tiếp xúc chè).

### Màn hình 3: Nhật ký Vệ sinh Xưởng theo ca (Mobile-first 30 giây)
Thiết kế tối ưu cho quản đốc bấm nhanh trên điện thoại tại xưởng với các hạng mục bám sát **VietGAP mục #10, #12**:
- Chọn **Ca sản xuất** (`Ca sáng` / `Ca chiều` / `Ca tối` hoặc gắn tùy chọn vào `batch_code` đang chạy).
- Checklist ngắn gọn theo điểm kiểm tra (`Đạt` / `Không đạt` / `Không áp dụng`):
  1. Sàn, tường, khu héo chè sạch khô, không đọng nước, tách biệt chè tươi và chè khô.
  2. Máng sao, thùng vò, dụng cụ đựng (sọt, bao bì sạch) đã vệ sinh trước và sau ca.
  3. Bề mặt bàn cân thu mua sạch sẽ, đặt trên nền phẳng vững chắc.
  4. Không có dấu hiệu côn trùng, gặm nhấm, vật nuôi trong khu chế biến và kho chè.
  5. Bao tay, tạp dề/khẩu trang bảo hộ công nhân đầy đủ; khu hóa chất/nhiên liệu để tách riêng.
- Nếu tích **"Không đạt"** ở bất kỳ mục nào → bắt buộc nhập **Hành động khắc phục ngay** và chụp 1 ảnh xác nhận sau khi dọn dẹp xong (tránh kiểu tích "Đạt" đối phó).

### Màn hình 4: Sổ Hiệu chuẩn Bàn cân & Bảo dưỡng Máy sao/Máy vò
- Lịch nhắc và nhật ký thực hiện cho từng thiết bị:
  - **Kiểm tra cân nhanh đầu ngày / hàng tuần (bằng quả cân chuẩn tại HTX):** ghi sai số quan sát (`± g`) và trạng thái đạt/lệch.
  - **Hiệu chuẩn / kiểm định định kỳ:** ghi ngày thực hiện, hạn hiệu chuẩn kế tiếp, số tem/biên bản, ảnh chụp tem kiểm định dán trên thân cân.
  - **Bảo dưỡng máy sao – máy vò:** vệ sinh lồng sao, kiểm tra bạc đạn/dây curoa, kiểm tra che chắn ổ trục không để rơi tạp chất vào chè.
- Cảnh báo trực quan **Xanh (`> 30 ngày`) → Vàng (`≤ 30 ngày`) → Đỏ (`Quá hạn`)**.

### Màn hình 5: Kho lưu trữ ≥ 24 tháng & Xuất Sổ Đoàn kiểm tra VietGAP / ATTP
- Tuân thủ yêu cầu **VietGAP mục #13** (lưu giữ hồ sơ tối thiểu **24 tháng**): các bản ghi đã ký không bị xóa âm thầm (chỉ cho phép ghi nhận bản điều chỉnh có dấu thời gian).
- Bộ lọc theo khoảng thời gian (1 tháng / 6 tháng / 12 tháng / 24 tháng), khu vực hoặc thiết bị.
- Nút **"Xuất Sổ Vệ sinh & Hiệu chuẩn" (Print HTML A4 / PDF / CSV)** định dạng bảng biểu chuẩn để kẹp ngay vào hồ sơ đón đoàn đánh giá VietGAP, ATTP hoặc đính kèm sang **`ocop-dossier`**.

---

## 4. Ranh giới dữ liệu với Lõi DX-OS & Liên thông hệ sinh thái

- **Tách bạch hoàn toàn với Nhật ký canh tác Lõi:** Lõi DX-OS (`journal_entries`, `journal_activities`) quản lý hoạt động **ngoài thửa đất** (làm cỏ, bón phân, phun thuốc, thu hái); `workshop-hygiene` quản lý hoạt động **trong nhà xưởng** (vệ sinh khu chế biến, máy sao/vò, bàn cân). Hai bên không ghi đè dữ liệu của nhau.
- **Dữ liệu `workshop-hygiene` đọc từ Lõi (Read-only):**
  - Danh sách mẻ sao sấy (`processing_batch_outputs` / `processing_batches`*) và lô đóng gói (`lots`) gần nhất để tự nhận diện "ngày có ca sản xuất hoặc chuẩn bị đóng lô" mà đối chiếu xem ngày đó đã có nhật ký vệ sinh chưa.
  - Thông tin HTX (`htx_profiles`) để in tiêu đề sổ kiểm tra.
  - *(Ghi chú tương tự 2 app trước: `processing_batches` hiện cần mở quyền đọc Hasura cho `manager`/`officer` khi triển khai.)*
- **Liên thông sang `ocop-dossier`:** Cung cấp chỉ số tuân thủ thực tế (`tỷ lệ ngày sản xuất có sổ vệ sinh đủ / tổng ngày hoạt động`, `tỷ lệ thiết bị & bàn cân còn hạn hiệu chuẩn`) làm minh chứng ATTP định lượng cho **Phần A & Phần C** của bộ hồ sơ OCOP.

---

## 5. Hook Agent nhắc việc tự động (`agent.suggestions`) & Quy tắc an toàn

> [!NOTE]
> Đây là tính năng giá trị nhất của `workshop-hygiene` để chuyển HTX từ trạng thái "chạy theo đoàn kiểm tra" sang "nhắc việc chủ động hằng ngày".

### Các tình huống kích hoạt `agent.suggestions`
1. **Sắp hết hạn hiệu chuẩn bàn cân / bảo trì máy (Mốc Vàng — trước 15 ngày & 3 ngày):**
   - Agent gửi gợi ý tới Manager/Officer: *"Bàn cân thu mua số 01 sắp hết hạn hiệu chuẩn vào ngày ..., đề nghị đặt lịch kiểm tra trước khi thu mua vụ mới."*
2. **Quá hạn hiệu chuẩn cân (Mốc Đỏ):**
   - Phát cảnh báo mức ưu tiên cao tại màn hình tổng quan và tin nhắn nhắc việc (kèm nút đi thẳng tới biểu mẫu cập nhật hiệu chuẩn).
3. **Thiếu nhật ký vệ sinh xưởng trong ngày có mẻ sao / trước ngày đóng lô:**
   - Khi Lõi phát sinh phiếu thu mua búp tươi (`fresh_leaf_tickets`), mẻ sao mới hoặc lô đóng gói (`lots`) trong ngày mà `workshop-hygiene` chưa có bản ghi vệ sinh ca tương ứng → Agent tạo thẻ gợi ý: *"Hôm nay HTX có đóng lô `LOT-...` nhưng chưa ghi nhận Nhật ký vệ sinh xưởng đầu ca. Hãy kiểm tra và ký xác nhận."*

### Nguyên tắc an toàn (Human-in-the-loop) & Ranh giới không làm
- **Agent KHÔNG tự tạo bản ghi "Đã vệ sinh / Đạt" hộ con người:** Nhật ký vệ sinh và hiệu chuẩn là trách nhiệm pháp lý trước đoàn thanh tra; Agent chỉ nhắc việc và dẫn tới form để người trực tiếp kiểm tra xác nhận.
- **Không khóa cứng nghiệp vụ thu mua/đóng lô ở Lõi:** Cảnh báo quá hạn cân hay thiếu vệ sinh hiển thị rõ ràng để quản lý xử lý, **không chặn cứng làm đình trệ cân búp tươi khi xã viên đang chờ ngoài sân** nếu chưa có quy định nội bộ cho phép chặn.
- **Không làm trong phạm vi app này:** Không tích hợp điều khiển phần cứng PLC máy sao, không làm nhật ký bón phân/thuốc BVTV ngoài đồng ruộng (đã thuộc Lõi).
