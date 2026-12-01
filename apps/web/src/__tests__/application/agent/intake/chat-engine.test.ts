/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { pluginChatAction } from '@/application/telegram/chat/plugin-chat-action'
import { ChatEngine } from '@/application/telegram/chat/ChatEngine'
import { menuKeyboard } from '@/application/telegram/chat/menu'
import type { ChatAction, ChatUser } from '@/application/telegram/chat/types'
import { TELEGRAM_TEXT } from '@/application/telegram/messages'
import { PolicyBlockedError, ValidationError } from '@/domain/errors'
import type { TelegramConversation } from '@/domain/telegram/ports/TelegramRepository'
import { signCallbackDataV2, verifyCallbackDataV2 } from '@/domain/telegram/callback-data'
import { FEED_KIND, feedingDefinition, type FeedingOptions } from './plugin.fixture'

const KEY = 'plugin-chat-key'
const NOW = new Date('2026-12-01T03:00:00Z')
const SOURCE = 'telegram:42:77'
const FARMER: ChatUser = {
  tenant: { userId: 'u-farmer', role: 'farmer', htxCode: 'ST', htxProfileId: 'p-st' },
  userName: 'Hoa', householdId: null, telegramUserId: '42', chatId: 42, packs: ['shrimp-core'],
}
const MANAGER: ChatUser = { ...FARMER, tenant: { ...FARMER.tenant, userId: 'u-m', role: 'manager' } }

function fakeRepo() {
  const rows = new Map<string, TelegramConversation>()
  return {
    rows,
    conversationOf: jest.fn(async (tg: string) => rows.get(tg) ?? null),
    setFlow: jest.fn(async (f: { telegramUserId: string; kind?: 'flow' | 'voice'; flow: string; step: number | null; state: Record<string, unknown>; token: string | null; cardMessageId: string | null; expiresAt: Date }) => {
      rows.set(f.telegramUserId, { telegramUserId: f.telegramUserId, kind: f.kind ?? 'flow', proposalId: null, flow: f.flow, step: f.step, state: f.state, token: f.token, cardMessageId: f.cardMessageId, expiresAt: f.expiresAt })
    }),
    deleteConversation: jest.fn(async (tg: string) => { rows.delete(tg) }),
    auditEvent: jest.fn(async () => undefined),
  }
}

async function build(draftResult: unknown = { id: 'p1' }, options: FeedingOptions = {}, wrap: (a: ChatAction) => ChatAction = (a) => a) {
  const definition = await feedingDefinition(options)
  const repo = fakeRepo()
  const drafts = { execute: jest.fn(async () => draftResult) }
  const action = wrap(pluginChatAction(definition, { drafts: drafts as never }))
  const engine = new ChatEngine({
    repo: repo as never, tools: [], actions: [], photos: {} as never, requests: { submit: jest.fn() } as never, callbackKey: KEY,
    proposalMessages: jest.fn(async () => []),
    appActions: (htx: string, name: string) => (htx === 'ST' && name === FEED_KIND ? action : undefined),
  })
  return { engine, repo, drafts, action }
}

const intent = (args: Record<string, unknown>) => ({ type: 'action' as const, name: FEED_KIND, args })
const text = (r: { text: string }[]) => r.map((m) => m.text).join('\n')
function buttons(replies: { buttons?: unknown }[]) {
  return (replies.flatMap((r) => (r.buttons as { text: string; callback_data: string }[][] | undefined) ?? []).flat())
}
const decoded = (b: { callback_data: string }) => verifyCallbackDataV2(KEY, b.callback_data)!

