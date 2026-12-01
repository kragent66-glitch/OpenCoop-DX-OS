// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { randomBytes } from 'node:crypto'
import { formatVnDate } from '@/application/agent/actions/journal-labels'
import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { DomainError } from '@/domain/errors'
import { isLabsEnabled } from '@/lib/labs'
import { logger } from '@/lib/logger'
import { signCallbackDataV2 } from '@/domain/telegram/callback-data'
import type { TelegramConversation, TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { TELEGRAM_BUTTON, TELEGRAM_TEXT } from '../messages'
import type { OutboxReply, UpdateResponse } from '../TelegramUpdateHandler'
import type { ReplyButton } from '../TelegramUpdateHandler'
import { CARD_STEP, PHOTO_FIELD } from '@/application/agent/intake/schema-flow'
import { intakePhotoKey } from '@/infrastructure/storage/intake-photo-key'
import { menuKeyboard, MENU_LABEL, type MenuKey } from './menu'
import { editButton } from './mini-app'
import { NATURAL_CANCEL, normalizeText } from './normalize'
import { commandOf, routeText } from './router'
import type { BulletinSpeech } from './speech'
import type {
  ActionName,
  AppActionKind,
  ArgHint,
  Choice,
  ChatAction,
  ChatTool,
  ChatUser,
  ExecuteMeta,
  Intent,
  PhotoStore,
  ToolName,
} from './types'

export const FLOW_TTL_MS = 30 * 60 * 1000
export const CARD_TTL_MS = 10 * 60 * 1000
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const CHOICE_BUTTON_LIMIT = 8
export const TOOL_LINE_MAX = 7
export const NO_DATA_VI = 'Chưa có dữ liệu.'
const SYSTEM_FAILURE_VI = 'Có lỗi hệ thống. Vui lòng thử lại sau.'
/** Shown instead of the step prompt when a choice list is too long for buttons (contract C6, parcel steps). */
const TYPED_CHOICE_PROMPT_VI = 'Nhập mã thửa, ví dụ TC-A1:'
const NOT_YET_COMMANDS: readonly string[] = ['/chiendich', '/tuvanhanh', '/dung']
const COMMAND_TOOL: Record<string, ToolName> = { '/tomtat': 'today', '/cho': 'pending' }
const COMMAND_ACTION: Record<string, ActionName> = { '/nhatky': 'journal.create', '/benh': 'disease.report' }
const MENU_KEYS = Object.keys(MENU_LABEL) as MenuKey[]

/** Keys of a flow state that are the engine's own bookkeeping, never answers (the payload is built without them). */
const CHOICES_KEY = '__choices'
/** The message that started a plugin flow; it survives in the flow state so the draft it makes is named after it. */
const SOURCE_KEY = '__source_ref'
/** What the sentence filled for a plugin action, kept so the steps after the first question are not asked again. */
const PREFILL_KEY = '__prefill'
/** The photo of a plugin draft (a key under `intake/`): sent with the sentence, or answered at the photo step. */
const PHOTO_KEY = PHOTO_FIELD
const KEPT_META = [SOURCE_KEY, PREFILL_KEY, PHOTO_KEY]
/** The follow-up request a flow waits for: only its own answer may change the flow. */
const FOLLOW_UP_KEY = '__followup_request_id'
const CARD_FIRST = -1
const CARD_SECOND = -2

type Buttons = ReplyButton[][]
type Meta = Record<string, unknown>

/** The conversation calls the engine makes; the handler passes the Prisma repository. */
export type ConversationStore = Pick<TelegramRepository, 'conversationOf' | 'setFlow' | 'deleteConversation' | 'auditEvent'>

/** Context forwarded to A7 when a user replies naturally inside an active action flow. */
export interface FollowUpFlowContext {
  activeFlow: string
  activeStep: string
  collectedSlots: Record<string, unknown>
}

/** Starts a request for the assistant; false when the cooperative's agent is offline or the text is too long. */
export interface AssistantSubmitter {
  /** `messageId` is the Telegram message of the sentence; it names the draft a plugin action may produce. `photoKey` is the photo sent with it. */
  submit(user: ChatUser, text: string, now: Date, messageId?: number, photoKey?: string): Promise<boolean>
  /** The id of the request made, or null when the agent is offline or the text is too long. */
  submitFollowUp?(user: ChatUser, text: string, now: Date, followUp: FollowUpFlowContext, messageId?: number): Promise<string | null>
}

export interface ProposalMessage {
  text: string
  buttons: Buttons
}

export interface ChatEngineDeps {
  repo: ConversationStore
  tools: readonly ChatTool[]
  actions: readonly ChatAction[]
  photos: PhotoStore
  /** Read-aloud of the bulletin (`Nghe`). Absent: the button answers that it cannot read now. */
  speech?: BulletinSpeech
  requests: AssistantSubmitter
  callbackKey: string
  /** Mini-app requests by chat (M13): a manager's sentence that asks for an app. Absent: the sentence goes to the assistant. */
  appRequests?: { submit(user: ChatUser, text: string): Promise<string> }
  /** Approver messages of open proposals, for the tool `pending` (built the way the notifier builds them). */
  proposalMessages: (htxCode: string, proposalIds: string[]) => Promise<ProposalMessage[]>
  /** The plugin action `app.<id>.<action>` of this cooperative that accepts user drafts; they are reached by sentence only. */
  appActions?: (htxCode: string, name: string) => ChatAction | undefined
  /** True when a plugin action of this sender's cooperative takes a photo from their role: only then is a captioned photo kept for the draft. */
  photoIntake?: (user: ChatUser) => Promise<boolean>
  /** Loads the plugin actions before a flow of one is resumed (the catalogue of a fresh process starts empty). */
  warmApps?: () => Promise<void>
  /** Clears the flow state kept for the assistant when a flow ends (sent, cancelled, expired). */
  sessions?: Pick<ChatSessionService, 'endFlow'>
}

/** Which request an assistant answer belongs to, so a follow-up answer that is no longer current is dropped. */
export interface AnsweredRequest {
  requestId: string
  /** The request was made inside an open flow (its context carried the flow). */
  followUp: boolean
}

export interface CallbackPress {
  telegramUserId: string
  /** The step token from the button (or `menu`). */
  c: string
  /** The button step. */
  s: string
  chatId: number
  messageId: number
}

/** An image that came with a sentence. */
type AttachedPhoto = Extract<IncomingPhoto, { kind: 'image' }>

export type IncomingPhoto =
  | { kind: 'image'; bytes: Buffer; mimeType: 'image/jpeg' | 'image/png' }
  | { kind: 'error'; reason: 'too_large' | 'download_failed' }

export type IncomingVoice =
  | { kind: 'text'; text: string }
  | { kind: 'error'; reason: 'too_long' | 'stt_unavailable' }

const send = (chatId: number, text: string, buttons?: Buttons): OutboxReply =>
  buttons ? { op: 'send', chat_id: chatId, text, buttons } : { op: 'send', chat_id: chatId, text }

const edit = (chatId: number, messageId: number, text: string, buttons?: Buttons): OutboxReply =>
  buttons
    ? { op: 'edit', chat_id: chatId, edit_message_id: messageId, text, buttons }
    : { op: 'edit', chat_id: chatId, edit_message_id: messageId, text }

const only = (replies: OutboxReply[]): UpdateResponse => ({ replies })

const callbackOnly = (replies: OutboxReply[], answer = '', alert = false): UpdateResponse => ({
  replies,
  answer_callback: { text: answer, show_alert: alert },
})

const newToken = (): string => randomBytes(8).toString('base64url')
const expired = (row: TelegramConversation, now: Date): boolean => row.expiresAt.getTime() <= now.getTime()
/** State key of a heard sentence waiting inside a flow, and the ops of its buttons (M15). */
const VOICE_IN_FLOW = '__voice'
const VOICE_IN_FLOW_OPS = ['vok', 'vedit', 'vno']
const flowInputOf = (row: TelegramConversation) => ({
  telegramUserId: row.telegramUserId,
  flow: row.flow ?? '',
  step: row.step,
  state: row.state,
  token: row.token,
  cardMessageId: row.cardMessageId,
  expiresAt: row.expiresAt,
})
const withoutMeta = (state: Meta): Meta =>
  Object.fromEntries(Object.entries(state).filter(([key]) => KEPT_META.includes(key) || !key.startsWith('__')))
/** The action's payload: no meta keys, and a skipped step (stored as null so it is not asked again) left out. */
const payloadOf = (state: Meta): Meta =>
  Object.fromEntries(Object.entries(state).filter(([key, value]) => !key.startsWith('__') && value !== null))

/** What to say when a typed number is not accepted: the plugin's reason when it crossed the plugin's own bound, else the range. */
function numberRefusal(step: { min: number; max: number; boundsReasonVi?: string; bound?: { min?: number; max?: number } }, value: number, decimal: boolean): string {
  const { bound } = step
  if (step.boundsReasonVi && bound && ((bound.min !== undefined && value < bound.min) || (bound.max !== undefined && value > bound.max))) return step.boundsReasonVi
  const lowOpen = step.min === Number.NEGATIVE_INFINITY
  const highOpen = step.max === Number.POSITIVE_INFINITY
  if (lowOpen && highOpen) return TELEGRAM_TEXT.invalidAnyNumber
  if (lowOpen) return TELEGRAM_TEXT.atMost(step.max)
  if (highOpen) return TELEGRAM_TEXT.atLeast(step.min)
  return decimal ? TELEGRAM_TEXT.invalidDecimal(step.min, step.max) : TELEGRAM_TEXT.invalidNumber(step.min, step.max)
}

const rowsOfTwo = <T>(items: T[]): T[][] => {
  const rows: T[][] = []
  for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2))
  return rows
}

