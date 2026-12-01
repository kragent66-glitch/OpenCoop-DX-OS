// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { telegramRepository } from '@/application/telegram/telegram-services'
import { zaloCsOutbox } from '@/application/zalo/zalo-services'
import { localDay } from '@/domain/shared/local-day'
import { PostgresCareRequestRepository } from '@/infrastructure/db/agent/PostgresCareRequestRepository'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { PrismaCareGroundingSource } from '@/infrastructure/db/care/PrismaCareGroundingSource'
import { CareService } from './CareService'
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
    telegram: ({ htxCode, chatId, text }) => telegramRepository().enqueue([{ htxCode, chatId, op: 'send', text, purpose: 'reply' }]),
    zalo: ({ htxCode, zaloUserId, text }) => zaloCsOutbox().enqueue([{ htxCode, zaloUserId, kind: 'chat', text }]),
  })
}

/**
 * Entry point for the customer-message path (Task 2 calls it after the message is recorded): queues a grounded request for A13
 * when the cooperative has `customer_care` on. Returns the request id, or null; never throws.
 */
export function enqueueCareReply(htxCode: string, sessionId: string, text: string): Promise<string | null> {
  return careService().enqueueForCustomerMessage(htxCode, sessionId, text)
}
