// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ensureAppActions, getAction } from '@/application/agent/action-catalog'
import { OPEN_CAMPAIGN_STATUSES, type ApproveCampaignResult } from '@/application/agent/campaign/ApproveCampaignUseCase'
import { CampaignClosedError } from '@/application/agent/campaign/campaign-errors'
import { vnDayOf } from '@/application/agent/campaign/vn-day'
import type { DecideProposalInput, DecideProposalOutcome } from '@/application/agent/DecideProposalUseCase'
import type { Campaign, CampaignItem } from '@/domain/agent/campaign'
import type { AutopilotRepository, BlockOutcome } from '@/domain/agent/ports/AutopilotRepository'
import type { CampaignRepository } from '@/domain/agent/ports/CampaignRepository'
import type { ProposalRepository } from '@/domain/agent/ports/ProposalRepository'
import type { DecisionChannel, Proposal } from '@/domain/agent/proposal'
import { DomainError } from '@/domain/errors'
import { signConfirmCallback, verifyCallbackData, verifyCallbackDataV2, verifyConfirmCallback } from '@/domain/telegram/callback-data'
import { hashLinkCode, LINK_CODE_TTL_MS } from '@/domain/telegram/link-code'
import type { LiveRoleReader, LiveUserState } from '@/domain/telegram/ports/LiveRoleReader'
import type { AssistantRequestRepository } from '@/domain/telegram/ports/AssistantRequestRepository'
import type { TelegramLink, TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import type { Tenant } from '@/lib/api/tenant'
import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { logger } from '@/lib/logger'
import { CARE_START_RE, type CareEntry } from '@/application/care/CareEntry'
import { AssistantRequests } from './assistant/AssistantRequests'
import { ChatEngine, PHOTO_MAX_BYTES, type IncomingPhoto, type ProposalMessage } from './chat/ChatEngine'
import { ChatUserResolver } from './chat/ChatUserResolver'
import { commandOf } from './chat/router'
import type { BulletinSpeech } from './chat/speech'
import type { ChatAction, ChatTool, ChatUser, PhotoStore } from './chat/types'
import { WAITING_FOR_STAFF_APP } from '@/application/agent/actions/staff-task-create.action'
import { autopilotStatusText, proposalResultText, TELEGRAM_BUTTON, TELEGRAM_TEXT, type AutopilotStatusFigures } from './messages'

export interface TelegramMessageInput {
  message_id?: number
  chat: { id: number; type: string }
  from?: { id: number }
  text?: string
  /** Text of a photo: read as the message text unless a flow waits for the photo (then the photo wins). */
  caption?: string
  /** Set when the photo was downloaded: the largest size at most 5 MB, as base64 JPEG bytes (contract C1). */
  photo?: { mime_type: 'image/jpeg'; data_base64: string; file_unique_id: string }
  photo_error?: 'too_large' | 'download_failed'
  location?: { latitude: number; longitude: number }
  /** A voice message the relay turned into text (M15, contract C2): at most 500 characters, never the audio. */
  voice_text?: string
  voice_duration?: number
  voice_error?: 'too_long' | 'stt_unavailable'
}

export interface TelegramCallbackInput {
  id: string
  from: { id: number }
  message: { message_id?: number; chat: { id: number; type: string } }
  data: string
}

export interface TelegramUpdateInput {
  update_id: number
  message?: TelegramMessageInput
  callback_query?: TelegramCallbackInput
}

export type ReplyButton = { text: string; callback_data: string } | { text: string; web_app: { url: string } }
export type ReplyButtons = ReplyButton[][]

/** A reply the relay sends (contract C2). An edit always sends its keyboard, so an edit without buttons removes them. */
export type OutboxReply =
  | { op: 'send'; chat_id: number; text: string; buttons?: ReplyButtons; audio?: { kind: 'bulletin'; id: string } }
  | { op: 'edit'; chat_id: number; edit_message_id: number; text: string; buttons?: ReplyButtons }

export interface UpdateResponse {
  replies: OutboxReply[]
  answer_callback?: { text: string; show_alert: boolean }
}

/** The chat assistant's inputs from the composition root: the tool and action registries, photos and requests. */
export interface ChatServices {
  tools: readonly ChatTool[]
  actions: readonly ChatAction[]
  photos: PhotoStore
  /** Read-aloud of the bulletin (C4); without it `Nghe` answers that it cannot read now. */
  speech?: BulletinSpeech
  requests: AssistantRequestRepository
  householdId(userId: string): Promise<string | null>
  /** Mini-app requests (M13): a manager's sentence, and the text that answers A12's questions. */
  appRequests?: {
    submit(user: ChatUser, text: string): Promise<string>
    answer(htxCode: string, requestId: string, text: string): Promise<{ reply: string; done: boolean }>
  }
  proposalMessages(htxCode: string, proposalIds: string[]): Promise<ProposalMessage[]>
  /** Plugin actions that accept user drafts, and the load that makes them known in this process. */
  appActions?: (htxCode: string, name: string) => ChatAction | undefined
  warmApps?: () => Promise<void>
  photoIntake?: (user: ChatUser) => Promise<boolean>
  /** Optional centralized chat session memory & rolling summary service (v2.5 Wave 1). */
  sessions?: Pick<ChatSessionService, 'recordUserTurnAndBuildContext'> & Partial<Pick<ChatSessionService, 'endFlow' | 'eraseForUser'>>
}

/** The daily campaign's reads, its approve-all and drop, and its message for `/chiendich` (M7, contract C6). */
export interface CampaignServices {
  repo: Pick<CampaignRepository, 'findById' | 'findForDay' | 'items'>
  approve: { execute(campaignId: string, tenant: Tenant, userName: string, channel: DecisionChannel, now?: Date): Promise<ApproveCampaignResult> }
  drop: { execute(campaignId: string, tenant: Tenant, userName: string): Promise<void> }
  message(htxCode: string, campaignId: string): Promise<{ text: string; buttons?: ReplyButtons } | null>
}

/** Autonomous mode (M12): the Chặn button, `/dung`, `/tuvanhanh` and the manager-activity mark. Without it the commands are not offered. */
export interface AutopilotServices {
  block: AutopilotRepository['block']
  /** Stops the mode with reason `manual`; null when it was already off. */
  stop(htxCode: string, userId: string): Promise<{ returned: number } | null>
  status(htxCode: string): Promise<AutopilotStatusFigures>
  touchManagerActivity: AutopilotRepository['touchManagerActivity']
}

export interface TelegramUpdateHandlerDeps {
  repo: TelegramRepository
  proposals: Pick<ProposalRepository, 'findById'>
  roles: LiveRoleReader
  notifier: { syncDecision(htxCode: string, proposalId: string): Promise<void> }
  decide: (input: DecideProposalInput) => Promise<DecideProposalOutcome>
  htxProfileId: (htxCode: string) => Promise<string | null>
  /** The packs of a cooperative, for the chat's tea work; absent means the chat is not limited by packs. */
  enabledPacks?: (htxCode: string) => Promise<string[]>
  callbackKey: string
  chat: ChatServices
  campaigns: CampaignServices
  autopilot?: AutopilotServices
  /** Customer care entry (v2.5 Batch 2): unlinked customers of a cooperative; absent means the deep link is not offered. */
  care?: Pick<CareEntry, 'start' | 'route'>
  now?: () => Date
}

interface Refusal {
  refusal: string
}

interface Approver {
  proposal: Proposal
  tenant: Tenant
}

interface DecisionResult {
  text: string
  showAlert: boolean
}

const EMPTY: UpdateResponse = { replies: [] }
const REJECT_REASON_MAX = 500
const TRANSITIONS = new Set(['executed', 'failed', 'rejected', 'stale', 'expired'])
/** Button presses and private messages per Telegram user in the rolling hour (contract C9). */
const RATE_LIMIT_PER_HOUR = 60
const HOUR_MS = 60 * 60 * 1000

const isHighMoney = (definition: { money?: boolean } | undefined, proposal: Proposal): boolean => definition?.money === true && proposal.risk === 'high'
const reply = (chatId: number, text: string): OutboxReply => ({ op: 'send', chat_id: chatId, text })
const answer = (text: string, showAlert = false): UpdateResponse => ({
  replies: [],
  answer_callback: { text, show_alert: showAlert },
})

const JPEG_MAGIC = [0xff, 0xd8, 0xff]
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47]
const startsWith = (bytes: Buffer, magic: number[]) => magic.every((byte, i) => bytes[i] === byte)

