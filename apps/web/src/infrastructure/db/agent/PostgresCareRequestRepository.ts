// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareRequestRepository, CareRequestRow, CareRequestStatus, ExpiredCareRequest } from '@/domain/agent/ports/CareRequestRepository'
import { CUSTOMER_CARE_AGENT } from '@/domain/agent/settings'
import { prisma } from '@/infrastructure/db/prisma.client'

/** A request is claimed at most this many times, so it can never cycle more often. */
export const CARE_MAX_ATTEMPTS = 3

type CareRequestDbRow = {
  id: string
  htx_code: string
  session_id: string
  text: string
  grounding: Record<string, unknown> | null
  status: CareRequestStatus
  created_at: Date
  claimed_at: Date | null
  finished_at: Date | null
}

function mapRow(row: CareRequestDbRow): CareRequestRow {
  return {
    id: row.id,
    htxCode: row.htx_code,
    sessionId: row.session_id,
    text: row.text,
    grounding: row.grounding ?? {},
    status: row.status,
    createdAt: row.created_at,
    claimedAt: row.claimed_at,
    finishedAt: row.finished_at,
  }
}

/** Raw SQL persistence for `platform.care_requests`, the same lifecycle as `platform.assistant_requests`. */
export class PostgresCareRequestRepository implements CareRequestRepository {
  async isCareEnabled(htxCode: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ enabled: boolean }[]>`
      SELECT enabled FROM platform.agent_settings WHERE htx_code = ${htxCode} AND agent = ${CUSTOMER_CARE_AGENT}
    `
    return rows[0]?.enabled === true
  }

  /** The manager's switch; the audit trigger of `agent_settings` records the row change under `actor`. */
  async setCareEnabled(htxCode: string, enabled: boolean, actor: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      await tx.$executeRaw`
        INSERT INTO platform.agent_settings (htx_code, agent, enabled)
        VALUES (${htxCode}, ${CUSTOMER_CARE_AGENT}, ${enabled})
        ON CONFLICT (htx_code, agent) DO UPDATE SET enabled = EXCLUDED.enabled
        WHERE platform.agent_settings.enabled IS DISTINCT FROM EXCLUDED.enabled
      `
    })
  }

  async enqueue(input: { htxCode: string; sessionId: string; text: string; grounding: Record<string, unknown> }): Promise<string | null> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.care_requests (htx_code, session_id, text, grounding)
      SELECT htx_code, id, ${input.text}, ${JSON.stringify(input.grounding)}::jsonb
      FROM platform.chat_sessions WHERE id = ${input.sessionId}::uuid AND htx_code = ${input.htxCode}
      RETURNING id::text AS id
    `
    return rows[0]?.id ?? null
  }

  async claim(htxCode: string, limit: number, now: Date): Promise<CareRequestRow[]> {
    // Ordered in SQL: created_at has microseconds, a JS Date only milliseconds.
    const rows = await prisma.$queryRaw<CareRequestDbRow[]>`
      WITH claimed AS (
        UPDATE platform.care_requests SET status = 'claimed', claimed_at = ${now}, attempts = attempts + 1
        WHERE id IN (
          SELECT id FROM platform.care_requests
          WHERE htx_code = ${htxCode} AND status = 'pending' AND attempts < ${CARE_MAX_ATTEMPTS}
          ORDER BY created_at, id
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id::text AS id, htx_code, session_id::text AS session_id, text, grounding, status, created_at, claimed_at, finished_at
      )
      SELECT * FROM claimed ORDER BY created_at, id
    `
    return rows.map(mapRow)
  }

  async find(id: string, htxCode: string): Promise<CareRequestRow | null> {
    const rows = await prisma.$queryRaw<CareRequestDbRow[]>`
      SELECT id::text AS id, htx_code, session_id::text AS session_id, text, grounding, status, created_at, claimed_at, finished_at
      FROM platform.care_requests WHERE id = ${id}::uuid AND htx_code = ${htxCode}
    `
    return rows[0] ? mapRow(rows[0]) : null
  }

  async finish(id: string, htxCode: string, status: 'done' | 'failed'): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE platform.care_requests
      SET status = ${status}, finished_at = now(), text = ''
      WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status = 'claimed'
      RETURNING id::text AS id
    `
    return rows.length > 0
  }

  async requeue(id: string, htxCode: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE platform.care_requests SET status = 'pending', claimed_at = NULL, attempts = GREATEST(attempts - 1, 0)
      WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status = 'claimed'
      RETURNING id::text AS id
    `
    return rows.length > 0
  }

  async expireOlderThan(cutoff: Date, htxCode?: string): Promise<ExpiredCareRequest[]> {
    const rows = await prisma.$queryRaw<{ id: string; htx_code: string; session_id: string }[]>`
      UPDATE platform.care_requests
      SET status = 'expired', finished_at = now(), text = ''
      WHERE status IN ('pending', 'claimed') AND created_at < ${cutoff}
        AND (${htxCode ?? null}::text IS NULL OR htx_code = ${htxCode ?? null})
      RETURNING id::text AS id, htx_code, session_id::text AS session_id
    `
    return rows.map((r) => ({ id: r.id, htxCode: r.htx_code, sessionId: r.session_id }))
  }

  async deleteFinishedBefore(htxCode: string, cutoff: Date): Promise<number> {
    const rows = await prisma.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM platform.care_requests
        WHERE htx_code = ${htxCode} AND status IN ('done', 'failed', 'expired') AND finished_at < ${cutoff}
        RETURNING 1
      ) SELECT count(*)::int AS n FROM gone
    `
    return rows[0]?.n ?? 0
  }
}
