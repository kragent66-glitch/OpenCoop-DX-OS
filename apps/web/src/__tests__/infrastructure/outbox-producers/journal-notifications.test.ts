/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaJournalRepository } from '@/infrastructure/db/journal/PrismaJournalRepository'
import { emitNotificationsCreated } from '@/infrastructure/db/outbox/emit-notification-created'

jest.mock('@/lib/sse-emitter', () => ({ sseEmitter: { emit: jest.fn() }, SSE_EVENTS: { NEW_NOTIFICATION: 'n' } }))
jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/outbox/emit-notification-created', () => ({ emitNotificationsCreated: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const parcel = { parcel_code: 'P-1', household_id: 'h1', household: { keycloak_user_id: 'farmer-1', htx_profile_id: 'htx-1' } }
  const entry = { id: 'j1', status: 'PENDING_APPROVAL', submitted_role: 'FARMER', submitted_by_id: 'farmer-1', activity_type: 'SPRAYING', parcel_id: 'p1', entry_date: new Date(), cycle_id: null, parcel }
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
    parcel: { findUnique: jest.fn().mockResolvedValue(parcel), update: jest.fn() },
    parcelCropCycle: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() },
    journalEntry: { findUnique: jest.fn().mockResolvedValue(entry), updateMany: jest.fn().mockResolvedValue({ count: 1 }), delete: jest.fn(), create: jest.fn().mockResolvedValue(entry) },
    notification: { create: jest.fn().mockResolvedValue({ id: 'n1', type: 'X', recipient_id: 'farmer-1', htx_profile_id: 'htx-1' }) },
  }
  return { prisma: { tx, weatherCache: { findFirst: jest.fn().mockResolvedValue(null) }, $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)) } }
})

const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
const emit = emitNotificationsCreated as jest.Mock
const repo = new PrismaJournalRepository()
beforeEach(() => emit.mockClear())

// Each site names the cooperative of the entry's own parcel and hands over exactly the one notification row it wrote.
const expectOne = () => {
  expect(emit).toHaveBeenCalledTimes(1)
  const [tx, owner, rows] = emit.mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(owner).toEqual({ htxProfileId: 'htx-1' })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ id: 'n1' })
}

it('create by a farmer (notifyOfficers)', async () => {
  await repo.create({
    parcel_id: 'parcel-9', entry_date: new Date('2026-11-28'), activity_type: 'SPRAYING', performed_by: 'A', submitted_by_id: 'u1', submitted_role: 'FARMER',
    activities: [{ activity_type: 'SPRAYING', product_name: 'X', withdrawal_days: 14 }],
  } as never)
  expectOne()
})

it('delete of a pending farmer entry (the withdrawal notice)', async () => {
  await repo.delete('j1')
  expectOne()
})

it('batchApprove: one event batch per approved farmer entry, with the cooperative of its parcel', async () => {
  const res = await repo.batchApprove(['j1'], 'officer-1')
  expect(res.approved).toBe(1)
  expectOne()
})

it('review (request changes)', async () => {
  await repo.review('j1', 'REQUEST_CHANGES', 'fix it', 'officer-1')
  expectOne()
})
