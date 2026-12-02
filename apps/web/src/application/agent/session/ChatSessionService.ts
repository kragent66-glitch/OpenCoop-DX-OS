// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import {
  CARE_IDLE_WAIT_MS,
  type CareSessionDetail,
  type CareSessionFilter,
  type CareSessionListItem,
  type ChatSession,
  type ChatSessionStatus,
  type ChatSessionChannel,
  type HandoffReason,
  ChatWorkflowKind,
  SessionPromptContext,
  type SummaryParts,
  UnsummarizedSessionSlice,
} from '@/domain/agent/chat-session'
import type { ChatSessionRepository } from '@/domain/agent/ports/ChatSessionRepository'
import { ConflictError, NotFoundError, ValidationError } from '@/domain/errors'
import { logger } from '@/lib/logger'

const RECENT_TURN_LIMIT = 6
const TURN_TEXT_MAX = 240
/** The stored limit; the prompt cap is the same number (the summarizer asks for no more). */
const SUMMARY_MAX = 1200
/** A session with no message for this long is closed, and the next message opens a new one. */
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000
/** Raw chat text is kept this many days (owner decision 2026-12-02); summaries stay. */
export const CHAT_MESSAGE_RETENTION_DAYS = 90
/** A handed-off care session with no message for this long is closed. */
export const HANDED_OFF_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_SUMMARY_MIN_DELTA = 8
const DEFAULT_SUMMARY_BATCH_LIMIT = 5
const DEFAULT_SUMMARY_TURNS_LIMIT = 20

export interface RecordUserTurnInput {
  htxCode: string
  channel: ChatSessionChannel
  externalUserId: string
  linkedUserId?: string | null
  workflowKind?: ChatWorkflowKind
  text: string
  activeFlow?: string | null
  activeStep?: string | null
  collectedSlots?: Record<string, unknown>
  /** For the idle check; tests pass it. */
  now?: Date
}

/** Coordinates multi-turn session history, bounded prompt context, and rolling summaries. */
export class ChatSessionService {
  constructor(private readonly repo: ChatSessionRepository) {}

  async recordUserTurnAndBuildContext(
    input: RecordUserTurnInput
  ): Promise<{ sessionId: string; context: SessionPromptContext }> {
    const open = {
      htxCode: input.htxCode,
      channel: input.channel,
      externalUserId: input.externalUserId,
      linkedUserId: input.linkedUserId ?? null,
      workflowKind: input.workflowKind ?? 'intake',
    }
    let session = await this.repo.getOrCreateOpen(open)
    const idleBefore = new Date((input.now ?? new Date()).getTime() - SESSION_IDLE_MS)
    if (session.lastMessageAt.getTime() < idleBefore.getTime()) {
      await this.repo.closeIdleSession(open.htxCode, session.id, idleBefore)
      session = await this.repo.getOrCreateOpen(open)
    }

    const activeFlow = input.activeFlow !== undefined ? input.activeFlow : session.activeFlow
    const activeStep = input.activeStep !== undefined ? input.activeStep : session.activeStep
    const collectedSlots = input.collectedSlots !== undefined ? input.collectedSlots : session.collectedSlots

    // Fetch prior turns before appending the current message so `recent_turns` reflects prior dialogue cleanly.
    const prior = await this.repo.recentMessages(input.htxCode, session.id, RECENT_TURN_LIMIT)
    await this.repo.appendMessage({
      htxCode: input.htxCode,
      sessionId: session.id,
      role: 'user',
      content: input.text,
      activeFlow,
      activeStep,
      collectedSlots,
    })

    return {
      sessionId: session.id,
      context: {
        summary: session.summary.slice(0, SUMMARY_MAX),
        recent_turns: prior.map((m) => ({
          role: m.role,
          text: m.content.slice(0, TURN_TEXT_MAX),
        })),
        active_flow: activeFlow,
        active_step: activeStep,
        collected_slots: collectedSlots,
      },
    }
  }

