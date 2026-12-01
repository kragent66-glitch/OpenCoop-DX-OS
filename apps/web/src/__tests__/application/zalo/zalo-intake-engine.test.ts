/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { ZaloIntakeEngine, type ZaloUser } from '@/application/zalo/ZaloIntakeEngine'
import type { ZaloConversation } from '@/domain/zalo/ports/ZaloConversationRepository'
import type { ChatAction } from '@/application/telegram/chat/types'
import { ValidationError } from '@/domain/errors'

const NOW = new Date('2026-12-01T10:00:00Z')
const user: ZaloUser = { zaloUserId: 'z1', userName: 'Hoa', tenant: { userId: 'u-st', role: 'farmer', htxCode: 'ST', htxProfileId: 'h-st' } }

const feed: ChatAction = {
  name: 'app.shrimp-farm.record_feeding', titleVi: 'Ghi cho ăn', risk: 'low', roles: ['farmer'], routes: [], args: [], consequenceVi: null,
  steps: [
    { slot: 'feed_type', promptVi: 'Loại thức ăn?', kind: 'choice', choices: async () => [{ value: 'a', label: 'Loại A' }, { value: 'b', label: 'Loại B' }, { value: 'c', label: 'Loại C' }] },
    { slot: 'wet', promptVi: 'Ao ướt?', kind: 'choice', choices: async () => [{ value: 'true', label: 'Có' }, { value: 'false', label: 'Không' }] },
    { slot: 'amount_kg', promptVi: 'Bao nhiêu kg?', kind: 'integer', min: 1, max: 200, boundsReasonVi: 'Tối đa 200 kg một lần.', bound: { max: 200 } },
  ],
  payloadSchema: z.object({ feed_type: z.string(), wet: z.string(), amount_kg: z.number() }) as never,
  prefill: (args) => ({ slots: Object.fromEntries(Object.entries(args).filter(([k]) => ['feed_type', 'wet', 'amount_kg'].includes(k))), extra: {} }),
  preview: async (p) => [`Cho ăn ${(p as { amount_kg: number }).amount_kg} kg`],
  review: async () => ({ lines: [], blocked: false }),
  execute: jest.fn(async () => 'Đã gửi để duyệt'),
}

function make(over: { action?: ChatAction | undefined; submit?: boolean } = {}) {
  const store = new Map<string, ZaloConversation>()
  const sent: string[] = []
  const conversations = {
    get: jest.fn(async (id: string) => store.get(id) ?? null),
    save: jest.fn(async (c: ZaloConversation) => void store.set(c.zaloUserId, c)),
    delete: jest.fn(async (id: string) => void store.delete(id)),
  }
  const submit = jest.fn(async (): Promise<string | null> => ((over.submit ?? true) ? 'req-1' : null))
  const photos = { put: jest.fn(), get: jest.fn(), delete: jest.fn() }
  const sessions = { endFlow: jest.fn(async () => undefined) }
  const submitFollowUp = jest.fn(async (): Promise<string | null> => 'req-fu')
  const engine = new ZaloIntakeEngine({
    conversations, sessions, submitFollowUp, reply: async (_h, _z, text) => void sent.push(text), submit, photos,
    actionOf: (_h, name) => ('action' in over ? over.action : feed)?.name === name ? ('action' in over ? over.action : feed) : undefined,
  })
  return { engine, store, sent, submit, submitFollowUp, conversations, photos, sessions }
}
/** The state a sentence leaves while the assistant works on it (what `handleText` writes), unless a test already sent one. */
const wait = (m: ReturnType<typeof make>) => {
  if (!m.store.has('z1')) m.store.set('z1', { zaloUserId: 'z1', htxCode: 'ST', flow: null, step: null, state: { __source_ref: 'zalo:seed', __request_id: 'req-1' }, options: [], expiresAt: new Date(NOW.getTime() + 180_000) })
}
const startFlow = (m: ReturnType<typeof make>, args: Record<string, unknown> = {}) => {
  wait(m)
  return m.engine.applyIntent(user, { type: 'action', name: feed.name, args }, NOW, 'req-1')
}

beforeEach(() => jest.clearAllMocks())

