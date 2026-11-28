// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
import type { HpdiMaturityView } from '@/domain/hpdi/hpdi-maturity'
import { HpdiMaturityUseCase } from '@/application/hpdi/HpdiMaturityUseCase'
import { PrismaHpdiSource } from '@/infrastructure/db/hpdi/PrismaHpdiSource'
import { logger } from '@/lib/logger'

/** The maturity card's data step; a failure comes back null so the six blocks still show. */
export async function loadHpdiMaturity(htxProfileId: string, htxCode: string, now: Date): Promise<HpdiMaturityView | null> {
  try {
    return await new HpdiMaturityUseCase(new PrismaHpdiSource()).read(htxProfileId, htxCode, now)
  } catch (error) {
    logger.error('HPDI maturity failed to load', { error })
    return null
  }
}
