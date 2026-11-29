// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaHpdiSource } from '@/infrastructure/db/hpdi/PrismaHpdiSource'

jest.mock('@/lib/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }))
jest.mock('@/infrastructure/db/agent/PrismaAutopilotRepository', () => ({
  PrismaAutopilotRepository: class { async matchRates() { return [] } },
}))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: new Proxy({ $queryRaw: jest.fn() }, { get: (t: Record<string, unknown>, k: string) => t[k] ?? { count: jest.fn(async () => 0) } }),
}))

const NOW = new Date('2026-11-29T03:00:00Z') // 10:00 in Vietnam
const sqlOf = (call: unknown[]) => (call[0] as string[]).join('?')

describe('PrismaHpdiSource shares', () => {
  const queryRaw = prisma.$queryRaw as jest.Mock
  beforeEach(() => {
    queryRaw.mockReset()
    queryRaw.mockImplementation(async (strings: string[]) => {
      const sql = strings.join('?')
      if (sql.includes('fresh_leaf_tickets')) return [{ total: 10, passed: 9 }]
      if (sql.includes('sensor_readings')) return [{ equipped: 4, fresh: 3 }]
      return [{ decided: 8, approved: 6 }]
    })
  })

  it('reads the three counts, each scoped to this HTX and the 30 Vietnam days ending today', async () => {
    const raw = await new PrismaHpdiSource().load('htx-1', 'TC', NOW)
    expect(raw).toMatchObject({ phiTickets30d: 10, phiPassed30d: 9, sensorParcels: 4, sensorParcelsFresh24h: 3, proposalsDecided30d: 8, proposalsApproved30d: 6 })

    const [phi, sensor, proposals] = queryRaw.mock.calls
    const windowStart = new Date('2026-10-31T00:00:00+07:00') // 30 calendar days including 29/11
    expect(sqlOf(phi)).toContain('t.htx_profile_id =')
    expect(phi.slice(1)).toEqual(expect.arrayContaining(['htx-1', windowStart]))
    expect(sqlOf(sensor)).toContain('htx_code =')
    expect(sensor.slice(1)).toEqual(expect.arrayContaining(['TC', new Date(NOW.getTime() - 24 * 3_600_000)]))
    expect(sqlOf(proposals)).toContain('htx_code =')
    expect(sqlOf(proposals)).toContain("'autopilot'")
    expect(proposals.slice(1)).toEqual(expect.arrayContaining(['TC', windowStart]))
  })

  it('counts zero for a share whose table cannot be read, instead of failing the whole card', async () => {
    queryRaw.mockImplementation(async (strings: string[]) => {
      if (strings.join('?').includes('sensor_readings')) throw new Error('relation does not exist')
      return [{ total: 0, passed: 0, decided: 0, approved: 0 }]
    })
    const raw = await new PrismaHpdiSource().load('htx-1', 'TC', NOW)
    expect(raw).toMatchObject({ sensorParcels: 0, sensorParcelsFresh24h: 0 })
  })
})
