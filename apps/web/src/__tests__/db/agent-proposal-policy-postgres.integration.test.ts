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

  it('refuses a reply channel or role outside the allowed set, and answers null for a second row with the same source_ref', async () => {
    await expect(repo.create(record(3, { replyChannel: 'sms' }))).rejects.toThrow()
    await expect(repo.create(record(4, { requestedByRole: 'admin' }))).rejects.toThrow()
    await repo.create(record(5, { sourceRef: 'zalo:dup' }))
    // The source index is the dedupe of a user draft, so a repeat is "already there" (null), never an error.
    expect(await repo.create(record(6, { sourceRef: 'zalo:dup' }))).toBeNull()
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

  it('one source message is one draft even after the first was decided; another source is another draft (Review Focus 4)', async () => {
    const first = (await repo.create(record(11, { sourceRef: 'telegram:42:900', dedupeKey: 'user:telegram:42:900' })))!.id
    await repo.claim(HTX, first, { userId: 'm1', userName: 'Trưởng', role: 'manager', channel: 'web', note: null, editedPayload: null })
    await repo.markExecuted(first, { ok: true }, { actorId: 'm1' })
    expect((await repo.findById(HTX, first))?.status).toBe('executed')
    expect(await repo.create(record(12, { sourceRef: 'telegram:42:900', dedupeKey: 'user:telegram:42:900' }))).toBeNull()
    expect(await repo.create(record(13, { sourceRef: 'telegram:42:901', dedupeKey: 'user:telegram:42:901' }))).not.toBeNull()
  })

  it('an assistant request keeps the Telegram message id and accepts the accountant role', async () => {
    const { PrismaAssistantRequestRepository } = require('@/infrastructure/db/telegram/PrismaAssistantRequestRepository')
    const requests = new PrismaAssistantRequestRepository()
    const id = await requests.create({ htxCode: HTX, telegramUserId: '99001', chatId: '99001', userId: 'u1', role: 'accountant', text: 'cho ao A1 ăn 12 kg', messageId: '7001' })
    expect(await requests.find(id)).toMatchObject({ role: 'accountant', messageId: '7001' })
    const bare = await requests.create({ htxCode: HTX, telegramUserId: '99001', chatId: '99001', userId: 'u1', role: 'farmer', text: 'x' })
    expect((await requests.find(bare))?.messageId).toBeNull()
    expect((await requests.find(bare))?.photoKey).toBeNull()
    const KEY = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'
    const withPhoto = await requests.create({ htxCode: HTX, telegramUserId: '99001', chatId: '99001', userId: 'u1', role: 'farmer', text: 'x', messageId: '7002', photoKey: KEY })
    expect(await requests.find(withPhoto)).toMatchObject({ photoKey: KEY })
    // Expiry hands back the photo key, so the photo can be deleted; a request without a photo returns none.
    const expired = await requests.expireOlderThan(new Date(Date.now() + 60_000))
    expect(expired.filter((r: { photoKey?: string }) => r.photoKey === KEY)).toHaveLength(1)
    expect(expired.filter((r: { photoKey?: string }) => r.photoKey === undefined).length).toBeGreaterThanOrEqual(1)
    await expect(requests.create({ htxCode: HTX, telegramUserId: '99001', chatId: '99001', userId: 'u1', role: 'admin', text: 'x' })).rejects.toThrow()
    await prisma.$executeRaw`DELETE FROM platform.assistant_requests WHERE htx_code = ${HTX}`
  })
})
