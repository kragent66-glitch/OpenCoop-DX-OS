# OpenCoop DX-OS | Product Master Plan v0.1

**Trạng thái:** Dự thảo có căn cứ — chưa phê duyệt triển khai.  
**Ngày:** 03/12/2026 (Việt Nam).  
**Phạm vi:** HTX, nền tảng Core đa tổ chức và Workspace v4.  
**Điều kiện lên v1.0:** phỏng vấn người dùng thật, UAT trên staging, dữ liệu baseline và xác nhận quyết định sản phẩm. Không coi dữ liệu demo là dữ liệu khách hàng.

## 1. Executive summary

OpenCoop có nền tảng kỹ thuật đã được kiểm thử CI, chuỗi giá trị chè có chiều sâu, kiến trúc lắp ghép và AI có chính sách. Điểm nghẽn chính là chưa chuyển hóa các năng lực này thành một hành trình vận hành và cải tiến đo lường được cho từng tổ chức. Đặc biệt, công thức HPDI hiện tại là tự đánh giá dựa vào dữ liệu chè, không phải thuật toán DTI × Supp của DX-OS; Vitality có thể chấm cao khi thiếu bằng chứng. Core trung tính và Workspace v4 chưa cùng một baseline phát hành.

**Tầm nhìn đề xuất:** Hệ điều hành giúp HTX điều hành luồng giá trị bằng dữ liệu đáng tin cậy, giảm thao tác thủ công, mở rộng dần theo nhu cầu thực tế và chuyển giao tác vụ có kiểm soát cho AI.

**Phân khúc ưu tiên (giả thuyết):** HTX chè quy mô vừa/nhỏ có nghiệp vụ thu mua – chế biến – bán hàng – quyết toán. Đây là nơi đã có chiều sâu mã nguồn; chưa xác nhận thị trường mục tiêu bằng phỏng vấn. Tổ chức chưa bật plugin vẫn phải sử dụng được Core trung tính, không bị yêu cầu dữ liệu chè. Không mở rộng ngành mới chỉ để tăng số plugin.

**North Star đề xuất:** tỷ lệ hồ sơ của luồng giá trị trọng yếu được hoàn thành đúng tiêu chuẩn, có bằng chứng hợp lệ và không phải xử lý lại ngoài hệ thống. Mẫu số phải đối soát với nguồn ngoài hệ thống trong giai đoạn pilot để tránh bỏ sót giao dịch chưa nhập. Không dùng số lượng ứng dụng, tài khoản hay lượt duyệt AI làm North Star.

## 2. Nguồn và độ tin cậy

- DX-OS in Action, TS. Tạ Tuấn Anh, bộ Markdown 82 trang, 11 chương và 25 hình minh họa, CC BY 4.0: https://opendigitransform.gitbook.io/dx-os . Mục tham chiếu ghi theo chương/mục của bản tác giả cung cấp. Công cụ minh họa của tác giả không mặc nhiên là yêu cầu bắt buộc của OpenCoop.
- Core: https://github.com/maiychrus25/OpenCoop-DX-OS/tree/0209a50a6d3339ab69e535b57a8da33923558bcf (4.145 file trong Git tree).
- Workspace: https://github.com/maiychrus25/OpenCoop-UI-Workspace/tree/f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a (4.163 file). UI main cd2c2bad51e9 là baseline khác.
- CI Core: https://github.com/maiychrus25/OpenCoop-DX-OS/actions/runs/46931961190 ; 6.077 unit test đạt, 189 bỏ qua; 563 suite đạt, 23 bỏ qua. Database integration, browser smoke, sector acceptance, Docker, builder và secret scan đạt trong CI. Kết quả không phải UAT sản xuất.
- CI UI main: https://github.com/maiychrus25/OpenCoop-UI-Workspace/actions/runs/46882171815 ; Builder Smoke thất bại, một số job hủy; log lỗi chi tiết không truy xuất được. Không tìm thấy lượt chạy CI riêng cho nhánh Workspace v4.
- Nghiên cứu thị trường: Liên minh HTX Việt Nam, YOUCOOL, hơn 200 thành viên tại 5 tỉnh: https://vca.org.vn/danh-gia-ve-nhung-khoang-trong-trong-chuyen-doi-so-va-thieu-hut-cac-ky-nang-ve-chuyen-doi-so-cua-cac-hop-tac-xa-tai-viet-nam-a33497.html ; nghiên cứu Sơn La, khảo sát 124 HTX, 86% có nhu cầu và sẵn sàng: https://doi.org/10.31817/tckhnnvn.2026.24.10.11 ; VCCI 07/10/2026: https://www.vcci.com.vn/en/news/hop-tac-xa-chuyen-doi-so-diem-nghen-nam-o-du-lieu ; khảo sát HTX chè Tuyết Hương 21/08/2026: https://www.hoinongdan.org.vn/phong-trao-khac/khao-sat-mo-hinh-ho-tro-ung-dung-chuyen-doi-so-trong-san-xuat-kinh-doanh-tai-hop-tac-xa-tuyet-huong-381400 . Đây là bằng chứng thị trường, không phải người dùng OpenCoop.
- Giới hạn: không truy cập được app.ahvlabs.com và opencoop.ahvlabs.com từ web/container (DNS lỗi trong container). Không có Docker trong runtime hiện tại, không chạy lại toàn bộ repo. Không phỏng vấn người dùng thật, không có log sản xuất, không xác nhận deployment SHA. Chưa kiểm toán từng dòng của mọi file; chưa kiểm thử tải, bảo mật xâm nhập hoặc khôi phục. Không thay đổi GitHub hay dữ liệu khách hàng.

