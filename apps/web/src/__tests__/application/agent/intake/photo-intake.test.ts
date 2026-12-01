/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createHash } from 'crypto'
import { pluginChatAction } from '@/application/telegram/chat/plugin-chat-action'
import { ChatEngine } from '@/application/telegram/chat/ChatEngine'
import type { ChatUser } from '@/application/telegram/chat/types'
import { TELEGRAM_TEXT } from '@/application/telegram/messages'
import { PolicyBlockedError } from '@/domain/errors'
import type { TelegramConversation } from '@/domain/telegram/ports/TelegramRepository'
import { verifyCallbackDataV2 } from '@/domain/telegram/callback-data'
import { FEED_KIND, feedingDefinition, type FeedingOptions } from './plugin.fixture'

const KEY = 'photo-intake-key'
const NOW = new Date('2026-12-01T03:00:00Z')
const SOURCE = 'telegram:42:77'
const BYTES = Buffer.from('fake-jpeg-bytes')
const HEX = createHash('sha256').update(BYTES).digest('hex')
const FARMER: ChatUser = {
  tenant: { userId: 'u-farmer', role: 'farmer', htxCode: 'ST', htxProfileId: 'p-st' },
  userName: 'Hoa', householdId: null, telegramUserId: '42', chatId: 42, packs: ['shrimp-core'],
}
const KEY_SHAPE = /^intake\/ST\/[0-9a-f-]{36}\.(jpg|png)$/
const ARGS = { pond_code: 'A1', feed_type: 'pellet', amount_kg: 12 }

function build(options: FeedingOptions = {}, submitResult = true, photoIntake = true) {
  const rows = new Map<string, TelegramConversation>()
  const repo = {
    conversationOf: jest.fn(async (tg: string) => rows.get(tg) ?? null),
    setFlow: jest.fn(async (f: { telegramUserId: string; flow: string; step: number | null; state: Record<string, unknown>; token: string | null; cardMessageId: string | null; expiresAt: Date }) => {
      rows.set(f.telegramUserId, { telegramUserId: f.telegramUserId, kind: 'flow', proposalId: null, flow: f.flow, step: f.step, state: f.state, token: f.token, cardMessageId: f.cardMessageId, expiresAt: f.expiresAt })
    }),
    deleteConversation: jest.fn(async (tg: string) => { rows.delete(tg) }),
    auditEvent: jest.fn(async () => undefined),
  }
  const stored = new Map<string, Buffer>()
  const photos = {
    put: jest.fn(async (key: string, bytes: Buffer) => { stored.set(key, bytes) }),
    get: jest.fn(async (key: string) => stored.get(key) ?? Buffer.alloc(0)),
    delete: jest.fn(async (key: string) => { stored.delete(key) }),
  }
  const drafts = { execute: jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => ({ id: 'p1' })) }
  const submit = jest.fn(async () => submitResult)
  const make = async () => {
    const action = pluginChatAction(await feedingDefinition(options), { drafts: drafts as never })
    return new ChatEngine({
      repo: repo as never, tools: [], actions: [], photos, requests: { submit } as never, callbackKey: KEY,
      proposalMessages: jest.fn(async () => []),
      photoIntake: async () => photoIntake,
      appActions: (htx: string, name: string) => (htx === 'ST' && name === FEED_KIND ? action : undefined),
    })
  }
  return { make, rows, repo, stored, photos, drafts, submit }
}

const image = (mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg') => ({ kind: 'image' as const, bytes: BYTES, mimeType })
const intent = (args: Record<string, unknown>) => ({ type: 'action' as const, name: FEED_KIND, args })
const text = (r: { text: string }[]) => r.map((m) => m.text).join('\n')
const buttons = (replies: { buttons?: unknown }[]) => replies.flatMap((r) => (r.buttons as { text: string; callback_data: string }[][] | undefined) ?? []).flat()
const press = (engine: ChatEngine, button: { callback_data: string }) => {
  const v = verifyCallbackDataV2(KEY, button.callback_data)!
  return engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: v.c, s: v.s }, NOW)
}

