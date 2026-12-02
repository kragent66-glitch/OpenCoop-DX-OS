/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ACTION_CATALOG } from '@/application/agent/action-catalog'
import { staffTaskCreateAction, WAITING_FOR_STAFF_APP } from '@/application/agent/actions/staff-task-create.action'
import { CreateProposalUseCase } from '@/application/agent/CreateProposalUseCase'
import { evidenceDigest } from '@/domain/agent/evidence'
import { DomainError, PolicyCheckUnavailableError } from '@/domain/errors'
import type { Tenant } from '@/lib/api/tenant'

const mockIsActive = jest.fn()
const mockActiveRoster = jest.fn()
const mockCreate = jest.fn()
const mockHandedOff = jest.fn()
const mockNotify = jest.fn()
const mockList = jest.fn()
jest.mock('@/infrastructure/db/agent/PrismaStaffSyncRepository', () => ({
  PrismaStaffSyncRepository: jest.fn().mockImplementation(() => ({
    isActive: (...a: unknown[]) => mockIsActive(...a),
    activeRoster: (...a: unknown[]) => mockActiveRoster(...a),
  })),
}))
jest.mock('@/infrastructure/db/agent/PostgresStaffTaskRepository', () => ({
  PostgresStaffTaskRepository: jest.fn().mockImplementation(() => ({
    createFromApproval: (...a: unknown[]) => mockCreate(...a),
    isSourceSessionHandedOff: (...a: unknown[]) => mockHandedOff(...a),
  })),
}))
jest.mock('@/infrastructure/db/notification/prisma-notification-repository', () => ({
  PrismaNotificationRepository: jest.fn().mockImplementation(() => ({ notifyRecipients: (...a: unknown[]) => mockNotify(...a) })),
}))
jest.mock('@/infrastructure/db/auth/keycloak-admin.adapter', () => ({
  KeycloakAdminAdapter: jest.fn().mockImplementation(() => ({ listUsersByRole: (...a: unknown[]) => mockList(...a) })),
}))
jest.mock('@/application/agent/actions/journal-evidence', () => ({ isEvidenceStale: jest.fn(async () => false) }))
beforeEach(() => {
  jest.clearAllMocks()
  for (const m of [mockIsActive, mockActiveRoster, mockCreate, mockHandedOff, mockNotify, mockList]) m.mockReset()
  mockCreate.mockResolvedValue('created')
  mockActiveRoster.mockResolvedValue([])
  mockList.mockImplementation(async (role: string) =>
    role === 'officer' ? [{ id: 'u1', full_name: 'Cán bộ Lan', is_active: true }, { id: 'u2', full_name: 'Đã khoá', is_active: false }] : []
  )
})

const manager: Tenant = { userId: 'mgr-1', role: 'manager', htxCode: 'TC', htxProfileId: 'htx-tc' }
const base = { title_vi: 'Hái chè thửa P-TC-002', assignee_ref: 'E1', due_date: '2026-11-27', source: { kind: 'harvest.approve', proposal_id: 'p-1' } }

const PROPOSAL = '00000000-0000-4000-8000-0000000000a1'
const SESSION = '00000000-0000-4000-8000-0000000000b2'
const ctx = { requestedBy: null, proposalId: PROPOSAL }

