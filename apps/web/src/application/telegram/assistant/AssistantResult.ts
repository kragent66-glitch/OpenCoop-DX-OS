// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { OutboxInsert } from '@/domain/telegram/ports/TelegramRepository'
import type { AssistantRequestRepository, AssistantRequestRow, ExpiredAssistantRequest } from '@/domain/telegram/ports/AssistantRequestRepository'
import type { TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { logger } from '@/lib/logger'
import type { ChatEngine } from '../chat/ChatEngine'
import type { ChatUserResolver } from '../chat/ChatUserResolver'
import { menuKeyboard } from '../chat/menu'
import type { Intent } from '../chat/types'
import { TELEGRAM_TEXT } from '../messages'
import type { OutboxReply } from '../TelegramUpdateHandler'

export type AssistantResultOutcome = 'ok' | 'not_found' | 'conflict'

export interface AssistantResultDeps {
  requests: AssistantRequestRepository
  links: Pick<TelegramRepository, 'activeUserLinkByTelegramUser'>
  users: Pick<ChatUserResolver, 'resolve'>
  engine: Pick<ChatEngine, 'applyIntent'>
  /** Deletes the photo of a request whose sender can no longer be answered. */
  photos?: { delete(key: string): Promise<void> }
  enqueue(rows: OutboxInsert[]): Promise<void>
  /** Answers a Zalo request (channel `zalo`): starts the numbered chat flow of the plugin action, or the guidance. */
  /** Resolves with the text the member was sent, for the session history. */
  zalo?: { applyIntent(row: AssistantRequestRow, intent: Intent, now: Date): Promise<string | void> }
  sessions?: Pick<ChatSessionService, 'recordAssistantTurn'>
}

/** Turns an outbox-style reply into the row the lease sends later. */
export function toOutboxInsert(htxCode: string, reply: OutboxReply): OutboxInsert {
  const base = {
    htxCode,
    chatId: String(reply.chat_id),
    op: reply.op,
    text: reply.text,
    buttons: reply.buttons ?? null,
    purpose: 'reply' as const,
  }
  return reply.op === 'edit' ? { ...base, editMessageId: String(reply.edit_message_id) } : base
}

/** The timeout reply of requests that expired, with the menu of the role (contract C7). */
export function assistantTimeoutInserts(
  expired: ExpiredAssistantRequest[],
  callbackKey: string | null,
  /** The enabled packs per cooperative, so the menu hides the tea buttons of a cooperative without `tea-core`. */
  packsByHtx?: ReadonlyMap<string, readonly string[]>
): OutboxInsert[] {
  // A Zalo request has no chat: its timeout goes through the Zalo queue (AssistantRequests.expire), never here.
  return expired.flatMap((row) => (row.chatId === null ? [] : [{
    htxCode: row.htxCode,
    chatId: row.chatId,
    op: 'send' as const,
    text: TELEGRAM_TEXT.assistantTimeout,
    buttons: callbackKey ? menuKeyboard(row.role, callbackKey, packsByHtx?.get(row.htxCode)) : null,
    purpose: 'reply' as const,
  }]))
}

/** Accepts the agent's intent for a claimed request: the request is finished first, then its intent runs as the user. */
export class AssistantResultUseCase {
  constructor(private readonly deps: AssistantResultDeps) {}

  async execute(
    htxCode: string,
    requestId: string,
    intent: Intent,
    runId: string | null,
    now: Date
  ): Promise<AssistantResultOutcome> {
    const row = await this.deps.requests.find(requestId)
    if (!row || row.htxCode !== htxCode) return 'not_found'
    if (row.status !== 'claimed') return 'conflict'
    if (!(await this.deps.requests.finish(requestId, htxCode, 'done', runId))) return 'conflict'

    if (row.channel === 'zalo') {
      const seen = await this.deps.zalo?.applyIntent(row, intent, now)
      await this.recordTurn(htxCode, row, intent, seen || (intent.type === 'action' ? intent.name : 'unknown'))
      return 'ok'
    }
    // A Telegram request always has both ids (the table's CHECK); the compiler needs the proof.
    if (!row.telegramUserId || !row.chatId) return 'ok'
    const link = await this.deps.links.activeUserLinkByTelegramUser(row.telegramUserId)
    const user = link ? await this.deps.users.resolve(link) : null
    const sourceRef = `telegram:${row.chatId}:${row.messageId ?? row.id}`
    if (!user && row.photoKey) await this.deps.photos?.delete(row.photoKey).catch(() => undefined)
    // A request made inside an open flow carries that flow in its context: its answer only counts while that flow is still the current one.
    const answering = { requestId: row.id, followUp: Boolean(row.sessionContext?.active_flow) }
    const replies: OutboxReply[] = user
      ? await this.deps.engine.applyIntent(user, intent, now, sourceRef, row.photoKey ?? undefined, answering)
      : [{ op: 'send', chat_id: Number(row.chatId), text: TELEGRAM_TEXT.noPermission('Trợ lý Telegram') }]
    await this.deps.enqueue(replies.map((reply) => toOutboxInsert(htxCode, reply)))
    await this.recordTurn(htxCode, row, intent, replies.map((r) => r.text).join('\n'))
    return 'ok'
  }

  private async recordTurn(htxCode: string, row: AssistantRequestRow, intent: Intent, replyText: string): Promise<void> {
    if (!row.sessionId || !this.deps.sessions) return
    try {
      await this.deps.sessions.recordAssistantTurn(htxCode, row.sessionId, replyText || intent.type, {
        type: intent.type,
        ...('name' in intent ? { name: intent.name } : {}),
        ...(intent.reset ? { reset: true } : {}),
      })
    } catch (err) {
      logger.error('AssistantResult: could not record assistant session turn', { err })
    }
  }
}
