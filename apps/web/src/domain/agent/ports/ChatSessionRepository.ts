// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type {
  CareTaskCandidate,
  ChatMessage,
  ChatMessageRole,
  ChatSession,
  ChatSessionChannel,
  ChatWorkflowKind,
  UnsummarizedSessionSlice,
  CareSessionDetail,
  CareSessionFilter,
  CareSessionListItem,
  ChatSessionStatus,
  HandoffReason,
  SummaryParts,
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
  /** The write is refused (ConflictError) unless the session has this status: staff replies need `handed_off`, the AI's need `open`. */
  requireStatus?: ChatSessionStatus
}

export interface ChatSessionRepository {
  /** For sales/cs the live session (open or handed_off) of the customer in this cooperative is returned and marked as entered; a handed-off customer never gets a second open session. */
  getOrCreateOpen(input: OpenChatSessionInput): Promise<ChatSession>
  /** The sales/cs session (open or handed_off, any cooperative) the customer entered or wrote to last; null when there is none. */
  findLiveCareSession(channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession | null>
  /** The customer's newest care session of any status (by entry, then last message), or null. */
  findLastCareSession(channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession | null>
  /** Sets `entered_at` of a live care session of this cooperative to now: the customer's next message is routed to it. */
  markEntered(htxCode: string, sessionId: string): Promise<void>
  /** Closes this cooperative's handed_off care sessions whose last message is at or before the cutoff. Returns how many. */
  closeStaleHandedOff(htxCode: string, cutoff: Date): Promise<number>
  /** Handed-off sales/cs chats of this cooperative that have no unfinished task and no open `staff.task.create` proposal; complaints first, then oldest hand-off, at most `limit`. */
  careTaskCandidates(htxCode: string, limit: number): Promise<CareTaskCandidate[]>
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
  /** Stores the summary (and the four parts of a customer session, when given) only when `summarizedTurn` is newer than the stored one and not beyond `turn_count`; false otherwise. */
  saveSummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number, parts?: SummaryParts): Promise<boolean>

  /** Customer care: sales/cs sessions of this cooperative for the conversations screen, newest first. */
  listCareSessions(htxCode: string, filter: CareSessionFilter, page: { limit: number; offset: number }): Promise<{ items: CareSessionListItem[]; total: number }>
  /** One sales/cs session with its latest 200 messages; null when it is not this cooperative's. */
  getCareSession(htxCode: string, sessionId: string): Promise<CareSessionDetail | null>
  /**
   * A person takes the session over (`assignedTo` = their id), or the system hands it off (null). Allowed from `open`, and from an
   * unassigned `handed_off` by a person. Stores `reason` (a person taking over an already handed-off session keeps the old one). Emits `chat.session.handed_off` in the same transaction. Null when the transition is refused.
   */
  handOff(htxCode: string, sessionId: string, assignedTo: string | null, reason: HandoffReason): Promise<ChatSession | null>
  /** `handed_off` -> `open` (no assignee, no reason); refused while another open session of the same customer exists. Null when refused. */
  release(htxCode: string, sessionId: string): Promise<ChatSession | null>
  /** `open`/`handed_off` -> `closed`. Null when refused. */
  closeCareSession(htxCode: string, sessionId: string): Promise<ChatSession | null>
  /** The customer asked to hear nothing more: flags every care session of this customer and closes the live one. Returns how many sessions were flagged. */
  optOutCustomer(htxCode: string, channel: ChatSessionChannel, externalUserId: string): Promise<number>
  /**
   * The idle scan: sessions `open`/`handed_off` whose last customer message is at or before `idleBefore`, with no assistant or staff
   * message since, and not yet notified in this waiting episode. Marks them and emits `chat.session.idle`. Returns how many.
   */
  notifyIdleSessions(htxCode: string, idleBefore: Date): Promise<number>
}
