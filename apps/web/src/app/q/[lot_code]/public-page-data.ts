// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { unstable_cache } from 'next/cache'
import { GetLotTraceDataUseCase } from '@/application/useCases/get-lot-trace-data-usecase'
import { LotAiVerification } from '@/application/lot/lot-ai-verification'
import type { LotTraceData } from '@/domain/entities/lot-trace-data'
import { NotFoundError } from '@/domain/errors'
import { localDay } from '@/domain/shared/local-day'
import { logger } from '@/lib/logger'
import { PrismaLotTraceRepository } from '@/infrastructure/db/repositories/prisma-lot-trace-repository'
import { PrismaLotVerificationRepository } from '@/infrastructure/db/repositories/prisma-lot-verification-repository'
import { publicView } from '@/domain/lot/public-view'
import { careEntryLink } from '@/application/care/entry-link'
import { prisma } from '@/infrastructure/db/prisma.client'
import { loadBatchRoasting } from '@/infrastructure/db/processing/batch-roasting'
import type { RoastingCurveSummary } from '@/domain/processing/roasting-curve'

export interface PublicPageData {
  trace: LotTraceData
  /** Vietnam day, for the certificate status words. */
  today: string
  verification: string[]
  /** Roasting summary per batch code; only batches with readings. */
  roasting: Record<string, RoastingCurveSummary>
  /** Telegram deep link to ask the cooperative; null when care is off or the lot has no cooperative. */
  careLink: string | null
}

/** The lot's cooperative: whether it shows names on the public page (unknown means hidden) and its code. */
async function htxOf(code: string): Promise<{ showNames: boolean; htxCode?: string }> {
  const lot = await prisma.lot.findUnique({ where: { lot_code: code }, select: { htx_profile: { select: { public_show_names: true, htx_code: true } } } })
  return { showNames: lot?.htx_profile?.public_show_names ?? false, htxCode: lot?.htx_profile?.htx_code }
}

/** The audit verification line never fails the page: a lookup error shows no line and is logged. Cached 5 minutes, as on /lot. */
const verificationLines = unstable_cache(
  async (code: string): Promise<string[]> => {
    try {
      return await new LotAiVerification(new PrismaLotVerificationRepository()).execute(code)
    } catch (err) {
      logger.error('Lot verification line failed', { lot_code: code, err })
      return []
    }
  },
  ['lot-ai-verification-public'],
  { revalidate: 300 },
)

/** The one data step of the public QR page; null when the lot does not exist or its QR was not exported (same rule as the certificate and GS1 routes, and no existence oracle). */
export async function loadPublicPageData(code: string): Promise<PublicPageData | null> {
  let trace: LotTraceData
  try {
    trace = await new GetLotTraceDataUseCase(new PrismaLotTraceRepository()).execute(code)
  } catch (e) {
    if (e instanceof NotFoundError) return null
    throw e
  }
  if (trace.status !== 'QR_EXPORTED') return null
  const { showNames, htxCode } = await htxOf(code)
  return {
    trace: publicView(trace, showNames),
    today: localDay(new Date()),
    verification: await verificationLines(code),
    roasting: htxCode ? await loadBatchRoasting(htxCode, (trace.batches ?? []).map(b => b.batch_code)) : {},
    careLink: htxCode ? await careEntryLink(htxCode) : null,
  }
}
