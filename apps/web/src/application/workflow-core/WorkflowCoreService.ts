// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AppNotification, AppNotifier, AppNotifyBudget, AppNotifyContext } from '@/domain/apps/ports/AppNotifier'
import type { TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { ForbiddenError } from '@/domain/errors'
import { logger } from '@/lib/logger'
import { EVENT_OPS, FEEDBACK_ASKED_OP, type WorkflowCoreOp, type WorkflowCoreStore, type WorkflowRunKey } from '@/domain/workflow-core/ops'
import { isPlainText } from '@/application/care/guard'
import { conversationPath } from '@/application/care/conversation-link'
import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'

export type WorkflowCoreResult = { htxCode: string; status: 'done' | 'duplicate' | 'skipped' | 'failed' | 'limited'; reason?: string }
/** `eventId` is the `id` of the outbox envelope; event ops (nudge, handoff, feedback) refuse to run without a real one. */
export type WorkflowCoreInput = { eventId?: number | null; subject?: string | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The key day of an event op: the key is (op, event id), whatever day it arrives. */
const EVENT_DAY = '2000-01-01'
const DAY_MS = 24 * 60 * 60 * 1000
const FEEDBACK_WINDOW_MS = 30 * DAY_MS
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000
const CHANNELS: AppNotification['channels'] = ['in_app', 'telegram']
const BODY_MAX = 500
/** What a manager reads for each intent A13 records. */
const INTENT_LABELS: Record<string, string> = {
  product: 'hỏi sản phẩm', price: 'hỏi giá', stock: 'hỏi còn hàng', order: 'muốn đặt', trace: 'hỏi nguồn gốc', certificate: 'hỏi chứng nhận', complaint: 'khiếu nại', other: 'khác',
}
/** The core's care ops have a budget of their own, so a burst of handoffs cannot be starved by (or starve) a plugin's 30 an hour. */
export const CARE_NOTIFY_BUDGET: AppNotifyBudget = { scope: 'workflow-core', perHour: 120 }
/** Fixed and polite: the AI does not write this one, so it can never promise, price or advise. */
export const FEEDBACK_TEXT =
  'Cảm ơn bạn đã mua hàng. Đơn của bạn đã được giao, bạn thấy sản phẩm thế nào? Bạn cứ trả lời ngay tại đây, chúng tôi rất muốn nghe ý kiến của bạn.'

type Deps = {
  store: WorkflowCoreStore
  notifier: AppNotifier
  sessions: Pick<ChatSessionService, 'recordAssistantTurn' | 'markEntered'>
  telegram: Pick<TelegramRepository, 'enqueue'>
  now?: () => Date
}
type Ctx = AppNotifyContext & { appId: string }
type Outcome = { skip: string } | { notify: AppNotification[] } | { done: true }

/** The five fixed operations n8n workflows call. Each is idempotent by (op, cooperative, subject, Vietnam day). */
export class WorkflowCoreService {
  constructor(private readonly deps: Deps) {}

  async run(op: WorkflowCoreOp, ctx: Ctx, input: WorkflowCoreInput): Promise<WorkflowCoreResult> {
    const now = (this.deps.now ?? (() => new Date()))()
    const day = vietnamDay(now)
    // An event op acts on what the outbox says happened, never on the body: the n8n webhook has no secret, so the body may be forged.
    const event = EVENT_OPS.includes(op) ? await this.verifiedEvent(op, ctx, input) : null
    const sessionId = event === null ? null : sessionOf(event)
    // Event ops run once per event (the key's day is a constant, so a retry after midnight is still the same run); the week's
    // Monday stands for the day of a weekly run.
    const key: WorkflowRunKey =
      event !== null
        ? { op, htxCode: ctx.htxCode, subject: `event:${input.eventId}`, day: EVENT_DAY }
        : { op, htxCode: ctx.htxCode, subject: op === 'care.daily_digest' ? 'digest' : 'demand', day: op === 'care.demand_signals' ? mondayOf(day) : day }
    if (event !== null && sessionId === null) return skipped(ctx, 'no_session')
    // The sessions stay open after the switch is turned off, but the cooperative asked for no care: nothing is sent for them.
    if (event !== null && !(await this.deps.store.careHtxCodes()).includes(ctx.htxCode)) return skipped(ctx, 'care_off')
    if (!(await this.deps.store.claim(key))) return { htxCode: ctx.htxCode, status: 'duplicate' }
    try {
      const outcome = await this.perform(op, ctx, sessionId, now, key, event)
      if ('skip' in outcome) {
        await this.deps.store.release(key)
        return skipped(ctx, outcome.skip)
      }
      if ('notify' in outcome) {
        for (const notification of outcome.notify) {
          const sent = await this.deps.notifier.send(ctx, notification, CARE_NOTIFY_BUDGET)
          if (sent.limited) {
            // Released, and reported as limited (the route answers 429): the event is not "done", a retry may send it.
            await this.deps.store.release(key)
            return { htxCode: ctx.htxCode, status: 'limited', reason: 'rate_limited' }
          }
        }
      }
      return { htxCode: ctx.htxCode, status: 'done' }
    } catch (error) {
      await this.deps.store.release(key)
      throw error
    }
  }

  /** The outbox row must exist with this id, for this cooperative, with a topic that one of this app's workflows declared for this op. */
  private async verifiedEvent(op: WorkflowCoreOp, ctx: Ctx, input: WorkflowCoreInput) {
    const event = input.eventId ? await this.deps.store.findEvent(input.eventId) : null
    if (event === null || event.htxCode !== ctx.htxCode || (input.subject != null && input.subject !== event.subject) || !declaredTopics(ctx.manifest, op).some((on) => topicMatches(on, event.topic))) {
      throw new ForbiddenError('EVENT_NOT_FOUND', 'EVENT_NOT_FOUND')
    }
    return event
  }

  private async perform(op: WorkflowCoreOp, ctx: Ctx, sessionId: string | null, now: Date, key: WorkflowRunKey, event: { payload: Record<string, unknown> } | null): Promise<Outcome> {
    const { store } = this.deps
    if (op === 'care.daily_digest') {
      const digest = await store.dayDigest(ctx.htxCode, new Date(now.getTime() - DAY_MS))
      if (digest.sessions === 0 && digest.waiting === 0) return { skip: 'nothing_to_report' }
      // The lines are the model's summaries of customer text: they pass the allowlist of a reply, and one that fails is dropped.
      const lines = digest.lines.filter(isPlainText).slice(0, 5).map((l) => `- ${l}`)
      const head = `Trong ngày có ${digest.sessions} phiên tư vấn, ${digest.waiting} phiên đang chờ trả lời.`
      return notify(['manager'], 'Tóm tắt chăm sóc khách hôm nay', [head, ...lines].join('\n'))
    }
    if (op === 'care.demand_signals') {
      const demand = await store.demandSignals(ctx.htxCode, new Date(now.getTime() - 7 * DAY_MS))
      if (demand.products.length === 0 && demand.intents.length === 0) return { skip: 'nothing_to_report' }
      const list = (items: { name: string; count: number }[]) => items.map((i) => `${i.name} (${i.count})`).join(', ')
      const parts = [demand.products.length ? `Sản phẩm được hỏi nhiều: ${list(demand.products)}.` : '', demand.intents.length ? `Nhu cầu hay gặp: ${list(demand.intents.map((i) => ({ ...i, name: INTENT_LABELS[i.name] ?? 'khác' })))}.` : '']
      return notify(['manager'], 'Nhu cầu của khách trong tuần', parts.filter(Boolean).join('\n'))
    }
    const session = sessionId === null ? null : await store.careSession(ctx.htxCode, sessionId)
    if (session === null) return { skip: 'no_session' }
    if (op === 'care.nudge_staff') {
      if (session.status === 'closed') return { skip: 'session_closed' }
      if (session.lastRole !== 'user') return { skip: 'already_answered' }
      // One notification per role, because each role has its own conversations screen.
      return notifyRoles(['officer', 'manager'], session.id, 'Khách đang chờ trả lời', 'Một phiên tư vấn khách đã chờ từ 4 giờ trở lên mà chưa có ai trả lời. Hãy mở trang Hội thoại để tiếp nhận.')
    }
    if (op === 'care.handoff_notify') {
      if (session.assignedTo) {
        // The person who clicked the takeover knows; a manager's reassignment names another actor.
        if (event?.payload.actor === session.assignedTo) return { skip: 'self_takeover' }
        const role = (await store.memberRoles(ctx.htxCode, session.assignedTo)).includes('manager') ? 'manager' : 'officer'
        return { notify: [{ ...notification({ users: [session.assignedTo] }, 'Bạn có một phiên tư vấn cần trả lời', 'Một phiên tư vấn khách vừa được giao cho bạn. Hãy mở trang Hội thoại để trả lời.'), link: conversationPath(role, session.id) }] }
      }
      return notifyRoles(['officer'], session.id, 'Có phiên tư vấn cần người thật', 'Một phiên tư vấn khách cần người thật trả lời và chưa có ai nhận. Hãy mở trang Hội thoại để tiếp nhận.')
    }
    return this.askFeedback(ctx, session, now, key)
  }

  private async askFeedback(ctx: Ctx, session: NonNullable<Awaited<ReturnType<WorkflowCoreStore['careSession']>>>, now: Date, key: WorkflowRunKey): Promise<Outcome> {
    const { store } = this.deps
    if (now.getTime() - session.lastMessageAt.getTime() > FEEDBACK_WINDOW_MS) return { skip: 'session_too_old' }
    // Only Telegram can be answered today; Zalo stays behind its verification gates and the web has no chat to push into.
    if (session.channel !== 'telegram') return { skip: 'channel_unsupported' }
    // The AI stays silent while staff hold the session, and a closed one has no conversation to write into.
    if (session.status !== 'open') return { skip: 'session_not_open' }
    if (await store.customerOptedOut(ctx.htxCode, session.channel, session.externalUserId)) return { skip: 'opted_out' }
    if (await store.wasAsked(ctx.htxCode, session.id)) return { skip: 'already_asked' }
    const name = await store.htxName(ctx.htxCode)
    // The customer may be in two cooperatives: the text names this one, and their next message goes to it.
    const text = name ? `[${name}] ${FEEDBACK_TEXT}` : FEEDBACK_TEXT
    const asked: WorkflowRunKey = { op: FEEDBACK_ASKED_OP, htxCode: ctx.htxCode, subject: session.id, day: key.day }
    if (!(await store.claim(asked))) return { skip: 'already_asked' }
    try {
      await this.deps.sessions.markEntered(ctx.htxCode, session.id)
      await this.deps.telegram.enqueue([{ htxCode: ctx.htxCode, chatId: session.externalUserId, op: 'send', text, purpose: 'reply' }])
    } catch (error) {
      await store.release(asked)
      throw error
    }
    // The message is queued, so the session stays "asked" whatever happens next: a failure here must never lead to a second send.
    try {
      await this.deps.sessions.recordAssistantTurn(ctx.htxCode, session.id, text, null, 'open')
    } catch (error) {
      logger.error('care.feedback_request: queued, but the assistant turn was not recorded', { sessionId: session.id, error })
    }
    return { done: true }
  }
}

function skipped(ctx: Ctx, reason: string): WorkflowCoreResult {
  return { htxCode: ctx.htxCode, status: 'skipped', reason }
}

function notification(audience: AppNotification['audience'], title: string, body: string): AppNotification {
  return { audience, title, body: body.slice(0, BODY_MAX), channels: CHANNELS }
}

function notify(roles: ('officer' | 'manager')[], title: string, body: string): Outcome {
  return { notify: [notification({ roles }, title, body)] }
}

function notifyRoles(roles: ('officer' | 'manager')[], sessionId: string, title: string, body: string): Outcome {
  return { notify: roles.map((role) => ({ ...notification({ roles: [role] }, title, body), link: conversationPath(role, sessionId) })) }
}

/** The session an event is about: its payload says so; the subject of a `chat.session.*` event is the session id too. */
function sessionOf(event: { payload: Record<string, unknown>; subject: string | null }): string | null {
  const fromPayload = event.payload.session_id
  const candidate = typeof fromPayload === 'string' ? fromPayload : (event.subject ?? '')
  return UUID_RE.test(candidate) ? candidate.toLowerCase() : null
}

/** The calendar day in Vietnam (UTC+7) as YYYY-MM-DD. */
export function vietnamDay(now: Date): string {
  return new Date(now.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10)
}

function mondayOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  return new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10)
}

/** The `on` topics of this app's workflows that declare `op`. */
function declaredTopics(manifest: Record<string, unknown>, op: string): string[] {
  const items = Array.isArray(manifest.workflows) ? (manifest.workflows as { on?: unknown; ops?: unknown }[]) : []
  return items.flatMap((w) => (typeof w.on === 'string' && Array.isArray(w.ops) && w.ops.includes(op) ? [w.on] : []))
}

function topicMatches(pattern: string, topic: string): boolean {
  return pattern.endsWith('.*') ? topic.startsWith(pattern.slice(0, -1)) : pattern === topic
}
