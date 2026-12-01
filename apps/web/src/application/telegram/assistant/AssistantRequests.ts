// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { SessionPromptContext } from '@/domain/agent/chat-session'
import type {
  AssistantRequestRepository,
  AssistantRequestRow,
  AssistantRole,
  ExpiredAssistantRequest,
} from '@/domain/telegram/ports/AssistantRequestRepository'
import type { ActionDefinition, StarterRole } from '@/application/agent/action-catalog'
import { logger } from '@/lib/logger'
import type { AssistantSubmitter, FollowUpFlowContext } from '../chat/ChatEngine'
import type { ChatAction, ChatPack, ChatTool, ChatUser } from '../chat/types'

export const ASSISTANT_TEXT_MAX = 1000
/** An agent heartbeat this recent means the cooperative's agent can take requests (contract C9). */
export const AGENT_ONLINE_MS = 10 * 60 * 1000
/** A request not answered within this time expires and the chat gets the timeout reply (contract C7). */
export const ASSISTANT_TIMEOUT_MS = 60 * 1000

export interface HeartbeatReader {
  heartbeatLastSeen(service: string): Promise<Date | null>
}

/** Requests from the chat to agent A7: created only while the cooperative's agent is online. */
export class AssistantRequests implements AssistantSubmitter {
  constructor(
    private readonly requests: AssistantRequestRepository,
    private readonly heartbeats: HeartbeatReader,
    /** Deletes the photo of a request that expired: no flow will ever hold it. */
    private readonly photos?: { delete(key: string): Promise<void> },
    /** Told which Zalo requests expired: their chats get the timeout reply, and their waiting state is dropped. */
    private readonly onZaloExpired?: (rows: { htxCode: string; zaloUserId: string }[]) => Promise<void>,
    private readonly sessions?: Pick<ChatSessionService, 'recordUserTurnAndBuildContext'>
  ) {}

  private async captureSession(
    channel: 'telegram' | 'zalo',
    htxCode: string,
    externalUserId: string,
    linkedUserId: string,
    text: string,
    followUp?: FollowUpFlowContext
  ): Promise<{ sessionId?: string; sessionContext?: SessionPromptContext }> {
    if (this.sessions) {
      try {
        const res = await this.sessions.recordUserTurnAndBuildContext({
          htxCode,
          channel,
          externalUserId,
          linkedUserId,
          workflowKind: 'intake',
          text,
          // A fresh sentence starts with no flow: the slots of an earlier request must never reach it.
          activeFlow: followUp?.activeFlow ?? null,
          activeStep: followUp?.activeStep ?? null,
          collectedSlots: followUp?.collectedSlots ?? {},
        })
        return { sessionId: res.sessionId, sessionContext: res.context }
      } catch (err) {
        logger.error('AssistantRequests: could not record chat session turn', { err })
      }
    }
    if (followUp) {
      return {
        sessionContext: {
          summary: '',
          recent_turns: [],
          active_flow: followUp.activeFlow,
          active_step: followUp.activeStep,
          collected_slots: followUp.collectedSlots,
        },
      }
    }
    return {}
  }

  /** A sentence from a linked Zalo user (spec 4.6): the same request table, channel `zalo`; the request id, or null when the agent is offline. */
  async submitZalo(user: { zaloUserId: string; tenant: { htxCode: string; userId: string; role: string } }, text: string, now: Date): Promise<string | null> {
    if (text.length > ASSISTANT_TEXT_MAX) return null
    if (!(await this.agentOnline(user.tenant.htxCode, now))) return null
    if (!this.requests.createForZalo) return null
    const session = await this.captureSession('zalo', user.tenant.htxCode, user.zaloUserId, user.tenant.userId, text)
    return this.requests.createForZalo({
      htxCode: user.tenant.htxCode,
      zaloUserId: user.zaloUserId,
      userId: user.tenant.userId,
      role: user.tenant.role as AssistantRole,
      text,
      ...session,
    })
  }

  async submitZaloFollowUp(
    user: { zaloUserId: string; tenant: { htxCode: string; userId: string; role: string } },
    text: string,
    now: Date,
    followUp: FollowUpFlowContext
  ): Promise<string | null> {
    if (text.length > ASSISTANT_TEXT_MAX) return null
    if (!(await this.agentOnline(user.tenant.htxCode, now))) return null
    if (!this.requests.createForZalo) return null
    const session = await this.captureSession('zalo', user.tenant.htxCode, user.zaloUserId, user.tenant.userId, text, followUp)
    return this.requests.createForZalo({
      htxCode: user.tenant.htxCode,
      zaloUserId: user.zaloUserId,
      userId: user.tenant.userId,
      role: user.tenant.role as AssistantRole,
      text,
      ...session,
    })
  }

  async submit(user: ChatUser, text: string, now: Date, messageId?: number, photoKey?: string): Promise<boolean> {
    if (text.length > ASSISTANT_TEXT_MAX) return false
    if (!(await this.agentOnline(user.tenant.htxCode, now))) return false
    const session = await this.captureSession('telegram', user.tenant.htxCode, user.telegramUserId, user.tenant.userId, text)
    await this.requests.create({
      htxCode: user.tenant.htxCode,
      telegramUserId: user.telegramUserId,
      chatId: String(user.chatId),
      userId: user.tenant.userId,
      role: user.tenant.role,
      text,
      messageId: messageId === undefined ? null : String(messageId),
      ...(photoKey && { photoKey }),
      ...session,
    })
    return true
  }

