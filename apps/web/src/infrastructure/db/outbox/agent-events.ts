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

// An event is served once it is this old: ids come from a sequence and commits can land out of order, so a lower id may
// become visible after a higher one. Same window as the dispatcher (platform/outbox/store.go).
const SETTLE_SECONDS = 1

const consumerOf = (htxCode: string) => `agent:${htxCode}`

/** The events of `htxCode` after the cursor of consumer `agent:<htxCode>`, oldest first, at most `limit`. System-wide events (NULL htx_code) never match. */
export async function readAgentEvents(htxCode: string, limit: number): Promise<{ events: AgentEvent[]; cursor: number }> {
  const consumer = consumerOf(htxCode)
  const cursorRows = await prisma.$queryRaw<{ last_id: bigint }[]>`SELECT last_id FROM core.outbox_cursors WHERE consumer = ${consumer}`
  const cursor = cursorRows.length ? Number(cursorRows[0].last_id) : 0
  const rows = await prisma.$queryRaw<{ id: bigint; occurred_at: Date; topic: string; subject: string | null; payload: unknown }[]>`
    SELECT id, occurred_at, topic, subject, payload FROM core.outbox
    WHERE htx_code = ${htxCode} AND id > ${cursor} AND occurred_at < now() - make_interval(secs => ${SETTLE_SECONDS})
    ORDER BY id LIMIT ${limit}`
  return {
    cursor,
    events: rows.map((r) => ({ id: Number(r.id), occurred_at: r.occurred_at.toISOString(), topic: r.topic, subject: r.subject, payload: r.payload })),
  }
}

/**
 * Moves the cursor of `agent:<htxCode>` up to `lastId`; never backwards. An id above the newest event this cooperative can
 * read is refused (INVALID_LAST_ID): that would skip events the agent was never given. Returns the cursor after the call.
 */
export async function ackAgentEvents(htxCode: string, lastId: number): Promise<number> {
  const newest = await prisma.$queryRaw<{ id: bigint | null }[]>`
    SELECT max(id) AS id FROM core.outbox WHERE htx_code = ${htxCode} AND occurred_at < now() - make_interval(secs => ${SETTLE_SECONDS})`
  if (lastId > Number(newest[0]?.id ?? 0)) throw new ValidationError('INVALID_LAST_ID')
  const rows = await prisma.$queryRaw<{ last_id: bigint }[]>`
    INSERT INTO core.outbox_cursors (consumer, last_id) VALUES (${consumerOf(htxCode)}, ${lastId})
    ON CONFLICT (consumer) DO UPDATE SET last_id = GREATEST(core.outbox_cursors.last_id, EXCLUDED.last_id), updated_at = now()
    RETURNING last_id`
  return Number(rows[0].last_id)
}
