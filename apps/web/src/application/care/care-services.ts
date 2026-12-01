// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { localDay } from '@/domain/shared/local-day'
import { PostgresCareRequestRepository } from '@/infrastructure/db/agent/PostgresCareRequestRepository'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PostgresCareReplyWriter } from '@/infrastructure/db/care/PostgresCareReplyWriter'
import { PrismaCareGroundingSource } from '@/infrastructure/db/care/PrismaCareGroundingSource'
import { CareEntry } from './CareEntry'
import { CareService } from './CareService'
import { ConversationService } from './ConversationService'
import { CareGroundingBuilder } from './grounding'

function origin(): string {
  const raw = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ''
  try {
    return new URL(raw).origin
  } catch {
    return ''
  }
}

export function careService(): CareService {
  return new CareService({
    requests: new PostgresCareRequestRepository(),
    sessions: new ChatSessionService(new PostgresChatSessionRepository()),
    grounding: new CareGroundingBuilder(new PrismaCareGroundingSource(), origin(), () => localDay(new Date())),
    replies: new PostgresCareReplyWriter(),
  })
}

/** Customer entry for Telegram and Zalo: deep link / `mua <HTX>` and the routing of later messages. */
export function careEntry(): CareEntry {
  return new CareEntry({
    profileOf: async (htxCode) => {
      const row = await prisma.htxProfile.findUnique({ where: { htx_code: htxCode }, select: { name: true, contact_phone: true } })
      return row ? { name: row.name, phone: row.contact_phone } : null
    },
    enabled: (htxCode) => new PostgresCareRequestRepository().isCareEnabled(htxCode),
    sessions: new ChatSessionService(new PostgresChatSessionRepository()),
    enqueueReply: enqueueCareReply,
    optOutCustomer: async (htxCode, channel, externalUserId) => {
      await new PostgresChatSessionRepository().optOutCustomer(htxCode, channel, externalUserId)
    },
  })
}

/**
 * Entry point for the customer-message path (the entry above calls it after the message is recorded): queues a grounded request for A13
 * when the cooperative has `customer_care` on. Returns the request id, or null; never throws.
 */
export function enqueueCareReply(htxCode: string, sessionId: string, text: string): Promise<string | null> {
  return careService().enqueueForCustomerMessage(htxCode, sessionId, text)
}

/** The conversations screen's service: list, detail, takeover, release, close and staff replies, with audit. */
export function conversationService(): ConversationService {
  const writer = new PostgresCareReplyWriter()
  return new ConversationService({
    sessions: new ChatSessionService(new PostgresChatSessionRepository()),
    staffReplies: writer,
    actions: writer,
  })
}