/** Keeps only the hinted arguments whose type fits; anything else A7 sent is dropped (contract C6). */
export function sanitizeArgs(hints: readonly ArgHint[], args: Record<string, unknown>): Meta {
  const out: Meta = {}
  for (const hint of hints) {
    const value = args[hint.name]
    if (hint.type === 'string' && typeof value === 'string' && value.length <= 1000) out[hint.name] = value.trim()
    else if (hint.type === 'integer' && Number.isInteger(value)) out[hint.name] = value
    else if (hint.type === 'number' && typeof value === 'number' && Number.isFinite(value)) out[hint.name] = value
    else if (hint.type === 'enum' && typeof value === 'string' && hint.values?.includes(value)) out[hint.name] = value
  }
  return out
}

/**
 * The conversation of one linked Telegram user: menu, commands, routed sentences, flows that end in a card, and the
 * assistant hand-off. The web decides every step; tools and actions are injected and never see Telegram.
 */
export class ChatEngine {
  constructor(private readonly deps: ChatEngineDeps) {}

  async menu(user: ChatUser): Promise<UpdateResponse> {
    await this.discard(user.telegramUserId, user.tenant.htxCode)
    return only([send(user.chatId, TELEGRAM_TEXT.menuPrompt, menuKeyboard(user.tenant.role, this.deps.callbackKey, user.packs))])
  }

  /** A private text message from a linked user, after the M2 reject reason has had its turn in the handler. */
  async onText(user: ChatUser, rawText: string, now: Date, messageId?: number, photo?: AttachedPhoto): Promise<UpdateResponse> {
    const text = rawText.trim()
    const command = commandOf(text)
    const open = await this.deps.repo.conversationOf(user.telegramUserId)
    await this.warm(open?.flow)
    if (open?.kind === 'flow') {
      if (command) {
        // A command replaces the flow it interrupts.
        await this.discard(user.telegramUserId, user.tenant.htxCode)
      } else if (expired(open, now)) {
        await this.discard(user.telegramUserId, user.tenant.htxCode)
        return only([send(user.chatId, TELEGRAM_TEXT.flowExpired)])
      } else {
        return this.textInFlow(user, open, text, now)
      }
    }

    // A typed message replaces a heard sentence that is still waiting, so its old Đúng button goes stale.
    if (open?.kind === 'voice') await this.deps.repo.deleteConversation(user.telegramUserId)

    if (command) return this.command(user, command, text, now)
    const route = routeText(text)
    if (route?.kind === 'tool') return this.runTool(user, route.name, route.args ?? {}, now)
    if (route?.kind === 'action') return this.startAction(user, route.name, {}, now)
    if (route?.kind === 'app_request' && user.tenant.role === 'manager' && this.deps.appRequests) {
      if (!isLabsEnabled()) return only([send(user.chatId, TELEGRAM_TEXT.featureNotOpen)])
      return only([send(user.chatId, await this.deps.appRequests.submit(user, text))])
    }
    return this.askAssistant(user, text, now, messageId, photo)
  }

