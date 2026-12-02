// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { Prisma } from '@prisma/client'
import type {
  CreateProposalRecord,
  ExecutionAuditMeta,
  ProposalDecisionRecord,
  ProposalFilter,
  ProposalRepository,
} from '@/domain/agent/ports/ProposalRepository'
import type { StoredPolicy } from '@/domain/agent/policy'
import type {
  DecisionChannel,
  Evidence,
  Origin,
  Proposal,
  ProposalStatus,
  Risk,
} from '@/domain/agent/proposal'
import { prisma } from '@/infrastructure/db/prisma.client'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'
import { WAITING_FOR_STAFF_APP } from '@/application/agent/actions/staff-task-create.action'

type ProposalRow = {
  id: string
  htx_code: string
  run_id: string | null
  agent: string
  kind: string
  payload: Record<string, unknown>
  reason_vi: string
  evidence: Evidence
  confidence: number | null
  risk: Risk
  status: ProposalStatus
  origin: Origin
  requested_by: string | null
  dedupe_key: string
  created_at: Date
  expires_at: Date
  decided_by: string | null
  decided_by_name: string | null
  decided_at: Date | null
  decision_channel: DecisionChannel | null
  decision_note: string | null
  edited_payload: Record<string, unknown> | null
  executed_at: Date | null
  result: Record<string, unknown> | null
  shadow_auto: boolean | null
  run_at: Date | null
  blocked_by: string | null
  blocked_at: Date | null
  policy: StoredPolicy | null
  requested_by_name: string | null
  requested_by_role: Proposal['requestedByRole']
  reply_channel: Proposal['replyChannel']
  source_ref: string | null
}

function mapProposal(r: ProposalRow): Proposal {
  return {
    id: r.id,
    htxCode: r.htx_code,
    runId: r.run_id,
    agent: r.agent,
    kind: r.kind,
    payload: r.payload,
    reasonVi: r.reason_vi,
    evidence: r.evidence,
    confidence: r.confidence,
    risk: r.risk,
    status: r.status,
    origin: r.origin,
    requestedBy: r.requested_by,
    dedupeKey: r.dedupe_key,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    decidedBy: r.decided_by,
    decidedByName: r.decided_by_name,
    decidedAt: r.decided_at,
    decisionChannel: r.decision_channel,
    decisionNote: r.decision_note,
    editedPayload: r.edited_payload,
    executedAt: r.executed_at,
    result: r.result,
    shadowAuto: r.shadow_auto,
    runAt: r.run_at,
    blockedBy: r.blocked_by,
    blockedAt: r.blocked_at,
    policy: r.policy,
    requestedByName: r.requested_by_name,
    requestedByRole: r.requested_by_role,
    replyChannel: r.reply_channel,
    sourceRef: r.source_ref,
  }
}

function enabledBy(meta?: Pick<ExecutionAuditMeta, 'autopilot'>): { enabled_by?: string } {
  return meta?.autopilot ? { enabled_by: meta.autopilot.enabledBy } : {}
}

function truncateText(value: string, maxLen = 500): string {
  return value.length <= maxLen ? value : `${value.slice(0, maxLen - 3)}...`
}

/** Persistence adapter for `platform.agent_proposals` using parameterized raw queries and audit events. */
function editedFields(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, { before: unknown; after: unknown }> {
  const changed = Object.keys(after).filter((key) => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after[key]))
  return Object.fromEntries(changed.map((key) => [key, { before: before?.[key] ?? null, after: after[key] }]))
}