/** The relay says JPEG for every photo; the bytes decide, so only a real JPEG or PNG is stored. */
function incomingPhoto(message: TelegramMessageInput): IncomingPhoto {
  if (message.photo_error) return { kind: 'error', reason: message.photo_error }
  const bytes = Buffer.from(message.photo!.data_base64, 'base64')
  if (bytes.length > PHOTO_MAX_BYTES) return { kind: 'error', reason: 'too_large' }
  if (startsWith(bytes, JPEG_MAGIC)) return { kind: 'image', bytes, mimeType: 'image/jpeg' }
  if (startsWith(bytes, PNG_MAGIC)) return { kind: 'image', bytes, mimeType: 'image/png' }
  return { kind: 'error', reason: 'download_failed' }
}

/**
 * Every Telegram update, decided in the web. Keeps the identity rules of the spec: a link is only ever
 * trusted for who it names, while the role, cooperative and enabled flag are read live at tap time.
 */
export class TelegramUpdateHandler {
  private readonly now: () => Date
  private readonly users: ChatUserResolver
  private readonly chat: ChatEngine

  constructor(private readonly deps: TelegramUpdateHandlerDeps) {
    this.now = deps.now ?? (() => new Date())
    this.users = new ChatUserResolver({
      roles: deps.roles,
      htxProfileId: deps.htxProfileId,
      householdId: deps.chat.householdId,
      enabledPacks: deps.enabledPacks,
    })
    this.chat = new ChatEngine({
      repo: deps.repo,
      tools: deps.chat.tools,
      actions: deps.chat.actions,
      photos: deps.chat.photos,
      speech: deps.chat.speech,
      requests: new AssistantRequests(deps.chat.requests, deps.repo, undefined, undefined, deps.chat.sessions),
      callbackKey: deps.callbackKey,
      appRequests: deps.chat.appRequests,
      proposalMessages: deps.chat.proposalMessages,
      appActions: deps.chat.appActions,
      warmApps: deps.chat.warmApps,
      photoIntake: deps.chat.photoIntake,
      ...(deps.chat.sessions?.endFlow && { sessions: { endFlow: deps.chat.sessions.endFlow.bind(deps.chat.sessions) } }),
    })
  }

