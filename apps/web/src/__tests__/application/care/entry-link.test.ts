/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { careEntryLink } from '@/application/care/entry-link'

const isCareEnabled = jest.fn()
jest.mock('@/infrastructure/db/agent/PostgresCareRequestRepository', () => ({
  PostgresCareRequestRepository: jest.fn().mockImplementation(() => ({ isCareEnabled: (...a: unknown[]) => isCareEnabled(...a) })),
}))

const saved = process.env.TELEGRAM_BOT_USERNAME
afterEach(() => {
  jest.clearAllMocks()
  if (saved === undefined) delete process.env.TELEGRAM_BOT_USERNAME
  else process.env.TELEGRAM_BOT_USERNAME = saved
})

describe('careEntryLink', () => {
  it('is the bot deep link when care is enabled for the cooperative', async () => {
    process.env.TELEGRAM_BOT_USERNAME = 'OpenCoopBot'
    isCareEnabled.mockResolvedValue(true)
    expect(await careEntryLink('TC')).toBe('https://t.me/OpenCoopBot?start=shop_TC')
    expect(isCareEnabled).toHaveBeenCalledWith('TC')
  })

  it('is null when care is off, when the bot is not configured, and when the lookup fails', async () => {
    process.env.TELEGRAM_BOT_USERNAME = 'OpenCoopBot'
    isCareEnabled.mockResolvedValue(false)
    expect(await careEntryLink('TC')).toBeNull()
    isCareEnabled.mockRejectedValue(new Error('db'))
    expect(await careEntryLink('TC')).toBeNull()
    delete process.env.TELEGRAM_BOT_USERNAME
    isCareEnabled.mockResolvedValue(true)
    expect(await careEntryLink('TC')).toBeNull()
  })

  it('refuses a bot name or cooperative code that would not fit a Telegram link', async () => {
    isCareEnabled.mockResolvedValue(true)
    process.env.TELEGRAM_BOT_USERNAME = 'evil.com/x'
    expect(await careEntryLink('TC')).toBeNull()
    process.env.TELEGRAM_BOT_USERNAME = 'OpenCoopBot'
    expect(await careEntryLink('a b')).toBeNull()
  })
})