## 3. Ma trận truy vết nguyên lý → mã nguồn → khoảng trống → nghiệm thu

**Trạng thái:** A = có triển khai theo mã/tài liệu và phù hợp về hướng; B = có một phần; G = sai lệch cụ thể đã xác nhận từ mã; U = chưa đủ bằng chứng, không đồng nghĩa thiếu. Các trạng thái không phải điểm HPDI tổ chức. Cột nguồn code dùng đường dẫn tương đối so với commit Core hoặc UI đã ghim ở mục 2; `UI:` là Workspace v4. Các mục chưa đọc trực tiếp đủ toàn bộ được ghi rõ.

| ID | Nguyên lý DX-OS (mục) | Bằng chứng hiện trạng | Trạng thái / điểm nghẽn | Quyết định / tiêu chí nghiệm thu |
|---|---|---|---|---|
| EA01 | Chiến lược → nghiệp vụ → dữ liệu → ứng dụng → công nghệ (Ch.1) | `docs/business-analysis.md` xác định 8 pain point chè; `docs/demo-and-qa.md` ưu tiên trình diễn lõi + plugin | B: chưa có phỏng vấn/baseline theo tổ chức, chưa chứng minh giá trị | Mỗi epic có mục tiêu, chủ sở hữu, pain evidence, baseline, outcome và tiêu chí dừng |
| EA02 | Lắp ghép, thay thế và nâng cấp liền mạch (1.4, 6.6, 11.4) | `miniapps/`, manifest, `docs/demo-and-qa.md`; CI Store & Apps và Sector Acceptance | A: có nền tảng; chưa đo tương thích giữa các bản UI/Core | Contract test cài/gỡ/upgrade/rollback, schema migration, dữ liệu không mất, tenant cách ly |
| EA03 | Agile, data-centric, phá silo (1.4, 2.5) | `WorkflowCoreService.ts`, `PostgresWorkflowCoreStore.ts`; chuỗi phiếu cân–mẻ–lô | B: luồng chè tốt, chưa đủ bằng chứng xuyên plugin | Một bản ghi chuẩn, không nhập lại; đối soát tiền/hàng/khách trên luồng pilot |
| AS01 | DTI trích xuất năng lực được trang bị (2.2–2.4) | `apps/web/src/domain/hpdi/hpdi-maturity.ts` chỉ dùng tỷ lệ nghiệp vụ | G: không hiện thực hóa thuật toán DTI gốc trong module đã đọc | Bộ câu hỏi có phiên bản, nguồn điểm, trọng số, câu hỏi áp dụng theo ngành và bằng chứng; rà soát đầy đủ tiêu chí gốc trước triển khai |
| AS02 | Supp thực chứng P/D/I (2.4.1) | `apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts` đo PHI, telemetry, duyệt AI | G: proxy không tương đương hệ số thực chứng | P: liên thông/rào chắn; D: độ trễ và sạch dữ liệu; I: năng lực tự hành theo bằng chứng. Phân biệt không có, không áp dụng và lỗi truy vấn |
| AS03 | Tỷ trọng DTI × Supp × 30, H tồn dư (2.4.2) | `hpdi-maturity.ts` nhân tỷ lệ nghiệp vụ với 30, H phần còn lại | G: giữ trần theo dữ liệu hợp lệ nhưng thiếu DTI và Supp; thiếu denominator về 0 | Kết quả theo ví dụ mục 2.4.2 P=9,9 H=90,1 trước làm tròn; tổng 100; P/D/I ≤30; H≥10; thiếu chứng cứ không kết luận |
| AS04 | Radar chẩn đoán và lộ trình nhả khớp (2.4.3, 2.5, 2.6) | `HpdiMaturityCard.tsx`, `ManagerDashboard`; `CoreDashboard.tsx` không gọi HPDI | G: non-tea thiếu HPDI; nextStep chỉ dựa tầng điểm thấp | Core neutral có DTI/Supp/HPDI; radar H max 100, P/D/I max 30 theo tác giả; chẩn đoán có bằng chứng, không dùng ngưỡng tùy tiện |
| AS05 | Phân biệt chỉ số vận hành và sức khỏe tổ chức (mở rộng của OpenCoop) | UI: `apps/web/src/domain/vitality/organization-vitality.ts` | G: mặc định 100% compliance, 85% validRate khi thiếu mẫu; app bonus | Không thưởng cài app; không điền điểm mặc định tốt; công khai coverage, freshness, scope, confidence; giữ Vitality tách HPDI |
| H01 | Rõ vai trò RACI → RBAC (3.2.1, 5.1) | `htx_memberships`, `TenantGuard`, `StaffTaskService.ts` | B: RBAC và giao việc có; RACI theo luồng chưa xác nhận | Mỗi bước chỉ rõ R/A/C/I, có một người A, bàn giao và kiểm tra quyền server-side |
| H02 | Rõ trách nhiệm, KPI/OKR; tiêu chuẩn SMART (3.2.2, 3.2.4) | `StaffTaskService.ts`, `application/agent/strategy/goal-sources.ts`, issues #208/209 | B: có giao việc và mục tiêu, plugin drift và scheduler đã được ghi nhận | Task có kết quả/tiêu chuẩn/hạn/chủ sở hữu, goal có nguồn đo; test điều chỉnh mục tiêu giữa quý |
| H03 | Rõ quy trình và công cụ/SSOT (3.2.3, 3.2.5) | `WorkflowCoreService.ts`, `PostgresWorkflowCoreStore.ts` | B: luồng sự kiện tốt; chưa xác nhận nguồn chuẩn cho toàn bộ công việc | Cùng ID xuyên nhiệm vụ, sự kiện, quyết định và hồ sơ; phát hiện việc ngoài hệ thống trong pilot |
| H04 | 3 Chuyên – 2 Thức, GTD, MoSCoW, time-blocking (3.3, 5.2) | UI: `WorkspaceShell.tsx` Quick Notes; Core `StaffTaskService.ts` | B: ghi chú local, giao việc cán bộ; chưa xác nhận inbox cá nhân/lịch chung | Luồng capture → task → ưu tiên → lịch → hoàn thành → tri thức; tích hợp công cụ thay vì buộc tự viết mọi app |
| H05 | CODE – PARA, phân vùng, tên và vòng đời (5.3, 7.3, 11.3) | `document-namespace.ts`, `list-documents.usecase.ts`, `docs/templates/para-tea-cooperative/` | B: kho và namespace rõ, chưa xác nhận version/archiving/curation đầy đủ | Tạo dự án, đóng dự án, chuyển lưu trữ, trích tri thức Resources có phiên bản/quyền; dữ liệu lưu giữ theo nghĩa vụ |
| H06 | DX-Portal là Action Hub (5.4) | UI: `WorkspaceShell.tsx`, `WorkspaceApps.tsx`; Core `CoreDashboard.tsx` | B: OS shell có, mẫu/local state còn tồn tại | Trang vào theo vai, inbox/việc hôm nay/tri thức/khởi tạo việc; phân biệt demo/real; kiểm thử 60 giây tìm việc |
| H07 | Giao tiếp theo nhóm, chủ đề, quyền (5.5) | `WorkflowCoreService.ts`, care sessions, Zalo/Telegram outbox | B: đa kênh và handoff; giao tiếp nội bộ theo chủ đề chưa kiểm chứng; inbound Zalo tắt mặc định theo demo docs | Tin nhắn → hồ sơ có người nhận; lịch sử/opt-out; xác thực webhook trước mở hai chiều |
| H08 | DX-Lab, onboarding và Digital Playbook (Ch.4, 9.4) | `docs/demo-and-qa.md`, `docs/plans/2026-11-28-v1-24-olp-pilot-polish.md` | B: demo seed + hướng dẫn kỹ thuật; chưa có chứng cứ đào tạo khách hàng | Sandbox tách tenant, playbook có phiên bản/FAQ, người mới làm đúng tác vụ theo hướng dẫn |
| P01 | Poka-Yoke đa tầng (6.1) | `PrismaFreshLeafTicketRepository.ts`, `BatchUseCases.ts`, `CreateLotFromBatchesUseCase.ts`, `SettlementUseCases.ts` (audit trước) | A/B: rào chắn nghiệp vụ chè mạnh; cần chứng cứ cho từng ngành và thiết bị | Test PHI, tồn âm, cân bằng khối lượng, quyền, giao dịch trùng, mạng yếu; backend từ chối chứ không chỉ UI cảnh báo |
| P02 | DX-Ticket, vòng đời yêu cầu, SLA, CSAT (6.2, 7.2) | `WorkflowCoreService.ts` có care digest/handoff/feedback; staff tasks; mobile ticket path | B: không đủ bằng chứng một vòng ticket generic hoàn chỉnh | Tạo yêu cầu → assign → xử lý → nghiệm thu → feedback, SLA response và resolution phân biệt; không đóng thiếu bằng chứng |
| P03 | Event-driven, retry/idempotency (6.1.3, 6.4–6.6) | `WorkflowCoreService.ts` kiểm chứng outbox event, claim/release, rate limit; `PostgresWorkflowCoreStore.ts` | A/B: có cơ chế cho 5 care ops; chưa chứng minh tất cả side effect exactly-once | Retry sau timeout/midnight, duplicate, lỗi giữa các bước, tenant khác; đối soát từng side effect |
| P04 | Dự án/WBS, Kanban/Gantt, phụ thuộc (Ch.6) | Core staff tasks, UI workflow draft | U: chưa xác nhận vòng đời dự án đầy đủ | Chỉ tích hợp khi quy trình pilot cần; không xây project suite trước nhu cầu |
| P05 | Hybrid: tương tác – vận hành lõi – tuân thủ (6.6) | `miniapps/`, coop-ledger, org-hrm/erp spec; issue #196 | B: hợp lý về cấu trúc; HRM/ERP Core còn nhiệm vụ triển khai, UI manifest 0.1 | Phân lớp chức năng và ownership; tích hợp phần mềm pháp lý chuyên biệt qua API, không tự nhận tuân thủ |
| D01 | SSOT, mô hình quan hệ (6.2, 7.1) | Prisma schema; tách core/app_tea theo demo docs; các use case liên kết chè | B: chưa có chuẩn dữ liệu chủ xuyên plugin được xác minh | ID chủ thống nhất; quy tắc chống trùng, mapping, đối soát đơn hàng/phiếu cân/sổ cái |
| D02 | DSS, leading/lagging, chẩn đoán (7.1–7.2) | `ManagerDashboard`, `CoreDashboard`, `DirectorBoardUseCase` (audit trước) | B: có số liệu/cảnh báo; non-tea chủ yếu launcher và card | Vai trò thấy việc cần can thiệp, tác động, nguyên nhân, nguồn, hành động; drill-down tới hồ sơ thật |
| D03 | Data Quality, Trust Score, quarantine (7.4–7.5) | `platform/dataops/dxos_dataops/quality.py` chỉ thống kê sensor/reject; `countsOrZero` HPDI | B/G: có chất lượng telemetry; lỗi dữ liệu có thể bị biến thành số 0 | Registry chất lượng đa nghiệp vụ, missing/error/not-applicable; UI không hiển thị chỉ số xanh khi thiếu mẫu |
| D04 | Lineage, semantic layer, Metrics as Code (7.5) | `application/lineage/`, `PrismaLineageRepository.ts`, `improvement-metrics.ts` | B: có traceability sản phẩm và metric AI nhỏ; không đồng nghĩa lineage dữ liệu/metric registry tổng thể | Mỗi KPI có định nghĩa/version, đơn vị, kỳ, mẫu số, nguồn, owner, drill-through; dùng chung giữa UI/AI |
| D05 | Chủ quyền số, export/snapshot (7.3, 10.1) | CSV route phiếu cân, báo cáo mùa vụ, file storage; CI | B: có export cục bộ; backup toàn hệ chưa được kiểm chứng | Export đầy đủ theo tenant, phục hồi thử, checksum, chính sách retention; không sao chép dữ liệu cá nhân vào tài liệu công khai |
| I01 | AI-Assisted → AI-Native, 5 RÕ Agent (8.1–8.2) | `evaluate-policy.ts`, `autopilot.ts`, `agent-budget.ts` | B: kiểm soát có; profile agent và kết quả nghiệp vụ chưa đầy đủ | Mỗi agent có trigger, owner, data scopes, action, risk, budget, evaluation, fallback |
| I02 | 4 tầng AI, RAG/ML/LLM (8.4) | RAG/telemetry/model pipeline theo docs và CI; DEV-015 thiếu ảnh thực địa | B: RAG và ML có nền tảng; độ chính xác chưa được kiểm chứng thực địa | Bộ dữ liệu kiểm thử có nhãn và citation; không dùng LLM tính tiền; ngưỡng confidence, từ chối khi thiếu dữ liệu; cán bộ duyệt tư vấn an toàn |
| I03 | Vòng lặp AI 9 bước (8.5.2) | `DecideProposalUseCase.ts`, outbox, policy, agent runs; các issue #208–210 | B: có một số bước; cần trace từ event đến outcome | Correlation ID cho event/context/policy/plan/approval/execution/audit/outcome; hành động không có quyền phải bị chặn |
| I04 | Zero trust AI, HITL, FinOps, phanh khẩn cấp (8.5.3) | `evaluate-policy.ts` money/food safety require_human; `autopilot.ts` probation 10/90%; `agent-budget.ts` fallback `none` khi lỗi đọc | A/B: có rào chắn; cần kiểm tra budget khi lỗi và phạm vi IAM | Mô phỏng budget service lỗi, dừng agent, sai tenant, stale proposal; không tự duyệt tiền/an toàn; hạn mức kiểm tra trước thực thi |
| I05 | Self-optimizing, feedback loop (8.5.4) | `improvement-metrics.ts` tính reject, chờ duyệt, missed days; A10/A11 issues | B: có theo dõi một số chỉ số; chưa có hiệu quả đo đối chứng | Đề xuất cải tiến quy trình dựa trên dữ liệu; người có quyền phê duyệt thay đổi, version/rollback, đo trước/sau |
| R01 | Định cỡ SME, Quick Win, đánh lấn dần (9.1–9.2) | `docs/business-analysis.md`, `docs/demo-and-qa.md`, nhiều plugin | B: pilot/demo plan có; demo không chứng minh adoption | Chọn 1 quy trình/1 HTX; không bật cả suite; go/no-go theo kết quả thật |
| R02 | Pioneer, CEO tham gia UAT, quản trị thay đổi (9.2–9.5) | Pilot polish ghi nhận kế hoạch demo TC, không có transcript/UAT thật đã xác minh | U: thiếu chứng cứ người dùng thật | 1 lãnh đạo + key users thử tác vụ thật, ghi thời gian/lỗi/feedback; không quy kết phản kháng từ telemetry |
| S01 | CIA, Zero Trust, Least Privilege (10.1, 10.4) | `tenant-guard.ts`, `document-namespace.ts`, `api/documents/url/route.ts`; CI realm/tenant/secret scan | B: kiểm soát tenant và role có; chưa kiểm toán theo sensitivity mỗi tài liệu, MFA production | Ma trận quyền trên API/AI/file; test cross-tenant, quyền hết hạn, token revocation; MFA phù hợp rủi ro |
| S02 | Phân loại 4 cấp tài sản, Privacy by Design (10.2–10.3) | Zalo consent, disease consent, unlink erasure tests, P.A.R.A namespace | B: consent cục bộ; chưa xác minh toàn vòng đời PII | Phân loại public/internal/confidential/secret, cơ sở xử lý, mục đích, retention, request xóa/ẩn danh và backup; rà soát pháp lý riêng |
| S03 | Cyber resilience, 3-2-1, RTO/RPO, offboarding (10.1, 10.5) | `api/health/route.ts` trả ok+timestamp, chưa kiểm tra dependency; không thấy quy trình DR toàn hệ từ phạm vi đã đọc | B/U: liveness không chứng minh readiness, backup/restore chưa xác minh | Readiness kiểm tra dependency phù hợp; restore drill đo RTO/RPO, thu hồi phiên/URL/AI/kênh và chuyển việc, mục tiêu tham chiếu 5 phút |
| S04 | MDM/DLP/SOC khi vượt ngưỡng (10.6) | Không có đủ bằng chứng trên mẫu đọc | U: không phải ưu tiên xây mới cho mọi HTX | Tích hợp theo rủi ro, bảo vệ quyền riêng tư; chỉ triển khai khi quy mô và dữ liệu đòi hỏi |
| V01 | ROI H/P/D/I (11.2) | `improvement-metrics.ts` có số đo vận hành nhỏ; không có baseline/ROI thật | B: thiếu quy trình đo trước–sau và chi phí đầy đủ | Knowledge ROI (onboard), Operational ROI (lead time/COPQ), Decision ROI (time to action), AI multiplier (quality-adjusted cost/time) |
| V02 | 5S Số, kiểm toán định kỳ (11.3, 11.5) | P.A.R.A templates, audit log, quality telemetry | B: chưa xác nhận lịch bảo trì và chủ sở hữu chất lượng | Rà soát theo kỳ, tệp/record trùng, version, link lỗi, validation và lưu giữ có phê duyệt |
| V03 | Scaling theo điểm nghẽn, TCO (11.4) | CI Docker/mini-app; kiến trúc phân lớp; health route | B: thiếu kết quả đo production/peak load trong phạm vi nghiên cứu | Đo p95 latency, error, queue lag, DB/AI cost và phục hồi; nâng đúng thành phần vượt ngưỡng |
| X01 | X-Tech, 4 mô hình vận hành lõi (Lời kết) | tea/shrimp/dragon-fruit/lychee/rice manifests và CI ngành; Core neutral | A/B: hướng đúng, nhưng chưa chứng minh thị trường nhiều ngành | AgriTech là giả thuyết beachhead; mở ngành qua hợp đồng dữ liệu và UAT riêng, sau khi lõi ổn định |

