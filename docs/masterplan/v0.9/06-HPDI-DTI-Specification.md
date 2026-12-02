# Đặc tả HPDI/DTI/Vitality — WP03, WP04

**Nguồn:** DX-OS in Action, TS. Tạ Tuấn Anh, §2.1–2.6, bản Markdown người dùng cung cấp (CC BY 4.0). QĐ 1567/QĐ-BKHCN ngày 30/06/2025: https://mst.gov.vn/van-ban-phap-luat/25121.htm. Bản tra cứu phụ lục: https://thuvienphapluat.vn/van-ban/Doanh-nghiep/Quyet-dinh-1567-QD-BKHCN-2025-Bo-tieu-chi-danh-gia-muc-do-chuyen-doi-so-doanh-nghiep-663482.aspx .

## 1. Phạm vi và phân định
- DTI đo công nghệ/năng lực trang bị; HPDI đo tỷ trọng quyền điều khiển; Vitality đo sức khỏe/kết quả vận hành (bổ sung riêng của OpenCoop). Không gộp 3 điểm, không gọi proxy nghiệp vụ là DTI chính thức. Tách module đánh giá Core khỏi chỉ số nghiệp vụ chè hiện có. Giữ lịch sử cũ dưới tên `legacy_tea_operational_proxy`, không backfill thành kết quả DTI.
- Hai mode: MINI (3 câu tự khai, kết quả sơ bộ) và FULL (catalog DTI + thực chứng + review 360). Khảo sát chéo lãnh đạo, quản lý cấp trung, thực thi; HTX ít người có thể kiêm vai nhưng ghi rõ người/role/scope và hạn chế mẫu. Không yêu cầu nhập PII không cần thiết.
- Cần xác minh bảng tiêu chí chính thức. Phụ lục I có câu hỏi chung/đặc thù ngành và phương pháp tính có phụ thuộc giải pháp, TOPSIS; phụ lục III chứa quan hệ phụ thuộc. Không suy ra trọng số, ma trận TOPSIS, mẫu số hoặc cách xử lý biên chỉ từ giáo trình. Với HTX, cần xác nhận profile ngành nông nghiệp phù hợp; doanh nghiệp lớn là rubric riêng. DTI quốc gia không mặc nhiên đồng nhất với DTI nội bộ của HTX. WP03-02 phải đối chiếu đầy đủ các phụ lục, nguồn phiên bản và golden case được người phụ trách phương pháp luận duyệt. Nếu chưa duyệt: cho phép Mini-DTI và tính HPDI từ các điểm DTI đã được kiểm chứng độc lập; không phát hành DTI chính thức hay tự tạo điểm đầy đủ.

## 2. Bản đồ trích xuất theo §2.4.1
| Trục | Câu/mục được tác giả tham chiếu | Supp thực chứng (giá trị nguồn) |
|---|---|---|
| P | 2.2 tự động hóa; 2.4 chính sách/phân quyền; 2.5 điểm chạm khách hàng; 2.6 thâm nhập; 7.2 công cụ ERP/OMS | 0,33: silo, xuất/nhập thủ công, không chặn lỗi; 0,66: API một phần, cảnh báo có thể bypass; 1,00: liên thông, chặn cứng |
| D | 2.1 cloud; 2.3 dashboard/phân tích; 7.2 điều hành real-time | 0,00: tổng hợp thủ công, độ trễ ngày; 0,50: độ trễ giờ, xuất và trực quan hóa ngoài; 1,00: real-time, sạch, dashboard tự động |
| I | 2.3 AI/ML; 7.2 dự báo/tiếp thị | 0,00: không AI; 0,33: trợ lý; 0,66: phân tích/khuyến nghị; 1,00: Agentic tự hành đã chứng minh |

Các mã tham chiếu phải được đối chiếu từng option và phụ lục chính thức trước khi thành catalog. Không đếm trùng cùng một option trong một trục; nếu option có ý nghĩa ở nhiều trục thì lưu mapping có lý do và được duyệt. Không đồng nhất IoT với D, approval với I, có tài khoản với H. P Supp không có mức 0 trong bảng §2.4.1; nếu không có công nghệ, cần rubric duyệt quy tắc DTI đạt 0 và trường hợp Supp không áp dụng; không tự thêm mức Supp P=0.

