// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import type { NotificationListItem } from '@/domain/entities/notification';

export interface NotificationDTO {
  id: string;
  title: string;
  detail: string;
  tone: 'green' | 'amber' | 'blue' | 'neutral';
  created_at: string;
  read: boolean;
  link_url?: string | null;
}

export class GetNotificationsUseCase {
  constructor(private readonly notificationPort: {
    getRecentByUserId(userId: string, htxProfileId: string, limit: number, filter?: string, operationalAlerts?: boolean): Promise<NotificationListItem[]>;
  }) {}

  private getTone(type: string): 'green' | 'amber' | 'blue' | 'neutral' {
    switch (type) {
      case 'HARVEST_APPROVED':
      case 'JOURNAL_APPROVED':
        return 'green';
      case 'DISEASE_REPORT':
      case 'JOURNAL_SUBMITTED':
      case 'MARKET_ALERT':
        return 'amber';
      case 'ANNOUNCEMENT':
      case 'SYSTEM':
      case 'BROADCAST':
        return 'blue';
      default:
        return 'neutral';
    }
  }

  async execute(userId: string, htxProfileId: string, limit: number, filter?: string, operationalAlerts?: boolean): Promise<{ notifications: NotificationDTO[], unreadCount: number }> {
    const rawNotifications = await this.notificationPort.getRecentByUserId(userId, htxProfileId, limit, filter, operationalAlerts);
    const notifications = rawNotifications.map((n) => ({
      id: n.id,
      title: n.title,
      detail: n.body,
      tone: this.getTone(n.type),
      created_at: n.created_at.toISOString(),
      read: n.is_read,
      link_url: n.deep_link_url,
    }));
    
    // For contract compliance, mock unreadCount based on the first few notifications
    const unreadCount = notifications.filter(n => !n.read).length;
    
    return { notifications, unreadCount };
  }
}
