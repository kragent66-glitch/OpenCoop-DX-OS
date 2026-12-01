// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CsKind, ZaloCsOutboxRepository } from '@/domain/zalo/ports/ZaloCsOutboxRepository'

export const CS_MAX_ATTEMPTS = 6
export const CS_TEXT_MAX = 2000
/** An unlinked sender gets the link instructions at most once in this time, so they cannot fill the outbox. */
export const LINK_HELP_WINDOW_MS = 10 * 60 * 1000
const MAX_BACKOFF_SECONDS = 15 * 60
const OUT_OF_WINDOW_TITLE = 'Đề xuất của bạn đã có kết quả'

export type CsResult =
  | { ok: true; zalo_msg_id?: string | null }
  | { ok: false; error: string; retry_after_seconds?: number; permanent?: boolean; out_of_window?: boolean }

export interface CsOutboxDeps {
  repo: ZaloCsOutboxRepository
  /** The active link of a Zalo user, to find who gets the in-app notice of a result that could not be sent. */
  linkOf(zaloUserId: string): Promise<{ userId: string; htxCode: string } | null>
  inApp(userId: string, htxCode: string, title: string, body: string): Promise<void>
  now?: () => Date
}

/** The replies of the Zalo chat: queued by the web, sent by the relay inside Zalo's window. No quiet hours, at most 6 attempts. */
export class ZaloCsOutbox {
  constructor(private readonly deps: CsOutboxDeps) {}

  /** The instructions for an unlinked sender (no cooperative). False when one was already queued in the window. */
  async enqueueLinkHelp(zaloUserId: string, text: string): Promise<boolean> {
    const now = (this.deps.now ?? (() => new Date()))()
    return this.deps.repo.insertLinkHelp(zaloUserId, text.slice(0, CS_TEXT_MAX), new Date(now.getTime() - LINK_HELP_WINDOW_MS))
  }

  async enqueue(rows: { htxCode: string | null; zaloUserId: string; kind: CsKind; text: string }[]): Promise<void> {
    const usable = rows.filter((r) => r.text.trim()).map((r) => ({ ...r, text: r.text.slice(0, CS_TEXT_MAX) }))
    if (usable.length) await this.deps.repo.insert(usable)
  }

  async lease(limit: number, leaseSeconds = 60): Promise<{ items: { id: string; zalo_user_id: string; text: string }[] }> {
    const rows = await this.deps.repo.claimDue(limit, (this.deps.now ?? (() => new Date()))(), leaseSeconds)
    const items: { id: string; zalo_user_id: string; text: string }[] = []
    for (const row of rows) {
      if (row.attempts > CS_MAX_ATTEMPTS) await this.deps.repo.markFailed(row.id, 'MAX_ATTEMPTS')
      else items.push({ id: row.id, zalo_user_id: row.zaloUserId, text: row.text })
    }
    return { items }
  }

  /** Null when the row does not exist; a row no longer leased keeps its status. */
  async recordResult(id: string, result: CsResult): Promise<'sent' | 'pending' | 'failed' | 'skipped' | null> {
    const row = await this.deps.repo.find(id)
    if (!row) return null
    if (row.status !== 'leased') return row.status as 'sent' | 'pending' | 'failed' | 'skipped'
    if (result.ok) {
      await this.deps.repo.markSent(id, result.zalo_msg_id == null ? null : String(result.zalo_msg_id))
      return 'sent'
    }
    if (result.out_of_window) {
      await this.deps.repo.markSkipped(id, 'OUT_OF_WINDOW')
      // A result the member is waiting for is not lost: the app tells them instead.
      if (row.kind === 'result') {
        const link = await this.deps.linkOf(row.zaloUserId)
        if (link && row.htxCode !== null && link.htxCode === row.htxCode) await this.deps.inApp(link.userId, link.htxCode, OUT_OF_WINDOW_TITLE, row.text)
      }
      return 'skipped'
    }
    if (result.permanent || row.attempts >= CS_MAX_ATTEMPTS) {
      await this.deps.repo.markFailed(id, result.error.slice(0, 1000))
      return 'failed'
    }
    const backoff = result.retry_after_seconds ?? Math.min(5 * 2 ** Math.max(row.attempts - 1, 0), MAX_BACKOFF_SECONDS)
    const now = (this.deps.now ?? (() => new Date()))()
    await this.deps.repo.markRetry(id, result.error.slice(0, 1000), new Date(now.getTime() + backoff * 1000))
    return 'pending'
  }
}
