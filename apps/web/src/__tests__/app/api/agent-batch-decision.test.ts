/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { POST as batchDecision } from '@/app/api/agent/proposals/batch-decision/route'
import { GET as getProposal } from '@/app/api/agent/proposals/[id]/route'
import type { Proposal } from '@/domain/agent/proposal'
import { requireTenant } from '@/lib/api/tenant'

const decideExecute = jest.fn()
const findById = jest.fn()
const notifyDecided = jest.fn()

jest.mock('@/application/agent/action-catalog', () => ({
  ...jest.requireActual('@/application/agent/action-catalog'),
  getAction: (kind: string, htx?: string) =>
    kind === 'app.ledger.settlement.draft'
      ? { kind, money: true, approverRoles: ['accountant', 'manager'] }
      : jest.requireActual('@/application/agent/action-catalog').getAction(kind, htx),
}))
jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/application/agent/autopilot/manager-activity', () => ({ touchManagerActivity: jest.fn(async () => undefined) }))
jest.mock('@/application/telegram/telegram-services', () => ({
  decisionUseCase: () => ({ execute: decideExecute }),
  notifyProposalDecided: (...args: unknown[]) => notifyDecided(...args),
}))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({
  PrismaProposalRepository: jest.fn().mockImplementation(() => ({ findById })),
}))
jest.mock('@/infrastructure/db/journal/PrismaJournalRepository', () => ({
  PrismaJournalRepository: jest.fn().mockImplementation(() => ({ findManyScoped: jest.fn(async () => []) })),
}))

const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

function proposal(n: number, overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: id(n), htxCode: 'TC', runId: null, agent: 'daily-campaign', kind: 'notification.internal',
    payload: { template: 'sensor_silent', slots: { parcel_code: 'P1', sensor: 'soil_moisture', hours: 8 }, subjects: ['s'] },
    reasonVi: 'x', evidence: { rows: [], sha256: 's' }, confidence: null, risk: 'low', status: 'proposed', origin: 'agent',
    requestedBy: null, dedupeKey: `k${n}`, createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date('2099-01-01T00:00:00Z'),
    decidedBy: null, decidedByName: null, decidedAt: null, decisionChannel: null, decisionNote: null, editedPayload: null,
    executedAt: null, result: null, ...overrides,
  }
}

const post = (body: unknown) =>
  batchDecision(new Request('http://web/api/agent/proposals/batch-decision', { method: 'POST', body: JSON.stringify(body) }), undefined)

beforeEach(() => {
  jest.clearAllMocks()
  ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'm1', name: 'Trưởng HTX' } })
  ;(requireTenant as jest.Mock).mockResolvedValue({ userId: 'm1', role: 'manager', htxCode: 'TC', htxProfileId: 'htx-tc' })
  findById.mockImplementation(async (_htx: string, proposalId: string) => (proposalId === id(1) || proposalId === id(2) ? proposal(Number(proposalId.slice(-2))) : null))
  decideExecute.mockResolvedValue({ outcome: 'executed', result: {} })
})

