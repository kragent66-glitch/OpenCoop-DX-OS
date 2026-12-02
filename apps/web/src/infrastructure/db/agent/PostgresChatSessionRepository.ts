// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { Prisma } from '@prisma/client'
import type {
  ChatMessage,
  ChatMessageRole,
  ChatSession,
  ChatSessionChannel,
  ChatSessionStatus,
  HandoffReason,
  SummaryParts,
  ChatWorkflowKind,
  CareSessionDetail,
  CareTaskCandidate,
  CareSessionFilter,
  CareSessionListItem,
  UnsummarizedSessionSlice,
} from '@/domain/agent/chat-session'
import { CARE_WORKFLOW_KINDS } from '@/domain/agent/chat-session'
import type {
  AppendChatMessageInput,
  ChatSessionRepository,
  OpenChatSessionInput,
} from '@/domain/agent/ports/ChatSessionRepository'
import { ConflictError } from '@/domain/errors'
import { emitEvent, emitEvents } from '@/infrastructure/db/outbox/emit-event'
import { prisma } from '@/infrastructure/db/prisma.client'
import { closeTasksForSessions } from './PostgresStaffTaskRepository'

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
  assigned_to: string | null
  handed_off_at: Date | null
  handoff_reason: HandoffReason | null
  summary_parts: Record<string, unknown> | null
  last_customer_at: Date | null
  idle_notified_at: Date | null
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
  updated_at,
  assigned_to,
  handed_off_at,
  handoff_reason,
  summary_parts,
  last_customer_at,
  idle_notified_at
