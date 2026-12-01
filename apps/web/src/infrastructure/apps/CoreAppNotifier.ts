// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { APP_NOTIFY_ROLES } from '@/domain/apps/ports/AppNotifier'
import type { AppNotification, AppNotifier, AppNotifyBudget, AppNotifyContext, AppNotifyResult } from '@/domain/apps/ports/AppNotifier'
import type { TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { logger } from '@/lib/logger'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaNotificationRepository } from '@/infrastructure/db/notification/prisma-notification-repository'
import { PrismaZaloInboundRepository } from '@/infrastructure/db/zalo/PrismaZaloInboundRepository'
import { ZaloCsOutbox } from '@/application/zalo/ZaloCsOutbox'
import { PrismaZaloCsOutboxRepository } from '@/infrastructure/db/zalo/PrismaZaloCsOutboxRepository'
import { PrismaTelegramRepository } from '@/infrastructure/db/telegram/PrismaTelegramRepository'

export const APP_NOTIFICATIONS_PER_HOUR = 30

function defaultZaloQueue(): ZaloQueue {
  const links = new PrismaZaloInboundRepository()
  const outbox = new ZaloCsOutbox({ repo: new PrismaZaloCsOutboxRepository(), linkOf: async () => null, inApp: async () => undefined })
  return { activeLinksByUsers: (ids) => links.activeLinksByUsers(ids), enqueue: (rows) => outbox.enqueue(rows) }
}

type InAppSender = Pick<PrismaNotificationRepository, 'notifyRecipients'>
type TelegramQueue = Pick<TelegramRepository, 'userLinkRecipients' | 'activeUserLinkByUser' | 'enqueue'>
type ZaloQueue = {
  activeLinksByUsers: PrismaZaloInboundRepository['activeLinksByUsers']
  enqueue: ZaloCsOutbox['enqueue']
}

/**
 * Recipients are the members of the context's cooperative (HtxMembership.keycloak_user_id, which is also
 * Notification.recipient_id and telegram_links.user_id). A user id of the request that is not a member is dropped.
 */
export class CoreAppNotifier implements AppNotifier {
  constructor(
    private readonly inApp: InAppSender = new PrismaNotificationRepository(),
    private readonly telegram: TelegramQueue = new PrismaTelegramRepository(),
    private readonly zalo: ZaloQueue = defaultZaloQueue(),
  ) {}

  async send(ctx: AppNotifyContext, n: AppNotification, budget?: AppNotifyBudget): Promise<AppNotifyResult> {
    const members = await prisma.htxMembership.findMany({
      where: {
        htx_profile_id: ctx.htxProfileId,
        ...('roles' in n.audience ? { roles: { hasSome: n.audience.roles } } : { keycloak_user_id: { in: n.audience.users } }),
      },
      select: { keycloak_user_id: true },
    })
    const memberIds = Array.from(new Set(members.map((m) => m.keycloak_user_id)))

    // Nobody to notify: no slot is taken.
    if (memberIds.length === 0) return { limited: false, queued: { in_app: 0, telegram: 0, ...(n.channels.includes('zalo') && { zalo: 0 }) } }
    if (!(await this.reserve(budget?.scope ?? ctx.appId, ctx.htxCode, n.title, n.channels, budget?.perHour ?? APP_NOTIFICATIONS_PER_HOUR))) return { limited: true }

    let inApp = 0
    if (n.channels.includes('in_app')) {
      // type SYSTEM: the NotificationType enum has no app value, and a migration is outside this task.
      await this.inApp.notifyRecipients(memberIds, { type: 'SYSTEM', title: n.title, body: n.body, deepLinkUrl: n.link }, { htxCode: ctx.htxCode })
      inApp = memberIds.length
    }

    let telegram = 0
    if (n.channels.includes('telegram')) {
      // The in-app rows exist now: a Telegram failure must not become a 500, since a retry would duplicate them.
      try {
        const links = await this.linksOf(ctx.htxCode, n, memberIds)
        const appName = typeof ctx.manifest.name === 'string' ? ctx.manifest.name : ctx.appId
        await this.telegram.enqueue(
          links.map((l) => ({ htxCode: ctx.htxCode, chatId: l.chatId, op: 'send' as const, text: `[${appName}] ${n.title}\n${n.body}`, purpose: 'report' as const })),
        )
        telegram = links.length
      } catch (error) {
        logger.error('App notification: Telegram queue failed', { appId: ctx.appId, htxCode: ctx.htxCode, error })
      }
    }
    if (!n.channels.includes('zalo')) return { limited: false, queued: { in_app: inApp, telegram } }
    // Only members with an active Zalo link of this cooperative; while nobody can link, this queues nothing.
    let zalo = 0
    try {
      const links = (await this.zalo.activeLinksByUsers(memberIds)).filter((l) => l.htxCode === ctx.htxCode)
      const appName = typeof ctx.manifest.name === 'string' ? ctx.manifest.name : ctx.appId
      if (links.length) await this.zalo.enqueue(links.map((l) => ({ htxCode: ctx.htxCode, zaloUserId: l.zaloUserId, kind: 'plugin_notify' as const, text: `[${appName}] ${n.title}\n${n.body}` })))
      zalo = links.length
    } catch (error) {
      logger.error('App notification: Zalo queue failed', { appId: ctx.appId, htxCode: ctx.htxCode, error })
    }
    return { limited: false, queued: { in_app: inApp, telegram, zalo } }
  }

  /** Active Telegram user links of the members: for a role audience, by user for a user audience; only this cooperative's. */
  private async linksOf(htxCode: string, n: AppNotification, memberIds: string[]) {
    if ('roles' in n.audience) {
      // A link has one role while a member can have several: ask for every role and keep the members of the audience.
      const mine = new Set(memberIds)
      return (await this.telegram.userLinkRecipients(htxCode, APP_NOTIFY_ROLES)).filter((l) => l.userId !== null && mine.has(l.userId))
    }
    const links = await Promise.all(memberIds.map((id) => this.telegram.activeUserLinkByUser(id)))
    return links.filter((l): l is NonNullable<typeof l> => l !== null && l.htxCode === htxCode)
  }

  /**
   * Counts the last 60 minutes of this (app, cooperative) and inserts the row in one transaction under an advisory
   * lock keyed by both, so concurrent calls cannot both pass the limit. False when the limit is reached.
   */
  async reserve(appId: string, htxCode: string, title: string, channels: string[], perHour = APP_NOTIFICATIONS_PER_HOUR): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`app-notify:${appId}:${htxCode}`}, 0))`
      const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM platform.app_notifications
        WHERE app_id = ${appId} AND htx_code = ${htxCode} AND created_at > now() - interval '60 minutes'`
      if (n >= perHour) return false
      await tx.$executeRaw`
        INSERT INTO platform.app_notifications (app_id, htx_code, title, channels)
        VALUES (${appId}, ${htxCode}, ${title}, ${channels}::text[])`
      return true
    })
  }
}