  /** Idempotent per update_id: a repeated update returns nothing, the outbox already holds its messages. */
  async handle(update: TelegramUpdateInput): Promise<UpdateResponse> {
    const updateId = String(update.update_id)
    const fromId = update.message?.from?.id ?? update.callback_query?.from.id
    const telegramUserId = fromId === undefined ? null : String(fromId)
    if (!(await this.deps.repo.markUpdateSeen(updateId, telegramUserId))) return EMPTY
    try {
      if (update.callback_query) return await this.handleCallback(update.callback_query)
      if (update.message) return await this.handleMessage(update.message)
      return EMPTY
    } catch (err) {
      // Let the relay's retry process the update again instead of silently dropping it.
      await this.deps.repo.forgetUpdate(updateId)
      throw err
    }
  }

  private async handleMessage(message: TelegramMessageInput): Promise<UpdateResponse> {
    // Channel posts have no sender; nothing in them is for the bot to act on.
    if (!message.from) return EMPTY
    const text = (message.text ?? '').trim()
    const chatId = message.chat.id
    const fromId = String(message.from.id)
    const argument = text.split(/\s+/)[1] ?? ''

    if (message.chat.type === 'private') return this.handlePrivate(message, text, argument, fromId, chatId)
    if ((message.chat.type === 'group' || message.chat.type === 'supergroup') && /^\/nhom(\s|$)/.test(text)) {
      return this.linkGroup(argument, chatId)
    }
    return EMPTY
  }

  private async handlePrivate(
    message: TelegramMessageInput,
    text: string,
    argument: string,
    fromId: string,
    chatId: number
  ): Promise<UpdateResponse> {
    const command = commandOf(text)
    if (command === '/start') {
      if (!argument) {
        const link = await this.deps.repo.activeUserLinkByTelegramUser(fromId)
        if (link) return this.menuFor(link, chatId)
      }
      const entered = await this.startCare(argument, fromId, chatId)
      if (entered) return entered
      return this.linkUser(argument, fromId, chatId)
    }
    if (command === '/stop') return this.unlinkUser(fromId, chatId)

    const link = await this.deps.repo.activeUserLinkByTelegramUser(fromId)
    if (!link) {
      // Users who are not linked keep the M2 replies.
      if (command === '/huy') return this.cancelRejectReason(fromId, chatId)
      const routed = await this.routeCare(fromId, chatId, text)
      if (routed) return routed
      const rejected = await this.receiveRejectReason(fromId, chatId, text)
      // A plain sentence from someone who is not linked and has no care session: say how a customer gets in.
      if (rejected === EMPTY && this.deps.care && text && !command) return { replies: [reply(chatId, `${TELEGRAM_TEXT.notLinked} ${TELEGRAM_TEXT.careHowToEnter}`)] }
      return rejected
    }

    const limit = await this.rateLimitState(fromId)
    if (limit !== 'ok') return limit === 'notice' ? { replies: [reply(chatId, TELEGRAM_TEXT.rateLimited)] } : EMPTY
    if (command === '/huy') return this.cancelOpen(fromId, chatId)
    if (command === '/chiendich') return this.todaysCampaign(link, chatId)
    if (this.deps.autopilot && (command === '/dung' || command === '/tuvanhanh')) {
      return this.autopilotCommand(link, command, chatId)
    }
    await this.markManagerActivity(link)

    const open = await this.deps.repo.activeConversation(fromId, this.now())
    if (open?.kind === 'reject_reason') return this.receiveRejectReason(fromId, chatId, text)
    if (open?.kind === 'app_answer' && this.deps.chat.appRequests && text && !command) {
      return this.receiveAppAnswer(link, open.state.request_id, text, chatId)
    }

    // A voice message would replace the conversation that waits for the manager's answer to A12, so it asks for text.
    if (open?.kind === 'app_answer' && (message.voice_text !== undefined || message.voice_error)) {
      return { replies: [reply(chatId, TELEGRAM_TEXT.voiceTypeAnswer)] }
    }

    const user = await this.users.resolve(link)
    if (!user) return { replies: [reply(chatId, TELEGRAM_TEXT.notLinked)] }
    if (message.voice_error) return this.chat.onVoice(user, { kind: 'error', reason: message.voice_error }, this.now())
    if (message.voice_text !== undefined) return this.chat.onVoice(user, { kind: 'text', text: message.voice_text }, this.now())
    if (message.photo || message.photo_error) return this.chat.onPhoto(user, incomingPhoto(message), this.now(), message.caption, message.message_id)
    if (message.location) {
      return this.chat.onLocation(user, message.location.latitude, message.location.longitude, this.now())
    }
    if (!text) return EMPTY
    return this.chat.onText(user, text, this.now(), message.message_id)
  }

