// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import type { CsKind, CsOutboxRow, CsStatus, ZaloCsOutboxRepository } from '@/domain/zalo/ports/ZaloCsOutboxRepository'

type DbRow = { id: string; htx_code: string | null; zalo_user_id: string; kind: CsKind; text: string; status: CsStatus; attempts: number }
const map = (r: DbRow): CsOutboxRow => ({ id: r.id, htxCode: r.htx_code, zaloUserId: r.zalo_user_id, kind: r.kind, text: r.text, status: r.status, attempts: r.attempts })

/** Persistence adapter for `platform.zalo_cs_outbox` (not audited, like the template outbox). */
export class PrismaZaloCsOutboxRepository implements ZaloCsOutboxRepository {
  async insertLinkHelp(zaloUserId: string, text: string, since: Date): Promise<boolean> {
    const inserted = await prisma.$executeRaw`
      INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text)
      SELECT NULL, ${zaloUserId}, 'link_help', ${text}
      WHERE NOT EXISTS (SELECT 1 FROM platform.zalo_cs_outbox WHERE zalo_user_id = ${zaloUserId} AND kind = 'link_help' AND created_at >= ${since})`
    return inserted > 0
  }

  async insert(rows: { htxCode: string | null; zaloUserId: string; kind: CsKind; text: string }[]): Promise<void> {
    for (const r of rows) {
      await prisma.$executeRaw`INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text) VALUES (${r.htxCode}, ${r.zaloUserId}, ${r.kind}, ${r.text})`
    }
  }

  async claimDue(limit: number, now: Date, leaseSeconds: number): Promise<CsOutboxRow[]> {
    const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000)
    const rows = await prisma.$queryRaw<DbRow[]>`
      UPDATE platform.zalo_cs_outbox
      SET status = 'leased', lease_until = ${leaseUntil}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM platform.zalo_cs_outbox
        WHERE (status = 'pending' AND next_attempt_at <= ${now}) OR (status = 'leased' AND lease_until <= ${now})
        ORDER BY next_attempt_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id::text AS id, htx_code, zalo_user_id, kind, text, status, attempts`
    return rows.map(map)
  }

  async find(id: string): Promise<CsOutboxRow | null> {
    const rows = await prisma.$queryRaw<DbRow[]>`
      SELECT id::text AS id, htx_code, zalo_user_id, kind, text, status, attempts FROM platform.zalo_cs_outbox WHERE id = ${id}::uuid`
    return rows[0] ? map(rows[0]) : null
  }

  async markSent(id: string, zaloMsgId: string | null): Promise<void> {
    await prisma.$executeRaw`UPDATE platform.zalo_cs_outbox SET status = 'sent', sent_at = now(), lease_until = NULL, last_error = NULL, zalo_msg_id = ${zaloMsgId} WHERE id = ${id}::uuid`
  }

  async markFailed(id: string, error: string): Promise<void> {
    await prisma.$executeRaw`UPDATE platform.zalo_cs_outbox SET status = 'failed', lease_until = NULL, last_error = ${error} WHERE id = ${id}::uuid`
  }

  async markRetry(id: string, error: string, nextAttemptAt: Date): Promise<void> {
    await prisma.$executeRaw`UPDATE platform.zalo_cs_outbox SET status = 'pending', lease_until = NULL, last_error = ${error}, next_attempt_at = ${nextAttemptAt} WHERE id = ${id}::uuid`
  }

  async markSkipped(id: string, reason: string): Promise<void> {
    await prisma.$executeRaw`UPDATE platform.zalo_cs_outbox SET status = 'skipped', lease_until = NULL, last_error = ${reason} WHERE id = ${id}::uuid`
  }
}
