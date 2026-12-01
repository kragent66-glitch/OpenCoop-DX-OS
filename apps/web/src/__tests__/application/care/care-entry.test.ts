/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CareEntry } from '@/application/care/CareEntry'
import type { ChatSession } from '@/domain/agent/chat-session'

type Sess = Pick<ChatSession, 'id' | 'htxCode' | 'channel' | 'externalUserId' | 'status'> & { entered: number }

/** In-memory sessions with the one rule the repository enforces: a live session (open or handed_off) is resumed, never duplicated. */
function setup(opts: { known?: string[]; enabled?: string[]; phone?: string | null; failOptOut?: boolean } = {}) {
  const store: Sess[] = []
  let tick = 0
  const messages: { sessionId: string; text: string }[] = []
  const sessions = {
    openCareSession: jest.fn(async (htxCode: string, channel: 'telegram' | 'zalo', externalUserId: string) => {
      let found = store.find((s) => s.htxCode === htxCode && s.channel === channel && s.externalUserId === externalUserId && s.status !== 'closed')
      if (!found) store.push((found = { id: `s${store.length + 1}`, htxCode, channel, externalUserId, status: 'open', entered: 0 }))
      found.entered = ++tick
      return found as unknown as ChatSession
    }),
    findLiveCareSession: jest.fn(async (channel: string, externalUserId: string) => {
      const live = store.filter((s) => s.channel === channel && s.externalUserId === externalUserId && s.status !== 'closed')
      return (live.sort((a, b) => b.entered - a.entered)[0] ?? null) as unknown as ChatSession | null
    }),
    findLastCareSession: jest.fn(async (channel: string, externalUserId: string) => {
      const mine = store.filter((s) => s.channel === channel && s.externalUserId === externalUserId)
      return (mine.sort((a, b) => b.entered - a.entered)[0] ?? null) as unknown as ChatSession | null
    }),
    recordCustomerMessage: jest.fn(async (session: ChatSession, text: string) => {
      messages.push({ sessionId: session.id, text })
    }),
  }
  const closeCareSession = jest.fn(async (_htx: string, id: string) => {
    const found = store.find((s) => s.id === id)
    if (found) found.status = 'closed' as never
  })
  const enqueueReply = jest.fn(async () => 'req-1')
  const optOutCustomer = jest.fn(async (..._a: unknown[]) => {
    if (opts.failOptOut) throw new Error('db down')
  })
  const known = opts.known ?? ['TC', 'ST']
  const entry = new CareEntry({
    profileOf: async (code) => (known.includes(code) ? { name: `HTX ${code}`, phone: opts.phone === undefined ? '0912 345 678' : opts.phone } : null),
    enabled: async (code) => (opts.enabled ?? ['TC', 'ST']).includes(code),
    sessions: { ...sessions, close: closeCareSession as never },
    enqueueReply,
    optOutCustomer,
  })
  return { entry, store, messages, sessions, enqueueReply, closeCareSession, optOutCustomer }
}

describe('CareEntry.start', () => {
  it('opens a sales session for the customer and greets with the cooperative name', async () => {
    const { entry, sessions } = setup()
    const out = await entry.start('telegram', 'tc', '42')
    expect(out).toMatchObject({ htxCode: 'TC' })
    expect(out?.text).toContain('HTX TC')
    expect(sessions.openCareSession).toHaveBeenCalledWith('TC', 'telegram', '42')
  })

  it('refuses an unknown cooperative, one with care off, and a malformed code, and opens nothing', async () => {
    const { entry, sessions, store } = setup({ known: ['TC', 'OFF'], enabled: ['TC'] })
    expect(await entry.start('telegram', 'NOPE', '42')).toBeNull()
    expect(await entry.start('telegram', 'OFF', '42')).toBeNull()
    expect(await entry.start('telegram', '../x;drop', '42')).toBeNull()
    expect(sessions.openCareSession).not.toHaveBeenCalled()
    expect(store).toHaveLength(0)
  })

  it('a handed-off customer is resumed in the same session with a handed-off greeting', async () => {
    const { entry, store } = setup()
    await entry.start('telegram', 'TC', '42')
    store[0].status = 'handed_off'
    const out = await entry.start('telegram', 'TC', '42')
    expect(store).toHaveLength(1)
    expect(out?.text).toMatch(/nhân viên/)
  })
})

