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
import { noZaloIntake, ZaloWebhookService } from './ZaloWebhookService'

export const zaloRepository = (): PrismaZaloRepository => new PrismaZaloRepository()
export const zaloNotifier = (): ZaloNotifier => new ZaloNotifier(zaloRepository())
export const zaloCredentials = (): ZaloCredentialService => new ZaloCredentialService(zaloRepository(), { encrypt: encryptToken, decrypt: decryptToken })

export const withdrawalEndedScan = (): WithdrawalEndedScan => new WithdrawalEndedScan(zaloNotifier(), new PrismaWithdrawalScanRepository())

export const zaloConsents = (): RecordZaloConsentUseCase => new RecordZaloConsentUseCase(zaloRepository())

export const zaloInboundRepository = (): PrismaZaloInboundRepository => new PrismaZaloInboundRepository()
export const zaloLinkService = (): ZaloLinkService => new ZaloLinkService(zaloInboundRepository())
/** The intake seam stays empty until Task 6b connects the plugin chat flow. */
export const zaloWebhookService = (): ZaloWebhookService => new ZaloWebhookService(zaloInboundRepository(), noZaloIntake)
