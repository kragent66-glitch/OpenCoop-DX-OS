// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import styles from "./ProposalInbox.module.css";

type Labels = Record<string, string>;

/** The suggestion labels travel in the payload (`_labels`); they are display text, never decision input. */
export function labelsOf(payload: Record<string, unknown>): Labels {
  const raw = payload._labels;
  return raw && typeof raw === "object" ? (raw as Labels) : {};
}

/** Whole VND with "." thousands; text that is not a plain integer (already grouped, or missing) is shown as sent. */
function vnd(raw: string | undefined): string {
  if (!raw) return "—";
  const plain = raw.replace(/\./g, "");
  if (!/^-?\d+$/.test(plain)) return `${raw} đ`;
  const n = Number(plain);
  return `${n.toLocaleString("de-DE")} đ`;
}

/** The settlement net after the accountant edits the fee: sales − principal − interest − fee, from the proposal's labels. Null when a figure is missing. */
export function netAfterFee(labels: Record<string, string> | undefined, fee: string): string | null {
  const num = (raw: string | undefined) => {
    const plain = (raw ?? "").replace(/\./g, "").trim();
    return /^-?\d+$/.test(plain) ? Number(plain) : null;
  };
  const sales = num(labels?.sales_vnd);
  const principal = num(labels?.principal_vnd);
  const interest = num(labels?.interest_vnd);
  const f = num(fee);
  if (sales === null || principal === null || interest === null || f === null) return null;
  return vnd(String(sales - principal - interest - f));
}

function Row({
  term,
  children,
  warn,
}: {
  term: string;
  children: React.ReactNode;
  warn?: boolean;
}) {
  return (
    <>
      <dt className={styles.figureTerm}>{term}</dt>
      <dd className={`${styles.figureValue} ${warn ? styles.figureWarn : ""}`}>
        {children}
      </dd>
    </>
  );
}

export const SETTLEMENT_KIND = "app.coop-ledger.settlement.issue";
export const LOAN_KINDS = [
  "app.coop-finance.loan.remind",
  "app.coop-finance.loan.hold",
];

/** The numbers the accountant approves, from the labels of the settlement suggestion. */
export function SettlementFigures({
  payload,
}: {
  payload: Record<string, unknown>;
}) {
  const l = labelsOf(payload);
  const owes = (l.net_vnd ?? "").trim().startsWith("-");
  return (
    <dl className={styles.figures} role="group" aria-label="Số liệu quyết toán">
      <Row term="Vụ">{l.season_code ?? String(payload.season_code ?? "—")}</Row>
      <Row term="Tiền bán">{vnd(l.sales_vnd)}</Row>
      <Row term="Nợ gốc">
        {vnd(l.principal_vnd)}
        {l.advances_vnd && (
          <span className={styles.figureNote}>
            {" "}
            (trong đó tạm ứng {vnd(l.advances_vnd)})
          </span>
        )}
      </Row>
      <Row term="Lãi">{vnd(l.interest_vnd)}</Row>
      <Row term="Phí dịch vụ">{vnd(l.service_fee_vnd)}</Row>
      <Row term="Thực lĩnh" warn={owes}>
        <strong>{vnd(l.net_vnd)}</strong>
        {owes && <span className={styles.figureNote}> Thành viên còn nợ</span>}
      </Row>
    </dl>
  );
}

/** The date the settlement figures were read at. */
export function AsOfLine({ payload }: { payload: Record<string, unknown> }) {
  const asOf = labelsOf(payload).as_of;
  return asOf ? (
    <p className={styles.figureNote}>Số liệu tính đến {asOf}</p>
  ) : null;
}

function refRow(line: string): { kind: string; id: string } | null {
  const [prefix, id, state] = line.split(":");
  if (prefix === "ticket" && id)
    return { kind: state === "voided" ? "Huỷ phiếu cân" : "Phiếu cân", id };
  if (prefix === "lighting" && id) return { kind: "Tạm ứng điện", id };
  if (prefix === "delivery" && id) return { kind: "Giải ngân vật tư", id };
  if (prefix === "repayment" && id) return { kind: "Trả nợ", id };
  return { kind: "Bút toán", id: line };
}

/** The source refs of the postings behind a settlement, one row each; the trailing "… và N chứng từ khác" stays text. */
export function EvidenceRefs({
  refs,
  className,
}: {
  refs: string;
  className: string;
}) {
  const lines = refs
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return (
    <ul className={className} aria-label="Bút toán và chứng từ" tabIndex={0}>
      {lines.map((line, i) => {
        const row = line.startsWith("…") ? null : refRow(line);
        return (
          <li key={i} className={styles.evidenceItem}>
            {row ? (
              <>
                <strong>{row.kind}</strong> {row.id}
              </>
            ) : (
              line
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The outstanding amount, the due date and why the AI raised it. */
export function LoanFigures({
  payload,
  reasonVi,
}: {
  payload: Record<string, unknown>;
  reasonVi: string;
}) {
  const l = labelsOf(payload);
  return (
    <dl className={styles.figures} role="group" aria-label="Khoản vay">
      <Row term="Còn nợ">{vnd(l.outstanding_vnd)}</Row>
      <Row term="Hạn trả">{l.due_on ?? "—"}</Row>
      <Row term="Tín hiệu">{reasonVi}</Row>
    </dl>
  );
}