  /** A photo's caption is the message text unless a flow waits for this photo: inside a photo step the photo wins. */
  async onPhoto(user: ChatUser, photo: IncomingPhoto, now: Date, caption = '', messageId?: number): Promise<UpdateResponse> {
    const chat = user.chatId
    const open = await this.deps.repo.conversationOf(user.telegramUserId)
    const text = caption.trim()
    if (text && !this.waitsForPhoto(open, now, user.tenant.htxCode)) {
      // The caption is the sentence; an image that came through is kept for the draft it may produce.
      const fits = photo.kind === 'image' && photo.bytes.length <= PHOTO_MAX_BYTES
      const attached = fits && (await this.deps.photoIntake?.(user)) ? photo : undefined
      return this.onText(user, text, now, messageId, attached)
    }
    if (open?.kind !== 'flow' || open.flow === null) return only([send(chat, TELEGRAM_TEXT.photoOutsideFlow)])
    if (expired(open, now)) {
      await this.discard(user.telegramUserId, user.tenant.htxCode)
      return only([send(chat, TELEGRAM_TEXT.flowExpired)])
    }
    if (open.flow === 'ask') return only([send(chat, TELEGRAM_TEXT.expectText)])
    const action = this.actionNamed(open.flow, user.tenant.htxCode)
    if (!action || open.step === null) {
      await this.discard(user.telegramUserId, user.tenant.htxCode)
      return only([send(chat, TELEGRAM_TEXT.flowExpired)])
    }
    if (open.step < 0) return only([send(chat, TELEGRAM_TEXT.expectChoice)])

    const step = action.steps[open.step]
    if (step.kind !== 'photo') {
      return only([send(chat, step.kind === 'choice' ? TELEGRAM_TEXT.expectChoice : TELEGRAM_TEXT.expectText)])
    }
    if (photo.kind === 'error') {
      return only([send(chat, photo.reason === 'too_large' ? TELEGRAM_TEXT.photoTooLarge : TELEGRAM_TEXT.photoFailed)])
    }
    if (photo.bytes.length > PHOTO_MAX_BYTES) return only([send(chat, TELEGRAM_TEXT.photoTooLarge)])

    const key = step.photoKey(user, photo.mimeType)
    await this.deps.photos.put(key, photo.bytes, photo.mimeType)
    return this.advance(user, action, { ...open.state, [step.slot]: key }, open.step + 1, now)
  }

  /** A voice message the relay turned into text (or could not). Nothing runs until the person presses Đúng. */
  async onVoice(user: ChatUser, voice: IncomingVoice, now: Date): Promise<UpdateResponse> {
    const chat = user.chatId
    if (voice.kind === 'error') {
      return only([send(chat, voice.reason === 'too_long' ? TELEGRAM_TEXT.voiceTooLong : TELEGRAM_TEXT.voiceUnavailable)])
    }
    const text = voice.text.trim()
    if (!text) return only([send(chat, TELEGRAM_TEXT.voiceUnclear)])

    // In the middle of a flow the heard sentence waits inside it (a `__` key never reaches the payload), so a spoken
    // answer such as "hai lít" does not throw away the half-filled card. Its buttons carry the flow's own token.
    const open = await this.deps.repo.conversationOf(user.telegramUserId)
    if (open?.kind === 'flow' && open.flow !== null && open.token && !expired(open, now)) {
      await this.deps.repo.setFlow({ ...flowInputOf(open), state: { ...open.state, [VOICE_IN_FLOW]: text } })
      const inFlow: Buttons = [[
        this.button(open.token, 'vok', TELEGRAM_BUTTON.voiceOk),
        this.button(open.token, 'vedit', TELEGRAM_BUTTON.voiceEdit),
        this.button(open.token, 'vno', TELEGRAM_BUTTON.voiceDrop),
      ]]
      return only([send(chat, TELEGRAM_TEXT.voiceHeard(text), inFlow)])
    }

    // The heard sentence replaces a flow that could not take it (expired), and so its photos.
    if (open?.kind === 'flow') await this.dropPhotos(open)
    const token = newToken()
    await this.deps.repo.setFlow({
      telegramUserId: user.telegramUserId,
      kind: 'voice',
      flow: 'voice',
      step: null,
      state: { text },
      token,
      cardMessageId: null,
      expiresAt: new Date(now.getTime() + CARD_TTL_MS),
    })
    const buttons: Buttons = [[
      this.button(token, 'vok', TELEGRAM_BUTTON.voiceOk),
      this.button(token, 'vedit', TELEGRAM_BUTTON.voiceEdit),
      this.button(token, 'cancel', TELEGRAM_BUTTON.cancel),
    ]]
    return only([send(chat, TELEGRAM_TEXT.voiceHeard(text), buttons)])
  }

  onLocation(user: ChatUser, latitude: number, longitude: number, now: Date): Promise<UpdateResponse> {
    return this.runTool(user, 'nearby', { latitude, longitude }, now)
  }

  /**
   * A button press. `user` is the live read of the presser (null when the link no longer grants a role); the token
   * must be the one the presser's conversation holds now, otherwise the button is stale.
   */
  async onCallback(user: ChatUser | null, press: CallbackPress, now: Date): Promise<UpdateResponse> {
    const chat = press.chatId
    if (press.c === 'menu') {
      if (!user) return callbackOnly([], TELEGRAM_TEXT.noPermission('Trợ lý Telegram'), true)
      return this.menuPress(user, press, now)
    }

    const row = await this.deps.repo.conversationOf(press.telegramUserId)
    await this.warm(row?.flow)
    if (row?.kind === 'voice' && row.token === press.c) return this.voicePress(user, row, press, now)
    if (row?.kind === 'flow' && row.token === press.c && VOICE_IN_FLOW_OPS.includes(press.s)) {
      return this.voiceInFlowPress(user, row, press, now)
    }
    if (!row || row.kind !== 'flow' || row.token !== press.c) return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
    const action = this.actionNamed(row.flow, user?.tenant.htxCode)
    if (!action) return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
    if (!user || !action.roles.includes(user.tenant.role)) {
      return callbackOnly([], TELEGRAM_TEXT.noPermission(action.titleVi), true)
    }
    if (this.lacksPack(user, action)) return callbackOnly([], TELEGRAM_TEXT.packMissing(action.titleVi), true)

    const isCard = row.step !== null && row.step < 0
    if (expired(row, now)) {
      await this.discard(press.telegramUserId, user?.tenant.htxCode)
      const text = isCard ? TELEGRAM_TEXT.cardExpired : TELEGRAM_TEXT.flowExpired
      return callbackOnly([edit(chat, press.messageId, text)], text, true)
    }
    if (press.s === 'cancel') {
      await this.discard(press.telegramUserId, user?.tenant.htxCode)
      return callbackOnly([edit(chat, press.messageId, TELEGRAM_TEXT.flowCancelled)])
    }
    if (isCard) return this.cardPress(user, row, action, press, now)
    return this.stepPress(user, row, action, press, now)
  }

