/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

const mockMembers = jest.fn()
const mockTxExec = jest.fn()
const mockTxQuery = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    htxMembership: { findMany: (args: unknown) => mockMembers(args) },
    $transaction: (fn: (tx: unknown) => unknown) => fn({ $executeRaw: mockTxExec, $queryRaw: mockTxQuery }),
  },
}))
jest.mock('@/infrastructure/db/notification/prisma-notification-repository', () => ({ PrismaNotificationRepository: jest.fn() }))
jest.mock('@/infrastructure/db/telegram/PrismaTelegramRepository', () => ({ PrismaTelegramRepository: jest.fn() }))

import { CoreAppNotifier } from '@/infrastructure/apps/CoreAppNotifier'

const ctx = { appId: 'hello-node', htxCode: 'TC', htxProfileId: 'htx-tc', manifest: { name: 'Trại tôm' } }
const base = { title: 'Bể T1 cạn nước', body: 'Mực nước 12 cm.', link: '/manager/apps/hello-node/t', channels: ['in_app', 'telegram'] as ('in_app' | 'telegram')[] }
const link = (userId: string, chatId: string, htxCode = 'TC') => ({ userId, chatId, htxCode })

const inApp = { notifyRecipients: jest.fn() }
const telegram = { userLinkRecipients: jest.fn(), activeUserLinkByUser: jest.fn(), enqueue: jest.fn() }
const notifier = () => new CoreAppNotifier(inApp as never, telegram as never)

beforeEach(() => {
  jest.clearAllMocks()
  mockTxQuery.mockResolvedValue([{ n: 0 }])
  mockMembers.mockResolvedValue([{ keycloak_user_id: 'u-1' }, { keycloak_user_id: 'u-2' }])
  telegram.userLinkRecipients.mockResolvedValue([link('u-1', '111'), link('u-9', '999')])
  telegram.activeUserLinkByUser.mockResolvedValue(null)
})

describe('CoreAppNotifier.send', () => {
  it('role audience: members of the context cooperative by role, in-app and a Telegram row for the linked ones only', async () => {
    const res = await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } })
    expect(mockMembers).toHaveBeenCalledWith({
      where: { htx_profile_id: 'htx-tc', roles: { hasSome: ['manager'] } }, select: { keycloak_user_id: true },
    })
    expect(inApp.notifyRecipients).toHaveBeenCalledWith(['u-1', 'u-2'], {
      type: 'SYSTEM', title: base.title, body: base.body, deepLinkUrl: base.link,
    }, { htxCode: 'TC' })
    expect(telegram.userLinkRecipients).toHaveBeenCalledWith('TC', ['farmer', 'officer', 'accountant', 'manager'])
    expect(telegram.enqueue).toHaveBeenCalledWith([
      { htxCode: 'TC', chatId: '111', op: 'send', text: '[Trại tôm] Bể T1 cạn nước\nMực nước 12 cm.', purpose: 'report' },
    ]) // u-9 has a link but is not a member of the cooperative
    expect(res).toEqual({ limited: false, queued: { in_app: 2, telegram: 1 } })
  })

  it('user audience: the membership query is limited to the cooperative, so a user of another one is dropped', async () => {
    mockMembers.mockResolvedValue([{ keycloak_user_id: 'u-1' }])
    telegram.activeUserLinkByUser.mockResolvedValue(link('u-1', '111'))
    const res = await notifier().send(ctx, { ...base, audience: { users: ['u-1', 'stranger'] } })
    expect(mockMembers.mock.calls[0][0].where).toEqual({ htx_profile_id: 'htx-tc', keycloak_user_id: { in: ['u-1', 'stranger'] } })
    expect(inApp.notifyRecipients.mock.calls[0][0]).toEqual(['u-1'])
    expect(telegram.activeUserLinkByUser).toHaveBeenCalledTimes(1)
    expect(res).toEqual({ limited: false, queued: { in_app: 1, telegram: 1 } })
  })

  it('a Telegram link of the member in another cooperative is not used', async () => {
    telegram.activeUserLinkByUser.mockResolvedValue(link('u-1', '111', 'LB'))
    const res = await notifier().send(ctx, { ...base, audience: { users: ['u-1'] } })
    expect(res).toMatchObject({ queued: { telegram: 0 } })
    expect(telegram.enqueue).toHaveBeenCalledWith([])
  })

  it('no Telegram link in the cooperative: telegram 0 and the call still succeeds', async () => {
    telegram.userLinkRecipients.mockResolvedValue([])
    expect(await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } })).toEqual({ limited: false, queued: { in_app: 2, telegram: 0 } })
  })

  it('a member of two roles linked to Telegram under the other one is still reached by a role audience', async () => {
    telegram.userLinkRecipients.mockResolvedValue([{ ...link('u-2', '222'), role: 'accountant' }])
    const res = await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } })
    expect(res).toEqual({ limited: false, queued: { in_app: 2, telegram: 1 } })
  })

  it('nobody to notify: 202 with zeros and no slot is taken', async () => {
    mockMembers.mockResolvedValue([])
    const res = await notifier().send(ctx, { ...base, audience: { users: ['stranger'] } })
    expect(res).toEqual({ limited: false, queued: { in_app: 0, telegram: 0 } })
    expect(mockTxExec).not.toHaveBeenCalled()
    expect(inApp.notifyRecipients).not.toHaveBeenCalled()
  })

  it('a Telegram failure after the in-app rows were written is not an error: telegram 0', async () => {
    telegram.enqueue.mockRejectedValue(new Error('db down'))
    const res = await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } })
    expect(inApp.notifyRecipients).toHaveBeenCalledTimes(1)
    expect(res).toEqual({ limited: false, queued: { in_app: 2, telegram: 0 } })
  })

  it('only the requested channels are used', async () => {
    const res = await notifier().send(ctx, { ...base, audience: { roles: ['manager'] }, channels: ['in_app'] })
    expect(telegram.userLinkRecipients).not.toHaveBeenCalled()
    expect(res).toEqual({ limited: false, queued: { in_app: 2, telegram: 0 } })
  })

  it('at the limit nothing is delivered and no row is inserted', async () => {
    mockTxQuery.mockResolvedValue([{ n: 30 }])
    expect(await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } })).toEqual({ limited: true })
    expect(inApp.notifyRecipients).not.toHaveBeenCalled()
    expect(telegram.enqueue).not.toHaveBeenCalled()
    expect(mockTxExec).toHaveBeenCalledTimes(1) // the advisory lock only
  })

  it('the care budget is its own key and its own limit: 120 an hour per cooperative, not the plugin 30', async () => {
    const budget = { scope: 'workflow-core', perHour: 120 }
    mockTxQuery.mockResolvedValue([{ n: 30 }])
    expect(await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } }, budget)).toMatchObject({ limited: false })
    expect(mockTxExec.mock.calls[0].slice(1)[0]).toBe('app-notify:workflow-core:TC')
    expect(mockTxExec.mock.calls[1].slice(1)[0]).toBe('workflow-core')
    mockTxQuery.mockResolvedValue([{ n: 120 }])
    expect(await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } }, budget)).toEqual({ limited: true })
  })

  it('takes the advisory lock, then counts, then inserts, inside one transaction', async () => {
    await notifier().send(ctx, { ...base, audience: { roles: ['manager'] } })
    expect(mockTxExec).toHaveBeenCalledTimes(2) // lock, insert
    expect(mockTxExec.mock.calls[0][0].join('?')).toContain('pg_advisory_xact_lock')
    expect(mockTxExec.mock.calls[1][0].join('?')).toContain('INSERT INTO platform.app_notifications')
    expect(mockTxExec.mock.calls[0].slice(1)[0]).toBe('app-notify:hello-node:TC')
  })
})