`)

const CARE_KINDS_SQL = Prisma.raw(CARE_WORKFLOW_KINDS.map((k) => `'${k}'`).join(', '))
const isCareKind = (kind: string) => (CARE_WORKFLOW_KINDS as readonly string[]).includes(kind)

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
    assignedTo: row.assigned_to,
    handedOffAt: row.handed_off_at,
    handoffReason: row.handoff_reason,
    summaryParts: row.summary_parts,
    lastCustomerAt: row.last_customer_at,
    idleNotifiedAt: row.idle_notified_at,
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
    if (isCareKind(workflow)) return this.resumeOrOpenCare(input, workflow)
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

  /** A care customer has one live session per cooperative and channel: it is resumed (open or handed_off), never duplicated. */
  private async resumeOrOpenCare(input: OpenChatSessionInput, workflow: ChatWorkflowKind): Promise<ChatSession> {
    const live = await prisma.$queryRaw<SessionDbRow[]>`
      UPDATE platform.chat_sessions
      SET entered_at = now(), updated_at = now(), linked_user_id = COALESCE(${input.linkedUserId ?? null}, linked_user_id)
      WHERE status IN ('open', 'handed_off') AND id = (
        SELECT id FROM platform.chat_sessions
        WHERE htx_code = ${input.htxCode} AND channel = ${input.channel} AND external_user_id = ${input.externalUserId}
          AND workflow_kind = ${workflow} AND status IN ('open', 'handed_off')
        ORDER BY (status = 'handed_off') DESC, created_at DESC LIMIT 1
      )
      RETURNING ${SESSION_COLUMNS}
    `
    if (live[0]) return mapSession(live[0])
    // chat_sessions_one_live_care decides a race between two first messages: the loser resumes the winner's row.
    const inserted = await prisma.$queryRaw<SessionDbRow[]>`
      INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, linked_user_id, workflow_kind, entered_at)
      VALUES (${input.htxCode}, ${input.channel}, ${input.externalUserId}, ${input.linkedUserId ?? null}, ${workflow}, now())
      ON CONFLICT (htx_code, channel, external_user_id, workflow_kind) WHERE workflow_kind IN ('sales', 'cs') AND status IN ('open', 'handed_off')
      DO UPDATE SET
        linked_user_id = COALESCE(EXCLUDED.linked_user_id, platform.chat_sessions.linked_user_id),
        entered_at = now(),
        updated_at = now()
      RETURNING ${SESSION_COLUMNS}
    `
    return mapSession(inserted[0])
  }

  async findLiveCareSession(channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession | null> {
    const rows = await prisma.$queryRaw<SessionDbRow[]>`
      SELECT ${SESSION_COLUMNS} FROM platform.chat_sessions
      WHERE channel = ${channel} AND external_user_id = ${externalUserId}
        AND workflow_kind IN (${CARE_KINDS_SQL}) AND status IN ('open', 'handed_off')
      ORDER BY entered_at DESC NULLS LAST, last_message_at DESC
      LIMIT 1
    `
    return rows[0] ? mapSession(rows[0]) : null
  }

  async findLastCareSession(channel: ChatSessionChannel, externalUserId: string): Promise<ChatSession | null> {
    const rows = await prisma.$queryRaw<SessionDbRow[]>`
      SELECT ${SESSION_COLUMNS} FROM platform.chat_sessions
      WHERE channel = ${channel} AND external_user_id = ${externalUserId} AND workflow_kind IN (${CARE_KINDS_SQL})
      ORDER BY entered_at DESC NULLS LAST, last_message_at DESC
      LIMIT 1
    `
    return rows[0] ? mapSession(rows[0]) : null
  }

  async markEntered(htxCode: string, sessionId: string): Promise<void> {
    await prisma.$executeRaw`
      UPDATE platform.chat_sessions SET entered_at = now()
      WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL}) AND status IN ('open', 'handed_off')
    `
  }

  async closeStaleHandedOff(htxCode: string, cutoff: Date): Promise<number> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE platform.chat_sessions
        SET status = 'closed', active_flow = NULL, active_step = NULL, updated_at = now()
        WHERE htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL})
          AND status = 'handed_off' AND GREATEST(last_message_at, COALESCE(handed_off_at, last_message_at)) <= ${cutoff}
        RETURNING id::text AS id
      `
      await closeTasksForSessions(tx, htxCode, rows.map((r) => r.id))
      return rows.length
    })
  }

  async careTaskCandidates(htxCode: string, limit: number): Promise<CareTaskCandidate[]> {
    const rows = await prisma.$queryRaw<
      { id: string; handoff_reason: HandoffReason | null; channel: ChatSessionChannel; assigned_to: string | null; handed_off_at: Date; staff_replied: boolean; topic: string }[]
    >`
      SELECT s.id::text AS id, s.handoff_reason, s.channel, s.assigned_to, s.handed_off_at,
             EXISTS (SELECT 1 FROM platform.chat_messages m WHERE m.session_id = s.id AND m.role = 'staff' AND m.created_at > s.handed_off_at) AS staff_replied,
             left(COALESCE(s.summary_parts->>'chu_de', ''), 80) AS topic
      FROM platform.chat_sessions s
      WHERE s.htx_code = ${htxCode} AND s.status = 'handed_off' AND s.workflow_kind IN (${CARE_KINDS_SQL}) AND s.handed_off_at IS NOT NULL
        -- the rules the agent applies to a chat that is not a complaint, so the LIMIT is spent on real candidates
        AND (s.handoff_reason = 'complaint' OR (
              s.assigned_to IS NULL AND s.handoff_reason IS DISTINCT FROM 'staff_takeover'
              AND NOT EXISTS (SELECT 1 FROM platform.chat_messages m WHERE m.session_id = s.id AND m.role = 'staff' AND m.created_at > s.handed_off_at)))
        -- an open task blocks the chat, but a dead roster task (proposal expired, never acknowledged) does not (same as openCountByAssignee)
        AND NOT EXISTS (SELECT 1 FROM platform.staff_tasks t WHERE t.htx_code = s.htx_code AND t.source_session_id = s.id AND t.status <> 'done'
                        AND (t.assignee_kind = 'user' OR t.external_ref IS NOT NULL
                             OR EXISTS (SELECT 1 FROM platform.agent_proposals tp WHERE tp.id = t.proposal_id AND tp.status = 'sent_to_staff_app' AND tp.expires_at > now())))
        AND NOT EXISTS (SELECT 1 FROM platform.agent_proposals p
                        WHERE p.htx_code = s.htx_code AND p.kind = 'staff.task.create' AND p.status IN ('proposed', 'approved') AND p.expires_at > now()
                          AND p.subject_ids @> ARRAY['session:' || s.id::text])
      ORDER BY COALESCE(s.handoff_reason = 'complaint', false) DESC, s.handed_off_at ASC, s.id
      LIMIT ${Math.max(1, Math.min(limit, 100))}
    `
    return rows.map((r) => ({
      sessionId: r.id, reason: r.handoff_reason, channel: r.channel, assignedTo: r.assigned_to,
      handedOffAt: r.handed_off_at, staffReplied: r.staff_replied, topicVi: r.topic,
    }))
  }

  async appendMessage(input: AppendChatMessageInput): Promise<ChatMessage> {
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ turn_count: number; active_flow: string | null; active_step: string | null; collected_slots: Record<string, unknown> | null; channel: ChatSessionChannel; workflow_kind: ChatWorkflowKind; status: ChatSessionStatus }[]>`
        SELECT turn_count, active_flow, active_step, collected_slots, channel, workflow_kind, status
        FROM platform.chat_sessions
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
        FOR UPDATE
      `
      if (!locked[0]) {
        throw new Error(`Chat session ${input.sessionId} not found for ${input.htxCode}`)
      }
      if (input.requireStatus && locked[0].status !== input.requireStatus) {
        throw new ConflictError('chat_session_status', `Chat session ${input.sessionId} is ${locked[0].status}, not ${input.requireStatus}`)
      }
      // A customer message of a sales/cs session starts a new waiting episode: the idle notice may fire again after it.
      const isCustomer = input.role === 'user' && isCareKind(locked[0].workflow_kind)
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
            last_customer_at = CASE WHEN ${isCustomer}::boolean THEN now() ELSE last_customer_at END,
            idle_notified_at = CASE WHEN ${isCustomer}::boolean THEN NULL ELSE idle_notified_at END,
            entered_at = CASE WHEN ${isCustomer}::boolean THEN now() ELSE entered_at END,
            updated_at = now()
        WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      `
      if (isCustomer) {
        // Ids and classification only: no message text, no name.
        const intentName = typeof input.intent?.intent === 'string' ? input.intent.intent : null
        await emitEvent(tx, {
          topic: 'chat.customer.message',
          htxCode: input.htxCode,
          subject: input.sessionId,
          payload: { session_id: input.sessionId, channel: locked[0].channel, ...(intentName && { intent: intentName }) },
        })
      }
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
      const closed = await tx.$queryRaw<{ id: string }[]>`
        UPDATE platform.chat_sessions
        SET status = 'closed', active_flow = NULL, active_step = NULL, collected_slots = '{}'::jsonb, updated_at = now()
        WHERE channel = ${channel} AND status = 'open' AND (external_user_id = ${externalUserId} OR linked_user_id = ${userId})
        RETURNING id::text AS id
      `
      await closeTasksForSessions(tx, null, closed.map((r) => r.id))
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
    return prisma.$transaction(async (tx) => {
      const closed = await tx.$queryRaw<{ id: string }[]>`
        UPDATE platform.chat_sessions
        SET status = 'closed',
            active_flow = NULL,
            active_step = NULL,
            updated_at = now()
        WHERE id = ${sessionId}::uuid
          AND htx_code = ${htxCode}
          AND status = 'open'
          AND last_message_at < ${idleBefore}
        RETURNING id::text AS id
      `
      await closeTasksForSessions(tx, htxCode, closed.map((r) => r.id))
      return closed.length > 0
    })
  }

  async listUnsummarized(htxCode: string, minDelta: number, limit: number, maxTurns: number): Promise<UnsummarizedSessionSlice[]> {
    const safeLimit = Math.max(1, Math.min(limit, 20))
    const safeTurns = Math.max(1, Math.min(maxTurns, 40))
    // Leases the sessions (10 minutes) so an overlapping cycle or a second agent process skips them.
    const sessions = await prisma.$queryRaw<SessionDbRow[]>`
      WITH picked AS (
        SELECT id AS picked_id FROM platform.chat_sessions
        WHERE htx_code = ${htxCode}
          AND (status = 'open' OR (status = 'handed_off' AND workflow_kind IN (${CARE_KINDS_SQL})))
          -- A customer conversation is summarised sooner: a person taking it over needs the summary.
          AND (turn_count - summarized_turn) >= CASE WHEN workflow_kind IN (${CARE_KINDS_SQL}) THEN LEAST(${minDelta}::int, 3) ELSE ${minDelta}::int END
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

  async saveSummary(htxCode: string, sessionId: string, summary: string, summarizedTurn: number, parts?: SummaryParts): Promise<boolean> {
    const partsJson = parts ? JSON.stringify(parts) : null
    const updated = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE platform.chat_sessions
      SET summary = ${summary},
          summary_parts = COALESCE(${partsJson}::jsonb, summary_parts),
          summarized_turn = ${summarizedTurn},
          summary_claimed_at = NULL,
          updated_at = now()
      WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode}
        AND summarized_turn < ${summarizedTurn} AND ${summarizedTurn} <= turn_count
      RETURNING id::text AS id
    `
    return updated.length > 0
  }

  async listCareSessions(htxCode: string, filter: CareSessionFilter, page: { limit: number; offset: number }): Promise<{ items: CareSessionListItem[]; total: number }> {
    const limit = Math.max(1, Math.min(page.limit, 100))
    const offset = Math.max(0, page.offset)
    const kind = filter.workflowKind ?? null
    const status = filter.status ?? null
    const rows = await prisma.$queryRaw<(SessionDbRow & { last_role: ChatMessageRole | null; last_content: string | null })[]>`
      SELECT ${SESSION_COLUMNS}, lm.role AS last_role, lm.content AS last_content
      FROM platform.chat_sessions
      LEFT JOIN LATERAL (
        SELECT m.role, left(m.content, 160) AS content FROM platform.chat_messages m
        WHERE m.session_id = platform.chat_sessions.id ORDER BY m.turn_index DESC LIMIT 1
      ) lm ON true
      WHERE htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL})
        AND (${kind}::text IS NULL OR workflow_kind = ${kind})
        AND (${status}::text IS NULL OR status = ${status})
      ORDER BY last_message_at DESC, id
      LIMIT ${limit} OFFSET ${offset}
    `
    const counted = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM platform.chat_sessions
      WHERE htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL})
        AND (${kind}::text IS NULL OR workflow_kind = ${kind})
        AND (${status}::text IS NULL OR status = ${status})
    `
    return {
      items: rows.map((r) => ({ ...mapSession(r), lastMessage: r.last_role && r.last_content !== null ? { role: r.last_role, content: r.last_content } : null })),
      total: Number(counted[0]?.n ?? 0),
    }
  }

  async getCareSession(htxCode: string, sessionId: string): Promise<CareSessionDetail | null> {
    const sessions = await prisma.$queryRaw<SessionDbRow[]>`
      SELECT ${SESSION_COLUMNS} FROM platform.chat_sessions
      WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL})
    `
    if (!sessions[0]) return null
    const rows = await prisma.$queryRaw<MessageDbRow[]>`
      SELECT id, session_id::text AS session_id, htx_code, turn_index, role, content, intent, created_at
      FROM platform.chat_messages
      WHERE htx_code = ${htxCode} AND session_id = ${sessionId}::uuid
      ORDER BY turn_index DESC
      LIMIT 200
    `
    return { session: mapSession(sessions[0]), messages: rows.reverse().map(mapMessage) }
  }

  async handOff(htxCode: string, sessionId: string, assignedTo: string | null, reason: HandoffReason): Promise<ChatSession | null> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<SessionDbRow[]>`
        UPDATE platform.chat_sessions
        SET status = 'handed_off', assigned_to = ${assignedTo}, handed_off_at = now(), updated_at = now(),
          handoff_reason = CASE WHEN status = 'open' THEN ${reason} ELSE handoff_reason END
        WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL})
          AND (status = 'open' OR (status = 'handed_off' AND assigned_to IS NULL AND ${assignedTo}::text IS NOT NULL))
        RETURNING ${SESSION_COLUMNS}
      `
      if (!rows[0]) return null
      await emitEvent(tx, {
        topic: 'chat.session.handed_off',
        htxCode,
        subject: sessionId,
        payload: { session_id: sessionId, assigned_to: assignedTo, reason: rows[0].handoff_reason },
      })
      return mapSession(rows[0])
    })
  }

  async release(htxCode: string, sessionId: string): Promise<ChatSession | null> {
    const rows = await prisma.$queryRaw<SessionDbRow[]>`
      UPDATE platform.chat_sessions s
      SET status = 'open', assigned_to = NULL, handed_off_at = NULL, handoff_reason = NULL, updated_at = now()
      WHERE s.id = ${sessionId}::uuid AND s.htx_code = ${htxCode} AND s.workflow_kind IN (${CARE_KINDS_SQL})
        AND s.status = 'handed_off'
        AND NOT EXISTS (
          SELECT 1 FROM platform.chat_sessions o
          WHERE o.htx_code = s.htx_code AND o.channel = s.channel AND o.external_user_id = s.external_user_id
            AND o.workflow_kind = s.workflow_kind AND o.status = 'open'
        )
      RETURNING ${SESSION_COLUMNS}
    `
    return rows[0] ? mapSession(rows[0]) : null
  }

  async closeCareSession(htxCode: string, sessionId: string): Promise<ChatSession | null> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<SessionDbRow[]>`
        UPDATE platform.chat_sessions
        SET status = 'closed', active_flow = NULL, active_step = NULL, updated_at = now()
        WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND workflow_kind IN (${CARE_KINDS_SQL})
          AND status IN ('open', 'handed_off')
        RETURNING ${SESSION_COLUMNS}
      `
      if (rows[0]) await closeTasksForSessions(tx, htxCode, [sessionId])
      return rows[0] ? mapSession(rows[0]) : null
    })
  }

  async optOutCustomer(htxCode: string, channel: ChatSessionChannel, externalUserId: string): Promise<number> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE platform.chat_sessions
        SET care_opt_out = true, updated_at = now(),
            status = CASE WHEN status IN ('open', 'handed_off') THEN 'closed' ELSE status END,
            active_flow = CASE WHEN status IN ('open', 'handed_off') THEN NULL ELSE active_flow END,
            active_step = CASE WHEN status IN ('open', 'handed_off') THEN NULL ELSE active_step END
        WHERE htx_code = ${htxCode} AND channel = ${channel} AND external_user_id = ${externalUserId}
          AND workflow_kind IN (${CARE_KINDS_SQL})
        RETURNING id::text AS id
      `
      // Sessions that were already closed have no unfinished task, so closing for every matched id is safe.
      await closeTasksForSessions(tx, htxCode, rows.map((r) => r.id))
      return rows.length
    })
  }

  async notifyIdleSessions(htxCode: string, idleBefore: Date): Promise<number> {
    return prisma.$transaction(async (tx) => {
      // Marking and emitting share one transaction: a session is notified exactly when its event exists, once per waiting episode.
      const due = await tx.$queryRaw<{ id: string; channel: ChatSessionChannel }[]>`
        UPDATE platform.chat_sessions s
        SET idle_notified_at = now()
        WHERE s.htx_code = ${htxCode} AND s.workflow_kind IN (${CARE_KINDS_SQL})
          AND s.status IN ('open', 'handed_off')
          AND s.last_customer_at IS NOT NULL AND s.last_customer_at <= ${idleBefore}
          AND s.idle_notified_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM platform.chat_messages m
            WHERE m.session_id = s.id AND m.role IN ('assistant', 'staff') AND m.created_at > s.last_customer_at
          )
        RETURNING s.id::text AS id, s.channel
      `
      await emitEvents(tx, {
        topic: 'chat.session.idle',
        htxCode,
        rows: due.map((d) => ({ subject: d.id, payload: { session_id: d.id, channel: d.channel } })),
      })
      return due.length
    })
  }
}