  async submitFollowUp(
    user: ChatUser,
    text: string,
    now: Date,
    followUp: FollowUpFlowContext,
    messageId?: number
  ): Promise<string | null> {
    if (text.length > ASSISTANT_TEXT_MAX) return null
    if (!(await this.agentOnline(user.tenant.htxCode, now))) return null
    const session = await this.captureSession('telegram', user.tenant.htxCode, user.telegramUserId, user.tenant.userId, text, followUp)
    return this.requests.create({
      htxCode: user.tenant.htxCode,
      telegramUserId: user.telegramUserId,
      chatId: String(user.chatId),
      userId: user.tenant.userId,
      role: user.tenant.role,
      text,
      messageId: messageId === undefined ? null : String(messageId),
      ...session,
    })
  }

  async agentOnline(htxCode: string, now: Date): Promise<boolean> {
    const seen = await this.heartbeats.heartbeatLastSeen(`agent:${htxCode}`)
    return seen !== null && now.getTime() - seen.getTime() <= AGENT_ONLINE_MS
  }

  claim(htxCode: string, limit: number, now: Date): Promise<AssistantRequestRow[]> {
    return this.requests.claim(htxCode, limit, now)
  }

  /** `channel` limits the expiry to one channel: the Zalo relay's route must never expire a Telegram request it cannot answer. */
  async expire(now: Date, channel?: 'telegram' | 'zalo'): Promise<ExpiredAssistantRequest[]> {
    const cutoff = new Date(now.getTime() - ASSISTANT_TIMEOUT_MS)
    const all = await (channel ? this.requests.expireOlderThan(cutoff, channel) : this.requests.expireOlderThan(cutoff))
    const zalo = all.filter((row) => row.channel === 'zalo' && row.zaloUserId)
    if (zalo.length) await this.onZaloExpired?.(zalo.map((row) => ({ htxCode: row.htxCode, zaloUserId: row.zaloUserId as string }))).catch((err) => logger.error('Zalo: could not answer expired requests', { err }))
    const expired = all.filter((row) => row.channel !== 'zalo')
    for (const row of expired) {
      if (!row.photoKey) continue
      await this.photos?.delete(row.photoKey).catch((err) => logger.error('Telegram: could not delete the photo of an expired request', { err }))
    }
    return expired
  }
}

/** Today's date in Vietnam as YYYY-MM-DD, the day the assistant resolves relative dates against. */
export function vietnamDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

const INTAKE_EXAMPLES_MAX = 5
const INTAKE_TEXT_MAX = 120
const capped = (text: string): string => text.slice(0, INTAKE_TEXT_MAX)

/**
 * One plugin action as A7 sees it: typed hints for its fields, and the plugin's own text under `trust: 'plugin'` so the
 * prompt can treat it as data. The text is capped here again, whatever the manifest check allowed.
 */
function pluginEntry(definition: ActionDefinition) {
  const fields = definition.payloadFields ?? {}
  return {
    name: definition.kind,
    title_vi: definition.titleVi,
    args: Object.entries(fields).map(([name, field]) => {
      const description = definition.intake?.fields[name]?.descriptionVi
      return {
        name,
        type: field.enum ? 'enum' : field.type,
        ...(field.enum && { enum: field.enum }),
        ...(description && { description_vi: capped(description) }),
        required: field.required,
      }
    }),
    intake: { trust: 'plugin' as const, examples_vi: (definition.intake?.examplesVi ?? []).slice(0, INTAKE_EXAMPLES_MAX).map(capped) },
  }
}

/** The body of the claim route (contract C7): every request with the full tool and action lists, and the plugin actions its sender may start. */
export function claimPayload(
  rows: AssistantRequestRow[],
  tools: readonly ChatTool[],
  actions: readonly ChatAction[],
  today: string,
  cooperative: { name: string; packs: string[] },
  /** The plugin actions enabled for this cooperative; each request gets those that accept user drafts from its sender's role. */
  plugins: readonly ActionDefinition[] = []
) {
  // Tea work is offered only to a cooperative with the pack, so the assistant cannot pick what the cooperative does not have.
  const listed = <T extends { pack?: ChatPack }>(entries: readonly T[]) => entries.filter((entry) => !entry.pack || cooperative.packs.includes(entry.pack))
  const toolList = listed(tools).map((tool) => ({ name: tool.name, title_vi: tool.titleVi, args: tool.args }))
  const actionList = listed(actions).map((action) => ({ name: action.name, title_vi: action.titleVi, args: action.args }))
  const isZalo = (row: AssistantRequestRow) => row.channel === 'zalo'
  const startable = (role: string) =>
    plugins.filter((p) => p.origins.includes('user') && p.starters?.includes(role as StarterRole)).map(pluginEntry)
  return {
    requests: rows.map((row) => ({
      id: row.id,
      text: row.text,
      role: row.role,
      today,
      htx_name: cooperative.name,
      packs: cooperative.packs,
      ...(row.sessionId && { session_id: row.sessionId }),
      ...(row.sessionContext && { session: row.sessionContext }),
      // On Zalo the assistant picks from the plugin actions only: the tea tools and actions are Telegram-only.
      tools: isZalo(row) ? [] : toolList,
      actions: [...(isZalo(row) ? [] : actionList), ...startable(row.role)] as (
        | (typeof actionList)[number]
        | ReturnType<typeof pluginEntry>
      )[],
    })),
  }
}
