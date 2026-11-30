/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaNotificationRepository } from '@/infrastructure/db/notification/prisma-notification-repository'
import { emitNotificationsCreated } from '@/infrastructure/db/outbox/emit-notification-created'

jest.mock('@/lib/sse-emitter', () => ({ sseEmitter: { emit: jest.fn() }, SSE_EVENTS: { NEW_NOTIFICATION: 'n' } }))
jest.mock('@/infrastructure/db/outbox/emit-notification-created', () => ({ emitNotificationsCreated: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = {
    notification: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'n1', type: data.type, recipient_id: data.recipient_id ?? null, htx_profile_id: data.htx_profile_id ?? null })),
      createManyAndReturn: jest.fn(async ({ data }: { data: Record<string, unknown>[] }) => data.map((d, i) => ({ id: `n${i + 1}`, type: d.type, recipient_id: d.recipient_id, htx_profile_id: null }))),
    },
  }
  return {
    prisma: {
      tx,
      parcel: { findUnique: jest.fn().mockResolvedValue({ household: { htx_profile_id: 'htx-1' } }) },
      $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
    },
  }
})

const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
const repo = new PrismaNotificationRepository()
const emit = emitNotificationsCreated as jest.Mock
beforeEach(() => emit.mockClear())

// The cooperative is the one of the write's own context, handed in by the caller: nothing is looked up from the recipients.
describe('core.notification.created', () => {
  it('a broadcast about a parcel names the cooperative of that parcel', async () => {
    await repo.broadcastDiseaseReport('Nguyen Van A', 'Bo tri', 'P-1')
    expect(emit).toHaveBeenCalledTimes(1)
    const [tx, owner, rows] = emit.mock.calls[0]
    expect(tx).toBe(prisma.tx)
    expect(owner).toEqual({ htxProfileId: 'htx-1' })
    expect(rows).toEqual([expect.objectContaining({ id: 'n1', type: 'DISEASE_REPORT' })])
  })

  it('a direct notification carries the cooperative its caller passes', async () => {
    await repo.sendDirectNotification('user-1', 'SYSTEM', 'Title', 'Body', undefined, { htxCode: 'TC' })
    expect(emit.mock.calls[0][1]).toEqual({ htxCode: 'TC' })
    expect(emit.mock.calls[0][2]).toHaveLength(1)
  })

  it('an announcement of N recipients is N rows handed over in one call, with the cooperative of the caller', async () => {
    await repo.broadcastAnnouncement('T', 'B', 'sender', ['u1', 'u2', 'u3'], { htxCode: 'TC' })
    expect(emit).toHaveBeenCalledTimes(1)
    const [tx, owner, rows] = emit.mock.calls[0]
    expect(tx).toBe(prisma.tx)
    expect(owner).toEqual({ htxCode: 'TC' })
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['n1', 'n2', 'n3'])
  })

  it('notifyRecipients does the same for the agent and the plugin notifier', async () => {
    await repo.notifyRecipients(['u1', 'u2'], { type: 'SYSTEM', title: 'T', body: 'B' }, { htxCode: 'LB' })
    expect(emit.mock.calls[0][1]).toEqual({ htxCode: 'LB' })
    expect(emit.mock.calls[0][2]).toHaveLength(2)
  })
})
