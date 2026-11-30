/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import { AppCheckUnavailableError } from '@/application/agent/app-actions/AppCheckUnavailableError'
import { canonicalJson, evidenceDigest, sha256Hex } from '@/domain/agent/evidence'
import { PolicyBlockedError, PolicyCheckUnavailableError } from '@/domain/errors'

let mockApps: AgentAppRecord[] = []
const mockCheck = jest.fn()

jest.mock('@/application/agent/app-actions/default-app-actions', () => ({
  appActionCatalog: new (jest.requireActual('@/application/agent/app-actions/AppActionCatalog').AppActionCatalog)(
    { listAgentApps: async () => mockApps, expireOrphaned: async () => 0 },
    jest.fn(),
    0
  ),
  appActorCheck: (call: unknown) => mockCheck(call),
}))

import { CreateProposalUseCase } from '@/application/agent/CreateProposalUseCase'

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
        approver_roles: ['manager'],
        origins: ['agent', 'user'],
        starters: ['farmer', 'officer'],
        path: '/agent/actions/record-feeding',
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

const withPayload = (payload: Record<string, unknown>) => {
  const row = { table: 'app:shrimp-farm', id: 'A1', sha256: sha256Hex(canonicalJson(payload)) }
  return { payload, evidence: { rows: [row], sha256: evidenceDigest([row]) } }
}

const base = { htxCode: 'ST', agent: 'app:shrimp-farm', kind: KIND, reasonVi: 'Cho ăn sáng', origin: 'agent' as const, ...withPayload({ pond_code: 'A1', amount_kg: 20 }) }

describe('CreateProposalUseCase policy', () => {
  let repo: { create: jest.Mock; createdSince: jest.Mock }
  beforeEach(() => {
    mockApps = [shrimp]
    mockCheck.mockReset()
    mockCheck.mockResolvedValue({ ok: true, reasonVi: '' })
    repo = { create: jest.fn(async () => ({ id: 'new' })), createdSince: jest.fn(async () => false) }
  })
  const run = (input: object) => new CreateProposalUseCase(repo).execute({ ...base, ...input })

  it('a payload over the bound is refused with the plugin reason and nothing is created', async () => {
    const error = await run(withPayload({ pond_code: 'A1', amount_kg: 250 })).catch((e) => e)
    expect(error).toBeInstanceOf(PolicyBlockedError)
    expect((error as PolicyBlockedError).reasons).toEqual([{ rule: 'bounds', reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' }])
    expect((error as PolicyBlockedError).code).toBe('POLICY_BLOCKED')
    expect(repo.create).not.toHaveBeenCalled()
  })

  it('an agent draft stores its verdicts and digest and does not call the plugin check', async () => {
    await run({})
    expect(mockCheck).not.toHaveBeenCalled()
    const record = repo.create.mock.calls[0][0]
    expect(record.policy.verdicts).toEqual([expect.objectContaining({ rule: 'bounds', outcome: 'allow' })])
    expect(record.policy.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(new Date(record.policy.evaluated_at).toString()).not.toBe('Invalid Date')
    expect(record).toEqual(expect.objectContaining({ requestedByName: null, requestedByRole: null, sourceRef: null, replyChannel: null }))
  })

  it('a user draft from a starter role calls the check, and carries the sender fields to the repository', async () => {
    await run({ origin: 'user', requestedBy: 'u9', requesterRole: 'farmer', requestedByName: 'Nguyễn Thị Hoa', sourceRef: 'zalo:1', replyChannel: 'zalo' })
    expect(mockCheck).toHaveBeenCalledWith(expect.objectContaining({ appId: 'shrimp-farm', name: 'pond_active', actor: { userId: 'u9', role: 'farmer', htxCode: 'ST' } }))
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ requestedByName: 'Nguyễn Thị Hoa', requestedByRole: 'farmer', sourceRef: 'zalo:1', replyChannel: 'zalo' })
    )
  })

  it('a user draft from a role outside starters is blocked by rbac', async () => {
    const error = await run({ origin: 'user', requestedBy: 'u9', requesterRole: 'accountant' }).catch((e) => e)
    expect(error).toBeInstanceOf(PolicyBlockedError)
    expect((error as PolicyBlockedError).reasons.map((r) => r.rule)).toEqual(['rbac'])
    expect(repo.create).not.toHaveBeenCalled()
  })

  it('a clean ok false of the check refuses a user draft with the app reason', async () => {
    mockCheck.mockResolvedValue({ ok: false, reasonVi: 'Ao A1 đã ngừng nuôi.' })
    const error = await run({ origin: 'user', requestedBy: 'u9', requesterRole: 'farmer' }).catch((e) => e)
    expect(error).toBeInstanceOf(PolicyBlockedError)
    expect((error as PolicyBlockedError).reasons).toEqual([{ rule: 'plugin_checks', reason_vi: 'Ao A1 đã ngừng nuôi.' }])
  })

  it('a check that gives no answer refuses with POLICY_CHECK_UNAVAILABLE and creates nothing', async () => {
    mockCheck.mockRejectedValue(new AppCheckUnavailableError())
    const error = await run({ origin: 'user', requestedBy: 'u9', requesterRole: 'farmer' }).catch((e) => e)
    expect(error).toBeInstanceOf(PolicyCheckUnavailableError)
    expect(repo.create).not.toHaveBeenCalled()
  })

  it('a built-in food-safety kind stores a require_human verdict', async () => {
    const rows = [{ table: 'journal_entries', id: 'entry-1', sha256: 'h' }]
    await new CreateProposalUseCase(repo, { journal_entries: async () => ({ id: 'entry-1' }) } as never).execute({
      htxCode: 'TC', agent: 'journal-review', kind: 'journal.approve', payload: { entry_ids: ['entry-1'] }, reasonVi: 'ok',
      evidence: { rows, sha256: evidenceDigest(rows) }, origin: 'agent',
    })
    expect(repo.create.mock.calls[0][0].policy.verdicts).toEqual([expect.objectContaining({ rule: 'food_safety', outcome: 'require_human' })])
  })
})
