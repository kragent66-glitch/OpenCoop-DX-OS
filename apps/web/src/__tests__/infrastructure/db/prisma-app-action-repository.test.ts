/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaAppActionRepository } from '@/infrastructure/db/agent/PrismaAppActionRepository'

jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { $queryRaw: jest.fn(), $transaction: jest.fn() } }))

const queryRaw = prisma.$queryRaw as unknown as jest.Mock
const transaction = prisma.$transaction as unknown as jest.Mock

describe('PrismaAppActionRepository.listAgentApps', () => {
  beforeEach(() => queryRaw.mockReset())

  test('maps the rows to app records', async () => {
    queryRaw.mockResolvedValue([{ app_id: 'tea-shop', agent: { actions: [] }, htx_codes: ['TC', 'LB'] }])
    await expect(new PrismaAppActionRepository().listAgentApps()).resolves.toEqual([
      { appId: 'tea-shop', agent: { actions: [] }, htxCodes: ['TC', 'LB'] },
    ])
  })

  test('an app with a pack is named for the cooperatives that have the pack, not for *', async () => {
    queryRaw.mockResolvedValue([])
    await new PrismaAppActionRepository().listAgentApps()
    const text = (queryRaw.mock.calls[0][0] as string[]).join('?')
    expect(text).toContain("a.manifest ->> 'pack' IS NULL")
    expect(text).toContain("a.manifest ->> 'pack' = ANY(p.enabled_packs)")
    expect(text).toContain("e2.htx_code IN (p.htx_code, '*')")
  })

  test('expireOrphaned treats an app whose pack the cooperative lacks as disabled', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1), $queryRaw: jest.fn().mockResolvedValue([{ id: 'e1' }]) }
    transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run(tx))
    await expect(new PrismaAppActionRepository().expireOrphaned()).resolves.toBe(1)
    const text = (tx.$queryRaw.mock.calls[0][0] as string[]).join('?')
    expect(text).toContain("a.manifest ->> 'pack' IS NULL")
    expect(text).toContain("a.manifest ->> 'pack' = ANY(h.enabled_packs)")
    expect(text).toContain('h.htx_code = p.htx_code')
  })
})
