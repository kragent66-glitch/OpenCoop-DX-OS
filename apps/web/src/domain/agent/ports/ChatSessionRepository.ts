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

export interface UpdateSessionFlowInput {
  htxCode: string
  sessionId: string
  activeFlow: string | null
  activeStep: string | null
  collectedSlots: Record<string, unknown>
}

export interface ChatSessionRepository {
  getOrCreateOpen(input: OpenChatSessionInput): Promise<ChatSession>
  appendMessage(input: AppendChatMessageInput): Promise<ChatMessage>
  recentMessages(htxCode: string, sessionId: string, limit: number): Promise<ChatMessage[]>
  updateFlowState(input: UpdateSessionFlowInput): Promise<void>
  closeOpenSession(htxCode: string, channel: ChatSessionChannel, externalUserId: string, workflowKind?: ChatWorkflowKind): Promise<void>
  listUnsummarized(htxCode: string, minDelta: number, limit: number, maxTurns: number): Promise<UnsummarizedSessionSlice[]>
  saveSummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number): Promise<boolean>
}
