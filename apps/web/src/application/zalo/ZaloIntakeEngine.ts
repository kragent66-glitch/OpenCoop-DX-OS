// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CARD_STEP, PHOTO_FIELD } from '@/application/agent/intake/schema-flow'
import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { NATURAL_CANCEL } from '@/application/telegram/chat/normalize'
import type { FollowUpFlowContext } from '@/application/telegram/chat/ChatEngine'
import type { ChatAction, ChatUser, FlowStep, Intent, PhotoStore } from '@/application/telegram/chat/types'
import { PolicyCheckUnavailableError, ValidationError } from '@/domain/errors'
import type { ZaloChoice, ZaloConversation, ZaloConversationRepository } from '@/domain/zalo/ports/ZaloConversationRepository'
import type { Tenant } from '@/lib/api/tenant'

export interface ZaloUser {
  zaloUserId: string
  /** Built by the caller from the live role (`roles.read`), never from the link. */
  tenant: Tenant
  userName: string
}

export const FLOW_TTL_MS = 15 * 60 * 1000
/** The assistant answers within 60 s or the request expires; the waiting mark outlives that a little. */
export const WAIT_TTL_MS = 3 * 60 * 1000
const SOURCE_KEY = '__source_ref'
/** The assistant request a waiting sentence started: only its own answer may start the flow. */
const REQUEST_KEY = '__request_id'
/** The follow-up assistant request submitted from inside an active flow or confirmation card. */
const FOLLOW_UP_REQUEST_KEY = '__followup_request_id'

export const ZALO_TEXT = {
  waiting: 'Mình đang xử lý tin trước của bạn, bạn đợi một chút nhé.',
  timeout: 'Trợ lý chưa trả lời kịp, bạn gửi lại tin nhé.',
  offline: 'Trợ lý chưa sẵn sàng, bạn thử lại sau ít phút nhé.',
  cancelled: 'Đã huỷ.',
  nothingToDo: 'Chưa có việc nào đang làm. Hãy nhắn việc bạn cần ghi.',
  gone: 'Việc này không còn dùng được, bạn thử lại sau nhé.',
  retry: 'Chưa gửi được, bạn trả lời "Gửi" lần nữa sau ít phút hoặc "Huỷ" để dừng.',
  noPhotoNeeded: 'Mình chưa cần ảnh lúc này.',
  pickByNumber: 'Trả lời bằng số.',
  confirm: 'Trả lời "Gửi" để gửi cho người duyệt, hoặc "Huỷ" để dừng.',
  blocked: 'Không gửi được. Trả lời "Huỷ" để dừng.',
  invalidAnyNumber: 'Bạn nhập một số nhé.',
  guidance: (examples: readonly string[]) =>
    `Mình chưa hiểu bạn muốn ghi việc gì.${examples.length ? ` Bạn thử nhắn, ví dụ: ${examples.slice(0, 2).join('; ')}.` : ' Hãy nhắn ngắn gọn việc cần ghi.'}`,
  range: (min: number, max: number) => `Nhập một số từ ${min} đến ${max}.`,
  atLeast: (min: number) => `Nhập một số từ ${min} trở lên.`,
  atMost: (max: number) => `Nhập một số không quá ${max}.`,
  textLength: (min: number, max: number) => `Nhập từ ${min} đến ${max} ký tự.`,
} as const

export interface ZaloIntakeEngineDeps {
  conversations: ZaloConversationRepository
  /** Queues one chat reply for the Zalo user (`zalo_cs_outbox`, kind chat). */
  reply(htxCode: string, zaloUserId: string, text: string): Promise<void>
  /** The chat flow of a plugin action that takes drafts from users; built-in tea flows are never offered. */
  actionOf(htxCode: string, name: string): ChatAction | undefined
  /** Starts an assistant request for the sentence and returns its id; null when the cooperative's agent is offline. */
  submit(user: ZaloUser, text: string, now: Date): Promise<string | null>
  /** Starts an in-flow follow-up request with collected slots so natural-language edits work mid-conversation. */
  submitFollowUp?(user: ZaloUser, text: string, now: Date, followUp: FollowUpFlowContext): Promise<string | null>
  photos: PhotoStore
  /** Clears the flow state kept for the assistant when a flow ends (sent, cancelled, expired). */
  sessions?: Pick<ChatSessionService, 'endFlow'>
  /** Example sentences of the actions this sender may start, for the guidance. */
  examples?(user: ZaloUser): Promise<string[]>
}

