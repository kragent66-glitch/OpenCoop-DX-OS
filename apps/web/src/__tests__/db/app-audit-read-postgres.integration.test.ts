/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied (audit schema only; no Prisma migration is
// needed), and only when APP_AUDIT_TEST_DATABASE_URL is set:
//   APP_AUDIT_TEST_DATABASE_URL=postgresql://... npx jest src/__tests__/db/app-audit-read-postgres.integration.test.ts
// It never runs in the normal suite, which has no database. It rewrites audit.events with the append-only triggers
// disabled, so use a database made for this.

export {}

const url = process.env.APP_AUDIT_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('APP_AUDIT_TEST_DATABASE_URL must point at 127.0.0.1 or localhost: this suite rewrites the audit chain')
}
const maybe = url ? describe : describe.skip

maybe('audit read for plugins on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let audit: import('@/infrastructure/db/apps/PrismaAppAuditRepository').PrismaAppAuditRepository
  const tc = { appId: 'hello-node', htxCode: 'TC', actor: 'app:hello-node' }
  const lb = { appId: 'hello-node', htxCode: 'LB', actor: 'app:hello-node' }
  const other = { appId: 'other-app', htxCode: 'TC', actor: 'app:other-app' }
  const write = (ctx: typeof tc, op: string, subject: string, details: Record<string, unknown> = {}) =>
    audit.record(ctx, { op, subject, details })

  // Triggers off for the statement's transaction only; the chain head is reset so each test starts from an empty chain.
  const resetChain = async () => {
    await prisma.$transaction([
      prisma.$executeRawUnsafe('ALTER TABLE audit.events DISABLE TRIGGER USER'),
      prisma.$executeRawUnsafe('ALTER TABLE audit.chain_head DISABLE TRIGGER USER'),
      prisma.$executeRawUnsafe('DELETE FROM audit.events'),
      prisma.$executeRawUnsafe(`UPDATE audit.chain_head SET last_id = NULL, last_hash = decode(repeat('00', 32), 'hex')`),
      prisma.$executeRawUnsafe('ALTER TABLE audit.events ENABLE TRIGGER USER'),
      prisma.$executeRawUnsafe('ALTER TABLE audit.chain_head ENABLE TRIGGER USER'),
    ])
  }

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { PrismaAppAuditRepository } = require('@/infrastructure/db/apps/PrismaAppAuditRepository')
    audit = new PrismaAppAuditRepository()
  })
  // Every call gets a repository of its own so no verdict is carried between tests.
  const freshRepository = () => {
    const { PrismaAppAuditRepository } = require('@/infrastructure/db/apps/PrismaAppAuditRepository')
    audit = new PrismaAppAuditRepository()
  }
  beforeEach(async () => {
    await resetChain()
    freshRepository()
  })
  afterAll(async () => { await prisma.$disconnect() })

  it('returns only the events of this app and this cooperative for the subject, newest first', async () => {
    await prisma.$executeRawUnsafe(
      `SELECT audit.append_event('app:hello-node', 'ponds', 'POND_STOCKED', 'pond:P1', 'x', NULL, '{"htx_code":"TC","details":{"n":0}}'::jsonb)`) // a row audit with a table_name
    await write(tc, 'POND_STOCKED', 'pond:P1', { n: 1 })
    await write(other, 'POND_STOCKED', 'pond:P1', { n: 2 }) // another app, same subject and cooperative
    await write(lb, 'POND_STOCKED', 'pond:P1', { n: 3 }) // same app and subject, another cooperative
    await write(tc, 'POND_STOCKED', 'pond:P2', { n: 4 }) // another subject
    await write(tc, 'POND_HARVESTED', 'pond:P1', { n: 5 })
    await prisma.$executeRawUnsafe(`SELECT audit.record_event('core', 'POND_STOCKED', 'pond:P1', '{"htx_code":"TC"}'::jsonb)`) // not an app

    const { events, chainIntact } = await audit.list(tc, 'pond:P1', 100)
    expect(events.map((e) => e.details)).toEqual([{ n: 5 }, { n: 1 }])
    expect(events.map((e) => e.op)).toEqual(['POND_HARVESTED', 'POND_STOCKED'])
    expect(events.every((e) => e.actor === 'app:hello-node' && e.subject === 'pond:P1')).toBe(true)
    expect(Number(events[0].eventId)).toBeGreaterThan(Number(events[1].eventId))
    expect(events[0].prevHash).toMatch(/^[0-9a-f]{64}$/)
    expect(events[0].eventHash).toMatch(/^[0-9a-f]{64}$/)
    expect(chainIntact).toBe(true)

    expect((await audit.list(lb, 'pond:P1', 100)).events.map((e) => e.details)).toEqual([{ n: 3 }])
    expect((await audit.list(other, 'pond:P1', 100)).events.map((e) => e.details)).toEqual([{ n: 2 }])
  })

  it('newest first is by event number, also across a change of digit count (9, 10, 11)', async () => {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('audit.events', 'id'), 7)`)
    for (let i = 1; i <= 5; i++) await write(tc, 'POND_FED', 'pond:P1', { i })
    expect((await audit.list(tc, 'pond:P1', 100)).events.map((e) => e.eventId)).toEqual(['12', '11', '10', '9', '8'])
  })

  it('limit bounds the list and keeps the newest', async () => {
    for (let i = 1; i <= 5; i++) await write(tc, 'POND_FED', 'pond:P1', { i })
    const { events } = await audit.list(tc, 'pond:P1', 2)
    expect(events.map((e) => e.details)).toEqual([{ i: 5 }, { i: 4 }])
  })

  it('a subject is matched whole, including characters that are special in SQL patterns', async () => {
    await write(tc, 'POND_FED', 'pond:%')
    await write(tc, 'POND_FED', 'pond:P1')
    expect((await audit.list(tc, 'pond:%', 10)).events).toHaveLength(1)
    expect((await audit.list(tc, "pond:P1' OR '1'='1", 10)).events).toHaveLength(0)
  })

  it('chain_intact is true on an untouched chain and false after one row is altered', async () => {
    await write(tc, 'POND_FED', 'pond:P1', { i: 1 })
    const target = await write(tc, 'POND_FED', 'pond:P1', { i: 2 })
    await write(tc, 'POND_FED', 'pond:P1', { i: 3 })
    expect((await audit.list(tc, 'pond:P1', 10)).chainIntact).toBe(true)

    await prisma.$transaction([
      prisma.$executeRawUnsafe('ALTER TABLE audit.events DISABLE TRIGGER USER'),
      prisma.$executeRawUnsafe(`UPDATE audit.events SET new_data = '{"htx_code":"TC","details":{"i":99}}'::jsonb WHERE id = ${target.eventId}`),
      prisma.$executeRawUnsafe('ALTER TABLE audit.events ENABLE TRIGGER USER'),
    ])
    expect((await audit.list(tc, 'pond:P1', 10)).chainIntact).toBe(true) // the verdict is kept for 30 s
    freshRepository()
    expect((await audit.list(tc, 'pond:P1', 10)).chainIntact).toBe(false)
    // A cooperative with no events of its own still gets no rows from the altered chain.
    expect((await audit.list(lb, 'pond:P1', 10)).events).toEqual([])
  })

  const alter = (id: string) => prisma.$transaction([
    prisma.$executeRawUnsafe('ALTER TABLE audit.events DISABLE TRIGGER USER'),
    prisma.$executeRawUnsafe(`UPDATE audit.events SET new_data = '{"htx_code":"TC","details":{"i":99}}'::jsonb WHERE id = ${id}`),
    prisma.$executeRawUnsafe('ALTER TABLE audit.events ENABLE TRIGGER USER'),
  ])

  it('the verdict covers the chain through the newest listed event: altering it is false', async () => {
    await write(tc, 'POND_FED', 'pond:P1', { i: 1 })
    const newest = await write(tc, 'POND_FED', 'pond:P1', { i: 2 })
    await alter(newest.eventId)
    expect((await audit.list(tc, 'pond:P1', 10)).chainIntact).toBe(false)
  })

  it('a row altered after the newest listed event does not change the verdict', async () => {
    const listed = await write(tc, 'POND_FED', 'pond:P1', { i: 1 })
    const later = await write(tc, 'POND_FED', 'pond:P2', { i: 2 }) // another subject, after the listed one
    await alter(later.eventId)
    const out = await audit.list(tc, 'pond:P1', 10)
    expect(out.events.map((e) => e.eventId)).toEqual([listed.eventId])
    expect(out.chainIntact).toBe(true)
  })
})
