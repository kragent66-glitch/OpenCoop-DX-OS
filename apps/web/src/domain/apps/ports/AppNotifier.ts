// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The part of the resolved app caller a notification needs; AppCallerContext satisfies it (the cooperative is the context's). */
export interface AppNotifyContext {
  appId: string
  htxCode: string
  htxProfileId: string
  manifest: Record<string, unknown>
}

export const APP_NOTIFY_ROLES = ['farmer', 'officer', 'accountant', 'manager'] as const
export type AppNotifyRole = (typeof APP_NOTIFY_ROLES)[number]
export type AppNotifyChannel = 'in_app' | 'telegram' | 'zalo'

export interface AppNotification {
  audience: { roles: AppNotifyRole[] } | { users: string[] }
  title: string
  body: string
  link?: string
  channels: AppNotifyChannel[]
}

export type AppNotifyResult =
  | { limited: true }
  | { limited: false; queued: { in_app: number; telegram: number; zalo?: number } }

/** Own rate-limit key and size, for a caller that must not share the plugin budget (the core's workflow ops). */
export interface AppNotifyBudget {
  scope: string
  perHour: number
}

/** Notifies members of the context's cooperative only; at most 30 calls an hour for one app and one cooperative, unless a budget says otherwise. */
export interface AppNotifier {
  send(ctx: AppNotifyContext, notification: AppNotification, budget?: AppNotifyBudget): Promise<AppNotifyResult>
}
