// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareSessionListItem, ChatMessage, ChatSession } from '@/domain/agent/chat-session'

/** What the screens see of a session. The customer's channel id is never sent; the label is "Khách #xxxx" from the session id. */
export function sessionView(s: ChatSession, viewerId: string) {
  return {
    id: s.id,
    channel: s.channel,
    kind: s.workflowKind,
    status: s.status,
    customer_label: `Khách #${s.id.replace(/-/g, '').slice(0, 4)}`,
    assigned_to: s.assignedTo,
    assigned_to_me: s.assignedTo !== null && s.assignedTo === viewerId,
    handed_off_at: s.handedOffAt,
    last_message_at: s.lastMessageAt,
    created_at: s.createdAt,
  }
}

export function listItemView(s: CareSessionListItem, viewerId: string) {
  return { ...sessionView(s, viewerId), last_message: s.lastMessage }
}

export function messageView(m: ChatMessage) {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    intent: typeof m.intent?.intent === 'string' ? m.intent.intent : null,
    created_at: m.createdAt,
  }
}
