// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareReplyPart, CareReplyWriter } from '@/application/care/CareService'
import { prisma } from '@/infrastructure/db/prisma.client'

/**
 * Writes the AI's reply to a customer in one transaction: the session row is locked and must be `open`, then each part becomes a
 * `chat_messages` row (role `assistant`) and one outbox row of the session's channel. A takeover cannot slip in between the record and
 * the outbox, and a failure leaves neither (the caller then hands the session to a person).
 */
export class PostgresCareReplyWriter implements CareReplyWriter {
  async send(input: { htxCode: string; sessionId: string; parts: CareReplyPart[] }): Promise<'sent' | 'not_open'> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', 'system:web', true)`
      const locked = await tx.$queryRaw<{ status: string; channel: string; external_user_id: string; turn_count: number }[]>`
        SELECT status, channel, external_user_id, turn_count FROM platform.chat_sessions
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
        FOR UPDATE
      `
      const session = locked[0]
      if (!session || session.status !== 'open') return 'not_open' as const
      let turn = session.turn_count
      for (const part of input.parts) {
        turn += 1
        const intent = JSON.stringify({ intent: part.intent, ...(part.product && { product: part.product }), ...(part.quickReplies?.length && { quick_replies: part.quickReplies }) })
        await tx.$executeRaw`
          INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content, intent)
          VALUES (${input.sessionId}::uuid, ${input.htxCode}, ${turn}, 'assistant', ${part.text.slice(0, 2000)}, ${intent}::jsonb)
        `
        if (session.channel === 'telegram') {
          await tx.$executeRaw`
            INSERT INTO platform.telegram_outbox (htx_code, chat_id, op, text, purpose)
            VALUES (${input.htxCode}, ${session.external_user_id}::bigint, 'send', ${part.text}, 'reply')
          `
        } else if (session.channel === 'zalo') {
          await tx.$executeRaw`
            INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text)
            VALUES (${input.htxCode}, ${session.external_user_id}, 'chat', ${part.text.slice(0, 2000)})
          `
        }
      }
      await tx.$executeRaw`
        UPDATE platform.chat_sessions SET turn_count = ${turn}, last_message_at = now(), updated_at = now()
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      `
      return 'sent' as const
    })
  }
}