describe('POST /api/agent/proposals/batch-decision', () => {
  it('accepts an accountant, and a money action is still never decided in a batch', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'a1', role: 'accountant', htxCode: 'TC', htxProfileId: 'h' })
    findById.mockResolvedValueOnce(proposal(1, { kind: 'app.ledger.settlement.draft' }))
    const res = await post({ ids: [id(1)], decision: 'approve' })
    expect(res.status).toBe(200)
    expect(decideExecute).not.toHaveBeenCalled()
  })

  it('answers not_found for an accountant on a proposal of a kind that does not list accountant', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'a1', role: 'accountant', htxCode: 'TC', htxProfileId: 'h' })
    findById.mockResolvedValueOnce(proposal(1, { kind: 'journal.approve' }))
    const res = await post({ ids: [id(1)], decision: 'approve' })
    expect((await res.json()).data.results).toEqual([{ id: id(1), outcome: 'not_found' }])
    expect(decideExecute).not.toHaveBeenCalled()
  })

  it('answers 401 without a session and 403 for a farmer', async () => {
    ;(auth as jest.Mock).mockResolvedValueOnce(null)
    expect((await post({ ids: [id(1)], decision: 'approve' })).status).toBe(401)
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'f', role: 'farmer', htxCode: 'TC', htxProfileId: 'h' })
    expect((await post({ ids: [id(1)], decision: 'approve' })).status).toBe(403)
    expect(decideExecute).not.toHaveBeenCalled()
  })

  it.each([
    ['no ids', { ids: [], decision: 'approve' }],
    ['more than 50 ids', { ids: Array.from({ length: 51 }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`), decision: 'approve' }],
    ['duplicate ids', { ids: [id(1), id(1)], decision: 'approve' }],
    ['an id that is not a uuid', { ids: ['abc'], decision: 'approve' }],
    ['an unknown decision', { ids: [id(1)], decision: 'maybe' }],
    ['a reject without a note', { ids: [id(1)], decision: 'reject' }],
    ['a reject with a blank note', { ids: [id(1)], decision: 'reject', note: '   ' }],
    ['a note over 500 characters', { ids: [id(1)], decision: 'reject', note: 'x'.repeat(501) }],
  ])('answers 400 VALIDATION_ERROR for %s', async (_name, body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR')
    expect(decideExecute).not.toHaveBeenCalled()
  })

  it('answers 400 for a body that is not JSON', async () => {
    const res = await batchDecision(new Request('http://web/x', { method: 'POST', body: 'nope' }), undefined)
    expect(res.status).toBe(400)
  })

  it('answers 400 BATCH_MIXED_KINDS when the found rows differ in kind', async () => {
    findById.mockImplementation(async (_htx: string, proposalId: string) => proposal(Number(proposalId.slice(-2)), proposalId === id(2) ? { kind: 'notification.households' } : {}))
    const res = await post({ ids: [id(1), id(2)], decision: 'approve' })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('BATCH_MIXED_KINDS')
    expect(decideExecute).not.toHaveBeenCalled()
  })

  it('answers 200 with one result per id; an id of another cooperative is not_found; executed rows are synced to Telegram', async () => {
    const res = await post({ ids: [id(1), id(7)], decision: 'approve', note: 'ok' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { results: [{ id: id(1), outcome: 'executed' }, { id: id(7), outcome: 'not_found' }] } })
    expect(findById).toHaveBeenCalledWith('TC', id(7))
    expect(decideExecute).toHaveBeenCalledWith(expect.objectContaining({ proposalId: id(1), channel: 'web', userName: 'Trưởng HTX', decision: 'approve' }))
    expect(notifyDecided).toHaveBeenCalledTimes(1)
    expect(notifyDecided).toHaveBeenCalledWith('TC', id(1))
  })

  it('carries policy outcomes in the result list without failing the request', async () => {
    decideExecute.mockResolvedValueOnce({ outcome: 'policy_blocked', reasons: [{ rule: 'bounds', reason_vi: 'Quá ngưỡng.' }] }).mockResolvedValueOnce({ outcome: 'check_unavailable' })
    const res = await post({ ids: [id(1), id(2)], decision: 'approve' })
    expect((await res.json()).data.results).toEqual([
      { id: id(1), outcome: 'policy_blocked', message_vi: 'Quá ngưỡng.' },
      { id: id(2), outcome: 'check_unavailable' },
    ])
    expect(notifyDecided).not.toHaveBeenCalled()
  })
})

describe('GET /api/agent/proposals/[id]', () => {
  const get = (rawId: string) => getProposal(new Request(`http://web/api/agent/proposals/${rawId}`), { params: { id: rawId } })

  it('returns the inbox item with the policy fields', async () => {
    const stored = { verdicts: [{ rule: 'food_safety', outcome: 'require_human', reason_vi: 'x' }], evaluated_at: 'e', digest: 'd' }
    findById.mockResolvedValueOnce(proposal(1, { policy: stored as never, requestedByName: 'Hoa', requestedByRole: 'farmer', replyChannel: 'zalo', runAt: new Date('2026-12-01T03:00:00Z') }))
    const res = await get(id(1))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data).toMatchObject({
      id: id(1), policy: stored, batchEligible: false, foodSafety: false, money: false,
      requestedByName: 'Hoa', requestedByRole: 'farmer', replyChannel: 'zalo', runAt: '2026-12-01T03:00:00.000Z', canDecide: true,
    })
  })

  it('shows a row from before 1.34.0 with null policy fields and batchEligible true', async () => {
    const { data } = await (await get(id(1))).json()
    expect(data).toMatchObject({ policy: null, batchEligible: true, requestedByName: null, requestedByRole: null, replyChannel: null, runAt: null })
  })

  it('journal.approve is never batch eligible', async () => {
    findById.mockResolvedValueOnce(proposal(1, { kind: 'journal.approve', risk: 'medium', payload: { entry_ids: [] } }))
    const { data } = await (await get(id(1))).json()
    expect(data).toMatchObject({ foodSafety: true, batchEligible: false })
  })

  it('answers 404 NOT_FOUND for another cooperative and 400 for a bad id', async () => {
    const res = await get(id(9))
    expect(res.status).toBe(404)
    expect((await res.json()).error.code).toBe('NOT_FOUND')
    expect((await get('nope')).status).toBe(400)
  })

  it('answers 403 for a farmer', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'f', role: 'farmer', htxCode: 'TC', htxProfileId: 'h' })
    expect((await get(id(1))).status).toBe(403)
  })
})
