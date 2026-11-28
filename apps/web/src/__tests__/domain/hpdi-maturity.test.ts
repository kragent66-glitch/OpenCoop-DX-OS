// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { computeHpdiMaturity, MIN_OPERATING_RECORDS, type HpdiRawMetrics } from '@/domain/hpdi/hpdi-maturity'

const empty: HpdiRawMetrics = {
  journalTotal: 0, journalReviewed: 0, ticketTotal: 0, tickets30d: 0, tickets30dValid: 0, tickets30dWithCycle: 0,
  householdTotal: 0, householdLinked: 0, batchesFinished30d: 0, batchesInBand30d: 0, aiSample: 0, aiMatched: 0,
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
