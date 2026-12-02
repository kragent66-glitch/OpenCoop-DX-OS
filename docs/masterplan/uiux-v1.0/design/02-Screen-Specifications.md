# Screen specification — v1.0 design candidate

## Phạm vi và cách đọc

Đây là phụ lục thiết kế của Product Master Plan v0.9, không thay đổi phạm vi WP, PF, backlog, gate hay quyền nghiệp vụ. 13 UX nhóm giữ nguyên. 41 view có thể mở trong prototype; overlay/detail và trạng thái là phần của view, không phải 41 route production mới. `view ID` trùng ID trong HTML. Đường dẫn sau là điểm nối đã tìm thấy hoặc **candidate logic**, không phải chỉ dẫn tạo route mới. Bắt buộc rà HEAD và API contract trước khi code. Tất cả giá trị, nhân vật và lịch trong prototype là fixture DEMO; không phải dữ liệu của HTX thật.

## 1. Kiến trúc thông tin (IA)

- **Lớp hệ thống:** system bar (tổ chức, vai trò, không gian chung/tập trung, HPDI, tìm kiếm, thông báo, control, account); launcher/catalog; Dock; hệ thống cửa sổ, lock. Không thêm sidebar toàn hệ thống. Cổng đăng nhập, public QR, trang công khai giữ hiện hữu.
- **Màn hình đầu tiên:** Action Hub theo vai trò; ưu tiên ngoại lệ cần hành động, việc hôm nay, chỉ số theo trách nhiệm, nguồn bằng chứng. Giám đốc thấy Vitality và HPDI riêng. Xã viên dùng mobile gọn; không ép thao tác cửa sổ desktop.
- **Lõi trung tính:** Công việc, Notes, Calendar, PARA, yêu cầu, workflow, data, assessment, AI theo quyền và cấu hình. Không gắn thuật toán Core với ngành chè. Plugin có catalog riêng; chỉ hiện menu được phép, không bật app tự động.
- **Trong app:** tab nội bộ theo nghiệp vụ, có drill-down về cùng nguồn; không lặp lại một nhóm chức năng thành nhiều ứng dụng. OpenTea giữ menu/route ngành; prototype chỉ vẽ điểm chạm Quick Win, không thay tất cả page sản xuất/QR.
- **Mobile:** Home, công việc/sổ tiền, tri thức/nhật ký, launcher; role switch trong system bar/control. Trên desktop hệ thống cửa sổ hỗ trợ mở, đóng, thu nhỏ, phóng to, kéo và đổi kích thước; prototype dùng mẫu single-foreground mobile. Lựa chọn tenant 0-plugin chỉ để minh họa, không phải IAM thật.

## 2. Vai trò và thông tin tối thiểu

| Vai trò | Màn hình đầu tiên | Hành động trọng tâm | Giới hạn |
|---|---|---|---|
| Giám đốc | 3 ngoại lệ, chờ quyết định, tiền/hàng, HPDI, Vitality | Drill-down → giao/duyệt theo quyền | Không bỏ qua policy, không công bố score thiếu evidence |
| Kế toán | Phải trả/thu, chênh lệch, kỳ | Rà soát, lập kỳ, chuyển duyệt | Không tự chốt/ghi chi trả thay người có thẩm quyền |
| Cán bộ | PHI, nhật ký, lịch hái, báo bệnh | Kiểm tra, yêu cầu bằng chứng, xử lý | Không ghi phiếu khi chưa đủ điều kiện |
| Xã viên | Giá, tiền của tôi, lịch, nhật ký, trợ giúp | Ghi nhật ký và xem receipt | Chỉ hồ sơ được phép, offline không đồng nghĩa đã duyệt |
| Nhân viên | Task, inbox, lịch, tri thức | Capture, ưu tiên, cam kết, thực thi | Staff là persona mục tiêu; ánh xạ role hiện có phải được duyệt |
| Quản trị | Tenant, quyền, sự cố, readiness | Xem trace, policy, phạm vi, recovery | Không có quyền mặc định đọc toàn bộ hồ sơ tenant; admin view phải kiểm tra server |

## 3. Wireframe logic (trước high fidelity)

### Desktop 1440×900

