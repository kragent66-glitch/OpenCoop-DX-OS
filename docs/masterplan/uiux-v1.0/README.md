# OpenCoop UI/UX Master Design v1.0

**Bản thiết kế đề xuất để duyệt (design candidate)** — phụ lục triển khai của Product Master Plan v0.9. Không thay đổi backlog, gate hay phạm vi nghiệp vụ của Master Plan.

## Bắt đầu

1. Giải nén toàn bộ ZIP. Mở `Design-Review.html` để xem 31 ảnh thiết kế render từ prototype.
2. Mở `prototype/index.html` bằng Chrome hoặc Edge. File HTML độc lập, không cần cài đặt, server, API key hay Internet. Toàn bộ dữ liệu là DEMO; tải lại trang sẽ khôi phục fixture.
3. Thử dashboard giám đốc, chuyển vai trò, tenant Core không plugin, Graphite/Emerald, sáng/tối, launcher, Spotlight, cửa sổ và các luồng nghiệp vụ. Thu nhỏ trình duyệt về 390×844 để xem mobile.
4. Dev đọc `design/05-Dev-Handoff.md`, đối chiếu `01-Screen-Inventory.md` và `06-UX-Traceability.md` trước khi sửa code. Chỉ triển khai các WP/task đã qua gate theo v0.9.

## Nội dung

- `prototype/`: HTML tương tác và nguồn HTML/CSS/JS có thể chỉnh sửa; 41 view thuộc 13 nhóm UX, 6 role home, biến thể tenant trung tính. Không phải 41 route mới.
- `design/01-Screen-Inventory.md`: kiểm kê 120 mẫu đường dẫn trang từ hai Git tree cố định (118 mỗi repo, 116 chung); danh mục manifest và shell.
- `design/02-Screen-Specifications.md`: IA, wireframe logic, đặc tả view và trạng thái.
- `design/03-Design-System.md`: token, component, theme, tương tác, responsive và yêu cầu accessibility.
- `design/04-User-Flows.md`: 10 luồng nghiệp vụ trọng tâm.
- `design/05-Dev-Handoff.md`: quy tắc tích hợp, dữ liệu, permission, API contract và nghiệm thu.
- `design/06-UX-Traceability.md`: 76/76 PF liên kết với 25 WP và nhóm UX; không biến mọi vấn đề thành màn hình.
- `previews/`: 31 ảnh PNG render từ prototype, không phải ảnh chụp bản production.
- `qa/`: script, kết quả thực chạy và giới hạn kiểm thử.

## Quyết định thiết kế

Giữ vỏ Workspace v4, System Bar, Dock, Launcher, Spotlight, cửa sổ, role switcher, hai bảng màu Graphite/Emerald và light/dark. Sử dụng màu/token có căn cứ từ CSS baseline, nền terrain tái tạo theo palette và hình học tham chiếu, logo giản lược, font hệ thống nếu không có Be Vietnam Pro/Inter. Emerald dark là biến thể đề xuất cần duyệt. Tài liệu DX-OS của TS. Tạ Tuấn Anh và Master Plan v0.9 là căn cứ về phương pháp và yêu cầu, không sao chép giao diện Google Workspace.

## Giới hạn

- Đây không phải bản tích hợp vào repository, không thay đổi mã nguồn, không có API/database thật, không xác thực danh tính hay phân quyền thật. Các thao tác chỉ cập nhật dữ liệu mẫu trong bộ nhớ trình duyệt.
- Không vẽ lại từng màn hình của toàn bộ 120 route, mọi plugin hoặc mọi giao diện động. Danh mục route là kiểm kê tĩnh, không chứng minh runtime. Giữ phần ngành hiện hữu ngoài các điểm chạm Quick Win. Không có Figma; HTML/CSS/JS là nguồn thiết kế tương tác có thể sửa.
- Đánh giá FULL DTI/HPDI, tiền/PHI và AI có trạng thái khóa/guard minh họa; công bố score thật, chốt tiền, mở autopilot hoặc deploy đều ngoài phạm vi.
- Cần PO, key users và Tech Lead duyệt thiết kế, kiểm chứng route/contract trên HEAD tích hợp, kiểm thử accessibility, staging và UAT trước phát hành.

## Kiểm thử thực chạy

Playwright Chromium: 128 lượt render desktop (101 theo 6 vai trò trong tenant chè + 27 view manager trong tenant trung tính), 101 lượt render mobile; 14/14 nhóm kịch bản tương tác đạt. Không phát hiện page error JS hoặc tràn ngang vùng nội dung chính trong lượt kiểm tra mobile. Test tải chính xác HTML qua `page.set_content` vì môi trường chặn điều hướng file/local server. Đây không phải CI/UAT của OpenCoop. Xem `qa/README.md`.