**Ghi chú:** Các đánh giá U cần đọc thêm thay vì lập ticket xây mới. Mã nguồn cũ có thể khác branch hiện tại. Mục AS01–AS04 là lệch phương pháp đo, không phải tuyên bố mã bị lỗi so với đặc tả nội bộ: chính code mô tả đây là self-assessment không phải official scale.

## 4. Phát hiện ưu tiên và kiểm thử công thức

| ID | Mức | Phát hiện / nguyên nhân | Việc cần làm |
|---|---|---|---|
| F01 | P0 | HPDI tự đánh giá theo chè, chưa dùng DTI/Supp; `CoreDashboard` không HPDI non-tea | Tách health metrics ngành khỏi Assessment Core; engine theo mục 2.4 |
| F02 | P0 | `mean` bỏ null; 5 journal đã review cho overall=100 dù chỉ P có điểm; test hiện có xác nhận chính hành vi này | Hiển thị coverage; chỉ tổng hợp nếu đủ điều kiện; không giả tạo 0/100 |
| F03 | P0 | `countsOrZero` biến lỗi nguồn sensor/AI thành 0; I numerator chứa status failed và loại autopilot | Tách error/missing/not applicable; đo độ tự hành theo cấp Supp, outcome và policy |
| F04 | P0 | Vitality chấm 95 nếu hasData=true, 5 app và không có tài sản/record | Bỏ mặc định có lợi và app bonus; validation theo ngành và cửa sổ |
| F05 | P0 | UI main thất bại CI; v4 chưa thấy CI; Core và UI lệch baseline | Chọn release source of truth, merge/rebase có review, CI chung; demo namespace riêng |
| F06 | P0 | Nghiên cứu user thực tế chưa xác nhận, nhiều demo giả | Pilot theo luồng tạo giá trị, baseline, UAT; không tuyên bố ROI |
| F07 | P0 | Rủi ro dữ liệu, AI, phục hồi chưa kiểm chứng đầy đủ | Kiểm tra tenant/RBAC, PII, readiness, DR, offboarding, AI policy trước go-live |
| F08 | P1 | A10/A11 và prompt fence có issue #208–210 | Đọc status issue, viết test tái hiện, sửa theo mức độ và kiểm tra regression |
| F09 | P1 | Thiếu workflow cá nhân xuyên notes/task/calendar/tri thức | Kết nối phần đã có, tích hợp trước khi tự xây |
| F10 | P1 | Data/metric registry và dashboard theo quyết định chưa thống nhất | Chuẩn chỉ số và provenance trên 1 luồng, mở rộng từng bước |

