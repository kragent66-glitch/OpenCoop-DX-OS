// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type {
  ChatSessionChannel,
  ChatWorkflowKind,
  SessionPromptContext,
  UnsummarizedSessionSlice,
} from '@/domain/agent/chat-session'
import type { ChatSessionRepository } from '@/domain/agent/ports/ChatSessionRepository'

const RECENT_TURN_LIMIT = 6
const TURN_TEXT_MAX = 240
const SUMMARY_MAX = 800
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
}

/** Coordinates multi-turn session history, bounded prompt context, and rolling summaries. */
export class ChatSessionService {
  constructor(private readonly repo: ChatSessionRepository) {}

  async recordUserTurnAndBuildContext(
    input: RecordUserTurnInput
  ): Promise<{ sessionId: string; context: SessionPromptContext }> {
    const session = await this.repo.getOrCreateOpen({
      htxCode: input.htxCode,
      channel: input.channel,
      externalUserId: input.externalUserId,
      linkedUserId: input.linkedUserId ?? null,
      workflowKind: input.workflowKind ?? 'intake',
    })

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

  async recordAssistantTurn(
    htxCode: string,
    sessionId: string,
    content: string,
    intent: Record<string, unknown> | null = null
  ): Promise<void> {
    await this.repo.appendMessage({
      htxCode,
      sessionId,
      role: 'assistant',
      content: content.slice(0, 2000),
      intent,
    })
  }

  listPendingSummaries(htxCode: string, limit = DEFAULT_SUMMARY_BATCH_LIMIT): Promise<UnsummarizedSessionSlice[]> {
    return this.repo.listUnsummarized(htxCode, DEFAULT_SUMMARY_MIN_DELTA, limit, DEFAULT_SUMMARY_TURNS_LIMIT)
  }

  applySummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number): Promise<boolean> {
    return this.repo.saveSummary(htxCode, sessionId, summary.trim().slice(0, 1200), summarizedTurn)
  }
}