```text
┌ SYSTEM BAR: tổ chức | workspace | HPDI | search | bell | role ──────────────┐
│                            Terrain / Fog                                   │
│ ┌ WINDOW: close/min/max | tên ứng dụng · DEMO ─────────────────────────┐   │
│ │ Navigation app (nếu có)                                                │   │
│ │ Eyebrow / h1 / scope & as-of                            Action chính    │   │
│ │ ┌ Việc cần can thiệp (top 3) ──────────┐ ┌ Chờ quyết định ────────────┐ │   │
│ │ │ impact · owner · due · nguồn → detail │ │ verdict · evidence · CTA │ │   │
│ │ └──────────────────────────────────────┘ └───────────────────────────┘ │   │
│ │ [KPI tiền/hàng] [KPI dẫn dắt] [KPI kết quả] [Việc sắp đến hạn]          │   │
│ │ [Nguồn / trend]    [HPDI · method]         [Vitality · outcome]        │   │
│ │ [Quick Win / review]                      [Apps được bật]              │   │
│ └────────────────────────────────────────────────────────────────────────┘   │
│                       Dock · launcher · đang chạy                           │
└─────────────────────────────────────────────────────────────────────────────┘
```

Giám đốc không bị buộc đọc score trước việc cần can thiệp. Các card chi tiết bên dưới cuộn trong cửa sổ; không có scroll toàn desktop. Với desktop nhỏ, card xuống hàng theo container, không bóp chữ đến mức không đọc được.

### Mobile 390×844 — xã viên

```text
[OpenCoop | Xã viên | tìm | điều khiển]
[Hôm nay của tôi · DEMO]
[Giá thu mua · cập nhật · đơn vị]
[Tiền dự kiến · chưa chốt · xem sổ]
[Lịch thu hái · điều kiện]
[Ghi nhật ký / chụp báo bệnh hỗ trợ]
[Offline / pending sync / receipt]
[Hôm nay | Sổ tiền | Nhật ký | Ứng dụng]
```

### Mẫu ứng dụng lõi

```text
[Window title] [App tabs]
[Scope + h1 + action]
[Filter / state / method version]
[Primary list/work queue]           [Context / next action]
[Detail/dialog: object, owner, source, policy, due, evidence, receipt]
```

### HPDI FULL

```text
[Scope / survey 360 / DTI / Supp / Review / Publish]
[Catalog version + status] [Evidence coverage: verified/missing/error/NA]
[P · achieved/max/Supp] [D · achieved/max/Supp] [I · achieved/max/Supp]
[Chưa đủ chứng cứ → Không suy H, không công bố]
[Reviewer / source / immutable snapshot] [Publish disabled until gate]
```

## 4. Đặc tả từng view (41)

Mỗi view dưới đây là thiết kế cấp giao diện. Trạng thái cấm/khuyết dữ liệu, quyền, các command thực tế phải do backend xác nhận. Xem `03-Design-System.md`, `04-User-Flows.md`, `05-Dev-Handoff.md` cho quy chuẩn chung.

