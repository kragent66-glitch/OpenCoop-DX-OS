// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareReplyPart, CareReplyWriter } from '@/application/care/CareService'
import type { StaffReplyWriter } from '@/application/care/ConversationService'
import { prisma } from '@/infrastructure/db/prisma.client'

/**
 * Writes the AI's reply to a customer in one transaction: the session row is locked and must be `open`, then each part becomes a
 * `chat_messages` row (role `assistant`) and one outbox row of the session's channel. A takeover cannot slip in between the record and
 * the outbox, and a failure leaves neither (the caller then hands the session to a person).
 */
export class PostgresCareReplyWriter implements CareReplyWriter, StaffReplyWriter {
  async send(input: { htxCode: string; sessionId: string; parts: CareReplyPart[] }): Promise<'sent' | 'not_open'> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', 'system:web', true)`
      const session = await lockSession(tx, input.htxCode, input.sessionId)
      if (!session || session.status !== 'open') return 'not_open' as const
      let turn = session.turn_count
      for (const part of input.parts) {
        turn += 1
        const intent = JSON.stringify({ intent: part.intent, ...(part.quickReplies?.length && { quick_replies: part.quickReplies }) })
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
  async sendStaff(input: { htxCode: string; sessionId: string; staffId: string; text: string }): Promise<'sent' | 'not_handed_off' | 'not_found'> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${`user:${input.staffId}`}, true)`
      const session = await lockSession(tx, input.htxCode, input.sessionId)
      if (!session) return 'not_found' as const
      if (session.status !== 'handed_off') return 'not_handed_off' as const
      const turn = session.turn_count + 1
      await writeTurn(tx, input.htxCode, input.sessionId, session, turn, 'staff', input.text, null)
      await tx.$executeRaw`
        UPDATE platform.chat_sessions SET turn_count = ${turn}, last_message_at = now(), updated_at = now()
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      `
      await tx.$executeRaw`
        SELECT audit.record_event('web', 'care.session.staff_message', ${input.sessionId},
          ${JSON.stringify({ actor: input.staffId, session_id: input.sessionId })}::jsonb)
      `
      return 'sent' as const
    })
  }
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]
interface LockedSession { status: string; channel: string; external_user_id: string; turn_count: number }

async function lockSession(tx: Tx, htxCode: string, sessionId: string): Promise<LockedSession | undefined> {
  const locked = await tx.$queryRaw<LockedSession[]>`
    SELECT status, channel, external_user_id, turn_count FROM platform.chat_sessions
    WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode}
    FOR UPDATE
  `
  return locked[0]
}

/** One message of the session plus its outbox row on the session's own channel and chat. */
async function writeTurn(tx: Tx, htxCode: string, sessionId: string, session: LockedSession, turn: number, role: 'assistant' | 'staff', text: string, intent: string | null): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content, intent)
    VALUES (${sessionId}::uuid, ${htxCode}, ${turn}, ${role}, ${text.slice(0, 2000)}, ${intent}::jsonb)
  `
  if (session.channel === 'telegram') {
    await tx.$executeRaw`
      INSERT INTO platform.telegram_outbox (htx_code, chat_id, op, text, purpose)
      VALUES (${htxCode}, ${session.external_user_id}::bigint, 'send', ${text}, 'reply')
    `
  } else if (session.channel === 'zalo') {
    await tx.$executeRaw`
      INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text)
      VALUES (${htxCode}, ${session.external_user_id}, 'chat', ${text.slice(0, 2000)})
    `
  }
}
