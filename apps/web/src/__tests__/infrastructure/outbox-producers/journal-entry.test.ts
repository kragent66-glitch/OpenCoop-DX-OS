/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaJournalRepository } from '@/infrastructure/db/journal/PrismaJournalRepository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/lib/sse-emitter', () => ({ sseEmitter: { emit: jest.fn() }, SSE_EVENTS: { NEW_NOTIFICATION: 'n' } }))
jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/outbox/emit-notification-created', () => ({ emitNotificationsCreated: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    parcelCropCycle: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
    journalEntry: { create: jest.fn(async () => ({ id: 'j1', status: 'PENDING_APPROVAL', parcel_id: 'parcel-9', activity_type: 'SPRAYING', parcel: {}, activities: [] })) },
    parcel: { findUnique: jest.fn().mockResolvedValue({ parcel_code: 'P-1', household_id: 'h1', household: { htx_profile_id: 'htx-1' } }), update: jest.fn() },
    notification: { create: jest.fn().mockResolvedValue({ recipient_id: null }) },
  }
  return {
    prisma: {
      tx,
      weatherCache: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
    },
  }
})

it('emits tea.journal_entry.created in the transaction of the entry, for the cooperative of its parcel, with no free text', async () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
  await new PrismaJournalRepository().create({
    parcel_id: 'parcel-9',
    entry_date: new Date('2026-11-28'),
    activity_type: 'SPRAYING',
    performed_by: 'Nguyen Van A',
    submitted_by_id: 'u1',
    submitted_role: 'FARMER',
    observation: 'free text that must not leave',
    activities: [{ activity_type: 'SPRAYING', product_name: 'X', withdrawal_days: 14 }],
  })
  expect(emitEvent).toHaveBeenCalledTimes(1)
  const [tx, event] = (emitEvent as jest.Mock).mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual({
    topic: 'tea.journal_entry.created',
    htxProfileId: 'htx-1',
    subject: 'j1',
    payload: { entry_id: 'j1', parcel_id: 'parcel-9', activity_type: 'SPRAYING', status: 'PENDING_APPROVAL' },
  })
})

describe('a draft that becomes a recorded entry (the draft spraying of a disease review, confirmed by the farmer)', () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: Record<string, any> } }
  const entry = { id: 'j1', parcel_id: 'parcel-9', activity_type: 'SPRAYING', status: 'PENDING_APPROVAL', submitted_role: 'OFFICER', performed_by: 'x', submitted_by_id: 'u1', entry_date: new Date('2026-11-28'), activities: [], parcel: {} }
  const with_ = (status: string) => {
    prisma.tx.journalEntry.findUnique = jest.fn().mockResolvedValue({ parcel_id: 'parcel-9', entry_date: new Date('2026-11-28'), activity_type: 'SPRAYING', status })
    prisma.tx.journalEntry.update = jest.fn().mockResolvedValue(entry)
  }
  beforeEach(() => (emitEvent as jest.Mock).mockClear())

  it('emits tea.journal_entry.created once, in the update transaction, when a DRAFT is resubmitted', async () => {
    with_('DRAFT')
    await new PrismaJournalRepository().update('j1', {}, true)
    expect(emitEvent).toHaveBeenCalledTimes(1)
    const [tx, event] = (emitEvent as jest.Mock).mock.calls[0]
    expect(tx).toBe(prisma.tx)
    expect(event).toEqual({
      topic: 'tea.journal_entry.created', htxProfileId: 'htx-1', subject: 'j1',
      payload: { entry_id: 'j1', parcel_id: 'parcel-9', activity_type: 'SPRAYING', status: 'PENDING_APPROVAL' },
    })
  })

  it('emits nothing when an entry returned for changes is resubmitted (it was recorded before)', async () => {
    with_('REQUEST_CHANGES')
    await new PrismaJournalRepository().update('j1', {}, true)
    expect(emitEvent).not.toHaveBeenCalled()
  })

  it('emits nothing for an edit that does not resubmit', async () => {
    with_('DRAFT')
    await new PrismaJournalRepository().update('j1', { observation: 'note' })
    expect(emitEvent).not.toHaveBeenCalled()
  })
})
