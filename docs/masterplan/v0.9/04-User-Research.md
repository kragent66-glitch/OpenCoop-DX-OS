# User Research & Journey — thực nghiệm chưa chạy



**Chưa tiến hành phỏng vấn.** Khảo sát thị trường cho thấy vốn, kỹ năng, dữ liệu và quản trị là rào cản; các pain point cụ thể của OpenCoop vẫn là giả thuyết.

### Mẫu nghiên cứu đề xuất

- 2–3 HTX chè có quy mô và năng lực số khác nhau; thêm 1 tổ chức không bật tea-core để kiểm tra tính trung tính.
- 12–16 người: 2–3 giám đốc, 2–3 kế toán, 2–3 cán bộ kỹ thuật, 5–7 xã viên và người cân/xưởng. Chọn theo vai trò, không theo tiêu chí thích sản phẩm. Cần sự đồng ý, ẩn danh ghi chép, không thu PII không cần thiết.
- Phỏng vấn và quan sát tại nơi làm việc; lấy mẫu sổ/Excel đã loại PII, ghi thời gian, điểm nhập lại, chỗ xin duyệt, lỗi và ngoại lệ. Không trình diễn sản phẩm trước khi hiểu luồng hiện tại.

### Bộ câu hỏi không dẫn dắt

1. Hãy kể lần gần nhất anh/chị xử lý giao dịch thu mua/quyết toán/yêu cầu. Đi qua những bước nào, công cụ nào, ai tham gia?
2. Mất bao lâu? Đâu là bước phải chờ, nhập lại, gọi hỏi hoặc kiểm tra lại? Cho xem hồ sơ đã loại thông tin riêng tư.
3. Lần gần nhất xảy ra sai lệch hoặc chậm trễ là khi nào? Tác động tới tiền/hàng/khách hàng? Xử lý ra sao?
4. Khi cần quyết định hôm nay, anh/chị cần thông tin gì, từ nguồn nào, cập nhật lúc nào? Số liệu nào không tin và vì sao?
5. Điện thoại, mạng, kỹ năng, ngôn ngữ, quyền hạn và ngân sách đang hạn chế việc gì? Ai hỗ trợ khi gặp lỗi?
6. Nếu chỉ được thay đổi một bước trong tuần tới, anh/chị chọn gì? Điều gì khiến anh/chị quay lại cách cũ?
7. Sau khi làm tác vụ trên prototype/staging: điều gì khó, điều gì nhanh/chậm hơn, thông tin nào thiếu? Không gợi ý đáp án.

**Deliverable nghiên cứu:** phiếu evidence ID, vai trò, ngày, quy trình, quote đã ẩn danh, quan sát, baseline, mức độ nghiêm trọng/tần suất, cách làm hiện tại, giả thuyết, tiêu chí kiểm chứng. Không tự dựng transcript/persona như dữ liệu thật.


## Kế hoạch thực địa và artefact
1. Recruit 2–3 HTX có quy mô/kỹ năng/mạng khác nhau; thêm tenant không plugin để kiểm tra Core trung tính. Sponsor xác nhận quyền tiếp cận. Không lấy toàn bộ customer DB.
2. Observe 1–2 ca công việc thực tế/role; ghi mốc trigger, handoff, chờ, nhập lại, ngoại lệ, lỗi, công cụ, workaround. Phân biệt người nói và người thực hiện; không chụp PII nếu chưa có phép.
3. Map As-Is → pain → root-cause hypothesis → To-Be; chọn một Quick Win theo tần suất, tác động tiền/thời gian/khách hàng, khả thi và rủi ro; không chấm điểm giả.
4. Prototype task-based test: không giải thích UI trước; ghi task success, time, error, question, perceived burden. Nếu không có staging truy cập, đội dùng screen recording/biên bản có consent; chưa coi là UAT pass.
5. Pilot: baseline trước thay đổi, cùng phạm vi/kỳ/mẫu số; 2 kỳ hoặc chu kỳ mùa vụ phù hợp; go/no-go với sponsor và key users.

## Mẫu journey (giả thuyết từ audit, phải kiểm chứng)
| Vai trò | Trigger | Việc hiện tại cần quan sát | Nỗi đau giả thuyết | Thông tin quyết định | Dấu hiệu thành công |
|---|---|---|---|---|---|
| Giám đốc | Giao ban / quyết toán | Hỏi kế toán/cán bộ, xem báo cáo | Chậm thấy thiếu tiền/rủi ro | Tiền/hàng/ngoại lệ, source, owner | 3 quyết định ưu tiên có bằng chứng |
| Kế toán | Chốt kỳ | Đối chiếu phiếu, vật tư, sổ cái | Nhập lại/chênh lệch/chờ duyệt | Giao dịch lệch, số tiền, trạng thái | Lead time và rework giảm |
| Cán bộ | Lịch hái / báo bệnh | Xác minh hồ sơ, kiểm tra PHI | Dữ liệu phân tán, khó theo dõi | Vùng/lứa, guard, việc đến hạn | Đúng chuẩn ngay lần đầu |
| Xã viên | Giao chè / xem tiền | Hỏi giá/lịch/tiền, ghi nhật ký | Mạng yếu, nhiều bước, thiếu minh bạch | Giá/lịch/sổ tiền/hỗ trợ | Hoàn thành không cần trợ giúp |
| Nhân viên | Yêu cầu mới | Nhận tin, chuyển việc, tìm SOP | Bỏ sót/đùn đẩy | My Work, owner, due, SOP | Ticket hoàn tất đủ evidence |

## Mẫu phiếu evidence (trống)
ID: ___ | Ngày/giờ: ___ | Tenant ẩn danh: ___ | Role: ___ | Consent: ___ | Task/trigger: ___ | Current steps & tools: ___ | Duration/sample: ___ | Error/rework: ___ | Cost/impact: ___ | Quote/observation đã ẩn danh: ___ | Source ref: ___ | Hypothesis: ___ | Severity/frequency: ___ | Owner: ___ | Validation action: ___ | Decision: ___

Không có transcript, persona, kết quả phỏng vấn hoặc baseline được điền sẵn. Chỉ dùng dữ liệu có phép, giữ private.
