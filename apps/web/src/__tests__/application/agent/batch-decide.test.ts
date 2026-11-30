/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { BatchDecideProposalsUseCase } from '@/application/agent/BatchDecideProposalsUseCase'
import type { DecideProposalOutcome } from '@/application/agent/DecideProposalUseCase'
import type { Proposal } from '@/domain/agent/proposal'
import { DomainError, ForbiddenError, ValidationError } from '@/domain/errors'

const manager = { userId: 'm1', role: 'manager' as const, htxCode: 'TC', htxProfileId: 'h' }
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

function proposal(n: number, overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: id(n), htxCode: 'TC', runId: null, agent: 'daily-campaign', kind: 'notification.internal', payload: {}, reasonVi: 'x',
    evidence: { rows: [], sha256: 's' }, confidence: null, risk: 'low', status: 'proposed', origin: 'agent', requestedBy: null,
    dedupeKey: `k${n}`, createdAt: new Date(), expiresAt: new Date('2099-01-01'), decidedBy: null, decidedByName: null, decidedAt: null,
    decisionChannel: null, decisionNote: null, editedPayload: null, executedAt: null, result: null, ...overrides,
  }
}

function setup(rows: Record<string, Proposal>, outcomes: (input: { proposalId: string }) => DecideProposalOutcome | Promise<DecideProposalOutcome>, clock?: () => number, budget?: number) {
  const decide = jest.fn(async (input: { proposalId: string }) => outcomes(input))
  const repo = { findById: jest.fn(async (_htx: string, proposalId: string) => rows[proposalId] ?? null) }
  return { decide, repo, useCase: new BatchDecideProposalsUseCase(decide as never, repo, clock, budget) }
}
const input = (ids: string[], extra: object = {}) => ({ ids, decision: 'approve' as const, tenant: manager, userName: 'Trưởng', ...extra })
const executed: DecideProposalOutcome = { outcome: 'executed', result: {} }

