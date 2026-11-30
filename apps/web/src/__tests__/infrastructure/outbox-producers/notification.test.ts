/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaNotificationRepository } from '@/infrastructure/db/notification/prisma-notification-repository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/lib/sse-emitter', () => ({ sseEmitter: { emit: jest.fn() }, SSE_EVENTS: { NEW_NOTIFICATION: 'n' } }))
jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = {
    notification: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'n1', type: data.type, recipient_id: data.recipient_id ?? null, htx_profile_id: data.htx_profile_id ?? null })),
      createManyAndReturn: jest.fn(async ({ data }: { data: Record<string, unknown>[] }) =>
        data.map((d, i) => ({ id: `n${i + 1}`, type: d.type, recipient_id: d.recipient_id, htx_profile_id: null }))),
    },
    htxMembership: { findMany: jest.fn() },
  }
  return {
    prisma: {
      tx,
      parcel: { findUnique: jest.fn().mockResolvedValue({ household: { htx_profile_id: 'htx-1' } }) },
      $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
    },
  }
})

const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: { htxMembership: { findMany: jest.Mock } } } }
const repo = new PrismaNotificationRepository()
const emit = emitEvent as jest.Mock

beforeEach(() => { emit.mockClear(); prisma.tx.htxMembership.findMany.mockReset() })

describe('core.notification.created', () => {
  it('a broadcast names its cooperative and carries the notification id and type only', async () => {
    await repo.broadcastDiseaseReport('Nguyen Van A', 'Bo tri', 'P-1')
    expect(emit).toHaveBeenCalledTimes(1)
    const [tx, event] = emit.mock.calls[0]
    expect(tx).toBe(prisma.tx)
    expect(event).toEqual({ topic: 'core.notification.created', htxProfileId: 'htx-1', subject: 'n1', payload: { notification_id: 'n1', type: 'DISEASE_REPORT' } })
  })

  it('a direct notification belongs to the one cooperative its recipient is a member of', async () => {
    prisma.tx.htxMembership.findMany.mockResolvedValue([{ htx_profile_id: 'htx-7' }])
    await repo.sendDirectNotification('user-1', 'SYSTEM', 'Title', 'Body')
    expect(emit.mock.calls[0][1]).toEqual({ topic: 'core.notification.created', htxProfileId: 'htx-7', subject: 'n1', payload: { notification_id: 'n1', type: 'SYSTEM' } })
  })

  it('a recipient of two cooperatives gives a system-wide event, not a guess', async () => {
    prisma.tx.htxMembership.findMany.mockResolvedValue([{ htx_profile_id: 'a' }, { htx_profile_id: 'b' }])
    await repo.sendDirectNotification('user-1', 'SYSTEM', 'Title', 'Body')
    expect(emit.mock.calls[0][1]).toMatchObject({ htxCode: null })
  })

  it('one event per recipient row when many are written at once, each in the same transaction', async () => {
    prisma.tx.htxMembership.findMany.mockResolvedValue([{ htx_profile_id: 'htx-7' }])
    await repo.notifyRecipients(['u1', 'u2'], { type: 'SYSTEM', title: 'T', body: 'B' })
    expect(emit).toHaveBeenCalledTimes(2)
    expect(emit.mock.calls.map(([, e]) => e.subject)).toEqual(['n1', 'n2'])
    expect(emit.mock.calls.every(([tx]) => tx === prisma.tx)).toBe(true)
  })
})
