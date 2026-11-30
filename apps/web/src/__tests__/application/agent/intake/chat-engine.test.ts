/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { pluginChatAction } from '@/application/telegram/chat/plugin-chat-action'
import { ChatEngine } from '@/application/telegram/chat/ChatEngine'
import { menuKeyboard } from '@/application/telegram/chat/menu'
import type { ChatUser } from '@/application/telegram/chat/types'
import { TELEGRAM_TEXT } from '@/application/telegram/messages'
import { PolicyBlockedError } from '@/domain/errors'
import type { TelegramConversation } from '@/domain/telegram/ports/TelegramRepository'
import { signCallbackDataV2, verifyCallbackDataV2 } from '@/domain/telegram/callback-data'
import { FEED_KIND, feedingDefinition } from './plugin.fixture'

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

async function build(draftResult: unknown = { id: 'p1' }) {
  const definition = await feedingDefinition()
  const repo = fakeRepo()
  const drafts = { execute: jest.fn(async () => draftResult) }
  const action = pluginChatAction(definition, { drafts: drafts as never })
  const engine = new ChatEngine({
    repo: repo as never, tools: [], actions: [], photos: {} as never, requests: { submit: jest.fn() } as never, callbackKey: KEY,
    proposalMessages: jest.fn(async () => []),
    appActions: (htx: string, name: string) => (htx === 'ST' && name === FEED_KIND ? action : undefined),
  })
  return { engine, repo, drafts }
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
})