## 3. Thuật toán tính quyền điều khiển
Với P, D, I: `share = achieved / max * supp * 30` (đơn vị điểm phần trăm). `H = 100 - (P + D + I)`. Giá trị đạt trong [0,max], max > 0, Supp thuộc tập quy định. 0 thật phải có bằng chứng; không biến lỗi truy vấn thành 0. Khi thiếu một trục, mẫu số bằng 0, evidence expired, rubric chưa duyệt hoặc input không hợp lệ: không publish snapshot đầy đủ; vẫn có thể hiển thị trục đã xác minh và phần còn thiếu dưới trạng thái draft, không suy ra H từ các trục thiếu.

Đề xuất quy tắc precision: tính Decimal; lưu input + raw output + method version; P/D/I hiển thị làm tròn half-up 1 chữ số, H hiển thị phần dư từ 3 giá trị đã làm tròn để tổng luôn 100,0. Kiểm tra H ≥10, P/D/I ≤30; không clamp đầu vào sai để che lỗi. Giá trị chuẩn ví dụ P đạt 100%, Supp .33, D/I 0 ⇒ P=9,9%, H=90,1% (tác giả làm tròn 10/90). Max tất cả ⇒ H10/P30/D30/I30. Radar dùng bán kính riêng H100, P/D/I30; nhãn số thật, không vẽ score 0–100 giả. Dùng thứ tự trục thống nhất figure 05 (H trên, P trái, D phải, I dưới), không xếp radar khác trục khi so sánh lịch sử; nếu đổi layout cần label rõ.

### 5 mức tham chiếu §2.3.2
| Mức | H/P/D/I trung bình mục tiêu (%) |
|---|---|
| 1 Khởi động | 90 / 10 / 0 / 0 |
| 2 Xuất phát | 70 / 20 / 5 / 5 |
| 3 Tăng tốc | 50 / 30 / 15 / 5 |
| 4 Tối ưu | 30 / 30 / 30 / 10 |
| 5 Tinh anh | 10 / 30 / 30 / 30 |

Không biến các điểm trung bình thành ngưỡng phân loại bắt buộc cho full assessment. Bốn hình thái (§2.4.3): mũi giáo phân mảnh (H cao, silo); cánh diều lệch tâm (P cao, D/I yếu); ảo giác công nghệ (H cao, P thấp nhưng D/I được đầu tư); kim cương toàn vẹn (H10/P30/D30/I30). Hiển thị dưới dạng chẩn đoán gợi ý có lý do và bằng chứng; ngưỡng chẩn đoán cứng cần phê duyệt, có thể "chưa phân loại". H giảm không có nghĩa nhân sự kém hay bị thay thế; H là tỷ trọng phụ thuộc điều khiển thủ công.

## 4. Mini-DTI §2.6 (khác thuật toán FULL)
| Câu | 0 | 10 | 20 | 30 |
|---|---|---|---|---|
| P | Giấy/truyền miệng | Công cụ điện tử cơ bản | Phần mềm rời, cảnh báo bypass | End-to-end + chặn cứng |
| D | Vài ngày | Vài giờ | Vài phút, dữ liệu hôm qua | Vài giây/real-time |
| I | Không tự động | Tự động theo rule | AI hỗ trợ | Agentic tự hành |

H=100−P−D−I. Phân mức mini theo H: 80–100 mức 1; 60–79 mức 2; 40–59 mức 3; 20–39 mức 4; 10–19 mức 5. Chỉ nhận 0/10/20/30 và đủ 3 câu. Ví dụ 20/10/10 ⇒ H60 mức 2. Ghi rõ "Tự đánh giá nhanh — không phải DTI/HPDI thực chứng". Không nhập vào lịch sử FULL dưới cùng method.

## 5. Mô hình dữ liệu logic (đề xuất, tên vật lý do Tech Lead duyệt)
- `assessment_method`: id, version, mode, source_uri, content_hash, status(draft/approved/retired), effective_at, approved_by.
- `assessment_question` / `assessment_option` / `assessment_mapping`: method_id, external_criterion_id, profile/industry, option_score, dependency_ref, axis, applicability_rule, rationale. Quy tắc trọng số và TOPSIS lưu version; không hardcode trước phê duyệt.
- `assessment`: tenant_id, scope (tổ chức/luồng), profile, method_id, period_start/end, created_by, status(draft/collecting/review/approved/published/superseded), row_version.
- `assessment_response`: assessment_id, respondent_role, participant_ref, question_id, answer/score_candidate, observed_at, evidence_refs, status. Lưu từng nhóm nguồn, bất đồng và review, không lấy trung bình tùy tiện.
- `assessment_evidence`: tenant_id, source_type (system log/document/observation/interview), source_ref, observed_at, as_of, classification, verified_by, status(verified/missing/error/not_applicable/stale), reason; không nhúng tài liệu mật vào report.
- `axis_evidence`: assessment_id, axis, achieved, max, supp, supp_reason, evidence_refs, reviewed_by. `coverage` = số mục áp dụng đã xác minh / số mục áp dụng được duyệt, công khai cả numerator/denominator; missing không được coi N/A.
- `assessment_snapshot`: immutable assessment/version, input_hash, raw shares, rounded shares, coverage, method_id, evidence_ref list, computed_at, approver, supersedes, rationale. Correction tạo snapshot mới. Không ghi đè dữ liệu lịch sử.

