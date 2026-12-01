// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ensureAppActions, getAction, type StarterRole } from '@/application/agent/action-catalog'
import { appActionCatalog } from '@/application/agent/app-actions/default-app-actions'
import { pluginChatAction } from '@/application/telegram/chat/plugin-chat-action'
import type { Intent } from '@/application/telegram/chat/types'
import { assistantRequests, userDrafts } from '@/application/telegram/telegram-services'
import type { AssistantRequestRow } from '@/domain/telegram/ports/AssistantRequestRepository'
import type { ZaloLink } from '@/domain/zalo/ports/ZaloInboundRepository'
import { KeycloakLiveRoleReader } from '@/infrastructure/auth/dxos-web-roles.client'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository'
import { PrismaZaloConversationRepository } from '@/infrastructure/db/zalo/PrismaZaloConversationRepository'
import { TelegramPhotoStore } from '@/infrastructure/storage/telegram-photo-store'
import { roleFromRealmRoles } from '@/lib/auth/token-refresh'
import type { ZaloIntake } from './ZaloWebhookService'
import type { ZaloPhotoSink } from './ZaloMediaService'
import { ZaloIntakeEngine, type ZaloUser } from './ZaloIntakeEngine'
import { zaloCsOutbox, zaloInboundRepository } from './zalo-services'

/** The draft use case of the chat, answering on Zalo: the sender hears the outcome on the channel they wrote from. */
const zaloDrafts = () => ({ execute: (input: Parameters<ReturnType<typeof userDrafts>['execute']>[0]) => userDrafts().execute({ ...input, replyChannel: 'zalo' }) })

export function zaloIntakeEngine(): ZaloIntakeEngine {
  return new ZaloIntakeEngine({
    conversations: new PrismaZaloConversationRepository(),
    reply: (htxCode, zaloUserId, text) => zaloCsOutbox().enqueue([{ htxCode, zaloUserId, kind: 'chat', text }]),
    // Plugin actions that take drafts from users only; the built-in tea flows are Telegram-only (spec 4.6).
    actionOf: (htxCode, name) => {
      const definition = getAction(name, htxCode)
      return definition?.origins.includes('user') && definition.starters ? pluginChatAction(definition, { drafts: zaloDrafts() }) : undefined
    },
    submit: (user, text, now) => assistantRequests().submitZalo(user, text, now),
    submitFollowUp: (user, text, now, followUp) => assistantRequests().submitZaloFollowUp(user, text, now, followUp),
    photos: new TelegramPhotoStore(),
    examples: async (user) =>
      appActionCatalog
        .listFor(user.tenant.htxCode)
        .filter((d) => d.origins.includes('user') && d.starters?.includes(user.tenant.role as StarterRole))
        .flatMap((d) => d.intake?.examplesVi ?? []),
  })
}

/** The sender as they are now: role, cooperative and enabled flag from the identity provider, never from the link. */
async function resolveUser(link: Pick<ZaloLink, 'zaloUserId' | 'userId' | 'userName' | 'htxCode'>): Promise<ZaloUser | null> {
  let live
  try {
    live = await new KeycloakLiveRoleReader().read(link.userId)
  } catch {
    return null
  }
  const role = live?.enabled && live.htxCode === link.htxCode ? roleFromRealmRoles(live.roles) : undefined
  if (!role) return null
  const htxProfileId = (await new PrismaHtxProfileRepository().findByCode(link.htxCode))?.id
  if (!htxProfileId) return null
  return { zaloUserId: link.zaloUserId, userName: link.userName ?? link.userId, tenant: { userId: link.userId, role, htxCode: link.htxCode, htxProfileId } }
}

const NO_PERMISSION_VI = 'Tài khoản của bạn hiện không dùng được trợ lý này.'
const tell = (htxCode: string, zaloUserId: string, text: string) => zaloCsOutbox().enqueue([{ htxCode, zaloUserId, kind: 'chat', text }])

/** The seam of the webhook (6a): text of a linked sender goes to the chat engine. */
export function zaloIntake(): ZaloIntake {
  return {
    async onText(link, msgId, text) {
      await ensureAppActions()
      const user = await resolveUser(link)
      if (!user) return tell(link.htxCode, link.zaloUserId, NO_PERMISSION_VI)
      await zaloIntakeEngine().handleText(user, msgId, text, new Date())
    },
  }
}

/** The seam of the media route (6a): a checked image goes to the photo step of the sender's flow. */
export function zaloPhotoSink(): ZaloPhotoSink {
  return {
    async onPhoto(zaloUserId, msgId, photo) {
      const link = await zaloInboundRepository().activeLinkByZaloUser(zaloUserId)
      if (!link) return
      await ensureAppActions()
      const user = await resolveUser(link)
      if (!user) return tell(link.htxCode, link.zaloUserId, NO_PERMISSION_VI)
      await zaloIntakeEngine().handleImage(user, msgId, photo, new Date())
    },
  }
}

/** The assistant's answer for a Zalo request: the live user is read again, then the engine starts the flow. */
export async function applyZaloIntent(row: AssistantRequestRow, intent: Intent, now: Date): Promise<void> {
  const zaloUserId = row.zaloUserId ?? ''
  const link = zaloUserId ? await zaloInboundRepository().activeLinkByZaloUser(zaloUserId) : null
  if (!link || link.userId !== row.userId) return
  await ensureAppActions()
  const user = await resolveUser(link)
  if (!user) return tell(link.htxCode, zaloUserId, NO_PERMISSION_VI)
  await zaloIntakeEngine().applyIntent(user, intent, now, row.id)
}
