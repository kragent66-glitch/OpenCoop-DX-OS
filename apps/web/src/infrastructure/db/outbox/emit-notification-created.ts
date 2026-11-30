// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Prisma } from '@prisma/client'
import { emitEvents, type OutboxOwner } from './emit-event'

export interface CreatedNotification {
  id: string
  type: string
}

/**
 * `core.notification.created` for rows just written in the caller's transaction `tx`: one event per row, all in one
 * statement. The cooperative is the one of the write's own context (the caller passes it), never guessed from the
 * recipients. The payload holds the notification id and its type, never the title or body.
 */
export async function emitNotificationsCreated(tx: Prisma.TransactionClient, owner: OutboxOwner, rows: CreatedNotification[]): Promise<void> {
  await emitEvents(tx, {
    topic: 'core.notification.created',
    ...owner,
    rows: rows.map((n) => ({ subject: n.id, payload: { notification_id: n.id, type: n.type } })),
  })
}
