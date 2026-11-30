/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import { intakeFileEvidence, intakeFileValues } from '@/application/agent/actions/journal-evidence'
import { evidenceDigest } from '@/domain/agent/evidence'
import type { Proposal } from '@/domain/agent/proposal'

let mockApps: AgentAppRecord[] = []
jest.mock('@/application/agent/app-actions/default-app-actions', () => ({
  appActionCatalog: new (jest.requireActual('@/application/agent/app-actions/AppActionCatalog').AppActionCatalog)(
    { listAgentApps: async () => mockApps, expireOrphaned: async () => 0 },
    jest.fn(),
    0
  ),
  appActorCheck: jest.fn(async () => ({ ok: true, reasonVi: '' })),
}))

import { DecideProposalUseCase } from '@/application/agent/DecideProposalUseCase'

const KIND = 'app.shrimp-farm.record_feeding'
const KEY = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'
const BYTES = Buffer.from('photo')
const shrimp: AgentAppRecord = {
  appId: 'shrimp-farm',
  htxCodes: ['ST'],
  agent: {
    actions: [
      {
        name: 'record_feeding', title_vi: 'Ghi cho ăn', risk: 'low', approver_roles: ['manager', 'officer'],
        origins: ['user'], starters: ['farmer'], photo: 'optional', path: '/agent/actions/record-feeding',
        payload: { type: 'object', required: ['pond_code'], additionalProperties: false, properties: { pond_code: { type: 'string', maxLength: 20 } } },
      },
    ],
  },
}
const row = intakeFileEvidence(KEY, BYTES)
const manager = { userId: 'm1', role: 'manager' as const, htxCode: 'ST', htxProfileId: 'h' }
const proposal = (): Proposal => ({
  id: '00000000-0000-0000-0000-000000000001', htxCode: 'ST', runId: null, agent: 'assistant', kind: KIND, payload: { pond_code: 'A1' },
  reasonVi: 'x', evidence: { rows: [row], sha256: evidenceDigest([row]) }, confidence: null, risk: 'low', status: 'proposed', origin: 'user',
  requestedBy: 'u-farmer', requestedByName: 'Hoa', requestedByRole: 'farmer', dedupeKey: 'user:t', createdAt: new Date('2026-12-01T00:00:00Z'),
  expiresAt: new Date('2099-12-31T00:00:00Z'), decidedBy: null, decidedByName: null, decidedAt: null, decisionChannel: null,
  decisionNote: null, editedPayload: null, executedAt: null, result: null,
} as Proposal)

function setup(file: (htx: string, key: string) => Promise<Record<string, unknown> | null>) {
  const p = proposal()
  const repo = {
    findById: jest.fn(async () => p),
    claim: jest.fn(async () => ({ ...p, status: 'approved' as const })),
    markRejected: jest.fn(),
    markStale: jest.fn(async () => true),
    markExpired: jest.fn(),
    markExecuted: jest.fn(async () => undefined),
    markFailed: jest.fn(async () => undefined),
  }
  const execute = jest.fn(async () => ({ done: true }))
  const useCase = new DecideProposalUseCase(repo as never, { file } as never, execute)
  const approve = () => useCase.execute({ proposalId: p.id, tenant: manager, userName: 'Trưởng', decision: 'approve', channel: 'web' })
  return { repo, execute, approve }
}

beforeEach(() => { mockApps = [shrimp] })

describe('deciding a draft with a photo', () => {
  it('executes when the photo is unchanged', async () => {
    const { repo, execute, approve } = setup(async () => intakeFileValues(KEY, BYTES))
    expect((await approve()).outcome).toBe('executed')
    expect(repo.markStale).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalled()
  })

  it('is stale, with a reason, when the photo is gone (deleted or quarantined)', async () => {
    const { repo, execute, approve } = setup(async () => null)
    const outcome = await approve()
    expect(outcome).toMatchObject({ outcome: 'stale', reasonVi: expect.stringContaining('Ảnh') })
    expect(repo.markStale).toHaveBeenCalledWith('ST', expect.any(String), expect.objectContaining({ reasonVi: expect.stringContaining('Ảnh') }))
    expect(repo.claim).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('is stale when the bytes were replaced', async () => {
    const { repo, execute, approve } = setup(async () => intakeFileValues(KEY, Buffer.from('other')))
    expect((await approve()).outcome).toBe('stale')
    expect(repo.markStale).toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('answers check_unavailable on a storage error and leaves the proposal open', async () => {
    const { repo, execute, approve } = setup(async () => { throw new Error('minio down') })
    expect(await approve()).toEqual({ outcome: 'check_unavailable' })
    expect(repo.markStale).not.toHaveBeenCalled()
    expect(repo.claim).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('answers check_unavailable when the photo read stalls past 3 s', async () => {
    jest.useFakeTimers()
    try {
      const { repo, execute, approve } = setup(() => new Promise(() => undefined))
      const pending = approve()
      await jest.advanceTimersByTimeAsync(3_001)
      expect(await pending).toEqual({ outcome: 'check_unavailable' })
      expect(repo.markStale).not.toHaveBeenCalled()
      expect(execute).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
})
