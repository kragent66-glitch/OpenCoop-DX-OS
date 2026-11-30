/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with the init scripts, every migration and the init scripts again (the order of
// `make platform-up`; see scripts/db-integration.sh), and only when LAYOUT_TEST_DATABASE_URL is set:
//   LAYOUT_TEST_DATABASE_URL=postgresql://... npx jest src/__tests__/db/database-layout-postgres.integration.test.ts
// It never runs in the normal suite, which has no database. It inserts one cooperative with a household, a parcel and a
// processing batch and deletes them again.
// It pins where every table lives, so a later task that moves tables between schemas shows what it changed.

import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

const url = process.env.LAYOUT_TEST_DATABASE_URL
// The suite writes rows: it runs only against a database on this machine.
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('LAYOUT_TEST_DATABASE_URL must point at 127.0.0.1 or localhost: this suite writes rows')
}
const maybe = url ? describe : describe.skip

const webRoot = join(__dirname, '../../..')
const schemaFile = join(webRoot, 'prisma/schema.prisma')

// model name -> [schema, table], read from schema.prisma (@@map and @@schema; public when there is no @@schema).
function modelTables(): { schema: string; table: string }[] {
  const text = readFileSync(schemaFile, 'utf8')
  return Array.from(text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)).map(([, name, body]) => ({
    table: body.match(/@@map\("([^"]+)"\)/)?.[1] ?? name,
    schema: body.match(/@@schema\("([^"]+)"\)/)?.[1] ?? 'public',
  }))
}

// The array of platform/postgres/init/03-audit-triggers.sql.
function auditedTables(): string[] {
  const sql = readFileSync(join(webRoot, '../../platform/postgres/init/03-audit-triggers.sql'), 'utf8')
  const list = sql.match(/FOREACH t IN ARRAY ARRAY\[([\s\S]*?)\]/)?.[1] ?? ''
  return Array.from(list.matchAll(/'(\w+)'/g)).map((m) => m[1])
}

maybe('database layout on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  const run = String(Date.now())
  const htxCode = `L${run.slice(-5)}`
  const rows = <T>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql)

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
  })
  afterAll(async () => { await prisma.$disconnect() })

  it('has the table of every model in the schema its @@schema names', async () => {
    const models = modelTables()
    expect(models.length).toBeGreaterThan(30)
    const found = await rows<{ schema: string; table: string }>(
      `SELECT table_schema AS schema, table_name AS "table" FROM information_schema.tables WHERE table_type = 'BASE TABLE'`)
    const have = new Set(found.map((r) => `${r.schema}.${r.table}`))
    expect(models.filter((m) => !have.has(`${m.schema}.${m.table}`)).map((m) => `${m.schema}.${m.table}`)).toEqual([])
  })

  it('captures every audited table with the dxos_audit_row trigger', async () => {
    const tables = auditedTables()
    expect(tables.length).toBeGreaterThan(25)
    const found = await rows<{ rel: string }>(
      `SELECT c.relname AS rel FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE t.tgname = 'dxos_audit_row' AND NOT t.tgisinternal AND n.nspname = 'public'`)
    const have = new Set(found.map((r) => r.rel))
    expect(tables.filter((t) => !have.has(t))).toEqual([])
  })

  it.each(['member_ledger_entries', 'sales_payments'])('keeps %s append-only', async (table) => {
    const found = await rows<{ tgname: string }>(
      `SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relname = '${table}' AND NOT t.tgisinternal`)
    const names = found.map((r) => r.tgname)
    expect(names).toEqual(expect.arrayContaining([`${table}_append_only`, `${table}_no_truncate`]))
  })

  it('lists the plot and the batch of a cooperative in telemetry.registered_assets', async () => {
    const htx = await prisma.htxProfile.create({ data: { name: 'HTX layout', address: 'x', crop_types: [], htx_code: htxCode } })
    try {
      const household = await prisma.household.create({ data: { name: 'Hộ L', phone: `09${run.slice(-8)}`, htx_profile_id: htx.id } })
      await prisma.parcel.create({ data: { parcel_code: `PL-${run}`, household_id: household.id, crop_type: 'Chè', area_ha: 1, status: 'TENDING' } })
      await prisma.processingBatch.create({ data: { htx_profile_id: htx.id, batch_code: `${htxCode}-MS-${run}`, processed_on: new Date(), created_by_id: 'off-1' } })
      const assets = await rows<{ asset_kind: string; asset_code: string }>(
        `SELECT asset_kind, asset_code FROM telemetry.registered_assets WHERE tenant_code = '${htxCode}' ORDER BY asset_kind`)
      expect(assets).toEqual([
        { asset_kind: 'batch', asset_code: `${htxCode}-MS-${run}` },
        { asset_kind: 'plot', asset_code: `PL-${run}` },
      ])
    } finally {
      await prisma.processingBatch.deleteMany({ where: { htx_profile_id: htx.id } })
      await prisma.parcel.deleteMany({ where: { household: { htx_profile_id: htx.id } } })
      await prisma.household.deleteMany({ where: { htx_profile_id: htx.id } })
      await prisma.htxProfile.delete({ where: { id: htx.id } })
    }
  })

  // Drift check: `prisma migrate diff` needs no shadow database when it compares a live database with the datamodel.
  it('has no table or column drift between the database and schema.prisma', () => {
    const out = execFileSync('npx', ['prisma', 'migrate', 'diff', '--from-url', url as string, '--to-schema-datamodel', schemaFile, '--script'],
      { cwd: webRoot, encoding: 'utf8' })
    const drift = out.split('\n').filter((line) => /CREATE TABLE|DROP TABLE|ADD COLUMN|DROP COLUMN/.test(line))
    // Index and constraint differences are tolerated; print them so a reviewer sees them.
    if (out.trim() && !/empty migration/i.test(out)) console.log(`prisma migrate diff:\n${out}`)
    expect(drift).toEqual([])
  })
})
