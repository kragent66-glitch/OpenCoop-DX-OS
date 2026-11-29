// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { computeHpdiMaturity, MIN_OPERATING_RECORDS, type HpdiRawMetrics } from '@/domain/hpdi/hpdi-maturity'

const empty: HpdiRawMetrics = {
  journalTotal: 0, journalReviewed: 0, ticketTotal: 0, tickets30d: 0, tickets30dValid: 0, tickets30dWithCycle: 0,
  householdTotal: 0, householdLinked: 0, batchesFinished30d: 0, batchesInBand30d: 0, aiSample: 0, aiMatched: 0,
  phiPassed30d: 0, phiTickets30d: 0, sensorParcels: 0, sensorParcelsFresh24h: 0, proposalsDecided30d: 0, proposalsApproved30d: 0,
}

describe('computeHpdiMaturity', () => {
  it('is not ready below 5 journal entries and leaf tickets together, whatever the ratios say', () => {
    const res = computeHpdiMaturity({ ...empty, journalTotal: 2, ticketTotal: 2 })
    expect(MIN_OPERATING_RECORDS).toBe(5)
    expect(res).toMatchObject({ ready: false, overall: null, spaces: [], basisRecordCount: 4 })
  })

  it('is not ready for a brand-new cooperative with nothing at all', () => {
    expect(computeHpdiMaturity(empty).ready).toBe(false)
  })

  it('scores the four spaces from ratios and shows each basis', () => {
    const res = computeHpdiMaturity({
      ...empty, journalTotal: 10, journalReviewed: 8, ticketTotal: 40, tickets30d: 40, tickets30dValid: 38, tickets30dWithCycle: 38,
      householdTotal: 20, householdLinked: 10, batchesFinished30d: 4, batchesInBand30d: 3, aiSample: 10, aiMatched: 9,
    })
    expect(res.ready).toBe(true)
    const score = (s: string) => res.spaces.find(x => x.space === s)!
    expect(score('H').score).toBe(50)
    expect(score('P').score).toBe(78) // (75 + 80) / 2
    expect(score('D').score).toBe(98) // (95 + 100) / 2 rounded
    expect(score('I').score).toBe(90)
    expect(res.overall).toBe(79) // (50 + 78 + 98 + 90) / 4 rounded
    expect(score('H').metrics[0].basisVi).toContain('10/20')
  })

  it('leaves a space unscored when it has no data, and the AI space under 10 decisions', () => {
    const res = computeHpdiMaturity({ ...empty, journalTotal: 5, journalReviewed: 5, aiSample: 9, aiMatched: 9 })
    expect(res.spaces.find(s => s.space === 'I')!.score).toBeNull()
    expect(res.spaces.find(s => s.space === 'H')!.score).toBeNull()
    expect(res.overall).toBe(100) // only P has data
  })
})

describe('H-P-D-I shares', () => {
  const ready = { ...empty, journalTotal: 5, ticketTotal: 5 }
  const shareOf = (raw: HpdiRawMetrics, space: string) => computeHpdiMaturity(raw).shares!.find(x => x.space === space)!

  it('is absent below the minimum records', () => {
    expect(computeHpdiMaturity({ ...empty, journalTotal: 1 }).shares).toBeNull()
  })

  it('takes 30 x each ratio for P, D and I and leaves the rest to H, summing to 100', () => {
    const raw = { ...ready, phiPassed30d: 9, phiTickets30d: 10, sensorParcels: 4, sensorParcelsFresh24h: 3, proposalsDecided30d: 8, proposalsApproved30d: 6 }
    const shares = computeHpdiMaturity(raw).shares!
    expect(shares.map(x => x.space)).toEqual(['H', 'P', 'D', 'I'])
    expect(shareOf(raw, 'P')).toMatchObject({ percent: 27, numerator: 9, denominator: 10 })
    expect(shareOf(raw, 'D')).toMatchObject({ percent: 22.5, numerator: 3, denominator: 4 })
    expect(shareOf(raw, 'I')).toMatchObject({ percent: 22.5, numerator: 6, denominator: 8 })
    expect(shareOf(raw, 'H').percent).toBe(28)
    expect(Math.round(shares.reduce((n, x) => n + x.percent, 0) * 10) / 10).toBe(100)
    expect(shares.every(x => x.sourceVi.length > 0)).toBe(true)
  })

  it('caps P, D and I at 30 so H is never below 10', () => {
    const raw = { ...ready, phiPassed30d: 10, phiTickets30d: 10, sensorParcels: 2, sensorParcelsFresh24h: 2, proposalsDecided30d: 5, proposalsApproved30d: 5 }
    expect(shareOf(raw, 'P').percent).toBe(30)
    expect(shareOf(raw, 'H').percent).toBe(10)
  })

  it('gives zero for a zero denominator and states why', () => {
    const shares = computeHpdiMaturity(ready).shares!
    expect(shares.map(x => x.percent)).toEqual([100, 0, 0, 0])
    expect(shareOf(ready, 'D').sourceVi).toContain('chưa có thửa nào gắn cảm biến')
    expect(shareOf(ready, 'D').denominator).toBe(0)
  })
})
