// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { FEEDBACK_ASKED_OP } from '@/domain/workflow-core/ops'
import type { CareSessionFacts, DayDigest, DemandSignals, OutboxEventFacts, WorkflowCoreStore, WorkflowRunKey } from '@/domain/workflow-core/ops'
import { CUSTOMER_CARE_AGENT } from '@/domain/agent/settings'
import { prisma } from '@/infrastructure/db/prisma.client'

const DIGEST_LINES = 5
const DIGEST_LINE_MAX = 110
const TOP = 5
/** Shown for a product turn stored before the name was kept: never the catalogue id. */
const UNKNOWN_PRODUCT = 'sản phẩm không rõ'

/** Raw SQL over `platform.workflow_core_runs` and the care tables; every query is scoped by `htx_code`. */
export class PostgresWorkflowCoreStore implements WorkflowCoreStore {
  async claim(key: WorkflowRunKey): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ op: string }[]>`
      INSERT INTO platform.workflow_core_runs (op, htx_code, subject, day)
      VALUES (${key.op}, ${key.htxCode}, ${key.subject}, ${key.day}::date)
      ON CONFLICT DO NOTHING
      RETURNING op
    `
    return rows.length === 1
  }

  async release(key: WorkflowRunKey): Promise<void> {
    await prisma.$executeRaw`
      DELETE FROM platform.workflow_core_runs
      WHERE op = ${key.op} AND htx_code = ${key.htxCode} AND subject = ${key.subject} AND day = ${key.day}::date
    `
  }

  async careHtxCodes(): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ htx_code: string }[]>`
      SELECT htx_code FROM platform.agent_settings WHERE agent = ${CUSTOMER_CARE_AGENT} AND enabled ORDER BY htx_code
    `
    return rows.map((r) => r.htx_code)
  }

  async careSession(htxCode: string, sessionId: string): Promise<CareSessionFacts | null> {
    const rows = await prisma.$queryRaw<
      { id: string; status: CareSessionFacts['status']; channel: CareSessionFacts['channel']; external_user_id: string; assigned_to: string | null; last_message_at: Date; last_role: CareSessionFacts['lastRole'] }[]
    >`
      SELECT id::text AS id, status, channel, external_user_id, assigned_to, last_message_at,
             (SELECT m.role FROM platform.chat_messages m WHERE m.session_id = chat_sessions.id ORDER BY m.turn_index DESC LIMIT 1) AS last_role
      FROM platform.chat_sessions
      WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND workflow_kind IN ('sales', 'cs')
    `
    const r = rows[0]
    return r ? { id: r.id, status: r.status, channel: r.channel, externalUserId: r.external_user_id, assignedTo: r.assigned_to, lastMessageAt: r.last_message_at, lastRole: r.last_role } : null
  }

  async findEvent(eventId: number): Promise<OutboxEventFacts | null> {
    const rows = await prisma.$queryRaw<{ topic: string; htx_code: string | null; subject: string | null; payload: Record<string, unknown> | null }[]>`
      SELECT topic, htx_code, subject, payload FROM core.outbox WHERE id = ${eventId}::bigint
    `
    const r = rows[0]
    return r ? { topic: r.topic, htxCode: r.htx_code, subject: r.subject, payload: r.payload ?? {} } : null
  }

  async customerOptedOut(htxCode: string, channel: string, externalUserId: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM platform.chat_sessions
      WHERE htx_code = ${htxCode} AND channel = ${channel} AND external_user_id = ${externalUserId} AND care_opt_out LIMIT 1
    `
    return rows.length > 0
  }

  async wasAsked(htxCode: string, sessionId: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM platform.workflow_core_runs WHERE op = ${FEEDBACK_ASKED_OP} AND htx_code = ${htxCode} AND subject = ${sessionId} LIMIT 1
    `
    return rows.length > 0
  }

  async htxName(htxCode: string): Promise<string | null> {
    const rows = await prisma.$queryRaw<{ name: string }[]>`SELECT name FROM htx_profiles WHERE htx_code = ${htxCode} LIMIT 1`
    return rows[0]?.name ?? null
  }

  async memberRoles(htxCode: string, userId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ roles: string[] }[]>`
      SELECT m.roles FROM htx_memberships m JOIN htx_profiles p ON p.id = m.htx_profile_id
      WHERE p.htx_code = ${htxCode} AND m.keycloak_user_id = ${userId} LIMIT 1
    `
    return rows[0]?.roles ?? []
  }

  async dayDigest(htxCode: string, since: Date): Promise<DayDigest> {
    const counts = await prisma.$queryRaw<{ sessions: number; waiting: number }[]>`
      SELECT count(*) FILTER (WHERE last_message_at >= ${since})::int AS sessions,
             count(*) FILTER (WHERE status IN ('open', 'handed_off') AND idle_notified_at IS NOT NULL)::int AS waiting
      FROM platform.chat_sessions WHERE htx_code = ${htxCode} AND workflow_kind IN ('sales', 'cs')
    `
    const parts = await prisma.$queryRaw<{ summary_parts: Record<string, unknown> }[]>`
      SELECT summary_parts FROM platform.chat_sessions
      WHERE htx_code = ${htxCode} AND workflow_kind IN ('sales', 'cs') AND last_message_at >= ${since} AND summary_parts IS NOT NULL
      ORDER BY last_message_at DESC LIMIT ${DIGEST_LINES}
    `
    const lines = parts.map((p) => digestLine(p.summary_parts)).filter((l): l is string => l !== null)
    return { sessions: counts[0]?.sessions ?? 0, waiting: counts[0]?.waiting ?? 0, lines }
  }

  async demandSignals(htxCode: string, since: Date): Promise<DemandSignals> {
    // A13's writer stores `intent`, and when the reply names a product, `product` (the catalogue code, never shown) and `product_name`
    // (the rendered name and pack) on each assistant part (`PostgresCareReplyWriter.send`); customer messages carry no intent.
    // Only the first part of an answer counts, so a three-part answer is one question, not three.
    const products = await prisma.$queryRaw<{ name: string; count: number }[]>`
      SELECT coalesce(nullif(m.intent ->> ${'product_name'}::text, ''), ${UNKNOWN_PRODUCT}) AS name, count(*)::int AS count
      FROM platform.chat_messages m JOIN platform.chat_sessions s ON s.id = m.session_id
      WHERE m.htx_code = ${htxCode} AND s.workflow_kind IN ('sales', 'cs') AND m.role = 'assistant' AND m.created_at >= ${since}
        AND NOT EXISTS (
          SELECT 1 FROM platform.chat_messages p
          WHERE p.session_id = m.session_id AND p.turn_index = m.turn_index - 1 AND p.role = 'assistant' AND p.intent IS NOT NULL
        )
        AND m.intent ->> 'product' IS NOT NULL AND m.intent ->> 'product' <> ''
      GROUP BY 1 ORDER BY count DESC, name LIMIT ${TOP}
    `
    const intents = await prisma.$queryRaw<{ name: string; count: number }[]>`
      SELECT lower(m.intent ->> ${'intent'}::text) AS name, count(*)::int AS count
      FROM platform.chat_messages m JOIN platform.chat_sessions s ON s.id = m.session_id
      WHERE m.htx_code = ${htxCode} AND s.workflow_kind IN ('sales', 'cs') AND m.role = 'assistant' AND m.created_at >= ${since}
        AND NOT EXISTS (
          SELECT 1 FROM platform.chat_messages p
          WHERE p.session_id = m.session_id AND p.turn_index = m.turn_index - 1 AND p.role = 'assistant' AND p.intent IS NOT NULL
        )
        AND m.intent ->> 'intent' IS NOT NULL AND m.intent ->> 'intent' <> ''
      GROUP BY 1 ORDER BY count DESC, name LIMIT ${TOP}
    `
    return { products, intents }
  }
}

/** "topic: request" from the four-part summary; null when the summary has neither. */
export function digestLine(parts: Record<string, unknown>): string | null {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const topic = text(parts.chu_de)
  const request = text(parts.yeu_cau)
  const line = topic && request ? `${topic}: ${request}` : topic || request
  return line ? line.slice(0, DIGEST_LINE_MAX) : null
}
