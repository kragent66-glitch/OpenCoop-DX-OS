// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { prisma } from '../prisma.client';
import { NotificationPort, NotificationOwner } from '@/domain/ports/notification-port';
import { Notification } from '@/domain/entities/notification';
import { NotificationType, type Prisma } from '@prisma/client';
import { emitNotificationsCreated } from '@/infrastructure/db/outbox/emit-notification-created';
import { sseEmitter, SSE_EVENTS } from '@/lib/sse-emitter';

// Every write goes through one of these two: the row and its core.notification.created event share one transaction.
function createAndEmit(data: Prisma.NotificationUncheckedCreateInput, owner: NotificationOwner) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.notification.create({ data });
    await emitNotificationsCreated(tx, owner, [row]);
    return row;
  });
}

// One event per row (the recipients are separate notifications), all events in one statement.
function createManyAndEmit(data: Prisma.NotificationCreateManyInput[], owner: NotificationOwner) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.notification.createManyAndReturn({ data });
    await emitNotificationsCreated(tx, owner, rows);
  });
}

export class PrismaNotificationRepository implements NotificationPort {
  async getRecentByUserId(userId: string, htxProfileId: string, limit: number, filter?: string, operationalAlerts = true): Promise<Notification[]> {
    return await prisma.notification.findMany({
      where: {
        OR: [
          { recipient_id: userId },
          { recipient_id: null, htx_profile_id: htxProfileId }, // Broadcast trong HTX của người gọi
          // Cảnh báo vận hành từ n8n: không có người gửi, không chứa dữ liệu HTX
          ...(operationalAlerts ? [{ recipient_id: null, htx_profile_id: null, type: NotificationType.SYSTEM, sender_id: null }] : []),
        ],
        ...(filter === 'unread' ? { is_read: false } : filter ? { type: filter as any } : {}),
      },
      orderBy: { created_at: 'desc' },
      take: limit,
    });
  }

  async markAsRead(userId: string, id?: string): Promise<void> {
    if (id) {
      await prisma.notification.updateMany({
        where: { id, recipient_id: userId },
        data: { is_read: true },
      });
    } else {
      await prisma.notification.updateMany({
        where: { recipient_id: userId, is_read: false },
        data: { is_read: true },
      });
    }
  }

  async createNotification(data: Omit<Notification, 'id' | 'created_at' | 'is_read'>, owner: NotificationOwner = { htxCode: null }): Promise<Notification> {
    return await createAndEmit({
      recipient_id: data.recipient_id,
      type: data.type as any,
      title: data.title,
      body: data.body,
      deep_link_url: data.deep_link_url,
    }, owner);
  }

  private async htxProfileIdOfParcel(parcelCode: string): Promise<string | null> {
    const parcel = await prisma.parcel.findUnique({
      where: { parcel_code: parcelCode },
      select: { household: { select: { htx_profile_id: true } } },
    });
    return parcel?.household.htx_profile_id ?? null;
  }

  async broadcastDiseaseReport(householdName: string, diseaseName: string, parcelCode: string): Promise<void> {
    const htxProfileId = await this.htxProfileIdOfParcel(parcelCode);
    await createAndEmit({
      type: NotificationType.DISEASE_REPORT,
      title: 'Báo cáo sâu bệnh mới',
      body: `Nông hộ ${householdName} vừa báo cáo bệnh ${diseaseName} tại thửa đất ${parcelCode}.`,
      recipient_id: null,
      htx_profile_id: htxProfileId,
    }, htxProfileId ? { htxProfileId } : { htxCode: null });
  }

  async broadcastHarvestApproved(parcelCode: string, officerId: string): Promise<void> {
    const htxProfileId = await this.htxProfileIdOfParcel(parcelCode);
    await createAndEmit({
      type: NotificationType.HARVEST_APPROVED,
      title: 'Thu hoạch được duyệt',
      body: `Thửa đất ${parcelCode} đã được duyệt thu hoạch bởi cán bộ.`,
      recipient_id: null,
      htx_profile_id: htxProfileId,
      deep_link_url: `/officer/farm-zones?parcel=${parcelCode}`,
    }, htxProfileId ? { htxProfileId } : { htxCode: null });
    void officerId;
  }

  async sendDirectNotification(recipientId: string, type: string, title: string, body: string, referenceId: string | undefined, owner: NotificationOwner): Promise<void> {
    const notif = await createAndEmit({
      type: type as any,
      title,
      body,
      recipient_id: recipientId,
      deep_link_url: referenceId ? `/officer/disease-reports/${referenceId}` : undefined,
    }, owner);
    if (notif.recipient_id) {
      sseEmitter.emit(SSE_EVENTS.NEW_NOTIFICATION, { userId: notif.recipient_id });
    } else {
      sseEmitter.emit(SSE_EVENTS.NEW_NOTIFICATION, { broadcast: true });
    }
  }

  async broadcastAnnouncement(title: string, body: string, senderId: string, recipientIds: string[], owner: NotificationOwner): Promise<void> {
    // One row per recipient: a null recipient_id would reach every HTX.
    await createManyAndEmit(
      recipientIds.map((recipient_id) => ({
        type: NotificationType.BROADCAST,
        title,
        body,
        recipient_id,
        deep_link_url: `/manager/announcements`,
      })),
      owner,
    );
    void senderId;
  }

  /** The same text for each recipient, one row each; the recipients get a live notification event. */
  async notifyRecipients(
    recipientIds: string[],
    message: { type: string; title: string; body: string; deepLinkUrl?: string },
    owner: NotificationOwner
  ): Promise<void> {
    if (recipientIds.length === 0) return;
    await createManyAndEmit(
      recipientIds.map((recipient_id) => ({
        type: message.type as NotificationType,
        title: message.title,
        body: message.body,
        recipient_id,
        deep_link_url: message.deepLinkUrl ?? null,
      })),
      owner,
    );
    for (const userId of recipientIds) {
      sseEmitter.emit(SSE_EVENTS.NEW_NOTIFICATION, { userId });
    }
  }

  async updatePreferences(userId: string, preferences?: Record<string, unknown>): Promise<void> {
    // Notification preferences — MVP placeholder
    void userId;
    void preferences;
  }

  async delete(userId: string, id: string): Promise<void> {
    await prisma.notification.deleteMany({
      where: { id, recipient_id: userId },
    });
  }
}
