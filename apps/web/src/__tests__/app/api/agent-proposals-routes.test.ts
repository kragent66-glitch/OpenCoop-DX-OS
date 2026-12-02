/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { GET as listProposals } from '@/app/api/agent/proposals/route'
import { POST as decideProposal } from '@/app/api/agent/proposals/[id]/decision/route'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { requireTenant } from '@/lib/api/tenant'

const listExecute = jest.fn()
const decideExecute = jest.fn()
const findManyScoped = jest.fn()
const guardJournalEntry = jest.fn()

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({
  requireTenant: jest.fn(),
}))
jest.mock('@/lib/api/tenant-guard', () => ({
  TenantGuard: jest.fn().mockImplementation(() => ({ journalEntry: guardJournalEntry })),
}))
jest.mock('@/application/agent/ListProposalsUseCase', () => ({
  ListProposalsUseCase: jest.fn().mockImplementation(() => ({ execute: listExecute })),
}))
jest.mock('@/application/agent/DecideProposalUseCase', () => ({
  DecideProposalUseCase: jest.fn().mockImplementation(() => ({ execute: decideExecute })),
}))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({ PrismaProposalRepository: jest.fn() }))
jest.mock('@/infrastructure/db/journal/PrismaJournalRepository', () => ({
  PrismaJournalRepository: jest.fn().mockImplementation(() => ({ findManyScoped })),
}))

const VALID_ID = '00000000-0000-0000-0000-000000000001'

