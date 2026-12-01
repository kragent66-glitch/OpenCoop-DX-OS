/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { TELEGRAM_TEXT } from '@/application/telegram/messages'
import { TelegramUpdateHandler, type TelegramUpdateHandlerDeps, type TelegramUpdateInput } from '@/application/telegram/TelegramUpdateHandler'
import type { TelegramLink, TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'

const NOW = new Date('2026-12-02T03:00:00Z')

function build(linked = false) {
  const link = { id: 'l1', kind: 'user', userId: 'u1', userName: 'Quản lý', role: 'manager', htxCode: 'TC', telegramUserId: '42', chatId: '42', linkedAt: NOW } as TelegramLink
  const repo = {
    markUpdateSeen: jest.fn(async () => true),
    forgetUpdate: jest.fn(async () => undefined),
    activeUserLinkByTelegramUser: jest.fn(async () => (linked ? link : null)),
    consumeLinkCode: jest.fn(async () => null),
    activeConversation: jest.fn(async () => null),
    countRecentUpdates: jest.fn(async () => 0),
  }
  const care = { start: jest.fn(), route: jest.fn(async () => ({ handled: false }) as { handled: boolean; reply?: string; htxCode?: string }) }
  const handler = new TelegramUpdateHandler({
    repo: repo as unknown as TelegramRepository,
    proposals: { findById: jest.fn() },
    roles: { read: jest.fn(async () => ({ roles: ['manager'], enabled: true, htxCode: 'TC' })) },
    notifier: { syncDecision: jest.fn() },
    decide: jest.fn() as never,
    htxProfileId: async () => 'p1',
    callbackKey: 'k',
    campaigns: {} as never,
    chat: { tools: [], actions: [], photos: {} as never, requests: {} as never, householdId: async () => null, proposalMessages: async () => [] },
    care,
    now: () => NOW,
  } as unknown as TelegramUpdateHandlerDeps)
  return { handler, repo, care }
}
let id = 1
const msg = (text: string, from = 42): TelegramUpdateInput => ({ update_id: ++id, message: { chat: { id: from, type: 'private' }, from: { id: from }, text } })

describe('Telegram care entry', () => {
  it('/start shop_<HTX> from an unlinked sender opens the session and sends the greeting', async () => {
    const { handler, care } = build()
    care.start.mockResolvedValue({ htxCode: 'TC', text: 'Chào bạn, HTX Thử đây.' })
    const res = await handler.handle(msg('/start shop_tc'))
    expect(care.start).toHaveBeenCalledWith('telegram', 'tc', '42')
    expect(res.replies).toEqual([{ op: 'send', chat_id: 42, text: 'Chào bạn, HTX Thử đây.' }])
  })

  it('an unknown or disabled cooperative says the HTX has not opened Telegram advice, never "invalid code"', async () => {
    const { handler, care } = build()
    care.start.mockResolvedValue(null)
    const res = await handler.handle(msg('/start shop_NOPE'))
    expect(res.replies[0].text).toBe('HTX này chưa mở tư vấn qua Telegram.')
    expect(res.replies[0].text).not.toBe(TELEGRAM_TEXT.invalidCode)
  })

  it('a linked member sending the link is told to use another account, and never reaches the care path', async () => {
    const { handler, care } = build(true)
    const res = await handler.handle(msg('/start shop_TC'))
    expect(care.start).not.toHaveBeenCalled()
    expect(res.replies[0].text).toMatch(/liên kết với tài khoản làm việc/)
    expect(res.replies[0].text).toMatch(/tài khoản Telegram khác/)
  })

  it('a plain /start code (not shop_) is still a link code for everyone', async () => {
    const { handler, care } = build()
    const res = await handler.handle(msg('/start abcDEF123'))
    expect(care.start).not.toHaveBeenCalled()
    expect(res.replies[0].text).toBe(TELEGRAM_TEXT.invalidCode)
  })

  it('a later message of an unlinked sender with a live session goes to that session', async () => {
    const { handler, care } = build()
    care.route.mockResolvedValue({ handled: true })
    const res = await handler.handle(msg('giá chè bao nhiêu?'))
    expect(care.route).toHaveBeenCalledWith('telegram', '42', 'giá chè bao nhiêu?')
    expect(res.replies).toEqual([])
  })

  it('a linked member\'s message never reaches the care route', async () => {
    const { handler, care } = build(true)
    await handler.handle(msg('xin chào')).catch(() => undefined)
    expect(care.route).not.toHaveBeenCalled()
  })

  it('a customer whose cooperative turned care off gets the notice once', async () => {
    const { handler, care } = build()
    care.route.mockResolvedValue({ handled: true, reply: 'HTX tạm ngừng tư vấn qua đây, mời liên hệ 0912 345 678.' })
    const res = await handler.handle(msg('còn hàng không?'))
    expect(res.replies).toEqual([{ op: 'send', chat_id: 42, text: 'HTX tạm ngừng tư vấn qua đây, mời liên hệ 0912 345 678.' }])
  })

  it('an unlinked sender with no live session is told how to enter from the shop page or QR page', async () => {
    const { handler } = build()
    const res = await handler.handle(msg('xin chào'))
    expect(res.replies).toHaveLength(1)
    expect(res.replies[0].text).toContain(TELEGRAM_TEXT.notLinked)
    expect(res.replies[0].text).toMatch(/trang cửa hàng/)
    expect(res.replies[0].text).toMatch(/QR/)
  })

  it('a command from an unlinked sender gets no hint (only plain text does)', async () => {
    const { handler } = build()
    expect((await handler.handle(msg('/huy'))).replies).toEqual([])
  })
})
