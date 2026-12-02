// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** Mirrors the JSON of `/api/staff-tasks` (see application/agent/staff/StaffTaskService.ts). */
export type TaskStatus = 'open' | 'in_progress' | 'done'

export interface StaffTaskItem {
  id: string
  title_vi: string
  note_vi: string | null
  due_date: string
  status: TaskStatus
  assignee_ref: string
  assignee_name: string
  source_kind: string
  source_session_id: string | null
  conversation_href: string | null
  created_at: string
}

export interface AssigneeOption {
  ref: string
  name: string
  role?: 'officer' | 'manager'
}
