// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareReplyPart, CareReplyWriter } from '@/application/care/CareService'
import type { StaffActor, StaffOutcome, StaffReplyWriter, StaffSessionActions } from '@/application/care/ConversationService'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'
import { closeTasksForSessions } from '@/infrastructure/db/agent/PostgresStaffTaskRepository'
import { prisma } from '@/infrastructure/db/prisma.client'

/**
 * Writes the AI's reply to a customer in one transaction: the session row is locked and must be `open`, then each part becomes a
 * `chat_messages` row (role `assistant`) and one outbox row of the session's channel. A takeover cannot slip in between the record and
 * the outbox, and a failure leaves neither (the caller then hands the session to a person).
 */
export class PostgresCareReplyWriter implements CareReplyWriter, StaffReplyWriter, StaffSessionActions {
  async send(input: { htxCode: string; sessionId: string; parts: CareReplyPart[] }): Promise<'sent' | 'not_open'> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', 'system:web', true)`
      const session = await lockSession(tx, input.htxCode, input.sessionId)
      if (!session || session.status !== 'open') return 'not_open' as const
      let turn = session.turn_count
      for (const part of input.parts) {
        turn += 1
        const intent = JSON.stringify({ intent: part.intent, ...(part.product && { product: part.product, ...(part.productName && { product_name: part.productName }) }), ...(part.quickReplies?.length && { quick_replies: part.quickReplies }) })
        await writeTurn(tx, input.htxCode, input.sessionId, session, turn, 'assistant', part.text, intent)
      }
      await tx.$executeRaw`
        UPDATE platform.chat_sessions SET turn_count = ${turn}, last_message_at = now(), updated_at = now()
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      `
      return 'sent' as const
    })
  }

  /**
   * A staff reply: the session row is locked and must be `handed_off`, then the turn (role `staff`) and the outbox row of the session's channel
   * are written with the audit event, all or nothing. The audit details hold the session id, never the text.
   */
  async sendStaff(input: { htxCode: string; sessionId: string; staffId: string; text: string }): Promise<'sent' | 'not_handed_off' | 'not_yours' | 'not_found'> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${`user:${input.staffId}`}, true)`
      const session = await lockSession(tx, input.htxCode, input.sessionId)
      if (!session) return 'not_found' as const
      if (session.status !== 'handed_off') return 'not_handed_off' as const
      // Only the person who took the session over speaks for it; an automatic handoff must be taken over first.
      if (session.assigned_to !== input.staffId) return 'not_yours' as const
      const turn = session.turn_count + 1
      // The customer may be in two cooperatives: the text names the one speaking, and the session becomes the one their next message goes to.
      await writeTurn(tx, input.htxCode, input.sessionId, session, turn, 'staff', input.text, null, session.htx_name ? `[${session.htx_name}] ${input.text}` : input.text)
      await tx.$executeRaw`
        UPDATE platform.chat_sessions SET turn_count = ${turn}, last_message_at = now(), entered_at = now(), updated_at = now()
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      `
      await tx.$executeRaw`
        SELECT audit.record_event('web', 'care.session.staff_message', ${input.sessionId},
          ${JSON.stringify({ actor: input.staffId, session_id: input.sessionId })}::jsonb)
      `
      return 'sent' as const
    })
  }

  /** A person takes the session over, or (manager only) takes it from another person. */
  async takeOver(htxCode: string, sessionId: string, actor: StaffActor): Promise<StaffOutcome> {
    return this.transition(htxCode, sessionId, actor, 'care.session.takeover', async (tx, s) => {
      if (s.status === 'closed') return 'conflict'
      if (s.status === 'handed_off' && s.assigned_to !== null && (s.assigned_to === actor.id || actor.role !== 'manager')) return 'conflict'
      // A reason set by an automatic handoff stays; a takeover from `open` is `staff_takeover`.
      const reason = s.status === 'open' ? 'staff_takeover' : s.handoff_reason
      await tx.$executeRaw`
        UPDATE platform.chat_sessions SET status = 'handed_off', assigned_to = ${actor.id}, handed_off_at = now(), handoff_reason = ${reason}, updated_at = now()
        WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode}
      `
      await emitEvent(tx, { topic: 'chat.session.handed_off', htxCode, subject: sessionId, payload: { session_id: sessionId, assigned_to: actor.id, actor: actor.id, reason } })
      return 'ok'
    })
  }

  /** Back to the AI: by the assignee or the manager (anyone for an unassigned handoff), and never beside another open session of the customer. */
  async release(htxCode: string, sessionId: string, actor: StaffActor): Promise<StaffOutcome> {
    return this.transition(htxCode, sessionId, actor, 'care.session.release', async (tx, s) => {
      if (s.status !== 'handed_off') return 'conflict'
      if (s.assigned_to !== null && s.assigned_to !== actor.id && actor.role !== 'manager') return 'not_yours'
      const changed = await tx.$executeRaw`
        UPDATE platform.chat_sessions s SET status = 'open', assigned_to = NULL, handed_off_at = NULL, handoff_reason = NULL, updated_at = now()
        WHERE s.id = ${sessionId}::uuid AND s.htx_code = ${htxCode} AND s.status = 'handed_off'
          AND NOT EXISTS (
            SELECT 1 FROM platform.chat_sessions o
            WHERE o.htx_code = s.htx_code AND o.channel = s.channel AND o.external_user_id = s.external_user_id
              AND o.workflow_kind = s.workflow_kind AND o.status = 'open')
      `
      return changed > 0 ? 'ok' : 'conflict'
    })
  }

  async close(htxCode: string, sessionId: string, actor: StaffActor): Promise<StaffOutcome> {
    return this.transition(htxCode, sessionId, actor, 'care.session.close', async (tx, s) => {
      if (s.status === 'closed') return 'conflict'
      if (s.assigned_to !== null && s.assigned_to !== actor.id && actor.role !== 'manager') return 'not_yours'
      await tx.$executeRaw`
        UPDATE platform.chat_sessions SET status = 'closed', active_flow = NULL, active_step = NULL, updated_at = now()
        WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode}
      `
      await closeTasksForSessions(tx, htxCode, [sessionId])
      return 'ok'
    })
  }

  /** Lock, decide, change and audit in one transaction; `dxos.actor` is the staff user, `details` holds the session id and never text. */
  private transition(
    htxCode: string,
    sessionId: string,
    actor: StaffActor,
    action: string,
    run: (tx: Tx, session: LockedSession) => Promise<StaffOutcome>
  ): Promise<StaffOutcome> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${`user:${actor.id}`}, true)`
      const session = await lockSession(tx, htxCode, sessionId)
      if (!session) return 'not_found' as const
      const outcome = await run(tx, session)
      if (outcome !== 'ok') return outcome
      await tx.$executeRaw`
        SELECT audit.record_event('web', ${action}, ${sessionId}, ${JSON.stringify({ actor: actor.id, session_id: sessionId })}::jsonb)
      `
      return 'ok' as const
    })
  }
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]
interface LockedSession { status: string; channel: string; external_user_id: string; turn_count: number; assigned_to: string | null; handoff_reason: string | null; htx_name: string | null }