**Kịch bản tái hiện chạy cục bộ:** JavaScript chuyển từ các công thức đã đọc, không import repo, không dùng database. 6/6 assertion đạt; đây là xác nhận hành vi/sai lệch thiết kế, không phải pass acceptance.

| Test | Input giả định | Kết quả |
|---|---|---|
| T01 | 0 record | ready=false; overall=null |
| T02 | 5 journal reviewed, không bằng chứng H/D/I | overall=100; H/P/D/I score null/100/null/null; share 100/0/0/0 |
| T03 | 10/10 PHI; không sensor | H/P/D/I share 70/30/0/0; không phân biệt không cần sensor với chưa đo |
| T04 | 1/1 proposal approved, không chứng cứ tự hành | H/P/D/I share 70/0/0/30; max I không đồng nghĩa AI-Native |
| T05 | hasData=true, 5 apps, 0 asset/ops records | Vitality operations=95; điều kiện hasData cần kiểm tra tại nguồn |
| T06 | DTI P=max, Supp P=.33, D/I=0 | theo công thức gốc H=90,1 P=9,9 D=0 I=0 (tác giả làm tròn 90/10) |

Nguồn: `apps/web/src/domain/hpdi/hpdi-maturity.ts`, `apps/web/src/__tests__/domain/hpdi-maturity.test.ts`, `apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts`; UI `apps/web/src/domain/vitality/organization-vitality.ts`. Chi tiết mã tái hiện đi kèm, không phải patch production.

