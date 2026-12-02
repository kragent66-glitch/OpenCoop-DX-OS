# UX traceability — 76/76 PF

Giữ nguyên ID, Evidence (C/P/U), quyết định và WP từ `03-Master-Gap-Analysis.md` của Master Plan v0.9. Ánh xạ UX/view là đề xuất; các vấn đề vận hành, backend, pháp lý, nghiên cứu và hoãn **không biến thành yêu cầu tạo màn hình**. Không sửa backlog/gate gốc. Test `QA-PF` tham chiếu workbook v0.9; chưa phải kết quả thực chạy trên OpenCoop.

| PF | Vấn đề gốc | Evidence | Quyết định | WP | UX | View | Ranh giới UI | Test nguồn |
|---|---|---|---|---|---|---|---|---|
| PF-01 | HPDI còn phụ thuộc nghiệp vụ chè | C | FIX | WP-03 | UX04/03 | S02/S08–S12 | Mini interactive; FULL bị khóa; rubric cần duyệt | QA-PF-01 |
| PF-02 | Điểm HPDI có thể cao khi thiếu bằng chứng | C | FIX | WP-03 | UX04/03 | S02/S08–S12 | Mini interactive; FULL bị khóa; rubric cần duyệt | QA-PF-02 |
| PF-03 | Vitality có công thức mặc định dễ đánh giá quá cao | C | FIX | WP-04 | UX05 | S13 | No composite khi thiếu evidence | QA-PF-03 |
| PF-04 | Hai repository và các nhánh đang phát triển lệch | C | INTEGRATE | WP-01 | UX01/03/13 | S30/31/38/40 + shell | Integration/CI không phải thiết kế thêm màn hình | QA-PF-04 |
| PF-05 | Cần phân biệt dữ liệu mẫu với dữ liệu thật trong Workspace | C | FIX | WP-01 | UX01/03/13 | S30/31/38/40 + shell | Integration/CI không phải thiết kế thêm màn hình | QA-PF-05 |
| PF-06 | Chưa đủ bằng chứng người dùng thật và ROI | U | VERIFY | WP-02 | UX02/03/12 | S01–S07/S28 | Research, định cỡ và pain evidence; chưa xác nhận người thật | QA-PF-06 |
| PF-07 | Core OS chưa có HPDI tổng quát cho mọi tổ chức | C | FIX | WP-03 | UX04/03 | S02/S08–S12 | Mini interactive; FULL bị khóa; rubric cần duyệt | QA-PF-07 |
| PF-08 | Chưa có quản trị trách nhiệm và công việc xuyên suốt | P | INTEGRATE | WP-05 | UX06/01 | S06/S14/S31 | RACI & task detail, API/role phải duyệt | QA-PF-08 |
| PF-09 | Thiếu trung tâm quản trị vòng đời quy trình | P | IMPROVE | WP-12 | UX09 | S21–S22 | Trace, retry; editor draft, không publish | QA-PF-09 |
| PF-10 | HRM và ERP mới ở phạm vi bước đầu | P | VERIFY | WP-14 | UX03 | S30 | Manifest/catalog; không build HRM/ERP mới | QA-PF-10 |
| PF-11 | Chưa có chuẩn chỉ số chung xuyên plugin | P | INTEGRATE | WP-16 | UX10/02 | S01/S23/S32 | Metric contract/SSOT; không thêm DB theo UI | QA-PF-11 |
| PF-12 | Thiếu góc nhìn chất lượng và độ tin cậy dữ liệu | P | IMPROVE | WP-17 | UX10/05 | S13/S23–S24/S40 | Quality, lineage metadata, missing/error/stale | QA-PF-12 |
| PF-13 | Cần hoàn thiện không gian công việc theo từng vai trò | P | IMPROVE | WP-08 | UX02/03 | S01–S07 | Role homes, actionable information, DSS | QA-PF-13 |
| PF-14 | Cần đo hiệu quả thực tế của AI thay vì tỷ lệ duyệt | C | IMPROVE | WP-21 | UX11/12 | S25–S28 | Outcome, FinOps, stop; không bật autonomy thật | QA-PF-14 |
| PF-15 | Thiếu hành trình dẫn dắt chuyển đổi số toàn diện | P | ADD | WP-10 | UX12 | S28 | Chỉ bổ sung có điều kiện sau discovery | QA-PF-15 |
| PF-16 | Workflow Editor chưa phải trung tâm thực thi quy trình | C | IMPROVE | WP-12 | UX09 | S21–S22 | Trace, retry; editor draft, không publish | QA-PF-16 |
| PF-17 | Cần đồng bộ hướng dẫn sản phẩm với các phiên bản mới | P | IMPROVE | WP-01 | UX01/03/13 | S30/31/38/40 + shell | Integration/CI không phải thiết kế thêm màn hình | QA-PF-17 |
| PF-18 | Chưa hiện thực hóa đầy đủ kỷ luật 5 RÕ | P | INTEGRATE | WP-05 | UX06/01 | S06/S14/S31 | RACI & task detail, API/role phải duyệt | QA-PF-18 |
| PF-19 | Thiếu hệ thống quản trị trách nhiệm RACI xuyên suốt | P | IMPROVE | WP-05 | UX06/01 | S06/S14/S31 | RACI & task detail, API/role phải duyệt | QA-PF-19 |
| PF-20 | Thiếu vòng đời năng suất cá nhân | P | INTEGRATE | WP-06 | UX06 | S14–S16 | Notes→task→calendar; tích hợp công cụ | QA-PF-20 |
| PF-21 | Chưa liên kết KPI, OKR với công việc và quy trình | P | INTEGRATE | WP-05 | UX06/01 | S06/S14/S31 | RACI & task detail, API/role phải duyệt | QA-PF-21 |
| PF-22 | Chưa hoàn thiện GTD và MoSCoW | P | IMPROVE | WP-06 | UX06 | S14–S16 | Notes→task→calendar; tích hợp công cụ | QA-PF-22 |
| PF-23 | Chưa hoàn thiện vòng đời tri thức CODE – PARA | P | IMPROVE | WP-07 | UX07 | S17–S18 | Browse/version/export mẫu; quyền và lifecycle cần backend | QA-PF-23 |
| PF-24 | Workspace chưa phát huy đầy đủ vai trò DX-Portal | P | IMPROVE | WP-08 | UX02/03 | S01–S07 | Role homes, actionable information, DSS | QA-PF-24 |
| PF-25 | Thiếu quản trị giao tiếp nội bộ theo luồng | P | INTEGRATE | WP-09 | UX08/01 | S19–S20/S38 | Ticket, link task, closure/CSAT; kênh thật chưa kết nối | QA-PF-25 |
| PF-26 | Chưa xác nhận cơ chế đào tạo và kế thừa tri thức | U | VERIFY | WP-11 | UX13 | S29 | Sandbox/playbook; đào tạo thật chưa xác minh | QA-PF-26 |
| PF-27 | Chưa xác nhận môi trường Sandbox thực hành DX-Lab | P | IMPROVE | WP-11 | UX13 | S29 | Sandbox/playbook; đào tạo thật chưa xác minh | QA-PF-27 |
| PF-28 | Cần xác định ngưỡng nâng cấp và mở rộng công nghệ | P | VERIFY | WP-10 | UX12 | S28 | Chỉ bổ sung có điều kiện sau discovery | QA-PF-28 |
| PF-29 | Chuẩn hóa Poka-Yoke đa tầng | P | IMPROVE | WP-13 | UX02 | S03–S05/S33–S37 | Pilot points; các page khác KEEP, UAT cần thật | QA-PF-29 |
| PF-30 | Quản trị vòng đời yêu cầu nghiệp vụ | P | INTEGRATE | WP-09 | UX08/01 | S19–S20/S38 | Ticket, link task, closure/CSAT; kênh thật chưa kết nối | QA-PF-30 |
| PF-31 | Quản trị SLA và CSAT | P | IMPROVE | WP-09 | UX08/01 | S19–S20/S38 | Ticket, link task, closure/CSAT; kênh thật chưa kết nối | QA-PF-31 |
| PF-32 | Giám sát sự kiện, lỗi và xử lý trùng lặp | P | IMPROVE | WP-12 | UX09 | S21–S22 | Trace, retry; editor draft, không publish | QA-PF-32 |
| PF-33 | Phân lớp kiến trúc ứng dụng Hybrid | P | VERIFY | WP-14 | UX03 | S30 | Manifest/catalog; không build HRM/ERP mới | QA-PF-33 |
| PF-34 | Quản trị dự án và phụ thuộc công việc | U | DEFER | WP-15 | UX06 | S14/S16 | DEFER quản trị dự án chuyên sâu; chưa vẽ Gantt/WBS | QA-PF-34 |
| PF-35 | Liên thông dữ liệu chủ giữa các plugin | P | INTEGRATE | WP-16 | UX10/02 | S01/S23/S32 | Metric contract/SSOT; không thêm DB theo UI | QA-PF-35 |
| PF-36 | Phân biệt Leading và Lagging Indicators | P | IMPROVE | WP-08 | UX02/03 | S01–S07 | Role homes, actionable information, DSS | QA-PF-36 |
| PF-37 | Hoàn thiện hệ thống trợ giúp quyết định DSS | P | IMPROVE | WP-08 | UX02/03 | S01–S07 | Role homes, actionable information, DSS | QA-PF-37 |
| PF-38 | Phân tích và truy vết nguyên nhân | P | IMPROVE | WP-18 | UX10 | S23–S24 | Chẩn đoán mẫu; Data Fabric hạ tầng chỉ khi vượt ngưỡng | QA-PF-38 |
| PF-39 | Quản trị chất lượng và độ tin cậy dữ liệu | P | IMPROVE | WP-17 | UX10/05 | S13/S23–S24/S40 | Quality, lineage metadata, missing/error/stale | QA-PF-39 |
| PF-40 | Truy vết nguồn gốc dữ liệu | P | IMPROVE | WP-17 | UX10/05 | S13/S23–S24/S40 | Quality, lineage metadata, missing/error/stale | QA-PF-40 |
| PF-41 | Danh mục và chuẩn công thức chỉ số | P | ADD | WP-16 | UX10/02 | S01/S23/S32 | Metric contract/SSOT; không thêm DB theo UI | QA-PF-41 |
| PF-42 | Chủ quyền tài sản số và khả năng di chuyển | P | IMPROVE | WP-07 | UX07 | S17–S18 | Browse/version/export mẫu; quyền và lifecycle cần backend | QA-PF-42 |
| PF-43 | Báo cáo định kỳ và Data Snapshot | P | IMPROVE | WP-17 | UX10/05 | S13/S23–S24/S40 | Quality, lineage metadata, missing/error/stale | QA-PF-43 |
| PF-44 | Kiến trúc Data Fabric khi vượt ngưỡng | U | DEFER | WP-18 | UX10 | S23–S24 | Chẩn đoán mẫu; Data Fabric hạ tầng chỉ khi vượt ngưỡng | QA-PF-44 |
| PF-45 | Chuyển AI-Assisted sang AI-Native | P | IMPROVE | WP-21 | UX11/12 | S25–S28 | Outcome, FinOps, stop; không bật autonomy thật | QA-PF-45 |
| PF-46 | Hồ sơ trách nhiệm 5 RÕ cho Agent | P | IMPROVE | WP-19 | UX11 | S25–S27/S39 | Policy, evidence, trace; kiểm tra server | QA-PF-46 |
| PF-47 | Quản trị an toàn dữ liệu AI | P | IMPROVE | WP-19 | UX11 | S25–S27/S39 | Policy, evidence, trace; kiểm tra server | QA-PF-47 |
| PF-48 | Kiến trúc Hybrid ML – LLM | P | VERIFY | WP-20 | UX11 | S26/S39 | Hybrid/RAG đánh giá cần bộ test; chưa triển khai model | QA-PF-48 |
| PF-49 | Knowledge Graph và Semantic Layer | U | DEFER | WP-20 | UX11 | S26/S39 | Hybrid/RAG đánh giá cần bộ test; chưa triển khai model | QA-PF-49 |
| PF-50 | Vòng lặp thực thi Agentic khép kín | P | INTEGRATE | WP-19 | UX11 | S25–S27/S39 | Policy, evidence, trace; kiểm tra server | QA-PF-50 |
| PF-51 | AI Observability và Evaluation | P | IMPROVE | WP-21 | UX11/12 | S25–S28 | Outcome, FinOps, stop; không bật autonomy thật | QA-PF-51 |
| PF-52 | Quản trị chi phí AI | P | IMPROVE | WP-21 | UX11/12 | S25–S28 | Outcome, FinOps, stop; không bật autonomy thật | QA-PF-52 |
| PF-53 | Định cỡ sản phẩm theo tổ chức | U | VERIFY | WP-02 | UX02/03/12 | S01–S07/S28 | Research, định cỡ và pain evidence; chưa xác nhận người thật | QA-PF-53 |
| PF-54 | Chiến lược triển khai đánh lấn dần | P | VERIFY | WP-02 | UX02/03/12 | S01–S07/S28 | Research, định cỡ và pain evidence; chưa xác nhận người thật | QA-PF-54 |
| PF-55 | Môi trường thử nghiệm cho Key Users | P | IMPROVE | WP-11 | UX13 | S29 | Sandbox/playbook; đào tạo thật chưa xác minh | QA-PF-55 |
| PF-56 | Đo lường mức độ tiếp nhận hệ thống | U | VERIFY | WP-02 | UX02/03/12 | S01–S07/S28 | Research, định cỡ và pain evidence; chưa xác nhận người thật | QA-PF-56 |
| PF-57 | Digital Playbook | P | IMPROVE | WP-11 | UX13 | S29 | Sandbox/playbook; đào tạo thật chưa xác minh | QA-PF-57 |
| PF-58 | Đào tạo và hội nhập nhân sự số | U | VERIFY | WP-11 | UX13 | S29 | Sandbox/playbook; đào tạo thật chưa xác minh | QA-PF-58 |
| PF-59 | Cơ chế tự cải tiến tổ chức | P | DEFER | WP-21 | UX11/12 | S25–S28 | Outcome, FinOps, stop; không bật autonomy thật | QA-PF-59 |
| PF-60 | Kiến trúc an toàn thông tin xuyên HPDI | P | VERIFY | WP-22 | UX01/07/11/13 | S31/S18/S25/S29/S40 | Threat model và privacy; UI không chứng nhận bảo mật | QA-PF-60 |
| PF-61 | Phân loại tài sản số theo bốn cấp độ | U | IMPROVE | WP-22 | UX01/07/11/13 | S31/S18/S25/S29/S40 | Threat model và privacy; UI không chứng nhận bảo mật | QA-PF-61 |
| PF-62 | Privacy by Design | P | IMPROVE | WP-22 | UX01/07/11/13 | S31/S18/S25/S29/S40 | Threat model và privacy; UI không chứng nhận bảo mật | QA-PF-62 |
| PF-63 | Quản trị vòng đời dữ liệu cá nhân | P | VERIFY | WP-22 | UX01/07/11/13 | S31/S18/S25/S29/S40 | Threat model và privacy; UI không chứng nhận bảo mật | QA-PF-63 |
| PF-64 | Zero Trust và đặc quyền tối thiểu | P | IMPROVE | WP-22 | UX01/07/11/13 | S31/S18/S25/S29/S40 | Threat model và privacy; UI không chứng nhận bảo mật | QA-PF-64 |
| PF-65 | Thu hồi quyền truy cập và bàn giao tài sản | U | VERIFY | WP-23 | UX01/13 | S07/S31/S29 | Readiness, offboarding checklist; không thực thi restore | QA-PF-65 |
| PF-66 | Sao lưu, khôi phục, RTO và RPO | U | VERIFY | WP-23 | UX01/13 | S07/S31/S29 | Readiness, offboarding checklist; không thực thi restore | QA-PF-66 |
| PF-67 | Sổ tay ứng phó sự cố | U | ADD | WP-23 | UX01/13 | S07/S31/S29 | Readiness, offboarding checklist; không thực thi restore | QA-PF-67 |
| PF-68 | Kiểm soát thất thoát dữ liệu | U | VERIFY | WP-22 | UX01/07/11/13 | S31/S18/S25/S29/S40 | Threat model và privacy; UI không chứng nhận bảo mật | QA-PF-68 |
| PF-69 | Đo lường Knowledge ROI | U | VERIFY | WP-24 | UX12/10 | S28/S32 | Baseline/ROI chưa đo; user research là điều kiện | QA-PF-69 |
| PF-70 | Đo lường Operational ROI | U | VERIFY | WP-24 | UX12/10 | S28/S32 | Baseline/ROI chưa đo; user research là điều kiện | QA-PF-70 |
| PF-71 | Đo lường Decision ROI | U | VERIFY | WP-24 | UX12/10 | S28/S32 | Baseline/ROI chưa đo; user research là điều kiện | QA-PF-71 |
| PF-72 | Đo lường hiệu ứng đòn bẩy AI | P | VERIFY | WP-24 | UX12/10 | S28/S32 | Baseline/ROI chưa đo; user research là điều kiện | QA-PF-72 |
| PF-73 | Quản trị và bảo trì 5S Số | P | IMPROVE | WP-25 | UX10/12/13 | S07/S24/S28/S29/S32 | 5S, TCO, audit; verify vận hành và tải, không mở suite mới | QA-PF-73 |
| PF-74 | Kiểm toán hệ thống định kỳ | P | IMPROVE | WP-25 | UX10/12/13 | S07/S24/S28/S29/S32 | 5S, TCO, audit; verify vận hành và tải, không mở suite mới | QA-PF-74 |
| PF-75 | Giám sát tải trọng và hiệu năng | U | VERIFY | WP-25 | UX10/12/13 | S07/S24/S28/S29/S32 | 5S, TCO, audit; verify vận hành và tải, không mở suite mới | QA-PF-75 |
| PF-76 | Quản trị TCO và chiến lược nâng cấp | U | VERIFY | WP-25 | UX10/12/13 | S07/S24/S28/S29/S32 | 5S, TCO, audit; verify vận hành và tải, không mở suite mới | QA-PF-76 |