describe('a plugin action reached by sentence', () => {
  it('asks only for the required field A7 did not fill', async () => {
    const { engine, repo } = await build()
    const replies = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    expect(replies).toHaveLength(1)
    expect(text(replies as never)).toContain('feed_type')
    expect(buttons(replies as never).map((b) => b.text)).toEqual(['pellet', 'powder', 'Huỷ'])
    expect(repo.rows.get('42')?.state).toMatchObject({ __source_ref: SOURCE, __prefill: { pond_code: 'A1', amount_kg: 12 } })
  })

  it('without an LLM answer every required field is asked, in order', async () => {
    const { engine } = await build()
    const first = await engine.applyIntent(FARMER, intent({}), NOW, SOURCE)
    expect(text(first as never)).toContain('pond_code')
  })

  it('answering the last field shows the card; Xác nhận sends the draft with the first message as source', async () => {
    const { engine, repo, drafts } = await build()
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const pellet = buttons(asked as never)[0]
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(pellet).c, s: decoded(pellet).s }, NOW)
    expect(text(card.replies as never)).toContain('Ao A1: 12 kg pellet')
    const ok = buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!
    const done = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(ok).c, s: decoded(ok).s }, NOW)
    expect(text(done.replies as never)).toBe('Đã gửi để duyệt')
    expect(drafts.execute).toHaveBeenCalledWith({
      tenant: FARMER.tenant, userName: 'Hoa', kind: FEED_KIND, payload: { pond_code: 'A1', amount_kg: 12, feed_type: 'pellet' },
      sourceRef: SOURCE, replyChannel: 'telegram', evidence: expect.objectContaining({ rows: [] }),
    })
    expect(repo.rows.has('42')).toBe(false)
  })

  it('a typed amount over the plugin bound shows its reason and asks again', async () => {
    const { engine, repo } = await build()
    await engine.applyIntent(FARMER, intent({ pond_code: 'A1', feed_type: 'pellet' }), NOW, SOURCE)
    const stepBefore = repo.rows.get('42')!.step
    const refused = await engine.onText(FARMER, '250', NOW)
    expect(text(refused.replies as never)).toContain('Lượng cho ăn tối đa 200 kg một lần.')
    expect(repo.rows.get('42')!.step).toBe(stepBefore)
    const card = await engine.onText(FARMER, '12,5', NOW)
    expect(text(card.replies as never)).toContain('Ao A1: 12.5 kg pellet')
  })

  it('a value A7 sent outside the bound is not kept; the step asks for it', async () => {
    const { engine } = await build()
    const replies = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', feed_type: 'pellet', amount_kg: 250 }), NOW, SOURCE)
    expect(text(replies as never)).toContain('Số kg thức ăn')
  })

  it('a role outside the starters cannot start it', async () => {
    const { engine, repo } = await build()
    const replies = await engine.applyIntent(MANAGER, intent({}), NOW, SOURCE)
    expect(text(replies as never)).toMatch(/không có quyền/i)
    expect(repo.rows.size).toBe(0)
  })

  it('a cooperative without the app cannot reach it', async () => {
    const { engine } = await build()
    const replies = await engine.applyIntent({ ...FARMER, tenant: { ...FARMER.tenant, htxCode: 'TC' } }, intent({}), NOW, SOURCE)
    expect(text(replies as never)).toBe(TELEGRAM_TEXT.notUnderstood)
  })

  it('the same message sent twice says so and creates nothing new', async () => {
    const { engine } = await build({ deduped: true })
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const pellet = buttons(asked as never)[0]
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(pellet).c, s: decoded(pellet).s }, NOW)
    const ok = buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!
    const done = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(ok).c, s: decoded(ok).s }, NOW)
    expect(text(done.replies as never)).toMatch(/đã được gửi/i)
  })

  it('a policy block is told in the chat with its reasons', async () => {
    const { engine, drafts } = await build()
    drafts.execute.mockRejectedValueOnce(new PolicyBlockedError([{ rule: 'bounds', reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' }]))
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const pellet = buttons(asked as never)[0]
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(pellet).c, s: decoded(pellet).s }, NOW)
    const ok = buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!
    const done = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(ok).c, s: decoded(ok).s }, NOW)
    expect(text(done.replies as never)).toContain('Lượng cho ăn tối đa 200 kg một lần.')
  })

  it('never appears in the menu', () => {
    const labels = (['farmer', 'officer', 'manager'] as const).flatMap((role) => menuKeyboard(role, KEY).flat().map((b) => b.text))
    expect(labels.join(' ')).not.toMatch(/cho ăn/i)
    expect(signCallbackDataV2(KEY, 'menu', 'today')).toBeTruthy()
  })

  it('without an LLM answer the required fields come one after another in order', async () => {
    const { engine } = await build()
    await engine.applyIntent(FARMER, intent({}), NOW, SOURCE)
    const feed = await engine.onText(FARMER, 'A1', NOW)
    expect(buttons(feed.replies as never).map((b) => b.text)).toEqual(['pellet', 'powder', 'Huỷ'])
    const amount = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(buttons(feed.replies as never)[0]).c, s: 'o0' }, NOW)
    expect(text(amount.replies as never)).toContain('Số kg thức ăn')
  })

  it('a required boolean is asked as Có/Không and arrives as true', async () => {
    const { engine, drafts } = await build({ id: 'p1' }, { requireAerated: true })
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', feed_type: 'pellet', amount_kg: 12 }), NOW, SOURCE)
    expect(buttons(asked as never).map((b) => b.text)).toEqual(['Có', 'Không', 'Huỷ'])
    const yes = buttons(asked as never)[0]
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(yes).c, s: decoded(yes).s }, NOW)
    const ok = buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!
    await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(ok).c, s: decoded(ok).s }, NOW)
    expect(drafts.execute).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ aerated: true }) }))
  })

  it('a number under the schema limit but inside the plugin bound gets the plain range text, not the plugin reason', async () => {
    const { engine } = await build()
    await engine.applyIntent(FARMER, intent({ pond_code: 'A1', feed_type: 'pellet' }), NOW, SOURCE)
    const refused = await engine.onText(FARMER, '-5', NOW)
    expect(text(refused.replies as never)).not.toContain('Lượng cho ăn tối đa 200 kg')
    expect(text(refused.replies as never)).toContain('0')
  })

  it('a number with no limit at all is asked without a range', async () => {
    const { engine } = await build({ id: 'p1' }, { unbounded: true })
    await engine.applyIntent(FARMER, intent({ pond_code: 'A1', feed_type: 'pellet' }), NOW, SOURCE)
    const refused = await engine.onText(FARMER, 'nhiều', NOW)
    expect(text(refused.replies as never)).toBe('Nhập một số.')
  })

  it('a text shorter than its minLength is refused at the step', async () => {
    const { engine, repo } = await build({ id: 'p1' }, { pondMinLength: 3 })
    await engine.applyIntent(FARMER, intent({}), NOW, SOURCE)
    const refused = await engine.onText(FARMER, 'A1', NOW)
    expect(text(refused.replies as never)).toContain('3')
    expect(repo.rows.get('42')!.step).toBe(0)
  })

  it('the card lists the rule reasons of the filled payload; money needs a person but can be sent', async () => {
    const { engine } = await build({ id: 'p1' }, { money: true })
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(buttons(asked as never)[0]).c, s: 'o0' }, NOW)
    expect(text(card.replies as never)).toContain('Liên quan tiền, cần người duyệt.')
    expect(buttons(card.replies as never).map((b) => b.text)).toContain('Xác nhận')
  })

  it('a card whose payload the policy blocks has no Xác nhận and says why', async () => {
    const review = async () => ({ lines: ['Lượng cho ăn tối đa 200 kg một lần.'], blocked: true })
    const { engine } = await build({ id: 'p1' }, {}, (a) => ({ ...a, review }))
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(buttons(asked as never)[0]).c, s: 'o0' }, NOW)
    expect(text(card.replies as never)).toContain('Lượng cho ăn tối đa 200 kg một lần.')
    expect(buttons(card.replies as never).map((b) => b.text)).toEqual(['Huỷ'])
  })

  it('a deduped send is not audited as executed', async () => {
    const { engine, repo } = await build({ deduped: true })
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(buttons(asked as never)[0]).c, s: 'o0' }, NOW)
    const ok = buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!
    await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(ok).c, s: decoded(ok).s }, NOW)
    expect(repo.auditEvent).not.toHaveBeenCalled()
  })

  it('a code error of the server reaches the farmer as one Vietnamese line', async () => {
    const { engine, drafts } = await build()
    drafts.execute.mockRejectedValueOnce(new ValidationError('UNKNOWN_KIND'))
    const asked = await engine.applyIntent(FARMER, intent({ pond_code: 'A1', amount_kg: 12 }), NOW, SOURCE)
    const card = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(buttons(asked as never)[0]).c, s: 'o0' }, NOW)
    const ok = buttons(card.replies as never).find((b) => b.text === 'Xác nhận')!
    const done = await engine.onCallback(FARMER, { telegramUserId: '42', chatId: 42, messageId: 9, c: decoded(ok).c, s: decoded(ok).s }, NOW)
    expect(text(done.replies as never)).not.toContain('UNKNOWN_KIND')
    expect(text(done.replies as never)).toContain('không còn dùng được')
  })

  it('a built-in flow started by A7 does not keep the source ref', async () => {
    const { repo } = await build()
    const builtIn = {
      name: 'weather.ask', titleVi: 'Hỏi', risk: 'low', roles: ['farmer'], routes: [], args: [],
      steps: [{ kind: 'text', slot: 'q', promptVi: 'Hỏi gì?', maxLength: 50 }], payloadSchema: { safeParse: () => ({ success: true, data: {} }) },
      consequenceVi: null, preview: async () => [], execute: async () => 'ok',
    } as unknown as ChatAction
    const engine = new ChatEngine({ repo: repo as never, tools: [], actions: [builtIn], photos: {} as never, requests: { submit: jest.fn() } as never, callbackKey: KEY, proposalMessages: jest.fn(async () => []) })
    await engine.applyIntent(FARMER, { type: 'action', name: 'weather.ask', args: {} }, NOW, SOURCE)
    expect(repo.rows.get('42')!.state).not.toHaveProperty('__source_ref')
  })
})
