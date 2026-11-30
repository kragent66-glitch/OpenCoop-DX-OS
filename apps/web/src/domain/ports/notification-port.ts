// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { Notification } from '../entities/notification';

/** The cooperative a notification write belongs to (its event carries it): the code, or the id of the htx_profile; null only without a cooperative context. */
export type NotificationOwner = { htxCode: string | null } | { htxProfileId: string };

export interface NotificationPort {
  /** `operationalAlerts` false leaves out the n8n alerts that belong to no recipient and no cooperative (the rule of the gateway roles). */
  getRecentByUserId(userId: string, htxProfileId: string, limit: number, filter?: string, operationalAlerts?: boolean): Promise<Notification[]>;
  markAsRead(userId: string, id?: string): Promise<void>;
  createNotification(data: Omit<Notification, 'id' | 'created_at' | 'is_read'>, owner?: NotificationOwner): Promise<Notification>;
  broadcastDiseaseReport(householdName: string, diseaseName: string, parcelCode: string): Promise<void>;
  broadcastHarvestApproved(parcelCode: string, officerId: string): Promise<void>;
  sendDirectNotification(recipientId: string, type: string, title: string, body: string, referenceId: string | undefined, owner: NotificationOwner): Promise<void>;
  broadcastAnnouncement(title: string, body: string, senderId: string, recipientIds: string[], owner: NotificationOwner): Promise<void>;
  updatePreferences(userId: string, preferences?: Record<string, unknown>): Promise<void>;
  delete(userId: string, id: string): Promise<void>;
}