async function lockSession(tx: Tx, htxCode: string, sessionId: string): Promise<LockedSession | undefined> {
  const locked = await tx.$queryRaw<LockedSession[]>`
    SELECT status, channel, external_user_id, turn_count, assigned_to, handoff_reason,
           (SELECT p.name FROM htx_profiles p WHERE p.htx_code = chat_sessions.htx_code) AS htx_name
    FROM platform.chat_sessions
    WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND workflow_kind IN ('sales', 'cs')
    FOR UPDATE
  `
  return locked[0]
}

/** One message of the session plus its outbox row on the session's own channel and chat. `clock_timestamp()` gives the parts of one reply increasing due times, which is the order the relay sends in. */
async function writeTurn(tx: Tx, htxCode: string, sessionId: string, session: LockedSession, turn: number, role: 'assistant' | 'staff', text: string, intent: string | null, outboxText = text): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content, intent)
    VALUES (${sessionId}::uuid, ${htxCode}, ${turn}, ${role}, ${text.slice(0, 2000)}, ${intent}::jsonb)
  `
  if (session.channel === 'telegram') {
    await tx.$executeRaw`
      INSERT INTO platform.telegram_outbox (htx_code, chat_id, op, text, purpose, next_attempt_at)
      VALUES (${htxCode}, ${session.external_user_id}::bigint, 'send', ${outboxText}, 'reply', clock_timestamp())
    `
  } else if (session.channel === 'zalo') {
    await tx.$executeRaw`
      INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text, next_attempt_at)
      VALUES (${htxCode}, ${session.external_user_id}, 'chat', ${outboxText.slice(0, 2000)}, clock_timestamp())
    `
  }
}
