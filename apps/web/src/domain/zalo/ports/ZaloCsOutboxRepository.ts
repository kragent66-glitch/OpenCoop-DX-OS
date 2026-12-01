// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export type CsKind = 'chat' | 'result' | 'plugin_notify'
export type CsStatus = 'pending' | 'leased' | 'sent' | 'failed' | 'skipped'

export interface CsOutboxRow {
  id: string
  htxCode: string
  zaloUserId: string
  kind: CsKind
  text: string
  status: CsStatus
  attempts: number
}

/** Persistence of `platform.zalo_cs_outbox`. */
export interface ZaloCsOutboxRepository {
  insert(rows: { htxCode: string; zaloUserId: string; kind: CsKind; text: string }[]): Promise<void>
  /** Due pending rows and rows whose lease ended become leased and count one more attempt. */
  claimDue(limit: number, now: Date, leaseSeconds: number): Promise<CsOutboxRow[]>
  find(id: string): Promise<CsOutboxRow | null>
  markSent(id: string, zaloMsgId: string | null): Promise<void>
  markFailed(id: string, error: string): Promise<void>
  markRetry(id: string, error: string, nextAttemptAt: Date): Promise<void>
  markSkipped(id: string, reason: string): Promise<void>
}