  /** Đúng replays the heard text as if typed; Sửa and Huỷ drop it. Expired, or a user without a role, sends nothing on. */
  private async voicePress(user: ChatUser | null, row: TelegramConversation, press: CallbackPress, now: Date): Promise<UpdateResponse> {
    const chat = press.chatId
    const text = typeof row.state.text === 'string' ? row.state.text : ''
    if (!user) return callbackOnly([], TELEGRAM_TEXT.noPermission('Trợ lý Telegram'), true)
    await this.deps.repo.deleteConversation(press.telegramUserId)
    if (expired(row, now) || !text || !['vok', 'vedit', 'cancel'].includes(press.s)) {
      return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
    }
    if (press.s === 'cancel') return callbackOnly([edit(chat, press.messageId, TELEGRAM_TEXT.flowCancelled)])
    const heard = edit(chat, press.messageId, TELEGRAM_TEXT.voiceHeard(text))
    if (press.s === 'vedit') return callbackOnly([heard, send(chat, TELEGRAM_TEXT.voiceRetype)])
    const next = await this.onText(user, text, now)
    return callbackOnly([heard, ...next.replies])
  }

  /** A heard sentence waiting inside a flow: Đúng answers the flow's step with it, Sửa and Bỏ câu này keep the flow. */
  private async voiceInFlowPress(user: ChatUser | null, row: TelegramConversation, press: CallbackPress, now: Date): Promise<UpdateResponse> {
    const chat = press.chatId
    const text = typeof row.state[VOICE_IN_FLOW] === 'string' ? (row.state[VOICE_IN_FLOW] as string) : ''
    if (!user) return callbackOnly([], TELEGRAM_TEXT.noPermission('Trợ lý Telegram'), true)
    if (!text || expired(row, now)) return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
    const rest = { ...row.state }
    delete rest[VOICE_IN_FLOW]
    await this.deps.repo.setFlow({ ...flowInputOf(row), state: rest })
    if (press.s === 'vno') return callbackOnly([edit(chat, press.messageId, TELEGRAM_TEXT.voiceDropped)])
    const heard = edit(chat, press.messageId, TELEGRAM_TEXT.voiceHeard(text))
    if (press.s === 'vedit') return callbackOnly([heard, send(chat, TELEGRAM_TEXT.voiceRetype)])
    const next = await this.onText(user, text, now)
    return callbackOnly([heard, ...next.replies])
  }

  /** Runs an intent the assistant returned (contract C7). The caller sends the replies through the outbox. */
  async applyIntent(user: ChatUser, intent: Intent, now: Date, sourceRef?: string, photoKey?: string, answering?: AnsweredRequest): Promise<OutboxReply[]> {
    const replies = await this.runIntent(user, intent, now, sourceRef, photoKey, answering)
    if (photoKey) await this.dropPhotoUnlessHeld(user, photoKey)
    return replies
  }

  /** The photo sent with a sentence belongs to the flow it started; when no flow holds it, it is deleted. */
  private async dropPhotoUnlessHeld(user: ChatUser, photoKey: string): Promise<void> {
    const open = await this.deps.repo.conversationOf(user.telegramUserId)
    if (open?.state[PHOTO_KEY] === photoKey) return
    try {
      await this.deps.photos.delete(photoKey)
    } catch (err) {
      logger.error('Telegram: could not delete an orphan photo', { err })
    }
  }

  private async runIntent(user: ChatUser, intent: Intent, now: Date, sourceRef?: string, photoKey?: string, answering?: AnsweredRequest): Promise<OutboxReply[]> {
    const open = await this.deps.repo.conversationOf(user.telegramUserId)
    const openLive = open?.kind === 'flow' && !expired(open, now) ? open : null
    // The answer to a request made inside a flow counts only while that very request is the one the flow waits for.
    if (answering?.followUp && (!openLive || openLive.state[FOLLOW_UP_KEY] !== answering.requestId)) return []
    if (intent.reset) {
      await this.discard(user.telegramUserId, user.tenant.htxCode)
      return [
        send(
          user.chatId,
          TELEGRAM_TEXT.flowCancelled,
          menuKeyboard(user.tenant.role, this.deps.callbackKey, user.packs)
        ),
      ]
    }
    if (intent.type === 'tool') {
      const tool = this.toolNamed(intent.name)
      if (!tool) return [this.notUnderstood(user)]
      return (await this.runTool(user, tool.name, sanitizeArgs(tool.args, intent.args), now)).replies
    }
    if (intent.type === 'action') {
      if (intent.name.startsWith('app.')) await this.deps.warmApps?.()
      const action = this.actionNamed(intent.name, user.tenant.htxCode)
      if (!action) return [this.notUnderstood(user)]
      const { slots, extra } = action.prefill ? action.prefill(intent.args) : { slots: sanitizeArgs(action.args, intent.args), extra: {} }
      const takesPhoto = action.photo !== undefined
      let response: UpdateResponse
      if (openLive && openLive.flow === action.name) {
        const prevPrefill =
          openLive.state[PREFILL_KEY] && typeof openLive.state[PREFILL_KEY] === 'object'
            ? (openLive.state[PREFILL_KEY] as Meta)
            : {}
        const baseSlots: Meta = { ...prevPrefill, ...payloadOf(openLive.state) }
        for (const key of Object.keys(intent.args)) {
          if (!(key in slots)) delete baseSlots[key]
        }
        const mergedSlots = { ...baseSlots, ...slots }
        const keptSource = typeof openLive.state[SOURCE_KEY] === 'string' ? (openLive.state[SOURCE_KEY] as string) : sourceRef
        const keptPhoto =
          photoKey ?? (typeof openLive.state[PHOTO_KEY] === 'string' ? (openLive.state[PHOTO_KEY] as string) : undefined)
        const baseMeta: Meta = {
          ...extra,
          ...(keptPhoto && takesPhoto && { [PHOTO_KEY]: keptPhoto }),
          ...(keptSource && action.prefill && { [SOURCE_KEY]: keptSource }),
        }
        await this.deps.repo.deleteConversation(user.telegramUserId)
        response = await this.startAction(user, action.name, mergedSlots, now, { extra: baseMeta, sourceRef: keptSource })
      } else {
        response = await this.startAction(user, action.name, slots, now, {
          extra: { ...extra, ...(photoKey && takesPhoto && { [PHOTO_KEY]: photoKey }) },
          sourceRef,
        })
      }
      return this.annotateActionReplies(user, action, intent, response.replies, now)
    }
    // Never a free answer of the model: it only coordinates (a question about the business is not answered here).
    if (openLive) return [send(user.chatId, TELEGRAM_TEXT.notUnderstood)]
    return [this.notUnderstood(user)]
  }

