// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { SessionPromptContext } from '@/domain/agent/chat-session'

export type AssistantRole = 'farmer' | 'officer' | 'manager'

export type AssistantRequestStatus = 'pending' | 'claimed' | 'done' | 'failed' | 'expired'

export interface AssistantRequestRow {
  id: string
  htxCode: string
  /** Null for a request of the Zalo channel (read `channel` first). */
  telegramUserId: string | null
  chatId: string | null
  userId: string
  role: AssistantRole
  text: string
  status: AssistantRequestStatus
  createdAt: Date
  runId: string | null
  /** The Telegram message of the sentence; null for a request made before 1.36.0 or without one. */
  messageId?: string | null
  /** A photo sent with the sentence (`intake/<htx>/<uuid>.jpg|png`); null when there was none. */
  photoKey?: string | null
  /** Absent means Telegram (a request made before the Zalo chat). A Zalo request has `zaloUserId` and empty Telegram fields. */
  channel?: 'telegram' | 'zalo'
  zaloUserId?: string | null
  /** Optional chat session id & bounded context passed to A7 (v2.5 Wave 1). */
  sessionId?: string | null
  sessionContext?: SessionPromptContext | null
}

export interface NewAssistantRequest {
  htxCode: string
  telegramUserId: string
  chatId: string
  userId: string
  role: AssistantRole
  text: string
  messageId?: string | null
  photoKey?: string | null
  sessionId?: string | null
  sessionContext?: SessionPromptContext | null
}

/** A request that timed out: the lease route answers its chat with the timeout reply and the menu. */
export interface ExpiredAssistantRequest {
  htxCode: string
  /** Null for a request of the Zalo channel. */
  chatId: string | null
  role: AssistantRole
  channel?: 'telegram' | 'zalo'
  zaloUserId?: string | null
  /** The photo the request held; the cleanup deletes it, nobody else will. */
  photoKey?: string | null
}

/** A request from a linked Zalo user: no Telegram identity. */
export interface NewZaloAssistantRequest {
  htxCode: string
  zaloUserId: string
  userId: string
  role: AssistantRole
  text: string
  sessionId?: string | null
  sessionContext?: SessionPromptContext | null
}

export interface AssistantRequestRepository {
  create(request: NewAssistantRequest): Promise<string>
  /** Absent in a repository without the Zalo channel. */
  createForZalo?(request: NewZaloAssistantRequest): Promise<string>
  /** Claims up to `limit` oldest pending requests of the cooperative; they become `claimed`. */
  claim(htxCode: string, limit: number, now: Date): Promise<AssistantRequestRow[]>
  find(id: string): Promise<AssistantRequestRow | null>
  /** Moves a claimed request of this cooperative to `done` or `failed`, blanks its text; false when it was not claimed. */
  finish(id: string, htxCode: string, status: 'done' | 'failed', runId: string | null): Promise<boolean>
  /** Pending or claimed requests created before the cutoff become `expired`, and their text is blanked. */
  expireOlderThan(cutoff: Date, channel?: 'telegram' | 'zalo'): Promise<ExpiredAssistantRequest[]>
}
