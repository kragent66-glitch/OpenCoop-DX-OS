/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET as list } from '@/app/api/staff-tasks/route'
import { POST as start } from '@/app/api/staff-tasks/[id]/start/route'
import { POST as done } from '@/app/api/staff-tasks/[id]/done/route'
import { GET as assignees } from '@/app/api/staff-tasks/assignees/route'
import { POST as reassign } from '@/app/api/staff-tasks/[id]/reassign/route'
import { ConflictError } from '@/domain/errors'
import { requireTenant } from '@/lib/api/tenant'

const repo = { list: jest.fn(), find: jest.fn(), transition: jest.fn(), reassign: jest.fn() }
const listUsersByRole = jest.fn()
const activeRoster = jest.fn()

jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/infrastructure/db/agent/PostgresStaffTaskRepository', () => ({ PostgresStaffTaskRepository: jest.fn(() => repo) }))
jest.mock('@/infrastructure/db/agent/PrismaStaffSyncRepository', () => ({ PrismaStaffSyncRepository: jest.fn(() => ({ activeRoster })) }))
jest.mock('@/infrastructure/db/auth/keycloak-admin.adapter', () => ({ KeycloakAdminAdapter: jest.fn(() => ({ listUsersByRole })) }))

const ID = '3f2b1c2e-8a5d-4c1b-9d57-0c8e8b0a1f11'
const ctx = { params: Promise.resolve({ id: ID }) }
const req = (url: string, body?: unknown) => new Request(`http://web${url}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
const as = (role: string, userId = 'u1', htxCode = 'TC') => (requireTenant as jest.Mock).mockResolvedValue({ userId, role, htxCode, htxProfileId: 'p1' })
const row = (o = {}) => ({
  id: ID, titleVi: 'Gọi lại khách', noteVi: null, dueDate: '2026-12-03', assigneeKind: 'user', assigneeRef: 'u1', assigneeName: 'An',
  status: 'open', sourceKind: 'care.handoff', sourceSessionId: null, createdAt: new Date('2026-12-02T00:00:00Z'), ...o,
})

describe('staff tasks API', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    as('officer')
    activeRoster.mockResolvedValue([{ staffRef: 'R1', name: 'Lan', department: null }])
    // a distinct cooperative per test keeps the directory's process-wide cache from leaking between tests
    listUsersByRole.mockImplementation(async (role: string) =>
      role === 'officer' ? [{ id: 'u2', full_name: 'Bình', is_active: true }, { id: 'u3', full_name: 'Nghỉ', is_active: false }] : [])
  })

  test.each(['farmer', 'accountant'])('refuses the %s role everywhere', async (role) => {
    as(role)
    const res = await Promise.all([list(req('/api/staff-tasks'), {}), start(req('/x', {}), ctx), done(req('/x', {}), ctx), reassign(req('/x', { assignee_ref: 'user:u2' }), ctx)])
    expect(res.map((r) => r.status)).toEqual([403, 403, 403, 403])
    expect(Object.values(repo).every((f) => f.mock.calls.length === 0)).toBe(true)
  })

  test('scope=mine lists only the viewer web tasks, status defaults to open and in progress', async () => {
    repo.list.mockResolvedValue([row()])
    const res = await list(req('/api/staff-tasks'), {})
    expect(repo.list).toHaveBeenCalledWith('TC', { assigneeUserId: 'u1', statuses: ['open', 'in_progress'] })
    expect((await res.json()).tasks[0]).toMatchObject({ id: ID, assignee_ref: 'user:u1', due_date: '2026-12-03', conversation_href: null })
  })

  test('a manager sees the cooperative including roster tasks; an officer asking for all gets 403', async () => {
    as('manager', 'm1')
    repo.list.mockResolvedValue([row({ assigneeKind: 'roster', assigneeRef: 'R1', assigneeName: 'Lan' })])
    const res = await list(req('/api/staff-tasks?scope=all&status=done'), {})
    expect(repo.list).toHaveBeenCalledWith('TC', { statuses: ['done'] })
    expect((await res.json()).tasks[0].assignee_ref).toBe('R1')
    as('officer')
    expect((await list(req('/api/staff-tasks?scope=all'), {})).status).toBe(403)
  })

  test('an unknown status value is a 400', async () => {
    expect((await list(req('/api/staff-tasks?status=nope'), {})).status).toBe(400)
  })

  test('start and done answer 200 with the task', async () => {
    repo.find.mockResolvedValue(row())
    repo.transition.mockResolvedValue(row({ status: 'in_progress' }))
    const res = await start(req('/x', {}), ctx)
    expect(res.status).toBe(200)
    expect((await res.json()).task.status).toBe('in_progress')
    repo.transition.mockResolvedValue(row({ status: 'done' }))
    expect((await done(req('/x', {}), ctx)).status).toBe(200)
    expect(repo.transition).toHaveBeenLastCalledWith('TC', ID, 'done', 'user:u1', 'u1')
  })

  test('a task id of another cooperative is 404 and the lookup used the caller cooperative', async () => {
    as('officer', 'u1', 'ST')
    repo.find.mockResolvedValue(null)
    expect((await start(req('/x', {}), ctx)).status).toBe(404)
    expect(repo.find).toHaveBeenCalledWith('ST', ID)
    expect(repo.transition).not.toHaveBeenCalled()
  })

  test('an officer opening another officer task gets 403 and nothing changes', async () => {
    repo.find.mockResolvedValue(row({ assigneeRef: 'u9' }))
    expect((await done(req('/x', {}), ctx)).status).toBe(403)
    expect(repo.transition).not.toHaveBeenCalled()
  })

  test('a forbidden transition is 409 STAFF_TASK_TRANSITION', async () => {
    repo.find.mockResolvedValue(row({ status: 'done' }))
    repo.transition.mockRejectedValue(new ConflictError('STAFF_TASK_TRANSITION', 'Việc này không chuyển được.'))
    const res = await start(req('/x', {}), ctx)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('STAFF_TASK_TRANSITION')
  })

  test('a manager starting a roster task gets 403 and nothing changes', async () => {
    as('manager', 'm1')
    repo.find.mockResolvedValue(row({ assigneeKind: 'roster', assigneeRef: 'R1' }))
    expect((await start(req('/x', {}), ctx)).status).toBe(403)
    expect(repo.transition).not.toHaveBeenCalled()
  })

  test('a malformed task id is 400', async () => {
    expect((await start(req('/x', {}), { params: Promise.resolve({ id: 'nope' }) })).status).toBe(400)
  })

  test('reassign: manager to a verified web user answers 200 with the new assignee', async () => {
    as('manager', 'm1', 'T-OK')
    repo.find.mockResolvedValue(row({ assigneeKind: 'roster', assigneeRef: 'R1' }))
    repo.reassign.mockResolvedValue(row({ assigneeRef: 'u2', assigneeName: 'Bình' }))
    const res = await reassign(req('/x', { assignee_ref: 'user:u2' }), ctx)
    expect(res.status).toBe(200)
    expect(repo.reassign).toHaveBeenCalledWith('T-OK', ID, { kind: 'user', ref: 'u2', name: 'Bình' }, 'user:m1')
  })

  test.each(['user:ghost', 'user:u3', 'R1'])('reassign to %s is 422 (unknown, inactive, or a roster entry)', async (ref) => {
    as('manager', 'm1', `T-${ref}`)
    repo.find.mockResolvedValue(row())
    const res = await reassign(req('/x', { assignee_ref: ref }), ctx)
    expect(res.status).toBe(422)
    expect(repo.reassign).not.toHaveBeenCalled()
  })

  test('reassign is 403 for an officer and 400 without a ref', async () => {
    expect((await reassign(req('/x', { assignee_ref: 'user:u2' }), ctx)).status).toBe(403)
    as('manager', 'm1', 'T-400')
    expect((await reassign(req('/x', {}), ctx)).status).toBe(400)
  })

  test('reassign with Keycloak down is 503 with a Vietnamese message and nothing changes', async () => {
    as('manager', 'm1', 'T-DOWN')
    repo.find.mockResolvedValue(row())
    listUsersByRole.mockRejectedValue(new Error('keycloak down'))
    const res = await reassign(req('/x', { assignee_ref: 'user:u2' }), ctx)
    expect(res.status).toBe(503)
    expect((await res.json()).error.message).toContain('danh sách cán bộ')
    expect(repo.reassign).not.toHaveBeenCalled()
  })

  test('a reassign that loses a race to done is 409', async () => {
    as('manager', 'm1', 'T-RACE')
    repo.find.mockResolvedValue(row())
    repo.reassign.mockRejectedValue(new ConflictError('STAFF_TASK_TRANSITION', 'x'))
    expect((await reassign(req('/x', { assignee_ref: 'user:u2' }), ctx)).status).toBe(409)
  })

  test('assignees lists active web users for a manager only, and is 503 while Keycloak is down', async () => {
    as('manager', 'm1', 'T-LIST')
    const res = await assignees(req('/x'), {})
    expect((await res.json()).assignees).toEqual([{ ref: 'user:u2', name: 'Bình', role: 'officer' }])
    as('officer')
    expect((await assignees(req('/x'), {})).status).toBe(403)
    as('manager', 'm1', 'T-LIST-DOWN')
    listUsersByRole.mockRejectedValue(new Error('down'))
    expect((await assignees(req('/x'), {})).status).toBe(503)
  })
})
