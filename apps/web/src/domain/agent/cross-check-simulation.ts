// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The three thresholds the simulation reads (the fourth, realert_extra, only spaces repeat alerts). */
export interface CrossCheckRuleThresholds {
  grace_days: number
  fresh_norm_kg_per_ha_flush: number
  norm_tolerance: number
}

export interface CrossCheckData {
  /** Vietnam day, YYYY-MM-DD. */
  today: string
  advances: { id: string; householdId: string; itemId: string; advancedOn: string }[]
  /** Only the items of kind PESTICIDE; productId is null when the item names no product. */
  pesticideItems: { id: string; productId: string | null }[]
  parcels: { id: string; householdId: string; areaHa: number }[]
  /** Sprayings that count (not draft, not rejected), by Vietnam day. */
  sprayings: { parcelId: string; day: string; productIds: string[] }[]
  /** Valid tickets of the last 30 days; cycleId is null for a parcel without a flush. */
  tickets: { parcelId: string; cycleId: string | null; netKg: number }[]
}

const addDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10)

/**
 * How many alerts the cross-check rules (A13: R1 advance without spraying, R2 weighing over the norm) would raise on this
 * data with these thresholds. It mirrors platform/agent cross_check.py without the "already alerted" memory: a count of
 * what is wrong today, not of what is new.
 */
export function simulateCrossCheck(data: CrossCheckData, t: CrossCheckRuleThresholds): number {
  const items = new Map(data.pesticideItems.map(i => [i.id, i]))
  const parcelsOf = new Map<string, Set<string>>()
  for (const p of data.parcels) parcelsOf.set(p.householdId, (parcelsOf.get(p.householdId) ?? new Set()).add(p.id))

  const advanceAlerts = data.advances.filter(a => {
    const item = items.get(a.itemId)
    const end = addDays(a.advancedOn, t.grace_days)
    if (!item || data.today <= end) return false
    const own = parcelsOf.get(a.householdId) ?? new Set<string>()
    return !data.sprayings.some(s => own.has(s.parcelId) && s.day >= a.advancedOn && s.day <= end && (item.productId === null || s.productIds.includes(item.productId)))
  }).length

  const areaOf = new Map(data.parcels.map(p => [p.id, p.areaHa]))
  const flushes = new Map<string, { parcelId: string; kg: number }>()
  for (const ticket of data.tickets) {
    const key = `${ticket.parcelId}:${ticket.cycleId ?? 'window'}`
    const flush = flushes.get(key) ?? { parcelId: ticket.parcelId, kg: 0 }
    flush.kg += ticket.netKg
    flushes.set(key, flush)
  }
  const normAlerts = Array.from(flushes.values()).filter(f => {
    const limit = (areaOf.get(f.parcelId) ?? 0) * t.fresh_norm_kg_per_ha_flush * t.norm_tolerance
    return limit > 0 && f.kg > limit
  }).length

  return advanceAlerts + normAlerts
}
