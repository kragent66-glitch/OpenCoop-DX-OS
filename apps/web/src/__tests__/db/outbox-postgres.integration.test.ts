/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied (core.outbox is made by 15-core-outbox.sql, not
// by Prisma), and only when OUTBOX_TEST_DATABASE_URL is set:
//   OUTBOX_TEST_DATABASE_URL=postgresql://... npx jest src/__tests__/db/outbox-postgres.integration.test.ts
// It never runs in the normal suite, which has no database. It only adds rows with its own topic prefix (the table is append-only).
// The pg_notify of a rolled-back event is not asserted: Prisma cannot LISTEN and the web has no `pg` client; Postgres delivers
// a notification only at commit, so the absence of the row is the observable fact here.

export {}

const url = process.env.OUTBOX_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('OUTBOX_TEST_DATABASE_URL must point at 127.0.0.1 or localhost')
}
const maybe = url ? describe : describe.skip

maybe('core.outbox and core.emit_event on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let emitEvent: typeof import('@/infrastructure/db/outbox/emit-event').emitEvent
  let emitEvents: typeof import('@/infrastructure/db/outbox/emit-event').emitEvents
  const run = `t${Date.now()}`
  const topic = (name: string) => `core.${run}_${name}`
  const rowsOf = (t: string) =>
    prisma.$queryRaw<{ id: bigint; htx_code: string | null; subject: string | null; payload: unknown }[]>`
      SELECT id, htx_code, subject, payload FROM core.outbox WHERE topic = ${t}`

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    ;({ emitEvent, emitEvents } = require('@/infrastructure/db/outbox/emit-event'))
  })
  afterAll(async () => { await prisma.$disconnect() })

  it('an event emitted in a transaction that rolls back does not exist', async () => {
    const t = topic('rolled_back')
    await expect(
      prisma.$transaction(async (tx) => {
        await emitEvent(tx, { topic: t, htxCode: 'TC', subject: 's1', payload: { a: 1 } })
        throw new Error('business change failed')
      }),
    ).rejects.toThrow('business change failed')
    expect(await rowsOf(t)).toHaveLength(0)
  })

  it('a committed event exists with the cooperative, subject and payload given, and its id is returned', async () => {
    const t = topic('committed')
    const id = await prisma.$transaction((tx) => emitEvent(tx, { topic: t, htxCode: 'TC', subject: 's2', payload: { ticket_id: 'x1', grade: 'A' } }))
    const rows = await rowsOf(t)
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].id)).toBe(id)
    expect(rows[0]).toMatchObject({ htx_code: 'TC', subject: 's2', payload: { ticket_id: 'x1', grade: 'A' } })
  })

  it('a system-wide event has no cooperative, and the subject and payload may be left out', async () => {
    const t = topic('system')
    await prisma.$transaction((tx) => emitEvent(tx, { topic: t, htxCode: null }))
    expect(await rowsOf(t)).toEqual([expect.objectContaining({ htx_code: null, subject: null, payload: {} })])
  })

  it('an event given only the id of its htx_profile gets that cooperative code', async () => {
    const t = topic('by_profile')
    const [profile] = await prisma.$queryRaw<{ id: string; htx_code: string }[]>`SELECT id, htx_code FROM core.htx_profiles ORDER BY htx_code LIMIT 1`
    await prisma.$transaction((tx) => emitEvent(tx, { topic: t, htxProfileId: profile.id }))
    expect(await rowsOf(t)).toEqual([expect.objectContaining({ htx_code: profile.htx_code })])
  })

  it('an htxProfileId that matches no profile writes nothing and throws, instead of filing a system-wide event', async () => {
    const t = topic('no_profile')
    await expect(prisma.$transaction((tx) => emitEvent(tx, { topic: t, htxProfileId: 'no-such-profile' }))).rejects.toThrow(/no htx_profile/)
    expect(await rowsOf(t)).toHaveLength(0)
  })

  it('a batch of rows is written by one statement, in order, all or none', async () => {
    const t = topic('batch')
    const ids = await prisma.$transaction((tx) => emitEvents(tx, { topic: t, htxCode: 'TC', rows: [{ subject: 'a' }, { subject: 'b', payload: { k: 1 } }, { subject: 'c' }] }))
    expect(ids).toHaveLength(3)
    expect(ids[0]).toBeLessThan(ids[1])
    expect(ids[1]).toBeLessThan(ids[2])
    expect((await rowsOf(t)).map((r) => r.subject).sort()).toEqual(['a', 'b', 'c'])
    const bad = topic('batch_bad')
    await expect(prisma.$transaction((tx) => emitEvents(tx, { topic: bad, htxCode: 'TC', rows: [{ subject: 'a' }, { subject: 'b', payload: { k: 'x'.repeat(5000) } }] }))).rejects.toThrow(/payload/)
    expect(await rowsOf(bad)).toHaveLength(0)
  })

  it('the function and the trigger function are not executable by PUBLIC', async () => {
    const rows = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
      WHERE s.nspname = 'core' AND p.proname IN ('emit_event', 'outbox_reject_change') AND has_function_privilege('public', p.oid, 'EXECUTE')`
    expect(rows[0].n).toBe(0)
  })

  it('UPDATE, DELETE and TRUNCATE on core.outbox are refused', async () => {
    const t = topic('append_only')
    await prisma.$transaction((tx) => emitEvent(tx, { topic: t, htxCode: 'TC' }))
    await expect(prisma.$executeRaw`UPDATE core.outbox SET subject = 'x' WHERE topic = ${t}`).rejects.toThrow(/append-only/)
    await expect(prisma.$executeRaw`DELETE FROM core.outbox WHERE topic = ${t}`).rejects.toThrow(/append-only/)
    await expect(prisma.$executeRawUnsafe('TRUNCATE core.outbox')).rejects.toThrow(/append-only/)
    expect(await rowsOf(t)).toHaveLength(1)
  })

  it.each([
    ['an upper-case letter', 'core.Upper_case'],
    ['five segments', 'a.b.c.d.e'],
    ['a single segment', 'single'],
    ['a leading digit', '1core.thing'],
    ['an empty topic', ''],
  ])('a topic with %s is refused', async (_label, bad) => {
    await expect(prisma.$transaction((tx) => emitEvent(tx, { topic: bad, htxCode: 'TC' }))).rejects.toThrow(/topic/)
  })

  it('four segments are accepted', async () => {
    const t = `core.${run}.b.c`
    await prisma.$transaction((tx) => emitEvent(tx, { topic: t, htxCode: 'TC' }))
    expect(await rowsOf(t)).toHaveLength(1)
  })

  it('a payload of 4097 bytes is refused and one of 4096 bytes is accepted', async () => {
    // The limit counts the jsonb text, which writes `{"k": "..."}` with a space: 9 bytes around the value.
    const sized = (bytes: number) => ({ k: 'a'.repeat(bytes - 9) })
    await expect(prisma.$transaction((tx) => emitEvent(tx, { topic: topic('big'), htxCode: 'TC', payload: sized(4097) }))).rejects.toThrow(/payload/)
    await prisma.$transaction((tx) => emitEvent(tx, { topic: topic('edge'), htxCode: 'TC', payload: sized(4096) }))
    expect(await rowsOf(topic('edge'))).toHaveLength(1)
  })

  describe('events of a plugin', () => {
    const appId = `app${Date.now()}`
    let emitter: import('@/infrastructure/apps/CoreAppEventEmitter').CoreAppEventEmitter
    beforeAll(() => {
      const { CoreAppEventEmitter } = require('@/infrastructure/apps/CoreAppEventEmitter')
      emitter = new CoreAppEventEmitter()
    })
    const send = (htxCode: string, name = 'x') => emitter.emit({ appId, htxCode }, { topic: `app.${appId}.${name}`, subject: null, payload: { n: 1 } })

    it('the 301st event of one app for one cooperative inside an hour is refused; another cooperative and another app are not', async () => {
      for (let i = 0; i < 300; i++) expect(await send('TC')).toMatchObject({ limited: false })
      expect(await send('TC')).toEqual({ limited: true })
      expect(await send('LB')).toMatchObject({ limited: false })
      expect(await emitter.emit({ appId: `${appId}x`, htxCode: 'TC' }, { topic: `app.${appId}x.y`, subject: null, payload: {} })).toMatchObject({ limited: false })
      const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM core.outbox WHERE htx_code = 'TC' AND topic LIKE ${`app.${appId}.%`}`
      expect(n).toBe(300)
    })

    it('a payload that is 4096 bytes as JSON but longer as the jsonb text Postgres stores is a validation error', async () => {
      // {"a":1,"b":1,...}: the JSON text has no space after the colon or the comma, jsonb::text has both.
      const payload = Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`k${String(i).padStart(3, '0')}`, 1]))
      expect(JSON.stringify(payload).length).toBeLessThanOrEqual(4096)
      await expect(emitter.emit({ appId, htxCode: 'LB' }, { topic: `app.${appId}.big`, subject: null, payload })).rejects.toThrow(/payload/)
    })
  })

  it('the tables of the consumers exist with the shapes of the spec', async () => {
    const cols = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'core' AND table_name LIKE 'outbox%' ORDER BY table_name, ordinal_position`
    const by = (t: string) => cols.filter((c) => c.table_name === t).map((c) => c.column_name)
    expect(by('outbox')).toEqual(['id', 'occurred_at', 'htx_code', 'topic', 'subject', 'payload', 'txid'])
    expect(by('outbox_subscriptions')).toEqual(['id', 'name', 'topic_pattern', 'target_url', 'enabled', 'created_at'])
    expect(by('outbox_cursors')).toEqual(['consumer', 'last_id', 'last_txid', 'attempts', 'next_attempt_at', 'last_error', 'updated_at'])
    expect(by('outbox_failures')).toEqual(['consumer', 'outbox_id', 'attempts', 'error_class', 'status_code', 'last_error', 'failed_at'])
  })
})
