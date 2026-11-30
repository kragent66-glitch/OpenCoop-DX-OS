/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = { $executeRaw: jest.fn(), $queryRaw: jest.fn() }
  return { prisma: { tx, $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)) } }
})

const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: { $queryRaw: jest.Mock } } }
const emit = emitEvent as jest.Mock
const decision = { userId: 'u1', userName: 'Nguyen Van A', role: 'manager', channel: 'web', note: 'private note', editedPayload: undefined }
const row = { id: 'pr1', htx_code: 'TC', kind: 'journal.approve', agent: 'journal-review', risk: 'medium', payload: { entry_ids: ['e1'] }, evidence: { sha256: 'abc' }, created_at: new Date(), expires_at: new Date(), decided_at: new Date() }

beforeEach(() => { jest.clearAllMocks(); prisma.tx.$queryRaw.mockReset() })

it('core.proposal.created: emitted in the transaction of the insert, for its cooperative, without payload or reason text', async () => {
  prisma.tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'pr1' }])
  await new PrismaProposalRepository().create({
    htxCode: 'TC', runId: null, agent: 'journal-review', kind: 'journal.approve', payload: { entry_ids: ['e1'] }, reasonVi: 'free text reason',
    evidence: { rows: [], sha256: 'abc' }, confidence: 0.9, risk: 'medium', origin: 'agent', requestedBy: null, dedupeKey: 'k1', subjects: ['e1'],
    expiresAt: new Date('2026-11-27T00:00:00.000Z'),
  } as never)
  expect(emit).toHaveBeenCalledTimes(1)
  const [tx, event] = emit.mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual({
    topic: 'core.proposal.created', htxCode: 'TC', subject: 'pr1',
    payload: { proposal_id: 'pr1', kind: 'journal.approve', agent: 'journal-review', risk: 'medium', origin: 'agent' },
  })
})

it('core.proposal.created: a proposal the insert skipped (a duplicate) emits nothing', async () => {
  prisma.tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([])
  const res = await new PrismaProposalRepository().create({
    htxCode: 'TC', runId: null, agent: 'a', kind: 'journal.approve', payload: {}, reasonVi: 'x', evidence: { rows: [], sha256: 'abc' },
    confidence: 0.9, risk: 'medium', origin: 'agent', requestedBy: null, dedupeKey: 'k1', subjects: ['e1'], expiresAt: new Date(),
  } as never)
  expect(res).toBeNull()
  expect(emit).not.toHaveBeenCalled()
})

it('core.proposal.decided: an approval emits decision approved with the channel, without the note or the name', async () => {
  prisma.tx.$queryRaw.mockResolvedValueOnce([{ ...row, status: 'approved' }])
  await new PrismaProposalRepository().claim('TC', 'pr1', decision as never)
  expect(emit).toHaveBeenCalledTimes(1)
  const [tx, event] = emit.mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual({
    topic: 'core.proposal.decided', htxCode: 'TC', subject: 'pr1',
    payload: { proposal_id: 'pr1', kind: 'journal.approve', agent: 'journal-review', risk: 'medium', decision: 'approved', channel: 'web' },
  })
})

it('core.proposal.decided: a rejection emits decision rejected; a claim that matched nothing emits nothing', async () => {
  prisma.tx.$queryRaw.mockResolvedValueOnce([{ ...row, status: 'rejected' }])
  await new PrismaProposalRepository().markRejected('TC', 'pr1', decision as never)
  expect(emit.mock.calls[0][1]).toMatchObject({ topic: 'core.proposal.decided', htxCode: 'TC', payload: { decision: 'rejected', channel: 'web' } })
  emit.mockClear()
  prisma.tx.$queryRaw.mockResolvedValueOnce([])
  expect(await new PrismaProposalRepository().claim('TC', 'pr1', decision as never)).toBeNull()
  expect(emit).not.toHaveBeenCalled()
})
