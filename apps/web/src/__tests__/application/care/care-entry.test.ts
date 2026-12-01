/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CareEntry } from '@/application/care/CareEntry'
import type { ChatSession } from '@/domain/agent/chat-session'

type Sess = Pick<ChatSession, 'id' | 'htxCode' | 'channel' | 'externalUserId' | 'status'> & { entered: number }

/** In-memory sessions with the one rule the repository enforces: a live session (open or handed_off) is resumed, never duplicated. */
function setup(opts: { known?: string[]; enabled?: string[] } = {}) {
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
    recordCustomerMessage: jest.fn(async (session: ChatSession, text: string) => {
      messages.push({ sessionId: session.id, text })
    }),
  }
  const enqueueReply = jest.fn(async () => 'req-1')
  const known = opts.known ?? ['TC', 'ST']
  const entry = new CareEntry({
    nameOf: async (code) => (known.includes(code) ? `HTX ${code}` : null),
    enabled: async (code) => (opts.enabled ?? ['TC', 'ST']).includes(code),
    sessions,
    enqueueReply,
  })
  return { entry, store, messages, sessions, enqueueReply }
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
    expect(await entry.route('telegram', '42', 'giá chè?')).toBe(false)
    expect(enqueueReply).not.toHaveBeenCalled()
  })

  it('records the message and queues the AI reply while the session is open', async () => {
    const { entry, messages, enqueueReply } = setup()
    await entry.start('telegram', 'TC', '42')
    expect(await entry.route('telegram', '42', 'giá chè?')).toBe(true)
    expect(messages).toEqual([{ sessionId: 's1', text: 'giá chè?' }])
    expect(enqueueReply).toHaveBeenCalledWith('TC', 's1', 'giá chè?')
  })

  it('during a hand-off the message joins the same session and nothing is queued for the AI', async () => {
    const { entry, store, messages, enqueueReply } = setup()
    await entry.start('telegram', 'TC', '42')
    store[0].status = 'handed_off'
    expect(await entry.route('telegram', '42', 'cho mình hỏi thêm')).toBe(true)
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
    expect(await entry.route('telegram', '43', 'x')).toBe(false)
    expect(await entry.route('zalo', '42', 'x')).toBe(false)
  })
})