  /**
   * `/start shop_<HTX>`: a linked member is told to use another account (their Telegram is their staff channel), an unlinked
   * sender opens or resumes their sales session, and an unknown or care-off cooperative is said to have no advice open.
   * Null when the care entry is not offered or the argument is not a shop link: the code goes to the link-code path as before.
   */
  private async startCare(argument: string, fromId: string, chatId: number): Promise<UpdateResponse | null> {
    const code = this.deps.care ? CARE_START_RE.exec(argument)?.[1] : undefined
    if (!code) return null
    if (await this.deps.repo.activeUserLinkByTelegramUser(fromId)) return { replies: [reply(chatId, TELEGRAM_TEXT.careMemberLinked)] }
    const entered = await this.deps.care!.start('telegram', code, fromId)
    return { replies: [reply(chatId, entered ? entered.text : TELEGRAM_TEXT.careNotOpen)] }
  }

  /** A message of an unlinked sender who has a live care session goes into it; the AI answers through the care queue, not here. */
  private async routeCare(fromId: string, chatId: number, text: string): Promise<UpdateResponse | null> {
    if (!this.deps.care || !text) return null
    // Over the hourly limit a customer is not answered (and not told, as an unlinked sender never was).
    if ((await this.rateLimitState(fromId)) !== 'ok') return EMPTY
    const routed = await this.deps.care.route('telegram', fromId, text)
    if (!routed.handled) return null
    return routed.reply ? { replies: [reply(chatId, routed.reply)] } : EMPTY
  }

  /** The text that answers A12's questions (M13): stored on the request, and the conversation ends unless the text was too long. */
  private async receiveAppAnswer(link: TelegramLink, requestId: unknown, text: string, chatId: number): Promise<UpdateResponse> {
    const outcome =
      typeof requestId === 'string'
        ? await this.deps.chat.appRequests!.answer(link.htxCode, requestId, text)
        : { reply: TELEGRAM_TEXT.flowExpired, done: true }
    if (outcome.done) await this.deps.repo.deleteConversation(link.telegramUserId!)
    return { replies: [reply(chatId, outcome.reply)] }
  }

  private async menuFor(link: TelegramLink, chatId: number): Promise<UpdateResponse> {
    const user = await this.users.resolve(link)
    if (!user) return { replies: [reply(chatId, TELEGRAM_TEXT.notLinked)] }
    return this.chat.menu(user)
  }

  private async linkUser(code: string, telegramUserId: string, chatId: number): Promise<UpdateResponse> {
    if (!code) return { replies: [reply(chatId, TELEGRAM_TEXT.openFromProfile)] }
    const record = await this.deps.repo.consumeLinkCode(hashLinkCode(code), this.now())
    if (!record || record.kind !== 'user') return { replies: [reply(chatId, TELEGRAM_TEXT.invalidCode)] }

    await this.deps.repo.replaceUserLink({
      userId: record.userId,
      userName: record.userName,
      role: record.role,
      htxCode: record.htxCode,
      telegramUserId,
      chatId: String(chatId),
    })
    return { replies: [reply(chatId, TELEGRAM_TEXT.welcome(record.userName ?? 'của bạn'))] }
  }

  private async unlinkUser(telegramUserId: string, chatId: number): Promise<UpdateResponse> {
    await this.chat.discard(telegramUserId)
    const removed = await this.deps.repo.unlinkUser({ telegramUserId })
    await this.deps.chat.sessions?.eraseForUser?.('telegram', { externalUserId: telegramUserId }).catch((err: unknown) => logger.error('Telegram: could not erase the chat messages of an unlinked member', { err }))
    return { replies: [reply(chatId, removed ? TELEGRAM_TEXT.unlinked : TELEGRAM_TEXT.notLinked)] }
  }

  private async linkGroup(code: string, chatId: number): Promise<UpdateResponse> {
    const record = code ? await this.deps.repo.consumeLinkCode(hashLinkCode(code), this.now()) : null
    if (!record || record.kind !== 'group') return { replies: [reply(chatId, TELEGRAM_TEXT.invalidCode)] }
    await this.deps.repo.replaceGroupLink({ htxCode: record.htxCode, chatId: String(chatId) })
    return { replies: [reply(chatId, TELEGRAM_TEXT.groupLinked)] }
  }

