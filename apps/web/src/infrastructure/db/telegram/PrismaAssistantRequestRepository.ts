// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { Prisma } from '@prisma/client'
import type { SessionPromptContext } from '@/domain/agent/chat-session'
import type {
  AssistantRequestRepository,
  AssistantRequestRow,
  AssistantRequestStatus,
  AssistantRole,
  ExpiredAssistantRequest,
  NewAssistantRequest,
  NewZaloAssistantRequest,
} from '@/domain/telegram/ports/AssistantRequestRepository'
import { prisma } from '@/infrastructure/db/prisma.client'

type RequestDbRow = {
  id: string
  htx_code: string
  telegram_user_id: string | null
  chat_id: string | null
  user_id: string
  role: AssistantRole
  text: string
  status: AssistantRequestStatus
  created_at: Date
  run_id: string | null
  message_id: string | null
  photo_key: string | null
  channel: 'telegram' | 'zalo'
  zalo_user_id: string | null
  session_id: string | null
  session_context: SessionPromptContext | null
}

// Prisma.raw: a plain string inside a $queryRaw template is sent as a bound value, not as SQL.
const REQUEST_COLUMNS = Prisma.raw(`id::text AS id, htx_code, telegram_user_id::text AS telegram_user_id,
  chat_id::text AS chat_id, user_id, role, text, status, created_at, run_id::text AS run_id, message_id::text AS message_id, photo_key, channel, zalo_user_id, session_id::text AS session_id, session_context`)

function mapRequest(r: RequestDbRow): AssistantRequestRow {
  return {
    id: r.id,
    htxCode: r.htx_code,
    telegramUserId: r.telegram_user_id,
    chatId: r.chat_id,
    userId: r.user_id,
    role: r.role,
    text: r.text,
    status: r.status,
    createdAt: r.created_at,
    runId: r.run_id,
    messageId: r.message_id,
    photoKey: r.photo_key,
    channel: r.channel,
    zaloUserId: r.zalo_user_id,
    sessionId: r.session_id,
    sessionContext: r.session_context,
  }
}

/** Persistence of the assistant requests of the Telegram chat (`platform.assistant_requests`). */
export class PrismaAssistantRequestRepository implements AssistantRequestRepository {
  async create(request: NewAssistantRequest): Promise<string> {
    const contextJson = request.sessionContext ? JSON.stringify(request.sessionContext) : null
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.assistant_requests (htx_code, telegram_user_id, chat_id, user_id, role, text, message_id, photo_key, session_id, session_context)
      VALUES (${request.htxCode}, ${request.telegramUserId}::bigint, ${request.chatId}::bigint, ${request.userId},
              ${request.role}, ${request.text}, ${request.messageId ?? null}::bigint, ${request.photoKey ?? null}, ${request.sessionId ?? null}::uuid, ${contextJson}::jsonb)
      RETURNING id::text AS id
    `
    return rows[0].id
  }

  async createForZalo(request: NewZaloAssistantRequest): Promise<string> {
    const contextJson = request.sessionContext ? JSON.stringify(request.sessionContext) : null
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.assistant_requests (htx_code, channel, zalo_user_id, user_id, role, text, session_id, session_context)
      VALUES (${request.htxCode}, 'zalo', ${request.zaloUserId}, ${request.userId}, ${request.role}, ${request.text}, ${request.sessionId ?? null}::uuid, ${contextJson}::jsonb)
      RETURNING id::text AS id
    `
    return rows[0].id
  }

  async claim(htxCode: string, limit: number, now: Date): Promise<AssistantRequestRow[]> {
    // Ordered in SQL: created_at has microseconds, a JS Date only milliseconds, so a sort after mapping ties within 1 ms.
    const rows = await prisma.$queryRaw<RequestDbRow[]>`
      WITH claimed AS (
        UPDATE platform.assistant_requests SET status = 'claimed', claimed_at = ${now}
        WHERE id IN (
          SELECT id FROM platform.assistant_requests
          WHERE htx_code = ${htxCode} AND status = 'pending'
          ORDER BY created_at, id
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING *
      )
      SELECT ${REQUEST_COLUMNS} FROM claimed ORDER BY created_at, id
    `
    return rows.map(mapRequest)
  }

  async find(id: string): Promise<AssistantRequestRow | null> {
    const rows = await prisma.$queryRaw<RequestDbRow[]>`
      SELECT ${REQUEST_COLUMNS} FROM platform.assistant_requests WHERE id = ${id}::uuid
    `
    return rows[0] ? mapRequest(rows[0]) : null
  }

  async finish(id: string, htxCode: string, status: 'done' | 'failed', runId: string | null): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE platform.assistant_requests
      SET status = ${status}, finished_at = now(), text = '', session_context = NULL, run_id = ${runId}::uuid
      WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status = 'claimed'
      RETURNING id::text AS id
    `
    return rows.length > 0
  }

  async expireOlderThan(cutoff: Date, channel?: 'telegram' | 'zalo'): Promise<ExpiredAssistantRequest[]> {
    const rows = await prisma.$queryRaw<{ htx_code: string; chat_id: string | null; role: AssistantRole; photo_key: string | null; channel: 'telegram' | 'zalo'; zalo_user_id: string | null }[]>`
      UPDATE platform.assistant_requests
      SET status = 'expired', finished_at = now(), text = '', session_context = NULL
      WHERE status IN ('pending', 'claimed') AND created_at < ${cutoff}
        AND (${channel ?? null}::text IS NULL OR channel = ${channel ?? null})
      RETURNING htx_code, chat_id::text AS chat_id, role, photo_key, channel, zalo_user_id
    `
    return rows.map((r) => ({
      htxCode: r.htx_code, chatId: r.chat_id, role: r.role, channel: r.channel, zaloUserId: r.zalo_user_id,
      ...(r.photo_key && { photoKey: r.photo_key }),
    }))
  }
}
