/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaLeafPriceRepository } from '@/infrastructure/db/weighing/PrismaLeafPriceRepository'

jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { leafGrade: { findMany: jest.fn() }, dailyLeafPrice: { findMany: jest.fn() } },
}))

const grade = (id: string, name: string, sort_order: number) => ({ id, name, sort_order, active: true, htx_profile_id: 'htx-tc' })

describe('PrismaLeafPriceRepository.pricesFor carry-forward', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(prisma.leafGrade.findMany as jest.Mock).mockResolvedValue([grade('g1', 'Búp 1', 1), grade('g2', 'Búp 2', 2)])
  })

  it('on Monday after an idle Sunday, a grade keeps its latest prior price and date, and today stays unpublished', async () => {
    ;(prisma.dailyLeafPrice.findMany as jest.Mock).mockImplementation(({ where }) =>
      Promise.resolve(where.price_date.lt ? [{ grade_id: 'g1', price_vnd_per_kg: 45000, price_date: new Date('2026-11-27T00:00:00Z') }] : [])
    )

    const result = await new PrismaLeafPriceRepository().pricesFor('htx-tc', '2026-11-30')

    expect(result.prices).toEqual([
      { grade_id: 'g1', grade_name: 'Búp 1', price_vnd_per_kg: null, yesterday_vnd_per_kg: 45000, prior_date: '2026-11-27' },
      { grade_id: 'g2', grade_name: 'Búp 2', price_vnd_per_kg: null, yesterday_vnd_per_kg: null, prior_date: null },
    ])
    expect(prisma.dailyLeafPrice.findMany).toHaveBeenCalledWith({
      where: { htx_profile_id: 'htx-tc', price_date: { lt: new Date('2026-11-30T00:00:00Z') } },
      orderBy: { price_date: 'desc' },
      distinct: ['grade_id'],
    })
  })
})