  /** `/huy` for a linked user: cancels a reject reason or a chat flow, whichever is open. */
  private async cancelOpen(telegramUserId: string, chatId: number): Promise<UpdateResponse> {
    const open = await this.deps.repo.activeConversation(telegramUserId, this.now())
    if (!open) return { replies: [reply(chatId, TELEGRAM_TEXT.nothingToCancel)] }
    await this.chat.discard(telegramUserId)
    const text = open.kind === 'reject_reason' ? TELEGRAM_TEXT.rejectCancelled : TELEGRAM_TEXT.flowCancelled
    return { replies: [reply(chatId, text)] }
  }

  private async cancelRejectReason(telegramUserId: string, chatId: number): Promise<UpdateResponse> {
    const open = await this.deps.repo.activeConversation(telegramUserId, this.now())
    if (open?.kind !== 'reject_reason') return EMPTY
    await this.deps.repo.deleteConversation(telegramUserId)
    return { replies: [reply(chatId, TELEGRAM_TEXT.rejectCancelled)] }
  }

  private async receiveRejectReason(telegramUserId: string, chatId: number, text: string): Promise<UpdateResponse> {
    const open = await this.deps.repo.activeConversation(telegramUserId, this.now())
    if (open?.kind !== 'reject_reason' || !open.proposalId) return EMPTY
    if (!text || text.length > REJECT_REASON_MAX) return { replies: [reply(chatId, TELEGRAM_TEXT.rejectNoReason)] }

    const link = await this.deps.repo.activeUserLinkByTelegramUser(telegramUserId)
    await this.deps.repo.deleteConversation(telegramUserId)
    if (!link) return { replies: [reply(chatId, TELEGRAM_TEXT.notLinked)] }

    const result = await this.decideAs(link, open.proposalId, 'reject', text)
    return { replies: [reply(chatId, result.text)] }
  }

  /** Counts this user's updates in the last hour (the current one included): the 61st is told once, later ones get nothing. */
  private async rateLimitState(telegramUserId: string): Promise<'ok' | 'notice' | 'silent'> {
    const count = await this.deps.repo.countRecentUpdates(telegramUserId, new Date(this.now().getTime() - HOUR_MS))
    if (count <= RATE_LIMIT_PER_HOUR) return 'ok'
    return count === RATE_LIMIT_PER_HOUR + 1 ? 'notice' : 'silent'
  }

  private async handleCallback(callback: TelegramCallbackInput): Promise<UpdateResponse> {
    const key = this.deps.callbackKey
    const v1 = verifyCallbackData(key, callback.data)
    const v2 = v1 ? null : verifyCallbackDataV2(key, callback.data)
    const confirm = v1 || v2 ? null : verifyConfirmCallback(key, callback.data, String(callback.from.id), this.now())
    if (!v1 && !v2 && !confirm) return answer(TELEGRAM_TEXT.invalidButton, true)
    if (confirm === 'expired') return answer(TELEGRAM_TEXT.moneyConfirmExpired, true)
    // Buttons only act in a private chat: a button in a group could be pressed by anyone there.
    if (callback.message.chat.type !== 'private') return answer(TELEGRAM_TEXT.groupCallback, true)

    const telegramUserId = String(callback.from.id)
    const link = await this.deps.repo.activeUserLinkByTelegramUser(telegramUserId)
    if (!link) return answer(TELEGRAM_TEXT.notLinked, true)

    const limit = await this.rateLimitState(telegramUserId)
    if (limit === 'notice') return answer(TELEGRAM_TEXT.rateLimited, true)
    if (limit === 'silent') return EMPTY

    if (confirm) return this.moneyConfirm(link, confirm.proposalId, callback.message)

    if (v2) {
      const user = await this.users.resolve(link)
      return this.chat.onCallback(
        user,
        {
          telegramUserId,
          c: v2.c,
          s: v2.s,
          chatId: callback.message.chat.id,
          messageId: callback.message.message_id ?? 0,
        },
        this.now()
      )
    }

    const parsed = v1!
    await this.markManagerActivity(link)
    if ((parsed.op === 'b' || parsed.op === 'v') && this.deps.autopilot) {
      return this.autopilotPress(link, parsed.op, parsed.proposalId, callback.message.chat.id, callback.message.message_id ?? 0)
    }
    if (parsed.op === 'A' || parsed.op === 'L' || parsed.op === 'D') {
      return this.campaignPress(link, parsed.op, parsed.proposalId, callback.message.chat.id, callback.message.message_id ?? 0)
    }
    if (parsed.op === 'r') {
      const access = await this.approverAccess(link, parsed.proposalId)
      if ('refusal' in access) return answer(access.refusal, true)
      if (access.proposal.status !== 'proposed') {
        return this.withDecidedCard(answer(TELEGRAM_TEXT.alreadyDecided(access.proposal.decidedByName)), link, parsed.proposalId, callback.message)
      }
      await this.chat.discard(telegramUserId)
      await this.deps.repo.setConversation({
        telegramUserId,
        proposalId: parsed.proposalId,
        expiresAt: new Date(this.now().getTime() + LINK_CODE_TTL_MS),
      })
      return {
        replies: [reply(callback.message.chat.id, TELEGRAM_TEXT.rejectPrompt)],
        answer_callback: { text: TELEGRAM_TEXT.rejectPrompt, show_alert: false },
      }
    }

    if (parsed.op === 'a') {
      // A high-risk money proposal is approved in two presses: the first only asks, `c` decides.
      const access = await this.approverAccess(link, parsed.proposalId)
      if ('refusal' in access) return answer(access.refusal, true)
      const definition = getAction(access.proposal.kind, link.htxCode)
      if (access.proposal.status === 'proposed' && isHighMoney(definition, access.proposal)) {
        return this.moneySecondStep(parsed.proposalId, definition!.titleVi, callback.message.chat.id, String(callback.from.id))
      }
    }

    const result = await this.decideAs(link, parsed.proposalId, 'approve')
    return this.withDecidedCard(answer(result.text, result.showAlert), link, parsed.proposalId, callback.message)
  }