## 5. Mô hình sản phẩm mục tiêu (đề xuất)

1. **DX Journey / Assessment:** hồ sơ tổ chức, mục tiêu, khảo sát DTI theo phiên bản, Supp theo bằng chứng, HPDI, chẩn đoán và đề xuất Quick Win, theo dõi trước/sau. Đặt ranh giới giữa điểm DTI (tài sản/năng lực), HPDI (tỷ trọng quyền điều khiển) và Vitality (sức khỏe nghiệp vụ). Không dùng điểm maturity nội bộ thay cho DTI. Mức chuẩn tham chiếu tác giả: 90/10/0/0; 70/20/5/5; 50/30/15/5; 30/30/30/10; 10/30/30/30 — không phải mục tiêu ép mọi HTX đạt tuyệt đối.
2. **Workspace Action Hub:** H theo vai trò, có việc hôm nay, inbox, lịch, tri thức, thông báo và tác vụ chính. Desktop OS cho vai quản trị nếu thuận tiện; mobile gọn cho xã viên. Bảo toàn vỏ shell, bỏ dữ liệu mẫu khỏi đường dẫn production hoặc gắn nhãn demo.
3. **Core flow & evidence:** định danh, quyền, công việc, sự kiện, policy, tài liệu, chỉ số, audit; kết nối chức năng hiện hữu thay vì thêm nhiều trung tâm độc lập. Dùng SSOT cho dữ liệu chủ và chỉ số. Quy trình chuyên ngành sở hữu quy tắc nghiệp vụ của chính nó.
4. **Ứng dụng ngang và dọc:** Core hoạt động với 0 plugin; plugin ngang theo nhu cầu (finance/ledger, HRM/ERP, CRM/helpdesk, project). Ngành dọc ưu tiên tea, chưa cam kết mở rộng tiếp. Tích hợp công cụ chuyên biệt nếu TCO và khả năng liên thông tốt hơn tự viết.
5. **AI có kiểm soát:** hỗ trợ tra cứu trước, khuyến nghị rồi mới tự hành tác vụ ít rủi ro, dựa trên chất lượng dữ liệu và tiêu chí kết quả. Hành động quan trọng phải được người có thẩm quyền phê duyệt. Không hứa RAG không ảo giác, không tự thay đổi quy trình production.
6. **An toàn, bảo trì và ROI xuyên suốt:** phân loại tài sản, least privilege, privacy, backup/restore, 5S Số, đo tải/chi phí. Mốc mở rộng chỉ sau khi có giá trị và ngưỡng tải thật.

