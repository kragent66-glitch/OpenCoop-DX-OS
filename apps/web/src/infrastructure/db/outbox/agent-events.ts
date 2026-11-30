// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ValidationError } from '@/domain/errors'
import { prisma } from '@/infrastructure/db/prisma.client'

/** What the agent of a cooperative may see of an event: never the cooperative column, never another cooperative's row. */
export interface AgentEvent {
  id: number
  occurred_at: string
  topic: string
  subject: string | null
  payload: unknown
}

const consumerOf = (htxCode: string) => `agent:${htxCode}`

// Ids come from a sequence and commits land out of id order, so a row is served only once every transaction below its txid has
// ended (txid < the oldest running transaction), in (txid, id) order, with the position kept as that pair. Same rule as the
// dispatcher (platform/outbox/store.go); no time window can give it, because occurred_at is the start of the transaction.

/**
 * The events of `htxCode` after the cursor of consumer `agent:<htxCode>`, in (txid, id) order, at most `limit`. System-wide
 * events (NULL htx_code) never match. `cursor` is the id of the last event acknowledged (0 before the first).
 */
export async function readAgentEvents(htxCode: string, limit: number): Promise<{ events: AgentEvent[]; cursor: number }> {
  const cursorRows = await prisma.$queryRaw<{ last_txid: string; last_id: bigint }[]>`
    SELECT last_txid::text AS last_txid, last_id FROM core.outbox_cursors WHERE consumer = ${consumerOf(htxCode)}`
  const lastTxid = cursorRows[0]?.last_txid ?? '0'
  const lastId = cursorRows[0] ? Number(cursorRows[0].last_id) : 0
  const rows = await prisma.$queryRaw<{ id: bigint; occurred_at: Date; topic: string; subject: string | null; payload: unknown }[]>`
    SELECT id, occurred_at, topic, subject, payload FROM core.outbox
    WHERE htx_code = ${htxCode} AND (txid, id) > (${lastTxid}::text::xid8, ${lastId}::bigint)
      AND txid < pg_snapshot_xmin(pg_current_snapshot())
    ORDER BY txid, id LIMIT ${limit}`
  return {
    cursor: lastId,
    events: rows.map((r) => ({ id: Number(r.id), occurred_at: r.occurred_at.toISOString(), topic: r.topic, subject: r.subject, payload: r.payload })),
  }
}

/**
 * Moves the cursor of `agent:<htxCode>` to the event `lastId`, which must be an event of this cooperative that it can read
 * (anything else is refused: INVALID_LAST_ID, so it cannot skip events it was never given nor touch another cooperative's).
 * The cursor never moves backwards. Returns the id the cursor is at after the call.
 */
export async function ackAgentEvents(htxCode: string, lastId: number): Promise<number> {
  const found = await prisma.$queryRaw<{ txid: string }[]>`
    SELECT txid::text AS txid FROM core.outbox
    WHERE id = ${lastId}::bigint AND htx_code = ${htxCode} AND txid < pg_snapshot_xmin(pg_current_snapshot())`
  if (found.length === 0) throw new ValidationError('INVALID_LAST_ID')
  const rows = await prisma.$queryRaw<{ last_id: bigint }[]>`
    INSERT INTO core.outbox_cursors (consumer, last_txid, last_id) VALUES (${consumerOf(htxCode)}, ${found[0].txid}::text::xid8, ${lastId}::bigint)
    ON CONFLICT (consumer) DO UPDATE SET
      last_txid = CASE WHEN (core.outbox_cursors.last_txid, core.outbox_cursors.last_id) >= (EXCLUDED.last_txid, EXCLUDED.last_id)
                       THEN core.outbox_cursors.last_txid ELSE EXCLUDED.last_txid END,
      last_id = CASE WHEN (core.outbox_cursors.last_txid, core.outbox_cursors.last_id) >= (EXCLUDED.last_txid, EXCLUDED.last_id)
                     THEN core.outbox_cursors.last_id ELSE EXCLUDED.last_id END,
      updated_at = now()
    RETURNING last_id`
  return Number(rows[0].last_id)
}
