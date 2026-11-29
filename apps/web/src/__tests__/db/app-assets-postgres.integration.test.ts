/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied (the telemetry schema; no Prisma
// migration is needed), and only when APP_ASSETS_TEST_DATABASE_URL is set:
//   APP_ASSETS_TEST_DATABASE_URL=postgresql://... npx jest src/__tests__/db/app-assets-postgres.integration.test.ts
// It never runs in the normal suite, which has no database. It empties telemetry.assets, asset_readings and asset_kinds.

export {}

const url = process.env.APP_ASSETS_TEST_DATABASE_URL
// The suite truncates tables: it runs only against a database on this machine.
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('APP_ASSETS_TEST_DATABASE_URL must point at 127.0.0.1 or localhost: this suite truncates tables')
}
const maybe = url ? describe : describe.skip

maybe('plugin asset repository on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let repo: import('@/domain/apps/ports/AppAssetRepository').AppAssetRepository

  const ctx = (htxCode: string, appId = 'hello-node') => ({ appId, htxCode, actor: `app:${appId}` })
  const tc = ctx('TC')
  const lb = ctx('LB')
  const input = { kind: 'sample_tank', code: 'T1', name: 'Bể 1', attributes: { cap: 5 } }
  const sensors = JSON.stringify([{ name: 'level', unit: 'cm', min: 0, max: 300 }])
  const count = async (table: string) =>
    (await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM telemetry.${table}`))[0].n

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { PrismaAppAssetRepository } = require('@/infrastructure/db/apps/PrismaAppAssetRepository')
    repo = new PrismaAppAssetRepository()
  })

  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE telemetry.assets, telemetry.asset_readings, telemetry.asset_kinds')
    await prisma.$executeRawUnsafe(
      `INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, ngsi_type, sensors) VALUES
         ('sample_tank', 'hello-node', 'Bể', 'Tank', '${sensors}'),
         ('foreign_kind', 'other-app', 'x', NULL, '${sensors}')`,
    )
  })

  afterAll(async () => { await prisma.$disconnect() })

  it('findOwnedKind answers for the app\'s own active kinds only', async () => {
    expect((await repo.findOwnedKind('hello-node', 'sample_tank'))?.sensors[0].name).toBe('level')
    expect(await repo.findOwnedKind('hello-node', 'foreign_kind')).toBeNull()
    expect(await repo.findOwnedKind('hello-node', 'plot')).toBeNull()
    await prisma.$executeRawUnsafe(`UPDATE telemetry.asset_kinds SET active = false WHERE kind = 'sample_tank'`)
    expect(await repo.findOwnedKind('hello-node', 'sample_tank')).toBeNull()
  })

  it('another cooperative cannot see or change a row', async () => {
    expect(await repo.upsert(tc, input, 10)).toEqual({ created: true })
    expect(await repo.upsert(lb, { ...input, name: 'Của LB' }, 10)).toEqual({ created: true }) // same code, its own row
    expect((await repo.list(tc)).map((a) => a.name)).toEqual(['Bể 1'])
    expect((await repo.list(lb)).map((a) => a.name)).toEqual(['Của LB'])
    await prisma.$executeRawUnsafe(
      `INSERT INTO telemetry.asset_readings (htx_code, asset_kind, asset_code, sensor, ts, value) VALUES
         ('TC', 'sample_tank', 'T1', 'level', '2026-11-30T01:00:00Z', 10), ('LB', 'sample_tank', 'T1', 'level', '2026-11-30T03:00:00Z', 99)`,
    )
    expect((await repo.readings(tc, { kind: 'sample_tank', code: 'T1', limit: 10 })).map((r) => r.value)).toEqual([10])
    expect((await repo.entities(tc)).map((e) => [e.name, e.latest.map((l) => l.value)])).toEqual([['Bể 1', [10]]])
    expect(await repo.deactivate(ctx('NONE'), 'sample_tank', 'T1')).toBe(false)
    expect((await repo.list(tc))[0].active).toBe(true)
    await repo.deactivate(lb, 'sample_tank', 'T1')
    expect((await repo.list(tc))[0].active).toBe(true) // LB's deactivation left TC's row alone
  })

  it('a kind of another app is refused and nothing is written', async () => {
    await expect(repo.upsert(ctx('TC', 'other-app'), input, 10)).rejects.toMatchObject({ code: 'KIND_NOT_OWNED' })
    await expect(repo.upsert(tc, { ...input, kind: 'foreign_kind' }, 10)).rejects.toMatchObject({ code: 'KIND_NOT_OWNED' })
    expect(await count('assets')).toBe(0)
    expect(await repo.list(ctx('TC', 'other-app'))).toEqual([])
    expect(await repo.deactivate(ctx('TC', 'other-app'), 'sample_tank', 'T1')).toBe(false)
  })

  it('the 1,001st active asset is refused, an update and another cooperative are not', async () => {
    const MAX = 1000
    await prisma.$executeRawUnsafe(
      `INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code, owner_app)
       SELECT 'TC', 'sample_tank', 'A' || g, 'hello-node' FROM generate_series(1, ${MAX}) g`,
    )
    await expect(repo.upsert(tc, { ...input, code: 'NEW' }, MAX)).rejects.toMatchObject({ code: 'ASSET_LIMIT' })
    expect(await count('assets')).toBe(MAX)
    expect(await repo.upsert(tc, { ...input, code: 'A1', name: 'Đổi tên' }, MAX)).toEqual({ created: false })
    expect(await repo.upsert(lb, input, MAX)).toEqual({ created: true })
    await repo.deactivate(tc, 'sample_tank', 'A2')
    expect(await repo.upsert(tc, { ...input, code: 'NEW' }, MAX)).toEqual({ created: true }) // an inactive one freed a place
  })

  it('PUT reactivates an inactive asset, and a reactivation counts against the limit', async () => {
    await repo.upsert(tc, input, 1)
    await repo.deactivate(tc, 'sample_tank', 'T1')
    await repo.upsert(tc, { ...input, code: 'T2' }, 1)
    await expect(repo.upsert(tc, input, 1)).rejects.toMatchObject({ code: 'ASSET_LIMIT' })
    await repo.deactivate(tc, 'sample_tank', 'T2')
    expect(await repo.upsert(tc, { ...input, name: 'Bể 1 mới' }, 1)).toEqual({ created: false })
    const [asset] = (await repo.list(tc)).filter((a) => a.code === 'T1')
    expect(asset).toMatchObject({ active: true, name: 'Bể 1 mới' })
    const [{ deactivated_at }] = await prisma.$queryRawUnsafe<{ deactivated_at: Date | null }[]>(
      `SELECT deactivated_at FROM telemetry.assets WHERE asset_code = 'T1'`)
    expect(deactivated_at).toBeNull()
  })

  it('deactivate keeps the row and its readings, and the asset leaves registered_assets and the entities', async () => {
    await repo.upsert(tc, input, 10)
    await prisma.$executeRawUnsafe(
      `INSERT INTO telemetry.asset_readings (htx_code, asset_kind, asset_code, sensor, ts, value)
       VALUES ('TC', 'sample_tank', 'T1', 'level', '2026-11-30T01:00:00Z', 10)`)
    const registered = () => prisma.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM telemetry.registered_assets WHERE tenant_code = 'TC' AND asset_code = 'T1'`)
    expect(await registered()).toHaveLength(1)
    expect(await repo.deactivate(tc, 'sample_tank', 'T1')).toBe(true)
    expect(await repo.deactivate(tc, 'sample_tank', 'T1')).toBe(true) // already inactive counts as done
    expect(await repo.deactivate(tc, 'sample_tank', 'T9')).toBe(false)
    expect([await count('assets'), await count('asset_readings')]).toEqual([1, 1])
    expect(await registered()).toHaveLength(0)
    expect(await repo.entities(tc)).toEqual([])
    expect((await repo.list(tc))[0].active).toBe(false)
    expect(await repo.readings(tc, { kind: 'sample_tank', code: 'T1', limit: 10 })).toHaveLength(1)
  })

  it('readings honour sensor, from, to and limit, newest first; entities carry the latest value per sensor', async () => {
    await repo.upsert(tc, input, 10)
    await prisma.$executeRawUnsafe(
      `INSERT INTO telemetry.asset_readings (htx_code, asset_kind, asset_code, sensor, ts, value) VALUES
         ('TC', 'sample_tank', 'T1', 'level', '2026-11-30T01:00:00Z', 10), ('TC', 'sample_tank', 'T1', 'level', '2026-11-30T02:00:00Z', 12)`)
    const base = { kind: 'sample_tank', code: 'T1' }
    expect((await repo.readings(tc, { ...base, limit: 10 })).map((r) => r.value)).toEqual([12, 10])
    expect((await repo.readings(tc, { ...base, limit: 1 })).map((r) => r.value)).toEqual([12])
    expect((await repo.readings(tc, { ...base, limit: 10, sensor: 'level', from: new Date('2026-11-30T01:30:00Z') })).map((r) => r.value)).toEqual([12])
    expect((await repo.readings(tc, { ...base, limit: 10, to: new Date('2026-11-30T01:30:00Z') })).map((r) => r.value)).toEqual([10])
    expect((await repo.entities(tc))[0].latest.map((l) => l.value)).toEqual([12])
  })
})
