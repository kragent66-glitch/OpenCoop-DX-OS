// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { StaffTask, StaffTaskRepository, StaffTaskStatus } from '@/domain/agent/ports/StaffTaskRepository'
import { formatAssigneeRef, parseAssigneeRef } from '@/domain/agent/staff-assignee'
import { ForbiddenError, NotFoundError, PolicyCheckUnavailableError, UnprocessableError } from '@/domain/errors'
import { conversationPath } from '@/application/care/conversation-link'
import type { StaffAssigneeDirectory } from './StaffAssigneeDirectory'

export interface TaskViewer {
  userId: string
  role: 'manager' | 'officer'
  htxCode: string
}

export interface StaffTaskView {
  id: string
  title_vi: string
  note_vi: string | null
  due_date: string
  status: StaffTaskStatus
  assignee_ref: string
  assignee_name: string
  source_kind: string
  source_session_id: string | null
  conversation_href: string | null
  created_at: string
}

const NO_USER_MESSAGE = 'Người nhận không có trong danh sách cán bộ có tài khoản web.'

/** The web side of staff tasks: who may see and move which task. The cooperative always comes from the viewer. */
export class StaffTaskService {
  constructor(
    private readonly tasks: Pick<StaffTaskRepository, 'list' | 'find' | 'transition' | 'reassign'>,
    private readonly directory: Pick<StaffAssigneeDirectory, 'usersStrict'>
  ) {}

  /** `mine` is the viewer's own web tasks (never roster ones); `all` is the whole cooperative, for managers. */
  async list(viewer: TaskViewer, scope: 'mine' | 'all', statuses: StaffTaskStatus[]): Promise<StaffTaskView[]> {
    if (scope === 'all' && viewer.role !== 'manager') throw new ForbiddenError('Chỉ trưởng HTX xem được việc của cả HTX.')
    const tasks = await this.tasks.list(viewer.htxCode, scope === 'mine' ? { assigneeUserId: viewer.userId, statuses } : { statuses })
    return tasks.map((t) => this.view(viewer, t))
  }

  async act(viewer: TaskViewer, id: string, action: 'start' | 'done'): Promise<StaffTaskView> {
    const task = await this.tasks.find(viewer.htxCode, id)
    if (!task) throw new NotFoundError('Không tìm thấy việc này.')
    const own = task.assigneeKind === 'user' && task.assigneeRef === viewer.userId
    // Start is for the assignee alone, managers included: a started roster task would drop out of the staff app's list.
    const ownerOnly = action === 'start' || viewer.role !== 'manager'
    if (ownerOnly && !own) throw new ForbiddenError(action === 'start' ? 'Chỉ người được giao mới bắt đầu được việc này.' : 'Đây không phải việc của bạn.')
    const moved = await this.tasks.transition(viewer.htxCode, id, action === 'start' ? 'in_progress' : 'done', `user:${viewer.userId}`, ownerOnly ? viewer.userId : undefined)
    if (!moved) throw new NotFoundError('Không tìm thấy việc này.')
    return this.view(viewer, moved)
  }

  /** Only to a cooperative member with a web account: a roster task is acked by the staff app once, so it cannot be handed back to the roster. */
  async reassign(viewer: TaskViewer, id: string, assigneeRef: string): Promise<StaffTaskView> {
    if (viewer.role !== 'manager') throw new ForbiddenError('Chỉ trưởng HTX giao lại được việc.')
    if (!(await this.tasks.find(viewer.htxCode, id))) throw new NotFoundError('Không tìm thấy việc này.')
    const target = parseAssigneeRef(assigneeRef)
    const users = await this.users(viewer.htxCode)
    const chosen = target.kind === 'user' ? users.find((u) => u.ref === formatAssigneeRef('user', target.ref)) : undefined
    if (!chosen) throw new UnprocessableError('INVALID_ASSIGNEE', NO_USER_MESSAGE)
    const moved = await this.tasks.reassign(viewer.htxCode, id, { kind: 'user', ref: target.ref, name: chosen.name }, `user:${viewer.userId}`)
    if (!moved) throw new NotFoundError('Không tìm thấy việc này.')
    return this.view(viewer, moved)
  }

  /** Who a manager can give a task to: the cooperative's active officers and managers with a web account. */
  async assignees(viewer: TaskViewer): Promise<{ ref: string; name: string; role?: 'officer' | 'manager' }[]> {
    if (viewer.role !== 'manager') throw new ForbiddenError('Chỉ trưởng HTX giao lại được việc.')
    return (await this.users(viewer.htxCode)).map(({ ref, name, role }) => ({ ref, name, role }))
  }

  private async users(htxCode: string) {
    try {
      return await this.directory.usersStrict(htxCode)
    } catch (error) {
      if (error instanceof PolicyCheckUnavailableError) throw new PolicyCheckUnavailableError('Chưa kiểm tra được danh sách cán bộ. Vui lòng thử lại sau.')
      throw error
    }
  }

  private view(viewer: TaskViewer, t: StaffTask): StaffTaskView {
    return {
      id: t.id,
      title_vi: t.titleVi,
      note_vi: t.noteVi,
      due_date: t.dueDate,
      status: t.status,
      assignee_ref: formatAssigneeRef(t.assigneeKind, t.assigneeRef),
      assignee_name: t.assigneeName,
      source_kind: t.sourceKind,
      source_session_id: t.sourceSessionId,
      conversation_href: t.sourceSessionId ? conversationPath(viewer.role, t.sourceSessionId) : null,
      created_at: t.createdAt.toISOString(),
    }
  }
}
