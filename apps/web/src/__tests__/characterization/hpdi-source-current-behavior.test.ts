// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// WP03-01 characterization of PrismaHpdiSource.countsOrZero, with mocks and no database.
const queryRaw = jest.fn()
const count = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => queryRaw(...args),
    journalEntry: { count: (...a: unknown[]) => count(...a) },
    freshLeafTicket: { count: (...a: unknown[]) => count(...a) },
    household: { count: (...a: unknown[]) => count(...a) },
    processingBatch: { count: (...a: unknown[]) => count(...a) },
  },
}))
jest.mock('@/infrastructure/db/agent/PrismaAutopilotRepository', () => ({
  PrismaAutopilotRepository: class { matchRates = async () => [] },
}))
jest.mock('@/lib/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }))

import { PrismaHpdiSource } from '@/infrastructure/db/hpdi/PrismaHpdiSource'
import { computeHpdiMaturity } from '@/domain/hpdi/hpdi-maturity'
import { loadHpdiMaturity } from '@/lib/board/hpdi-data'

const NOW = new Date('2026-12-03T05:00:00Z')
const sqlOf = (strings: TemplateStringsArray) => strings.join('?')

/** phi query succeeds with 10/10; sensor and proposals queries either throw or return rows. */
function mockQueries(sensor: () => unknown, proposals: () => unknown) {
  queryRaw.mockImplementation((strings: TemplateStringsArray) => {
    const sql = sqlOf(strings)
    if (sql.includes('telemetry.sensor_readings')) return Promise.resolve().then(sensor)
    if (sql.includes('platform.agent_proposals')) return Promise.resolve().then(proposals)
    return Promise.resolve([{ total: 10, passed: 10 }])
  })
}

beforeEach(() => { queryRaw.mockReset(); count.mockReset(); count.mockResolvedValue(5) })

describe('PrismaHpdiSource current behavior', () => {
  it('CURRENT (PF-02, to flip in WP03-03): a failing sensor or proposals query is returned as 0, same as an observed zero', async () => {
    mockQueries(() => { throw new Error('relation "telemetry.sensor_readings" does not exist') }, () => { throw new Error('connection reset') })
    const errored = await new PrismaHpdiSource().load('p1', 'htx1', NOW)
    mockQueries(() => [{ equipped: 0, fresh: 0 }], () => [{ decided: 0, approved: 0 }])
    const observedZero = await new PrismaHpdiSource().load('p1', 'htx1', NOW)
    expect(errored).toEqual(observedZero) // indistinguishable: no error/missing marker in HpdiRawMetrics
    expect(errored).toMatchObject({ sensorParcels: 0, sensorParcelsFresh24h: 0, proposalsDecided30d: 0, proposalsApproved30d: 0 })
  })

  it('CURRENT (PF-02, to flip in WP03-03): a query error still yields a ready score with shares 70/30/0/0', async () => {
    mockQueries(() => { throw new Error('boom') }, () => { throw new Error('boom') })
    const view = computeHpdiMaturity(await new PrismaHpdiSource().load('p1', 'htx1', NOW))
    expect(view.ready).toBe(true)
    expect(view.shares!.map(s => s.percent)).toEqual([70, 30, 0, 0])
  })

  it('CURRENT (PF-02, to flip in WP03-03): a swallowed sensor query error is shown as the false fact "no parcel has a sensor"', async () => {
    mockQueries(() => { throw new Error('boom') }, () => [{ decided: 0, approved: 0 }])
    const view = computeHpdiMaturity(await new PrismaHpdiSource().load('p1', 'htx1', NOW))
    expect(view.shares!.find(s => s.space === 'D')!.sourceVi).toBe('Không tính được: chưa có thửa nào gắn cảm biến')
  })

  it('CURRENT (PF-02): an error in a non-countsOrZero query (count) rejects load; loadHpdiMaturity turns it into null (card shows the load-failed text)', async () => {
    mockQueries(() => [], () => [])
    count.mockRejectedValue(new Error('db down'))
    await expect(new PrismaHpdiSource().load('p1', 'htx1', NOW)).rejects.toThrow('db down')
    expect(await loadHpdiMaturity('p1', 'htx1', NOW)).toBeNull()
  })

  it('CURRENT (PF-01): HPDI reads tea tables plus platform/telemetry schemas', async () => {
    mockQueries(() => [{ equipped: 1, fresh: 1 }], () => [{ decided: 1, approved: 1 }])
    await new PrismaHpdiSource().load('p1', 'htx1', NOW)
    const sql = queryRaw.mock.calls.map(c => sqlOf(c[0])).join('\n')
    expect(sql).toContain('fresh_leaf_tickets')
    expect(sql).toContain('journal_activities')
    expect(sql).toContain('telemetry.sensor_readings')
    expect(sql).toContain('platform.agent_proposals')
  })
})
