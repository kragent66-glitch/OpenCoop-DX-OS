// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { Prisma } from '@prisma/client'
import type {
  CreateTaskOutcome,
  NewStaffTask,
  StaffTask,
  StaffTaskFilter,
  StaffTaskRepository,
  StaffTaskStatus,
} from '@/domain/agent/ports/StaffTaskRepository'
import { ConflictError, ForbiddenError } from '@/domain/errors'
import { prisma } from '@/infrastructure/db/prisma.client'
import type { AssigneeKind } from '@/domain/agent/staff-assignee'

const LIST_LIMIT = 200

type TaskRow = {
  id: string
  title_vi: string
  note_vi: string | null
  due_date: string
  assignee_kind: AssigneeKind
  assignee_ref: string
  assignee_name: string
  status: StaffTaskStatus
  source_kind: string
  source_session_id: string | null
  created_at: Date
}

const COLUMNS = Prisma.raw(`
  id::text AS id, title_vi, note_vi, to_char(due_date, 'YYYY-MM-DD') AS due_date, assignee_kind, assignee_ref, assignee_name,
  status, source_kind, source_session_id::text AS source_session_id, created_at`)

const toTask = (r: TaskRow): StaffTask => ({
  id: r.id, titleVi: r.title_vi, noteVi: r.note_vi, dueDate: r.due_date, assigneeKind: r.assignee_kind, assigneeRef: r.assignee_ref,
  assigneeName: r.assignee_name, status: r.status, sourceKind: r.source_kind, sourceSessionId: r.source_session_id, createdAt: r.created_at,
})

/** Closes the unfinished tasks of sessions that just closed, in the transaction that closed them (spec 5.7); a null cooperative covers erasure across cooperatives. */
export async function closeTasksForSessions(tx: Prisma.TransactionClient, htxCode: string | null, sessionIds: string[]): Promise<void> {
  if (!sessionIds.length) return
  await tx.$executeRaw`
    UPDATE platform.staff_tasks
    SET status = 'done', closed_reason = 'source_closed', done_at = now(), updated_at = now()
    WHERE (${htxCode}::text IS NULL OR htx_code = ${htxCode}) AND source_session_id = ANY(${sessionIds}::uuid[]) AND status <> 'done'
  `
}

const isGuardError = (e: unknown): boolean => (e as { meta?: { code?: string } })?.meta?.code === 'DX409' || /DX409/.test(String((e as Error)?.message))

export class PostgresStaffTaskRepository implements StaffTaskRepository {
  async createFromApproval(task: NewStaffTask): Promise<CreateTaskOutcome> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', 'system:staff-task', true)`
      if (task.sourceSessionId) {
        // FOR SHARE makes a concurrent close wait for this insert, or this check see the close.
        const rows = await tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM platform.chat_sessions
          WHERE id = ${task.sourceSessionId}::uuid AND htx_code = ${task.htxCode} FOR SHARE
        `
        if (rows[0]?.status !== 'handed_off') return 'source_closed'
      }
      // A roster task shows the roster's own name; the payload's name is only the fallback.
      await tx.$executeRaw`
        INSERT INTO platform.staff_tasks (htx_code, title_vi, note_vi, due_date, assignee_kind, assignee_ref, assignee_name,
                                          source_kind, source_session_id, source_proposal_id, proposal_id)
        VALUES (${task.htxCode}, ${task.titleVi}, ${task.noteVi}, ${task.dueDate}::date, ${task.assigneeKind}, ${task.assigneeRef},
                COALESCE((SELECT left(name, 80) FROM platform.staff_roster
                          WHERE htx_code = ${task.htxCode} AND staff_ref = ${task.assigneeRef} AND ${task.assigneeKind} = 'roster'),
                         left(${task.assigneeName}, 80)),
                ${task.sourceKind}, ${task.sourceSessionId}::uuid, ${task.sourceProposalId}::uuid, ${task.proposalId}::uuid)
        ON CONFLICT (proposal_id) DO NOTHING
      `
      return 'created'
    })
  }

  async isSourceSessionHandedOff(htxCode: string, sessionId: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM platform.chat_sessions WHERE id = ${sessionId}::uuid AND htx_code = ${htxCode} AND status = 'handed_off'
      ) AS ok
    `
    return rows[0]?.ok === true
  }

  async openCountByAssignee(htxCode: string): Promise<Map<string, number>> {
    const rows = await prisma.$queryRaw<{ kind: string; ref: string; n: number }[]>`
      SELECT t.assignee_kind AS kind, t.assignee_ref AS ref, count(*)::int AS n
      FROM platform.staff_tasks t
      LEFT JOIN platform.agent_proposals p ON p.id = t.proposal_id
      WHERE t.htx_code = ${htxCode} AND t.status <> 'done'
        -- a roster task whose proposal expired or was dropped while waiting is dead for the staff app
        AND (t.assignee_kind = 'user' OR t.external_ref IS NOT NULL OR (p.status = 'sent_to_staff_app' AND p.expires_at > now()))
      GROUP BY t.assignee_kind, t.assignee_ref
    `
    return new Map(rows.map((r) => [`${r.kind}:${r.ref}`, r.n]))
  }

