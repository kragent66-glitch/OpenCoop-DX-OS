// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Prisma } from '@prisma/client'

/** The cooperative of an event: its code (null only for a system-wide event), or the id of its htx_profile. */
export type OutboxOwner = { htxCode: string | null } | { htxProfileId: string }

export interface OutboxRow {
  subject?: string | null
  /** Identifiers and classification fields only (no name, phone, address, note or amount of money); at most 4096 bytes. */
  payload?: Record<string, unknown>
}

export type OutboxEvent = OutboxOwner & OutboxRow & {
  /** `<pack or core>.<entity>.<verb>`, lower case, two to four segments; the SQL function refuses anything else. */
  topic: string
}

/**
 * Writes the events of one topic and one cooperative to core.outbox in ONE statement (one round trip whatever the number of
 * rows), inside the caller's transaction `tx`, so they exist exactly when the business change does. `tx` must be the
 * transaction client of the change: a plain client cannot be told apart, and with one the events would commit on their own.
 * With `htxProfileId` the code is read in the same statement, and a profile that does not exist writes nothing and throws.
 * Returns the ids, in the order of `rows`.
 */
export async function emitEvents(tx: Prisma.TransactionClient, batch: OutboxOwner & { topic: string; rows: OutboxRow[] }): Promise<number[]> {
  if (batch.rows.length === 0) return []
  const subjects = batch.rows.map((r) => r.subject ?? null)
  const payloads = batch.rows.map((r) => JSON.stringify(r.payload ?? {}))
  const found =
    'htxProfileId' in batch
      ? await tx.$queryRaw<{ id: bigint }[]>`
          SELECT core.emit_event(${batch.topic}, p.htx_code, s.subject, s.payload::jsonb) AS id
          FROM core.htx_profiles p CROSS JOIN unnest(${subjects}::text[], ${payloads}::text[]) AS s(subject, payload)
          WHERE p.id = ${batch.htxProfileId}`
      : await tx.$queryRaw<{ id: bigint }[]>`
          SELECT core.emit_event(${batch.topic}, ${batch.htxCode}, s.subject, s.payload::jsonb) AS id
          FROM unnest(${subjects}::text[], ${payloads}::text[]) AS s(subject, payload)`
  if (found.length !== batch.rows.length) throw new Error(`core.emit_event wrote ${found.length} of ${batch.rows.length} events for ${batch.topic}: no htx_profile with that id?`)
  return found.map((r) => Number(r.id))
}

/** One event: see emitEvents. Returns its id. */
export async function emitEvent(tx: Prisma.TransactionClient, event: OutboxEvent): Promise<number> {
  const { subject, payload, ...rest } = event
  return (await emitEvents(tx, { ...rest, rows: [{ subject, payload }] }))[0]
}