  private async annotateActionReplies(
    user: ChatUser,
    action: ChatAction,
    intent: Extract<Intent, { type: 'action' }>,
    replies: OutboxReply[],
    now: Date
  ): Promise<OutboxReply[]> {
    if (replies.length === 0) return replies
    const saved = await this.deps.repo.conversationOf(user.telegramUserId)
    if (!saved || saved.kind !== 'flow' || expired(saved, now) || saved.step === null || saved.step < 0) return replies
    const step = action.steps[saved.step]
    if (!step) return replies
    let prefix: string | undefined
    if ((step.kind === 'integer' || step.kind === 'number') && typeof intent.args[step.slot] === 'number') {
      const value = intent.args[step.slot] as number
      if (!(value >= step.min && value <= step.max)) {
        prefix = numberRefusal(step, value, step.kind === 'number')
      }
    }
    if (!prefix && intent.replyVi) prefix = intent.replyVi
    if (!prefix) return replies
    const [first, ...rest] = replies
    return [{ ...first, text: `${prefix}\n${first.text}` }, ...rest]
  }

  private async command(user: ChatUser, command: string, text: string, now: Date): Promise<UpdateResponse> {
    if (command === '/menu') return this.menu(user)
    if (command === '/hoi') return this.startAsk(user, now)
    const tool = COMMAND_TOOL[command]
    if (tool) return this.runTool(user, tool, {}, now)
    const action = COMMAND_ACTION[command]
    if (action) return this.startAction(user, action, {}, now)
    if (NOT_YET_COMMANDS.includes(command)) return only([send(user.chatId, TELEGRAM_TEXT.notYet)])
    return this.askAssistant(user, text, now)
  }

  private async textInFlow(user: ChatUser, row: TelegramConversation, text: string, now: Date): Promise<UpdateResponse> {
    const chat = user.chatId
    if (row.flow === 'ask') {
      await this.deps.repo.deleteConversation(user.telegramUserId)
      return this.askAssistant(user, text, now)
    }
    const action = this.actionNamed(row.flow, user.tenant.htxCode)
    if (!action || row.step === null) {
      await this.discard(user.telegramUserId, user.tenant.htxCode)
      return only([send(chat, TELEGRAM_TEXT.flowExpired)])
    }
    if (row.step < 0) {
      const handled = await this.tryFollowUp(user, row, action.name, CARD_STEP, text, now)
      if (handled) return handled
      return only([send(chat, TELEGRAM_TEXT.expectChoice)])
    }
    if (!action.roles.includes(user.tenant.role)) return only([send(chat, TELEGRAM_TEXT.noPermission(action.titleVi))])
    if (this.lacksPack(user, action)) return only([send(chat, TELEGRAM_TEXT.packMissing(action.titleVi))])

    const step = action.steps[row.step]
    const state: Meta = { ...row.state }
    switch (step.kind) {
      case 'text':
        if (NATURAL_CANCEL.has(normalizeText(text).trim())) {
          await this.discard(user.telegramUserId, user.tenant.htxCode)
          return only([send(chat, TELEGRAM_TEXT.flowCancelled)])
        }
        if (text.length > step.maxLength) return only([send(chat, TELEGRAM_TEXT.tooLong(step.maxLength))])
        if (step.minLength !== undefined && text.length < step.minLength) return only([send(chat, TELEGRAM_TEXT.tooShort(step.minLength))])
        state[step.slot] = text
        break
      case 'integer': {
        if (/^-?\d+$/.test(text)) {
          const value = Number(text)
          if (!(value >= step.min && value <= step.max)) {
            return only([send(chat, numberRefusal(step, value, false))])
          }
          state[step.slot] = value
          break
        }
        const handled = await this.tryFollowUp(user, row, action.name, step.slot, text, now)
        if (handled) return handled
        return only([send(chat, numberRefusal(step, NaN, false))])
      }
      case 'number': {
        if (/^-?\d+([.,]\d{1,2})?$/.test(text)) {
          const value = Number(text.replace(',', '.'))
          if (!(value >= step.min && value <= step.max)) {
            return only([send(chat, numberRefusal(step, value, true))])
          }
          state[step.slot] = value
          break
        }
        const handled = await this.tryFollowUp(user, row, action.name, step.slot, text, now)
        if (handled) return handled
        return only([send(chat, numberRefusal(step, NaN, true))])
      }
      case 'choice': {
        const choices = (row.state[CHOICES_KEY] as Choice[] | undefined) ?? []
        if (choices.length > CHOICE_BUTTON_LIMIT) {
          const wanted = normalizeText(text)
          const hit = choices.find((choice) => normalizeText(choice.label) === wanted)
          if (hit) {
            state[step.slot] = hit.value
            break
          }
        }
        const handled = await this.tryFollowUp(user, row, action.name, step.slot, text, now)
        if (handled) return handled
        // Up to 8 choices are buttons only; a longer list is answered by typing a label.
        if (choices.length <= CHOICE_BUTTON_LIMIT) return only([send(chat, TELEGRAM_TEXT.expectChoice)])
        return only([send(chat, TELEGRAM_TEXT.noMatch)])
      }
      case 'photo':
        return only([send(chat, TELEGRAM_TEXT.expectPhoto)])
    }
    return this.advance(user, action, state, row.step + 1, now)
  }

  private async tryFollowUp(
    user: ChatUser,
    row: TelegramConversation,
    activeFlow: string,
    activeStep: string,
    text: string,
    now: Date
  ): Promise<UpdateResponse | null> {
    if (!this.deps.requests.submitFollowUp) return null
    const prevPrefill =
      row.state[PREFILL_KEY] && typeof row.state[PREFILL_KEY] === 'object'
        ? (row.state[PREFILL_KEY] as Meta)
        : {}
    const requestId = await this.deps.requests.submitFollowUp(user, text, now, {
      activeFlow,
      activeStep,
      collectedSlots: { ...prevPrefill, ...payloadOf(row.state) },
    })
    if (!requestId) return null
    const ttl = row.step !== null && row.step < 0 ? CARD_TTL_MS : FLOW_TTL_MS
    await this.deps.repo.setFlow({ ...flowInputOf(row), state: { ...row.state, [FOLLOW_UP_KEY]: requestId }, expiresAt: new Date(now.getTime() + ttl) })
    return only([send(user.chatId, TELEGRAM_TEXT.thinking)])
  }

