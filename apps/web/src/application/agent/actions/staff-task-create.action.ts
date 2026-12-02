// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { DomainError } from '@/domain/errors'
import { parseAssigneeRef } from '@/domain/agent/staff-assignee'
import { KeycloakAdminAdapter } from '@/infrastructure/db/auth/keycloak-admin.adapter'
import { PrismaStaffSyncRepository } from '@/infrastructure/db/agent/PrismaStaffSyncRepository'
import { PostgresStaffTaskRepository } from '@/infrastructure/db/agent/PostgresStaffTaskRepository'
import { PrismaNotificationRepository } from '@/infrastructure/db/notification/prisma-notification-repository'
import { StaffAssigneeDirectory } from '../staff/StaffAssigneeDirectory'
import type { ActionDefinition } from '../action-catalog'
import { isRealDay } from '../campaign/vn-day'
import { isEvidenceStale } from './journal-evidence'

/** The result `state` that moves the proposal to `sent_to_staff_app` instead of `executed`. */
export const WAITING_FOR_STAFF_APP = 'waiting_for_staff_app'

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const staffTaskPayloadSchema = z.object({
  title_vi: z.string().min(1).max(120),
  note_vi: z.string().max(500).optional(),
  parcel_id: z.string().min(1).optional(),
  due_date: z.string().regex(DAY_RE).refine(isRealDay, 'real date'),
  assignee_ref: z.string().min(1).max(64),
  assignee_name: z.string().min(1).max(80).optional(),
  source: z
    .object({ kind: z.string().min(1).max(64), proposal_id: z.string().min(1).optional(), session_id: z.string().uuid().optional() })
    .strict()
    .refine((s) => !(s.proposal_id && s.session_id), 'one source id'),
}).strict()

export type StaffTaskCreatePayload = z.infer<typeof staffTaskPayloadSchema>

function viDate(day: string): string {
  const [y, m, d] = day.split('-')
  return `${d}/${m}/${y}`
}

export const SOURCE_CLOSED_MESSAGE = 'Phiên khách đã đóng, không cần giao việc nữa.'
const GONE_ROSTER_MESSAGE = 'Người nhận việc không còn trong danh sách nhân sự đang làm. Chọn người khác rồi duyệt lại.'
const GONE_USER_MESSAGE = 'Người nhận việc không còn là cán bộ đang hoạt động. Chọn người khác rồi duyệt lại.'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A task row (contract C4). A roster assignee waits for the staff app: it pulls the task and acknowledges it, which is when
 * the proposal becomes `executed`. A web user (`user:<id>`) gets it at once, with a notification.
 */
export const staffTaskCreateAction: ActionDefinition<StaffTaskCreatePayload> = {
  kind: 'staff.task.create',
  titleVi: 'Giao việc cho nhân sự',
  risk: 'medium',
  approverRoles: ['manager'],
  origins: ['agent'],
  autonomy: 'auto',
  channels: ['web', 'telegram'],
  payloadSchema: staffTaskPayloadSchema,
  editableFields: ['assignee_ref', 'due_date', 'note_vi'],
  humanOnlyFields: ['note_vi'],
  subjectTable: null,
  repeatAfterHours: 24,
  expiresAfterHours: 24,
  preview(payload) {
    const lines = [payload.title_vi, `Hạn: ${viDate(payload.due_date)}`]
    lines.push(`Người nhận: ${payload.assignee_name ?? payload.assignee_ref}`)
    if (payload.note_vi) lines.push(payload.note_vi)
    return lines
  },
  subjects(payload) {
    if (payload.source.session_id) return [`session:${payload.source.session_id}`]
    return payload.source.proposal_id ? [payload.source.proposal_id] : []
  },
  async isStale(payload, evidence, ctx) {
    const sessionId = payload.source.session_id
    // Keycloak down must leave the proposal open (check_unavailable), not fail it later as "assignee gone".
    if (parseAssigneeRef(payload.assignee_ref).kind === 'user') {
      await new StaffAssigneeDirectory(new KeycloakAdminAdapter(), new PrismaStaffSyncRepository()).usersStrict(ctx.htxCode)
    }
    if (sessionId && !(await new PostgresStaffTaskRepository().isSourceSessionHandedOff(ctx.htxCode, sessionId))) return SOURCE_CLOSED_MESSAGE
    return isEvidenceStale(evidence, ctx.htxCode, ctx.loaders)
  },
  async execute(payload, approver, ctx) {
    const assignee = parseAssigneeRef(payload.assignee_ref)
    // The roster or the team may have changed since the agent proposed; only an active assignee can take a task.
    let name = payload.assignee_name ?? payload.assignee_ref
    if (assignee.kind === 'roster') {
      if (!(await new PrismaStaffSyncRepository().isActive(approver.htxCode, assignee.ref))) throw new DomainError(GONE_ROSTER_MESSAGE)
    } else {
      const staff = new PrismaStaffSyncRepository()
      const found = (await new StaffAssigneeDirectory(new KeycloakAdminAdapter(), staff).usersStrict(approver.htxCode)).find((a) => a.ref === payload.assignee_ref)
      if (!found) throw new DomainError(GONE_USER_MESSAGE)
      name = found.name
    }
    if (!ctx?.proposalId) throw new Error('staff.task.create needs the proposal id')
    const outcome = await new PostgresStaffTaskRepository().createFromApproval({
      htxCode: approver.htxCode,
      proposalId: ctx.proposalId,
      titleVi: payload.title_vi,
      noteVi: payload.note_vi ?? null,
      dueDate: payload.due_date,
      assigneeKind: assignee.kind,
      assigneeRef: assignee.ref,
      assigneeName: name,
      sourceKind: payload.source.kind,
      sourceSessionId: payload.source.session_id ?? null,
      sourceProposalId: payload.source.proposal_id && UUID_RE.test(payload.source.proposal_id) ? payload.source.proposal_id : null,
    })
    if (outcome === 'source_closed') throw new DomainError(SOURCE_CLOSED_MESSAGE)
    if (assignee.kind === 'roster') return { state: WAITING_FOR_STAFF_APP }
    await notifyAssignee(assignee.ref, payload.title_vi, approver.htxCode)
    return { assignee: payload.assignee_ref }
  },
}

/** The new-task notice goes through the in-app notification path (which also reaches a linked Telegram); it never fails the approval. */
async function notifyAssignee(userId: string, title: string, htxCode: string): Promise<void> {
  try {
    await new PrismaNotificationRepository().notifyRecipients([userId], { type: 'SYSTEM', title: `Anh/chị có việc mới: ${title}`, body: 'Mở mục Việc của tôi để xem chi tiết.' }, { htxCode })
  } catch (error) {
    console.error('[staff.task.create] new-task notification failed', error)
  }
}
