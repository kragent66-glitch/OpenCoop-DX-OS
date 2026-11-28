// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatMode } from '@/domain/ports/chat-history-port'

export const CHAT_MODES: readonly ChatMode[] = ['market', 'technical', 'cooperative']

/** Auth Matrix §4.2: manager and officer use every mode; the accountant only the cooperative one. */
export function canUseChatMode(role: string | undefined, mode: ChatMode): boolean {
  if (role === 'manager' || role === 'officer') return true
  return role === 'accountant' && mode === 'cooperative'
}

/** The `type` query value, or market when it is missing or unknown (the old behaviour). */
export function parseChatMode(value: string | null): ChatMode {
  return CHAT_MODES.find(mode => mode === value) ?? 'market'
}
