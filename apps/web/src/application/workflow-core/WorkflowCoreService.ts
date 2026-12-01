// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AppNotification, AppNotifier, AppNotifyContext } from '@/domain/apps/ports/AppNotifier'
import type { TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { FEEDBACK_ASKED_OP, type WorkflowCoreOp, type WorkflowCoreStore, type WorkflowRunKey } from '@/domain/workflow-core/ops'
import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'

export type WorkflowCoreResult = { htxCode: string; status: 'done' | 'duplicate' | 'skipped'; reason?: string }
export type WorkflowCoreInput = { subject?: string | null; payload?: Record<string, unknown> }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY_MS = 24 * 60 * 60 * 1000
const FEEDBACK_WINDOW_MS = 30 * DAY_MS
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000
const CHANNELS: AppNotification['channels'] = ['in_app', 'telegram']
const BODY_MAX = 500
/** Fixed and polite: the AI does not write this one, so it can never promise, price or advise. */
export const FEEDBACK_TEXT =
  'Cảm ơn bạn đã mua hàng. Đơn của bạn đã được giao, bạn thấy sản phẩm thế nào? Bạn cứ trả lời ngay tại đây, chúng tôi rất muốn nghe ý kiến của bạn.'

type Deps = {
  store: WorkflowCoreStore
  notifier: AppNotifier
  sessions: Pick<ChatSessionService, 'recordAssistantTurn'>
  telegram: Pick<TelegramRepository, 'enqueue'>
  now?: () => Date
}
type Ctx = AppNotifyContext & { appId: string }
type Outcome = { skip: string } | { notify: AppNotification } | { done: true }

/** The five fixed operations n8n workflows call. Each is idempotent by (op, cooperative, subject, Vietnam day). */
export class WorkflowCoreService {
  constructor(private readonly deps: Deps) {}

  async run(op: WorkflowCoreOp, ctx: Ctx, input: WorkflowCoreInput): Promise<WorkflowCoreResult> {
    const now = (this.deps.now ?? (() => new Date()))()
    const day = vietnamDay(now)
    const sessionId = sessionOf(input)
    const subject = this.subjectOf(op, input, sessionId)
    if (subject === null) return skipped(ctx, 'no_session')
    // The week's Monday stands for the day of a weekly run, so the key still reads (op, cooperative, subject, day).
    const key: WorkflowRunKey = { op, htxCode: ctx.htxCode, subject, day: op === 'care.demand_signals' ? mondayOf(day) : day }
    if (!(await this.deps.store.claim(key))) return { htxCode: ctx.htxCode, status: 'duplicate' }
    try {
      const outcome = await this.perform(op, ctx, sessionId, now, key)
      if ('skip' in outcome) {
        await this.deps.store.release(key)
        return skipped(ctx, outcome.skip)
      }
      if ('notify' in outcome) {
        const sent = await this.deps.notifier.send(ctx, outcome.notify)
        if (sent.limited) {
          await this.deps.store.release(key)
          return skipped(ctx, 'rate_limited')
        }
      }
      return { htxCode: ctx.htxCode, status: 'done' }
    } catch (error) {
      await this.deps.store.release(key)
      throw error
    }
  }

  private subjectOf(op: WorkflowCoreOp, input: WorkflowCoreInput, sessionId: string | null): string | null {
    if (op === 'care.daily_digest') return 'digest'
    if (op === 'care.demand_signals') return 'demand'
    if (op === 'care.feedback_request') return sessionId === null ? null : (input.subject?.slice(0, 200) || sessionId)
    return sessionId
  }

  private async perform(op: WorkflowCoreOp, ctx: Ctx, sessionId: string | null, now: Date, key: WorkflowRunKey): Promise<Outcome> {
    const { store } = this.deps
    if (op === 'care.daily_digest') {
      const digest = await store.dayDigest(ctx.htxCode, new Date(now.getTime() - DAY_MS))
      if (digest.sessions === 0 && digest.waiting === 0) return { skip: 'nothing_to_report' }
      const lines = digest.lines.slice(0, 5).map((l) => `- ${l}`)
      const head = `Trong ngày có ${digest.sessions} phiên tư vấn, ${digest.waiting} phiên đang chờ trả lời.`
      return notify(['manager'], 'Tóm tắt chăm sóc khách hôm nay', [head, ...lines].join('\n'))
    }
    if (op === 'care.demand_signals') {
      const demand = await store.demandSignals(ctx.htxCode, new Date(now.getTime() - 7 * DAY_MS))
      if (demand.products.length === 0 && demand.intents.length === 0) return { skip: 'nothing_to_report' }
      const list = (items: { name: string; count: number }[]) => items.map((i) => `${i.name} (${i.count})`).join(', ')
      const parts = [demand.products.length ? `Sản phẩm được hỏi nhiều: ${list(demand.products)}.` : '', demand.intents.length ? `Nhu cầu hay gặp: ${list(demand.intents)}.` : '']
      return notify(['manager'], 'Nhu cầu của khách trong tuần', parts.filter(Boolean).join('\n'))
    }
    const session = sessionId === null ? null : await store.careSession(ctx.htxCode, sessionId)
    if (session === null) return { skip: 'no_session' }
    if (op === 'care.nudge_staff') {
      if (session.status === 'closed') return { skip: 'session_closed' }
      return notify(['officer', 'manager'], 'Khách đang chờ trả lời', 'Một phiên tư vấn khách đã chờ từ 4 giờ trở lên mà chưa có ai trả lời. Hãy mở trang Hội thoại để tiếp nhận.')
    }
    if (op === 'care.handoff_notify') {
      if (session.assignedTo) return { notify: { ...notification({ users: [session.assignedTo] }, 'Bạn có một phiên tư vấn cần trả lời', 'Một phiên tư vấn khách vừa được giao cho bạn. Hãy mở trang Hội thoại để trả lời.') } }
      return notify(['officer'], 'Có phiên tư vấn cần người thật', 'Một phiên tư vấn khách cần người thật trả lời và chưa có ai nhận. Hãy mở trang Hội thoại để tiếp nhận.')
    }
    return this.askFeedback(ctx, session, now, key)
  }

  private async askFeedback(ctx: Ctx, session: NonNullable<Awaited<ReturnType<WorkflowCoreStore['careSession']>>>, now: Date, key: WorkflowRunKey): Promise<Outcome> {
    const { store } = this.deps
    if (now.getTime() - session.lastMessageAt.getTime() > FEEDBACK_WINDOW_MS) return { skip: 'session_too_old' }
    // Only Telegram can be answered today; Zalo stays behind its verification gates and the web has no chat to push into.
    if (session.channel !== 'telegram') return { skip: 'channel_unsupported' }
    if (await store.wasAsked(ctx.htxCode, session.id)) return { skip: 'already_asked' }
    const asked: WorkflowRunKey = { op: FEEDBACK_ASKED_OP, htxCode: ctx.htxCode, subject: session.id, day: key.day }
    if (!(await store.claim(asked))) return { skip: 'already_asked' }
    try {
      await this.deps.sessions.recordAssistantTurn(ctx.htxCode, session.id, FEEDBACK_TEXT, null)
      await this.deps.telegram.enqueue([{ htxCode: ctx.htxCode, chatId: session.externalUserId, op: 'send', text: FEEDBACK_TEXT, purpose: 'reply' }])
    } catch (error) {
      await store.release(asked)
      throw error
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
  return { notify: notification({ roles }, title, body) }
}

/** The session an event is about: its payload says so; the subject of a `chat.session.*` event is the session id too. */
function sessionOf(input: WorkflowCoreInput): string | null {
  const fromPayload = input.payload?.session_id
  const candidate = typeof fromPayload === 'string' ? fromPayload : (input.subject ?? '')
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
