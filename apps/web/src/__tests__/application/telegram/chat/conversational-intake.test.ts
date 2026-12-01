/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import type { ActionDefinition } from '@/application/agent/action-catalog'
import { parseAssistantIntent } from '@/application/telegram/assistant/intent'
import { ChatEngine, type AssistantSubmitter, type FollowUpFlowContext } from '@/application/telegram/chat/ChatEngine'
import { pluginChatAction } from '@/application/telegram/chat/plugin-chat-action'
import type { ChatAction, ChatUser } from '@/application/telegram/chat/types'
import { TELEGRAM_TEXT } from '@/application/telegram/messages'
import { ZaloIntakeEngine } from '@/application/zalo/ZaloIntakeEngine'
import type { TelegramConversation } from '@/domain/telegram/ports/TelegramRepository'
import type { ZaloConversation } from '@/domain/zalo/ports/ZaloConversationRepository'

const KEY = 'conv-intake-test-key'
const NOW = new Date('2026-12-01T08:00:00Z')

const FARMER: ChatUser = {
  tenant: { userId: 'u-st', role: 'farmer', htxCode: 'ST', htxProfileId: 'p-st' },
  userName: 'Tư Bảy',
  householdId: null,
  telegramUserId: '101',
  chatId: 101,
}

const FEED_DEF: ActionDefinition = {
  kind: 'app.shrimp-farm.record_feeding',
  titleVi: 'Ghi cho ăn',
  risk: 'low',
  autonomy: 'auto',
  approverRoles: ['manager'],
  origins: ['user', 'agent'],
  starters: ['farmer', 'manager'],
  payloadSchema: z.object({
    pond_code: z.enum(['A1', 'A2']),
    feed_type: z.enum(['Số 1', 'Số 2']),
    amount_kg: z.number().min(0.5).max(500),
  }),
  payloadFields: {
    pond_code: { type: 'string', enum: ['A1', 'A2'], required: true, schema: z.enum(['A1', 'A2']) },
    feed_type: { type: 'string', enum: ['Số 1', 'Số 2'], required: true, schema: z.enum(['Số 1', 'Số 2']) },
    amount_kg: { type: 'number', minimum: 0.5, maximum: 500, required: true, schema: z.number().min(0.5).max(500) },
  },
  guardrails: {
    appId: 'shrimp-farm',
    checksPath: null,
    bounds: { amount_kg: { min: 0.5, max: 200, reasonVi: 'Tối đa 200 kg một lần.' } },
    checks: [],
  },
  intake: {
    fields: {
      pond_code: { descriptionVi: 'Ao nào?' },
      feed_type: { descriptionVi: 'Loại thức ăn?' },
      amount_kg: { descriptionVi: 'Bao nhiêu kg?' },
    },
    examplesVi: ['cho ao A1 ăn 12 kg số 2'],
  },
  preview: (p) => [`Ao ${String(p.pond_code)} - ${String(p.feed_type)}: ${String(p.amount_kg)} kg`],
  channels: ['web', 'telegram'],
  editableFields: [],
  humanOnlyFields: [],
  subjectTable: null,
  repeatAfterHours: null,
  expiresAfterHours: 72,
  subjects: () => [],
  isStale: async () => false,
  execute: async () => ({ status: 'executed' }),
}

function buildTelegram(opts: { online?: boolean } = {}) {
  const rows = new Map<string, TelegramConversation>()
  const followUps: { text: string; followUp: FollowUpFlowContext }[] = []
  const drafts = { execute: jest.fn(async () => ({ id: 'proposal-1' })) }
  const feedAction = pluginChatAction(FEED_DEF, { drafts })
  const submit = jest.fn(async () => opts.online !== false)
  const submitFollowUp = jest.fn(async (_u: ChatUser, text: string, _now: Date, followUp: FollowUpFlowContext) => {
    followUps.push({ text, followUp })
    return opts.online !== false
  })
  const requests: AssistantSubmitter = { submit, submitFollowUp }
  const engine = new ChatEngine({
    repo: {
      conversationOf: async (id) => rows.get(id) ?? null,
      setFlow: async (input) => void rows.set(input.telegramUserId, { ...input, kind: 'flow', proposalId: null }),
      deleteConversation: async (id) => void rows.delete(id),
      auditEvent: jest.fn(async () => undefined),
    },
    tools: [],
    actions: [],
    appActions: (_htx, name) => (name === FEED_DEF.kind ? feedAction : undefined),
    photos: { put: jest.fn(), get: jest.fn(), delete: jest.fn() },
    requests,
    callbackKey: KEY,
    proposalMessages: jest.fn(async () => []),
  })
  return { engine, rows, followUps, drafts }
}

