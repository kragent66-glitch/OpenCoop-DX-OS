// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type {
  AppAuditContext, AppAuditEventList, AppAuditInput, AppAuditReceipt, AppAuditRepository,
} from '@/domain/apps/ports/AppAuditRepository'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaLotVerificationRepository } from '@/infrastructure/db/repositories/prisma-lot-verification-repository'

const VERDICT_TTL_MS = 30_000

/** Writes through audit.record_event so the event joins the SHA-256 chain; htx_code is the context's, never the app's. */
export class PrismaAppAuditRepository implements AppAuditRepository {
  // The chain check of the public lot page (audit.verify_chain); there is one verifier. It walks the whole table, so its
  // verdict (the first broken event, or none) is kept for VERDICT_TTL_MS; the chain is global, so nothing keys it.
  private verdict: { at: number; firstBad: string | null } | null = null

  constructor(
    private readonly chain: Pick<PrismaLotVerificationRepository, 'firstBrokenEventId'> = new PrismaLotVerificationRepository(),
    private readonly now: () => number = Date.now,
  ) {}

  private async chainIntactThrough(eventId: string): Promise<boolean> {
    if (!this.verdict || this.now() - this.verdict.at >= VERDICT_TTL_MS) {
      this.verdict = { at: this.now(), firstBad: await this.chain.firstBrokenEventId() }
    }
    const { firstBad } = this.verdict
    return firstBad === null || BigInt(firstBad) > BigInt(eventId)
  }

  async record(ctx: AppAuditContext, { op, subject, details }: AppAuditInput): Promise<AppAuditReceipt> {
    const source = `app:${ctx.appId}`
    const newData = JSON.stringify({ htx_code: ctx.htxCode, details })
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${ctx.actor}, true)`
      const [event] = await tx.$queryRaw<{ id: string }[]>`
        SELECT audit.record_event(${source}, ${op}, ${subject}, ${newData}::jsonb)::text AS id`
      const [stored] = await tx.$queryRaw<{ hash: string; occurred_at: Date }[]>`
        SELECT encode(hash, 'hex') AS hash, occurred_at FROM audit.events WHERE id = ${event.id}::bigint`
      return { eventId: event.id, eventHash: stored.hash, recordedAt: stored.occurred_at }
    })
  }

  async list(ctx: Pick<AppAuditContext, 'appId' | 'htxCode'>, subject: string, limit: number): Promise<AppAuditEventList> {
    const source = `app:${ctx.appId}`
    const rows = await prisma.$queryRaw<{
      id: string; op: string; row_id: string; details: Record<string, unknown> | null; actor: string
      occurred_at: Date; hash: string; prev_hash: string
    }[]>`
      SELECT e.id::text AS id, e.op, e.row_id, e.new_data->'details' AS details, e.actor, e.occurred_at,
             encode(e.hash, 'hex') AS hash, encode(e.prev_hash, 'hex') AS prev_hash
      FROM audit.events e
      WHERE e.source = ${source} AND e.table_name IS NULL AND e.row_id = ${subject} AND e.new_data->>'htx_code' = ${ctx.htxCode}
      ORDER BY e.id DESC -- the number: a bare "id" would sort the text alias
      LIMIT ${limit}`
    const events = rows.map((r) => ({
      eventId: r.id, op: r.op, subject: r.row_id, details: r.details ?? {}, actor: r.actor,
      recordedAt: r.occurred_at, eventHash: r.hash, prevHash: r.prev_hash,
    }))
    return { events, chainIntact: events.length === 0 || await this.chainIntactThrough(events[0].eventId) }
  }
}
