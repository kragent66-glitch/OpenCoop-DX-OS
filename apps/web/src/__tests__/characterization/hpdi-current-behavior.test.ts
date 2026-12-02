// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// WP03-01 characterization: pins the CURRENT behavior of the tea-based HPDI proxy at Core 0209a50a.
// Cases marked "to flip in WP03-03" document a defect; the WP03-03 change must update them on purpose.
import { isTeaOrUnknown } from '@/domain/packs/tea-scope'
import * as hpdi from '@/domain/hpdi/hpdi-maturity'
import { computeHpdiMaturity, computeHpdiShares, type HpdiRawMetrics } from '@/domain/hpdi/hpdi-maturity'

const empty: HpdiRawMetrics = {
  journalTotal: 0, journalReviewed: 0, ticketTotal: 0, tickets30d: 0, tickets30dValid: 0, tickets30dWithCycle: 0,
  householdTotal: 0, householdLinked: 0, batchesFinished30d: 0, batchesInBand30d: 0, aiSample: 0, aiMatched: 0,
  phiPassed30d: 0, phiTickets30d: 0, sensorParcels: 0, sensorParcelsFresh24h: 0, proposalsDecided30d: 0, proposalsApproved30d: 0,
}
const shareValues = (raw: HpdiRawMetrics) => computeHpdiShares(raw).map(s => s.percent)
const scoreValues = (raw: HpdiRawMetrics) => computeHpdiMaturity(raw).spaces.map(s => s.score)

describe('HPDI current behavior (T01-T06 fixtures, Product Master Plan v0.1)', () => {
  it('T01: zero records is not ready and has no score or shares (matches target)', () => {
    expect(computeHpdiMaturity(empty)).toMatchObject({ ready: false, overall: null, shares: null, spaces: [] })
  })

  it('T02 CURRENT (PF-02, to flip in WP03-03): 5 reviewed journals with no H/D/I evidence give overall 100 and shares 100/0/0/0', () => {
    const raw = { ...empty, journalTotal: 5, journalReviewed: 5 }
    const view = computeHpdiMaturity(raw)
    expect(view.ready).toBe(true)
    expect(view.overall).toBe(100)
    expect(scoreValues(raw)).toEqual([null, 100, null, null])
    expect(view.shares!.map(s => s.percent)).toEqual([100, 0, 0, 0])
  })

  it('T03 CURRENT (PF-02, to flip in WP03-03): 10/10 withdrawal-gate tickets and no sensor read as P=30, D=0 with only a sourceVi sentence, no structured missing/error state', () => {
    const raw = { ...empty, phiPassed30d: 10, phiTickets30d: 10 }
    expect(shareValues(raw)).toEqual([70, 30, 0, 0])
    const d = computeHpdiShares(raw).find(s => s.space === 'D')!
    expect(d).toMatchObject({ percent: 0, numerator: 0, denominator: 0, sourceVi: 'Không tính được: chưa có thửa nào gắn cảm biến' })
    expect(Object.keys(d).sort()).toEqual(['denominator', 'nameVi', 'numerator', 'percent', 'sourceVi', 'space']) // no status field
  })

  it('T04 CURRENT (PF-02, to flip in WP03-03): one approved proposal alone gives I=30 (approval counted as AI maturity)', () => {
    expect(shareValues({ ...empty, proposalsDecided30d: 1, proposalsApproved30d: 1 })).toEqual([70, 0, 0, 30])
  })

  it('T06 CURRENT (PF-01, to flip in WP03-03): no DTI axis x Supp input exists; P/D/I come from tea tickets, sensors and proposals', () => {
    // Target: DTI P max, Supp .33, D/I Supp 0 -> H/P/D/I 90.1/9.9/0/0. The code cannot take a DTI score or a Supp at all.
    expect(Object.keys(hpdi).sort()).toEqual(['MIN_OPERATING_RECORDS', 'SHARE_CAP', 'computeHpdiMaturity', 'computeHpdiShares'])
    // The nearest reachable input (P at 100% evidence) yields 30 not 9.9: the Supp factor is absent.
    expect(shareValues({ ...empty, phiPassed30d: 1, phiTickets30d: 1 })).toEqual([70, 30, 0, 0])
  })
})

describe('HPDI current behavior: oracle golden cases HP02/HP06 mapped to the nearest evidence ratios', () => {
  it('CURRENT: all three axes at full evidence give 10/30/30/30 (equals oracle HP02 only because Supp is implicitly 1)', () => {
    const raw = { ...empty, phiPassed30d: 3, phiTickets30d: 3, sensorParcels: 2, sensorParcelsFresh24h: 2, proposalsDecided30d: 4, proposalsApproved30d: 4 }
    expect(shareValues(raw)).toEqual([10, 30, 30, 30])
  })

  it('CURRENT (PF-01, to flip in WP03-03): HP06 ratios 1/3, 1/7, 1/9 give H/P/D/I 82.4/10/4.3/3.3, not the oracle 90.2/6.6/2.1/1.1 (no Supp factor)', () => {
    // The oracle applies Supp .66/.5/.33 and then H=100-(rounded P+D+I); the code has no Supp.
    const raw = { ...empty, phiPassed30d: 1, phiTickets30d: 3, sensorParcels: 7, sensorParcelsFresh24h: 1, proposalsDecided30d: 9, proposalsApproved30d: 1 }
    expect(shareValues(raw)).toEqual([82.4, 10, 4.3, 3.3])
  })

  it('CURRENT (PF-02, to flip in WP03-03): invalid evidence (achieved > max) is not rejected and not clamped: P=30.3, so H can go below 10', () => {
    const p = computeHpdiShares({ ...empty, phiPassed30d: 101, phiTickets30d: 100 }).find(s => s.space === 'P')!
    expect(p.percent).toBe(30.3) // oracle HP04: invalid input must be rejected, not computed
  })

  it('CURRENT (PF-02): sum of the four shares is 100 for ordinary evidence', () => {
    const shares = computeHpdiShares({ ...empty, phiPassed30d: 9, phiTickets30d: 10, sensorParcels: 4, sensorParcelsFresh24h: 3, proposalsDecided30d: 8, proposalsApproved30d: 6 })
    expect(Math.round(shares.reduce((n, s) => n + s.percent, 0) * 10) / 10).toBe(100)
  })
})

describe('HPDI current behavior: PF-07 tenant scope helper', () => {
  it('CURRENT (PF-07): isTeaOrUnknown([]) is false, so a new tenant (enabled_packs default {}) never takes the HPDI branch', () => {
    expect(isTeaOrUnknown([])).toBe(false)
    expect(isTeaOrUnknown(['tea-core'])).toBe(true)
    expect(isTeaOrUnknown(undefined)).toBe(true)
  })
})
