/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with init scripts and migrations applied, only when LAYOUT_TEST_DATABASE_URL is set.
export {}
const dbUrl = process.env.LAYOUT_TEST_DATABASE_URL
const maybeStrategy = dbUrl ? describe : describe.skip

maybeStrategy('strategy queries on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let demandSignals: typeof import('@/infrastructure/db/workflow-core/demand-signals').demandSignals
  let source: import('@/infrastructure/db/agent/PrismaSeasonFigureSource').PrismaSeasonFigureSource
  let seasonFigures: typeof import('@/application/agent/strategy/season-figures').seasonFigures
  let quarterRange: typeof import('@/domain/agent/strategy').quarterRange

  const run = String(Date.now()).slice(-6)
  const codeA = `SA${run}`
  const codeB = `SB${run}`
  // 2026-Q4 is [2026-09-30T17:00Z, 2026-12-31T17:00Z): Vietnam midnight of 1 October up to that of 1 January.
  const FIRST = '2026-09-30T17:00:00Z'
  const LAST = '2026-12-31T16:59:59Z'
  const hours = (iso: string, h: number) => new Date(new Date(iso).getTime() + h * 3_600_000)

  beforeAll(async () => {
    process.env.DATABASE_URL = dbUrl
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    ;({ demandSignals } = require('@/infrastructure/db/workflow-core/demand-signals'))
    const { PrismaSeasonFigureSource } = require('@/infrastructure/db/agent/PrismaSeasonFigureSource')
    source = new PrismaSeasonFigureSource()
    ;({ seasonFigures } = require('@/application/agent/strategy/season-figures'))
    ;({ quarterRange } = require('@/domain/agent/strategy'))
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE htx_code IN (${codeA}, ${codeB})`
    await prisma.$disconnect()
  })

  async function journalsFor(tag: string, code: string, entries: { at: string; createdAfterHours: number }[]) {
    const htx = await prisma.htxProfile.create({ data: { name: `HTX ${tag}`, address: 'x', crop_types: [], htx_code: code } })
    const hh = await prisma.household.create({ data: { name: `Hộ ${tag}`, phone: `0${tag === 'A' ? 9 : 8}${run}${tag === 'A' ? '11' : '22'}`, htx_profile_id: htx.id } })
    const parcel = await prisma.parcel.create({ data: { parcel_code: `P-${tag}-${run}`, household_id: hh.id, crop_type: 'Chè', area_ha: 1, status: 'TENDING' } })
    for (const e of entries) {
      await prisma.journalEntry.create({
        data: {
          parcel_id: parcel.id, entry_date: new Date(e.at), activity_type: 'SOWING', performed_by: 'x', submitted_role: 'FARMER',
          created_at: hours(e.at, e.createdAfterHours),
        },
      })
    }
  }

  it('the core goal counts one cooperative and the half-open quarter at +07:00', async () => {
    await journalsFor('A', codeA, [
      { at: '2026-09-30T16:59:59Z', createdAfterHours: 0 }, // 23:59:59 on 30 September in Vietnam: last quarter
      { at: FIRST, createdAfterHours: 0 }, // 00:00 on 1 October: in, on time
      { at: LAST, createdAfterHours: 72 }, // 23:59:59 on 31 December: in, three days late
      { at: '2026-12-31T17:00:00Z', createdAfterHours: 0 }, // 00:00 on 1 January: next quarter
    ])
    await journalsFor('B', codeB, [{ at: '2026-11-15T00:00:00Z', createdAfterHours: 0 }])
    const { from, to } = quarterRange('2026-Q4')
    expect(await source.journalCounts(codeA, from, to)).toEqual({ total: 2, onTime: 1 })
    expect(await source.journalCounts(codeB, from, to)).toEqual({ total: 1, onTime: 1 })
    // Without the tea pack the tea queries are not run: only the core goal has a figure.
    expect(await seasonFigures(codeA, '2026-Q4', source, false)).toEqual({
      yield_kg: null, journal_on_time_rate: 50, diseased_parcel_rate: null, shop_revenue_vnd: null,
    })
  })

  const session = (code: string, kind: string, user: string, lastAt: string, over: { reason?: string; yeuCau?: string } = {}) =>
    prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, workflow_kind, last_message_at, handoff_reason, summary_parts)
      VALUES (${code}, 'zalo', ${user}, ${kind}, ${new Date(lastAt)}, ${over.reason ?? null},
              ${over.yeuCau ? JSON.stringify({ yeu_cau: over.yeuCau }) : null}::jsonb)
      RETURNING id::text`
  const reply = (code: string, sessionId: string, turn: number, at: string, intent: object | null) =>
    prisma.$executeRaw`
      INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content, intent, created_at)
      VALUES (${sessionId}::uuid, ${code}, ${turn}, 'assistant', 'x', ${intent ? JSON.stringify(intent) : null}::jsonb, ${new Date(at)})`

  it('demand signals are scoped to the cooperative, the sales and cs chats and the half-open quarter, with masked requests', async () => {
    const ask = { intent: 'ask_price', product: 'p1', product_name: 'Chè Shan' }
    const a1 = (await session(codeA, 'sales', 'c1', '2026-11-01T00:00:00Z', { yeuCau: 'Gọi 0912 345 678 hoặc an@mail.vn giúp em' }))[0].id
    const a2 = (await session(codeA, 'cs', 'c2', LAST, { reason: 'complaint', yeuCau: 'Chè bị ẩm' }))[0].id
    const aEdgeIn = (await session(codeA, 'sales', 'c3', FIRST))[0].id
    const aBefore = (await session(codeA, 'sales', 'c4', '2026-09-30T16:59:59Z', { reason: 'complaint' }))[0].id
    const aAfter = (await session(codeA, 'sales', 'c5', '2026-12-31T17:00:00Z', { reason: 'complaint' }))[0].id
    const aGeneral = (await session(codeA, 'general', 'c6', '2026-11-02T00:00:00Z', { reason: 'complaint' }))[0].id
    const b1 = (await session(codeB, 'sales', 'c1', '2026-11-01T00:00:00Z', { reason: 'complaint', yeuCau: 'của HTX khác' }))[0].id

    await reply(codeA, a1, 1, '2026-11-01T00:00:00Z', ask)
    await reply(codeA, a1, 2, '2026-11-01T00:00:01Z', ask) // the second part of one answer: not a second question
    await reply(codeA, a2, 1, LAST, ask)
    await reply(codeA, aEdgeIn, 1, FIRST, { intent: 'greeting' })
    await reply(codeA, aBefore, 1, '2026-09-30T16:59:59Z', ask)
    await reply(codeA, aAfter, 1, '2026-12-31T17:00:00Z', ask)
    await reply(codeA, aGeneral, 1, '2026-11-02T00:00:00Z', ask)
    await reply(codeB, b1, 1, '2026-11-01T00:00:00Z', ask)

    const { from, to } = quarterRange('2026-Q4')
    const a = await demandSignals(codeA, from, to)
    expect(a.sessions).toBe(3)
    expect(a.complaints).toBe(1)
    expect(a.top_products).toEqual([{ name: 'Chè Shan', count: 2 }])
    expect(a.top_intents).toEqual([{ intent: 'ask_price', count: 2 }, { intent: 'greeting', count: 1 }])
    expect(a.requests_vi).toEqual(expect.arrayContaining(['Gọi *** hoặc *** giúp em', 'Chè bị ẩm']))
    expect(a.requests_vi.join(' ')).not.toMatch(/0912|345|an@mail/)
    expect(a.requests_vi).not.toContain('của HTX khác')

    const b = await demandSignals(codeB, from, to)
    expect(b).toMatchObject({ sessions: 1, complaints: 1, top_products: [{ name: 'Chè Shan', count: 1 }], requests_vi: ['của HTX khác'] })
    expect(await demandSignals(`NONE${run}`, from, to)).toEqual({ sessions: 0, complaints: 0, top_products: [], top_intents: [], requests_vi: [] })
  })
})
