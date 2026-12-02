// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { CareRequestRepository } from '@/domain/agent/ports/CareRequestRepository'
import type { HandoffReason } from '@/domain/agent/chat-session'
import type { CareGrounding } from '@/domain/care/grounding'
import { ConflictError } from '@/domain/errors'
import { logger } from '@/lib/logger'
import { isHealthQuestion, renderCareReply, renderQuickReplies } from './guard'
import { parseCareResult } from './result'

/** A care request not answered within this time expires (the same 60 s as the assistant requests). */
export const CARE_REQUEST_TIMEOUT_MS = 60 * 1000
/** `care_requests.text` is limited to 1000 characters by a CHECK. */
export const CARE_TEXT_MAX = 1000
const RECENT_TURNS = 6
const TURN_TEXT_MAX = 240
export const CARE_HANDOFF_NOTE = 'Dạ, em đã chuyển tin nhắn của anh/chị tới cán bộ HTX. Anh/chị vui lòng chờ trong giây lát ạ.'

function productName(g: CareGrounding, code: string): string | undefined {
  const p = g.products.find((x) => x.code === code)
  return p ? `${p.name} ${p.pack}`.trim() : undefined
}

/** The handoff note carries intent `complaint` for a complaint, so demand signals and A11 count it. */
const handoffPart = (reason: HandoffReason): CareReplyPart => ({ text: CARE_HANDOFF_NOTE, intent: reason === 'complaint' ? 'complaint' : 'other' })

export interface CareReplyPart {
  text: string
  intent: string
  /** The first product the reply names (from its placeholders); stored so demand can be counted. */
  product?: string
  /** The rendered name and pack of that product, so the demand note never shows the catalogue code. */
  productName?: string
  /** Rendered suggestions for staff, stored with the last part. */
  quickReplies?: string[]
}

/** Records the parts as assistant messages and queues them on the session's channel, all in one transaction and only while the session is `open`. */
export interface CareReplyWriter {
  send(input: { htxCode: string; sessionId: string; parts: CareReplyPart[] }): Promise<'sent' | 'not_open'>
}

export interface CareServiceDeps {
  requests: CareRequestRepository
  sessions: Pick<ChatSessionService, 'getCare' | 'handOffAutomatically'>
  grounding: { build(htxCode: string): Promise<CareGrounding> }
  replies: CareReplyWriter
}

export type CareResultOutcome = 'ok' | 'not_found' | 'conflict'

/** Customer care (A13): queue a grounded request, hand it to the agent, guard the answer, send or hand the chat to a person. */
export class CareService {
  constructor(private readonly deps: CareServiceDeps) {}

  /** Called when a customer message is recorded. Never throws: a failure here must not lose the customer's message. */
  async enqueueForCustomerMessage(htxCode: string, sessionId: string, text: string): Promise<string | null> {
    try {
      if (!(await this.deps.requests.isCareEnabled(htxCode))) return null
      if (isHealthQuestion(text)) {
        // Never to the LLM: the note goes while the session is still open, then a person takes it; a failed note never blocks the handoff.
        await this.deps.replies.send({ htxCode, sessionId, parts: [handoffPart('health')] }).catch((err) => logger.error('Care: could not send the handoff note', { err }))
        await this.handOff(htxCode, sessionId, 'health')
        return null
      }
      const grounding = await this.deps.grounding.build(htxCode)
      return await this.deps.requests.enqueue({ htxCode, sessionId, text: text.slice(0, CARE_TEXT_MAX), grounding: grounding as unknown as Record<string, unknown> })
    } catch (err) {
      logger.error('Care: could not queue a customer message', { err })
      return null
    }
  }

  /**
   * The agent claims its requests. Requests past 60 s of this cooperative expire first (so expiry does not depend on any other poll);
   * one whose session a person holds (or that is gone) is finished here and never reaches the LLM.
   */
  async claim(htxCode: string, limit: number, now: Date) {
    await this.expire(now, htxCode).catch((err) => logger.error('Care: expiring requests failed', { err }))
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

  /** The agent could not answer yet (the local model is busy): back to `pending`; only the 60 s expiry hands the chat to people. */
  async release(htxCode: string, requestId: string): Promise<CareResultOutcome> {
    return (await this.deps.requests.requeue(requestId, htxCode)) ? 'ok' : 'not_found'
  }

  async applyResult(htxCode: string, requestId: string, raw: unknown, _now: Date): Promise<CareResultOutcome> {
    const row = await this.deps.requests.find(requestId, htxCode)
    if (!row) return 'not_found'
    if (row.status !== 'claimed') return 'conflict'

    const detail = await this.deps.sessions.getCare(htxCode, row.sessionId).catch(() => null)
    if (!detail) return (await this.deps.requests.finish(requestId, htxCode, 'done')) ? 'ok' : 'conflict'
    const grounding = row.grounding as unknown as CareGrounding
    const result = parseCareResult(raw)
    // Every handoff tells the customer once, with the fixed note and never the model's text (a refused reply, an unreadable result, needs_human, a complaint).
    let reason: HandoffReason | null = 'guard_refused'
    if (result?.intent === 'complaint') reason = 'complaint'
    else if (result?.needs_human) reason = 'needs_human'
    let parts: CareReplyPart[] = [handoffPart(reason)]
    if (result !== null && reason === 'guard_refused') {
      const rendered = renderCareReply(result.reply_parts, grounding, row.sessionId)
      if (rendered.ok) {
        reason = null
        const quickReplies = renderQuickReplies(result.quick_replies, grounding, row.sessionId)
        const last = rendered.parts.length - 1
        parts = rendered.parts.map((text, i) => ({
          text,
          intent: result.intent,
          ...(rendered.products[0] && { product: rendered.products[0], productName: productName(grounding, rendered.products[0]) }),
          ...(i === last && quickReplies.length ? { quickReplies } : {}),
        }))
      }
    }

    let failed = false
    if (parts.length > 0) {
      try {
        // Messages and outbox rows commit together or not at all; a session a person holds takes nothing (silent drop).
        await this.deps.replies.send({ htxCode, sessionId: row.sessionId, parts })
      } catch (err) {
        logger.error('Care: could not send the reply', { err })
        failed = true
        reason ??= 'send_failed' // a handoff that already has a reason keeps it
      }
    }
    if (reason) await this.handOff(htxCode, row.sessionId, reason)
    return (await this.deps.requests.finish(requestId, htxCode, failed ? 'failed' : 'done')) ? 'ok' : 'conflict'
  }

  /** Expires old requests and gives their chats to people. Without `htxCode` it sweeps every cooperative (system paths only). */
  async expire(now: Date, htxCode?: string): Promise<number> {
    const expired = await this.deps.requests.expireOlderThan(new Date(now.getTime() - CARE_REQUEST_TIMEOUT_MS), htxCode)
    for (const row of expired) {
      // The note goes only while the session is still open, so it is sent once per handoff; a failure to write it never blocks the handoff.
      await this.deps.replies.send({ htxCode: row.htxCode, sessionId: row.sessionId, parts: [handoffPart('timeout')] }).catch((err) => logger.error('Care: could not send the handoff note', { err }))
      await this.handOff(row.htxCode, row.sessionId, 'timeout')
    }
    return expired.length
  }

  /** Already with a person (or closed) counts as done. */
  private async handOff(htxCode: string, sessionId: string, reason: HandoffReason): Promise<void> {
    try {
      await this.deps.sessions.handOffAutomatically(htxCode, sessionId, reason)
    } catch (err) {
      if (!(err instanceof ConflictError)) logger.error('Care: automatic handoff failed', { err })
    }
  }
}
