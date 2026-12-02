/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
//
// WP04-01 / PF-03 characterization. Pins CURRENT Vitality behavior at Workspace v4 f74cd389.
// Tests named CURRENT (PF-03, to flip in WP04-03) must be inverted when the formula is fixed.

import {
  computeVitalitySnapshot,
  type VitalityRawSignals,
} from '@/domain/vitality/organization-vitality'

const mockTx = { $executeRaw: jest.fn(), $queryRaw: jest.fn() }
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { $transaction: (fn: (tx: unknown) => unknown) => fn(mockTx) },
}))
// eslint-disable-next-line import/first
import { PostgresOrganizationVitalityReader } from '@/infrastructure/db/vitality/PostgresOrganizationVitalityReader'

const empty = (): VitalityRawSignals => ({
  finance: { hasData: false, income30dVnd: 0, expense30dVnd: 0, netCashflow30dVnd: 0, postingCount30d: 0, overdueSettlements: 0 },
  people: { hasData: false, activeMembers: 0, totalMembers: 0, linkedAccounts: 0, departmentCount: 0 },
  operations: { hasData: false, totalAssets: 0, assignedAssets: 0, overdueMaintenanceAssets: 0, enabledAppCount: 0, validOpsRecords30d: 0, totalOpsRecords30d: 0 },
  market: { hasData: false, salesCount30d: 0, prevSalesCount30d: 0, customerSessions30d: 0, unattendedHandoffs: 0 },
  governance: { hasData: false, proposalsDecided30d: 0, proposalsApproved30d: 0, pendingProposals: 0, pendingOver24h: 0, medianDecisionHours: null },
})

const withOps = (o: Partial<VitalityRawSignals['operations']>): VitalityRawSignals => {
  const s = empty()
  s.operations = { ...s.operations, hasData: true, ...o }
  return s
}
const ops = (s: VitalityRawSignals) => computeVitalitySnapshot(s).pillars.find((p) => p.key === 'operations')!

