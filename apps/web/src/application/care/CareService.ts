// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { CareRequestRepository } from '@/domain/agent/ports/CareRequestRepository'
import type { CareGrounding } from '@/domain/care/grounding'
import { ConflictError } from '@/domain/errors'
import { logger } from '@/lib/logger'
import { withCareRefInText } from './care-ref'
import { checkReplyAgainstGrounding } from './guard'
import { parseCareResult } from './result'

/** A care request not answered within this time expires (the same 60 s as the assistant requests). */
export const CARE_REQUEST_TIMEOUT_MS = 60 * 1000
/** `care_requests.text` is limited to 1000 characters by a CHECK. */
export const CARE_TEXT_MAX = 1000
const RECENT_TURNS = 6
const TURN_TEXT_MAX = 240
export const CARE_HANDOFF_NOTE = 'Dạ, em đã chuyển tin nhắn của anh/chị tới cán bộ HTX. Anh/chị vui lòng chờ trong giây lát ạ.'

export interface CareServiceDeps {
  requests: CareRequestRepository
  sessions: Pick<ChatSessionService, 'getCare' | 'recordCareReply' | 'handOffAutomatically'>
  grounding: { build(htxCode: string): Promise<CareGrounding> }
  /** Queues one `telegram_outbox` row (`purpose = 'reply'`); stays pending behind the existing gates. */
  telegram(input: { htxCode: string; chatId: string; text: string }): Promise<void>
  /** Queues one `zalo_cs_outbox` row of kind `chat`; stays pending while Zalo sending is locked. */
  zalo(input: { htxCode: string; zaloUserId: string; text: string }): Promise<void>
}

export type CareResultOutcome = 'ok' | 'not_found' | 'conflict'

/** Customer care (A13): queue a grounded request, hand it to the agent, guard the answer, send or hand the chat to a person. */
export class CareService {
  constructor(private readonly deps: CareServiceDeps) {}

  /** Called when a customer message is recorded. Never throws: a failure here must not lose the customer's message. */
  async enqueueForCustomerMessage(htxCode: string, sessionId: string, text: string): Promise<string | null> {
    try {
      if (!(await this.deps.requests.isCareEnabled(htxCode))) return null
      const grounding = await this.deps.grounding.build(htxCode)
      return await this.deps.requests.enqueue({ htxCode, sessionId, text: text.slice(0, CARE_TEXT_MAX), grounding: grounding as unknown as Record<string, unknown> })
    } catch (err) {
      logger.error('Care: could not queue a customer message', { err })
      return null
    }
  }

  /** The agent claims its requests; one whose session a person holds (or that is gone) is finished here and never reaches the LLM. */
  async claim(htxCode: string, limit: number, now: Date) {
    const rows = await this.deps.requests.claim(htxCode, limit, now)
    const requests = []
    for (const row of rows) {
      const detail = await this.deps.sessions.getCare(htxCode, row.sessionId).catch(() => null)
      if (!detail || detail.session.status !== 'open') {
        await this.deps.requests.finish(row.id, htxCode, 'done')
        continue
      }
      const grounding = row.grounding as unknown as CareGrounding
      requests.push({
        id: row.id,
        text: row.text,
        htx_name: grounding.htx_name ?? '',
        grounding,
        recent_turns: detail.messages.slice(-RECENT_TURNS).map((m) => ({ role: m.role, text: m.content.slice(0, TURN_TEXT_MAX) })),
      })
    }
    return { requests }
  }

  async applyResult(htxCode: string, requestId: string, raw: unknown, _now: Date): Promise<CareResultOutcome> {
    const row = await this.deps.requests.find(requestId, htxCode)
    if (!row || row.htxCode !== htxCode) return 'not_found'
    if (row.status !== 'claimed') return 'conflict'
    if (!(await this.deps.requests.finish(requestId, htxCode, 'done'))) return 'conflict'

    const detail = await this.deps.sessions.getCare(htxCode, row.sessionId).catch(() => null)
    if (!detail) return 'ok'
    const result = parseCareResult(raw)
    if (result === null) {
      await this.handOff(htxCode, row.sessionId)
      return 'ok'
    }
    if (result.needs_human || result.intent === 'complaint') {
      // A person takes over; the customer gets only a fixed note, never the model's text.
      await this.send(detail.session, CARE_HANDOFF_NOTE, 'other')
      await this.handOff(htxCode, row.sessionId)
      return 'ok'
    }
    if (!checkReplyAgainstGrounding(result, row.grounding as unknown as CareGrounding).ok) {
      // A failed check sends nothing at all; the staff are told through the handoff event.
      await this.handOff(htxCode, row.sessionId)
      return 'ok'
    }
    // The shop links of the reply name this session, so an order placed from them can be tied back to the chat.
    const grounding = row.grounding as unknown as CareGrounding
    const shopUrls = [grounding.shop_url, ...grounding.products.map((p) => p.url)]
    for (const part of result.reply_parts) {
      if (!(await this.send(detail.session, withCareRefInText(part, shopUrls, row.sessionId), result.intent))) break
    }
    return 'ok'
  }

  /** Expires old requests (system path only: the repository call has no cooperative filter) and gives their chats to people. */
  async expire(now: Date): Promise<number> {
    const expired = await this.deps.requests.expireOlderThan(new Date(now.getTime() - CARE_REQUEST_TIMEOUT_MS))
    for (const row of expired) await this.handOff(row.htxCode, row.sessionId)
    return expired.length
  }

  /** Records the turn first (only while `open`), then queues the row; a session handed off meanwhile gets nothing. */
  private async send(session: { id: string; htxCode: string; channel: string; externalUserId: string }, text: string, intent: string): Promise<boolean> {
    try {
      await this.deps.sessions.recordCareReply(session.htxCode, session.id, text, intent)
    } catch (err) {
      if (err instanceof ConflictError) return false
      throw err
    }
    if (session.channel === 'telegram') await this.deps.telegram({ htxCode: session.htxCode, chatId: session.externalUserId, text })
    else if (session.channel === 'zalo') await this.deps.zalo({ htxCode: session.htxCode, zaloUserId: session.externalUserId, text })
    return true
  }

  /** Already with a person (or closed) counts as done. */
  private async handOff(htxCode: string, sessionId: string): Promise<void> {
    try {
      await this.deps.sessions.handOffAutomatically(htxCode, sessionId)
    } catch (err) {
      if (!(err instanceof ConflictError)) logger.error('Care: automatic handoff failed', { err })
    }
  }
}
