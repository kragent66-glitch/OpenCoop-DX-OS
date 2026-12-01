// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { Prisma } from '@prisma/client'
import type {
  ChatMessage,
  ChatMessageRole,
  ChatSession,
  ChatSessionChannel,
  ChatSessionStatus,
  ChatWorkflowKind,
  UnsummarizedSessionSlice,
} from '@/domain/agent/chat-session'
import type {
  AppendChatMessageInput,
  ChatSessionRepository,
  OpenChatSessionInput,
} from '@/domain/agent/ports/ChatSessionRepository'
import { prisma } from '@/infrastructure/db/prisma.client'

type SessionDbRow = {
  id: string
  htx_code: string
  channel: ChatSessionChannel
  external_user_id: string
  linked_user_id: string | null
  workflow_kind: ChatWorkflowKind
  status: ChatSessionStatus
  active_flow: string | null
  active_step: string | null
  collected_slots: Record<string, unknown> | null
  summary: string
  summarized_turn: number
  turn_count: number
  last_message_at: Date
  created_at: Date
  updated_at: Date
}

type MessageDbRow = {
  id: bigint | number
  session_id: string
  htx_code: string
  turn_index: number
  role: ChatMessageRole
  content: string
  intent: Record<string, unknown> | null
  created_at: Date
}

const SESSION_COLUMNS = Prisma.raw(`
  id::text AS id,
  htx_code,
  channel,
  external_user_id,
  linked_user_id,
  workflow_kind,
  status,
  active_flow,
  active_step,
  collected_slots,
  summary,
  summarized_turn,
  turn_count,
  last_message_at,
  created_at,
  updated_at
`)