  private async stepPress(
    user: ChatUser,
    row: TelegramConversation,
    action: ChatAction,
    press: CallbackPress,
    now: Date
  ): Promise<UpdateResponse> {
    const step = action.steps[row.step!]
    const state: Meta = { ...row.state }
    if (press.s === 'skip' && step.kind === 'photo' && step.optional) {
      state[step.slot] = null
    } else {
      const index = /^o(\d+)$/.exec(press.s)
      const choices = (row.state[CHOICES_KEY] as Choice[] | undefined) ?? []
      const choice = index && step.kind === 'choice' ? choices[Number(index[1])] : undefined
      if (!choice) return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
      state[step.slot] = choice.value
    }
    const next = await this.advance(user, action, state, row.step! + 1, now)
    return callbackOnly(next.replies)
  }

  private async cardPress(
    user: ChatUser,
    row: TelegramConversation,
    action: ChatAction,
    press: CallbackPress,
    now: Date
  ): Promise<UpdateResponse> {
    const chat = press.chatId
    if (press.s === 'next' && row.step === CARD_FIRST && action.risk === 'high') {
      // The second card of a high action gets its own token and its own 10 minutes.
      // The second card repeats the object (first preview line) so the final press names what it confirms.
      const payload = action.payloadSchema.safeParse(payloadOf(row.state))
      const preview = payload.success ? await action.preview(payload.data, user) : []
      const token = newToken()
      await this.deps.repo.setFlow({
        telegramUserId: press.telegramUserId,
        flow: action.name,
        step: CARD_SECOND,
        state: withoutMeta(row.state),
        token,
        cardMessageId: String(press.messageId),
        expiresAt: new Date(now.getTime() + CARD_TTL_MS),
      })
      const text = [
        TELEGRAM_TEXT.secondCardTitle,
        ...preview.slice(0, 1),
        action.consequenceVi ?? '',
        TELEGRAM_TEXT.secondCardFooter,
      ].join('\n')
      const buttons: Buttons = [[
        this.button(token, 'final', TELEGRAM_BUTTON.finalConfirm),
        this.button(token, 'cancel', TELEGRAM_BUTTON.cancel),
      ]]
      return callbackOnly([edit(chat, press.messageId, text, buttons)])
    }
    const confirmFirst = press.s === 'ok' && row.step === CARD_FIRST && action.risk !== 'high'
    const confirmSecond = press.s === 'final' && row.step === CARD_SECOND
    if (confirmFirst || confirmSecond) return this.confirm(user, row, action, press, now)
    return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
  }

  /** Confirm: the card is used up before the action runs, so a repeated delivery of the press cannot run it twice. */
  private async confirm(
    user: ChatUser,
    row: TelegramConversation,
    action: ChatAction,
    press: CallbackPress,
    now: Date
  ): Promise<UpdateResponse> {
    const chat = press.chatId
    await this.deps.repo.deleteConversation(press.telegramUserId)
    await this.deps.sessions?.endFlow(user.tenant.htxCode, 'telegram', press.telegramUserId)
    const payload = action.payloadSchema.safeParse(payloadOf(row.state))
    if (!payload.success) {
      await this.dropPhotos(row)
      return callbackOnly([edit(chat, press.messageId, TELEGRAM_TEXT.executeFailed('Thiếu thông tin'))], '', true)
    }
    let line: string
    let meta: ExecuteMeta | undefined
    try {
      const sourceRef = typeof row.state[SOURCE_KEY] === 'string' ? (row.state[SOURCE_KEY] as string) : undefined
      const photoKey = typeof row.state[PHOTO_KEY] === 'string' ? (row.state[PHOTO_KEY] as string) : undefined
      meta = sourceRef || photoKey ? { ...(sourceRef && { sourceRef }), ...(photoKey && { photoKey }) } : undefined
      line = await (meta
        ? action.execute(payload.data, user, { photos: this.deps.photos }, now, meta)
        : action.execute(payload.data, user, { photos: this.deps.photos }, now))
    } catch (err) {
      // Nothing was made from the photo, so it is an orphan (an executed action keeps its photo).
      await this.dropPhotos(row)
      const message = err instanceof DomainError ? err.message : SYSTEM_FAILURE_VI
      return callbackOnly([edit(chat, press.messageId, TELEGRAM_TEXT.executeFailed(message))], '', true)
    }
    if (!meta?.skipAudit) await this.deps.repo.auditEvent(user.tenant.userId, 'telegram.action.executed', user.tenant.htxCode, {
      kind: action.name,
      htx_code: user.tenant.htxCode,
      channel: 'telegram',
    })
    return callbackOnly([edit(chat, press.messageId, line)])
  }

  /** `Nghe`: the latest bulletin goes to the relay as an audio reply; nothing is sent when the voice is not running. */
  private async listenPress(user: ChatUser): Promise<UpdateResponse> {
    const chat = user.chatId
    const tool = this.toolNamed('bulletin')
    if (!tool || !tool.roles.includes(user.tenant.role)) {
      return callbackOnly([], TELEGRAM_TEXT.noPermission(tool?.titleVi ?? 'Bản tin'), true)
    }
    if (this.lacksPack(user, tool)) return callbackOnly([], TELEGRAM_TEXT.packMissing(tool.titleVi), true)
    const speech = this.deps.speech
    if (!speech || !(await speech.ready())) return callbackOnly([send(chat, TELEGRAM_TEXT.listenUnavailable)])
    const bulletin = await speech.latest(user.tenant.htxCode)
    if (!bulletin) return callbackOnly([send(chat, NO_DATA_VI)])
    return callbackOnly([{ op: 'send', chat_id: chat, text: `Bản tin ${formatVnDate(bulletin.createdAt) ?? ''}`.trim(), audio: { kind: 'bulletin', id: bulletin.id } }])
  }

