// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type {
  ChatMessage,
  ChatMessageRole,
  ChatSession,
  ChatSessionChannel,
  ChatWorkflowKind,
  UnsummarizedSessionSlice,
} from '@/domain/agent/chat-session'

export interface OpenChatSessionInput {
  htxCode: string
  channel: ChatSessionChannel
  externalUserId: string
  linkedUserId?: string | null
  workflowKind?: ChatWorkflowKind
}

export interface AppendChatMessageInput {
  htxCode: string
  sessionId: string
  role: ChatMessageRole
  content: string
  intent?: Record<string, unknown> | null
  activeFlow?: string | null
  activeStep?: string | null
  collectedSlots?: Record<string, unknown>
}

export interface ChatSessionRepository {
  getOrCreateOpen(input: OpenChatSessionInput): Promise<ChatSession>
  appendMessage(input: AppendChatMessageInput): Promise<ChatMessage>
  recentMessages(htxCode: string, sessionId: string, limit: number): Promise<ChatMessage[]>
  /** A flow ended (sent, cancelled, expired): the open session keeps its summary but no flow, step or slots. */
  clearFlowState(htxCode: string, channel: ChatSessionChannel, externalUserId: string, workflowKind?: ChatWorkflowKind): Promise<void>
  /** The user unlinked: their raw messages are deleted and their sessions closed with no flow state; summaries stay. Returns the messages deleted. */
  eraseForUser(channel: ChatSessionChannel, who: { externalUserId?: string; userId?: string }): Promise<number>
  /** Retention: deletes this cooperative's raw messages created before the cutoff. Returns how many. */
  deleteMessagesOlderThan(htxCode: string, cutoff: Date): Promise<number>
  /** Closes one session if it is still open and idle since before `idleBefore`; false when a concurrent message already moved on. */
  closeIdleSession(htxCode: string, sessionId: string, idleBefore: Date): Promise<boolean>
  listUnsummarized(htxCode: string, minDelta: number, limit: number, maxTurns: number): Promise<UnsummarizedSessionSlice[]>
  /** Stores the summary only when `summarizedTurn` is newer than the stored one and not beyond `turn_count`; false otherwise. */
  saveSummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number): Promise<boolean>
}