describe('CareEntry.route', () => {
  it('is false when the sender has no live session', async () => {
    const { entry, enqueueReply } = setup()
    expect(await entry.route('telegram', '42', 'giá chè?')).toEqual({ handled: false })
    expect(enqueueReply).not.toHaveBeenCalled()
  })

  it('records the message and queues the AI reply while the session is open', async () => {
    const { entry, messages, enqueueReply } = setup()
    await entry.start('telegram', 'TC', '42')
    expect(await entry.route('telegram', '42', 'giá chè?')).toEqual({ handled: true })
    expect(messages).toEqual([{ sessionId: 's1', text: 'giá chè?' }])
    expect(enqueueReply).toHaveBeenCalledWith('TC', 's1', 'giá chè?')
  })

  it('during a hand-off the message joins the same session and nothing is queued for the AI', async () => {
    const { entry, store, messages, enqueueReply } = setup()
    await entry.start('telegram', 'TC', '42')
    store[0].status = 'handed_off'
    expect(await entry.route('telegram', '42', 'cho mình hỏi thêm')).toEqual({ handled: true })
    expect(messages).toEqual([{ sessionId: 's1', text: 'cho mình hỏi thêm' }])
    expect(enqueueReply).not.toHaveBeenCalled()
    expect(store).toHaveLength(1)
  })

  it('a second cooperative link switches the session: later messages go to the other one', async () => {
    const { entry, messages, enqueueReply } = setup()
    await entry.start('telegram', 'TC', '42')
    await entry.start('telegram', 'ST', '42')
    await entry.route('telegram', '42', 'giá?')
    expect(messages).toEqual([{ sessionId: 's2', text: 'giá?' }])
    expect(enqueueReply).toHaveBeenCalledWith('ST', 's2', 'giá?')
    await entry.start('telegram', 'TC', '42')
    await entry.route('telegram', '42', 'còn hàng?')
    expect(enqueueReply).toHaveBeenLastCalledWith('TC', 's1', 'còn hàng?')
  })

  it('never routes another customer or channel into the session', async () => {
    const { entry } = setup()
    await entry.start('telegram', 'TC', '42')
    expect(await entry.route('telegram', '43', 'x')).toEqual({ handled: false })
    expect(await entry.route('zalo', '42', 'x')).toEqual({ handled: false })
  })

  it('when the cooperative has turned care off since, answers once with its phone, closes the session and queues nothing', async () => {
    const enabled = ['TC', 'ST']
    const { entry, store, messages, enqueueReply, closeCareSession } = setup({ enabled })
    await entry.start('telegram', 'TC', '42')
    enabled.splice(0, enabled.length) // care off now
    const out = await entry.route('telegram', '42', 'còn hàng không?')
    expect(out).toEqual({ handled: true, htxCode: 'TC', reply: 'HTX tạm ngừng tư vấn qua đây, mời liên hệ 0912 345 678.' })
    expect(closeCareSession).toHaveBeenCalledWith('TC', 's1')
    expect(store[0].status).toBe('closed')
    expect(messages).toEqual([])
    expect(enqueueReply).not.toHaveBeenCalled()
    // The next message has no live session: nothing more is said by this path.
    expect(await entry.route('telegram', '42', 'alo')).toEqual({ handled: false })
  })

  it('without a phone on the profile the notice still tells the customer to contact the cooperative', async () => {
    const enabled = ['TC']
    const { entry } = setup({ enabled, phone: null })
    await entry.start('telegram', 'TC', '42')
    enabled.length = 0
    expect(await entry.route('telegram', '42', 'x')).toEqual({ handled: true, htxCode: 'TC', reply: 'HTX tạm ngừng tư vấn qua đây, mời liên hệ trực tiếp HTX.' })
  })
})

