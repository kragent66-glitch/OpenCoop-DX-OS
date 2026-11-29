// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaAutopilotRepository } from '@/infrastructure/db/agent/PrismaAutopilotRepository'
import { MATCH_WINDOW_MS } from '@/domain/agent/autopilot'
import type { HpdiRawMetrics } from '@/domain/hpdi/hpdi-maturity'
import type { HpdiSource } from '@/domain/hpdi/ports/HpdiSource'
import { vnDayOf, vnDayStart } from '@/application/agent/campaign/vn-day'
import { logger } from '@/lib/logger'

const DAY_MS = 24 * 60 * 60_000

/** Start of the Vietnam day 29 days before today: a window of 30 calendar days that includes today. */
const windowStart = (now: Date) => vnDayStart(vnDayOf(new Date(now.getTime() - 29 * DAY_MS)))

/** A share's evidence can live in a table that is not there yet (no telemetry, no agent); that share counts zero. */
async function countsOrZero<T extends object>(label: string, read: () => Promise<T[]>, zero: T): Promise<T> {
  try {
    return (await read())[0] ?? zero
  } catch (error) {
    logger.info('HPDI share evidence unavailable', { label, error })
    return zero
  }
}

export class PrismaHpdiSource implements HpdiSource {
  async load(htxProfileId: string, htxCode: string, now: Date): Promise<HpdiRawMetrics> {
    const since = new Date(now.getTime() - 30 * DAY_MS)
    const journals = { parcel: { household: { htx_profile_id: htxProfileId } } }
    const tickets30d = { htx_profile_id: htxProfileId, weighed_at: { gte: since } }
    const from = windowStart(now)
    const dayAgo = new Date(now.getTime() - DAY_MS)
    const [journalTotal, journalReviewed, ticketTotal, t30, t30Valid, t30Cycle, householdTotal, householdLinked, finished, inBand, rates, phi, sensor, proposals] = await Promise.all([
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
      // P: a ticket passed the withdrawal gate when no counted spraying of its parcel was still running at weighing time.
      // A refused weighing creates no ticket and no audit row, so the share rests on tickets that exist.
      prisma.$queryRaw<{ total: number; passed: number }[]>`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE NOT EXISTS (
                 SELECT 1 FROM journal_entries je JOIN journal_activities ja ON ja.journal_entry_id = je.id
                 WHERE je.parcel_id = t.parcel_id AND je.status NOT IN ('DRAFT', 'REJECTED')
                   AND je.entry_date <= t.weighed_at AND ja.safe_harvest_date > t.weighed_at))::int AS passed
        FROM fresh_leaf_tickets t WHERE t.htx_profile_id = ${htxProfileId} AND t.weighed_at >= ${from}`,
      countsOrZero('sensor', () => prisma.$queryRaw<{ equipped: number; fresh: number }[]>`
        SELECT count(*)::int AS equipped, count(*) FILTER (WHERE last_ts >= ${dayAgo})::int AS fresh
        FROM (SELECT parcel_code, max(ts) AS last_ts FROM telemetry.sensor_readings WHERE htx_code = ${htxCode} GROUP BY parcel_code) s`,
      { equipped: 0, fresh: 0 }),
      // I: decisions a person made (autopilot decisions are not a person's); approved = anything but rejected.
      countsOrZero('proposals', () => prisma.$queryRaw<{ decided: number; approved: number }[]>`
        SELECT count(*)::int AS decided, count(*) FILTER (WHERE status <> 'rejected')::int AS approved
        FROM platform.agent_proposals
        WHERE htx_code = ${htxCode} AND decided_at >= ${from}
          AND status IN ('approved', 'executed', 'failed', 'sent_to_staff_app', 'rejected')
          AND decision_channel IS DISTINCT FROM 'autopilot'`,
      { decided: 0, approved: 0 }),
    ])
    return {
      journalTotal, journalReviewed, ticketTotal,
      tickets30d: t30, tickets30dValid: t30Valid, tickets30dWithCycle: t30Cycle,
      householdTotal, householdLinked, batchesFinished30d: finished, batchesInBand30d: inBand,
      aiSample: rates.reduce((n, r) => n + r.sample, 0),
      aiMatched: rates.reduce((n, r) => n + r.matched, 0),
      phiTickets30d: phi[0]?.total ?? 0, phiPassed30d: phi[0]?.passed ?? 0,
      sensorParcels: sensor.equipped, sensorParcelsFresh24h: sensor.fresh,
      proposalsDecided30d: proposals.decided, proposalsApproved30d: proposals.approved,
    }
  }
}
