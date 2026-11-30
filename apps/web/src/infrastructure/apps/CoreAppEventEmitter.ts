// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ValidationError } from '@/domain/errors'
import { prisma } from '@/infrastructure/db/prisma.client'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

export const APP_EVENTS_PER_HOUR = 300

export interface AppEvent {
  /** The full stored topic, `app.<id>.<topic>`: built by the route, never taken from the app as it is. */
  topic: string
  subject: string | null
  payload: Record<string, unknown>
}

export type AppEventResult = { limited: true } | { limited: false; id: number }

/**
 * A plugin's event goes into core.outbox for the cooperative of its context. The limit is counted on the outbox itself (the
 * events this app already stored for this cooperative in the last 60 minutes), in the transaction of the insert and under an
 * advisory lock keyed by both, so concurrent calls cannot both pass it.
 */
export class CoreAppEventEmitter {
  async emit(ctx: { appId: string; htxCode: string }, event: AppEvent): Promise<AppEventResult> {
    const prefix = `app.${ctx.appId}.`
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`app-events:${ctx.appId}:${ctx.htxCode}`}, 0))`
        const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM core.outbox
          WHERE htx_code = ${ctx.htxCode} AND starts_with(topic, ${prefix}) AND occurred_at > now() - interval '60 minutes'`
        if (n >= APP_EVENTS_PER_HOUR) return { limited: true as const }
        const id = await emitEvent(tx, { topic: event.topic, htxCode: ctx.htxCode, subject: event.subject, payload: event.payload })
        return { limited: false as const, id }
      })
    } catch (error) {
      // The SQL function is the authority on the size: the JSON text Postgres stores is a little longer than the request body.
      if (error instanceof Error && error.message.includes('event payload is larger than 4096 bytes')) throw new ValidationError("Invalid field 'payload'")
      throw error
    }
  }
}
