// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AppAuditContext, AppAuditInput, AppAuditReceipt, AppAuditRepository } from '@/domain/apps/ports/AppAuditRepository'
import { prisma } from '@/infrastructure/db/prisma.client'

/** Writes through audit.record_event so the event joins the SHA-256 chain; htx_code is the context's, never the app's. */
export class PrismaAppAuditRepository implements AppAuditRepository {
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
}