  /** A customer enters a cooperative's care chat: the live sales session (open or handed off) is resumed, else a new one opens. */
  openCareSession(htxCode: string, channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession> {
    return this.repo.getOrCreateOpen({ htxCode, channel, externalUserId, workflowKind: 'sales' })
  }

  /** The customer's current care session across cooperatives: the one they entered or wrote to last. */
  findLiveCareSession(channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession | null> {
    return this.repo.findLiveCareSession(channel, externalUserId)
  }

  /** The customer's latest care session in any status: it says which cooperative a stop word is about once nothing is live. */
  findLastCareSession(channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession | null> {
    return this.repo.findLastCareSession(channel, externalUserId)
  }

  /** The session becomes the one the customer's next message goes to (the cooperative just wrote to them). */
  markEntered(htxCode: string, sessionId: string): Promise<void> {
    return this.repo.markEntered(htxCode, sessionId)
  }

  /** The customer's message joins its session whatever the status: a handed-off session keeps its person, the AI is not asked. */
  async recordCustomerMessage(session: ChatSession, text: string): Promise<void> {
    await this.repo.appendMessage({ htxCode: session.htxCode, sessionId: session.id, role: 'user', content: text.slice(0, 2000) })
  }

  async recordAssistantTurn(
    htxCode: string,
    sessionId: string,
    content: string,
    intent: Record<string, unknown> | null = null,
    requireStatus?: ChatSessionStatus
  ): Promise<void> {
    await this.repo.appendMessage({
      htxCode,
      sessionId,
      role: 'assistant',
      content: content.slice(0, 2000),
      intent,
      requireStatus,
    })
  }

  /** A staff reply: only while a person holds the session (`handed_off`), so the AI and the staff never talk at once. */
  async recordStaffTurn(htxCode: string, sessionId: string, content: string): Promise<void> {
    const text = content.trim()
    if (!text) throw new ValidationError('Nội dung trả lời không được để trống.')
    await this.repo.appendMessage({ htxCode, sessionId, role: 'staff', content: text.slice(0, 2000), requireStatus: 'handed_off' })
  }

  listCare(htxCode: string, filter: CareSessionFilter, page: { page?: number; pageSize?: number }): Promise<{ items: CareSessionListItem[]; total: number }> {
    const limit = Math.max(1, Math.min(page.pageSize ?? 20, 100))
    const offset = (Math.max(1, page.page ?? 1) - 1) * limit
    return this.repo.listCareSessions(htxCode, filter, { limit, offset })
  }

  async getCare(htxCode: string, sessionId: string): Promise<CareSessionDetail> {
    const found = await this.repo.getCareSession(htxCode, sessionId)
    if (!found) throw new NotFoundError('Không tìm thấy phiên tư vấn.')
    return found
  }

  /** A person takes the conversation over; the AI stops answering it. The reason is `staff_takeover` only from `open` (the SQL keeps an earlier one). */
  async takeOver(htxCode: string, sessionId: string, staffId: string): Promise<ChatSession> {
    if (!staffId.trim()) throw new ValidationError('Thiếu người tiếp nhận.')
    return this.transition(htxCode, sessionId, () => this.repo.handOff(htxCode, sessionId, staffId, 'staff_takeover'))
  }

  /** The system hands the conversation to people (failed guard, complaint, `needs_human`): no assignee yet. */
  handOffAutomatically(htxCode: string, sessionId: string, reason: HandoffReason): Promise<ChatSession> {
    return this.transition(htxCode, sessionId, () => this.repo.handOff(htxCode, sessionId, null, reason))
  }

  release(htxCode: string, sessionId: string): Promise<ChatSession> {
    return this.transition(htxCode, sessionId, () => this.repo.release(htxCode, sessionId))
  }

  close(htxCode: string, sessionId: string): Promise<ChatSession> {
    return this.transition(htxCode, sessionId, () => this.repo.closeCareSession(htxCode, sessionId))
  }

  /** The 15-minute scan: fires `chat.session.idle` once for each session waiting 4 hours or more. Returns how many. */
  scanIdle(htxCode: string, now: Date): Promise<number> {
    return this.repo.notifyIdleSessions(htxCode, new Date(now.getTime() - CARE_IDLE_WAIT_MS))
  }

  /** A handed-off session with no message for 7 days is closed (the idle scan calls it). Returns how many. */
  closeStaleHandedOff(htxCode: string, now: Date): Promise<number> {
    return this.repo.closeStaleHandedOff(htxCode, new Date(now.getTime() - HANDED_OFF_RETENTION_MS))
  }

  /** SQL guards the transition; a refusal is "not found" for a session that is not this cooperative's, else a conflict. */
  private async transition(htxCode: string, sessionId: string, run: () => Promise<ChatSession | null>): Promise<ChatSession> {
    const done = await run()
    if (done) return done
    if (!(await this.repo.getCareSession(htxCode, sessionId))) throw new NotFoundError('Không tìm thấy phiên tư vấn.')
    throw new ConflictError('care_session_transition', 'Phiên đang ở trạng thái không cho phép thao tác này.')
  }

  /** A flow ended (sent, cancelled, expired): nothing of it may reach the next request. A failure never reaches the chat. */
  async endFlow(htxCode: string, channel: ChatSessionChannel, externalUserId: string): Promise<void> {
    try {
      await this.repo.clearFlowState(htxCode, channel, externalUserId, 'intake')
    } catch (err) {
      logger.error('ChatSessionService: could not clear the flow state', { err })
    }
  }

  /** The daily retention: this cooperative's raw messages older than 90 days are deleted. */
  purgeExpired(htxCode: string, now: Date): Promise<number> {
    return this.repo.deleteMessagesOlderThan(htxCode, new Date(now.getTime() - CHAT_MESSAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000))
  }

  /** The user unlinked Telegram or Zalo: their raw messages go, their summaries stay. */
  eraseForUser(channel: ChatSessionChannel, who: { externalUserId?: string; userId?: string }): Promise<number> {
    return this.repo.eraseForUser(channel, who)
  }

  listPendingSummaries(htxCode: string, limit = DEFAULT_SUMMARY_BATCH_LIMIT): Promise<UnsummarizedSessionSlice[]> {
    return this.repo.listUnsummarized(htxCode, DEFAULT_SUMMARY_MIN_DELTA, limit, DEFAULT_SUMMARY_TURNS_LIMIT)
  }

  applySummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number, parts?: SummaryParts): Promise<boolean> {
    const text = summary.trim().slice(0, 1200)
    return parts ? this.repo.saveSummary(htxCode, sessionId, text, summarizedTurn, parts) : this.repo.saveSummary(htxCode, sessionId, text, summarizedTurn)
  }
}
