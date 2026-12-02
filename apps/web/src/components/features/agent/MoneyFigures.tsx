// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import styles from './ProposalInbox.module.css'

type Labels = Record<string, string>

/** The suggestion labels travel in the payload (`_labels`); they are display text, never decision input. */
export function labelsOf(payload: Record<string, unknown>): Labels {
  const raw = payload._labels
  return raw && typeof raw === 'object' ? (raw as Labels) : {}
}

/** Whole VND with "." thousands; text that is not a plain integer (already grouped, or missing) is shown as sent. */
function vnd(raw: string | undefined): string {
  if (!raw) return '—'
  const plain = raw.replace(/\./g, '')
  if (!/^-?\d+$/.test(plain)) return `${raw} đ`
  const n = Number(plain)
  return `${n.toLocaleString('de-DE')} đ`
}

function Row({ term, children, warn }: { term: string; children: React.ReactNode; warn?: boolean }) {
  return (
    <>
      <dt className={styles.figureTerm}>{term}</dt>
      <dd className={`${styles.figureValue} ${warn ? styles.figureWarn : ''}`}>{children}</dd>
    </>
  )
}

export const SETTLEMENT_KIND = 'app.coop-ledger.settlement.issue'
export const LOAN_KINDS = ['app.coop-finance.loan.remind', 'app.coop-finance.loan.hold']

/** The numbers the accountant approves, from the labels of the settlement suggestion. */
export function SettlementFigures({ payload }: { payload: Record<string, unknown> }) {
  const l = labelsOf(payload)
  const owes = (l.net_vnd ?? '').trim().startsWith('-')
  return (
    <dl className={styles.figures} role="group" aria-label="Số liệu quyết toán">
      <Row term="Vụ">{l.season_code ?? String(payload.season_code ?? '—')}</Row>
      <Row term="Tính đến ngày">{l.as_of ?? '—'}</Row>
      <Row term="Tiền bán">{vnd(l.sales_vnd)}</Row>
      <Row term="Nợ gốc">
        {vnd(l.principal_vnd)}
        {l.advances_vnd && <span className={styles.figureNote}> (trong đó tạm ứng {vnd(l.advances_vnd)})</span>}
      </Row>
      <Row term="Lãi">{vnd(l.interest_vnd)}</Row>
      <Row term="Phí dịch vụ">{vnd(l.service_fee_vnd)}</Row>
      <Row term="Thực lĩnh" warn={owes}>
        <strong>{vnd(l.net_vnd)}</strong>
        {owes && <span className={styles.figureNote}> Thành viên còn nợ</span>}
      </Row>
    </dl>
  )
}

/** The outstanding amount, the due date and why the AI raised it. */
export function LoanFigures({ payload, reasonVi }: { payload: Record<string, unknown>; reasonVi: string }) {
  const l = labelsOf(payload)
  return (
    <dl className={styles.figures} role="group" aria-label="Khoản vay">
      <Row term="Còn nợ">{vnd(l.outstanding_vnd)}</Row>
      <Row term="Hạn trả">{l.due_on ?? '—'}</Row>
      <Row term="Tín hiệu">{reasonVi}</Row>
    </dl>
  )
}
