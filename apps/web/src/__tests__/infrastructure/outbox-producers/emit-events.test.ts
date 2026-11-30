/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { emitEvent, emitEvents } from '@/infrastructure/db/outbox/emit-event'
import { emitNotificationsCreated } from '@/infrastructure/db/outbox/emit-notification-created'

const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?')
const fakeTx = (rows: unknown[]) => ({ $queryRaw: jest.fn().mockResolvedValue(rows) })

describe('emitEvents', () => {
  it('writes a batch of N rows in one statement, whatever N is', async () => {
    const tx = fakeTx(Array.from({ length: 500 }, (_, i) => ({ id: BigInt(i + 1) })))
    const rows = Array.from({ length: 500 }, (_, i) => ({ subject: `n${i}`, payload: { notification_id: `n${i}` } }))
    const ids = await emitEvents(tx as never, { topic: 'core.notification.created', htxCode: 'TC', rows })
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
    expect(ids).toHaveLength(500)
    expect(sqlOf(tx.$queryRaw.mock.calls[0])).toContain('unnest(')
  })

  it('emitNotificationsCreated passes the topic, the cooperative of the caller and one row per notification, never a membership lookup', async () => {
    const tx = { ...fakeTx([{ id: BigInt(1) }, { id: BigInt(2) }]), htxMembership: { findMany: jest.fn() } }
    await emitNotificationsCreated(tx as never, { htxCode: 'TC' }, [{ id: 'a', type: 'SYSTEM' }, { id: 'b', type: 'SYSTEM' }])
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
    const values = tx.$queryRaw.mock.calls[0].slice(1)
    expect(values).toEqual(['core.notification.created', 'TC', ['a', 'b'], [JSON.stringify({ notification_id: 'a', type: 'SYSTEM' }), JSON.stringify({ notification_id: 'b', type: 'SYSTEM' })]])
    expect(tx.htxMembership.findMany).not.toHaveBeenCalled()
  })

  it('an empty batch writes nothing', async () => {
    const tx = fakeTx([])
    expect(await emitEvents(tx as never, { topic: 'core.notification.created', htxCode: 'TC', rows: [] })).toEqual([])
    expect(tx.$queryRaw).not.toHaveBeenCalled()
  })

  it('throws when the statement returns fewer rows than were sent (an htxProfileId that matches no profile)', async () => {
    await expect(emitEvent(fakeTx([]) as never, { topic: 'tea.lot.created', htxProfileId: 'missing' })).rejects.toThrow(/no event|profile/i)
  })
})