| ID / view | Nguồn / quyết định | Thứ tự thông tin, thành phần | Hành động chính và điều kiện nghiệm thu | Liên kết WP / UAT |
|---|---|---|---|---|
| S01 `manager` | `/manager/dashboard`; IMPROVE | 3 ngoại lệ + quyết định → 4 KPI → trend, HPDI MINI, Vitality → journey/apps | Mỗi cảnh báo có source, owner, hạn; KPI có leading/lagging và drill-down. Mục tiêu thử nghiệm 3 việc ≤60s | UX02 · WP08,03,04,16,17 · U08/U09 |
| S02 `neutral` | CoreDashboard; IMPROVE | Setup mục tiêu, Mini, Quick Win, work/doc/org/store; no data | Tenant 0 plugin mở Core; không hiển thị chỉ số chè/IoT; không có điểm FULL giả | UX03 · WP01,03,08,14 · U01 |
| S03 `accountant` | `/accountant/dashboard`; IMPROVE | Phải thu/trả theo kỳ, giao dịch lệch, maker–checker | Drill đến phiếu/kỳ; quyền lập khác quyền chốt; không chi trùng | UX02 · WP08,13 · U06 |
| S04 `officer` | `/officer/dashboard`; IMPROVE | PHI, nhật ký, lịch, nhiệm vụ hiện trường | Cảnh báo → hồ sơ thực địa → bằng chứng; không bypass | UX02 · WP05,08,13 · U03/U04 |
| S05 `farmer` | `/farmer/dashboard`; IMPROVE | Giá, tiền dự kiến, lịch, nhật ký, trợ giúp | Font dễ đọc, sổ tiền chỉ cá nhân; no data/sync rõ | UX02 · WP08,13 · U03/U06/U13 |
| S06 `staff` | Persona / reuse task route; INTEGRATE | Việc hôm nay, inbox, lịch, tài liệu, ticket | Ưu tiên MoSCoW; người dùng hiểu tiêu chuẩn và hạn. Mapping role production cần duyệt | UX06 · WP05,06,08 · U07/U13 |
| S07 `admin` | `/platform`; IMPROVE | Readiness, incident, dữ liệu, recovery, tenant scope | Không gọi liveness là khỏe; trace có quyền; DR chưa đo thì chưa kết luận | UX01 · WP22,23,25 · U02/U12 |
| S08 `hpdi` | Candidate Core; ADD sau gate | MINI vs FULL, snapshot/method, trạng thái/next action | Không gộp Vitality/legacy; 0 plugin dùng được; FULL chưa đủ thì không suy H | UX04 · WP03 · U01/U09 |
| S09 `mini` | Candidate Core; ADD | 3 câu 0/10/20/30, số câu đã chọn, radar và H/P/D/I | Chưa đủ câu không kết quả; 20/10/10 → H60 mức 2; lưu riêng tự khai | UX04 · WP03 · U09 |
| S10 `full` | Candidate Core; ADD có gate | Scope, survey 360, DTI version, Supp, review, publish | Publish khóa nếu rubric, evidence, reviewer chưa duyệt; no full score giả | UX04 · WP03 · U09 |
| S11 `evidence` | Candidate Core; ADD | Evidence ID/type/scope/observed at/reviewer/coverage | Mẫu thiếu/stale/error/NA riêng; không lấy fixture làm chứng cứ | UX04 · WP03,17 · U09 |
| S12 `history` | Candidate Core; ADD | Snapshot method/version/scope/kỳ; Mini và legacy tách | Không so series khác phương pháp; published immutable, correction version mới | UX04 · WP03 · U09 |
| S13 `vitality` | `OrganizationVitalityReader` + UI domain; FIX | 5 pillar outcome raw, source/as-of; status không đủ | Không cộng điểm vì app count hoặc mặc định tốt; empty khác 0 | UX05 · WP04,16,17 · U09 |
| S14 `work` | Core `/manager/tasks`, `/officer/tasks`; INTEGRATE | Inbox, MoSCoW, owner, due, criteria, source, trạng thái | Task detail RACI; start/finish theo quyền và bằng chứng; chống trùng source | UX06 · WP05,06 · U07 |
| S15 `notes` | Workspace Quick Notes; INTEGRATE | Ghi chú nhãn, nội dung, trạng thái đã chuyển | Capture → chuyển việc có hạn/criteria; không tự tạo trùng | UX06 · WP06 · U07 |
| S16 `calendar` | Candidate integrate lịch; INTEGRATE | Tuần/time-block, task link và xung đột | Chọn slot, kiểm tra conflict; lịch production cần hợp đồng và TZ | UX06 · WP06 · U07 |
| S17 `knowledge` | `/manager/documents`, `/officer/documents`; IMPROVE | PARA zones, search, owner, version, classification | Tìm SOP đúng quyền; Projects/Areas/Resources/Archives có lifecycle | UX07 · WP07,22 · U02/U13 |
| S18 `doc` | Reuse document viewer/adapter; IMPROVE | Preview, effective version, metadata, quyền, lịch sử | Xuất chỉ theo quyền và policy; không đưa file raw vào AI khi chưa authorize | UX07 · WP07,22 · U02 |
| S19 `tickets` | `/manager/conversations`, `/officer/conversations`; INTEGRATE | Hàng đợi theo trạng thái, source, owner, SLA | Nhận xử lý, assign, dedup source, không đóng thiếu chứng cứ | UX08 · WP09,12 · U07 |
| S20 `ticket` | Reuse conversation detail; INTEGRATE | Nội dung, customer ref, trạng thái, SLA response/resolution, timeline, CSAT | Tạo task liên kết; đóng có proof; CSAT thiếu không thành 0 | UX08 · WP05,09,12 · U07 |
| S21 `workflow` | UI `/manager/ai/events`, `/manager/ai/workflows`; INTEGRATE | Run list, correlation ID, failure/queued, draft editor | Không publish editor draft vào runtime nếu contract chưa duyệt | UX09 · WP12 · U07/U10 |
| S22 `run` | Reuse event/run trace; IMPROVE | Event→claim→effect→receipt, attempt, error | Retry theo quyền, check receipt/idempotency, không duplicate effect | UX09 · WP12 · U07/U10 |
| S23 `metrics` | Reuse reports + candidate registry; IMPROVE | Definition, unit, scope, version, numerator/denominator, as-of, source | Drill-through đến source được phép; missing/error/stale/NA riêng | UX10 · WP16,17,18 · U08/U09 |
| S24 `quality` | Reuse dataops/lineage; IMPROVE | DQ issues, severity, rule, owner, quarantine | Sửa/review/recheck có evidence; không bỏ quarantine chỉ vì UI | UX10 · WP17 · U08/U09 |
| S25 `ai` | `/manager/ai`, `/officer/ai`, `/accountant/ai`, platform AI; IMPROVE | HITL, stale/blocked, probation, outcome, cost, emergency brake | Money/food safety không auto; stale/denied lock; reason và audit | UX11 · WP19,20,21 · U10 |
| S26 `agent` | Reuse agent settings/apps; IMPROVE | 5 RÕ agent, data scope, action, standard, boundary, owner, budget | Không mở autopilot từ UI mẫu; policy/permission approved | UX11 · WP19,21 · U10 |
| S27 `trace` | Reuse proposal/run/audit; IMPROVE | 9 bước, evidence refs, policy, approval, execution, receipt, outcome | Approval ≠ execution; thất bại/thiếu proof không tính thành giá trị | UX11 · WP19,21 · U10 |
| S28 `journey` | Candidate goal/work links; ADD có điều kiện | Nỗi đau, owner, baseline, quick win, review, kết quả, G0–G5 | Chưa có baseline không tính ROI; không auto bật app | UX12 · WP02,10,24,25 · U08/G4 |
| S29 `sandbox` | Demo seed + docs; IMPROVE | Bài tập, version playbook, tiến độ, reset | Tách tenant, synthetic data, no external effect; reset chỉ sandbox | UX13 · WP11,22 · U12/U13 |
| S30 `store` | `/manager/app-store`, manifest; KEEP/IMPROVE | App catalog, scope, version, enabled/disabled/defer | Không tự cài plugin; 0 plugin Core vẫn dùng được; gate tương thích | UX03 · WP01,14 · U01/U11 |
| S31 `org` | `/manager/members`, `/manager/profile`, platform; KEEP/IMPROVE | Profile, role/membership, tenant, responsibility, quyền | Authenticated context server; revoke/offboarding cần receipt; demo switch không cấp quyền | UX01 · WP01,05,22,23 · U02/U12 |
| S32 `reports` | `/manager/reports`, `/accountant/reports`; IMPROVE | Kỳ, nguồn, snapshot, kiểm toán, scorecard ROI | Chỉ xuất phạm vi được phép; before/after chưa có thì hiển thị chưa đo | UX10 · WP16,17,24 · U06/U08 |
| S33 `tea` | OpenTea catalog & existing routes; KEEP/INTEGRATE | Luồng canh tác→PHI→cân→chế biến→lô→bán→quyết toán | Chỉ tích hợp điểm chạm pilot; không thay bất biến nghiệp vụ khác | UX02 · WP13 · U03–U06 |
| S34 `weigh` | `/accountant/weighing`, `/manager/leaf-tickets`; IMPROVE | Lứa, PHI, khối lượng, giá, phẩm cấp, guard, receipt | Trường hợp bị chặn không tạo phiếu/bút toán; receipt server mới success; decimal đúng domain | UX02 · WP13 · U04 |
| S35 `settle` | `/accountant/settlements`, `/manager/settlements`; IMPROVE | Kỳ, số tiền, chênh lệch, nguồn, maker–checker | Chưa đối soát không chốt; kiểm tra version và chống chi trùng; prototype không chi tiền | UX02 · WP13 · U06 |
| S36 `journal` | `/farmer/journal/new`, `/officer/journal`, `/manager/journal-approve`; IMPROVE | 3 bước xã viên; cán bộ xem evidence và trạng thái | Offline/pending không phải server success/approved; không đánh giá PHI thay cán bộ | UX02 · WP13 · U03/U04 |
| S37 `money` | `/farmer/ledger`, settlement slip; IMPROVE | Tiền hàng, vật tư ứng, ròng dự kiến, phiếu cá nhân | Chưa chốt ≠ đã trả; giới hạn hồ sơ cá nhân | UX02 · WP13 · U06 |
| S38 `notify` | Các route `/[role]/notifications`; INTEGRATE | Nội dung có mức ưu tiên, đối tượng, thời điểm, read status | Đọc không đồng nghĩa giải quyết; scope theo quyền | UX01 · WP08,09 · U02/U13 |
| S39 `assistant` | Các route `/[role]/chat`; INTEGRATE | Hội thoại, citation/nguồn, thiếu bằng chứng, handoff | Không giả RAG trả lời thật; không phê duyệt tiền/PHI; source có quyền | UX11 · WP19,20 · U10 |
| S40 `states` | Pattern library, không phải app production | 9 trạng thái và mẫu component | Mỗi state có label, action phù hợp, status không chỉ màu | UX01–13 · WP01,17,22 · U13 |
| S41 `gallery` | Design review, không phải route production | Catalog view theo role/tenant | Designer/Dev mở màn hình để review; không phát hành catalog thiết kế như app | UX01–13 · WP01,08 · U13 |

