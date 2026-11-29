// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { evaluateRoastingCurve, type RoastingCurveSummary } from '@/domain/processing/roasting-curve'
import { logger } from '@/lib/logger'

interface ReadingRow { batch_code: string; sensor: string; ts: Date; value: number }

/**
 * Roasting summaries for batches of one cooperative, read from telemetry.batch_readings (made by platform/postgres/init/12-batch-telemetry.sql,
 * not by Prisma). A batch without readings is absent. A missing table or a failed read gives an empty result: the public page must not break.
 */
export async function loadBatchRoasting(htxCode: string, batchCodes: string[]): Promise<Record<string, RoastingCurveSummary>> {
  if (batchCodes.length === 0) return {}
  try {
    const rows = await prisma.$queryRaw<ReadingRow[]>`
      SELECT batch_code, sensor, ts, value FROM telemetry.batch_readings
      WHERE htx_code = ${htxCode} AND batch_code = ANY(${batchCodes}) ORDER BY ts`
    const out: Record<string, RoastingCurveSummary> = {}
    for (const code of batchCodes) {
      const summary = evaluateRoastingCurve(rows.filter(r => r.batch_code === code))
      if (summary) out[code] = summary
    }
    return out
  } catch (err) {
    logger.error('Batch roasting readings unavailable', { htx_code: htxCode, err })
    return {}
  }
}