describe('a photo with a caption outside a flow', () => {
  it('stores the photo under intake/<htx>/ and hands its key to the assistant with the caption as the sentence', async () => {
    const { make, photos, submit } = build({ photo: 'optional' })
    const engine = await make()
    const reply = await engine.onPhoto(FARMER, image(), NOW, 'ao A1 cho ăn 12 kg thức ăn số 2', 77)
    expect(photos.put).toHaveBeenCalledWith(expect.stringMatching(KEY_SHAPE), BYTES, 'image/jpeg')
    const storedKey = photos.put.mock.calls[0][0]
    expect(submit).toHaveBeenCalledWith(FARMER, 'ao A1 cho ăn 12 kg thức ăn số 2', NOW, 77, storedKey)
    expect(text(reply.replies as never)).toBe(TELEGRAM_TEXT.thinking)
  })

  it('keeps a png as .png', async () => {
    const { make, photos } = build()
    await (await make()).onPhoto(FARMER, image('image/png'), NOW, 'cho ăn', 77)
    expect(photos.put.mock.calls[0][0]).toMatch(/\.png$/)
  })

  it('removes the photo when the assistant cannot take the sentence', async () => {
    const { make, photos, stored } = build({}, false)
    const reply = await (await make()).onPhoto(FARMER, image(), NOW, 'cho ăn', 77)
    expect(photos.delete).toHaveBeenCalledWith(photos.put.mock.calls[0][0])
    expect(stored.size).toBe(0)
    expect(text(reply.replies as never)).toBe(TELEGRAM_TEXT.notUnderstood)
  })

  it('says so and sends nothing when the photo cannot be stored', async () => {
    const { make, photos, submit } = build()
    photos.put.mockRejectedValueOnce(new Error('storage down'))
    const reply = await (await make()).onPhoto(FARMER, image(), NOW, 'cho ăn', 77)
    expect(text(reply.replies as never)).toBe(TELEGRAM_TEXT.photoFailed)
    expect(submit).not.toHaveBeenCalled()
  })

  it('a photo that failed to download or is too large still sends its caption, with no attachment', async () => {
    const { make, photos, submit } = build()
    const engine = await make()
    await engine.onPhoto(FARMER, { kind: 'error', reason: 'download_failed' }, NOW, 'cho ăn', 77)
    expect(photos.put).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledWith(FARMER, 'cho ăn', NOW, 77)
  })

  it('is not stored when no plugin action of the cooperative takes a photo, so a tea cooperative keeps its behaviour', async () => {
    const { make, photos, submit } = build({}, true, false)
    await (await make()).onPhoto(FARMER, image(), NOW, 'mai có nên đi hái không', 77)
    expect(photos.put).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledWith(FARMER, 'mai có nên đi hái không', NOW, 77)
  })

  it('without a caption it is still told to use the menu', async () => {
    const { make, photos } = build()
    const reply = await (await make()).onPhoto(FARMER, image(), NOW, '', 77)
    expect(text(reply.replies as never)).toBe(TELEGRAM_TEXT.photoOutsideFlow)
    expect(photos.put).not.toHaveBeenCalled()
  })
})

describe('the pending photo when the assistant answers', () => {
  const PHOTO = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'

  it('is kept in the flow state and answers the photo step, so the card comes straight away', async () => {
    const { make, rows, photos, stored } = build({ photo: 'optional' })
    stored.set(PHOTO, BYTES)
    const replies = await (await make()).applyIntent(FARMER, intent(ARGS), NOW, SOURCE, PHOTO)
    expect(text(replies as never)).toContain('Ao A1: 12 kg pellet')
    expect(rows.get('42')!.state).toMatchObject({ __photo: PHOTO })
    expect(photos.delete).not.toHaveBeenCalled()
  })

  it('goes to the draft as a file evidence row of the hash of its bytes', async () => {
    const { make, drafts, stored } = build({ photo: 'optional' })
    stored.set(PHOTO, BYTES)
    const engine = await make()
    const card = await engine.applyIntent(FARMER, intent(ARGS), NOW, SOURCE, PHOTO)
    const done = await press(engine, buttons(card as never).find((b) => b.text === 'Xác nhận')!)
    expect(text(done.replies as never)).toBe('Đã gửi để duyệt')
    const input = drafts.execute.mock.calls[0][0] as { evidence: { rows: unknown[] }; payload: Record<string, unknown> }
    expect(input.payload).toEqual(ARGS)
    expect(input.evidence.rows).toEqual([
      expect.objectContaining({ table: 'file', id: PHOTO, values: { sha256: HEX, content_type: 'image/jpeg', size_bytes: BYTES.length } }),
    ])
  })

  it('is removed when the intent starts nothing that takes a photo', async () => {
    for (const options of [{}, { money: true }]) {
      const { make, photos, rows } = build(options)
      await (await make()).applyIntent(FARMER, intent(ARGS), NOW, SOURCE, PHOTO)
      expect(photos.delete).toHaveBeenCalledWith(PHOTO)
      expect(rows.get('42')?.state ?? {}).not.toHaveProperty('__photo')
    }
    const { make, photos } = build({ photo: 'optional' })
    await (await make()).applyIntent(FARMER, { type: 'tool', name: 'nope', args: {} } as never, NOW, SOURCE, PHOTO)
    expect(photos.delete).toHaveBeenCalledWith(PHOTO)
  })

  it('is removed when the sender may not start the action', async () => {
    const { make, photos } = build({ photo: 'optional' })
    await (await make()).applyIntent({ ...FARMER, tenant: { ...FARMER.tenant, role: 'accountant' as never } }, intent(ARGS), NOW, SOURCE, PHOTO)
    expect(photos.delete).toHaveBeenCalledWith(PHOTO)
  })
})

