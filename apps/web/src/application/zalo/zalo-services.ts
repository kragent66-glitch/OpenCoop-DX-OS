// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaZaloRepository } from '@/infrastructure/db/zalo/PrismaZaloRepository'
import { decryptToken, encryptToken } from '@/infrastructure/crypto/zalo-token-cipher'
import { ZaloCredentialService } from './ZaloCredentialService'
import { PrismaWithdrawalScanRepository } from '@/infrastructure/db/zalo/PrismaWithdrawalScanRepository'
import { ZaloNotifier } from './ZaloNotifier'
import { RecordZaloConsentUseCase } from './ZaloConsentUseCases'
import { WithdrawalEndedScan } from './WithdrawalEndedScan'
import { PrismaZaloInboundRepository } from '@/infrastructure/db/zalo/PrismaZaloInboundRepository'
import { ZaloLinkService } from './ZaloLinkService'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { PrismaZaloCsOutboxRepository } from '@/infrastructure/db/zalo/PrismaZaloCsOutboxRepository'
import { PrismaNotificationRepository } from '@/infrastructure/db/notification/prisma-notification-repository'
import { ZaloCsOutbox } from './ZaloCsOutbox'
import { ZaloWebhookService, type ZaloIntake } from './ZaloWebhookService'

export const zaloRepository = (): PrismaZaloRepository => new PrismaZaloRepository()
export const zaloNotifier = (): ZaloNotifier => new ZaloNotifier(zaloRepository())
export const zaloCredentials = (): ZaloCredentialService => new ZaloCredentialService(zaloRepository(), { encrypt: encryptToken, decrypt: decryptToken })

export const withdrawalEndedScan = (): WithdrawalEndedScan => new WithdrawalEndedScan(zaloNotifier(), new PrismaWithdrawalScanRepository())

export const zaloConsents = (): RecordZaloConsentUseCase => new RecordZaloConsentUseCase(zaloRepository())

export const zaloInboundRepository = (): PrismaZaloInboundRepository => new PrismaZaloInboundRepository()
export const zaloLinkService = (): ZaloLinkService => new ZaloLinkService(zaloInboundRepository(), undefined, new ChatSessionService(new PostgresChatSessionRepository()))
/** The care entry builds on the Telegram services, which use this file: loaded on first use as well. */
const lazyCare: NonNullable<ConstructorParameters<typeof ZaloWebhookService>[4]> = {
  start: async (...args) => (await import('@/application/care/care-services')).careEntry().start(...args),
  route: async (...args) => (await import('@/application/care/care-services')).careEntry().route(...args),
}
/** The chat engine pulls in the Telegram services, which use this file: it is loaded on first use. */
const lazyIntake: ZaloIntake = {
  onText: async (link, msgId, text) => (await import('./zalo-intake-services')).zaloIntake().onText(link, msgId, text),
}
export const zaloWebhookService = (): ZaloWebhookService => new ZaloWebhookService(zaloInboundRepository(), lazyIntake, undefined, {
    linkHelp: (zaloUserId, text) => zaloCsOutbox().enqueueLinkHelp(zaloUserId, text),
    linkDone: (htxCode, zaloUserId, text) => zaloCsOutbox().enqueue([{ htxCode, zaloUserId, kind: 'link_done', text }]),
    care: (htxCode, zaloUserId, text) => zaloCsOutbox().enqueue([{ htxCode, zaloUserId, kind: 'chat', text }]),
  }, lazyCare)

/** The replies of the Zalo chat; a result the window did not allow becomes an in-app notice. */
export const zaloCsOutbox = (): ZaloCsOutbox =>
  new ZaloCsOutbox({
    repo: new PrismaZaloCsOutboxRepository(),
    linkOf: async (zaloUserId) => {
      const link = await zaloInboundRepository().activeLinkByZaloUser(zaloUserId)
      return link ? { userId: link.userId, htxCode: link.htxCode } : null
    },
    inApp: (userId, htxCode, title, body) => new PrismaNotificationRepository().sendDirectNotification(userId, 'SYSTEM', title, body, undefined, { htxCode }),
  })