describe('CareEntry opt-out', () => {
  it.each([
    ['telegram', '/dung', '/start shop_TC'],
    ['telegram', '/DUNG@TeaBot', '/start shop_TC'],
    ['zalo', 'dừng', 'mua TC'],
    ['zalo', ' Dừng ', 'mua TC'],
  ] as const)('%s %p opts the customer out, confirms, and nothing reaches the AI or the transcript', async (channel, text, comeBack) => {
    const { entry, messages, enqueueReply, optOutCustomer } = setup()
    await entry.start(channel, 'TC', '42')
    const out = await entry.route(channel, '42', text)
    expect(out).toMatchObject({ handled: true, htxCode: 'TC' })
    expect(out.reply).toBe(`Bạn sẽ không nhận tin tự động từ HTX nữa. Nhắn ${comeBack} nếu muốn trò chuyện lại.`)
    expect(optOutCustomer).toHaveBeenCalledWith('TC', channel, '42')
    expect(messages).toEqual([])
    expect(enqueueReply).not.toHaveBeenCalled()
  })

  it('still works when the cooperative has turned care off', async () => {
    const { entry, optOutCustomer, store } = setup({ enabled: ['TC'] })
    await entry.start('telegram', 'TC', '42')
    ;(store[0] as { htxCode: string }).htxCode = 'ST'
    expect((await entry.route('telegram', '42', '/dung')).reply).toContain('không nhận tin')
    expect(optOutCustomer).toHaveBeenCalledWith('ST', 'telegram', '42')
  })

  it('does not treat the other channel word or a longer sentence as an opt-out', async () => {
    const { entry, optOutCustomer, enqueueReply } = setup()
    await entry.start('telegram', 'TC', '42')
    await entry.route('telegram', '42', 'dừng')
    await entry.route('telegram', '42', '/dung lai giup')
    await entry.start('zalo', 'TC', '7')
    await entry.route('zalo', '7', '/dung')
    expect(optOutCustomer).not.toHaveBeenCalled()
    expect(enqueueReply).toHaveBeenCalledTimes(3)
  })

  it('a sender who never used care is told there is nothing to stop, and nothing is recorded', async () => {
    const { entry, optOutCustomer } = setup()
    const out = await entry.route('telegram', '99', '/dung')
    expect(out).toMatchObject({ handled: true })
    expect(out.reply).toContain('không có')
    expect(optOutCustomer).not.toHaveBeenCalled()
  })

  it('after the session was closed (or the hourly limit swallowed an earlier /dung) the opt-out is still recorded for the last session cooperative', async () => {
    const { entry, optOutCustomer, store } = setup()
    await entry.start('telegram', 'ST', '42')
    ;(store[0] as { status: string }).status = 'closed'
    const out = await entry.route('telegram', '42', '/dung')
    expect(optOutCustomer).toHaveBeenCalledWith('ST', 'telegram', '42')
    expect(out).toMatchObject({ handled: true, htxCode: 'ST' })
    expect(out.reply).toContain('không nhận tin')
  })

  it('a message that is not the stop word and has no live session is not handled', async () => {
    const { entry } = setup()
    expect(await entry.route('telegram', '99', 'xin chào')).toEqual({ handled: false })
  })

  it('a failing opt-out does not throw: the customer is told to retry and nothing reaches the AI', async () => {
    const { entry, enqueueReply, messages } = setup({ failOptOut: true })
    await entry.start('telegram', 'TC', '42')
    const out = await entry.route('telegram', '42', '/dung')
    expect(out).toMatchObject({ handled: true, reply: expect.stringContaining('thử lại') })
    expect(enqueueReply).not.toHaveBeenCalled()
    expect(messages).toEqual([])
  })
})
