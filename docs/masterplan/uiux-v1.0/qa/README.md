# Prototype QA — phạm vi và kết quả

- Baseline: HTML self-contained trong `../prototype/index.html`.
- Desktop 1440×900: 101 render theo vai trò, thêm 27 render Core không plugin (manager), tổng 128.
- Mobile 390×844: 101 render theo vai trò; không phát hiện tràn ngang vùng nội dung chính.
- `interaction.py`: 14/14 nhóm kiểm tra đạt, xem `test-output.txt` và `results.json`.
- `smoke.py`: kiểm kê view mở được và ghi page error; xem `smoke-output.txt`.
- Sửa các lỗi đã phát hiện trong prototype (trùng tên biến DOM/form, layout system bar, khoảng trống dashboard) trước khi lấy ảnh.
- Dùng Playwright `page.set_content` với đúng file HTML đã build do môi trường hạn chế file:// và localhost. Chưa kiểm tra điều hướng bằng hosting thật hoặc trên thiết bị vật lý.
- Không chạy test production/CI, không xác nhận bảo mật, không chứng nhận WCAG hay kết quả UAT. Dữ liệu test và receipt đều giả định. Các test PF và nghiệm thu WP trong v0.9 vẫn phải được thực hiện trên bản tích hợp.