function mapSession(row: SessionDbRow): ChatSession {
  return {
    id: row.id,
    htxCode: row.htx_code,
    channel: row.channel,
    externalUserId: row.external_user_id,
    linkedUserId: row.linked_user_id,
    workflowKind: row.workflow_kind,
    status: row.status,
    activeFlow: row.active_flow,
    activeStep: row.active_step,
    collectedSlots: row.collected_slots ?? {},
    summary: row.summary,
    summarizedTurn: row.summarized_turn,
    turnCount: row.turn_count,
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapMessage(row: MessageDbRow): ChatMessage {
  return {
    id: Number(row.id),
    sessionId: row.session_id,
    htxCode: row.htx_code,
    turnIndex: row.turn_index,
    role: row.role,
    content: row.content,
    intent: row.intent,
    createdAt: row.created_at,
  }
}

/** Raw SQL persistence for `platform.chat_sessions` and `platform.chat_messages`. */
export class PostgresChatSessionRepository implements ChatSessionRepository {
  async getOrCreateOpen(input: OpenChatSessionInput): Promise<ChatSession> {
    const workflow = input.workflowKind ?? 'intake'
    const inserted = await prisma.$queryRaw<SessionDbRow[]>`
      INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, linked_user_id, workflow_kind)
      VALUES (${input.htxCode}, ${input.channel}, ${input.externalUserId}, ${input.linkedUserId ?? null}, ${workflow})
      ON CONFLICT (htx_code, channel, external_user_id, workflow_kind) WHERE status = 'open'
      DO UPDATE SET
        linked_user_id = COALESCE(EXCLUDED.linked_user_id, platform.chat_sessions.linked_user_id),
        updated_at = now()
      RETURNING ${SESSION_COLUMNS}
    `
    return mapSession(inserted[0])
  }

  async appendMessage(input: AppendChatMessageInput): Promise<ChatMessage> {
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ turn_count: number; active_flow: string | null; active_step: string | null; collected_slots: Record<string, unknown> | null }[]>`
        SELECT turn_count, active_flow, active_step, collected_slots
        FROM platform.chat_sessions
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
        FOR UPDATE
      `
      if (!locked[0]) {
        throw new Error(`Chat session ${input.sessionId} not found for ${input.htxCode}`)
      }
      const nextTurn = locked[0].turn_count + 1
      const nextFlow = input.activeFlow !== undefined ? input.activeFlow : locked[0].active_flow
      const nextStep = input.activeStep !== undefined ? input.activeStep : locked[0].active_step
      const nextSlots = input.collectedSlots !== undefined ? input.collectedSlots : (locked[0].collected_slots ?? {})
      const intentJson = input.intent ? JSON.stringify(input.intent) : null

      const inserted = await tx.$queryRaw<MessageDbRow[]>`
        INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content, intent)
        VALUES (${input.sessionId}::uuid, ${input.htxCode}, ${nextTurn}, ${input.role}, ${input.content}, ${intentJson}::jsonb)
        RETURNING id, session_id::text AS session_id, htx_code, turn_index, role, content, intent, created_at
      `

      await tx.$executeRaw`
        UPDATE platform.chat_sessions
        SET turn_count = ${nextTurn},
            active_flow = ${nextFlow},
            active_step = ${nextStep},
            collected_slots = ${JSON.stringify(nextSlots)}::jsonb,
            last_message_at = now(),
            updated_at = now()
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      `
      return mapMessage(inserted[0])
    })
  }

  async recentMessages(htxCode: string, sessionId: string, limit: number): Promise<ChatMessage[]> {
    const safeLimit = Math.max(1, Math.min(limit, 50))
    const rows = await prisma.$queryRaw<MessageDbRow[]>`
      SELECT id, session_id::text AS session_id, htx_code, turn_index, role, content, intent, created_at
      FROM platform.chat_messages
      WHERE htx_code = ${htxCode} AND session_id = ${sessionId}::uuid
      ORDER BY turn_index DESC
      LIMIT ${safeLimit}
    `
    return rows.reverse().map(mapMessage)
  }

  async clearFlowState(
    htxCode: string,
    channel: ChatSessionChannel,
    externalUserId: string,
    workflowKind: ChatWorkflowKind = 'intake'
  ): Promise<void> {
    await prisma.$executeRaw`
      UPDATE platform.chat_sessions
      SET active_flow = NULL, active_step = NULL, collected_slots = '{}'::jsonb, updated_at = now()
      WHERE htx_code = ${htxCode} AND channel = ${channel} AND external_user_id = ${externalUserId}
        AND workflow_kind = ${workflowKind} AND status = 'open'
    `
  }

  async eraseForUser(channel: ChatSessionChannel, who: { externalUserId?: string; userId?: string }): Promise<number> {
    const externalUserId = who.externalUserId ?? null
    const userId = who.userId ?? null
    if (externalUserId === null && userId === null) return 0
    return prisma.$transaction(async (tx) => {
      const deleted = await tx.$executeRaw`
        DELETE FROM platform.chat_messages
        WHERE session_id IN (
          SELECT id FROM platform.chat_sessions
          WHERE channel = ${channel} AND (external_user_id = ${externalUserId} OR linked_user_id = ${userId})
        )
      `
      await tx.$executeRaw`
        UPDATE platform.chat_sessions
        SET status = 'closed', active_flow = NULL, active_step = NULL, collected_slots = '{}'::jsonb, updated_at = now()
        WHERE channel = ${channel} AND status = 'open' AND (external_user_id = ${externalUserId} OR linked_user_id = ${userId})
      `
      return deleted
    })
  }

  async deleteMessagesOlderThan(htxCode: string, cutoff: Date): Promise<number> {
    return prisma.$executeRaw`
      DELETE FROM platform.chat_messages WHERE htx_code = ${htxCode} AND created_at < ${cutoff}
    `
  }

  async closeIdleSession(htxCode: string, sessionId: string, idleBefore: Date): Promise<boolean> {
    // By id and still idle: a concurrent message that already closed this one and opened a new session is left alone.
    const closed = await prisma.$executeRaw`
      UPDATE platform.chat_sessions
      SET status = 'closed',
          active_flow = NULL,
          active_step = NULL,
          updated_at = now()
      WHERE id = ${sessionId}::uuid
        AND htx_code = ${htxCode}
        AND status = 'open'
        AND last_message_at < ${idleBefore}
    `
    return closed > 0
  }

  async listUnsummarized(htxCode: string, minDelta: number, limit: number, maxTurns: number): Promise<UnsummarizedSessionSlice[]> {
    const safeLimit = Math.max(1, Math.min(limit, 20))
    const safeTurns = Math.max(1, Math.min(maxTurns, 40))
    // Leases the sessions (10 minutes) so an overlapping cycle or a second agent process skips them.
    const sessions = await prisma.$queryRaw<SessionDbRow[]>`
      WITH picked AS (
        SELECT id AS picked_id FROM platform.chat_sessions
        WHERE htx_code = ${htxCode}
          AND status = 'open'
          AND (turn_count - summarized_turn) >= ${minDelta}
          AND (summary_claimed_at IS NULL OR summary_claimed_at < now() - interval '10 minutes')
        ORDER BY last_message_at ASC
        LIMIT ${safeLimit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE platform.chat_sessions
      SET summary_claimed_at = now()
      FROM picked
      WHERE id = picked.picked_id
      RETURNING ${SESSION_COLUMNS}
    `
    sessions.sort((a, b) => a.last_message_at.getTime() - b.last_message_at.getTime())
    const out: UnsummarizedSessionSlice[] = []
    for (const row of sessions) {
      const msgs = await prisma.$queryRaw<{ turn_index: number; role: ChatMessageRole; content: string }[]>`
        SELECT turn_index, role, content
        FROM platform.chat_messages
        WHERE htx_code = ${htxCode} AND session_id = ${row.id}::uuid AND turn_index > ${row.summarized_turn}
        ORDER BY turn_index ASC
        LIMIT ${safeTurns}
      `
      if (msgs.length === 0) continue
      out.push({
        sessionId: row.id,
        htxCode: row.htx_code,
        workflowKind: row.workflow_kind,
        previousSummary: row.summary,
        fromTurn: msgs[0].turn_index,
        toTurn: msgs[msgs.length - 1].turn_index,
        turns: msgs.map((m) => ({ turnIndex: m.turn_index, role: m.role, content: m.content })),
      })
    }
    return out
  }

  async saveSummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number): Promise<boolean> {
    const updated = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE platform.chat_sessions
      SET summary = ${summary},
          summarized_turn = ${summarizedTurn},
          summary_claimed_at = NULL,
          updated_at = now()
      WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode}
        AND summarized_turn < ${summarizedTurn} AND ${summarizedTurn} <= turn_count
      RETURNING id::text AS id
    `
    return updated.length > 0
  }
}
