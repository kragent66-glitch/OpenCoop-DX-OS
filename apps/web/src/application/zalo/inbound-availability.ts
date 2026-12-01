// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ZALO_INBOUND_VERIFIED } from '@/domain/zalo/webhook-signature'
import type { ZaloCredentialService } from './ZaloCredentialService'

/** Inbound works only with the app id and signing key set AND the signature seam confirmed from the official documentation. */
export async function zaloInboundAvailable(credentials: Pick<ZaloCredentialService, 'webhookConfig'>): Promise<boolean> {
  return ZALO_INBOUND_VERIFIED && (await credentials.webhookConfig()) !== null
}
