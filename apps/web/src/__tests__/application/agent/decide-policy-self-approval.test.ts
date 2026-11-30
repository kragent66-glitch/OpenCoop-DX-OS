/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// `self_approval` always allows until Task 5a, so its mapping in decide() is tested against a stubbed evaluator.
import { evidenceDigest } from '@/domain/agent/evidence'
import type { Proposal } from '@/domain/agent/proposal'

const mockEvaluate = jest.fn()
jest.mock('@/application/agent/policy/evaluate-policy', () => ({ evaluateProposalPolicy: (...args: unknown[]) => mockEvaluate(...args) }))

import { DecideProposalUseCase } from '@/application/agent/DecideProposalUseCase'

const proposal: Proposal = {
  id: '00000000-0000-0000-0000-000000000001', htxCode: 'TC', runId: null, agent: 'assistant', kind: 'notification.internal',
  payload: { template: 'sensor_silent', slots: { parcel_code: 'P-TC-003', sensor: 'soil_moisture', hours: 8 }, subjects: ['sensor_silent:reading-1'] }, reasonVi: 'x', evidence: { rows: [], sha256: evidenceDigest([]) },
  confidence: null, risk: 'low', status: 'proposed', origin: 'user', requestedBy: 'm1', dedupeKey: 'k',
  createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date('2099-12-31T00:00:00Z'), decidedBy: null, decidedByName: null,
  decidedAt: null, decisionChannel: null, decisionNote: null, editedPayload: null, executedAt: null, result: null,
}
const manager = { userId: 'm1', role: 'manager' as const, htxCode: 'TC', htxProfileId: 'h' }
const block = (rule: string) => ({ rule, outcome: 'block', reason_vi: `${rule} bị chặn` })

function run() {
  const repo = {
    findById: jest.fn(async () => proposal), claim: jest.fn(), markRejected: jest.fn(), markStale: jest.fn(), markExpired: jest.fn(),
    markExecuted: jest.fn(), markFailed: jest.fn(),
  }
  return { repo, outcome: new DecideProposalUseCase(repo as never, undefined, jest.fn()).execute({ proposalId: proposal.id, tenant: manager, userName: 'T', decision: 'approve', channel: 'web' }) }
}

it('a self_approval-only block is self_approval and the proposal stays proposed', async () => {
  mockEvaluate.mockResolvedValue({ verdicts: [block('self_approval')], checkUnavailable: false, staleReasonVi: null })
  const { repo, outcome } = run()
  expect(await outcome).toEqual({ outcome: 'self_approval' })
  expect(repo.claim).not.toHaveBeenCalled()
})

it('self_approval next to another block is policy_blocked with every reason', async () => {
  mockEvaluate.mockResolvedValue({ verdicts: [block('self_approval'), block('bounds')], checkUnavailable: false, staleReasonVi: 'late' })
  const { repo, outcome } = run()
  expect(await outcome).toEqual({
    outcome: 'policy_blocked',
    reasons: [
      { rule: 'self_approval', reason_vi: 'self_approval bị chặn' },
      { rule: 'bounds', reason_vi: 'bounds bị chặn' },
    ],
  })
  expect(repo.markStale).not.toHaveBeenCalled()
})
