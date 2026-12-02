// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export type ChatSessionChannel = 'telegram' | 'zalo' | 'web'
export type ChatWorkflowKind = 'intake' | 'sales' | 'cs' | 'general'
export type ChatSessionStatus = 'open' | 'handed_off' | 'closed'
export type ChatMessageRole = 'user' | 'assistant' | 'staff'

/** The four-part summary of a customer conversation (each at most 300 characters). */
export interface SummaryParts {
  chu_de: string
  yeu_cau: string
  trang_thai: string
  viec_can_lam: string
}

/** A handed-off chat that may need a staff task (spec 5.3). `reason` is null for a hand-off made before the reason was recorded. */
export interface CareTaskCandidate {
  sessionId: string
  reason: HandoffReason | null
  channel: ChatSessionChannel
  assignedTo: string | null
  handedOffAt: Date
  staffReplied: boolean
  /** The summary's main topic, at most 80 characters; never customer message text. */
  topicVi: string
}

/** Why a care chat went to a person (`chat_sessions.handoff_reason`). */
export const HANDOFF_REASONS = ['complaint', 'health', 'needs_human', 'timeout', 'guard_refused', 'send_failed', 'staff_takeover'] as const
export type HandoffReason = (typeof HANDOFF_REASONS)[number]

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
  /** Customer care: the staff member who took the session over (null while the AI answers, or after an automatic handoff). */
  assignedTo: string | null
  handedOffAt: Date | null
  /** Why the session is with a person; null while the AI answers. */
  handoffReason: HandoffReason | null
  /** The four-part summary of a customer session, written by the summarizer. */
  summaryParts: Record<string, unknown> | null
  lastCustomerAt: Date | null
  idleNotifiedAt: Date | null
}

/** The workflow kinds that are customer conversations (the UI lists these; only these emit customer events). */
export const CARE_WORKFLOW_KINDS = ['sales', 'cs'] as const
export type CareWorkflowKind = (typeof CARE_WORKFLOW_KINDS)[number]

/** A customer waits this long without any answer before `chat.session.idle` fires (once per waiting episode). */
export const CARE_IDLE_WAIT_MS = 4 * 60 * 60 * 1000

export interface CareSessionListItem extends ChatSession {
  lastMessage: { role: ChatMessageRole; content: string } | null
}

export interface CareSessionDetail {
  session: ChatSession
  messages: ChatMessage[]
}

export interface CareSessionFilter {
  workflowKind?: CareWorkflowKind
  status?: ChatSessionStatus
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