### 5.1. Kiến trúc thông tin theo trách nhiệm

| Vai trò | Màn hình đầu tiên | Hành động cần tối ưu | Thước đo thử nghiệm |
|---|---|---|---|
| Giám đốc | Tiền/hàng/rủi ro/quyết định, mục tiêu, HPDI có căn cứ | Tìm 3 vấn đề trọng yếu và quyết định từ số liệu | ≤60 giây (đề xuất), có drill-down |
| Kế toán | Hàng đợi đối soát, sổ tiền, kỳ quyết toán, giao dịch lỗi | Lập và chốt kỳ, xác định chênh lệch | Thời gian kỳ, tỷ lệ chênh lệch, làm lại |
| Cán bộ | Lịch hái, rủi ro PHI, nhật ký cần xử lý, nhiệm vụ | Chuyển cảnh báo thành việc và bằng chứng | SLA, first-pass yield, thời gian hiện trường |
| Xã viên | Giá hôm nay, lịch, số tiền, nhật ký | Xem sổ tiền và gửi nhật ký trên mobile | Tỷ lệ hoàn thành không cần trợ giúp, lỗi nhập liệu |
| Nhân viên/điều phối | Việc hôm nay, yêu cầu, lịch, playbook | Tiếp nhận và hoàn tất nhiệm vụ | Đúng hạn, rework, bàn giao |
| Quản trị | Tenant, policy, dữ liệu, sự cố, plugin | Kiểm tra quyền, xử lý lỗi và khôi phục | RTO/RPO, incident, audit coverage |