  private async menuPress(user: ChatUser, press: CallbackPress, now: Date): Promise<UpdateResponse> {
    if (press.s === 'listen') return this.listenPress(user)
    if (!(MENU_KEYS as string[]).includes(press.s)) return callbackOnly([], TELEGRAM_TEXT.staleButton, true)
    await this.discard(press.telegramUserId, user?.tenant.htxCode)
    let result: UpdateResponse
    switch (press.s as MenuKey) {
      case 'today':
        result = await this.runTool(user, 'today', {}, now)
        break
      case 'pending':
        result = await this.runTool(user, 'pending', {}, now)
        break
      case 'journal':
        result = await this.startAction(user, 'journal.create', {}, now)
        break
      case 'disease':
        result = await this.startAction(user, 'disease.report', {}, now)
        break
      case 'ask':
        result = await this.startAsk(user, now)
        break
    }
    return callbackOnly(result.replies)
  }

  private async startAsk(user: ChatUser, now: Date): Promise<UpdateResponse> {
    await this.deps.repo.setFlow({
      telegramUserId: user.telegramUserId,
      flow: 'ask',
      step: null,
      state: {},
      token: null,
      cardMessageId: null,
      expiresAt: new Date(now.getTime() + FLOW_TTL_MS),
    })
    return only([send(user.chatId, TELEGRAM_TEXT.askPrompt)])
  }

  private async askAssistant(user: ChatUser, text: string, now: Date, messageId?: number, photo?: AttachedPhoto): Promise<UpdateResponse> {
    let photoKey: string | undefined
    if (photo) {
      photoKey = intakePhotoKey(user.tenant.htxCode, photo.mimeType)
      try {
        await this.deps.photos.put(photoKey, photo.bytes, photo.mimeType)
      } catch (err) {
        logger.error('Telegram: could not store the photo of a sentence', { err })
        return only([send(user.chatId, TELEGRAM_TEXT.photoFailed)])
      }
    }
    const accepted = await (photoKey !== undefined
      ? this.deps.requests.submit(user, text, now, messageId, photoKey)
      : messageId === undefined
        ? this.deps.requests.submit(user, text, now)
        : this.deps.requests.submit(user, text, now, messageId))
    if (!accepted) {
      if (photoKey) await this.deps.photos.delete(photoKey).catch((err) => logger.error('Telegram: could not delete an orphan photo', { err }))
      return only([this.notUnderstood(user)])
    }
    return only([send(user.chatId, TELEGRAM_TEXT.thinking)])
  }

  private async runTool(user: ChatUser, name: ToolName, args: Meta, now: Date): Promise<UpdateResponse> {
    const chat = user.chatId
    const tool = this.toolNamed(name)
    if (!tool) return only([send(chat, TELEGRAM_TEXT.notYet)])
    if (!tool.roles.includes(user.tenant.role)) return only([send(chat, TELEGRAM_TEXT.noPermission(tool.titleVi))])
    if (this.lacksPack(user, tool)) return only([send(chat, TELEGRAM_TEXT.packMissing(tool.titleVi))])

    const result = await tool.run(user, args, now)
    const body = result.lines.length ? result.lines.slice(0, TOOL_LINE_MAX) : [NO_DATA_VI]
    const text = [...body, `Nguồn: ${result.source}`].join('\n')
    const listen = result.listen ? [[this.button('menu', 'listen', TELEGRAM_BUTTON.listen)]] : undefined
    const replies: OutboxReply[] = [send(chat, text, listen)]
    if (result.proposalIds?.length) {
      const messages = await this.deps.proposalMessages(user.tenant.htxCode, result.proposalIds)
      for (const message of messages) replies.push(send(chat, message.text, message.buttons))
    }
    return only(replies)
  }

  private async startAction(
    user: ChatUser,
    name: ActionName | AppActionKind,
    prefilled: Meta,
    now: Date,
    plugin: { extra?: Meta; sourceRef?: string } = {}
  ): Promise<UpdateResponse> {
    const chat = user.chatId
    const action = this.actionNamed(name, user.tenant.htxCode)
    if (!action) return only([send(chat, TELEGRAM_TEXT.notYet)])
    if (!action.roles.includes(user.tenant.role)) return only([send(chat, TELEGRAM_TEXT.noPermission(action.titleVi))])
    if (this.lacksPack(user, action)) return only([send(chat, TELEGRAM_TEXT.packMissing(action.titleVi))])

    await this.discard(user.telegramUserId)
    const started = action.start ? await action.start(user, now) : { state: {} }
    if ('replyVi' in started) return only([send(chat, started.replyVi)])
    const state: Meta = {
      ...started.state,
      ...plugin.extra,
      ...(plugin.sourceRef && action.prefill && { [SOURCE_KEY]: plugin.sourceRef }),
      ...(action.prefill && { [PREFILL_KEY]: prefilled }),
    }
    return this.promptFrom(user, action, state, 0, now, prefilled)
  }

  private advance(user: ChatUser, action: ChatAction, state: Meta, from: number, now: Date): Promise<UpdateResponse> {
    return this.promptFrom(user, action, state, from, now, (state[PREFILL_KEY] as Meta | undefined) ?? {})
  }

  /**
   * Walks the steps from `from`: steps that do not apply are skipped, steps the intent prefilled with a valid value are
   * answered, and the first other step is prompted. Past the last step, the card is shown.
   */
  private async promptFrom(
    user: ChatUser,
    action: ChatAction,
    state: Meta,
    from: number,
    now: Date,
    prefilled: Meta
  ): Promise<UpdateResponse> {
    let index = from
    for (; index < action.steps.length; index++) {
      const step = action.steps[index]
      if (step.when && !step.when(withoutMeta(state))) continue
      if (step.kind === 'photo' && typeof state[step.slot] === 'string') continue // the photo came with the sentence
      if (step.slot in prefilled) {
        const value = await this.prefillValue(user, step, prefilled[step.slot], state)
        if (value !== undefined) {
          state[step.slot] = value
          continue
        }
      }
      break
    }
    if (index >= action.steps.length) return this.card(user, action, state, now)
    return this.prompt(user, action, index, state, now)
  }

  private async prompt(user: ChatUser, action: ChatAction, index: number, state: Meta, now: Date): Promise<UpdateResponse> {
    const step = action.steps[index]
    const token = newToken()
    const stored: Meta = withoutMeta(state)
    const rows: Buttons = []
    let promptVi = step.promptVi
    if (step.kind === 'choice') {
      const choices = await step.choices(user, withoutMeta(state))
      stored[CHOICES_KEY] = choices
      if (choices.length <= CHOICE_BUTTON_LIMIT) {
        rows.push(...rowsOfTwo(choices.map((choice, i) => this.button(token, `o${i}`, choice.label))))
      } else {
        promptVi = TYPED_CHOICE_PROMPT_VI
      }
    }
    if (step.kind === 'photo' && step.optional) rows.push([this.button(token, 'skip', TELEGRAM_BUTTON.skip)])
    rows.push([this.button(token, 'cancel', TELEGRAM_BUTTON.cancel)])

    await this.deps.repo.setFlow({
      telegramUserId: user.telegramUserId,
      flow: action.name,
      step: index,
      state: stored,
      token,
      cardMessageId: null,
      expiresAt: new Date(now.getTime() + FLOW_TTL_MS),
    })
    return only([send(user.chatId, promptVi, rows)])
  }