  /**
   * The pressed card itself shows the result once its proposal is no longer open: the result line with no buttons. A card
   * sent as a chat reply (the "Việc cần duyệt" list) is not one of the proposal's tracked messages, so syncDecision never
   * edits it, and its Duyệt/Từ chối would stay. Each card carries one proposal, so editing it touches no other one.
   */
  private async withDecidedCard(
    response: UpdateResponse,
    link: TelegramLink,
    proposalId: string,
    message: { message_id?: number; chat: { id: number } }
  ): Promise<UpdateResponse> {
    if (!message.message_id) return response
    const proposal = await this.deps.proposals.findById(link.htxCode, proposalId)
    const text = proposal && proposal.status !== 'proposed' ? proposalResultText(proposal) : null
    if (!text) return response
    return { ...response, replies: [...response.replies, { op: 'edit', chat_id: message.chat.id, edit_message_id: message.message_id, text }] }
  }

  /** A manager's press or message keeps the autonomous mode from stopping for inactivity (cheap: one write a minute at most). */
  private async markManagerActivity(link: TelegramLink): Promise<void> {
    if (!this.deps.autopilot || link.role !== 'manager') return
    try {
      await this.deps.autopilot.touchManagerActivity(link.htxCode, this.now())
    } catch (err) {
      console.error('[Telegram] could not record manager activity', err)
    }
  }

  /** `/dung` stops the mode at once and `/tuvanhanh` shows it: for a manager or officer who is still one, in a private chat. */
  private async autopilotCommand(link: TelegramLink, command: '/dung' | '/tuvanhanh', chatId: number): Promise<UpdateResponse> {
    const user = await this.users.resolve(link)
    if (!user || (user.tenant.role !== 'manager' && user.tenant.role !== 'officer')) {
      return { replies: [reply(chatId, TELEGRAM_TEXT.autopilotNotAllowed)] }
    }
    const autopilot = this.deps.autopilot!
    if (user.tenant.role === 'manager') await this.markManagerActivity(link)
    if (command === '/tuvanhanh') {
      return { replies: [reply(chatId, autopilotStatusText(await autopilot.status(link.htxCode)))] }
    }
    const stopped = await autopilot.stop(link.htxCode, user.tenant.userId)
    return { replies: [reply(chatId, stopped ? TELEGRAM_TEXT.autopilotStopped : TELEGRAM_TEXT.autopilotOff)] }
  }

  /** Chặn (`b`) before the run, Xem (`v`) for the normal message with Duyệt and Từ chối (C5). */
  private async autopilotPress(
    link: TelegramLink,
    op: 'b' | 'v',
    proposalId: string,
    chatId: number,
    messageId: number
  ): Promise<UpdateResponse> {
    const access = await this.approverAccess(link, proposalId)
    if ('refusal' in access) return answer(access.refusal, true)
    // The accountant has no part in the autonomous mode (money never runs on its own).
    if (access.tenant.role === 'accountant') return answer(TELEGRAM_TEXT.autopilotNotAllowed, true)

    if (op === 'v') {
      if (access.proposal.status !== 'proposed') return answer(TELEGRAM_TEXT.alreadyDecided(access.proposal.decidedByName))
      const [message] = await this.deps.chat.proposalMessages(link.htxCode, [proposalId])
      if (!message) return answer(TELEGRAM_TEXT.invalidButton, true)
      return { replies: [{ op: 'send', chat_id: chatId, text: message.text, buttons: message.buttons }] }
    }

    const outcome: BlockOutcome = await this.deps.autopilot!.block(link.htxCode, proposalId, access.tenant.userId)
    if (outcome === 'already_ran') return answer(TELEGRAM_TEXT.autopilotAlreadyRan, true)
    if (outcome === 'not_scheduled') return answer(TELEGRAM_TEXT.autopilotNotScheduled, true)
    if (outcome === 'not_found') return answer(TELEGRAM_TEXT.otherCooperative, true)
    // Blocked: the message goes back to the normal one, so the proposal can still be approved or rejected here.
    const [message] = await this.deps.chat.proposalMessages(link.htxCode, [proposalId])
    return {
      replies: message ? [{ op: 'edit', chat_id: chatId, edit_message_id: messageId, text: message.text, buttons: message.buttons }] : [],
      answer_callback: { text: TELEGRAM_TEXT.autopilotBlocked, show_alert: false },
    }
  }