type State = Record<string, unknown>
const normalize = (text: string): string =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const payloadOf = (state: State): State => Object.fromEntries(Object.entries(state).filter(([key, value]) => !key.startsWith('__') && value !== null))
const chatUserOf = (user: ZaloUser): ChatUser => ({ tenant: user.tenant as ChatUser['tenant'], userName: user.userName, householdId: null, telegramUserId: `zalo:${user.zaloUserId}`, chatId: 0 })

/**
 * The text-only chat of a linked Zalo user for the plugin actions that take drafts (spec 4.6): numbered options, answers by
 * number, "Gửi"/"Huỷ" at the end. It builds on the same `ChatAction` objects as Telegram, keeps its state in
 * `zalo_conversations`, and has no path that decides a proposal: approving is only done in the app or on Telegram.
 */
export class ZaloIntakeEngine {
  constructor(private readonly deps: ZaloIntakeEngineDeps) {}

  /** A message of a linked sender, already deduplicated and verified by the webhook. */
  async handleText(user: ZaloUser, msgId: string, text: string, now: Date): Promise<void> {
    const word = normalize(text)
    const conv = await this.live(user, now)
    if (!conv) {
      if (NATURAL_CANCEL.has(word) || word === 'gui') return this.say(user, ZALO_TEXT.nothingToDo)
      const requestId = await this.deps.submit(user, text, now)
      if (!requestId) return this.say(user, ZALO_TEXT.offline)
      // The assistant answers later; the message id is kept so the draft it leads to is named after this first message.
      return this.deps.conversations.save({
        zaloUserId: user.zaloUserId, htxCode: user.tenant.htxCode, flow: null, step: null,
        state: { [SOURCE_KEY]: `zalo:${msgId}`, [REQUEST_KEY]: requestId }, options: [], expiresAt: new Date(now.getTime() + WAIT_TTL_MS),
      })
    }
    if (NATURAL_CANCEL.has(word)) return this.drop(user, ZALO_TEXT.cancelled)
    if (conv.flow === null) return this.say(user, ZALO_TEXT.waiting)
    const action = this.deps.actionOf(user.tenant.htxCode, conv.flow)
    if (!action || !this.allowed(action, user)) return this.drop(user, ZALO_TEXT.gone)
    const index = conv.step ?? 0
    if (index >= action.steps.length) {
      if (word === 'gui') return this.send(user, conv, action, now)
      if (await this.tryFollowUp(user, conv, action.name, CARD_STEP, text, now)) return
      return this.card(user, conv, action, now)
    }
    return this.answer(user, conv, action, action.steps[index], index, text, now)
  }

  private async tryFollowUp(
    user: ZaloUser,
    conv: ZaloConversation,
    activeFlow: string,
    activeStep: string,
    text: string,
    now: Date
  ): Promise<boolean> {
    if (!this.deps.submitFollowUp) return false
    const reqId = await this.deps.submitFollowUp(user, text, now, {
      activeFlow,
      activeStep,
      collectedSlots: payloadOf(conv.state),
    })
    if (!reqId) return false
    await this.deps.conversations.save({
      ...conv,
      state: { ...conv.state, [FOLLOW_UP_REQUEST_KEY]: reqId },
      expiresAt: new Date(now.getTime() + FLOW_TTL_MS),
    })
    return true
  }