  private async card(user: ChatUser, action: ChatAction, state: Meta, now: Date): Promise<UpdateResponse> {
    const chat = user.chatId
    const payload = action.payloadSchema.safeParse(payloadOf(state))
    if (!payload.success) {
      await this.discard(user.telegramUserId, user.tenant.htxCode)
      return only([send(chat, TELEGRAM_TEXT.executeFailed('Thiếu thông tin'))])
    }
    const preview = await action.preview(payload.data, user)
    const review = action.review ? await action.review(payload.data, user) : null
    const token = newToken()
    const buttons: Buttons = review?.blocked
      ? [[this.button(token, 'cancel', TELEGRAM_BUTTON.cancel)]]
      : action.risk === 'high'
        ? [[this.button(token, 'next', TELEGRAM_BUTTON.next), this.button(token, 'cancel', TELEGRAM_BUTTON.cancel)]]
        : [[this.button(token, 'ok', TELEGRAM_BUTTON.confirm), this.button(token, 'cancel', TELEGRAM_BUTTON.cancel)]]
    const edit = review?.blocked ? null : editButton(action.name, payload.data, user.tenant.role)
    if (edit) buttons.push([edit])

    await this.deps.repo.setFlow({
      telegramUserId: user.telegramUserId,
      flow: action.name,
      step: CARD_FIRST,
      state: withoutMeta(state),
      token,
      cardMessageId: null,
      expiresAt: new Date(now.getTime() + CARD_TTL_MS),
    })
    const text = [action.titleVi, ...preview, ...(review?.lines ?? []), review?.blocked ? TELEGRAM_TEXT.cardBlocked : TELEGRAM_TEXT.cardFooter].join('\n')
    return only([send(chat, text, buttons)])
  }

  /** A prefilled value is kept only when the step accepts it; a choice matches its value or its label. */
  private async prefillValue(user: ChatUser, step: ChatAction['steps'][number], value: unknown, state: Meta): Promise<unknown> {
    switch (step.kind) {
      case 'text':
        return typeof value === 'string' && value.length > 0 && value.length <= step.maxLength ? value : undefined
      case 'integer':
        return typeof value === 'number' && Number.isInteger(value) && value >= step.min && value <= step.max ? value : undefined
      case 'number':
        return typeof value === 'number' && Number.isFinite(value) && value >= step.min && value <= step.max ? value : undefined
      case 'choice': {
        if (typeof value !== 'string') return undefined
        const choices = await step.choices(user, withoutMeta(state))
        const wanted = normalizeText(value)
        return choices.find((choice) => choice.value === value || normalizeText(choice.label) === wanted)?.value
      }
      default:
        return undefined
    }
  }

  /** True when the open flow is at an unexpired photo step. */
  private waitsForPhoto(row: TelegramConversation | null, now: Date, htxCode: string): boolean {
    if (row?.kind !== 'flow' || expired(row, now) || row.step === null || row.step < 0) return false
    return this.actionNamed(row.flow, htxCode)?.steps[row.step]?.kind === 'photo'
  }

  /** The photos a flow holds: the answers of its photo steps. */
  private photoKeysOf(row: TelegramConversation): string[] {
    const steps = this.actionNamed(row.flow)?.steps ?? []
    const keys = steps.flatMap((step) => (step.kind === 'photo' && typeof row.state[step.slot] === 'string' ? [row.state[step.slot] as string] : []))
    // A plugin action is not found without the cooperative, but its photo is always in the same state key.
    const pending = row.state[PHOTO_KEY]
    return typeof pending === 'string' && !keys.includes(pending) ? [...keys, pending] : keys
  }

  /** Deletes the stored photos of a dropped flow. A photo that cannot be deleted is logged and never blocks the reply. */
  private async dropPhotos(row: TelegramConversation): Promise<void> {
    for (const key of this.photoKeysOf(row)) {
      try {
        await this.deps.photos.delete(key)
      } catch (err) {
        logger.error('Telegram: could not delete an orphan photo', { err })
      }
    }
  }

  /** Ends a person's open conversation. A flow's stored photos go with it: they belong to no executed action. */
  async discard(telegramUserId: string, htxCode?: string): Promise<void> {
    const row = await this.deps.repo.conversationOf(telegramUserId)
    if (row?.kind === 'flow') await this.dropPhotos(row)
    await this.deps.repo.deleteConversation(telegramUserId)
    // The flow is over for good: nothing of it may reach the next request of this person (not when a new flow starts: its next turn sets its own state).
    if (row?.kind === 'flow' && htxCode) await this.deps.sessions?.endFlow(htxCode, 'telegram', telegramUserId)
  }

  private notUnderstood(user: ChatUser): OutboxReply {
    return send(user.chatId, TELEGRAM_TEXT.notUnderstood, menuKeyboard(user.tenant.role, this.deps.callbackKey, user.packs))
  }

  private button(token: string, step: string, text: string): { text: string; callback_data: string } {
    return { text, callback_data: signCallbackDataV2(this.deps.callbackKey, token, step) }
  }

  /** Tea work (a `pack` on the tool or action) is for a cooperative that has the pack; a user without a packs list is not limited. */
  private lacksPack(user: ChatUser, entry: { pack?: string }): boolean {
    return entry.pack !== undefined && user.packs !== undefined && !user.packs.includes(entry.pack)
  }

  /** A built-in action by name, or a plugin action of the cooperative (`htxCode` is needed for those). */
  private actionNamed(name: string | null, htxCode?: string): ChatAction | undefined {
    if (name === null) return undefined
    const builtIn = this.deps.actions.find((action) => action.name === name)
    if (builtIn || !name.startsWith('app.')) return builtIn
    return htxCode === undefined ? undefined : this.deps.appActions?.(htxCode, name)
  }

  private async warm(flow: string | null | undefined): Promise<void> {
    if (flow?.startsWith('app.')) await this.deps.warmApps?.()
  }

  private toolNamed(name: string): ChatTool | undefined {
    return this.deps.tools.find((tool) => tool.name === name)
  }
}