### 5.2. Thiết kế DTI – HPDI đúng phương pháp

- Registry bộ câu hỏi DTI và các mục ánh xạ gốc: P 2.2, 2.4, 2.5, 2.6, 7.2; D 2.1, 2.3, 7.2; I 2.3, 7.2. Kiểm chứng bảng điểm chi tiết, quy tắc ngành và mẫu số trước khi triển khai. Không tự tạo trọng số rồi gọi là DTI của tác giả.
- Supp P 0,33/0,66/1; D 0/0,5/1; I 0/0,33/0,66/1 theo 2.4.1. Chứng minh bằng kết quả và log; nếu không đủ chứng cứ thì chưa đánh giá, không tự chọn mức. Nguồn gốc của mức Supp có người xác nhận và thời gian hiệu lực.
- Tính share P/D/I = tỷ lệ điểm DTI × Supp × 30%; H phần dư. Nếu tầng chưa xác minh thì không đưa ra kết luận tổng thể như một số đo chính thức. Định nghĩa rõ làm tròn và giới hạn; lưu snapshot, phiên bản phương pháp và phạm vi đánh giá.
- Radar chuẩn hóa bán kính theo trần từng trục H100/P30/D30/I30. Hiển thị H/P/D/I gốc, coverage, điểm nghẽn, hướng nhả khớp P→D→I. Phân loại hình thái theo điều kiện được thẩm định; không gọi mọi hình dạng là bệnh lý.
- Vitality là mở rộng riêng, dùng KPI kết quả kinh doanh đã xác thực; không suy ra từ tỷ lệ app hoặc approval. Không cần một điểm tổng nếu dữ liệu không đủ.

## 6. Nghiên cứu người dùng trực tiếp — thiết kế thực nghiệm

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

## 7. UAT và tiêu chí go/no-go

**Môi trường:** staging cô lập có tenant test, phiên bản ghim commit, dữ liệu tổng hợp, role demo quyền tối thiểu. Chỉ thực hiện action ghi trên staging đã được phép, không trên production. Đo thời gian thiết bị và mạng đại diện. Các case dưới đây chưa chạy trực tiếp trong phiên này; CI là bằng chứng bổ sung, không thay thế.

| Case | Luồng | Điều kiện đạt |
|---|---|---|
| U01 | Non-tea, 0 plugin | Login và làm việc core, không menu/dữ liệu chè, DTI/HPDI có trạng thái thiếu chứng cứ đúng |
| U02 | Đổi vai, cross-tenant, file và API | Chỉ quyền hợp lệ, dữ liệu tenant khác không lộ; phiên thu hồi mất quyền theo SLA |
| U03 | Xã viên nhật ký và mạng yếu | Không mất/nhân đôi bản ghi; trạng thái sync rõ; người dùng biết lỗi cần sửa |
| U04 | Thu mua, PHI, cân | Trường hợp hợp lệ ghi đúng; PHI không hợp lệ bị chặn backend và ghi sự kiện từ chối an toàn |
| U05 | Mẻ/lô/QR/tồn | Cân bằng khối lượng, chống dùng trùng, QR và ledger liên kết tới chứng cứ |
| U06 | Quyết toán xã viên | Số tiền đúng theo rule; chống chi trùng, quyền duyệt, lỗi thay đổi dữ liệu giữa lập/chốt |
| U07 | Hội thoại → giao việc → hoàn thành → feedback | Không bỏ sót handoff; đo response/resolution SLA và CSAT, có bằng chứng kết thúc |
| U08 | Manager Dashboard | 3 quyết định ưu tiên có số liệu đối soát và hành động; mục tiêu thử ≤60 giây |
| U09 | HPDI và Vitality | Fixture thiếu data, error, not applicable, DTI/Supp đầy đủ; tổng 100 khi đủ bằng chứng; không điểm giả |
| U10 | AI policy | Money/food safety phải HITL; stale/denied bị chặn; lỗi budget/guard được xử lý; thực thi và audit truy vết |
| U11 | Cài/gỡ/upgrade plugin và rollback | Core không gãy, dữ liệu bảo toàn, quyền và schema tương thích |
| U12 | Sao lưu/restore/offboarding | Phục hồi đo RTO/RPO thực tế; thu hồi quyền, chuyển công việc/tài liệu, audit đầy đủ |
| U13 | Workspace v4 desktop/mobile | Window/role/app search/accessibility; demo state không giả thao tác thành công; check 390×844 và 1440×900 |

