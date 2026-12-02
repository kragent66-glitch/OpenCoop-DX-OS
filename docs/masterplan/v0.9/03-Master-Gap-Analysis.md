# Master Gap Analysis — PF-01 đến PF-76

C: xác nhận từ code/branch tại baseline (không có nghĩa production bug), P: đã có một phần hoặc bằng chứng chưa đủ, U: chưa đủ bằng chứng; VERIFY/DEFER không phải ticket xây mới. Ưu tiên PF giữ nguyên từ chuỗi nghiên cứu trước; task có thể điều chỉnh P0/P1/P2 vì phạm vi/rủi ro.

| PF | Ưu tiên gốc | Vấn đề | Evidence | Quyết định | WP | Task | Test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PF-01 | P0 | HPDI còn phụ thuộc nghiệp vụ chè | C | FIX | WP-03 | WP03-01, WP03-02, WP03-03, WP03-05 | QA-PF-01 |
| PF-02 | P0 | Điểm HPDI có thể cao khi thiếu bằng chứng | C | FIX | WP-03 | WP03-01, WP03-02, WP03-03, WP03-04, WP03-05 | QA-PF-02 |
| PF-03 | P0 | Vitality có công thức mặc định dễ đánh giá quá cao | C | FIX | WP-04 | WP04-01, WP04-02, WP04-03 | QA-PF-03 |
| PF-04 | P0 | Hai repository và các nhánh đang phát triển lệch | C | INTEGRATE | WP-01 | WP01-01, WP01-02, WP01-03 | QA-PF-04 |
| PF-05 | P0 | Cần phân biệt dữ liệu mẫu với dữ liệu thật trong Workspace | C | FIX | WP-01 | WP01-04 | QA-PF-05 |
| PF-06 | P0 | Chưa đủ bằng chứng người dùng thật và ROI | U | VERIFY | WP-02 | WP02-01, WP02-02 | QA-PF-06 |
| PF-07 | P0 | Core OS chưa có HPDI tổng quát cho mọi tổ chức | C | FIX | WP-03 | WP03-01, WP03-04, WP03-05 | QA-PF-07 |
| PF-08 | P1 | Chưa có quản trị trách nhiệm và công việc xuyên suốt | P | INTEGRATE | WP-05 | WP05-01, WP05-02, WP05-04 | QA-PF-08 |
| PF-09 | P1 | Thiếu trung tâm quản trị vòng đời quy trình | P | IMPROVE | WP-12 | WP12-01, WP12-02, WP12-03, WP12-04 | QA-PF-09 |
| PF-10 | P1 | HRM và ERP mới ở phạm vi bước đầu | P | VERIFY | WP-14 | WP14-01, WP14-02, WP14-03 | QA-PF-10 |
| PF-11 | P1 | Chưa có chuẩn chỉ số chung xuyên plugin | P | INTEGRATE | WP-16 | WP16-01, WP16-02, WP16-03, WP16-04 | QA-PF-11 |
| PF-12 | P1 | Thiếu góc nhìn chất lượng và độ tin cậy dữ liệu | P | IMPROVE | WP-17 | WP17-01, WP17-02, WP17-03 | QA-PF-12 |
| PF-13 | P1 | Cần hoàn thiện không gian công việc theo từng vai trò | P | IMPROVE | WP-08 | WP08-01, WP08-02, WP08-03 | QA-PF-13 |
| PF-14 | P1 | Cần đo hiệu quả thực tế của AI thay vì tỷ lệ duyệt | C | IMPROVE | WP-21 | WP21-01, WP21-02, WP21-03 | QA-PF-14 |
| PF-15 | P1 | Thiếu hành trình dẫn dắt chuyển đổi số toàn diện | P | ADD | WP-10 | WP10-01, WP10-02 | QA-PF-15 |
| PF-16 | P2 | Workflow Editor chưa phải trung tâm thực thi quy trình | C | IMPROVE | WP-12 | WP12-01, WP12-03 | QA-PF-16 |
| PF-17 | P2 | Cần đồng bộ hướng dẫn sản phẩm với các phiên bản mới | P | IMPROVE | WP-01 | WP01-01, WP01-03, WP01-04 | QA-PF-17 |
| PF-18 | P0 | Chưa hiện thực hóa đầy đủ kỷ luật 5 RÕ | P | INTEGRATE | WP-05 | WP05-01, WP05-02, WP05-04 | QA-PF-18 |
| PF-19 | P0 | Thiếu hệ thống quản trị trách nhiệm RACI xuyên suốt | P | IMPROVE | WP-05 | WP05-01, WP05-02, WP05-04 | QA-PF-19 |
| PF-20 | P0 | Thiếu vòng đời năng suất cá nhân | P | INTEGRATE | WP-06 | WP06-01, WP06-02, WP06-03 | QA-PF-20 |
| PF-21 | P1 | Chưa liên kết KPI, OKR với công việc và quy trình | P | INTEGRATE | WP-05 | WP05-01, WP05-03, WP05-04 | QA-PF-21 |
| PF-22 | P1 | Chưa hoàn thiện GTD và MoSCoW | P | IMPROVE | WP-06 | WP06-01, WP06-02, WP06-03 | QA-PF-22 |
| PF-23 | P0 | Chưa hoàn thiện vòng đời tri thức CODE – PARA | P | IMPROVE | WP-07 | WP07-01, WP07-02 | QA-PF-23 |
| PF-24 | P0 | Workspace chưa phát huy đầy đủ vai trò DX-Portal | P | IMPROVE | WP-08 | WP08-01, WP08-02, WP08-03 | QA-PF-24 |
| PF-25 | P1 | Thiếu quản trị giao tiếp nội bộ theo luồng | P | INTEGRATE | WP-09 | WP09-01, WP09-02, WP09-03 | QA-PF-25 |
| PF-26 | P1 | Chưa xác nhận cơ chế đào tạo và kế thừa tri thức | U | VERIFY | WP-11 | WP11-03, WP11-04 | QA-PF-26 |
| PF-27 | P1 | Chưa xác nhận môi trường Sandbox thực hành DX-Lab | P | IMPROVE | WP-11 | WP11-01, WP11-02 | QA-PF-27 |
| PF-28 | P1 | Cần xác định ngưỡng nâng cấp và mở rộng công nghệ | P | VERIFY | WP-10 | WP10-01, WP10-03 | QA-PF-28 |
| PF-29 | P0 | Chuẩn hóa Poka-Yoke đa tầng | P | IMPROVE | WP-13 | WP13-01, WP13-02, WP13-03 | QA-PF-29 |
| PF-30 | P0 | Quản trị vòng đời yêu cầu nghiệp vụ | P | INTEGRATE | WP-09 | WP09-01, WP09-02, WP09-03 | QA-PF-30 |
| PF-31 | P1 | Quản trị SLA và CSAT | P | IMPROVE | WP-09 | WP09-01, WP09-02, WP09-03 | QA-PF-31 |
| PF-32 | P0 | Giám sát sự kiện, lỗi và xử lý trùng lặp | P | IMPROVE | WP-12 | WP12-01, WP12-02, WP12-04 | QA-PF-32 |
| PF-33 | P1 | Phân lớp kiến trúc ứng dụng Hybrid | P | VERIFY | WP-14 | WP14-01, WP14-02, WP14-03 | QA-PF-33 |
| PF-34 | P1 | Quản trị dự án và phụ thuộc công việc | U | DEFER | WP-15 | WP15-01, WP15-02 | QA-PF-34 |
| PF-35 | P0 | Liên thông dữ liệu chủ giữa các plugin | P | INTEGRATE | WP-16 | WP16-01, WP16-02, WP16-03, WP16-04 | QA-PF-35 |
| PF-36 | P0 | Phân biệt Leading và Lagging Indicators | P | IMPROVE | WP-08 | WP08-01, WP08-02, WP08-03 | QA-PF-36 |
| PF-37 | P0 | Hoàn thiện hệ thống trợ giúp quyết định DSS | P | IMPROVE | WP-08 | WP08-01, WP08-02, WP08-03 | QA-PF-37 |
| PF-38 | P1 | Phân tích và truy vết nguyên nhân | P | IMPROVE | WP-18 | WP18-01, WP18-02 | QA-PF-38 |
| PF-39 | P0 | Quản trị chất lượng và độ tin cậy dữ liệu | P | IMPROVE | WP-17 | WP17-01, WP17-02, WP17-03 | QA-PF-39 |
| PF-40 | P0 | Truy vết nguồn gốc dữ liệu | P | IMPROVE | WP-17 | WP17-01, WP17-02, WP17-03 | QA-PF-40 |
| PF-41 | P0 | Danh mục và chuẩn công thức chỉ số | P | ADD | WP-16 | WP16-01, WP16-02, WP16-03, WP16-04 | QA-PF-41 |
| PF-42 | P1 | Chủ quyền tài sản số và khả năng di chuyển | P | IMPROVE | WP-07 | WP07-01, WP07-03 | QA-PF-42 |
| PF-43 | P1 | Báo cáo định kỳ và Data Snapshot | P | IMPROVE | WP-17 | WP17-01, WP17-02, WP17-03 | QA-PF-43 |
| PF-44 | P2 | Kiến trúc Data Fabric khi vượt ngưỡng | U | DEFER | WP-18 | WP18-03 | QA-PF-44 |
| PF-45 | P1 | Chuyển AI-Assisted sang AI-Native | P | IMPROVE | WP-21 | WP21-01, WP21-03 | QA-PF-45 |
| PF-46 | P1 | Hồ sơ trách nhiệm 5 RÕ cho Agent | P | IMPROVE | WP-19 | WP19-01, WP19-02, WP19-03 | QA-PF-46 |
| PF-47 | P0 | Quản trị an toàn dữ liệu AI | P | IMPROVE | WP-19 | WP19-01, WP19-02, WP19-03 | QA-PF-47 |
| PF-48 | P1 | Kiến trúc Hybrid ML – LLM | P | VERIFY | WP-20 | WP20-01, WP20-02 | QA-PF-48 |
| PF-49 | P2 | Knowledge Graph và Semantic Layer | U | DEFER | WP-20 | WP20-01, WP20-03 | QA-PF-49 |
| PF-50 | P1 | Vòng lặp thực thi Agentic khép kín | P | INTEGRATE | WP-19 | WP19-01, WP19-02, WP19-03 | QA-PF-50 |
| PF-51 | P1 | AI Observability và Evaluation | P | IMPROVE | WP-21 | WP21-01, WP21-02 | QA-PF-51 |
| PF-52 | P1 | Quản trị chi phí AI | P | IMPROVE | WP-21 | WP21-01, WP21-02 | QA-PF-52 |
| PF-53 | P0 | Định cỡ sản phẩm theo tổ chức | U | VERIFY | WP-02 | WP02-01, WP02-02, WP02-03 | QA-PF-53 |
| PF-54 | P0 | Chiến lược triển khai đánh lấn dần | P | VERIFY | WP-02 | WP02-01, WP02-03 | QA-PF-54 |
| PF-55 | P0 | Môi trường thử nghiệm cho Key Users | P | IMPROVE | WP-11 | WP11-01, WP11-02, WP11-04 | QA-PF-55 |
| PF-56 | P0 | Đo lường mức độ tiếp nhận hệ thống | U | VERIFY | WP-02 | WP02-01, WP02-02 | QA-PF-56 |
| PF-57 | P1 | Digital Playbook | P | IMPROVE | WP-11 | WP11-03 | QA-PF-57 |
| PF-58 | P1 | Đào tạo và hội nhập nhân sự số | U | VERIFY | WP-11 | WP11-03, WP11-04 | QA-PF-58 |
| PF-59 | P2 | Cơ chế tự cải tiến tổ chức | P | DEFER | WP-21 | WP21-04 | QA-PF-59 |
| PF-60 | P0 | Kiến trúc an toàn thông tin xuyên HPDI | P | VERIFY | WP-22 | WP22-01, WP22-02, WP22-04 | QA-PF-60 |
| PF-61 | P0 | Phân loại tài sản số theo bốn cấp độ | U | IMPROVE | WP-22 | WP22-01, WP22-02 | QA-PF-61 |
| PF-62 | P0 | Privacy by Design | P | IMPROVE | WP-22 | WP22-01, WP22-02, WP22-03 | QA-PF-62 |
| PF-63 | P0 | Quản trị vòng đời dữ liệu cá nhân | P | VERIFY | WP-22 | WP22-01, WP22-03, WP22-04 | QA-PF-63 |
| PF-64 | P0 | Zero Trust và đặc quyền tối thiểu | P | IMPROVE | WP-22 | WP22-01, WP22-02 | QA-PF-64 |
| PF-65 | P0 | Thu hồi quyền truy cập và bàn giao tài sản | U | VERIFY | WP-23 | WP23-01, WP23-03 | QA-PF-65 |
| PF-66 | P0 | Sao lưu, khôi phục, RTO và RPO | U | VERIFY | WP-23 | WP23-01, WP23-02 | QA-PF-66 |
| PF-67 | P1 | Sổ tay ứng phó sự cố | U | ADD | WP-23 | WP23-01, WP23-03 | QA-PF-67 |
| PF-68 | P1 | Kiểm soát thất thoát dữ liệu | U | VERIFY | WP-22 | WP22-01, WP22-02, WP22-04 | QA-PF-68 |
| PF-69 | P1 | Đo lường Knowledge ROI | U | VERIFY | WP-24 | WP24-01, WP24-02, WP24-03 | QA-PF-69 |
| PF-70 | P0 | Đo lường Operational ROI | U | VERIFY | WP-24 | WP24-01, WP24-02, WP24-03 | QA-PF-70 |
| PF-71 | P1 | Đo lường Decision ROI | U | VERIFY | WP-24 | WP24-01, WP24-02, WP24-03 | QA-PF-71 |
| PF-72 | P1 | Đo lường hiệu ứng đòn bẩy AI | P | VERIFY | WP-24 | WP24-01, WP24-02, WP24-03 | QA-PF-72 |
| PF-73 | P1 | Quản trị và bảo trì 5S Số | P | IMPROVE | WP-25 | WP25-01, WP25-02 | QA-PF-73 |
| PF-74 | P1 | Kiểm toán hệ thống định kỳ | P | IMPROVE | WP-25 | WP25-01, WP25-02 | QA-PF-74 |
| PF-75 | P1 | Giám sát tải trọng và hiệu năng | U | VERIFY | WP-25 | WP25-01, WP25-02, WP25-03 | QA-PF-75 |
| PF-76 | P1 | Quản trị TCO và chiến lược nâng cấp | U | VERIFY | WP-25 | WP25-01, WP25-03 | QA-PF-76 |