describe('Vitality current behavior (PF-03, WP04-01)', () => {
  describe('operations pillar: defaults and app bonus', () => {
    it('CURRENT (PF-03, to flip in WP04-03): no evidence still scores 95 (5 apps, 0 assets, 0 records)', () => {
      const p = ops(withOps({ enabledAppCount: 5 }))
      // 1*50 + 0.85*35 + 5*3 = 94.75 -> 95
      expect(p.score).toBe(95)
      expect(p.status).toBe('strong')
    })

    it('CURRENT (PF-03, to flip in WP04-03): compliance defaults to 1 when totalAssets=0', () => {
      // 0 apps, 0 assets, 0 records: 50 + 29.75 = 79.75 -> 80
      expect(ops(withOps({})).score).toBe(80)
    })

    it('CURRENT (PF-03, to flip in WP04-03): validRate defaults to 0.85 when totalOpsRecords30d=0, but 0 valid of 10 is 0', () => {
      const noRecords = ops(withOps({ totalAssets: 1 })).score // 50 + 29.75 = 80
      const allInvalid = ops(withOps({ totalAssets: 1, totalOpsRecords30d: 10, validOpsRecords30d: 0 })).score // 50
      expect(noRecords).toBe(80)
      expect(allInvalid).toBe(50)
      expect(noRecords).toBeGreaterThan(allInvalid) // absence of records beats records that are all invalid
    })

    it('CURRENT (PF-03, to flip in WP04-03): each enabled app adds 3 points, capped at 5 apps (15)', () => {
      const score = (n: number) => ops(withOps({ enabledAppCount: n })).score
      expect([score(0), score(1), score(2), score(5), score(7), score(50)]).toEqual([80, 83, 86, 95, 95, 95])
    })

    it('CURRENT (PF-03, to flip in WP04-03): overdue maintenance costs 8 points per asset, floor 15', () => {
      expect(ops(withOps({ totalAssets: 10, overdueMaintenanceAssets: 1, validOpsRecords30d: 10, totalOpsRecords30d: 10 })).score).toBe(72) // 0.9*50 + 35 - 8
      expect(ops(withOps({ totalAssets: 1, overdueMaintenanceAssets: 1, totalOpsRecords30d: 5, validOpsRecords30d: 0 })).score).toBe(15)
    })

    it('CURRENT: operations is no_data/null only when hasData=false', () => {
      const p = ops(empty())
      expect(p.score).toBeNull()
      expect(p.status).toBe('no_data')
    })
  })

  describe('weights, thresholds, composite', () => {
    it('CURRENT: weights are finance .30, people .20, operations .20, market .15, governance .15 (sum 1)', () => {
      const w = Object.fromEntries(computeVitalitySnapshot(empty()).pillars.map((p) => [p.key, p.weight]))
      expect(w).toEqual({ finance: 0.3, people: 0.2, operations: 0.2, market: 0.15, governance: 0.15 })
      expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
    })

    it('CURRENT: status thresholds are >=75 strong, >=50 watch, else critical (via operations)', () => {
      // validRate=0.5 with 1 asset: 50 + 17.5 = 67.5 -> 68 watch; 0.2: 57 ; 0 -> 50 watch; with 1 overdue -> 15 critical
      const at = (valid: number, overdue = 0) =>
        ops(withOps({ totalAssets: 1, overdueMaintenanceAssets: overdue, totalOpsRecords30d: 10, validOpsRecords30d: valid }))
      expect(at(10).status).toBe('strong') // 85
      expect(at(7).status).toBe('strong') // 50+24.5=74.5 -> 75
      expect(at(7).score).toBe(75)
      expect(at(6).status).toBe('watch') // 71
      expect(at(0).score).toBe(50)
      expect(at(0).status).toBe('watch')
      expect(at(0, 1).status).toBe('critical')
    })

    it('CURRENT (PF-03, to flip in WP04-03): a single scored pillar becomes the whole overall score (95) and no coverage label exists', () => {
      const snap = computeVitalitySnapshot(withOps({ enabledAppCount: 5 }))
      expect(snap.overallScore).toBe(95) // weights renormalized over active pillars: 0.2*95/0.2
      expect(snap.pillars.filter((p) => p.score === null)).toHaveLength(4)
      expect(snap.state).toBe('foundational') // active.length < 2 changes state, not the score
      expect(snap.stateLabelVi).toBe('Đang thiết lập nền tảng')
      expect(Object.keys(snap)).not.toContain('coverage')
      for (const p of snap.pillars) expect(Object.keys(p)).not.toContain('reason')
    })

    it('CURRENT (PF-03, to flip in WP04-03): missing pillars are dropped and weights renormalized (not scored 0)', () => {
      const s = withOps({ enabledAppCount: 5 })
      s.finance = { hasData: true, income30dVnd: 100, expense30dVnd: 100, netCashflow30dVnd: 0, postingCount30d: 1, overdueSettlements: 0 }
      const snap = computeVitalitySnapshot(s)
      const fin = snap.pillars[0].score!
      expect(snap.overallScore).toBe(Math.round((fin * 0.3 + 95 * 0.2) / 0.5))
    })

    it('CURRENT: all five hasData=false gives overallScore null and foundational state', () => {
      const snap = computeVitalitySnapshot(empty())
      expect(snap.overallScore).toBeNull()
      expect(snap.state).toBe('foundational')
    })
  })

  describe('people pillar false-high via htx_memberships fallback', () => {
    it('CURRENT (PF-03, to flip in WP04-03): members with no HRM data (total=active=linked, 0 departments) score 94 strong', () => {
      const s = empty()
      s.people = { hasData: true, activeMembers: 10, totalMembers: 10, linkedAccounts: 10, departmentCount: 0 }
      const p = computeVitalitySnapshot(s).pillars[1]
      expect(p.score).toBe(94) // 55 + 35 + 4
      expect(p.status).toBe('strong')
    })
  })

  describe('other pillar defaults (same pattern as operations)', () => {
    it('CURRENT (PF-03, to flip in WP04-03): governance with only a pending proposal (0 decided) uses approvalRate 0.75 and scores 90', () => {
      const s = empty()
      s.governance = { hasData: true, proposalsDecided30d: 0, proposalsApproved30d: 0, pendingProposals: 1, pendingOver24h: 0, medianDecisionHours: null }
      const g = computeVitalitySnapshot(s).pillars[4]
      expect(g.score).toBe(90) // 85 + (0.75-0.5)*20
      expect(g.status).toBe('strong')
    })

    it('CURRENT (PF-03, to flip in WP04-03): market with only chat sessions (no sales) uses growth -0.2 and still scores 65', () => {
      const s = empty()
      s.market = { hasData: true, salesCount30d: 0, prevSalesCount30d: 0, customerSessions30d: 1, unattendedHandoffs: 0 }
      expect(computeVitalitySnapshot(s).pillars[3].score).toBe(65) // 68 + clamp(-9) + 6
    })

    it('CURRENT (PF-03, to flip in WP04-03): finance with postings but zero income and zero net uses marginRatio 0.15', () => {
      const s = empty()
      s.finance = { hasData: true, income30dVnd: 0, expense30dVnd: 0, netCashflow30dVnd: 0, postingCount30d: 1, overdueSettlements: 0 }
      expect(computeVitalitySnapshot(s).pillars[0].score).toBe(79) // 70 + clamp(0.15*60=9)
    })
  })

  describe('hasData source (PostgresOrganizationVitalityReader, mocked tx)', () => {
    // Query order with no plugin tables and no HTX profile: regs, profile, enablements, care, governance.
    const run = async (enabledApps: number) => {
      mockTx.$executeRaw.mockReset()
      mockTx.$queryRaw.mockReset()
      mockTx.$queryRaw
        .mockResolvedValueOnce([{}]) // to_regclass: every plugin table missing
        .mockResolvedValueOnce([]) // core.htx_profiles: none
        .mockResolvedValueOnce([{ cnt: BigInt(enabledApps) }]) // platform.app_enablements
        .mockResolvedValueOnce([{ sessions_30d: 0, unattended: 0 }])
        .mockResolvedValueOnce([{ decided_30d: 0, approved_30d: 0, pending_now: 0, pending_24h: 0, median_hours: null }])
      return new PostgresOrganizationVitalityReader().read('SYNTH-HTX', new Date('2026-12-01T00:00:00Z'))
    }

    it('CURRENT (PF-03, to flip in WP04-03): 5 app_enablements rows alone make operations.hasData=true, and the snapshot scores 95', async () => {
      const raw = await run(5)
      // guards the positional mock order and pins F3: the query matches htx_code exactly, '*' rows are not counted
      expect(mockTx.$queryRaw.mock.calls[2][0].join('')).toContain('platform.app_enablements WHERE htx_code =')
      expect(raw.operations).toMatchObject({ hasData: true, totalAssets: 0, totalOpsRecords30d: 0, validOpsRecords30d: 0, enabledAppCount: 5 })
      expect(raw.finance.hasData).toBe(false)
      expect(raw.people.hasData).toBe(false)
      expect(raw.market.hasData).toBe(false)
      expect(raw.governance.hasData).toBe(false)
      const snap = computeVitalitySnapshot(raw)
      expect(snap.pillars[2].score).toBe(95)
      expect(snap.overallScore).toBe(95)
    })

    it('CURRENT: 0 app_enablements, 0 assets, 0 records gives operations.hasData=false (no_data)', async () => {
      const raw = await run(0)
      expect(raw.operations.hasData).toBe(false)
      expect(computeVitalitySnapshot(raw).overallScore).toBeNull()
    })

    it('CURRENT: the reader sets the tenant GUC (dxos.htx_code) before reading', async () => {
      await run(0)
      expect(mockTx.$executeRaw).toHaveBeenCalledTimes(1)
      const call = mockTx.$executeRaw.mock.calls[0]
      expect(call[0].join('')).toContain('dxos.htx_code')
      expect(call[1]).toBe('SYNTH-HTX')
    })
  })
})