**Go-live gate:** 0 lỗi P0 về tiền, dữ liệu, PHI, quyền/tenant, privacy, demo masquerading hoặc mất dữ liệu; UAT các luồng trọng yếu đạt; lãnh đạo và key users xác nhận; rollback và hỗ trợ rõ; baseline đối soát được. Mục tiêu thời gian/ROI chỉ chốt sau baseline.

## 8. Roadmap theo cổng nghiệm thu, không phải cam kết lịch

| Cổng | Phạm vi | Đầu ra / điều kiện |
|---|---|---|
| G0 — Baseline | Chốt Core/UI canonical, staging, access và evidence | CI cho commit phát hành, known issue register, fixture, UAT runbook |
| G1 — Discovery & Quick Win | 1 HTX chè; luồng thu mua→quyết toán, kiểm tra nhánh bán hàng/CSKH nếu pain lớn hơn | Phỏng vấn, process map, baseline, chọn 1 quick win có owner và dữ liệu |
| G2 — Trust & Assessment | HPDI DTI/Supp, missing/error, Vitality, metric registry nhỏ, security/privacy/DR | Test công thức, nguồn truy vết, cross-tenant, restore; không đưa chỉ số thiếu evidence vào quyết định |
| G3 — Operational Workspace | Vai trò, hàng đợi, liên kết công việc, P.A.R.A, playbook, cảnh báo | UAT trong luồng pilot, số lần nhập lại giảm, người dùng làm được không trợ giúp |
| G4 — Pilot & Value | Pilot có key users, CEO, ghi nhận giao dịch thật và ngoại lệ | 2 kỳ vận hành đủ mẫu hoặc theo mùa vụ; đo trước/sau, chi phí, quyết định go/no-go |
| G5 — Expand & AI | Lan sang bộ phận/HTX khác; agent ít rủi ro | Data/Policy gate, đo AI outcome/cost, mở rộng chỉ khi ROI và tải phù hợp |

Không yêu cầu hoàn thiện đủ HRM/ERP hoặc toàn bộ DX-Lab mới pilot; bảo mật và dữ liệu tối thiểu phải có trước pilot thật. Tùy kết quả discovery, có thể chọn bán hàng/CSKH làm mũi nhọn thay vì quyết toán.

## 9. Scorecard giá trị và đo lường

| Không gian | Chỉ số | Cách tính và nguồn |
|---|---|---|
| H | Time to proficiency; adoption; nhập lại | Thời gian nhân sự mới làm đúng task; người dùng mục tiêu thực hiện luồng trọng yếu / người có trách nhiệm; quan sát thao tác ngoài hệ thống |
| P | Lead time, first-pass yield, SLA, COPQ | Thời gian từ trigger đến nghiệm thu; hồ sơ đúng lần đầu / tổng hồ sơ; thời gian sửa và chi phí lỗi có đối soát |
| D | Coverage, freshness, decision lead time | Số hồ sơ có đủ bằng chứng / mẫu số đối soát; thời gian từ sự kiện tới số liệu và hành động; nguồn và lỗi |
| I | Execution success, safe autonomy, quality-adjusted time saved | Kết quả được nghiệm thu / lần thực thi; tự hành hợp lệ / tác vụ đủ điều kiện; thời gian giảm trừ công sức review/rework |
| Tổng | North Star, TCO và ROI | Hồ sơ đúng chuẩn không làm lại ngoài hệ thống / hồ sơ trọng yếu đủ mẫu; ROI=(giá trị quy đổi được - TCO)/TCO; tách thời gian giải phóng khỏi tiền mặt tiết kiệm |

Giữ baseline theo kỳ, quy mô, mùa vụ và mix giao dịch; phân tích nguyên nhân, không mặc nhiên quy mọi thay đổi cho OpenCoop. Mục tiêu định lượng do pilot xác nhận, không cam kết ảo.

## 10. Quyết định cần duyệt trước v1.0

- Chọn release source of truth cho Core và Workspace, branch strategy và người chịu trách nhiệm tích hợp.
- Xác nhận HTX pilot và key users; ưu tiên luồng tạo giá trị/khách hàng theo pain thật.
- Xác nhận phương pháp đo DTI và Supp với người phụ trách phương pháp luận; định nghĩa dữ liệu áp dụng, độ bao phủ, chính sách thiếu bằng chứng.
- Chọn môi trường staging, tài khoản kiểm thử giới hạn, quyền ghi test và cách reset dữ liệu; không gửi thông tin đăng nhập production hoặc dữ liệu khách hàng qua tài liệu công khai.
- Duyệt phạm vi go-live, ngân sách và baseline; chưa xây thêm app nếu chưa có pain evidence.

**Kết luận:** bản v0.1 chuyển 76 mục ghi nhận trước thành nhóm quyết định có bằng chứng và cổng nghiệm thu. Nó không phải 76 ticket phát triển, không phải xác nhận hoàn thành kiểm toán toàn bộ mã nguồn, cũng không phải chứng nhận pháp lý hoặc kết quả phỏng vấn/UAT. v1.0 chỉ chốt khi nguồn bằng chứng người dùng và runtime được bổ sung.