## 6. API và UX contract (candidate, không khẳng định đã tồn tại)
`GET /api/assessments/methods?profile=...` → các method được phép và trạng thái; `POST /api/assessments` → draft; `PUT /api/assessments/{id}/responses` (rowVersion, idempotency key); `POST .../{id}/evidence`; `POST .../{id}/submit`; `POST .../{id}/review`; `POST .../{id}/publish`; `GET .../{id}/snapshot`; `GET /api/assessments/latest?scope=...`. Tên route chỉ đề xuất: reuse module hiện có nếu phù hợp. Tenant lấy từ authenticated context, không tin body; server tính và xác thực role, scope; creator không tự duyệt nếu policy yêu cầu maker–checker. 400 invalid input; 401 unauthenticated; 403 role; 404 foreign/missing theo convention repo; 409 row version/idempotency conflict; 422 method/evidence incomplete. Không gửi ảnh/tài liệu raw tới client nếu chưa authorize.

UI: card Core non-tea, lựa chọn Mini/Full, survey theo role, evidence review, missing/errors và tiến độ, kết quả/radar, nguyên nhân và next action; hiển thị source/as-of/version/scope; export theo quyền. Draft/estimated khác published. Cột HPDI cũ ghi legacy, không so sánh hai method như cùng series. UI không cho kéo slider thay kết quả thật; slider chỉ trong sandbox kèm nhãn mô phỏng.

## 7. Vitality
Trụ cột hiện có: tài chính, con người, vận hành, thị trường, quản trị/AI. Review trọng số/threshold theo profile; mặc định **không có điểm** khi mẫu số thiếu hoặc source unavailable; không mặc định compliance 100%, validRate 85%, không thưởng app count. Duy trì value raw (thu chi, nghĩa vụ, lead time, CSAT...) + definition + scope + data quality, không dùng net cashflow dương đơn lẻ để kết luận tài chính khỏe. Tiền khác doanh thu/lợi nhuận; adoption khác ACTIVE. Không bắt buộc composite score; nếu tính weighted average cần approved policy, coverage và ngưỡng công bố, không bỏ trụ thiếu rồi ghi "tổ chức khỏe". P0: bỏ hiểu nhầm / disable composite bằng feature flag sau review; P1: hiệu chỉnh công thức trên baseline pilot.

## 8. Test oracle và migration
Xem `reference/hpdi_reference.py` + `reference/hpdi_reference_results.txt` (oracle đề xuất, không phải code production); QA sheet HP01–HP10 và U09. Giữ module/chỉ số chè cũ để regression, tách tên legacy; không xóa bảng/record; migration additive, read compatibility, dry-run, rollback toggle; kiểm schema/backfill và tenant isolation. Chốt DTI catalog/precision/NA + model với Tech Lead và phương pháp luận trước production.

### Điểm phải xác minh thêm từ văn bản nguồn
Bản tra cứu Phụ lục I QĐ 1567 ghi số lượng câu nhóm 2 là 5 nhưng phần nội dung liệt kê các mã 2.1–2.6. Giáo trình ánh xạ cả 2.6. Không tự bỏ câu, tự sửa tổng hoặc tự tái đánh số; đối chiếu bản phụ lục chính thức (bao gồm bảng phụ thuộc ở Phụ lục III) và yêu cầu người phụ trách phương pháp luận quyết định catalog/version. Ghi nguyên văn mã nguồn và decision DEC-03. Kết quả quốc gia TOPSIS và tỷ lệ điểm trục DTI dùng trong HPDI là hai phép tính khác nhau; không nhân trực tiếp điểm TOPSIS tổng với Supp để tính mọi trục.