describe('CoreAppNotifier.send on the zalo channel', () => {
  const zalo = { activeLinksByUsers: jest.fn(), enqueue: jest.fn() }
  const withZalo = () => new CoreAppNotifier(inApp as never, telegram as never, zalo as never)
  const zaloBase = { ...base, channels: ['zalo'] as ('in_app' | 'telegram' | 'zalo')[] }

  beforeEach(() => {
    zalo.enqueue.mockResolvedValue(undefined)
    zalo.activeLinksByUsers.mockResolvedValue([{ userId: 'u-1', zaloUserId: 'z-1', htxCode: 'TC' }, { userId: 'u-2', zaloUserId: 'z-2', htxCode: 'LB' }])
  })

  it('reaches only linked members of this cooperative, as plugin_notify rows, under the same rate slot', async () => {
    const res = await withZalo().send(ctx, { ...zaloBase, audience: { roles: ['manager'] } })
    expect(zalo.activeLinksByUsers).toHaveBeenCalledWith(['u-1', 'u-2'])
    expect(zalo.enqueue).toHaveBeenCalledWith([
      { htxCode: 'TC', zaloUserId: 'z-1', kind: 'plugin_notify', text: '[Trại tôm] Bể T1 cạn nước\nMực nước 12 cm.' },
    ])
    expect(mockTxExec).toHaveBeenCalledTimes(2) // lock and slot of the 30-an-hour limit, the same as the other channels
    expect(res).toEqual({ limited: false, queued: { in_app: 0, telegram: 0, zalo: 1 } })
    expect(inApp.notifyRecipients).not.toHaveBeenCalled()
    expect(telegram.enqueue).not.toHaveBeenCalled()
  })

  it('with nobody linked nothing is queued', async () => {
    zalo.activeLinksByUsers.mockResolvedValue([])
    const res = await withZalo().send(ctx, { ...zaloBase, audience: { roles: ['manager'] } })
    expect(zalo.enqueue).not.toHaveBeenCalled()
    expect(res).toMatchObject({ limited: false, queued: { zalo: 0 } })
  })

  it('a failing queue does not fail the call', async () => {
    zalo.enqueue.mockRejectedValue(new Error('db'))
    expect(await withZalo().send(ctx, { ...zaloBase, channels: ['in_app', 'zalo'], audience: { roles: ['manager'] } })).toMatchObject({ limited: false, queued: { in_app: 2, zalo: 0 } })
  })

  it('the limit answers before anything is queued', async () => {
    mockTxQuery.mockResolvedValue([{ n: 30 }])
    expect(await withZalo().send(ctx, { ...zaloBase, audience: { roles: ['manager'] } })).toEqual({ limited: true })
    expect(zalo.enqueue).not.toHaveBeenCalled()
  })

  it('nobody to notify still answers zalo: 0 when the channel was asked for', async () => {
    mockMembers.mockResolvedValue([])
    expect(await withZalo().send(ctx, { ...zaloBase, channels: ['in_app', 'zalo'], audience: { roles: ['manager'] } })).toEqual({ limited: false, queued: { in_app: 0, telegram: 0, zalo: 0 } })
    expect(await withZalo().send(ctx, { ...base, audience: { roles: ['manager'] } })).toEqual({ limited: false, queued: { in_app: 0, telegram: 0 } })
  })
})