## 5. Overlay / modal bắt buộc

| Overlay | Nội dung | Hành vi và guard |
|---|---|---|
| Launcher + Spotlight | Search theo app/role/tenant, keyboard Ctrl/⌘+K | Không search route bị cấm; Esc đóng và trả focus; route server kiểm tra lại |
| Control Center | Theme light/dark, palette Graphite/Emerald, Terrain/Fog, demo context | Chỉ tác động prefs; reset có confirm; không đổi policy thật |
| Profile / role switch | Membership/context role | Clear dữ liệu/cache cửa sổ khi đổi scope; không dùng selector làm quyền server |
| Lock | Trạng thái khóa giả lập | Production reuse auth/re-auth policy, demo mở khóa không mật khẩu |
| KPI / evidence detail | Definition, source, as-of, scope, owner, trạng thái, action | Không lộ record cross-tenant; no data khác error; link record theo quyền |
| Task detail | ID, RACI, due, criteria, source, evidence, transition | Không hoàn thành thiếu proof theo rule; version conflict và receipt |
| Ticket closure | Kết quả, proof, confirm | Không đóng nếu thiếu evidence; CSAT có thể chưa phản hồi |
| AI decision | Target, value, reason, evidence, verdict, approval, execution, outcome | Deny stale/unauthorized/paused; yêu cầu lý do; không ghi success trước receipt |
| Retry run | Correlation, attempt, receipt check, reason | Không thử lại khi thiếu điều kiện, không duplicate effect |
| Data quality issue | Rule, owner, record ref, reason, evidence/recheck | Không sửa dữ liệu bằng frontend; correction/version/audit |

## 6. Gate thiết kế

G0 chỉ xác lập baseline, kiểm kê và UAT script; không đưa prototype thành source production. G1 xác nhận pain, key users, quick win. G2 duyệt DTI/Supp, metric, security, API. G3 review/accept UX với từng vai trò trước PR. G4 nghiệm thu trên staging và đo pilot. G5 mở rộng khi vượt ngưỡng, không thiết kế lại các ngành dọc chưa có nhu cầu. `DEC-10` trong Master Plan vẫn chưa duyệt; `DEC-03/04/05/07/09/12` liên quan các view tương ứng.
