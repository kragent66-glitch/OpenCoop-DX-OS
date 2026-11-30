/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaLotFromBatchesRepository } from '@/infrastructure/db/processing/PrismaLotFromBatchesRepository'
import { PrismaLotRepository } from '@/infrastructure/db/lot/PrismaLotRepository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const lotRow = {
    id: 'l1', lot_code: 'TC-CHE-20261130-001', commodity: 'Chè', harvest_date: new Date(), estimated_weight_kg: 5, actual_weight_kg: null,
    status: 'READY', created_at: new Date(), lot_parcels: [{}], htx_profile_id: 'htx-1',
  }
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ n: 1 }]),
    lot: { create: jest.fn(async () => lotRow), findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
  }
  return {
    prisma: {
      tx,
      htxProfile: { findUnique: jest.fn().mockResolvedValue({ htx_code: 'TC' }) },
      parcelCropCycle: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
    },
  }
})

const expectedEvent = {
  topic: 'tea.lot.created',
  htxProfileId: 'htx-1',
  subject: 'l1',
  payload: { lot_id: 'l1', lot_code: 'TC-CHE-20261130-001', status: 'READY' },
}

beforeEach(() => (emitEvent as jest.Mock).mockClear())

it('a lot made from batches emits tea.lot.created in its transaction, with no buyer, destination or weight', async () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
  await new PrismaLotFromBatchesRepository().inTransaction({ actorId: 'u1' }, (unit) =>
    unit.createLot({
      htxCode: 'TC', htxProfileId: 'htx-1', harvestDay: '2026-11-30', grade: 'DINH', gradeLabel: 'Đinh', totalKg: 5, packagingType: null,
      destination: 'secret buyer place', buyerName: 'secret buyer', createdById: 'u1', parcelLines: [], sources: [],
    } as never),
  )
  expect(emitEvent).toHaveBeenCalledTimes(1)
  const [tx, event] = (emitEvent as jest.Mock).mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual(expectedEvent)
})

it('a lot made directly emits the same event in its transaction', async () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
  await new PrismaLotRepository().create({
    htx_profile_id: 'htx-1', commodity: 'Chè', harvest_date: new Date('2026-11-30'), parcel_ids: [], created_by_id: 'u1',
    buyer_name: 'secret buyer',
  } as never)
  expect(emitEvent).toHaveBeenCalledTimes(1)
  const [tx, event] = (emitEvent as jest.Mock).mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual(expectedEvent)
})
