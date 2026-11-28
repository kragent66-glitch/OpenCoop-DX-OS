// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { vnDayOf, vnDayStart } from '@/application/agent/campaign/vn-day'
import type { CrossCheckData } from '@/domain/agent/cross-check-simulation'
import type { CrossCheckSource } from '@/domain/agent/ports/CrossCheckSource'

const DAY_MS = 24 * 60 * 60_000

export class PrismaCrossCheckSource implements CrossCheckSource {
  async load(htxProfileId: string, now: Date): Promise<CrossCheckData> {
    const today = vnDayOf(now)
    const since = vnDayStart(vnDayOf(new Date(now.getTime() - 29 * DAY_MS)))
    const household = { household: { htx_profile_id: htxProfileId } }
    const [advances, items, parcels, sprayings, tickets] = await Promise.all([
      prisma.inputAdvance.findMany({ where: { ...household, status: 'VALID', advanced_on: { gte: since } }, select: { id: true, household_id: true, item_id: true, advanced_on: true } }),
      prisma.inputItem.findMany({ where: { htx_profile_id: htxProfileId, kind: 'PESTICIDE' }, select: { id: true, pesticide_product_id: true } }),
      prisma.parcel.findMany({ where: household, select: { id: true, household_id: true, area_ha: true } }),
      prisma.journalEntry.findMany({
        where: { parcel: household, activity_type: 'SPRAYING', status: { notIn: ['DRAFT', 'REJECTED'] }, entry_date: { gte: since } },
        select: { parcel_id: true, entry_date: true, activities: { select: { pesticide_product_id: true } } },
      }),
      prisma.freshLeafTicket.findMany({ where: { htx_profile_id: htxProfileId, status: 'VALID', weighed_at: { gte: since } }, select: { parcel_id: true, cycle_id: true, net_kg: true } }),
    ])
    return {
      today,
      advances: advances.map(a => ({ id: a.id, householdId: a.household_id, itemId: a.item_id, advancedOn: a.advanced_on.toISOString().slice(0, 10) })),
      pesticideItems: items.map(i => ({ id: i.id, productId: i.pesticide_product_id })),
      parcels: parcels.map(p => ({ id: p.id, householdId: p.household_id, areaHa: p.area_ha })),
      sprayings: sprayings.map(s => ({ parcelId: s.parcel_id, day: vnDayOf(s.entry_date), productIds: s.activities.flatMap(a => (a.pesticide_product_id ? [a.pesticide_product_id] : [])) })),
      tickets: tickets.map(t => ({ parcelId: t.parcel_id, cycleId: t.cycle_id, netKg: Number(t.net_kg) })),
    }
  }
}
