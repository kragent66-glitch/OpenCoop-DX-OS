// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

/** What the bell shows of a row; the gateway reader selects only these. */
export type NotificationListItem = Pick<Notification, 'id' | 'title' | 'body' | 'type' | 'is_read' | 'deep_link_url' | 'created_at'>

export interface Notification {
  id: string
  title: string
  body: string
  type: string
  is_read: boolean
  recipient_id: string | null
  household_id: string | null
  sender_id: string | null
  deep_link_url: string | null
  tts_text: string | null
  created_at: Date
}
