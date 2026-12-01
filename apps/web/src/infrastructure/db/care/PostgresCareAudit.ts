// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareAudit } from '@/application/care/ConversationService'
import { prisma } from '@/infrastructure/db/prisma.client'

/** Writes the hash-chained `audit.events` row of a staff action on a conversation; `details` holds the actor and the session id only. */
export class PostgresCareAudit implements CareAudit {
  async record(action: string, actor: string, sessionId: string): Promise<void> {
    await prisma.$executeRaw`
      SELECT audit.record_event('web', ${action}, ${sessionId}, ${JSON.stringify({ actor, session_id: sessionId })}::jsonb)
    `
  }
}