describe('Conversational multi-turn intake v2', () => {
  it('supports 3-turn free-form intake and natural card edit on Telegram before confirm', async () => {
    const { engine, rows, followUps, drafts } = buildTelegram({ online: true })

    // Turn 1: partial natural sentence -> agent extracts feed_type + reply_vi, engine asks missing pond_code
    await engine.onText(FARMER, 'nay cho ăn thức ăn số 2 nhé em', NOW)
    const r1 = await engine.applyIntent(
      FARMER,
      parseAssistantIntent({
        type: 'action',
        name: FEED_DEF.kind,
        args: { feed_type: 'Số 2' },
        reply_vi: 'Dạ em đã ghi loại Số 2 rồi, anh cho em biết ao nào nhé?',
      }),
      NOW
    )
    expect(r1[0].text).toContain('Dạ em đã ghi loại Số 2 rồi')
    expect(r1[0].text).toContain('Ao nào?')

    // Turn 2: natural multi-slot answer -> delegated via submitFollowUp with collectedSlots
    const think = await engine.onText(FARMER, 'ao A1 nha, 12 ký rưỡi', NOW)
    expect(think.replies[0].text).toBe(TELEGRAM_TEXT.thinking)
    expect(followUps[0].followUp).toEqual({
      activeFlow: FEED_DEF.kind,
      activeStep: 'pond_code',
      collectedSlots: { feed_type: 'Số 2' },
    })

    const r2 = await engine.applyIntent(
      FARMER,
      parseAssistantIntent({
        type: 'action',
        name: FEED_DEF.kind,
        args: { feed_type: 'Số 2', pond_code: 'A1', amount_kg: 12.5 },
        reply_vi: 'Dạ em đã điền Ao A1, 12.5 kg ạ.',
      }),
      NOW
    )
    expect(r2[0].text).toContain('Ao A1 - Số 2: 12.5 kg')
    const cardToken = rows.get('101')?.token ?? ''
    expect(cardToken).not.toBe('')

    // Turn 3: user corrects quantity in natural language at confirmation card
    await engine.onText(FARMER, 'à nhầm đổi thành 15 ký nhé', NOW)
    expect(followUps[1].followUp).toEqual({
      activeFlow: FEED_DEF.kind,
      activeStep: '__card__',
      collectedSlots: { pond_code: 'A1', feed_type: 'Số 2', amount_kg: 12.5 },
    })
    const r3 = await engine.applyIntent(
      FARMER,
      parseAssistantIntent({
        type: 'action',
        name: FEED_DEF.kind,
        args: { amount_kg: 15 },
      }),
      NOW
    )
    expect(r3[0].text).toContain('Ao A1 - Số 2: 15 kg')

    const updatedToken = rows.get('101')!.token!
    const confirmed = await engine.onCallback(
      FARMER,
      { telegramUserId: '101', c: updatedToken, s: 'ok', chatId: 101, messageId: 500 },
      NOW
    )
    expect(drafts.execute).toHaveBeenCalledTimes(1)
    expect(confirmed.replies[0].text).toBe('Đã gửi để duyệt')
  })

  it('always enforces guardrails.bounds boundsReasonVi on both typed numbers and AI-extracted out-of-range numbers', async () => {
    const { engine, followUps } = buildTelegram({ online: true })

    // AI extracted out-of-range amount_kg = 500 -> validateExtractedArgs drops it and engine surfaces boundsReasonVi
    const r1 = await engine.applyIntent(
      FARMER,
      parseAssistantIntent({
        type: 'action',
        name: FEED_DEF.kind,
        args: { pond_code: 'A1', feed_type: 'Số 1', amount_kg: 500 },
        reply_vi: 'Dạ em ghi 500 kg ạ.',
      }),
      NOW
    )
    expect(r1[0].text).toContain('Tối đa 200 kg một lần.')
    expect(r1[0].text).toContain('Bao nhiêu kg?')
    expect(followUps).toHaveLength(0)

    // Direct numeric input 500 at numeric step -> deterministic boundsReasonVi without touching follow-up
    const r2 = await engine.onText(FARMER, '500', NOW)
    expect(r2.replies[0].text).toBe('Tối đa 200 kg một lần.')
    expect(followUps).toHaveLength(0)
  })

  it('resets open flow cleanly when user cancels naturally and falls back to deterministic refusals when agent is offline', async () => {
    const { engine, rows } = buildTelegram({ online: true })
    await engine.applyIntent(FARMER, { type: 'action', name: FEED_DEF.kind, args: { pond_code: 'A1' } }, NOW)
    await engine.onText(FARMER, 'thôi bỏ đi em', NOW)
    const cancelled = await engine.applyIntent(
      FARMER,
      parseAssistantIntent({ type: 'unknown', reset: true, reply_vi: 'Dạ đã huỷ phiếu đang nhập ạ.' }),
      NOW
    )
    expect(cancelled[0].text).toBe('Dạ đã huỷ phiếu đang nhập ạ.')
    expect(rows.has('101')).toBe(false)

    // When agent is offline (submitFollowUp returns false), natural text at choice step falls back to deterministic expectChoice
    const offline = buildTelegram({ online: false })
    await offline.engine.applyIntent(FARMER, { type: 'action', name: FEED_DEF.kind, args: {} }, NOW)
    const res = await offline.engine.onText(FARMER, 'ao A1 nhé', NOW)
    expect(res.replies[0].text).toBe(TELEGRAM_TEXT.expectChoice)
  })

  it('supports Zalo mid-flow slot merge, card edit, and boundsReasonVi enforcement', async () => {
    const store = new Map<string, ZaloConversation>()
    const sent: string[] = []
    const followUps: FollowUpFlowContext[] = []
    const drafts = { execute: jest.fn(async () => ({ id: 'proposal-1' })) }
    const feedAction = pluginChatAction(FEED_DEF, { drafts }) as ChatAction
    let seq = 0

    const zalo = new ZaloIntakeEngine({
      conversations: {
        get: async (id) => store.get(id) ?? null,
        save: async (conv) => void store.set(conv.zaloUserId, conv),
        delete: async (id) => void store.delete(id),
      },
      reply: async (_htx, _uid, text) => void sent.push(text),
      actionOf: (_htx, name) => (name === FEED_DEF.kind ? feedAction : undefined),
      submit: async () => `req-${++seq}`,
      submitFollowUp: async (_u, _text, _now, followUp) => {
        followUps.push(followUp)
        return `req-${++seq}`
      },
      photos: { put: jest.fn(), get: jest.fn(), delete: jest.fn() },
    })

    const zUser = { zaloUserId: 'z-1', userName: 'Tư Bảy', tenant: FARMER.tenant }
    await zalo.handleText(zUser, 'm1', 'cho tôm ăn số 2', NOW)
    await zalo.applyIntent(zUser, { type: 'action', name: FEED_DEF.kind, args: { feed_type: 'Số 2' } }, NOW, 'req-1')
    expect(sent.at(-1)).toContain('Ao nào?')

    // Follow-up answers both missing fields naturally (12.5kg -> card)
    await zalo.handleText(zUser, 'm2', 'ao A1, 12.5 kg', NOW)
    expect(followUps[0]).toMatchObject({ activeFlow: FEED_DEF.kind, collectedSlots: { feed_type: 'Số 2' } })
    await zalo.applyIntent(zUser, { type: 'action', name: FEED_DEF.kind, args: { pond_code: 'A1', amount_kg: 12.5 } }, NOW, 'req-2')
    expect(sent.at(-1)).toContain('Ao A1 - Số 2: 12.5 kg')

    // At card, user adjusts to 500 kg -> guardrail blocks and asks again with boundsReasonVi
    await zalo.handleText(zUser, 'm3', 'đổi thành 500 kg đi', NOW)
    await zalo.applyIntent(zUser, { type: 'action', name: FEED_DEF.kind, args: { amount_kg: 500 } }, NOW, 'req-3')
    expect(sent.at(-1)).toContain('Tối đa 200 kg một lần.')
    expect(sent.at(-1)).toContain('Bao nhiêu kg?')

    // Valid fix + Gửi
    await zalo.handleText(zUser, 'm4', '15', NOW)
    expect(sent.at(-1)).toContain('Ao A1 - Số 2: 15 kg')
    await zalo.handleText(zUser, 'm5', 'Gửi', NOW)
    expect(sent.at(-1)).toBe('Đã gửi để duyệt')
    expect(drafts.execute).toHaveBeenCalledTimes(1)
  })
})
