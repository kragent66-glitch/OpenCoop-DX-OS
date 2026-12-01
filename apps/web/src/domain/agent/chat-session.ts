// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export type ChatSessionChannel = 'telegram' | 'zalo' | 'web'
export type ChatWorkflowKind = 'intake' | 'sales' | 'cs' | 'general'
export type ChatSessionStatus = 'open' | 'handed_off' | 'closed'
export type ChatMessageRole = 'user' | 'assistant' | 'staff'

export interface ChatSession {
  id: string
  htxCode: string
  channel: ChatSessionChannel
  externalUserId: string
  linkedUserId: string | null
  workflowKind: ChatWorkflowKind
  status: ChatSessionStatus
  activeFlow: string | null
  activeStep: string | null
  collectedSlots: Record<string, unknown>
  summary: string
  summarizedTurn: number
  turnCount: number
  lastMessageAt: Date
  createdAt: Date
  updatedAt: Date
}

export interface ChatMessage {
  id: number
  sessionId: string
  htxCode: string
  turnIndex: number
  role: ChatMessageRole
  content: string
  intent: Record<string, unknown> | null
  createdAt: Date
}

export interface SessionPromptContext {
  summary: string
  recent_turns: { role: ChatMessageRole; text: string }[]
  active_flow: string | null
  active_step: string | null
  collected_slots: Record<string, unknown>
}

export interface UnsummarizedSessionSlice {
  sessionId: string
  htxCode: string
  workflowKind: ChatWorkflowKind
  previousSummary: string
  fromTurn: number
  toTurn: number
  turns: { turnIndex: number; role: ChatMessageRole; content: string }[]
}
