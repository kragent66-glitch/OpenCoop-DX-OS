// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Prisma } from '@prisma/client'
import { emitEvent } from './emit-event'

export interface CreatedNotification {
  id: string
  type: string
  recipient_id: string | null
  htx_profile_id: string | null
}

/**
 * `core.notification.created` for a row just written in the caller's transaction `tx`. The cooperative is the one the row
 * names (a broadcast); a direct notification has none, so it is the only cooperative its recipient belongs to. A recipient in
 * several cooperatives (or in none) gives a system-wide event: no cooperative's reader sees it. The payload holds the
 * notification id and its type, never the title or body.
 */
export async function emitNotificationCreated(tx: Prisma.TransactionClient, n: CreatedNotification): Promise<void> {
  let htxProfileId = n.htx_profile_id
  if (!htxProfileId && n.recipient_id) {
    const memberships = await tx.htxMembership.findMany({ where: { keycloak_user_id: n.recipient_id }, select: { htx_profile_id: true }, take: 2 })
    if (memberships.length === 1) htxProfileId = memberships[0].htx_profile_id
  }
  const owner = htxProfileId ? { htxProfileId } : { htxCode: null }
  await emitEvent(tx, { topic: 'core.notification.created', ...owner, subject: n.id, payload: { notification_id: n.id, type: n.type } })
}