describe('Agent proposals HTTP routes', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'mgr-1', name: 'Trưởng HTX', role: 'manager' } })
    ;(requireTenant as jest.Mock).mockResolvedValue({ userId: 'mgr-1', role: 'manager', htxCode: 'TC', htxProfileId: 'htx-tc' })
    guardJournalEntry.mockResolvedValue(undefined)
  })

  test('GET /api/agent/proposals denies farmer with 403', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'f1', role: 'farmer', htxCode: 'TC', htxProfileId: 'htx-tc' })
    const res = await listProposals(new Request('http://web/api/agent/proposals?view=open'), undefined)
    expect(res.status).toBe(403)
  })

  test('GET /api/agent/proposals lets an accountant in and asks for the accountant view', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'a1', role: 'accountant', htxCode: 'TC', htxProfileId: 'htx-tc' })
    listExecute.mockResolvedValueOnce([])
    findManyScoped.mockResolvedValueOnce([])
    const res = await listProposals(new Request('http://web/api/agent/proposals?view=open'), undefined)
    expect(res.status).toBe(200)
    expect(listExecute).toHaveBeenCalledWith('TC', expect.objectContaining({ role: 'accountant' }))
  })

  test('POST decision reaches the use case for an accountant (it answers 403 for kinds not listing accountant)', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'a1', role: 'accountant', htxCode: 'TC', htxProfileId: 'htx-tc' })
    decideExecute.mockRejectedValueOnce(new ForbiddenError('Bạn không có quyền duyệt loại đề xuất này'))
    const res = await decideProposal(new Request('http://web/x', { method: 'POST', body: JSON.stringify({ decision: 'approve' }) }), { params: { id: VALID_ID } })
    expect(decideExecute).toHaveBeenCalled()
    expect(res.status).toBe(403)
  })

  test('GET /api/agent/proposals enriches titleVi, preview, canDecide and subjects', async () => {
    listExecute.mockResolvedValueOnce([
      {
        id: VALID_ID,
        htxCode: 'TC',
        runId: null,
        agent: 'journal-review',
        kind: 'journal.approve',
        payload: { entry_ids: ['e1'] },
        reasonVi: 'Nhật ký sạch',
        evidence: { rows: [{ table: 'journal_entries', id: 'e1', sha256: 'abc' }], sha256: 'def' },
        confidence: 0.9,
        risk: 'medium',
        status: 'proposed',
        origin: 'agent',
        requestedBy: null,
        dedupeKey: 'k1',
        createdAt: new Date('2026-11-24T00:00:00.000Z'),
        expiresAt: new Date('2026-11-27T00:00:00.000Z'),
      },
    ])
    findManyScoped.mockResolvedValueOnce([
      {
        id: 'e1',
        parcel_id: 'p1',
        parcel_code: 'TC-A3',
        activity_type: 'FERTILIZING',
        entry_date: new Date('2026-11-23T00:00:00.000Z'),
      },
    ])

    const res = await listProposals(new Request('http://web/api/agent/proposals?view=open'), undefined)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data[0]).toMatchObject({
      titleVi: 'Duyệt nhật ký canh tác',
      canDecide: true,
      preview: ['Duyệt nhật ký thửa TC-A3 · Bón phân · 23/11'],
      subjects: [{ id: 'e1', parcel: 'TC-A3', activity: 'Bón phân', day: '23/11' }],
    })
  })

  test('GET /api/agent/proposals does not return the source reference or the dedupe key (they hold a sender chat id)', async () => {
    listExecute.mockResolvedValueOnce([
      { id: VALID_ID, htxCode: 'TC', kind: 'journal.approve', payload: { entry_ids: [] }, evidence: { rows: [], sha256: 'd' }, status: 'proposed',
        sourceRef: 'telegram:123456:789', dedupeKey: 'user:telegram:123456:789' },
    ])
    findManyScoped.mockResolvedValueOnce([])
    const res = await listProposals(new Request('http://web/api/agent/proposals?view=open'), undefined)
    const item = (await res.json()).data[0]
    expect(item).not.toHaveProperty('sourceRef')
    expect(item).not.toHaveProperty('dedupeKey')
    expect(JSON.stringify(item)).not.toContain('123456')
  })

  test('GET /api/agent/proposals loads the entries of all proposals with one scoped query', async () => {
    const proposal = (id: string, ids: string[]) => ({
      id,
      htxCode: 'TC',
      kind: 'journal.approve',
      payload: { entry_ids: ids },
      evidence: { rows: ids.map((e) => ({ table: 'journal_entries', id: e, sha256: 'abc' })), sha256: 'def' },
      status: 'proposed',
    })
    listExecute.mockResolvedValueOnce([proposal(VALID_ID, ['e1', 'e2']), proposal('00000000-0000-0000-0000-000000000002', ['e2', 'e3'])])
    findManyScoped.mockResolvedValueOnce([])

    const res = await listProposals(new Request('http://web/api/agent/proposals?view=open'), undefined)
    expect(res.status).toBe(200)
    expect(findManyScoped).toHaveBeenCalledTimes(1)
    expect(findManyScoped).toHaveBeenCalledWith(['e1', 'e2', 'e3'], 'htx-tc')
  })

  test('POST /api/agent/proposals/[id]/decision maps 200, 400, 403 and 409 outcomes', async () => {
    const callDecision = (id: string, body: unknown) =>
      decideProposal(new Request(`http://web/api/agent/proposals/${id}/decision`, { method: 'POST', body: JSON.stringify(body) }), {
        params: { id },
      })

    const badUuid = await callDecision('not-a-uuid', { decision: 'approve' })
    expect(badUuid.status).toBe(400)

    decideExecute.mockResolvedValueOnce({ outcome: 'executed', result: { approved_count: 1 } })
    const okRes = await callDecision(VALID_ID, { decision: 'approve' })
    expect(okRes.status).toBe(200)

    decideExecute.mockResolvedValueOnce({
      outcome: 'already_decided',
      by: 'Cán bộ A',
      at: new Date('2026-11-24T01:05:00.000Z'),
      status: 'executed',
    })
    const conflictRes = await callDecision(VALID_ID, { decision: 'approve' })
    expect(conflictRes.status).toBe(409)
    const conflictJson = await conflictRes.json()
    expect(conflictJson.error.message).toContain('Cán bộ A')

    decideExecute.mockRejectedValueOnce(new ForbiddenError('Không đủ quyền'))
    expect((await callDecision(VALID_ID, { decision: 'approve' })).status).toBe(403)

    decideExecute.mockRejectedValueOnce(new ValidationError('Thiếu lý do'))
    expect((await callDecision(VALID_ID, { decision: 'reject' })).status).toBe(400)
  })

  test('POST /api/agent/proposals/[id]/decision maps the policy outcomes and a stale reason', async () => {
    const callDecision = () =>
      decideProposal(new Request('http://web/x', { method: 'POST', body: JSON.stringify({ decision: 'approve' }) }), { params: { id: VALID_ID } })

    const reasons = [{ rule: 'bounds', reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' }]
    decideExecute.mockResolvedValueOnce({ outcome: 'policy_blocked', reasons })
    let res = await callDecision()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: { code: 'POLICY_BLOCKED', message: reasons[0].reason_vi, reasons } })

    decideExecute.mockResolvedValueOnce({ outcome: 'self_approval' })
    res = await callDecision()
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('SELF_APPROVAL')

    decideExecute.mockResolvedValueOnce({ outcome: 'check_unavailable' })
    res = await callDecision()
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('POLICY_CHECK_UNAVAILABLE')

    decideExecute.mockResolvedValueOnce({ outcome: 'stale', reasonVi: 'Ao A1 đã ngừng nuôi.' })
    res = await callDecision()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: { code: 'PROPOSAL_STALE', message: 'Ao A1 đã ngừng nuôi.' } })
  })
})