  async openCountForUser(htxCode: string, userId: string): Promise<number> {
    const rows = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM platform.staff_tasks
      WHERE htx_code = ${htxCode} AND status = 'open' AND assignee_kind = 'user' AND assignee_ref = ${userId}
    `
    return rows[0]?.n ?? 0
  }

  async list(htxCode: string, filter: StaffTaskFilter): Promise<StaffTask[]> {
    const limit = Math.min(filter.limit ?? LIST_LIMIT, LIST_LIMIT)
    // A done-only list shows the latest finished work first, so it is still visible inside the limit.
    const doneOnly = filter.statuses.length > 0 && filter.statuses.every((s) => s === 'done')
    const order = doneOnly ? Prisma.sql`done_at DESC NULLS LAST, id ASC` : Prisma.sql`due_date ASC, created_at ASC, id ASC`
    const rows = await prisma.$queryRaw<TaskRow[]>`
      SELECT ${COLUMNS} FROM platform.staff_tasks
      WHERE htx_code = ${htxCode} AND status = ANY(${[...filter.statuses]}::text[])
        AND (${filter.assigneeUserId ?? null}::text IS NULL OR (assignee_kind = 'user' AND assignee_ref = ${filter.assigneeUserId ?? null}))
      ORDER BY ${order}
      LIMIT ${limit}
    `
    return rows.map(toTask)
  }

  async find(htxCode: string, id: string): Promise<StaffTask | null> {
    const rows = await prisma.$queryRaw<TaskRow[]>`SELECT ${COLUMNS} FROM platform.staff_tasks WHERE id = ${id}::uuid AND htx_code = ${htxCode}`
    return rows[0] ? toTask(rows[0]) : null
  }

  async transition(htxCode: string, id: string, to: 'in_progress' | 'done', actor: string, onlyAssignee?: string): Promise<StaffTask | null> {
    const from = to === 'done' ? ['open', 'in_progress'] : ['open']
    const owner = onlyAssignee ?? null
    return this.write(htxCode, id, actor, to === 'done' ? 'staff.task.done' : 'staff.task.started', async (tx) => {
      const set =
        to === 'done'
          ? Prisma.sql`status = 'done', closed_reason = 'done', done_at = now()`
          : Prisma.sql`status = 'in_progress', started_at = now()`
      return tx.$queryRaw<TaskRow[]>`
        UPDATE platform.staff_tasks SET ${set}, updated_at = now()
        WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status = ANY(${from}::text[])
          AND (${owner}::text IS NULL OR (assignee_kind = 'user' AND assignee_ref = ${owner}))
        RETURNING ${COLUMNS}
      `
    }, owner)
  }

  async reassign(htxCode: string, id: string, to: { kind: AssigneeKind; ref: string; name: string }, actor: string): Promise<StaffTask | null> {
    return this.write(htxCode, id, actor, 'staff.task.reassigned', (tx) =>
      tx.$queryRaw<TaskRow[]>`
        UPDATE platform.staff_tasks
        SET assignee_kind = ${to.kind}, assignee_ref = ${to.ref}, assignee_name = ${to.name.slice(0, 80)}, updated_at = now()
        WHERE id = ${id}::uuid AND htx_code = ${htxCode} AND status <> 'done'
        RETURNING ${COLUMNS}
      `
    )
  }

  /** Runs one guarded UPDATE and its audit event; no row means the task is of another cooperative (null) or the move is forbidden (409). */
  private async write(htxCode: string, id: string, actor: string, auditAction: string, update: (tx: Prisma.TransactionClient) => Promise<TaskRow[]>, owner: string | null = null): Promise<StaffTask | null> {
    try {
      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
        const rows = await update(tx)
        // The audit event is written with the change or not at all; details hold ids, never text.
        if (rows[0]) await tx.$executeRaw`SELECT audit.record_event('web', ${auditAction}, ${id}, ${JSON.stringify({ actor, task_id: id })}::jsonb)`
        return rows
      })
      if (updated[0]) return toTask(updated[0])
    } catch (e) {
      if (!isGuardError(e)) throw e
    }
    const found = await prisma.$queryRaw<{ mine: boolean }[]>`
      SELECT (assignee_kind = 'user' AND assignee_ref = ${owner}::text) AS mine FROM platform.staff_tasks WHERE id = ${id}::uuid AND htx_code = ${htxCode}
    `
    if (!found[0]) return null
    if (owner !== null && !found[0].mine) throw new ForbiddenError('Việc này không còn là việc của bạn.')
    throw new ConflictError('STAFF_TASK_TRANSITION', 'Việc này không chuyển được sang trạng thái đó.')
  }
}
