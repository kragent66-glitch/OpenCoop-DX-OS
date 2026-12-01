// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The staff screen of one conversation, for notifications (nudge, handoff) to deep-link to. */
export function conversationPath(role: 'manager' | 'officer', sessionId: string): string {
  return `/${role}/conversations/${encodeURIComponent(sessionId)}`
}
