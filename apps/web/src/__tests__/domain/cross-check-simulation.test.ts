// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { simulateCrossCheck, type CrossCheckData } from '@/domain/agent/cross-check-simulation'

const thresholds = { grace_days: 10, fresh_norm_kg_per_ha_flush: 1800, norm_tolerance: 1.35, realert_extra: 0.2 }
const data: CrossCheckData = {
  today: '2026-11-29',
  advances: [
    { id: 'a1', householdId: 'h1', itemId: 'i1', advancedOn: '2026-11-15' }, // 14 days old, no spraying
    { id: 'a2', householdId: 'h1', itemId: 'i1', advancedOn: '2026-11-22' }, // 7 days old
    { id: 'a3', householdId: 'h2', itemId: 'i1', advancedOn: '2026-11-10' }, // sprayed in time
  ],
  pesticideItems: [{ id: 'i1', productId: 'p1' }],
  parcels: [{ id: 'par1', householdId: 'h1', areaHa: 1 }, { id: 'par2', householdId: 'h2', areaHa: 1 }],
  sprayings: [{ parcelId: 'par2', day: '2026-11-12', productIds: ['p1'] }],
  tickets: [{ parcelId: 'par1', cycleId: 'c1', netKg: 2000 }, { parcelId: 'par1', cycleId: 'c1', netKg: 500 }, { parcelId: 'par2', cycleId: null, netKg: 1000 }],
}

describe('simulateCrossCheck', () => {
  it('counts an advance past the grace with no spraying, and a flush over its limit', () => {
    // par1: 2500 kg against 1 * 1800 * 1.35 = 2430 kg
    expect(simulateCrossCheck(data, thresholds)).toBe(2)
  })
  it('a longer grace period drops the advance alert', () => {
    expect(simulateCrossCheck(data, { ...thresholds, grace_days: 14 })).toBe(1)
  })
  it('a looser tolerance drops the norm alert', () => {
    expect(simulateCrossCheck(data, { ...thresholds, norm_tolerance: 1.5 })).toBe(1)
  })
  it('ignores a non-pesticide item and a spraying of another product', () => {
    const other = { ...data, sprayings: [{ parcelId: 'par2', day: '2026-11-12', productIds: ['p9'] }] }
    expect(simulateCrossCheck(other, thresholds)).toBe(3)
    expect(simulateCrossCheck({ ...data, pesticideItems: [] }, thresholds)).toBe(1)
  })
})