  /** `/chiendich`: today's campaign for a manager or officer; everyone else, or no campaign, gets the plain line. */
  private async todaysCampaign(link: TelegramLink, chatId: number): Promise<UpdateResponse> {
    const none: UpdateResponse = { replies: [reply(chatId, TELEGRAM_TEXT.noCampaignToday)] }
    const user = await this.users.resolve(link)
    if (!user || (user.tenant.role !== 'manager' && user.tenant.role !== 'officer')) return none
    const campaign = await this.deps.campaigns.repo.findForDay(link.htxCode, vnDayOf(this.now()))
    if (!campaign || campaign.status === 'dropped') return none
    const message = await this.deps.campaigns.message(link.htxCode, campaign.id)
    if (!message) return none
    return { replies: [{ op: 'send', chat_id: chatId, text: message.text, buttons: message.buttons }] }
  }

  /** Approve all (A), list the open items (L) and drop (D) from a campaign message (contract C6). */
  private async campaignPress(
    link: TelegramLink,
    op: 'A' | 'L' | 'D',
    campaignId: string,
    chatId: number,
    messageId: number
  ): Promise<UpdateResponse> {
    const access = await this.campaignAccess(link, campaignId)
    if ('refusal' in access) return answer(access.refusal, true)
    if (!OPEN_CAMPAIGN_STATUSES.includes(access.campaign.status)) return answer(TELEGRAM_TEXT.campaignDone)

    const { tenant } = access
    const userName = link.userName ?? link.userId ?? ''
    try {
      if (op === 'L') return await this.listOpenItems(link.htxCode, campaignId, chatId)
      if (op === 'D') {
        await this.deps.campaigns.drop.execute(campaignId, tenant, userName)
        return this.editCampaignMessage(chatId, messageId, TELEGRAM_TEXT.campaignDropped)
      }
      const result = await this.deps.campaigns.approve.execute(campaignId, tenant, userName, 'telegram', this.now())
      return this.editCampaignMessage(chatId, messageId, TELEGRAM_TEXT.campaignApproved(result))
    } catch (err) {
      if (err instanceof CampaignClosedError) return answer(TELEGRAM_TEXT.campaignDone)
      if (err instanceof DomainError) return answer(err.message, true)
      throw err
    }
  }

  /** The campaign and the approver's live tenant; only a manager or officer who is still enabled in the cooperative passes. */
  private async campaignAccess(link: TelegramLink, campaignId: string): Promise<{ campaign: Campaign; tenant: Tenant } | Refusal> {
    const campaign = await this.deps.campaigns.repo.findById(link.htxCode, campaignId)
    if (!campaign) return { refusal: TELEGRAM_TEXT.campaignNotFound }

    let live: LiveUserState | null
    try {
      live = await this.deps.roles.read(link.userId!)
    } catch {
      return { refusal: TELEGRAM_TEXT.roleCheckUnavailable }
    }
    const role = live?.enabled && live.htxCode === link.htxCode
      ? (['manager', 'officer'] as const).find((r) => live!.roles.includes(r))
      : undefined
    if (!role) return { refusal: TELEGRAM_TEXT.campaignNotAllowed }

    const htxProfileId = await this.deps.htxProfileId(link.htxCode)
    if (!htxProfileId) return { refusal: TELEGRAM_TEXT.campaignNotAllowed }
    return { campaign, tenant: { userId: link.userId!, role, htxCode: link.htxCode, htxProfileId } }
  }

  private async listOpenItems(htxCode: string, campaignId: string, chatId: number): Promise<UpdateResponse> {
    const open = (await this.deps.campaigns.repo.items(htxCode, campaignId))
      .filter((item: CampaignItem) => item.proposalStatus === 'proposed')
      .map((item) => item.proposalId)
    if (open.length === 0) return answer(TELEGRAM_TEXT.campaignNoOpenItems)
    const messages = await this.deps.chat.proposalMessages(htxCode, open)
    return {
      replies: messages.map((m) => ({ op: 'send' as const, chat_id: chatId, text: m.text, buttons: m.buttons })),
      answer_callback: { text: TELEGRAM_TEXT.campaignListed, show_alert: false },
    }
  }

  private editCampaignMessage(chatId: number, messageId: number, text: string): UpdateResponse {
    return {
      replies: [{ op: 'edit', chat_id: chatId, edit_message_id: messageId, text }],
      answer_callback: { text, show_alert: false },
    }
  }