export class PrismaProposalRepository implements ProposalRepository {
  async create(input: CreateProposalRecord): Promise<{ id: string } | null> {
    const actor = input.requestedBy ? `user:${input.requestedBy}` : `agent:${input.agent}`
    const isJournal = input.kind.startsWith('journal.')
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      // One creation at a time per cooperative, so the subject check below cannot race with another insert.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.htxCode}))`

      const overdue = await tx.$queryRaw<{ id: string }[]>`
        UPDATE platform.agent_proposals
        SET status = 'expired'
        WHERE htx_code = ${input.htxCode}
          AND status = 'proposed'
          AND expires_at <= now()
          AND ((kind = ${input.kind} AND dedupe_key = ${input.dedupeKey})
            OR (${isJournal}::boolean AND kind LIKE 'journal.%' AND subject_ids && ${input.subjects}::text[]))
        RETURNING id::text AS id
      `
      for (const row of overdue) {
        await tx.$executeRaw`
          SELECT audit.record_event('web', 'agent.proposal.expired', ${row.id}, ${JSON.stringify({ actor })}::jsonb)
        `
      }

      const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO platform.agent_proposals (
          htx_code, run_id, agent, kind, payload, reason_vi, evidence, confidence,
          risk, origin, requested_by, dedupe_key, expires_at, subject_ids, shadow_auto, run_at,
          policy, requested_by_name, requested_by_role, reply_channel, source_ref
        )
        SELECT
          ${input.htxCode}, ${input.runId}::uuid, ${input.agent}, ${input.kind},
          ${JSON.stringify(input.payload)}::jsonb, ${input.reasonVi},
          ${JSON.stringify(input.evidence)}::jsonb, ${input.confidence},
          ${input.risk}, ${input.origin}, ${input.requestedBy},
          ${input.dedupeKey}, ${input.expiresAt}, ${input.subjects}::text[],
          ${input.shadowAuto ?? null}::boolean, ${input.runAt ?? null}::timestamptz,
          ${input.policy ? JSON.stringify(input.policy) : null}::jsonb, ${input.requestedByName ?? null},
          ${input.requestedByRole ?? null}, ${input.replyChannel ?? null}, ${input.sourceRef ?? null}
        WHERE NOT (${isJournal}::boolean AND EXISTS (
          SELECT 1 FROM platform.agent_proposals
          WHERE htx_code = ${input.htxCode}
            AND status IN ('proposed', 'approved')
            AND kind LIKE 'journal.%'
            AND subject_ids && ${input.subjects}::text[]
        ))
        -- A draft is one per source message, in any status; creations of a cooperative are serialised by the lock above.
        AND NOT (${input.sourceRef ?? null}::text IS NOT NULL AND EXISTS (
          SELECT 1 FROM platform.agent_proposals
          WHERE htx_code = ${input.htxCode} AND source_ref = ${input.sourceRef ?? null}::text
        ))
        ON CONFLICT (htx_code, kind, dedupe_key) WHERE status IN ('proposed', 'approved')
        DO NOTHING
        RETURNING id::text AS id
      `
      if (!rows.length) return null
      const id = rows[0].id
      const details = {
        actor,
        htx_code: input.htxCode,
        agent: input.agent,
        kind: input.kind,
        origin: input.origin,
        subject_ids: input.subjects,
        evidence_sha256: input.evidence.sha256,
        ...(input.channel ? { channel: input.channel } : {}),
        ...(input.runAt ? { run_at: input.runAt.toISOString() } : {}),
      }
      await tx.$executeRaw`
        SELECT audit.record_event('web', 'agent.proposal.created', ${id}, ${JSON.stringify(details)}::jsonb)
      `
      // Ids and classification only: not the payload, the reason or the evidence.
      await emitEvent(tx, {
        topic: 'core.proposal.created',
        htxCode: input.htxCode,
        subject: id,
        payload: { proposal_id: id, kind: input.kind, agent: input.agent, risk: input.risk, origin: input.origin },
      })
      return { id }
    })
  }

  /** Approved rows that never reached markExecuted or markFailed within ten minutes are failed as interrupted. */
  private async failInterrupted(htxCode: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', 'system:web', true)`
      const rows = await tx.$queryRaw<{ id: string; agent: string; kind: string; subject_ids: string[] }[]>`
        UPDATE platform.agent_proposals
        SET status = 'failed', executed_at = now(), result = ${JSON.stringify({ error: 'interrupted' })}::jsonb
        WHERE htx_code = ${htxCode}
          AND status = 'approved'
          AND executed_at IS NULL
          AND decided_at < now() - interval '10 minutes'
        RETURNING id::text AS id, agent, kind, subject_ids
      `
      for (const row of rows) {
        const details = { actor: 'system:web', agent: row.agent, kind: row.kind, subject_ids: row.subject_ids, error: 'interrupted' }
        await tx.$executeRaw`
          SELECT audit.record_event('web', 'agent.proposal.failed', ${row.id}, ${JSON.stringify(details)}::jsonb)
        `
      }
    })
  }

  async list(htxCode: string, filter: ProposalFilter): Promise<Proposal[]> {
    await this.failInterrupted(htxCode)
    const statuses = filter.statuses && filter.statuses.length > 0 ? filter.statuses : null
    const statusClause = statuses ? Prisma.sql`AND status = ANY(${statuses}::text[])` : Prisma.empty
    const kindClause = filter.kind ? Prisma.sql`AND kind = ${filter.kind}` : Prisma.empty
    const kindsClause = filter.kinds ? Prisma.sql`AND kind = ANY(${filter.kinds}::text[])` : Prisma.empty
    const agentClause = filter.agent ? Prisma.sql`AND agent = ${filter.agent}` : Prisma.empty

    // A proposal past its expiry no longer waits for a decision, even before the create path marks it expired.
    const rows = await prisma.$queryRaw<ProposalRow[]>`
      SELECT id::text AS id, htx_code, run_id::text AS run_id, agent, kind, payload, reason_vi,
             evidence, confidence, risk, status, origin, requested_by, dedupe_key,
             created_at, expires_at, decided_by, decided_by_name, decided_at,
             decision_channel, decision_note, edited_payload, executed_at, result,
             shadow_auto, run_at, blocked_by, blocked_at,
             policy, requested_by_name, requested_by_role, reply_channel, source_ref
      FROM platform.agent_proposals
      WHERE htx_code = ${htxCode} ${statusClause} ${kindClause} ${kindsClause} ${agentClause}
        AND NOT (status = 'proposed' AND expires_at <= now())
      ORDER BY created_at DESC
      LIMIT ${filter.limit}
    `
    return rows.map(mapProposal)
  }

  /** Open proposals of a cooperative, the same set the inbox shows as open. */
  async countOpen(htxCode: string): Promise<number> {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM platform.agent_proposals
      WHERE htx_code = ${htxCode} AND status = 'proposed' AND expires_at > now()
    `
    return rows[0]?.count ?? 0
  }

  async createdSince(htxCode: string, dedupeKey: string, since: Date): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM platform.agent_proposals
        WHERE htx_code = ${htxCode} AND dedupe_key = ${dedupeKey} AND created_at >= ${since}
      ) AS found
    `
    return rows[0]?.found === true
  }

  async findById(htxCode: string, id: string): Promise<Proposal | null> {
    const rows = await prisma.$queryRaw<ProposalRow[]>`
      SELECT id::text AS id, htx_code, run_id::text AS run_id, agent, kind, payload, reason_vi,
             evidence, confidence, risk, status, origin, requested_by, dedupe_key,
             created_at, expires_at, decided_by, decided_by_name, decided_at,
             decision_channel, decision_note, edited_payload, executed_at, result,
             shadow_auto, run_at, blocked_by, blocked_at,
             policy, requested_by_name, requested_by_role, reply_channel, source_ref
      FROM platform.agent_proposals
      WHERE id = ${id}::uuid AND htx_code = ${htxCode}
      LIMIT 1
    `
    return rows[0] ? mapProposal(rows[0]) : null
  }

  async claim(htxCode: string, id: string, decision: ProposalDecisionRecord): Promise<Proposal | null> {
    const actor = decision.autopilot?.actor ?? `user:${decision.userId}`
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      const editedJson = decision.editedPayload ? JSON.stringify(decision.editedPayload) : null
      const rows = await tx.$queryRaw<ProposalRow[]>`
        UPDATE platform.agent_proposals
        SET status = 'approved',
            decided_by = ${decision.userId},
            decided_by_name = ${decision.userName},
            decided_at = now(),
            decision_channel = ${decision.channel},
            decision_note = ${decision.note},
            edited_payload = ${editedJson}::jsonb
        WHERE id = ${id}::uuid
          AND htx_code = ${htxCode}
          AND status = 'proposed'
          AND expires_at > now()
        RETURNING id::text AS id, htx_code, run_id::text AS run_id, agent, kind, payload, reason_vi,
                  evidence, confidence, risk, status, origin, requested_by, dedupe_key,
                  created_at, expires_at, decided_by, decided_by_name, decided_at,
                  decision_channel, decision_note, edited_payload, executed_at, result,
                  shadow_auto, run_at, blocked_by, blocked_at,
             policy, requested_by_name, requested_by_role, reply_channel, source_ref
      `
      if (!rows.length) return null
      const row = rows[0]
      const details = {
        actor,
        role: decision.role,
        kind: row.kind,
        agent: row.agent,
        channel: decision.channel,
        evidence_sha256: row.evidence?.sha256 ?? null,
        ...(decision.autopilot ? { enabled_by: decision.autopilot.enabledBy } : {}),
        ...(decision.policy ? { policy: decision.policy } : {}),
        // A money approval keeps what the approver changed, before and after (verdicts mark a money action).
        ...(decision.policy?.verdicts && decision.editedPayload ? { edited: editedFields(row.payload, decision.editedPayload) } : {}),
      }
      await tx.$executeRaw`
        SELECT audit.record_event('web', 'agent.proposal.approved', ${id}, ${JSON.stringify(details)}::jsonb)
      `
      await emitEvent(tx, {
        topic: 'core.proposal.decided',
        htxCode,
        subject: id,
        payload: { proposal_id: id, kind: row.kind, agent: row.agent, risk: row.risk, decision: 'approved', channel: decision.channel },
      })
      return mapProposal(row)
    })
  }

  async markRejected(htxCode: string, id: string, decision: ProposalDecisionRecord): Promise<Proposal | null> {
    const actor = `user:${decision.userId}`
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      const rows = await tx.$queryRaw<ProposalRow[]>`
        UPDATE platform.agent_proposals
        SET status = 'rejected',
            decided_by = ${decision.userId},
            decided_by_name = ${decision.userName},
            decided_at = now(),
            decision_channel = ${decision.channel},
            decision_note = ${decision.note}
        WHERE id = ${id}::uuid
          AND htx_code = ${htxCode}
          AND status = 'proposed'
        RETURNING id::text AS id, htx_code, run_id::text AS run_id, agent, kind, payload, reason_vi,
                  evidence, confidence, risk, status, origin, requested_by, dedupe_key,
                  created_at, expires_at, decided_by, decided_by_name, decided_at,
                  decision_channel, decision_note, edited_payload, executed_at, result,
                  shadow_auto, run_at, blocked_by, blocked_at,
             policy, requested_by_name, requested_by_role, reply_channel, source_ref
      `
      if (!rows.length) return null
      const row = rows[0]
      const details = {
        actor,
        role: decision.role,
        kind: row.kind,
        agent: row.agent,
        channel: decision.channel,
        note: decision.note ? truncateText(decision.note) : null,
      }
      await tx.$executeRaw`
        SELECT audit.record_event('web', 'agent.proposal.rejected', ${id}, ${JSON.stringify(details)}::jsonb)
      `
      await emitEvent(tx, {
        topic: 'core.proposal.decided',
        htxCode,
        subject: id,
        payload: { proposal_id: id, kind: row.kind, agent: row.agent, risk: row.risk, decision: 'rejected', channel: decision.channel },
      })
      return mapProposal(row)
    })
  }

  async markStale(
    htxCode: string,
    id: string,
    meta?: Pick<ExecutionAuditMeta, 'actorId' | 'autopilot'> & { reasonVi?: string }
  ): Promise<boolean> {
    const actor = meta?.autopilot?.actor ?? (meta?.actorId ? `user:${meta.actorId}` : 'system:web')
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      const count = await tx.$executeRaw`
        UPDATE platform.agent_proposals
        SET status = 'stale',
            result = CASE WHEN ${meta?.reasonVi ?? null}::text IS NULL THEN result
                          ELSE jsonb_build_object('reason_vi', ${meta?.reasonVi ?? null}::text) END
        WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status = 'proposed'
      `
      if (count > 0) {
        await tx.$executeRaw`
          SELECT audit.record_event('web', 'agent.proposal.stale', ${id}, ${JSON.stringify({ actor, ...enabledBy(meta) })}::jsonb)
        `
      }
      return count > 0
    })
  }

  async markExpired(htxCode: string, id: string, meta?: Pick<ExecutionAuditMeta, 'actorId' | 'autopilot'>): Promise<boolean> {
    const actor = meta?.autopilot?.actor ?? (meta?.actorId ? `user:${meta.actorId}` : 'system:web')
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      const count = await tx.$executeRaw`
        UPDATE platform.agent_proposals
        SET status = 'expired'
        WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status = 'proposed'
      `
      if (count > 0) {
        await tx.$executeRaw`
          SELECT audit.record_event('web', 'agent.proposal.expired', ${id}, ${JSON.stringify({ actor, ...enabledBy(meta) })}::jsonb)
        `
      }
      return count > 0
    })
  }

  async markExecuted(id: string, result: Record<string, unknown>, meta?: ExecutionAuditMeta): Promise<void> {
    const actor = meta?.autopilot?.actor ?? (meta?.actorId ? `user:${meta.actorId}` : 'system:web')
    const resultJson = JSON.stringify(result)
    // A staff task is only handed over here; the staff app's acknowledgement is what executes it.
    const waiting = result.state === WAITING_FOR_STAFF_APP
    const status = waiting ? 'sent_to_staff_app' : 'executed'
    const event = `agent.proposal.${status}`
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      await tx.$executeRaw`
        UPDATE platform.agent_proposals
        SET status = ${status}::text, executed_at = CASE WHEN ${waiting}::boolean THEN NULL ELSE now() END, result = ${resultJson}::jsonb
        WHERE id = ${id}::uuid AND status = 'approved'
      `
      const details = { actor, agent: meta?.agent, kind: meta?.kind, subject_ids: meta?.subjectIds, result: truncateText(resultJson), ...enabledBy(meta), ...(meta?.policy ? { policy: meta.policy } : {}) }
      await tx.$executeRaw`
        SELECT audit.record_event('web', ${event}, ${id}, ${JSON.stringify(details)}::jsonb)
      `
    })
  }

  async markFailed(id: string, error: string, meta?: ExecutionAuditMeta): Promise<void> {
    const actor = meta?.autopilot?.actor ?? (meta?.actorId ? `user:${meta.actorId}` : 'system:web')
    const truncated = truncateText(error)
    const resultJson = JSON.stringify({ error: truncated })
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      await tx.$executeRaw`
        UPDATE platform.agent_proposals
        SET status = 'failed', executed_at = now(), result = ${resultJson}::jsonb
        WHERE id = ${id}::uuid AND status = 'approved'
      `
      const details = { actor, agent: meta?.agent, kind: meta?.kind, subject_ids: meta?.subjectIds, error: truncated, ...enabledBy(meta) }
      await tx.$executeRaw`
        SELECT audit.record_event('web', 'agent.proposal.failed', ${id}, ${JSON.stringify(details)}::jsonb)
      `
    })
  }
}
