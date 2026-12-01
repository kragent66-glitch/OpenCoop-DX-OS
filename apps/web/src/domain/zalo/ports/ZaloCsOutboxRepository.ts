// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** `link_help` and `link_done` answer a sender who is not linked yet: they carry no cooperative. */
export type CsKind = 'chat' | 'result' | 'plugin_notify' | 'link_help' | 'link_done'
export type CsStatus = 'pending' | 'leased' | 'sent' | 'failed' | 'skipped'

export interface CsOutboxRow {
  id: string
  htxCode: string | null
  zaloUserId: string
  kind: CsKind
  text: string
  status: CsStatus
  attempts: number
}

/** Persistence of `platform.zalo_cs_outbox`. */
export interface ZaloCsOutboxRepository {
  insert(rows: { htxCode: string | null; zaloUserId: string; kind: CsKind; text: string }[]): Promise<void>
  /** Queues a `link_help` row unless this Zalo user already got one since `since`; false when it was skipped. */
  insertLinkHelp(zaloUserId: string, text: string, since: Date): Promise<boolean>
  /** Due pending rows and rows whose lease ended become leased and count one more attempt. */
  claimDue(limit: number, now: Date, leaseSeconds: number): Promise<CsOutboxRow[]>
  find(id: string): Promise<CsOutboxRow | null>
  markSent(id: string, zaloMsgId: string | null): Promise<void>
  markFailed(id: string, error: string): Promise<void>
  markRetry(id: string, error: string, nextAttemptAt: Date): Promise<void>
  markSkipped(id: string, reason: string): Promise<void>
}
