/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import { AppCheckUnavailableError } from '@/application/agent/app-actions/AppCheckUnavailableError'
import { evidenceDigest, canonicalJson, sha256Hex } from '@/domain/agent/evidence'
import type { Proposal } from '@/domain/agent/proposal'

const mockCheck = jest.fn()
let mockApps: AgentAppRecord[] = []

jest.mock('@/application/agent/app-actions/default-app-actions', () => ({
  appActionCatalog: new (jest.requireActual('@/application/agent/app-actions/AppActionCatalog').AppActionCatalog)(
    { listAgentApps: async () => mockApps, expireOrphaned: async () => 0 },
    jest.fn(),
    0
  ),
  appActorCheck: (call: unknown) => mockCheck(call),
}))

import { DecideProposalUseCase } from '@/application/agent/DecideProposalUseCase'

const KIND = 'app.shrimp-farm.record_feeding'
const shrimp: AgentAppRecord = {
  appId: 'shrimp-farm',
  htxCodes: ['ST'],
  agent: {
    checks_path: '/agent/checks',
    actions: [
      {
        name: 'record_feeding',
        title_vi: 'Ghi cho ăn',
        risk: 'medium',
        approver_roles: ['manager', 'officer'],
        path: '/agent/actions/record-feeding',
        editable: ['amount_kg'],
        guardrails: { bounds: { amount_kg: { max: 200, reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' } }, checks: ['pond_active'] },
        payload: {
          type: 'object',
          required: ['pond_code', 'amount_kg'],
          additionalProperties: false,
          properties: { pond_code: { type: 'string', maxLength: 20 }, amount_kg: { type: 'number', minimum: 0 } },
        },
      },
    ],
  },
}
const payload = { pond_code: 'A1', amount_kg: 20 }
const row = { table: 'app:shrimp-farm', id: 'A1', sha256: sha256Hex(canonicalJson(payload)) }
const evidence = { rows: [row], sha256: evidenceDigest([row]) }
const manager = { userId: 'm1', role: 'manager' as const, htxCode: 'ST', htxProfileId: 'h' }

function proposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: '00000000-0000-0000-0000-000000000001', htxCode: 'ST', runId: null, agent: 'app:shrimp-farm', kind: KIND, payload,
    reasonVi: 'x', evidence, confidence: null, risk: 'medium', status: 'proposed', origin: 'agent', requestedBy: null,
    dedupeKey: 'k', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date('2099-12-31T00:00:00Z'),
    decidedBy: null, decidedByName: null, decidedAt: null, decisionChannel: null, decisionNote: null,
    editedPayload: null, executedAt: null, result: null, ...overrides,
  }
}

function setup(p: Proposal) {
  const repo = {
    findById: jest.fn(async () => p),
    claim: jest.fn(async () => ({ ...p, status: 'approved' as const })),
    markRejected: jest.fn(async () => ({ ...p, status: 'rejected' as const })),
    markStale: jest.fn(async () => true),
    markExpired: jest.fn(async () => true),
    markExecuted: jest.fn(async () => undefined),
    markFailed: jest.fn(async () => undefined),
  }
  const execute = jest.fn(async () => ({ done: true }))
  const useCase = new DecideProposalUseCase(repo, undefined, execute)
  const approve = (extra: object = {}) =>
    useCase.execute({ proposalId: p.id, tenant: manager, userName: 'Trưởng', decision: 'approve', channel: 'web', ...extra })
  return { repo, execute, approve, useCase }
}

beforeEach(() => {
  mockApps = [shrimp]
  mockCheck.mockReset()
  mockCheck.mockResolvedValue({ ok: true, reasonVi: '' })
})

describe('decide with the policy layer', () => {
  it('blocks an edited payload outside the bounds: policy_blocked, nothing claimed or executed', async () => {
    const { repo, execute, approve } = setup(proposal())
    const outcome = await approve({ editedPayload: { amount_kg: 250 } })
    expect(outcome).toEqual({
      outcome: 'policy_blocked',
      reasons: [{ rule: 'bounds', reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' }],
    })
    expect(repo.claim).not.toHaveBeenCalled()
    expect(repo.markStale).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(mockCheck).not.toHaveBeenCalled()
  })

  it('a clean ok false makes the proposal stale with the reason, and nothing runs', async () => {
    mockCheck.mockResolvedValue({ ok: false, reasonVi: 'Ao A1 đã ngừng nuôi.' })
    const { repo, execute, approve } = setup(proposal())
    expect(await approve()).toEqual({ outcome: 'stale', reasonVi: 'Ao A1 đã ngừng nuôi.' })
    expect(repo.markStale).toHaveBeenCalledWith('ST', expect.any(String), expect.objectContaining({ actorId: 'm1', reasonVi: 'Ao A1 đã ngừng nuôi.' }))
    expect(repo.claim).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    ['an AppCheckUnavailableError', new AppCheckUnavailableError()],
    ['a plain network error', new TypeError('fetch failed')],
  ])('a check that fails with %s is check_unavailable: the proposal is never marked stale (Review Focus 2)', async (_name, error) => {
    mockCheck.mockRejectedValue(error)
    const { repo, execute, approve } = setup(proposal())
    expect(await approve()).toEqual({ outcome: 'check_unavailable' })
    expect(repo.markStale).not.toHaveBeenCalled()
    expect(repo.claim).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('order: a bound block beats an ok false, and an ok false beats an unavailable answer', async () => {
    mockCheck.mockResolvedValue({ ok: false, reasonVi: 'no' })
    const blocked = setup(proposal())
    expect((await blocked.approve({ editedPayload: { amount_kg: 250 } })).outcome).toBe('policy_blocked')

    const two = { ...shrimp, agent: { ...shrimp.agent, actions: [{ ...shrimp.agent.actions[0], guardrails: { checks: ['a', 'b'] } }] } }
    mockApps = [two]
    mockCheck.mockImplementation(async (call: { name: string }) => {
      if (call.name === 'a') throw new AppCheckUnavailableError()
      return { ok: false, reasonVi: 'Không' }
    })
    const mixed = setup(proposal())
    expect(await mixed.approve()).toEqual({ outcome: 'stale', reasonVi: 'Không' })
  })

  it('a proposal from before 1.34.0 (no stored policy, no sender fields) decides like one with no verdicts (Review Focus 1)', async () => {
    const legacy = proposal({ policy: undefined, requestedByName: undefined, requestedByRole: undefined })
    const { repo, execute, approve } = setup(legacy)
    expect((await approve()).outcome).toBe('executed')
    expect(execute).toHaveBeenCalledTimes(1)
    const [, , decision] = repo.claim.mock.calls[0] as unknown as [string, string, { policy: { rules: string[]; digest: string } }]
    expect(decision.policy.rules).toEqual(expect.arrayContaining(['bounds', 'plugin_checks']))
    expect(decision.policy.digest).toMatch(/^[0-9a-f]{64}$/)
    const [, , meta] = repo.markExecuted.mock.calls[0] as unknown as [string, unknown, { policy: unknown }]
    expect(meta.policy).toEqual(decision.policy)

    const withNull = setup(proposal({ policy: null }))
    expect((await withNull.approve()).outcome).toBe('executed')
  })

  it('reject never re-evaluates the policy', async () => {
    const { repo, useCase } = setup(proposal())
    const outcome = await useCase.execute({ proposalId: proposal().id, tenant: manager, userName: 'T', decision: 'reject', note: 'không', channel: 'web' })
    expect(outcome.outcome).toBe('rejected')
    expect(mockCheck).not.toHaveBeenCalled()
    expect(repo.markRejected).toHaveBeenCalled()
  })

  it('a refused decision does not move a draft campaign, a decided one does', async () => {
    const campaigns = { itemOfDraftCampaign: jest.fn(async () => ({ id: 'c1' })), setStatus: jest.fn(async () => true) }
    const p = proposal()
    const repo = {
      findById: jest.fn(async () => p), claim: jest.fn(async () => ({ ...p, status: 'approved' as const })), markRejected: jest.fn(),
      markStale: jest.fn(async () => true), markExpired: jest.fn(), markExecuted: jest.fn(async () => undefined), markFailed: jest.fn(),
    }
    const useCase = new DecideProposalUseCase(repo as never, undefined, jest.fn(async () => ({})), campaigns as never)
    const decide = (extra: object = {}) => useCase.execute({ proposalId: p.id, tenant: manager, userName: 'T', decision: 'approve', channel: 'web', ...extra })

    expect((await decide({ editedPayload: { amount_kg: 250 } })).outcome).toBe('policy_blocked')
    mockCheck.mockRejectedValueOnce(new AppCheckUnavailableError())
    expect((await decide()).outcome).toBe('check_unavailable')
    expect(campaigns.setStatus).not.toHaveBeenCalled()

    expect((await decide()).outcome).toBe('executed')
    expect(campaigns.setStatus).toHaveBeenCalledTimes(1)
  })
})

describe('the autopilot channel (defence in depth)', () => {
  const lowShrimp = (action: object): AgentAppRecord => ({
    ...shrimp,
    agent: { ...shrimp.agent, actions: [{ ...shrimp.agent.actions[0], risk: 'low', ...action }] },
  })
  const requireHuman = { evaluated_at: '2026-12-01T00:00:00Z', digest: 'd', verdicts: [{ rule: 'food_safety' as const, outcome: 'require_human' as const, reason_vi: 'x' }] }

  it.each([
    ['medium risk', shrimp, {}],
    ['money', lowShrimp({ money: true }), {}],
    ['food_safety', lowShrimp({ food_safety: true, risk: 'medium' }), {}],
    ['a stored require_human verdict', lowShrimp({}), { policy: requireHuman }],
  ])('refuses %s: policy_blocked, nothing claimed or executed', async (_name, app, over) => {
    mockApps = [app]
    const { repo, execute, approve } = setup(proposal({ risk: 'low', ...over }))
    const outcome = await approve({ channel: 'autopilot' })
    expect(outcome.outcome).toBe('policy_blocked')
    expect(repo.claim).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('still runs a low, auto kind', async () => {
    mockApps = [lowShrimp({})]
    const { repo, approve } = setup(proposal({ risk: 'low' }))
    expect((await approve({ channel: 'autopilot' })).outcome).not.toBe('policy_blocked')
    expect(repo.claim).toHaveBeenCalled()
  })

  it('does not apply to a person on the web', async () => {
    const { repo, approve } = setup(proposal())
    await approve()
    expect(repo.claim).toHaveBeenCalled()
  })
})
