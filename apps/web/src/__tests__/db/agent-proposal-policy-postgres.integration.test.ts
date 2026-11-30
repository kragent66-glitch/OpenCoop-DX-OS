/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied, and only when PROPOSAL_POLICY_TEST_DATABASE_URL is
// set (scripts/db-integration.sh sets it). Cooperatives carry a per-run suffix so the rows of other tests do not matter.

export {}

const url = process.env.PROPOSAL_POLICY_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('PROPOSAL_POLICY_TEST_DATABASE_URL must point at 127.0.0.1 or localhost')
}
const maybe = url ? describe : describe.skip

maybe('the policy columns of platform.agent_proposals on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let repo: import('@/infrastructure/db/agent/PrismaProposalRepository').PrismaProposalRepository
  const suffix = String(Date.now()).slice(-6)
  const HTX = `PP${suffix}`
  const evidence = { rows: [], sha256: 'e' }
  const stored = { verdicts: [{ rule: 'money', outcome: 'require_human', reason_vi: 'Liên quan tiền' }], evaluated_at: '2026-12-01T00:00:00.000Z', digest: 'd'.repeat(64) }

  const record = (n: number, extra: object = {}) => ({
    htxCode: HTX, runId: null, agent: 'assistant', kind: 'notification.internal', payload: { n }, reasonVi: 'x', evidence,
    confidence: null, risk: 'low' as const, origin: 'user' as const, requestedBy: 'u1', dedupeKey: `k${n}`, subjects: [`s${n}`],
    expiresAt: new Date(Date.now() + 3_600_000), ...extra,
  })

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { PrismaProposalRepository } = require('@/infrastructure/db/agent/PrismaProposalRepository')
    repo = new PrismaProposalRepository()
  })
  afterAll(async () => { await prisma.$disconnect() })

  it('stores and reads back the policy, the sender and the reply channel', async () => {
    const created = await repo.create(record(1, { policy: stored, requestedByName: 'Nguyễn Thị Hoa & Co', requestedByRole: 'farmer', replyChannel: 'zalo', sourceRef: 'zalo:m1' }))
    const found = await repo.findById(HTX, created!.id)
    expect(found).toMatchObject({ policy: stored, requestedByName: 'Nguyễn Thị Hoa & Co', requestedByRole: 'farmer', replyChannel: 'zalo', sourceRef: 'zalo:m1' })
    expect((await repo.list(HTX, { limit: 10 })).find((p) => p.id === created!.id)?.policy).toEqual(stored)
  })

  it('a row without them reads back as NULL (a proposal from before 1.34.0)', async () => {
    const created = await repo.create(record(2))
    expect(await repo.findById(HTX, created!.id)).toMatchObject({ policy: null, requestedByName: null, requestedByRole: null, replyChannel: null, sourceRef: null })
  })

  it('refuses a reply channel or role outside the allowed set, and a second row with the same source_ref', async () => {
    await expect(repo.create(record(3, { replyChannel: 'sms' }))).rejects.toThrow()
    await expect(repo.create(record(4, { requestedByRole: 'admin' }))).rejects.toThrow()
    await repo.create(record(5, { sourceRef: 'zalo:dup' }))
    await expect(repo.create(record(6, { sourceRef: 'zalo:dup' }))).rejects.toThrow()
    await repo.create({ ...record(7, { sourceRef: 'zalo:dup' }), htxCode: `${HTX}X` })
  })

  it('markStale keeps the reason when given and leaves result alone otherwise', async () => {
    const withReason = (await repo.create(record(8)))!.id
    const without = (await repo.create(record(9)))!.id
    expect(await repo.markStale(HTX, withReason, { actorId: 'm1', reasonVi: 'Ao A1 đã ngừng nuôi.' })).toBe(true)
    expect(await repo.markStale(HTX, without, { actorId: 'm1' })).toBe(true)
    expect((await repo.findById(HTX, withReason))).toMatchObject({ status: 'stale', result: { reason_vi: 'Ao A1 đã ngừng nuôi.' } })
    expect((await repo.findById(HTX, without))).toMatchObject({ status: 'stale', result: null })
  })

  it('the claim and the execution record the rules and digest in the audit event', async () => {
    const id = (await repo.create(record(10)))!.id
    const policy = { rules: ['bounds', 'plugin_checks'] as ('bounds' | 'plugin_checks')[], digest: 'f'.repeat(64) }
    await repo.claim(HTX, id, { userId: 'm1', userName: 'Trưởng', role: 'manager', channel: 'web', note: null, editedPayload: null, policy })
    await repo.markExecuted(id, { ok: true }, { actorId: 'm1', policy })
    const rows = await prisma.$queryRaw<{ op: string; new_data: { policy?: unknown } }[]>`
      SELECT op, new_data FROM audit.events WHERE row_id = ${id} AND op IN ('agent.proposal.approved', 'agent.proposal.executed') ORDER BY id`
    expect(rows.map((r) => r.op)).toEqual(['agent.proposal.approved', 'agent.proposal.executed'])
    expect(rows.map((r) => r.new_data.policy)).toEqual([policy, policy])
  })
})
