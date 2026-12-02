// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { StaffTaskService } from '@/application/agent/staff/StaffTaskService'
import { ConflictError, ForbiddenError, NotFoundError, PolicyCheckUnavailableError, UnprocessableError } from '@/domain/errors'
import type { StaffTask } from '@/domain/agent/ports/StaffTaskRepository'

const task = (o: Partial<StaffTask> = {}): StaffTask => ({
  id: 't1', titleVi: 'Gọi lại khách', noteVi: null, dueDate: '2026-12-03', assigneeKind: 'user', assigneeRef: 'u1', assigneeName: 'An',
  status: 'open', sourceKind: 'care.handoff', sourceSessionId: 's1', createdAt: new Date('2026-12-02T01:00:00Z'), ...o,
})
const officer = { userId: 'u1', role: 'officer' as const, htxCode: 'TC' }
const manager = { userId: 'm1', role: 'manager' as const, htxCode: 'TC' }

function build() {
  const repo = { list: jest.fn().mockResolvedValue([]), find: jest.fn(), transition: jest.fn(), reassign: jest.fn() }
  const directory = { usersStrict: jest.fn().mockResolvedValue([{ kind: 'user', ref: 'user:u2', name: 'Bình' }]) }
  return { repo, directory, service: new StaffTaskService(repo as never, directory as never) }
}

describe('StaffTaskService', () => {
  test('mine filters by the viewer user id, so roster tasks never appear', async () => {
    const { repo, service } = build()
    await service.list(officer, 'mine', ['open'])
    expect(repo.list).toHaveBeenCalledWith('TC', { assigneeUserId: 'u1', statuses: ['open'] })
  })

  test('all is for managers only and covers the whole cooperative', async () => {
    const { repo, service } = build()
    await expect(service.list(officer, 'all', ['open'])).rejects.toBeInstanceOf(ForbiddenError)
    await service.list(manager, 'all', ['open'])
    expect(repo.list).toHaveBeenCalledWith('TC', { statuses: ['open'] })
  })

  test('the view carries the assignee in ref form and the conversation link of the viewer role', async () => {
    const { repo, service } = build()
    repo.list.mockResolvedValue([task(), task({ id: 't2', assigneeKind: 'roster', assigneeRef: 'R1', sourceSessionId: null })])
    const [a, b] = await service.list(manager, 'all', ['open'])
    expect(a).toMatchObject({ assignee_ref: 'user:u1', conversation_href: '/manager/conversations/s1', due_date: '2026-12-03' })
    expect(b).toMatchObject({ assignee_ref: 'R1', conversation_href: null })
  })

  test('an unknown task id is a 404 (not found in this cooperative)', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(null)
    await expect(service.act(officer, 't9', 'done')).rejects.toBeInstanceOf(NotFoundError)
    expect(repo.transition).not.toHaveBeenCalled()
  })

  test('an officer cannot act on another user task or a roster task, and nothing changes', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValueOnce(task({ assigneeRef: 'u9' })).mockResolvedValueOnce(task({ assigneeKind: 'roster', assigneeRef: 'u1' }))
    await expect(service.act(officer, 't1', 'start')).rejects.toBeInstanceOf(ForbiddenError)
    await expect(service.act(officer, 't1', 'done')).rejects.toBeInstanceOf(ForbiddenError)
    expect(repo.transition).not.toHaveBeenCalled()
  })

  test('an officer starts and finishes their own task; a manager finishes a roster task', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(task())
    repo.transition.mockResolvedValue(task({ status: 'in_progress' }))
    await service.act(officer, 't1', 'start')
    expect(repo.transition).toHaveBeenLastCalledWith('TC', 't1', 'in_progress', 'user:u1', 'u1')
    repo.find.mockResolvedValue(task({ assigneeKind: 'roster', assigneeRef: 'R1' }))
    await service.act(manager, 't1', 'done')
    expect(repo.transition).toHaveBeenLastCalledWith('TC', 't1', 'done', 'user:m1', undefined)
  })

  test('Bắt đầu is for the assignee alone: a manager cannot start a roster task or another person task', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValueOnce(task({ assigneeKind: 'roster', assigneeRef: 'R1' })).mockResolvedValueOnce(task({ assigneeRef: 'u9' }))
    await expect(service.act(manager, 't1', 'start')).rejects.toBeInstanceOf(ForbiddenError)
    await expect(service.act(manager, 't1', 'start')).rejects.toBeInstanceOf(ForbiddenError)
    expect(repo.transition).not.toHaveBeenCalled()
    repo.find.mockResolvedValue(task({ assigneeRef: 'm1' }))
    repo.transition.mockResolvedValue(task({ status: 'in_progress' }))
    await service.act(manager, 't1', 'start')
    expect(repo.transition).toHaveBeenLastCalledWith('TC', 't1', 'in_progress', 'user:m1', 'm1')
  })

  test('an officer done passes the owner guard to the update, so a task that changed hands cannot succeed', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(task())
    repo.transition.mockRejectedValue(new ForbiddenError('x'))
    await expect(service.act(officer, 't1', 'done')).rejects.toBeInstanceOf(ForbiddenError)
    expect(repo.transition).toHaveBeenCalledWith('TC', 't1', 'done', 'user:u1', 'u1')
  })

  test('a forbidden transition surfaces as the repository conflict', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(task({ status: 'done' }))
    repo.transition.mockRejectedValue(new ConflictError('STAFF_TASK_TRANSITION', 'x'))
    await expect(service.act(officer, 't1', 'start')).rejects.toMatchObject({ code: 'STAFF_TASK_TRANSITION' })
  })

  test('reassign is manager only', async () => {
    const { repo, service } = build()
    await expect(service.reassign(officer, 't1', 'user:u2')).rejects.toBeInstanceOf(ForbiddenError)
    expect(repo.find).not.toHaveBeenCalled()
  })

  test('reassign to a verified user passes the directory name to the repository', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(task({ assigneeKind: 'roster', assigneeRef: 'R1' }))
    repo.reassign.mockResolvedValue(task({ assigneeRef: 'u2' }))
    await service.reassign(manager, 't1', 'user:u2')
    expect(repo.reassign).toHaveBeenCalledWith('TC', 't1', { kind: 'user', ref: 'u2', name: 'Bình' }, 'user:m1')
  })

  test.each(['user:nobody', 'R-staff-1', ''])('reassign to %p is 422 and changes nothing', async (ref) => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(task())
    await expect(service.reassign(manager, 't1', ref)).rejects.toBeInstanceOf(UnprocessableError)
    expect(repo.reassign).not.toHaveBeenCalled()
  })

  test('reassign of a task of another cooperative is a 404', async () => {
    const { repo, service } = build()
    repo.find.mockResolvedValue(null)
    await expect(service.reassign(manager, 't1', 'user:u2')).rejects.toBeInstanceOf(NotFoundError)
  })

  test('reassign with Keycloak down is a 503 error, not an accepted unverified user', async () => {
    const { repo, directory, service } = build()
    repo.find.mockResolvedValue(task())
    directory.usersStrict.mockRejectedValue(new PolicyCheckUnavailableError())
    await expect(service.reassign(manager, 't1', 'user:u2')).rejects.toMatchObject({ code: 'POLICY_CHECK_UNAVAILABLE', message: expect.stringContaining('danh sách cán bộ') })
    expect(repo.reassign).not.toHaveBeenCalled()
  })
})