  /** An image that was downloaded and checked by the relay: it answers a photo step, nothing else. */
  async handleImage(user: ZaloUser, _msgId: string, photo: { bytes: Buffer; mimeType: 'image/jpeg' | 'image/png' }, now: Date): Promise<void> {
    const conv = await this.live(user, now)
    const action = conv?.flow ? this.deps.actionOf(user.tenant.htxCode, conv.flow) : undefined
    const step = conv && action ? action.steps[conv.step ?? -1] : undefined
    if (!conv || !action || !step || step.kind !== 'photo' || !this.allowed(action, user)) return this.say(user, ZALO_TEXT.noPhotoNeeded)
    const key = step.photoKey(chatUserOf(user), photo.mimeType)
    await this.deps.photos.put(key, photo.bytes, photo.mimeType)
    await this.advance(user, { ...conv, state: { ...conv.state, [step.slot]: key } }, action, now)
  }

  /**
   * The assistant's intent for the waiting sentence: a plugin action starts its flow; anything else gets the guidance. An
   * answer counts only while that very request is the one the member waits for: after "Huỷ", a newer sentence, expiry or a
   * running flow it is dropped without a word.
   */
  async applyIntent(user: ZaloUser, intent: Intent, now: Date, requestId: string): Promise<void> {
    const waiting = await this.live(user, now)
    const isInitial = waiting?.flow === null && waiting.state[REQUEST_KEY] === requestId
    const isFollowUp = waiting !== null && waiting.flow !== null && waiting.state[FOLLOW_UP_REQUEST_KEY] === requestId
    if (!waiting || (!isInitial && !isFollowUp)) return

    const cleanState = { ...waiting.state }
    delete cleanState[FOLLOW_UP_REQUEST_KEY]

    if (intent.reset) return this.drop(user, ZALO_TEXT.cancelled)

    const action = intent.type === 'action' && intent.name.startsWith('app.') ? this.deps.actionOf(user.tenant.htxCode, intent.name) : undefined
    if (intent.type !== 'action' || !action || !this.allowed(action, user)) {
      if (isFollowUp) {
        await this.deps.conversations.save({ ...waiting, state: cleanState, expiresAt: new Date(now.getTime() + FLOW_TTL_MS) })
      } else {
        await this.deps.conversations.delete(user.zaloUserId)
      }
      // Never a free answer of the model: it only coordinates.
      return this.say(user, ZALO_TEXT.guidance((await this.deps.examples?.(user)) ?? []))
    }

    const { slots, extra } = action.prefill ? action.prefill(intent.args) : { slots: {}, extra: {} }
    const existing = isFollowUp && waiting.flow === action.name ? payloadOf(cleanState) : {}
    const validNew = await this.validatedSlots(user, action, slots)
    for (const key of Object.keys(intent.args)) {
      if (!(key in validNew)) delete existing[key]
    }
    const mergedSlots = { ...existing, ...validNew }
    const sourceRef = typeof cleanState[SOURCE_KEY] === 'string' ? cleanState[SOURCE_KEY] : `zalo:${now.getTime()}`
    const conv: ZaloConversation = {
      zaloUserId: user.zaloUserId,
      htxCode: user.tenant.htxCode,
      flow: action.name,
      step: null,
      state: { ...mergedSlots, ...extra, [SOURCE_KEY]: sourceRef },
      options: [],
      expiresAt: new Date(now.getTime() + FLOW_TTL_MS),
    }
    const next = action.steps.findIndex((step) => conv.state[step.slot] === undefined)
    let note: string | undefined = intent.replyVi
    if (next !== -1) {
      const nextStep = action.steps[next]
      if ((nextStep.kind === 'integer' || nextStep.kind === 'number') && typeof intent.args[nextStep.slot] === 'number') {
        const val = intent.args[nextStep.slot] as number
        if (val < nextStep.min || val > nextStep.max) note = this.numberRefusal(nextStep, val)
      }
    }
    await this.advance(user, conv, action, now, note)
  }

