/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaAppAuditRepository } from '@/infrastructure/db/apps/PrismaAppAuditRepository'

const mockTx = { $executeRaw: jest.fn(), $queryRaw: jest.fn() }
const mockQueryRaw = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockTx)), $queryRaw: (...a: unknown[]) => mockQueryRaw(...a) },
}))
const mockChain = jest.fn()
jest.mock('@/infrastructure/db/repositories/prisma-lot-verification-repository', () => ({
  PrismaLotVerificationRepository: jest.fn().mockImplementation(() => ({ firstBrokenEventId: () => mockChain() })),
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

describe('PrismaAppAuditRepository.list', () => {
  const row = (id: string) => ({
    id, op: 'TANK_CLEANED', row_id: 'sample_tank:T1', details: { by: 'ca' }, actor: 'app:db-app',
    occurred_at: at, hash: HASH, prev_hash: 'cd'.repeat(32),
  })
  const ctx = { appId: 'db-app', htxCode: 'TC' }

  test('filters by source, subject and htx_code as bound parameters, newest first, and maps the rows', async () => {
    mockQueryRaw.mockResolvedValueOnce([row('42'), row('41')])
    mockChain.mockResolvedValueOnce(true)
    const out = await new PrismaAppAuditRepository().list(ctx, 'sample_tank:T1', 7)

    const [strings, ...params] = mockQueryRaw.mock.calls[0]
    const sql = strings.join('?')
    expect(sql).toContain('FROM audit.events e')
    expect(sql).toContain('e.source = ?')
    expect(sql).toContain('e.row_id = ?')
    expect(sql).toContain("e.new_data->>'htx_code' = ?")
    expect(sql).toContain('ORDER BY e.id DESC')
    expect(sql).toContain('LIMIT ?')
    expect(params).toEqual(['app:db-app', 'sample_tank:T1', 'TC', 7])
    expect(out.events.map((e) => e.eventId)).toEqual(['42', '41'])
    expect(out.events[0]).toEqual({
      eventId: '42', op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { by: 'ca' }, actor: 'app:db-app',
      recordedAt: at, eventHash: HASH, prevHash: 'cd'.repeat(32),
    })
  })

  test('chain_intact comes from the existing verifier: intact when the first bad event is none or after the newest listed', async () => {
    const repo = new PrismaAppAuditRepository()
    mockQueryRaw.mockResolvedValue([row('42'), row('41')])
    mockChain.mockResolvedValueOnce(null)
    expect((await repo.list(ctx, 's', 10)).chainIntact).toBe(true)
    expect(mockChain).toHaveBeenCalledTimes(1)
    for (const [bad, intact] of [['43', true], ['42', false], ['7', false]] as const) {
      let t = 0
      const fresh = new PrismaAppAuditRepository({ firstBrokenEventId: async () => bad }, () => (t += 1))
      expect((await fresh.list(ctx, 's', 10)).chainIntact).toBe(intact)
    }
  })

  test('the verdict is kept for 30 s and asked again after; a broken verdict is kept the same way', async () => {
    let now = 1_000
    const verifier = jest.fn().mockResolvedValue('41')
    const repo = new PrismaAppAuditRepository({ firstBrokenEventId: verifier }, () => now)
    mockQueryRaw.mockResolvedValue([row('42')])
    expect((await repo.list(ctx, 's', 10)).chainIntact).toBe(false)
    now += 29_999
    expect((await repo.list(ctx, 'other', 5)).chainIntact).toBe(false)
    expect(verifier).toHaveBeenCalledTimes(1)
    now += 1
    verifier.mockResolvedValue(null)
    expect((await repo.list(ctx, 's', 10)).chainIntact).toBe(true)
    expect(verifier).toHaveBeenCalledTimes(2)
  })

  test('only plugin events (no table_name) are listed', async () => {
    mockQueryRaw.mockResolvedValueOnce([])
    await new PrismaAppAuditRepository().list(ctx, 's', 10)
    expect(mockQueryRaw.mock.calls[0][0].join('?')).toContain('e.table_name IS NULL')
  })

  test('no events: an empty list, intact, and the verifier is not run', async () => {
    mockQueryRaw.mockResolvedValueOnce([])
    expect(await new PrismaAppAuditRepository().list(ctx, 's', 10)).toEqual({ events: [], chainIntact: true })
    expect(mockChain).not.toHaveBeenCalled()
  })
})
