// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AssigneeKind } from '../staff-assignee'

export type StaffTaskStatus = 'open' | 'in_progress' | 'done'

export interface StaffTask {
  id: string
  titleVi: string
  noteVi: string | null
  dueDate: string
  assigneeKind: AssigneeKind
  assigneeRef: string
  assigneeName: string
  status: StaffTaskStatus
  sourceKind: string
  sourceSessionId: string | null
  createdAt: Date
}

export interface NewStaffTask {
  htxCode: string
  proposalId: string
  titleVi: string
  noteVi: string | null
  dueDate: string
  assigneeKind: AssigneeKind
  /** The column form: a web user id bare, a staff_ref as is. */
  assigneeRef: string
  assigneeName: string
  sourceKind: string
  sourceSessionId: string | null
  sourceProposalId: string | null
}

export type CreateTaskOutcome = 'created' | 'source_closed'

export interface StaffTaskFilter {
  /** Only tasks of this web user; omitted means the whole cooperative. */
  assigneeUserId?: string
  statuses: readonly StaffTaskStatus[]
  limit?: number
}

/** The web's side of platform.staff_tasks (the staff app's side is StaffSyncRepository). `actor` lands in the row audit; each transition and reassign also records `staff.task.started|done|reassigned`. Always one cooperative. */
export interface StaffTaskRepository {
  /** Inserts the row in the same transaction that checks the source session is still `handed_off`; repeating a proposal is a no-op. */
  createFromApproval(task: NewStaffTask): Promise<CreateTaskOutcome>
  /** Whether the session of a care source is still handed off (an A8 proposal is stale otherwise). */
  isSourceSessionHandedOff(htxCode: string, sessionId: string): Promise<boolean>
  /** Open and in-progress tasks per assignee, keyed `<kind>:<ref>` in the column form. */
  openCountByAssignee(htxCode: string): Promise<Map<string, number>>
  /** The web user's own tasks that are still `open` (the menu badge). */
  openCountForUser(htxCode: string, userId: string): Promise<number>
  list(htxCode: string, filter: StaffTaskFilter): Promise<StaffTask[]>
  /** One task of this cooperative, or null. */
  find(htxCode: string, id: string): Promise<StaffTask | null>
  /** Moves to `in_progress` or `done`; null when the task is not of this cooperative, and a ConflictError for a forbidden move. `onlyAssignee` puts the owner check in the UPDATE itself (a ForbiddenError when the row is not that web user's, even if it changed hands after the caller looked). */
  transition(htxCode: string, id: string, to: 'in_progress' | 'done', actor: string, onlyAssignee?: string): Promise<StaffTask | null>
  /** Gives a task that is not done to another assignee; same null and ConflictError as `transition`. */
  reassign(htxCode: string, id: string, to: { kind: AssigneeKind; ref: string; name: string }, actor: string): Promise<StaffTask | null>
}