  private async validatedSlots(user: ZaloUser, action: ChatAction, rawSlots: State): Promise<State> {
    const out: State = {}
    const chat = chatUserOf(user)
    for (const step of action.steps) {
      if (!(step.slot in rawSlots)) continue
      const val = rawSlots[step.slot]
      if (step.kind === 'integer' || step.kind === 'number') {
        if (typeof val === 'number' && Number.isFinite(val) && val >= step.min && val <= step.max) out[step.slot] = val
      } else if (step.kind === 'text') {
        if (typeof val === 'string' && val.length >= (step.minLength ?? 1) && val.length <= step.maxLength) out[step.slot] = val
      } else if (step.kind === 'choice' && typeof val === 'string') {
        const choices = await step.choices(chat, rawSlots)
        const wanted = normalize(val)
        const hit = choices.find((c) => c.value === val || normalize(c.label) === wanted)
        if (hit) out[step.slot] = hit.value
      }
    }
    return out
  }

  private allowed(action: ChatAction, user: ZaloUser): boolean {
    return (action.roles as readonly string[]).includes(user.tenant.role)
  }

  private async live(user: ZaloUser, now: Date): Promise<ZaloConversation | null> {
    const conv = await this.deps.conversations.get(user.zaloUserId)
    if (!conv) return null
    if (conv.expiresAt.getTime() <= now.getTime() || conv.htxCode !== user.tenant.htxCode) {
      await this.deps.conversations.delete(user.zaloUserId)
      if (conv.flow !== null) await this.deps.sessions?.endFlow(conv.htxCode, 'zalo', user.zaloUserId)
      return null
    }
    return conv
  }

  private say(user: ZaloUser, text: string): Promise<void> {
    return this.deps.reply(user.tenant.htxCode, user.zaloUserId, text)
  }

  private async drop(user: ZaloUser, text: string): Promise<void> {
    await this.deps.conversations.delete(user.zaloUserId)
    await this.deps.sessions?.endFlow(user.tenant.htxCode, 'zalo', user.zaloUserId)
    await this.say(user, text)
  }

  /** The first step with no answer yet, or the card when every step is answered. */
  private async advance(user: ZaloUser, conv: ZaloConversation, action: ChatAction, now: Date, note?: string): Promise<void> {
    const next = action.steps.findIndex((step) => conv.state[step.slot] === undefined)
    const base = { ...conv, expiresAt: new Date(now.getTime() + FLOW_TTL_MS) }
    if (next === -1) return this.card(user, { ...base, step: action.steps.length, options: [] }, action, now)
    return this.ask(user, base, action, next, note)
  }

  private async ask(user: ZaloUser, conv: ZaloConversation, action: ChatAction, index: number, note?: string): Promise<void> {
    const step = action.steps[index]
    let options: ZaloChoice[] = []
    let text = step.promptVi
    if (step.kind === 'choice') {
      options = await step.choices(chatUserOf(user), conv.state)
      text = `${step.promptVi}\n${options.map((o, i) => `${i + 1}. ${o.label}`).join('\n')}\n${ZALO_TEXT.pickByNumber}`
    }
    await this.deps.conversations.save({ ...conv, step: index, options })
    await this.say(user, note ? `${note}\n${text}` : text)
  }

