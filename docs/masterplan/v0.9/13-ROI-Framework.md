# Value & ROI — WP24/WP25

Căn cứ §11.2 của TS. Tạ Tuấn Anh: Knowledge ROI (H), Operational ROI (P), Decision ROI (D), Multiplier Effect (I). Số minh họa trong sách không phải cam kết OpenCoop.

| Metric | Định nghĩa đề xuất | Nguồn | Owner |
|---|---|---|---|
| North Star | hồ sơ đúng chuẩn, đủ evidence, không rework ngoài hệ / tổng hồ sơ trọng yếu phát sinh đối soát | sổ/phiếu ngoài hệ + system logs | PO/BA |
| H onboarding | median thời gian từ onboarding đến hoàn thành task đúng, không hỗ trợ | observation/SOP/training log | BA/Key User |
| H adoption | người có trách nhiệm hoàn thành luồng / người được phân công trong kỳ | role roster, task receipts | PO |
| P lead time | median và p90 thời gian trigger→nghiệm thu, theo loại hồ sơ | timestamps, observation | BA |
| P first-pass yield | số hồ sơ hoàn tất không làm lại / tất cả hồ sơ đủ scope | task/ledger, rework log | QA/Data |
| P COPQ | chi phí lỗi xác nhận (rework, hao hụt, phạt hợp lệ), tránh đếm đôi | finance records | Kế toán |
| D coverage/freshness | số hồ sơ có evidence đúng / tổng hồ sơ áp dụng; độ trễ nguồn→metric | metric registry | Data |
| D decision lead time | thời gian từ sự kiện→phát hiện→quyết định→hành động | decision log, action receipt | Giám đốc |
| I execution success | lần thực thi đạt outcome / lần thực thi đủ scope; failed/stale tính riêng | agent run & domain outcome | AI Lead |
| I safe autonomy | tác vụ được tự hành hợp lệ / tác vụ đủ điều kiện policy | policy/audit | AI/Security |
| I cost per outcome | tổng chi phí model + infra + review/rework / outcome đạt chuẩn | billing, time logs | AI/Finance |

ROI tài chính = (lợi ích tài chính quy đổi có chứng cứ − TCO) / TCO; nếu TCO=0 hoặc thiếu: N/A. TCO gồm triển khai, hạ tầng, license/AI, tích hợp, đào tạo, vận hành, hỗ trợ, migration và bảo trì trong kỳ; tránh double count. Giờ giải phóng = thời gian trước − sau sau khi tính cả review/rework; không tự chuyển giờ sang tiền mặt tiết kiệm. Mọi định giá thời gian phải có giả định riêng. Báo cáo median/p90, volume, kỳ, mùa vụ, mix, outliers và biến nhiễu; không mặc định quan hệ nhân quả.

## Phiếu baseline/pilot
Tenant code ẩn danh, scope/role, kỳ, source refs, sample size, numerator/denominator, manual workaround, cost, quality, adverse events, owner, reviewer, measured_at. Trước và sau đo cùng phương pháp, source và scope; nếu thay định nghĩa phải version và ghi lý do. Thử 2 kỳ phù hợp hoặc chu kỳ mùa vụ do HTX chọn. Không khai ROI nếu thiếu mẫu hay đối soát.

## Go/no-go
Go: 0 P0 blocker, dữ liệu và UAT trọng yếu đạt, key users/sponsor đồng ý, baseline và kết quả có bằng chứng, TCO phù hợp; target định lượng chốt sau baseline. Iterate: giá trị chưa đủ, feedback UX/process còn điểm nghẽn; thu hẹp scope. Stop/defer: rủi ro tiền/dữ liệu/quyền/PHI hoặc chi phí vượt giá trị, không thể đối soát. Expansion ADR xem nhu cầu, tải p95/error/queue lag, TCO, khả năng support/rollback. Không dùng số plugin/agent/điểm HPDI để thay ROI.
