// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Prisma } from '@prisma/client'

/** The cooperative of an event: its code, or (when the writer only holds the row id) the id of its htx_profile. */
export type OutboxOwner = { htxCode: string | null } | { htxProfileId: string }

export type OutboxEvent = OutboxOwner & {
  /** `<pack or core>.<entity>.<verb>`, lower case, two to four segments; the SQL function refuses anything else. */
  topic: string
  subject?: string | null
  /** Identifiers and classification fields only (no name, phone, address, note or amount of money); at most 4096 bytes. */
  payload?: Record<string, unknown>
}

/**
 * Writes an event to core.outbox inside the caller's transaction, so it exists exactly when the business change does.
 * `tx` must be the transaction client of the change: there is no clean way to detect a plain client, and with one the
 * event would commit on its own. `htxCode: null` is a system-wide event. Returns the event id.
 */
export async function emitEvent(tx: Prisma.TransactionClient, event: OutboxEvent): Promise<number> {
  const subject = event.subject ?? null
  const payload = JSON.stringify(event.payload ?? {})
  const rows =
    'htxProfileId' in event
      ? await tx.$queryRaw<{ id: bigint }[]>`
          SELECT core.emit_event(${event.topic}, (SELECT htx_code FROM core.htx_profiles WHERE id = ${event.htxProfileId}), ${subject}, ${payload}::jsonb) AS id`
      : await tx.$queryRaw<{ id: bigint }[]>`
          SELECT core.emit_event(${event.topic}, ${event.htxCode}, ${subject}, ${payload}::jsonb) AS id`
  return Number(rows[0]?.id)
}