describe('BatchDecideProposalsUseCase', () => {
  it('decides in request order on channel web and returns one result per id', async () => {
    const { useCase, decide } = setup({ [id(1)]: proposal(1), [id(2)]: proposal(2) }, () => executed)
    const results = await useCase.execute(input([id(2), id(1)]))
    expect(results).toEqual([{ id: id(2), outcome: 'executed' }, { id: id(1), outcome: 'executed' }])
    expect(decide.mock.calls.map((c) => c[0])).toEqual([
      expect.objectContaining({ proposalId: id(2), channel: 'web', decision: 'approve' }),
      expect.objectContaining({ proposalId: id(1), channel: 'web' }),
    ])
  })

  it('stops starting items when the budget is spent: the rest are not_processed (fake clock)', async () => {
    let now = 0
    const { useCase, decide } = setup({ [id(1)]: proposal(1), [id(2)]: proposal(2), [id(3)]: proposal(3) }, () => { now += 20_000; return executed }, () => now, 25_000)
    const results = await useCase.execute(input([id(1), id(2), id(3)]))
    expect(results.map((r) => r.outcome)).toEqual(['executed', 'executed', 'not_processed'])
    expect(decide).toHaveBeenCalledTimes(2)
  })

  it('an id of another cooperative (not returned by the scoped read) is not_found, and is never decided', async () => {
    const { useCase, decide, repo } = setup({ [id(1)]: proposal(1) }, () => executed)
    const results = await useCase.execute(input([id(1), id(9)]))
    expect(results).toEqual([{ id: id(1), outcome: 'executed' }, { id: id(9), outcome: 'not_found' }])
    expect(repo.findById).toHaveBeenCalledWith('TC', id(9))
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('refuses kinds that differ with BATCH_MIXED_KINDS before deciding anything', async () => {
    const { useCase, decide } = setup({ [id(1)]: proposal(1), [id(2)]: proposal(2, { kind: 'notification.households' }) }, () => executed)
    const error = await useCase.execute(input([id(1), id(2)])).catch((e) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect((error as ValidationError).code).toBe('BATCH_MIXED_KINDS')
    expect(decide).not.toHaveBeenCalled()
  })

  it('a missing id does not count towards mixed kinds', async () => {
    const { useCase } = setup({ [id(1)]: proposal(1) }, () => executed)
    await expect(useCase.execute(input([id(1), id(9)]))).resolves.toHaveLength(2)
  })

  it('reject needs a note', async () => {
    const { useCase, decide } = setup({ [id(1)]: proposal(1) }, () => executed)
    await expect(useCase.execute(input([id(1)], { decision: 'reject' }))).rejects.toBeInstanceOf(ValidationError)
    await expect(useCase.execute(input([id(1)], { decision: 'reject', note: '   ' }))).rejects.toBeInstanceOf(ValidationError)
    expect(decide).not.toHaveBeenCalled()
  })

  it('reject passes the same note to every item', async () => {
    const { useCase, decide } = setup({ [id(1)]: proposal(1), [id(2)]: proposal(2) }, () => ({ outcome: 'rejected' }))
    const results = await useCase.execute(input([id(1), id(2)], { decision: 'reject', note: 'Sai số liệu' }))
    expect(results.map((r) => r.outcome)).toEqual(['rejected', 'rejected'])
    expect(decide.mock.calls.every((c) => (c[0] as { note?: string }).note === 'Sai số liệu')).toBe(true)
  })

  it('leaves high, food-safety and require_human items alone as not_eligible', async () => {
    const rows = {
      [id(1)]: proposal(1, { risk: 'high' }),
      [id(2)]: proposal(2, { policy: { verdicts: [{ rule: 'money', outcome: 'require_human', reason_vi: 'x' }], evaluated_at: 'x', digest: 'd' } }),
      [id(3)]: proposal(3),
    }
    const { useCase, decide } = setup(rows, () => executed)
    const results = await useCase.execute(input([id(1), id(2), id(3)]))
    expect(results.map((r) => r.outcome)).toEqual(['not_eligible', 'not_eligible', 'executed'])
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('journal.approve (food safety) is not_eligible even at medium risk with no stored policy', async () => {
    const { useCase, decide } = setup({ [id(1)]: proposal(1, { kind: 'journal.approve', risk: 'medium' }) }, () => executed)
    expect((await useCase.execute(input([id(1)])))[0].outcome).toBe('not_eligible')
    expect(decide).not.toHaveBeenCalled()
  })

  it('maps the use case outcomes and carries the Vietnamese messages', async () => {
    const outcomes: Record<string, DecideProposalOutcome> = {
      [id(1)]: { outcome: 'policy_blocked', reasons: [{ rule: 'bounds', reason_vi: 'Quá ngưỡng.' }] },
      [id(2)]: { outcome: 'self_approval' },
      [id(3)]: { outcome: 'check_unavailable' },
      [id(4)]: { outcome: 'stale', reasonVi: 'Ao đã ngừng.' },
      [id(5)]: { outcome: 'failed', error: 'Lỗi.' },
      [id(6)]: { outcome: 'already_decided', by: 'A', at: null, status: 'rejected' },
      [id(7)]: { outcome: 'expired' },
    }
    const rows = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [id(n), proposal(n)]))
    const { useCase } = setup(rows, ({ proposalId }) => outcomes[proposalId])
    const results = await useCase.execute(input([1, 2, 3, 4, 5, 6, 7].map(id)))
    expect(results).toEqual([
      { id: id(1), outcome: 'policy_blocked', message_vi: 'Quá ngưỡng.' },
      { id: id(2), outcome: 'self_approval' },
      { id: id(3), outcome: 'check_unavailable' },
      { id: id(4), outcome: 'stale', message_vi: 'Ao đã ngừng.' },
      { id: id(5), outcome: 'failed', message_vi: 'Lỗi.' },
      { id: id(6), outcome: 'already_decided' },
      { id: id(7), outcome: 'expired' },
    ])
  })

  it('one item that throws does not stop the rest', async () => {
    const errors = [new ForbiddenError('Bạn không có quyền'), new DomainError('Không được'), new Error('boom')]
    const rows = Object.fromEntries([1, 2, 3, 4].map((n) => [id(n), proposal(n)]))
    const { useCase } = setup(rows, ({ proposalId }) => {
      const n = Number(proposalId.slice(-2))
      if (n <= 3) throw errors[n - 1]
      return executed
    })
    const results = await useCase.execute(input([1, 2, 3, 4].map(id)))
    expect(results.map((r) => r.outcome)).toEqual(['not_eligible', 'failed', 'failed', 'executed'])
    expect(results[2].message_vi).not.toContain('boom')
  })
})