describe('sending a draft while the photo store is down', () => {
  it('tells the sender to try again and sends nothing', async () => {
    const { make, drafts, photos } = build({ photo: 'optional' })
    const engine = await make()
    const PHOTO = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'
    photos.get.mockRejectedValue(new Error('minio down'))
    const card = await engine.applyIntent(FARMER, intent(ARGS), NOW, SOURCE, PHOTO)
    const done = await press(engine, buttons(card as never).find((b) => b.text === 'Xác nhận')!)
    expect(text(done.replies as never)).toContain('Chưa đọc được ảnh đính kèm')
    expect(drafts.execute).not.toHaveBeenCalled()
  })
})

describe('the photo step of a flow', () => {
  it('an optional photo is not a step: the card comes straight away and has no evidence row', async () => {
    const { make, drafts } = build({ photo: 'optional' })
    const engine = await make()
    const card = await engine.applyIntent(FARMER, intent(ARGS), NOW, SOURCE)
    expect(text(card as never)).toContain('Ao A1: 12 kg pellet')
    expect(buttons(card as never).map((b) => b.text)).not.toContain('Bỏ qua')
    await press(engine, buttons(card as never).find((b) => b.text === 'Xác nhận')!)
    expect((drafts.execute.mock.calls[0][0] as { evidence: { rows: unknown[] } }).evidence.rows).toEqual([])
  })

  it('a required photo is asked last with no Bỏ qua; a typed answer is refused; a png is stored under intake/ and shows the card', async () => {
    const { make, rows, photos } = build({ photo: 'required' })
    const engine = await make()
    const asked = await engine.applyIntent(FARMER, intent(ARGS), NOW, SOURCE)
    expect(buttons(asked as never).map((b) => b.text)).toEqual(['Huỷ'])
    expect(text((await engine.onText(FARMER, 'xong', NOW)).replies as never)).toBe(TELEGRAM_TEXT.expectPhoto)
    const card = await engine.onPhoto(FARMER, image('image/png'), NOW)
    expect(photos.put).toHaveBeenCalledWith(expect.stringMatching(/^intake\/ST\/[0-9a-f-]{36}\.png$/), BYTES, 'image/png')
    expect(text(card.replies as never)).toContain('Ao A1: 12 kg pellet')
    expect(rows.get('42')!.state.__photo).toBe(photos.put.mock.calls[0][0])
  })

  it('a required photo that came with the sentence is not asked again', async () => {
    const { make, stored } = build({ photo: 'required' })
    stored.set('intake/ST/11111111-1111-1111-1111-111111111111.jpg', BYTES)
    const replies = await (await make()).applyIntent(FARMER, intent(ARGS), NOW, SOURCE, 'intake/ST/11111111-1111-1111-1111-111111111111.jpg')
    expect(text(replies as never)).toContain('Ao A1: 12 kg pellet')
  })

  it('cancelling the flow removes the stored photo', async () => {
    const { make, photos, stored } = build({ photo: 'required' })
    const engine = await make()
    await engine.applyIntent(FARMER, intent(ARGS), NOW, SOURCE)
    await engine.onPhoto(FARMER, image(), NOW)
    const key = photos.put.mock.calls[0][0]
    expect(stored.has(key)).toBe(true)
    await engine.discard('42')
    expect(photos.delete).toHaveBeenCalledWith(key)
  })

  it('a refused or repeated draft removes its photo, a sent one keeps it', async () => {
    for (const [outcome, kept] of [[{ deduped: true }, false], [{ id: 'p1' }, true], [new PolicyBlockedError([{ rule: 'bounds', reason_vi: 'x' }]), false]] as const) {
      const { make, photos, drafts, stored } = build({ photo: 'required' })
      if (outcome instanceof Error) drafts.execute.mockRejectedValueOnce(outcome)
      else drafts.execute.mockResolvedValueOnce(outcome)
      const engine = await make()
      await engine.applyIntent(FARMER, intent(ARGS), NOW, SOURCE)
      const card = await engine.onPhoto(FARMER, image(), NOW)
      await press(engine, buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!)
      const key = photos.put.mock.calls[0][0]
      expect(stored.has(key)).toBe(kept)
    }
  })
})