describe('staff.task.create (C2)', () => {
  it('is a medium-risk, manager-approved, automatic action for web and Telegram', () => {
    expect(ACTION_CATALOG['staff.task.create']).toBe(staffTaskCreateAction)
    expect(staffTaskCreateAction).toMatchObject({
      risk: 'medium',
      approverRoles: ['manager'],
      autonomy: 'auto',
      channels: ['web', 'telegram'],
      editableFields: ['assignee_ref', 'due_date', 'note_vi'],
      humanOnlyFields: [],
    })
  })

  it('accepts the contract payload and refuses anything else', () => {
    const schema = staffTaskCreateAction.payloadSchema
    expect(schema.safeParse(base).success).toBe(true)
    const { assignee_ref: _omit, ...withoutAssignee } = base
    expect(schema.safeParse(withoutAssignee).success).toBe(false)
    expect(schema.safeParse({ ...base, assignee_ref: '' }).success).toBe(false)
    expect(schema.safeParse({ ...base, assignee_ref: 'x'.repeat(65) }).success).toBe(false)
    expect(schema.safeParse({ ...base, parcel_id: 'parcel-1', note_vi: 'Mang găng tay' }).success).toBe(true)
    expect(schema.safeParse({ ...base, title_vi: '' }).success).toBe(false)
    expect(schema.safeParse({ ...base, title_vi: 'x'.repeat(121) }).success).toBe(false)
    expect(schema.safeParse({ ...base, note_vi: 'x'.repeat(501) }).success).toBe(false)
    expect(schema.safeParse({ ...base, due_date: '27/11/2026' }).success).toBe(false)
    expect(schema.safeParse({ ...base, due_date: '2026-02-31' }).success).toBe(false)
    expect(schema.safeParse({ ...base, extra: 1 }).success).toBe(false)
    expect(schema.safeParse({ ...base, source: undefined }).success).toBe(false)
  })

  it('reports that it waits for the staff app instead of finishing', async () => {
    mockIsActive.mockResolvedValue(true)
    await expect(staffTaskCreateAction.execute(base as never, manager, ctx)).resolves.toEqual({ state: WAITING_FOR_STAFF_APP })
    expect(mockIsActive).toHaveBeenCalledWith('TC', 'E1')
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
      htxCode: 'TC', proposalId: PROPOSAL, assigneeKind: 'roster', assigneeRef: 'E1', sourceKind: 'harvest.approve', sourceSessionId: null,
    }))
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('gives a web user the task at once and notifies them; a failed notification does not fail the approval', async () => {
    const payload = { ...base, assignee_ref: 'user:u1', source: { kind: 'care.complaint', session_id: SESSION } }
    await expect(staffTaskCreateAction.execute(payload as never, manager, ctx)).resolves.toEqual({ assignee: 'user:u1' })
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
      assigneeKind: 'user', assigneeRef: 'u1', assigneeName: 'Cán bộ Lan', sourceSessionId: SESSION, sourceProposalId: null,
    }))
    expect(mockNotify).toHaveBeenCalledWith(['u1'], expect.objectContaining({ title: 'Anh/chị có việc mới: Hái chè thửa P-TC-002' }), { htxCode: 'TC' })
    mockNotify.mockRejectedValue(new Error('down'))
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(staffTaskCreateAction.execute(payload as never, manager, ctx)).resolves.toEqual({ assignee: 'user:u1' })
  })

  it('refuses an inactive or unknown web user, and writes nothing', async () => {
    for (const ref of ['user:u2', 'user:nobody']) {
      await expect(staffTaskCreateAction.execute({ ...base, assignee_ref: ref } as never, manager, ctx)).rejects.toThrow(DomainError)
    }
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses when the source chat closed before the approval (Review Focus 2)', async () => {
    mockIsActive.mockResolvedValue(true)
    mockCreate.mockResolvedValue('source_closed')
    const payload = { ...base, source: { kind: 'care.handoff', session_id: SESSION } }
    await expect(staffTaskCreateAction.execute(payload as never, manager, ctx)).rejects.toThrow(
      new DomainError('Phiên khách đã đóng, không cần giao việc nữa.')
    )
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('is stale when the care source session is no longer handed off', async () => {
    const payload = { ...base, source: { kind: 'care.handoff', session_id: SESSION } }
    mockHandedOff.mockResolvedValue(false)
    await expect(staffTaskCreateAction.isStale(payload as never, {} as never, { htxCode: 'TC' })).resolves.toBe('Phiên khách đã đóng, không cần giao việc nữa.')
    mockHandedOff.mockResolvedValue(true)
    await expect(staffTaskCreateAction.isStale(payload as never, {} as never, { htxCode: 'TC' })).resolves.toBe(false)
  })

  it('leaves a user task open (check unavailable) when Keycloak cannot be asked, instead of failing it later', async () => {
    mockList.mockRejectedValue(new Error('keycloak down'))
    const payload = { ...base, assignee_ref: 'user:u1' }
    // a cooperative the other tests never asked about, so the 5-minute cache is empty
    const fresh: Tenant = { ...manager, htxCode: 'FRESH' }
    await expect(staffTaskCreateAction.isStale(payload as never, {} as never, { htxCode: 'FRESH' })).rejects.toBeInstanceOf(PolicyCheckUnavailableError)
    await expect(staffTaskCreateAction.execute(payload as never, fresh, ctx)).rejects.toBeInstanceOf(PolicyCheckUnavailableError)
    expect(mockCreate).not.toHaveBeenCalled()
    // a roster assignee never asks Keycloak
    await expect(staffTaskCreateAction.isStale(base as never, {} as never, { htxCode: 'TC' })).resolves.toBe(false)
  })

  it('rejects a source with both a proposal id and a session id, and takes an optional assignee name', () => {
    const schema = staffTaskCreateAction.payloadSchema
    expect(schema.safeParse({ ...base, source: { kind: 'x', proposal_id: 'p-1', session_id: SESSION } }).success).toBe(false)
    expect(schema.safeParse({ ...base, source: { kind: 'care.complaint', session_id: SESSION } }).success).toBe(true)
    expect(schema.safeParse({ ...base, source: { kind: 'x', session_id: 'not-a-uuid' } }).success).toBe(false)
    expect(schema.safeParse({ ...base, assignee_name: 'Lan' }).success).toBe(true)
    expect(schema.safeParse({ ...base, assignee_name: 'x'.repeat(81) }).success).toBe(false)
  })

  it('fails with a message to the manager when the assignee left the roster', async () => {
    mockIsActive.mockResolvedValue(false)
    await expect(staffTaskCreateAction.execute(base as never, manager, ctx)).rejects.toThrow(
      new DomainError('Người nhận việc không còn trong danh sách nhân sự đang làm. Chọn người khác rồi duyệt lại.')
    )
  })

  it('previews the title, the due date and the optional people', () => {
    const lines = staffTaskCreateAction.preview({ ...base, assignee_ref: 'E1', note_vi: 'Mang găng tay' } as never)
    expect(lines[0]).toBe('Hái chè thửa P-TC-002')
    expect(lines.join('\n')).toContain('27/11/2026')
    expect(lines.join('\n')).toContain('E1')
    expect(lines.join('\n')).toContain('Mang găng tay')
  })

  it('uses the source proposal as its subject', () => {
    expect(staffTaskCreateAction.subjects(base as never)).toEqual(['p-1'])
    expect(staffTaskCreateAction.subjects({ ...base, source: { kind: 'x' } } as never)).toEqual([])
    expect(staffTaskCreateAction.subjects({ ...base, source: { kind: 'care.handoff', session_id: SESSION } } as never)).toEqual([`session:${SESSION}`])
  })
})

describe('A8 care payload crosses the agent boundary', () => {
  it('accepts the exact care payload with note_vi that staff_tasks.py care_task_proposals builds', async () => {
    const repo = { create: jest.fn().mockResolvedValue({ id: 'prop-1' }), createdSince: jest.fn().mockResolvedValue(false) }
    const useCase = new CreateProposalUseCase(repo as never, {})
    // Same shape as platform/agent/dxos_agent/agents/staff_tasks.py: note_vi is the topic (<= 80 chars), no evidence rows.
    const payload = { title_vi: 'Xử lý khiếu nại của khách (Zalo)', due_date: '2026-12-02', assignee_ref: 'user:u1', assignee_name: 'Cán bộ Lan', note_vi: 'Chè giao chậm'.repeat(6).slice(0, 80), source: { kind: 'care.complaint', session_id: SESSION } }
    await expect(
      useCase.execute({ htxCode: 'TC', agent: 'staff-tasks', kind: 'staff.task.create', payload, reasonVi: 'Khách đang cần được xử lý khiếu nại.', evidence: { rows: [], sha256: evidenceDigest([]) }, origin: 'agent' })
    ).resolves.toEqual({ id: 'prop-1' })
  })
})
