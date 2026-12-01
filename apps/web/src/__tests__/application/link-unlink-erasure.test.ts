/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { TelegramLinkService } from '@/application/telegram/TelegramLinkService'
import { ZaloLinkService } from '@/application/zalo/ZaloLinkService'

describe('unlinking erases the raw chat messages of the member', () => {
  it('Telegram: the web unlink erases by user id after the link is gone', async () => {
    const order: string[] = []
    const repo = { unlinkUser: jest.fn(async () => (order.push('unlink'), 1)) }
    const sessions = { eraseForUser: jest.fn(async () => (order.push('erase'), 4)) }
    await new TelegramLinkService(repo as never, { healthStatus: jest.fn() } as never, undefined, sessions).unlink('u-1')
    expect(sessions.eraseForUser).toHaveBeenCalledWith('telegram', { userId: 'u-1' })
    expect(order).toEqual(['unlink', 'erase'])
  })

  it('Zalo: the web unlink erases by user id, also when there was nothing linked', async () => {
    const repo = { unlinkUser: jest.fn(async () => 0) }
    const sessions = { eraseForUser: jest.fn(async () => 0) }
    expect(await new ZaloLinkService(repo as never, undefined, sessions).unlink('u-1')).toBe(false)
    expect(sessions.eraseForUser).toHaveBeenCalledWith('zalo', { userId: 'u-1' })
  })

  it('an erasure failure never undoes the unlink', async () => {
    const repo = { unlinkUser: jest.fn(async () => 1) }
    const sessions = { eraseForUser: jest.fn(async () => { throw new Error('db down') }) }
    expect(await new ZaloLinkService(repo as never, undefined, sessions).unlink('u-1')).toBe(true)
  })
})
