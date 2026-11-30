// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Prisma } from '@prisma/client'

export interface OutboxEvent {
  /** `<pack or core>.<entity>.<verb>`, lower case, two to four segments; the SQL function refuses anything else. */
  topic: string
  /** The cooperative the event belongs to; null only for a system-wide event. */
  htxCode: string | null
  subject?: string | null
  /** Identifiers and classification fields only (no name, phone, address, note or amount of money); at most 4096 bytes. */
  payload?: Record<string, unknown>
}

/**
 * Writes an event to core.outbox inside the caller's transaction, so it exists exactly when the business change does.
 * `tx` must be the transaction client of the change: there is no clean way to detect a plain client, and with one the
 * event would commit on its own. Returns the event id.
 */
export async function emitEvent(tx: Prisma.TransactionClient, event: OutboxEvent): Promise<number> {
  const rows = await tx.$queryRaw<{ id: bigint }[]>`
    SELECT core.emit_event(${event.topic}, ${event.htxCode}, ${event.subject ?? null}, ${JSON.stringify(event.payload ?? {})}::jsonb) AS id`
  return Number(rows[0].id)
}
