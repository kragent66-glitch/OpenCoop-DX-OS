// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaAutopilotRepository } from '@/infrastructure/db/agent/PrismaAutopilotRepository'
import { MATCH_WINDOW_MS } from '@/domain/agent/autopilot'
import type { HpdiRawMetrics } from '@/domain/hpdi/hpdi-maturity'
import type { HpdiSource } from '@/domain/hpdi/ports/HpdiSource'

const DAY_MS = 24 * 60 * 60_000

export class PrismaHpdiSource implements HpdiSource {
  async load(htxProfileId: string, htxCode: string, now: Date): Promise<HpdiRawMetrics> {
    const since = new Date(now.getTime() - 30 * DAY_MS)
    const journals = { parcel: { household: { htx_profile_id: htxProfileId } } }
    const tickets30d = { htx_profile_id: htxProfileId, weighed_at: { gte: since } }
    const [journalTotal, journalReviewed, ticketTotal, t30, t30Valid, t30Cycle, householdTotal, householdLinked, finished, inBand, rates] = await Promise.all([
      prisma.journalEntry.count({ where: journals }),
      prisma.journalEntry.count({ where: { ...journals, status: { not: 'PENDING_APPROVAL' } } }),
      prisma.freshLeafTicket.count({ where: { htx_profile_id: htxProfileId } }),
      prisma.freshLeafTicket.count({ where: tickets30d }),
      prisma.freshLeafTicket.count({ where: { ...tickets30d, status: 'VALID' } }),
      prisma.freshLeafTicket.count({ where: { ...tickets30d, status: 'VALID', cycle_id: { not: null } } }),
      prisma.household.count({ where: { htx_profile_id: htxProfileId } }),
      prisma.household.count({ where: { htx_profile_id: htxProfileId, keycloak_user_id: { not: null } } }),
      prisma.processingBatch.count({ where: { htx_profile_id: htxProfileId, status: 'FINISHED', finished_at: { gte: since } } }),
      prisma.processingBatch.count({ where: { htx_profile_id: htxProfileId, status: 'FINISHED', out_of_band: false, finished_at: { gte: since } } }),
      new PrismaAutopilotRepository().matchRates(htxCode, new Date(now.getTime() - MATCH_WINDOW_MS)),
    ])
    return {
      journalTotal, journalReviewed, ticketTotal,
      tickets30d: t30, tickets30dValid: t30Valid, tickets30dWithCycle: t30Cycle,
      householdTotal, householdLinked, batchesFinished30d: finished, batchesInBand30d: inBand,
      aiSample: rates.reduce((n, r) => n + r.sample, 0),
      aiMatched: rates.reduce((n, r) => n + r.matched, 0),
    }
  }
}