  private async answer(user: ZaloUser, conv: ZaloConversation, action: ChatAction, step: FlowStep, index: number, raw: string, now: Date): Promise<void> {
    const text = raw.trim()
    const refuse = (note?: string) => this.ask(user, conv, action, index, note)
    let value: string | number
    if (step.kind === 'choice') {
      const word = normalize(text)
      const picked = /^\d{1,3}$/.test(text) ? conv.options[Number(text) - 1] : conv.options.find((o) => normalize(o.label) === word)
      if (!picked) {
        if (!/^\d{1,3}$/.test(text) && (await this.tryFollowUp(user, conv, action.name, step.slot, text, now))) return
        return refuse()
      }
      value = picked.value
    } else if (step.kind === 'integer' || step.kind === 'number') {
      const normalized = text.replace(',', '.')
      if (!(step.kind === 'number' ? /^-?\d+(\.\d{1,2})?$/ : /^-?\d+$/).test(normalized)) {
        if (await this.tryFollowUp(user, conv, action.name, step.slot, text, now)) return
        return refuse()
      }
      const num = Number(normalized)
      if (num < step.min || num > step.max) return refuse(this.numberRefusal(step, num))
      value = num
    } else if (step.kind === 'text') {
      if (text.length < (step.minLength ?? 1) || text.length > step.maxLength) return refuse(ZALO_TEXT.textLength(step.minLength ?? 1, step.maxLength))
      value = text
    } else {
      return refuse() // a photo step: the image arrives through handleImage
    }
    await this.advance(user, { ...conv, state: { ...conv.state, [step.slot]: value } }, action, now)
  }

  private numberRefusal(step: Extract<FlowStep, { kind: 'integer' | 'number' }>, value: number): string {
    const { bound } = step
    if (step.boundsReasonVi && bound && ((bound.min !== undefined && value < bound.min) || (bound.max !== undefined && value > bound.max))) return step.boundsReasonVi
    const lowOpen = step.min === Number.NEGATIVE_INFINITY
    const highOpen = step.max === Number.POSITIVE_INFINITY
    if (lowOpen && highOpen) return ZALO_TEXT.invalidAnyNumber
    if (lowOpen) return ZALO_TEXT.atMost(step.max)
    if (highOpen) return ZALO_TEXT.atLeast(step.min)
    return ZALO_TEXT.range(step.min, step.max)
  }

  private async card(user: ZaloUser, conv: ZaloConversation, action: ChatAction, now: Date): Promise<void> {
    const parsed = action.payloadSchema.safeParse(payloadOf(conv.state))
    if (!parsed.success) return this.drop(user, ZALO_TEXT.gone)
    const chat = chatUserOf(user)
    const review = (await action.review?.(parsed.data, chat)) ?? { lines: [], blocked: false }
    const lines = [
      action.titleVi, ...(await action.preview(parsed.data, chat)), ...review.lines,
      ...(action.consequenceVi ? [action.consequenceVi] : []), review.blocked ? ZALO_TEXT.blocked : ZALO_TEXT.confirm,
    ]
    await this.deps.conversations.save({ ...conv, step: action.steps.length, options: [], expiresAt: new Date(now.getTime() + FLOW_TTL_MS) })
    await this.say(user, lines.join('\n'))
  }

  private async send(user: ZaloUser, conv: ZaloConversation, action: ChatAction, now: Date): Promise<void> {
    const parsed = action.payloadSchema.safeParse(payloadOf(conv.state))
    if (!parsed.success) return this.drop(user, ZALO_TEXT.gone)
    const chat = chatUserOf(user)
    if ((await action.review?.(parsed.data, chat))?.blocked) return this.card(user, conv, action, now)
    const photoKey = typeof conv.state[PHOTO_FIELD] === 'string' ? (conv.state[PHOTO_FIELD] as string) : undefined
    const sourceRef = typeof conv.state[SOURCE_KEY] === 'string' ? (conv.state[SOURCE_KEY] as string) : undefined
    try {
      const done = await action.execute(parsed.data, chat, { photos: this.deps.photos }, now, { ...(sourceRef && { sourceRef }), ...(photoKey && { photoKey }) })
      await this.drop(user, done)
    } catch (err) {
      // A refusal ends the flow with its reason; a failure that may pass keeps it so "Gửi" can be tried again.
      if (err instanceof ValidationError) return this.drop(user, err.message)
      if (err instanceof PolicyCheckUnavailableError) return this.say(user, err.message || ZALO_TEXT.retry)
      await this.say(user, ZALO_TEXT.retry)
    }
  }
}
