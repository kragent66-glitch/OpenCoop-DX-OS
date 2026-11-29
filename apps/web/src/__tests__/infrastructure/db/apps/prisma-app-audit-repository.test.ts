/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaAppAuditRepository } from '@/infrastructure/db/apps/PrismaAppAuditRepository'

const mockTx = { $executeRaw: jest.fn(), $queryRaw: jest.fn() }
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockTx)) },
}))

const HASH = 'ab'.repeat(32)
const at = new Date('2026-11-30T03:00:00.000Z')

beforeEach(() => {
  jest.clearAllMocks()
  mockTx.$queryRaw.mockResolvedValueOnce([{ id: '41' }]).mockResolvedValueOnce([{ hash: HASH, occurred_at: at }])
})

describe('PrismaAppAuditRepository', () => {
  test('records source app:<id>, the context actor and htx_code, in one transaction', async () => {
    const ctx = { appId: 'db-app', htxCode: 'TC', actor: 'app:db-app' }
    const receipt = await new PrismaAppAuditRepository().record(ctx, {
      op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { by: 'ca sáng' },
    })

    expect(receipt).toEqual({ eventId: '41', eventHash: HASH, recordedAt: at })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    const [actorSql, actor] = mockTx.$executeRaw.mock.calls[0]
    expect(actorSql.join('?')).toContain("set_config('dxos.actor'")
    expect(actor).toBe('app:db-app')
    const [recordSql, source, op, subject, newData] = mockTx.$queryRaw.mock.calls[0]
    expect(recordSql.join('?')).toContain('audit.record_event')
    expect([source, op, subject]).toEqual(['app:db-app', 'TANK_CLEANED', 'sample_tank:T1'])
    expect(JSON.parse(newData)).toEqual({ htx_code: 'TC', details: { by: 'ca sáng' } })
    expect(mockTx.$queryRaw.mock.calls[1][0].join('?')).toContain('audit.events')
  })

  test('an htx_code inside details stays inside details and never replaces the context htx_code', async () => {
    const ctx = { appId: 'db-app', htxCode: 'TC', actor: 'user:u-1' }
    await new PrismaAppAuditRepository().record(ctx, { op: 'TANK_CLEANED', subject: 's', details: { htx_code: 'LB' } })
    expect(JSON.parse(mockTx.$queryRaw.mock.calls[0][4])).toEqual({ htx_code: 'TC', details: { htx_code: 'LB' } })
    expect(mockTx.$executeRaw.mock.calls[0][1]).toBe('user:u-1')
  })
})
