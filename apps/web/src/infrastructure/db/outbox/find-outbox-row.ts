// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { OutboxRow } from '@/application/apps/events/deliver-app-event'
import { prisma } from '@/infrastructure/db/prisma.client'

/** One `core.outbox` row by id. The id is a bigint: it travels as a decimal string and is never narrowed to a number. */
export async function findOutboxRow(id: string): Promise<OutboxRow | null> {
  const rows = await prisma.$queryRaw<(Omit<OutboxRow, 'id' | 'occurred_at'> & { id: string; occurred_at: Date })[]>`
    SELECT id::text AS id, occurred_at, htx_code, topic, subject, payload FROM core.outbox WHERE id = ${id}::bigint`
  const r = rows[0]
  return r ? { ...r, occurred_at: r.occurred_at.toISOString(), payload: r.payload ?? {} } : null
}
