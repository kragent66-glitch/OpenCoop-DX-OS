/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied, and only when OUTBOX_TEST_DATABASE_URL is set
// (scripts/db-integration.sh sets it). Cooperatives are named with a per-run suffix so the rows of other tests do not matter.

export {}

const url = process.env.OUTBOX_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('OUTBOX_TEST_DATABASE_URL must point at 127.0.0.1 or localhost')
}
const maybe = url ? describe : describe.skip

maybe('agent events of core.outbox on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let readAgentEvents: typeof import('@/infrastructure/db/outbox/agent-events').readAgentEvents
  let ackAgentEvents: typeof import('@/infrastructure/db/outbox/agent-events').ackAgentEvents
  const suffix = String(Date.now()).slice(-6)
  const A = `EA${suffix}`
  const B = `EB${suffix}`

  // One committed event (its own statement, so its own transaction).
  const put = async (htx: string | null, topic: string, subject: string | null = null): Promise<number> => {
    const rows = await prisma.$queryRaw<{ id: bigint }[]>`
      INSERT INTO core.outbox (htx_code, topic, subject, payload) VALUES (${htx}, ${topic}, ${subject}, '{"n": 1}'::jsonb) RETURNING id`
    return Number(rows[0].id)
  }

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    ;({ readAgentEvents, ackAgentEvents } = require('@/infrastructure/db/outbox/agent-events'))
  })
  afterAll(async () => { await prisma.$disconnect() })

  it('serves only the events of its own cooperative, in id order, never the system-wide ones', async () => {
    const a1 = await put(A, 'tea.leaf_ticket.created', 'a-1')
    await put(B, 'tea.leaf_ticket.created', 'b-1')
    await put(null, 'core.notification.created', 'system-1')
    const a2 = await put(A, 'core.proposal.created', 'a-2')
    const forA = await readAgentEvents(A, 100)
    expect(forA.events.map((e) => e.id)).toEqual([a1, a2])
    expect(forA.events[0]).toMatchObject({ topic: 'tea.leaf_ticket.created', subject: 'a-1', payload: { n: 1 } })
    expect(forA.events.every((e) => !('htx_code' in e))).toBe(true)
    const forB = await readAgentEvents(B, 100)
    expect(forB.events.map((e) => e.subject)).toEqual(['b-1'])
    expect((await readAgentEvents(`NONE${suffix}`, 100)).events).toEqual([])
  })

  it('limit bounds the page, and an ack moves the cursor so the next read starts after it', async () => {
    const before = await readAgentEvents(A, 100)
    expect(before.events.length).toBeGreaterThanOrEqual(2)
    const page = await readAgentEvents(A, 1)
    expect(page.events).toHaveLength(1)
    expect(await ackAgentEvents(A, page.events[0].id)).toBe(page.events[0].id)
    const rest = await readAgentEvents(A, 100)
    expect(rest.events.map((e) => e.id)).toEqual(before.events.slice(1).map((e) => e.id))
    expect(rest.cursor).toBe(page.events[0].id)
  })

  it('the cursor is a row in the database: a new client (a restart) continues from it', async () => {
    const rows = await prisma.$queryRaw<{ last_id: bigint }[]>`SELECT last_id FROM core.outbox_cursors WHERE consumer = ${`agent:${A}`}`
    expect(rows).toHaveLength(1)
    expect((await readAgentEvents(A, 100)).cursor).toBe(Number(rows[0].last_id))
  })

  it('an ack never moves the cursor backwards', async () => {
    const all = await readAgentEvents(A, 100)
    const last = all.events[all.events.length - 1].id
    expect(await ackAgentEvents(A, last)).toBe(last)
    expect(await ackAgentEvents(A, all.events[0].id)).toBe(last) // an older event of its own: no move back
    expect((await readAgentEvents(A, 100)).events).toEqual([])
  })

  it('an ack of an event it cannot read is refused: beyond the newest, another cooperative\'s, or one without a cooperative', async () => {
    const bId = await put(B, 'tea.leaf_ticket.created', 'b-2')
    const systemId = await put(null, 'core.notification.created', 'system-2')
    await expect(ackAgentEvents(A, bId + 1000)).rejects.toThrow('INVALID_LAST_ID')
    await expect(ackAgentEvents(`NONE${suffix}`, bId)).rejects.toThrow('INVALID_LAST_ID')
    await expect(ackAgentEvents(A, bId)).rejects.toThrow('INVALID_LAST_ID')
    await expect(ackAgentEvents(A, systemId)).rejects.toThrow('INVALID_LAST_ID')
    expect((await readAgentEvents(B, 100)).events.map((e) => e.subject)).toEqual(['b-1', 'b-2'])
    const bCursor = await prisma.$queryRaw<{ last_id: bigint }[]>`SELECT last_id FROM core.outbox_cursors WHERE consumer = ${`agent:${B}`}`
    expect(bCursor.map((r) => Number(r.last_id))).toEqual([])
  })

  // A inserts first (lower id) and commits last; B inserts second and commits first. While A is open nothing may hide A, and
  // after it commits every event is read exactly once.
  it('an event that commits late is never passed by the cursor', async () => {
    const C = `EC${suffix}`
    const seen: number[] = []
    const drain = async () => {
      for (;;) {
        const page = await readAgentEvents(C, 100)
        if (page.events.length === 0) return
        seen.push(...page.events.map((e) => e.id))
        await ackAgentEvents(C, page.events[page.events.length - 1].id)
      }
    }
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let opened: () => void = () => {}
    const open = new Promise<void>((resolve) => { opened = resolve })
    let aId = 0
    const txA = prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO core.outbox (htx_code, topic, subject) VALUES (${C}, 'tea.leaf_ticket.created', 'late-a') RETURNING id`
      aId = Number(rows[0].id)
      opened()
      await gate
    }, { timeout: 30000 })
    await open
    const bId = await put(C, 'tea.leaf_ticket.created', 'late-b')
    expect(aId).toBeLessThan(bId)
    await drain() // A is open
    expect(seen).not.toContain(aId)
    release()
    await txA
    await drain()
    expect(seen.slice().sort((x, y) => x - y)).toEqual([aId, bId])
  })
})