## Chi tiết từng vấn đề

### PF-01 — HPDI còn phụ thuộc nghiệp vụ chè
**P0 | Đã xác nhận đặc tính tại baseline | FIX | WP-03**

- Căn cứ: 2.2. Khung chỉ số DTI: Kế thừa Bộ tiêu chí Đánh giá mức độ Chuyển đổi số Doanh nghiệp (trang 16/82); 2.4. Phương pháp luận: Thuật toán Ánh xạ và Dashboard HPDI (trang 18/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-2-mo-hinh-hpdi-va-phuong-phap-danh-gia-nang-luc-so-dti/2.2.-khung-chi-so-dti-ke-thua-bo-tieu-chi-danh-gia-muc-do-chuyen-doi-so-doanh-nghiep https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-2-mo-hinh-hpdi-va-phuong-phap-danh-gia-nang-luc-so-dti/2.4.-phuong-phap-luan-thuat-toan-anh-xa-va-dashboard-hpdi
- Mã / nguồn audit v0.1: AS01,AS02,AS03. AS01: `apps/web/src/domain/hpdi/hpdi-maturity.ts` chỉ dùng tỷ lệ nghiệp vụ
AS02: `apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts` đo PHI, telemetry, duyệt AI
AS03: `hpdi-maturity.ts` nhân tỷ lệ nghiệp vụ với 30, H phần còn lại
- Hiện trạng / nguyên nhân hoặc giả thuyết: Nguồn HPDI dùng nhật ký, phiếu cân, IoT và tỷ lệ duyệt; không phải phép ánh xạ DTI × Supp.
- Hướng xử lý: Tách chỉ số nghiệp vụ chè khỏi đánh giá tổ chức; triển khai domain độc lập ngành, adapter bằng chứng có phiên bản.
- Nghiệm thu / kiểm chứng: Tenant 0 plugin và tenant chè cùng dùng hợp đồng assessment; fixture thiếu dữ liệu không trả điểm chính thức.
- Task: WP03-01, WP03-02, WP03-03, WP03-05; Test: QA-PF-01.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/hpdi/hpdi-maturity.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/__tests__/domain/hpdi-maturity.test.ts

### PF-02 — Điểm HPDI có thể cao khi thiếu bằng chứng
**P0 | Đã xác nhận đặc tính tại baseline | FIX | WP-03**

- Căn cứ: 2.4. Phương pháp luận: Thuật toán Ánh xạ và Dashboard HPDI (trang 18/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-2-mo-hinh-hpdi-va-phuong-phap-danh-gia-nang-luc-so-dti/2.4.-phuong-phap-luan-thuat-toan-anh-xa-va-dashboard-hpdi
- Mã / nguồn audit v0.1: AS03,D03. AS03: `hpdi-maturity.ts` nhân tỷ lệ nghiệp vụ với 30, H phần còn lại
D03: `platform/dataops/dxos_dataops/quality.py` chỉ thống kê sensor/reject; `countsOrZero` HPDI
- Hiện trạng / nguyên nhân hoặc giả thuyết: mean bỏ null, 5 nhật ký review đủ cho tổng 100; source chuyển lỗi sang 0.
- Hướng xử lý: Phân biệt observed zero, missing, error, N/A; hiển thị coverage; chặn snapshot chính thức khi thiếu điều kiện.
- Nghiệm thu / kiểm chứng: 5 nhật ký, không chứng cứ H/D/I: không hiển thị 100/100 như trưởng thành đầy đủ; lỗi source hiện riêng.
- Task: WP03-01, WP03-02, WP03-03, WP03-04, WP03-05; Test: QA-PF-02.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/hpdi/hpdi-maturity.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/__tests__/domain/hpdi-maturity.test.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/platform/dataops/dxos_dataops/quality.py; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts

### PF-03 — Vitality có công thức mặc định dễ đánh giá quá cao
**P0 | Đã xác nhận đặc tính tại baseline | FIX | WP-04**

- Căn cứ: 7.2. Khai thác Tài sản: Hệ thống Trợ giúp Ra Quyết định & Văn hóa Dữ liệu (trang 50/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.2.-khai-thac-tai-san-he-thong-tro-giup-ra-quyet-dinh-and-van-hoa-du-lieu
- Mã / nguồn audit v0.1: AS05,D02. AS05: UI: `apps/web/src/domain/vitality/organization-vitality.ts`
D02: `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước)
- Hiện trạng / nguyên nhân hoặc giả thuyết: Công thức vận hành thưởng số app, mặc định compliance=1 và validRate=.85; fixture có điều kiện hasData.
- Hướng xử lý: Bỏ app bonus và mặc định có lợi; chuẩn hóa KPI outcome theo ngành, provenance, coverage.
- Nghiệm thu / kiểm chứng: Fixture 5 app, 0 asset/record không được điểm 95; có nhãn thiếu dữ liệu và lý do.
- Task: WP04-01, WP04-02, WP04-03; Test: QA-PF-03.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/domain/vitality/organization-vitality.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/DirectorBoardView.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx

### PF-04 — Hai repository và các nhánh đang phát triển lệch
**P0 | Đã xác nhận đặc tính tại baseline | INTEGRATE | WP-01**

- Căn cứ: 1.4. Khái niệm Hệ điều hành doanh nghiệp số (DX-OS) (trang 13/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-1-kien-truc-doanh-nghiep-va-he-dieu-hanh-so/1.4.-khai-niem-he-dieu-hanh-doanh-nghiep-so-dx-os
- Mã / nguồn audit v0.1: EA02. EA02: `miniapps/`, manifest, `docs/demo-and-qa.md`; CI Store & Apps và Sector Acceptance
- Hiện trạng / nguyên nhân hoặc giả thuyết: Core main 0209a50a6d33, UI v4 f74cd38935c9; UI main CI khác baseline.
- Hướng xử lý: Lập diff, chọn nguồn phát hành, ADR merge/rebase và contract test, không ghi đè UI.
- Nghiệm thu / kiểm chứng: Build SHA tích hợp truy được cả hai đầu; CI bắt buộc và rollback thử nghiệm thành công.
- Task: WP01-01, WP01-02, WP01-03; Test: QA-PF-04.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/miniapps; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190; https://github.com/maiychrus25/OpenCoop-UI-Workspace/actions/runs/46882171815

### PF-05 — Cần phân biệt dữ liệu mẫu với dữ liệu thật trong Workspace
**P0 | Đã xác nhận đặc tính tại baseline | FIX | WP-01**

- Căn cứ: HỘP CÁT DX-LAB (trang 4/82); 5.4. Cổng Thông tin Nội bộ (DX-Portal): Giao diện Tương tác Tri thức Tập trung (trang 35/82). https://opendigitransform.gitbook.io/dx-os/hop-cat-dx-lab https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.4.-cong-thong-tin-noi-bo-dx-portal-giao-dien-tuong-tac-tri-thuc-tap-trung
- Mã / nguồn audit v0.1: H06,R02. H06: UI: `WorkspaceShell.tsx`, `WorkspaceApps.tsx`; Core `CoreDashboard.tsx`
R02: Pilot polish ghi nhận kế hoạch demo TC, không có transcript/UAT thật đã xác minh
- Hiện trạng / nguyên nhân hoặc giả thuyết: Workspace chứa sample/local prefs; prototype đúng yêu cầu nhưng có rủi ro nếu đưa vào production.
- Hướng xử lý: Inventory mock routes và cờ môi trường; gắn nhãn sandbox; real action chỉ báo thành công sau API.
- Nghiệm thu / kiểm chứng: Tắt demo flag: không xuất hiện sample approve/install/records; API lỗi không báo thành công.
- Task: WP01-04; Test: QA-PF-05.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceShell.tsx; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceApps.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md

### PF-06 — Chưa đủ bằng chứng người dùng thật và ROI
**P0 | Chưa đủ bằng chứng | VERIFY | WP-02**

- Căn cứ: 1.2. Bản thiết kế cốt lõi - Kiến trúc doanh nghiệp (EA) (trang 11/82); 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-1-kien-truc-doanh-nghiep-va-he-dieu-hanh-so/1.2.-ban-thiet-ke-cot-loi-kien-truc-doanh-nghiep-ea https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: EA01,R02,V01. EA01: `docs/business-analysis.md` xác định 8 pain point chè; `docs/demo-and-qa.md` ưu tiên trình diễn lõi + plugin
R02: Pilot polish ghi nhận kế hoạch demo TC, không có transcript/UAT thật đã xác minh
V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có demo, nghiên cứu thứ cấp; không có phỏng vấn/quan sát hoặc baseline được xác nhận.
- Hướng xử lý: Nghiên cứu 2–3 HTX, chọn 1 pilot có owner, baseline ẩn danh; đo lại sau pilot.
- Nghiệm thu / kiểm chứng: Phiếu evidence có nguồn, vai trò, thời điểm, mẫu số; sponsor và key users xác nhận quick win.
- Task: WP02-01, WP02-02; Test: QA-PF-06.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/business-analysis.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-07 — Core OS chưa có HPDI tổng quát cho mọi tổ chức
**P0 | Đã xác nhận đặc tính tại baseline | FIX | WP-03**

- Căn cứ: 2.4. Phương pháp luận: Thuật toán Ánh xạ và Dashboard HPDI (trang 18/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-2-mo-hinh-hpdi-va-phuong-phap-danh-gia-nang-luc-so-dti/2.4.-phuong-phap-luan-thuat-toan-anh-xa-va-dashboard-hpdi
- Mã / nguồn audit v0.1: AS04. AS04: `HpdiMaturityCard.tsx`, `ManagerDashboard`; `CoreDashboard.tsx` không gọi HPDI
- Hiện trạng / nguyên nhân hoặc giả thuyết: Nhánh CoreDashboard non-tea trả greeting, notices, app cards; HPDI chỉ ở nhánh chè.
- Hướng xử lý: Đưa assessment card vào core neutral theo quyền; không truy bảng chè nếu không bật.
- Nghiệm thu / kiểm chứng: Tenant 0 plugin mở assessment, chỉ thấy dữ liệu tổ chức mình và trạng thái chưa đánh giá.
- Task: WP03-01, WP03-04, WP03-05; Test: QA-PF-07.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/HpdiMaturityCard.tsx

### PF-08 — Chưa có quản trị trách nhiệm và công việc xuyên suốt
**P1 | Có một phần / cần xác minh thêm | INTEGRATE | WP-05**

- Căn cứ: 3.2. Kỷ luật "5 RÕ" - Bản lề nối giữa Quản trị và Số hóa (trang 23/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-3-triet-ly-quan-tri-cot-loi-ky-luat-and-van-hoa-so/3.2.-ky-luat-5-ro-ban-le-noi-giua-quan-tri-va-so-hoa
- Mã / nguồn audit v0.1: H01,H02,H03. H01: `htx_memberships`, `TenantGuard`, `StaffTaskService.ts`
H02: `StaffTaskService.ts`, `application/agent/strategy/goal-sources.ts`, issues #208/209
H03: `WorkflowCoreService.ts`, `PostgresWorkflowCoreStore.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: StaffTaskService có giao việc; chưa xác minh liên kết owner, outcome, deadline, nghiệp vụ toàn tổ chức.
- Hướng xử lý: Tái dùng task lifecycle, bổ sung tham chiếu nghiệp vụ và người chịu trách nhiệm, chỉ thêm trường thiếu.
- Nghiệm thu / kiểm chứng: Cảnh báo sinh nhiệm vụ duy nhất; giao lại vẫn giữ audit, tiêu chuẩn hoàn thành và source ref.
- Task: WP05-01, WP05-02, WP05-04; Test: QA-PF-08.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/strategy/goal-sources.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts

### PF-09 — Thiếu trung tâm quản trị vòng đời quy trình
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-12**

- Căn cứ: 6.1. Kiến trúc Không gian \[P]: Tiêu chuẩn hóa Luồng nghiệp vụ số (trang 40/82); 6.5. Trục Tự động hóa Đa kênh: Đồng bộ Quy trình với Apps Script và N8N (trang 44/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.1.-kien-truc-khong-gian-p-tieu-chuan-hoa-luong-nghiep-vu-so https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.5.-truc-tu-dong-hoa-da-kenh-dong-bo-quy-trinh-voi-apps-script-va-n8n
- Mã / nguồn audit v0.1: P03,H03. P03: `WorkflowCoreService.ts` kiểm chứng outbox event, claim/release, rate limit; `PostgresWorkflowCoreStore.ts`
H03: `WorkflowCoreService.ts`, `PostgresWorkflowCoreStore.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: WorkflowCoreService có 5 ops; editor bản nháp chưa phải runtime management.
- Hướng xử lý: Inventory workflow, phiên bản, trạng thái, lỗi/retry; ưu tiên visibility và existing engine.
- Nghiệm thu / kiểm chứng: Người điều phối truy trigger→run→error→retry→outcome theo correlation ID; không cần engine mới.
- Task: WP12-01, WP12-02, WP12-03, WP12-04; Test: QA-PF-09.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/workflow-core/PostgresWorkflowCoreStore.ts; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/app/manager/ai/workflows/WorkflowEditor.tsx

### PF-10 — HRM và ERP mới ở phạm vi bước đầu
**P1 | Có một phần / cần xác minh thêm | VERIFY | WP-14**

- Căn cứ: 6.6. Vượt ngưỡng: Mở rộng Quy trình và Công cụ Không gian \[P] (trang 45/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.6.-vuot-nguong-mo-rong-quy-trinh-va-cong-cu-khong-gian-p
- Mã / nguồn audit v0.1: P05. P05: `miniapps/`, coop-ledger, org-hrm/erp spec; issue #196
- Hiện trạng / nguyên nhân hoặc giả thuyết: Manifest v4 0.1, HRM danh bạ và ERP tài sản; chưa xác minh nghiệp vụ mở rộng.
- Hướng xử lý: Audit theo phạm vi pilot; chỉ hoàn thiện gap thực sự; tích hợp chuyên biệt trước tự xây.
- Nghiệm thu / kiểm chứng: PO duyệt capability matrix, route/API/test có bằng chứng; ngoài pilot được hoãn.
- Task: WP14-01, WP14-02, WP14-03; Test: QA-PF-10.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/miniapps/org-hrm/app.yaml; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/miniapps/org-erp/app.yaml; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/miniapps

### PF-11 — Chưa có chuẩn chỉ số chung xuyên plugin
**P1 | Có một phần / cần xác minh thêm | INTEGRATE | WP-16**

- Căn cứ: 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: D04. D04: `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Metric tính riêng theo dashboard/AI; có một số hàm cải tiến, chưa đủ registry.
- Hướng xử lý: Metric registry tối thiểu cho pilot: formula version, unit, time window, owner, source.
- Nghiệm thu / kiểm chứng: Cùng kỳ và scope, UI và AI đọc cùng metric ID/version và kết quả đối soát.
- Task: WP16-01, WP16-02, WP16-03, WP16-04; Test: QA-PF-11.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-12 — Thiếu góc nhìn chất lượng và độ tin cậy dữ liệu
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-17**

- Căn cứ: 7.4. Vượt ngưỡng: Bản đồ Công nghệ Hạ tầng Dữ liệu Chuyên sâu (trang 52/82); 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.4.-vuot-nguong-ban-do-cong-nghe-ha-tang-du-lieu-chuyen-sau https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: D03. D03: `platform/dataops/dxos_dataops/quality.py` chỉ thống kê sensor/reject; `countsOrZero` HPDI
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có quality telemetry; lỗi HPDI bị chuyển 0; chưa có đánh giá coverage chung.
- Hướng xử lý: Hiển thị completeness, freshness, error và scope của KPI; quality gate cho AI.
- Nghiệm thu / kiểm chứng: Nguồn stale/error hoặc mẫu không đủ hiển thị cảnh báo, không tự gán xanh.
- Task: WP17-01, WP17-02, WP17-03; Test: QA-PF-12.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/platform/dataops/dxos_dataops/quality.py; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts

### PF-13 — Cần hoàn thiện không gian công việc theo từng vai trò
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-08**

- Căn cứ: 5.1. Kiến trúc Không gian \[H]: Tiêu chuẩn hóa Môi trường Làm việc số (trang 32/82); 5.4. Cổng Thông tin Nội bộ (DX-Portal): Giao diện Tương tác Tri thức Tập trung (trang 35/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.1.-kien-truc-khong-gian-h-tieu-chuan-hoa-moi-truong-lam-viec-so https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.4.-cong-thong-tin-noi-bo-dx-portal-giao-dien-tuong-tac-tri-thuc-tap-trung
- Mã / nguồn audit v0.1: H06,D02. H06: UI: `WorkspaceShell.tsx`, `WorkspaceApps.tsx`; Core `CoreDashboard.tsx`
D02: `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước)
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có dashboard vai trò, nhưng nhiều chỉ số chung; chưa thử usability người thật.
- Hướng xử lý: Thiết kế home theo trách nhiệm: việc hôm nay, tiền, rủi ro, quyết định; mobile đơn giản.
- Nghiệm thu / kiểm chứng: Mỗi vai hoàn thành tác vụ mục tiêu trên staging; ghi thời gian/lỗi, mục tiêu lãnh đạo ≤60s thử nghiệm.
- Task: WP08-01, WP08-02, WP08-03; Test: QA-PF-13.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceShell.tsx; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceApps.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/DirectorBoardView.tsx

### PF-14 — Cần đo hiệu quả thực tế của AI thay vì tỷ lệ duyệt
**P1 | Đã xác nhận đặc tính tại baseline | IMPROVE | WP-21**

- Căn cứ: 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82); 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: AS02,I05,V01. AS02: `apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts` đo PHI, telemetry, duyệt AI
I05: `improvement-metrics.ts` tính reject, chờ duyệt, missed days; A10/A11 issues
V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: I proxy đếm phê duyệt kể cả failed, không phản ánh thực thi; improvement metrics bước đầu.
- Hướng xử lý: Đo execution/outcome, rework, cost và thời gian; approval là diagnostic, không phải value.
- Nghiệm thu / kiểm chứng: Approved nhưng failed không tăng success/ROI; outcome đã xác nhận mới được tính.
- Task: WP21-01, WP21-02, WP21-03; Test: QA-PF-14.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209

### PF-15 — Thiếu hành trình dẫn dắt chuyển đổi số toàn diện
**P1 | Có một phần / cần xác minh thêm | ADD | WP-10**

- Căn cứ: 2.5. Xây dựng Chiến lược "Nhả khớp" và Kiến trúc luồng chảy (trang 19/82); 9.2. Chiến lược triển khai hệ thống: Tập trung vào quy trình trọng yếu (trang 64/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-2-mo-hinh-hpdi-va-phuong-phap-danh-gia-nang-luc-so-dti/2.5.-xay-dung-chien-luoc-nha-khop-va-kien-truc-luong-chay https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.2.-chien-luoc-trien-khai-he-thong-tap-trung-vao-quy-trinh-trong-yeu
- Mã / nguồn audit v0.1: AS04,R01. AS04: `HpdiMaturityCard.tsx`, `ManagerDashboard`; `CoreDashboard.tsx` không gọi HPDI
R01: `docs/business-analysis.md`, `docs/demo-and-qa.md`, nhiều plugin
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có plugin và onboarding cục bộ; chưa xác nhận hành trình chẩn đoán→quick win→đo lại.
- Hướng xử lý: Xây luồng nhẹ trong Core, reuse goals/tasks/assessment, không tạo bộ app độc lập.
- Nghiệm thu / kiểm chứng: Từ assessment có mục tiêu cải tiến, owner, baseline, review; hoãn bước AI nếu P/D chưa đủ.
- Task: WP10-01, WP10-02; Test: QA-PF-15.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/HpdiMaturityCard.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/business-analysis.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md

### PF-16 — Workflow Editor chưa phải trung tâm thực thi quy trình
**P2 | Đã xác nhận đặc tính tại baseline | IMPROVE | WP-12**

- Căn cứ: 6.1. Kiến trúc Không gian \[P]: Tiêu chuẩn hóa Luồng nghiệp vụ số (trang 40/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.1.-kien-truc-khong-gian-p-tieu-chuan-hoa-luong-nghiep-vu-so
- Mã / nguồn audit v0.1: P03,P04. P03: `WorkflowCoreService.ts` kiểm chứng outbox event, claim/release, rate limit; `PostgresWorkflowCoreStore.ts`
P04: Core staff tasks, UI workflow draft
- Hiện trạng / nguyên nhân hoặc giả thuyết: WorkflowEditor trên v4 lưu draft localStorage/xuất JSON, chưa xác minh publish/run integration.
- Hướng xử lý: Gắn nhãn draft; nghiên cứu import/version/publish vào engine hiện hữu có kiểm duyệt.
- Nghiệm thu / kiểm chứng: Draft không thực thi production; publish cần validate, quyền, version, rollback và audit.
- Task: WP12-01, WP12-03; Test: QA-PF-16.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/workflow-core/PostgresWorkflowCoreStore.ts; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/app/manager/ai/workflows/WorkflowEditor.tsx

### PF-17 — Cần đồng bộ hướng dẫn sản phẩm với các phiên bản mới
**P2 | Có một phần / cần xác minh thêm | IMPROVE | WP-01**

- Căn cứ: 9.4. Thể chế hóa Hệ điều hành số trong tổ chức (trang 66/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.4.-the-che-hoa-he-dieu-hanh-so-trong-to-chuc
- Mã / nguồn audit v0.1: EA02,H08. EA02: `miniapps/`, manifest, `docs/demo-and-qa.md`; CI Store & Apps và Sector Acceptance
H08: `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Docs và code từng drift; demo docs mô tả release khác UI.
- Hướng xử lý: Release note, route/manifest inventory, hướng dẫn đúng SHA; link kiểm thử.
- Nghiệm thu / kiểm chứng: Doc smoke: mỗi route trong hướng dẫn hoạt động với role/flag của release; thay đổi có owner.
- Task: WP01-01, WP01-03, WP01-04; Test: QA-PF-17.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/miniapps; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190; https://github.com/maiychrus25/OpenCoop-UI-Workspace/actions/runs/46882171815; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md

### PF-18 — Chưa hiện thực hóa đầy đủ kỷ luật 5 RÕ
**P0 | Có một phần / cần xác minh thêm | INTEGRATE | WP-05**

- Căn cứ: 3.2. Kỷ luật "5 RÕ" - Bản lề nối giữa Quản trị và Số hóa (trang 23/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-3-triet-ly-quan-tri-cot-loi-ky-luat-and-van-hoa-so/3.2.-ky-luat-5-ro-ban-le-noi-giua-quan-tri-va-so-hoa
- Mã / nguồn audit v0.1: H01,H02,H03. H01: `htx_memberships`, `TenantGuard`, `StaffTaskService.ts`
H02: `StaffTaskService.ts`, `application/agent/strategy/goal-sources.ts`, issues #208/209
H03: `WorkflowCoreService.ts`, `PostgresWorkflowCoreStore.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: RBAC, quy trình, task có; chưa chứng minh toàn bộ 5 RÕ.
- Hướng xử lý: Chuẩn mẫu quy trình gồm role, owner, flow, acceptance, source of truth.
- Nghiệm thu / kiểm chứng: Một luồng pilot có ma trận 5 RÕ đầy đủ, server thực thi quyền và gate.
- Task: WP05-01, WP05-02, WP05-04; Test: QA-PF-18.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/strategy/goal-sources.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts

### PF-19 — Thiếu hệ thống quản trị trách nhiệm RACI xuyên suốt
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-05**

- Căn cứ: 3.2. Kỷ luật "5 RÕ" - Bản lề nối giữa Quản trị và Số hóa (trang 23/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-3-triet-ly-quan-tri-cot-loi-ky-luat-and-van-hoa-so/3.2.-ky-luat-5-ro-ban-le-noi-giua-quan-tri-va-so-hoa
- Mã / nguồn audit v0.1: H01. H01: `htx_memberships`, `TenantGuard`, `StaffTaskService.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: RBAC/htx_memberships đã có; không suy ra RACI theo bước.
- Hướng xử lý: Ánh xạ RACI của pilot sang permission, owner duy nhất và người thay thế.
- Nghiệm thu / kiểm chứng: Hai vai có quyền khác nhau; chỉ đúng A duyệt, chuyển giao audit, không orphan task.
- Task: WP05-01, WP05-02, WP05-04; Test: QA-PF-19.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts

### PF-20 — Thiếu vòng đời năng suất cá nhân
**P0 | Có một phần / cần xác minh thêm | INTEGRATE | WP-06**

- Căn cứ: 5.2. Lõi Năng suất Cá nhân: Kiểm soát Ý tưởng & Hành động (trang 33/82); 3.3. Văn hóa "3 Chuyên - 2 Thức" - Bộ gen của Nhân sự Số (trang 24/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.2.-loi-nang-suat-ca-nhan-kiem-soat-y-tuong-and-hanh-dong https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-3-triet-ly-quan-tri-cot-loi-ky-luat-and-van-hoa-so/3.3.-van-hoa-3-chuyen-2-thuc-bo-gen-cua-nhan-su-so
- Mã / nguồn audit v0.1: H04. H04: UI: `WorkspaceShell.tsx` Quick Notes; Core `StaffTaskService.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Quick Notes local, staff tasks; chưa xác minh capture→commit→complete.
- Hướng xử lý: Kết nối inbox/notes/tasks/calendar/knowledge theo 1 luồng; ưu tiên reuse.
- Nghiệm thu / kiểm chứng: Từ ghi chú tạo task, lên lịch, hoàn thành có link kết quả; reload không mất task.
- Task: WP06-01, WP06-02, WP06-03; Test: QA-PF-20.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceShell.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts

### PF-21 — Chưa liên kết KPI, OKR với công việc và quy trình
**P1 | Có một phần / cần xác minh thêm | INTEGRATE | WP-05**

- Căn cứ: 3.2. Kỷ luật "5 RÕ" - Bản lề nối giữa Quản trị và Số hóa (trang 23/82). https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-3-triet-ly-quan-tri-cot-loi-ky-luat-and-van-hoa-so/3.2.-ky-luat-5-ro-ban-le-noi-giua-quan-tri-va-so-hoa
- Mã / nguồn audit v0.1: H02,I05. H02: `StaffTaskService.ts`, `application/agent/strategy/goal-sources.ts`, issues #208/209
I05: `improvement-metrics.ts` tính reject, chờ duyệt, missed days; A10/A11 issues
- Hiện trạng / nguyên nhân hoặc giả thuyết: Goal sources tồn tại; #208/209 ghi nhận drift/missed quarter.
- Hướng xử lý: Mục tiêu có metric owner/version và liên kết task; tái hiện issue trước sửa.
- Nghiệm thu / kiểm chứng: Tạo mục tiêu giữa quý hoặc đổi target: hệ thống không bỏ qua và hiển thị kết quả đúng kỳ.
- Task: WP05-01, WP05-03, WP05-04; Test: QA-PF-21.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/strategy/goal-sources.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-22 — Chưa hoàn thiện GTD và MoSCoW
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-06**

- Căn cứ: 5.2. Lõi Năng suất Cá nhân: Kiểm soát Ý tưởng & Hành động (trang 33/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.2.-loi-nang-suat-ca-nhan-kiem-soat-y-tuong-and-hanh-dong
- Mã / nguồn audit v0.1: H04. H04: UI: `WorkspaceShell.tsx` Quick Notes; Core `StaffTaskService.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa xác nhận inbox, priority, time blocking đồng bộ.
- Hướng xử lý: Chốt triage capture, actionable, waiting, reference; priority MoSCoW và calendar adapter.
- Nghiệm thu / kiểm chứng: Ghi chú không actionable chuyển reference; Must/Should/Could/Won't xử lý đúng, lịch không ghi đè không phép.
- Task: WP06-01, WP06-02, WP06-03; Test: QA-PF-22.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceShell.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts

### PF-23 — Chưa hoàn thiện vòng đời tri thức CODE – PARA
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-07**

- Căn cứ: 5.3. Tiêu chuẩn hóa Kiểm soát Không gian Lưu trữ: Giao thức Vận hành Lược đồ P.A.R.A (trang 34/82); 3.3. Văn hóa "3 Chuyên - 2 Thức" - Bộ gen của Nhân sự Số (trang 24/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.3.-tieu-chuan-hoa-kiem-soat-khong-gian-luu-tru-giao-thuc-van-hanh-luoc-do-p.a.r.a https://opendigitransform.gitbook.io/dx-os/phan-i-tu-duy-chien-luoc/chuong-3-triet-ly-quan-tri-cot-loi-ky-luat-and-van-hoa-so/3.3.-van-hoa-3-chuyen-2-thuc-bo-gen-cua-nhan-su-so
- Mã / nguồn audit v0.1: H05. H05: `document-namespace.ts`, `list-documents.usecase.ts`, `docs/templates/para-tea-cooperative/`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có storage namespace/templates; chưa xác minh curation, version, archive.
- Hướng xử lý: Projects/Areas có owner; đóng dự án, chọn lọc Resources, archive theo retention.
- Nghiệm thu / kiểm chứng: Đóng dự án giữ lịch sử, publish SOP có phiên bản và đúng quyền, RAG dùng bản hiệu lực.
- Task: WP07-01, WP07-02; Test: QA-PF-23.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/document/list-documents.usecase.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/templates/para-tea-cooperative

### PF-24 — Workspace chưa phát huy đầy đủ vai trò DX-Portal
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-08**

- Căn cứ: 5.4. Cổng Thông tin Nội bộ (DX-Portal): Giao diện Tương tác Tri thức Tập trung (trang 35/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.4.-cong-thong-tin-noi-bo-dx-portal-giao-dien-tuong-tac-tri-thuc-tap-trung
- Mã / nguồn audit v0.1: H06. H06: UI: `WorkspaceShell.tsx`, `WorkspaceApps.tsx`; Core `CoreDashboard.tsx`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Shell, dock, launcher có; chưa chứng minh Action Hub; một số mẫu.
- Hướng xử lý: Home theo vai trò gồm truyền thông, khởi tạo việc, tri thức, hành động ưu tiên.
- Nghiệm thu / kiểm chứng: Đăng nhập role: tìm SOP, mở đúng tác vụ, thấy việc cần làm mà không dò nhiều app.
- Task: WP08-01, WP08-02, WP08-03; Test: QA-PF-24.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceShell.tsx; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/components/layout/WorkspaceShell/WorkspaceApps.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx

### PF-25 — Thiếu quản trị giao tiếp nội bộ theo luồng
**P1 | Có một phần / cần xác minh thêm | INTEGRATE | WP-09**

- Căn cứ: 5.5. Trục Giao tiếp Tức thời: Tiêu chuẩn hóa Giao thức Truyền thông (Telegram) (trang 36/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.5.-truc-giao-tiep-tuc-thoi-tieu-chuan-hoa-giao-thuc-truyen-thong-telegram
- Mã / nguồn audit v0.1: H07,P02. H07: `WorkflowCoreService.ts`, care sessions, Zalo/Telegram outbox
P02: `WorkflowCoreService.ts` có care digest/handoff/feedback; staff tasks; mobile ticket path
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có kênh Zalo/Telegram/web, care handoff; chưa xác minh topics nội bộ và quyền.
- Hướng xử lý: Tận dụng hội thoại, phân luồng theo tổ chức/dự án, chuyển yêu cầu thành ticket có source.
- Nghiệm thu / kiểm chứng: Tin nhắn đúng nhóm tạo 1 ticket; người ngoài không đọc; thu hồi quyền và opt-out có hiệu lực.
- Task: WP09-01, WP09-02, WP09-03; Test: QA-PF-25.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts

### PF-26 — Chưa xác nhận cơ chế đào tạo và kế thừa tri thức
**P1 | Chưa đủ bằng chứng | VERIFY | WP-11**

- Căn cứ: 5.6. Vượt ngưỡng Kiến trúc: Tiến hóa Không gian Người dùng \[H] (trang 37/82); 9.4. Thể chế hóa Hệ điều hành số trong tổ chức (trang 66/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.6.-vuot-nguong-kien-truc-tien-hoa-khong-gian-nguoi-dung-h https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.4.-the-che-hoa-he-dieu-hanh-so-trong-to-chuc
- Mã / nguồn audit v0.1: H08,H05. H08: `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md`
H05: `document-namespace.ts`, `list-documents.usecase.ts`, `docs/templates/para-tea-cooperative/`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa có bằng chứng nhân sự mới học và hoàn thành công việc.
- Hướng xử lý: Tạo playbook nhỏ gắn task và SOP; đo time-to-proficiency; chỉ LMS nếu nhu cầu.
- Nghiệm thu / kiểm chứng: Người mới thử luồng pilot theo hướng dẫn; thời gian/lỗi được lưu, SOP cập nhật.
- Task: WP11-03, WP11-04; Test: QA-PF-26.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/document/list-documents.usecase.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/templates/para-tea-cooperative

### PF-27 — Chưa xác nhận môi trường Sandbox thực hành DX-Lab
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-11**

- Căn cứ: HỘP CÁT DX-LAB (trang 4/82); 4.1. Triết lý thiết kế của DX-Lab: "0 Đồng Kỷ Luật" và Kiến trúc Lắp ghép (trang 27/82). https://opendigitransform.gitbook.io/dx-os/hop-cat-dx-lab https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-4-kien-truc-dx-lab-tram-khong-gian-thuc-thi/4.1.-triet-ly-thiet-ke-cua-dx-lab-0-dong-ky-luat-va-kien-truc-lap-ghep
- Mã / nguồn audit v0.1: H08. H08: `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Demo seed có; isolation/reset cho key user chưa xác minh.
- Hướng xử lý: Sandbox tenant có synthetic data, reset quyền giới hạn, no real external side effects.
- Nghiệm thu / kiểm chứng: Reset sandbox không đổi production; gửi thông báo/chi trả thật bị chặn.
- Task: WP11-01, WP11-02; Test: QA-PF-27.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md

### PF-28 — Cần xác định ngưỡng nâng cấp và mở rộng công nghệ
**P1 | Có một phần / cần xác minh thêm | VERIFY | WP-10**

- Căn cứ: 4.3. Bản đồ Mở rộng Nâng cao: Tầm nhìn "Vượt ngưỡng" (trang 29/82); 11.4. Bản chất của chiến lược Mở rộng quy mô: Bài toán Tải trọng và Hiệu năng (trang 80/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-4-kien-truc-dx-lab-tram-khong-gian-thuc-thi/4.3.-ban-do-mo-rong-nang-cao-tam-nhin-vuot-nguong https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.4.-ban-chat-cua-chien-luoc-mo-rong-quy-mo-bai-toan-tai-trong-va-hieu-nang
- Mã / nguồn audit v0.1: V03,EA02,R01. V03: CI Docker/mini-app; kiến trúc phân lớp; health route
EA02: `miniapps/`, manifest, `docs/demo-and-qa.md`; CI Store & Apps và Sector Acceptance
R01: `docs/business-analysis.md`, `docs/demo-and-qa.md`, nhiều plugin
- Hiện trạng / nguyên nhân hoặc giả thuyết: Kiến trúc mở, chưa có số liệu tải/ROI thật.
- Hướng xử lý: Gắn ngưỡng vào DX Journey và decision log; chọn build/integrate/hold dựa evidence.
- Nghiệm thu / kiểm chứng: Yêu cầu mở rộng có bottleneck, load/TCO, phương án so sánh, exit criteria được duyệt.
- Task: WP10-01, WP10-03; Test: QA-PF-28.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/miniapps; https://github.com/maiychrus25/OpenCoop-UI-Workspace/actions/runs/46882171815; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/business-analysis.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md

### PF-29 — Chuẩn hóa Poka-Yoke đa tầng
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-13**

- Căn cứ: 6.1. Kiến trúc Không gian \[P]: Tiêu chuẩn hóa Luồng nghiệp vụ số (trang 40/82); 6.8. Thực hành DX-Lab: Nâng cấp Kiến trúc Dữ liệu và Thiết lập Rào chắn Kỹ thuật Nâng cao (trang 47/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.1.-kien-truc-khong-gian-p-tieu-chuan-hoa-luong-nghiep-vu-so https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.8.-thuc-hanh-dx-lab-nang-cap-kien-truc-du-lieu-va-thiet-lap-rao-chan-ky-thuat-nang-cao
- Mã / nguồn audit v0.1: P01. P01: `PrismaFreshLeafTicketRepository.ts`, `BatchUseCases.ts`, `CreateLotFromBatchesUseCase.ts`, `SettlementUseCases.ts` (audit trước)
- Hiện trạng / nguyên nhân hoặc giả thuyết: PHI, settlement, batch/lot guards có; mức thiết bị và plugin khác chưa xác minh.
- Hướng xử lý: Rule catalog frontend/backend/device theo pilot, audit cả rejection không ghi giao dịch tiền.
- Nghiệm thu / kiểm chứng: Bypass UI, PHI cấm, tồn âm, double settlement bị chặn backend; log từ chối tối thiểu.
- Task: WP13-01, WP13-02, WP13-03; Test: QA-PF-29.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/weighing/PrismaFreshLeafTicketRepository.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/ledger/SettlementUseCases.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/processing/BatchUseCases.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/processing/CreateLotFromBatchesUseCase.ts

### PF-30 — Quản trị vòng đời yêu cầu nghiệp vụ
**P0 | Có một phần / cần xác minh thêm | INTEGRATE | WP-09**

- Căn cứ: 6.2. Đặc tả Tầng Lưu trữ (Backend): Thiết lập Mô hình Dữ liệu Quan hệ (trang 41/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.2.-dac-ta-tang-luu-tru-backend-thiet-lap-mo-hinh-du-lieu-quan-he
- Mã / nguồn audit v0.1: P02. P02: `WorkflowCoreService.ts` có care digest/handoff/feedback; staff tasks; mobile ticket path
- Hiện trạng / nguyên nhân hoặc giả thuyết: Care sessions/handoff/feedback và staff task chưa xác minh vòng ticket generic.
- Hướng xử lý: Liên kết yêu cầu→assign→work→resolve→accept→close, snapshot và customer response.
- Nghiệm thu / kiểm chứng: Yêu cầu không owner hoặc thiếu chứng cứ không được đóng; mở lại có lịch sử.
- Task: WP09-01, WP09-02, WP09-03; Test: QA-PF-30.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts

### PF-31 — Quản trị SLA và CSAT
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-09**

- Căn cứ: 6.2. Đặc tả Tầng Lưu trữ (Backend): Thiết lập Mô hình Dữ liệu Quan hệ (trang 41/82); 7.2. Khai thác Tài sản: Hệ thống Trợ giúp Ra Quyết định & Văn hóa Dữ liệu (trang 50/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.2.-dac-ta-tang-luu-tru-backend-thiet-lap-mo-hinh-du-lieu-quan-he https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.2.-khai-thac-tai-san-he-thong-tro-giup-ra-quyet-dinh-and-van-hoa-du-lieu
- Mã / nguồn audit v0.1: P02,D02. P02: `WorkflowCoreService.ts` có care digest/handoff/feedback; staff tasks; mobile ticket path
D02: `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước)
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có feedback care; SLA response/resolution và denominator chưa xác minh.
- Hướng xử lý: Định nghĩa SLA calendar, pause rules, CSAT mẫu hợp lệ; không gộp 2 loại SLA.
- Nghiệm thu / kiểm chứng: Fixture quá hạn/đang xử lý/đóng, pause và không phản hồi; đúng báo cáo và hành động.
- Task: WP09-01, WP09-02, WP09-03; Test: QA-PF-31.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/DirectorBoardView.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx

### PF-32 — Giám sát sự kiện, lỗi và xử lý trùng lặp
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-12**

- Căn cứ: 6.1. Kiến trúc Không gian \[P]: Tiêu chuẩn hóa Luồng nghiệp vụ số (trang 40/82); 6.5. Trục Tự động hóa Đa kênh: Đồng bộ Quy trình với Apps Script và N8N (trang 44/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.1.-kien-truc-khong-gian-p-tieu-chuan-hoa-luong-nghiep-vu-so https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.5.-truc-tu-dong-hoa-da-kenh-dong-bo-quy-trinh-voi-apps-script-va-n8n
- Mã / nguồn audit v0.1: P03. P03: `WorkflowCoreService.ts` kiểm chứng outbox event, claim/release, rate limit; `PostgresWorkflowCoreStore.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: WorkflowCore claim/release có; nhiều side effect và crash chưa kiểm chứng.
- Hướng xử lý: Correlation ID, outbox/dedupe, retry, DLQ/triage trên engine có sẵn.
- Nghiệm thu / kiểm chứng: Retry qua nửa đêm, crash sau partial side effect không gửi/ghi trùng; tenant sai bị từ chối.
- Task: WP12-01, WP12-02, WP12-04; Test: QA-PF-32.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/workflow-core/PostgresWorkflowCoreStore.ts; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/app/manager/ai/workflows/WorkflowEditor.tsx

### PF-33 — Phân lớp kiến trúc ứng dụng Hybrid
**P1 | Có một phần / cần xác minh thêm | VERIFY | WP-14**

- Căn cứ: 6.6. Vượt ngưỡng: Mở rộng Quy trình và Công cụ Không gian \[P] (trang 45/82); 6.7. Bản đồ Quy hoạch Công nghệ: Từ Nền tảng Cốt lõi đến Kiến trúc Chuyên sâu Đa ngành (trang 46/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.6.-vuot-nguong-mo-rong-quy-trinh-va-cong-cu-khong-gian-p https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.7.-ban-do-quy-hoach-cong-nghe-tu-nen-tang-cot-loi-den-kien-truc-chuyen-sau-da-nganh
- Mã / nguồn audit v0.1: P05. P05: `miniapps/`, coop-ledger, org-hrm/erp spec; issue #196
- Hiện trạng / nguyên nhân hoặc giả thuyết: Core/plugin lắp ghép có; ranh giới pháp lý và ownership chưa đủ.
- Hướng xử lý: ADR 3 lớp tương tác–lõi–tuân thủ; build vs integrate, không tự nhận kế toán pháp lý.
- Nghiệm thu / kiểm chứng: Mỗi capability pilot có owner, interface, nguồn chuẩn, rủi ro pháp lý và phương án tích hợp.
- Task: WP14-01, WP14-02, WP14-03; Test: QA-PF-33.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/miniapps/org-hrm/app.yaml; https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/miniapps/org-erp/app.yaml; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/miniapps

### PF-34 — Quản trị dự án và phụ thuộc công việc
**P1 | Chưa đủ bằng chứng | DEFER | WP-15**

- Căn cứ: 6.6. Vượt ngưỡng: Mở rộng Quy trình và Công cụ Không gian \[P] (trang 45/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.6.-vuot-nguong-mo-rong-quy-trinh-va-cong-cu-khong-gian-p
- Mã / nguồn audit v0.1: P04. P04: Core staff tasks, UI workflow draft
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa xác minh WBS, Kanban/Gantt, dependency đầy đủ; chưa có nhu cầu pilot.
- Hướng xử lý: Chỉ audit và thử tích hợp task hiện có nếu cần; không xây PM suite.
- Nghiệm thu / kiểm chứng: PO xác nhận dự án có điểm nghẽn dependency; POC dependency và quyền trước khi mở scope.
- Task: WP15-01, WP15-02; Test: QA-PF-34.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-UI-Workspace/blob/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a/apps/web/src/app/manager/ai/workflows/WorkflowEditor.tsx

### PF-35 — Liên thông dữ liệu chủ giữa các plugin
**P0 | Có một phần / cần xác minh thêm | INTEGRATE | WP-16**

- Căn cứ: 6.2. Đặc tả Tầng Lưu trữ (Backend): Thiết lập Mô hình Dữ liệu Quan hệ (trang 41/82); 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.2.-dac-ta-tang-luu-tru-backend-thiet-lap-mo-hinh-du-lieu-quan-he https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: D01. D01: Prisma schema; tách core/app_tea theo demo docs; các use case liên kết chè
- Hiện trạng / nguyên nhân hoặc giả thuyết: Schema core/app_tea tách; ID master xuyên plugin chưa xác minh.
- Hướng xử lý: Chọn SSOT khách hàng/xã viên/sản phẩm/tài khoản theo pilot, mapping idempotent.
- Nghiệm thu / kiểm chứng: Cùng đối tượng không tạo bản sao khi replay; merge có audit, tenant isolation.
- Task: WP16-01, WP16-02, WP16-03, WP16-04; Test: QA-PF-35.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/prisma/schema.prisma; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md

### PF-36 — Phân biệt Leading và Lagging Indicators
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-08**

- Căn cứ: 7.2. Khai thác Tài sản: Hệ thống Trợ giúp Ra Quyết định & Văn hóa Dữ liệu (trang 50/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.2.-khai-thac-tai-san-he-thong-tro-giup-ra-quyet-dinh-and-van-hoa-du-lieu
- Mã / nguồn audit v0.1: D02. D02: `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước)
- Hiện trạng / nguyên nhân hoặc giả thuyết: Dashboard có số liệu, cảnh báo; chưa chuẩn hóa từng KPI theo mục tiêu.
- Hướng xử lý: Phân loại outcome và leading; mỗi cảnh báo có owner, hạn và drill-down.
- Nghiệm thu / kiểm chứng: KPI quá hạn phân biệt sắp đến hạn; dữ liệu thiếu hiển thị rõ và có nguồn.
- Task: WP08-01, WP08-02, WP08-03; Test: QA-PF-36.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/DirectorBoardView.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx

### PF-37 — Hoàn thiện hệ thống trợ giúp quyết định DSS
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-08**

- Căn cứ: 7.2. Khai thác Tài sản: Hệ thống Trợ giúp Ra Quyết định & Văn hóa Dữ liệu (trang 50/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.2.-khai-thac-tai-san-he-thong-tro-giup-ra-quyet-dinh-and-van-hoa-du-lieu
- Mã / nguồn audit v0.1: D02. D02: `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước)
- Hiện trạng / nguyên nhân hoặc giả thuyết: DirectorBoardUseCase có 6 nhóm số liệu; non-tea chủ yếu app cards.
- Hướng xử lý: Home hỏi quyết định gì, vì sao, tác động, việc tiếp theo; không làm dashboard cho đủ.
- Nghiệm thu / kiểm chứng: Giám đốc xác định 3 việc ưu tiên, đối soát nguồn và mở action đúng quyền.
- Task: WP08-01, WP08-02, WP08-03; Test: QA-PF-37.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/DirectorBoardView.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx

### PF-38 — Phân tích và truy vết nguyên nhân
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-18**

- Căn cứ: 7.1. Kiến trúc Không gian \[D]: Sự hình thành của "Tài sản số" (trang 49/82); 7.2. Khai thác Tài sản: Hệ thống Trợ giúp Ra Quyết định & Văn hóa Dữ liệu (trang 50/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.1.-kien-truc-khong-gian-d-su-hinh-thanh-cua-tai-san-so https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.2.-khai-thac-tai-san-he-thong-tro-giup-ra-quyet-dinh-and-van-hoa-du-lieu
- Mã / nguồn audit v0.1: D02,D04. D02: `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước)
D04: `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có truy xuất lô và thống kê; root-cause KPI đa nguồn chưa xác minh.
- Hướng xử lý: Drill-down theo metric dimension, baseline và evidence; phân biệt tương quan/nguyên nhân.
- Nghiệm thu / kiểm chứng: KPI bất thường mở đúng hồ sơ nguồn, không khẳng định nguyên nhân nếu chỉ có tương quan.
- Task: WP18-01, WP18-02; Test: QA-PF-38.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/manager/dashboard/page.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/board/DirectorBoardView.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/components/features/core-dashboard/CoreDashboard.tsx; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-39 — Quản trị chất lượng và độ tin cậy dữ liệu
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-17**

- Căn cứ: 7.4. Vượt ngưỡng: Bản đồ Công nghệ Hạ tầng Dữ liệu Chuyên sâu (trang 52/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.4.-vuot-nguong-ban-do-cong-nghe-ha-tang-du-lieu-chuyen-sau
- Mã / nguồn audit v0.1: D03. D03: `platform/dataops/dxos_dataops/quality.py` chỉ thống kê sensor/reject; `countsOrZero` HPDI
- Hiện trạng / nguyên nhân hoặc giả thuyết: quality.py tập trung telemetry; countsOrZero ẩn lỗi; chưa có quality gate đa nghiệp vụ.
- Hướng xử lý: Rule completeness/validity/duplicate/freshness, quarantine và sửa có owner.
- Nghiệm thu / kiểm chứng: Dữ liệu sai, stale, lỗi nguồn tạo issue/quarantine; chỉ số không dùng bản ghi chưa hợp lệ.
- Task: WP17-01, WP17-02, WP17-03; Test: QA-PF-39.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/platform/dataops/dxos_dataops/quality.py; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts

### PF-40 — Truy vết nguồn gốc dữ liệu
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-17**

- Căn cứ: 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: D04. D04: `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có lineage truy xuất sản phẩm, chưa đồng nghĩa KPI lineage.
- Hướng xử lý: Gắn nguồn, query/version, thời gian, record ref và quyền cho metric.
- Nghiệm thu / kiểm chứng: Từ con số dashboard truy source/phiên bản; người không quyền chỉ thấy aggregate hợp lệ.
- Task: WP17-01, WP17-02, WP17-03; Test: QA-PF-40.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-41 — Danh mục và chuẩn công thức chỉ số
**P0 | Có một phần / cần xác minh thêm | ADD | WP-16**

- Căn cứ: 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: D04. D04: `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: improvement-metrics có logic cục bộ; chưa xác minh registry chung.
- Hướng xử lý: Registry nhỏ cho luồng pilot, kiểm thử định nghĩa và thay đổi phiên bản.
- Nghiệm thu / kiểm chứng: Công thức khác phiên bản không ghi đè snapshot; UI/AI cùng dùng định nghĩa.
- Task: WP16-01, WP16-02, WP16-03, WP16-04; Test: QA-PF-41.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-42 — Chủ quyền tài sản số và khả năng di chuyển
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-07**

- Căn cứ: 7.3. Bảo vệ Tài sản: Kiến trúc Lưu trữ và Chiến lược Chủ quyền Số (trang 51/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.3.-bao-ve-tai-san-kien-truc-luu-tru-va-chien-luoc-chu-quyen-so
- Mã / nguồn audit v0.1: D05,H05. D05: CSV route phiếu cân, báo cáo mùa vụ, file storage; CI
H05: `document-namespace.ts`, `list-documents.usecase.ts`, `docs/templates/para-tea-cooperative/`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có export CSV và kho file; chưa xác minh export tenant hoàn chỉnh.
- Hướng xử lý: Export theo quyền, manifest/checksum, định dạng gốc và mở; import/restore thử.
- Nghiệm thu / kiểm chứng: Export sandbox bao gồm metadata và tài liệu được phép, checksum đúng, không PII trái quyền.
- Task: WP07-01, WP07-03; Test: QA-PF-42.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/leaf-tickets/export.csv/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/reports/season.csv/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/document/list-documents.usecase.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/templates/para-tea-cooperative

### PF-43 — Báo cáo định kỳ và Data Snapshot
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-17**

- Căn cứ: 6.2. Đặc tả Tầng Lưu trữ (Backend): Thiết lập Mô hình Dữ liệu Quan hệ (trang 41/82); 7.2. Khai thác Tài sản: Hệ thống Trợ giúp Ra Quyết định & Văn hóa Dữ liệu (trang 50/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-6-p-process-chuan-hoa-khong-gian-nghiep-vu-so-and-tu-dong-hoa-quy-trinh/6.2.-dac-ta-tang-luu-tru-backend-thiet-lap-mo-hinh-du-lieu-quan-he https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.2.-khai-thac-tai-san-he-thong-tro-giup-ra-quyet-dinh-and-van-hoa-du-lieu
- Mã / nguồn audit v0.1: D05,P02. D05: CSV route phiếu cân, báo cáo mùa vụ, file storage; CI
P02: `WorkflowCoreService.ts` có care digest/handoff/feedback; staff tasks; mobile ticket path
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có báo cáo mùa vụ; khóa/snapshot báo cáo tổng quát chưa xác minh.
- Hướng xử lý: Lưu snapshot kỳ, source version, correction append-only; truy cập theo quyền.
- Nghiệm thu / kiểm chứng: Chốt kỳ, sửa dữ liệu nguồn: snapshot cũ không đổi; correction có phiên bản lý do.
- Task: WP17-01, WP17-02, WP17-03; Test: QA-PF-43.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/leaf-tickets/export.csv/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/reports/season.csv/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/workflow-core/WorkflowCoreService.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/staff/StaffTaskService.ts

### PF-44 — Kiến trúc Data Fabric khi vượt ngưỡng
**P2 | Chưa đủ bằng chứng | DEFER | WP-18**

- Căn cứ: 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: D04,V03. D04: `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts`
V03: CI Docker/mini-app; kiến trúc phân lớp; health route
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa có bằng chứng cần Data Fabric enterprise.
- Hướng xử lý: Dùng registry/quality tối thiểu trước; đánh giá chỉ khi nhiều nguồn, chi phí, SLA vượt ngưỡng.
- Nghiệm thu / kiểm chứng: Có số liệu bottleneck và ADR; không triển khai stack mới nếu registry đủ đáp ứng.
- Task: WP18-03; Test: QA-PF-44.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190

### PF-45 — Chuyển AI-Assisted sang AI-Native
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-21**

- Căn cứ: 8.1. Tầm nhìn Không gian \[I] và Nền tảng An toàn Dữ liệu (trang 56/82); 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.1.-tam-nhin-khong-gian-i-va-nen-tang-an-toan-du-lieu https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu
- Mã / nguồn audit v0.1: I01,I03. I01: `evaluate-policy.ts`, `autopilot.ts`, `agent-budget.ts`
I03: `DecideProposalUseCase.ts`, outbox, policy, agent runs; các issue #208–210
- Hiện trạng / nguyên nhân hoặc giả thuyết: Agentic, Outbox, Autopilot có; chưa chứng minh tự hành giá trị thực tế.
- Hướng xử lý: Lựa chọn 1 agent ít rủi ro, shadow→HITL→controlled auto sau evidence.
- Nghiệm thu / kiểm chứng: Không tự hành nếu data/policy/probation không đạt; shadow và outcome được ghi.
- Task: WP21-01, WP21-03; Test: QA-PF-45.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/policy/evaluate-policy.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/agent/autopilot.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/DecideProposalUseCase.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/210

### PF-46 — Hồ sơ trách nhiệm 5 RÕ cho Agent
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-19**

- Căn cứ: 8.2. Kỹ thuật Thiết lập lệnh cơ bản: Biến AI thành nhân sự kỹ thuật số (trang 57/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.2.-ky-thuat-thiet-lap-lenh-co-ban-bien-ai-thanh-nhan-su-ky-thuat-so
- Mã / nguồn audit v0.1: I01,I04. I01: `evaluate-policy.ts`, `autopilot.ts`, `agent-budget.ts`
I04: `evaluate-policy.ts` money/food safety require_human; `autopilot.ts` probation 10/90%; `agent-budget.ts` fallback `none` khi lỗi đọc
- Hiện trạng / nguyên nhân hoặc giả thuyết: Policy/action definition có; profile 5 RÕ đầy đủ chưa xác minh.
- Hướng xử lý: Registry vai trò, context, action, tiêu chuẩn, ranh giới; owner và review.
- Nghiệm thu / kiểm chứng: Agent gọi action ngoài allowlist bị chặn; trace profile version và owner.
- Task: WP19-01, WP19-02, WP19-03; Test: QA-PF-46.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/policy/evaluate-policy.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/agent/autopilot.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/agent-budget.ts

### PF-47 — Quản trị an toàn dữ liệu AI
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-19**

- Căn cứ: 8.1. Tầm nhìn Không gian \[I] và Nền tảng An toàn Dữ liệu (trang 56/82); 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.1.-tam-nhin-khong-gian-i-va-nen-tang-an-toan-du-lieu https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu
- Mã / nguồn audit v0.1: I01,I04,S01. I01: `evaluate-policy.ts`, `autopilot.ts`, `agent-budget.ts`
I04: `evaluate-policy.ts` money/food safety require_human; `autopilot.ts` probation 10/90%; `agent-budget.ts` fallback `none` khi lỗi đọc
S01: `tenant-guard.ts`, `document-namespace.ts`, `api/documents/url/route.ts`; CI realm/tenant/secret scan
- Hiện trạng / nguyên nhân hoặc giả thuyết: Policy và tenant có; #210 ghi nhận prompt fence/customer separation.
- Hướng xử lý: Data scopes, prompt/data separation, allowlisted retrieval/tool, redaction và deny unsafe input.
- Nghiệm thu / kiểm chứng: Test cross-tenant retrieval, injection, exfiltration và tool scope; không lộ dữ liệu, không thực thi trái phép.
- Task: WP19-01, WP19-02, WP19-03; Test: QA-PF-47.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/policy/evaluate-policy.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/agent/autopilot.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/agent-budget.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/documents/url/route.ts

### PF-48 — Kiến trúc Hybrid ML – LLM
**P1 | Có một phần / cần xác minh thêm | VERIFY | WP-20**

- Căn cứ: 8.4. Vượt ngưỡng: Bản đồ Công nghệ Học máy và Trí tuệ nhân tạo (trang 59/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.4.-vuot-nguong-ban-do-cong-nghe-hoc-may-va-tri-tue-nhan-tao
- Mã / nguồn audit v0.1: I02. I02: RAG/telemetry/model pipeline theo docs và CI; DEV-015 thiếu ảnh thực địa
- Hiện trạng / nguyên nhân hoặc giả thuyết: RAG/ML nền tảng; DEV-015 cần ảnh thực địa, accuracy chưa chứng minh.
- Hướng xử lý: Tách deterministic calculations, ML dự báo và LLM diễn giải; đánh giá model theo dataset.
- Nghiệm thu / kiểm chứng: Tiền/tồn dùng hàm xác định; thiếu dữ liệu model abstain; benchmark có nguồn và tập test.
- Task: WP20-01, WP20-02; Test: QA-PF-48.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md

### PF-49 — Knowledge Graph và Semantic Layer
**P2 | Chưa đủ bằng chứng | DEFER | WP-20**

- Căn cứ: 8.4. Vượt ngưỡng: Bản đồ Công nghệ Học máy và Trí tuệ nhân tạo (trang 59/82); 7.5. Kiến trúc Lưới Dữ liệu (Data Fabric) và Chiến lược Đầu tư (trang 53/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.4.-vuot-nguong-ban-do-cong-nghe-hoc-may-va-tri-tue-nhan-tao https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-7-d-data-quan-tri-khong-gian-du-lieu-and-thiet-lap-chu-quyen-tai-san-so/7.5.-kien-truc-luoi-du-lieu-data-fabric-va-chien-luoc-dau-tu
- Mã / nguồn audit v0.1: I02,D04. I02: RAG/telemetry/model pipeline theo docs và CI; DEV-015 thiếu ảnh thực địa
D04: `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa xác nhận cần graph; semantic metric registry là bước trước.
- Hướng xử lý: POC chỉ khi RAG truy xuất không đáp ứng bài toán cụ thể; chưa triển khai graph DB.
- Nghiệm thu / kiểm chứng: So sánh retrieval baseline/POC theo test có nhãn, chi phí, latency; go/no-go.
- Task: WP20-01, WP20-03; Test: QA-PF-49.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-50 — Vòng lặp thực thi Agentic khép kín
**P1 | Có một phần / cần xác minh thêm | INTEGRATE | WP-19**

- Căn cứ: 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu
- Mã / nguồn audit v0.1: I03. I03: `DecideProposalUseCase.ts`, outbox, policy, agent runs; các issue #208–210
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có event, proposal, policy, execution/audit; outcome cuối chưa đủ bằng chứng.
- Hướng xử lý: Trace 9 bước theo correlation, liên kết hồ sơ thực thi và outcome.
- Nghiệm thu / kiểm chứng: Event→context→policy→risk→reason→proposal→approval→execution→audit có ref; outcome không giả success.
- Task: WP19-01, WP19-02, WP19-03; Test: QA-PF-50.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/DecideProposalUseCase.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/210

### PF-51 — AI Observability và Evaluation
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-21**

- Căn cứ: 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu
- Mã / nguồn audit v0.1: I04,I05. I04: `evaluate-policy.ts` money/food safety require_human; `autopilot.ts` probation 10/90%; `agent-budget.ts` fallback `none` khi lỗi đọc
I05: `improvement-metrics.ts` tính reject, chờ duyệt, missed days; A10/A11 issues
- Hiện trạng / nguyên nhân hoặc giả thuyết: Agent runs/improvement metrics có; chưa đánh giá chất lượng end-to-end.
- Hướng xử lý: Theo dõi latency, failures, drift, evaluation set, human corrections.
- Nghiệm thu / kiểm chứng: Run failed/stale có log, reason, retry; benchmark trước/sau có quality và error slices.
- Task: WP21-01, WP21-02; Test: QA-PF-51.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/policy/evaluate-policy.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/agent-budget.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/agent/autopilot.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209

### PF-52 — Quản trị chi phí AI
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-21**

- Căn cứ: 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu
- Mã / nguồn audit v0.1: I04,V03. I04: `evaluate-policy.ts` money/food safety require_human; `autopilot.ts` probation 10/90%; `agent-budget.ts` fallback `none` khi lỗi đọc
V03: CI Docker/mini-app; kiến trúc phân lớp; health route
- Hiện trạng / nguyên nhân hoặc giả thuyết: agent-budget.ts cảnh báo 80/100%; fallback none khi lỗi đọc cần kiểm chứng caller.
- Hướng xử lý: Kiểm tra pre-execution budget, error fail-safe, cost attribution theo agent/use case.
- Nghiệm thu / kiểm chứng: Budget hết hoặc đọc lỗi: không tự chạy tác vụ tốn phí theo policy; cảnh báo có audit.
- Task: WP21-01, WP21-02; Test: QA-PF-52.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/policy/evaluate-policy.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/agent-budget.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/agent/autopilot.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190

### PF-53 — Định cỡ sản phẩm theo tổ chức
**P0 | Chưa đủ bằng chứng | VERIFY | WP-02**

- Căn cứ: 9.1. Phân tích nguyên nhân thất bại: Rào cản định cỡ mô hình trong Chuyển đổi số (trang 63/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.1.-phan-tich-nguyen-nhan-that-bai-rao-can-dinh-co-mo-hinh-trong-chuyen-doi-so
- Mã / nguồn audit v0.1: EA01,R01. EA01: `docs/business-analysis.md` xác định 8 pain point chè; `docs/demo-and-qa.md` ưu tiên trình diễn lõi + plugin
R01: `docs/business-analysis.md`, `docs/demo-and-qa.md`, nhiều plugin
- Hiện trạng / nguyên nhân hoặc giả thuyết: Thị trường thiếu vốn/kỹ năng; chưa đo quy mô nhu cầu OpenCoop từng HTX.
- Hướng xử lý: Phỏng vấn, phân khúc theo luồng, thiết bị/mạng/nhân lực; starter profile tối thiểu.
- Nghiệm thu / kiểm chứng: HTX pilot xác nhận bộ app tối thiểu và TCO; không bật app không dùng.
- Task: WP02-01, WP02-02, WP02-03; Test: QA-PF-53.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/business-analysis.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md

### PF-54 — Chiến lược triển khai đánh lấn dần
**P0 | Có một phần / cần xác minh thêm | VERIFY | WP-02**

- Căn cứ: 9.2. Chiến lược triển khai hệ thống: Tập trung vào quy trình trọng yếu (trang 64/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.2.-chien-luoc-trien-khai-he-thong-tap-trung-vao-quy-trinh-trong-yeu
- Mã / nguồn audit v0.1: R01. R01: `docs/business-analysis.md`, `docs/demo-and-qa.md`, nhiều plugin
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có kế hoạch demo và ngành; chưa có pilot outcome.
- Hướng xử lý: Chọn một quick win theo pain/tần suất/giá trị và risk; gate mở rộng.
- Nghiệm thu / kiểm chứng: 1 luồng có baseline, owner và tiêu chí dừng; mở rộng chỉ sau review kết quả thật.
- Task: WP02-01, WP02-03; Test: QA-PF-54.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/business-analysis.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md

### PF-55 — Môi trường thử nghiệm cho Key Users
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-11**

- Căn cứ: HỘP CÁT DX-LAB (trang 4/82); 9.2. Chiến lược triển khai hệ thống: Tập trung vào quy trình trọng yếu (trang 64/82). https://opendigitransform.gitbook.io/dx-os/hop-cat-dx-lab https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.2.-chien-luoc-trien-khai-he-thong-tap-trung-vao-quy-trinh-trong-yeu
- Mã / nguồn audit v0.1: H08,R02. H08: `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md`
R02: Pilot polish ghi nhận kế hoạch demo TC, không có transcript/UAT thật đã xác minh
- Hiện trạng / nguyên nhân hoặc giả thuyết: Demo seed có, không chứng minh staging accessible hoặc UAT key user.
- Hướng xử lý: Tạo staging sandbox có dữ liệu tổng hợp, roles, reset và runbook.
- Nghiệm thu / kiểm chứng: Key users được cấp least privilege; UAT có SHA, test data và kết quả; không tác động production.
- Task: WP11-01, WP11-02, WP11-04; Test: QA-PF-55.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md

### PF-56 — Đo lường mức độ tiếp nhận hệ thống
**P0 | Chưa đủ bằng chứng | VERIFY | WP-02**

- Căn cứ: 9.3. Phương pháp luận xử lý sự phản kháng kỹ thuật số (trang 65/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.3.-phuong-phap-luan-xu-ly-su-phan-khang-ky-thuat-so
- Mã / nguồn audit v0.1: R02,V01. R02: Pilot polish ghi nhận kế hoạch demo TC, không có transcript/UAT thật đã xác minh
V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: Tài khoản không đồng nghĩa adoption; thiếu dữ liệu usage và quan sát.
- Hướng xử lý: Đo người có trách nhiệm hoàn thành task, hỗ trợ, làm ngoài hệ thống; không giám sát cá nhân tùy tiện.
- Nghiệm thu / kiểm chứng: Mẫu số theo role/pilot, dữ liệu ẩn danh; phân biệt lỗi UI, thiếu kỹ năng và quy trình.
- Task: WP02-01, WP02-02; Test: QA-PF-56.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-57 — Digital Playbook
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-11**

- Căn cứ: 9.4. Thể chế hóa Hệ điều hành số trong tổ chức (trang 66/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.4.-the-che-hoa-he-dieu-hanh-so-trong-to-chuc
- Mã / nguồn audit v0.1: H08. H08: `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md`
- Hiện trạng / nguyên nhân hoặc giả thuyết: Docs/demo runbook có; chưa gắn SOP hiệu lực vào điểm làm việc.
- Hướng xử lý: Playbook luồng pilot: mục đích, role, flow, exception, video/hướng dẫn, version.
- Nghiệm thu / kiểm chứng: Từ task mở đúng SOP version; người mới xử lý ngoại lệ bằng playbook.
- Task: WP11-03; Test: QA-PF-57.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md

### PF-58 — Đào tạo và hội nhập nhân sự số
**P1 | Chưa đủ bằng chứng | VERIFY | WP-11**

- Căn cứ: 9.4. Thể chế hóa Hệ điều hành số trong tổ chức (trang 66/82); 5.7. Thực hành DX-Lab: Kích hoạt Phân tầng Không gian Người dùng \[H] (trang 38/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-9-chien-luoc-trien-khai-thuc-te-va-quan-tri-su-thay-doi/9.4.-the-che-hoa-he-dieu-hanh-so-trong-to-chuc https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-5-h-human-kien-tao-khong-gian-lam-viec-so/5.7.-thuc-hanh-dx-lab-kich-hoat-phan-tang-khong-gian-nguoi-dung-h
- Mã / nguồn audit v0.1: H08,R02. H08: `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md`
R02: Pilot polish ghi nhận kế hoạch demo TC, không có transcript/UAT thật đã xác minh
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa có chứng cứ onboarding theo role và kết quả.
- Hướng xử lý: Checklist hội nhập, coach, thử thao tác sandbox; thu feedback.
- Nghiệm thu / kiểm chứng: Nhân sự mới hoàn thành bài task, có thời gian/lỗi/support log; không đánh giá bằng lượt xem.
- Task: WP11-03, WP11-04; Test: QA-PF-58.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/demo-and-qa.md; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/plans/2026-11-28-v1-24-olp-pilot-polish.md

### PF-59 — Cơ chế tự cải tiến tổ chức
**P2 | Có một phần / cần xác minh thêm | DEFER | WP-21**

- Căn cứ: 8.5. Kiến trúc Doanh nghiệp AI-Native và Kỷ nguyên Tự tối ưu (trang 60/82). https://opendigitransform.gitbook.io/dx-os/phan-ii-xay-dung-he-dieu-hanh/chuong-8-i-intelligence-tien-toi-doanh-nghiep-ai-native/8.5.-kien-truc-doanh-nghiep-ai-native-va-ky-nguyen-tu-toi-uu
- Mã / nguồn audit v0.1: I05,V01. I05: `improvement-metrics.ts` tính reject, chờ duyệt, missed days; A10/A11 issues
V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có improvement metrics; chưa có đối chứng và controlled optimization đầy đủ.
- Hướng xử lý: Sau pilot, đề xuất cải tiến có evidence, approval, version/rollback; không tự sửa policy.
- Nghiệm thu / kiểm chứng: Đề xuất thay đổi chưa duyệt không ảnh hưởng runtime; so sánh trước/sau đủ mẫu.
- Task: WP21-04; Test: QA-PF-59.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209

### PF-60 — Kiến trúc an toàn thông tin xuyên HPDI
**P0 | Có một phần / cần xác minh thêm | VERIFY | WP-22**

- Căn cứ: 10.1. Nền tảng kiến trúc An toàn thông tin và Khả năng phục hồi số (trang 69/82); 10.4. Kiến trúc bảo mật đa tầng: Ranh giới giữa Nhân sự và Công nghệ (trang 72/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.1.-nen-tang-kien-truc-an-toan-thong-tin-va-kha-nang-phuc-hoi-so https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.4.-kien-truc-bao-mat-da-tang-ranh-gioi-giua-nhan-su-va-cong-nghe
- Mã / nguồn audit v0.1: S01. S01: `tenant-guard.ts`, `document-namespace.ts`, `api/documents/url/route.ts`; CI realm/tenant/secret scan
- Hiện trạng / nguyên nhân hoặc giả thuyết: Keycloak/RBAC/tenant guard/audit có; chưa kiểm thử production toàn diện.
- Hướng xử lý: Threat model theo luồng, kiểm tra quyền API/file/AI, least privilege, audit và CI.
- Nghiệm thu / kiểm chứng: Suite cross-tenant/role/file/API negative pass; không lỗi P0 trước pilot.
- Task: WP22-01, WP22-02, WP22-04; Test: QA-PF-60.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/documents/url/route.ts

### PF-61 — Phân loại tài sản số theo bốn cấp độ
**P0 | Chưa đủ bằng chứng | IMPROVE | WP-22**

- Căn cứ: 10.2. Khung phân loại tài sản số và Quản trị rủi ro thông tin (trang 70/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.2.-khung-phan-loai-tai-san-so-va-quan-tri-rui-ro-thong-tin
- Mã / nguồn audit v0.1: S02. S02: Zalo consent, disease consent, unlink erasure tests, P.A.R.A namespace
- Hiện trạng / nguyên nhân hoặc giả thuyết: Namespace PARA có; chưa xác minh sensitivity theo asset.
- Hướng xử lý: Inventory Public/Internal/Confidential/Secret, policy mặc định restrictive, data owner.
- Nghiệm thu / kiểm chứng: File confidential không qua public QR hoặc AI không scope; policy kiểm tra server-side.
- Task: WP22-01, WP22-02; Test: QA-PF-61.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md

### PF-62 — Privacy by Design
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-22**

- Căn cứ: 10.3. Kỷ luật tuân thủ Quyền riêng tư và Luật Bảo vệ dữ liệu cá nhân (trang 71/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.3.-ky-luat-tuan-thu-quyen-rieng-tu-va-luat-bao-ve-du-lieu-ca-nhan
- Mã / nguồn audit v0.1: S02. S02: Zalo consent, disease consent, unlink erasure tests, P.A.R.A namespace
- Hiện trạng / nguyên nhân hoặc giả thuyết: Consent cục bộ, chưa chứng minh xử lý PII end-to-end.
- Hướng xử lý: DPIA/PII map theo luồng, minimization, masking, lawful basis, quyền và log.
- Nghiệm thu / kiểm chứng: Test field PII không cần thiết không thu; export/AI redacted; pháp lý rà soát riêng.
- Task: WP22-01, WP22-02, WP22-03; Test: QA-PF-62.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md

### PF-63 — Quản trị vòng đời dữ liệu cá nhân
**P0 | Có một phần / cần xác minh thêm | VERIFY | WP-22**

- Căn cứ: 10.3. Kỷ luật tuân thủ Quyền riêng tư và Luật Bảo vệ dữ liệu cá nhân (trang 71/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.3.-ky-luat-tuan-thu-quyen-rieng-tu-va-luat-bao-ve-du-lieu-ca-nhan
- Mã / nguồn audit v0.1: S02. S02: Zalo consent, disease consent, unlink erasure tests, P.A.R.A namespace
- Hiện trạng / nguyên nhân hoặc giả thuyết: Một số consent/unlink tests; retention/erase/backup chưa xác minh.
- Hướng xử lý: Quy trình request access/correction/deletion/retention và legal hold; xử lý theo policy được duyệt.
- Nghiệm thu / kiểm chứng: Yêu cầu hợp lệ có tracking, xóa/ẩn danh hoặc từ chối có lý do hợp lệ; audit và backup handling.
- Task: WP22-01, WP22-03, WP22-04; Test: QA-PF-63.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md

### PF-64 — Zero Trust và đặc quyền tối thiểu
**P0 | Có một phần / cần xác minh thêm | IMPROVE | WP-22**

- Căn cứ: 10.4. Kiến trúc bảo mật đa tầng: Ranh giới giữa Nhân sự và Công nghệ (trang 72/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.4.-kien-truc-bao-mat-da-tang-ranh-gioi-giua-nhan-su-va-cong-nghe
- Mã / nguồn audit v0.1: S01,I04. S01: `tenant-guard.ts`, `document-namespace.ts`, `api/documents/url/route.ts`; CI realm/tenant/secret scan
I04: `evaluate-policy.ts` money/food safety require_human; `autopilot.ts` probation 10/90%; `agent-budget.ts` fallback `none` khi lỗi đọc
- Hiện trạng / nguyên nhân hoặc giả thuyết: TenantGuard kiểm tra owner, documents URL route có assertReadableDocument; toàn bộ routes chưa kiểm toán.
- Hướng xử lý: Ma trận quyền theo tenant, role, resource, scope; không tin UI; MFA theo rủi ro.
- Nghiệm thu / kiểm chứng: API ID tenant khác, token expired, URL sai scope bị deny; no data leak.
- Task: WP22-01, WP22-02; Test: QA-PF-64.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/documents/url/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/policy/evaluate-policy.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/agent-budget.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/agent/autopilot.ts

### PF-65 — Thu hồi quyền truy cập và bàn giao tài sản
**P0 | Chưa đủ bằng chứng | VERIFY | WP-23**

- Căn cứ: 10.5. Sổ tay ứng phó sự cố và Thu hồi đặc quyền truy cập (trang 73/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.5.-so-tay-ung-pho-su-co-va-thu-hoi-dac-quyen-truy-cap
- Mã / nguồn audit v0.1: S03. S03: `api/health/route.ts` trả ok+timestamp, chưa kiểm tra dependency; không thấy quy trình DR toàn hệ từ phạm vi đã đọc
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa xác minh offboarding xuyên session, files, channels, agent.
- Hướng xử lý: Runbook revoke IdP/session/token/plugin/AI/kênh và chuyển ownership có audit.
- Nghiệm thu / kiểm chứng: Test nghỉ việc trên staging, không còn quyền trong SLA đã duyệt; công việc không orphan.
- Task: WP23-01, WP23-03; Test: QA-PF-65.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts

### PF-66 — Sao lưu, khôi phục, RTO và RPO
**P0 | Chưa đủ bằng chứng | VERIFY | WP-23**

- Căn cứ: 10.1. Nền tảng kiến trúc An toàn thông tin và Khả năng phục hồi số (trang 69/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.1.-nen-tang-kien-truc-an-toan-thong-tin-va-kha-nang-phuc-hoi-so
- Mã / nguồn audit v0.1: S03,D05. S03: `api/health/route.ts` trả ok+timestamp, chưa kiểm tra dependency; không thấy quy trình DR toàn hệ từ phạm vi đã đọc
D05: CSV route phiếu cân, báo cáo mùa vụ, file storage; CI
- Hiện trạng / nguyên nhân hoặc giả thuyết: Liveness không chứng minh restore; chưa có kết quả restore drill.
- Hướng xử lý: Inventory DB/object/config, backup 3-2-1 theo rủi ro, restore isolated và đo RTO/RPO.
- Nghiệm thu / kiểm chứng: Restore thử dữ liệu sandbox, kiểm checksum, time/data loss; mục tiêu 2h/24h chỉ tham chiếu.
- Task: WP23-01, WP23-02; Test: QA-PF-66.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/leaf-tickets/export.csv/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/reports/season.csv/route.ts

### PF-67 — Sổ tay ứng phó sự cố
**P1 | Chưa đủ bằng chứng | ADD | WP-23**

- Căn cứ: 10.5. Sổ tay ứng phó sự cố và Thu hồi đặc quyền truy cập (trang 73/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.5.-so-tay-ung-pho-su-co-va-thu-hoi-dac-quyen-truy-cap
- Mã / nguồn audit v0.1: S03. S03: `api/health/route.ts` trả ok+timestamp, chưa kiểm tra dependency; không thấy quy trình DR toàn hệ từ phạm vi đã đọc
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa đủ runbook và escalation evidence.
- Hướng xử lý: Runbook sự cố mất quyền, data leak, outage, AI lỗi; owner, isolate, rollback, postmortem.
- Nghiệm thu / kiểm chứng: Tabletop test có timeline, thông báo, containment và evidence; không dùng dữ liệu thật.
- Task: WP23-01, WP23-03; Test: QA-PF-67.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts

### PF-68 — Kiểm soát thất thoát dữ liệu
**P1 | Chưa đủ bằng chứng | VERIFY | WP-22**

- Căn cứ: 10.6. Tầm nhìn vượt ngưỡng: Quản trị an ninh thông tin cấp Doanh nghiệp lớn (trang 74/82); 10.3. Kỷ luật tuân thủ Quyền riêng tư và Luật Bảo vệ dữ liệu cá nhân (trang 71/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.6.-tam-nhin-vuot-nguong-quan-tri-an-ninh-thong-tin-cap-doanh-nghiep-lon https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-10-quan-tri-an-toan-thong-tin-va-bao-ve-du-lieu-ca-nhan/10.3.-ky-luat-tuan-thu-quyen-rieng-tu-va-luat-bao-ve-du-lieu-ca-nhan
- Mã / nguồn audit v0.1: S02,S04. S02: Zalo consent, disease consent, unlink erasure tests, P.A.R.A namespace
S04: Không có đủ bằng chứng trên mẫu đọc
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa chứng minh DLP đầy đủ, không nhất thiết cần enterprise suite.
- Hướng xử lý: Giới hạn export, audit, redaction, policy; nâng DLP khi rủi ro/scale yêu cầu.
- Nghiệm thu / kiểm chứng: Role không quyền export bị chặn; export hợp lệ ghi audit, không lộ trường cấm.
- Task: WP22-01, WP22-02, WP22-04; Test: QA-PF-68.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf

### PF-69 — Đo lường Knowledge ROI
**P1 | Chưa đủ bằng chứng | VERIFY | WP-24**

- Căn cứ: 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: V01. V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: Không có baseline hội nhập và tri thức thật.
- Hướng xử lý: Đo thời gian đạt năng lực, số lần hỏi lại, lỗi và công sức cập nhật SOP.
- Nghiệm thu / kiểm chứng: Trước/sau cùng task/cohort, nguồn và denominators rõ; không dùng số file làm ROI.
- Task: WP24-01, WP24-02, WP24-03; Test: QA-PF-69.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-70 — Đo lường Operational ROI
**P0 | Chưa đủ bằng chứng | VERIFY | WP-24**

- Căn cứ: 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: V01. V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa có dữ liệu trước/sau pilot.
- Hướng xử lý: Đo lead time, first-pass yield, COPQ/rework, TCO; baseline trước thay đổi.
- Nghiệm thu / kiểm chứng: So sánh cùng kỳ/volume, dữ liệu đối soát; time saved tách khỏi cash savings.
- Task: WP24-01, WP24-02, WP24-03; Test: QA-PF-70.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-71 — Đo lường Decision ROI
**P1 | Chưa đủ bằng chứng | VERIFY | WP-24**

- Căn cứ: 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: V01. V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa có thời gian phát hiện→quyết định→hành động và outcome thật.
- Hướng xử lý: Log decision time, evidence, action, outcome; không quy toàn bộ lợi ích cho hệ thống.
- Nghiệm thu / kiểm chứng: KPI pilot có timestamp chain, nguồn, tác động xác nhận và confounders.
- Task: WP24-01, WP24-02, WP24-03; Test: QA-PF-71.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts

### PF-72 — Đo lường hiệu ứng đòn bẩy AI
**P1 | Có một phần / cần xác minh thêm | VERIFY | WP-24**

- Căn cứ: 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: V01,I05. V01: `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật
I05: `improvement-metrics.ts` tính reject, chờ duyệt, missed days; A10/A11 issues
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có số duyệt/chi phí một phần, thiếu đo kết quả và rework.
- Hướng xử lý: Đo tác vụ chuẩn/giờ, cost per accepted outcome, time saved trừ review/rework.
- Nghiệm thu / kiểm chứng: So sánh manual/HITL/auto cùng task; failed không tính benefit, cost đầy đủ.
- Task: WP24-01, WP24-02, WP24-03; Test: QA-PF-72.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/agent/improvement/improvement-metrics.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/208; https://github.com/maiychrus25/OpenCoop-DX-OS/issues/209

### PF-73 — Quản trị và bảo trì 5S Số
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-25**

- Căn cứ: 11.3. Khung Quản trị và Bảo trì Hệ thống: Phương pháp luận "5S Số" (trang 79/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.3.-khung-quan-tri-va-bao-tri-he-thong-phuong-phap-luan-5s-so
- Mã / nguồn audit v0.1: V02,H05. V02: P.A.R.A templates, audit log, quality telemetry
H05: `document-namespace.ts`, `list-documents.usecase.ts`, `docs/templates/para-tea-cooperative/`
- Hiện trạng / nguyên nhân hoặc giả thuyết: PARA templates, audit, telemetry có; lịch 5S chưa xác minh.
- Hướng xử lý: Lịch review dữ liệu trùng, file/version, validation, owner và retention.
- Nghiệm thu / kiểm chứng: Dry run phát hiện mẫu lỗi; sửa/xóa có duyệt và log; không xóa hồ sơ legal hold.
- Task: WP25-01, WP25-02; Test: QA-PF-73.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/templates/para-tea-cooperative; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/application/document/list-documents.usecase.ts

### PF-74 — Kiểm toán hệ thống định kỳ
**P1 | Có một phần / cần xác minh thêm | IMPROVE | WP-25**

- Căn cứ: 11.5. Thực hành Không gian DX-Lab: Kiểm toán hệ thống và Hoạch định lộ trình (trang 81/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.5.-thuc-hanh-khong-gian-dx-lab-kiem-toan-he-thong-va-hoach-dinh-lo-trinh
- Mã / nguồn audit v0.1: V02,S01. V02: P.A.R.A templates, audit log, quality telemetry
S01: `tenant-guard.ts`, `document-namespace.ts`, `api/documents/url/route.ts`; CI realm/tenant/secret scan
- Hiện trạng / nguyên nhân hoặc giả thuyết: Có deviation register và CI; audit period/owner chưa xác minh.
- Hướng xử lý: Định kỳ rà controls, data, usage, AI, issues; kết quả vào backlog.
- Nghiệm thu / kiểm chứng: Audit report có SHA, scope, evidence, owner, due, closure re-test.
- Task: WP25-01, WP25-02; Test: QA-PF-74.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/deviation-register.md; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/docs/templates/para-tea-cooperative; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/lib/api/tenant-guard.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/domain/document/document-namespace.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/documents/url/route.ts

### PF-75 — Giám sát tải trọng và hiệu năng
**P1 | Chưa đủ bằng chứng | VERIFY | WP-25**

- Căn cứ: 11.4. Bản chất của chiến lược Mở rộng quy mô: Bài toán Tải trọng và Hiệu năng (trang 80/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.4.-ban-chat-cua-chien-luoc-mo-rong-quy-mo-bai-toan-tai-trong-va-hieu-nang
- Mã / nguồn audit v0.1: V03,S03. V03: CI Docker/mini-app; kiến trúc phân lớp; health route
S03: `api/health/route.ts` trả ok+timestamp, chưa kiểm tra dependency; không thấy quy trình DR toàn hệ từ phạm vi đã đọc
- Hiện trạng / nguyên nhân hoặc giả thuyết: CI smoke có; không có production p95, error, queue lag đã xác minh.
- Hướng xử lý: Benchmark staging theo tải pilot, monitoring dependency và chi phí.
- Nghiệm thu / kiểm chứng: Có baseline p95/error/lag/CPU/DB và SLO do Tech Lead chốt; test peak, cảnh báo actionable.
- Task: WP25-01, WP25-02, WP25-03; Test: QA-PF-75.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190

### PF-76 — Quản trị TCO và chiến lược nâng cấp
**P1 | Chưa đủ bằng chứng | VERIFY | WP-25**

- Căn cứ: 11.4. Bản chất của chiến lược Mở rộng quy mô: Bài toán Tải trọng và Hiệu năng (trang 80/82); 11.2. Phân tích Tỷ suất Hoàn vốn (ROI) dựa trên Ma trận Kiến trúc HPDI (trang 78/82). https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.4.-ban-chat-cua-chien-luoc-mo-rong-quy-mo-bai-toan-tai-trong-va-hieu-nang https://opendigitransform.gitbook.io/dx-os/phan-iii-trien-khai-van-hanh/chuong-11-toi-uu-hoa-ty-suat-hoan-von-quan-tri-bao-tri-va-chien-luoc-mo-rong-quy-mo/11.2.-phan-tich-ty-suat-hoan-von-roi-dua-tren-ma-tran-kien-truc-hpdi
- Mã / nguồn audit v0.1: V03,EA02. V03: CI Docker/mini-app; kiến trúc phân lớp; health route
EA02: `miniapps/`, manifest, `docs/demo-and-qa.md`; CI Store & Apps và Sector Acceptance
- Hiện trạng / nguyên nhân hoặc giả thuyết: Chưa có TCO thật của HTX, chi phí hỗ trợ/tích hợp/AI.
- Hướng xử lý: TCO register theo tenant, chi phí 1 lần/định kỳ; ADR nâng cấp từng thành phần.
- Nghiệm thu / kiểm chứng: Có bảng TCO, tải thực, phương án build/integrate/hold, upgrade/rollback test trước mở rộng.
- Task: WP25-01, WP25-03; Test: QA-PF-76.
- Link code/nguồn: https://github.com/maiychrus25/OpenCoop-DX-OS/blob/0209a50a6d3339ab69e535b57a8da33923558bcf/apps/web/src/app/api/health/route.ts; https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190; https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf/miniapps; https://github.com/maiychrus25/OpenCoop-UI-Workspace/actions/runs/46882171815
