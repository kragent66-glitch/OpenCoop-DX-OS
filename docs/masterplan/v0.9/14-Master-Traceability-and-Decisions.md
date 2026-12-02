# Traceability & governance

Workbook là nguồn quản lý: 76 PF → 25 WP → 83 tasks → 99 test cases; 41 nguyên lý audit, 82 trang nguồn. Mỗi PF có ít nhất một task và test. Giữ original priority, trạng thái evidence và decision; không xóa ID đã hoãn.

| Decision | Nội dung | Approver | Gate | Bằng chứng | Trạng thái |
| --- | --- | --- | --- | --- | --- |
| DEC-01 | Canonical repo / branch / release SHA | Tech Lead + PO | G0 | Diff, CI, ADR merge/rollback | Chưa duyệt |
| DEC-02 | Scope pilot và sponsor/key users | PO + BA | G1 | Interview/observation, baseline, Quick Win | Chưa duyệt |
| DEC-03 | DTI catalog, weights/TOPSIS, mapping & NA policy | Data Lead + phương pháp luận + PO | G2 | QĐ 1567 phụ lục I/III, source version, golden cases | Chưa duyệt |
| DEC-04 | HPDI precision / radar / publish & review policy | Data Lead + Tech Lead | G2 | §2.4/2.6, oracle, evidence coverage, 360 | Chưa duyệt |
| DEC-05 | Vitality KPI/weight/threshold theo profile | PO + Data Lead + Key User | G2 | Metric specs, outcome data, no fake score | Chưa duyệt |
| DEC-06 | Staging tenant & quyền ghi / reset | DevOps + QA + Security | G0 | Runbook, isolation, synthetic data, no external effects | Chưa duyệt |
| DEC-07 | Security/PII/classification/retention & legal review | Security + đại diện pháp lý | G2 | Threat model, rights, retention, access and negative tests | Chưa duyệt |
| DEC-08 | RTO/RPO/offboarding SLA và recovery | Risk Owner + DevOps | G2 | DR drill, business criticality, SLA; 2h/24h tham chiếu | Chưa duyệt |
| DEC-09 | API/schema/ownership/feature flag design | Tech Lead + Architect | G2/G3 | ADR, backward compatibility, migration and rollback | Chưa duyệt |
| DEC-10 | UX role & acceptance target | PO + UX + Key Users | G3 | Prototype task tests, time/errors, role info needs | Chưa duyệt |
| DEC-11 | ROI baseline và outcome target | PO + Finance + Key Users | G1/G4 | Đối soát mẫu số, kỳ, TCO, target sau baseline | Chưa duyệt |
| DEC-12 | AI autonomy / policy / budget / evaluation | AI Lead + Security + PO | G5 | Shadow outcome, policy, data, cost, signoff | Chưa duyệt |
| DEC-13 | Build / integrate / defer & expansion | PO + Architect | G5 | Pain, value, TCO, load, risk; go/no-go | Chưa duyệt |
| DEC-14 | Go-live pilot và support/rollback | PO + Tech Lead + QA + Key Users | G4 | 0 P0, UAT, DR, privacy, support, rollback | Chưa duyệt |

## Quy trình change control
Request ID → pain/evidence → PF/WP impacted → dependency/risk/data migration → option and trade-off → PO/Tech Lead approval → update workbook/tests/roadmap → PR+evidence. Mục mới phải có owner và tiêu chí nghiệm thu; không tự điều chỉnh phạm vi để hoàn thành số lượng ticket.
