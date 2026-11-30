// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Notification } from '@/domain/entities/notification'
import type { NotificationPort } from '@/domain/ports/notification-port'
import { CoreGatewayClient, parseCoreTimestamp } from './core-gateway.client'

const NOTIFICATION_FIELDS = 'id type title body recipient_id household_id sender_id is_read deep_link_url tts_text created_at'

interface NotificationRow extends Omit<Notification, 'created_at'> {
  created_at: string
}

export class GatewayNotificationReader implements Pick<NotificationPort, 'getRecentByUserId'> {
  constructor(private readonly client: CoreGatewayClient) {}

  // Hasura keeps the user's own rows and the broadcasts of the cooperative in the token, so the user and the HTX only satisfy the port.
  async getRecentByUserId(_userId: string, _htxProfileId: string, limit: number, filter?: string): Promise<Notification[]> {
    const where = filter === 'unread' ? { is_read: { _eq: false } } : filter ? { type: { _eq: filter } } : {}
    const data = await this.client.graphql<{ notifications: NotificationRow[] }>(
      `query ($where: notifications_bool_exp!, $limit: Int!) { notifications(where: $where, order_by: { created_at: desc }, limit: $limit) { ${NOTIFICATION_FIELDS} } }`,
      { where, limit }
    )
    return data.notifications.map((row) => ({ ...row, created_at: parseCoreTimestamp(row.created_at) }))
  }

  /** Rows addressed to the user that are unread: a broadcast is not counted, as before. */
  async countUnread(userId: string): Promise<number> {
    const data = await this.client.graphql<{ notifications_aggregate: { aggregate: { count: number } } }>(
      `query ($where: notifications_bool_exp!) { notifications_aggregate(where: $where) { aggregate { count } } }`,
      { where: { recipient_id: { _eq: userId }, is_read: { _eq: false } } }
    )
    return data.notifications_aggregate.aggregate.count
  }
}