describe('ZaloIntakeEngine', () => {
  it('a sentence becomes an assistant request with the first message id as the source, and nothing is sent yet', async () => {
    const m = make()
    await m.engine.handleText(user, 'msg-1', 'cho ao 3 an 20 kg', NOW)
    expect(m.submit).toHaveBeenCalledWith(user, 'cho ao 3 an 20 kg', NOW)
    expect(m.store.get('z1')).toMatchObject({ flow: null, state: { __source_ref: 'zalo:msg-1', __request_id: 'req-1' } })
    expect(m.sent).toEqual([])
    await m.engine.handleText(user, 'msg-2', 'alo', NOW)
    expect(m.submit).toHaveBeenCalledTimes(1)
    expect(m.sent[0]).toContain('đang xử lý')
  })

  it('an offline assistant gets a short answer and no waiting state', async () => {
    const m = make({ submit: false })
    await m.engine.handleText(user, 'msg-1', 'xin chào', NOW)
    expect(m.sent[0]).toContain('chưa sẵn sàng')
    expect(m.store.has('z1')).toBe(false)
  })

  it('a 3-option enum renders 1. to 3. and the number picks the stored option', async () => {
    const m = make()
    await m.engine.handleText(user, 'msg-1', 'cho an', NOW)
    await startFlow(m)
    expect(m.sent[0]).toBe('Loại thức ăn?\n1. Loại A\n2. Loại B\n3. Loại C\nTrả lời bằng số.')
    await m.engine.handleText(user, 'msg-3', '2', NOW)
    expect(m.store.get('z1')?.state).toMatchObject({ feed_type: 'b', __source_ref: 'zalo:msg-1' })
    expect(m.sent[1]).toBe('Ao ướt?\n1. Có\n2. Không\nTrả lời bằng số.')
  })

  it('a number past the list repeats the question and keeps the step', async () => {
    const m = make()
    await startFlow(m)
    await m.engine.handleText(user, 'm', '9', NOW)
    expect(m.sent).toHaveLength(2)
    expect(m.sent[1]).toContain('Loại thức ăn?')
    expect(m.store.get('z1')?.step).toBe(0)
  })

  it('numbers are checked against the range and the plugin reason is shown', async () => {
    const m = make()
    await startFlow(m, { feed_type: 'a', wet: 'true' })
    await m.engine.handleText(user, 'm', '500', NOW)
    expect(m.sent.at(-1)).toContain('Tối đa 200 kg một lần.')
    await m.engine.handleText(user, 'm', 'nhiều', NOW)
    expect(m.sent.at(-1)).toContain('Bao nhiêu kg?')
    expect(m.store.get('z1')?.step).toBe(2)
  })

  it('Huỷ drops the flow, with or without the mark, and "Hủy" in capitals', async () => {
    for (const word of ['Huỷ', 'huy', 'HỦY']) {
      const m = make()
      await startFlow(m)
      await m.engine.handleText(user, 'm', word, NOW)
      expect(m.store.has('z1')).toBe(false)
      expect(m.sent.at(-1)).toBe('Đã huỷ.')
    }
  })

  it('after the last answer a card asks for Gửi; Gửi creates the draft with the first message as source and ends the flow', async () => {
    const m = make()
    await m.engine.handleText(user, 'msg-1', 'cho an', NOW)
    await startFlow(m, { feed_type: 'a', wet: 'true' })
    await m.engine.handleText(user, 'msg-2', '20', NOW)
    expect(m.sent.at(-1)).toContain('Cho ăn 20 kg')
    expect(m.sent.at(-1)).toContain('Gửi')
    await m.engine.handleText(user, 'msg-3', 'Gửi', NOW)
    const [payload, chatUser, , , meta] = (feed.execute as jest.Mock).mock.calls[0]
    expect(payload).toEqual({ feed_type: 'a', wet: 'true', amount_kg: 20 })
    expect(chatUser.tenant).toEqual(user.tenant)
    expect(meta).toMatchObject({ sourceRef: 'zalo:msg-1' })
    expect(m.sent.at(-1)).toBe('Đã gửi để duyệt')
    expect(m.store.has('z1')).toBe(false)
  })

  it('anything but Gửi or Huỷ at the card repeats the card and sends nothing', async () => {
    const m = make()
    await startFlow(m, { feed_type: 'a', wet: 'true', amount_kg: 20 })
    await m.engine.handleText(user, 'm', 'ừ', NOW)
    expect(feed.execute).not.toHaveBeenCalled()
    expect(m.sent.at(-1)).toContain('Gửi')
  })

  it('a blocked draft shows its reasons and cannot be sent', async () => {
    const blocked = { ...feed, review: async () => ({ lines: ['Vượt mức cho phép.'], blocked: true }) }
    const m = make({ action: blocked })
    await startFlow(m, { feed_type: 'a', wet: 'true', amount_kg: 20 })
    expect(m.sent.at(-1)).toContain('Vượt mức cho phép.')
    await m.engine.handleText(user, 'm', 'Gửi', NOW)
    expect(feed.execute).not.toHaveBeenCalled()
  })

  it('a refusal of the draft (policy) is shown and ends the flow; an unknown error keeps it', async () => {
    const refusing = { ...feed, execute: jest.fn(async () => { throw new ValidationError('Ao đã đóng.') }) }
    const m = make({ action: refusing })
    await startFlow(m, { feed_type: 'a', wet: 'true', amount_kg: 20 })
    await m.engine.handleText(user, 'm', 'Gửi', NOW)
    expect(m.sent.at(-1)).toBe('Ao đã đóng.')
    expect(m.store.has('z1')).toBe(false)
    const broken = { ...feed, execute: jest.fn(async () => { throw new Error('boom') }) }
    const k = make({ action: broken })
    await startFlow(k, { feed_type: 'a', wet: 'true', amount_kg: 20 })
    await k.engine.handleText(user, 'm', 'Gửi', NOW)
    expect(k.sent.at(-1)).toContain('Chưa gửi được')
    expect(k.store.has('z1')).toBe(true)
  })

  it('plugin actions only: a built-in or unknown action, or a role outside the starters, gets the guidance', async () => {
    const m = make()
    for (const intent of [{ type: 'action', name: 'journal.create', args: {} }, { type: 'tool', name: 'today', args: {} }, { type: 'unknown' }] as const) {
      wait(m)
      await m.engine.applyIntent(user, intent, NOW, 'req-1')
    }
    wait(m)
    await m.engine.applyIntent({ ...user, tenant: { ...user.tenant, role: 'manager' } }, { type: 'action', name: feed.name, args: {} }, NOW, 'req-1')
    expect(m.sent).toHaveLength(4)
    for (const text of m.sent) expect(text).toContain('chưa hiểu')
    expect(m.store.has('z1')).toBe(false)
  })

  it('an expired flow is dropped and the message is read as a new sentence', async () => {
    const m = make()
    await startFlow(m)
    const later = new Date(NOW.getTime() + 60 * 60 * 1000)
    await m.engine.handleText(user, 'm9', 'cho ăn 5 kg', later)
    expect(m.submit).toHaveBeenCalledWith(user, 'cho ăn 5 kg', later)
  })

  it('a flow whose action is gone ends with a short notice', async () => {
    const m = make()
    await startFlow(m)
    const gone = new ZaloIntakeEngine({ conversations: { get: async () => m.store.get('z1') ?? null, save: m.conversations.save, delete: m.conversations.delete }, reply: async (_h, _z, t) => void m.sent.push(t), submit: m.submit, photos: m.photos, actionOf: () => undefined })
    await gone.handleText(user, 'm', '1', NOW)
    expect(m.sent.at(-1)).toContain('không còn dùng được')
    expect(m.store.has('z1')).toBe(false)
  })

  it('no flow: Gửi and Huỷ alone are not sent to the assistant', async () => {
    const m = make()
    await m.engine.handleText(user, 'm', 'Gửi', NOW)
    expect(m.submit).not.toHaveBeenCalled()
    expect(m.sent).toHaveLength(1)
  })

  it('a photo step takes the image and moves on; elsewhere an image is refused politely', async () => {
    const withPhoto: ChatAction = { ...feed, steps: [{ slot: '__photo', promptVi: 'Gửi một ảnh minh chứng.', kind: 'photo', optional: false, photoKey: () => 'intake/ST/k1' }], payloadSchema: z.object({}) as never, preview: async () => ['Ảnh'] }
    const m = make({ action: withPhoto })
    await m.engine.handleImage(user, 'img-1', { bytes: Buffer.from([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' }, NOW)
    expect(m.sent.at(-1)).toContain('chưa cần ảnh')
    wait(m)
    await m.engine.applyIntent(user, { type: 'action', name: withPhoto.name, args: {} }, NOW, 'req-1')
    expect(m.sent.at(-1)).toBe('Gửi một ảnh minh chứng.')
    await m.engine.handleText(user, 'm', 'ảnh đây', NOW)
    expect(m.sent.at(-1)).toBe('Gửi một ảnh minh chứng.')
    await m.engine.handleImage(user, 'img-1', { bytes: Buffer.from([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' }, NOW)
    expect(m.photos.put).toHaveBeenCalledWith('intake/ST/k1', expect.any(Buffer), 'image/jpeg')
    expect(m.store.get('z1')?.state).toMatchObject({ __photo: 'intake/ST/k1' })
    expect(m.sent.at(-1)).toContain('Gửi')
  })

  it('never approves: the engine has no approve path and a "Duyệt" reply is just text for the assistant', async () => {
    const m = make()
    await m.engine.handleText(user, 'm', 'Duyệt đề xuất 1', NOW)
    expect(m.submit).toHaveBeenCalled()
    expect(feed.execute).not.toHaveBeenCalled()
  })

  it('an answer for a wait the member cancelled starts nothing and says nothing', async () => {
    const m = make()
    await m.engine.handleText(user, 'msg-1', 'cho ăn', NOW)
    await m.engine.handleText(user, 'msg-2', 'Huỷ', NOW)
    m.sent.length = 0
    await m.engine.applyIntent(user, { type: 'action', name: feed.name, args: {} }, NOW, 'req-1')
    expect(m.sent).toEqual([])
    expect(m.store.has('z1')).toBe(false)
  })

  it('a late answer for an older request does not take the source of the newer message', async () => {
    const m = make()
    await m.engine.handleText(user, 'msg-1', 'cho ăn', NOW)
    await m.engine.handleText(user, 'msg-2', 'Huỷ', NOW)
    m.submit.mockResolvedValueOnce('req-2')
    await m.engine.handleText(user, 'msg-3', 'cho ăn 5 kg', NOW)
    await m.engine.applyIntent(user, { type: 'action', name: feed.name, args: {} }, NOW, 'req-1')
    expect(m.sent).toEqual(['Đã huỷ.'])
    expect(m.store.get('z1')).toMatchObject({ flow: null, state: { __source_ref: 'zalo:msg-3', __request_id: 'req-2' } })
    await m.engine.applyIntent(user, { type: 'action', name: feed.name, args: {} }, NOW, 'req-2')
    expect(m.store.get('z1')).toMatchObject({ flow: feed.name, state: { __source_ref: 'zalo:msg-3' } })
  })

  it('an answer once the flow already runs is ignored', async () => {
    const m = make()
    await startFlow(m)
    const before = m.sent.length
    await m.engine.applyIntent(user, { type: 'action', name: feed.name, args: {} }, NOW, 'req-1')
    expect(m.sent).toHaveLength(before)
  })
})

describe('ZaloIntakeEngine session lifecycle and grounded replies', () => {
  it('Huỷ, Gửi and an expired flow clear the flow state of the session', async () => {
    const cancelled = make()
    await startFlow(cancelled)
    await cancelled.engine.handleText(user, 'm2', 'Huỷ', NOW)
    expect(cancelled.sessions.endFlow).toHaveBeenCalledWith('ST', 'zalo', 'z1')

    const sent = make()
    await startFlow(sent, { feed_type: 'a', wet: 'true', amount_kg: 20 })
    await sent.engine.handleText(user, 'm3', 'Gửi', NOW)
    expect(sent.sessions.endFlow).toHaveBeenCalledWith('ST', 'zalo', 'z1')

    const late = make()
    await startFlow(late)
    await late.engine.handleText(user, 'm4', 'a', new Date(NOW.getTime() + 60 * 60 * 1000))
    expect(late.sessions.endFlow).toHaveBeenCalledWith('ST', 'zalo', 'z1')
  })

  it('a natural cancel at any step ends the flow', async () => {
    const m = make()
    await startFlow(m)
    await m.engine.handleText(user, 'm2', 'thôi huỷ', NOW)
    expect(m.store.has('z1')).toBe(false)
    expect(m.sent.at(-1)).toContain('Đã huỷ')
  })

  it('an unknown answer to a follow-up keeps the flow and shows the guidance, never the model text', async () => {
    const m = make()
    await startFlow(m)
    await m.engine.handleText(user, 'm2', 'giờ thu hoạch được chưa?', NOW)
    expect(m.submitFollowUp).toHaveBeenCalled()
    await m.engine.applyIntent(user, { type: 'unknown', replyVi: 'Được ạ, hái được rồi.' }, NOW, 'req-fu')
    expect(m.sent.join('\n')).not.toContain('Được ạ')
    expect(m.sent.at(-1)).toContain('Mình chưa hiểu')
    expect(m.store.has('z1')).toBe(true)
  })

  it('a reset shows the fixed cancel text', async () => {
    const m = make()
    await startFlow(m)
    await m.engine.handleText(user, 'm2', 'bỏ đi nhé', NOW)
    await m.engine.applyIntent(user, { type: 'unknown', reset: true, replyVi: 'Được ạ.' }, NOW, 'req-fu')
    expect(m.sent.at(-1)).toBe('Đã huỷ.')
  })

  it('applyIntent without a flow of this member does nothing (guard)', async () => {
    const m = make()
    await m.engine.applyIntent(user, { type: 'action', name: feed.name, args: {} }, NOW, 'req-gone')
    expect(m.sent).toEqual([])
  })
})