  private moneySecondStep(proposalId: string, title: string, chatId: number, telegramUserId: string): UpdateResponse {
    const data = signConfirmCallback(this.deps.callbackKey, proposalId, telegramUserId, this.now())
    return {
      replies: [{ op: 'send', chat_id: chatId, text: TELEGRAM_TEXT.moneySecondStep(title), buttons: [[{ text: TELEGRAM_BUTTON.finalConfirm, callback_data: data }]] }],
      answer_callback: { text: TELEGRAM_TEXT.secondCardTitle, show_alert: false },
    }
  }

  /** The second press: re-read the proposal and decide only a still-open high-risk money one; the claim makes a double press decide once. */
  private async moneyConfirm(link: TelegramLink, proposalId: string, message: { message_id?: number; chat: { id: number } }): Promise<UpdateResponse> {
    const access = await this.approverAccess(link, proposalId)
    if ('refusal' in access) return answer(access.refusal, true)
    if (access.proposal.status !== 'proposed') {
      return this.withDecidedCard(answer(TELEGRAM_TEXT.alreadyDecided(access.proposal.decidedByName)), link, proposalId, message)
    }
    if (!isHighMoney(getAction(access.proposal.kind, link.htxCode), access.proposal)) return answer(TELEGRAM_TEXT.moneyConfirmRefused, true)
    const result = await this.decideAs(link, proposalId, 'approve')
    return this.withDecidedCard(answer(result.text, result.showAlert), link, proposalId, message)
  }

  /** Re-checks the approver now (role, enabled flag, cooperative), then runs the same decision as the inbox. */
  private async approverAccess(link: TelegramLink, proposalId: string): Promise<Approver | Refusal> {
    const proposal = await this.deps.proposals.findById(link.htxCode, proposalId)
    if (!proposal) return { refusal: TELEGRAM_TEXT.otherCooperative }

    let live: LiveUserState | null
    try {
      live = await this.deps.roles.read(link.userId!)
    } catch {
      return { refusal: TELEGRAM_TEXT.roleCheckUnavailable }
    }
    await ensureAppActions(proposal.kind)
    const definition = getAction(proposal.kind, link.htxCode)
    // The app of an open app proposal may be gone: any approver may reach the decision, which answers `expired`.
    const roles = definition ? definition.approverRoles : proposal.kind.startsWith('app.') ? (['manager', 'officer'] as const) : []
    const role = live?.enabled && live.htxCode === link.htxCode ? roles.find((r) => live!.roles.includes(r)) : undefined
    if (!role) return { refusal: TELEGRAM_TEXT.noLongerApprover }

    const htxProfileId = await this.deps.htxProfileId(link.htxCode)
    if (!htxProfileId) return { refusal: TELEGRAM_TEXT.noLongerApprover }

    return {
      proposal,
      tenant: { userId: link.userId!, role, htxCode: link.htxCode, htxProfileId },
    }
  }

  private async decideAs(
    link: TelegramLink,
    proposalId: string,
    decision: 'approve' | 'reject',
    note?: string
  ): Promise<DecisionResult> {
    const access = await this.approverAccess(link, proposalId)
    if ('refusal' in access) return { text: access.refusal, showAlert: true }

    let outcome: DecideProposalOutcome
    try {
      outcome = await this.deps.decide({
        proposalId,
        tenant: access.tenant,
        userName: link.userName ?? link.userId ?? '',
        decision,
        note,
        channel: 'telegram',
        now: this.now(),
      })
    } catch (err) {
      if (err instanceof DomainError) return { text: err.message, showAlert: true }
      throw err
    }

    if (outcome.outcome === 'already_decided') {
      return { text: TELEGRAM_TEXT.alreadyDecided(outcome.by), showAlert: false }
    }
    if (TRANSITIONS.has(outcome.outcome)) {
      await this.deps.notifier.syncDecision(link.htxCode, proposalId)
    }
    switch (outcome.outcome) {
      case 'executed':
        return { text: outcome.result.state === WAITING_FOR_STAFF_APP ? TELEGRAM_TEXT.sentToStaffApp : TELEGRAM_TEXT.executed, showAlert: false }
      case 'failed':
        return { text: TELEGRAM_TEXT.failedExecution, showAlert: true }
      case 'rejected':
        return { text: TELEGRAM_TEXT.rejected, showAlert: false }
      case 'stale':
        return { text: outcome.reasonVi ? TELEGRAM_TEXT.staleWith(outcome.reasonVi) : TELEGRAM_TEXT.stale, showAlert: true }
      case 'expired':
        return { text: TELEGRAM_TEXT.expired, showAlert: true }
      case 'policy_blocked':
        return { text: TELEGRAM_TEXT.policyBlocked(outcome.reasons.map((r) => r.reason_vi)), showAlert: true }
      case 'self_approval':
        return { text: TELEGRAM_TEXT.selfApproval, showAlert: true }
      case 'check_unavailable':
        return { text: TELEGRAM_TEXT.checkUnavailable, showAlert: true }
      default:
        return { text: TELEGRAM_TEXT.approved, showAlert: false }
    }
  }
}
