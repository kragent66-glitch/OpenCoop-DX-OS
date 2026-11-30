/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaBatchRepository } from '@/infrastructure/db/processing/PrismaBatchRepository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = {
    $executeRaw: jest.fn(),
    processingBatch: { update: jest.fn(async () => ({ id: 'b1', htx_profile_id: 'htx-1', batch_code: 'TC-CHE-20261130-01', out_of_band: true })) },
  }
  return { prisma: { tx, $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)) } }
})

it('emits tea.batch.closed in the transaction that finishes the batch, with the code and the band flag, no weights', async () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
  await new PrismaBatchRepository().inTransaction({ htxProfileId: 'htx-1', htxCode: 'TC', actorId: 'u1' }, (unit) =>
    unit.finish('b1', { freshKg: 100, dryKg: 22, ratio: 0.22, outOfBand: true, deviationNote: 'note', userId: 'u1', at: new Date() } as never),
  )
  expect(emitEvent).toHaveBeenCalledTimes(1)
  const [tx, event] = (emitEvent as jest.Mock).mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual({
    topic: 'tea.batch.closed',
    htxProfileId: 'htx-1',
    subject: 'b1',
    payload: { batch_id: 'b1', batch_code: 'TC-CHE-20261130-01', out_of_band: true },
  })
})
