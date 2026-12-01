// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export interface ZaloChoice {
  value: string
  label: string
}

/** The chat state of one Zalo user (`platform.zalo_conversations`). `flow` is null while a sentence waits for the assistant. */
export interface ZaloConversation {
  zaloUserId: string
  htxCode: string
  flow: string | null
  step: number | null
  state: Record<string, unknown>
  /** The numbered options last sent: a number answer picks from here. */
  options: ZaloChoice[]
  expiresAt: Date
}

export interface ZaloConversationRepository {
  get(zaloUserId: string): Promise<ZaloConversation | null>
  save(conversation: ZaloConversation): Promise<void>
  delete(zaloUserId: string): Promise<void>
}
