// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { CareSessionFilter, CareSessionListItem, ChatMessage, ChatSession } from '@/domain/agent/chat-session'
import { ConflictError, NotFoundError, ValidationError } from '@/domain/errors'
import { logger } from '@/lib/logger'

/** Records the staff turn and queues it on the session's channel in one transaction, only while the session is `handed_off`. */
export interface StaffReplyWriter {
  sendStaff(input: { htxCode: string; sessionId: string; staffId: string; text: string }): Promise<'sent' | 'not_handed_off' | 'not_found'>
}

/** The audit trail: who did what to which session. Never the message text. */
export interface CareAudit {
  record(action: string, actor: string, sessionId: string): Promise<void>
}

export interface ConversationDetail {
  session: ChatSession
  messages: ChatMessage[]
  summaryParts: Record<string, unknown> | null
  /** The suggestions A13 stored with its last answer, for staff to pick from. */
  quickReplies: string[]
}

export interface ConversationDeps {
  sessions: Pick<ChatSessionService, 'listCare' | 'getCare' | 'takeOver' | 'release' | 'close'>
  staffReplies: StaffReplyWriter
  audit: CareAudit
}

/** What staff do on the conversations screen (spec 2.3): look, take over, answer, give back, close. */
export class ConversationService {
  constructor(private readonly deps: ConversationDeps) {}

  list(htxCode: string, filter: CareSessionFilter, page: number): Promise<{ items: CareSessionListItem[]; total: number }> {
    return this.deps.sessions.listCare(htxCode, filter, { page })
  }

  async detail(htxCode: string, sessionId: string): Promise<ConversationDetail> {
    const { session, messages } = await this.deps.sessions.getCare(htxCode, sessionId)
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
    const raw = lastAssistant?.intent?.quick_replies
    const quickReplies = Array.isArray(raw) ? raw.filter((q): q is string => typeof q === 'string').slice(0, 5) : []
    return { session, messages, summaryParts: session.summaryParts, quickReplies }
  }

  async takeOver(htxCode: string, sessionId: string, staffId: string): Promise<ChatSession> {
    const session = await this.deps.sessions.takeOver(htxCode, sessionId, staffId)
    await this.audit('care.session.takeover', staffId, sessionId)
    return session
  }

  async release(htxCode: string, sessionId: string, staffId: string): Promise<ChatSession> {
    const session = await this.deps.sessions.release(htxCode, sessionId)
    await this.audit('care.session.release', staffId, sessionId)
    return session
  }

  async close(htxCode: string, sessionId: string, staffId: string): Promise<ChatSession> {
    const session = await this.deps.sessions.close(htxCode, sessionId)
    await this.audit('care.session.close', staffId, sessionId)
    return session
  }

  /** The writer audits the reply in its own transaction (`care.session.staff_message`), so the trail cannot miss a sent message. */
  async reply(htxCode: string, sessionId: string, staffId: string, text: string): Promise<void> {
    const trimmed = text.trim()
    if (!trimmed) throw new ValidationError('Nội dung trả lời không được để trống.')
    const outcome = await this.deps.staffReplies.sendStaff({ htxCode, sessionId, staffId, text: trimmed })
    if (outcome === 'not_found') throw new NotFoundError('Không tìm thấy phiên tư vấn.')
    if (outcome === 'not_handed_off') throw new ConflictError('care_session_transition', 'Chỉ trả lời được khi phiên đang do người tiếp nhận.')
  }

  /** A failed audit write is logged; the transition already happened and must not be reported as failed. */
  private async audit(action: string, actor: string, sessionId: string): Promise<void> {
    try {
      await this.deps.audit.record(action, actor, sessionId)
    } catch (err) {
      logger.error('Care: audit write failed', { action, sessionId, err })
    }
  }
}
